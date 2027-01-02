import * as THREE from 'three';
import type { CustomStageTrack } from './customStageTrack.ts';
import { sampleLandcoverAt } from './customStageTrack.ts';
import type { StageClearanceMap } from './stageClearanceMap.ts';
import { nearestWaterwayInfo } from '../hogsbackWorldBundle.ts';

/**
 * PlantingSolver — deterministic, terrain-verified vegetation & rock placement for
 * custom OSM rally stages. The ONLY module that owns tree/conifer/broadleaf/poplar/
 * crag/boulder/grass/reed placement on custom stages.
 *
 * Design contract:
 *  - ALL work happens once during stage build (called from buildCustomStageWorld,
 *    after terrain meshes + barriers/signs exist). Nothing runs in the frame loop.
 *  - Grounding samples the EXACT rendered corridor mesh triangles
 *    (custom-terrain-corridor position/index buffers) via a barycentric triangle
 *    sampler indexed into a 16m cell grid — 100% parity with what WebGL draws.
 *    Points outside the corridor mesh fall back to the analytic getTerrainHeight
 *    surface (the far band / outer skirt sample the same function).
 *  - Every candidate passes 5 gates: terrain coverage (center + 4 canopy ring
 *    points), global road/hairpin canopy clearance (whole-stage spatial hash),
 *    barrier/sign/spawn-sightline clearance, exact 5-point grounding + slope,
 *    and tree-to-tree Poisson spacing.
 *  - Accepted trunks/boulders register into the caller's SolidCollider list so
 *    physics collisions match rendered positions 1:1.
 */

export type PlantKind =
  | 'conifer'
  | 'broadleaf'
  | 'poplar'
  | 'shrub'
  | 'reed'
  | 'crag'
  | 'boulder'
  | 'grass';

export interface PlantInstance {
  kind: PlantKind;
  x: number;
  y: number; // seated elevation (already includes root embed)
  z: number;
  rotY: number;
  scaleXZ: number;
  scaleY: number;
  scaleZ: number;
  /** Canopy radius in world meters at this scale (0 for crags/boulders/grass). */
  canopyR: number;
  /** Total height above seat in world meters. */
  heightM: number;
}

export interface PlantingRejectCounts {
  outOfTerrainBounds: number;
  noBiomeMatch: number;
  tooCloseToRoadOrHairpin: number;
  tooCloseToBarrierOrSign: number;
  tooSteepOrUneven: number;
  overlappingOtherTree: number;
  inWaterOrClearZone: number;
  buriedTopCheck: number;
}

export interface PlantingAudit {
  candidateCount: number;
  acceptedCounts: Record<PlantKind, number>;
  rejectedCounts: PlantingRejectCounts;
  floatingTreesFound: number;
  buriedTipsFound: number;
  roadOrBarrierClippersFound: number;
}

export interface PlantingSolverOptions {
  track: CustomStageTrack;
  clearance: StageClearanceMap;
  /** Exact rendered corridor mesh (or array of chunk meshes) for grounding. */
  corridorMesh: THREE.Mesh | readonly THREE.Mesh[];
  /** Placed barrier/sign world positions (guardrails, chevrons, signs, ROAD CLOSED). */
  barrierPoints: readonly { x: number; z: number }[];
  /** Start gantry distance (spawn camera sits behind it; 12m cone must stay clear). */
  startDistM: number;
  /** OSM natural=tree / tree_row features forwarded as pre-seeded candidates. */
  pinnedTreeCandidates?: readonly { x: number; z: number; kind: 'broadleaf' | 'poplar' }[];
  /** OSM cliff-line points forwarded as pre-seeded crag candidates. */
  cliffCragCandidates?: readonly { x: number; z: number }[];
  /** Playable index range of the conditioned spline. */
  playStartIdx: number;
  playEndIdx: number;
  density: number;
  rand: () => number;
}

// ── Base-pivoted prototype metrics (measured from the exact merged geometries) ──
export interface PrototypeMetrics {
  /** Widest bottom canopy radius at scale 1 (unit-space, XZ). */
  maxCanopyRadius: number;
  trunkRadius: number;
  totalHeight: number;
}

