import * as THREE from 'three';
import type { CarPhysicsState } from './physics.ts';
import type { ControlInputs, StageZone, SurfaceType } from './types.ts';

export const REWIND_MAX_SECONDS = 10;
export const REWIND_SAMPLE_HZ = 30;
export const REWIND_SAMPLE_DT = 1 / REWIND_SAMPLE_HZ;
export const REWIND_MAX_SAMPLES = REWIND_MAX_SECONDS * REWIND_SAMPLE_HZ;
export const REWIND_SCRUB_SPEED = 1.8;

export interface RewindFrame {
  elapsedSec: number;
  posX: number;
  posY: number;
  posZ: number;
  velX: number;
  velY: number;
  velZ: number;
  verticalVelocity: number;
  isGrounded: boolean;
  chassisBounceY: number;
  chassisBounceVel: number;
  gravelShake: number;
  yaw: number;
  yawRate: number;
  steerAngle: number;
  wheelSpin: number;
  pitch: number;
  roll: number;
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
  terrainNormalX: number;
  terrainNormalY: number;
  terrainNormalZ: number;
  topSpeedKmh: number;
  camPosX: number;
  camPosY: number;
  camPosZ: number;
  camLookX: number;
  camLookY: number;
  camLookZ: number;
  cameraViewBlend: number;
  hoodBlend: number;
  fov: number;
  braking: boolean;
}

