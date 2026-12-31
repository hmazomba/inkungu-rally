import type {
  BundleEdge as GraphEdge,
  BundleNode as GraphNode,
  GraphSurface,
} from '../hogsbackWorldBundle.ts';
import { autoNameBuiltStage, HOGSBACK_WORLD_BUNDLE } from '../hogsbackWorldBundle.ts';

const HOGSBACK_GRAPH_NODES = HOGSBACK_WORLD_BUNDLE.nodes;
const HOGSBACK_GRAPH_EDGES = HOGSBACK_WORLD_BUNDLE.edges;

export type RouteProfile = 'rally_classic' | 'gravel_hunter' | 'tarmac_mixed' | 'direct';

export interface RouteAnchorPin {
  /** World XZ coordinate where user clicked (or snapped pin position). */
  x: number;
  z: number;
  /** Snapped edge ID inside HOGSBACK_GRAPH_EDGES. */
  edgeId: number;
  /** Projection fraction [0..1] along the snapped edge polyline. */
  t: number;
  /** Elevation ASL at the snapped position. */
  elevM: number;
}

export interface RoutedSpurStub {
  /** World XZ junction point along the routed path. */
  jx: number;
  jz: number;
  /** Unit outward direction of the severed intersecting road stub. */
  dirX: number;
  dirZ: number;
  /** Road surface of the spur. */
  surface: GraphSurface;
  /** Truncated stub length (strictly <= 20m). */
  lengthM: number;
  /** Optional street/track name for diagnostics. */
  name: string;
}

export interface RoutedPathPoint {
  x: number;
  z: number;
  elevM: number;
  surface: GraphSurface;
  highway: string;
  isFord: boolean;
  isBridge: boolean;
  edgeId: number;
}

export interface RallyRouteResult {
  points: RoutedPathPoint[];
  rawLengthM: number;
  rawCornerCount: number;
  elevMinM: number;
  elevMaxM: number;
  surfaceMeters: Record<GraphSurface, number>;
  usedEdgeIds: number[];
  severedSpurs: RoutedSpurStub[];
  severedLoopCount: number;
  fordPoints: { x: number; z: number }[];
  crossedWaterwayNames: string[];
  hasBridges: boolean;
  autoStageName: string;
  estimatedDriveSec: number;
}

export function computeRallyEdgeCost(
  lengthM: number,
  surface: GraphSurface,
  elevationDeltaM: number,
  cornerDensityPer100m: number,
  profile: RouteProfile
): number {
  const gradeRatio = Math.abs(elevationDeltaM) / Math.max(1, lengthM);
  let surfaceMult = 1.0;

  if (profile === 'rally_classic') {
    surfaceMult = surface === 'gravel' ? 0.78 : surface === 'soil' ? 0.84 : surface === 'wet_mud' ? 0.92 : 1.25;
  } else if (profile === 'gravel_hunter') {
    surfaceMult = surface === 'asphalt' ? 2.8 : surface === 'gravel' ? 0.7 : surface === 'soil' ? 0.76 : 0.88;
  } else if (profile === 'tarmac_mixed') {
    surfaceMult = surface === 'asphalt' ? 0.68 : surface === 'gravel' ? 1.05 : 1.35;
  }

  // Reward corner rhythm & climb/descent outside direct mode
  const funDiscount =
    profile === 'direct'
      ? 1.0
      : Math.max(0.55, 1.0 - cornerDensityPer100m * 0.12 - Math.min(0.22, gradeRatio * 1.4));

  return lengthM * surfaceMult * funDiscount;
}

/** Precomputed polyline cumulative lengths per edge. */
interface EdgeMeta {
  edge: GraphEdge;
  cumLen: number[];
  totalLen: number;
}

