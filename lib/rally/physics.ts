import * as THREE from 'three';
import { PACE_NOTES, RallyTrack, SAWMILL_CENTER, SAWMILL_RADIUS, STAGE_TOTAL_METERS } from './trackSpline';
import { CAR_SPECS, CarSpec, ControlInputs, PaceNote, StageZone, SurfaceType } from './types';
import type { SolidCollider } from './worldBuilder';

export const FIXED_DT = 1 / 120;
const GROUND_SNAP_HYSTERESIS = 0.04; // 0.04m ground-snap hysteresis
const GRAVITY = 18.0;
const ROAD_SURFACE_OFFSET = 0.112; // Matches road center ribbon (+0.11m) so tires min.y=0 sit flush

// Critically damped suspension constants: damping = 2 * sqrt(stiffness)
const CHASSIS_SPRING_K = 180;
const CHASSIS_SPRING_DAMPING = 2 * Math.sqrt(CHASSIS_SPRING_K);
const ATTITUDE_SPRING_K = 90;
const ATTITUDE_SPRING_DAMPING = 2 * Math.sqrt(ATTITUDE_SPRING_K);

export interface CarPhysicsState {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  verticalVelocity: number;
  isGrounded: boolean;
  chassisBounceY: number;
  prevChassisBounceY: number;
  chassisBounceVel: number;
  yaw: number;
  prevYaw: number;
  yawRate: number;
  steerAngle: number;
  prevSteerAngle: number;
  wheelSpin: number;
  prevWheelSpin: number;
  pitch: number;
  prevPitch: number;
  roll: number;
  prevRoll: number;
  pitchVel: number;
  rollVel: number;
  rpm: number;
  gear: number;
  speedMs: number;
  driftAngleDeg: number;
  slipFactor: number;
  trackHintIdx: number;
  distanceM: number;
  elevationM: number;
  zone: StageZone;
  surface: SurfaceType;
  inSawmillArena: boolean;
  offTrackWarning: boolean;
  isOffRoad: boolean;
  terrainNormal: THREE.Vector3;
  impactShake: number;
  hitstopTimer: number;
  gymkhanaScore: number;
  gymkhanaAngleAccum: number;
  prevSawmillAngle: number | null;
}

export interface RivalState {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  yaw: number;
  prevYaw: number;
  distanceM: number;
  lateralOffset: number;
  wheelSpin: number;
  prevWheelSpin: number;
  steerAngle: number;
  prevSteerAngle: number;
  pitch: number;
  prevPitch: number;
  roll: number;
  prevRoll: number;
  slipFactor: number;
}

interface BlendedSurfaceProps {
  lateralGrip: number;
  rollingDrag: number;
  visualRoughness: number;
}

const SURFACE_PROPS: Record<SurfaceType, BlendedSurfaceProps> = {
  dry_clay: { lateralGrip: 1.0, rollingDrag: 0.32, visualRoughness: 0.005 },
  water_drift: { lateralGrip: 0.74, rollingDrag: 0.88, visualRoughness: 0.002 },
  pine_needles: { lateralGrip: 0.72, rollingDrag: 0.39, visualRoughness: 0.004 },
  mossy_stone: { lateralGrip: 0.86, rollingDrag: 0.34, visualRoughness: 0.008 },
};

/**
 * Smoothly blends lateralGrip, rollingDrag, and visualRoughness across surface boundaries
 * using THREE.MathUtils.smoothstep over 8m (+/-4m) transition zones — zero height steps.
 */
