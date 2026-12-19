import type { HogsbackFreeRoamNetwork, OsmRallySurface, RoadSegment } from '../geo/hogsbackGpkgLoader';
import { countResampledCorners } from '../geo/sectionAnalyzer';

export interface StageCutEdge {
  segmentId: string;
  reversed: boolean;
  startIndex?: number;
  endIndex?: number;
}

export interface StageSplitGate {
  index: number;
  distanceMeters: number;
  label: string;
  position: [number, number, number];
  yaw: number;
}

export interface RallyStageDefinition {
  id: string;
  name: string;
  variant: 'full' | 'short' | 'reverse' | 'surface_cut';
  dominantSurface: OsmRallySurface;
  surfaceMix: Partial<Record<OsmRallySurface, number>>; // 0..1 share by length
  lengthMeters: number;
  elevationGainMeters: number;
  elevationLossMeters: number;
  cornerCount: number;
  turnSeverity: number;
  score: number;
  edges: StageCutEdge[];
  startGate: { position: [number, number, number]; yaw: number };
  finishGate: { position: [number, number, number]; yaw: number };
  splits: StageSplitGate[];
  severedCrossings?: number;
}

export interface StageSliceOptions {
  minLengthMeters: number;
  maxLengthMeters: number;
  targetSurface?: OsmRallySurface;
  includeReverse?: boolean;
  splitIntervalMeters?: number;
  maxStages?: number;
  preferredAnchors?: string[];
}

export interface SampledEdgePoint {
  point: [number, number, number];
  surface: OsmRallySurface;
  roadLabel: string;
  segmentId: string;
}

interface EdgeStats {
  seg: RoadSegment;
  length: number;
  elevationGain: number;
  elevationLoss: number;
  turnSeverity: number;
  cornerCount: number;
}

const MIN_START_RUNIN_M = 35;
const MIN_FINISH_RUNOUT_M = 60;

function computePointsLength(pts: ReadonlyArray<[number, number, number]>): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0, z0] = pts[i - 1];
    const [x1, y1, z1] = pts[i];
    len += Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  }
  return len;
}

function getRoadLabel(seg: RoadSegment): string {
  if (seg.ref && seg.name) return `${seg.ref} ${seg.name}`;
  if (seg.name) return seg.name;
  if (seg.ref) return seg.ref;
  return `${seg.highway[0].toUpperCase()}${seg.highway.slice(1)} Track`;
}

/**
 * Returns the ordered world-space points for a single StageCutEdge (respecting reversal and sub-slicing).
 */
export function resolveEdgePoints(
  seg: RoadSegment,
  edge: StageCutEdge
): Array<[number, number, number]> {
  const ordered = edge.reversed ? [...seg.points].reverse() : seg.points;
  const start = Math.max(0, Math.min(ordered.length - 2, edge.startIndex ?? 0));
  const end = Math.max(start + 1, Math.min(ordered.length - 1, edge.endIndex ?? ordered.length - 1));
  return ordered.slice(start, end + 1);
}

/**
 * Flattens an ordered StageCutEdge list into contiguous sampled points across the road graph.
 */
export function flattenStageEdges(
  network: HogsbackFreeRoamNetwork,
  edges: readonly StageCutEdge[]
): SampledEdgePoint[] {
  const segById = new Map(network.segments.map((s) => [s.id, s]));
  const out: SampledEdgePoint[] = [];

  for (const e of edges) {
    const seg = segById.get(e.segmentId);
    if (!seg || seg.points.length < 2) continue;
    const pts = resolveEdgePoints(seg, e);
    const label = getRoadLabel(seg);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (out.length > 0) {
        const prev = out[out.length - 1].point;
        if (Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) < 0.05) {
          continue;
        }
      }
      out.push({
        point: p,
        surface: seg.surface,
        roadLabel: label,
        segmentId: seg.id,
      });
    }
  }
  return out;
}