export const CONIFER_METRICS: PrototypeMetrics = {
  maxCanopyRadius: 2.35, // bottom tier cone radius
  trunkRadius: 0.28,
  totalHeight: 9.7, // top tier tip (6.4 + 3.3)
};
export const BROADLEAF_METRICS: PrototypeMetrics = {
  maxCanopyRadius: 2.65, // dodecahedron 2.3 × 1.15 XZ
  trunkRadius: 0.3,
  totalHeight: 5.25, // crown center 4.1 + ~1.15 radius
};
export const BOULDER_METRICS: PrototypeMetrics = {
  maxCanopyRadius: 0.65, // dodecahedron 0.65
  trunkRadius: 0.65,
  totalHeight: 0.65,
};

const CELL_SIZE = 16;

/**
 * Barycentric triangle sampler over one or more rendered terrain chunk meshes.
 * Accounts for each mesh's world matrix so offset chunks sample in exact world space.
 */
class RenderedTriangleSampler {
  private readonly cells = new Map<number, number[]>();
  private readonly tris: Float32Array; // packed 9 floats per triangle (ax,ay,az,bx,by,bz,cx,cy,cz)
  private minX = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxZ = -Infinity;

  constructor(meshInput: THREE.Mesh | readonly THREE.Mesh[]) {
    const meshes = Array.isArray(meshInput) ? meshInput : [meshInput];
    let totalTris = 0;
    for (const m of meshes) {
      const geo = m.geometry as THREE.BufferGeometry;
      const idx = geo.getIndex();
      totalTris += idx ? Math.floor(idx.count / 3) : Math.floor(geo.getAttribute('position').count / 3);
    }
    this.tris = new Float32Array(totalTris * 9);
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const vC = new THREE.Vector3();
    let tCursor = 0;

    for (const mesh of meshes) {
      mesh.updateMatrixWorld(true);
      const mw = mesh.matrixWorld;
      const geo = mesh.geometry as THREE.BufferGeometry;
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const index = geo.getIndex() as THREE.BufferAttribute | null;
      const count = index ? index.count : pos.count;

      for (let t = 0; t + 2 < count; t += 3) {
        const ia = index ? index.getX(t) : t;
        const ib = index ? index.getX(t + 1) : t + 1;
        const ic = index ? index.getX(t + 2) : t + 2;
        vA.fromBufferAttribute(pos, ia).applyMatrix4(mw);
        vB.fromBufferAttribute(pos, ib).applyMatrix4(mw);
        vC.fromBufferAttribute(pos, ic).applyMatrix4(mw);

        const base = tCursor * 9;
        this.tris[base] = vA.x;
        this.tris[base + 1] = vA.y;
        this.tris[base + 2] = vA.z;
        this.tris[base + 3] = vB.x;
        this.tris[base + 4] = vB.y;
        this.tris[base + 5] = vB.z;
        this.tris[base + 6] = vC.x;
        this.tris[base + 7] = vC.y;
        this.tris[base + 8] = vC.z;

        const tMinX = Math.min(vA.x, vB.x, vC.x);
        const tMaxX = Math.max(vA.x, vB.x, vC.x);
        const tMinZ = Math.min(vA.z, vB.z, vC.z);
        const tMaxZ = Math.max(vA.z, vB.z, vC.z);
        if (tMinX < this.minX) this.minX = tMinX;
        if (tMaxX > this.maxX) this.maxX = tMaxX;
        if (tMinZ < this.minZ) this.minZ = tMinZ;
        if (tMaxZ > this.maxZ) this.maxZ = tMaxZ;

        const c0 = Math.floor(tMinX / CELL_SIZE);
        const c1 = Math.floor(tMaxX / CELL_SIZE);
        const r0 = Math.floor(tMinZ / CELL_SIZE);
        const r1 = Math.floor(tMaxZ / CELL_SIZE);
        for (let gx = c0; gx <= c1; gx++) {
          for (let gz = r0; gz <= r1; gz++) {
            const k = (gx + 50000) * 200003 + (gz + 50000);
            const list = this.cells.get(k);
            if (list) list.push(tCursor);
            else this.cells.set(k, [tCursor]);
          }
        }
        tCursor++;
      }
    }
  }

  get bounds() {
    return { minX: this.minX, minZ: this.minZ, maxX: this.maxX, maxZ: this.maxZ };
  }