function sampleBlendedSurface(distanceM: number): BlendedSurfaceProps {
  const blend8m = (boundary: number) => THREE.MathUtils.smoothstep(distanceM, boundary - 4, boundary + 4);

  // Start in dry_clay
  let grip = SURFACE_PROPS.dry_clay.lateralGrip;
  let drag = SURFACE_PROPS.dry_clay.rollingDrag;
  let rough = SURFACE_PROPS.dry_clay.visualRoughness;

  if (distanceM < 300) {
    // dry_clay -> water_drift (156m) -> dry_clay (200m)
    const enterDrift = blend8m(156);
    const exitDrift = blend8m(200);
    const wDrift = enterDrift * (1 - exitDrift);
    grip = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.lateralGrip, SURFACE_PROPS.water_drift.lateralGrip, wDrift);
    drag = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.rollingDrag, SURFACE_PROPS.water_drift.rollingDrag, wDrift);
    rough = THREE.MathUtils.lerp(
      SURFACE_PROPS.dry_clay.visualRoughness,
      SURFACE_PROPS.water_drift.visualRoughness,
      wDrift
    );
  } else {
    // dry_clay -> pine_needles (1860m) -> mossy_stone (2450m) -> pine_needles (2680m)
    const enterForest = blend8m(1860);
    const enterStone = blend8m(2450);
    const exitStone = blend8m(2680);
    const wStone = enterStone * (1 - exitStone);
    const wPine = enterForest * (1 - wStone);
    const wClay = 1 - enterForest;

    grip =
      wClay * SURFACE_PROPS.dry_clay.lateralGrip +
      wPine * SURFACE_PROPS.pine_needles.lateralGrip +
      wStone * SURFACE_PROPS.mossy_stone.lateralGrip;
    drag =
      wClay * SURFACE_PROPS.dry_clay.rollingDrag +
      wPine * SURFACE_PROPS.pine_needles.rollingDrag +
      wStone * SURFACE_PROPS.mossy_stone.rollingDrag;
    rough =
      wClay * SURFACE_PROPS.dry_clay.visualRoughness +
      wPine * SURFACE_PROPS.pine_needles.visualRoughness +
      wStone * SURFACE_PROPS.mossy_stone.visualRoughness;
  }

  return { lateralGrip: grip, rollingDrag: drag, visualRoughness: rough };
}

export function createInitialCarState(track: RallyTrack): CarPhysicsState {
  const start = track.getSampleAtDistance(12);
  const startPos = start.position.clone();
  startPos.y += ROAD_SURFACE_OFFSET;
  const startYaw = Math.atan2(-start.tangent.x, -start.tangent.z);
  return {
    pos: startPos,
    prevPos: startPos.clone(),
    vel: new THREE.Vector3(),
    verticalVelocity: 0,
    isGrounded: true,
    chassisBounceY: 0,
    prevChassisBounceY: 0,
    chassisBounceVel: 0,
    yaw: startYaw,
    prevYaw: startYaw,
    yawRate: 0,
    steerAngle: 0,
    prevSteerAngle: 0,
    wheelSpin: 0,
    prevWheelSpin: 0,
    pitch: 0,
    prevPitch: 0,
    roll: 0,
    prevRoll: 0,
    pitchVel: 0,
    rollVel: 0,
    rpm: 1150,
    gear: 1,
    speedMs: 0,
    driftAngleDeg: 0,
    slipFactor: 0,
    trackHintIdx: 2,
    distanceM: start.distance,
    elevationM: start.elevationM,
    zone: start.zone,
    surface: start.surface,
    inSawmillArena: false,
    offTrackWarning: false,
    isOffRoad: false,
    terrainNormal: new THREE.Vector3(0, 1, 0),
    impactShake: 0,
    hitstopTimer: 0,
    gymkhanaScore: 0,
    gymkhanaAngleAccum: 0,
    prevSawmillAngle: null,
  };
}

export function createInitialRivalState(track: RallyTrack): RivalState {
  const start = track.getSampleAtDistance(28);
  const pos = start.position.clone().addScaledVector(start.right, 1.8);
  pos.y += ROAD_SURFACE_OFFSET;
  const yaw = Math.atan2(-start.tangent.x, -start.tangent.z);
  return {
    pos,
    prevPos: pos.clone(),
    yaw,
    prevYaw: yaw,
    distanceM: 28,
    lateralOffset: 1.8,
    wheelSpin: 0,
    prevWheelSpin: 0,
    steerAngle: 0,
    prevSteerAngle: 0,
    pitch: 0,
    prevPitch: 0,
    roll: 0,
    prevRoll: 0,
    slipFactor: 0,
  };
}

