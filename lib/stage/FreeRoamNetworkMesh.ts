import * as THREE from 'three';
import {
  HogsbackFreeRoamNetwork,
  HydrologyLine,
  OsmRallySurface,
  RoadSegment,
  SURFACE_BLEND_DISTANCE_M,
  SURFACE_PHYSICS,
} from '../geo/hogsbackGpkgLoader';

import {
  filletAndResampleRoad,
  NetworkFilletStats,
  weldNodeEndpoints,
} from './roadFillet';

export interface FreeRoamRoadTextures {
  roadClay: THREE.Texture;
  roadRoughness: THREE.Texture;
  roadBump: THREE.Texture;
}

interface SpanRecord {
  seg: RoadSegment;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  dx: number;
  dz: number;
  lenSq: number;
  len: number;
  startDist: number;
  endDist: number;
  totalLen: number;
  halfW: number;
}

export interface NetworkSurfaceQuery {
  segment: RoadSegment | null;
  distanceToCenterM: number;
  groundY: number;
  tangentX: number;
  tangentZ: number;
  rightX: number;
  rightZ: number;
  halfWidth: number;
  surface: OsmRallySurface;
  secondarySurface: OsmRallySurface | null;
  blendFactor: number; // 0 = pure surface, up to 0.5 at exact join with neighboring surface
  lateralGrip: number;
  rollingDrag: number;
  visualRoughness: number;
  onRoad: boolean;
  roadLabel: string;
  waterSprayFactor?: number;
}

export function createNetworkSurfaceQuery(): NetworkSurfaceQuery {
  return {
    segment: null,
    distanceToCenterM: Infinity,
    groundY: 1.8,
    tangentX: 0,
    tangentZ: -1,
    rightX: 1,
    rightZ: 0,
    halfWidth: 3.4,
    surface: 'soil',
    secondarySurface: null,
    blendFactor: 0,
    lateralGrip: SURFACE_PHYSICS.soil.lateralGrip,
    rollingDrag: SURFACE_PHYSICS.soil.rollingDrag,
    visualRoughness: SURFACE_PHYSICS.soil.visualRoughness,
    onRoad: false,
    roadLabel: 'Amathole Off-Road',
  };
}

