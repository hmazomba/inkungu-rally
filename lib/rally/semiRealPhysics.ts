import * as THREE from 'three';
import type { CarSpec, VehicleId } from './types';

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
    wheelbaseM: 2.57, frontWeightBias: 0.52, cgHeightM: 0.42,
    yawInertiaKgM2: 1800, awdFrontTorque: 0.0, rearGripBias: 0.88,
  },
  alfa155: {
    wheelbaseM: 2.54, frontWeightBias: 0.53, cgHeightM: 0.44,
    yawInertiaKgM2: 2000, awdFrontTorque: 0.42, rearGripBias: 0.94,
  },
  hoonicorn: {
    wheelbaseM: 2.72, frontWeightBias: 0.51, cgHeightM: 0.45,
    yawInertiaKgM2: 2400, awdFrontTorque: 0.38, rearGripBias: 0.82,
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
 * Compute lateral tire forces and yaw torque from the current dynamic state.
 * All inputs/outputs are in the car frame (x forward, y right) described above.
 *
 * @param vFwd    longitudinal velocity (m/s)
 * @param vRight  lateral velocity in the RIGHT basis (m/s)
 * @param yawRate yaw rate (rad/s), positive = left turn
 * @param steerAngle physical front wheel angle (rad), positive = left
 * @param maxFrontGripN front axle friction-circle radius (N)
 * @param maxRearGripN  rear axle friction-circle radius (N)
 * @param peakSlipRad   slip angle at peak grip for this surface (rad)
 * @param fxFrontDrive front longitudinal force demand (N)
 * @param fxRearDrive  rear longitudinal force demand (N)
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
  out: AxleForces
): AxleForces {
  const lf = geo.wheelbaseM * (1 - geo.frontWeightBias);
  const lr = geo.wheelbaseM * geo.frontWeightBias;

  // Velocity at each axle from body velocity + yaw rotation. In the right-positive
  // lateral basis, a positive (left-turn) yaw rate gives the front axle a rightward
  // velocity component, hence +w*lf at the front and -w*lr at the rear.
  const vLatFront = vRight - yawRate * lf;
  const vLatRear = vRight + yawRate * lr;

  // Steered front wheel frame: wf = cos(delta)*fwd - sin(delta)*right? Actually
  // with fwd=-Z, right=+X at h=0, a left turn (delta>0) rotates fwd toward -X.
  // The wheel's right axis is r_w = cos(delta)*right + sin(delta)*fwd.
  // Slip angle positive means velocity toward the wheel's right side.
  const cosD = Math.cos(steerAngle);
  const sinD = Math.sin(steerAngle);
  const vWheelFwd = vFwd * cosD - vLatFront * sinD;
  const vWheelRight = vFwd * sinD + vLatFront * cosD;

  const alphaFront = Math.atan2(vWheelRight, Math.max(Math.abs(vWheelFwd), 2.5));
  const alphaRear = Math.atan2(vLatRear, Math.max(Math.abs(vFwd), 2.5));

  // Tire force opposes slip. tireGrip returns a magnitude; the sign must come
  // from the slip angle itself, otherwise left and right slip collapse onto the
  // same force direction and the car cannot steer.
  let fyFront = -Math.sign(alphaFront) * tireGrip(alphaFront, peakSlipRad) * maxFrontGripN;
  let fyRear = -Math.sign(alphaRear) * tireGrip(alphaRear, peakSlipRad) * maxRearGripN;
  let fxF = fxFrontDrive;
  let fxR = fxRearDrive;

  // Friction circle: longitudinal demand consumes lateral grip.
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

  // Rotate front forces from wheel frame back into car frame. Since the wheel
  // frame is the car frame rotated by delta, the inverse rotation is:
  //   fwd = cos(delta)*wheelFwd - sin(delta)*wheelRight? Let's verify with delta=0:
  //   fxFront = fxF, fyFront = fyF. Good. With delta>0 (left), a pure lateral
  //   wheel force to wheel-left (fyF<0) should push the car left (fy<0), so
  //   fy = cos(delta)*fyF is correct; the longitudinal component from that
  //   force is fx = -sin(delta)*fyF, i.e. negative (drag) for a left turn.
  const fxFront = cosD * fxF - sinD * fyFront;
  const fyFrontCar = sinD * fxF + cosD * fyFront;

  // Yaw torque: front axle is at +lf forward. A rightward front force (+fy)
  // yaws the car RIGHT (negative w), so torque = -lf*fyFront.
  // Rear axle is at -lr forward. A rightward rear force (+fy) yaws LEFT (+w),
  // so torque contribution = +lr*fyRear.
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
