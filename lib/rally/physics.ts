import * as THREE from 'three';
import {
  getMossyStoneWeight,
  PACE_NOTES,
  RallyTrack,
  STAGE_TOTAL_METERS,
} from './trackSpline.ts';
import type { CarSpec, ControlInputs, PaceNote, StageZone, SurfaceType } from './types.ts';
import { CAR_SPECS } from './types.ts';
import {
  DRIVING_MODE_PROFILES,
  GEOMETRY as SEMI_REAL_GEOMETRY,
  solveAxleForces,
  createAxleForces,
  type DrivingMode,
  type DrivingModeProfile,
  type SemiRealDrivingMode,
} from './semiRealPhysics.ts';
export { DRIVING_MODE_PROFILES };
export type { DrivingMode, DrivingModeProfile, SemiRealDrivingMode };
import type { StaticObstacleGrid } from './obstacles.ts';
import { FORD, fordWeight } from './water.ts';
import type { KatbergTrack } from './stages/katbergTimberRun.ts';
import type { CustomStageTrack } from './builder/customStageTrack.ts';

export type AnyRallyTrack = RallyTrack | KatbergTrack | CustomStageTrack;

export const FIXED_DT = 1 / 120;
// Zero-allocation scratch axle-force state reused across the 120 Hz substeps.
const scratchAxle = createAxleForces();
const GROUND_SNAP_HYSTERESIS = 0.04; // 0.04m ground-snap hysteresis
// Max per-frame ground drop a grounded car follows while staying glued (crest drop-off).
// ~0.5m at 120Hz covers road gradient transitions without ever "jumping" the car.
const GROUND_FOLLOW_MAX_DROP_M = 0.5;
// Hard cap on procedural gravel vertical chatter (visual chassis suspension travel).
// Gravel texture belongs in camera shake/dust/audio — the car body itself must never
// bounce more than this.
const GRAVEL_CHATTER_CAP_M = 0.015;
// Cap on the gravel camera/steering micro-shake driver (smaller band than the body).
const GRAVEL_SHAKE_CAP_M = 0.012;
const GRAVITY = 18.0;
const ROAD_SURFACE_OFFSET = FORD.roadOffsetM;
const KATBERG_ROAD_CROWN_M = 0.06;
const SHOULDER_BLEND_WIDTH_M = 1.4;

// Custom OSM builder stages crown their road ribbon +0.06m at the centerline
// (stageAssetDresser road ribbon), unlike R345 (+0.112) and Katberg (+0.06 parabola).
// Ground snap must match the ribbon or the car hovers ~6cm and never grounds.
const CUSTOM_RIBBON_CROWN_M = 0.06;

// Zero-GC scratch objects reused by sampleDrivableGroundY()
const _groundNormScratch = new THREE.Vector3(0, 1, 0);
const _roadNormScratch = new THREE.Vector3(0, 1, 0);

// Critically damped suspension constants: damping = 2 * sqrt(stiffness)
const CHASSIS_SPRING_K = 180;
const CHASSIS_SPRING_DAMPING = 2 * Math.sqrt(CHASSIS_SPRING_K);
const ATTITUDE_SPRING_K = 90;
const ATTITUDE_SPRING_DAMPING = 2 * Math.sqrt(ATTITUDE_SPRING_K);

/**
 * Matches the rendered road ribbon half-width exactly on both R345 Classic and Katberg
 * (fixing the 3.6m visual vs 5.2m spline-width mismatch in Into Tyhume Drift).
 */
export function getVisualRoadHalfWidth(
  track: AnyRallyTrack,
  distanceM: number,
  sampleWidth: number
): number {
  if ('stageId' in track) {
    return sampleWidth * 0.5;
  }
  const fw = fordWeight(distanceM);
  return fw > 0.01 ? THREE.MathUtils.lerp(3.6, sampleWidth * 0.5, fw) : 3.6;
}

/**
 * Continuous, skirt-free, trench-free drivable ground height across road crown, banked
 * sections, shoulder transition, and off-road hillside terrain. Shared by both physics
 * and 4-wheel visual grounding so the car never drops into recessed trenches or hops
 * across road ↔ grass boundaries.
 */
export function sampleDrivableGroundY(
  track: AnyRallyTrack,
  x: number,
  z: number,
  hintIdx = 0,
  outNormal?: THREE.Vector3
): {
  height: number;
  halfRoad: number;
  absLat: number;
  lateral: number;
  offRoadBlend: number;
  bankAngle: number;
  proj: ReturnType<AnyRallyTrack['projectXZ']>;
} {
  const proj = track.projectXZ(x, z, hintIdx);
  const halfRoad = getVisualRoadHalfWidth(track, proj.sample.distance, proj.sample.width);
  const absLat = Math.abs(proj.lateral);
  const clampedLat = THREE.MathUtils.clamp(proj.lateral, -halfRoad, halfRoad);
  const u = Math.min(1, Math.abs(clampedLat) / Math.max(0.1, halfRoad));

  const isKatberg = 'stageId' in track;
  const isCustomOsm = !isKatberg && 'suspensionStiffness' in track;
  const bankAngle = 'getBankAngleAt' in track ? track.getBankAngleAt(proj.sample.distance) : 0;

  let roadY: number;
  if (isKatberg) {
    // Matches katbergWorldBuilder.ts ribbon crown (0.06 center, 0.04 at u=0.45, 0.0 edges) + bankY
    const crown = KATBERG_ROAD_CROWN_M * (1 - u * u);
    roadY = proj.sample.position.y + crown + Math.sin(bankAngle) * clampedLat;
  } else if (isCustomOsm) {
    // Matches stageAssetDresser.ts custom road ribbon: flat +0.06 deck across the
    // full road width (edge columns sit at +0.06, matching the centerline)
    roadY = proj.sample.position.y + CUSTOM_RIBBON_CROWN_M;
  } else {
    // Matches worldBuilder.ts ribbon crown (0.112 center, lerp(0.06, 0.112, fordW) edges)
    const fw = fordWeight(proj.sample.distance);
    const edgeOff = THREE.MathUtils.lerp(0.06, FORD.roadOffsetM, fw);
    roadY = proj.sample.position.y + THREE.MathUtils.lerp(FORD.roadOffsetM, edgeOff, u);
  }

  const offRoadBlend = THREE.MathUtils.smoothstep(absLat, halfRoad, halfRoad + SHOULDER_BLEND_WIDTH_M);

  const normTarget = outNormal ?? _groundNormScratch;
  _roadNormScratch.set(
    -proj.sample.tangent.x * proj.sample.tangent.y - proj.sample.right.x * Math.sin(bankAngle),
    Math.cos(bankAngle),
    -proj.sample.tangent.z * proj.sample.tangent.y - proj.sample.right.z * Math.sin(bankAngle)
  ).normalize();

  let height = roadY;
  if (offRoadBlend > 0.001) {
    const terrainY = track.getTerrainSurface(x, z, normTarget, proj.index);
    height = THREE.MathUtils.lerp(roadY, terrainY, offRoadBlend);
    if (outNormal) {
      outNormal.lerp(_roadNormScratch, 1 - offRoadBlend).normalize();
    }
  } else if (outNormal) {
    outNormal.copy(_roadNormScratch);
  }

  return { height, halfRoad, absLat, lateral: proj.lateral, offRoadBlend, bankAngle, proj };
}