function makeSurfaceTexture(surface: OsmRallySurface): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const baseHex =
    surface === 'asphalt'
      ? '#3a3e42'
      : surface === 'gravel'
        ? '#7b7266'
        : surface === 'wet_mud'
          ? '#433326'
          : '#8c5d3c';
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, size, size);

  // Subtle deterministic speckle + wheel tracks for readability
  let seed = surface === 'asphalt' ? 11 : surface === 'gravel' ? 29 : surface === 'wet_mud' ? 47 : 73;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  if (surface === 'asphalt') {
    // Aggregate grain
    for (let i = 0; i < 2200; i++) {
      const v = 45 + Math.floor(rand() * 44);
      ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
      ctx.fillRect(rand() * size, rand() * size, 2, 2);
    }
    // Subtle road edge lines & dashed yellow SA highway center marking
    ctx.fillStyle = 'rgba(235, 232, 224, 0.42)';
    ctx.fillRect(10, 0, 5, size);
    ctx.fillRect(size - 15, 0, 5, size);
    ctx.fillStyle = 'rgba(224, 174, 58, 0.62)';
    ctx.fillRect(size * 0.5 - 3, 24, 6, 86);
    ctx.fillRect(size * 0.5 - 3, 154, 6, 86);
  } else {
    // Wheel track compaction bands
    const rutColor =
      surface === 'wet_mud'
        ? 'rgba(30, 22, 16, 0.36)'
        : surface === 'gravel'
          ? 'rgba(72, 65, 56, 0.25)'
          : 'rgba(92, 56, 34, 0.26)';
    ctx.fillStyle = rutColor;
    ctx.fillRect(size * 0.24, 0, size * 0.14, size);
    ctx.fillRect(size * 0.62, 0, size * 0.14, size);

    const count = surface === 'gravel' ? 2800 : 1600;
    for (let i = 0; i < count; i++) {
      const dark = rand() > 0.5;
      ctx.fillStyle =
        surface === 'gravel'
          ? dark
            ? 'rgba(58, 52, 46, 0.45)'
            : 'rgba(176, 168, 154, 0.42)'
          : surface === 'wet_mud'
            ? dark
              ? 'rgba(28, 20, 14, 0.45)'
              : 'rgba(110, 88, 66, 0.26)'
            : dark
              ? 'rgba(84, 48, 28, 0.36)'
              : 'rgba(182, 128, 86, 0.28)';
      const r = surface === 'gravel' ? 2 + rand() * 2.5 : 2 + rand() * 3.5;
      ctx.fillRect(rand() * size, rand() * size, r, r);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function makeSurfaceDetailMaps(
  surface: OsmRallySurface
): { roughnessMap: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } | null {
  if (typeof document === 'undefined') return null;
  const size = 256;
  const rCanvas = document.createElement('canvas');
  rCanvas.width = size;
  rCanvas.height = size;
  const rCtx = rCanvas.getContext('2d');
  const bCanvas = document.createElement('canvas');
  bCanvas.width = size;
  bCanvas.height = size;
  const bCtx = bCanvas.getContext('2d');
  if (!rCtx || !bCtx) return null;

  const baseRough = surface === 'wet_mud' ? 105 : surface === 'asphalt' ? 158 : 228;
  rCtx.fillStyle = `rgb(${baseRough},${baseRough},${baseRough})`;
  rCtx.fillRect(0, 0, size, size);
  bCtx.fillStyle = 'rgb(128,128,128)';
  bCtx.fillRect(0, 0, size, size);

  // Dual wheel-track ruts (darker bump, smoother compacted track)
  rCtx.fillStyle = surface === 'wet_mud' ? 'rgb(58,58,58)' : 'rgb(142,142,142)';
  rCtx.fillRect(size * 0.24, 0, size * 0.14, size);
  rCtx.fillRect(size * 0.62, 0, size * 0.14, size);
  bCtx.fillStyle = 'rgb(96,96,96)';
  bCtx.fillRect(size * 0.24, 0, size * 0.14, size);
  bCtx.fillRect(size * 0.62, 0, size * 0.14, size);

  let seed = surface === 'asphalt' ? 101 : surface === 'gravel' ? 202 : 303;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const specks = surface === 'gravel' ? 2600 : 1500;
  for (let i = 0; i < specks; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = surface === 'gravel' ? 2 + rand() * 3 : 2 + rand() * 2;
    const v = 90 + Math.floor(rand() * 140);
    bCtx.fillStyle = `rgb(${v},${v},${v})`;
    bCtx.fillRect(x, y, s, s);
    const rv = Math.max(40, Math.min(250, baseRough - 35 + Math.floor(rand() * 70)));
    rCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    rCtx.fillRect(x, y, s, s);
  }

  const roughnessMap = new THREE.CanvasTexture(rCanvas);
  roughnessMap.wrapS = THREE.RepeatWrapping;
  roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.needsUpdate = true;

  const bumpMap = new THREE.CanvasTexture(bCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.needsUpdate = true;

  return { roughnessMap, bumpMap };
}

function buildHydrologyGeometry(lines: readonly HydrologyLine[]): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let vOffset = 0;

  for (const line of lines) {
    const pts = line.points;
    if (pts.length < 2) continue;
    const halfW = line.widthM * 0.5;
    let dist = 0;
    const base = vOffset;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i > 0) dist += Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]);
      const prev = pts[Math.max(0, i - 1)];
      const next = pts[Math.min(pts.length - 1, i + 1)];
      const dx = next[0] - prev[0];
      const dz = next[2] - prev[2];
      const len = Math.hypot(dx, dz) || 1;
      const rx = -dz / len;
      const rz = dx / len;
      const y = p[1] + 0.04;
      positions.push(p[0] - rx * halfW, y, p[2] - rz * halfW, p[0] + rx * halfW, y, p[2] + rz * halfW);
      uvs.push(0, dist / 14, 1, dist / 14);
      vOffset += 2;
    }
    for (let i = 0; i < pts.length - 1; i++) {
      const a = base + i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const SURFACE_LAYER: Record<
  OsmRallySurface,
  { priority: number; yOffset: number; polygonFactor: number; renderOrder: number }
> = {
  soil: { priority: 1, yOffset: 0.045, polygonFactor: -2, renderOrder: 1 },
  gravel: { priority: 2, yOffset: 0.072, polygonFactor: -3, renderOrder: 2 },
  wet_mud: { priority: 3, yOffset: 0.098, polygonFactor: -4, renderOrder: 3 },
  asphalt: { priority: 4, yOffset: 0.125, polygonFactor: -5, renderOrder: 4 },
};

function buildSurfaceGeometry(
  segments: RoadSegment[],
  ptsById: Map<string, Array<[number, number, number]>>,
  surface: OsmRallySurface
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const skirtDepth = 0.75;
  const shoulderFlare = 0.24;
  const deckLift = SURFACE_LAYER[surface].yOffset;

  const deckTint =
    surface === 'asphalt'
      ? new THREE.Color(0xf4f4f6)
      : surface === 'gravel'
        ? new THREE.Color(0xd2cbc0)
        : surface === 'wet_mud'
          ? new THREE.Color(0x6d5a47)
          : new THREE.Color(0xe5d3be);
  const vergeTint = new THREE.Color(0x526e24);
  const edgeTint = new THREE.Color().copy(deckTint).lerp(vergeTint, 0.12);

  let vOffset = 0;

  for (let sIdx = 0; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const pts = ptsById.get(seg.id) ?? seg.points;
    if (pts.length < 2) continue;
    const halfW = seg.width * 0.5;
    const skirtHalfW = halfW + shoulderFlare;
    let runningDist = 0;

    // Build 4 vertices per station: [leftSkirt(flared verge), leftEdge, rightEdge, rightSkirt(flared verge)]
    const baseVertex = vOffset;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i > 0) {
        const prev = pts[i - 1];
        runningDist += Math.hypot(p[0] - prev[0], p[2] - prev[2]);
      }

      const prevP = pts[Math.max(0, i - 1)];
      const nextP = pts[Math.min(pts.length - 1, i + 1)];
      let tx = nextP[0] - prevP[0];
      let tz = nextP[2] - prevP[2];
      const tLen = Math.hypot(tx, tz) || 1;
      tx /= tLen;
      tz /= tLen;
      const rx = -tz;
      const rz = tx;

      const lsx = p[0] - rx * skirtHalfW;
      const lsz = p[2] - rz * skirtHalfW;
      const lx = p[0] - rx * halfW;
      const lz = p[2] - rz * halfW;
      const rxp = p[0] + rx * halfW;
      const rzp = p[2] + rz * halfW;
      const rsx = p[0] + rx * skirtHalfW;
      const rsz = p[2] + rz * skirtHalfW;
      const yTop = p[1] + deckLift;
      const ySkirt = yTop - skirtDepth;
      const vCoord = runningDist / 10.0;

      // Left skirt bottom, Left edge top, Right edge top, Right skirt bottom
      positions.push(lsx, ySkirt, lsz, lx, yTop, lz, rxp, yTop, rzp, rsx, ySkirt, rsz);
      normals.push(-rx * 0.55, 0.83, -rz * 0.55, 0, 1, 0, 0, 1, 0, rx * 0.55, 0.83, rz * 0.55);
      colors.push(
        vergeTint.r, vergeTint.g, vergeTint.b,
        edgeTint.r, edgeTint.g, edgeTint.b,
        edgeTint.r, edgeTint.g, edgeTint.b,
        vergeTint.r, vergeTint.g, vergeTint.b
      );
      uvs.push(0, vCoord, 0.08, vCoord, 0.92, vCoord, 1, vCoord);
      vOffset += 4;
    }

    for (let i = 0; i < pts.length - 1; i++) {
      const a = baseVertex + i * 4;
      const b = a + 4;
      // Left flared shoulder skirt quad
      indices.push(a + 0, a + 1, b + 0, a + 1, b + 1, b + 0);
      // Road top deck quad (upward-facing +Y winding)
      indices.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
      // Right flared shoulder skirt quad
      indices.push(a + 2, a + 3, b + 2, a + 3, b + 3, b + 2);
    }
  }

  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  // Recompute smooth vertex normals across indexed ribbon, then softly bias top deck + weld
  // intersection end stations strictly vertical (+Y) so 6–8m surface blends never crease.
  geo.computeVertexNormals();
  const nAttr = geo.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < nAttr.count; i += 4) {
    // Inner left & right road-deck edge vertices smoothly oriented upward to eliminate ribbon kinks
    for (const edgeOffset of [1, 2]) {
      const idx = i + edgeOffset;
      const nx = nAttr.getX(idx) * 0.25;
      const ny = Math.max(0.75, nAttr.getY(idx)) + 0.75;
      const nz = nAttr.getZ(idx) * 0.25;
      const invL = 1 / Math.hypot(nx, ny, nz);
      nAttr.setXYZ(idx, nx * invL, ny * invL, nz * invL);
    }
  }
  nAttr.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