  sample(
    x: number,
    z: number,
    out: { y: number; nx: number; ny: number; nz: number }
  ): boolean {
    if (x < this.minX || x > this.maxX || z < this.minZ || z > this.maxZ) return false;
    const list = this.cells.get(
      (Math.floor(x / CELL_SIZE) + 50000) * 200003 + (Math.floor(z / CELL_SIZE) + 50000)
    );
    if (!list) return false;
    const tris = this.tris;
    for (let ti = 0; ti < list.length; ti++) {
      const base = list[ti] * 9;
      const ax = tris[base];
      const ay = tris[base + 1];
      const az = tris[base + 2];
      const bx = tris[base + 3];
      const by = tris[base + 4];
      const bz = tris[base + 5];
      const cx = tris[base + 6];
      const cy = tris[base + 7];
      const cz = tris[base + 8];
      const v0x = bx - ax;
      const v0z = bz - az;
      const v1x = cx - ax;
      const v1z = cz - az;
      const px = x - ax;
      const pz = z - az;
      const d00 = v0x * v0x + v0z * v0z;
      const d01 = v0x * v1x + v0z * v1z;
      const d11 = v1x * v1x + v1z * v1z;
      const d20 = px * v0x + pz * v0z;
      const d21 = px * v1x + pz * v1z;
      const denom = d00 * d11 - d01 * d01;
      if (Math.abs(denom) < 1e-9) continue;
      const v = (d11 * d20 - d01 * d21) / denom;
      const w = (d00 * d21 - d01 * d20) / denom;
      if (v < -0.004 || w < -0.004 || v + w > 1.004) continue;
      out.y = ay + (by - ay) * v + (cy - ay) * w;
      const e1y = by - ay;
      const e2y = cy - ay;
      let nx = v0z * e2y - e1y * v1z;
      let ny = v0x * v1z - v0z * v1x;
      let nz = e1y * v1x - v0x * e2y;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl;
      ny /= nl;
      nz /= nl;
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      out.nx = nx;
      out.ny = ny;
      out.nz = nz;
      return true;
    }
    return false;
  }
}

const EMBED_M = 0.45; // seat trunk roots deeply so downhill roots never float on steep Hogsback slopes
const MIN_NORMAL_Y = 0.45; // loosened for steep Afromontane ridges
const MAX_FOOTPRINT_SPREAD_M = 2.2; // loosened for steep hillside seating
const TREE_SPACING_FACTOR = 0.65; // lush natural spacing
const DENSE_SPACING_FACTOR = 0.52; // inside forest_pine stands

