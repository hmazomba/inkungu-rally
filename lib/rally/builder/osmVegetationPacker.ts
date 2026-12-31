import type { OsmLine, OsmPoint, OsmPolygon, Vec2 } from '../geo/osmXmlParser.ts';
import type { PlacedRoadSign, SplineSample } from './osmSignPlacer.ts';

export interface VegetationInstance {
  kind: 'conifer' | 'broadleaf' | 'shrub';
  x: number;
  y: number;
  z: number;
  rotY: number;
  scaleXZ: number;
  scaleY: number;
  trunkRadius: number;
  canopyRadius: number;
  colorHex: number;
}

export interface TerrainSampleFn {
  (x: number, z: number): { y: number; normalY: number } | null;
}

export interface PackVegetationOptions {
  seed?: number;
  maxDistFromRoadM?: number; // Avoid spawning unseen trees far beyond fog range
  marginBetaM?: number; // Inward margin from polygon boundary
  thinningTau?: number; // 0 = full density, 0.3 = thin 30%
  minTreeNormalY?: number;
  enableCorridorFallback?: boolean; // Fill unmapped stretches near road
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pointInRing(x: number, z: number, ring: ReadonlyArray<Vec2>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function distToRingEdges(x: number, z: number, ring: ReadonlyArray<Vec2>): number {
  let bestSq = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j][0];
    const az = ring[j][1];
    const bx = ring[i][0];
    const bz = ring[i][1];
    const abx = bx - ax;
    const abz = bz - az;
    const lenSq = abx * abx + abz * abz || 1e-6;
    const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / lenSq));
    const dx = x - (ax + abx * t);
    const dz = z - (az + abz * t);
    const dSq = dx * dx + dz * dz;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

function inPolygon(x: number, z: number, poly: OsmPolygon): boolean {
  const b = poly.bounds;
  if (x < b[0] || x > b[2] || z < b[1] || z > b[3]) return false;
  if (!pointInRing(x, z, poly.outer)) return false;
  for (const hole of poly.holes) {
    if (pointInRing(x, z, hole)) return false;
  }
  return true;
}

class SpatialCircleHash {
  private readonly cellSize: number;
  private readonly buckets = new Map<string, Array<{ x: number; z: number; r: number }>>();

  constructor(cellSize: number) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cz: number) {
    return `${cx},${cz}`;
  }

  insert(x: number, z: number, r: number) {
    const k = this.key(Math.floor(x / this.cellSize), Math.floor(z / this.cellSize));
    let arr = this.buckets.get(k);
    if (!arr) {
      arr = [];
      this.buckets.set(k, arr);
    }
    arr.push({ x, z, r });
  }

  minClearance(x: number, z: number, searchRadius: number): number {
    const c = this.cellSize;
    const cx0 = Math.floor((x - searchRadius) / c);
    const cx1 = Math.floor((x + searchRadius) / c);
    const cz0 = Math.floor((z - searchRadius) / c);
    const cz1 = Math.floor((z + searchRadius) / c);
    let best = Infinity;
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const arr = this.buckets.get(this.key(cx, cz));
        if (!arr) continue;
        for (const item of arr) {
          const gap = Math.hypot(x - item.x, z - item.z) - item.r;
          if (gap < best) best = gap;
        }
      }
    }
    return best;
  }

  overlaps(x: number, z: number, radius: number, maxItemR: number): boolean {
    const c = this.cellSize;
    const span = radius + maxItemR;
    const cx0 = Math.floor((x - span) / c);
    const cx1 = Math.floor((x + span) / c);
    const cz0 = Math.floor((z - span) / c);
    const cz1 = Math.floor((z + span) / c);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const arr = this.buckets.get(this.key(cx, cz));
        if (!arr) continue;
        for (const item of arr) {
          const minDist = radius + item.r;
          const dx = x - item.x;
          const dz = z - item.z;
          if (dx * dx + dz * dz < minDist * minDist) return true;
        }
      }
    }
    return false;
  }
}

const CONIFER_PALETTE = [0x244720, 0x2d5a27, 0x35642c, 0x1e3c1b];
const BROADLEAF_PALETTE = [0x3b6327, 0x48732d, 0x2f5321, 0x527a33];
const SHRUB_PALETTE = [0x2f5221, 0x3c6126, 0x4f6e2d];