/** Builds flat circular junction aprons so meeting roads never leave sharp angular wedge gaps. */
function buildJunctionDiscGeometry(
  network: HogsbackFreeRoamNetwork,
  nodeNeighbors: Map<string, RoadSegment[]>
): THREE.BufferGeometry | null {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const sides = 10;
  let vOff = 0;

  for (const node of network.nodes) {
    const nbs = nodeNeighbors.get(node.id);
    if (!nbs || nbs.length < 2) continue;
    let maxHalfW = 3.2;
    for (const seg of nbs) {
      if (seg.width * 0.5 > maxHalfW) maxHalfW = seg.width * 0.5;
    }
    const r = maxHalfW + 0.35;
    const y = node.y + 0.025;
    const centerIdx = vOff;
    positions.push(node.x, y, node.z);
    normals.push(0, 1, 0);
    uvs.push(0.5, 0.5);
    vOff += 1;

    for (let k = 0; k < sides; k++) {
      const ang = (k / sides) * Math.PI * 2;
      positions.push(node.x + Math.cos(ang) * r, y, node.z + Math.sin(ang) * r);
      normals.push(0, 1, 0);
      uvs.push(0.5 + Math.cos(ang) * 0.5, 0.5 + Math.sin(ang) * 0.5);
      vOff += 1;
    }
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides;
      indices.push(centerIdx, centerIdx + 1 + next, centerIdx + 1 + k);
    }
  }
  if (positions.length === 0) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Multi-surface free-roam road network renderer + zero-allocation spatial query engine.
 * Batches all 224+ segments into 4 surface-matched draw calls (asphalt, soil, gravel, wet_mud)
 * with polygonOffset, -0.75m flared shoulder skirts, junction discs, and 8m junction blending.
 */
