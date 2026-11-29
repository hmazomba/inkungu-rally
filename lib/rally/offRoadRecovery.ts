import * as THREE from 'three';

export interface NearestTrackPoint {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  halfWidth: number;
  distanceAlongTrack: number;
  inSawmillArena?: boolean;
}

export interface OffRoadHudState {
  isOffRoad: boolean;
  secondsRemaining: number; // 0 when on road or right on instant reset
  reason: 'none' | 'off_track' | 'cliff_drop';
}

const _toCar = new THREE.Vector3();

export class OffRoadRecoverySystem {
  private offRoadTimer = 0;
  private airborneTimer = 0;
  private readonly maxOffRoadSeconds = 4.0;
  private readonly cliffDropThreshold = 6.0; // Meters below road height = instant reset
  private readonly maxAirborneSeconds = 1.8;

  resetTimers() {
    this.offRoadTimer = 0;
    this.airborneTimer = 0;
  }

  update(
    dt: number,
    carPos: THREE.Vector3,
    carVel: THREE.Vector3,
    isGrounded: boolean,
    terrainNormal: THREE.Vector3,
    nearestTrack: NearestTrackPoint,
    manualResetPressed: boolean,
    onHudUpdate?: (state: OffRoadHudState) => void
  ): { didReset: boolean; isOffRoad: boolean; respawnYaw?: number } {
    // 1. Measure lateral distance from road centerline
    _toCar.subVectors(carPos, nearestTrack.position);
    const lateralOffset = Math.abs(_toCar.dot(nearestTrack.right));
    const offRoadMargin = nearestTrack.halfWidth + 1.2;
    const isOffRoad = !nearestTrack.inSawmillArena && lateralOffset > offRoadMargin;

    // 2. Track continuous airtime (catches cliff launches before hitting bottom)
    if (!isGrounded) {
      this.airborneTimer += dt;
    } else {
      this.airborneTimer = 0;
    }

    // 3. Check instant cliff-fall conditions (0s delay)
    const verticalDropBelowRoad = nearestTrack.position.y - carPos.y;
    const fellOffCliff =
      verticalDropBelowRoad > this.cliffDropThreshold ||
      this.airborneTimer > this.maxAirborneSeconds ||
      (isGrounded && isOffRoad && terrainNormal.y < 0.45);

    if (fellOffCliff) {
      const respawnYaw = this.resetToTrack(carPos, carVel, nearestTrack);
      onHudUpdate?.({ isOffRoad: false, secondsRemaining: 0, reason: 'cliff_drop' });
      return { didReset: true, isOffRoad: false, respawnYaw };
    }

    // 4. Manual reset key ('R') works anytime
    if (manualResetPressed) {
      const respawnYaw = this.resetToTrack(carPos, carVel, nearestTrack);
      onHudUpdate?.({ isOffRoad: false, secondsRemaining: 0, reason: 'none' });
      return { didReset: true, isOffRoad: false, respawnYaw };
    }

    // 5. Off-road countdown timer (allows realistic corner-cutting / slides, resets if stranded)
    if (isOffRoad) {
      this.offRoadTimer += dt;
      const remaining = Math.max(0, this.maxOffRoadSeconds - this.offRoadTimer);

      if (this.offRoadTimer >= this.maxOffRoadSeconds) {
        const respawnYaw = this.resetToTrack(carPos, carVel, nearestTrack);
        onHudUpdate?.({ isOffRoad: false, secondsRemaining: 0, reason: 'off_track' });
        return { didReset: true, isOffRoad: false, respawnYaw };
      }

      onHudUpdate?.({ isOffRoad: true, secondsRemaining: remaining, reason: 'off_track' });
      return { didReset: false, isOffRoad: true };
    }

    // Back on road: clear timer immediately
    if (this.offRoadTimer > 0) {
      this.offRoadTimer = 0;
    }
    onHudUpdate?.({ isOffRoad: false, secondsRemaining: 0, reason: 'none' });
    return { didReset: false, isOffRoad: false };
  }

  resetToTrack(
    carPos: THREE.Vector3,
    carVel: THREE.Vector3,
    nearestTrack: NearestTrackPoint
  ): number {
    this.offRoadTimer = 0;
    this.airborneTimer = 0;

    // Place car cleanly on road centerline slightly above road surface
    carPos.copy(nearestTrack.position);
    carPos.y += 0.15;
    carVel.set(0, 0, 0);

    // Car model faces -Z locally, so yaw = atan2(-tangent.x, -tangent.z)
    return Math.atan2(-nearestTrack.tangent.x, -nearestTrack.tangent.z);
  }
}
