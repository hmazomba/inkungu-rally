// Node ESM requires an import attribute for JSON modules; Next's bundler ignores it.
import rawBundle from '../../public/data/hogsback-world-v2.json' with { type: 'json' };

export type GraphSurface = 'asphalt' | 'gravel' | 'soil' | 'wet_mud';

export type BiomeKind =
  | 'forest_pine'
  | 'wood_indigenous'
  | 'scrub'
  | 'grassland'
  | 'wetland'
  | 'rock_scree'
  | 'clear_zone';

export interface BundleNode {
  readonly x: number;
  readonly z: number;
  readonly elevM: number;
}

export interface BundleEdge {
  readonly id: number;
  readonly a: number;
  readonly b: number;
  readonly highway: string;
  readonly name: string;
  readonly ref: string;
  readonly surface: GraphSurface;
  readonly len: number;
  readonly elevDelta: number;
  readonly cornerDensity: number;
  readonly isBridge: boolean;
  readonly isFord: boolean;
  readonly fordNames: readonly string[];
  readonly fords: readonly (readonly [number, number])[];
  readonly pts: readonly (readonly [number, number])[];
}

export interface BundlePolygon {
  readonly kind: BiomeKind;
  readonly name: string;
  readonly ring: readonly (readonly [number, number])[];
  readonly bbox: readonly [number, number, number, number];
}

export interface BundleWaterPolygon {
  readonly name: string;
  readonly ring: readonly (readonly [number, number])[];
  readonly bbox: readonly [number, number, number, number];
}

export interface BundleWaterwayLine {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly pts: readonly (readonly [number, number])[];
}

export interface BundleCliffLine {
  readonly kind: string;
  readonly name: string;
  readonly pts: readonly (readonly [number, number])[];
}

export interface BundleBarrierLine {
  readonly kind: string;
  readonly pts: readonly (readonly [number, number])[];
}

export interface BundleTreeRow {
  readonly pts: readonly (readonly [number, number])[];
}

export interface BundlePinnedTree {
  readonly x: number;
  readonly z: number;
  readonly name: string;
}

export interface BundleLandmark {
  readonly kind: 'peak' | 'saddle' | 'locality';
  readonly name: string;
  readonly x: number;
  readonly z: number;
  readonly elevM: number;
}

export interface HogsbackWorldBundle {
  readonly version: 2;
  readonly originLon: number;
  readonly originLat: number;
  readonly sourceTables: readonly string[];
  readonly boundsXZ: {
    readonly minX: number;
    readonly maxX: number;
    readonly minZ: number;
    readonly maxZ: number;
  };
  readonly spatialCellM: number;
  readonly excludedCounts: {
    readonly buildings: number;
    readonly amenities: number;
    readonly droppedHighways: number;
  };
  readonly stats: {
    readonly nodeCount: number;
    readonly edgeCount: number;
    readonly forestPolys: number;
    readonly woodPolys: number;
    readonly scrubPolys: number;
    readonly grasslandPolys: number;
    readonly wetlandPolys: number;
    readonly rockScreePolys: number;
    readonly clearZonePolys: number;
    readonly waterPolys: number;
    readonly waterways: number;
    readonly cliffs: number;
    readonly pinnedTrees: number;
    readonly treeRows: number;
    readonly guardRailLines: number;
    readonly landmarks: number;
    readonly detectedFords: number;
    readonly detectedBridges: number;
    readonly surfaceEdgeCounts: Record<string, number>;
  };
  readonly nodes: readonly BundleNode[];
  readonly edges: readonly BundleEdge[];
  readonly landcover: readonly BundlePolygon[];
  readonly waterPolygons: readonly BundleWaterPolygon[];
  readonly lines: {
    readonly waterways: readonly BundleWaterwayLine[];
    readonly cliffs: readonly BundleCliffLine[];
    readonly barriers: readonly BundleBarrierLine[];
    readonly treeRows: readonly BundleTreeRow[];
  };
  readonly points: {
    readonly pinnedTrees: readonly BundlePinnedTree[];
    readonly landmarks: readonly BundleLandmark[];
  };
  readonly spatialHash: {
    readonly landcover: Record<string, readonly number[]>;
    readonly water: Record<string, readonly number[]>;
  };
}

export const HOGSBACK_WORLD_BUNDLE: HogsbackWorldBundle = rawBundle as unknown as HogsbackWorldBundle;

