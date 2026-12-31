import * as THREE from 'three';
import type { SolidCollider } from './worldBuilder.ts';

const DEFAULT_CAR_HALF_W = 0.88;
const DEFAULT_CAR_HALF_L = 2.12;

interface Contact {
  nx: number;
  nz: number;
  overlap: number;
}

/**
 * Exact closest-point contact between an oriented car box and a circle.
 * Basis: carRight = (-fwdZ, fwdX), carFwd = (fwdX, fwdZ).
 */
function resolveCarBoxVsCircle(
  carX: number,
  carZ: number,
  fwdX: number,
  fwdZ: number,
  halfW: number,
  halfL: number,
  cx: number,
  cz: number,
  radius: number,
  out: Contact
): boolean {
  const rightX = -fwdZ;
  const rightZ = fwdX;
  const dx = cx - carX;
  const dz = cz - carZ;
  // Circle center expressed in car local coordinates (right, forward)
  const localR = dx * rightX + dz * rightZ;
  const localF = dx * fwdX + dz * fwdZ;

  const clampedR = Math.max(-halfW, Math.min(halfW, localR));
  const clampedF = Math.max(-halfL, Math.min(halfL, localF));
  const diffR = localR - clampedR;
  const diffF = localF - clampedF;
  const distSq = diffR * diffR + diffF * diffF;

  if (distSq >= radius * radius) return false;

  if (distSq > 1e-10) {
    const dist = Math.sqrt(distSq);
    // Normal points from obstacle to car (opposite of diff)
    const nLocalR = -diffR / dist;
    const nLocalF = -diffF / dist;
    out.nx = nLocalR * rightX + nLocalF * fwdX;
    out.nz = nLocalR * rightZ + nLocalF * fwdZ;
    out.overlap = radius - dist;
    return true;
  }

  // Circle center is inside the car box: push out along shallowest axis
  const penR = halfW - Math.abs(localR);
  const penF = halfL - Math.abs(localF);
  if (penR < penF) {
    const sign = localR >= 0 ? -1 : 1;
    out.nx = rightX * sign;
    out.nz = rightZ * sign;
    out.overlap = penR + radius;
  } else {
    const sign = localF >= 0 ? -1 : 1;
    out.nx = fwdX * sign;
    out.nz = fwdZ * sign;
    out.overlap = penF + radius;
  }
  return true;
}

/**
 * Exact 4-axis SAT test between the car's OBB and a world-rotated obstacle OBB.
 * Obstacle rotation follows Three.js rotation.y:
 *   world -> local: lx = dx * cosR - dz * sinR, lz = dx * sinR + dz * cosR
 *   local -> world: wx = lx * cosR + lz * sinR, wz = -lx * sinR + lz * cosR
 */
function resolveCarBoxVsObb(
  carX: number,
  carZ: number,
  fwdX: number,
  fwdZ: number,
  halfW: number,
  halfL: number,
  ox: number,
  oz: number,
  oHalfW: number,
  oHalfD: number,
  oCosR: number,
  oSinR: number,
  out: Contact
): boolean {
  const cAxX = -fwdZ;
  const cAxZ = fwdX;
  const cAyX = fwdX;
  const cAyZ = fwdZ;

  // Obstacle local X and Z unit axes in world XZ
  const oAxX = oCosR;
  const oAxZ = -oSinR;
  const oAyX = oSinR;
  const oAyZ = oCosR;

  const dX = carX - ox;
  const dZ = carZ - oz;

  let minOverlap = Infinity;
  let bestX = 0;
  let bestZ = 0;

  // Test the 4 separating axes (car right, car fwd, obstacle X, obstacle Z)
  const axesX = [cAxX, cAyX, oAxX, oAyX];
  const axesZ = [cAxZ, cAyZ, oAxZ, oAyZ];
  for (let i = 0; i < 4; i++) {
    const ax = axesX[i];
    const az = axesZ[i];
    const cProj =
      halfW * Math.abs(cAxX * ax + cAxZ * az) +
      halfL * Math.abs(cAyX * ax + cAyZ * az);
    const oProj =
      oHalfW * Math.abs(oAxX * ax + oAxZ * az) +
      oHalfD * Math.abs(oAyX * ax + oAyZ * az);
    const centerDist = dX * ax + dZ * az;
    const overlap = cProj + oProj - Math.abs(centerDist);
    if (overlap <= 0) return false;
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = centerDist >= 0 ? 1 : -1;
      bestX = ax * sign;
      bestZ = az * sign;
    }
  }

  out.nx = bestX;
  out.nz = bestZ;
  out.overlap = minOverlap;
  return true;
}