export class FreeRoamNetworkMesh {
  readonly group = new THREE.Group();
  readonly network: HogsbackFreeRoamNetwork;
  readonly densePointsBySegId = new Map<string, Array<[number, number, number]>>();
  private readonly filletStats: NetworkFilletStats;
  private readonly cellSize = 48;
  private readonly grid = new Map<string, SpanRecord[]>();
  private readonly nodeNeighbors = new Map<string, RoadSegment[]>();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly surfaceMeshes = new Map<OsmRallySurface, THREE.Mesh>();
  private junctionMesh: THREE.Mesh | null = null;
  private hydrologyMesh: THREE.Mesh | null = null;
  private waterTimeUniform = { value: 0 };
  private readonly hydroSpans: Array<[number, number, number, number, number]> = [];

  constructor(
    network: HogsbackFreeRoamNetwork,
    maxAnisotropy = 4,
    hydrology: readonly HydrologyLine[] = [],
    roadTextures?: FreeRoamRoadTextures
  ) {
    this.network = network;
    this.group.name = 'HogsbackFreeRoamNetwork';

    let beforeMaxDeg = 0;
    let afterMaxDeg = 0;
    let beforeSharpTotal = 0;
    let afterSharpTotal = 0;
    let filletedTotal = 0;
    let sharpestSegId = '';
    let sharpestXZ: [number, number] = [0, 0];
    let totalVertices = 0;

    for (const seg of network.segments) {
      const res = filletAndResampleRoad(seg.points);
      this.densePointsBySegId.set(seg.id, res.points);
      totalVertices += res.points.length;
      beforeSharpTotal += res.before.sharpCount;
      afterSharpTotal += res.after.sharpCount;
      filletedTotal += res.filletedCount;
      if (res.before.maxDeg > beforeMaxDeg) {
        beforeMaxDeg = res.before.maxDeg;
        sharpestSegId = seg.id;
        const si = res.before.sharpestIndex;
        if (si >= 0 && si < seg.points.length) {
          sharpestXZ = [seg.points[si][0], seg.points[si][2]];
        }
      }
      if (res.after.maxDeg > afterMaxDeg) {
        afterMaxDeg = res.after.maxDeg;
      }
    }
    weldNodeEndpoints(network, this.densePointsBySegId);

    this.filletStats = {
      segmentCount: network.segments.length,
      beforeMaxDeflectionDeg: Number(beforeMaxDeg.toFixed(1)),
      afterMaxDeflectionDeg: Number(afterMaxDeg.toFixed(1)),
      beforeSharpCornerCount: beforeSharpTotal,
      afterSharpCornerCount: afterSharpTotal,
      filletedCornerCount: filletedTotal,
      sharpestSegmentId: sharpestSegId,
      sharpestCornerWorldXZ: sharpestXZ,
      totalVertices,
    };
    if (network.segments.length > 0 && filletedTotal > 0) {
      console.info('[RoadFillet]', this.filletStats);
    }

    for (const line of hydrology) {
      const halfW = line.widthM * 0.5 + 3.0;
      for (let i = 0; i < line.points.length - 1; i++) {
        const a = line.points[i];
        const b = line.points[i + 1];
        this.hydroSpans.push([a[0], a[2], b[0], b[2], halfW]);
      }
    }

    // Index neighboring segments per node for 8m junction surface blending
    for (const seg of network.segments) {
      let a = this.nodeNeighbors.get(seg.fromNode);
      if (!a) { a = []; this.nodeNeighbors.set(seg.fromNode, a); }
      a.push(seg);
      let b = this.nodeNeighbors.get(seg.toNode);
      if (!b) { b = []; this.nodeNeighbors.set(seg.toNode, b); }
      b.push(seg);
    }

    // Populate spatial hash grid over every densified span so physics matches rendered ribbon 1:1
    for (const seg of network.segments) {
      const pts = this.densePointsBySegId.get(seg.id) ?? seg.points;
      let totalLen = 0;
      const cumDist: number[] = [0];
      for (let i = 0; i < pts.length - 1; i++) {
        totalLen += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
        cumDist.push(totalLen);
      }

      const halfW = seg.width * 0.5;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const dx = b[0] - a[0];
        const dz = b[2] - a[2];
        const lenSq = dx * dx + dz * dz;
        if (lenSq < 1e-4) continue;
        const span: SpanRecord = {
          seg,
          ax: a[0],
          ay: a[1],
          az: a[2],
          bx: b[0],
          by: b[1],
          bz: b[2],
          dx,
          dz,
          lenSq,
          len: Math.sqrt(lenSq),
          startDist: cumDist[i],
          endDist: cumDist[i + 1],
          totalLen,
          halfW,
        };
        const pad = halfW + 10;
        const minX = Math.floor((Math.min(a[0], b[0]) - pad) / this.cellSize);
        const maxX = Math.floor((Math.max(a[0], b[0]) + pad) / this.cellSize);
        const minZ = Math.floor((Math.min(a[2], b[2]) - pad) / this.cellSize);
        const maxZ = Math.floor((Math.max(a[2], b[2]) + pad) / this.cellSize);
        for (let cx = minX; cx <= maxX; cx++) {
          for (let cz = minZ; cz <= maxZ; cz++) {
            const key = `${cx},${cz}`;
            let bucket = this.grid.get(key);
            if (!bucket) { bucket = []; this.grid.set(key, bucket); }
            bucket.push(span);
          }
        }
      }
    }

