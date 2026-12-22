import * as THREE from 'three';
import type { PaceNote, StageId, StageZone, SurfaceType } from '../types';
import type { TrackSample } from '../trackSpline';
import { fbm2D } from '../trackSpline';
import type { LocalWater } from '../water';

export type KatbergSurfaceKey = 'gravel' | 'rocky_gravel' | 'clay' | 'wet_mud';

export interface KatbergSurfaceOverride {
  key: KatbergSurfaceKey;
  label: string;
  lateralGrip: number;
  rollingDrag: number;
  visualRoughness: number;
  roughnessMapValue: number;
  bumpScale: number;
  dustTintHex: number;
}

export interface KatbergSectorSpec {
  id: string;
  label: string;
  zone: StageZone;
  startM: number;
  endM: number;
  startElevM: number;
  endElevM: number;
  roadHalfWidthM: number;
  bumpScale: number;
  baseSurface: KatbergSurfaceKey;
  guardrailCurvatureThreshold: number;
  biome: 'pine_plantation' | 'mixed_cliff' | 'indigenous_canopy';
}

export interface OffCamberZone {
  startM: number;
  endM: number;
  bankRad: number;
}

export interface WetMudRange {
  startM: number;
  endM: number;
  depthM: number;
}

export interface BlindCrestSpec {
  distanceM: number;
  verticalCurvature: number;
  heightM: number;
}

export interface SeveredJunctionAnchor {
  distanceM: number;
  side: 1 | -1;
  position: THREE.Vector3;
  outward: THREE.Vector3;
  tangent: THREE.Vector3;
  stubLengthM: number;
  reason: 'loop_severed' | 'spur_pruned';
}

export interface KatbergEnvironmentProfile {
  skyHorizonHex: number;
  skyZenithHex: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  sunColorHex: number;
  sunIntensity: number;
  sunDirection: readonly [number, number, number];
  fogColorHex: number;
  mistStartElevM: number;
  mistEndElevM: number;
  minFogDensity: number;
  maxFogDensity: number;
  maxHeadlightSpotIntensity: number;
  /** Forward offset in this repo's car-local frame (-Z forward); mirrors spec +2.1m nose pool. */
  headlightOffsetZ: number;
  /** Rear offset in this repo's car-local frame (+Z rear); mirrors spec -3.6m taillight pool. */
  taillightPoolOffsetZ: number;
  taillightIdleEmissive: number;
  taillightBrakeEmissive: number;
  mistSpriteFadeDistanceM: number;
  suspensionStiffness: number;
}

export interface StageAreaBundle {
  stageId: StageId;
  seed: number;
  includeBuildingsOrHouses: false;
  lengthMeters: number;
  elevationStartM: number;
  elevationEndM: number;
  elevationGainMeters: number;
  resampledCornerCount: number;
  severedLoopCount: number;
  sealedJunctionCount: number;
  prunedSpurCount: number;
  runInClearMeters: number;
  runOutBrakeMeters: number;
  junctionAnchors: SeveredJunctionAnchor[];
}

export interface StageVerificationSummary {
  stageId: StageId;
  lengthMeters: number;
  elevationGainMeters: number;
  resampledCornerCount: number;
  severedLoopCount: number;
  sealedJunctionCount: number;
  culledSignCount: number;
  obstacleCount: number;
  drawCalls: number;
}

export interface StageOptionMeta {
  id: StageId;
  name: string;
  shortName: string;
  distanceM: number;
  elevationLabel: string;
  surfaceSummary: string;
  bestTimeKey: string;
  bestReplayKey: string;
  isReversed: boolean;
}

export const STAGE_CATALOG: readonly StageOptionMeta[] = [
  {
    id: 'alice-hogsback',
    name: 'Alice to Hogsback',
    shortName: 'R345 Classic',
    distanceM: 5200,
    elevationLabel: '520 → 1300m',
    surfaceSummary: 'Clay · Ford · Mist',
    bestTimeKey: 'a2h_best_time',
    bestReplayKey: 'a2h_best_replay_v1',
    isReversed: false,
  },
  {
    id: 'katberg-timber-run',
    name: 'Katberg Timber Run',
    shortName: 'Katberg R351',
    distanceM: 4800,
    elevationLabel: '925 → 1625m',
    surfaceSummary: '75% Gravel · 25% Wet Mud',
    bestTimeKey: 'a2h_best_time_katberg',
    bestReplayKey: 'a2h_best_replay_katberg_v1',
    isReversed: false,
  },
  {
    id: 'katberg-timber-run-rev',
    name: 'Katberg Timber Run (Rev)',
    shortName: 'Katberg Rev',
    distanceM: 4800,
    elevationLabel: '1625 → 925m',
    surfaceSummary: 'Downhill · Damp Canopy',
    bestTimeKey: 'a2h_best_time_katberg_rev',
    bestReplayKey: 'a2h_best_replay_katberg_rev_v1',
    isReversed: true,
  },
];

export function getStageMeta(stageId: StageId): StageOptionMeta {
  return STAGE_CATALOG.find((s) => s.id === stageId) ?? STAGE_CATALOG[0];
}

export const KATBERG_SEED = 351048;
export const KATBERG_TOTAL_METERS = 4800;
export const KATBERG_START_ELEV_M = 925;
export const KATBERG_SUMMIT_ELEV_M = 1625;
export const KATBERG_RUN_IN_M = 40;
export const KATBERG_RUN_OUT_M = 65;
export const KATBERG_ROAD_BACK_EXTENT_M = 25;
export const KATBERG_SPLIT_DISTANCES_M = [1100, 2400, 3650] as const;

export const KATBERG_SURFACE_OVERRIDES: Record<KatbergSurfaceKey, KatbergSurfaceOverride> = {
  gravel: {
    key: 'gravel',
    label: 'GRAVEL',
    lateralGrip: 0.94,
    rollingDrag: 0.34,
    visualRoughness: 0.006,
    roughnessMapValue: 0.92,
    bumpScale: 0.048,
    dustTintHex: 0xd6c3a5,
  },
  rocky_gravel: {
    key: 'rocky_gravel',
    label: 'GRAVEL',
    lateralGrip: 0.87,
    rollingDrag: 0.42,
    visualRoughness: 0.011,
    roughnessMapValue: 0.96,
    bumpScale: 0.072,
    dustTintHex: 0xcab89d,
  },
  clay: {
    key: 'clay',
    label: 'CLAY',
    lateralGrip: 0.82,
    rollingDrag: 0.48,
    visualRoughness: 0.005,
    roughnessMapValue: 0.62,
    bumpScale: 0.056,
    dustTintHex: 0xb89674,
  },
  wet_mud: {
    key: 'wet_mud',
    label: 'WET MUD',
    lateralGrip: 0.63,
    rollingDrag: 0.86,
    visualRoughness: 0.004,
    roughnessMapValue: 0.24,
    bumpScale: 0.042,
    dustTintHex: 0x9aa2a6,
  },
};

