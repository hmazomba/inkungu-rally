import * as THREE from 'three';
import type { HogsbackFreeRoamNetwork } from '../geo/hogsbackGpkgLoader';

export interface DeflectionReport {
  maxDeg: number;
  sharpCount: number; // interior corners with deflection > thresholdDeg
  sharpestIndex: number;
}

export interface RoadFilletResult {
  points: Array<[number, number, number]>;
  before: DeflectionReport;
  after: DeflectionReport;
  filletedCount: number;
}

export interface NetworkFilletStats {
  segmentCount: number;
  beforeMaxDeflectionDeg: number;
  afterMaxDeflectionDeg: number;
  beforeSharpCornerCount: number;
  afterSharpCornerCount: number;
  filletedCornerCount: number;
  sharpestSegmentId: string;
  sharpestCornerWorldXZ: [number, number];
  totalVertices: number;
}

const DEFAULT_FILLET_THRESHOLD_DEG = 25;
const DEFAULT_CATMULL_TENSION = 0.42; // inside requested 0.35–0.50 band

export function computeDeflections(
  pts: ReadonlyArray<[number, number, number]>,
  thresholdDeg = DEFAULT_FILLET_THRESHOLD_DEG
): DeflectionReport {
  let maxDeg = 0;
  let sharpCount = 0;
  let sharpestIndex = -1;

  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const c = pts[i + 1];
    const ax = b[0] - a[0];
    const az = b[2] - a[2];
    const bx = c[0] - b[0];
    const bz = c[2] - b[2];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);
    if (la < 0.05 || lb < 0.05) continue;
    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)));
    const deg = (Math.acos(dot) * 180) / Math.PI;
    if (deg > thresholdDeg) sharpCount++;
    if (deg > maxDeg) {
      maxDeg = deg;
      sharpestIndex = i;
    }
  }

  return { maxDeg, sharpCount, sharpestIndex };
}

/**
 * Smooths interior elevation values using distance-weighted averaging while pinning
 * exact intersection endpoints so junctions never crack or jump vertically.
 */
function smoothElevations(pts: Array<[number, number, number]>, passes = 2): void {
  if (pts.length < 3) return;
  const buf = new Float64Array(pts.length);
  for (let p = 0; p < passes; p++) {
    buf[0] = pts[0][1];
    buf[pts.length - 1] = pts[pts.length - 1][1];
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const c = pts[i + 1];
      const da = Math.max(0.5, Math.hypot(b[0] - a[0], b[2] - a[2]));
      const db = Math.max(0.5, Math.hypot(c[0] - b[0], c[2] - b[2]));
      // Linearly interpolate neighbor heights toward vertex b before blending
      const wa = 1 / da;
      const wb = 1 / db;
      const neighborY = (a[1] * wa + c[1] * wb) / (wa + wb);
      buf[i] = b[1] * 0.45 + neighborY * 0.55;
    }
    for (let i = 1; i < pts.length - 1; i++) {
      pts[i][1] = buf[i];
    }
  }
}

/**
 * Rounds sharp OSM polyline corners (> 25 deg) with quadratic Bezier fillets,
 * passes through a centripetal CatmullRomCurve3 (tension 0.42), resamples at ~3m
 * spacing inside bends (coarser on long straightaways to stay lean), and smooths
 * elevation while pinning exact start/end intersection coordinates.
 */
