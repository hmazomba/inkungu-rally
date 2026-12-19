import type { OsmRallySurface } from './hogsbackGpkgLoader';
import { filletAndResampleRoad } from '../stage/roadFillet';

export interface AnalyzedSplineSample {
  distance: number; // relative to START gate (0m = start line)
  x: number;
  y: number;
  z: number;
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  yaw: number; // vehicle forward -Z yaw
  surface: OsmRallySurface;
  curvature: number; // rad/m signed (+ = right turn, - = left turn)
  slope: number;
  roadLabel: string;
}

export interface HairpinRunoffZone {
  id: string;
  sampleIndex: number;
  distanceM: number;
  position: [number, number, number];
  tangent: [number, number];
  outsideNormal: [number, number];
  curvature: number;
  severity: 'hairpin' | 'sharp_bend';
}

export interface ElevationStepAnomaly {
  sampleIndex: number;
  distanceM: number;
  gradeDelta: number;
}

export interface MicroSurfaceFlip {
  startIndex: number;
  endIndex: number;
  lengthM: number;
  fromSurface: OsmRallySurface;
  smoothedTo: OsmRallySurface;
}

export interface SectionAnalysisResult {
  samples: AnalyzedSplineSample[];
  totalLengthM: number;
  resampledCornerCount: number;
  turnSeverity: number;
  sharpCorners: HairpinRunoffZone[];
  elevationSteps: ElevationStepAnomaly[];
  smoothedSurfaceFlips: MicroSurfaceFlip[];
  surfaceBreakdown: Partial<Record<OsmRallySurface, number>>; // 0..1 share by length
  beforeMaxDeflectionDeg: number;
  afterMaxDeflectionDeg: number;
  filletedCornerCount: number;
}

const MICRO_SURFACE_FLIP_M = 40;
const RESAMPLE_CORNER_STEP_M = 16;