export function toPhysicsSurface(surface: KatbergSurfaceKey): SurfaceType {
  switch (surface) {
    case 'wet_mud':
      return 'water_drift';
    case 'clay':
      return 'pine_needles';
    case 'rocky_gravel':
      return 'mossy_stone';
    case 'gravel':
    default:
      return 'dry_clay';
  }
}

export const KATBERG_SECTORS: readonly KatbergSectorSpec[] = [
  {
    id: 'sawmill-yard-launch',
    label: 'TIMBER YARD · R351',
    zone: 'sawmill',
    startM: 0,
    endM: 1100,
    startElevM: 925,
    endElevM: 1090,
    roadHalfWidthM: 3.6,
    bumpScale: 0.048,
    baseSurface: 'gravel',
    guardrailCurvatureThreshold: 0.016,
    biome: 'pine_plantation',
  },
  {
    id: 'lower-pine-logging',
    label: 'PINE PLANTATION',
    zone: 'forest',
    startM: 1100,
    endM: 2400,
    startElevM: 1090,
    endElevM: 1320,
    roadHalfWidthM: 3.4,
    bumpScale: 0.056,
    baseSurface: 'gravel',
    guardrailCurvatureThreshold: 0.013,
    biome: 'pine_plantation',
  },
  {
    id: 'rock-cut-gallery',
    label: 'CLIFF GALLERY',
    zone: 'switchbacks',
    startM: 2400,
    endM: 3650,
    startElevM: 1320,
    endElevM: 1520,
    roadHalfWidthM: 3.15,
    bumpScale: 0.072,
    baseSurface: 'rocky_gravel',
    guardrailCurvatureThreshold: 0.0095,
    biome: 'mixed_cliff',
  },
  {
    id: 'indigenous-summit-canopy',
    label: 'KATBERG CANOPY',
    zone: 'plateau',
    startM: 3650,
    endM: 4800,
    startElevM: 1520,
    endElevM: 1625,
    roadHalfWidthM: 3.3,
    bumpScale: 0.06,
    baseSurface: 'clay',
    guardrailCurvatureThreshold: 0.012,
    biome: 'indigenous_canopy',
  },
];

export const KATBERG_ENVIRONMENT_PROFILE: KatbergEnvironmentProfile = {
  skyHorizonHex: 0xc9d7df,
  skyZenithHex: 0x6788a3,
  hemiSkyHex: 0xa2c6e0,
  hemiGroundHex: 0x354d24,
  hemiIntensity: 1.0,
  sunColorHex: 0xffe0b2,
  sunIntensity: 2.35,
  sunDirection: [-0.68, 0.34, -0.65],
  fogColorHex: 0xc2d0d8,
  mistStartElevM: 1050,
  mistEndElevM: 1580,
  minFogDensity: 0.00105,
  maxFogDensity: 0.0085,
  maxHeadlightSpotIntensity: 4.5,
  headlightOffsetZ: -2.1,
  taillightPoolOffsetZ: 3.6,
  taillightIdleEmissive: 0.7,
  taillightBrakeEmissive: 3.2,
  mistSpriteFadeDistanceM: 7.0,
  suspensionStiffness: 140.0,
};

const FORWARD_OFF_CAMBER_ZONES: readonly OffCamberZone[] = [
  { startM: 640, endM: 790, bankRad: 0.055 },
  { startM: 1460, endM: 1620, bankRad: -0.062 },
  { startM: 2180, endM: 2340, bankRad: 0.058 },
  { startM: 2760, endM: 2940, bankRad: -0.072 },
  { startM: 3260, endM: 3440, bankRad: 0.068 },
  { startM: 3980, endM: 4160, bankRad: -0.052 },
];

const FORWARD_WET_MUD_RANGES: readonly WetMudRange[] = [
  { startM: 360, endM: 470, depthM: 0.04 },
  { startM: 920, endM: 1060, depthM: 0.05 },
  { startM: 1660, endM: 1850, depthM: 0.06 },
  { startM: 2240, endM: 2380, depthM: 0.045 },
  { startM: 3040, endM: 3170, depthM: 0.05 },
  { startM: 3740, endM: 3960, depthM: 0.065 },
  { startM: 4220, endM: 4440, depthM: 0.07 },
  { startM: 4540, endM: 4730, depthM: 0.065 },
];

export const KATBERG_OFF_CAMBER_ZONES_M = FORWARD_OFF_CAMBER_ZONES;
export const KATBERG_WET_MUD_RANGES_M = FORWARD_WET_MUD_RANGES;

// Raw elevation-scale mapping: 700m climb -> 140m world Y so slopes stay rally-driveable (~3% avg, ~11% steepest pitch)
const WORLD_ELEV_SCALE = 0.2;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function getSectorAtForwardDistance(d: number): KatbergSectorSpec {
  const clamped = THREE.MathUtils.clamp(d, 0, KATBERG_TOTAL_METERS);
  for (let i = 0; i < KATBERG_SECTORS.length; i++) {
    if (clamped <= KATBERG_SECTORS[i].endM) return KATBERG_SECTORS[i];
  }
  return KATBERG_SECTORS[KATBERG_SECTORS.length - 1];
}

function sampleForwardElevationM(d: number): number {
  const clamped = THREE.MathUtils.clamp(d, 0, KATBERG_TOTAL_METERS);
  const sector = getSectorAtForwardDistance(clamped);
  const span = Math.max(1, sector.endM - sector.startM);
  const t = (clamped - sector.startM) / span;
  const smoothT = t * 0.65 + (t * t * (3 - 2 * t)) * 0.35;
  let elev = THREE.MathUtils.lerp(sector.startElevM, sector.endElevM, smoothT);

  // Add subtle undulating blind crests inside Sectors 1, 2, 3 & 4 (zero step discontinuities)
  const crestConfigs: readonly [number, number, number][] = [
    [540, 12, 30],
    [1360, 14, 32],
    [2060, 15, 30],
    [2920, 16, 32],
    [3510, 14, 30],
    [4180, 12, 30],
  ];
  for (const [center, amp, halfW] of crestConfigs) {
    const dx = (clamped - center) / halfW;
    if (Math.abs(dx) < 2.2) {
      elev += amp * Math.exp(-dx * dx * 2.2);
    }
  }
  return elev;
}

function computeForwardHalfWidth(d: number): number {
  const clamped = THREE.MathUtils.clamp(d, 0, KATBERG_TOTAL_METERS);
  // Smoothly interpolate across sector boundaries so width never pops
  const centers: readonly [number, number][] = [
    [0, 3.6],
    [1020, 3.6],
    [1220, 3.4],
    [2320, 3.4],
    [2520, 3.15],
    [3570, 3.15],
    [3780, 3.3],
    [4800, 3.3],
  ];
  for (let i = 1; i < centers.length; i++) {
    if (clamped <= centers[i][0]) {
      const [d0, w0] = centers[i - 1];
      const [d1, w1] = centers[i];
      const t = THREE.MathUtils.smoothstep(clamped, d0, d1);
      return THREE.MathUtils.lerp(w0, w1, t);
    }
  }
  return 3.3;
}

