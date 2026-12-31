import * as THREE from 'three';
import type { CarSpec, VehicleId } from './types.ts';

/**
 * Two-axle bicycle-model tire forces for the rally physics solver.
 *
 * Frame convention (matches RallyViewport / vehicles.ts):
 *   heading h: forward f = (-sin h, -cos h), right r = (cos h, -sin h)
 *   vFwd, vRight: velocity projections onto f and r
 *   yaw rate w: positive w turns the car LEFT (f rotates toward -x)
 *
 * Steering: state.steerAngle positive turns the wheels LEFT. The viewport's
 * positive inputs.steer (D key) is negated by the caller into a negative
 * steerAngle (wheels right); positive yaw decreases on a right turn.
 */

export type DrivingMode = 'easy' | 'drift' | 'pro';
export type SemiRealDrivingMode = 'drift' | 'pro';

export interface DrivingModeProfile {
  id: SemiRealDrivingMode;
  muMult: number;
  yawInertiaMult: number;   // Scales yaw inertia so Drift feels lighter to rotate than Pro
  steerRateIn: number;
  steerRateOut: number;
  steerGamma: number;
  tapFloor: number;         // Min lock ratio on first instant of a brief keyboard tap
  tapRateIn: number;        // Ramp speed to full lock while key stays held
  maxLockHighSpeed: number; // rad at 42 m/s
  lonDriveCap: number;
  baseYawDamp: number;      // Light always-on damping (never fights turn-in)
  spinDamp: number;         // Extra damping ONLY during excessive over-rotation
  tcBrakeScrub: number;     // Mild drag during heavy slides (keeps pace stakes)
  tcSlipThreshold: number;  // Slip angle (rad) before Drift pace scrub engages
}

export const DRIVING_MODE_PROFILES: Record<SemiRealDrivingMode, DrivingModeProfile> = {
  drift: {
    id: 'drift',
    muMult: 1.14,           // Confident grip, still physically washes wide at 100 km/h in hairpins
    yawInertiaMult: 0.82,   // Noticeably lighter & nimbler than Pro
    steerRateIn: 6.4,       // Faster turn-in than Pro (no sluggish lag)
    steerRateOut: 10.5,     // Quick self-center kills left/right hunting on lifts
    steerGamma: 1.15,       // Mild analog softening
    tapFloor: 0.55,         // Softens tiny 50ms taps without delaying real turns
    tapRateIn: 8.5,
    maxLockHighSpeed: 0.27, // ~15.5 deg (more corner authority than Pro's 0.25)
    lonDriveCap: 0.86,
    baseYawDamp: 0.45,      // Turn-in feels free & alive
    spinDamp: 3.2,          // Only activates past 0.24 rad when tail is swinging wider
    tcBrakeScrub: 1.6,
    tcSlipThreshold: 0.30,  // ~17 deg — lets normal turns slide freely before scrubbing
  },
  pro: {
    id: 'pro',
    muMult: 1.0,
    yawInertiaMult: 1.0,
    steerRateIn: 5.8,
    steerRateOut: 9.5,
    steerGamma: 1.25,
    tapFloor: 1.0,
    tapRateIn: 10.0,
    maxLockHighSpeed: 0.25,
    lonDriveCap: 0.94,
    baseYawDamp: 0.35,
    spinDamp: 0.0,
    tcBrakeScrub: 0.0,
    tcSlipThreshold: 1.0,
  },
};

export interface VehicleGeometry {
  wheelbaseM: number;
  frontWeightBias: number;
  cgHeightM: number;
  yawInertiaKgM2: number;
  awdFrontTorque: number;
  rearGripBias: number;
}

export const GEOMETRY: Record<VehicleId, VehicleGeometry> = {
  brz: {
    wheelbaseM: 2.57, frontWeightBias: 0.51, cgHeightM: 0.52,
    yawInertiaKgM2: 1580, awdFrontTorque: 0.0, rearGripBias: 1.06,
  },
  alfa155: {
    wheelbaseM: 2.54, frontWeightBias: 0.52, cgHeightM: 0.49,
    yawInertiaKgM2: 1420, awdFrontTorque: 0.42, rearGripBias: 1.08,
  },
  hoonicorn: {
    wheelbaseM: 2.72, frontWeightBias: 0.51, cgHeightM: 0.52,
    yawInertiaKgM2: 2020, awdFrontTorque: 0.40, rearGripBias: 1.02,
  },
};

/**
 * Semi-realistic Pacejka-lite tire curve: rises to a peak near peakSlipRad,
 * then keeps a usable plateau so slides are controllable instead of snapping.
 */
export function tireGrip(slipRad: number, peakSlipRad: number): number {
  const x = Math.abs(slipRad) / Math.max(0.05, peakSlipRad);
  const peak = Math.sin(1.45 * Math.atan(1.85 * x));
  const falloff = x > 1 ? THREE.MathUtils.lerp(1, 0.86, THREE.MathUtils.smoothstep(x, 1, 6)) : 1;
  return peak * falloff;
}

export interface AxleForces {
  fxFront: number;
  fyFront: number;
  fxRear: number;
  fyRear: number;
  alphaFront: number;
  alphaRear: number;
  frontWashout01: number;
  rearSlide01: number;
  yawTorque: number;
}