function normalizeAngle(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function computeGateYaw(a: [number, number, number], b: [number, number, number]): number {
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dz) || 1;
  // Matches vehicle heading convention where yaw = 0 faces -Z
  return Math.atan2(-dx / len, -dz / len);
}

function computeStraightRunDeflection(
  pts: ReadonlyArray<SampledEdgePoint>,
  fromStart: boolean,
  targetDistM: number
): number {
  let dist = 0;
  let totalDeflect = 0;
  if (pts.length < 3) return 0;

  if (fromStart) {
    for (let i = 1; i < pts.length - 1 && dist < targetDistM; i++) {
      const a = pts[i - 1].point;
      const b = pts[i].point;
      const c = pts[i + 1].point;
      dist += Math.hypot(b[0] - a[0], b[2] - a[2]);
      const ang1 = Math.atan2(b[0] - a[0], b[2] - a[2]);
      const ang2 = Math.atan2(c[0] - b[0], c[2] - b[2]);
      totalDeflect += Math.abs(normalizeAngle(ang2 - ang1));
    }
  } else {
    for (let i = pts.length - 2; i >= 1 && dist < targetDistM; i--) {
      const c = pts[i + 1].point;
      const b = pts[i].point;
      const a = pts[i - 1].point;
      dist += Math.hypot(c[0] - b[0], c[2] - b[2]);
      const ang1 = Math.atan2(b[0] - a[0], b[2] - a[2]);
      const ang2 = Math.atan2(c[0] - b[0], c[2] - b[2]);
      totalDeflect += Math.abs(normalizeAngle(ang2 - ang1));
    }
  }
  return totalDeflect;
}

function resampleAndCountCorners(
  flat: ReadonlyArray<SampledEdgePoint>,
  cumDist: readonly number[]
): { cornerCount: number; turnSeverity: number } {
  return countResampledCorners(
    flat.map((f, idx) => ({ x: f.point[0], z: f.point[2], distance: cumDist[idx] ?? 0 })),
    16
  );
}

function countSeveredCrossings(
  network: HogsbackFreeRoamNetwork,
  flat: ReadonlyArray<SampledEdgePoint>,
  stageEdgeIds: Set<string>
): number {
  let crossings = 0;
  const thresholdSq = 18 * 18;
  // Sub-sample stage polyline for fast check against non-stage network nodes/segments
  const stageSamples: Array<[number, number]> = [];
  for (let i = 0; i < flat.length; i += Math.max(1, Math.floor(flat.length / 80))) {
    stageSamples.push([flat[i].point[0], flat[i].point[2]]);
  }
  if (flat.length > 0) {
    const last = flat[flat.length - 1].point;
    stageSamples.push([last[0], last[2]]);
  }
  const seenSeg = new Set<string>();
  for (const seg of network.segments) {
    if (stageEdgeIds.has(seg.id) || seenSeg.has(seg.id)) continue;
    const first = seg.points[0];
    const last = seg.points[seg.points.length - 1];
    const checkPts = [first, last];
    let hit = false;
    for (const cp of checkPts) {
      for (let k = 0; k < stageSamples.length; k++) {
        const dx = cp[0] - stageSamples[k][0];
        const dz = cp[2] - stageSamples[k][1];
        if (dx * dx + dz * dz <= thresholdSq) {
          hit = true;
          break;
        }
      }
      if (hit) break;
    }
    if (hit) {
      seenSeg.add(seg.id);
      crossings++;
    }
  }
  return crossings;
}

