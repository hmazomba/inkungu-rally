import * as THREE from 'three';
import type { GraphSurface } from '../hogsbackWorldBundle.ts';
import { queryBiomeAt } from '../hogsbackWorldBundle.ts';
import type { PaceNote } from '../types.ts';
import type { RallyRouteResult, RoutedSpurStub } from './rallyPathRouter.ts';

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
  sharpCornersFilleted: number;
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

  // 1b. Collapse ultra-short non-protected jitter segments (< 3.0m) that trap corner fillet radii
  const preFillet: WorkPt[] = [];
  for (let i = 0; i < simplified.length; i++) {
    const p = simplified[i];
    if (i === 0 || i === simplified.length - 1 || p.isFord || p.isBridge) {
      preFillet.push(p);
      continue;
    }
    const prev = preFillet[preFillet.length - 1];
    if (Math.hypot(p.x - prev.x, p.z - prev.z) >= 3.0) {
      preFillet.push(p);
    }
  }

  // 2. Corner fillet insertion on turns > 20 deg, with hairpin loop-widening on acute turns (> 95 deg)
  let sharpCornersFilleted = 0;
  const filleted: WorkPt[] = [];
  if (preFillet.length <= 2) {
    filleted.push(...preFillet);
  } else {
    filleted.push(preFillet[0]);
    const filletScale = THREE.MathUtils.lerp(0.22, 0.44, sClamp);
    for (let i = 1; i < preFillet.length - 1; i++) {
      const prev = preFillet[i - 1];
      const curr = preFillet[i];
      const next = preFillet[i + 1];
      const v1x = curr.x - prev.x;
      const v1z = curr.z - prev.z;
      const v2x = next.x - curr.x;
      const v2z = next.z - curr.z;
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 > 3.5 && l2 > 3.5) {
        const u1x = v1x / l1;
        const u1z = v1z / l1;
        const u2x = v2x / l2;
        const u2z = v2z / l2;
        const cosA = THREE.MathUtils.clamp(u1x * u2x + u1z * u2z, -1, 1);
        const turnRad = Math.acos(cosA);
        const turnDeg = turnRad * (180 / Math.PI);
        if (turnDeg > 20) {
          const hw = surfaceToHalfWidth(curr.surface);
          const minHairpinRadius = hw * 2.25;
          const approxRadius = (Math.min(l1, l2) * filletScale) / Math.max(0.15, turnRad);
          const isSharpHairpin = turnDeg > 68 || approxRadius < minHairpinRadius;
          let r = Math.min(l1, l2) * filletScale;
          let apexX = curr.x;
          let apexZ = curr.z;
          let ax = curr.x - u1x * r;
          let az = curr.z - u1z * r;
          let bx = curr.x + u2x * r;
          let bz = curr.z + u2z * r;
          const ae = curr.elevM - ((curr.elevM - prev.elevM) / l1) * r;
          const be = curr.elevM + ((next.elevM - curr.elevM) / l2) * r;

          if (isSharpHairpin) {
            sharpCornersFilleted++;
            const tanHalf = Math.tan(Math.min(Math.PI * 0.44, turnRad * 0.5));
            const desiredTangentDist = Math.max(r, minHairpinRadius * THREE.MathUtils.clamp(tanHalf, 0.85, 1.35));
            r = Math.min(Math.min(l1, l2) * 0.48, desiredTangentDist);
            ax = curr.x - u1x * r;
            az = curr.z - u1z * r;
            bx = curr.x + u2x * r;
            bz = curr.z + u2z * r;

            // Outer bisector (points outward from the inside of the turn)
            let bisX = u1x - u2x;
            let bisZ = u1z - u2z;
            let bisLen = Math.hypot(bisX, bisZ);
            if (bisLen < 1e-4) {
              bisX = u1x;
              bisZ = u1z;
              bisLen = 1;
            }
            const bnx = bisX / bisLen;
            const bnz = bisZ / bisLen;

            const pushOut = THREE.MathUtils.clamp((turnDeg - 65) * 0.065, 1.2, hw * 1.45);
            apexX = curr.x + bnx * pushOut;
            apexZ = curr.z + bnz * pushOut;

            // Prevent V-pinch on 95-180 deg switchbacks where tangent points a & b collapse together
            if (turnDeg > 95) {
              const abx = bx - ax;
              const abz = bz - az;
              const abLen = Math.hypot(abx, abz);
              const minMouthWidth = hw * 2.8;
              if (abLen < minMouthWidth) {
                let px: number;
                let pz: number;
                if (abLen > 0.25) {
                  px = abx / abLen;
                  pz = abz / abLen;
                } else {
                  const cross = u1x * u2z - u1z * u2x;
                  const side = cross >= 0 ? 1 : -1;
                  px = -bnz * side;
                  pz = bnx * side;
                }
                const halfSpread = (minMouthWidth - abLen) * 0.5;
                ax -= px * halfSpread;
                az -= pz * halfSpread;
                bx += px * halfSpread;
                bz += pz * halfSpread;
                // Push apex out enough to form a smooth semicircular hairpin apron
                const extraApex = Math.max(0, minHairpinRadius * 0.85 - pushOut);
                apexX += bnx * extraApex;
                apexZ += bnz * extraApex;
              }
            }
          }

          const stopCount = isSharpHairpin ? 7 : turnDeg > 42 ? 5 : 4;
          for (let si = 0; si < stopCount; si++) {
            const qt = si / (stopCount - 1);
            const u = 1 - qt;
            filleted.push({
              x: u * u * ax + 2 * u * qt * apexX + qt * qt * bx,
              z: u * u * az + 2 * u * qt * apexZ + qt * qt * bz,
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
    filleted.push(preFillet[preFillet.length - 1]);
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

  // 3. Centripetal CatmullRomCurve3 + exact cumulative arc-length resampling (~2.8m)
  // (Three.js default arcLengthDivisions=200 samples only once per ~50m on 10km stages, causing bunching in hairpins.)
  const initialCurvePts = extendedAnchors.map((p) => new THREE.Vector3(p.x, p.elevM, p.z));
  const initialCurve = new THREE.CatmullRomCurve3(initialCurvePts, false, 'centripetal', 0.5);
  const denseCount = Math.max(600, Math.min(24000, extendedAnchors.length * 8));
  const densePts = initialCurve.getPoints(denseCount);
  const resampleExact = (pts: { x: number; y: number; z: number }[], targetStep: number) => {
    const cumLen = new Float64Array(pts.length);
    for (let i = 1; i < pts.length; i++) {
      cumLen[i] = cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z);
    }
    const totalLen = cumLen[pts.length - 1];
    const segs = Math.max(20, Math.round(totalLen / targetStep));
    const step = totalLen / segs;
    const out: { x: number; y: number; z: number }[] = new Array(segs + 1);
    let j = 0;
    for (let i = 0; i <= segs; i++) {
      const targetS = i === segs ? totalLen : i * step;
      while (j + 1 < pts.length - 1 && cumLen[j + 1] < targetS) j++;
      const s0 = cumLen[j];
      const s1 = cumLen[j + 1];
      const frac = s1 - s0 > 1e-6 ? THREE.MathUtils.clamp((targetS - s0) / (s1 - s0), 0, 1) : 0;
      const a = pts[j];
      const b = pts[j + 1];
      out[i] = {
        x: a.x + (b.x - a.x) * frac,
        y: a.y + (b.y - a.y) * frac,
        z: a.z + (b.z - a.z) * frac,
      };
    }
    return { pts: out, totalLen, segs, step };
  };

  const initResampled = resampleExact(densePts, RESAMPLE_STEP_M);
  const initWorldLen = initResampled.totalLen;
  const initSegs = initResampled.segs;
  const initStep = initResampled.step;

  // Extract editable centerline arrays for hairpin neck-separation & curvature-limiting fairing
  const fxArr: number[] = new Array(initSegs + 1);
  const fzArr: number[] = new Array(initSegs + 1);
  const feArr: number[] = new Array(initSegs + 1);
  const fHwArr: number[] = new Array(initSegs + 1);
  const fLocked: number[] = new Array(initSegs + 1); // 0 = pinned, 0.25 = ford/bridge soft-pin, 1 = free

  for (let i = 0; i <= initSegs; i++) {
    const p = initResampled.pts[i];
    fxArr[i] = p.x;
    fzArr[i] = p.z;
    feArr[i] = p.y;
    let bestSurf: GraphSurface = cleanAnchors[0].surface;
    let bestD2 = Infinity;
    let protectedPt = false;
    for (let k = 0; k < cleanAnchors.length; k++) {
      const a = cleanAnchors[k];
      const d2 = (p.x - a.x) ** 2 + (p.z - a.z) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSurf = a.surface;
      }
      if ((a.isBridge || a.isFord) && d2 <= 20 * 20) protectedPt = true;
    }
    fHwArr[i] = surfaceToHalfWidth(bestSurf);
    const isApronEdge = i <= 4 || i >= initSegs - 4;
    fLocked[i] = isApronEdge ? 0 : protectedPt ? 0.25 : 1;
  }

  // 3b. Iterative hairpin opening (neck separation) + curvature-weighted Laplacian fairing
  // Keeps straightaways and gentle sweepers faithful to OSM while widening pinched hairpins
  // until every turn achieves radius >= halfWidth * 2.15 (~7.5-8.5m) with zero ribbon overlap.
  const nPts = fxArr.length;
  const nxArr = fxArr.slice();
  const nzArr = fzArr.slice();
  const minSafeRadiusMult = 2.6;
  const separateHairpinNecks = () => {
    const dispX = new Float64Array(nPts);
    const dispZ = new Float64Array(nPts);
    const hitCnt = new Float64Array(nPts);
    for (let i = 4; i < nPts - 4; i++) {
      let t1x = fxArr[i + 1] - fxArr[i - 1];
      let t1z = fzArr[i + 1] - fzArr[i - 1];
      const t1l = Math.hypot(t1x, t1z);
      if (t1l < 1e-4) continue;
      t1x /= t1l;
      t1z /= t1l;

      const maxLook = Math.min(nPts - 5, i + 36);
      for (let j = i + 5; j <= maxLook; j++) {
        const minSep = Math.max(fHwArr[i], fHwArr[j]) * 4.15;
        const dx = fxArr[j] - fxArr[i];
        const dz = fzArr[j] - fzArr[i];
        const d2 = dx * dx + dz * dz;
        if (d2 >= minSep * minSep) continue;

        let t2x = fxArr[j + 1] - fxArr[j - 1];
        let t2z = fzArr[j + 1] - fzArr[j - 1];
        const t2l = Math.hypot(t2x, t2z);
        if (t2l < 1e-4) continue;
        t2x /= t2l;
        t2z /= t2l;

        // Only separate opposing legs of the same hairpin / switchback (dot < -0.25)
        if (t1x * t2x + t1z * t2z >= -0.25) continue;

        const d = Math.sqrt(Math.max(1e-6, d2));
        let ux = dx / d;
        let uz = dz / d;
        if (d < 0.25) {
          ux = -t1z;
          uz = t1x;
        }
        const push = Math.min(1.35, (minSep - d) * 0.45);
        dispX[i] -= ux * push;
        dispZ[i] -= uz * push;
        hitCnt[i] += 1;
        dispX[j] += ux * push;
        dispZ[j] += uz * push;
        hitCnt[j] += 1;
      }
    }
    for (let i = 4; i < nPts - 4; i++) {
      if (hitCnt[i] > 0 && fLocked[i] > 0) {
        const w = fLocked[i] / hitCnt[i];
        fxArr[i] += dispX[i] * w;
        fzArr[i] += dispZ[i] * w;
      }
    }
  };

  let anyFairChange = false;
  const maxIter = 56;
  for (let iter = 0; iter < maxIter; iter++) {
    // Separate opposing hairpin legs during early passes so final passes leave glassy smooth arcs
    if (iter <= 36 && iter % 3 === 0) {
      separateHairpinNecks();
    }
    let iterMoved = 0;
    const rawW = new Float32Array(nPts);
    for (let i = 1; i < nPts - 1; i++) {
      const v1x = fxArr[i] - fxArr[i - 1];
      const v1z = fzArr[i] - fzArr[i - 1];
      const v2x = fxArr[i + 1] - fxArr[i];
      const v2z = fzArr[i + 1] - fzArr[i];
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 < 1e-4 || l2 < 1e-4) continue;
      const cosA = THREE.MathUtils.clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1);
      const turnRad = Math.acos(cosA);
      const localStep = (l1 + l2) * 0.5;
      const thetaMax = localStep / (fHwArr[i] * minSafeRadiusMult);
      if (turnRad > thetaMax * 0.45) {
        const w = THREE.MathUtils.smoothstep(turnRad, thetaMax * 0.4, thetaMax * 0.9);
        for (let k = -5; k <= 5; k++) {
          const idx = i + k;
          if (idx > 4 && idx < nPts - 5) {
            const decay = Math.cos((k / 6) * (Math.PI * 0.5));
            const cand = w * decay * decay;
            if (cand > rawW[idx]) rawW[idx] = cand;
          }
        }
      }
    }
    for (let i = 4; i < nPts - 4; i++) {
      const alpha = rawW[i] * fLocked[i] * 0.48;
      if (alpha > 0.002) {
        const mx = (fxArr[i - 1] + fxArr[i + 1]) * 0.5;
        const mz = (fzArr[i - 1] + fzArr[i + 1]) * 0.5;
        const dx = (mx - fxArr[i]) * alpha;
        const dz = (mz - fzArr[i]) * alpha;
        nxArr[i] = fxArr[i] + dx;
        nzArr[i] = fzArr[i] + dz;
        const mv = Math.hypot(dx, dz);
        if (mv > iterMoved) iterMoved = mv;
        anyFairChange = true;
      } else {
        nxArr[i] = fxArr[i];
        nzArr[i] = fzArr[i];
      }
    }
    for (let i = 4; i < nPts - 4; i++) {
      fxArr[i] = nxArr[i];
      fzArr[i] = nzArr[i];
    }
    if (iter >= 28 && iterMoved < 0.01) break;
  }

  // Final micro-cleanup: eliminate any residual single-vertex spike (turn > 22 deg over 2.8m)
  for (let pass = 0; pass < 12; pass++) {
    let fixedAny = false;
    for (let i = 5; i < nPts - 5; i++) {
      if (fLocked[i] <= 0) continue;
      const v1x = fxArr[i] - fxArr[i - 1];
      const v1z = fzArr[i] - fzArr[i - 1];
      const v2x = fxArr[i + 1] - fxArr[i];
      const v2z = fzArr[i + 1] - fzArr[i];
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 < 1e-4 || l2 < 1e-4) continue;
      const cosA = THREE.MathUtils.clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1);
      const turnRad = Math.acos(cosA);
      if (turnRad > 0.34) { // ~19.5 deg
        const mx = (fxArr[i - 1] + fxArr[i + 1]) * 0.5;
        const mz = (fzArr[i - 1] + fzArr[i + 1]) * 0.5;
        fxArr[i] += (mx - fxArr[i]) * 0.5;
        fzArr[i] += (mz - fzArr[i]) * 0.5;
        fixedAny = true;
        anyFairChange = true;
      }
    }
    if (!fixedAny) break;
  }

  // Build final exact arc-length-parameterized samples directly from the faired centerline
  let finalPts = initResampled.pts;
  let numSegs = initSegs;
  let stepM = initStep;
  if (anyFairChange) {
    const fairedCtrl: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < nPts; i++) {
      if (fairedCtrl.length === 0 || i === nPts - 1) {
        fairedCtrl.push({ x: fxArr[i], y: feArr[i], z: fzArr[i] });
      } else {
        const prev = fairedCtrl[fairedCtrl.length - 1];
        if (Math.hypot(fxArr[i] - prev.x, fzArr[i] - prev.z) >= 0.45) {
          fairedCtrl.push({ x: fxArr[i], y: feArr[i], z: fzArr[i] });
        }
      }
    }
    const finalRes = resampleExact(fairedCtrl, RESAMPLE_STEP_M);
    finalPts = finalRes.pts;
    numSegs = finalRes.segs;
    stepM = finalRes.step;

    // Gentle post-resample cap on any residual tight step > 20 deg without altering spacing
    for (let sp = 0; sp < 10; sp++) {
      let touched = false;
      for (let i = 5; i < finalPts.length - 5; i++) {
        const prev = finalPts[i - 1];
        const curr = finalPts[i];
        const next = finalPts[i + 1];
        const v1x = curr.x - prev.x;
        const v1z = curr.z - prev.z;
        const v2x = next.x - curr.x;
        const v2z = next.z - curr.z;
        const l1 = Math.hypot(v1x, v1z);
        const l2 = Math.hypot(v2x, v2z);
        if (l1 < 0.2 || l2 < 0.2) continue;
        const cosA = THREE.MathUtils.clamp((v1x * v2x + v1z * v2z) / (l1 * l2), -1, 1);
        const ang = Math.acos(cosA);
        if (ang > 0.35) { // ~20 deg
          const w = THREE.MathUtils.clamp((ang - 0.3) * 0.85, 0.25, 0.48);
          curr.x += ((prev.x + next.x) * 0.5 - curr.x) * w;
          curr.z += ((prev.z + next.z) * 0.5 - curr.z) * w;
          touched = true;
        }
      }
      if (!touched) break;
    }
  }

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
    const p = finalPts[i];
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
    sharpCornersFilleted,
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