const EDGE_METAS: EdgeMeta[] = HOGSBACK_GRAPH_EDGES.map((edge) => {
  const cumLen = [0];
  for (let i = 1; i < edge.pts.length; i++) {
    const dx = edge.pts[i][0] - edge.pts[i - 1][0];
    const dz = edge.pts[i][1] - edge.pts[i - 1][1];
    cumLen.push(cumLen[i - 1] + Math.hypot(dx, dz));
  }
  return { edge, cumLen, totalLen: Math.max(0.1, cumLen[cumLen.length - 1]) };
});

const BASE_ADJ: { edgeId: number; to: number }[][] = Array.from(
  { length: HOGSBACK_GRAPH_NODES.length },
  () => []
);
for (const e of HOGSBACK_GRAPH_EDGES) {
  BASE_ADJ[e.a].push({ edgeId: e.id, to: e.b });
  BASE_ADJ[e.b].push({ edgeId: e.id, to: e.a });
}

function sampleEdgeAtT(meta: EdgeMeta, tRaw: number): { x: number; z: number; elevM: number } {
  const t = Math.max(0, Math.min(1, tRaw));
  const target = t * meta.totalLen;
  const { pts } = meta.edge;
  let segIdx = 0;
  while (segIdx < meta.cumLen.length - 2 && meta.cumLen[segIdx + 1] < target) {
    segIdx++;
  }
  const s0 = meta.cumLen[segIdx];
  const s1 = meta.cumLen[segIdx + 1];
  const u = s1 > s0 + 1e-6 ? (target - s0) / (s1 - s0) : 0;
  const x = pts[segIdx][0] + (pts[segIdx + 1][0] - pts[segIdx][0]) * u;
  const z = pts[segIdx][1] + (pts[segIdx + 1][1] - pts[segIdx][1]) * u;
  const ea = HOGSBACK_GRAPH_NODES[meta.edge.a].elevM;
  const eb = HOGSBACK_GRAPH_NODES[meta.edge.b].elevM;
  return { x, z, elevM: ea + (eb - ea) * t };
}

/**
 * Snaps an arbitrary world XZ click to the closest drivable segment (virtually splitting it at t).
 */
export function snapPinToGraph(
  wx: number,
  wz: number,
  edges: readonly GraphEdge[] = HOGSBACK_GRAPH_EDGES
): RouteAnchorPin {
  let bestDistSq = Infinity;
  let bestEdgeId = edges[0]?.id ?? 0;
  let bestT = 0;
  let bestX = wx;
  let bestZ = wz;

  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const meta = EDGE_METAS[e.id];
    const pts = e.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const ax = pts[i][0];
      const az = pts[i][1];
      const bx = pts[i + 1][0];
      const bz = pts[i + 1][1];
      const dx = bx - ax;
      const dz = bz - az;
      const lenSq = dx * dx + dz * dz;
      const u = lenSq > 1e-6 ? Math.max(0, Math.min(1, ((wx - ax) * dx + (wz - az) * dz) / lenSq)) : 0;
      const qx = ax + dx * u;
      const qz = az + dz * u;
      const dSq = (wx - qx) ** 2 + (wz - qz) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestEdgeId = e.id;
        bestX = qx;
        bestZ = qz;
        const distAlong = meta.cumLen[i] + u * (meta.cumLen[i + 1] - meta.cumLen[i]);
        bestT = distAlong / meta.totalLen;
      }
    }
  }

  const sampled = sampleEdgeAtT(EDGE_METAS[bestEdgeId], bestT);
  return {
    x: Math.round(bestX * 10) / 10,
    z: Math.round(bestZ * 10) / 10,
    edgeId: bestEdgeId,
    t: Math.max(0, Math.min(1, bestT)),
    elevM: Math.round(sampled.elevM * 10) / 10,
  };
}

