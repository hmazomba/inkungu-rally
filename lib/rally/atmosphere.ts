import * as THREE from 'three';

export type AtmosphereTier =
  | 'Clear Valley'
  | 'Foothill Haze'
  | 'Drifting Mist'
  | 'Inkungu Cloud'
  | 'Summit Mist';

export interface AmatholeAtmosphereState {
  mistFactor: number;
  foothillFactor: number;
  summitFactor: number;
  bankSurge: number;
  fogDensity: number;
  baseFogDensity: number;
  visibilityM: number;
  fogColor: THREE.Color;
  skyHorizon: THREE.Color;
  skyZenith: THREE.Color;
  skyCloudAlpha: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  hemiIntensity: number;
  headlightAlpha: number;
  sunbeamOpacity: number;
  valleyWispOpacity: number;
  highBankOpacity: number;
  localVeilOpacity: number;
  tierLabel: AtmosphereTier;
}

export const AMATHOLE_FOG_CONFIG = {
  valleyDensity: 0.00115,
  foothillDensity: 0.00235,
  inkunguDensity: 0.0064,
  summitDensity: 0.0092,
  maxBankSurgeDelta: 0.0018,
  minDensity: 0.001,
  maxDensity: 0.0115,
} as const;

// Pre-allocated palette stops (zero render-loop allocations)
const _valleyFog = new THREE.Color(0xcad8d3);
const _foothillFog = new THREE.Color(0xc6d3d0);
const _inkunguFog = new THREE.Color(0xbac8cf);
const _summitFog = new THREE.Color(0xb2c0c8);

const _valleyZenith = new THREE.Color(0x6199cc);
const _foothillZenith = new THREE.Color(0x6d99bc);
const _inkunguZenith = new THREE.Color(0x94aab6);
const _summitZenith = new THREE.Color(0x9eabb3);

const _valleySun = new THREE.Color(0xfff0d4);
const _inkunguSun = new THREE.Color(0xe1ebf0);
const _summitSun = new THREE.Color(0xd2dde4);

const _valleyHemiSky = new THREE.Color(0x9bc4e2);
const _summitHemiSky = new THREE.Color(0xb7cbd6);

const _valleyHemiGround = new THREE.Color(0x344a1e);
const _summitHemiGround = new THREE.Color(0x384b36);

export function createAmatholeAtmosphereState(): AmatholeAtmosphereState {
  return {
    mistFactor: 0,
    foothillFactor: 0,
    summitFactor: 0,
    bankSurge: 0,
    fogDensity: AMATHOLE_FOG_CONFIG.valleyDensity,
    baseFogDensity: AMATHOLE_FOG_CONFIG.valleyDensity,
    visibilityM: 3400,
    fogColor: _valleyFog.clone(),
    skyHorizon: _valleyFog.clone(),
    skyZenith: _valleyZenith.clone(),
    skyCloudAlpha: 0,
    sunColor: _valleySun.clone(),
    sunIntensity: 2.32,
    hemiSkyColor: _valleyHemiSky.clone(),
    hemiGroundColor: _valleyHemiGround.clone(),
    hemiIntensity: 0.78,
    headlightAlpha: 0,
    sunbeamOpacity: 0.11,
    valleyWispOpacity: 0.08,
    highBankOpacity: 0,
    localVeilOpacity: 0,
    tierLabel: 'Clear Valley',
  };
}

function getTierLabel(mistFactor: number, summitFactor: number, foothillFactor: number): AtmosphereTier {
  if (summitFactor > 0.58) return 'Summit Mist';
  if (mistFactor > 0.62) return 'Inkungu Cloud';
  if (mistFactor > 0.24) return 'Drifting Mist';
  if (foothillFactor > 0.35) return 'Foothill Haze';
  return 'Clear Valley';
}

/**
 * Pure, zero-allocation Amathole mountain weather solver.
 * Shifts smoothly from crisp sunlit Alice valley air (520m ASL) through foothill
 * ravine haze (~720-930m) into cool drifting Inkungu cloud forest (930-1,140m)
 * and rolling summit fog banks across the Hogsback plateau (1,140-1,300m).
 */
