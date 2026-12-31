import * as THREE from 'three';
import { RallyTrack, STAGE_TOTAL_METERS } from './trackSpline.ts';
import { CAR_SPECS, ControlInputs, VehicleId } from './types.ts';
import type { CarPhysicsState, AnyRallyTrack } from './physics.ts';

export type ReplayCameraAngle = 'director' | 'trackside' | 'heli' | 'low' | 'hood';
export type ResolvedReplayShot = 'trackside' | 'heli' | 'low' | 'hood';
export type ReplayPlaybackSpeed = 0.25 | 0.5 | 1 | 2;

export const REPLAY_SAMPLE_HZ = 15;
export const REPLAY_SAMPLE_DT = 1 / REPLAY_SAMPLE_HZ;
export const REPLAY_STRIDE = 15;
export const REPLAY_VERSION = 1;
export const BEST_REPLAY_STORAGE_KEY = 'a2h_best_replay_v1';

export const REPLAY_CAMERA_MODES: readonly { id: ReplayCameraAngle; label: string }[] = [
  { id: 'director', label: 'Auto TV' },
  { id: 'trackside', label: 'Trackside' },
  { id: 'heli', label: 'Heli' },
  { id: 'low', label: 'Low' },
  { id: 'hood', label: 'Hood' },
];

export const REPLAY_SPEEDS: readonly ReplayPlaybackSpeed[] = [0.25, 0.5, 1, 2];

export interface ReplayRecording {
  version: number;
  vehicleId: VehicleId;
  totalTimeSec: number;
  topSpeedKmh: number;
  distanceM: number;
  recordedAt: number;
  sampleDt: number;
  stride: number;
  /** Flat array of length N * REPLAY_STRIDE: [t, x, y, z, yaw, pitch, roll, steerAngle, wheelSpin, speedMs, rpm, gear, slipFactor, throttle, distanceM] */
  data: number[];
}

export interface ReplayMeta {
  vehicleId: VehicleId;
  vehicleName: string;
  totalTimeSec: number;
  topSpeedKmh: number;
  distanceM: number;
  recordedAt: number;
  isBest: boolean;
}

export interface ReplaySample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  steerAngle: number;
  wheelSpin: number;
  speedMs: number;
  rpm: number;
  gear: number;
  slipFactor: number;
  throttle: number;
  distanceM: number;
}

export interface ReplayTelemetry {
  timeSec: number;
  durationSec: number;
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number;
  distanceM: number;
  totalDistanceM: number;
  elevationM: number;
  progress: number;
  mistLevel: number;
  atmosphereLabel: string;
  surfaceLabel: string;
  zoneLabel: string;
  activeShot: ResolvedReplayShot;
  shotLabel: string;
}

const SHOT_LABELS: Record<ResolvedReplayShot, string> = {
  trackside: 'TRACKSIDE PAN',
  heli: 'HELICOPTER CAM',
  low: 'LOW ACTION CHASE',
  hood: 'ONBOARD HOOD',
};

export function getReplayShotLabel(shot: ResolvedReplayShot): string {
  return SHOT_LABELS[shot];
}

export function getNextReplayCameraAngle(current: ReplayCameraAngle): ReplayCameraAngle {
  const idx = REPLAY_CAMERA_MODES.findIndex((m) => m.id === current);
  return REPLAY_CAMERA_MODES[(idx + 1) % REPLAY_CAMERA_MODES.length].id;
}