/**
 * Exact OBB-vs-ellipse contact using unit-circle space transformation:
 * Scales obstacle's local frame by (1/rx, 1/rz), transforming the car OBB
 * into a parallelogram tested via SAT against the unit circle.
 * Uses obstacle-local closest-point projection on the transformed box for smooth normals.
 */
function resolveCarBoxVsEllipse(
  carX: number,
  carZ: number,
  fwdX: number,
  fwdZ: number,
  halfW: number,
  halfL: number,
  ex: number,
  ez: number,
  rx: number,
  rz: number,
  eCosR: number,
  eSinR: number,
  out: Contact
): boolean {
  // Transform car center and basis into obstacle-local coordinates
  const dx = carX - ex;
  const dz = carZ - ez;
  const lx = dx * eCosR - dz * eSinR;
  const lz = dx * eSinR + dz * eCosR;

  const rightX = -fwdZ;
  const rightZ = fwdX;
  const rLx = rightX * eCosR - rightZ * eSinR;
  const rLz = rightX * eSinR + rightZ * eCosR;
  const fLx = fwdX * eCosR - fwdZ * eSinR;
  const fLz = fwdX * eSinR + fwdZ * eCosR;

  // Quick reject against circumcircle
  const maxR = Math.max(rx, rz);
  const carBound = Math.hypot(halfW, halfL);
  if (lx * lx + lz * lz >= (maxR + carBound) * (maxR + carBound)) return false;

  // Transform car OBB into ellipse unit-circle space: u = x / rx, v = z / rz
  const invRx = 1 / rx;
  const invRz = 1 / rz;
  const uc = lx * invRx;
  const vc = lz * invRz;
  const rU = rLx * invRx;
  const rV = rLz * invRz;
  const fU = fLx * invRx;
  const fV = fLz * invRz;

  // Closest point on the car parallelogram to origin (0,0) via 2-step clamped projection
  // parameterized by (s in [-halfW, halfW], t in [-halfL, halfL])
  const dotRR = rU * rU + rV * rV;
  const dotFF = fU * fU + fV * fV;
  const dotRF = rU * fU + rV * fV;
  const dotCR = uc * rU + vc * rV;
  const dotCF = uc * fU + vc * fV;

  let s = 0;
  let t = 0;
  for (let iter = 0; iter < 4; iter++) {
    s = Math.max(-halfW, Math.min(halfW, -(dotCR + t * dotRF) / dotRR));
    t = Math.max(-halfL, Math.min(halfL, -(dotCF + s * dotRF) / dotFF));
  }

  const pu = uc + s * rU + t * fU;
  const pv = vc + s * rV + t * fV;
  const unitDistSq = pu * pu + pv * pv;

  if (unitDistSq >= 1) return false;

  // Local point on the car closest to ellipse center
  const pLocalX = lx + s * rLx + t * fLx;
  const pLocalZ = lz + s * rLz + t * fLz;

  // Normal in obstacle-local space is the gradient of (x/rx)^2 + (z/rz)^2
  let nlx = pLocalX * invRx * invRx;
  let nlz = pLocalZ * invRz * invRz;
  const nLen = Math.hypot(nlx, nlz);
  if (nLen > 1e-8) {
    nlx /= nLen;
    nlz /= nLen;
  } else {
    const cLen = Math.hypot(lx, lz);
    nlx = cLen > 1e-6 ? lx / cLen : 1;
    nlz = cLen > 1e-6 ? lz / cLen : 0;
  }

  // Push distance along normal from unit ellipse surface back to world meters
  const unitDist = Math.sqrt(unitDistSq);
  let overlap = 0;
  if (unitDist > 1e-6) {
    // Point on ellipse boundary along ray from center through (pLocalX, pLocalZ)
    const surfX = pLocalX / unitDist;
    const surfZ = pLocalZ / unitDist;
    overlap = (surfX - pLocalX) * nlx + (surfZ - pLocalZ) * nlz;
    if (overlap <= 0) overlap = (1 - unitDist) * Math.min(rx, rz);
  } else {
    overlap = Math.min(rx, rz);
  }

  out.nx = nlx * eCosR + nlz * eSinR;
  out.nz = -nlx * eSinR + nlz * eCosR;
  out.overlap = overlap;
  return true;
}

