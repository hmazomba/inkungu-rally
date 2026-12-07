import * as THREE from 'three';
import type { RallyTrack } from './trackSpline';

export const FORD = {
  distanceM: 178,
  flatHalfLengthM: 12,
  rampLengthM: 12,
  roadOffsetM: 0.112,
  waterDepthM: 0.12,
  /** Full depth of the carved river channel beside the ford deck. */
  riverDepthM: 0.9,
  /** Stage metres either side of centre where the river ribbon covers the road. */
  waterHalfLengthM: 11,
  /** Additional stage metres beyond the water edge over which the road stays damp. */
  dampLengthM: 16,
  /** Surface opacity in the shallowest water, so the concrete bed stays readable. */
  shallowAlpha: 0.34,
  /** Surface opacity at full river depth. */
  deepAlpha: 0.8,
} as const;

export function fordWeight(distanceM: number): number {
  return 1 - THREE.MathUtils.smoothstep(Math.abs(distanceM - FORD.distanceM),
    FORD.flatHalfLengthM, FORD.flatHalfLengthM + FORD.rampLengthM);
}

/**
 * Damp-approach mask along the road: fully damp inside the water footprint,
 * fading to dry over {@link FORD.dampLengthM} metres beyond each shoreline.
 * This is deliberately independent of coverage/depth so dry approaches read
 * as wet before the tyres reach the water.
 */
export function fordDampWeight(distanceM: number): number {
  return 1 - THREE.MathUtils.smoothstep(Math.abs(distanceM - FORD.distanceM),
    FORD.waterHalfLengthM, FORD.waterHalfLengthM + FORD.dampLengthM);
}

export interface LocalWater {
  surfaceY: number;
  groundY: number;
  /** Coverage-gated depth (historical semantics used by physics/spray). */
  depth: number;
  /** Depth before coverage gating, for building independent visual masks. */
  rawDepth: number;
  coverage: number;
  /** Shoreline-locked foam mask: high only where water meets the bed/banks. */
  foam: number;
  /** Dampness mask: superset of coverage extending onto the approaches/banks. */
  damp: number;
}

export function waterDepthNorm(depthM: number): number {
  return THREE.MathUtils.clamp(depthM / FORD.riverDepthM, 0, 1);
}

/** Final surface opacity from the depth and coverage masks, kept separate. */
export function waterAlphaFor(depthM: number, coverage: number): number {
  return coverage * THREE.MathUtils.lerp(FORD.shallowAlpha, FORD.deepAlpha, waterDepthNorm(depthM));
}

/**
 * Foam lives at the shoreline: where the bed rises to the water surface, and
 * along the coverage edge where the sheet meets the concrete ramps. It is
 * never derived from the final alpha, so mid-channel water stays foam-free.
 */
export function waterFoamMask(depthM: number, coverage: number): number {
  const waterlineFoam = coverage * (1 - THREE.MathUtils.smoothstep(depthM, 0.015, 0.09));
  const edgeFoam = 4 * coverage * (1 - coverage) *
    THREE.MathUtils.smoothstep(depthM, 0.03, 0.08) * 0.55;
  return THREE.MathUtils.clamp(waterlineFoam * 0.9 + edgeFoam, 0, 1);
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
