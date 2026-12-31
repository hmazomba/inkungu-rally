import * as THREE from 'three';
import type { PaceNote, StageZone, SurfaceType } from './types.ts';
import type { LocalWater } from './water.ts';
import { FORD, fordWeight } from './water.ts';
import { HOGSBACK_STAGE_CONTROL_POINTS } from './hogsbackOsmData.ts';

export interface TrackSample {
  t: number;
  distance: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  width: number;
  elevationM: number;
  zone: StageZone;
  surface: SurfaceType;
  curvature: number;
}

function hash2D(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, z: number): number {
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

export function fbm2D(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, z * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return value;
}

export interface RiverCrossSection {
  waterY: number;
  halfWidth: number;
  bankBlend: number;
  depth: number;
}

export function carveRiverChannel(
  baseHeight: number,
  distToRiverCenter: number,
  river: RiverCrossSection
): number {
  const inner = river.halfWidth;
  const outer = river.halfWidth + river.bankBlend;
  const mask = 1 - THREE.MathUtils.smoothstep(distToRiverCenter, inner * 0.6, outer);
  const targetBedY = river.waterY - river.depth;
  return THREE.MathUtils.lerp(baseHeight, targetBedY, mask);
}

// Real 1:1 OpenStreetMap R345 Hogsback Pass GPS trace (osm=48955674, 12.3km -> 17.65km, ~5.3km real metres).
// World axes: X = East, Z = -North, starting at [0, 1.8, 0] and climbing to Hogsback summit (1,300m ASL).
const CONTROL_POINTS: readonly (readonly [number, number, number])[] = HOGSBACK_STAGE_CONTROL_POINTS;

const _sawmillApprox = HOGSBACK_STAGE_CONTROL_POINTS[Math.round(HOGSBACK_STAGE_CONTROL_POINTS.length * (1170 / 5200))];
export const SAWMILL_CENTER = new THREE.Vector3(_sawmillApprox[0], _sawmillApprox[1], _sawmillApprox[2]);
export const SAWMILL_RADIUS = 0;
export const STAGE_TOTAL_METERS = 5200;
export const SAWMILL_ENTRY_DISTANCE = 1080;
export const SAWMILL_EXIT_DISTANCE = 1265;

export interface StageSector {
  id: string;
  zone: StageZone;
  startM: number;
  endM: number;
}

export const STAGE_SECTORS: readonly StageSector[] = [
  { id: 'tyhume-valley', zone: 'drift', startM: 0, endM: 265 },
  { id: 'r345-switchbacks', zone: 'switchbacks', startM: 265, endM: 1080 },
  { id: 'sawmill-pass', zone: 'sawmill', startM: 1080, endM: 1265 },
  { id: 'inkungu-forest', zone: 'forest', startM: 1265, endM: 2200 },
  { id: 'misty-plateau', zone: 'plateau', startM: 2200, endM: STAGE_TOTAL_METERS },
];

export const MOSSY_STONE_SECTORS: readonly (readonly [number, number])[] = [
  [1700, 1940],
  [4450, 4720],
];

export function getMossyStoneWeight(distanceM: number): number {
  return Math.max(
    ...MOSSY_STONE_SECTORS.map(([start, end]) =>
      THREE.MathUtils.smoothstep(distanceM, start, start + 30) *
      (1 - THREE.MathUtils.smoothstep(distanceM, end - 30, end))
    )
  );
}

export const PACE_NOTES: PaceNote[] = [
  {
    id: 'pn_start',
    direction: 'drift',
    severity: 4,
    callText: 'Into Tyhume Drift',
    subText: '520m ASL · Real R345 Hogsback Pass GPS trace',
    triggerDist: 0,
  },
  {
    id: 'pn_hairpin1',
    direction: 'right',
    severity: 4,
    callText: '4 Right · R345 Approach',
    subText: 'Climb begins past Tyhume valley crossing',
    triggerDist: 250,
  },
  {
    id: 'pn_hairpin2',
    direction: 'left',
    severity: 3,
    callText: '3 Left Long · Loose Gravel',
    subText: 'Follow R345 escarpment cutting',
    triggerDist: 700,
  },
  {
    id: 'pn_r345_bend',
    direction: 'left',
    severity: 3,
    callText: '3 Left Tightens · Switchback',
    subText: 'R345 Pass · Brake early into gravel camber',
    triggerDist: 990,
  },
  {
    id: 'pn_sawmill',
    direction: 'right',
    severity: 3,
    callText: '3 Right · Sawmill Timber Pass',
    subText: 'Fast gravel bend past lumber yard',
    triggerDist: 1080,
  },
  {
    id: 'pn_sawmill_left',
    direction: 'left',
    severity: 3,
    callText: '3 Left Past Log Stacks',
    subText: 'Exit through north timber gantry into mist',
    triggerDist: 1150,
  },
  {
    id: 'pn_inkungu_enter',
    direction: 'crest',
    severity: 5,
    callText: 'Crest Into Amathole Mist',
    subText: 'Headlights on · Wet pine needles ahead',
    triggerDist: 1245,
  },
  {
    id: 'pn_forest_left',
    direction: 'hairpin-left',
    severity: 1,
    callText: 'Hairpin Left · Inkungu Forest',
    subText: '1,000m ASL · Steep switchback in mist',
    triggerDist: 1550,
  },
  {
    id: 'pn_forest_right',
    direction: 'hairpin-right',
    severity: 1,
    callText: 'Hairpin Right · Misty Climb',
    subText: 'Yellowwood canopy · tight apex on stone',
    triggerDist: 1700,
  },
  {
    id: 'pn_plateau_hairpin',
    direction: 'hairpin-right',
    severity: 2,
    callText: 'Hairpin Right · R345 Escarpment',
    subText: 'Misty ridge shelf · stay wide on loose stone',
    triggerDist: 2700,
  },
  {
    id: 'pn_plateau_crest',
    direction: 'hairpin-left',
    severity: 1,
    callText: 'Hairpin Left · Hogsback Omega',
    subText: 'Signature R345 horseshoe over the valley',
    triggerDist: 3000,
  },
  {
    id: 'pn_plateau_saddle',
    direction: 'left',
    severity: 3,
    callText: '3 Left Along the Ridge',
    subText: 'Exposed Amathole cliff line · loose gravel',
    triggerDist: 3550,
  },
  {
    id: 'pn_summit_shelf',
    direction: 'left',
    severity: 3,
    callText: '3 Left Onto Summit Shelf',
    subText: 'Yellowwood edge · keep momentum to finish',
    triggerDist: 4150,
  },
  {
    id: 'pn_finish',
    direction: 'finish',
    severity: 6,
    callText: 'Final Crest · Hogsback Finish',
    subText: '1,300m ASL · approaching Hogsback Village',
    triggerDist: 5100,
  },
];

const SAMPLE_COUNT = 720;

export class RallyTrack {
  readonly curve: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly totalWorldLength: number;
  readonly driftOrigin: THREE.Vector3;
  readonly driftRightXZ: THREE.Vector3;
  readonly driftTanXZ: THREE.Vector3;
  readonly riverCurve: THREE.CatmullRomCurve3;
  readonly riverSpec: RiverCrossSection;
  private readonly riverSamplesXZ: { x: number; z: number; t: number }[] = [];

  constructor() {
    const vecs = CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    // Centripetal parameterization prevents overshoots/loops on unequal real GPS chord lengths.
    this.curve = new THREE.CatmullRomCurve3(vecs, false, 'centripetal', 0.5);
    // Use a fine arc-length table so long-stage distance and pace remain physically grounded.
    this.curve.arcLengthDivisions = 4096;
    this.totalWorldLength = this.curve.getLength();

    const up = new THREE.Vector3(0, 1, 0);
    const prevT = new THREE.Vector3();
    const nextT = new THREE.Vector3();

    for (let i = 0; i <= SAMPLE_COUNT; i++) {
      const t = i / SAMPLE_COUNT;
      const position = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, up).normalize();

      const tPrev = Math.max(0, t - 0.004);
      const tNext = Math.min(1, t + 0.004);
      this.curve.getTangentAt(tPrev, prevT);
      this.curve.getTangentAt(tNext, nextT);
      const curvature = prevT.angleTo(nextT) / Math.max(0.001, (tNext - tPrev) * this.totalWorldLength);

      const distance = t * STAGE_TOTAL_METERS;
      const sector = STAGE_SECTORS.find((item) => distance < item.endM) ?? STAGE_SECTORS[STAGE_SECTORS.length - 1];
      const zone = sector.zone;
      let surface: SurfaceType = 'dry_clay';
      let width = 10.2;

      if (zone === 'drift') {
        if (fordWeight(distance) > 0) {
          width = 11.5;
        } else {
          surface = 'dry_clay';
          width = 10.4;
        }
      } else if (zone === 'switchbacks') {
        surface = 'dry_clay';
        width = 10.6;
      } else if (zone === 'sawmill') {
        surface = 'dry_clay';
        width = 10.2;
      } else {
        surface = MOSSY_STONE_SECTORS.some(([start, end]) => distance >= start && distance <= end)
          ? 'mossy_stone'
          : 'pine_needles';
        width = 9.8;
      }

      const elevationM = Math.round(520 + (position.y / 134) * (1300 - 520));

      this.samples.push({
        t,
        distance,
        position,
        tangent,
        right,
        width,
        elevationM,
        zone,
        surface,
        curvature,
      });
    }

    const driftCenter = this.getSampleAtDistance(FORD.distanceM);
    this.driftOrigin = driftCenter.position.clone();
    this.driftTanXZ = new THREE.Vector3(driftCenter.tangent.x, 0, driftCenter.tangent.z).normalize();
    this.driftRightXZ = new THREE.Vector3(driftCenter.right.x, 0, driftCenter.right.z).normalize();

    const waterY = this.driftOrigin.y + FORD.roadOffsetM + FORD.waterDepthM;
    this.riverSpec = {
      waterY,
      halfWidth: 6.2,
      bankBlend: 5.2,
      depth: 0.9,
    };

    // Build gently meandering river centerline perpendicular to the concrete ford
    const riverOffsets: [number, number][] = [
      [-52, -4.5],
      [-34, -2.5],
      [-16, -0.5],
      [0, 0],
      [16, 0.8],
      [34, 3.2],
      [52, 5.2],
    ];
    const riverPts = riverOffsets.map(([along, across]) =>
      this.driftOrigin
        .clone()
        .addScaledVector(this.driftRightXZ, along)
        .addScaledVector(this.driftTanXZ, across)
        .setY(0)
    );
    this.riverCurve = new THREE.CatmullRomCurve3(riverPts, false, 'catmullrom', 0.5);
    const riverSegs = 48;
    for (let i = 0; i <= riverSegs; i++) {
      const rt = i / riverSegs;
      const p = this.riverCurve.getPointAt(rt);
      this.riverSamplesXZ.push({ x: p.x, z: p.z, t: rt });
    }
    for (const sample of this.samples) {
      this.applyFordProfile(sample.position, sample.tangent, sample.distance);
      if (sample.zone === 'drift') sample.surface = this.getLocalWater(sample.position.x, sample.position.z).depth > 0.01
        ? 'water_drift' : 'dry_clay';
    }
  }

  private applyFordProfile(position: THREE.Vector3, tangent: THREE.Vector3, distance: number) {
    if (!this.driftOrigin || Math.abs(distance - FORD.distanceM) > 32) return;
    const height = (d: number) => {
      const base = this.curve.getPointAt(THREE.MathUtils.clamp(d / STAGE_TOTAL_METERS, 0, 1)).y;
      return THREE.MathUtils.lerp(base, this.driftOrigin.y, fordWeight(d));
    };
    position.y = height(distance);
    const slope = (height(distance + 0.1) - height(distance - 0.1)) /
      (0.2 * this.totalWorldLength / STAGE_TOTAL_METERS);
    tangent.set(tangent.x, 0, tangent.z).normalize();
    tangent.y = slope;
    tangent.normalize();
  }

  /** One physical water footprint, clipped to the actual road/river bed and faded banks. */
  getLocalWater(x: number, z: number): LocalWater {
    const surfaceY = this.riverSpec?.waterY ?? 0;
    if (!this.riverSpec || Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z) > 68) {
      return { surfaceY, groundY: Infinity, depth: 0, coverage: 0 };
    }
    const river = this.getRiverDistance(x, z);
    const extent = this.riverSpec.halfWidth + this.riverSpec.bankBlend;
    const end = THREE.MathUtils.smoothstep(river.t, 0.02, 0.14) *
      (1 - THREE.MathUtils.smoothstep(river.t, 0.86, 0.98));
    const lateral = 1 - THREE.MathUtils.smoothstep(river.dist, this.riverSpec.halfWidth * 0.8, extent);
    const projection = this.projectXZ(x, z);
    const roadY = projection.sample.position.y + FORD.roadOffsetM;
    const terrainY = this.getTerrainHeight(x, z, false).height;
    const offRoad = THREE.MathUtils.smoothstep(Math.abs(projection.lateral),
      projection.sample.width * 0.5, projection.sample.width * 0.5 + 1.4);
    const groundY = THREE.MathUtils.lerp(roadY, terrainY + 0.08, offRoad);
    const depth = Math.max(0, surfaceY - groundY);
    const coverage = end * lateral * THREE.MathUtils.smoothstep(depth, 0, 0.06);
    return { surfaceY, groundY, depth: coverage > 0.001 ? depth : 0, coverage };
  }

  isFordDeck(x: number, z: number): boolean {
    if (Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z) > 40) return false;
    const p = this.projectXZ(x, z);
    return fordWeight(p.sample.distance) > 0.01 && Math.abs(p.lateral) < p.sample.width * 0.54;
  }

  getRiverDistance(x: number, z: number): { dist: number; t: number } {
    let bestDistSq = Infinity;
    let bestT = 0.5;
    for (let i = 0; i < this.riverSamplesXZ.length - 1; i++) {
      const a = this.riverSamplesXZ[i];
      const b = this.riverSamplesXZ[i + 1];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz || 1;
      const u = THREE.MathUtils.clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
      const px = a.x + abx * u;
      const pz = a.z + abz * u;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestT = THREE.MathUtils.lerp(a.t, b.t, u);
      }
    }
    return { dist: Math.sqrt(bestDistSq), t: bestT };
  }

  getSampleAtDistance(distanceM: number): TrackSample {
    const clamped = THREE.MathUtils.clamp(distanceM, 0, STAGE_TOTAL_METERS);
    const idxFloat = (clamped / STAGE_TOTAL_METERS) * SAMPLE_COUNT;
    const i0 = Math.min(SAMPLE_COUNT - 1, Math.floor(idxFloat));
    const frac = idxFloat - i0;
    const a = this.samples[i0];
    const b = this.samples[i0 + 1];

    const position = new THREE.Vector3().lerpVectors(a.position, b.position, frac);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, frac).normalize();
    this.applyFordProfile(position, tangent, clamped);
    return {
      t: THREE.MathUtils.lerp(a.t, b.t, frac),
      distance: clamped,
      position,
      tangent,
      right: new THREE.Vector3().lerpVectors(a.right, b.right, frac).normalize(),
      width: THREE.MathUtils.lerp(a.width, b.width, frac),
      elevationM: Math.round(THREE.MathUtils.lerp(a.elevationM, b.elevationM, frac)),
      zone: frac < 0.5 ? a.zone : b.zone,
      surface: frac < 0.5 ? a.surface : b.surface,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, frac),
    };
  }

  /** Check the whole road corridor, including nearby branches. */
  isRoadsidePositionClear(x: number, z: number, radius: number, margin = 1): boolean {
    for (let i = 0; i < this.samples.length - 1; i++) {
      const a = this.samples[i];
      const b = this.samples[i + 1];
      const dx = b.position.x - a.position.x;
      const dz = b.position.z - a.position.z;
      const u = THREE.MathUtils.clamp(((x - a.position.x) * dx + (z - a.position.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const clearance = Math.max(a.width, b.width) * 0.5 + radius + margin;
      if (Math.hypot(x - a.position.x - dx * u, z - a.position.z - dz * u) < clearance) return false;
    }
    return true;
  }

  /**
   * Projects world (x, z) onto the continuous piecewise-linear track spline (zero staircase Y hopping).
   */
  projectXZ(
    x: number,
    z: number,
    hintIndex?: number
  ): {
    index: number;
    sample: TrackSample;
    lateral: number;
    distSq: number;
    inSawmillArena: boolean;
  } {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    // Tight local search window prevents snapping across switchbacks.
    const hintWindow = 4;
    const start = hintIndex !== undefined ? Math.max(0, hintIndex - hintWindow) : 0;
    const end = hintIndex !== undefined ? Math.min(SAMPLE_COUNT, hintIndex + hintWindow) : SAMPLE_COUNT;

    for (let i = start; i <= end; i++) {
      const p = this.samples[i].position;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }

    if (hintIndex !== undefined && bestDistSq > 900) {
      for (let i = 0; i <= SAMPLE_COUNT; i++) {
        const p = this.samples[i].position;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    // Continuous projection onto adjacent spline segments [bestIdx-1, bestIdx] and [bestIdx, bestIdx+1]
    const projectSeg = (iA: number, iB: number) => {
      const a = this.samples[iA].position;
      const b = this.samples[iB].position;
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
    const segNext = bestIdx < SAMPLE_COUNT ? projectSeg(bestIdx, bestIdx + 1) : null;
    const chosen =
      segPrev && segNext
        ? segPrev.d2 <= segNext.d2
          ? segPrev
          : segNext
        : segPrev || segNext || { iA: bestIdx, iB: bestIdx, u: 0, d2: bestDistSq };

    const a = this.samples[chosen.iA];
    const b = this.samples[chosen.iB];
    const u = chosen.u;
    const tContinuous = THREE.MathUtils.clamp(THREE.MathUtils.lerp(a.t, b.t, u), 0, 1);

    const pos = this.curve.getPointAt(tContinuous);
    const tangent = this.curve.getTangentAt(tContinuous).normalize();
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();

    const distContinuous = tContinuous * STAGE_TOTAL_METERS;
    this.applyFordProfile(pos, tangent, distContinuous);
    const sample: TrackSample = {
      t: tContinuous,
      distance: distContinuous,
      position: pos,
      tangent,
      right,
      width: THREE.MathUtils.lerp(a.width, b.width, u),
      elevationM: Math.round(520 + (pos.y / 134) * (1300 - 520)),
      zone: u < 0.5 ? a.zone : b.zone,
      surface: u < 0.5 ? a.surface : b.surface,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, u),
    };

    const dx = x - pos.x;
    const dz = z - pos.z;
    const lateral = dx * right.x + dz * right.z;

    return {
      index: chosen.iA,
      sample,
      lateral,
      distSq: chosen.d2,
      inSawmillArena: false,
    };
  }

  /**
   * Dual-purpose terrain height function:
   * - Inside road ribbon: smoothly matches road elevation
   * - Left side (-X relative to uphill): drops off into sweeping Alice valley savanna
   * - Right side (+X relative to uphill): rises steeply into sienna clay & rock cuttings
   */
  getTerrainHeight(
    x: number,
    z: number,
    includeRoadTrench = true,
    hintIdx?: number
  ): {
    height: number;
    nearestSample: TrackSample;
    lateral: number;
    roadDist: number;
    inSawmill: boolean;
  } {
    // Scan spline samples for nearest cross-section (use hint window first when available)
    let bestIdx = 0;
    let bestDistSq = Infinity;
    const hintWindow = 6;
    const start = hintIdx !== undefined ? Math.max(0, hintIdx - hintWindow) : 0;
    const end = hintIdx !== undefined ? Math.min(SAMPLE_COUNT, hintIdx + hintWindow) : SAMPLE_COUNT;
    for (let i = start; i <= end; i++) {
      const p = this.samples[i].position;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
    if (hintIdx !== undefined && bestDistSq > 1600) {
      for (let i = 0; i <= SAMPLE_COUNT; i++) {
        const p = this.samples[i].position;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    // Continuous projection onto adjacent spline segments [bestIdx-1, bestIdx] and [bestIdx, bestIdx+1]
    // (eliminates discrete 7.2m sample-seam staircase jumps of 37-80cm along shoulders & slopes).
    const projectSeg = (iA: number, iB: number) => {
      const a = this.samples[iA].position;
      const b = this.samples[iB].position;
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
    const segNext = bestIdx < SAMPLE_COUNT ? projectSeg(bestIdx, bestIdx + 1) : null;
    const chosen =
      segPrev && segNext
        ? segPrev.d2 <= segNext.d2
          ? segPrev
          : segNext
        : segPrev || segNext || { iA: bestIdx, iB: bestIdx, u: 0, d2: bestDistSq };

    const sA = this.samples[chosen.iA];
    const sB = this.samples[chosen.iB];
    const u = chosen.u;
    const interpX = THREE.MathUtils.lerp(sA.position.x, sB.position.x, u);
    const interpY = THREE.MathUtils.lerp(sA.position.y, sB.position.y, u);
    const interpZ = THREE.MathUtils.lerp(sA.position.z, sB.position.z, u);
    const interpDist = THREE.MathUtils.lerp(sA.distance, sB.distance, u);
    const interpWidth = THREE.MathUtils.lerp(sA.width, sB.width, u);

    let rX = THREE.MathUtils.lerp(sA.right.x, sB.right.x, u);
    let rZ = THREE.MathUtils.lerp(sA.right.z, sB.right.z, u);
    const rLen = Math.hypot(rX, rZ) || 1;
    rX /= rLen;
    rZ /= rLen;

    const s = u < 0.5 ? sA : sB;
    const dx = x - interpX;
    const dz = z - interpZ;
    const lateral = dx * rX + dz * rZ;
    const absLat = Math.abs(lateral);
    const halfW = interpWidth * 0.5;

    const ridgeNoise =
      Math.sin(x * 0.032) * Math.cos(z * 0.028) * 3.8 +
      Math.sin(x * 0.075 + z * 0.06) * 1.2;

    let height = interpY;
    const fw = fordWeight(interpDist);
    const visualHalfW = fw > 0.01 ? THREE.MathUtils.lerp(3.6, halfW, fw) : 3.6;
    const trenchWidth = visualHalfW + 1.15;
    const alongStart =
      chosen.iA === 0 && u < 0.001
        ? (x - sA.position.x) * sA.tangent.x + (z - sA.position.z) * sA.tangent.z
        : 0;
    const inRoadTrench = includeRoadTrench && absLat <= trenchWidth && (chosen.iA > 0 || u >= 0.001 || alongStart >= -28);

    if (inRoadTrench) {
      // Deep enough below road ribbon (+0.08..0.11m) that coarse terrain triangles never poke through
      height = interpY - 0.95;
    } else {
      const refEdge = includeRoadTrench ? trenchWidth : visualHalfW;
      const outside =
        chosen.iA === 0 && u < 0.001 && alongStart < -28
          ? Math.max(absLat - refEdge, -28 - alongStart)
          : Math.max(0, absLat - refEdge);
      const blend = THREE.MathUtils.smoothstep(outside, 0, 14);
      const sideBlend = THREE.MathUtils.smoothstep(lateral, -6, 6);
      const shoulderDrop = includeRoadTrench ? 1 : THREE.MathUtils.smoothstep(outside, 0, 3.6);
      const baseY = interpY - 0.06 * shoulderDrop;
      const gullyNoise = fbm2D(x * 0.014, z * 0.014, 3);
      const gullyCrease = 1 - THREE.MathUtils.smoothstep(Math.abs(gullyNoise - 0.5), 0.02, 0.14);

      const evalDriftH = () => {
        const upH = Math.min(18, outside * 0.38);
        const downH = -Math.min(6, outside * 0.12);
        let h = baseY + THREE.MathUtils.lerp(downH, upH, sideBlend) * blend + ridgeNoise * 0.35 * blend;
        const distFromFord = Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z);
        if (distFromFord < 68) {
          const rInfo = this.getRiverDistance(x, z);
          const endFade =
            THREE.MathUtils.smoothstep(rInfo.t, 0.02, 0.14) *
            (1 - THREE.MathUtils.smoothstep(rInfo.t, 0.86, 0.98));
          const bankOuter = this.riverSpec.halfWidth + this.riverSpec.bankBlend + 12.0;
          const bankMask =
            (1 - THREE.MathUtils.smoothstep(rInfo.dist, this.riverSpec.halfWidth + 4.5, bankOuter)) *
            endFade;
          if (bankMask > 0.001) {
            const minBankHeight = Math.max(h, this.riverSpec.waterY + 0.78);
            const bankedHeight = THREE.MathUtils.lerp(h, minBankHeight, bankMask);
            const carvedHeight = carveRiverChannel(bankedHeight, rInfo.dist, this.riverSpec);
            h = THREE.MathUtils.lerp(h, carvedHeight, endFade);
          }
        }
        return h;
      };

      const afroBroad = (fbm2D(x * 0.0022, z * 0.0022, 4) - 0.5) * 44;
      const afroMid = (fbm2D(x * 0.0075, z * 0.0075, 3) - 0.5) * 14;
      const afroMicro = (fbm2D(x * 0.022, z * 0.022, 2) - 0.5) * 2.6;
      const afroHills = afroBroad + afroMid + afroMicro;
      const hillFade = THREE.MathUtils.smoothstep(outside, 0, 26);

      const evalSwitchbacksH = () => {
        const upH = Math.min(28, outside * 0.34);
        const downH = -Math.min(Math.max(4, interpY - 1.5), outside * 0.22);
        return (
          baseY +
          THREE.MathUtils.lerp(downH, upH, sideBlend) * blend +
          afroHills * 0.65 * hillFade -
          gullyCrease * 1.4 * THREE.MathUtils.smoothstep(outside, 6, 26)
        );
      };

      const evalForestH = () => {
        const rollWave = THREE.MathUtils.smoothstep(fbm2D(x * 0.0035, z * 0.0035, 2), 0.2, 0.8);
        const upH = Math.min(24, outside * 0.32);
        const downH = Math.min(12, outside * 0.16) * THREE.MathUtils.lerp(-0.4, 0.8, rollWave);
        return (
          baseY +
          THREE.MathUtils.lerp(downH, upH, sideBlend) * blend +
          afroHills * 0.72 * hillFade -
          gullyCrease * 1.2 * THREE.MathUtils.smoothstep(outside, 6, 26)
        );
      };

      // Smooth 40m transitions across sector boundaries (265m drift->switchbacks, 1265m sawmill->forest)
      const wSwitch = THREE.MathUtils.smoothstep(interpDist, 245, 285);
      const wForest = THREE.MathUtils.smoothstep(interpDist, 1245, 1285);
      if (wSwitch <= 0.001) {
        height = evalDriftH();
      } else if (wSwitch < 0.999) {
        height = THREE.MathUtils.lerp(evalDriftH(), evalSwitchbacksH(), wSwitch);
      } else if (wForest <= 0.001) {
        height = evalSwitchbacksH();
      } else if (wForest < 0.999) {
        height = THREE.MathUtils.lerp(evalSwitchbacksH(), evalForestH(), wForest);
      } else {
        height = evalForestH();
      }
    }

    return {
      height,
      nearestSample: s,
      lateral,
      roadDist: absLat,
      inSawmill: false,
    };
  }

  /**
   * Samples continuous off-road terrain elevation + central-difference surface normal (zero GC).
   */
  getTerrainSurface(x: number, z: number, outNormal: THREE.Vector3, hintIdx?: number): number {
    const eps = 0.65;
    const hCenter = this.getTerrainHeight(x, z, false, hintIdx).height;
    const hL = this.getTerrainHeight(x - eps, z, false, hintIdx).height;
    const hR = this.getTerrainHeight(x + eps, z, false, hintIdx).height;
    const hB = this.getTerrainHeight(x, z - eps, false, hintIdx).height;
    const hF = this.getTerrainHeight(x, z + eps, false, hintIdx).height;
    outNormal.set(hL - hR, 2 * eps, hB - hF).normalize();
    return hCenter;
  }
}