function normalizeAngle(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Computes accurate corner counts from an arc-length resampled polyline by grouping
 * contiguous heading deltas in the same direction (fixes naive sparse-node `1 corners` bugs).
 */
export function countResampledCorners(
  pts: ReadonlyArray<{ x: number; z: number; distance: number }>,
  stepM = RESAMPLE_CORNER_STEP_M
): { cornerCount: number; turnSeverity: number } {
  if (pts.length < 3) return { cornerCount: 0, turnSeverity: 0 };
  const totalLen = pts[pts.length - 1].distance - pts[0].distance;
  if (totalLen < stepM * 2) return { cornerCount: 0, turnSeverity: 0 };

  const even: Array<[number, number]> = [];
  let j = 1;
  const dStart = pts[0].distance;
  const dEnd = pts[pts.length - 1].distance;
  for (let d = dStart; d <= dEnd; d += stepM) {
    while (j < pts.length - 1 && pts[j].distance < d) j++;
    const d0 = pts[j - 1].distance;
    const d1 = pts[j].distance;
    const u = Math.max(0, Math.min(1, (d - d0) / Math.max(1e-4, d1 - d0)));
    even.push([
      pts[j - 1].x + (pts[j].x - pts[j - 1].x) * u,
      pts[j - 1].z + (pts[j].z - pts[j - 1].z) * u,
    ]);
  }
  if (even.length < 3) return { cornerCount: 0, turnSeverity: 0 };

  let turnSeverity = 0;
  let corners = 0;
  let dir = 0;
  let accum = 0;
  for (let i = 1; i < even.length - 1; i++) {
    const a = even[i - 1];
    const b = even[i];
    const c = even[i + 1];
    const a1 = Math.atan2(b[0] - a[0], b[1] - a[1]);
    const a2 = Math.atan2(c[0] - b[0], c[1] - b[1]);
    const diff = normalizeAngle(a2 - a1);
    const absDiff = Math.abs(diff);
    turnSeverity += absDiff;
    const sign = diff >= 0 ? 1 : -1;

    // Group continuous sweeps (~8 deg+ combined) as real rally corners, including fast tarmac sweepers
    if (absDiff > 0.022) {
      if (dir === sign) {
        accum += absDiff;
      } else {
        if (accum >= 0.14) corners++;
        dir = sign;
        accum = absDiff;
      }
    } else {
      if (accum >= 0.14) corners++;
      dir = 0;
      accum = 0;
    }
  }
  if (accum >= 0.14) corners++;
  return { cornerCount: corners, turnSeverity };
}

/**
 * Intelligent Section Analyzer running on the resampled stage spline BEFORE ribbon/sign building.
 * - Fillets & smooths raw sparse OSM corners
 * - Eliminates micro surface-flips shorter than `MICRO_SURFACE_FLIP_M` (40m)
 * - Detects sharp kinks/hairpins (`sharpCorners` -> runoff zones & outer chevrons)
 * - Detects abrupt elevation steps and gently smooths vertical creases
 * - Computes accurate resampled `cornerCount` and `surfaceBreakdown`
 * - Serves as the single source of truth shared across ribbon meshes, sign clearance, and physics/recovery
 */
export function analyzeStageSections(
  rawPoints: ReadonlyArray<[number, number, number]>,
  lookupMetaAtFraction: (frac: number) => { surface: OsmRallySurface; roadLabel: string }
): SectionAnalysisResult {
  const filleted = filletAndResampleRoad(rawPoints);
  const pts = filleted.points.length >= 2 ? filleted.points : [...rawPoints];

  // Compute cumulative arc length
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]));
  }
  const totalLen = Math.max(1, cum[cum.length - 1] ?? 1);

  // Build initial surface array mapped onto filleted spline stations
  const surfaces: OsmRallySurface[] = [];
  const labels: string[] = [];
  for (let i = 0; i < pts.length; i++) {
    const meta = lookupMetaAtFraction(cum[i] / totalLen);
    surfaces.push(meta.surface);
    labels.push(meta.roadLabel);
  }

  // Smooth micro surface-flips (< 40m) so roads never flicker briefly between tar/soil/gravel
  const smoothedSurfaceFlips: MicroSurfaceFlip[] = [];
  let runStart = 0;
  while (runStart < pts.length) {
    const sSurf = surfaces[runStart];
    let runEnd = runStart;
    while (runEnd + 1 < pts.length && surfaces[runEnd + 1] === sSurf) runEnd++;
    const runLen = cum[runEnd] - cum[runStart];
    if (runLen < MICRO_SURFACE_FLIP_M && (runStart > 0 || runEnd < pts.length - 1)) {
      const replacement = runStart > 0 ? surfaces[runStart - 1] : surfaces[Math.min(pts.length - 1, runEnd + 1)];
      if (replacement !== sSurf) {
        for (let k = runStart; k <= runEnd; k++) surfaces[k] = replacement;
        smoothedSurfaceFlips.push({
          startIndex: runStart,
          endIndex: runEnd,
          lengthM: Number(runLen.toFixed(1)),
          fromSurface: sSurf,
          smoothedTo: replacement,
        });
      }
    }
    runStart = runEnd + 1;
  }

  // Gentle vertical pass to eliminate abrupt elevation creases
  const ys = pts.map((p) => p[1]);
  const smoothY = [...ys];
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 1; i < pts.length - 1; i++) {
      smoothY[i] = ys[i - 1] * 0.2 + ys[i] * 0.6 + ys[i + 1] * 0.2;
    }
    for (let i = 1; i < pts.length - 1; i++) ys[i] = smoothY[i];
  }

  // Assemble single-source-of-truth AnalyzedSplineSample[]
  const samples: AnalyzedSplineSample[] = [];
  const elevationSteps: ElevationStepAnomaly[] = [];
  const sharpCorners: HairpinRunoffZone[] = [];
  const surfaceLen: Partial<Record<OsmRallySurface, number>> = {};
  let lastSharpDist = -40;
  let prevSlope = 0;

  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const cur = pts[i];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dz = next[2] - prev[2];
    const dy = ys[Math.min(pts.length - 1, i + 1)] - ys[Math.max(0, i - 1)];
    const hLen = Math.hypot(dx, dz) || 1;
    const tx = dx / hLen;
    const tz = dz / hLen;
    const rx = -tz;
    const rz = tx;
    const yaw = Math.atan2(-tx, -tz);
    const slope = dy / hLen;

    if (i > 0) {
      const segD = cum[i] - cum[i - 1];
      const s = surfaces[i];
      surfaceLen[s] = (surfaceLen[s] ?? 0) + segD;
      const gradeDelta = Math.abs(slope - prevSlope);
      if (gradeDelta > 0.14) {
        elevationSteps.push({
          sampleIndex: i,
          distanceM: Math.round(cum[i]),
          gradeDelta: Number(gradeDelta.toFixed(3)),
        });
      }
    }
    prevSlope = slope;

    let curvature = 0;
    if (i > 0 && i < pts.length - 1) {
      const a1 = Math.atan2(cur[0] - prev[0], cur[2] - prev[2]);
      const a2 = Math.atan2(next[0] - cur[0], next[2] - cur[2]);
      const diff = normalizeAngle(a1 - a2); // + = right turn
      const arc = Math.max(
        4,
        Math.hypot(cur[0] - prev[0], cur[2] - prev[2]) + Math.hypot(next[0] - cur[0], next[2] - cur[2])
      );
      curvature = diff / arc;
    }

    if (Math.abs(curvature) >= 0.025 && cum[i] - lastSharpDist >= 26) {
      const outsideSide = curvature > 0 ? -1 : 1;
      sharpCorners.push({
        id: `runoff_${sharpCorners.length}`,
        sampleIndex: i,
        distanceM: Math.round(cum[i]),
        position: [cur[0], ys[i], cur[2]],
        tangent: [tx, tz],
        outsideNormal: [rx * outsideSide, rz * outsideSide],
        curvature: Number(curvature.toFixed(4)),
        severity: Math.abs(curvature) >= 0.055 ? 'hairpin' : 'sharp_bend',
      });
      lastSharpDist = cum[i];
    }

    samples.push({
      distance: cum[i],
      x: cur[0],
      y: ys[i],
      z: cur[2],
      tx,
      tz,
      rx,
      rz,
      yaw,
      surface: surfaces[i],
      curvature,
      slope,
      roadLabel: labels[i],
    });
  }

  const { cornerCount, turnSeverity } = countResampledCorners(samples, RESAMPLE_CORNER_STEP_M);

  const surfaceBreakdown: Partial<Record<OsmRallySurface, number>> = {};
  for (const [k, v] of Object.entries(surfaceLen)) {
    surfaceBreakdown[k as OsmRallySurface] = Number(((v ?? 0) / totalLen).toFixed(3));
  }

  return {
    samples,
    totalLengthM: totalLen,
    resampledCornerCount: cornerCount,
    turnSeverity: Number(turnSeverity.toFixed(2)),
    sharpCorners,
    elevationSteps,
    smoothedSurfaceFlips,
    surfaceBreakdown,
    beforeMaxDeflectionDeg: filleted.before.maxDeg,
    afterMaxDeflectionDeg: filleted.after.maxDeg,
    filletedCornerCount: filleted.filletedCount,
  };
}
