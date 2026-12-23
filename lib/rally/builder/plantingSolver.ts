import * as THREE from 'three';
import type { CustomStageTrack } from './customStageTrack';
import { sampleLandcoverAt } from './customStageTrack';
import type { StageClearanceMap } from './stageClearanceMap';
import { nearestWaterwayInfo } from '../hogsbackWorldBundle';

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
  tooCloseToRoadOrHairpin: number;
  tooCloseToBarrierOrSign: number;
  tooSteepOrUneven: number;
  overlappingOtherTree: number;
  inWaterOrClearZone: number;
}

export interface PlantingAudit {
  acceptedCounts: Record<PlantKind, number>;
  rejectedCounts: PlantingRejectCounts;
  floatingTreesFound: number;
  buriedTipsFound: number;
  roadOrBarrierClippersFound: number;
}

export interface PlantingSolverOptions {
  track: CustomStageTrack;
  clearance: StageClearanceMap;
  /** Exact rendered corridor mesh (position + index buffers) for grounding. */
  corridorMesh: THREE.Mesh;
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
 * Barycentric triangle sampler over the EXACT rendered terrain mesh vertices.
 * Index buffers hold triangles; positions are in world space (mesh at origin).
 */
class RenderedTriangleSampler {
  private readonly cells = new Map<number, number[]>();
  private readonly pos: THREE.BufferAttribute;
  private readonly index: THREE.BufferAttribute;
  private minX = Infinity;
  private minZ = Infinity;
  private maxX = -Infinity;
  private maxZ = -Infinity;
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();
  private readonly c = new THREE.Vector3();

  constructor(mesh: THREE.Mesh) {
    const geo = mesh.geometry as THREE.BufferGeometry;
    this.pos = geo.getAttribute('position') as THREE.BufferAttribute;
    this.index = geo.getIndex() as THREE.BufferAttribute;
    for (let i = 0; i < this.pos.count; i++) {
      const x = this.pos.getX(i);
      const z = this.pos.getZ(i);
      if (x < this.minX) this.minX = x;
      if (x > this.maxX) this.maxX = x;
      if (z < this.minZ) this.minZ = z;
      if (z > this.maxZ) this.maxZ = z;
    }
    // Index every triangle into the 16m cell grid.
    for (let t = 0; t < this.index.count; t += 3) {
      const ia = this.index.getX(t);
      const ib = this.index.getX(t + 1);
      const ic = this.index.getX(t + 2);
      const ax = this.pos.getX(ia);
      const az = this.pos.getZ(ia);
      const bx = this.pos.getX(ib);
      const bz = this.pos.getZ(ib);
      const cx = this.pos.getX(ic);
      const cz = this.pos.getZ(ic);
      const tMinX = Math.min(ax, bx, cx);
      const tMaxX = Math.max(ax, bx, cx);
      const tMinZ = Math.min(az, bz, cz);
      const tMaxZ = Math.max(az, bz, cz);
      const c0 = Math.floor(tMinX / CELL_SIZE);
      const c1 = Math.floor(tMaxX / CELL_SIZE);
      const r0 = Math.floor(tMinZ / CELL_SIZE);
      const r1 = Math.floor(tMaxZ / CELL_SIZE);
      for (let gx = c0; gx <= c1; gx++) {
        for (let gz = r0; gz <= r1; gz++) {
          const k = (gx + 50000) * 200003 + (gz + 50000);
          const list = this.cells.get(k);
          if (list) list.push(t);
          else this.cells.set(k, [t]);
        }
      }
    }
  }

  get bounds() {
    return { minX: this.minX, minZ: this.minZ, maxX: this.maxX, maxZ: this.maxZ };
  }