export function stepCarPhysics120Hz(
  state: CarPhysicsState,
  inputs: ControlInputs,
  track: RallyTrack,
  dt: number,
  spec: CarSpec = CAR_SPECS.brz,
  wheelRadius = 0.31,
  solidColliders: SolidCollider[] = []
): void {
  const clampedDt = Math.min(dt, 1 / 30);

  // Snapshot previous state for sub-step render interpolation
  state.prevPos.copy(state.pos);
  state.prevYaw = state.yaw;
  state.prevPitch = state.pitch;
  state.prevRoll = state.roll;
  state.prevChassisBounceY = state.chassisBounceY;
  state.prevSteerAngle = state.steerAngle;
  state.prevWheelSpin = state.wheelSpin;

  if (state.hitstopTimer > 0) {
    state.hitstopTimer = Math.max(0, state.hitstopTimer - clampedDt);
    return;
  }

  state.impactShake = Math.max(0, state.impactShake - clampedDt * 3.5);

  const proj = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
  state.trackHintIdx = proj.index;
  state.distanceM = proj.sample.distance;
  state.elevationM = proj.sample.elevationM;
  state.zone = proj.sample.zone;
  state.surface = proj.sample.surface;
  state.inSawmillArena = proj.inSawmillArena;

  // Smooth 8m surface property transitions, blending into heavy sand/grass off-road physics
  const roadSurf = sampleBlendedSurface(state.distanceM);
  const preHalfRoad = proj.sample.width * 0.5;
  const preOffRoadBlend = proj.inSawmillArena
    ? 0
    : THREE.MathUtils.smoothstep(Math.abs(proj.lateral), preHalfRoad, preHalfRoad + 1.4);
  const surf: BlendedSurfaceProps = {
    lateralGrip: THREE.MathUtils.lerp(roadSurf.lateralGrip, 0.80, preOffRoadBlend),
    rollingDrag: THREE.MathUtils.lerp(roadSurf.rollingDrag, 2.4, preOffRoadBlend),
    visualRoughness: THREE.MathUtils.lerp(roadSurf.visualRoughness, 0.022, preOffRoadBlend),
  };

  const sinY = Math.sin(state.yaw);
  const cosY = Math.cos(state.yaw);
  const fwdX = -sinY;
  const fwdZ = -cosY;
  const rightX = cosY;
  const rightZ = -sinY;

  const vFwd = state.vel.x * fwdX + state.vel.z * fwdZ;
  const vLat = state.vel.x * rightX + state.vel.z * rightZ;
  state.speedMs = Math.hypot(vFwd, vLat);

  const steerRatio = spec.turnRate / 2.35;
  const maxSteer =
    THREE.MathUtils.lerp(0.58, 0.31, THREE.MathUtils.clamp(state.speedMs / 44, 0, 1)) *
    THREE.MathUtils.clamp(steerRatio, 0.9, 1.18);
  const targetSteer = -inputs.steer * maxSteer;
  state.steerAngle = THREE.MathUtils.damp(state.steerAngle, targetSteer, 11.5, clampedDt);

  // Per-car torque curve (1.35x low-end punch for steep climbs -> 0.75x top-end, tapering cleanly at topSpeedKmh)
  const topSpeedMs = spec.topSpeedKmh / 3.6;
  const speedFrac = THREE.MathUtils.clamp(Math.abs(vFwd) / topSpeedMs, 0, 1.05);
  const torqueCurve = THREE.MathUtils.lerp(1.35, 0.75, THREE.MathUtils.clamp(speedFrac, 0, 1));
  const topEndFade = 1 - THREE.MathUtils.smoothstep(speedFrac, 0.9, 1.02);
  let longAccel = inputs.throttle * spec.accel * torqueCurve * topEndFade;

  if (inputs.brake > 0.05) {
    if (vFwd > 1.2) {
      longAccel -= inputs.brake * spec.brakeForce * surf.lateralGrip;
    } else {
      const revCap = spec.reverseAccel * 1.15;
      const revFade = vFwd < 0 ? 1 - THREE.MathUtils.smoothstep(Math.abs(vFwd) / revCap, 0.75, 1.0) : 1;
      longAccel -= inputs.brake * spec.reverseAccel * revFade;
    }
  }

  if (inputs.handbrake && state.speedMs > 1.0) {
    longAccel -= Math.sign(vFwd) * 9.5;
  }

  longAccel -= vFwd * (surf.rollingDrag * 0.48) + vFwd * Math.abs(vFwd) * 0.0022;

  const effectiveGrip = (inputs.handbrake ? surf.lateralGrip * 0.34 : surf.lateralGrip) * spec.lateralGrip;
  const yawGain = inputs.handbrake ? 5.3 * (spec.driftYawBoost / 1.75) : 4.0 * steerRatio;
  const steerYawDrive =
    state.steerAngle *
    THREE.MathUtils.clamp(state.speedMs / 5.2, 0, 1.38) *
    (vFwd >= -0.5 ? 1 : -1) *
    yawGain;

  const slipAngleRad = state.speedMs > 1.2 ? Math.atan2(vLat, Math.abs(vFwd) + 0.5) : 0;
  state.driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(slipAngleRad));

  const targetYawRate = steerYawDrive - slipAngleRad * (inputs.handbrake ? 0.65 : 1.55);
  state.yawRate = THREE.MathUtils.damp(state.yawRate, targetYawRate, inputs.handbrake ? 8.5 : 11.5, clampedDt);
  state.yaw += state.yawRate * clampedDt;

  // Smoothly ramp power-slide assist instead of snapping on/off
  const slideRamp = THREE.MathUtils.smoothstep(state.driftAngleDeg, 8, 24);
  const steerRamp = THREE.MathUtils.clamp(state.steerAngle * 3.5, -1, 1);
  const rwdOversteer = spec.drivetrain === 'RWD' ? 1 - inputs.throttle * Math.abs(steerRamp) * 0.18 : 1;
  const latFriction = -vLat * (inputs.handbrake ? 2.2 : 6.2 * effectiveGrip * rwdOversteer);
  const powerSlidePush = -inputs.throttle * slideRamp * steerRamp * 3.4 * spec.driftFactor;

  const newFwd = vFwd + longAccel * clampedDt;
  const newLat = vLat + (latFriction + powerSlidePush) * clampedDt;

  const nSin = Math.sin(state.yaw);
  const nCos = Math.cos(state.yaw);
  const nFwdX = -nSin;
  const nFwdZ = -nCos;
  const nRightX = nCos;
  const nRightZ = -nSin;

  state.vel.x = nFwdX * newFwd + nRightX * newLat;
  state.vel.z = nFwdZ * newFwd + nRightZ * newLat;

  state.pos.x += state.vel.x * clampedDt;
  state.pos.z += state.vel.z * clampedDt;

  // Continuous CatmullRomCurve3 + off-road terrain sampling (zero lateral boundary clamp)
  const postProj = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
  const halfRoad = postProj.sample.width * 0.5;
  const absLat = Math.abs(postProj.lateral);

  state.offTrackWarning = !postProj.inSawmillArena && absLat > halfRoad + 1.2;
  state.isOffRoad = state.offTrackWarning;

  // Solid collision check ONLY against tree trunks and buildings (+ Sawmill central log stack)
  const carRadius = 1.08;
  for (let i = 0; i < solidColliders.length; i++) {
    const col = solidColliders[i];
    const dx = state.pos.x - col.x;
    const dz = state.pos.z - col.z;
    if (Math.abs(dx) > 14 || Math.abs(dz) > 14) continue;

    if (col.kind === 'circle') {
      const minDist = col.radius + carRadius;
      const distSq = dx * dx + dz * dz;
      if (distSq < minDist * minDist && distSq > 0.0001) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const push = minDist - dist;
        state.pos.x += nx * push;
        state.pos.z += nz * push;
        const vn = state.vel.x * nx + state.vel.z * nz;
        if (vn < 0) {
          state.vel.x -= nx * vn * 1.25;
          state.vel.z -= nz * vn * 1.25;
          state.vel.multiplyScalar(0.76);
          state.impactShake = Math.min(0.75, Math.max(state.impactShake, 0.22 + Math.abs(vn) / 28));
        }
      }
    } else {
      // Oriented bounding box (buildings)
      const lx = dx * col.cosR - dz * col.sinR;
      const lz = dx * col.sinR + dz * col.cosR;
      const limX = col.halfW + carRadius;
      const limZ = col.halfD + carRadius;
      if (Math.abs(lx) < limX && Math.abs(lz) < limZ) {
        const penX = limX - Math.abs(lx);
        const penZ = limZ - Math.abs(lz);
        let pushLX = 0;
        let pushLZ = 0;
        if (penX < penZ) {
          pushLX = (lx >= 0 ? 1 : -1) * penX;
        } else {
          pushLZ = (lz >= 0 ? 1 : -1) * penZ;
        }
        const pushWX = pushLX * col.cosR + pushLZ * col.sinR;
        const pushWZ = -pushLX * col.sinR + pushLZ * col.cosR;
        state.pos.x += pushWX;
        state.pos.z += pushWZ;

        const pLen = Math.hypot(pushWX, pushWZ) || 1;
        const nx = pushWX / pLen;
        const nz = pushWZ / pLen;
        const vn = state.vel.x * nx + state.vel.z * nz;
        if (vn < 0) {
          state.vel.x -= nx * vn * 1.22;
          state.vel.z -= nz * vn * 1.22;
          state.vel.multiplyScalar(0.72);
          state.impactShake = Math.min(0.8, Math.max(state.impactShake, 0.25 + Math.abs(vn) / 26));
        }
      }
    }
  }

  if (postProj.inSawmillArena) {
    const dxS = state.pos.x - SAWMILL_CENTER.x;
    const dzS = state.pos.z - SAWMILL_CENTER.z;
    if (state.speedMs > 5.0 && state.driftAngleDeg > 14) {
      const angle = Math.atan2(dzS, dxS);
      if (state.prevSawmillAngle !== null) {
        let deltaA = angle - state.prevSawmillAngle;
        if (deltaA > Math.PI) deltaA -= Math.PI * 2;
        if (deltaA < -Math.PI) deltaA += Math.PI * 2;
        state.gymkhanaAngleAccum += Math.abs(deltaA);
        state.gymkhanaScore += Math.abs(deltaA) * 140;
      }
      state.prevSawmillAngle = angle;
    } else {
      state.prevSawmillAngle = Math.atan2(dzS, dxS);
    }
  } else {
    state.prevSawmillAngle = null;
  }

  // Continuous groundY & terrain normal: road spline inside roadHalfWidth, getTerrainSurface() off-road
  const curveGroundY = postProj.sample.position.y + ROAD_SURFACE_OFFSET;
  const distToSawmill = Math.hypot(state.pos.x - SAWMILL_CENTER.x, state.pos.z - SAWMILL_CENTER.z);
  const sawmillWeight = 1 - THREE.MathUtils.smoothstep(distToSawmill, SAWMILL_RADIUS - 8, SAWMILL_RADIUS);
  const offRoadBlend = postProj.inSawmillArena
    ? 0
    : THREE.MathUtils.smoothstep(absLat, halfRoad, halfRoad + 1.4);

  let groundY = THREE.MathUtils.lerp(curveGroundY, SAWMILL_CENTER.y + 0.048, sawmillWeight);
  if (offRoadBlend > 0.001) {
    const terrainY = track.getTerrainSurface(state.pos.x, state.pos.z, state.terrainNormal, state.trackHintIdx) + 0.08;
    groundY = THREE.MathUtils.lerp(groundY, terrainY, offRoadBlend);
    if (state.isGrounded) {
      // Slope gravity pull downhill when driving off-road on embankments/valleys
      state.vel.x += state.terrainNormal.x * GRAVITY * 0.55 * offRoadBlend * clampedDt;
      state.vel.z += state.terrainNormal.z * GRAVITY * 0.55 * offRoadBlend * clampedDt;
    }
  } else {
    state.terrainNormal.set(
      -postProj.sample.tangent.x * postProj.sample.tangent.y,
      1,
      -postProj.sample.tangent.z * postProj.sample.tangent.y
    ).normalize();
  }

  // 0.04m ground-snap hysteresis & zero bounce velocity reversal on landing
  if (state.isGrounded && state.pos.y - groundY <= GROUND_SNAP_HYSTERESIS) {
    state.pos.y = groundY;
    state.verticalVelocity = 0;
    state.isGrounded = true;
  } else {
    state.isGrounded = false;
    state.verticalVelocity -= GRAVITY * clampedDt;
    state.pos.y += state.verticalVelocity * clampedDt;

    if (state.pos.y <= groundY) {
      const landingSpeed = Math.abs(state.verticalVelocity);
      state.pos.y = groundY;
      state.verticalVelocity = 0; // Zero bounce velocity reversal
      state.isGrounded = true;
      // Feed impact energy into visual chassisMesh spring instead of bouncing physics root
      state.chassisBounceVel -= Math.min(0.42, landingSpeed * 0.045);
    }
  }

  // Critically damped visual chassis suspension (higher roughness off-road over grass/dirt)
  const speedRatio = THREE.MathUtils.clamp(state.speedMs / 24, 0, 1);
  const surfaceRoughTarget = state.isGrounded
    ? Math.sin(state.distanceM * 0.75 + state.pos.x * 0.9) * surf.visualRoughness * speedRatio
    : 0;
  const chassisAccel =
    (surfaceRoughTarget - state.chassisBounceY) * CHASSIS_SPRING_K -
    state.chassisBounceVel * CHASSIS_SPRING_DAMPING;
  state.chassisBounceVel += chassisAccel * clampedDt;
  state.chassisBounceY = THREE.MathUtils.clamp(state.chassisBounceY + state.chassisBounceVel * clampedDt, -0.09, 0.04);

  // Wheel rotation & critically damped attitude springs aligned with road/terrain slope
  state.wheelSpin += (vFwd / Math.max(0.22, wheelRadius)) * clampedDt;
  state.slipFactor = THREE.MathUtils.clamp(
    (state.driftAngleDeg / 38) * 0.85 + (inputs.handbrake && state.speedMs > 4 ? 0.55 : 0),
    0,
    1
  );

  const fwdAlign = nFwdX * postProj.sample.tangent.x + nFwdZ * postProj.sample.tangent.z;
  const roadSlopePitch = Math.asin(THREE.MathUtils.clamp(postProj.sample.tangent.y * fwdAlign, -0.35, 0.35));
  const terrainSlopePitch = Math.asin(
    THREE.MathUtils.clamp(-(nFwdX * state.terrainNormal.x + nFwdZ * state.terrainNormal.z), -0.45, 0.45)
  );
  const terrainSlopeRoll = Math.asin(
    THREE.MathUtils.clamp(-(nRightX * state.terrainNormal.x + nRightZ * state.terrainNormal.z), -0.45, 0.45)
  );

  const basePitch = THREE.MathUtils.lerp(roadSlopePitch, terrainSlopePitch, offRoadBlend);
  const baseRoll = THREE.MathUtils.lerp(0, terrainSlopeRoll, offRoadBlend);

  const targetPitch = basePitch + THREE.MathUtils.clamp(-longAccel * 0.0024, -0.055, 0.055);
  const targetRoll = baseRoll + THREE.MathUtils.clamp(state.yawRate * vFwd * 0.0022, -0.085, 0.085);

  state.pitchVel += ((targetPitch - state.pitch) * ATTITUDE_SPRING_K - state.pitchVel * ATTITUDE_SPRING_DAMPING) * clampedDt;
  state.rollVel += ((targetRoll - state.roll) * ATTITUDE_SPRING_K - state.rollVel * ATTITUDE_SPRING_DAMPING) * clampedDt;
  state.pitch += state.pitchVel * clampedDt;
  state.roll += state.rollVel * clampedDt;

  // 5-speed automatic rally gearbox & RPM scaled to each car's topSpeedKmh
  const kmh = state.speedMs * 3.6;
  const gearScale = spec.topSpeedKmh / 175;
  const gearThresholds = [0, 34 * gearScale, 64 * gearScale, 96 * gearScale, 128 * gearScale, spec.topSpeedKmh + 8];
  let g = 1;
  for (let i = 1; i <= 5; i++) {
    if (kmh >= gearThresholds[i - 1]) g = i;
  }
  state.gear = g;
  const low = gearThresholds[g - 1];
  const high = gearThresholds[g];
  const gearFrac = THREE.MathUtils.clamp((kmh - low) / Math.max(1, high - low), 0, 1);
  const targetRpm = 1400 + gearFrac * 5600 + state.slipFactor * 950;
  state.rpm = THREE.MathUtils.damp(state.rpm, targetRpm, 14, clampedDt);
}

