import { RallyTrack, STAGE_SECTORS, STAGE_TOTAL_METERS } from './trackSpline.ts';
import { StageZone } from './types.ts';

export interface ElevationProfilePoint {
  distanceM: number;
  progress: number;
  elevationM: number;
  zone: StageZone;
}

export interface ElevationLandmark {
  id: string;
  label: string;
  shortLabel: string;
  distanceM: number;
  progress: number;
  elevationM: number;
  zone: StageZone;
}

export interface StageElevationProfile {
  points: ElevationProfilePoint[];
  landmarks: ElevationLandmark[];
  minElevationM: number;
  maxElevationM: number;
  totalDistanceM: number;
  mistStartProgress: number;
  summitStartProgress: number;
}

export function buildStageElevationProfile(
  track: RallyTrack = new RallyTrack(),
  steps = 72
): StageElevationProfile {
  const safeSteps = Math.max(12, Math.floor(steps));
  const points: ElevationProfilePoint[] = [];
  let minElevationM = Infinity;
  let maxElevationM = -Infinity;

  for (let i = 0; i <= safeSteps; i++) {
    const progress = i / safeSteps;
    const distanceM = progress * STAGE_TOTAL_METERS;
    const sample = track.getSampleAtDistance(distanceM);
    minElevationM = Math.min(minElevationM, sample.elevationM);
    maxElevationM = Math.max(maxElevationM, sample.elevationM);
    points.push({
      distanceM,
      progress,
      elevationM: sample.elevationM,
      zone: sample.zone,
    });
  }

  // Ensure the chart baseline cleanly covers Alice (520m) through Hogsback (1,300m)
  minElevationM = Math.min(520, minElevationM);
  maxElevationM = Math.max(1300, maxElevationM);

  const sawmillStart = STAGE_SECTORS.find((s) => s.zone === 'sawmill')?.startM ?? 1080;
  const forestStart = STAGE_SECTORS.find((s) => s.zone === 'forest')?.startM ?? 1265;
  const plateauStart = STAGE_SECTORS.find((s) => s.zone === 'plateau')?.startM ?? 2200;

  const landmarkDefs: { id: string; label: string; shortLabel: string; distanceM: number }[] = [
    { id: 'alice', label: 'Alice', shortLabel: 'A', distanceM: 0 },
    { id: 'sawmill', label: 'Sawmill', shortLabel: 'S', distanceM: sawmillStart },
    { id: 'mist', label: 'Amathole Mist', shortLabel: 'M', distanceM: forestStart },
    { id: 'plateau', label: 'Plateau', shortLabel: 'P', distanceM: plateauStart },
    { id: 'hogsback', label: 'Hogsback', shortLabel: 'H', distanceM: STAGE_TOTAL_METERS },
  ];

  const landmarks: ElevationLandmark[] = landmarkDefs.map((def) => {
    const sample = track.getSampleAtDistance(def.distanceM);
    return {
      ...def,
      progress: def.distanceM / STAGE_TOTAL_METERS,
      elevationM: sample.elevationM,
      zone: sample.zone,
    };
  });

  return {
    points,
    landmarks,
    minElevationM,
    maxElevationM,
    totalDistanceM: STAGE_TOTAL_METERS,
    mistStartProgress: forestStart / STAGE_TOTAL_METERS,
    summitStartProgress: plateauStart / STAGE_TOTAL_METERS,
  };
}

export function sampleElevationProfileAtProgress(
  profile: StageElevationProfile,
  progress: number
): number {
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const maxIdx = profile.points.length - 1;
  const scaled = clamped * maxIdx;
  const idx = Math.min(maxIdx - 1, Math.floor(scaled));
  const frac = scaled - idx;
  const a = profile.points[idx].elevationM;
  const b = profile.points[idx + 1].elevationM;
  return a + (b - a) * frac;
}

export function getAltitudeGainM(elevationM: number, baseElevationM = 520): number {
  if (!Number.isFinite(elevationM)) return 0;
  return Math.max(0, Math.round(elevationM - baseElevationM));
}