export function sampleAmatholeAtmosphere(
  elevationM: number,
  distanceM: number,
  timeSec: number,
  out: AmatholeAtmosphereState
): AmatholeAtmosphereState {
  const elev = Number.isFinite(elevationM) ? elevationM : 520;
  const dist = Number.isFinite(distanceM) ? distanceM : 0;
  const t = Number.isFinite(timeSec) ? timeSec : 0;

  const foothillFactor = Math.max(
    THREE.MathUtils.smoothstep(elev, 640, 910),
    THREE.MathUtils.smoothstep(dist, 560, 1080) * 0.9
  );
  const mistFactor = Math.max(
    THREE.MathUtils.smoothstep(elev, 915, 1135),
    THREE.MathUtils.smoothstep(dist, 1260, 1780)
  );
  const summitFactor = Math.max(
    THREE.MathUtils.smoothstep(elev, 1110, 1290),
    THREE.MathUtils.smoothstep(dist, 2250, 3900)
  );

  // Rolling Amathole mist banks swell and briefly part over time & ridge position
  const spatialPhase = dist * 0.0028 + elev * 0.008;
  const waveA = 0.5 + 0.5 * Math.sin(t * 0.16 + spatialPhase);
  const waveB = 0.5 + 0.5 * Math.sin(t * 0.095 - spatialPhase * 0.62 + 1.9);
  const bankSurge = THREE.MathUtils.clamp(waveA * 0.62 + waveB * 0.38, 0, 1);
  const surgeStrength = foothillFactor * 0.18 + mistFactor * 0.58 + summitFactor * 0.24;
  const centeredWave = (bankSurge - 0.35) * surgeStrength;

  // Piecewise elevation ramp for FogExp2 density
  let baseFogDensity = THREE.MathUtils.lerp(
    AMATHOLE_FOG_CONFIG.valleyDensity,
    AMATHOLE_FOG_CONFIG.foothillDensity,
    foothillFactor
  );
  baseFogDensity = THREE.MathUtils.lerp(
    baseFogDensity,
    AMATHOLE_FOG_CONFIG.inkunguDensity,
    mistFactor
  );
  baseFogDensity = THREE.MathUtils.lerp(
    baseFogDensity,
    AMATHOLE_FOG_CONFIG.summitDensity,
    summitFactor
  );

  const fogDensity = THREE.MathUtils.clamp(
    baseFogDensity + centeredWave * AMATHOLE_FOG_CONFIG.maxBankSurgeDelta,
    AMATHOLE_FOG_CONFIG.minDensity,
    AMATHOLE_FOG_CONFIG.maxDensity
  );

  // Atmospheric color shift: warm golden valley -> crisp cool slate-blue cloud forest
  out.fogColor.copy(_valleyFog);
  out.fogColor.lerp(_foothillFog, foothillFactor * 0.85);
  out.fogColor.lerp(_inkunguFog, mistFactor);
  out.fogColor.lerp(_summitFog, summitFactor * 0.85);
  out.skyHorizon.copy(out.fogColor);

  out.skyZenith.copy(_valleyZenith);
  out.skyZenith.lerp(_foothillZenith, foothillFactor * 0.7);
  out.skyZenith.lerp(_inkunguZenith, mistFactor);
  out.skyZenith.lerp(_summitZenith, summitFactor * 0.85);

  out.skyCloudAlpha = THREE.MathUtils.clamp(
    foothillFactor * 0.18 + mistFactor * 0.55 + summitFactor * 0.24 + centeredWave * 0.12,
    0,
    0.96
  );

  out.sunColor.copy(_valleySun);
  out.sunColor.lerp(_inkunguSun, mistFactor);
  out.sunColor.lerp(_summitSun, summitFactor * 0.65);

  out.sunIntensity = THREE.MathUtils.clamp(
    THREE.MathUtils.lerp(2.32, 1.48, mistFactor) - summitFactor * 0.26 - centeredWave * 0.16,
    1.05,
    2.45
  );

  out.hemiSkyColor.copy(_valleyHemiSky).lerp(_summitHemiSky, mistFactor * 0.85 + summitFactor * 0.15);
  out.hemiGroundColor.copy(_valleyHemiGround).lerp(_summitHemiGround, mistFactor);
  out.hemiIntensity = THREE.MathUtils.lerp(0.78, 0.96, mistFactor * 0.75 + summitFactor * 0.25);

  out.headlightAlpha = THREE.MathUtils.clamp(
    THREE.MathUtils.smoothstep(mistFactor, 0.18, 0.88) + summitFactor * 0.2 + Math.max(0, centeredWave) * 0.14,
    0,
    1
  );

  out.sunbeamOpacity = THREE.MathUtils.lerp(
    0.115,
    0.025,
    THREE.MathUtils.clamp(mistFactor * 0.85 + summitFactor * 0.25, 0, 1)
  );

  // Layer opacities for the 3 GPU-animated Amathole mist decks
  out.valleyWispOpacity = THREE.MathUtils.clamp(
    0.1 + foothillFactor * 0.18 + mistFactor * 0.14 + bankSurge * 0.08,
    0.06,
    0.42
  );
  out.highBankOpacity = THREE.MathUtils.clamp(
    foothillFactor * 0.08 + mistFactor * 0.34 + summitFactor * 0.18 + centeredWave * 0.12,
    0,
    0.58
  );
  out.localVeilOpacity = THREE.MathUtils.clamp(
    THREE.MathUtils.smoothstep(mistFactor, 0.12, 0.85) * 0.24 + summitFactor * 0.12 + Math.max(0, centeredWave) * 0.08,
    0,
    0.38
  );

  // Approximate meteorological visibility (5% contrast threshold for FogExp2)
  out.visibilityM = Math.round(Math.sqrt(Math.log(20)) / Math.max(0.0005, fogDensity));

  out.mistFactor = mistFactor;
  out.foothillFactor = foothillFactor;
  out.summitFactor = summitFactor;
  out.bankSurge = bankSurge;
  out.fogDensity = fogDensity;
  out.baseFogDensity = baseFogDensity;
  out.tierLabel = getTierLabel(mistFactor, summitFactor, foothillFactor);
  return out;
}