export function createEmptyRewindFrame(): RewindFrame {
  return {
    elapsedSec: 0,
    posX: 0,
    posY: 0,
    posZ: 0,
    velX: 0,
    velY: 0,
    velZ: 0,
    verticalVelocity: 0,
    isGrounded: true,
    chassisBounceY: 0,
    chassisBounceVel: 0,
    gravelShake: 0,
    yaw: 0,
    yawRate: 0,
    steerAngle: 0,
    wheelSpin: 0,
    pitch: 0,
    roll: 0,
    pitchVel: 0,
    rollVel: 0,
    rpm: 1150,
    gear: 1,
    speedMs: 0,
    driftAngleDeg: 0,
    slipFactor: 0,
    trackHintIdx: 0,
    distanceM: 0,
    elevationM: 520,
    zone: 'drift',
    surface: 'dry_clay',
    inSawmillArena: false,
    offTrackWarning: false,
    isOffRoad: false,
    terrainNormalX: 0,
    terrainNormalY: 1,
    terrainNormalZ: 0,
    topSpeedKmh: 0,
    camPosX: 0,
    camPosY: 0,
    camPosZ: 0,
    camLookX: 0,
    camLookY: 0,
    camLookZ: 0,
    cameraViewBlend: 0,
    hoodBlend: 0,
    fov: 58,
    braking: false,
  };
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

/**
 * Fixed-capacity, zero-GC ring buffer storing recent physics and camera snapshots
 * for smooth Forza/DiRT-style hold-to-rewind during live gameplay.
 */
export class RewindBuffer {
  private readonly slots: RewindFrame[];
  private readonly maxSamples: number;
  private start = 0; // Index of oldest valid slot
  private count = 0;
  private sampleAccum = 0;

  constructor(maxSamples = REWIND_MAX_SAMPLES) {
    this.maxSamples = maxSamples;
    this.slots = new Array<RewindFrame>(maxSamples);
    for (let i = 0; i < maxSamples; i++) {
      this.slots[i] = createEmptyRewindFrame();
    }
  }

  clear(): void {
    this.start = 0;
    this.count = 0;
    this.sampleAccum = 0;
  }

  getCount(): number {
    return this.count;
  }

  private slotAt(logicalIdx: number): RewindFrame {
    return this.slots[(this.start + logicalIdx) % this.maxSamples];
  }

  getOldestElapsed(): number {
    return this.count > 0 ? this.slotAt(0).elapsedSec : 0;
  }

  getNewestElapsed(): number {
    return this.count > 0 ? this.slotAt(this.count - 1).elapsedSec : 0;
  }

  getAvailableSeconds(): number {
    if (this.count < 2) return 0;
    return Math.max(0, this.getNewestElapsed() - this.getOldestElapsed());
  }

  record(
    elapsedSec: number,
    dt: number,
    carState: CarPhysicsState,
    camPos: THREE.Vector3,
    camLook: THREE.Vector3,
    cameraViewBlend: number,
    hoodBlend: number,
    fov: number,
    inputs: ControlInputs,
    force = false
  ): void {
    if (this.count > 0 && !force) {
      this.sampleAccum += dt;
      if (this.sampleAccum < REWIND_SAMPLE_DT) return;
      this.sampleAccum -= Math.floor(this.sampleAccum / REWIND_SAMPLE_DT) * REWIND_SAMPLE_DT;
    } else {
      this.sampleAccum = 0;
    }

    let slot: RewindFrame;
    if (this.count < this.maxSamples) {
      slot = this.slots[(this.start + this.count) % this.maxSamples];
      this.count++;
    } else {
      slot = this.slots[this.start];
      this.start = (this.start + 1) % this.maxSamples;
    }

    slot.elapsedSec = elapsedSec;
    slot.posX = carState.pos.x;
    slot.posY = carState.pos.y;
    slot.posZ = carState.pos.z;
    slot.velX = carState.vel.x;
    slot.velY = carState.vel.y;
    slot.velZ = carState.vel.z;
    slot.verticalVelocity = carState.verticalVelocity;
    slot.isGrounded = carState.isGrounded;
    slot.chassisBounceY = carState.chassisBounceY;
    slot.chassisBounceVel = carState.chassisBounceVel;
    slot.gravelShake = carState.gravelShake;
    slot.yaw = carState.yaw;
    slot.yawRate = carState.yawRate;
    slot.steerAngle = carState.steerAngle;
    slot.wheelSpin = carState.wheelSpin;
    slot.pitch = carState.pitch;
    slot.roll = carState.roll;
    slot.pitchVel = carState.pitchVel;
    slot.rollVel = carState.rollVel;
    slot.rpm = carState.rpm;
    slot.gear = carState.gear;
    slot.speedMs = carState.speedMs;
    slot.driftAngleDeg = carState.driftAngleDeg;
    slot.slipFactor = carState.slipFactor;
    slot.trackHintIdx = carState.trackHintIdx;
    slot.distanceM = carState.distanceM;
    slot.elevationM = carState.elevationM;
    slot.zone = carState.zone;
    slot.surface = carState.surface;
    slot.inSawmillArena = carState.inSawmillArena;
    slot.offTrackWarning = carState.offTrackWarning;
    slot.isOffRoad = carState.isOffRoad;
    slot.terrainNormalX = carState.terrainNormal.x;
    slot.terrainNormalY = carState.terrainNormal.y;
    slot.terrainNormalZ = carState.terrainNormal.z;
    slot.topSpeedKmh = carState.topSpeedKmh;
    slot.camPosX = camPos.x;
    slot.camPosY = camPos.y;
    slot.camPosZ = camPos.z;
    slot.camLookX = camLook.x;
    slot.camLookY = camLook.y;
    slot.camLookZ = camLook.z;
    slot.cameraViewBlend = cameraViewBlend;
    slot.hoodBlend = hoodBlend;
    slot.fov = fov;
    slot.braking = inputs.brake > 0.1 || inputs.handbrake;
  }

  sampleAt(targetElapsedSec: number, out: RewindFrame): boolean {
    if (this.count === 0) return false;
    const first = this.slotAt(0);
    if (this.count === 1 || targetElapsedSec <= first.elapsedSec) {
      Object.assign(out, first);
      return true;
    }
    const last = this.slotAt(this.count - 1);
    if (targetElapsedSec >= last.elapsedSec) {
      Object.assign(out, last);
      return true;
    }

    let lo = 0;
    let hi = this.count - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.slotAt(mid).elapsedSec <= targetElapsedSec) lo = mid;
      else hi = mid;
    }

    const a = this.slotAt(lo);
    const b = this.slotAt(hi);
    const span = b.elapsedSec - a.elapsedSec;
    const f = span > 1e-6 ? THREE.MathUtils.clamp((targetElapsedSec - a.elapsedSec) / span, 0, 1) : 0;
    const pick = f < 0.5 ? a : b;

    out.elapsedSec = THREE.MathUtils.lerp(a.elapsedSec, b.elapsedSec, f);
    out.posX = THREE.MathUtils.lerp(a.posX, b.posX, f);
    out.posY = THREE.MathUtils.lerp(a.posY, b.posY, f);
    out.posZ = THREE.MathUtils.lerp(a.posZ, b.posZ, f);
    out.velX = THREE.MathUtils.lerp(a.velX, b.velX, f);
    out.velY = THREE.MathUtils.lerp(a.velY, b.velY, f);
    out.velZ = THREE.MathUtils.lerp(a.velZ, b.velZ, f);
    out.verticalVelocity = THREE.MathUtils.lerp(a.verticalVelocity, b.verticalVelocity, f);
    out.isGrounded = pick.isGrounded;
    out.chassisBounceY = THREE.MathUtils.lerp(a.chassisBounceY, b.chassisBounceY, f);
    out.chassisBounceVel = THREE.MathUtils.lerp(a.chassisBounceVel, b.chassisBounceVel, f);
    out.gravelShake = THREE.MathUtils.lerp(a.gravelShake, b.gravelShake, f);
    out.yaw = lerpAngle(a.yaw, b.yaw, f);
    out.yawRate = THREE.MathUtils.lerp(a.yawRate, b.yawRate, f);
    out.steerAngle = THREE.MathUtils.lerp(a.steerAngle, b.steerAngle, f);
    out.wheelSpin = THREE.MathUtils.lerp(a.wheelSpin, b.wheelSpin, f);
    out.pitch = lerpAngle(a.pitch, b.pitch, f);
    out.roll = lerpAngle(a.roll, b.roll, f);
    out.pitchVel = THREE.MathUtils.lerp(a.pitchVel, b.pitchVel, f);
    out.rollVel = THREE.MathUtils.lerp(a.rollVel, b.rollVel, f);
    out.rpm = THREE.MathUtils.lerp(a.rpm, b.rpm, f);
    out.gear = pick.gear;
    out.speedMs = THREE.MathUtils.lerp(a.speedMs, b.speedMs, f);
    out.driftAngleDeg = THREE.MathUtils.lerp(a.driftAngleDeg, b.driftAngleDeg, f);
    out.slipFactor = THREE.MathUtils.lerp(a.slipFactor, b.slipFactor, f);
    out.trackHintIdx = pick.trackHintIdx;
    out.distanceM = THREE.MathUtils.lerp(a.distanceM, b.distanceM, f);
    out.elevationM = Math.round(THREE.MathUtils.lerp(a.elevationM, b.elevationM, f));
    out.zone = pick.zone;
    out.surface = pick.surface;
    out.inSawmillArena = pick.inSawmillArena;
    out.offTrackWarning = pick.offTrackWarning;
    out.isOffRoad = pick.isOffRoad;
    out.terrainNormalX = THREE.MathUtils.lerp(a.terrainNormalX, b.terrainNormalX, f);
    out.terrainNormalY = THREE.MathUtils.lerp(a.terrainNormalY, b.terrainNormalY, f);
    out.terrainNormalZ = THREE.MathUtils.lerp(a.terrainNormalZ, b.terrainNormalZ, f);
    out.topSpeedKmh = pick.topSpeedKmh;
    out.camPosX = THREE.MathUtils.lerp(a.camPosX, b.camPosX, f);
    out.camPosY = THREE.MathUtils.lerp(a.camPosY, b.camPosY, f);
    out.camPosZ = THREE.MathUtils.lerp(a.camPosZ, b.camPosZ, f);
    out.camLookX = THREE.MathUtils.lerp(a.camLookX, b.camLookX, f);
    out.camLookY = THREE.MathUtils.lerp(a.camLookY, b.camLookY, f);
    out.camLookZ = THREE.MathUtils.lerp(a.camLookZ, b.camLookZ, f);
    out.cameraViewBlend = THREE.MathUtils.lerp(a.cameraViewBlend, b.cameraViewBlend, f);
    out.hoodBlend = THREE.MathUtils.lerp(a.hoodBlend, b.hoodBlend, f);
    out.fov = THREE.MathUtils.lerp(a.fov, b.fov, f);
    out.braking = pick.braking;
    return true;
  }

  /** Discard all buffered frames newer than targetElapsedSec when resuming from a rewind. */
  truncateAfter(targetElapsedSec: number): void {
    while (this.count > 1 && this.slotAt(this.count - 1).elapsedSec > targetElapsedSec + 1e-4) {
      this.count--;
    }
    this.sampleAccum = 0;
  }

  applyToState(
    frame: RewindFrame,
    carState: CarPhysicsState,
    camPos: THREE.Vector3,
    camLook: THREE.Vector3
  ): void {
    carState.pos.set(frame.posX, frame.posY, frame.posZ);
    carState.prevPos.copy(carState.pos);
    carState.vel.set(frame.velX, frame.velY, frame.velZ);
    carState.verticalVelocity = frame.verticalVelocity;
    carState.isGrounded = frame.isGrounded;
    carState.chassisBounceY = frame.chassisBounceY;
    carState.prevChassisBounceY = frame.chassisBounceY;
    carState.chassisBounceVel = frame.chassisBounceVel;
    carState.gravelShake = frame.gravelShake;
    carState.yaw = frame.yaw;
    carState.prevYaw = frame.yaw;
    carState.yawRate = frame.yawRate;
    carState.steerAngle = frame.steerAngle;
    carState.prevSteerAngle = frame.steerAngle;
    carState.wheelSpin = frame.wheelSpin;
    carState.prevWheelSpin = frame.wheelSpin;
    carState.pitch = frame.pitch;
    carState.prevPitch = frame.pitch;
    carState.roll = frame.roll;
    carState.prevRoll = frame.roll;
    carState.pitchVel = frame.pitchVel;
    carState.rollVel = frame.rollVel;
    carState.rpm = frame.rpm;
    carState.gear = frame.gear;
    carState.speedMs = frame.speedMs;
    carState.driftAngleDeg = frame.driftAngleDeg;
    carState.slipFactor = frame.slipFactor;
    carState.trackHintIdx = frame.trackHintIdx;
    carState.distanceM = frame.distanceM;
    carState.elevationM = frame.elevationM;
    carState.zone = frame.zone;
    carState.surface = frame.surface;
    carState.inSawmillArena = frame.inSawmillArena;
    carState.offTrackWarning = frame.offTrackWarning;
    carState.isOffRoad = frame.isOffRoad;
    carState.terrainNormal.set(frame.terrainNormalX, frame.terrainNormalY, frame.terrainNormalZ);
    if (carState.terrainNormal.lengthSq() > 1e-6) {
      carState.terrainNormal.normalize();
    } else {
      carState.terrainNormal.set(0, 1, 0);
    }
    carState.impactShake = 0;
    carState.hitstopTimer = 0;
    carState.topSpeedKmh = frame.topSpeedKmh;

    camPos.set(frame.camPosX, frame.camPosY, frame.camPosZ);
    camLook.set(frame.camLookX, frame.camLookY, frame.camLookZ);
  }
}
