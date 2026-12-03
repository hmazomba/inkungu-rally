import * as THREE from 'three';
import type { RallyTrack } from './trackSpline';

export const FORD = {
  distanceM: 178,
  flatHalfLengthM: 12,
  rampLengthM: 12,
  roadOffsetM: 0.112,
  waterDepthM: 0.12,
} as const;

export function fordWeight(distanceM: number): number {
  return 1 - THREE.MathUtils.smoothstep(Math.abs(distanceM - FORD.distanceM),
    FORD.flatHalfLengthM, FORD.flatHalfLengthM + FORD.rampLengthM);
}

export interface LocalWater {
  surfaceY: number;
  groundY: number;
  depth: number;
  coverage: number;
}

/** Time budgets belong to each contact, so dry/airborne wheels cannot bank spray. */
export class WheelWaterEmitter {
  private budgets = [0, 0, 0, 0];
  private wet = [false, false, false, false];
  private cooldown = [0, 0, 0, 0];
  reset() {
    this.budgets.fill(0);
    this.wet.fill(false);
    this.cooldown.fill(0);
  }

  update(track: RallyTrack, wheels: readonly THREE.Vector3[], grounded: boolean, speedMs: number, dt: number,
    spray: (wheel: THREE.Vector3, side: number, waterY: number, entry: boolean) => void,
    ripple: (x: number, z: number, strength: number) => void): boolean {
    let anyWet = false;
    for (let i = 0; i < wheels.length; i++) {
      const wheel = wheels[i];
      const water = track.getLocalWater(wheel.x, wheel.z);
      // Allow ground-snap/render interpolation error, while rejecting a lifted tire.
      const touching = grounded && Math.abs(wheel.y - water.groundY) < 0.08;
      const wet = touching && water.coverage > 0.03 && water.depth > 0.01;
      anyWet ||= wet;
      this.cooldown[i] = Math.max(0, this.cooldown[i] - dt);
      if (wet && !this.wet[i] && speedMs > 1 && this.cooldown[i] === 0) {
        spray(wheel, i % 2 === 0 ? -1 : 1, water.surfaceY, true);
        ripple(wheel.x, wheel.z, THREE.MathUtils.clamp(speedMs / 25, 0.12, 0.55));
        this.cooldown[i] = 0.4;
      }
      this.wet[i] = wet;
      if (!wet || speedMs <= 1) { this.budgets[i] = 0; continue; }
      const depthScale = THREE.MathUtils.clamp(water.depth / FORD.waterDepthM, 0, 1);
      this.budgets[i] += dt * Math.min(30, (speedMs - 1) * 1.6) * depthScale * water.coverage;
      while (this.budgets[i] >= 1) {
        this.budgets[i] -= 1;
        spray(wheel, i % 2 === 0 ? -1 : 1, water.surfaceY, false);
      }
    }
    return anyWet;
  }
}