export function packOsmVegetation(
  polygons: OsmPolygon[],
  lines: OsmLine[],
  points: OsmPoint[],
  roadSamples: SplineSample[],
  placedSigns: PlacedRoadSign[],
  getTerrain: TerrainSampleFn,
  opts: PackVegetationOptions = {}
): VegetationInstance[] {
  const rand = mulberry32(opts.seed ?? 351048);
  const maxDistFromRoad = opts.maxDistFromRoadM ?? 160;
  const marginBeta = opts.marginBetaM ?? 2.0;
  const thinningTau = opts.thinningTau ?? 0.12;
  const minNormalY = opts.minTreeNormalY ?? 0.52;

  // Build global road (all hairpin legs!) & sign clearance spatial hashes
  const roadHash = new SpatialCircleHash(12);
  let maxHalfW = 4.5;
  for (const s of roadSamples) {
    roadHash.insert(s.x, s.z, s.halfWidth);
    if (s.halfWidth > maxHalfW) maxHalfW = s.halfWidth;
  }
  const signHash = new SpatialCircleHash(8);
  for (const sg of placedSigns) {
    signHash.insert(sg.x, sg.z, sg.postRadius + 2.0);
  }

  const waterZones = polygons.filter((p) => p.kind === 'water');
  const clearZones = polygons.filter((p) => p.kind === 'clear_zone');
  const inWaterOrVergeClearZone = (x: number, z: number, roadGap: number) => {
    if (waterZones.some((w) => inPolygon(x, z, w))) return true;
    // Keep village/residential clear_zones open along the immediate verge without wiping out km-wide districts
    if (roadGap < 10 && clearZones.some((cz) => inPolygon(x, z, cz))) return true;
    return false;
  };

  const rMin = 2.6;
  const rMax = 6.2;
  const gridCell = rMin / Math.SQRT2;
  const placedHash = new SpatialCircleHash(gridCell);
  const out: VegetationInstance[] = [];

  const pickColor = (pal: number[]) => pal[Math.floor(rand() * pal.length)];

  const tryPlace = (
    x: number,
    z: number,
    kind: VegetationInstance['kind'],
    localR: number,
    allowCloseToRoad = false
  ): boolean => {
    const roadGap = roadHash.minClearance(x, z, maxDistFromRoad + maxHalfW);
    if (roadGap > maxDistFromRoad) return false;
    const minEdgeClear = allowCloseToRoad ? 1.4 : kind === 'shrub' ? 1.6 : localR * 0.72 + 2.2;
    if (roadGap < minEdgeClear) return false;
    if (signHash.overlaps(x, z, kind === 'shrub' ? 1.0 : localR * 0.65, 2.5)) return false;
    if (inWaterOrVergeClearZone(x, z, roadGap)) return false;
    if (placedHash.overlaps(x, z, localR, rMax)) return false;

    const terr = getTerrain(x, z);
    if (!terr || terr.normalY < (kind === 'shrub' ? 0.42 : minNormalY)) return false;

    const scaleY =
      kind === 'conifer'
        ? 0.8 + rand() * 0.65
        : kind === 'broadleaf'
          ? 0.75 + rand() * 0.5
          : 0.7 + rand() * 0.6;
    const scaleXZ = kind === 'shrub' ? 0.8 + rand() * 0.6 : scaleY * (0.85 + rand() * 0.25);

    placedHash.insert(x, z, localR);
    out.push({
      kind,
      x,
      z,
      y: terr.y - (kind === 'shrub' ? 0.08 : 0.28),
      rotY: rand() * Math.PI * 2,
      scaleXZ,
      scaleY,
      trunkRadius: kind === 'shrub' ? 0 : 0.45 + rand() * 0.25,
      canopyRadius: localR,
      colorHex: pickColor(
        kind === 'conifer'
          ? CONIFER_PALETTE
          : kind === 'broadleaf'
            ? BROADLEAF_PALETTE
            : SHRUB_PALETTE
      ),
    });
    return true;
  };

  const resolveTreeKind = (lt: OsmPolygon['leafType']): 'conifer' | 'broadleaf' =>
    lt === 'needleleaved'
      ? 'conifer'
      : lt === 'broadleaved'
        ? 'broadleaf'
        : rand() < 0.5
          ? 'conifer'
          : 'broadleaf';

  // --- Strategy 1: SINGLE (`natural=tree`) ---
  for (const pt of points) {
    if (pt.kind !== 'tree') continue;
    tryPlace(pt.x, pt.z, resolveTreeKind(pt.leafType ?? 'broadleaved'), 3.4, true);
  }

  // --- Strategy 2: EQUIDISTANT (`natural=tree_row`) ---
  for (const line of lines) {
    if (line.kind !== 'tree_row') continue;
    const spacing = 7.5;
    let carry = 0;
    for (let i = 1; i < line.points.length; i++) {
      const [ax, az] = line.points[i - 1];
      const [bx, bz] = line.points[i];
      const segLen = Math.hypot(bx - ax, bz - az);
      let d = carry;
      while (d <= segLen) {
        const t = d / (segLen || 1);
        const jitter = (rand() - 0.5) * 0.9;
        tryPlace(
          ax + (bx - ax) * t + jitter,
          az + (bz - az) * t + jitter,
          resolveTreeKind(line.leafType ?? 'broadleaved'),
          3.2
        );
        d += spacing;
      }
      carry = d - segLen;
    }
  }

  // --- Strategy 3: VARIABLE-RADII BRIDSON POISSON-DISK (`forest` / `wood`) ---
  const woodPolys = polygons.filter((p) => p.kind === 'forest' || p.kind === 'wood');
  for (const poly of woodPolys) {
    const [minX, minZ, maxX, maxZ] = poly.bounds;
    const active: Array<{ x: number; z: number; r: number }> = [];

    const seeds = Math.min(24, Math.max(4, Math.floor(((maxX - minX) * (maxZ - minZ)) / 14000)));
    for (let s = 0; s < seeds * 8 && active.length < seeds; s++) {
      const sx = minX + rand() * (maxX - minX);
      const sz = minZ + rand() * (maxZ - minZ);
      if (!inPolygon(sx, sz, poly)) continue;
      if (roadHash.minClearance(sx, sz, maxDistFromRoad + maxHalfW) > maxDistFromRoad) continue;
      const lr = poly.kind === 'forest' ? 3.2 + rand() * 1.4 : 4.2 + rand() * 2.0;
      if (tryPlace(sx, sz, resolveTreeKind(poly.leafType), lr)) {
        active.push({ x: sx, z: sz, r: lr });
      }
    }

    let iter = 0;
    const maxPolyInstances = 1800;
    while (active.length > 0 && iter++ < maxPolyInstances) {
      const idx = Math.floor(rand() * active.length);
      const base = active[idx];
      let found = false;

      for (let k = 0; k < 24; k++) {
        const nr = poly.kind === 'forest' ? 3.0 + rand() * 1.6 : 3.8 + rand() * 2.2;
        const ang = rand() * Math.PI * 2;
        const dist = (base.r + nr) * (1.02 + rand() * 0.95);
        const cx = base.x + Math.cos(ang) * dist;
        const cz = base.z + Math.sin(ang) * dist;

        if (!inPolygon(cx, cz, poly)) continue;
        if (marginBeta > 0 && distToRingEdges(cx, cz, poly.outer) < marginBeta) continue;
        if (thinningTau > 0 && rand() < thinningTau) continue;
        if (tryPlace(cx, cz, resolveTreeKind(poly.leafType), nr)) {
          active.push({ x: cx, z: cz, r: nr });
          found = true;
          break;
        }
      }
      if (!found) active.splice(idx, 1);
    }
  }

  // --- Strategy 4: BOUNDARY / CLUSTER (`natural=scrub`) ---
  for (const poly of polygons.filter((p) => p.kind === 'scrub')) {
    const [minX, minZ, maxX, maxZ] = poly.bounds;
    const attempts = Math.min(280, Math.max(20, Math.floor(((maxX - minX) * (maxZ - minZ)) / 220)));
    for (let i = 0; i < attempts; i++) {
      const sx = minX + rand() * (maxX - minX);
      const sz = minZ + rand() * (maxZ - minZ);
      if (!inPolygon(sx, sz, poly)) continue;
      tryPlace(sx, sz, 'shrub', 1.6 + rand() * 1.1);
    }
  }

  // --- Corridor Fallback: keep unmapped stretches from spawning bald ---
  if (opts.enableCorridorFallback !== false) {
    for (let i = 0; i < roadSamples.length; i += 4) {
      const sp = roadSamples[i];
      const rightX = -sp.tz;
      const rightZ = sp.tx;
      for (const side of [-1, 1] as const) {
        if (rand() < 0.35) continue;
        const dist = sp.halfWidth + 7 + rand() * 38;
        const x = sp.x + rightX * side * dist;
        const z = sp.z + rightZ * side * dist;
        if (woodPolys.some((p) => inPolygon(x, z, p))) continue;
        tryPlace(x, z, rand() < 0.65 ? 'conifer' : 'broadleaf', 3.6 + rand() * 1.6);
      }
    }
  }

  return out;
}