function sliceEdgePoints(meta: EdgeMeta, t0: number, t1: number): { x: number; z: number; elevM: number }[] {
  const forward = t1 >= t0;
  const lo = Math.min(t0, t1);
  const hi = Math.max(t0, t1);
  const out: { x: number; z: number; elevM: number }[] = [];
  const startPt = sampleEdgeAtT(meta, lo);
  out.push(startPt);
  const ea = HOGSBACK_GRAPH_NODES[meta.edge.a].elevM;
  const eb = HOGSBACK_GRAPH_NODES[meta.edge.b].elevM;
  for (let i = 1; i < meta.edge.pts.length - 1; i++) {
    const ti = meta.cumLen[i] / meta.totalLen;
    if (ti > lo + 1e-4 && ti < hi - 1e-4) {
      out.push({
        x: meta.edge.pts[i][0],
        z: meta.edge.pts[i][1],
        elevM: ea + (eb - ea) * ti,
      });
    }
  }
  const endPt = sampleEdgeAtT(meta, hi);
  out.push(endPt);
  if (!forward) out.reverse();
  return out;
}

interface MinHeapItem {
  node: number;
  f: number;
  g: number;
  prevEdgeId: number;
}

function routePairAStar(
  startPin: RouteAnchorPin,
  endPin: RouteAnchorPin,
  profile: RouteProfile,
  visitedEdgesGlobal: Set<number>
): { points: RoutedPathPoint[]; usedEdges: number[]; loopPenalties: number } | null {
  // Same-edge shortcut when start and end sit on the same segment
  if (startPin.edgeId === endPin.edgeId) {
    const meta = EDGE_METAS[startPin.edgeId];
    const sliced = sliceEdgePoints(meta, startPin.t, endPin.t);
    const hasFord = meta.edge.fords.length > 0;
    return {
      points: sliced.map((p) => ({
        x: p.x,
        z: p.z,
        elevM: p.elevM,
        surface: meta.edge.surface,
        highway: meta.edge.highway,
        isFord: hasFord && meta.edge.fords.some(([fx, fz]) => Math.hypot(fx - p.x, fz - p.z) < 28),
        isBridge: meta.edge.isBridge,
        edgeId: meta.edge.id,
      })),
      usedEdges: [meta.edge.id],
      loopPenalties: 0,
    };
  }

  // Virtually split startPin and endPin edges onto temporary virtual nodes
  const nBase = HOGSBACK_GRAPH_NODES.length;
  const startNode = nBase;
  const endNode = nBase + 1;

  interface VirtEdge {
    id: number;
    origEdgeId: number;
    to: number;
    cost: number;
    t0: number;
    t1: number;
  }

  const extraAdj = new Map<number, VirtEdge[]>();
  const pushVirt = (from: number, item: VirtEdge) => {
    let arr = extraAdj.get(from);
    if (!arr) {
      arr = [];
      extraAdj.set(from, arr);
    }
    arr.push(item);
  };

  const sMeta = EDGE_METAS[startPin.edgeId];
  const eMeta = EDGE_METAS[endPin.edgeId];
  const sLenA = Math.max(0.5, sMeta.totalLen * startPin.t);
  const sLenB = Math.max(0.5, sMeta.totalLen * (1 - startPin.t));
  const sElevA = HOGSBACK_GRAPH_NODES[sMeta.edge.a].elevM;
  const sElevB = HOGSBACK_GRAPH_NODES[sMeta.edge.b].elevM;

  pushVirt(startNode, {
    id: -1,
    origEdgeId: sMeta.edge.id,
    to: sMeta.edge.a,
    cost: computeRallyEdgeCost(sLenA, sMeta.edge.surface, sElevA - startPin.elevM, sMeta.edge.cornerDensity, profile),
    t0: startPin.t,
    t1: 0,
  });
  pushVirt(startNode, {
    id: -2,
    origEdgeId: sMeta.edge.id,
    to: sMeta.edge.b,
    cost: computeRallyEdgeCost(sLenB, sMeta.edge.surface, sElevB - startPin.elevM, sMeta.edge.cornerDensity, profile),
    t0: startPin.t,
    t1: 1,
  });

  const eLenA = Math.max(0.5, eMeta.totalLen * endPin.t);
  const eLenB = Math.max(0.5, eMeta.totalLen * (1 - endPin.t));
  const eElevA = HOGSBACK_GRAPH_NODES[eMeta.edge.a].elevM;
  const eElevB = HOGSBACK_GRAPH_NODES[eMeta.edge.b].elevM;

  pushVirt(eMeta.edge.a, {
    id: -3,
    origEdgeId: eMeta.edge.id,
    to: endNode,
    cost: computeRallyEdgeCost(eLenA, eMeta.edge.surface, endPin.elevM - eElevA, eMeta.edge.cornerDensity, profile),
    t0: 0,
    t1: endPin.t,
  });
  pushVirt(eMeta.edge.b, {
    id: -4,
    origEdgeId: eMeta.edge.id,
    to: endNode,
    cost: computeRallyEdgeCost(eLenB, eMeta.edge.surface, endPin.elevM - eElevB, eMeta.edge.cornerDensity, profile),
    t0: 1,
    t1: endPin.t,
  });

  const getNodeXZ = (nid: number): [number, number] => {
    if (nid === startNode) return [startPin.x, startPin.z];
    if (nid === endNode) return [endPin.x, endPin.z];
    const n: GraphNode = HOGSBACK_GRAPH_NODES[nid];
    return [n.x, n.z];
  };

  // Admissible heuristic (lowest possible edge mult is 0.7 * 0.55 = 0.385)
  const hScale = profile === 'direct' ? 0.95 : 0.38;
  const heuristic = (nid: number) => {
    const [x, z] = getNodeXZ(nid);
    return Math.hypot(endPin.x - x, endPin.z - z) * hScale;
  };

  const gScore = new Float64Array(nBase + 2);
  gScore.fill(Infinity);
  gScore[startNode] = 0;

  const cameNode = new Int32Array(nBase + 2).fill(-1);
  const cameEdge = new Int32Array(nBase + 2).fill(-999);
  const cameT0 = new Float32Array(nBase + 2);
  const cameT1 = new Float32Array(nBase + 2);

  // Compact binary min-heap
  const heap: MinHeapItem[] = [{ node: startNode, f: heuristic(startNode), g: 0, prevEdgeId: -999 }];
  const pushHeap = (item: MinHeapItem) => {
    heap.push(item);
    let idx = heap.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (heap[parent].f <= heap[idx].f) break;
      const tmp = heap[parent];
      heap[parent] = heap[idx];
      heap[idx] = tmp;
      idx = parent;
    }
  };
  const popHeap = (): MinHeapItem | undefined => {
    if (heap.length === 0) return undefined;
    const top = heap[0];
    const last = heap.pop()!;
    if (heap.length > 0) {
      heap[0] = last;
      let idx = 0;
      const n = heap.length;
      while (true) {
        let best = idx;
        const l = idx * 2 + 1;
        const r = l + 1;
        if (l < n && heap[l].f < heap[best].f) best = l;
        if (r < n && heap[r].f < heap[best].f) best = r;
        if (best === idx) break;
        const tmp = heap[best];
        heap[best] = heap[idx];
        heap[idx] = tmp;
        idx = best;
      }
    }
    return top;
  };

  let loopPenalties = 0;
  let found = false;
  let guard = 0;
  while (heap.length > 0 && guard++ < 25000) {
    const cur = popHeap()!;
    if (cur.node === endNode) {
      found = true;
      break;
    }
    if (cur.g > gScore[cur.node] + 1e-6) continue;

    // 1. Virtual edges
    const vList = extraAdj.get(cur.node);
    if (vList) {
      for (const ve of vList) {
        const repeatPen = visitedEdgesGlobal.has(ve.origEdgeId) ? 280 : 0;
        const ng = cur.g + ve.cost + repeatPen;
        if (ng < gScore[ve.to]) {
          gScore[ve.to] = ng;
          cameNode[ve.to] = cur.node;
          cameEdge[ve.to] = ve.origEdgeId;
          cameT0[ve.to] = ve.t0;
          cameT1[ve.to] = ve.t1;
          pushHeap({ node: ve.to, f: ng + heuristic(ve.to), g: ng, prevEdgeId: ve.origEdgeId });
        }
      }
    }

    // 2. Real graph edges
    if (cur.node < nBase) {
      const adj = BASE_ADJ[cur.node];
      for (let i = 0; i < adj.length; i++) {
        const { edgeId, to } = adj[i];
        if (edgeId === startPin.edgeId || edgeId === endPin.edgeId) continue;
        const edge = HOGSBACK_GRAPH_EDGES[edgeId];
        const elevDelta = edge.a === cur.node ? edge.elevDelta : -edge.elevDelta;
        let cost = computeRallyEdgeCost(edge.len, edge.surface, elevDelta, edge.cornerDensity, profile);
        // Penalize immediate U-turn or revisiting previously used segment across waypoints
        if (edgeId === cur.prevEdgeId) cost += edge.len * 3.5 + 180;
        if (visitedEdgesGlobal.has(edgeId)) {
          cost += edge.len * 2.2 + 120;
          loopPenalties++;
        }
        const ng = cur.g + cost;
        if (ng < gScore[to]) {
          gScore[to] = ng;
          cameNode[to] = cur.node;
          cameEdge[to] = edgeId;
          cameT0[to] = edge.a === cur.node ? 0 : 1;
          cameT1[to] = edge.a === cur.node ? 1 : 0;
          pushHeap({ node: to, f: ng + heuristic(to), g: ng, prevEdgeId: edgeId });
        }
      }
    }
  }

  if (!found) return null;

  // Reconstruct segments
  const chain: { edgeId: number; t0: number; t1: number }[] = [];
  let cursor = endNode;
  while (cursor !== startNode && cursor !== -1) {
    chain.push({ edgeId: cameEdge[cursor], t0: cameT0[cursor], t1: cameT1[cursor] });
    cursor = cameNode[cursor];
  }
  chain.reverse();

  const points: RoutedPathPoint[] = [];
  const usedEdges: number[] = [];
  for (const seg of chain) {
    if (seg.edgeId < 0) continue;
    const meta = EDGE_METAS[seg.edgeId];
    usedEdges.push(seg.edgeId);
    const sliced = sliceEdgePoints(meta, seg.t0, seg.t1);
    const hasFord = !meta.edge.isBridge && (meta.edge.isFord || meta.edge.fords.length > 0);
    for (let i = 0; i < sliced.length; i++) {
      const p = sliced[i];
      if (points.length > 0) {
        const last = points[points.length - 1];
        if (Math.hypot(p.x - last.x, p.z - last.z) < 0.8) continue;
      }
      points.push({
        x: p.x,
        z: p.z,
        elevM: p.elevM,
        surface: meta.edge.surface,
        highway: meta.edge.highway,
        isFord:
          hasFord &&
          (meta.edge.fords.length > 0
            ? meta.edge.fords.some(([fx, fz]) => Math.hypot(fx - p.x, fz - p.z) < 28)
            : true),
        isBridge: meta.edge.isBridge,
        edgeId: meta.edge.id,
      });
    }
  }

  return { points, usedEdges, loopPenalties: loopPenalties > 0 ? 1 : 0 };
}