export function createEmptyReplaySample(): ReplaySample {
  return {
    t: 0,
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    pitch: 0,
    roll: 0,
    steerAngle: 0,
    wheelSpin: 0,
    speedMs: 0,
    rpm: 1150,
    gear: 1,
    slipFactor: 0,
    throttle: 0,
    distanceM: 0,
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function lerpAngle(a: number, b: number, t: number): number {
  let diff = b - a;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  return a + diff * t;
}

export class ReplayRecorder {
  private vehicleId: VehicleId = 'brz';
  private data: number[] = [];
  private nextSampleTime = 0;
  private active = false;

  start(vehicleId: VehicleId): void {
    this.vehicleId = vehicleId;
    this.data = [];
    this.nextSampleTime = 0;
    this.active = true;
  }

  stop(): void {
    this.active = false;
  }

  getSampleCount(): number {
    return Math.floor(this.data.length / REPLAY_STRIDE);
  }

  record(elapsedSec: number, state: CarPhysicsState, inputs: ControlInputs, force = false): void {
    if (!this.active) return;
    if (!force && elapsedSec < this.nextSampleTime) return;
    this.data.push(
      round3(elapsedSec),
      round2(state.pos.x),
      round2(state.pos.y),
      round2(state.pos.z),
      round3(state.yaw),
      round3(state.pitch),
      round3(state.roll),
      round3(state.steerAngle),
      round2(state.wheelSpin),
      round2(state.speedMs),
      Math.round(state.rpm),
      state.gear,
      round3(state.slipFactor),
      round2(inputs.throttle),
      round2(state.distanceM)
    );
    if (!force) {
      while (this.nextSampleTime <= elapsedSec) {
        this.nextSampleTime += REPLAY_SAMPLE_DT;
      }
    }
  }

  truncateAfter(elapsedSec: number): void {
    while (this.data.length >= REPLAY_STRIDE) {
      const lastT = this.data[this.data.length - REPLAY_STRIDE];
      if (lastT > elapsedSec + 1e-4) {
        this.data.length -= REPLAY_STRIDE;
      } else {
        break;
      }
    }
    this.nextSampleTime = Math.max(0, elapsedSec + REPLAY_SAMPLE_DT);
  }

  finalize(
    totalTimeSec: number,
    topSpeedKmh: number,
    state: CarPhysicsState,
    inputs: ControlInputs
  ): ReplayRecording | null {
    if (!this.active) return null;
    this.record(totalTimeSec, state, inputs, true);
    this.active = false;
    const count = this.getSampleCount();
    if (count < 5 || totalTimeSec < 1) return null;
    return {
      version: REPLAY_VERSION,
      vehicleId: this.vehicleId,
      totalTimeSec: round3(totalTimeSec),
      topSpeedKmh: Math.round(topSpeedKmh),
      distanceM: round2(state.distanceM),
      recordedAt: Date.now(),
      sampleDt: REPLAY_SAMPLE_DT,
      stride: REPLAY_STRIDE,
      data: this.data.slice(),
    };
  }
}

export function sampleReplayAt(
  recording: ReplayRecording,
  timeSec: number,
  out: ReplaySample
): ReplaySample {
  const { data, stride } = recording;
  const count = Math.floor(data.length / stride);
  if (count <= 0) return out;

  const clampedT = THREE.MathUtils.clamp(timeSec, data[0], data[(count - 1) * stride]);

  let lo = 0;
  let hi = count - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (data[mid * stride] <= clampedT) lo = mid;
    else hi = mid;
  }

  const i0 = lo * stride;
  const i1 = hi * stride;
  const t0 = data[i0];
  const t1 = data[i1];
  const f = t1 > t0 ? THREE.MathUtils.clamp((clampedT - t0) / (t1 - t0), 0, 1) : 0;

  out.t = clampedT;
  out.x = THREE.MathUtils.lerp(data[i0 + 1], data[i1 + 1], f);
  out.y = THREE.MathUtils.lerp(data[i0 + 2], data[i1 + 2], f);
  out.z = THREE.MathUtils.lerp(data[i0 + 3], data[i1 + 3], f);
  out.yaw = lerpAngle(data[i0 + 4], data[i1 + 4], f);
  out.pitch = lerpAngle(data[i0 + 5], data[i1 + 5], f);
  out.roll = lerpAngle(data[i0 + 6], data[i1 + 6], f);
  out.steerAngle = THREE.MathUtils.lerp(data[i0 + 7], data[i1 + 7], f);
  out.wheelSpin = THREE.MathUtils.lerp(data[i0 + 8], data[i1 + 8], f);
  out.speedMs = THREE.MathUtils.lerp(data[i0 + 9], data[i1 + 9], f);
  out.rpm = THREE.MathUtils.lerp(data[i0 + 10], data[i1 + 10], f);
  out.gear = f < 0.5 ? data[i0 + 11] : data[i1 + 11];
  out.slipFactor = THREE.MathUtils.lerp(data[i0 + 12], data[i1 + 12], f);
  out.throttle = THREE.MathUtils.lerp(data[i0 + 13], data[i1 + 13], f);
  out.distanceM = THREE.MathUtils.lerp(data[i0 + 14], data[i1 + 14], f);
  return out;
}

export function getReplayMeta(recording: ReplayRecording, isBest: boolean): ReplayMeta {
  return {
    vehicleId: recording.vehicleId,
    vehicleName: CAR_SPECS[recording.vehicleId]?.name ?? recording.vehicleId,
    totalTimeSec: recording.totalTimeSec,
    topSpeedKmh: recording.topSpeedKmh,
    distanceM: recording.distanceM,
    recordedAt: recording.recordedAt,
    isBest,
  };
}

export function isValidReplay(raw: unknown): raw is ReplayRecording {
  if (!raw || typeof raw !== 'object') return false;
  const r = raw as Partial<ReplayRecording>;
  if (r.version !== REPLAY_VERSION) return false;
  if (r.stride !== REPLAY_STRIDE) return false;
  if (!r.vehicleId || !(r.vehicleId in CAR_SPECS)) return false;
  if (typeof r.totalTimeSec !== 'number' || !Number.isFinite(r.totalTimeSec) || r.totalTimeSec <= 0) return false;
  if (typeof r.topSpeedKmh !== 'number' || !Number.isFinite(r.topSpeedKmh)) return false;
  if (typeof r.distanceM !== 'number' || !Number.isFinite(r.distanceM)) return false;
  if (!Array.isArray(r.data) || r.data.length < REPLAY_STRIDE * 5 || r.data.length % REPLAY_STRIDE !== 0) {
    return false;
  }
  return r.data.every((n) => typeof n === 'number' && Number.isFinite(n));
}

export function saveBestReplay(recording: ReplayRecording, storageKey = BEST_REPLAY_STORAGE_KEY): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(recording));
    return true;
  } catch {
    return false;
  }
}

