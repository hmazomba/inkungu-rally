import * as THREE from 'three';
import { RoadSegment, SURFACE_PHYSICS } from '../geo/hogsbackGpkgLoader';
import { getSegmentSpawnPose } from '../geo/hogsbackGpkgLoader';
import { CarPhysicsState, FIXED_DT } from '../rally/physics';
import { StaticObstacleGrid } from '../rally/obstacles';
import { CarSpec, ControlInputs } from '../rally/types';
import {
  createNetworkSurfaceQuery,
  NetworkSurfaceQuery,
} from './FreeRoamNetworkMesh';

const GRAVITY = 9.81;
const _queryScratch: NetworkSurfaceQuery = createNetworkSurfaceQuery();

export function applyFreeRoamSpawn(state: CarPhysicsState, seg: RoadSegment): void {
  const pose = getSegmentSpawnPose(seg);
  state.pos.set(pose.x, pose.y + 0.08, pose.z);
  state.prevPos.copy(state.pos);
  state.vel.set(0, 0, 0);
  state.yaw = pose.yaw;
  state.prevYaw = pose.yaw;
  state.yawRate = 0;
  state.steerAngle = 0;
  state.prevSteerAngle = 0;
  state.pitch = 0;
  state.prevPitch = 0;
  state.roll = 0;
  state.prevRoll = 0;
  state.speedMs = 0;
  state.rpm = 1150;
  state.gear = 1;
  state.driftAngleDeg = 0;
  state.slipFactor = 0;
  state.isGrounded = true;
  state.verticalVelocity = 0;
  state.isOffRoad = false;
  state.offTrackWarning = false;
  state.surface = SURFACE_PHYSICS[seg.surface].fxSurface;
  state.elevationM = Math.round(520 + (pose.y / 134) * 780);
  state.impactShake = 0;
  state.terrainNormal.set(0, 1, 0);
}

/**
 * 120Hz free-roam vehicle dynamics over the real Hogsback OSM road graph.
 * Uses continuous polyline elevation interpolation (NO Raycaster) and applies
 * smooth 8m-blended lateralGrip and rollingDrag from the active road surface.
 */
export interface SurfaceQueryable {
  querySurfaceAt(x: number, z: number, out: NetworkSurfaceQuery): NetworkSurfaceQuery;
}

