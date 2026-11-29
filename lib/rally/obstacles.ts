import * as THREE from 'three';
import type { SolidCollider } from './worldBuilder';

/** Immutable broad phase for scenery. Large objects are registered in every cell they overlap. */
export class StaticObstacleGrid {
  private readonly cellSize = 20;
  private readonly cells = new Map<string, SolidCollider[]>();

  constructor(obstacles: readonly SolidCollider[]) {
    for (const obstacle of obstacles) {
      const extent = obstacle.kind === 'circle' ? obstacle.radius : Math.hypot(obstacle.halfW, obstacle.halfD);
      const minX = Math.floor((obstacle.x - extent) / this.cellSize);
      const maxX = Math.floor((obstacle.x + extent) / this.cellSize);
      const minZ = Math.floor((obstacle.z - extent) / this.cellSize);
      const maxZ = Math.floor((obstacle.z + extent) / this.cellSize);
      for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
        const key = `${x},${z}`;
        const cell = this.cells.get(key) ?? [];
        cell.push(obstacle);
        this.cells.set(key, cell);
      }
    }
  }

  /** Returns maximum inward impact speed; moves the car out and removes inward motion. */
  resolve(pos: THREE.Vector3, velocity: THREE.Vector3, fwdX: number, fwdZ: number): number {
    const radius = 0.92;
    const candidates = new Set<SolidCollider>();
    const reach = 1.25 + radius;
    for (let x = Math.floor((pos.x - reach) / this.cellSize); x <= Math.floor((pos.x + reach) / this.cellSize); x++) {
      for (let z = Math.floor((pos.z - reach) / this.cellSize); z <= Math.floor((pos.z + reach) / this.cellSize); z++) {
        for (const obstacle of this.cells.get(`${x},${z}`) ?? []) candidates.add(obstacle);
      }
    }
    let impact = 0;
    // Repeat to handle the other axle after a correction and corner contacts.
    for (let pass = 0; pass < 2; pass++) for (const obstacle of candidates) for (const axle of [1.25, -1.25]) {
      const dx = pos.x + fwdX * axle - obstacle.x;
      const dz = pos.z + fwdZ * axle - obstacle.z;
      let nx = 0, nz = 0, overlap = 0;
      if (obstacle.kind === 'circle') {
        const distance = Math.hypot(dx, dz);
        overlap = radius + obstacle.radius - distance;
        if (overlap <= 0) continue;
        nx = distance > 1e-6 ? dx / distance : 1;
        nz = distance > 1e-6 ? dz / distance : 0;
      } else {
        const lx = dx * obstacle.cosR - dz * obstacle.sinR;
        const lz = dx * obstacle.sinR + dz * obstacle.cosR;
        const px = obstacle.halfW + radius - Math.abs(lx);
        const pz = obstacle.halfD + radius - Math.abs(lz);
        if (px <= 0 || pz <= 0) continue;
        const localX = px < pz ? (lx >= 0 ? 1 : -1) : 0;
        const localZ = px < pz ? 0 : (lz >= 0 ? 1 : -1);
        overlap = Math.min(px, pz);
        nx = localX * obstacle.cosR + localZ * obstacle.sinR;
        nz = -localX * obstacle.sinR + localZ * obstacle.cosR;
      }
      pos.x += nx * overlap;
      pos.z += nz * overlap;
      const inward = velocity.x * nx + velocity.z * nz;
      if (inward < 0) {
        impact = Math.max(impact, -inward);
        velocity.x -= nx * inward;
        velocity.z -= nz * inward;
        velocity.x *= 0.55;
        velocity.z *= 0.55;
      }
    }
    return impact;
  }
}