    // Deduplicate identical (fromNode, toNode) road edges so parallel duplicates never overlap/z-fight
    const bestByEdge = new Map<string, RoadSegment>();
    for (const seg of network.segments) {
      const key = seg.fromNode < seg.toNode ? `${seg.fromNode}|${seg.toNode}` : `${seg.toNode}|${seg.fromNode}`;
      const existing = bestByEdge.get(key);
      if (!existing) {
        bestByEdge.set(key, seg);
      } else {
        const curP = SURFACE_LAYER[seg.surface].priority;
        const oldP = SURFACE_LAYER[existing.surface].priority;
        if (curP > oldP || (curP === oldP && seg.width > existing.width)) {
          bestByEdge.set(key, seg);
        }
      }
    }

    // Group deduplicated segments by OsmRallySurface and emit 1 batched ribbon mesh per surface
    const grouped: Record<OsmRallySurface, RoadSegment[]> = {
      asphalt: [],
      soil: [],
      gravel: [],
      wet_mud: [],
    };
    bestByEdge.forEach((seg) => {
      grouped[seg.surface].push(seg);
    });

    const surfaces: OsmRallySurface[] = ['soil', 'gravel', 'wet_mud', 'asphalt'];
    for (const surf of surfaces) {
      const segs = grouped[surf];
      const geo = buildSurfaceGeometry(segs, this.densePointsBySegId, surf);
      if (!geo) continue;
      const profile = SURFACE_PHYSICS[surf];
      const layer = SURFACE_LAYER[surf];
      const useClassicRoadMaps = Boolean(roadTextures) && surf !== 'asphalt';
      const map = useClassicRoadMaps ? roadTextures!.roadClay : makeSurfaceTexture(surf);
      const detail = useClassicRoadMaps
        ? { roughnessMap: roadTextures!.roadRoughness, bumpMap: roadTextures!.roadBump }
        : makeSurfaceDetailMaps(surf);
      if (map && !useClassicRoadMaps) {
        map.anisotropy = maxAnisotropy;
        this.disposables.push(map);
      }
      if (detail && !useClassicRoadMaps) {
        detail.roughnessMap.anisotropy = maxAnisotropy;
        detail.bumpMap.anisotropy = maxAnisotropy;
        this.disposables.push(detail.roughnessMap, detail.bumpMap);
      }
      const mat = new THREE.MeshStandardMaterial({
        color: map ? 0xffffff : profile.albedoHex,
        vertexColors: true,
        map: map ?? undefined,
        roughnessMap: detail?.roughnessMap,
        bumpMap: detail?.bumpMap,
        bumpScale: surf === 'asphalt' ? 0.04 : surf === 'gravel' ? 0.12 : 0.09,
        roughness: detail ? 0.96 : profile.visualRoughness,
        metalness: surf === 'asphalt' ? 0.06 : surf === 'wet_mud' ? 0.06 : 0.0,
        flatShading: false,
        polygonOffset: true,
        polygonOffsetFactor: layer.polygonFactor,
        polygonOffsetUnits: layer.polygonFactor,
        side: THREE.DoubleSide,
      });
      this.disposables.push(geo, mat);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `free-roam-surface-${surf}`;
      mesh.receiveShadow = true;
      mesh.renderOrder = layer.renderOrder;
      this.surfaceMeshes.set(surf, mesh);
      this.group.add(mesh);
    }

    // Batched circular junction caps at degree >= 2 intersections strictly beneath road decks
    const juncGeo = buildJunctionDiscGeometry(network, this.nodeNeighbors);
    if (juncGeo) {
      const juncMat = new THREE.MeshStandardMaterial({
        color: 0x6f6659,
        map: roadTextures?.roadClay,
        roughness: 0.94,
        metalness: 0.0,
        flatShading: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        side: THREE.DoubleSide,
      });
      this.disposables.push(juncGeo, juncMat);
      this.junctionMesh = new THREE.Mesh(juncGeo, juncMat);
      this.junctionMesh.name = 'free-roam-junction-aprons';
      this.junctionMesh.receiveShadow = true;
      this.junctionMesh.renderOrder = 0;
      this.group.add(this.junctionMesh);
    }

