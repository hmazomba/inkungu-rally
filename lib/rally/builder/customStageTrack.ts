import * as THREE from 'three';
import type { BiomeKind, GraphSurface } from '../hogsbackWorldBundle';
import { queryBiomeAt } from '../hogsbackWorldBundle';
import type { TrackSample } from '../trackSpline';
import type { PaceNote, StageId } from '../types';
import type { KatbergBlendedSurface, KatbergSectorSpec, BlindCrestSpec } from '../stages/katbergTimberRun';
import type { ConditionedStageSpline, ConditionedSample } from './rallySplineConditioner';
import type { CustomStageRecipe } from './customStageStore';
import { STYLE_PRESETS } from './customStageStore';
import { computeRallyRoute } from './rallyPathRouter';
import { conditionRallySpline } from './rallySplineConditioner';

export function sampleLandcoverAt(x: number, z: number): BiomeKind | 'open' {
  return queryBiomeAt(x, z);
}

function surfaceToBlended(surface: GraphSurface, roadRoughMin: number): KatbergBlendedSurface {
  switch (surface) {
    case 'asphalt':
      return {
        lateralGrip: 1.18,
        rollingDrag: 0.008,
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
        lateralGrip: 0.96,
        rollingDrag: 0.015,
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
        lateralGrip: 0.76,
        rollingDrag: 0.026,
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
        rollingDrag: 0.021,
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
  private readonly _projOut = {
    index: 0,
    t: 0,
    lateral: 0,
    distSq: 0,
    sample: null as unknown as TrackSample,
  };
  private readonly _terrainOut = { height: 0, roadDist: 0 };
  private readonly roadRoughMin: number;

  // Spatial bucket index for fast O(1) getTerrainHeight lookups
  private readonly spatialBuckets = new Map<string, number[]>();
  private readonly BUCKET_SIZE = 28;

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
        lateralGrip: 1.08,
        rollingDrag: 0.01,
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
    const clamped = THREE.MathUtils.clamp(distanceM, 0, this.totalDistanceM);
    const fIdx = (clamped / Math.max(0.01, this.totalDistanceM)) * (this.samples.length - 1);
    const i0 = Math.floor(fIdx);
    const i1 = Math.min(this.samples.length - 1, i0 + 1);
    const a = this.samples[i0];
    if (i0 === i1) return a;
    const b = this.samples[i1];
    const t = fIdx - i0;
    return {
      t: THREE.MathUtils.lerp(a.t, b.t, t),
      distance: clamped,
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
    const n = this.samples.length;
    let bestIdx = THREE.MathUtils.clamp(hintIdx, 0, n - 1);
    let bestDistSq = Infinity;

    const scanLo = Math.max(0, bestIdx - 28);
    const scanHi = Math.min(n - 1, bestIdx + 28);
    for (let i = scanLo; i <= scanHi; i++) {
      const p = this.samples[i].position;
      const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }

    if (bestDistSq > 36 * 36) {
      // Fallback spatial bucket scan
      const bx = Math.floor(x / this.BUCKET_SIZE);
      const bz = Math.floor(z / this.BUCKET_SIZE);
      for (let ox = -2; ox <= 2; ox++) {
        for (let oz = -2; oz <= 2; oz++) {
          const list = this.spatialBuckets.get(`${bx + ox},${bz + oz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const idx = list[k];
            const p = this.samples[idx].position;
            const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
            if (d2 < bestDistSq) {
              bestDistSq = d2;
              bestIdx = idx;
            }
          }
        }
      }
    }
    if (bestDistSq > 110 * 110) {
      for (let i = 0; i < n; i += 4) {
        const p = this.samples[i].position;
        const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    const s = this.samples[bestIdx];
    const dx = x - s.position.x;
    const dz = z - s.position.z;
    const lateral = dx * s.right.x + dz * s.right.z;

    this._projOut.index = bestIdx;
    this._projOut.t = s.t;
    this._projOut.lateral = lateral;
    this._projOut.distSq = bestDistSq;
    this._projOut.sample = s;
    return this._projOut;
  }

  private sampleNearestForTerrain(x: number, z: number): { idx: number; dist: number; lat: number } {
    const bx = Math.floor(x / this.BUCKET_SIZE);
    const bz = Math.floor(z / this.BUCKET_SIZE);
    let bestIdx = -1;
    let bestD2 = Infinity;

    for (let ring = 0; ring <= 2; ring++) {
      for (let ox = -ring; ox <= ring; ox++) {
        for (let oz = -ring; oz <= ring; oz++) {
          if (Math.max(Math.abs(ox), Math.abs(oz)) !== ring) continue;
          const list = this.spatialBuckets.get(`${bx + ox},${bz + oz}`);
          if (!list) continue;
          for (let k = 0; k < list.length; k++) {
            const idx = list[k];
            const p = this.playSamples[idx];
            const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestIdx = idx;
            }
          }
        }
      }
      if (bestIdx >= 0 && bestD2 < (ring + 1) * this.BUCKET_SIZE * this.BUCKET_SIZE * 1.2) break;
    }

    if (bestIdx < 0) {
      for (let i = 0; i < this.playSamples.length; i += 6) {
        const p = this.playSamples[i];
        const d2 = (x - p.x) ** 2 + (z - p.z) ** 2;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = i;
        }
      }
    }
    const s = this.playSamples[Math.max(0, bestIdx)];
    const lat = (x - s.x) * s.rx + (z - s.z) * s.rz;
    return { idx: Math.max(0, bestIdx), dist: Math.sqrt(bestD2), lat };
  }

  getTerrainHeight(x: number, z: number, includeRoadTrench = false, hintIdx?: number): { height: number; roadDist: number } {
    const nearest =
      hintIdx !== undefined && hintIdx >= 0 && hintIdx < this.playSamples.length
        ? (() => {
            const p = this.projectXZ(x, z, hintIdx);
            return { idx: p.index, dist: Math.abs(p.lateral), lat: p.lateral };
          })()
        : this.sampleNearestForTerrain(x, z);

    const s = this.playSamples[nearest.idx];
    const halfW = s.halfWidth;
    const roadDist = nearest.dist;

    // Gentle rolling Amathole hillside undulation strictly outside the shoulder.
    // Long-wavelength dominant; the 0.041 ripples read as terrain noise up close,
    // so they are attenuated hard (was 1.15 full-weight — the "polygonal weirdness").
    const noise =
      Math.sin(x * 0.017 + 0.4) * Math.cos(z * 0.015 - 0.3) * 3.4 +
      Math.sin((x + z) * 0.041) * 0.32 +
      Math.cos((x - z) * 0.008) * 9.5;

    // Cross-slope mountain tilt (rise on +right side slightly, fall into valley on -right).
    // Softened from 0.14: a 0.085 gradient stays mountainous but stops reading as a
    // cliff lip right at the shoulder. Cubic knee keeps the first metres off the
    // road feather-soft, then it linearizes into the hillside.
    const latOff = Math.max(0, Math.abs(nearest.lat) - halfW);
    const slopeMag = Math.min(1, latOff / 26);
    const crossSlopeRaw = latOff * (0.02 + 0.065 * slopeMag * slopeMag * (3 - 2 * slopeMag));
    const crossSlope =
      Math.sign(nearest.lat) * THREE.MathUtils.clamp(crossSlopeRaw, 0, 22);
    const blend = THREE.MathUtils.smoothstep(roadDist, halfW + 0.1, halfW + 0.75);
    let h = s.y + blend * (crossSlope + noise * 0.65 * THREE.MathUtils.smoothstep(roadDist, halfW + 1.5, halfW + 14));

    if (includeRoadTrench) {
      // Skip riverbed trench under bridge decks so elevated bridges never dip
      if (!s.isBridge) {
        const trenchFade = 1 - THREE.MathUtils.smoothstep(roadDist, halfW + 0.25, halfW + 1.05);
        h = THREE.MathUtils.lerp(h, s.y - 0.16, trenchFade);
      } else {
        const bridgeDrop = 1 - THREE.MathUtils.smoothstep(roadDist, halfW + 0.2, halfW + 1.8);
        h = THREE.MathUtils.lerp(h, s.y - 1.65, bridgeDrop);
      }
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
    const sample = this.playSamples[Math.min(this.playSamples.length - 1, Math.max(0, p.index))];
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

  getBackAndTailCounts() {
    return { back: 0, tail: 0 };
  }
}