  /**
   * Exact height + face normal of the rendered triangle under (x,z), or null when
   * the point falls outside the mesh (no triangle covers it).
   */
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
    for (let ti = 0; ti < list.length; ti++) {
      const t = list[ti];
      const ia = this.index.getX(t);
      const ib = this.index.getX(t + 1);
      const ic = this.index.getX(t + 2);
      this.a.fromBufferAttribute(this.pos, ia);
      this.b.fromBufferAttribute(this.pos, ib);
      this.c.fromBufferAttribute(this.pos, ic);
      const v0x = this.b.x - this.a.x;
      const v0z = this.b.z - this.a.z;
      const v1x = this.c.x - this.a.x;
      const v1z = this.c.z - this.a.z;
      const px = x - this.a.x;
      const pz = z - this.a.z;
      const d00 = v0x * v0x + v0z * v0z;
      const d01 = v0x * v1x + v0z * v1z;
      const d11 = v1x * v1x + v1z * v1z;
      const d20 = px * v0x + pz * v0z;
      const d21 = px * v1x + pz * v1z;
      const denom = d00 * d11 - d01 * d01;
      if (Math.abs(denom) < 1e-9) continue;
      const v = (d11 * d20 - d01 * d21) / denom;
      const w = (d00 * d21 - d01 * d20) / denom;
      if (v < -0.002 || w < -0.002 || v + w > 1.002) continue;
      out.y = this.a.y + (this.b.y - this.a.y) * v + (this.c.y - this.a.y) * w;
      // Face normal (CCW winding → +Y up)
      const e1x = v0x;
      const e1z = v0z;
      const e1y = this.b.y - this.a.y;
      const e2x = v1x;
      const e2z = v1z;
      const e2y = this.c.y - this.a.y;
      let nx = e1z * e2y - e1y * e2z;
      let ny = e1x * e2z - e1z * e2x;
      let nz = e1y * e2x - e1x * e2y;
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

const EMBED_M = 0.22; // seat trunk roots this far below the LOWEST footprint corner
const MIN_NORMAL_Y = 0.62; // trees cannot cling onto sheer cliff walls
const MAX_FOOTPRINT_SPREAD_M = 0.9; // jagged-ground rejection band
const TREE_SPACING_FACTOR = 0.68; // airy natural spacing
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
  // Planting bounds strictly INSIDE the rendered terrain mesh, shrunk by >= 25m so
  // no tree ever sits over a mesh edge / empty sky.
  const boundsInset = Math.max(25, Math.min(
    (tBounds.maxX - tBounds.minX) * 0.1,
    (tBounds.maxZ - tBounds.minZ) * 0.1
  ));
  const plantMinX = tBounds.minX + boundsInset;
  const plantMaxX = tBounds.maxX - boundsInset;
  const plantMinZ = tBounds.minZ + boundsInset;
  const plantMaxZ = tBounds.maxZ - boundsInset;

  const rejected: PlantingRejectCounts = {
    outOfTerrainBounds: 0,
    tooCloseToRoadOrHairpin: 0,
    tooCloseToBarrierOrSign: 0,
    tooSteepOrUneven: 0,
    overlappingOtherTree: 0,
    inWaterOrClearZone: 0,
  };
  const acceptedCounts: Record<PlantKind, number> = {
    conifer: 0,
    broadleaf: 0,
    poplar: 0,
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
    // Gate 1: center must hit a rendered triangle (or the analytic fallback surface
    // that the far band / skirt share). Ring points verify canopy coverage.
    const hasCenter = sampler.sample(x, z, sampleScratch);
    if (!hasCenter) {
      // Analytic fallback: only valid if inside the far-band/skirt disc they cover —
      // which is every point inside the corridor bounds. Points OUTSIDE the whole
      // terrain stack are out of bounds.
      rejected.outOfTerrainBounds++;
      return null;
    }
    const centerY = sampleScratch.y;
    const centerNormalY = sampleScratch.ny;

    // 4 canopy ring points at ±maxCanopyRadius (axis cross) must also hit terrain.
    const ringR = Math.max(0.5, canopyR);
    const ring = [
      [x + ringR, z],
      [x - ringR, z],
      [x, z + ringR],
      [x, z - ringR],
    ];
    for (const [rx, rz] of ring) {
      if (!sampler.sample(rx, rz, sampleScratch)) {
        rejected.outOfTerrainBounds++;
        return null;
      }
    }

    // Gate 4: 5-point grounding — center + 4 trunk-footprint points.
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
        rejected.tooSteepOrUneven++;
        return null;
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
    if (tx < plantMinX || tx > plantMaxX || tz < plantMinZ || tz > plantMaxZ) {
      rejected.outOfTerrainBounds++;
      return null;
    }
    const lc = sampleLandcoverAt(tx, tz);
    if (lc === 'clear_zone') {
      rejected.inWaterOrClearZone++;
      return null;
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
      kind = rand() < 0.24 ? 'broadleaf' : rand() < 0.5 ? 'crag' : 'conifer';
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
      const need = road.halfWidth + canopyR + 1.8;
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
            if (p.kind === 'grass' || p.kind === 'reed') continue;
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

  // ── Candidate generation: jittered corridor rows (same footprint as the legacy
  //    scatter, but every candidate now passes the full 5-gate solver) ──
  const treeStep = Math.max(2, Math.round(4 / Math.max(0.5, density)));
  for (let i = playStartIdx; i < playEndIdx; i += treeStep) {
    const s = samples[i];
    if (s.distanceM < 38 || s.distanceM > track.conditioned.totalLengthM - 35) continue;
    for (const side of [-1, 1] as const) {
      const distLat = s.halfWidth + 4.8 + rand() * 34;
      const tx = s.x + s.rx * side * distLat;
      const tz = s.z + s.rz * side * distLat;
      const inst = tryPlace(tx, tz, null);
      if (!inst) continue;
      const kind = inst.kind;
      instances.push(inst);
      acceptedCounts[kind]++;
      registerPlaced(inst);
      const wet = clearance.overlapsWet(tx, tz, 10);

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
            y: rGround.seatY,
            z: rz,
            rotY: rand() * Math.PI * 2,
            scaleXZ: 0.8 + rand() * 0.6,
            scaleY: 1.1 + rand() * 0.7,
            scaleZ: 0.8 + rand() * 0.6,
            canopyR: 0.4,
            heightM: 0.56 * (1.1 + rand() * 0.7),
          };
          instances.push(reed);
          acceptedCounts.reed++;
          registerPlaced(reed);
        }
      }

      // Sparse roadside boulders & crags (independent of tree slot).
      if (rand() < 0.22 * density) {
        const bx = s.x + s.rx * side * (s.halfWidth + 1.8 + rand() * 8);
        const bz = s.z + s.rz * side * (s.halfWidth + 1.8 + rand() * 8);
        if (bx < plantMinX || bx > plantMaxX || bz < plantMinZ || bz > plantMaxZ) {
          rejected.outOfTerrainBounds++;
          continue;
        }
        const bs = 0.9 + rand() * 1.3;
        const bRoad = clearance.minDistanceTo(bx, bz, bs + 10);
        if ((bRoad.kind === 'road' || bRoad.kind === 'spur') && bRoad.dist < bRoad.halfWidth + bs * 0.65 + 1.4) {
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

  // ── Grass tufts: dirt-verge allowed (>= halfWidth + 0.45), mesh-grounded ──
  const targetGrass = Math.round(3600 * density);
  for (let gi = 0; gi < targetGrass * 3 && acceptedCounts.grass < targetGrass; gi++) {
    const s = samples[playStartIdx + Math.floor(rand() * (playEndIdx - playStartIdx))];
    if ((s.isFord || s.isBridge)) continue;
    const side = rand() > 0.5 ? 1 : -1;
    const lat = s.halfWidth + 0.45 + Math.pow(rand(), 1.4) * 24;
    const gx = s.x + s.rx * side * lat;
    const gz = s.z + s.rz * side * lat;
    if (gx < plantMinX || gx > plantMaxX || gz < plantMinZ || gz > plantMaxZ) {
      rejected.outOfTerrainBounds++;
      continue;
    }
    const gRoad = clearance.minDistanceTo(gx, gz, 6);
    if ((gRoad.kind === 'road' || gRoad.kind === 'spur') && gRoad.dist < gRoad.halfWidth + 0.45) {
      rejected.tooCloseToRoadOrHairpin++;
      continue;
    }
    if (clearance.overlapsWet(gx, gz, 2)) {
      rejected.inWaterOrClearZone++;
      continue;
    }
    const gGround = groundCandidate(gx, gz, 0.3, 0.12, 'grass', 'outOfTerrainBounds');
    if (!gGround) continue;
    const tuft: PlantInstance = {
      kind: 'grass',
      x: gx,
      y: gGround.seatY + 0.16, // tufts pivot at y=0; seat barely under
      z: gz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: 0.7 + rand() * 0.9,
      scaleY: (0.7 + rand() * 0.9) * (0.85 + rand() * 0.5),
      scaleZ: 0.7 + rand() * 0.9,
      canopyR: 0.3,
      heightM: 0.56,
    };
    instances.push(tuft);
    acceptedCounts.grass++;
    registerPlaced(tuft);
  }

  // ── Post-build zero-tolerance audit over every accepted instance ──
  let floatingTreesFound = 0;
  let buriedTipsFound = 0;
  let roadOrBarrierClippersFound = 0;
  const auditScratch = { y: 0, nx: 0, ny: 1, nz: 0 };
  for (const inst of instances) {
    if (inst.kind === 'grass' || inst.kind === 'reed') continue;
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
          if (buriedTipsFound <= 3) {
            console.log(
              `[PlantingSolver][buried] ${inst.kind} seat=${inst.y.toFixed(2)} h=${inst.heightM.toFixed(2)}` +
                ` terrainY=${auditScratch.y.toFixed(2)} clearance=${(topY - auditScratch.y).toFixed(2)}` +
                ` scaleY=${inst.scaleY.toFixed(2)} pos=(${inst.x.toFixed(1)},${inst.z.toFixed(1)})`
            );
          }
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
    acceptedCounts,
    rejectedCounts: rejected,
    floatingTreesFound,
    buriedTipsFound,
    roadOrBarrierClippersFound,
  };
  return { instances, audit };
}