export function filletAndResampleRoad(
  rawPts: ReadonlyArray<[number, number, number]>,
  opts?: {
    thresholdDeg?: number;
    bendStepM?: number;
    straightStepM?: number;
    tension?: number;
  }
): RoadFilletResult {
  const thresholdDeg = opts?.thresholdDeg ?? DEFAULT_FILLET_THRESHOLD_DEG;
  const bendStepM = opts?.bendStepM ?? 3.2;
  const straightStepM = opts?.straightStepM ?? 18.0;
  const tension = opts?.tension ?? DEFAULT_CATMULL_TENSION;

  // Deduplicate near-zero consecutive spans first
  const clean: Array<[number, number, number]> = [];
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (clean.length === 0) {
      clean.push([p[0], p[1], p[2]]);
      continue;
    }
    const prev = clean[clean.length - 1];
    if (Math.hypot(p[0] - prev[0], p[2] - prev[2]) >= 0.4 || i === rawPts.length - 1) {
      clean.push([p[0], p[1], p[2]]);
    }
  }

  const before = computeDeflections(clean, thresholdDeg);
  if (clean.length < 2) {
    return { points: clean, before, after: before, filletedCount: 0 };
  }

  const startAnchor: [number, number, number] = [clean[0][0], clean[0][1], clean[0][2]];
  const endAnchor: [number, number, number] = [
    clean[clean.length - 1][0],
    clean[clean.length - 1][1],
    clean[clean.length - 1][2],
  ];

  // Straight 2-point segment: simply subdivide to smooth straight step
  if (clean.length === 2) {
    const dist = Math.hypot(endAnchor[0] - startAnchor[0], endAnchor[2] - startAnchor[2]);
    const steps = Math.max(1, Math.min(48, Math.ceil(dist / straightStepM)));
    const out: Array<[number, number, number]> = [];
    for (let k = 0; k <= steps; k++) {
      const u = k / steps;
      out.push([
        startAnchor[0] + (endAnchor[0] - startAnchor[0]) * u,
        startAnchor[1] + (endAnchor[1] - startAnchor[1]) * u,
        startAnchor[2] + (endAnchor[2] - startAnchor[2]) * u,
      ]);
    }
    out[0] = startAnchor;
    out[out.length - 1] = endAnchor;
    return { points: out, before, after: computeDeflections(out, thresholdDeg), filletedCount: 0 };
  }

  // Step 1: Quadratic Bezier corner filleting on sharp bends (> thresholdDeg)
  const filleted: Array<[number, number, number]> = [startAnchor];
  let filletedCount = 0;

  for (let i = 1; i < clean.length - 1; i++) {
    const prev = clean[i - 1];
    const curr = clean[i];
    const next = clean[i + 1];

    const ax = curr[0] - prev[0];
    const az = curr[2] - prev[2];
    const bx = next[0] - curr[0];
    const bz = next[2] - curr[2];
    const la = Math.hypot(ax, az);
    const lb = Math.hypot(bx, bz);

    if (la < 0.8 || lb < 0.8) {
      filleted.push([curr[0], curr[1], curr[2]]);
      continue;
    }

    const dot = Math.max(-1, Math.min(1, (ax * bx + az * bz) / (la * lb)));
    const deg = (Math.acos(dot) * 180) / Math.PI;

    if (deg > thresholdDeg) {
      filletedCount++;
      // Larger turn angles get wider arc radii (clamped <= 38% of adjacent spans so arcs never cross)
      const desiredTrim = Math.min(28, Math.max(8, 6 + deg * 0.2));
      const trimA = Math.min(desiredTrim, la * 0.38);
      const trimB = Math.min(desiredTrim, lb * 0.38);

      const p0x = curr[0] - (ax / la) * trimA;
      const p0y = curr[1] - ((curr[1] - prev[1]) / la) * trimA;
      const p0z = curr[2] - (az / la) * trimA;

      const p2x = curr[0] + (bx / lb) * trimB;
      const p2y = curr[1] + ((next[1] - curr[1]) / lb) * trimB;
      const p2z = curr[2] + (bz / lb) * trimB;

      const arcApproxLen = (trimA + trimB) * 1.15;
      const segs = Math.max(6, Math.min(20, Math.ceil(arcApproxLen / bendStepM)));

      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        const omt = 1 - t;
        const qx = omt * omt * p0x + 2 * omt * t * curr[0] + t * t * p2x;
        const qy = omt * omt * p0y + 2 * omt * t * curr[1] + t * t * p2y;
        const qz = omt * omt * p0z + 2 * omt * t * curr[2] + t * t * p2z;
        const last = filleted[filleted.length - 1];
        if (Math.hypot(qx - last[0], qz - last[2]) >= 0.45) {
          filleted.push([qx, qy, qz]);
        }
      }
    } else {
      filleted.push([curr[0], curr[1], curr[2]]);
    }
  }
  filleted.push(endAnchor);

  // Step 2: Centripetal CatmullRomCurve3 pass with per-span adaptive arc-length sampling
  // (never caps out on long 3-5 km OSM ways, so tight filleted bends always keep ~2.8-3.2m spacing).
  const curvePts = filleted.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  const curve = new THREE.CatmullRomCurve3(curvePts, false, 'centripetal', tension);
  const resampled: Array<[number, number, number]> = [startAnchor];
  const nCtrl = filleted.length;
  const spans = nCtrl - 1;

  for (let i = 0; i < spans; i++) {
    const a = filleted[i];
    const b = filleted[i + 1];
    const chordLen = Math.hypot(b[0] - a[0], b[2] - a[2]);
    // Measure local bend intensity to pick fine ~3m steps around bends and lean ~16m steps on straights
    let localBend = false;
    if (i > 0) {
      const p = filleted[i - 1];
      const lax = a[0] - p[0], laz = a[2] - p[2];
      const lbx = b[0] - a[0], lbz = b[2] - a[2];
      const la = Math.hypot(lax, laz), lb = Math.hypot(lbx, lbz);
      if (la > 0.1 && lb > 0.1) {
        const dot = Math.max(-1, Math.min(1, (lax * lbx + laz * lbz) / (la * lb)));
        if (dot < 0.996) localBend = true; // > ~5 deg bend
      }
    }
    if (!localBend && i + 2 < nCtrl) {
      const n = filleted[i + 2];
      const lax = b[0] - a[0], laz = b[2] - a[2];
      const lbx = n[0] - b[0], lbz = n[2] - b[2];
      const la = Math.hypot(lax, laz), lb = Math.hypot(lbx, lbz);
      if (la > 0.1 && lb > 0.1) {
        const dot = Math.max(-1, Math.min(1, (lax * lbx + laz * lbz) / (la * lb)));
        if (dot < 0.996) localBend = true;
      }
    }

    const stepTarget = localBend ? bendStepM : straightStepM;
    const subSteps = Math.max(1, Math.min(localBend ? 12 : 24, Math.ceil(chordLen / stepTarget)));
    const u0 = i / spans;
    const u1 = (i + 1) / spans;

    for (let s = 1; s <= subSteps; s++) {
      const u = u0 + (u1 - u0) * (s / subSteps);
      const v = curve.getPoint(u);
      const last = resampled[resampled.length - 1];
      if (Math.hypot(v.x - last[0], v.z - last[2]) >= 0.45 || (i === spans - 1 && s === subSteps)) {
        resampled.push([v.x, v.y, v.z]);
      }
    }
  }
  resampled[0] = startAnchor;
  resampled[resampled.length - 1] = endAnchor;

  // Step 3: Smooth vertical profile across turns (endpoints remain exact)
  smoothElevations(resampled, 2);
  resampled[0] = startAnchor;
  resampled[resampled.length - 1] = endAnchor;

  const after = computeDeflections(resampled, thresholdDeg);
  return { points: resampled, before, after, filletedCount };
}

/**
 * Ensures every road segment's pinned start/end coordinate sits exact on its RoadNode
 * anchor so intersecting ribbons weld seamlessly with zero elevation or lateral step.
 */
export function weldNodeEndpoints(
  network: HogsbackFreeRoamNetwork,
  ptsById: Map<string, Array<[number, number, number]>>
): void {
  const nodeById = new Map(network.nodes.map((n) => [n.id, n]));
  for (const seg of network.segments) {
    const pts = ptsById.get(seg.id);
    if (!pts || pts.length < 2) continue;
    const from = nodeById.get(seg.fromNode);
    const to = nodeById.get(seg.toNode);
    if (from) {
      pts[0] = [from.x, from.y, from.z];
    }
    if (to) {
      pts[pts.length - 1] = [to.x, to.y, to.z];
    }
  }
}
