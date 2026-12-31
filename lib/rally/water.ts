import * as THREE from 'three';
import type { RallyTrack } from './trackSpline.ts';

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
  private lastRippleX = [0, 0, 0, 0];
  private lastRippleZ = [0, 0, 0, 0];
  private hasRippleOrigin = [false, false, false, false];
  reset() {
    this.budgets.fill(0);
    this.wet.fill(false);
    this.cooldown.fill(0);
    this.hasRippleOrigin.fill(false);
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
        ripple(wheel.x, wheel.z, THREE.MathUtils.clamp(speedMs / 25, 0.16, 0.72));
        this.lastRippleX[i] = wheel.x;
        this.lastRippleZ[i] = wheel.z;
        this.hasRippleOrigin[i] = true;
        this.cooldown[i] = 0.4;
      } else if (wet && speedMs > 1.5 && this.hasRippleOrigin[i]) {
        const moveSq = (wheel.x - this.lastRippleX[i]) ** 2 + (wheel.z - this.lastRippleZ[i]) ** 2;
        if (moveSq >= 1.15 * 1.15) {
          ripple(wheel.x, wheel.z, THREE.MathUtils.clamp(speedMs / 28, 0.12, 0.58));
          this.lastRippleX[i] = wheel.x;
          this.lastRippleZ[i] = wheel.z;
        }
      } else if (!wet) {
        this.hasRippleOrigin[i] = false;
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

/** Shared visual depth model: world-space water surface and solid bed from the track. */
export interface FordBedSample {
  bedY: number;
  groundY: number;
  depth: number;
  coverage: number;
}

export function sampleFordBed(track: RallyTrack, x: number, z: number): FordBedSample {
  const surfaceY = track.riverSpec?.waterY ?? 0;
  if (!track.riverSpec || Math.hypot(x - track.driftOrigin.x, z - track.driftOrigin.z) > 68) {
    return { bedY: -Infinity, groundY: Infinity, depth: 0, coverage: 0 };
  }
  const water = track.getLocalWater(x, z);
  return { bedY: surfaceY - water.depth, groundY: water.groundY, depth: water.depth, coverage: water.coverage };
}
