import * as THREE from 'three';
import type { BiomeKind, GraphSurface } from '../hogsbackWorldBundle.ts';
import { queryBiomeAt } from '../hogsbackWorldBundle.ts';
import type { TrackSample } from '../trackSpline.ts';
import type { PaceNote, StageId } from '../types.ts';
import type { KatbergBlendedSurface, KatbergSectorSpec, BlindCrestSpec } from '../stages/katbergTimberRun.ts';
import type { ConditionedStageSpline, ConditionedSample } from './rallySplineConditioner.ts';
import type { CustomStageRecipe } from './customStageStore.ts';
import { STYLE_PRESETS } from './customStageStore.ts';
import { computeRallyRoute } from './rallyPathRouter.ts';
import { conditionRallySpline } from './rallySplineConditioner.ts';
import { ROAD_TERRAIN_RECESS_M, ROAD_TERRAIN_RECESS_PAD_M } from '../rendering/RoadAndShoulderBuilder.ts';

export function sampleLandcoverAt(x: number, z: number): BiomeKind | 'open' {
  return queryBiomeAt(x, z);
}

/** Deterministic smooth value noise (no Math.abs razor spikes). */
function hash2D(ix: number, iz: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

/** Continuous multi-octave fBm in [-1, 1] for rounded Afromontane hills. */
export function fbm2D(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += (smoothNoise2D(x * freq, z * freq) * 2 - 1) * amp;
    norm += amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0;
}

function surfaceToBlended(surface: GraphSurface, roadRoughMin: number): KatbergBlendedSurface {
  switch (surface) {
    case 'asphalt':
      return {
        lateralGrip: 1.04,
        rollingDrag: 0.22,
        // Small suspension-visual amplitude (physics chassis spring reads this; ~5mm heave band)
        visualRoughness: 0.1,
        roughnessMapValue: 0.72,
        bumpScale: 0.025,
        activeKey: 'gravel',
        label: 'Tarmac Pass',
        wetMudWeight: 0,
        dustTintHex: 0x9ca3af,
      };
    case 'gravel':
      return {
        lateralGrip: 0.94,
        rollingDrag: 0.52,
        visualRoughness: 0.42,
        roughnessMapValue: 0.88,
        bumpScale: 0.06,
        activeKey: 'gravel',
        label: 'Gravel Flow',
        wetMudWeight: 0,
        dustTintHex: 0xc29e70,
      };
    case 'wet_mud':
      return {
        lateralGrip: 0.66,
        rollingDrag: 1.1,
        visualRoughness: 0.42,
        roughnessMapValue: 0.42,
        bumpScale: 0.05,
        activeKey: 'wet_mud',
        label: 'River Ford',
        wetMudWeight: 1.0,
        dustTintHex: 0x6b5a45,
      };
    default:
      return {
        lateralGrip: 0.88,
        rollingDrag: 0.45,
        visualRoughness: 0.5,
        roughnessMapValue: 0.94,
        bumpScale: 0.08,
        activeKey: 'clay',
        label: 'Forest Soil',
        wetMudWeight: 0.12,
        dustTintHex: 0x9a754c,
      };
  }
}

/**
 * Single-source-of-truth runtime track built from a conditioned OSM rally spline.
 * Implements the exact KatbergTrack contract consumed by physics.ts, offRoadRecovery.ts,
 * radarMinimap.ts, rallySignage.ts, replay.ts, rewind.ts, and RallyViewport.tsx.
 */
export class CustomStageTrack {
  readonly stageId: StageId = 'custom-osm-stage';
  readonly isCustomStage = true as const;
  readonly reversed = false;
  readonly recipe: CustomStageRecipe;
  readonly conditioned: ConditionedStageSpline;
  readonly totalDistanceM: number;
  readonly totalWorldLength: number;
  readonly splitDistancesM: readonly number[];
  // Must match the physics chassis spring scale (CHASSIS_SPRING_K = 180); a value of
  // 1.0 made the visual suspension so soft it pinned against its travel clamps.
  readonly suspensionStiffness = 180.0;
  readonly includeBuildingsOrHouses = false as const;

  readonly curve: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly sampleStep: number;
  readonly paceNotes: PaceNote[];
  readonly blindCrestDistancesM: readonly BlindCrestSpec[];
  readonly sectors: readonly KatbergSectorSpec[];

  readonly minimapControlPoints: readonly (readonly [number, number, number])[];
  readonly minimapBoundsXZ: { minX: number; maxX: number; minZ: number; maxZ: number };

  private readonly sampleElevM: number[] = [];
  private readonly playSamples: ConditionedSample[];
  /** Dense (~1m) arc-length resample of this.curve — the continuous elevation source. */
  private readonly resampled: TrackSample[] = [];
  /** Mean arc-length spacing of `resampled` in source distanceM units. */
  private resampleStepM = 1;
  private readonly _projOut = {
    index: 0,
    t: 0,
    lateral: 0,
    distSq: 0,
    sample: null as unknown as TrackSample,
  };
  private readonly _terrainOut = { height: 0, roadDist: 0 };
  private readonly roadRoughMin: number;

  // Spatial bucket index for fast O(1) projectInternal lookups
  private readonly spatialBuckets = new Map<string, number[]>();
  private readonly BUCKET_SIZE = 28;
  // Spatial-hashed IDW road-elevation grid (cellSize = 25m, R = 55m, w = 1/(dist+2.5)^2.4)
  private readonly idwCellSize = 25;
  private readonly idwBuckets = new Map<number, number[]>();
  // Coarse regional elevation grid (cellSize = 90m) so natural rolling hills follow long climbs smoothly
  private readonly regionalCellSize = 90;
  private readonly regionalBuckets = new Map<number, number[]>();
  private stageBaseY = 1.8;
  private stageMinY = 0;
  private stageMaxY = 10;

  constructor(recipe: CustomStageRecipe, preConditioned?: ConditionedStageSpline) {
    this.recipe = recipe;
    const style = STYLE_PRESETS[recipe.stylePreset] ?? STYLE_PRESETS.golden_clay;
    this.roadRoughMin = style.roadRoughnessMin;

    if (preConditioned) {
      this.conditioned = preConditioned;
    } else {
      const routed = computeRallyRoute(recipe.start, recipe.end, recipe.waypoints, recipe.routeProfile);
      if (!routed) {
        throw new Error(`Unable to route custom stage "${recipe.name}"`);
      }
      this.conditioned = conditionRallySpline(routed, recipe.smoothing);
    }

    const cond = this.conditioned;
    this.playSamples = cond.samples.slice(cond.playStartIdx, cond.playEndIdx + 1);
    this.totalDistanceM = cond.totalLengthM;
    this.totalWorldLength = cond.totalLengthM;
    this.splitDistancesM = cond.splitDistancesM;
    this.paceNotes = cond.paceNotes;
    this.sampleStep = this.playSamples.length > 1
      ? Math.max(1, this.playSamples[1].distanceM - this.playSamples[0].distanceM)
      : 2.8;

    const curvePts: THREE.Vector3[] = [];
    for (let i = 0; i < this.playSamples.length; i++) {
      const cs = this.playSamples[i];
      const pos = new THREE.Vector3(cs.x, cs.y, cs.z);
      const tangent = new THREE.Vector3(cs.tx, cs.ty, cs.tz).normalize();
      const right = new THREE.Vector3(cs.rx, 0, cs.rz).normalize();
      const dist = Math.max(0, cs.distanceM);

      this.samples.push({
        t: i / Math.max(1, this.playSamples.length - 1),
        distance: dist,
        position: pos,
        tangent,
        right,
        curvature: cs.curvature,
        width: cs.halfWidth * 2,
        elevationM: cs.elevM,
        surface: cs.isFord ? 'water_drift' : cs.surface === 'asphalt' || cs.surface === 'gravel' ? 'dry_clay' : 'mossy_stone',
        zone: cs.isFord ? 'drift' : cs.elevM > 1180 ? 'plateau' : 'forest',
      });
      this.sampleElevM.push(cs.elevM);
      if (i % 2 === 0 || i === this.playSamples.length - 1) {
        curvePts.push(pos);
      }

      const bx = Math.floor(cs.x / this.BUCKET_SIZE);
      const bz = Math.floor(cs.z / this.BUCKET_SIZE);
      const key = `${bx},${bz}`;
      let list = this.spatialBuckets.get(key);
      if (!list) {
        list = [];
        this.spatialBuckets.set(key, list);
      }
      list.push(i);
    }

    this.curve = new THREE.CatmullRomCurve3(curvePts, false, 'centripetal', 0.5);

    // Uniform arc-length resample of the SAME CatmullRom curve the dresser ribbon is
    // built from. The raw play-sample polyline has non-uniform chord spacing (0.2–9.4m,
    // p99=7.4m through corners): linear interpolation along it kinks at every sample
    // seam (measured up to 14.6cm per 5mm of travel → a visible hop even at 5 km/h
    // crawl). The curve itself is C1-smooth (≤0.05cm per 5mm). Baking dense
    // arc-length samples here gives projectXZ/getTerrainHeight a continuous elevation
    // source with no seams.
    //
    // distanceM keeps the SOURCE play-sample arc coordinate (not curve arc length) so
    // getLocalWater/ford distances and the HUD stage progress stay aligned with the
    // conditioned spline the ribbon and splits are measured on.
    const RESAMPLE_STEP_M = 1.0;
    const resampleCount = Math.max(2, Math.ceil(this.totalDistanceM / RESAMPLE_STEP_M));
    const srcFirst = this.playSamples[0].distanceM;
    const srcLast = this.playSamples[this.playSamples.length - 1].distanceM;
    this.resampled = [];
    for (let i = 0; i <= resampleCount; i++) {
      const u = Math.min(1, i / resampleCount);
      const pos = this.curve.getPointAt(u);
      const tangent = this.curve.getTangentAt(u).normalize();
      const distanceM = srcFirst + u * (srcLast - srcFirst);
      const srcIdx = THREE.MathUtils.clamp(
        Math.round((distanceM - srcFirst) / Math.max(0.01, this.sampleStep)),
        0,
        this.playSamples.length - 1
      );
      const cs = this.playSamples[srcIdx];
      const right = new THREE.Vector3(cs.rx, 0, cs.rz).normalize();
      this.resampled.push({
        t: u,
        distance: distanceM,
        position: pos,
        tangent,
        right,
        curvature: cs.curvature,
        width: cs.halfWidth * 2,
        elevationM: cs.elevM,
        surface: cs.isFord ? 'water_drift' : cs.surface === 'asphalt' || cs.surface === 'gravel' ? 'dry_clay' : 'mossy_stone',
        zone: cs.isFord ? 'drift' : cs.elevM > 1180 ? 'plateau' : 'forest',
      });
    }
    this.resampleStepM = (srcLast - srcFirst) / resampleCount;

    // Populate spatial-hashed IDW road-elevation buckets (every ~2m along the dense spline)
    // and coarse regional elevation trend buckets (every ~20m) so hills never form 250m cliffs
    let sLo = Infinity;
    let sHi = -Infinity;
    let sSum = 0;
    for (let i = 0; i < this.resampled.length; i += 2) {
      const rp = this.resampled[i].position;
      if (rp.y < sLo) sLo = rp.y;
      if (rp.y > sHi) sHi = rp.y;
      sSum += rp.y;
      const gx = Math.floor(rp.x / this.idwCellSize);
      const gz = Math.floor(rp.z / this.idwCellSize);
      const key = (gx + 50000) * 100003 + (gz + 50000);
      const list = this.idwBuckets.get(key);
      if (list) list.push(i);
      else this.idwBuckets.set(key, [i]);

      if (i % 18 === 0) {
        const rx = Math.floor(rp.x / this.regionalCellSize);
        const rz = Math.floor(rp.z / this.regionalCellSize);
        const rKey = (rx + 50000) * 100003 + (rz + 50000);
        const rList = this.regionalBuckets.get(rKey);
        if (rList) rList.push(i);
        else this.regionalBuckets.set(rKey, [i]);
      }
    }
    const sampleCountHalf = Math.max(1, Math.ceil(this.resampled.length / 2));
    this.stageMinY = Number.isFinite(sLo) ? sLo : 0;
    this.stageMaxY = Number.isFinite(sHi) ? sHi : 10;
    this.stageBaseY = sSum / sampleCountHalf;

    // Detect minor blind crests for signage
    const crests: BlindCrestSpec[] = [];
    for (let i = 10; i < this.playSamples.length - 10; i++) {
      const gPrev = this.playSamples[i - 4].grade;
      const gNext = this.playSamples[i + 4].grade;
      if (gPrev > 0.055 && gNext < -0.025) {
        if (!crests.some((c) => Math.abs(c.distanceM - this.playSamples[i].distanceM) < 220)) {
          crests.push({
            distanceM: Math.round(this.playSamples[i].distanceM),
            verticalCurvature: Math.max(0.01, gPrev - gNext),
            heightM: Math.round(this.playSamples[i].elevM),
          });
        }
      }
    }
    this.blindCrestDistancesM = crests;

    // Build sector descriptors aligned with splitDistancesM
    const sectorBounds = [0, ...cond.splitDistancesM, this.totalDistanceM];
    this.sectors = sectorBounds.slice(0, -1).map((startM, idx) => ({
      index: idx + 1,
      id: `custom-s${idx + 1}`,
      label: idx === 0 ? `${recipe.name} · S1` : `Sector ${idx + 1}`,
      startM,
      endM: sectorBounds[idx + 1],
      surface: 'loose_gravel',
      forestDensity: 0.72,
    })) as unknown as KatbergSectorSpec[];

    // Downsampled minimap control points
    const step = Math.max(1, Math.floor(this.playSamples.length / 90));
    const miniPts: [number, number, number][] = [];
    for (let i = 0; i < this.playSamples.length; i += step) {
      const s = this.playSamples[i];
      miniPts.push([s.x, s.y, s.z]);
    }
    const last = this.playSamples[this.playSamples.length - 1];
    miniPts.push([last.x, last.y, last.z]);
    this.minimapControlPoints = miniPts;
    this.minimapBoundsXZ = cond.boundsXZ;
  }

  getSectorAt(distanceM: number): KatbergSectorSpec {
    for (const s of this.sectors) {
      if (distanceM <= s.endM) return s;
    }
    return this.sectors[this.sectors.length - 1];
  }

  getBankAngleAt(distanceM: number): number {
    const idx = THREE.MathUtils.clamp(
      Math.round(distanceM / this.sampleStep),
      0,
      this.playSamples.length - 1
    );
    return this.playSamples[idx].bankAngle;
  }

  getWetMudWeightAt(distanceM: number): number {
    const idx = THREE.MathUtils.clamp(
      Math.round(distanceM / this.sampleStep),
      0,
      this.playSamples.length - 1
    );
    if (this.playSamples[idx].isFord) return 1.0;
    return this.playSamples[idx].surface === 'wet_mud' ? 0.8 : 0;
  }

  getBlendedSurfaceAt(distanceM: number): KatbergBlendedSurface {
    const idx = THREE.MathUtils.clamp(
      Math.round(distanceM / this.sampleStep),
      0,
      this.playSamples.length - 1
    );
    const s = this.playSamples[idx];
    if (s.isBridge) {
      return {
        lateralGrip: 1.0,
        rollingDrag: 0.24,
        visualRoughness: 0.14,
        roughnessMapValue: 0.78,
        bumpScale: 0.03,
        activeKey: 'gravel',
        label: 'Bridge Deck',
        wetMudWeight: 0,
        dustTintHex: 0x9ca3af,
      };
    }
    return surfaceToBlended(s.isFord ? 'wet_mud' : s.surface, this.roadRoughMin);
  }

  getSampleAtDistance(distanceM: number): TrackSample {
    const srcFirst = this.playSamples[0].distanceM;
    const srcLast = this.playSamples[this.playSamples.length - 1].distanceM;
    // Map source distance → curve parameter u (identical mapping used to bake
    // `resampled`), then interpolate between the two bracketing dense samples.
    const u = THREE.MathUtils.clamp((distanceM - srcFirst) / Math.max(0.01, srcLast - srcFirst), 0, 1);
    const n = this.resampled.length;
    const fIdx = u * (n - 1);
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(n - 1, i0 + 1);
    const a = this.resampled[i0];
    if (i0 === i1) return a;
    const b = this.resampled[i1];
    const t = fIdx - i0;
    return {
      t: THREE.MathUtils.lerp(a.t, b.t, t),
      distance: distanceM,
      position: a.position.clone().lerp(b.position, t),
      tangent: a.tangent.clone().lerp(b.tangent, t).normalize(),
      right: a.right.clone().lerp(b.right, t).normalize(),
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, t),
      width: THREE.MathUtils.lerp(a.width, b.width, t),
      elevationM: THREE.MathUtils.lerp(a.elevationM, b.elevationM, t),
      surface: t < 0.5 ? a.surface : b.surface,
      zone: t < 0.5 ? a.zone : b.zone,
    };
  }

  projectXZ(x: number, z: number, hintIdx = 0) {
    const p = this.projectInternal(x, z, hintIdx);
    this._projOut.index = p.index;
    this._projOut.t = p.sample.t;
    this._projOut.lateral = p.lateral;
    this._projOut.distSq = p.distSq;
    this._projOut.sample = p.sample;
    return this._projOut;
  }

  /**
   * Non-aliasing internal projection: returns a FRESH interpolated result object so
   * nested calls (getTerrainSurface → getTerrainHeight ×3) never clobber a shared
   * scratch sample mid-expression. Allocates one small object per call — terrain
   * queries run a few hundred times per frame, far below GC pressure thresholds.
   */
  private projectInternal(x: number, z: number, hintIdx = 0) {
    const n = this.resampled.length;
    let bestIdx = THREE.MathUtils.clamp(Math.round(hintIdx), 0, n - 1);
    let bestDistSq = Infinity;

    // Local window: ±28 dense (~1m) resampled points ≈ ±28m along the stage.
    const scanLo = Math.max(0, bestIdx - 28);
    const scanHi = Math.min(n - 1, bestIdx + 28);
    for (let i = scanLo; i <= scanHi; i++) {
      const p = this.resampled[i].position;
      const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }

    if (bestDistSq > 36 * 36) {
      // Fallback spatial bucket scan (buckets are keyed on the raw playSamples;
      // map each hit to its bracketing dense resampled index).
      const srcSpan = Math.max(0.01, this.resampleStepM);
      const bx = Math.floor(x / this.BUCKET_SIZE);
      const bz = Math.floor(z / this.BUCKET_SIZE);
      for (let ox = -2; ox <= 2; ox++) {
        for (let oz = -2; oz <= 2; oz++) {
          const list = this.spatialBuckets.get(`${bx + ox},${bz + oz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const idx = list[k];
            const rsIdx = Math.min(
              n - 1,
              Math.max(0, Math.round((idx * this.sampleStep) / srcSpan))
            );
            const rs = this.resampled[rsIdx];
            const d2 = (x - rs.position.x) ** 2 + (z - rs.position.z) ** 2;
            if (d2 < bestDistSq) {
              bestDistSq = d2;
              bestIdx = rsIdx;
            }
          }
        }
      }
    }
    if (bestDistSq > 110 * 110) {
      for (let i = 0; i < n; i += 4) {
        const p = this.resampled[i].position;
        const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }
    // A tight local hit can still be the WRONG branch where the route doubles back
    // on itself (switchbacks put a later pass of the same road within metres of an
    // earlier one). Widen the window around the local hit and re-scan; the closest
    // point on the ENTIRE stage wins, so the terrain trench, road-distance blend and
    // physics ground always lock onto the road the car is actually driving on.
    {
      const widen = 160;
      const wLo = Math.max(0, bestIdx - widen);
      const wHi = Math.min(n - 1, bestIdx + widen);
      for (let i = wLo; i <= wHi; i++) {
        const p = this.resampled[i].position;
        const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    // Continuous projection onto the two dense resampled segments bracketing the
    // nearest point (Katberg _projectInternal pattern). The resampled polyline is a
    // ~1m arc-length resample of the same C1 CatmullRom curve the road ribbon is
    // built from, so interpolated position.y has NO sample-seam staircase — the old
    // versions (discrete nearest sample, then linear interp over the raw 0.2–9.4m
    // chord-spaced playSamples) both stepped the ground height at every seam and
    // hopped the car vertically even at crawl speed.
    const projectSeg = (iA: number, iB: number) => {
      const a = this.resampled[iA].position;
      const b = this.resampled[iB].position;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz || 1;
      const u = THREE.MathUtils.clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
      const px = a.x + abx * u;
      const pz = a.z + abz * u;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      return { iA, iB, u, d2 };
    };

    const segPrev = bestIdx > 0 ? projectSeg(bestIdx - 1, bestIdx) : null;
    const segNext = bestIdx < n - 1 ? projectSeg(bestIdx, bestIdx + 1) : null;
    const chosen =
      segPrev && segNext
        ? segPrev.d2 <= segNext.d2
          ? segPrev
          : segNext
        : segPrev || segNext || { iA: bestIdx, iB: bestIdx, u: 0, d2: bestDistSq };

    const sA = this.resampled[chosen.iA];
    const sB = this.resampled[chosen.iB];
    const u = chosen.u;
    // Fresh object every call: getTerrainSurface nests three getTerrainHeight calls
    // and a shared scratch sample would be clobbered mid-expression.
    const iS: TrackSample = {
      t: THREE.MathUtils.lerp(sA.t, sB.t, u),
      distance: THREE.MathUtils.lerp(sA.distance, sB.distance, u),
      position: new THREE.Vector3(
        THREE.MathUtils.lerp(sA.position.x, sB.position.x, u),
        THREE.MathUtils.lerp(sA.position.y, sB.position.y, u),
        THREE.MathUtils.lerp(sA.position.z, sB.position.z, u)
      ),
      tangent: sA.tangent.clone().lerp(sB.tangent, u).normalize(),
      right: sA.right.clone().lerp(sB.right, u).normalize(),
      curvature: THREE.MathUtils.lerp(sA.curvature, sB.curvature, u),
      width: THREE.MathUtils.lerp(sA.width, sB.width, u),
      elevationM: THREE.MathUtils.lerp(sA.elevationM, sB.elevationM, u),
      surface: u < 0.5 ? sA.surface : sB.surface,
      zone: u < 0.5 ? sA.zone : sB.zone,
    };

    const px = iS.position.x;
    const pz = iS.position.z;
    const lateral = (x - px) * iS.right.x + (z - pz) * iS.right.z;

    return {
      index: chosen.iA,
      t: iS.t,
      lateral,
      distSq: chosen.d2,
      sample: iS,
      // Source play-sample arc distance of the projection (for terrain-hint alignment)
      distanceM: iS.distance,
    };
  }

  /** Exposes stage world-space elevation band for horizon floor and audits. */
  getStageElevationBand(): { minY: number; maxY: number; baseY: number } {
    return { minY: this.stageMinY, maxY: this.stageMaxY, baseY: this.stageBaseY };
  }

  /**
   * Spatial-hashed IDW road elevation & nearest-road distance (cellSize = 25m, R = 55m,
   * weight w = 1 / Math.pow(dist + 2.5, 2.4)). Overlapping hairpins and adjacent legs
   * blend smoothly with zero height cliffs.
   */
  private sampleIdwRoad(x: number, z: number): {
    idwY: number;
    hasLocal: boolean;
    localBlend: number;
    nearestDist: number;
    nearestHalfW: number;
    nearestIsBridge: boolean;
    regionalY: number;
  } {
    const cs = this.idwCellSize;
    const cx = Math.floor(x / cs);
    const cz = Math.floor(z / cs);
    const R = 55;
    const rSq = R * R;
    const pad = Math.ceil(R / cs);
    let wSum = 0;
    let ySum = 0;
    let bestD2 = Infinity;
    let bestHalfW = 3.4;
    let bestIdx = 0;

    for (let gx = cx - pad; gx <= cx + pad; gx++) {
      for (let gz = cz - pad; gz <= cz + pad; gz++) {
        const list = this.idwBuckets.get((gx + 50000) * 100003 + (gz + 50000));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const ri = list[k];
          const s = this.resampled[ri];
          const dx = x - s.position.x;
          const dz = z - s.position.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD2) {
            bestD2 = d2;
            bestHalfW = s.width * 0.5;
            bestIdx = ri;
          }
          if (d2 <= rSq) {
            const d = Math.sqrt(d2);
            // Smooth compactly supported kernel: vanishes with zero derivative at d = R
            const taper = 1 - d / R;
            const w = (taper * taper) / Math.pow(d + 2.5, 2.4);
            wSum += w;
            ySum += s.position.y * w;
          }
        }
      }
    }

    // Coarse regional elevation trend (R = 360m) with smooth compact taper — NEVER jumps at bucket boundaries
    const rcs = this.regionalCellSize;
    const rcx = Math.floor(x / rcs);
    const rcz = Math.floor(z / rcs);
    const rRad = 360;
    const rRadSq = rRad * rRad;
    const rPad = Math.ceil(rRad / rcs);
    let rwSum = 0;
    let rySum = 0;
    for (let gx = rcx - rPad; gx <= rcx + rPad; gx++) {
      for (let gz = rcz - rPad; gz <= rcz + rPad; gz++) {
        const list = this.regionalBuckets.get((gx + 50000) * 100003 + (gz + 50000));
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const s = this.resampled[list[k]];
          const dx = x - s.position.x;
          const dz = z - s.position.z;
          const d2 = dx * dx + dz * dz;
          if (d2 >= rRadSq) continue;
          const d = Math.sqrt(d2);
          const taper = 1 - d / rRad;
          const w = (taper * taper) / Math.pow(d + 40, 1.5);
          rwSum += w;
          rySum += s.position.y * w;
        }
      }
    }
    // Smooth rational falloff to stageBaseY when infinitely far from the route (zero branch jumps)
    const basePrior = 0.0004;
    const coarseY = (rySum + this.stageBaseY * basePrior) / (rwSum + basePrior);

    const nearestDist = bestD2 < Infinity ? Math.sqrt(bestD2) : 9999;
    const hasLocal = wSum > 1e-10 && nearestDist < R;
    const idwY = hasLocal ? ySum / wSum : coarseY;
    // Continuous cross-fade between local road elevation and coarse regional elevation
    const localBlend = hasLocal ? 1 - THREE.MathUtils.smoothstep(nearestDist, 28, R) : 0;
    const regionalY = THREE.MathUtils.lerp(coarseY, idwY, localBlend);

    let nearestIsBridge = false;
    if (hasLocal) {
      const rs = this.resampled[bestIdx];
      const psIdx = THREE.MathUtils.clamp(
        Math.round((rs.distance - this.playSamples[0].distanceM) / Math.max(0.01, this.sampleStep)),
        0,
        this.playSamples.length - 1
      );
      nearestIsBridge = this.playSamples[psIdx].isBridge;
    }

    return {
      idwY,
      hasLocal,
      localBlend,
      nearestDist,
      nearestHalfW: bestHalfW,
      nearestIsBridge,
      regionalY,
    };
  }

  /**
   * Single continuous, tear-free world height function:
   * - ZERO sideSign (+1/-1) cliffs or Math.pow spikes.
   * - Smooth rounded Afromontane fBm hills blended into IDW road elevation via smoothstep.
   */
  getTerrainHeight(x: number, z: number, includeRoadTrench = false, hintIdx?: number): { height: number; roadDist: number } {
    // Smooth global Afromontane hills — zero sign flips, zero pyramid spikes
    const broadHills = fbm2D(x * 0.0014, z * 0.0014, 4) * 42;
    const midRolls = fbm2D(x * 0.0045, z * 0.0045, 3) * 14;
    const microRolls = fbm2D(x * 0.015, z * 0.015, 2) * 2.5;
    const hillOffset = broadHills + midRolls + microRolls;

    const idw = this.sampleIdwRoad(x, z);
    // Keep natural hills anchored smoothly to the local regional elevation (clamped inside stage band + margin)
    const naturalY = THREE.MathUtils.clamp(
      idw.regionalY + hillOffset,
      this.stageMinY - 28,
      this.stageMaxY + 48
    );

    if (!includeRoadTrench && idw.hasLocal && idw.nearestDist <= idw.nearestHalfW + 1.5) {
      // Exact continuous spline height for physics wheels on the road surface (zero vertical hop)
      const p = this.projectInternal(x, z, hintIdx ?? 0);
      const roadDist = Math.sqrt(Math.max(0, p.distSq));
      const halfW = p.sample.width * 0.5;
      const roadBlend = THREE.MathUtils.smoothstep(roadDist, halfW + 0.15, halfW + 1.5);
      const offBlend = THREE.MathUtils.smoothstep(roadDist, halfW + 0.65, halfW + 34.0);
      const offY = THREE.MathUtils.lerp(idw.idwY - ROAD_TERRAIN_RECESS_M, naturalY, offBlend);
      this._terrainOut.height = THREE.MathUtils.lerp(p.sample.position.y, offY, roadBlend);
      this._terrainOut.roadDist = roadDist;
      return this._terrainOut;
    }

    const halfW = idw.nearestHalfW;
    const roadDist = idw.nearestDist;
    // Blend smoothly from idwRoadY - ROAD_TERRAIN_RECESS_M across dist <= halfW + pad into naturalY over 34m
    const roadBaseY = idw.nearestIsBridge ? idw.idwY - 1.65 : idw.idwY - ROAD_TERRAIN_RECESS_M;
    const blend = idw.hasLocal
      ? THREE.MathUtils.smoothstep(roadDist, halfW + ROAD_TERRAIN_RECESS_PAD_M, Math.min(54, halfW + 34.0))
      : 1;
    let h = THREE.MathUtils.lerp(roadBaseY, naturalY, blend);

    // Extra safety recess directly under the road ribbon (prevents green slivers poking through shoulders)
    if (includeRoadTrench && idw.hasLocal && !idw.nearestIsBridge && roadDist <= halfW + 0.9) {
      const trench = 1 - THREE.MathUtils.smoothstep(roadDist, halfW + 0.45, halfW + 0.9);
      h = THREE.MathUtils.lerp(h, idw.idwY - (ROAD_TERRAIN_RECESS_M + 0.02), trench);
    }

    this._terrainOut.height = h;
    this._terrainOut.roadDist = roadDist;
    return this._terrainOut;
  }

  getTerrainSurface(x: number, z: number, outNormal: THREE.Vector3, hintIdx?: number): number {
    const eps = 1.0;
    const h0 = this.getTerrainHeight(x, z, false, hintIdx).height;
    const hx = this.getTerrainHeight(x + eps, z, false, hintIdx).height;
    const hz = this.getTerrainHeight(x, z + eps, false, hintIdx).height;
    outNormal.set(h0 - hx, eps, h0 - hz).normalize();
    return h0;
  }

  getLocalWater(x: number, z: number, hintIdx = 0): { surfaceY: number; groundY: number; depth: number; coverage: number } {
    const p = this.projectXZ(x, z, hintIdx);
    const psIdx = THREE.MathUtils.clamp(
      Math.round((p.sample.distance - this.playSamples[0].distanceM) / Math.max(0.01, this.sampleStep)),
      0,
      this.playSamples.length - 1
    );
    const sample = this.playSamples[psIdx];
    if (sample?.isBridge) {
      return { surfaceY: -999, groundY: p.sample.position.y - 1.6, depth: 0, coverage: 0 };
    }
    const d = p.sample.distance;
    let nearestFordDist = Infinity;
    for (let i = 0; i < this.conditioned.fordDistancesM.length; i++) {
      const fd = Math.abs(d - this.conditioned.fordDistancesM[i]);
      if (fd < nearestFordDist) nearestFordDist = fd;
    }
    const groundY = p.sample.position.y + 0.04;
    const inBand = nearestFordDist < 12 && Math.abs(p.lateral) < p.sample.width * 0.5 * 1.45;
    if (!inBand) {
      return { surfaceY: -999, groundY, depth: 0, coverage: 0 };
    }
    const coverage = 1 - THREE.MathUtils.smoothstep(nearestFordDist, 6, 12);
    const depth = 0.14 * coverage;
    return {
      surfaceY: groundY + depth,
      groundY,
      depth,
      coverage,
    };
  }

  isFordDeck(x: number, z: number): boolean {
    return this.getLocalWater(x, z).coverage > 0.15;
  }

  isRoadsidePositionClear(x: number, z: number, minPad = 0.8): boolean {
    const p = this.projectXZ(x, z);
    return Math.abs(p.lateral) > p.sample.width * 0.5 + minPad;
  }

  /**
   * Dense ~1m arc-length resample of the same CatmullRom curve the road ribbon and
   * physics projection use. Read-only access for build-time systems (PlantingSolver,
   * StageClearanceMap) that need the WHOLE-stage spline — every leg of every hairpin —
   * instead of a locally-hinted projection.
   */
  getResampledSpline(): readonly TrackSample[] {
    return this.resampled;
  }

  getResampleStepM(): number {
    return this.resampleStepM;
  }

  getBackAndTailCounts() {
    return { back: 0, tail: 0 };
  }
}