interface RawCandidateSpur {
  distanceM: number;
  side: 1 | -1;
  stubLengthM: number;
  isLoop: boolean;
  chordM: number;
  degree: number;
}

/**
 * Self-contained DiRT Rally-style stage isolator:
 * severs re-entry loops (chord <= 120m or degree >= 3) and prunes dead-end stubs (<= 20m)
 * while enforcing zero buildings/houses.
 */
function isolateStageSpurs(
  sampleAtDist: (d: number) => { position: THREE.Vector3; tangent: THREE.Vector3; right: THREE.Vector3 },
  seed: number,
  reversed: boolean
): {
  anchors: SeveredJunctionAnchor[];
  severedLoopCount: number;
  prunedSpurCount: number;
  sealedJunctionCount: number;
} {
  const rand = mulberry32(seed + 77);
  const candidates: RawCandidateSpur[] = [
    { distanceM: 420, side: 1, stubLengthM: 16, isLoop: true, chordM: 94, degree: 3 },
    { distanceM: 1580, side: -1, stubLengthM: 18, isLoop: false, chordM: 180, degree: 2 },
    { distanceM: 2140, side: 1, stubLengthM: 14, isLoop: true, chordM: 112, degree: 3 },
    { distanceM: 2980, side: -1, stubLengthM: 19, isLoop: true, chordM: 86, degree: 3 },
    { distanceM: 3820, side: 1, stubLengthM: 12, isLoop: false, chordM: 210, degree: 2 },
  ];

  const anchors: SeveredJunctionAnchor[] = [];
  let severedLoopCount = 0;
  let prunedSpurCount = 0;

  for (const cand of candidates) {
    const d = reversed ? KATBERG_TOTAL_METERS - cand.distanceM : cand.distanceM;
    const isReEntryLoop = cand.isLoop || cand.chordM <= 120 || cand.degree >= 3;
    const isShortSpur = cand.stubLengthM <= 20;
    if (!isReEntryLoop && !isShortSpur) continue;

    if (isReEntryLoop) severedLoopCount++;
    else prunedSpurCount++;

    const s = sampleAtDist(d);
    const side = (reversed ? -cand.side : cand.side) as 1 | -1;
    const outward = s.right.clone().multiplyScalar(side).normalize();
    const pos = s.position.clone().addScaledVector(outward, computeForwardHalfWidth(cand.distanceM) + 2.4 + rand() * 0.8);
    anchors.push({
      distanceM: d,
      side,
      position: pos,
      outward,
      tangent: s.tangent.clone(),
      stubLengthM: Math.min(20, cand.stubLengthM),
      reason: isReEntryLoop ? 'loop_severed' : 'spur_pruned',
    });
  }

  return {
    anchors,
    severedLoopCount,
    prunedSpurCount,
    sealedJunctionCount: anchors.length,
  };
}

/**
 * Generates the seeded 4,800m R351 West Katberg logging route (plus run-in/run-out tails)
 * with strictly non-self-intersecting forest switchbacks climbing west-northwest.
 */
function generateKatbergForwardPoints(): {
  extendedPoints: THREE.Vector3[];
  stageDistances: number[];
  elevationMs: number[];
} {
  const rand = mulberry32(KATBERG_SEED);
  const stepM = 20;
  const startOffsetM = -KATBERG_ROAD_BACK_EXTENT_M - KATBERG_RUN_IN_M; // -65m back from start gate
  const endOffsetM = KATBERG_TOTAL_METERS + KATBERG_RUN_OUT_M; // +65m braking run-out

  const points: THREE.Vector3[] = [];
  const stageDistances: number[] = [];
  const elevationMs: number[] = [];

  let x = 0;
  let z = 0;
  // Heading generally North-West (-Z, -X) with rhythmic rally bends
  let heading = -0.35;

  const headingRateAt = (d: number): number => {
    if (d <= KATBERG_RUN_IN_M) return 0; // dead-straight clear run-in past sawmill yard
    if (d >= KATBERG_TOTAL_METERS - 25) return 0; // straight braking run-out across finish

    // Layered deterministic curvature profile per sector:
    // Sector 1 (0-1100): fast logging straights + medium sweepers
    // Sector 2 (1100-2400): tighter plantation S-bends
    // Sector 3 (2400-3650): narrow rock-cut cliff bends
    // Sector 4 (3650-4800): sweeping summit canopy curves
    if (d < 1100) {
      return (
        Math.sin((d - 40) * 0.0085) * 0.0068 +
        Math.sin(d * 0.021) * 0.0032
      );
    }
    if (d < 2400) {
      return (
        Math.sin((d - 1100) * 0.0115) * 0.0095 +
        Math.cos((d - 1100) * 0.026) * 0.0046
      );
    }
    if (d < 3650) {
      return (
        Math.sin((d - 2400) * 0.0135) * 0.0118 +
        Math.sin((d - 2400) * 0.031 + 0.7) * 0.0052
      );
    }
    return (
      Math.sin((d - 3650) * 0.0092) * 0.0082 +
      Math.cos((d - 3650) * 0.019) * 0.0034
    );
  };

  // Precompute forward from d = 0
  const forwardPts: { d: number; x: number; z: number; elevM: number }[] = [];
  for (let d = 0; d <= endOffsetM; d += stepM) {
    const elevM = sampleForwardElevationM(d);
    forwardPts.push({ d, x, z, elevM });
    const k = headingRateAt(d) + (d > 80 && d < KATBERG_TOTAL_METERS - 60 ? (rand() - 0.5) * 0.0014 : 0);
    // Keep heading bounded within [-1.15, +0.45] rad so route climbs steadily with zero self-intersection
    heading = THREE.MathUtils.clamp(heading + k * stepM, -1.18, 0.42);
    // Gently pull back toward NW (-0.38 rad) so route stays well framed
    heading += (-0.38 - heading) * 0.012;
    x += Math.sin(heading) * stepM;
    z -= Math.cos(heading) * stepM;
  }

  // Extend backwards straight along initial heading so road extends >= 25m behind start gate
  const initHeading = -0.35;
  const backPts: { d: number; x: number; z: number; elevM: number }[] = [];
  for (let d = startOffsetM; d < 0; d += stepM) {
    backPts.push({
      d,
      x: Math.sin(initHeading) * d,
      z: -Math.cos(initHeading) * d,
      elevM: KATBERG_START_ELEV_M,
    });
  }

  const all = [...backPts, ...forwardPts];
  for (const p of all) {
    const worldY = (p.elevM - KATBERG_START_ELEV_M) * WORLD_ELEV_SCALE;
    points.push(new THREE.Vector3(p.x, worldY, p.z));
    stageDistances.push(p.d);
    elevationMs.push(p.elevM);
  }

  return { extendedPoints: points, stageDistances, elevationMs };
}

