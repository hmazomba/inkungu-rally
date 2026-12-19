export type GamePhase = 'title' | 'playing' | 'paused' | 'finished' | 'replay';

export type DriveMode = 'stage' | 'freeroam' | 'network_stage';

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
  horsepower: number;
  massKg: number;
  awdRearBias: number;
  redlineRpm: number;
  gearCount: 5 | 6;
  topSpeedKmh: number;
  accel: number;
  torqueLow: number;
  torquePeak: number;
  torquePeakFrac: number;
  torqueHigh: number;
  aeroDrag: number;
  aeroDownforce: number;
  brakeForce: number;
  reverseAccel: number;
  lateralGrip: number;
  turnRate: number;
  driftYawBoost: number;
  driftFactor: number;
  targetLength: number;
  colliderHalfWidth: number;
  colliderHalfLength: number;
}

export const CAR_SPECS: Record<VehicleId, CarSpec> = {
  brz: {
    id: 'brz',
    name: 'Subaru BRZ',
    subtitle: 'RWD Rally · 340 hp · 192 km/h',
    modelUrl: '/models/vehicle_-_subaru_brz_rocket_bunny.glb',
    drivetrain: 'RWD',
    horsepower: 340,
    massKg: 1220,
    awdRearBias: 1.0,
    redlineRpm: 7400,
    gearCount: 6,
    topSpeedKmh: 192,
    accel: 7.6,
    torqueLow: 0.9,
    torquePeak: 1.08,
    torquePeakFrac: 0.44,
    torqueHigh: 0.64,
    aeroDrag: 0.00088,
    aeroDownforce: 0.08,
    brakeForce: 28,
    reverseAccel: 10,
    lateralGrip: 0.94,
    turnRate: 2.82,
    driftYawBoost: 2.25,
    driftFactor: 1.24,
    targetLength: 4.25,
    colliderHalfWidth: 0.94,
    colliderHalfLength: 2.06,
  },
  alfa155: {
    id: 'alfa155',
    name: 'Alfa Romeo 155 TI',
    subtitle: 'AWD DTM · 490 hp · 214 km/h',
    modelUrl: '/models/ac_-_alfa_romeo_155_v6_ti_free.glb',
    drivetrain: 'AWD',
    horsepower: 490,
    massKg: 1040,
    awdRearBias: 0.67,
    redlineRpm: 10500,
    gearCount: 6,
    topSpeedKmh: 214,
    accel: 9.2,
    torqueLow: 0.8,
    torquePeak: 1.14,
    torquePeakFrac: 0.58,
    torqueHigh: 0.82,
    aeroDrag: 0.00102,
    aeroDownforce: 0.24,
    brakeForce: 34,
    reverseAccel: 10.5,
    lateralGrip: 1.06,
    turnRate: 2.72,
    driftYawBoost: 1.85,
    driftFactor: 0.98,
    targetLength: 4.45,
    colliderHalfWidth: 0.84,
    colliderHalfLength: 2.16,
  },
  hoonicorn: {
    id: 'hoonicorn',
    name: 'Hoonicorn AWD',
    subtitle: 'Twin-Turbo · 1,400 hp · 236 km/h',
    modelUrl: '/models/hoonicorn_ken_block.glb',
    drivetrain: 'AWD',
    horsepower: 1400,
    massKg: 1360,
    awdRearBias: 0.55,
    redlineRpm: 7500,
    gearCount: 6,
    topSpeedKmh: 236,
    accel: 11.4,
    torqueLow: 0.92,
    torquePeak: 1.24,
    torquePeakFrac: 0.38,
    torqueHigh: 0.84,
    aeroDrag: 0.00095,
    aeroDownforce: 0.14,
    brakeForce: 33,
    reverseAccel: 12,
    lateralGrip: 0.95,
    turnRate: 2.82,
    driftYawBoost: 2.45,
    driftFactor: 1.34,
    targetLength: 4.55,
    colliderHalfWidth: 0.92,
    colliderHalfLength: 2.2,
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
  direction: 'left' | 'right' | 'hairpin-left' | 'hairpin-right' | 'crest' | 'drift' | 'finish';
  severity: 1 | 2 | 3 | 4 | 5 | 6;
  callText: string;
  subText: string;
  triggerDist: number;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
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
  bestTimeSec: number | null;
  topSpeedKmh: number;
  fogDensity: number;
  mistLevel: number;
  atmosphereLabel: string;
  cameraMode: CameraMode;
  activeCameraView: 'elevated' | 'chase' | 'hood';
  paceNote: PaceNote;
  offTrackWarning: boolean;
  offRoadSecondsRemaining: number;
  recoveryNotice: 'none' | 'off_track' | 'cliff_drop';
  driveMode?: DriveMode;
  roadLabel?: string;
  osmSurface?: 'asphalt' | 'soil' | 'gravel' | 'wet_mud';
  posX?: number;
  posZ?: number;
  yaw?: number;
  stageId?: string;
  stageName?: string;
  stageVariant?: 'full' | 'short' | 'reverse' | 'surface_cut';
  stageCountdownSec?: number;
  stageStarted?: boolean;
  stageWrongWay?: boolean;
  stageSplitLabel?: string | null;
  stageSplitDeltaSec?: number | null;
  stagePathXZ?: Array<[number, number]>;
  stageElevProfile?: number[];
  roadRef?: string;
  gripFactor?: number;
}

export interface ControlInputs {
  throttle: number;
  brake: number;
  steer: number;
  handbrake: boolean;
}
