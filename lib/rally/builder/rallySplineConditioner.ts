import * as THREE from 'three';
import type { GraphSurface } from '../hogsbackWorldBundle';
import { queryBiomeAt } from '../hogsbackWorldBundle';
import type { PaceNote } from '../types';
import type { RallyRouteResult, RoutedSpurStub } from './rallyPathRouter';

export interface ConditionedSample {
  distanceM: number;
  x: number;
  /** Local world Y (relative to stage start Y = 1.8m). */
  y: number;
  /** Real ASL elevation in meters for telemetry & mist atmosphere. */
  elevM: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  rz: number;
  curvature: number;
  /** Signed turn direction (+1 right, -1 left). */
  turnSign: -1 | 0 | 1;
  /** Road half-width in meters (eased over 18m ramps). */
  halfWidth: number;
  /** Cross-slope banking angle in radians (inward bank on sweepers). */
  bankAngle: number;
  surface: GraphSurface;
  isFord: boolean;
  isBridge: boolean;
  /** Grade ratio dy/ds. */
  grade: number;
}

export interface SurfaceTransitionEvent {
  distanceM: number;
  from: GraphSurface;
  to: GraphSurface;
  label: string;
}

export interface ConditionedStageSpline {
  samples: ConditionedSample[];
  totalLengthM: number;
  /** Index range covering playable [0 .. totalLengthM] (excluding aprons). */
  playStartIdx: number;
  playEndIdx: number;
  /** Exact length of the straight start run-in apron (35m). */
  startApronM: number;
  /** Exact length of the straight finish braking run-out apron (65m). */
  finishApronM: number;
  smoothedCornerCount: number;
  maxGradeAfterSmooth: number;
  elevMinM: number;
  elevMaxM: number;
  surfaceMeters: Record<GraphSurface, number>;
  transitions: SurfaceTransitionEvent[];
  severedSpurs: RoutedSpurStub[];
  severedLoopCount: number;
  splitDistancesM: number[];
  paceNotes: PaceNote[];
  /** Absolute ASL offset subtracted so world start Y sits near 1.8m. */
  baseElevM: number;
  /** XZ bounds of the playable stage. */
  boundsXZ: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Exact ford crossing distances along playable spline. */
  fordDistancesM: number[];
  /** Exact bridge spans [startM..endM] along playable spline (locked to bridge_deck, no riverbed dip). */
  bridgeSpans: { startM: number; endM: number }[];
  /** Playable meters falling inside clear_zone (village open grass mask). */
  clearZoneMeters: number;
  /** Auto-generated stage name from OSM road refs, rivers, peaks & dominant biome. */
  autoStageName: string;
  /** Raw stats carried forward for verification summary. */
  rawLengthM: number;
  rawCornerCount: number;
  estimatedDriveSec: number;
}

const START_APRON_M = 35;
const FINISH_APRON_M = 65;
const RESAMPLE_STEP_M = 2.8;
const MAX_GRADE = 0.17;

interface WorkPt {
  x: number;
  z: number;
  elevM: number;
  surface: GraphSurface;
  isFord: boolean;
  isBridge: boolean;
}

function rdpPoints(pts: WorkPt[], toleranceM: number): WorkPt[] {
  if (pts.length <= 2) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const denom = Math.hypot(dx, dz);
  let maxD = -1;
  let splitIdx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    // Preserve river ford & bridge anchors regardless of tolerance
    if (p.isFord || p.isBridge) {
      maxD = Infinity;
      splitIdx = i;
      break;
    }
    const d =
      denom < 1e-6
        ? Math.hypot(p.x - a.x, p.z - a.z)
        : Math.abs(dz * p.x - dx * p.z + b.x * a.z - b.z * a.x) / denom;
    if (d > maxD) {
      maxD = d;
      splitIdx = i;
    }
  }
  if (maxD > toleranceM) {
    const left = rdpPoints(pts.slice(0, splitIdx + 1), toleranceM);
    const right = rdpPoints(pts.slice(splitIdx), toleranceM);
    return left.slice(0, -1).concat(right);
  }
  return [a, b];
}