export function stepFreeRoamPhysics120Hz(
  state: CarPhysicsState,
  inputs: ControlInputs,
  networkMesh: SurfaceQueryable,
  dt: number,
  spec: CarSpec,
  wheelRadius = 0.31,
  solidColliders?: StaticObstacleGrid,
  onSolidImpact?: (impactSpeed: number) => void,
  outQuery: NetworkSurfaceQuery = _queryScratch
): NetworkSurfaceQuery {
  const clampedDt = Math.min(Math.max(dt, 0), FIXED_DT * 2);

  state.prevPos.copy(state.pos);
  state.prevYaw = state.yaw;
  state.prevPitch = state.pitch;
  state.prevRoll = state.roll;
  state.prevSteerAngle = state.steerAngle;

  const q = networkMesh.querySurfaceAt(state.pos.x, state.pos.z, outQuery);
  state.surface = SURFACE_PHYSICS[q.surface].fxSurface;
  state.offTrackWarning = !q.onRoad;
  state.isOffRoad = !q.onRoad;

  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;

  const vFwd = state.vel.x * fwdX + state.vel.z * fwdZ;
  const vLat = state.vel.x * rightX + state.vel.z * rightZ;
  const absSpeed = Math.hypot(vFwd, vLat);
  const topSpeedMs = spec.topSpeedKmh / 3.6;
  const speedFrac = THREE.MathUtils.clamp(Math.abs(vFwd) / Math.max(1, topSpeedMs), 0, 1.05);

  // Smooth steering angle with gentle speed-sensitive authority
  const maxSteerRad = 0.56;
  const targetSteer = -inputs.steer * maxSteerRad * THREE.MathUtils.lerp(1.0, 0.58, THREE.MathUtils.clamp(absSpeed / 48, 0, 1));
  state.steerAngle += (targetSteer - state.steerAngle) * Math.min(1, clampedDt * 12);

  // Blended surface grip & rolling drag (smoothly interpolated across 8m joins)
  const surfGrip = q.lateralGrip * spec.lateralGrip;
  const offRoadPenalty = q.onRoad ? 1.0 : 0.78;
  const effectiveGrip = surfGrip * offRoadPenalty;
  const rollingDrag = q.rollingDrag * (q.onRoad ? 1.0 : 1.75);

  // Engine torque curve matching stage car specs
  let torqueNorm = spec.torqueLow;
  if (speedFrac < spec.torquePeakFrac) {
    const t = speedFrac / Math.max(0.05, spec.torquePeakFrac);
    torqueNorm = THREE.MathUtils.lerp(spec.torqueLow, spec.torquePeak, t);
  } else {
    const t = (speedFrac - spec.torquePeakFrac) / Math.max(0.05, 1 - spec.torquePeakFrac);
    torqueNorm = THREE.MathUtils.lerp(spec.torquePeak, spec.torqueHigh, THREE.MathUtils.clamp(t, 0, 1));
  }

  let longAccel = 0;
  if (inputs.throttle > 0) {
    const tractionFactor =
      spec.drivetrain === 'AWD'
        ? Math.min(1.08, effectiveGrip * 0.96)
        : Math.min(0.96, effectiveGrip * 0.84);
    longAccel += inputs.throttle * spec.accel * torqueNorm * tractionFactor;
  }
  if (inputs.brake > 0) {
    if (vFwd > 0.8) {
      longAccel -= inputs.brake * spec.brakeForce * Math.min(1.1, effectiveGrip * 0.92);
    } else {
      longAccel -= inputs.brake * spec.reverseAccel * 0.65;
    }
  }
  if (inputs.handbrake) {
    longAccel -= Math.sign(vFwd) * 9.5;
  }

  // Realistic rolling resistance + quadratic aero drag (matches classic R345 physics.ts — no 12x aero wall)
  const rollSpeedRamp = THREE.MathUtils.clamp(Math.abs(vFwd) / 2.5, 0, 1);
  const rollRes = rollingDrag * (q.surface === 'wet_mud' ? 42.0 : 24.0) * rollSpeedRamp;
  const aeroDrag = vFwd * Math.abs(vFwd) * spec.aeroDrag;
  longAccel -= Math.sign(vFwd) * rollRes + aeroDrag;

  // Yaw response with natural handbrake & surface-scaled slip
  const steerDir = vFwd >= -0.2 ? 1 : -1;
  const speedTurnRamp = THREE.MathUtils.smoothstep(absSpeed, 0.35, 6.5);
  const handbrakeYaw = inputs.handbrake ? spec.driftYawBoost : 1.0;
  const targetYawRate =
    state.steerAngle * spec.turnRate * steerDir * speedTurnRamp * handbrakeYaw * THREE.MathUtils.clamp(0.75 + effectiveGrip * 0.28, 0.72, 1.18);
  state.yawRate += (targetYawRate - state.yawRate) * Math.min(1, clampedDt * 10.5);
  state.yaw += state.yawRate * clampedDt;

  const latFriction = -vLat * (inputs.handbrake ? 2.15 : 6.1 * effectiveGrip);
  const newFwd = THREE.MathUtils.clamp(vFwd + longAccel * clampedDt, -14, topSpeedMs * 1.04);
  const newLat = vLat + latFriction * clampedDt;

  state.vel.x = fwdX * newFwd + rightX * newLat;
  state.vel.z = fwdZ * newFwd + rightZ * newLat;

  state.pos.x += state.vel.x * clampedDt;
  state.pos.z += state.vel.z * clampedDt;

  // Resolve against solid scenery using exact car OBB
  const nSin = Math.sin(state.yaw);
  const nCos = Math.cos(state.yaw);
  const impact =
    solidColliders?.resolve(
      state.pos,
      state.vel,
      -nSin,
      -nCos,
      spec.colliderHalfWidth,
      spec.colliderHalfLength
    ) ?? 0;
  if (impact > 0) {
    onSolidImpact?.(impact);
    state.impactShake = Math.min(0.8, Math.max(state.impactShake, 0.22 + impact / 28));
  }

  // Continuous segment elevation interpolation (zero Raycaster)
  const postQ = networkMesh.querySurfaceAt(state.pos.x, state.pos.z, outQuery);
  const targetY = postQ.groundY + 0.05;
  if (state.pos.y <= targetY + 0.08 && state.verticalVelocity <= 0.1) {
    state.pos.y = targetY;
    state.verticalVelocity = 0;
    state.isGrounded = true;
  } else {
    state.verticalVelocity -= GRAVITY * clampedDt;
    state.pos.y += state.verticalVelocity * clampedDt;
    if (state.pos.y < targetY) {
      state.pos.y = targetY;
      state.verticalVelocity = 0;
      state.isGrounded = true;
    } else {
      state.isGrounded = false;
    }
  }

  state.speedMs = Math.hypot(state.vel.x, state.vel.z);
  state.topSpeedKmh = Math.max(state.topSpeedKmh, state.speedMs * 3.6);
  const slipRad = state.speedMs > 1.2 ? Math.atan2(Math.abs(newLat), Math.abs(newFwd) + 0.5) : 0;
  state.driftAngleDeg = THREE.MathUtils.radToDeg(slipRad);
  state.slipFactor = THREE.MathUtils.clamp((state.driftAngleDeg - 4) / 28, 0, 1);

  // Close-ratio gearbox & RPM readout
  const gCount = spec.gearCount;
  const gFrac = THREE.MathUtils.clamp(state.speedMs / Math.max(1, topSpeedMs), 0, 1);
  state.gear = Math.max(1, Math.min(gCount, 1 + Math.floor(gFrac * gCount * 0.99)));
  const gearMin = ((state.gear - 1) / gCount) * 0.85;
  const gearMax = (state.gear / gCount) * 1.02;
  const inGear = THREE.MathUtils.clamp((gFrac - gearMin) / Math.max(0.05, gearMax - gearMin), 0, 1);
  state.rpm = Math.round(1150 + inGear * (spec.redlineRpm - 1450));

  state.wheelSpin += (newFwd / Math.max(0.2, wheelRadius)) * clampedDt;
  state.elevationM = Math.round(520 + (state.pos.y / 134) * 780);
  state.impactShake = Math.max(0, state.impactShake - clampedDt * 2.1);

  // Subtle chassis pitch/roll from longitudinal accel & lateral slip
  const targetPitch = THREE.MathUtils.clamp(-longAccel * 0.004, -0.055, 0.055);
  const targetRoll = THREE.MathUtils.clamp(state.yawRate * state.speedMs * 0.0022, -0.06, 0.06);
  state.pitch += (targetPitch - state.pitch) * Math.min(1, clampedDt * 9);
  state.roll += (targetRoll - state.roll) * Math.min(1, clampedDt * 9);
  state.terrainNormal.set(0, 1, 0);

  return postQ;
}