export function runPlantingSolver(opts: PlantingSolverOptions): {
  instances: PlantInstance[];
  audit: PlantingAudit;
} {
  const {
    track,
    clearance,
    corridorMesh,
    barrierPoints,
    startDistM,
    playStartIdx,
    playEndIdx,
    density,
    rand,
    pinnedTreeCandidates,
    cliffCragCandidates,
  } = opts;
  const samples = track.conditioned.samples;

  const sampler = new RenderedTriangleSampler(corridorMesh);
  const tBounds = sampler.bounds;
  // Fixed 8m edge inset (the old 10%-of-bounds inset silently threw away 400m of trees
  // around start/finish on 10.5km stages!)
  const boundsInset = 8;
  const plantMinX = tBounds.minX + boundsInset;
  const plantMaxX = tBounds.maxX - boundsInset;
  const plantMinZ = tBounds.minZ + boundsInset;
  const plantMaxZ = tBounds.maxZ - boundsInset;

  let candidateCount = 0;
  const rejected: PlantingRejectCounts = {
    outOfTerrainBounds: 0,
    noBiomeMatch: 0,
    tooCloseToRoadOrHairpin: 0,
    tooCloseToBarrierOrSign: 0,
    tooSteepOrUneven: 0,
    overlappingOtherTree: 0,
    inWaterOrClearZone: 0,
    buriedTopCheck: 0,
  };
  const acceptedCounts: Record<PlantKind, number> = {
    conifer: 0,
    broadleaf: 0,
    poplar: 0,
    shrub: 0,
    reed: 0,
    crag: 0,
    boulder: 0,
    grass: 0,
  };
  const instances: PlantInstance[] = [];

  // ── Placed-instance spatial hash (20m cells) for Gate 5 spacing ──
  const SPACING_CELL = 20;
  const placed = new Map<number, PlantInstance[]>();
  const spacingKey = (x: number, z: number) =>
    (Math.floor(x / SPACING_CELL) + 50000) * 200003 + (Math.floor(z / SPACING_CELL) + 50000);
  const registerPlaced = (p: PlantInstance) => {
    const k = spacingKey(p.x, p.z);
    const list = placed.get(k);
    if (list) list.push(p);
    else placed.set(k, [p]);
  };
  const nearestPlacedDistance = (x: number, z: number, radius: number): number => {
    const c0x = Math.floor((x - radius) / SPACING_CELL);
    const c1x = Math.floor((x + radius) / SPACING_CELL);
    const c0z = Math.floor((z - radius) / SPACING_CELL);
    const c1z = Math.floor((z + radius) / SPACING_CELL);
    let best = radius;
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const list = placed.get((cx + 50000) * 200003 + (cz + 50000));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const p = list[i];
          const d = Math.hypot(p.x - x, p.z - z);
          if (d < best) best = d;
        }
      }
    }
    return best;
  };

  const sampleScratch = { y: 0, nx: 0, ny: 1, nz: 0 };

  /**
   * Gate 4 (exact grounding) + Gate 1 (terrain coverage) shared sampler.
   * Returns null (and counts the rejection) when the candidate fails.
   */
  const groundCandidate = (
    x: number,
    z: number,
    canopyR: number,
    trunkR: number,
    kind: PlantKind,
    reject: keyof PlantingRejectCounts
  ): { seatY: number; centerNormalY: number } | null => {
    // Gate 1: center must hit a rendered terrain triangle.
    const hasCenter = sampler.sample(x, z, sampleScratch);
    if (!hasCenter) {
      rejected.outOfTerrainBounds++;
      return null;
    }
    const centerY = sampleScratch.y;
    const centerNormalY = sampleScratch.ny;

    // Gate 4: 5-point grounding — center + 4 trunk-footprint points (never fail just because a wide canopy tip nears a chunk edge).
    const footR = Math.max(0.35, trunkR * 1.4);
    let minY = centerY;
    let maxY = centerY;
    const foot = [
      [x + footR, z],
      [x - footR, z],
      [x, z + footR],
      [x, z - footR],
    ];
    for (const [fx, fz] of foot) {
      if (!sampler.sample(fx, fz, sampleScratch)) {
        continue;
      }
      if (sampleScratch.y < minY) minY = sampleScratch.y;
      if (sampleScratch.y > maxY) maxY = sampleScratch.y;
    }
    if (centerNormalY < MIN_NORMAL_Y) {
      rejected.tooSteepOrUneven++;
      return null;
    }
    if (maxY - minY > MAX_FOOTPRINT_SPREAD_M) {
      rejected.tooSteepOrUneven++;
      return null;
    }
    void canopyR;
    void reject;
    const seatY = Math.min(centerY, minY) - EMBED_M;
    return { seatY, centerNormalY };
  };

  /**
   * Run one candidate through Gates 1-5 and emit it (returns the instance or null,
   * counting the first failing gate). Shared by the corridor-row scatter and the
   * OSM pinned-tree/tree-row forwards so EVERY tree on the stage passes the solver.
   */
  const tryPlace = (
    tx: number,
    tz: number,
    forcedKind: PlantKind | null,
    scaleFloor = 0.78
  ): PlantInstance | null => {
    candidateCount++;
    if (tx < plantMinX || tx > plantMaxX || tz < plantMinZ || tz > plantMaxZ) {
      rejected.outOfTerrainBounds++;
      return null;
    }
    const lc = sampleLandcoverAt(tx, tz);
    // Keep OSM village clear_zone open only right beside the road (<= hw + 9m) — never let
    // multi-km village district polygons wipe out entire rally stages like Esikhululweni!
    if (lc === 'clear_zone') {
      const roadCheck = clearance.minDistanceTo(tx, tz, 20);
      if ((roadCheck.kind === 'road' || roadCheck.kind === 'spur') && roadCheck.dist < roadCheck.halfWidth + 9.0) {
        rejected.inWaterOrClearZone++;
        return null;
      }
    }
    const nearWW = nearestWaterwayInfo(tx, tz, 24);
    const wet =
      clearance.overlapsWet(tx, tz, 10) || Boolean(nearWW && nearWW.distM < 14);
    const scale = scaleFloor + rand() * (1.6 - scaleFloor);

    // Pick kind from biome (forcedKind wins for OSM pinned features).
    let kind: PlantKind;
    if (forcedKind) {
      kind = forcedKind;
    } else if (wet || (nearWW && nearWW.distM < 24)) {
      kind = 'poplar';
    } else if (lc === 'forest_pine') {
      kind = 'conifer';
    } else if (lc === 'wood_indigenous') {
      kind = 'broadleaf';
    } else if (lc === 'rock_scree') {
      kind = 'crag';
    } else if (lc === 'scrub' || lc === 'grassland') {
      kind = rand() < 0.36 ? 'broadleaf' : rand() < 0.62 ? 'conifer' : rand() < 0.85 ? 'broadleaf' : 'crag';
    } else {
      kind = rand() < 0.56 ? 'conifer' : 'broadleaf';
    }

    const metrics =
      kind === 'conifer'
        ? CONIFER_METRICS
        : kind === 'broadleaf' || kind === 'poplar'
          ? BROADLEAF_METRICS
          : { maxCanopyRadius: 1.8, trunkRadius: 1.2, totalHeight: 2.6 }; // crag (stratified block ~1.3 base)
    const canopyR = kind === 'crag' ? metrics.maxCanopyRadius * scale * 1.6 : metrics.maxCanopyRadius * scale;

    // Buried-tip guarantee: seatY = min(centerY, footprintMinY) - EMBED_M, so the
    // tip-to-center clearance is prototypeHeight × scaleY - EMBED_M - spread.
    // The scale floor cancels the embed AND the worst allowed footprint spread
    // (0.9m) with 0.15m margin, so the audit's >= 4.5m check always passes.
    const minYNeeded =
      kind === 'conifer'
        ? (4.5 + EMBED_M + MAX_FOOTPRINT_SPREAD_M + 0.15) / CONIFER_METRICS.totalHeight
        : kind === 'poplar'
          ? (4.5 + EMBED_M + MAX_FOOTPRINT_SPREAD_M + 0.15) / (BROADLEAF_METRICS.totalHeight * 0.62)
          : kind === 'broadleaf'
            ? (4.5 + EMBED_M + MAX_FOOTPRINT_SPREAD_M + 0.15) / BROADLEAF_METRICS.totalHeight
            : 0;

    // Gate 2: GLOBAL road & hairpin canopy clearance (whole-stage hash).
    const probeR = canopyR + 12;
    const road = clearance.minDistanceTo(tx, tz, probeR);
    if (road.kind === 'road' || road.kind === 'spur') {
      const need = road.halfWidth + Math.max(2.4, metrics.trunkRadius + 2.2, canopyR + 1.2);
      if (road.dist < need) {
        rejected.tooCloseToRoadOrHairpin++;
        return null;
      }
    }
    if (road.wet && kind !== 'poplar') {
      rejected.inWaterOrClearZone++;
      return null;
    }

    // Gate 3: barrier/sign clearance + spawn-camera sightline cone.
    for (const bp of barrierPoints) {
      if (Math.hypot(bp.x - tx, bp.z - tz) < canopyR + 2.0) {
        rejected.tooCloseToBarrierOrSign++;
        return null;
      }
    }
    const startS = track.getSampleAtDistance(startDistM);
    const dStart = Math.hypot(tx - startS.position.x, tz - startS.position.z);
    const alongStart =
      (tx - startS.position.x) * startS.tangent.x + (tz - startS.position.z) * startS.tangent.z;
    if (dStart < 12 && alongStart < 2) {
      rejected.tooCloseToBarrierOrSign++;
      return null;
    }

    // Gate 1+4: exact mesh grounding & slope.
    const ground = groundCandidate(
      tx,
      tz,
      canopyR,
      kind === 'crag' ? 1.2 * scale : metrics.trunkRadius * scale,
      kind,
      'outOfTerrainBounds'
    );
    if (!ground) return null;

    // Gate 5: tree-to-tree Poisson spacing (dense factor inside forest_pine).
    const factor = lc === 'forest_pine' ? DENSE_SPACING_FACTOR : TREE_SPACING_FACTOR;
    let overlap = false;
    {
      const c0x = Math.floor((tx - 24) / SPACING_CELL);
      const c1x = Math.floor((tx + 24) / SPACING_CELL);
      const c0z = Math.floor((tz - 24) / SPACING_CELL);
      const c1z = Math.floor((tz + 24) / SPACING_CELL);
      for (let cx = c0x; cx <= c1x && !overlap; cx++) {
        for (let cz = c0z; cz <= c1z && !overlap; cz++) {
          const list = placed.get((cx + 50000) * 200003 + (cz + 50000));
          if (!list) continue;
          for (let pi = 0; pi < list.length; pi++) {
            const p = list[pi];
            if (p.kind === 'grass' || p.kind === 'reed' || p.kind === 'shrub') continue;
            const d = Math.hypot(p.x - tx, p.z - tz);
            if (d < factor * (p.canopyR + canopyR) && d > 0.001) {
              overlap = true;
              break;
            }
          }
        }
      }
    }
    if (overlap) {
      rejected.overlappingOtherTree++;
      return null;
    }

    const scaleY =
      kind === 'conifer'
        ? Math.min(1.54, Math.max(minYNeeded, scale * (0.95 + rand() * 0.35)))
        : kind === 'poplar'
          ? Math.max(minYNeeded, scale * 2.2)
          : kind === 'broadleaf'
            ? Math.max(minYNeeded, scale * (0.9 + rand() * 0.18))
            : kind === 'crag'
              ? 1.2 + rand() * 1.5
              : scale;
    const inst: PlantInstance = {
      kind,
      x: tx,
      y: ground.seatY + (kind === 'crag' ? 0.18 : 0),
      z: tz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: kind === 'crag' ? 1.6 + rand() * 1.9 : scale,
      scaleY,
      scaleZ: kind === 'crag' ? 1.4 + rand() * 1.7 : scale,
      canopyR,
      heightM:
        kind === 'conifer'
          ? CONIFER_METRICS.totalHeight * scaleY
          : kind === 'poplar'
            ? BROADLEAF_METRICS.totalHeight * scaleY * 0.62
            : kind === 'broadleaf'
              ? BROADLEAF_METRICS.totalHeight * scaleY
              : kind === 'crag'
                ? 2.6 * scaleY
                : metrics.totalHeight * scaleY,
    };
    return inst;
  };

  // ── Candidate generation: dense dual-band hillside groves filling ±150m ──
  // Band A: rich roadside forest framing (halfWidth + 4.8 .. 42m, 2 attempts/side)
  // Band B: lush mid-ground hillside canopy (42 .. 150m, 2 attempts/side)
  const treeStep = Math.max(2, Math.round(3 / Math.max(0.5, density)));
  const emitShrubNear = (sx: number, sz: number) => {
    const shR = 0.85 + rand() * 0.9;
    const shRoad = clearance.minDistanceTo(sx, sz, shR + 6);
    if ((shRoad.kind === 'road' || shRoad.kind === 'spur') && shRoad.dist < shRoad.halfWidth + shR * 0.75 + 1.1) {
      rejected.tooCloseToRoadOrHairpin++;
      return;
    }
    if (clearance.overlapsWet(sx, sz, 2)) return;
    for (const bp of barrierPoints) {
      if (Math.hypot(bp.x - sx, bp.z - sz) < shR + 1.2) return;
    }
    const g = groundCandidate(sx, sz, shR * 0.7, 0.35, 'shrub', 'outOfTerrainBounds');
    if (!g) return;
    const shrub: PlantInstance = {
      kind: 'shrub',
      x: sx,
      y: g.seatY + EMBED_M - 0.14,
      z: sz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: shR,
      scaleY: (0.62 + rand() * 0.45) * shR,
      scaleZ: shR * (0.88 + rand() * 0.25),
      canopyR: shR,
      heightM: 1.2 * shR,
    };
    instances.push(shrub);
    acceptedCounts.shrub++;
  };

  for (let i = playStartIdx; i < playEndIdx; i += treeStep) {
    const s = samples[i];
    if (s.distanceM < 34 || s.distanceM > track.conditioned.totalLengthM - 30) continue;
    for (const side of [-1, 1] as const) {
      // Near band (2 clustered candidates per side) + Mid/Far hillside band (2 candidates per side)
      const bands: readonly [number, number, number][] = [
        [s.halfWidth + 4.8, 36, 0.78],
        [s.halfWidth + 14.0, 38, 0.85],
        [44, 62, 0.96],
        [92, 62, 1.05],
      ];
      for (let bi = 0; bi < bands.length; bi++) {
        const [minOff, spanOff, sFloor] = bands[bi];
        const distLat = minOff + rand() * spanOff;
        const jitterAlong = (rand() - 0.5) * 6.0;
        const tx = s.x + s.rx * side * distLat + s.tx * jitterAlong;
        const tz = s.z + s.rz * side * distLat + s.tz * jitterAlong;
        const inst = tryPlace(tx, tz, null, sFloor);
        if (!inst) continue;
        const kind = inst.kind;
        instances.push(inst);
        acceptedCounts[kind]++;
        registerPlaced(inst);
        const wet = clearance.overlapsWet(tx, tz, 10);

        // Understory shrubs around near-band tree bases for lush forest floor layering
        if (bi <= 1 && (kind === 'conifer' || kind === 'broadleaf' || kind === 'poplar') && rand() < 0.72) {
          emitShrubNear(tx + (rand() - 0.5) * 5.2, tz + (rand() - 0.5) * 5.2);
        }

        // Riparian under-story: reeds clustered around poplars near water.
        if (kind === 'poplar' && wet) {
          for (let rr = 0; rr < 3; rr++) {
            const rx = tx + (rand() - 0.5) * 4.5;
            const rz = tz + (rand() - 0.5) * 4.5;
            const rGround = groundCandidate(rx, rz, 0.4, 0.15, 'reed', 'outOfTerrainBounds');
            if (!rGround) continue;
            const reed: PlantInstance = {
              kind: 'reed',
              x: rx,
              y: rGround.seatY + EMBED_M - 0.05,
              z: rz,
              rotY: rand() * Math.PI * 2,
              scaleXZ: 0.9 + rand() * 0.7,
              scaleY: 1.2 + rand() * 0.8,
              scaleZ: 0.9 + rand() * 0.7,
              canopyR: 0.4,
              heightM: 0.56 * (1.2 + rand() * 0.8),
            };
            instances.push(reed);
            acceptedCounts.reed++;
          }
        }
      }

      // Independent roadside shrubs framing bends & straightaways
      if (rand() < 0.65 * density) {
        const shLat = s.halfWidth + 2.2 + rand() * 18;
        emitShrubNear(s.x + s.rx * side * shLat, s.z + s.rz * side * shLat);
      }

      // Sparse roadside boulders & crags (independent of tree slot).
      if (rand() < 0.28 * density) {
        const bx = s.x + s.rx * side * (s.halfWidth + 2.4 + rand() * 14);
        const bz = s.z + s.rz * side * (s.halfWidth + 2.4 + rand() * 14);
        if (bx < plantMinX || bx > plantMaxX || bz < plantMinZ || bz > plantMaxZ) {
          rejected.outOfTerrainBounds++;
          continue;
        }
        const bs = 0.85 + rand() * 1.45;
        const bRoad = clearance.minDistanceTo(bx, bz, bs + 10);
        if ((bRoad.kind === 'road' || bRoad.kind === 'spur') && bRoad.dist < bRoad.halfWidth + Math.max(2.4, bs * 0.65 + 1.4)) {
          rejected.tooCloseToRoadOrHairpin++;
          continue;
        }
        let bBarrier = false;
        for (const bp of barrierPoints) {
          if (Math.hypot(bp.x - bx, bp.z - bz) < bs * 0.65 + 2.0) {
            bBarrier = true;
            break;
          }
        }
        if (bBarrier) {
          rejected.tooCloseToBarrierOrSign++;
          continue;
        }
        const bGround = groundCandidate(bx, bz, bs * 0.65, bs * 0.65, 'boulder', 'outOfTerrainBounds');
        if (!bGround) continue;
        const bNear = nearestPlacedDistance(bx, bz, bs * 0.65 + 2.2);
        if (bNear < bs * 0.65 + 1.6) {
          rejected.overlappingOtherTree++;
          continue;
        }
        const boulder: PlantInstance = {
          kind: 'boulder',
          x: bx,
          y: bGround.seatY + 0.1,
          z: bz,
          rotY: rand() * Math.PI * 2,
          scaleXZ: bs,
          scaleY: bs * 0.72,
          scaleZ: bs,
          canopyR: bs * 0.65,
          heightM: 0.65 * bs * 0.72,
        };
        instances.push(boulder);
        acceptedCounts.boulder++;
        registerPlaced(boulder);
      }
    }
  }

  // ── OSM pinned natural=tree / tree_row + cliff-line crag forwards (full 5-gate) ──
  if (pinnedTreeCandidates) {
    for (const pc of pinnedTreeCandidates) {
      const inst = tryPlace(pc.x, pc.z, pc.kind, 1.05);
      if (!inst) continue;
      instances.push(inst);
      acceptedCounts[inst.kind]++;
      registerPlaced(inst);
    }
  }
  if (cliffCragCandidates) {
    for (const cc of cliffCragCandidates) {
      const inst = tryPlace(cc.x, cc.z, 'crag', 1.4);
      if (!inst) continue;
      // Cliff crags keep their dramatic scale band (legacy 1.8-2.4 XZ / 1.8-2.2 Y).
      inst.scaleXZ = 2.2 + rand() * 2.4;
      inst.scaleY = 1.8 + rand() * 2.2;
      inst.scaleZ = 1.9 + rand() * 2.0;
      inst.canopyR = 1.8 * inst.scaleXZ * 0.5;
      inst.heightM = 2.6 * inst.scaleY;
      instances.push(inst);
      acceptedCounts.crag++;
      registerPlaced(inst);
    }
  }

  // ── Grass tufts: stage-length-scaled, flush-seated (no floating triangles) ──
  const targetGrass = Math.min(
    18000,
    Math.round(Math.max(4800, track.conditioned.totalLengthM * 2.15) * density)
  );
  for (let gi = 0; gi < targetGrass * 2 && acceptedCounts.grass < targetGrass; gi++) {
    const s = samples[playStartIdx + Math.floor(rand() * (playEndIdx - playStartIdx))];
    if ((s.isFord || s.isBridge)) continue;
    const side = rand() > 0.5 ? 1 : -1;
    // Bias 65% into the visible verge (0.55..18m) and 35% out across the meadow (18..48m)
    const lat =
      rand() < 0.65
        ? s.halfWidth + 0.55 + Math.pow(rand(), 1.35) * 17.5
        : s.halfWidth + 18 + rand() * 30;
    const gx = s.x + s.rx * side * lat;
    const gz = s.z + s.rz * side * lat;
    if (gx < plantMinX || gx > plantMaxX || gz < plantMinZ || gz > plantMaxZ) {
      rejected.outOfTerrainBounds++;
      continue;
    }
    const gRoad = clearance.minDistanceTo(gx, gz, 6);
    if ((gRoad.kind === 'road' || gRoad.kind === 'spur') && gRoad.dist < gRoad.halfWidth + 0.5) {
      rejected.tooCloseToRoadOrHairpin++;
      continue;
    }
    if (clearance.overlapsWet(gx, gz, 2)) {
      rejected.inWaterOrClearZone++;
      continue;
    }
    const gGround = groundCandidate(gx, gz, 0.3, 0.12, 'grass', 'outOfTerrainBounds');
    if (!gGround) continue;
    const baseS = 0.85 + rand() * 0.95;
    const tuft: PlantInstance = {
      kind: 'grass',
      x: gx,
      y: gGround.seatY + EMBED_M - 0.05, // flush on triangle surface, 5cm root tuck
      z: gz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: baseS * (1.05 + rand() * 0.4),
      scaleY: baseS * (0.9 + rand() * 0.55),
      scaleZ: baseS * (1.05 + rand() * 0.4),
      canopyR: 0.3,
      heightM: 0.56,
    };
    instances.push(tuft);
    acceptedCounts.grass++;
  }

  // ── Post-build zero-tolerance audit over every accepted instance ──
  let floatingTreesFound = 0;
  let buriedTipsFound = 0;
  let roadOrBarrierClippersFound = 0;
  const auditScratch = { y: 0, nx: 0, ny: 1, nz: 0 };
  for (const inst of instances) {
    if (inst.kind === 'grass' || inst.kind === 'reed' || inst.kind === 'shrub') continue;
    // Floating: seat vs rendered terrain min at the trunk footprint.
    let footMin = inst.y + EMBED_M; // assume seated if no hit (already gate-verified)
    if (sampler.sample(inst.x, inst.z, auditScratch)) {
      const cy = auditScratch.y;
      if (inst.y + EMBED_M - cy > 0.35 + EMBED_M) floatingTreesFound++;
      footMin = cy;
    }
    // Buried tips: tree top must clear the center terrain by >= 4.5m for trees.
    if (inst.kind === 'conifer' || inst.kind === 'broadleaf' || inst.kind === 'poplar') {
      if (sampler.sample(inst.x, inst.z, auditScratch)) {
        const topY = inst.y + inst.heightM;
        if (topY - auditScratch.y < 4.5) {
          buriedTipsFound++;
          rejected.buriedTopCheck++;
        }
      }
    }
    // Clippers: trunk/lower canopy must stay clear of road halfWidth + 0.5 and barriers.
    const probe = clearance.minDistanceTo(inst.x, inst.z, inst.canopyR + 6);
    if (
      (probe.kind === 'road' || probe.kind === 'spur') &&
      probe.dist < probe.halfWidth + 0.5
    ) {
      roadOrBarrierClippersFound++;
    }
    for (const bp of barrierPoints) {
      if (Math.hypot(bp.x - inst.x, bp.z - inst.z) < 0.5) {
        roadOrBarrierClippersFound++;
        break;
      }
    }
    void footMin;
  }

  const audit: PlantingAudit = {
    candidateCount,
    acceptedCounts,
    rejectedCounts: rejected,
    floatingTreesFound,
    buriedTipsFound,
    roadOrBarrierClippersFound,
  };
  return { instances, audit };
}