function buildBlindCrests(samples: TrackSample[]): BlindCrestSpec[] {
  const crests: BlindCrestSpec[] = [];
  const step = 4; // 4m sample spacing
  const window = 6; // 24m chord each side
  let lastCrestD = -100;

  for (let i = window; i < samples.length - window; i++) {
    const s = samples[i];
    if (s.distance < 120 || s.distance > KATBERG_TOTAL_METERS - 120) continue;
    const before = samples[i - window];
    const after = samples[i + window];
    // Vertical curvature metric scaled for crest-hop readability: negative = convex blind crest
    const slopeBefore = (s.position.y - before.position.y) / Math.max(1, s.distance - before.distance);
    const slopeAfter = (after.position.y - s.position.y) / Math.max(1, after.distance - s.distance);
    const vertCurvature = (slopeAfter - slopeBefore) * 4.5;
    if (vertCurvature < -0.18 && s.distance - lastCrestD > 160) {
      crests.push({
        distanceM: Math.round(s.distance),
        verticalCurvature: Number(vertCurvature.toFixed(3)),
        heightM: Math.round(s.elevationM),
      });
      lastCrestD = s.distance;
    }
  }
  return crests;
}

function countResampledCorners(samples: TrackSample[]): number {
  let count = 0;
  let inCorner = false;
  let lastCornerEnd = -80;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const sharp = s.curvature > 0.0095;
    if (sharp && !inCorner && s.distance - lastCornerEnd >= 45) {
      count++;
      inCorner = true;
    } else if (!sharp && inCorner) {
      inCorner = false;
      lastCornerEnd = s.distance;
    }
  }
  return count;
}

function buildDynamicPaceNotes(samples: TrackSample[], reversed: boolean, crests: BlindCrestSpec[]): PaceNote[] {
  const notes: PaceNote[] = [
    {
      id: reversed ? 'kb_rev_start' : 'kb_start',
      direction: 'drift',
      severity: 5,
      callText: reversed ? 'Summit Drop · Stay Center' : 'Timber Yard · Straight',
      subText: reversed ? '1625m ASL · Damp Canopy Descent' : '925m ASL · Katberg R351 West',
      triggerDist: 0,
    },
  ];

  // Extract major turn callouts directly from the single-source-of-truth resampled spline
  let lastNoteD = 120;
  for (let i = 10; i < samples.length - 12; i += 4) {
    const s = samples[i];
    if (s.distance - lastNoteD < 155 || s.distance > KATBERG_TOTAL_METERS - 220) continue;
    if (s.curvature < 0.009) continue;

    const prev = samples[Math.max(0, i - 6)].tangent;
    const next = samples[Math.min(samples.length - 1, i + 6)].tangent;
    const crossY = prev.x * next.z - prev.z * next.x;
    const isRight = crossY >= 0;

    const severity: 2 | 3 | 4 | 5 =
      s.curvature > 0.0155 ? 2 : s.curvature > 0.013 ? 3 : s.curvature > 0.0108 ? 4 : 5;
    const dir =
      severity <= 2 ? (isRight ? 'hairpin-right' : 'hairpin-left') : isRight ? 'right' : 'left';
    const turnWord = isRight ? 'Right' : 'Left';
    const suffix = severity <= 2 ? 'Tightens' : severity === 3 ? 'Caution' : 'Long';

    notes.push({
      id: `kb_${reversed ? 'rev_' : ''}c_${Math.round(s.distance)}`,
      direction: dir,
      severity,
      callText: `${severity} ${turnWord} · ${suffix}`,
      subText: `${Math.round(s.elevationM)}m ASL`,
      triggerDist: Math.max(0, Math.round(s.distance - 55)),
    });
    lastNoteD = s.distance;
  }

  for (const crest of crests.slice(0, 4)) {
    if (notes.some((n) => Math.abs(n.triggerDist - (crest.distanceM - 45)) < 85)) continue;
    notes.push({
      id: `kb_${reversed ? 'rev_' : ''}crest_${crest.distanceM}`,
      direction: 'crest',
      severity: 3,
      callText: 'Blind Crest · Keep Center',
      subText: `${crest.heightM}m ASL`,
      triggerDist: Math.max(40, crest.distanceM - 55),
    });
  }

  notes.push({
    id: reversed ? 'kb_rev_finish' : 'kb_finish',
    direction: 'finish',
    severity: 6,
    callText: reversed ? 'Sawmill Finish · Brake Hard' : 'Canopy Finish · 60m Run-Out',
    subText: `${reversed ? KATBERG_START_ELEV_M : KATBERG_SUMMIT_ELEV_M}m ASL`,
    triggerDist: KATBERG_TOTAL_METERS - 180,
  });

  return notes.sort((a, b) => a.triggerDist - b.triggerDist);
}

export interface KatbergStageDefinition {
  stageId: StageId;
  name: string;
  reversed: boolean;
  seed: number;
  includeBuildingsOrHouses: false;
  totalDistanceM: number;
  splitDistancesM: readonly number[];
  sectors: readonly KatbergSectorSpec[];
  offCamberZonesM: readonly OffCamberZone[];
  wetMudAndPuddleRangesM: readonly WetMudRange[];
  blindCrestDistancesM: readonly BlindCrestSpec[];
  environmentProfile: KatbergEnvironmentProfile;
  surfaceOverrides: typeof KATBERG_SURFACE_OVERRIDES;
  curvePoints: THREE.Vector3[];
  extendedBackDistanceM: number;
  extendedTailDistanceM: number;
  paceNotes: PaceNote[];
  bundle: StageAreaBundle;
}

export interface KatbergBlendedSurface {
  lateralGrip: number;
  rollingDrag: number;
  visualRoughness: number;
  roughnessMapValue: number;
  bumpScale: number;
  activeKey: KatbergSurfaceKey;
  label: string;
  wetMudWeight: number;
  dustTintHex: number;
}

/**
 * KatbergTrack implements the exact runtime contract expected by physics.ts,
 * offRoadRecovery.ts, replay.ts, rewind.ts, and RallyViewport.tsx.
 */
export class KatbergTrack {
  readonly stageId: StageId;
  readonly reversed: boolean;
  readonly totalDistanceM = KATBERG_TOTAL_METERS;
  readonly totalWorldLength: number;
  readonly splitDistancesM = KATBERG_SPLIT_DISTANCES_M;
  readonly environmentProfile = KATBERG_ENVIRONMENT_PROFILE;
  readonly suspensionStiffness = KATBERG_ENVIRONMENT_PROFILE.suspensionStiffness;
  readonly surfaceOverrides = KATBERG_SURFACE_OVERRIDES;
  readonly includeBuildingsOrHouses = false as const;

  readonly curve: THREE.CatmullRomCurve3;
  readonly extendedCurve: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly sampleStep = 4;
  readonly paceNotes: PaceNote[];
  readonly blindCrestDistancesM: readonly BlindCrestSpec[];
  readonly offCamberZonesM: readonly OffCamberZone[];
  readonly wetMudAndPuddleRangesM: readonly WetMudRange[];
  readonly sectors: readonly KatbergSectorSpec[];
  readonly bundle: StageAreaBundle;

