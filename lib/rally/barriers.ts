import * as THREE from 'three';

export interface DestructibleBarrier {
  trackDist: number;
  position: THREE.Vector3;
  initialPosition: THREE.Vector3;
  initialRotation: THREE.Euler;
  outwardNormal: THREE.Vector3;
  radius: number;
  mesh: THREE.Object3D;
  broken: boolean;
  velocity: THREE.Vector3;
  angularVel: THREE.Vector3;
  life: number;
}

export class DestructibleBarrierSystem {
  private barriers: DestructibleBarrier[] = [];
  private activeDebris: DestructibleBarrier[] = [];

  register(
    trackDist: number,
    position: THREE.Vector3,
    outwardNormal: THREE.Vector3,
    mesh: THREE.Object3D,
    radius = 1.35
  ) {
    this.barriers.push({
      trackDist,
      position: position.clone(),
      initialPosition: mesh.position.clone(),
      initialRotation: mesh.rotation.clone(),
      outwardNormal: outwardNormal.clone().normalize(),
      radius,
      mesh,
      broken: false,
      velocity: new THREE.Vector3(),
      angularVel: new THREE.Vector3(),
      life: 3.0,
    });
  }

  reset() {
    this.activeDebris.length = 0;
    for (let i = 0; i < this.barriers.length; i++) {
      const b = this.barriers[i];
      b.broken = false;
      b.life = 3.0;
      b.velocity.set(0, 0, 0);
      b.angularVel.set(0, 0, 0);
      b.mesh.position.copy(b.initialPosition);
      b.mesh.rotation.copy(b.initialRotation);
      b.mesh.visible = true;
    }
  }

  update(
    dt: number,
    carPos: THREE.Vector3,
    carVelocity: THREE.Vector3,
    carTrackDist: number,
    onImpact?: (impactSpeed: number) => void
  ) {
    const carRadius = 1.25;
    const carSpeed = carVelocity.length();

    // Test barriers within +/- 18m of car along spline (fast O(1) active window)
    for (let i = 0; i < this.barriers.length; i++) {
      const b = this.barriers[i];
      if (b.broken) continue;
      if (Math.abs(b.trackDist - carTrackDist) > 18) continue;

      const dx = carPos.x - b.position.x;
      const dz = carPos.z - b.position.z;
      const hitDist = carRadius + b.radius;

      if (dx * dx + dz * dz <= hitDist * hitDist) {
        b.broken = true;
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

        // Slight speed scrub on car without stopping it dead
        carVelocity.multiplyScalar(0.86);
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