function pointInRing(x: number, z: number, ring: readonly (readonly [number, number])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

const BIOME_PRIORITY: Record<BiomeKind, number> = {
  clear_zone: 6, // Highest priority: village open-grass mask never swallowed by pine forest
  wetland: 5,
  rock_scree: 4,
  wood_indigenous: 3,
  forest_pine: 2,
  scrub: 1,
  grassland: 0,
};

/**
 * O(1) spatial-hash biome lookup over HogsbackWorldBundle v2 polygons.
 * Returns highest-priority matching biome (clear_zone always wins to keep village lanes open).
 */
export function queryBiomeAt(x: number, z: number): BiomeKind | 'open' {
  const cell = HOGSBACK_WORLD_BUNDLE.spatialCellM;
  const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const candidates = HOGSBACK_WORLD_BUNDLE.spatialHash.landcover[key];
  if (!candidates || candidates.length === 0) return 'open';

  let best: BiomeKind | null = null;
  let bestPrio = -1;
  for (let i = 0; i < candidates.length; i++) {
    const poly = HOGSBACK_WORLD_BUNDLE.landcover[candidates[i]];
    const [minX, minZ, maxX, maxZ] = poly.bbox;
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    if (!pointInRing(x, z, poly.ring)) continue;
    const prio = BIOME_PRIORITY[poly.kind];
    if (prio > bestPrio) {
      bestPrio = prio;
      best = poly.kind;
    }
  }
  return best ?? 'open';
}

export function isPointInWaterPoly(x: number, z: number): boolean {
  const cell = HOGSBACK_WORLD_BUNDLE.spatialCellM;
  const key = `${Math.floor(x / cell)},${Math.floor(z / cell)}`;
  const candidates = HOGSBACK_WORLD_BUNDLE.spatialHash.water[key];
  if (!candidates || candidates.length === 0) return false;
  for (let i = 0; i < candidates.length; i++) {
    const poly = HOGSBACK_WORLD_BUNDLE.waterPolygons[candidates[i]];
    const [minX, minZ, maxX, maxZ] = poly.bbox;
    if (x < minX || x > maxX || z < minZ || z > maxZ) continue;
    if (pointInRing(x, z, poly.ring)) return true;
  }
  return false;
}

export function distToPolylineXZ(x: number, z: number, pts: readonly (readonly [number, number])[]): number {
  let bestD2 = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const ax = pts[i][0];
    const az = pts[i][1];
    const bx = pts[i + 1][0];
    const bz = pts[i + 1][1];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 1e-6 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)) : 0;
    const qx = ax + dx * t;
    const qz = az + dz * t;
    const d2 = (x - qx) ** 2 + (z - qz) ** 2;
    if (d2 < bestD2) bestD2 = d2;
  }
  return Math.sqrt(bestD2);
}

export function nearestWaterwayInfo(x: number, z: number, maxDistM = 40): { distM: number; kind: string; name: string } | null {
  let best: { distM: number; kind: string; name: string } | null = null;
  const wws = HOGSBACK_WORLD_BUNDLE.lines.waterways;
  for (let i = 0; i < wws.length; i++) {
    const ww = wws[i];
    const d = distToPolylineXZ(x, z, ww.pts);
    if (d <= maxDistM && (!best || d < best.distM)) {
      best = { distM: d, kind: ww.kind, name: ww.name };
    }
  }
  return best;
}

export function nearestLandmark(x: number, z: number, maxDistM = 2800): BundleLandmark | null {
  let best: BundleLandmark | null = null;
  let bestD = maxDistM;
  const lms = HOGSBACK_WORLD_BUNDLE.points.landmarks;
  for (let i = 0; i < lms.length; i++) {
    const lm = lms[i];
    if (!lm.name) continue;
    const d = Math.hypot(lm.x - x, lm.z - z);
    if (d < bestD) {
      bestD = d;
      best = lm;
    }
  }
  return best;
}

export function getDominantBiomeAlongPoints(pts: readonly { x: number; z: number }[]): BiomeKind | 'open' {
  const counts = new Map<BiomeKind, number>();
  const stride = Math.max(1, Math.floor(pts.length / 40));
  for (let i = 0; i < pts.length; i += stride) {
    const b = queryBiomeAt(pts[i].x, pts[i].z);
    if (b === 'open' || b === 'clear_zone') continue;
    counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  let best: BiomeKind | 'open' = 'open';
  let bestC = 0;
  counts.forEach((c, k) => {
    if (c > bestC) {
      bestC = c;
      best = k;
    }
  });
  return best;
}

export function biomeDisplayName(b: BiomeKind | 'open'): string {
  switch (b) {
    case 'forest_pine': return 'Pine Cut';
    case 'wood_indigenous': return 'Yellowwood';
    case 'scrub': return 'Scrub Ridge';
    case 'grassland': return 'Meadow';
    case 'wetland': return 'Marsh';
    case 'rock_scree': return 'Crag Run';
    case 'clear_zone': return 'Village Lane';
    default: return 'Ridge Cut';
  }
}

export function autoNameBuiltStage(opts: {
  startEdgeName?: string;
  startEdgeRef?: string;
  endEdgeName?: string;
  endEdgeRef?: string;
  crossedWaterwayNames?: readonly string[];
  pts: readonly { x: number; z: number }[];
  hasBridges?: boolean;
}): string {
  const cleanLabel = (s?: string) => (s ?? '').replace(/\s+/g, ' ').trim();
  const startRaw = cleanLabel(opts.startEdgeRef) || cleanLabel(opts.startEdgeName);
  const endRaw = cleanLabel(opts.endEdgeRef) || cleanLabel(opts.endEdgeName);
  const mid = opts.pts[Math.floor(opts.pts.length * 0.5)] ?? { x: 0, z: 0 };
  const peak = nearestLandmark(mid.x, mid.z, 3500);
  const domBiome = getDominantBiomeAlongPoints(opts.pts);
  const biomeTag = biomeDisplayName(domBiome);

  const wwName = opts.crossedWaterwayNames?.find((n) => n && n.length > 0);
  const fromPart = wwName
    ? `${wwName.replace(/\s+River$/i, '')} Ford`
    : startRaw
      ? startRaw
      : peak?.name
        ? peak.name
        : 'Hogsback';

  const toBase = endRaw && endRaw !== startRaw
    ? endRaw
    : opts.hasBridges
      ? 'Bridge'
      : peak?.name && !fromPart.includes(peak.name)
        ? peak.name
        : '';

  const toPart = toBase ? `${toBase} ${biomeTag}` : biomeTag;
  const candidate = `${fromPart} to ${toPart}`.trim();
  return candidate.length > 42 ? `${candidate.slice(0, 39)}...` : candidate;
}