  readonly minimapControlPoints: readonly (readonly [number, number, number])[];
  readonly minimapBoundsXZ: { minX: number; maxX: number; minZ: number; maxZ: number };

  private readonly sampleElevM: number[] = [];
  private readonly backExtendSamples: THREE.Vector3[] = [];
  private readonly tailExtendSamples: THREE.Vector3[] = [];
  private readonly _projOut = {
    index: 0,
    t: 0,
    lateral: 0,
    distSq: 0,
    sample: null as unknown as TrackSample,
  };
  private readonly _terrainOut = { height: 0, roadDist: 0, bankAngle: 0 };

  constructor(reversed = false) {
    this.reversed = reversed;
    this.stageId = reversed ? 'katberg-timber-run-rev' : 'katberg-timber-run';

    const generated = generateKatbergForwardPoints();
    // Slice exact playable [0 .. KATBERG_TOTAL_METERS] core points
    const playPts: THREE.Vector3[] = [];
    const backPts: THREE.Vector3[] = [];
    const tailPts: THREE.Vector3[] = [];
    for (let i = 0; i < generated.extendedPoints.length; i++) {
      const d = generated.stageDistances[i];
      if (d < 0) backPts.push(generated.extendedPoints[i].clone());
      else if (d <= KATBERG_TOTAL_METERS) playPts.push(generated.extendedPoints[i].clone());
      else tailPts.push(generated.extendedPoints[i].clone());
    }

    const orderedPlayPts = reversed ? [...playPts].reverse() : playPts;
    const orderedBack = reversed ? [...tailPts].reverse() : backPts;
    const orderedTail = reversed ? [...backPts].reverse() : tailPts;
    this.backExtendSamples = orderedBack;
    this.tailExtendSamples = orderedTail;

    this.curve = new THREE.CatmullRomCurve3(orderedPlayPts, false, 'catmullrom', 0.35);
    this.extendedCurve = new THREE.CatmullRomCurve3(
      [...orderedBack, ...orderedPlayPts, ...orderedTail],
      false,
      'catmullrom',
      0.35
    );
    this.totalWorldLength = this.curve.getLength();

    this.offCamberZonesM = reversed
      ? FORWARD_OFF_CAMBER_ZONES.map((z) => ({
          startM: KATBERG_TOTAL_METERS - z.endM,
          endM: KATBERG_TOTAL_METERS - z.startM,
          bankRad: -z.bankRad,
        })).sort((a, b) => a.startM - b.startM)
      : [...FORWARD_OFF_CAMBER_ZONES];

    this.wetMudAndPuddleRangesM = reversed
      ? FORWARD_WET_MUD_RANGES.map((w) => ({
          startM: KATBERG_TOTAL_METERS - w.endM,
          endM: KATBERG_TOTAL_METERS - w.startM,
          depthM: w.depthM,
        })).sort((a, b) => a.startM - b.startM)
      : [...FORWARD_WET_MUD_RANGES];

    this.sectors = reversed
      ? KATBERG_SECTORS.map((sec) => ({
          ...sec,
          startM: KATBERG_TOTAL_METERS - sec.endM,
          endM: KATBERG_TOTAL_METERS - sec.startM,
          startElevM: sec.endElevM,
          endElevM: sec.startElevM,
        })).sort((a, b) => a.startM - b.startM)
      : [...KATBERG_SECTORS];

    const sampleCount = Math.floor(KATBERG_TOTAL_METERS / this.sampleStep);
    const up = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i <= sampleCount; i++) {
      const dist = Math.min(KATBERG_TOTAL_METERS, i * this.sampleStep);
      const t = dist / KATBERG_TOTAL_METERS;
      const forwardD = reversed ? KATBERG_TOTAL_METERS - dist : dist;
      const position = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, up).normalize();
      const elevM = sampleForwardElevationM(forwardD);
      const halfW = computeForwardHalfWidth(forwardD);
      const sector = getSectorAtForwardDistance(forwardD);
      const wetW = this.getWetMudWeightAt(dist);
      const surfKey: KatbergSurfaceKey = wetW > 0.35 ? 'wet_mud' : sector.baseSurface;

