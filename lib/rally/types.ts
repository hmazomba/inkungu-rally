export type GamePhase = 'title' | 'playing' | 'paused' | 'finished';

export type StageZone = 'drift' | 'switchbacks' | 'sawmill' | 'forest' | 'plateau';

export type SurfaceType = 'dry_clay' | 'water_drift' | 'pine_needles' | 'mossy_stone';

export type CameraMode = 'auto' | 'elevated' | 'chase' | 'hood';

export type VehicleId = 'brz' | 'alfa155' | 'hoonicorn';

export interface CarSpec {
  id: VehicleId;
  name: string;
  subtitle: string;
  modelUrl: string;
  drivetrain: 'AWD' | 'RWD';
  topSpeedKmh: number;
  accel: number;
  brakeForce: number;
  reverseAccel: number;
  lateralGrip: number;
  turnRate: number;
  driftYawBoost: number;
  driftFactor: number;
  targetLength: number;
}

export const CAR_SPECS: Record<VehicleId, CarSpec> = {
  brz: {
    id: 'brz',
    name: 'Subaru BRZ',
    subtitle: 'RWD Drift · 158 km/h',
    modelUrl: '/models/vehicle_-_subaru_brz_rocket_bunny.glb',
    drivetrain: 'RWD',
    topSpeedKmh: 158,
    accel: 9.8,
    brakeForce: 22,
    reverseAccel: 8.5,
    lateralGrip: 0.89,
    turnRate: 2.65,
    driftYawBoost: 2.15,
    driftFactor: 1.25,
    targetLength: 4.25,
  },
  alfa155: {
    id: 'alfa155',
    name: 'Alfa Romeo 155 TI',
    subtitle: 'AWD DTM · 170 km/h',
    modelUrl: '/models/ac_-_alfa_romeo_155_v6_ti_free.glb',
    drivetrain: 'AWD',
    topSpeedKmh: 170,
    accel: 11.2,
    brakeForce: 25,
    reverseAccel: 9,
    lateralGrip: 0.95,
    turnRate: 2.5,
    driftYawBoost: 1.85,
    driftFactor: 1.08,
    targetLength: 4.45,
  },
  hoonicorn: {
    id: 'hoonicorn',
    name: 'Hoonicorn AWD',
    subtitle: 'Twin-Turbo · 184 km/h',
    modelUrl: '/models/hoonicorn_ken_block.glb',
    drivetrain: 'AWD',
    topSpeedKmh: 184,
    accel: 13.4,
    brakeForce: 27,
    reverseAccel: 10,
    lateralGrip: 0.86,
    turnRate: 2.75,
    driftYawBoost: 2.35,
    driftFactor: 1.35,
    targetLength: 4.55,
  },
};

export interface VehicleOption {
  id: VehicleId;
  name: string;
  subtitle: string;
  glbUrl: string;
}

export const VEHICLE_CATALOG: VehicleOption[] = [
  {
    id: 'brz',
    name: CAR_SPECS.brz.name,
    subtitle: CAR_SPECS.brz.subtitle,
    glbUrl: CAR_SPECS.brz.modelUrl,
  },
  {
    id: 'alfa155',
    name: CAR_SPECS.alfa155.name,
    subtitle: CAR_SPECS.alfa155.subtitle,
    glbUrl: CAR_SPECS.alfa155.modelUrl,
  },
  {
    id: 'hoonicorn',
    name: CAR_SPECS.hoonicorn.name,
    subtitle: CAR_SPECS.hoonicorn.subtitle,
    glbUrl: CAR_SPECS.hoonicorn.modelUrl,
  },
];

export function pickOpponentCarSpec(playerCarId: VehicleId): CarSpec {
  const candidates = Object.values(CAR_SPECS).filter((c) => c.id !== playerCarId);
  return candidates[Math.floor(Math.random() * candidates.length)];
}

export interface PaceNote {
  id: string;
  direction: 'left' | 'right' | 'hairpin-left' | 'hairpin-right' | 'crest' | 'drift' | 'sawmill' | 'finish';
  severity: 1 | 2 | 3 | 4 | 5 | 6;
  callText: string;
  subText: string;
  triggerDist: number;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  rpm: number;
  gear: number;
  driftAngleDeg: number;
  zone: StageZone;
  zoneLabel: string;
  surface: SurfaceType;
  surfaceLabel: string;
  distanceM: number;
  totalDistanceM: number;
  elevationM: number;
  progress: number;
  elapsedSec: number;
  countdownSec: number;
  bestTimeSec: number | null;
  sectorSplit: { sector: number; elapsedSec: number; deltaSec: number | null } | null;
  gymkhanaScore: number;
  gymkhanaProgress: number;
  gymkhanaComplete: boolean;
  fogDensity: number;
  cameraMode: CameraMode;
  activeCameraView: 'elevated' | 'chase' | 'hood';
  paceNote: PaceNote;
  rivalGapM: number;
  offTrackWarning: boolean;
  offRoadSecondsRemaining: number;
  recoveryNotice: 'none' | 'off_track' | 'cliff_drop';
}

export interface ControlInputs {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
}
