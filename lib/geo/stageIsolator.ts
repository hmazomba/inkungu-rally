import type { HogsbackFreeRoamNetwork, OsmRallySurface, RoadSegment } from './hogsbackGpkgLoader';
import { flattenStageEdges, type RallyStageDefinition } from '../stage/stageCutter';
import {
  analyzeStageSections,
  type AnalyzedSplineSample,
  type HairpinRunoffZone,
  type SectionAnalysisResult,
} from './sectionAnalyzer';

export const STAGE_START_RUN_IN_M = 58;
export const STAGE_FINISH_RUN_OUT_M = 88;
export const STAGE_CORRIDOR_HALF_WIDTH_M = 4.4;
export const STAGE_SPUR_MAX_LENGTH_M = 20;
export const STAGE_LOOP_CHORD_M = 120;

export type StageJunctionKind = 'spur_stub' | 'crossroad_closure';

export interface TruncatedSpurStub {
  id: string;
  sourceSegmentId: string;
  surface: OsmRallySurface;
  width: number;
  junctionNodeId: string;
  points: Array<[number, number, number]>; // truncated <= 20m visual dead-end
  mouthPosition: [number, number, number];
  outwardDir: [number, number];
  stageSide: -1 | 1;
}

export interface ClosureMarkerSpec {
  id: string;
  kind: StageJunctionKind;
  sourceSegmentId: string;
  junctionNodeId: string;
  position: [number, number, number]; // sits across the severed road mouth, clear of active stage lane
  outwardNormal: [number, number]; // pointing away from stage into severed road
  yaw: number; // aligns barrier board parallel to stage shoulder edge
  widthM: number;
}

export interface StageStartCompound {
  gatePosition: [number, number, number];
  gateYaw: number;
  runInLengthM: number;
  padHalfWidthM: number;
  clearSightlineRangeM: [number, number]; // [-15, +25] strictly clear of any signs/props
}

export interface StageFinishRunout {
  gatePosition: [number, number, number];
  gateYaw: number;
  runOutLengthM: number;
  stopBarrierPosition: [number, number, number];
  stopBarrierYaw: number;
}

export interface StageIsolationReport {
  stageId: string;
  severedLoopCount: number;
  sealedJunctionCount: number;
  truncatedSpurCount: number;
  resampledCornerCount: number;
  surfaceBreakdown: Partial<Record<OsmRallySurface, number>>;
  smoothedSurfaceFlipCount: number;
  elevationStepCount: number;
}

export interface StageAreaBundle {
  stage: RallyStageDefinition;
  analysis: SectionAnalysisResult;
  corridorSamples: AnalyzedSplineSample[]; // includes run-in (distance < 0), active stage (0..L), and run-out (> L)
  stageLengthM: number;
  startCompound: StageStartCompound;
  finishRunout: StageFinishRunout;
  truncatedSpurs: TruncatedSpurStub[];
  closureMarkers: ClosureMarkerSpec[];
  runoffZones: HairpinRunoffZone[];
  report: StageIsolationReport;
}

function truncatePolylineFromStart(
  pts: ReadonlyArray<[number, number, number]>,
  maxLenM: number
): Array<[number, number, number]> {
  if (pts.length < 2) return [...pts];
  const out: Array<[number, number, number]> = [pts[0]];
  let accum = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const segLen = Math.hypot(b[0] - a[0], b[2] - a[2]);
    if (accum + segLen >= maxLenM) {
      const rem = maxLenM - accum;
      const u = Math.max(0, Math.min(1, rem / Math.max(1e-4, segLen)));
      out.push([
        a[0] + (b[0] - a[0]) * u,
        a[1] + (b[1] - a[1]) * u,
        a[2] + (b[2] - a[2]) * u,
      ]);
      break;
    }
    out.push(b);
    accum += segLen;
  }
  return out;
}

function findNearestSample(
  samples: ReadonlyArray<AnalyzedSplineSample>,
  x: number,
  z: number
): { sample: AnalyzedSplineSample; dist: number } {
  let best = samples[0];
  let bestDSq = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const dSq = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
    if (dSq < bestDSq) {
      bestDSq = dSq;
      best = s;
    }
  }
  return { sample: best, dist: Math.sqrt(bestDSq) };
}

/**
 * Given the shared Hogsback network and a `RallyStageDefinition`, isolates the stage into a
 * self-contained DiRT Rally-style `StageAreaBundle`:
 * - Active navigable corridor = ONLY `stage.edges[]`
 * - Detects and severs off-stage edges creating re-entry loops (`chord <= 120m` or `degree >= 3` intersections)
 * - Classifies every stage junction into `spur_stub` (truncated `<= 20m`) or `crossroad_closure` (barrier/bunting)
 * - Builds dedicated `startCompound` (`[-15m, +25m]` clear sightline) and `finishRunout` (`>= 60m` braking zone)
 * - Uses `analyzeStageSections` as the single source of truth for splines, corners, runoff zones & surface blends
 */