      this.sampleElevM.push(elevM);
      this.samples.push({
        t,
        distance: dist,
        position,
        tangent,
        right,
        width: halfW * 2,
        elevationM: elevM,
        zone: sector.zone,
        surface: toPhysicsSurface(surfKey),
        curvature: 0,
      });
    }

    // Compute smoothed curvature once from the single-source-of-truth resampled spline
    for (let i = 0; i < this.samples.length; i++) {
      const prev = this.samples[Math.max(0, i - 5)].tangent;
      const next = this.samples[Math.min(this.samples.length - 1, i + 5)].tangent;
      const dot = THREE.MathUtils.clamp(prev.x * next.x + prev.z * next.z, -1, 1);
      const angle = Math.acos(dot);
      const arcSpan = Math.max(1, (Math.min(this.samples.length - 1, i + 5) - Math.max(0, i - 5)) * this.sampleStep);
      this.samples[i].curvature = angle / arcSpan;
    }

    this.blindCrestDistancesM = buildBlindCrests(this.samples);
    this.paceNotes = buildDynamicPaceNotes(this.samples, reversed, [...this.blindCrestDistancesM]);

    const isolation = isolateStageSpurs(
      (d) => this.getSampleAtDistance(d),
      KATBERG_SEED,
      reversed
    );
    const resampledCornerCount = countResampledCorners(this.samples);
    this.bundle = {
      stageId: this.stageId,
      seed: KATBERG_SEED,
      includeBuildingsOrHouses: false,
      lengthMeters: KATBERG_TOTAL_METERS,
      elevationStartM: reversed ? KATBERG_SUMMIT_ELEV_M : KATBERG_START_ELEV_M,
      elevationEndM: reversed ? KATBERG_START_ELEV_M : KATBERG_SUMMIT_ELEV_M,
      elevationGainMeters: reversed
        ? KATBERG_START_ELEV_M - KATBERG_SUMMIT_ELEV_M
        : KATBERG_SUMMIT_ELEV_M - KATBERG_START_ELEV_M,
      resampledCornerCount,
      severedLoopCount: isolation.severedLoopCount,
      sealedJunctionCount: isolation.sealedJunctionCount,
      prunedSpurCount: isolation.prunedSpurCount,
      runInClearMeters: KATBERG_RUN_IN_M,
      runOutBrakeMeters: KATBERG_RUN_OUT_M,
      junctionAnchors: isolation.anchors,
    };

    // Build compact minimap trace & XZ bounds
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const pts: [number, number, number][] = [];
    for (let i = 0; i < this.samples.length; i += 8) {
      const p = this.samples[i].position;
      pts.push([p.x, p.y, p.z]);
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const last = this.samples[this.samples.length - 1].position;
    pts.push([last.x, last.y, last.z]);
    this.minimapControlPoints = pts;
    this.minimapBoundsXZ = { minX, maxX, minZ, maxZ };
  }

  getSectorAt(distanceM: number): KatbergSectorSpec {
    const clamped = THREE.MathUtils.clamp(distanceM, 0, KATBERG_TOTAL_METERS);
    for (let i = 0; i < this.sectors.length; i++) {
      if (clamped <= this.sectors[i].endM) return this.sectors[i];
    }
    return this.sectors[this.sectors.length - 1];
  }

  getBankAngleAt(distanceM: number): number {
    for (let i = 0; i < this.offCamberZonesM.length; i++) {
      const z = this.offCamberZonesM[i];
      if (distanceM >= z.startM - 12 && distanceM <= z.endM + 12) {
        const enter = THREE.MathUtils.smoothstep(distanceM, z.startM - 12, z.startM + 14);
        const exit = 1 - THREE.MathUtils.smoothstep(distanceM, z.endM - 14, z.endM + 12);
        return z.bankRad * enter * exit;
      }
    }
    return 0;
  }

  getWetMudWeightAt(distanceM: number): number {
    let w = 0;
    for (let i = 0; i < this.wetMudAndPuddleRangesM.length; i++) {
      const r = this.wetMudAndPuddleRangesM[i];
      if (distanceM >= r.startM - 4 && distanceM <= r.endM + 4) {
        // Exact 8m smoothstep transition (+/-4m around range edges)
        const enter = THREE.MathUtils.smoothstep(distanceM, r.startM - 4, r.startM + 4);
        const exit = 1 - THREE.MathUtils.smoothstep(distanceM, r.endM - 4, r.endM + 4);
        w = Math.max(w, enter * exit);
      }
    }
    return w;
  }

  getBlendedSurfaceAt(distanceM: number): KatbergBlendedSurface {
    const clamped = THREE.MathUtils.clamp(distanceM, 0, KATBERG_TOTAL_METERS);
    const wetW = this.getWetMudWeightAt(clamped);

    // Smooth 8m transitions across Katberg sector boundaries
    const s1 = this.reversed ? 1150 : 1100;
    const s2 = this.reversed ? 2400 : 2400;
    const s3 = this.reversed ? 3700 : 3650;

    const dryOrder: readonly KatbergSurfaceKey[] = this.reversed
      ? ['clay', 'rocky_gravel', 'gravel', 'gravel']
      : ['gravel', 'gravel', 'rocky_gravel', 'clay'];

    const t12 = THREE.MathUtils.smoothstep(clamped, s1 - 4, s1 + 4);
    const t23 = THREE.MathUtils.smoothstep(clamped, s2 - 4, s2 + 4);
    const t34 = THREE.MathUtils.smoothstep(clamped, s3 - 4, s3 + 4);

    type SurfaceNums = Omit<KatbergSurfaceOverride, 'key' | 'label'>;
    const mixOverride = (a: SurfaceNums, b: SurfaceNums, t: number): SurfaceNums => ({
      lateralGrip: THREE.MathUtils.lerp(a.lateralGrip, b.lateralGrip, t),
      rollingDrag: THREE.MathUtils.lerp(a.rollingDrag, b.rollingDrag, t),
      visualRoughness: THREE.MathUtils.lerp(a.visualRoughness, b.visualRoughness, t),
      roughnessMapValue: THREE.MathUtils.lerp(a.roughnessMapValue, b.roughnessMapValue, t),
      bumpScale: THREE.MathUtils.lerp(a.bumpScale, b.bumpScale, t),
      dustTintHex: t >= 0.5 ? b.dustTintHex : a.dustTintHex,
    });

    let base: SurfaceNums = mixOverride(KATBERG_SURFACE_OVERRIDES[dryOrder[0]], KATBERG_SURFACE_OVERRIDES[dryOrder[1]], t12);
    base = mixOverride(base, KATBERG_SURFACE_OVERRIDES[dryOrder[2]], t23);
    base = mixOverride(base, KATBERG_SURFACE_OVERRIDES[dryOrder[3]], t34);

    const wet = KATBERG_SURFACE_OVERRIDES.wet_mud;
    const blended = mixOverride(base, wet, wetW);
    const secKey = this.getSectorAt(clamped).baseSurface;
    const activeKey: KatbergSurfaceKey = wetW > 0.35 ? 'wet_mud' : secKey;

    return {
      ...blended,
      activeKey,
      label: KATBERG_SURFACE_OVERRIDES[activeKey].label,
      wetMudWeight: wetW,
    };
  }

  getExtendedSamples(spacingM = 4): {
    distance: number;
    position: THREE.Vector3;
    tangent: THREE.Vector3;
    right: THREE.Vector3;
    halfWidth: number;
    bankRad: number;
    wetWeight: number;
    elevationM: number;
    bumpScale: number;
  }[] {
    const out: {
      distance: number;
      position: THREE.Vector3;
      tangent: THREE.Vector3;
      right: THREE.Vector3;
      halfWidth: number;
      bankRad: number;
      wetWeight: number;
      elevationM: number;
      bumpScale: number;
    }[] = [];
    const up = new THREE.Vector3(0, 1, 0);

    // 25m straight skirted extension behind start line
    const s0 = this.samples[0];
    for (let d = -KATBERG_ROAD_BACK_EXTENT_M; d < 0; d += spacingM) {
      const pos = s0.position.clone().addScaledVector(s0.tangent, d);
      pos.y = s0.position.y + s0.tangent.y * d;
      out.push({
        distance: d,
        position: pos,
        tangent: s0.tangent.clone(),
        right: s0.right.clone(),
        halfWidth: s0.width * 0.5,
        bankRad: 0,
        wetWeight: 0,
        elevationM: s0.elevationM,
        bumpScale: this.getSectorAt(0).bumpScale,
      });
    }

    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      out.push({
        distance: s.distance,
        position: s.position.clone(),
        tangent: s.tangent.clone(),
        right: s.right.clone(),
        halfWidth: s.width * 0.5,
        bankRad: this.getBankAngleAt(s.distance),
        wetWeight: this.getWetMudWeightAt(s.distance),
        elevationM: s.elevationM,
        bumpScale: this.getSectorAt(s.distance).bumpScale,
      });
    }

    // 60m+ straight braking run-out past finish line
    const sEnd = this.samples[this.samples.length - 1];
    for (let d = KATBERG_TOTAL_METERS + spacingM; d <= KATBERG_TOTAL_METERS + KATBERG_RUN_OUT_M; d += spacingM) {
      const delta = d - KATBERG_TOTAL_METERS;
      const pos = sEnd.position.clone().addScaledVector(sEnd.tangent, delta);
      pos.y = sEnd.position.y + sEnd.tangent.y * delta;
      const right = new THREE.Vector3().crossVectors(sEnd.tangent, up).normalize();
      out.push({
        distance: d,
        position: pos,
        tangent: sEnd.tangent.clone(),
        right,
        halfWidth: sEnd.width * 0.5,
        bankRad: 0,
        wetWeight: 0,
        elevationM: sEnd.elevationM,
        bumpScale: this.getSectorAt(KATBERG_TOTAL_METERS).bumpScale,
      });
    }
    return out;
  }

  getSampleAtDistance(distanceM: number): TrackSample {
    const clamped = THREE.MathUtils.clamp(distanceM, 0, KATBERG_TOTAL_METERS);
    const f = clamped / this.sampleStep;
    const i0 = Math.min(this.samples.length - 2, Math.max(0, Math.floor(f)));
    const i1 = i0 + 1;
    const alpha = f - i0;
    const s0 = this.samples[i0];
    const s1 = this.samples[i1];
    return {
      t: THREE.MathUtils.lerp(s0.t, s1.t, alpha),
      distance: clamped,
      position: s0.position.clone().lerp(s1.position, alpha),
      tangent: s0.tangent.clone().lerp(s1.tangent, alpha).normalize(),
      right: s0.right.clone().lerp(s1.right, alpha).normalize(),
      width: THREE.MathUtils.lerp(s0.width, s1.width, alpha),
      elevationM: THREE.MathUtils.lerp(s0.elevationM, s1.elevationM, alpha),
      zone: alpha < 0.5 ? s0.zone : s1.zone,
      surface: alpha < 0.5 ? s0.surface : s1.surface,
      curvature: THREE.MathUtils.lerp(s0.curvature, s1.curvature, alpha),
    };
  }

  private _projectInternal(x: number, z: number, hintIdx = 0): {
    index: number;
    t: number;
    lateral: number;
    distSq: number;
    interpDist: number;
    halfW: number;
    roadY: number;
    zone: StageZone;
  } {
    const n = this.samples.length;
    const window = 64;
    const start = Math.max(0, hintIdx - window);
    const end = Math.min(n - 1, hintIdx + window);
    let bestIdx = Math.max(0, Math.min(n - 1, hintIdx));
    let bestDistSq = Infinity;

    for (let i = start; i <= end; i++) {
      const p = this.samples[i].position;
      const dx = x - p.x;
      const dz = z - p.z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    if (bestDistSq > 45 * 45) {
      for (let i = 0; i < n; i++) {
        const p = this.samples[i].position;
        const dx = x - p.x;
        const dz = z - p.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    // Continuous projection onto adjacent segments [bestIdx-1, bestIdx] and [bestIdx, bestIdx+1]
    // (eliminates discrete 4m sample-seam jumps of ~7.8cm right down the centerline).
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
    const segNext = bestIdx < n - 1 ? projectSeg(bestIdx, bestIdx + 1) : null;
    const chosen =
      segPrev && segNext
        ? segPrev.d2 <= segNext.d2
          ? segPrev
          : segNext
        : segPrev || segNext || { iA: bestIdx, iB: bestIdx, u: 0, d2: bestDistSq };

    const sA = this.samples[chosen.iA];
    const sB = this.samples[chosen.iB];
    const u = chosen.u;
    const interpDist = THREE.MathUtils.lerp(sA.distance, sB.distance, u);
    const px = THREE.MathUtils.lerp(sA.position.x, sB.position.x, u);
    const py = THREE.MathUtils.lerp(sA.position.y, sB.position.y, u);
    const pz = THREE.MathUtils.lerp(sA.position.z, sB.position.z, u);
    let rX = THREE.MathUtils.lerp(sA.right.x, sB.right.x, u);
    let rZ = THREE.MathUtils.lerp(sA.right.z, sB.right.z, u);
    const rLen = Math.hypot(rX, rZ) || 1;
    rX /= rLen;
    rZ /= rLen;

    return {
      index: chosen.iA,
      t: THREE.MathUtils.lerp(sA.t, sB.t, u),
      lateral: (x - px) * rX + (z - pz) * rZ,
      distSq: chosen.d2,
      interpDist,
      halfW: THREE.MathUtils.lerp(sA.width, sB.width, u) * 0.5,
      roadY: py,
      zone: u < 0.5 ? sA.zone : sB.zone,
    };
  }

  projectXZ(x: number, z: number, hintIdx = 0) {
    const p = this._projectInternal(x, z, hintIdx);
    const interp = this.getSampleAtDistance(p.interpDist);
    const lateral = (x - interp.position.x) * interp.right.x + (z - interp.position.z) * interp.right.z;

    this._projOut.index = p.index;
    this._projOut.t = interp.t;
    this._projOut.lateral = lateral;
    this._projOut.distSq = p.distSq;
    this._projOut.sample = interp;
    return this._projOut;
  }

  getTerrainHeight(x: number, z: number, includeRoadTrench = false, hintIdx?: number): { height: number; roadDist: number } {
    // Use non-aliasing internal projection so getTerrainSurface() never clobbers _projOut
    const p = this._projectInternal(x, z, hintIdx ?? 0);
    const halfW = p.halfW;
    const absLat = Math.abs(p.lateral);
    const sideSign = p.lateral >= 0 ? 1 : -1;
    const roadY = p.roadY;

    // Anti-bury guardrail (when includeRoadTrench=true): recess terrain vertices smoothly to roadY - 0.16m
    // across roadHalfWidth + 0.6m with a tight 0.75m shoulder transition.
    // When includeRoadTrench=false (physics & drivable ground), never dip into the recess bed.
    const recessY = includeRoadTrench ? roadY - 0.16 : roadY;
    const shoulderBlend = THREE.MathUtils.smoothstep(absLat, halfW + 0.6, halfW + 1.35);

    if (shoulderBlend <= 0.001) {
      this._terrainOut.height = recessY;
      this._terrainOut.roadDist = absLat;
      return this._terrainOut;
    }

    // Uphill cliff gallery on +right side, open valley drop on -right side (flipped naturally if reversed)
    const hillSign = this.reversed ? -sideSign : sideSign;
    const noise = fbm2D(x * 0.011, z * 0.011, 3) - 0.48;
    const hillRamp = THREE.MathUtils.smoothstep(absLat, halfW + 0.6, halfW + 12.0);
    const slopeLat = Math.max(0, absLat - halfW - 0.6);
    const cliffStart = this.reversed ? 1150 : 2400;
    const cliffEnd = this.reversed ? 2400 : 3650;
    const cliffBlend =
      THREE.MathUtils.smoothstep(p.interpDist, cliffStart - 20, cliffStart + 20) *
      (1 - THREE.MathUtils.smoothstep(p.interpDist, cliffEnd - 20, cliffEnd + 20));
    const ridgeNormal =
      hillSign > 0
        ? THREE.MathUtils.clamp(slopeLat * 0.24, 0, 14)
        : -THREE.MathUtils.clamp(slopeLat * 0.18, 0, 16);
    const ridgeCliff =
      hillSign > 0
        ? THREE.MathUtils.clamp(slopeLat * 0.52, 0, 26)
        : -THREE.MathUtils.clamp(slopeLat * 0.34, 0, 28);
    const ridgeExtra = THREE.MathUtils.lerp(ridgeNormal, ridgeCliff, cliffBlend);

    const macroHill = noise * Math.min(22, absLat * 0.38) * hillRamp;
    const naturalY = (includeRoadTrench ? roadY - 0.06 : roadY) + ridgeExtra + macroHill;
    this._terrainOut.height = includeRoadTrench
      ? THREE.MathUtils.lerp(recessY, naturalY, shoulderBlend)
      : naturalY;
    this._terrainOut.roadDist = absLat;
    return this._terrainOut;
  }

  getTerrainSurface(x: number, z: number, outNormal: THREE.Vector3, hintIdx?: number): number {
    const eps = 1.0;
    const hC = this.getTerrainHeight(x, z, false, hintIdx).height;
    const hX = this.getTerrainHeight(x + eps, z, false, hintIdx).height;
    const hZ = this.getTerrainHeight(x, z + eps, false, hintIdx).height;
    outNormal.set(hC - hX, eps, hC - hZ).normalize();
    return hC;
  }

  /**
   * Returns shallow puddle water contact inside wetMudAndPuddleRangesM so spray & audio react dynamically.
   */
  getLocalWater(x: number, z: number, hintIdx = 0): LocalWater {
    const proj = this.projectXZ(x, z, hintIdx);
    const wetW = this.getWetMudWeightAt(proj.sample.distance);
    const absLat = Math.abs(proj.lateral);
    if (wetW <= 0.05 || absLat > proj.sample.width * 0.55) {
      return { coverage: 0, depth: 0, surfaceY: proj.sample.position.y, groundY: proj.sample.position.y };
    }
    const puddleMask = wetW * (0.45 + 0.55 * Math.max(0, Math.sin(proj.sample.distance * 0.19 + proj.lateral * 1.4)));
    const depth = puddleMask * 0.065;
    return {
      coverage: THREE.MathUtils.clamp(puddleMask, 0, 1),
      depth,
      surfaceY: proj.sample.position.y + 0.02,
      groundY: proj.sample.position.y - 0.01,
    };
  }

  isFordDeck(_x: number, _z: number): boolean {
    void _x;
    void _z;
    return false;
  }

  isRoadsidePositionClear(x: number, z: number, minPad = 0.8): boolean {
    const proj = this.projectXZ(x, z, 0);
    return Math.abs(proj.lateral) >= proj.sample.width * 0.5 + minPad;
  }

  getBackAndTailCounts() {
    return { back: this.backExtendSamples.length, tail: this.tailExtendSamples.length };
  }
}

export function createKatbergTimberDefinition(): KatbergStageDefinition {
  const track = new KatbergTrack(false);
  return {
    stageId: 'katberg-timber-run',
    name: 'Katberg Timber Run',
    reversed: false,
    seed: KATBERG_SEED,
    includeBuildingsOrHouses: false,
    totalDistanceM: KATBERG_TOTAL_METERS,
    splitDistancesM: KATBERG_SPLIT_DISTANCES_M,
    sectors: track.sectors,
    offCamberZonesM: track.offCamberZonesM,
    wetMudAndPuddleRangesM: track.wetMudAndPuddleRangesM,
    blindCrestDistancesM: track.blindCrestDistancesM,
    environmentProfile: KATBERG_ENVIRONMENT_PROFILE,
    surfaceOverrides: KATBERG_SURFACE_OVERRIDES,
    curvePoints: track.samples.map((s) => s.position.clone()),
    extendedBackDistanceM: KATBERG_ROAD_BACK_EXTENT_M,
    extendedTailDistanceM: KATBERG_RUN_OUT_M,
    paceNotes: track.paceNotes,
    bundle: track.bundle,
  };
}

export function createKatbergReverseDefinition(): KatbergStageDefinition {
  const track = new KatbergTrack(true);
  return {
    stageId: 'katberg-timber-run-rev',
    name: 'Katberg Timber Run (Rev)',
    reversed: true,
    seed: KATBERG_SEED,
    includeBuildingsOrHouses: false,
    totalDistanceM: KATBERG_TOTAL_METERS,
    splitDistancesM: KATBERG_SPLIT_DISTANCES_M,
    sectors: track.sectors,
    offCamberZonesM: track.offCamberZonesM,
    wetMudAndPuddleRangesM: track.wetMudAndPuddleRangesM,
    blindCrestDistancesM: track.blindCrestDistancesM,
    environmentProfile: KATBERG_ENVIRONMENT_PROFILE,
    surfaceOverrides: KATBERG_SURFACE_OVERRIDES,
    curvePoints: track.samples.map((s) => s.position.clone()),
    extendedBackDistanceM: KATBERG_ROAD_BACK_EXTENT_M,
    extendedTailDistanceM: KATBERG_RUN_OUT_M,
    paceNotes: track.paceNotes,
    bundle: track.bundle,
  };
}

/**
 * Helper to compute Katberg dawn atmospheric mist density and color from live ASL elevation.
 * Ramps strictly from 1050m ASL to 1580m ASL and caps density at 0.0085.
 */
export function sampleKatbergAtmosphere(elevationM: number, timeSec: number) {
  const env = KATBERG_ENVIRONMENT_PROFILE;
  const mistT = THREE.MathUtils.smoothstep(elevationM, env.mistStartElevM, env.mistEndElevM);
  const pulse = 0.04 * Math.sin(timeSec * 0.28 + elevationM * 0.01);
  const mistFactor = THREE.MathUtils.clamp(mistT + pulse * mistT, 0, 1);
  const fogDensity = Math.min(
    env.maxFogDensity,
    THREE.MathUtils.lerp(env.minFogDensity, env.maxFogDensity, mistFactor)
  );
  const horizonColor = new THREE.Color(env.skyHorizonHex);
  const mistColor = new THREE.Color(env.fogColorHex);
  const fogColor = horizonColor.clone().lerp(mistColor, mistFactor * 0.8);
  const headlightAlpha = THREE.MathUtils.smoothstep(mistFactor, 0.28, 0.82);

  return {
    fogDensity,
    fogColor,
    skyTopColor: new THREE.Color(env.skyZenithHex).lerp(mistColor, mistFactor * 0.45),
    skyHorizonColor: fogColor.clone(),
    mistFactor,
    bankSurge: pulse,
    sunbeamOpacity: THREE.MathUtils.lerp(0.11, 0.02, mistFactor),
    highBankOpacity: THREE.MathUtils.lerp(0.06, 0.34, mistFactor),
    valleyWispOpacity: THREE.MathUtils.lerp(0.12, 0.30, mistFactor),
    localVeilOpacity: THREE.MathUtils.lerp(0.0, 0.22, mistFactor),
    headlightAlpha,
    atmosphereLabel:
      mistFactor > 0.72 ? 'Thick Inkungu' : mistFactor > 0.35 ? 'High Canopy Mist' : 'Dawn Pines',
  };
}