export interface CarPhysicsState {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  vel: THREE.Vector3;
  verticalVelocity: number;
  isGrounded: boolean;
  chassisBounceY: number;
  prevChassisBounceY: number;
  chassisBounceVel: number;
  /** Gravel camera/steering micro-shake driver (meters; rendered, never physics). */
  gravelShake: number;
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
  topSpeedKmh: number;
  brakePressure?: number;
  handbrakePressure: number;
  reverseDelay: number;
  longAccelFiltered: number;
  latAccelFiltered: number;
  frontWashout01: number;
  rearSlide01: number;
  steerTapRamp: number;
  tcActive01: number;
}

export interface RivalState {
  pos: THREE.Vector3;
  prevPos: THREE.Vector3;
  yaw: number;
  prevYaw: number;
  distanceM: number;
  lateralOffset: number;
  speedMs: number;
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
  brakeGripMult: number;
  viscousDrag: number;
  visualRoughness: number;
}

const SURFACE_PROPS: Record<SurfaceType, BlendedSurfaceProps> = {
  dry_clay: { lateralGrip: 0.93, rollingDrag: 0.45, brakeGripMult: 0.85, viscousDrag: 0.0, visualRoughness: 0.005 },
  water_drift: { lateralGrip: 0.74, rollingDrag: 1.60, brakeGripMult: 0.55, viscousDrag: 0.08, visualRoughness: 0.002 },
  pine_needles: { lateralGrip: 0.82, rollingDrag: 0.62, brakeGripMult: 0.76, viscousDrag: 0.015, visualRoughness: 0.004 },
  mossy_stone: { lateralGrip: 0.89, rollingDrag: 0.75, brakeGripMult: 0.72, viscousDrag: 0.02, visualRoughness: 0.008 },
};

const OFF_ROAD_DRAG = {
  lateralGrip: 0.80,
  rollingDrag: 2.40,
  brakeGripMult: 0.50,
  viscousDrag: 0.10,
  visualRoughness: 0.022,
};

/**
 * Smoothly blends lateralGrip, rollingDrag, brakeGripMult, viscousDrag, and visualRoughness
 * across surface boundaries using THREE.MathUtils.smoothstep over 8m (+/-4m) transition zones.
 */
function sampleBlendedSurface(distanceM: number, waterWeight: number): BlendedSurfaceProps {
  const blend8m = (boundary: number) => THREE.MathUtils.smoothstep(distanceM, boundary - 4, boundary + 4);

  let grip = SURFACE_PROPS.dry_clay.lateralGrip;
  let drag = SURFACE_PROPS.dry_clay.rollingDrag;
  let brakeMult = SURFACE_PROPS.dry_clay.brakeGripMult;
  let viscous = SURFACE_PROPS.dry_clay.viscousDrag;
  let rough = SURFACE_PROPS.dry_clay.visualRoughness;

  if (distanceM < 300) {
    const wDrift = waterWeight;
    grip = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.lateralGrip, SURFACE_PROPS.water_drift.lateralGrip, wDrift);
    drag = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.rollingDrag, SURFACE_PROPS.water_drift.rollingDrag, wDrift);
    brakeMult = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.brakeGripMult, SURFACE_PROPS.water_drift.brakeGripMult, wDrift);
    viscous = THREE.MathUtils.lerp(SURFACE_PROPS.dry_clay.viscousDrag, SURFACE_PROPS.water_drift.viscousDrag, wDrift);
    rough = THREE.MathUtils.lerp(
      SURFACE_PROPS.dry_clay.visualRoughness,
      SURFACE_PROPS.water_drift.visualRoughness,
      wDrift
    );
  } else {
    const enterForest = blend8m(1265);
    const wStone = getMossyStoneWeight(distanceM);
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
    brakeMult =
      wClay * SURFACE_PROPS.dry_clay.brakeGripMult +
      wPine * SURFACE_PROPS.pine_needles.brakeGripMult +
      wStone * SURFACE_PROPS.mossy_stone.brakeGripMult;
    viscous =
      wClay * SURFACE_PROPS.dry_clay.viscousDrag +
      wPine * SURFACE_PROPS.pine_needles.viscousDrag +
      wStone * SURFACE_PROPS.mossy_stone.viscousDrag;
    rough =
      wClay * SURFACE_PROPS.dry_clay.visualRoughness +
      wPine * SURFACE_PROPS.pine_needles.visualRoughness +
      wStone * SURFACE_PROPS.mossy_stone.visualRoughness;
  }

  return { lateralGrip: grip, rollingDrag: drag, brakeGripMult: brakeMult, viscousDrag: viscous, visualRoughness: rough };
}

export function createInitialCarState(track: AnyRallyTrack): CarPhysicsState {
  const start = track.getSampleAtDistance(12);
  const startPos = start.position.clone();
  startPos.y = sampleDrivableGroundY(track, startPos.x, startPos.z, 2).height;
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
    gravelShake: 0,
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
    topSpeedKmh: 0,
    brakePressure: 0,
    handbrakePressure: 0,
    reverseDelay: 0,
    longAccelFiltered: 0,
    latAccelFiltered: 0,
    frontWashout01: 0,
    rearSlide01: 0,
    steerTapRamp: 0,
    tcActive01: 0,
  };
}