export function stepRivalAI(
  rival: RivalState,
  playerDistanceM: number,
  track: RallyTrack,
  dt: number
): void {
  const clampedDt = Math.min(dt, 1 / 30);

  // Snapshot previous state for sub-step render interpolation
  rival.prevPos.copy(rival.pos);
  rival.prevYaw = rival.yaw;
  rival.prevWheelSpin = rival.wheelSpin;
  rival.prevSteerAngle = rival.steerAngle;
  rival.prevPitch = rival.pitch;
  rival.prevRoll = rival.roll;

  const targetSample = track.getSampleAtDistance(rival.distanceM);
  const curvatureSlow = THREE.MathUtils.clamp(1 - targetSample.curvature * 9.5, 0.64, 1.0);
  const baseSpeed = 28.5 * curvatureSlow;
  const gap = playerDistanceM - rival.distanceM;
  const catchup = THREE.MathUtils.clamp(gap * 0.24, -4.0, 10.5);
  const speedMs = Math.max(15, baseSpeed + catchup);

  // Convert world m/s into stage distance meters/sec using spline world-to-stage ratio (~1.72x)
  const stageScale = STAGE_TOTAL_METERS / Math.max(1, track.totalWorldLength);
  rival.distanceM = Math.min(STAGE_TOTAL_METERS - 8, rival.distanceM + speedMs * stageScale * clampedDt);
  const tCont = THREE.MathUtils.clamp(rival.distanceM / STAGE_TOTAL_METERS, 0, 1);
  const curvePos = track.curve.getPointAt(tCont);
  const curveTan = track.curve.getTangentAt(tCont).normalize();
  const curveRight = new THREE.Vector3(-curveTan.z, 0, curveTan.x).normalize();

  const desiredLat = Math.sin(rival.distanceM * 0.015) * 1.9;
  rival.lateralOffset = THREE.MathUtils.damp(rival.lateralOffset, desiredLat, 3, clampedDt);

  rival.pos.copy(curvePos).addScaledVector(curveRight, rival.lateralOffset);
  rival.pos.y += ROAD_SURFACE_OFFSET;
  const desiredYaw = Math.atan2(-curveTan.x, -curveTan.z);

  let diff = desiredYaw - rival.yaw;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  rival.yaw += diff * Math.min(1, clampedDt * 7);

  rival.wheelSpin += (speedMs / 0.34) * clampedDt;
  rival.steerAngle = THREE.MathUtils.clamp(diff * 1.4, -0.45, 0.45);
  rival.slipFactor = THREE.MathUtils.clamp(Math.abs(diff) * 2.2, 0, 0.85);
  rival.pitch = THREE.MathUtils.damp(rival.pitch, Math.asin(THREE.MathUtils.clamp(curveTan.y, -0.35, 0.35)), 10, clampedDt);
  rival.roll = THREE.MathUtils.damp(rival.roll, -diff * 0.18, 8, clampedDt);
}

export function getActivePaceNote(distanceM: number): PaceNote {
  let active = PACE_NOTES[0];
  for (let i = 0; i < PACE_NOTES.length; i++) {
    if (distanceM >= PACE_NOTES[i].triggerDist) {
      active = PACE_NOTES[i];
    }
  }
  return active;
}