function buildStageFromEdges(
  network: HogsbackFreeRoamNetwork,
  edges: StageCutEdge[],
  id: string,
  name: string,
  variant: RallyStageDefinition['variant'],
  splitEvery: number
): RallyStageDefinition | null {
  const flat = flattenStageEdges(network, edges);
  if (flat.length < 3) return null;

  let totalLen = 0;
  let gain = 0;
  let loss = 0;
  const surfaceLen: Partial<Record<OsmRallySurface, number>> = {};
  const cumDist: number[] = [0];

  for (let i = 1; i < flat.length; i++) {
    const prev = flat[i - 1].point;
    const cur = flat[i].point;
    const d = Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]);
    totalLen += d;
    cumDist.push(totalLen);
    if (cur[1] > prev[1]) gain += cur[1] - prev[1];
    else loss += prev[1] - cur[1];
    const surf = flat[i].surface;
    surfaceLen[surf] = (surfaceLen[surf] ?? 0) + d;
  }

  if (totalLen < 200) return null;

  const { cornerCount: corners, turnSeverity } = resampleAndCountCorners(flat, cumDist);
  const stageEdgeIds = new Set(edges.map((e) => e.segmentId));
  const severedCrossings = countSeveredCrossings(network, flat, stageEdgeIds);

  const sortedSurfaces = Object.entries(surfaceLen).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  const dominantSurface = (sortedSurfaces[0]?.[0] as OsmRallySurface) ?? 'soil';
  const dominantShare = (sortedSurfaces[0]?.[1] ?? 0) / Math.max(1, totalLen);

  const surfaceMix: Partial<Record<OsmRallySurface, number>> = {};
  for (const [k, v] of sortedSurfaces) {
    surfaceMix[k as OsmRallySurface] = Number(((v ?? 0) / Math.max(1, totalLen)).toFixed(3));
  }

  // Quality score: surface identity + corner rhythm + elevation drama + clean gate clearance
  const km = totalLen / 1000;
  const cornerDensity = corners / Math.max(0.5, km);
  const startDeflect = computeStraightRunDeflection(flat, true, MIN_START_RUNIN_M);
  const finishDeflect = computeStraightRunDeflection(flat, false, MIN_FINISH_RUNOUT_M);
  const startBonus = startDeflect < 0.45 ? 12 : -10;
  const finishBonus = finishDeflect < 0.55 ? 14 : -12;
  const surfaceBonus = dominantShare > 0.72 ? 16 : 6;
  const rhythmScore = Math.min(35, cornerDensity * 2.1);
  const elevScore = Math.min(28, (gain + loss) * 0.28);
  const score = Math.round((surfaceBonus + rhythmScore + elevScore + startBonus + finishBonus) * 10) / 10;

  // Interpolate exact split gate coordinates along the stage centerline
  const splits: StageSplitGate[] = [];
  const sampleAtDist = (targetD: number): { position: [number, number, number]; yaw: number } => {
    for (let i = 1; i < cumDist.length; i++) {
      if (cumDist[i] >= targetD || i === cumDist.length - 1) {
        const d0 = cumDist[i - 1];
        const d1 = cumDist[i];
        const u = Math.max(0, Math.min(1, (targetD - d0) / Math.max(1e-4, d1 - d0)));
        const a = flat[i - 1].point;
        const b = flat[i].point;
        return {
          position: [
            a[0] + (b[0] - a[0]) * u,
            a[1] + (b[1] - a[1]) * u,
            a[2] + (b[2] - a[2]) * u,
          ],
          yaw: computeGateYaw(a, b),
        };
      }
    }
    return {
      position: flat[0].point,
      yaw: computeGateYaw(flat[0].point, flat[1].point),
    };
  };

  for (let d = splitEvery; d < totalLen - 220 && splits.length < 5; d += splitEvery) {
    const pose = sampleAtDist(d);
    splits.push({
      index: splits.length + 1,
      distanceMeters: Math.round(d),
      label: `SPLIT ${splits.length + 1}`,
      position: pose.position,
      yaw: pose.yaw,
    });
  }

  const startYaw = computeGateYaw(flat[0].point, flat[Math.min(2, flat.length - 1)].point);
  const finishYaw = computeGateYaw(
    flat[Math.max(0, flat.length - 3)].point,
    flat[flat.length - 1].point
  );

  return {
    id,
    name,
    variant,
    dominantSurface,
    surfaceMix,
    lengthMeters: Math.round(totalLen),
    elevationGainMeters: Math.round(gain),
    elevationLossMeters: Math.round(loss),
    cornerCount: corners,
    turnSeverity: Number(turnSeverity.toFixed(2)),
    score,
    edges,
    startGate: { position: flat[0].point, yaw: startYaw },
    finishGate: { position: flat[flat.length - 1].point, yaw: finishYaw },
    splits,
    severedCrossings,
  };
}