/**
 * Routes Start A -> optional waypoints -> Finish B using rally-weighted A*,
 * collecting raw stats and severed intersecting spur stubs for Stage Isolation.
 */
export function computeRallyRoute(
  startPin: RouteAnchorPin,
  endPin: RouteAnchorPin,
  waypoints: readonly RouteAnchorPin[],
  profile: RouteProfile
): RallyRouteResult | null {
  const anchors = [startPin, ...waypoints, endPin];
  const allPts: RoutedPathPoint[] = [];
  const usedEdgeSet = new Set<number>();
  const usedEdgeIds: number[] = [];
  let severedLoopCount = 0;

  for (let i = 0; i < anchors.length - 1; i++) {
    const leg = routePairAStar(anchors[i], anchors[i + 1], profile, usedEdgeSet);
    if (!leg || leg.points.length < 2) return null;
    severedLoopCount += leg.loopPenalties;
    for (const eid of leg.usedEdges) {
      if (!usedEdgeSet.has(eid)) {
        usedEdgeSet.add(eid);
        usedEdgeIds.push(eid);
      }
    }
    for (const pt of leg.points) {
      if (allPts.length > 0) {
        const prev = allPts[allPts.length - 1];
        if (Math.hypot(pt.x - prev.x, pt.z - prev.z) < 0.8) continue;
      }
      allPts.push(pt);
    }
  }

  if (allPts.length < 2) return null;

  // Compute raw stats & ford locations
  let rawLengthM = 0;
  let elevMinM = Infinity;
  let elevMaxM = -Infinity;
  let rawCornerCount = 0;
  const surfaceMeters: Record<GraphSurface, number> = {
    asphalt: 0,
    gravel: 0,
    soil: 0,
    wet_mud: 0,
  };
  const fordPoints: { x: number; z: number }[] = [];

  for (let i = 0; i < allPts.length; i++) {
    const p = allPts[i];
    if (p.elevM < elevMinM) elevMinM = p.elevM;
    if (p.elevM > elevMaxM) elevMaxM = p.elevM;
    if (p.isFord && !fordPoints.some((fp) => Math.hypot(fp.x - p.x, fp.z - p.z) < 35)) {
      fordPoints.push({ x: p.x, z: p.z });
    }
    if (i > 0) {
      const segLen = Math.hypot(p.x - allPts[i - 1].x, p.z - allPts[i - 1].z);
      rawLengthM += segLen;
      const surf: GraphSurface = p.isFord ? 'wet_mud' : p.surface;
      surfaceMeters[surf] += segLen;
    }
    if (i > 0 && i < allPts.length - 1) {
      const v1x = p.x - allPts[i - 1].x;
      const v1z = p.z - allPts[i - 1].z;
      const v2x = allPts[i + 1].x - p.x;
      const v2z = allPts[i + 1].z - p.z;
      const l1 = Math.hypot(v1x, v1z);
      const l2 = Math.hypot(v2x, v2z);
      if (l1 > 3 && l2 > 3) {
        const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1z * v2z) / (l1 * l2)));
        if (Math.acos(cosA) * (180 / Math.PI) >= 24) {
          rawCornerCount++;
        }
      }
    }
  }

  // Collect severed crossroad spurs touching used nodes (capped to <= 20m visual stubs)
  const routeNodeSet = new Set<number>();
  for (const eid of usedEdgeIds) {
    const e = HOGSBACK_GRAPH_EDGES[eid];
    routeNodeSet.add(e.a);
    routeNodeSet.add(e.b);
  }
  const severedSpurs: RoutedSpurStub[] = [];
  const seenSpurEdge = new Set<number>();
  for (const nid of routeNodeSet) {
    const node = HOGSBACK_GRAPH_NODES[nid];
    // Avoid blocking the immediate start/finish endpoints
    if (
      Math.hypot(node.x - allPts[0].x, node.z - allPts[0].z) < 18 ||
      Math.hypot(node.x - allPts[allPts.length - 1].x, node.z - allPts[allPts.length - 1].z) < 18
    ) {
      continue;
    }
    for (const adj of BASE_ADJ[nid]) {
      if (usedEdgeSet.has(adj.edgeId) || seenSpurEdge.has(adj.edgeId)) continue;
      seenSpurEdge.add(adj.edgeId);
      const e = HOGSBACK_GRAPH_EDGES[adj.edgeId];
      const outwardPts = e.a === nid ? e.pts : [...e.pts].reverse();
      if (outwardPts.length < 2) continue;
      const dx = outwardPts[1][0] - outwardPts[0][0];
      const dz = outwardPts[1][1] - outwardPts[0][1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-3) continue;
      severedSpurs.push({
        jx: node.x,
        jz: node.z,
        dirX: dx / len,
        dirZ: dz / len,
        surface: e.surface,
        lengthM: Math.min(20, e.len),
        name: e.name,
      });
    }
  }

  // Rough drive-time estimate (avg speed tuned by surface + corner density)
  const avgSpeedMs =
    (surfaceMeters.asphalt * 28 +
      surfaceMeters.gravel * 21 +
      surfaceMeters.soil * 16 +
      surfaceMeters.wet_mud * 12) /
    Math.max(1, rawLengthM);
  const estimatedDriveSec = rawLengthM / Math.max(10, avgSpeedMs * 0.88);

  const crossedWaterwayNames: string[] = [];
  let hasBridges = false;
  for (const eid of usedEdgeIds) {
    const e = HOGSBACK_GRAPH_EDGES[eid];
    if (e.isBridge) hasBridges = true;
    for (const wn of e.fordNames) {
      if (wn && !crossedWaterwayNames.includes(wn)) crossedWaterwayNames.push(wn);
    }
  }
  const startEdge = usedEdgeIds.length > 0 ? HOGSBACK_GRAPH_EDGES[usedEdgeIds[0]] : undefined;
  const endEdge = usedEdgeIds.length > 0 ? HOGSBACK_GRAPH_EDGES[usedEdgeIds[usedEdgeIds.length - 1]] : undefined;
  const autoStageName = autoNameBuiltStage({
    startEdgeName: startEdge?.name,
    startEdgeRef: startEdge?.ref,
    endEdgeName: endEdge?.name,
    endEdgeRef: endEdge?.ref,
    crossedWaterwayNames,
    pts: allPts,
    hasBridges,
  });

  return {
    points: allPts,
    rawLengthM: Math.round(rawLengthM),
    rawCornerCount,
    elevMinM: Math.round(elevMinM),
    elevMaxM: Math.round(elevMaxM),
    surfaceMeters,
    usedEdgeIds,
    severedSpurs,
    severedLoopCount,
    fordPoints,
    crossedWaterwayNames,
    hasBridges,
    autoStageName,
    estimatedDriveSec,
  };
}