export function loadBestReplay(storageKey = BEST_REPLAY_STORAGE_KEY): ReplayRecording | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isValidReplay(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Pre-allocated scratch helpers for zero-GC camera math
const _camCarPos = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camSide = new THREE.Vector3();

/**
 * Deterministic TV Director shot selector along the R345 Hogsback stage.
 * Alternates cinematic trackside pans, sweeping helicopter views, and tight low action chases.
 */
export function resolveReplayShot(
  mode: ReplayCameraAngle,
  timeSec: number,
  sample: ReplaySample,
  track: AnyRallyTrack
): { shot: ResolvedReplayShot; shotId: number } {
  if (mode !== 'director') {
    const blockSec = mode === 'trackside' ? 6.5 : 1000;
    return { shot: mode, shotId: mode === 'trackside' ? Math.floor(timeSec / blockSec) : 0 };
  }
  const totalM = 'totalDistanceM' in track ? track.totalDistanceM : STAGE_TOTAL_METERS;
  // 7.5s broadcast cuts, favoring trackside pans at tight corners and helicopter sweeps on open ridges
  const cutIndex = Math.floor(timeSec / 7.5);
  const trackSample = track.getSampleAtDistance(THREE.MathUtils.clamp(sample.distanceM + 20, 0, totalM));
  const isCorner = trackSample.curvature > 0.012;
  const mod = cutIndex % 4;
  if (mod === 0) return { shot: 'trackside', shotId: cutIndex };
  if (mod === 1) return { shot: isCorner ? 'low' : 'heli', shotId: cutIndex };
  if (mod === 2) return { shot: 'heli', shotId: cutIndex };
  return { shot: isCorner ? 'trackside' : 'low', shotId: cutIndex };
}

export interface ReplayTracksideAnchor {
  shotId: number;
  x: number;
  y: number;
  z: number;
}

/**
 * Computes a dramatic camera pose along the real R345 stage with zero per-frame allocations.
 * For 'trackside', anchors on the open downhill/outer side ahead of the car and dynamically zooms.
 */
export function computeReplayCameraPose(
  shot: ResolvedReplayShot,
  shotId: number,
  timeSec: number,
  sample: ReplaySample,
  track: AnyRallyTrack,
  anchor: ReplayTracksideAnchor,
  outPos: THREE.Vector3,
  outLook: THREE.Vector3
): number {
  const totalM = 'totalDistanceM' in track ? track.totalDistanceM : STAGE_TOTAL_METERS;
  _camCarPos.set(sample.x, sample.y, sample.z);
  const sinY = Math.sin(sample.yaw);
  const cosY = Math.cos(sample.yaw);
  _camFwd.set(-sinY, 0, -cosY);
  _camSide.set(cosY, 0, -sinY);

  if (shot === 'trackside') {
    if (anchor.shotId !== shotId) {
      // Position stationary TV camera ahead of the car along the upcoming road edge on the open valley side
      const leadDist = THREE.MathUtils.clamp(sample.speedMs * 2.1 + 14, 24, 64);
      const anchorDist = THREE.MathUtils.clamp(sample.distanceM + leadDist, 6, totalM - 8);
      const s = track.getSampleAtDistance(anchorDist);
      const sideSign = shotId % 2 === 0 ? -1 : 1;
      const latOffset = (s.width * 0.5 + 8.5) * sideSign;
      const ax = s.position.x + s.right.x * latOffset;
      const az = s.position.z + s.right.z * latOffset;
      const groundY = track.getTerrainHeight(ax, az, false).height;
      // Keep camera high enough over the road deck & embankment to frame the car cleanly
      anchor.shotId = shotId;
      anchor.x = ax;
      anchor.z = az;
      anchor.y = Math.max(groundY + 2.8, s.position.y + 3.4);
    }

    outPos.set(anchor.x, anchor.y, anchor.z);
    outLook.set(
      sample.x + _camFwd.x * 2.0,
      sample.y + 1.15,
      sample.z + _camFwd.z * 2.0
    );
    const camDist = outPos.distanceTo(_camCarPos);
    // Telephoto broadcast zoom tightens as the car approaches or pulls far down the pass
    return THREE.MathUtils.clamp(30 + camDist * 0.42, 34, 56);
  }

  if (shot === 'heli') {
    const orbitAngle = timeSec * 0.16;
    const sweepBack = 28 + Math.sin(orbitAngle * 1.4) * 6;
    const sweepSide = Math.sin(orbitAngle) * 24;
    const height = 24 + Math.cos(orbitAngle * 0.9) * 5;
    outPos
      .copy(_camCarPos)
      .addScaledVector(_camFwd, -sweepBack)
      .addScaledVector(_camSide, sweepSide);
    outPos.y = sample.y + height;
    outLook.set(
      sample.x + _camFwd.x * 8,
      sample.y + 1.2,
      sample.z + _camFwd.z * 8
    );
    return 54;
  }

  // 'low': aggressive wheel-height rear-3/4 rally broadcast follow cam
  const sideBias = Math.sin(timeSec * 0.25) * 1.1;
  outPos
    .copy(_camCarPos)
    .addScaledVector(_camFwd, -5.6)
    .addScaledVector(_camSide, 1.35 + sideBias);
  outPos.y = sample.y + 1.55;
  outLook.set(
    sample.x + _camFwd.x * 6.5,
    sample.y + 0.95,
    sample.z + _camFwd.z * 6.5
  );
  return 62;
}