export function createInitialRivalState(track: AnyRallyTrack): RivalState {
  const start = track.getSampleAtDistance(28);
  const pos = start.position.clone().addScaledVector(start.right, 1.8);
  pos.y = sampleDrivableGroundY(track, pos.x, pos.z, 4).height;
  const yaw = Math.atan2(-start.tangent.x, -start.tangent.z);
  return {
    pos,
    prevPos: pos.clone(),
    yaw,
    prevYaw: yaw,
    distanceM: 28,
    lateralOffset: 1.8,
    speedMs: 0,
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

/** Handling profiles: `easy` routes to ArcadePhysics; `drift` and `pro` route to SemiRealisticRallyPhysics. */
export type HandlingOverride = DrivingModeProfile | { id: 'easy' };
export const HANDLING_PROFILES: Record<DrivingMode, HandlingOverride> = {
  easy: { id: 'easy' },
  drift: DRIVING_MODE_PROFILES.drift,
  pro: DRIVING_MODE_PROFILES.pro,
};

/** Clears transient solver state when switching modes mid-run without jumping position/velocity/heading. */
export function resetTransientSolverState(state: CarPhysicsState): void {
  state.steerTapRamp = 0;
  state.tcActive01 = 0;
  state.brakePressure = 0;
  state.handbrakePressure = 0;
  state.reverseDelay = 0;
}

export function stepCarPhysics120Hz(
  state: CarPhysicsState,
  inputs: ControlInputs,
  track: AnyRallyTrack,
  dt: number,
  spec: CarSpec = CAR_SPECS.brz,
  wheelRadius = 0.31,
  solidColliders?: StaticObstacleGrid,
  onSolidImpact?: (speed: number) => void,
  handling?: HandlingOverride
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
  state.inSawmillArena = false;

  // Smooth 8m surface property transitions, blending into heavy sand/grass off-road physics
  const water = track.getLocalWater(state.pos.x, state.pos.z);
  const waterWeight = water.coverage * THREE.MathUtils.clamp(water.depth / FORD.waterDepthM, 0, 1);
  if (state.zone === 'drift') state.surface = waterWeight > 0.03 ? 'water_drift' : 'dry_clay';
  const katbergSurface = 'getBlendedSurfaceAt' in track ? track.getBlendedSurfaceAt(state.distanceM) : null;
  const roadSurf: BlendedSurfaceProps = katbergSurface
    ? (() => {
        const isWet = katbergSurface.activeKey === 'wet_mud' || katbergSurface.wetMudWeight >= 0.5;
        const isFirmAsphalt =
          !isWet &&
          (katbergSurface.label === 'Tarmac Pass' || katbergSurface.label === 'Bridge Deck');
        const isRockyGravel = !isWet && !isFirmAsphalt && katbergSurface.activeKey === 'rocky_gravel';
        const isGravel = !isWet && !isFirmAsphalt && katbergSurface.activeKey === 'gravel';
        const rollingDrag = isWet
          ? 1.60
          : isFirmAsphalt
            ? 0.22
            : isRockyGravel
              ? 0.58
              : isGravel
                ? 0.50
                : 0.45;
        const brakeGripMult = isWet
          ? 0.55
          : isFirmAsphalt
            ? 1.0
            : isRockyGravel
              ? 0.67
              : isGravel
                ? 0.69
                : 0.85;
        const viscousDrag = isWet ? 0.08 : isRockyGravel ? 0.018 : isGravel ? 0.014 : 0.0;
        return {
          lateralGrip: katbergSurface.lateralGrip,
          rollingDrag,
          brakeGripMult,
          viscousDrag,
          visualRoughness: katbergSurface.visualRoughness,
        };
      })()
    : sampleBlendedSurface(state.distanceM, waterWeight);
  const preHalfRoad = getVisualRoadHalfWidth(track, state.distanceM, proj.sample.width);
  const preOffRoadBlend = THREE.MathUtils.smoothstep(Math.abs(proj.lateral), preHalfRoad, preHalfRoad + SHOULDER_BLEND_WIDTH_M);
  const surf: BlendedSurfaceProps = {
    lateralGrip: THREE.MathUtils.lerp(roadSurf.lateralGrip, OFF_ROAD_DRAG.lateralGrip, preOffRoadBlend),
    rollingDrag: THREE.MathUtils.lerp(roadSurf.rollingDrag, OFF_ROAD_DRAG.rollingDrag, preOffRoadBlend),
    brakeGripMult: THREE.MathUtils.lerp(roadSurf.brakeGripMult, OFF_ROAD_DRAG.brakeGripMult, preOffRoadBlend),
    viscousDrag: THREE.MathUtils.lerp(roadSurf.viscousDrag, OFF_ROAD_DRAG.viscousDrag, preOffRoadBlend),
    visualRoughness: THREE.MathUtils.lerp(roadSurf.visualRoughness, OFF_ROAD_DRAG.visualRoughness, preOffRoadBlend),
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
  const curKmh = state.speedMs * 3.6;
  if (curKmh > state.topSpeedKmh) state.topSpeedKmh = curKmh;

  const activeMode: DrivingMode = handling?.id ?? 'drift';

  // Per-car torque curve shaped by engine architecture (Boxer-4 rally, high-rev NA V6 DTM, twin-turbo V8)
  const topSpeedMs = spec.topSpeedKmh / 3.6;
  const speedFrac = THREE.MathUtils.clamp(Math.abs(vFwd) / topSpeedMs, 0, 1.06);
  const peakFrac = spec.torquePeakFrac;
  const torqueCurve =
    speedFrac <= peakFrac
      ? THREE.MathUtils.lerp(spec.torqueLow, spec.torquePeak, Math.pow(speedFrac / Math.max(0.05, peakFrac), 0.72))
      : THREE.MathUtils.lerp(
          spec.torquePeak,
          spec.torqueHigh,
          Math.pow(THREE.MathUtils.clamp((speedFrac - peakFrac) / Math.max(0.05, 1 - peakFrac), 0, 1), 0.92)
        );
  const topEndFade = 1 - THREE.MathUtils.smoothstep(speedFrac, 0.93, 1.03);

  // Realistic gravel/wet surface traction: AWD puts power down far cleaner than RWD on loose stages
  const driveTraction =
    spec.drivetrain === 'AWD'
      ? THREE.MathUtils.lerp(0.76, 1.04, surf.lateralGrip)
      : THREE.MathUtils.lerp(0.68, 0.98, surf.lateralGrip);
  const aeroGripBonus = Math.min(0.32, vFwd * vFwd * spec.aeroDownforce * 0.00028);

  // Smooth brake pressure ramp (~0.15s build, faster release) so tapping S never spikes full G on frame 1
  const prevBrakePressure = state.brakePressure ?? 0;
  const brakeTarget = THREE.MathUtils.clamp(inputs.brake, 0, 1);
  const rampRate = brakeTarget > prevBrakePressure ? 7.5 : 14.0;
  const brakePressure = THREE.MathUtils.lerp(
    prevBrakePressure,
    brakeTarget,
    1 - Math.exp(-rampRate * clampedDt)
  );
  state.brakePressure = brakePressure;

  // Handbrake pressure ramps like brake pressure so a tap does not lock instantly.
  state.handbrakePressure = THREE.MathUtils.lerp(
    state.handbrakePressure,
    inputs.handbrake ? 1 : 0,
    1 - Math.exp(-(inputs.handbrake ? 10 : 12) * clampedDt)
  );
  const hbPressure = state.handbrakePressure;

  if (activeMode === 'easy') {
    // ---------------------------------------------------------------
    // EASY: restored original ArcadePhysics solver with minimal
    // frame-rate, progressive braking, and handbrake retention fixes.
    // Sign convention: fwd = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw),
    // +inputs.steer (D) = right, so steerLeft = -inputs.steer (+yaw = left).
    // ---------------------------------------------------------------
    const steerLeft = -THREE.MathUtils.clamp(inputs.steer, -1, 1);
    const visualMaxSteer = THREE.MathUtils.lerp(0.56, 0.28, THREE.MathUtils.clamp(state.speedMs / 42, 0, 1));
    const targetSteerAngle = steerLeft * visualMaxSteer;
    const isReversingDir = targetSteerAngle * state.steerAngle < -1e-4;
    const isReleasing = Math.abs(targetSteerAngle) < Math.abs(state.steerAngle) - 1e-4;
    // Asymmetric steering filter: smooth tap-in attack, faster release to straight, crispest counter-steer
    const steerRate = isReversingDir ? 14.0 : isReleasing ? 11.5 : 5.4;
    state.steerAngle = THREE.MathUtils.damp(state.steerAngle, targetSteerAngle, steerRate, clampedDt);
    const filteredSteer = THREE.MathUtils.clamp(
      state.steerAngle / Math.max(0.05, visualMaxSteer),
      -1,
      1
    );
    // Gentle non-linear onset keeps small keyboard taps calm while preserving full authority in sustained turns
    const shapedSteer = Math.sign(filteredSteer) * Math.pow(Math.abs(filteredSteer), 1.25);
    state.steerTapRamp = 0;
    state.tcActive01 = 0;

    // Frame-rate independent, speed-calm heading rate (rad/s) — lighter than Drift/Pro without darting at highway speeds
    const speedT = THREE.MathUtils.clamp(state.speedMs / 40, 0, 1);
    const baseYawRateRad = THREE.MathUtils.lerp(1.38, 0.78, Math.pow(speedT, 0.72));
    const handbrakeFactor = inputs.handbrake ? 2.2 : 1.0;
    const fwdSign = vFwd >= -0.05 ? 1 : -1;
    const speedSteerScale =
      state.speedMs > 0.25 ? THREE.MathUtils.clamp(Math.abs(vFwd) / 7.5, 0, 1) * fwdSign : 0;
    const prevYaw = state.yaw;
    state.yaw += shapedSteer * baseYawRateRad * speedSteerScale * handbrakeFactor * clampedDt;
    const rawYawRate = (state.yaw - prevYaw) / clampedDt;
    state.yawRate = THREE.MathUtils.damp(state.yawRate, rawYawRate, 18.0, clampedDt);

    // Project pre-turn world velocity onto the NEW heading basis so sharp turns
    // and handbrake kicks produce genuine velocity-projected slides.
    const rSin = Math.sin(state.yaw);
    const rCos = Math.cos(state.yaw);
    const rFwdX = -rSin;
    const rFwdZ = -rCos;
    const rRightX = rCos;
    const rRightZ = -rSin;
    const projFwd = state.vel.x * rFwdX + state.vel.z * rFwdZ;
    const projLat = state.vel.x * rRightX + state.vel.z * rRightZ;

    // Single longitudinal solver (no double-stacked drag)
    const driveAccel = inputs.throttle * spec.accel * torqueCurve * topEndFade * driveTraction;
    const rollSpeedRamp = THREE.MathUtils.clamp(Math.abs(projFwd) / 2.5, 0, 1);
    const engineBrake =
      inputs.throttle < 0.05 && brakePressure < 0.05 && Math.abs(projFwd) > 1.2
        ? THREE.MathUtils.lerp(0.45, 1.35, speedFrac) * rollSpeedRamp
        : 0;
    const resistance =
      Math.sign(projFwd) * (surf.rollingDrag * rollSpeedRamp + engineBrake + surf.viscousDrag * Math.abs(projFwd)) +
      projFwd * Math.abs(projFwd) * spec.aeroDrag;
    let slopeAccel = 0;
    if (state.isGrounded && preOffRoadBlend < 0.5) {
      const slope = proj.sample.tangent.y * (rFwdX * proj.sample.tangent.x + rFwdZ * proj.sample.tangent.z);
      slopeAccel = -9.81 * THREE.MathUtils.clamp(slope, -0.45, 0.45) * 0.65;
    }

    let longAccel = driveAccel - resistance + slopeAccel;
    let newFwd = projFwd + longAccel * clampedDt;

    if (brakePressure > 0.01) {
      if (projFwd > 0.35) {
        const decel = spec.brakeForce * (surf.brakeGripMult + aeroGripBonus * 0.35) * brakePressure;
        newFwd = Math.max(0, newFwd - decel * clampedDt);
        longAccel -= decel;
        state.reverseDelay = 0.22;
      } else if (inputs.brake > 0.1) {
        if (state.reverseDelay > 0) {
          state.reverseDelay = Math.max(0, state.reverseDelay - clampedDt);
          newFwd = Math.max(0, newFwd);
        } else {
          const revCap = spec.reverseAccel * 1.18;
          const revFade = projFwd < 0 ? 1 - THREE.MathUtils.smoothstep(Math.abs(projFwd) / revCap, 0.75, 1.0) : 1;
          const revAccel = inputs.brake * spec.reverseAccel * revFade;
          newFwd -= revAccel * clampedDt;
          longAccel -= revAccel;
        }
      }
    } else {
      state.reverseDelay = 0;
    }

    if (hbPressure > 0.01 && Math.abs(newFwd) > 1.0) {
      const hbDecel = 3.2 * surf.brakeGripMult * hbPressure;
      newFwd -= Math.sign(newFwd) * Math.min(hbDecel * clampedDt, Math.abs(newFwd));
    }

    // Frame-rate independent lateral grip: 0.97 on handbrake preserves drift momentum; 0.94 normal
    const latKeep = Math.pow(inputs.handbrake ? 0.97 : 0.94, clampedDt * 60);
    let newLat = projLat * latKeep;

    if (state.speedMs < 0.45 && inputs.throttle < 0.05 && inputs.brake < 0.05) {
      const stopDamp = Math.exp(-10 * clampedDt);
      newFwd *= stopDamp;
      newLat *= stopDamp;
      state.yawRate *= Math.exp(-12 * clampedDt);
    }

    state.vel.x = rFwdX * newFwd + rRightX * newLat;
    state.vel.z = rFwdZ * newFwd + rRightZ * newLat;

    const slipRad = Math.atan2(newLat, Math.max(Math.abs(newFwd), 1.0));
    state.driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(slipRad));
    state.frontWashout01 = 0;
    state.rearSlide01 = THREE.MathUtils.clamp((Math.abs(slipRad) - 0.12) / 0.35, 0, 1);
    const estLatAccel = (newLat - projLat) / clampedDt;
    state.longAccelFiltered = THREE.MathUtils.lerp(state.longAccelFiltered, longAccel, 1 - Math.exp(-9.0 * clampedDt));
    state.latAccelFiltered = THREE.MathUtils.lerp(state.latAccelFiltered, estLatAccel, 1 - Math.exp(-11.0 * clampedDt));
  } else {
    // ---------------------------------------------------------------
    // DRIFT & PRO: SemiRealisticRallyPhysics two-axle bicycle model
    // ---------------------------------------------------------------
    const prof = DRIVING_MODE_PROFILES[activeMode];
    const rawSteer = THREE.MathUtils.clamp(inputs.steer, -1, 1);
    const shapedSteer = Math.sign(rawSteer) * Math.pow(Math.abs(rawSteer), prof.steerGamma);
    const speedSteerFrac = THREE.MathUtils.clamp(state.speedMs / 42, 0, 1);
    const steerSpecRatio = THREE.MathUtils.clamp(spec.turnRate / 2.75, 0.94, 1.08);
    const maxSteer =
      THREE.MathUtils.lerp(0.56, prof.maxLockHighSpeed, Math.pow(speedSteerFrac, 0.55)) *
      steerSpecRatio;
    const targetTap = Math.abs(rawSteer) > 0.05 ? 1 : 0;
    const tapRate = targetTap > state.steerTapRamp ? prof.tapRateIn : 12.0;
    state.steerTapRamp = THREE.MathUtils.lerp(
      state.steerTapRamp,
      targetTap,
      1 - Math.exp(-tapRate * clampedDt)
    );
    const tapScale = THREE.MathUtils.lerp(prof.tapFloor, 1.0, state.steerTapRamp);
    const targetSteer = -shapedSteer * maxSteer * tapScale;
    const isReturning =
      Math.abs(targetSteer) < Math.abs(state.steerAngle) ||
      (targetSteer * state.steerAngle < 0 && Math.abs(targetSteer) > 0.005);
    const steerRate = isReturning ? prof.steerRateOut : prof.steerRateIn;
    state.steerAngle = THREE.MathUtils.damp(state.steerAngle, targetSteer, steerRate, clampedDt);

    const geo = SEMI_REAL_GEOMETRY[spec.id];
    const mass = spec.massKg;
    const gravityAccel = 9.81;

    const clampedLongAccel = THREE.MathUtils.clamp(state.longAccelFiltered, -14, 14);
    const loadTransfer = (mass * geo.cgHeightM / geo.wheelbaseM) * clampedLongAccel;
    const fzFront = THREE.MathUtils.clamp(
      mass * gravityAccel * geo.frontWeightBias - loadTransfer,
      0.18 * mass * gravityAccel,
      0.82 * mass * gravityAccel
    );
    const fzRear = THREE.MathUtils.clamp(
      mass * gravityAccel * (1 - geo.frontWeightBias) + loadTransfer,
      0.18 * mass * gravityAccel,
      0.82 * mass * gravityAccel
    );

    const surfaceMu = THREE.MathUtils.clamp((surf.lateralGrip + aeroGripBonus) * prof.muMult, 0.05, 1.5);
    const rearHbCut = THREE.MathUtils.lerp(1.0, 0.34, hbPressure);
    const maxFrontF = surfaceMu * spec.lateralGrip * fzFront;
    const maxRearF = surfaceMu * spec.lateralGrip * geo.rearGripBias * rearHbCut * fzRear;
    const peakSlipRad = THREE.MathUtils.lerp(0.20, 0.28, THREE.MathUtils.clamp(1 - surf.lateralGrip, 0, 1));

    // Route drive thrust through the axle friction circle (capped by lonDriveCap) so
    // both Drift and Pro share real longitudinal-vs-lateral traction trade-offs.
    const driveForceTotal =
      mass * inputs.throttle * spec.accel * torqueCurve * topEndFade * driveTraction;
    let fxFrontDrive = driveForceTotal * geo.awdFrontTorque;
    let fxRearDrive = driveForceTotal * (1 - geo.awdFrontTorque);

    if (brakePressure > 0.01 && vFwd > 0.35) {
      const totalBrake = mass * spec.brakeForce * brakePressure * surf.brakeGripMult;
      fxFrontDrive -= totalBrake * 0.64;
      fxRearDrive -= totalBrake * 0.36;
      state.reverseDelay = 0.22;
    } else if (inputs.brake > 0.1 && vFwd <= 0.35) {
      if (state.reverseDelay > 0) {
        state.reverseDelay = Math.max(0, state.reverseDelay - clampedDt);
      } else if (vFwd > -spec.reverseAccel * 1.18) {
        const rev = mass * spec.reverseAccel * inputs.brake;
        fxFrontDrive -= rev * geo.awdFrontTorque;
        fxRearDrive -= rev * (1 - geo.awdFrontTorque);
      }
    } else {
      state.reverseDelay = 0;
    }

    if (hbPressure > 0.01 && Math.abs(vFwd) > 0.5) {
      fxRearDrive -= Math.sign(vFwd) * mass * 4.2 * hbPressure;
    }

    const axle = solveAxleForces(
      vFwd,
      vLat,
      state.yawRate,
      state.steerAngle,
      maxFrontF,
      maxRearF,
      peakSlipRad,
      fxFrontDrive,
      fxRearDrive,
      geo,
      scratchAxle,
      prof.lonDriveCap
    );

    const rollSpeedRamp = THREE.MathUtils.clamp(Math.abs(vFwd) / 2.5, 0, 1);
    const engineBrake =
      inputs.throttle < 0.05 && brakePressure < 0.05 && Math.abs(vFwd) > 1.2
        ? THREE.MathUtils.lerp(0.45, 1.35, speedFrac) * rollSpeedRamp
        : 0;
    const resistance =
      Math.sign(vFwd) * (surf.rollingDrag * rollSpeedRamp + engineBrake + surf.viscousDrag * Math.abs(vFwd)) +
      vFwd * Math.abs(vFwd) * spec.aeroDrag;
    let slopeAccel = 0;
    if (state.isGrounded && preOffRoadBlend < 0.5) {
      const slope = proj.sample.tangent.y * (fwdX * proj.sample.tangent.x + fwdZ * proj.sample.tangent.z);
      slopeAccel = -gravityAccel * THREE.MathUtils.clamp(slope, -0.45, 0.45) * 0.65;
    }

    const aLongNow = (axle.fxFront + axle.fxRear) / mass - resistance + slopeAccel;
    const aLatNow = (axle.fyFront + axle.fyRear) / mass;
    state.longAccelFiltered = THREE.MathUtils.lerp(state.longAccelFiltered, aLongNow, 1 - Math.exp(-9.0 * clampedDt));
    state.latAccelFiltered = THREE.MathUtils.lerp(state.latAccelFiltered, aLatNow, 1 - Math.exp(-11.0 * clampedDt));

    let newFwd = vFwd + aLongNow * clampedDt;
    let newLat = vLat + aLatNow * clampedDt;

    // Integrate physical yaw torque scaled by mode inertia (lighter on Drift, full on Pro).
    // Under this repo's frame (fwd = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw),
    // vLat right-positive), over-rotating into a slide has yawRate * vLat > 0, counter-steer < 0.
    const effInertia = geo.yawInertiaKgM2 * prof.yawInertiaMult;
    state.yawRate += (axle.yawTorque / effInertia) * clampedDt;
    const hbAssistCut = 1 - hbPressure * 0.85;
    const slipRadSigned = Math.atan2(vLat, Math.max(Math.abs(vFwd), 1.0));
    const absSlip = Math.abs(slipRadSigned);

    state.yawRate *= Math.exp(-prof.baseYawDamp * hbAssistCut * clampedDt);

    const isOverRotating = state.yawRate * vLat > 0;
    if (prof.spinDamp > 0 && isOverRotating && absSlip > 0.24) {
      const spinExcess = THREE.MathUtils.clamp((absSlip - 0.24) / 0.28, 0, 1);
      state.yawRate *= Math.exp(-prof.spinDamp * spinExcess * hbAssistCut * clampedDt);
    }

    state.tcActive01 = 0;
    if (prof.tcBrakeScrub > 0 && state.speedMs > 3.0 && absSlip > prof.tcSlipThreshold) {
      const excess = THREE.MathUtils.clamp((absSlip - prof.tcSlipThreshold) / 0.32, 0, 1) * hbAssistCut;
      const scrub = Math.max(0, 1 - (prof.tcBrakeScrub * excess * clampedDt) / Math.max(state.speedMs, 1));
      newFwd *= scrub;
      newLat *= scrub;
      state.tcActive01 = excess;
    }

    // Standstill settle & clean straight-line launch damping (no micro-yaw twitch at rest)
    if (state.speedMs < 0.45 && inputs.throttle < 0.05 && inputs.brake < 0.05) {
      const stopDamp = Math.exp(-10 * clampedDt);
      newFwd *= stopDamp;
      newLat *= stopDamp;
      state.yawRate *= Math.exp(-12 * clampedDt);
    } else if (Math.abs(inputs.steer) < 0.01 && Math.abs(vLat) < 0.03 && Math.abs(state.yawRate) < 0.015) {
      state.yawRate *= Math.exp(-6 * clampedDt);
    }

    state.yaw += state.yawRate * clampedDt;
    state.driftAngleDeg = Math.abs(THREE.MathUtils.radToDeg(Math.atan2(vLat, Math.max(Math.abs(vFwd), 1.0))));
    state.frontWashout01 = axle.frontWashout01;
    state.rearSlide01 = axle.rearSlide01;

    state.vel.x = fwdX * newFwd + rightX * newLat;
    state.vel.z = fwdZ * newFwd + rightZ * newLat;
  }

  const nSin = Math.sin(state.yaw);
  const nCos = Math.cos(state.yaw);
  const nFwdX = -nSin;
  const nFwdZ = -nCos;
  const nRightX = nCos;
  const nRightZ = -nSin;

  state.pos.x += state.vel.x * clampedDt;
  state.pos.z += state.vel.z * clampedDt;

  // Continuous CatmullRomCurve3 + off-road terrain sampling (zero lateral boundary clamp)
  const postSample = sampleDrivableGroundY(track, state.pos.x, state.pos.z, state.trackHintIdx, state.terrainNormal);
  const postProj = postSample.proj;
  const halfRoad = postSample.halfRoad;
  const absLat = postSample.absLat;

  state.offTrackWarning = absLat > halfRoad + 1.2;
  state.isOffRoad = state.offTrackWarning;

  // Resolve against the car's exact oriented bounding box using only nearby static obstacles.
  const impact =
    solidColliders?.resolve(
      state.pos,
      state.vel,
      nFwdX,
      nFwdZ,
      spec.colliderHalfWidth,
      spec.colliderHalfLength
    ) ?? 0;
  if (impact > 0) {
    onSolidImpact?.(impact);
    state.impactShake = Math.min(0.8, Math.max(state.impactShake, 0.22 + impact / 28));
    state.chassisBounceVel -= Math.min(0.38, impact * 0.025);
  }

  // Re-sample smoothly if solid collision nudged car laterally
  const groundSample =
    impact > 0
      ? sampleDrivableGroundY(track, state.pos.x, state.pos.z, state.trackHintIdx, state.terrainNormal)
      : postSample;
  const offRoadBlend = groundSample.offRoadBlend;
  const groundY = groundSample.height;

  if (offRoadBlend > 0.001 && state.isGrounded) {
    // Slope gravity pull downhill when driving off-road on embankments/valleys
    state.vel.x += state.terrainNormal.x * GRAVITY * 0.55 * offRoadBlend * clampedDt;
    state.vel.z += state.terrainNormal.z * GRAVITY * 0.55 * offRoadBlend * clampedDt;
  }

  // Ground contact & suspension-aware crest launching.
  // While grounded, derive verticalVelocity from a slope-clamped, low-pass filtered
  // rate (never a raw 120 Hz (groundY - oldY)/dt finite difference, which turns a
  // 2-7 cm sample seam or shoulder bump into a +3..+13 m/s upward launch spike).
  // Require real rally suspension droop clearance AND a genuine downward-curving
  // crest before going airborne, so small bumps stay glued while steep jumps and
  // cliff drop-offs still launch/fall authentically.
  const horizSpeed = Math.hypot(state.vel.x, state.vel.z);
  const dirX = horizSpeed > 0.1 ? state.vel.x / horizSpeed : nFwdX;
  const dirZ = horizSpeed > 0.1 ? state.vel.z / horizSpeed : nFwdZ;
  const lookaheadDist = THREE.MathUtils.clamp(horizSpeed * 0.16, 2.0, 5.5);
  const aheadGround = sampleDrivableGroundY(
    track,
    state.pos.x + dirX * lookaheadDist,
    state.pos.z + dirZ * lookaheadDist,
    state.trackHintIdx
  ).height;
  const lookaheadTime = lookaheadDist / Math.max(0.1, horizSpeed);
  const suspensionDroopM = 0.22;
  const groundDropNow = state.pos.y - groundY;
  const aheadSlope = (aheadGround - groundY) / lookaheadDist;
  const currentSlope = state.verticalVelocity / Math.max(1.0, horizSpeed);
  const isConvexCrest = aheadSlope < currentSlope - 0.04;
  const ballisticAheadY =
    state.pos.y + state.verticalVelocity * lookaheadTime - 0.5 * GRAVITY * lookaheadTime * lookaheadTime;

  if (state.isGrounded) {
    if (groundDropNow > 0.30) {
      // Genuine drop-off / cliff edge: detach cleanly without an upward spike.
      state.isGrounded = false;
      state.verticalVelocity = Math.min(state.verticalVelocity, 0) - GRAVITY * clampedDt;
      state.pos.y += state.verticalVelocity * clampedDt;
    } else if (
      horizSpeed > 14 &&
      isConvexCrest &&
      state.verticalVelocity > 1.8 &&
      ballisticAheadY > aheadGround + suspensionDroopM
    ) {
      state.isGrounded = false;
      state.verticalVelocity = Math.min(state.verticalVelocity, horizSpeed * 0.22);
      state.verticalVelocity -= GRAVITY * clampedDt;
      state.pos.y += state.verticalVelocity * clampedDt;
    } else {
      const oldY = state.pos.y;
      const stepDy = groundY - oldY;
      // Feed sharp small vertical seams/bumps into the visual chassis spring so the
      // suspension visibly absorbs them instead of firing a ballistic jump.
      if (Math.abs(stepDy) > 0.02 && Math.abs(stepDy) < 0.25) {
        state.chassisBounceVel -= THREE.MathUtils.clamp(stepDy * 3.0, -0.22, 0.22);
      }
      state.pos.y = groundY;
      const maxSlopeVy = horizSpeed * 0.22 + 0.5;
      const rawGroundVy = THREE.MathUtils.clamp(stepDy / clampedDt, -maxSlopeVy, maxSlopeVy);
      state.verticalVelocity = THREE.MathUtils.damp(state.verticalVelocity, rawGroundVy, 12.0, clampedDt);
      state.isGrounded = true;
    }
  } else {
    state.verticalVelocity -= GRAVITY * clampedDt;
    state.pos.y += state.verticalVelocity * clampedDt;

    if (state.pos.y <= groundY) {
      const landingSpeed = Math.abs(state.verticalVelocity);
      state.pos.y = groundY;
      state.verticalVelocity = 0;
      state.isGrounded = true;
      state.chassisBounceVel -= Math.min(0.42, landingSpeed * 0.045);
    }
  }

  // Critically damped visual chassis suspension (damping ratio 1.0: c = 2*sqrt(k)).
  // Surface texture is a SUM OF LOW-frequency sines (~0.05-0.25 Hz) driven by arc length
  // only — never world x/z, which snaps when the nearest sample index jumps and reads as
  // per-frame buzz. Amplitude is capped at <=1.5cm: gravel texture lives in camera
  // micro-shake, dust and audio, NOT in whole-body vertical chatter. Events (crests,
  // landings, solid impacts) may still kick the spring; the clamp absorbs them.
  const springK = 'suspensionStiffness' in track ? track.suspensionStiffness : CHASSIS_SPRING_K;
  const springDamping = 2 * Math.sqrt(springK);
  const speedRatio = THREE.MathUtils.clamp(state.speedMs / 24, 0, 1);
  // visualRoughness spans two scales (R345/Katberg 0.004-0.022, custom builder 0.1-0.5);
  // map both onto a subtle amplitude capped at GRAVEL_CHATTER_CAP_M (1.5cm).
  const roughScale = THREE.MathUtils.clamp(surf.visualRoughness * 2.5, 0, 1);
  const roughAmp =
    GRAVEL_CHATTER_CAP_M * roughScale * THREE.MathUtils.lerp(0.25, 1, speedRatio);
  const surfaceRoughTarget = state.isGrounded
    ? roughAmp *
      (0.5 * Math.sin(state.distanceM * 0.23) +
        0.32 * Math.sin(state.distanceM * 0.61 + 1.7) +
        0.18 * Math.sin(state.distanceM * 1.13 + 4.1))
    : 0;
  const chassisAccel =
    (surfaceRoughTarget - state.chassisBounceY) * springK -
    state.chassisBounceVel * springDamping;
  state.chassisBounceVel += chassisAccel * clampedDt;
  state.chassisBounceY = THREE.MathUtils.clamp(
    state.chassisBounceY + state.chassisBounceVel * clampedDt,
    -GRAVEL_CHATTER_CAP_M,
    GRAVEL_CHATTER_CAP_M * 0.7
  );

  // Gravel camera/steering micro-shake driver (rendered by the chase camera, never the
  // physics root): a second sum of higher-frequency arc-length sines in the 0.3-2.5cm
  // band. Zero when grounded-or-not transitions or at rest, so it settles to silence.
  const gravelShakeTarget = state.isGrounded
    ? GRAVEL_SHAKE_CAP_M *
      roughScale *
      speedRatio *
      (0.5 * Math.sin(state.distanceM * 2.9 + 0.7) +
        0.3 * Math.sin(state.distanceM * 5.3 + 2.3) +
        0.2 * Math.sin(state.distanceM * 8.1 + 5.1))
    : 0;
  state.gravelShake = THREE.MathUtils.damp(state.gravelShake, gravelShakeTarget, 14, clampedDt);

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
  const baseRoll = terrainSlopeRoll;

  const targetPitch = basePitch + THREE.MathUtils.clamp(-state.longAccelFiltered * 0.0024, -0.055, 0.055);
  const targetRoll = baseRoll + THREE.MathUtils.clamp(state.yawRate * vFwd * 0.0022, -0.085, 0.085);

  state.pitchVel += ((targetPitch - state.pitch) * ATTITUDE_SPRING_K - state.pitchVel * ATTITUDE_SPRING_DAMPING) * clampedDt;
  state.rollVel += ((targetRoll - state.roll) * ATTITUDE_SPRING_K - state.rollVel * ATTITUDE_SPRING_DAMPING) * clampedDt;
  state.pitch += state.pitchVel * clampedDt;
  state.roll += state.rollVel * clampedDt;

  // Close-ratio 5/6-speed rally sequential gearbox & RPM scaled to each car's topSpeedKmh and redlineRpm
  const kmh = state.speedMs * 3.6;
  const maxGears = spec.gearCount;
  const gearRatios =
    maxGears === 6
      ? [0, 0.21, 0.38, 0.54, 0.70, 0.85, 1.00]
      : [0, 0.23, 0.44, 0.64, 0.82, 1.00];
  const gearThresholds = gearRatios.map((frac) => frac * spec.topSpeedKmh);
  let g = 1;
  for (let i = 1; i <= maxGears; i++) {
    if (kmh >= gearThresholds[i - 1]) g = i;
  }
  state.gear = g;
  const low = gearThresholds[g - 1];
  const high = gearThresholds[g];
  const gearFrac = THREE.MathUtils.clamp((kmh - low) / Math.max(1, high - low), 0, 1);
  const idleRpm = Math.round(spec.redlineRpm * 0.17);
  const upshiftDropFrac = g === 1 ? 0 : 0.34;
  const effFrac = THREE.MathUtils.lerp(upshiftDropFrac, 1.0, gearFrac);
  const targetRpm = Math.min(
    spec.redlineRpm + 250,
    idleRpm + effFrac * (spec.redlineRpm - idleRpm) + state.slipFactor * (spec.redlineRpm * 0.08)
  );
  state.rpm = THREE.MathUtils.damp(state.rpm, targetRpm, 16, clampedDt);
}

export function stepRivalAI(
  rival: RivalState,
  _playerDistanceM: number,
  track: AnyRallyTrack,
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

  const totalDistM = 'totalDistanceM' in track ? track.totalDistanceM : STAGE_TOTAL_METERS;
  // Plan ahead for corners; speed changes are bounded so Slate does not rubber-band.
  const stageScale = totalDistM / Math.max(1, track.totalWorldLength);
  const lookAhead = Math.max(25, rival.speedMs * 2.2 * stageScale);
  let maxCurvature = 0;
  for (let i = 0; i <= 4; i++) {
    const sample = track.getSampleAtDistance(rival.distanceM + lookAhead * i / 4);
    maxCurvature = Math.max(maxCurvature, sample.curvature);
  }
  const cornerSpeed = Math.sqrt(5.5 / Math.max(0.004, maxCurvature));
  const localWater = track.getLocalWater(rival.pos.x, rival.pos.z);
  const targetSpeed = Math.min(28 - localWater.coverage * 3, Math.max(9, cornerSpeed));
  const acceleration = targetSpeed < rival.speedMs ? 11 : 5;
  rival.speedMs = THREE.MathUtils.clamp(targetSpeed, rival.speedMs - acceleration * clampedDt, rival.speedMs + acceleration * clampedDt);
  if (rival.distanceM >= totalDistM) rival.speedMs = 0;
  const speedMs = rival.speedMs;
  rival.distanceM = Math.min(totalDistM, rival.distanceM + speedMs * stageScale * clampedDt);
  const tCont = THREE.MathUtils.clamp(rival.distanceM / totalDistM, 0, 1);
  const curvePos = track.curve.getPointAt(tCont);
  const curveTan = track.curve.getTangentAt(tCont).normalize();
  const profile = track.getSampleAtDistance(rival.distanceM);
  if (!('stageId' in track) && Math.abs(rival.distanceM - FORD.distanceM) < FORD.flatHalfLengthM + FORD.rampLengthM) {
    curvePos.y = profile.position.y;
    curveTan.copy(profile.tangent);
  }
  const curveRight = new THREE.Vector3(-curveTan.z, 0, curveTan.x).normalize();

  const desiredLat = Math.sin(rival.distanceM * 0.015) * 1.9;
  rival.lateralOffset = THREE.MathUtils.damp(rival.lateralOffset, desiredLat, 3, clampedDt);

  rival.pos.copy(curvePos).addScaledVector(curveRight, rival.lateralOffset);
  rival.pos.y = sampleDrivableGroundY(track, rival.pos.x, rival.pos.z, Math.floor(rival.distanceM / 4)).height || rival.pos.y + ROAD_SURFACE_OFFSET;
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

export function getActivePaceNote(distanceM: number, notes: readonly PaceNote[] = PACE_NOTES): PaceNote {
  let active = notes[0];
  for (let i = 0; i < notes.length; i++) {
    if (distanceM >= notes[i].triggerDist) {
      active = notes[i];
    }
  }
  return active;
}