export function isolateStageArea(
  network: HogsbackFreeRoamNetwork,
  stage: RallyStageDefinition
): StageAreaBundle {
  const stageEdgeIds = new Set(stage.edges.map((e) => e.segmentId));
  const flat = flattenStageEdges(network, stage.edges);
  const rawPts: Array<[number, number, number]> = flat.map((f) => f.point);

  // Build fraction lookup for road surface/label along flattened raw edges
  const rawCum: number[] = [0];
  for (let i = 1; i < flat.length; i++) {
    rawCum.push(
      rawCum[i - 1] +
        Math.hypot(flat[i].point[0] - flat[i - 1].point[0], flat[i].point[2] - flat[i - 1].point[2])
    );
  }
  const rawTotal = Math.max(1, rawCum[rawCum.length - 1] ?? 1);
  const lookupMeta = (frac: number): { surface: OsmRallySurface; roadLabel: string } => {
    const targetD = Math.max(0, Math.min(rawTotal, frac * rawTotal));
    for (let i = 1; i < rawCum.length; i++) {
      if (rawCum[i] >= targetD) {
        return { surface: flat[i].surface, roadLabel: flat[i].roadLabel };
      }
    }
    const last = flat[flat.length - 1];
    return { surface: last?.surface ?? stage.dominantSurface, roadLabel: last?.roadLabel ?? stage.name };
  };

  // Run intelligent section analyzer BEFORE building any ribbon, closure, or sign
  const analysis = analyzeStageSections(rawPts, lookupMeta);
  const activeSamples = analysis.samples;
  const stageLengthM = analysis.totalLengthM;

  // Build continuous corridor samples with straight marshalling run-in (-58m) & braking run-out (+88m)
  const s0 = activeSamples[0];
  const sEnd = activeSamples[activeSamples.length - 1];
  const corridorSamples: AnalyzedSplineSample[] = [];
  const runInSteps = 6;
  for (let k = runInSteps; k >= 1; k--) {
    const d = (k / runInSteps) * STAGE_START_RUN_IN_M;
    corridorSamples.push({
      distance: -d,
      x: s0.x - s0.tx * d,
      y: s0.y,
      z: s0.z - s0.tz * d,
      tx: s0.tx,
      tz: s0.tz,
      rx: s0.rx,
      rz: s0.rz,
      yaw: s0.yaw,
      surface: s0.surface,
      curvature: 0,
      slope: 0,
      roadLabel: 'Start Marshalling Area',
    });
  }
  for (let i = 0; i < activeSamples.length; i++) corridorSamples.push(activeSamples[i]);
  const runOutSteps = 9;
  for (let k = 1; k <= runOutSteps; k++) {
    const d = (k / runOutSteps) * STAGE_FINISH_RUN_OUT_M;
    corridorSamples.push({
      distance: stageLengthM + d,
      x: sEnd.x + sEnd.tx * d,
      y: sEnd.y,
      z: sEnd.z + sEnd.tz * d,
      tx: sEnd.tx,
      tz: sEnd.tz,
      rx: sEnd.rx,
      rz: sEnd.rz,
      yaw: sEnd.yaw,
      surface: sEnd.surface,
      curvature: 0,
      slope: 0,
      roadLabel: 'Finish Braking Zone',
    });
  }

  // Collect all stage node IDs & map node degrees
  const stageNodeIds = new Set<string>();
  const nodeDegree = new Map<string, number>();
  const segById = new Map<string, RoadSegment>();
  for (const n of network.nodes) nodeDegree.set(n.id, n.degree);
  for (const seg of network.segments) {
    segById.set(seg.id, seg);
    if (stageEdgeIds.has(seg.id)) {
      stageNodeIds.add(seg.fromNode);
      stageNodeIds.add(seg.toNode);
    }
  }

  // Detect off-stage edges connected to or crossing the stage corridor and classify every junction
  const truncatedSpurs: TruncatedSpurStub[] = [];
  const closureMarkers: ClosureMarkerSpec[] = [];
  let severedLoopCount = 0;
  let sealedJunctionCount = 0;
  let truncatedSpurCount = 0;
  const processedSegs = new Set<string>();

  for (const seg of network.segments) {
    if (stageEdgeIds.has(seg.id) || seg.points.length < 2 || processedSegs.has(seg.id)) continue;

    const startTouchesStageNode = stageNodeIds.has(seg.fromNode);
    const endTouchesStageNode = stageNodeIds.has(seg.toNode);
    const nearA = findNearestSample(activeSamples, seg.points[0][0], seg.points[0][2]);
    const nearB = findNearestSample(
      activeSamples,
      seg.points[seg.points.length - 1][0],
      seg.points[seg.points.length - 1][2]
    );

    const startNearStage = startTouchesStageNode || nearA.dist <= 18;
    const endNearStage = endTouchesStageNode || nearB.dist <= 18;
    if (!startNearStage && !endNearStage) continue;

    processedSegs.add(seg.id);
    const chord = Math.hypot(
      seg.points[seg.points.length - 1][0] - seg.points[0][0],
      seg.points[seg.points.length - 1][2] - seg.points[0][2]
    );
    const maxDeg = Math.max(nodeDegree.get(seg.fromNode) ?? 0, nodeDegree.get(seg.toNode) ?? 0);

    // Loop / re-entry check: both ends near stage, OR short chord <= 120m connecting back, OR high-degree fork
    const isReentryLoop = (startNearStage && endNearStage) || (chord <= STAGE_LOOP_CHORD_M && (startNearStage || endNearStage) && maxDeg >= 3);
    const isCrossroad = !isReentryLoop && (maxDeg >= 3 || (startNearStage && endNearStage));
    if (isReentryLoop) severedLoopCount++;

    // Choose the endpoint anchored at the stage and orient outward away from the active stage
    const useStart = startNearStage && (!endNearStage || nearA.dist <= nearB.dist);
    const orderedPts = useStart ? seg.points : [...seg.points].reverse();
    const junctionNodeId = useStart ? seg.fromNode : seg.toNode;
    const nearStage = useStart ? nearA : nearB;
    const stageSample = nearStage.sample;

    // Outward vector along severed branch away from stage
    const p0 = orderedPts[0];
    const p1 = orderedPts[Math.min(1, orderedPts.length - 1)];
    let ox = p1[0] - p0[0];
    let oz = p1[2] - p0[2];
    const oLen = Math.hypot(ox, oz) || 1;
    ox /= oLen;
    oz /= oLen;

    const sideDot = ox * stageSample.rx + oz * stageSample.rz;
    const stageSide: -1 | 1 = sideDot >= 0 ? 1 : -1;

    // Position closure barrier cleanly across the mouth, strictly outside active road lane
    const barrierLat = STAGE_CORRIDOR_HALF_WIDTH_M + 1.85;
    const bx = stageSample.x + stageSample.rx * stageSide * barrierLat;
    const bz = stageSample.z + stageSample.rz * stageSide * barrierLat;
    const by = stageSample.y;
    const barrierYaw = Math.atan2(stageSample.rx * stageSide, stageSample.rz * stageSide);

    const kind: StageJunctionKind = isCrossroad || isReentryLoop ? 'crossroad_closure' : 'spur_stub';
    closureMarkers.push({
      id: `closure_${seg.id}`,
      kind,
      sourceSegmentId: seg.id,
      junctionNodeId,
      position: [bx, by, bz],
      outwardNormal: [stageSample.rx * stageSide, stageSample.rz * stageSide],
      yaw: barrierYaw,
      widthM: Math.min(8.5, Math.max(4.6, seg.width + 1.2)),
    });
    sealedJunctionCount++;

    // Keep short truncated visual dead-end stubs (<= 20m) ONLY when NOT intersecting the start gantry zone
    if (stageSample.distance < -15 || stageSample.distance > 25) {
      const stubPts = truncatePolylineFromStart(orderedPts, STAGE_SPUR_MAX_LENGTH_M);
      if (stubPts.length >= 2) {
        truncatedSpurs.push({
          id: `spur_${seg.id}`,
          sourceSegmentId: seg.id,
          surface: seg.surface,
          width: Math.min(6.4, Math.max(3.6, seg.width)),
          junctionNodeId,
          points: stubPts,
          mouthPosition: [bx, by, bz],
          outwardDir: [ox, oz],
          stageSide,
        });
        truncatedSpurCount++;
      }
    }
  }

  void segById;

  const startCompound: StageStartCompound = {
    gatePosition: [s0.x, s0.y, s0.z],
    gateYaw: s0.yaw,
    runInLengthM: STAGE_START_RUN_IN_M,
    padHalfWidthM: STAGE_CORRIDOR_HALF_WIDTH_M + 1.2,
    clearSightlineRangeM: [-15, 25],
  };

  const stopSample = corridorSamples[corridorSamples.length - 2] ?? sEnd;
  const finishRunout: StageFinishRunout = {
    gatePosition: [sEnd.x, sEnd.y, sEnd.z],
    gateYaw: sEnd.yaw,
    runOutLengthM: STAGE_FINISH_RUN_OUT_M,
    stopBarrierPosition: [stopSample.x, stopSample.y, stopSample.z],
    stopBarrierYaw: stopSample.yaw,
  };

  const report: StageIsolationReport = {
    stageId: stage.id,
    severedLoopCount,
    sealedJunctionCount,
    truncatedSpurCount,
    resampledCornerCount: analysis.resampledCornerCount,
    surfaceBreakdown: analysis.surfaceBreakdown,
    smoothedSurfaceFlipCount: analysis.smoothedSurfaceFlips.length,
    elevationStepCount: analysis.elevationSteps.length,
  };

  return {
    stage,
    analysis,
    corridorSamples,
    stageLengthM,
    startCompound,
    finishRunout,
    truncatedSpurs,
    closureMarkers,
    runoffZones: analysis.sharpCorners,
    report,
  };
}
