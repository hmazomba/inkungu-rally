import * as THREE from 'three';

export interface KatbergRoadSample {
  position: THREE.Vector3;
  right: THREE.Vector3;
  halfWidth: number;
  bankRad: number;
}

export interface KatbergRoadHeight {
  height: number;
  halfWidth: number;
  distance: number;
}

interface RoadSegment {
  ax: number;
  az: number;
  bx: number;
  bz: number;
  ay: number;
  by: number;
  rx: number;
  rz: number;
  halfWidth: number;
  bank: number;
  extend: boolean;
}

const CELL_SIZE = 4;
const MARGIN = 28;

function projectSegment(segment: RoadSegment, x: number, z: number): { distance: number; t: number } {
  const dx = segment.bx - segment.ax;
  const dz = segment.bz - segment.az;
  const lengthSq = dx * dx + dz * dz;
  const rawT = lengthSq > 0 ? ((x - segment.ax) * dx + (z - segment.az) * dz) / lengthSq : 0;
  const t = segment.extend ? rawT : THREE.MathUtils.clamp(rawT, 0, 1);
  const px = segment.ax + dx * t;
  const pz = segment.az + dz * t;
  return { distance: Math.hypot(x - px, z - pz), t };
}

function evaluateSegment(segment: RoadSegment, x: number, z: number, t: number, distance: number): KatbergRoadHeight {
  const dx = segment.bx - segment.ax;
  const dz = segment.bz - segment.az;
  const lateral = (x - (segment.ax + dx * t)) * segment.rx + (z - (segment.az + dz * t)) * segment.rz;
  const crown = .06 * (1 - Math.min(1, Math.abs(lateral) / Math.max(.1, segment.halfWidth)) ** 2);
  return {
    height: THREE.MathUtils.lerp(segment.ay, segment.by, t) + crown + lateral * Math.sin(segment.bank),
    halfWidth: segment.halfWidth,
    distance,
  };
}

/** Precomputes a road-height grid from the extended, banked road rows for fast terrain sampling. */
export function createKatbergRoadHeightSampler(samples: readonly KatbergRoadSample[]) {
  const segments: RoadSegment[] = [];
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const dx = b.position.x - a.position.x;
    const dz = b.position.z - a.position.z;
    if (Math.hypot(dx, dz) < 1e-8) continue;
    const rx = THREE.MathUtils.lerp(a.right.x, b.right.x, .5);
    const rz = THREE.MathUtils.lerp(a.right.z, b.right.z, .5);
    const rightLength = Math.hypot(rx, rz) || 1;
    segments.push({
      ax: a.position.x,
      az: a.position.z,
      bx: b.position.x,
      bz: b.position.z,
      ay: a.position.y,
      by: b.position.y,
      rx: rx / rightLength,
      rz: rz / rightLength,
      halfWidth: Math.max(a.halfWidth, b.halfWidth),
      bank: THREE.MathUtils.lerp(a.bankRad, b.bankRad, .5),
      extend: i === 0 || i === samples.length - 2,
    });
    minX = Math.min(minX, a.position.x, b.position.x);
    maxX = Math.max(maxX, a.position.x, b.position.x);
    minZ = Math.min(minZ, a.position.z, b.position.z);
    maxZ = Math.max(maxZ, a.position.z, b.position.z);
  }

  const originX = Math.floor((minX - MARGIN) / CELL_SIZE) * CELL_SIZE;
  const originZ = Math.floor((minZ - MARGIN) / CELL_SIZE) * CELL_SIZE;
  const width = Math.ceil((maxX + MARGIN - originX) / CELL_SIZE) + 1;
  const height = Math.ceil((maxZ + MARGIN - originZ) / CELL_SIZE) + 1;
  const heights = new Float32Array(width * height);
  const distances = new Float32Array(width * height);
  const halfWidths = new Float32Array(width * height);
  heights.fill(-Infinity);
  distances.fill(Infinity);

  for (const segment of segments) {
    const margin = segment.halfWidth + MARGIN;
    const startX = Math.max(0, Math.floor((Math.min(segment.ax, segment.bx) - margin - originX) / CELL_SIZE));
    const endX = Math.min(width - 1, Math.ceil((Math.max(segment.ax, segment.bx) + margin - originX) / CELL_SIZE));
    const startZ = Math.max(0, Math.floor((Math.min(segment.az, segment.bz) - margin - originZ) / CELL_SIZE));
    const endZ = Math.min(height - 1, Math.ceil((Math.max(segment.az, segment.bz) + margin - originZ) / CELL_SIZE));
    for (let gz = startZ; gz <= endZ; gz++) {
      const z = originZ + gz * CELL_SIZE;
      for (let gx = startX; gx <= endX; gx++) {
        const x = originX + gx * CELL_SIZE;
        const projection = projectSegment(segment, x, z);
        if (projection.distance > segment.halfWidth + MARGIN) continue;
        const road = evaluateSegment(segment, x, z, projection.t, projection.distance);
        const index = gz * width + gx;
        if (projection.distance < distances[index]) {
          distances[index] = projection.distance;
          heights[index] = road.height;
          halfWidths[index] = road.halfWidth;
        }
      }
    }
  }

  return (x: number, z: number): KatbergRoadHeight | null => {
    const gx = Math.round((x - originX) / CELL_SIZE);
    const gz = Math.round((z - originZ) / CELL_SIZE);
    if (gx < 0 || gz < 0 || gx >= width || gz >= height) return null;
    const index = gz * width + gx;
    if (!Number.isFinite(heights[index])) return null;
    return { height: heights[index], halfWidth: halfWidths[index], distance: distances[index] };
  };
}