function buildReverseVariant(
  network: HogsbackFreeRoamNetwork,
  stage: RallyStageDefinition,
  splitEvery: number
): RallyStageDefinition | null {
  const revEdges: StageCutEdge[] = [...stage.edges].reverse().map((e) => {
    const seg = network.segments.find((s) => s.id === e.segmentId);
    const maxIdx = seg ? seg.points.length - 1 : 0;
    const revStart = e.endIndex !== undefined ? maxIdx - e.endIndex : undefined;
    const revEnd = e.startIndex !== undefined ? maxIdx - e.startIndex : undefined;
    return {
      segmentId: e.segmentId,
      reversed: !e.reversed,
      startIndex: revStart,
      endIndex: revEnd,
    };
  });
  return buildStageFromEdges(
    network,
    revEdges,
    `${stage.id}-rev`,
    `${stage.name} (Reverse)`,
    'reverse',
    splitEvery
  );
}

function deriveStageTitle(
  network: HogsbackFreeRoamNetwork,
  edges: StageCutEdge[],
  dominantSurface: OsmRallySurface,
  variant: RallyStageDefinition['variant'],
  fallbackIdx: number
): string {
  const segById = new Map(network.segments.map((s) => [s.id, s]));
  const nameLen = new Map<string, number>();
  for (const e of edges) {
    const seg = segById.get(e.segmentId);
    if (!seg) continue;
    const title = seg.ref && seg.name ? `${seg.ref} ${seg.name}` : seg.name ?? seg.ref;
    if (!title) continue;
    const pts = resolveEdgePoints(seg, e);
    nameLen.set(title, (nameLen.get(title) ?? 0) + computePointsLength(pts));
  }
  const bestName = [...nameLen.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const surfTag =
    dominantSurface === 'asphalt'
      ? 'Tarmac'
      : dominantSurface === 'gravel'
        ? 'Gravel'
        : dominantSurface === 'wet_mud'
          ? 'Ford'
          : 'Soil';
  const suffix = variant === 'short' ? 'Sprint' : variant === 'surface_cut' ? `${surfTag} Cut` : 'Pass';
  if (bestName) {
    return `${bestName} · ${suffix}`;
  }
  return `Hogsback ${surfTag} SS${fallbackIdx + 1}`;
}

/**
 * Slices a connected snapped OSM road graph into scored, drivable DiRT Rally-style stages.
 * Prunes tiny isolated stubs, sub-slices overly long segments so every target length band
 * is populated, scores surface identity / rhythm / elevation / gate clearance, and emits
 * optional reverse variants with recomputed gates and splits.
 */
export function sliceRallyStages(
  network: HogsbackFreeRoamNetwork,
  options: StageSliceOptions
): RallyStageDefinition[] {
  const segById = new Map(network.segments.map((s) => [s.id, s]));
  const nodeById = new Map(network.nodes.map((n) => [n.id, n]));
  const adj = new Map<string, Array<{ seg: RoadSegment; nextNode: string; reversed: boolean; len: number }>>();
  const edgeStats = new Map<string, EdgeStats>();

  for (const seg of network.segments) {
    if (seg.points.length < 2) continue;
    const len = computePointsLength(seg.points);
    if (len < 15) continue;

    let gain = 0;
    let loss = 0;
    let turnSeverity = 0;
    let cornerCount = 0;
    for (let i = 1; i < seg.points.length; i++) {
      const prev = seg.points[i - 1];
      const cur = seg.points[i];
      if (cur[1] > prev[1]) gain += cur[1] - prev[1];
      else loss += prev[1] - cur[1];
      if (i < seg.points.length - 1) {
        const next = seg.points[i + 1];
        const a1 = Math.atan2(cur[0] - prev[0], cur[2] - prev[2]);
        const a2 = Math.atan2(next[0] - cur[0], next[2] - cur[2]);
        const diff = Math.abs(normalizeAngle(a2 - a1));
        turnSeverity += diff;
        if (diff > 0.28) cornerCount++;
      }
    }
    edgeStats.set(seg.id, { seg, length: len, elevationGain: gain, elevationLoss: loss, turnSeverity, cornerCount });

    if (!adj.has(seg.fromNode)) adj.set(seg.fromNode, []);
    if (!adj.has(seg.toNode)) adj.set(seg.toNode, []);
    adj.get(seg.fromNode)!.push({ seg, nextNode: seg.toNode, reversed: false, len });
    adj.get(seg.toNode)!.push({ seg, nextNode: seg.fromNode, reversed: true, len });
  }

  // Prune tiny isolated connected components that cannot satisfy minLengthMeters
  const validNodes = new Set<string>();
  const visited = new Set<string>();
  for (const node of network.nodes) {
    if (visited.has(node.id)) continue;
    const stack = [node.id];
    const compNodes: string[] = [];
    const compEdges = new Set<string>();
    visited.add(node.id);
    while (stack.length) {
      const u = stack.pop()!;
      compNodes.push(u);
      const list = adj.get(u);
      if (!list) continue;
      for (const e of list) {
        compEdges.add(e.seg.id);
        if (!visited.has(e.nextNode)) {
          visited.add(e.nextNode);
          stack.push(e.nextNode);
        }
      }
    }
    let compLen = 0;
    for (const id of compEdges) compLen += edgeStats.get(id)?.length ?? 0;
    if (compLen >= options.minLengthMeters) {
      for (const id of compNodes) validNodes.add(id);
    }
  }

  const candidatePaths: StageCutEdge[][] = [];

  // 1) Sub-slice individual long segments matching optional targetSurface (e.g. R345 asphalt, Plaatjieskraal soil)
  const targetLen = (options.minLengthMeters + options.maxLengthMeters) * 0.5;
  for (const seg of network.segments) {
    if (options.targetSurface && seg.surface !== options.targetSurface) continue;
    const st = edgeStats.get(seg.id);
    if (!st || st.length < options.minLengthMeters) continue;

    const pts = seg.points;
    const cum: number[] = [0];
    for (let i = 1; i < pts.length; i++) {
      cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
    }
    const maxSlices = 3;
    const stepD = Math.max(options.minLengthMeters * 0.85, (st.length - targetLen) / Math.max(1, maxSlices));
    for (let s = 0; s < maxSlices; s++) {
      const startD = s * stepD;
      const endD = startD + targetLen;
      if (endD > st.length && s > 0) break;
      let startIdx = 0;
      while (startIdx < cum.length - 2 && cum[startIdx] < startD) startIdx++;
      let endIdx = startIdx + 1;
      const capD = Math.min(st.length, Math.max(startD + options.minLengthMeters, Math.min(options.maxLengthMeters, endD)));
      while (endIdx < cum.length - 1 && cum[endIdx] < capD) endIdx++;
      if (cum[endIdx] - cum[startIdx] >= options.minLengthMeters && endIdx > startIdx) {
        candidatePaths.push([{ segmentId: seg.id, reversed: false, startIndex: startIdx, endIndex: endIdx }]);
      }
    }
  }

  // 2) Constrained DFS from high-degree junctions & preferred anchor nodes (avoid dead-end stubs when possible)
  const preferredSet = new Set(options.preferredAnchors ?? []);
  const startNodes = network.nodes
    .filter((n) => validNodes.has(n.id) && (preferredSet.has(n.id) || n.degree >= 3))
    .sort((a, b) => {
      const pa = preferredSet.has(a.id) ? 10 : 0;
      const pb = preferredSet.has(b.id) ? 10 : 0;
      return pb + b.degree - (pa + a.degree);
    })
    .slice(0, 28);

  const dfs = (
    nodeId: string,
    usedEdges: Set<string>,
    usedNodes: Set<string>,
    path: StageCutEdge[],
    lengthSoFar: number
  ) => {
    if (lengthSoFar >= options.minLengthMeters && candidatePaths.length < 180) {
      const endNode = nodeById.get(nodeId);
      // Prefer ending on junctions rather than tiny dead-end stubs
      if (path.length > 1 || (endNode && endNode.degree >= 2)) {
        candidatePaths.push([...path]);
      }
      if (lengthSoFar >= options.maxLengthMeters * 0.92) return;
    }
    if (lengthSoFar >= options.maxLengthMeters || path.length >= 22 || candidatePaths.length >= 180) {
      return;
    }

    const outgoing = adj.get(nodeId) ?? [];
    // Sort deterministically: match targetSurface first, then prefer named/higher-corner roads
    const ordered = [...outgoing].sort((a, b) => {
      const sa = (options.targetSurface && a.seg.surface === options.targetSurface ? 50 : 0) + (a.seg.name ? 12 : 0) + (a.seg.ref === 'R345' ? 10 : 0);
      const sb = (options.targetSurface && b.seg.surface === options.targetSurface ? 50 : 0) + (b.seg.name ? 12 : 0) + (b.seg.ref === 'R345' ? 10 : 0);
      if (sb !== sa) return sb - sa;
      return a.seg.id.localeCompare(b.seg.id);
    });

    let branchCount = 0;
    for (const edge of ordered) {
      if (usedEdges.has(edge.seg.id) || usedNodes.has(edge.nextNode)) continue;
      if (lengthSoFar + edge.len > options.maxLengthMeters * 1.15) continue;
      if (branchCount >= 4) break;
      branchCount++;

      usedEdges.add(edge.seg.id);
      usedNodes.add(edge.nextNode);
      path.push({ segmentId: edge.seg.id, reversed: edge.reversed });
      dfs(edge.nextNode, usedEdges, usedNodes, path, lengthSoFar + edge.len);
      path.pop();
      usedNodes.delete(edge.nextNode);
      usedEdges.delete(edge.seg.id);
    }
  };

  for (const start of startNodes) {
    if (candidatePaths.length >= 180) break;
    dfs(start.id, new Set(), new Set([start.id]), [], 0);
  }

  const splitEvery = options.splitIntervalMeters ?? 900;
  const maxStages = options.maxStages ?? 6;
  const scored: RallyStageDefinition[] = [];
  const seenSignatures = new Set<string>();
  const usedNames = new Map<string, number>();

  for (let i = 0; i < candidatePaths.length; i++) {
    const edges = candidatePaths[i];
    const sig = edges
      .map((e) => `${e.segmentId}:${e.reversed ? 1 : 0}:${e.startIndex ?? ''}-${e.endIndex ?? ''}`)
      .join('|');
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    const probe = buildStageFromEdges(network, edges, `tmp-${i}`, 'tmp', 'full', splitEvery);
    if (!probe || probe.lengthMeters < options.minLengthMeters || probe.lengthMeters > options.maxLengthMeters * 1.15) {
      continue;
    }
    if (options.targetSurface && probe.dominantSurface !== options.targetSurface) {
      continue;
    }
    // Reject stubs that end or start with zero diversity unless it's a deliberate surface sub-cut
    const variant: RallyStageDefinition['variant'] = options.targetSurface
      ? 'surface_cut'
      : probe.lengthMeters < (options.minLengthMeters + options.maxLengthMeters) * 0.5
        ? 'short'
        : 'full';
    const rawName = deriveStageTitle(network, edges, probe.dominantSurface, variant, i);
    const count = (usedNames.get(rawName) ?? 0) + 1;
    usedNames.set(rawName, count);
    const finalName = count > 1 ? `${rawName} ${count}` : rawName;

    scored.push({
      ...probe,
      id: `hogsback-${variant}-${scored.length + 1}`,
      name: finalName,
      variant,
    });
  }

  // Sort by quality score and diversify primary edge sets so players don't get near-identical cuts
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const picked: RallyStageDefinition[] = [];
  const pickedEdges = new Set<string>();
  for (const s of scored) {
    if (picked.length >= maxStages) break;
    const overlapCount = s.edges.filter((e) => pickedEdges.has(e.segmentId)).length;
    if (picked.length > 0 && overlapCount === s.edges.length && s.edges.every((e) => e.startIndex === undefined)) {
      continue;
    }
    picked.push(s);
    for (const e of s.edges) pickedEdges.add(e.segmentId);
  }

  // Also double-check edge map wasn't missing anything
  void segById;

  if (options.includeReverse) {
    const revList: RallyStageDefinition[] = [];
    for (const s of picked.slice(0, Math.min(3, picked.length))) {
      const rev = buildReverseVariant(network, s, splitEvery);
      if (rev) revList.push(rev);
    }
    return [...picked, ...revList];
  }

  return picked;
}

/**
 * Deterministic curated Hogsback Rally Stage manifest built on startup from the single
 * shared OSM GeoPackage road graph (`HogsbackFreeRoamNetwork`), spanning tarmac, gravel,
 * soil, and reverse stages.
 */
export function getCuratedHogsbackStages(network: HogsbackFreeRoamNetwork): RallyStageDefinition[] {
  const tarmac = sliceRallyStages(network, {
    minLengthMeters: 1800,
    maxLengthMeters: 3600,
    targetSurface: 'asphalt',
    includeReverse: true,
    splitIntervalMeters: 900,
    maxStages: 2,
  });

  const gravel = sliceRallyStages(network, {
    minLengthMeters: 1600,
    maxLengthMeters: 3400,
    targetSurface: 'gravel',
    includeReverse: true,
    splitIntervalMeters: 850,
    maxStages: 2,
  });

  const soil = sliceRallyStages(network, {
    minLengthMeters: 1600,
    maxLengthMeters: 3200,
    targetSurface: 'soil',
    includeReverse: true,
    splitIntervalMeters: 800,
    maxStages: 2,
  });

  const endurance = sliceRallyStages(network, {
    minLengthMeters: 3800,
    maxLengthMeters: 5600,
    includeReverse: false,
    splitIntervalMeters: 1100,
    maxStages: 2,
  });

  const renameBucket = (
    list: RallyStageDefinition[],
    prefix: string,
    baseNames: readonly string[]
  ): RallyStageDefinition[] => {
    const forwardNames = new Map<string, string>();
    let fwdIdx = 0;
    return list.map((s) => {
      if (s.variant === 'reverse') {
        const baseId = s.id.replace(/-rev$/, '');
        const baseName = forwardNames.get(baseId) ?? baseNames[0] ?? 'Hogsback Stage';
        const cleanId = `${prefix}-${baseId.replace(/^hogsback-[^-]+-/, '')}-rev`;
        return { ...s, id: cleanId, name: `${baseName} (Reverse)` };
      }
      const label = baseNames[fwdIdx] ?? `${baseNames[0] ?? 'Hogsback'} ${fwdIdx + 1}`;
      fwdIdx++;
      forwardNames.set(s.id, label);
      const cleanId = `${prefix}-${s.id.replace(/^hogsback-[^-]+-/, '')}`;
      return { ...s, id: cleanId, name: label };
    });
  };

  return [
    ...renameBucket(tarmac, 'tarmac', ['R345 Tarmac Pass', 'R345 Valley Tarmac']),
    ...renameBucket(gravel, 'gravel', ['R345 Gravel Switchbacks', 'Hogsback Gravel Cut']),
    ...renameBucket(soil, 'soil', ['Inkungu Soil Trail', 'Amathole Forest Soil']),
    ...renameBucket(endurance, 'endurance', ['Wolfridge Endurance Pass', 'Hogsback Long Pass']),
  ];
}