export { resolveCarBoxVsCircle, resolveCarBoxVsObb, resolveCarBoxVsEllipse };

/** Immutable broad phase for scenery. Large objects are registered in every cell they overlap. */
export class StaticObstacleGrid {
  private readonly cellSize = 20;
  private readonly cells = new Map<string, SolidCollider[]>();
  private readonly contactScratch: Contact = { nx: 0, nz: 0, overlap: 0 };
  private readonly candidatesScratch = new Set<SolidCollider>();

  constructor(obstacles: readonly SolidCollider[]) {
    for (const obstacle of obstacles) {
      const extent =
        obstacle.kind === 'circle'
          ? obstacle.radius
          : obstacle.kind === 'ellipse'
            ? Math.max(obstacle.rx, obstacle.rz)
            : Math.hypot(obstacle.halfW, obstacle.halfD);
      const minX = Math.floor((obstacle.x - extent) / this.cellSize);
      const maxX = Math.floor((obstacle.x + extent) / this.cellSize);
      const minZ = Math.floor((obstacle.z - extent) / this.cellSize);
      const maxZ = Math.floor((obstacle.z + extent) / this.cellSize);
      for (let x = minX; x <= maxX; x++) {
        for (let z = minZ; z <= maxZ; z++) {
          const key = `${x},${z}`;
          const cell = this.cells.get(key) ?? [];
          cell.push(obstacle);
          this.cells.set(key, cell);
        }
      }
    }
  }

  /** Returns maximum inward impact speed; moves the car out and removes inward motion. */
  resolve(
    pos: THREE.Vector3,
    velocity: THREE.Vector3,
    fwdX: number,
    fwdZ: number,
    carHalfW = DEFAULT_CAR_HALF_W,
    carHalfL = DEFAULT_CAR_HALF_L
  ): number {
    const candidates = this.candidatesScratch;
    candidates.clear();
    const reach = Math.hypot(carHalfW, carHalfL);
    const minX = Math.floor((pos.x - reach) / this.cellSize);
    const maxX = Math.floor((pos.x + reach) / this.cellSize);
    const minZ = Math.floor((pos.z - reach) / this.cellSize);
    const maxZ = Math.floor((pos.z + reach) / this.cellSize);
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const cell = this.cells.get(`${x},${z}`);
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) candidates.add(cell[i]);
      }
    }
    let impact = 0;
    const hit = this.contactScratch;
    for (let pass = 0; pass < 2; pass++) {
      for (const obstacle of candidates) {
        let collided = false;
        if (obstacle.kind === 'circle') {
          collided = resolveCarBoxVsCircle(
            pos.x,
            pos.z,
            fwdX,
            fwdZ,
            carHalfW,
            carHalfL,
            obstacle.x,
            obstacle.z,
            obstacle.radius,
            hit
          );
        } else if (obstacle.kind === 'ellipse') {
          collided = resolveCarBoxVsEllipse(
            pos.x,
            pos.z,
            fwdX,
            fwdZ,
            carHalfW,
            carHalfL,
            obstacle.x,
            obstacle.z,
            obstacle.rx,
            obstacle.rz,
            obstacle.cosR,
            obstacle.sinR,
            hit
          );
        } else {
          collided = resolveCarBoxVsObb(
            pos.x,
            pos.z,
            fwdX,
            fwdZ,
            carHalfW,
            carHalfL,
            obstacle.x,
            obstacle.z,
            obstacle.halfW,
            obstacle.halfD,
            obstacle.cosR,
            obstacle.sinR,
            hit
          );
        }
        if (!collided || hit.overlap <= 0) continue;

        pos.x += hit.nx * hit.overlap;
        pos.z += hit.nz * hit.overlap;
        const inward = velocity.x * hit.nx + velocity.z * hit.nz;
        if (inward < 0) {
          const speedBefore = Math.hypot(velocity.x, velocity.z);
          impact = Math.max(impact, -inward);
          velocity.x -= hit.nx * inward;
          velocity.z -= hit.nz * inward;
          const impactRatio = THREE.MathUtils.clamp(-inward / Math.max(speedBefore, 1), 0, 1);
          const scrub = THREE.MathUtils.lerp(0.92, 0.55, impactRatio);
          velocity.x *= scrub;
          velocity.z *= scrub;
        }
      }
    }
    return impact;
  }
}