    // Animated domain-warped fBm hydrology ribbons (rivers & mountain streams)
    const hydroGeo = buildHydrologyGeometry(hydrology);
    if (hydroGeo) {
      const hydroMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
        uniforms: {
          uTime: this.waterTimeUniform,
          uShallow: { value: new THREE.Color(0x3f8892) },
          uDeep: { value: new THREE.Color(0x1b4657) },
          uFoam: { value: new THREE.Color(0xdcebf0) },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vWorldPos;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform vec3 uShallow;
          uniform vec3 uDeep;
          uniform vec3 uFoam;
          varying vec2 vUv;
          varying vec3 vWorldPos;
          float hash21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float vnoise(vec2 p) {
            vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
                       mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          float fbm(vec2 p) {
            float v = 0.0; float a = 0.5;
            for (int i = 0; i < 3; i++) { v += a * vnoise(p); p *= 2.07; a *= 0.5; }
            return v;
          }
          void main() {
            vec2 flow = vec2(vUv.x * 3.5, vUv.y * 2.2 - uTime * 0.65);
            vec2 warp = vec2(fbm(flow + uTime * 0.18), fbm(flow * 1.3 - uTime * 0.15));
            float ripple = fbm(flow + warp * 0.75);
            float edge = abs(vUv.x - 0.5) * 2.0;
            float foam = smoothstep(0.68, 0.96, edge + (ripple - 0.45) * 0.35);
            vec3 col = mix(uDeep, uShallow, ripple * 0.8 + edge * 0.25);
            col = mix(col, uFoam, foam * 0.72);
            gl_FragColor = vec4(col, 0.86);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        `,
      });
      this.disposables.push(hydroGeo, hydroMat);
      this.hydrologyMesh = new THREE.Mesh(hydroGeo, hydroMat);
      this.hydrologyMesh.name = 'osm-hydrology-ribbons';
      this.hydrologyMesh.renderOrder = 2;
      this.group.add(this.hydrologyMesh);
    }
  }

  getSurfaceMesh(surface: OsmRallySurface): THREE.Mesh | undefined {
    return this.surfaceMeshes.get(surface);
  }

  getHydrologyMesh(): THREE.Mesh | null {
    return this.hydrologyMesh;
  }

  getFilletStats(): NetworkFilletStats {
    return this.filletStats;
  }

  /** Toggles wireframe rendering across road ribbons and junction caps for bend/joint inspection. */
  setWireframe(enabled: boolean): void {
    this.surfaceMeshes.forEach((mesh) => {
      const mat = mesh.material as THREE.MeshStandardMaterial;
      mat.wireframe = enabled;
      mat.needsUpdate = true;
    });
    if (this.junctionMesh) {
      const mat = this.junctionMesh.material as THREE.MeshStandardMaterial;
      mat.wireframe = enabled;
      mat.needsUpdate = true;
    }
  }

  /** Counts rendered road-ribbon vertices within `radiusM` of (x, z) for stage load diagnostics. */
  getRoadVertexCountNear(x: number, z: number, radiusM = 120): number {
    const rSq = radiusM * radiusM;
    let count = 0;
    this.surfaceMeshes.forEach((mesh) => {
      const pos = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
      if (!pos) return;
      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - x;
        const dz = pos.getZ(i) - z;
        if (dx * dx + dz * dz <= rSq) count++;
      }
    });
    return count;
  }

  updateWater(timeSec: number): void {
    this.waterTimeUniform.value = timeSec;
  }

  /**
   * Zero-allocation continuous road query across all connected graph segments.
   * Blends grip, rollingDrag, and visualRoughness over SURFACE_BLEND_DISTANCE_M (8m)
   * at segment joins where neighboring surfaces differ.
   */
  querySurfaceAt(x: number, z: number, out: NetworkSurfaceQuery): NetworkSurfaceQuery {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);

    let bestSpan: SpanRecord | null = null;
    let bestDistSq = Infinity;
    let bestU = 0;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.grid.get(`${cx + ox},${cz + oz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const sp = bucket[i];
          const u = Math.max(0, Math.min(1, ((x - sp.ax) * sp.dx + (z - sp.az) * sp.dz) / sp.lenSq));
          const px = sp.ax + sp.dx * u;
          const pz = sp.az + sp.dz * u;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSpan = sp;
            bestU = u;
          }
        }
      }
    }

    if (!bestSpan) {
      out.segment = null;
      out.distanceToCenterM = Infinity;
      out.onRoad = false;
      out.surface = 'soil';
      out.secondarySurface = null;
      out.blendFactor = 0;
      out.lateralGrip = SURFACE_PHYSICS.soil.lateralGrip * 0.85;
      out.rollingDrag = SURFACE_PHYSICS.soil.rollingDrag * 1.6;
      out.visualRoughness = SURFACE_PHYSICS.soil.visualRoughness;
      out.roadLabel = 'Amathole Forest';
      return out;
    }

    const seg = bestSpan.seg;
    const dist = Math.sqrt(bestDistSq);
    const tx = bestSpan.dx / bestSpan.len;
    const tz = bestSpan.dz / bestSpan.len;
    const distAlong = bestSpan.startDist + bestU * bestSpan.len;
    const groundY = bestSpan.ay + (bestSpan.by - bestSpan.ay) * bestU + 0.06;

    const baseProfile = SURFACE_PHYSICS[seg.surface];
    let secondary: OsmRallySurface | null = null;
    let blend = 0;

    // Smooth 8m surface transition near either node if a connected edge has a different surface
    if (distAlong < SURFACE_BLEND_DISTANCE_M) {
      const nbs = this.nodeNeighbors.get(seg.fromNode);
      if (nbs) {
        for (let i = 0; i < nbs.length; i++) {
          if (nbs[i].id !== seg.id && nbs[i].surface !== seg.surface) {
            secondary = nbs[i].surface;
            blend = 0.5 * (1 - smoothstep(0, SURFACE_BLEND_DISTANCE_M, distAlong));
            break;
          }
        }
      }
    } else if (bestSpan.totalLen - distAlong < SURFACE_BLEND_DISTANCE_M) {
      const nbs = this.nodeNeighbors.get(seg.toNode);
      if (nbs) {
        for (let i = 0; i < nbs.length; i++) {
          if (nbs[i].id !== seg.id && nbs[i].surface !== seg.surface) {
            secondary = nbs[i].surface;
            blend = 0.5 * (1 - smoothstep(0, SURFACE_BLEND_DISTANCE_M, bestSpan.totalLen - distAlong));
            break;
          }
        }
      }
    }

    const secProfile = secondary ? SURFACE_PHYSICS[secondary] : baseProfile;
    out.segment = seg;
    out.distanceToCenterM = dist;
    out.groundY = groundY;
    out.tangentX = tx;
    out.tangentZ = tz;
    out.rightX = -tz;
    out.rightZ = tx;
    out.halfWidth = bestSpan.halfW;
    out.surface = seg.surface;
    out.secondarySurface = secondary;
    out.blendFactor = blend;
    out.lateralGrip = baseProfile.lateralGrip + (secProfile.lateralGrip - baseProfile.lateralGrip) * blend;
    out.rollingDrag = baseProfile.rollingDrag + (secProfile.rollingDrag - baseProfile.rollingDrag) * blend;
    out.visualRoughness =
      baseProfile.visualRoughness + (secProfile.visualRoughness - baseProfile.visualRoughness) * blend;
    out.onRoad = dist <= bestSpan.halfW + 1.4;
    out.roadLabel = seg.ref && seg.name
      ? `${seg.ref} · ${seg.name}`
      : seg.name ?? seg.ref ?? `${seg.highway[0].toUpperCase()}${seg.highway.slice(1)} Track`;

    let waterSpray = seg.surface === 'wet_mud' ? 0.9 : 0;
    for (let h = 0; h < this.hydroSpans.length; h++) {
      const [ax, az, bx, bz, halfW] = this.hydroSpans[h];
      const dx = bx - ax;
      const dz = bz - az;
      const lSq = dx * dx + dz * dz;
      if (lSq < 1e-4) continue;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lSq));
      const dSq = (x - (ax + dx * u)) ** 2 + (z - (az + dz * u)) ** 2;
      if (dSq <= halfW * halfW) {
        waterSpray = 1.0;
        out.lateralGrip = Math.min(out.lateralGrip, SURFACE_PHYSICS.wet_mud.lateralGrip * 1.05);
        out.rollingDrag = Math.max(out.rollingDrag, SURFACE_PHYSICS.wet_mud.rollingDrag);
        break;
      }
    }
    out.waterSprayFactor = waterSpray;
    return out;
  }

  /**
   * Checks every road span in the neighborhood (not just the single nearest span)
   * so signs and props never sit inside any crossing or overlapping road deck.
   */
  isClearOfAllRoads(x: number, z: number, minPadM = 1.0): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.grid.get(`${cx + ox},${cz + oz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const sp = bucket[i];
          const u = Math.max(0, Math.min(1, ((x - sp.ax) * sp.dx + (z - sp.az) * sp.dz) / sp.lenSq));
          const px = sp.ax + sp.dx * u;
          const pz = sp.az + sp.dz * u;
          const clearance = sp.halfW + minPadM;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq < clearance * clearance) return false;
        }
      }
    }
    return true;
  }

  /**
   * Finds the nearest road segment anywhere in the Hogsback network (used for manual R recovery).
   */
  findNearestSegment(x: number, z: number): RoadSegment | null {
    let bestSeg: RoadSegment | null = null;
    let bestDistSq = Infinity;
    for (let s = 0; s < this.network.segments.length; s++) {
      const seg = this.network.segments[s];
      const pts = seg.points;
      for (let i = 0; i < pts.length; i++) {
        const dx = pts[i][0] - x;
        const dz = pts[i][2] - z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestSeg = seg;
        }
      }
    }
    return bestSeg;
  }

  /**
   * Builds a low-cost carved terrain base sheet beneath the entire ~7x6 km road network
   * so free-roam roads always sit cleanly over green Amathole hills with zero buried patches.
   */
  buildGroundSheet(maxAnisotropy = 4): THREE.Mesh {
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const anchors: Array<[number, number, number]> = [];
    for (const seg of this.network.segments) {
      const pts = seg.points;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[2] < minZ) minZ = p[2];
        if (p[2] > maxZ) maxZ = p[2];
        if (i === 0 || i === pts.length - 1 || i % 6 === 0) {
          anchors.push(p);
        }
      }
    }

    const margin = 520;
    const spanX = Math.max(800, maxX - minX + margin * 2);
    const spanZ = Math.max(800, maxZ - minZ + margin * 2);
    const centerX = (minX + maxX) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;

    const segs = 96;
    const geo = new THREE.PlaneGeometry(spanX, spanZ, segs, segs);
    geo.rotateX(-Math.PI / 2);
    geo.translate(centerX, 0, centerZ);

    const posAttr = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(posAttr.count * 3);
    const qScratch = createNetworkSurfaceQuery();

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);

      // Fast inverse-distance weighted macro elevation from road anchors
      let wSum = 0;
      let ySum = 0;
      for (let a = 0; a < anchors.length; a++) {
        const ap = anchors[a];
        const dx = vx - ap[0];
        const dz = vz - ap[2];
        const d2 = dx * dx + dz * dz + 1600; // smooth 40m softening radius
        const w = 1 / (d2 * d2);
        wSum += w;
        ySum += w * ap[1];
      }
      let macroY = wSum > 0 ? ySum / wSum : 1.0;

      // Carve terrain cleanly beneath nearby road decks so skirts embed without burying roads
      const q = this.querySurfaceAt(vx, vz, qScratch);
      if (q.segment) {
        const d = q.distanceToCenterM;
        if (d < 46) {
          const underRoadY = q.groundY - 0.52;
          if (d <= q.halfWidth + 8) {
            macroY = Math.min(macroY, underRoadY);
          } else {
            const blend = smoothstep(q.halfWidth + 8, 46, d);
            const carved = underRoadY + (macroY - underRoadY) * blend;
            macroY = Math.min(macroY, carved);
          }
        }
      } else {
        macroY -= 1.2;
      }

      posAttr.setY(i, macroY);

      // Subtle Amathole elevation palette: warm olive valley -> deep pine sage -> misty highland grass
      const elevT = Math.max(0, Math.min(1, macroY / 130));
      const r = 0.34 + elevT * 0.04;
      const g = 0.44 - elevT * 0.03;
      const b = 0.22 + elevT * 0.09;
      colors[i * 3] = r;
      colors[i * 3 + 1] = g;
      colors[i * 3 + 2] = b;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();

    let grassTex: THREE.CanvasTexture | null = null;
    if (typeof document !== 'undefined') {
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#d4d8c8';
        ctx.fillRect(0, 0, size, size);
        let seed = 9187;
        const rand = () => {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          return seed / 4294967296;
        };
        for (let k = 0; k < 2400; k++) {
          const dark = rand() > 0.5;
          ctx.fillStyle = dark ? 'rgba(90, 104, 72, 0.28)' : 'rgba(220, 224, 198, 0.26)';
          const r = 2 + rand() * 5;
          ctx.fillRect(rand() * size, rand() * size, r, r);
        }
        grassTex = new THREE.CanvasTexture(canvas);
        grassTex.wrapS = THREE.RepeatWrapping;
        grassTex.wrapT = THREE.RepeatWrapping;
        grassTex.repeat.set(96, 96);
        grassTex.colorSpace = THREE.SRGBColorSpace;
        grassTex.anisotropy = maxAnisotropy;
        grassTex.needsUpdate = true;
        this.disposables.push(grassTex);
      }
    }

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: grassTex ?? undefined,
      roughness: 0.96,
      metalness: 0.0,
      side: THREE.FrontSide,
    });
    this.disposables.push(geo, mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'free-roam-ground-sheet';
    mesh.receiveShadow = true;
    mesh.renderOrder = -1;
    return mesh;
  }

  dispose() {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.surfaceMeshes.clear();
    this.group.clear();
  }
}