/**
 * Compute longitudinal + lateral tire forces and yaw torque from the current dynamic state.
 * All inputs/outputs are in the car frame (fwd = (-sin h, -cos h), right = (cos h, -sin h)).
 *
 * @param vFwd          longitudinal velocity (m/s)
 * @param vRight        lateral velocity in the RIGHT basis (m/s)
 * @param yawRate       yaw rate (rad/s), positive = left turn
 * @param steerAngle    physical front wheel angle (rad), positive = left
 * @param maxFrontGripN front axle friction-circle radius (N)
 * @param maxRearGripN  rear axle friction-circle radius (N)
 * @param peakSlipRad   slip angle at peak grip for this surface (rad)
 * @param fxFrontDrive  front longitudinal force demand (N)
 * @param fxRearDrive   rear longitudinal force demand (N)
 * @param geo           vehicle geometry parameters
 * @param out           pre-allocated scratch output object
 * @param lonDriveCap   max fraction of axle grip allocated to positive drive thrust (reserves lateral grip)
 */
export function solveAxleForces(
  vFwd: number,
  vRight: number,
  yawRate: number,
  steerAngle: number,
  maxFrontGripN: number,
  maxRearGripN: number,
  peakSlipRad: number,
  fxFrontDrive: number,
  fxRearDrive: number,
  geo: VehicleGeometry,
  out: AxleForces,
  lonDriveCap = 1.0
): AxleForces {
  const lf = geo.wheelbaseM * (1 - geo.frontWeightBias);
  const lr = geo.wheelbaseM * geo.frontWeightBias;

  // Velocity at each axle from body velocity + yaw rotation. With fwd=(-sin h, -cos h)
  // and right=(cos h, -sin h), positive yawRate turns LEFT, so front moves LEFT (-w*lf)
  // and rear swings RIGHT (+w*lr).
  const vLatFront = vRight - yawRate * lf;
  const vLatRear = vRight + yawRate * lr;

  // Steered front wheel frame (turned LEFT by delta > 0):
  //   f_w = cos(delta)*f - sin(delta)*r
  //   r_w = sin(delta)*f + cos(delta)*r
  const cosD = Math.cos(steerAngle);
  const sinD = Math.sin(steerAngle);
  const vWheelFwd = vFwd * cosD - vLatFront * sinD;
  const vWheelRight = vFwd * sinD + vLatFront * cosD;

  const alphaFront = Math.atan2(vWheelRight, Math.max(Math.abs(vWheelFwd), 2.5));
  const alphaRear = Math.atan2(vLatRear, Math.max(Math.abs(vFwd), 2.5));

  // Tire lateral force opposes slip (smooth through 0 because tireGrip(0) === 0).
  let fyFront = -Math.sign(alphaFront) * tireGrip(alphaFront, peakSlipRad) * maxFrontGripN;
  let fyRear = -Math.sign(alphaRear) * tireGrip(alphaRear, peakSlipRad) * maxRearGripN;

  // Reserve a portion of axle grip for cornering by capping positive drive thrust only;
  // braking remains able to use the full friction circle.
  let fxF = fxFrontDrive > 0 ? Math.min(fxFrontDrive, maxFrontGripN * lonDriveCap) : fxFrontDrive;
  let fxR = fxRearDrive > 0 ? Math.min(fxRearDrive, maxRearGripN * lonDriveCap) : fxRearDrive;

  // Combined friction circle: longitudinal demand consumes available lateral grip.
  let mag = Math.hypot(fxF, fyFront);
  if (mag > maxFrontGripN && mag > 1e-6) {
    const s = maxFrontGripN / mag;
    fxF *= s;
    fyFront *= s;
  }
  mag = Math.hypot(fxR, fyRear);
  if (mag > maxRearGripN && mag > 1e-6) {
    const s = maxRearGripN / mag;
    fxR *= s;
    fyRear *= s;
  }

  // Rotate front forces from wheel frame back into car frame:
  //   F = fxF * f_w + fyFront * r_w
  //     = (cosD * fxF + sinD * fyFront) * f + (-sinD * fxF + cosD * fyFront) * r
  // Check delta > 0 (left turn), pure cornering fyFront < 0:
  //   fxFront = +sinD * fyFront < 0 (scrub drag, NOT thrust)
  //   fyFrontCar = cosD * fyFront < 0 (pushes nose left)
  const fxFront = cosD * fxF + sinD * fyFront;
  const fyFrontCar = -sinD * fxF + cosD * fyFront;

  // Yaw torque around +Y (positive = LEFT turn):
  //   front (+lf * f) x (fyFrontCar * r) = -lf * fyFrontCar
  //   rear  (-lr * f) x (fyRear * r)     = +lr * fyRear
  out.fxFront = fxFront;
  out.fyFront = fyFrontCar;
  out.fxRear = fxR;
  out.fyRear = fyRear;
  out.alphaFront = alphaFront;
  out.alphaRear = alphaRear;
  out.frontWashout01 = THREE.MathUtils.clamp((Math.abs(alphaFront) - peakSlipRad) / 0.25, 0, 1);
  out.rearSlide01 = THREE.MathUtils.clamp((Math.abs(alphaRear) - peakSlipRad * 0.65) / 0.30, 0, 1);
  out.yawTorque = -lf * fyFrontCar + lr * fyRear;
  return out;
}

export function createAxleForces(): AxleForces {
  return {
    fxFront: 0, fyFront: 0, fxRear: 0, fyRear: 0,
    alphaFront: 0, alphaRear: 0,
    frontWashout01: 0, rearSlide01: 0, yawTorque: 0,
  };
}

/** Reuse this type declaration to avoid importing the whole CarSpec if needed. */
export type { CarSpec };
