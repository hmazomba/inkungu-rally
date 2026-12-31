import * as THREE from 'three';
import { resolveCarBoxVsCircle, resolveCarBoxVsObb } from './obstacles.ts';

export interface BarrierObb {
  halfW: number;
  halfD: number;
  cosR: number;
  sinR: number;
}

export interface DestructibleBarrier {
  trackDist: number;
  position: THREE.Vector3;
  initialPosition: THREE.Vector3;
  initialRotation: THREE.Euler;
  outwardNormal: THREE.Vector3;
  radius: number;
  obb?: BarrierObb;
  mesh: THREE.Object3D;
  broken: boolean;
  brokenAtSec: number;
  velocity: THREE.Vector3;
  angularVel: THREE.Vector3;
  life: number;
}

const DEFAULT_CAR_HALF_W = 0.88;
const DEFAULT_CAR_HALF_L = 2.12;

export class DestructibleBarrierSystem {
  private barriers: DestructibleBarrier[] = [];
  private activeDebris: DestructibleBarrier[] = [];
  private readonly contactScratch = { nx: 0, nz: 0, overlap: 0 };

  register(
    trackDist: number,
    position: THREE.Vector3,
    outwardNormal: THREE.Vector3,
    mesh: THREE.Object3D,
    radius = 0.28,
    obb?: BarrierObb
  ) {
    this.barriers.push({
      trackDist,
      position: position.clone(),
      initialPosition: mesh.position.clone(),
      initialRotation: mesh.rotation.clone(),
      outwardNormal: outwardNormal.clone().normalize(),
      radius,
      obb,
      mesh,
      broken: false,
      brokenAtSec: -1,
      velocity: new THREE.Vector3(),
      angularVel: new THREE.Vector3(),
      life: 3.0,
    });
  }

  getAll(): readonly DestructibleBarrier[] {
    return this.barriers;
  }

  reset() {
    this.activeDebris.length = 0;
    for (let i = 0; i < this.barriers.length; i++) {
      const b = this.barriers[i];
      b.broken = false;
      b.brokenAtSec = -1;
      b.life = 3.0;
      b.velocity.set(0, 0, 0);
      b.angularVel.set(0, 0, 0);
      b.mesh.position.copy(b.initialPosition);
      b.mesh.rotation.copy(b.initialRotation);
      b.mesh.visible = true;
    }
  }

  restoreAfter(timeSec: number) {
    for (let i = 0; i < this.barriers.length; i++) {
      const b = this.barriers[i];
      if (b.broken && b.brokenAtSec > timeSec) {
        b.broken = false;
        b.brokenAtSec = -1;
        b.life = 3.0;
        b.velocity.set(0, 0, 0);
        b.angularVel.set(0, 0, 0);
        b.mesh.position.copy(b.initialPosition);
        b.mesh.rotation.copy(b.initialRotation);
        b.mesh.visible = true;
      }
    }
    for (let i = this.activeDebris.length - 1; i >= 0; i--) {
      if (!this.activeDebris[i].broken) {
        this.activeDebris.splice(i, 1);
      }
    }
  }

  update(
    dt: number,
    carPos: THREE.Vector3,
    carVelocity: THREE.Vector3,
    carTrackDist: number,
    onImpact?: (impactSpeed: number) => void,
    carFwdX = 0,
    carFwdZ = -1,
    carHalfW = DEFAULT_CAR_HALF_W,
    carHalfL = DEFAULT_CAR_HALF_L,
    elapsedSec = 0
  ) {
    const carSpeed = carVelocity.length();
    const hit = this.contactScratch;
    const carBound = Math.hypot(carHalfW, carHalfL);

    // Test barriers within +/- 18m of car along spline (fast active window)
    for (let i = 0; i < this.barriers.length; i++) {
      const b = this.barriers[i];
      if (b.broken) continue;
      if (Math.abs(b.trackDist - carTrackDist) > 18) continue;

      const bExtent = b.obb ? Math.hypot(b.obb.halfW, b.obb.halfD) : b.radius;
      const dx = carPos.x - b.position.x;
      const dz = carPos.z - b.position.z;
      const maxDist = carBound + bExtent;
      if (dx * dx + dz * dz > maxDist * maxDist) continue;

      const collided = b.obb
        ? resolveCarBoxVsObb(
            carPos.x,
            carPos.z,
            carFwdX,
            carFwdZ,
            carHalfW,
            carHalfL,
            b.position.x,
            b.position.z,
            b.obb.halfW,
            b.obb.halfD,
            b.obb.cosR,
            b.obb.sinR,
            hit
          )
        : resolveCarBoxVsCircle(
            carPos.x,
            carPos.z,
            carFwdX,
            carFwdZ,
            carHalfW,
            carHalfL,
            b.position.x,
            b.position.z,
            b.radius,
            hit
          );

      if (collided) {
        b.broken = true;
        b.brokenAtSec = elapsedSec;
        this.activeDebris.push(b);

        // Launch segment outward + upward with car momentum
        b.velocity
          .copy(carVelocity)
          .multiplyScalar(0.65)
          .addScaledVector(b.outwardNormal, 6.0 + carSpeed * 0.25);
        b.velocity.y = 4.2 + Math.random() * 2.5;

        b.angularVel.set(
          (Math.random() - 0.5) * 10,
          (Math.random() - 0.5) * 10,
          (Math.random() - 0.5) * 10
        );

        // Scale speed scrub by how head-on the impact was so glancing brushes keep momentum
        const vn = -(carVelocity.x * hit.nx + carVelocity.z * hit.nz);
        const impactRatio = THREE.MathUtils.clamp(vn / Math.max(carSpeed, 1), 0, 1);
        const scrub = THREE.MathUtils.lerp(0.96, 0.86, impactRatio);
        carVelocity.multiplyScalar(scrub);
        onImpact?.(carSpeed);
      }
    }

    // Simulate flying debris pieces
    for (let i = this.activeDebris.length - 1; i >= 0; i--) {
      const d = this.activeDebris[i];
      d.life -= dt;
      if (d.life <= 0) {
        d.mesh.visible = false;
        this.activeDebris.splice(i, 1);
        continue;
      }

      d.velocity.y -= 18.0 * dt;
      d.mesh.position.addScaledVector(d.velocity, dt);
      d.mesh.rotation.x += d.angularVel.x * dt;
      d.mesh.rotation.y += d.angularVel.y * dt;
      d.mesh.rotation.z += d.angularVel.z * dt;
    }
  }
}