/**
 * Deterministic-seed random interesting cut picking two separated nodes with fun elevation & bends.
 */
export function pickRandomInterestingPins(seed = Date.now()): {
  start: RouteAnchorPin;
  end: RouteAnchorPin;
} {
  let a = seed >>> 0;
  const rand = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const unpavedEdges = HOGSBACK_GRAPH_EDGES.filter(
    (e) => e.surface === 'gravel' || e.surface === 'soil'
  );
  const pool = unpavedEdges.length > 20 ? unpavedEdges : HOGSBACK_GRAPH_EDGES;

  let bestStart = snapPinToGraph(pool[0].pts[0][0], pool[0].pts[0][1]);
  let bestEnd = snapPinToGraph(pool[pool.length - 1].pts[0][0], pool[pool.length - 1].pts[0][1]);
  let bestScore = -1;

  for (let i = 0; i < 18; i++) {
    const e1 = pool[Math.floor(rand() * pool.length)];
    const e2 = pool[Math.floor(rand() * pool.length)];
    const p1 = e1.pts[0];
    const p2 = e2.pts[e2.pts.length - 1];
    const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    if (dist < 1400 || dist > 5600) continue;
    const elevDiff = Math.abs(
      HOGSBACK_GRAPH_NODES[e1.a].elevM - HOGSBACK_GRAPH_NODES[e2.b].elevM
    );
    const score = dist * 0.4 + elevDiff * 8 + (e1.cornerDensity + e2.cornerDensity) * 400;
    if (score > bestScore) {
      bestScore = score;
      bestStart = snapPinToGraph(p1[0], p1[1]);
      bestEnd = snapPinToGraph(p2[0], p2[1]);
    }
  }

  return { start: bestStart, end: bestEnd };
}