function surfaceToHalfWidth(surface: GraphSurface): number {
  switch (surface) {
    case 'asphalt':
      return 3.8;
    case 'gravel':
      return 3.4;
    case 'wet_mud':
      return 3.5;
    default:
      return 3.1;
  }
}

function surfaceShortLabel(s: GraphSurface): string {
  switch (s) {
    case 'asphalt':
      return 'TAR';
    case 'gravel':
      return 'GRAVEL';
    case 'wet_mud':
      return 'FORD';
    default:
      return 'SOIL';
  }
}

/**
 * 5-step "Build But Not Exact" Geometry Conditioning Pass:
 * 1. Douglas-Peucker jitter removal (tolerance = lerp(0.5, 2.8, smoothing))
 * 2. Quadratic Bezier corner fillet insertion on turns > 22 deg (radius <= 0.42 * minEdgeLen)
 * 3. Centripetal CatmullRomCurve3 uniform arc-length resampling (2.8m step)
 * 4. 2-pass Gaussian elevation smoothing (+/-4 samples, grade capped <= 17%) + banking (2-6 deg)
 * 5. Micro surface-flip merge (< 38m, preserving fords as wet_mud), 18m width tapering,
 *    35m start / 65m finish run-out aprons, splits & auto PaceNote[] derivation.
 */
export function conditionRallySpline(
  route: RallyRouteResult,
  smoothing = 0.65
): ConditionedStageSpline {
  const sClamp = THREE.MathUtils.clamp(smoothing, 0, 1);
  const work: WorkPt[] = route.points.map((p) => ({
    x: p.x,
    z: p.z,
    elevM: p.elevM,
    surface: p.isFord && !p.isBridge ? 'wet_mud' : p.surface,
    isFord: p.isFord && !p.isBridge,
    isBridge: p.isBridge,
  }));

  // 1. Douglas-Peucker micro-jitter strip
  const rdpTol = THREE.MathUtils.lerp(0.5, 2.8, sClamp);
  const simplified = rdpPoints(work, rdpTol);

  // 2. Corner fillet insertion on turns > 22 deg
  const filleted: WorkPt[] = [];
  if (simplified.length <= 2) {
    filleted.push(...simplified);
  } else {
    filleted.push(simplified[0]);
    const filletScale = THREE.MathUtils.lerp(0.18, 0.42, sClamp);
    for (let i = 1; i < simplified.length - 1; i++) {
      const prev = simplified[i - 1];
      const curr = simplified[i];
      const next = simplified[i + 1];
      const v1x = curr.x - prev.x;
      const v1z = curr.z - prev.z;
      const v2x = next.x - curr.x;
      const v2z = next.z - curr.z;
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 > 4 && l2 > 4) {
        const cosA = THREE.MathUtils.clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1);
        const turnDeg = Math.acos(cosA) * (180 / Math.PI);
        if (turnDeg > 22) {
          const r = Math.min(l1, l2) * filletScale;
          const ax = curr.x - (v1x / l1) * r;
          const az = curr.z - (v1z / l1) * r;
          const bx = curr.x + (v2x / l2) * r;
          const bz = curr.z + (v2z / l2) * r;
          const ae = curr.elevM - ((curr.elevM - prev.elevM) / l1) * r;
          const be = curr.elevM + ((next.elevM - curr.elevM) / l2) * r;
          for (const qt of [0, 0.33, 0.67, 1]) {
            const u = 1 - qt;
            filleted.push({
              x: u * u * ax + 2 * u * qt * curr.x + qt * qt * bx,
              z: u * u * az + 2 * u * qt * curr.z + qt * qt * bz,
              elevM: u * u * ae + 2 * u * qt * curr.elevM + qt * qt * be,
              surface: curr.surface,
              isFord: curr.isFord,
              isBridge: curr.isBridge,
            });
          }
          continue;
        }
      }
      filleted.push(curr);
    }
    filleted.push(simplified[simplified.length - 1]);
  }

  // Deduplicate ultra-close anchors before CatmullRomCurve3
  const cleanAnchors: WorkPt[] = [];
  for (const p of filleted) {
    if (cleanAnchors.length === 0) {
      cleanAnchors.push(p);
    } else {
      const prev = cleanAnchors[cleanAnchors.length - 1];
      if (Math.hypot(p.x - prev.x, p.z - prev.z) >= 1.5) {
        cleanAnchors.push(p);
      }
    }
  }
  if (cleanAnchors.length < 2) {
    cleanAnchors.push({ ...work[work.length - 1] });
  }

  // Add straight start run-in (35m) and finish braking run-out (65m) aprons
  const startTan = new THREE.Vector2(
    cleanAnchors[1].x - cleanAnchors[0].x,
    cleanAnchors[1].z - cleanAnchors[0].z
  ).normalize();
  const endTan = new THREE.Vector2(
    cleanAnchors[cleanAnchors.length - 1].x - cleanAnchors[cleanAnchors.length - 2].x,
    cleanAnchors[cleanAnchors.length - 1].z - cleanAnchors[cleanAnchors.length - 2].z
  ).normalize();

  const extendedAnchors: WorkPt[] = [
    {
      x: cleanAnchors[0].x - startTan.x * START_APRON_M,
      z: cleanAnchors[0].z - startTan.y * START_APRON_M,
      elevM: cleanAnchors[0].elevM,
      surface: cleanAnchors[0].surface,
      isFord: false,
      isBridge: false,
    },
    ...cleanAnchors,
    {
      x: cleanAnchors[cleanAnchors.length - 1].x + endTan.x * FINISH_APRON_M,
      z: cleanAnchors[cleanAnchors.length - 1].z + endTan.y * FINISH_APRON_M,
      elevM: cleanAnchors[cleanAnchors.length - 1].elevM,
      surface: cleanAnchors[cleanAnchors.length - 1].surface,
      isFord: false,
      isBridge: false,
    },
  ];

  // 3. Centripetal CatmullRomCurve3 uniform arc-length resampling (~2.8m)
  const curvePts = extendedAnchors.map((p) => new THREE.Vector3(p.x, p.elevM, p.z));
  const curve = new THREE.CatmullRomCurve3(curvePts, false, 'centripetal', 0.5);
  const fullWorldLen = curve.getLength();
  const numSegs = Math.max(20, Math.round(fullWorldLen / RESAMPLE_STEP_M));
  const stepM = fullWorldLen / numSegs;

  const baseElevM = cleanAnchors[0].elevM;
  const rawSamples: {
    sRaw: number;
    x: number;
    z: number;
    elevM: number;
    surface: GraphSurface;
    isFord: boolean;
    isBridge: boolean;
  }[] = [];

  for (let i = 0; i <= numSegs; i++) {
    const t = i / numSegs;
    const p = curve.getPointAt(t);
    let bestSurf: GraphSurface = cleanAnchors[0].surface;
    let bestD2 = Infinity;
    let isFord = false;
    let isBridge = false;
    for (let k = 0; k < cleanAnchors.length; k++) {
      const a = cleanAnchors[k];
      const d2 = (p.x - a.x) ** 2 + (p.z - a.z) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSurf = a.surface;
      }
      if (a.isBridge && d2 <= 20 * 20) isBridge = true;
      if (a.isFord && !a.isBridge && d2 <= 22 * 22) isFord = true;
    }
    if (isBridge) isFord = false;
    rawSamples.push({
      sRaw: i * stepM,
      x: p.x,
      z: p.z,
      elevM: p.y,
      surface: isFord ? 'wet_mud' : bestSurf,
      isFord,
      isBridge,
    });
  }

  // 4. 2-pass Gaussian elevation smoothing (+/-4 samples) + cap grade <= 17%
  const gaussW = [0.06, 0.09, 0.12, 0.15, 0.16, 0.15, 0.12, 0.09, 0.06];
  let elevArr = rawSamples.map((s) => s.elevM);
  for (let pass = 0; pass < 2; pass++) {
    const next = elevArr.slice();
    for (let i = 0; i < elevArr.length; i++) {
      let sum = 0;
      let wSum = 0;
      for (let k = -4; k <= 4; k++) {
        const idx = THREE.MathUtils.clamp(i + k, 0, elevArr.length - 1);
        const w = gaussW[k + 4];
        sum += elevArr[idx] * w;
        wSum += w;
      }
      next[i] = sum / wSum;
    }
    elevArr = next;
  }
  // Cap abnormal spikes at <= 17% grade
  for (let i = 1; i < elevArr.length; i++) {
    const maxDy = stepM * MAX_GRADE;
    elevArr[i] = THREE.MathUtils.clamp(elevArr[i], elevArr[i - 1] - maxDy, elevArr[i - 1] + maxDy);
  }

  // 5. Merge isolated micro surface flips shorter than 38m (NEVER merge fords/wet_mud or bridges!)
  const surfs: GraphSurface[] = rawSamples.map((s) => (s.isFord ? 'wet_mud' : s.surface));
  const minRunSamples = Math.ceil(38 / stepM);
  let rStart = 0;
  while (rStart < surfs.length) {
    let rEnd = rStart;
    while (rEnd + 1 < surfs.length && surfs[rEnd + 1] === surfs[rStart]) rEnd++;
    const isProtected = rawSamples.slice(rStart, rEnd + 1).some((s) => s.isFord || s.isBridge);
    if (!isProtected && rEnd - rStart + 1 < minRunSamples) {
      const replacement = rStart > 0 ? surfs[rStart - 1] : surfs[Math.min(surfs.length - 1, rEnd + 1)];
      for (let j = rStart; j <= rEnd; j++) surfs[j] = replacement;
    }
    rStart = rEnd + 1;
  }

  // Compute eased roadHalfWidth over ~18m ramps
  const targetHalfW = surfs.map(surfaceToHalfWidth);
  const rampRadius = Math.max(1, Math.round(9 / stepM));
  const easedHalfW = targetHalfW.map((_, i) => {
    let sum = 0;
    let cnt = 0;
    for (let k = -rampRadius; k <= rampRadius; k++) {
      const idx = THREE.MathUtils.clamp(i + k, 0, targetHalfW.length - 1);
      sum += targetHalfW[idx];
      cnt++;
    }
    return sum / cnt;
  });

  // Shift playable distance origin so d = 0 starts right after the 35m start apron
  const playStartIdx = Math.round(START_APRON_M / stepM);
  const playEndIdx = Math.max(playStartIdx + 4, rawSamples.length - 1 - Math.round(FINISH_APRON_M / stepM));
  const totalLengthM = Math.max(20, (playEndIdx - playStartIdx) * stepM);

  const samples: ConditionedSample[] = [];
  let maxGradeAfterSmooth = 0;
  let elevMinM = Infinity;
  let elevMaxM = -Infinity;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < rawSamples.length; i++) {
    const prev = rawSamples[Math.max(0, i - 1)];
    const curr = rawSamples[i];
    const next = rawSamples[Math.min(rawSamples.length - 1, i + 1)];
    const tdx = next.x - prev.x;
    const tdz = next.z - prev.z;
    const tdy = elevArr[Math.min(elevArr.length - 1, i + 1)] - elevArr[Math.max(0, i - 1)];
    const tLen = Math.max(1e-4, Math.hypot(tdx, tdy, tdz));
    const tx = tdx / tLen;
    const ty = tdy / tLen;
    const tz = tdz / tLen;
    const hLen = Math.hypot(tx, tz);
    const rx = hLen < 1e-4 ? 1 : -tz / hLen;
    const rz = hLen < 1e-4 ? 0 : tx / hLen;

    // Signed curvature over +/-3 samples for smooth corner detection
    const aIdx = Math.max(0, i - 3);
    const bIdx = Math.min(rawSamples.length - 1, i + 3);
    const v1x = curr.x - rawSamples[aIdx].x;
    const v1z = curr.z - rawSamples[aIdx].z;
    const v2x = rawSamples[bIdx].x - curr.x;
    const v2z = rawSamples[bIdx].z - curr.z;
    const l1 = Math.hypot(v1x, v1z);
    const l2 = Math.hypot(v2x, v2z);
    let curvature = 0;
    let turnSign: -1 | 0 | 1 = 0;
    if (l1 > 1 && l2 > 1) {
      const cosA = THREE.MathUtils.clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1);
      const angle = Math.acos(cosA);
      curvature = angle / Math.max(1, (l1 + l2) * 0.5);
      const cross = v1x * v2z - v1z * v2x;
      turnSign = cross >= 0 ? 1 : -1;
    }

    // Mild cross-slope camber: 2-6 deg inward bank on fast sweepers, subtle tilt on soil cuts
    const bankMag = THREE.MathUtils.clamp(curvature * 2.2, 0, THREE.MathUtils.degToRad(5.8));
    const bankAngle =
      curvature > 0.008
        ? (surfs[i] === 'soil' && curvature > 0.025 ? -turnSign * bankMag * 0.4 : turnSign * bankMag)
        : 0;

    const grade =
      i > 0
        ? (elevArr[i] - elevArr[i - 1]) / Math.max(0.5, stepM)
        : 0;
    if (i >= playStartIdx && i <= playEndIdx) {
      if (Math.abs(grade) > maxGradeAfterSmooth) maxGradeAfterSmooth = Math.abs(grade);
      if (elevArr[i] < elevMinM) elevMinM = elevArr[i];
      if (elevArr[i] > elevMaxM) elevMaxM = elevArr[i];
      if (curr.x < minX) minX = curr.x;
      if (curr.x > maxX) maxX = curr.x;
      if (curr.z < minZ) minZ = curr.z;
      if (curr.z > maxZ) maxZ = curr.z;
    }

    samples.push({
      distanceM: (i - playStartIdx) * stepM,
      x: curr.x,
      y: 1.8 + (elevArr[i] - baseElevM),
      elevM: elevArr[i],
      z: curr.z,
      tx,
      ty,
      tz,
      rx,
      rz,
      curvature,
      turnSign,
      halfWidth: easedHalfW[i],
      bankAngle,
      surface: surfs[i],
      isFord: curr.isFord,
      isBridge: curr.isBridge,
      grade,
    });
  }

  // Compute playable surface totals, transitions, ford centers, bridge spans, clearZoneMeters, corner count & PaceNotes
  const surfaceMeters: Record<GraphSurface, number> = {
    asphalt: 0,
    gravel: 0,
    soil: 0,
    wet_mud: 0,
  };
  const transitions: SurfaceTransitionEvent[] = [];
  const fordDistancesM: number[] = [];
  const bridgeSpans: { startM: number; endM: number }[] = [];
  let activeBridgeStart: number | null = null;
  let clearZoneMeters = 0;

  for (let i = playStartIdx + 1; i <= playEndIdx; i++) {
    const cs = samples[i];
    surfaceMeters[cs.surface] += stepM;
    if (queryBiomeAt(cs.x, cs.z) === 'clear_zone') clearZoneMeters += stepM;
    if (cs.surface !== samples[i - 1].surface) {
      const from = samples[i - 1].surface;
      const to = cs.surface;
      transitions.push({
        distanceM: cs.distanceM,
        from,
        to,
        label: cs.isBridge ? 'BRIDGE' : to === 'wet_mud' ? 'FORD' : `${surfaceShortLabel(from)} -> ${surfaceShortLabel(to)}`,
      });
    }
    if (cs.isFord && !fordDistancesM.some((fd) => Math.abs(fd - cs.distanceM) < 42)) {
      fordDistancesM.push(cs.distanceM);
    }
    if (cs.isBridge && activeBridgeStart === null) {
      activeBridgeStart = cs.distanceM;
    } else if (!cs.isBridge && activeBridgeStart !== null) {
      bridgeSpans.push({ startM: activeBridgeStart, endM: samples[i - 1].distanceM });
      activeBridgeStart = null;
    }
  }
  if (activeBridgeStart !== null) {
    bridgeSpans.push({ startM: activeBridgeStart, endM: samples[playEndIdx].distanceM });
  }

  // Derive accurate corner count & PaceNote[] directly from the conditioned spline
  let smoothedCornerCount = 0;
  const paceNotes: PaceNote[] = [
    {
      id: 'start',
      direction: 'drift',
      severity: 6,
      callText: 'Stage Start · Go Clean',
      subText: `${(totalLengthM / 1000).toFixed(1)} km Custom`,
      triggerDist: 0,
    },
  ];
  let lastNoteDist = -999;
  for (let i = playStartIdx + 8; i < playEndIdx - 12; i++) {
    const s = samples[i];
    if (s.curvature >= 0.012 && s.distanceM - lastNoteDist >= 62) {
      // Peak scan within next 24m
      let peak = s;
      for (let j = i + 1; j < Math.min(playEndIdx - 6, i + 9); j++) {
        if (samples[j].curvature > peak.curvature) peak = samples[j];
      }
      smoothedCornerCount++;
      lastNoteDist = peak.distanceM;
      const sev: PaceNote['severity'] =
        peak.curvature >= 0.036
          ? 1
          : peak.curvature >= 0.026
            ? 2
            : peak.curvature >= 0.019
              ? 3
              : peak.curvature >= 0.014
                ? 4
                : 5;
      const isLeft = peak.turnSign < 0;
      const dir: PaceNote['direction'] =
        sev <= 2
          ? isLeft
            ? 'hairpin-left'
            : 'hairpin-right'
          : isLeft
            ? 'left'
            : 'right';
      const label =
        sev === 1
          ? isLeft
            ? 'Hairpin Left'
            : 'Hairpin Right'
          : `${sev} ${isLeft ? 'Left' : 'Right'}`;
      paceNotes.push({
        id: `c-${Math.round(peak.distanceM)}`,
        direction: dir,
        severity: sev,
        callText: sev <= 2 ? `${label} · Caution` : label,
        subText: peak.isFord ? 'Water Crossing' : `${Math.round(peak.elevM)}m`,
        triggerDist: Math.max(25, Math.round(peak.distanceM - 62)),
      });
    }
  }
  paceNotes.push({
    id: 'finish',
    direction: 'finish',
    severity: 6,
    callText: 'Finish · Stop Control',
    subText: 'Flying Finish',
    triggerDist: Math.max(40, Math.round(totalLengthM - 95)),
  });
  paceNotes.sort((a, b) => a.triggerDist - b.triggerDist);

  // Sector splits (~900m intervals)
  const splitDistancesM: number[] = [];
  const splitInterval = Math.max(550, Math.min(1100, Math.round(totalLengthM / Math.max(2, Math.round(totalLengthM / 900)))));
  for (let d = splitInterval; d < totalLengthM - 220; d += splitInterval) {
    splitDistancesM.push(Math.round(d));
  }

  return {
    samples,
    totalLengthM,
    playStartIdx,
    playEndIdx,
    startApronM: START_APRON_M,
    finishApronM: FINISH_APRON_M,
    smoothedCornerCount,
    maxGradeAfterSmooth,
    elevMinM: Number.isFinite(elevMinM) ? elevMinM : baseElevM,
    elevMaxM: Number.isFinite(elevMaxM) ? elevMaxM : baseElevM,
    surfaceMeters,
    transitions,
    severedSpurs: route.severedSpurs,
    severedLoopCount: route.severedLoopCount,
    splitDistancesM,
    paceNotes,
    baseElevM,
    boundsXZ: { minX, maxX, minZ, maxZ },
    fordDistancesM,
    bridgeSpans,
    clearZoneMeters: Math.round(clearZoneMeters),
    autoStageName: route.autoStageName,
    rawLengthM: route.rawLengthM,
    rawCornerCount: route.rawCornerCount,
    estimatedDriveSec: route.estimatedDriveSec,
  };
}
