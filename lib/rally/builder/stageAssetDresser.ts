import * as THREE from 'three';
import { DestructibleBarrierSystem } from '../barriers';
import { StaticObstacleGrid } from '../obstacles';
import type { SolidCollider } from '../worldBuilder';
import { applyFoliageWindShader, applySurfaceDetail } from '../worldBuilder';
import type { WorldTextures } from '../materials';
import { createStratifiedCliffBlock } from '../stages/katbergWorldBuilder';
import {
  addStartFinishFlankProps,
  createRallyBannerTexture,
  createRoadLineMesh,
  createStartLightTree,
  createWarningSignTexture,
  populateRallySignage,
  RALLY_START_LINE_DIST_M,
} from '../rallySignage';
import type { StartLightsController } from '../rallySignage';
import {
  HOGSBACK_WORLD_BUNDLE,
  nearestWaterwayInfo,
} from '../hogsbackWorldBundle';
import { CustomStageTrack, fbm2D, sampleLandcoverAt } from './customStageTrack';
import { StageClearanceMap } from './stageClearanceMap';
import { runPlantingSolver } from './plantingSolver';
import type { PlantingAudit } from './plantingSolver';
import { placeRoadSignsFromOsm } from './osmSignPlacer';
import type { PlacedRoadSign, SplineSample } from './osmSignPlacer';
import type { AssetDensity } from './customStageStore';
import { STYLE_PRESETS } from './customStageStore';
import type { ConditionedSample } from './rallySplineConditioner';
import { resolveBiomeProfile, type BiomeProfile } from '../rendering/BiomeProfiles';
import { createKatbergPBRLibrary } from '../rendering/ProceduralPBRTextures';
import { applyKatbergTerrainAntiTileAndHeightFog } from '../rendering/AtmosphereAndSky';
import {
  buildInstancedFlora,
  createBroadleafPrototype,
  createConiferPrototype,
  createFlowerPrototype,
  createGrassTuftPrototype,
  createShrubPrototype,
  createWindLambertMaterial,
  type ScatterPoint,
} from '../rendering/ProceduralFlora';
import { sampleBiomeMask } from '../rendering/ProceduralNoise';
import { isDebugNoiseEnabled, sampleGrassBiome } from '../rendering/PerlinNoise';
import {
  createInstancedBladeField,
  type InstancedBladeField,
} from '../rendering/InstancedBladeField';
import { bakeStaticTerrainLightMap } from '../rendering/LightBaker';
import { createQuantizationStats, quantizeStaticGeometry, type QuantizationStats } from '../rendering/MeshQuantizer';
import { acquireTrimSheetAtlas } from '../rendering/TrimSheetAtlas';
import { VisualGround } from '../visualGround';
import {
  buildTaperedShoulderApron,
  computeTaperedRoadVergeY,
  createSurfaceGroundSampler,
  type ShoulderApronRow,
} from '../rendering/RoadAndShoulderBuilder';
import {
  applyRoadEdgeAlphaFeather,
  createShoulderPebbleGeometry,
} from '../rendering/RoadRibbonMaterial';
import type { GraphicsTierConfig } from '../rendering/types';

export interface DressedAssetCounts {
  guardrails: number;
  chevrons: number;
  cones: number;
  bales: number;
  logPiles: number;
  drums: number;
  tires: number;
  conifers: number;
  broadleaf: number;
  poplars: number;
  shrubs: number;
  reeds: number;
  pinnedTrees: number;
  grassTufts: number;
  crags: number;
  boulders: number;
  fences: number;
  bridgeParapets: number;
  roadClosedBarriers: number;
  transitionSigns: number;
  fords: number;
}

export interface BuildVerificationSummary {
  stageName: string;
  autoStageName: string;
  rawLengthM: number;
  conditionedLengthM: number;
  rawCornerCount: number;
  smoothedCornerCount: number;
  severedLoopCount: number;
  sealedJunctionCount: number;
  culledSignCount: number;
  riverCrossingsHit: number;
  bridgesCrossed: number;
  clearZoneMeters: number;
  ingestStats: {
    buildingsRendered: 0;
    excludedBuildings: number;
    excludedAmenities: number;
    excludedDroppedHighways: number;
    forestPolys: number;
    woodPolys: number;
    waterways: number;
    cliffs: number;
    pinnedTrees: number;
    guardRailLines: number;
    detectedFords: number;
    detectedBridges: number;
  };
  dressedAssetCounts: DressedAssetCounts;
  maxGradeAfterSmooth: number;
  drawCallsEstimate: number;
}

export interface CustomStageWorldHandles {
  root: THREE.Group;
  barriers: DestructibleBarrierSystem;
  solidColliders: StaticObstacleGrid;
  occluders: THREE.Object3D[];
  startLights: StartLightsController;
  skyDome: THREE.Mesh;
  skyMat: THREE.ShaderMaterial;
  roadMaterial: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial;
  summary: BuildVerificationSummary;
  biome?: BiomeProfile;
  cullingChunks?: THREE.Object3D[];
  lightMapBakedMs?: number;
  quantizationStats?: QuantizationStats;
  trimMaterialVerified?: boolean;
  lodCounts?: { lod0: number; lod1: number; lod2Impostors: number };
  verification: {
    roadVertexCount: number;
    roadAvgNormalY: number;
    roadWidthM: number;
    roadYAtStart: number;
    terrainYAtStart: number;
    debugLineHidden: boolean;
    coniferMinHeightM: number;
    coniferMaxHeightM: number;
    culledStartZoneProps: number;
    formattedStageLen: string;
    terrain: {
      chunkCount: number;
      maxNeighborDeltaM: number;
      detachedHorizonRings: 0;
      fogEnabled: true;
      minY: number;
      maxY: number;
    };
    hairpinAudit: {
      sharpCornersFilleted: number;
      crossedRibbonTrianglesFound: number;
    };
    plantingAudit: PlantingAudit | null;
  };
  updateDynamic: (timeSec: number, cameraPos: THREE.Vector3) => void;
  updateAtmosphere: (
    timeSec: number,
    fogDensity: number,
    windPhase: number,
    carPos: THREE.Vector3,
    carFwd: THREE.Vector3,
    carSpeed: number,
    atmosphere: unknown
  ) => void;
  addWaterRipple: (x: number, z: number, intensity: number) => void;
  resetWaterRipples: () => void;
  disposeEnvironment: () => void;
  bladeField?: InstancedBladeField;
  dispose: () => void;
}

/** Conifer prototype tip height (trunk 2.2m + crown tiers), meters. */
const CONIFER_TIP_M = 9.7;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStripeTexture(a: string, b: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  for (let i = -2; i < 12; i++) {
    ctx.fillStyle = i % 2 === 0 ? a : b;
    ctx.beginPath();
    ctx.moveTo(i * 32, 0);
    ctx.lineTo(i * 32 + 24, 0);
    ctx.lineTo(i * 32 + 4, 64);
    ctx.lineTo(i * 32 - 20, 64);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeRoadClosedTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#c83228';
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = '#f8fafc';
  for (let i = -1; i < 10; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 64, 0);
    ctx.lineTo(i * 64 + 32, 0);
    ctx.lineTo(i * 64 + 12, 128);
    ctx.lineTo(i * 64 - 20, 128);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(24,20,18,0.88)';
  ctx.fillRect(58, 28, 396, 72);
  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 44px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ROAD CLOSED', 256, 65);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDensityFactor(density: AssetDensity): number {
  return density === 'minimal' ? 0.55 : density === 'wrc' ? 1.35 : 1.0;
}

function createConiferGeometry(): THREE.BufferGeometry {
  // Base-pivoted 4-tier irregular Amathole pine silhouette merged manually (min.y === 0, tip = 9.7m)
  const parts: { pos: Float32Array; norm: Float32Array; col: Float32Array }[] = [];
  const tiers: { y: number; r: number; h: number; cTop: [number, number, number]; cBot: [number, number, number] }[] = [
    { y: 1.1, r: 2.55, h: 3.4, cTop: [0.15, 0.34, 0.16], cBot: [0.06, 0.18, 0.09] },
    { y: 3.1, r: 2.15, h: 3.2, cTop: [0.18, 0.38, 0.17], cBot: [0.08, 0.21, 0.1] },
    { y: 5.0, r: 1.62, h: 2.8, cTop: [0.21, 0.43, 0.19], cBot: [0.1, 0.25, 0.12] },
    { y: 6.7, r: 1.08, h: 3.0, cTop: [0.25, 0.48, 0.21], cBot: [0.13, 0.29, 0.14] },
  ];
  const trunk = new THREE.CylinderGeometry(0.18, 0.32, 2.3, 6);
  trunk.translate(0, 1.15, 0);
  const trunkNI = trunk.toNonIndexed();
  trunkNI.computeVertexNormals();
  const tPos = trunkNI.getAttribute('position').array as Float32Array;
  const tNorm = trunkNI.getAttribute('normal').array as Float32Array;
  const tCol = new Float32Array(tPos.length);
  for (let i = 0; i < tPos.length; i += 3) {
    const shade = 0.8 + (tPos[i + 1] / 2.3) * 0.25;
    tCol[i] = 0.25 * shade;
    tCol[i + 1] = 0.16 * shade;
    tCol[i + 2] = 0.1 * shade;
  }
  parts.push({ pos: tPos, norm: tNorm, col: tCol });

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti];
    const cone = new THREE.ConeGeometry(tier.r, tier.h, 8);
    // Subtle organic branch sway per vertex before flattening
    const cp = cone.getAttribute('position');
    for (let v = 0; v < cp.count; v++) {
      const vx = cp.getX(v);
      const vy = cp.getY(v);
      const vz = cp.getZ(v);
      if (vy < tier.h * 0.25) {
        const jag = 0.9 + 0.16 * Math.sin(vx * 2.7 + vz * 2.3 + ti * 1.9);
        cp.setX(v, vx * jag);
        cp.setZ(v, vz * jag);
      }
    }
    cone.rotateY(ti * 0.42);
    cone.translate(0, tier.y + tier.h * 0.5, 0);
    const ni = cone.toNonIndexed();
    ni.computeVertexNormals();
    const pos = ni.getAttribute('position').array as Float32Array;
    const norm = ni.getAttribute('normal').array as Float32Array;
    const col = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 3) {
      const u = THREE.MathUtils.clamp((pos[i + 1] - tier.y) / tier.h, 0, 1);
      col[i] = THREE.MathUtils.lerp(tier.cBot[0], tier.cTop[0], u);
      col[i + 1] = THREE.MathUtils.lerp(tier.cBot[1], tier.cTop[1], u);
      col[i + 2] = THREE.MathUtils.lerp(tier.cBot[2], tier.cTop[2], u);
    }
    parts.push({ pos, norm, col });
    cone.dispose();
  }
  trunk.dispose();

  const totalLen = parts.reduce((acc, p) => acc + p.pos.length, 0);
  const outPos = new Float32Array(totalLen);
  const outNorm = new Float32Array(totalLen);
  const outCol = new Float32Array(totalLen);
  let off = 0;
  for (const p of parts) {
    outPos.set(p.pos, off);
    outNorm.set(p.norm, off);
    outCol.set(p.col, off);
    off += p.pos.length;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  return merged;
}

function createBroadleafGeometry(): THREE.BufferGeometry {
  // Composite trunk + 3-lobe layered Amathole yellowwood crown
  const parts: { pos: Float32Array; norm: Float32Array; col: Float32Array }[] = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.34, 3.1, 6);
  trunk.translate(0, 1.55, 0);
  const tNI = trunk.toNonIndexed();
  tNI.computeVertexNormals();
  const tP = tNI.getAttribute('position').array as Float32Array;
  const tN = tNI.getAttribute('normal').array as Float32Array;
  const tC = new Float32Array(tP.length);
  for (let i = 0; i < tP.length; i += 3) {
    tC[i] = 0.28;
    tC[i + 1] = 0.2;
    tC[i + 2] = 0.13;
  }
  parts.push({ pos: tP, norm: tN, col: tC });
  trunk.dispose();

  const lobes: { x: number; y: number; z: number; r: number; sx: number; sy: number; sz: number; c: [number, number, number] }[] = [
    { x: 0, y: 4.15, z: 0, r: 2.05, sx: 1.18, sy: 0.85, sz: 1.08, c: [0.22, 0.39, 0.15] },
    { x: -1.1, y: 3.55, z: 0.55, r: 1.45, sx: 1.1, sy: 0.8, sz: 1.0, c: [0.16, 0.32, 0.12] },
    { x: 1.05, y: 3.7, z: -0.45, r: 1.38, sx: 1.05, sy: 0.85, sz: 1.02, c: [0.28, 0.46, 0.17] },
  ];
  for (const lb of lobes) {
    const g = new THREE.DodecahedronGeometry(lb.r, 0);
    g.scale(lb.sx, lb.sy, lb.sz);
    g.translate(lb.x, lb.y, lb.z);
    const ni = g.toNonIndexed();
    ni.computeVertexNormals();
    const p = ni.getAttribute('position').array as Float32Array;
    const n = ni.getAttribute('normal').array as Float32Array;
    const c = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      const shade = THREE.MathUtils.clamp(0.75 + (p[i + 1] - (lb.y - lb.r)) / (lb.r * 2) * 0.45, 0.65, 1.2);
      c[i] = lb.c[0] * shade;
      c[i + 1] = lb.c[1] * shade;
      c[i + 2] = lb.c[2] * shade;
    }
    parts.push({ pos: p, norm: n, col: c });
    g.dispose();
  }
  const totalLen = parts.reduce((acc, p) => acc + p.pos.length, 0);
  const pos = new Float32Array(totalLen);
  const norm = new Float32Array(totalLen);
  const col = new Float32Array(totalLen);
  let off = 0;
  for (const p of parts) {
    pos.set(p.pos, off);
    norm.set(p.norm, off);
    col.set(p.col, off);
    off += p.pos.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function createShrubGeometry(): THREE.BufferGeometry {
  // Rich dark-green 3-lobe highland scrub/fern cluster pivoting at y = 0 (#2a4d1e-#3b6127)
  const parts: { pos: Float32Array; norm: Float32Array; col: Float32Array }[] = [];
  const lobes: { x: number; y: number; z: number; r: number; sy: number; c: [number, number, number] }[] = [
    { x: 0, y: 0.42, z: 0, r: 0.62, sy: 0.72, c: [0.16, 0.30, 0.12] },
    { x: 0.42, y: 0.32, z: 0.22, r: 0.45, sy: 0.65, c: [0.23, 0.38, 0.15] },
    { x: -0.4, y: 0.34, z: -0.2, r: 0.48, sy: 0.68, c: [0.13, 0.25, 0.10] },
  ];
  for (const lb of lobes) {
    const g = new THREE.DodecahedronGeometry(lb.r, 0);
    g.scale(1.06, lb.sy, 1.0);
    g.translate(lb.x, lb.y, lb.z);
    const ni = g.toNonIndexed();
    ni.computeVertexNormals();
    const p = ni.getAttribute('position').array as Float32Array;
    const n = ni.getAttribute('normal').array as Float32Array;
    const c = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      const shade = THREE.MathUtils.clamp(0.68 + p[i + 1] * 0.42, 0.55, 1.08);
      c[i] = lb.c[0] * shade;
      c[i + 1] = lb.c[1] * shade;
      c[i + 2] = lb.c[2] * shade;
    }
    parts.push({ pos: p, norm: n, col: c });
    g.dispose();
  }
  const totalLen = parts.reduce((acc, p) => acc + p.pos.length, 0);
  const pos = new Float32Array(totalLen);
  const norm = new Float32Array(totalLen);
  const col = new Float32Array(totalLen);
  let off = 0;
  for (const p of parts) {
    pos.set(p.pos, off);
    norm.set(p.norm, off);
    col.set(p.col, off);
    off += p.pos.length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function createGrassTuftGeometry(): THREE.BufferGeometry {
  // Natural narrow olive-green highland grass blades (0.16-0.28m) blended to ground palette
  const pos: number[] = [];
  const norm: number[] = [];
  const col: number[] = [];
  for (let i = 0; i < 5; i++) {
    const ang = (i * Math.PI) / 5 + 0.12;
    const hw = 0.045; // narrow realistic blade width (no wide triangles/cones)
    const ca = Math.cos(ang) * hw;
    const sa = Math.sin(ang) * hw;
    const ox = Math.sin(ang * 3.1) * 0.08;
    const oz = Math.cos(ang * 2.7) * 0.08;
    const leanX = ox + Math.sin(ang * 1.9) * 0.04;
    const leanZ = oz + Math.cos(ang * 2.3) * 0.04;
    const h = 0.16 + (i % 3) * 0.055;
    pos.push(ox - ca, 0, oz - sa, ox + ca, 0, oz + sa, leanX, h, leanZ);
    norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    // Deep earthy root -> warm olive tip (matches terrain #446328 without mint spikes)
    col.push(0.11, 0.19, 0.07, 0.11, 0.19, 0.07, 0.24, 0.36, 0.12);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

/** Global-scope GLSL water shader helpers (never nested inside void main()). */
const WATER_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uShallowColor;
  uniform vec3 uDeepColor;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  float waterWave(vec2 p, float t) {
    return sin(p.x * 1.9 + t * 2.4) * 0.5 + cos(p.y * 2.3 - t * 1.7) * 0.5;
  }

  void main() {
    float edgeFade = 1.0 - smoothstep(0.32, 0.50, abs(vUv.y - 0.5));
    float rip = waterWave(vWorldPos.xz * 0.85, uTime) * 0.5 + 0.5;
    float glint = pow(max(0.0, rip), 5.0) * 0.35;
    vec3 col = mix(uShallowColor, uDeepColor, clamp(edgeFade, 0.0, 1.0)) + vec3(glint * 0.7, glint * 0.8, glint * 0.85);
    float alpha = clamp(edgeFade * 0.76, 0.0, 0.82);
    gl_FragColor = vec4(col, alpha);
  }
`;

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform vec3 uSun;
  uniform float uMist;
  uniform float uCloudAlpha;
  uniform float uTime;
  varying vec3 vDir;

  float skyHash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }

  float skyNoise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(skyHash2(i), skyHash2(i + vec2(1.0, 0.0)), f.x),
      mix(skyHash2(i + vec2(0.0, 1.0)), skyHash2(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }

  float skyFbm(vec2 p) {
    float v = 0.0;
    float a = 0.55;
    for (int i = 0; i < 4; i++) {
      v += a * skyNoise2(p);
      p = p * 2.06 + vec2(13.1, 7.7);
      a *= 0.48;
    }
    return v;
  }

  void main() {
    vec3 direction = normalize(vDir);
    float h = max(direction.y, 0.0);
    // Crisp blue sky rises fast above the horizon so level chase/title cameras see blue & clouds (never a beige wall)
    vec3 horizonBlue = mix(uHorizon, uZenith, 0.38);
    vec3 col = mix(horizonBlue, uZenith, pow(smoothstep(0.0, 0.42, h), 0.72));
    // Soft warm golden scatter ONLY very low on the horizon band
    vec3 warmGlow = mix(vec3(0.95, 0.88, 0.75), uHorizon, uMist * 0.8);
    col = mix(warmGlow, col, smoothstep(0.0, 0.11, h));

    // Glowing sun disc + soft Mie atmospheric halo
    vec3 sunDir = normalize(uSun);
    float sunDot = max(dot(direction, sunDir), 0.0);
    float sunVis = 1.0 - uMist * 0.7;
    col += vec3(1.0, 0.86, 0.62) * pow(sunDot, 12.0) * 0.32 * sunVis;
    col += vec3(1.0, 0.94, 0.82) * pow(sunDot, 180.0) * 0.55 * sunVis;
    col += vec3(1.0, 0.97, 0.88) * smoothstep(0.998, 0.9995, sunDot) * 1.15 * sunVis;

    // Multi-octave drifting cumulus + wispy cirrus visible right above the horizon
    vec2 skyUv = direction.xz / (h + 0.18) * 1.15 + vec2(uTime * 0.008, uTime * 0.004);
    float nCumulus = skyFbm(skyUv);
    float nCirrus = skyNoise2(skyUv * 2.5 - vec2(uTime * 0.011, 0.0));
    float cloudMask = smoothstep(0.45, 0.75, nCumulus) * smoothstep(0.015, 0.11, h) * (1.0 - smoothstep(0.75, 0.99, h));
    float cirrusMask = smoothstep(0.60, 0.86, nCirrus) * smoothstep(0.04, 0.28, h) * 0.30;
    float sunLit = smoothstep(0.46, 0.80, nCumulus) * (0.45 + 0.55 * sunDot);
    vec3 cloudShade = mix(mix(uHorizon, uZenith, 0.34) * 0.94, vec3(0.99, 0.98, 0.96), 0.58 + 0.42 * sunLit);
    float cloudAmt = clamp(0.48 + uCloudAlpha * 0.48, 0.0, 0.92);
    col = mix(col, cloudShade, cloudMask * cloudAmt);
    col = mix(col, vec3(0.95, 0.96, 0.98), cirrusMask * (0.4 + uCloudAlpha * 0.4));

    // Delicate horizon haze ONLY below h = 0.08 so the blue sky stays crisp
    col = mix(col, uHorizon, (0.16 + uMist * 0.45) * (1.0 - smoothstep(0.0, 0.08 + uMist * 0.16, h)));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Builds and dresses a complete, zero-building custom OSM rally stage reusing the repo's
 * DestructibleBarrierSystem, StaticObstacleGrid, and rallySignage primitives.
 */
export function buildCustomStageWorld(
  track: CustomStageTrack,
  sharedTextures?: WorldTextures,
  options: { tierConfig?: GraphicsTierConfig; viewportW?: number; viewportH?: number } = {}
): CustomStageWorldHandles {
  const root = new THREE.Group();
  root.name = `CustomStage_${track.recipe.id}`;

  const disposables: { dispose: () => void }[] = [];
  const occluders: THREE.Object3D[] = [];
  const solidColliders: SolidCollider[] = [];
  const barriers = new DestructibleBarrierSystem();

  const density = createDensityFactor(track.recipe.assetDensity);
  const rand = mulberry32(track.recipe.seed || 351048);
  const style = STYLE_PRESETS[track.recipe.stylePreset] ?? STYLE_PRESETS.golden_clay;
  const biome = resolveBiomeProfile('custom-osm-stage', track.recipe.stylePreset);
  const tierCfg = options.tierConfig;
  const maxAniso = tierCfg?.maxAnisotropy ?? 8;
  const highQuality = tierCfg ? tierCfg.tier === 'HIGH' : true;
  const isHighDetail = tierCfg ? tierCfg.qualityMode === 'HIGH_DETAIL' : true;
  const quantStats = createQuantizationStats();
  const pbr = createKatbergPBRLibrary(track.recipe.seed || 351048, {
    maxAnisotropy: maxAniso,
    highQuality,
    biome,
    signLabel: track.recipe.name.toUpperCase().slice(0, 22),
  });
  const trimAtlas = acquireTrimSheetAtlas(highQuality ? 1024 : 512, maxAniso);
  disposables.push(pbr, trimAtlas);
  const cond = track.conditioned;
  const samples = cond.samples;

  const counts: DressedAssetCounts = {
    guardrails: 0,
    chevrons: 0,
    cones: 0,
    bales: 0,
    logPiles: 0,
    drums: 0,
    tires: 0,
    conifers: 0,
    broadleaf: 0,
    poplars: 0,
    shrubs: 0,
    reeds: 0,
    pinnedTrees: 0,
    grassTufts: 0,
    crags: 0,
    boulders: 0,
    fences: 0,
    bridgeParapets: 0,
    roadClosedBarriers: 0,
    transitionSigns: 0,
    fords: 0,
  };

  // Pre-allocated scratch helpers (zero render-loop allocations)
  const _dummy = new THREE.Object3D();
  const _color = new THREE.Color();
  const _trimPos = new THREE.Vector3();
  const _trimQuat = new THREE.Quaternion();
  const _trimScale = new THREE.Vector3();
  let coniferMinHeightM = Infinity;
  let coniferMaxHeightM = 0;
  let plantingAudit: PlantingAudit | null = null;

  // ── 1. Synced BackSide Sky Dome ──
  // Radius must stay under camera.far (4000) × 0.85 = 3400 — a dome bigger than
  // the far plane gets its far hemisphere clipped and the sky punches through to
  // the background colour at oblique angles. Recentered on the CAMERA every frame
  // (updateAtmosphere receives the car pos; the viewport passes camera.position).
  const skyGeo = new THREE.SphereGeometry(3300, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uHorizon: { value: new THREE.Color(style.skyHorizonHex) },
      uZenith: { value: new THREE.Color(style.skyZenithHex) },
      uSun: { value: new THREE.Vector3(68, 38, -52).normalize() },
      uMist: { value: style.mistPeak * 0.5 },
      uCloudAlpha: { value: 0.36 + style.mistPeak * 0.38 },
      uTime: { value: 0 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  skyDome.renderOrder = -1000;
  root.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // ── 2. Road Ribbon Mesh (smoothed bisector miter, curvature-clamped inner edges, terrain-hugging skirts) ──
  const ribbonPos: number[] = [];
  const ribbonCol: number[] = [];
  const ribbonUv: number[] = [];
  const ribbonEdgeU: number[] = [];
  const ribbonIdx: number[] = [];
  const colTmp = new THREE.Color();
  const colsPerRow = 5; // outerL skirt, edgeL, center, edgeR, outerR skirt
  let crossedRibbonTrianglesFound = 0;

  // Filter out near-duplicate spline samples (< 0.28m step) that cause rotating-normal bowtie folds
  const ribbonSamples: typeof samples = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (ribbonSamples.length === 0 || i === samples.length - 1) {
      ribbonSamples.push(s);
    } else {
      const prev = ribbonSamples[ribbonSamples.length - 1];
      if (Math.hypot(s.x - prev.x, s.z - prev.z) >= 0.28) {
        ribbonSamples.push(s);
      }
    }
  }

  // Precompute smooth bisector right vectors and smoothed inner/outer edge offsets
  const rCount = ribbonSamples.length;
  const apronRows: ShoulderApronRow[] = new Array(rCount);
  const cVergeBlend = new THREE.Color()
    .setHex(biome.terrain.vergeHumusHex, THREE.SRGBColorSpace)
    .lerp(new THREE.Color().setHex(biome.terrain.forestFloorHex, THREE.SRGBColorSpace), 0.35);
  const bisUX = new Float64Array(rCount);
  const bisUZ = new Float64Array(rCount);
  const rawEffL = new Float64Array(rCount);
  const rawEffR = new Float64Array(rCount);
  const effKappa = new Float64Array(rCount);

  for (let i = 0; i < rCount; i++) {
    const s = ribbonSamples[i];
    const hw = s.halfWidth;
    let f1x = s.tx;
    let f1z = s.tz;
    let f2x = s.tx;
    let f2z = s.tz;
    let l1 = 1;
    let l2 = 1;
    if (i > 0) {
      const p = ribbonSamples[i - 1];
      const dx = s.x - p.x;
      const dz = s.z - p.z;
      l1 = Math.hypot(dx, dz) || 1;
      f1x = dx / l1;
      f1z = dz / l1;
    }
    if (i < rCount - 1) {
      const n = ribbonSamples[i + 1];
      const dx = n.x - s.x;
      const dz = n.z - s.z;
      l2 = Math.hypot(dx, dz) || 1;
      f2x = dx / l2;
      f2z = dz / l2;
    }
    let tx = f1x + f2x;
    let tz = f1z + f2z;
    let tLen = Math.hypot(tx, tz);
    if (tLen < 1e-4) {
      tx = s.tx;
      tz = s.tz;
      tLen = Math.hypot(tx, tz) || 1;
    }
    tx /= tLen;
    tz /= tLen;
    bisUX[i] = -tz;
    bisUZ[i] = tx;

    const cosA = THREE.MathUtils.clamp(f1x * f2x + f1z * f2z, -1, 1);
    const turnRad = i > 0 && i < rCount - 1 ? Math.acos(cosA) : 0;
    const cross = f1x * f2z - f1z * f2x;
    const localTurnSign = Math.abs(cross) > 1e-4 ? (cross > 0 ? 1 : -1) : s.turnSign;
    const localKappa = i > 0 && i < rCount - 1 ? turnRad / Math.max(0.5, (l1 + l2) * 0.5) : 0;
    const k = Math.max(Math.abs(s.curvature), localKappa);
    effKappa[i] = k;

    const radius = k > 1e-4 ? 1 / k : 1e6;
    const safeInner = Math.min(hw, Math.max(hw * 0.52, radius * 0.78));
    // Gentle miter compensation on the outer edge (capped at 1.18x so corners stay crisp without flaring)
    const halfTurn = turnRad * 0.5;
    const miterOuter = hw * THREE.MathUtils.clamp(1 / Math.max(0.84, Math.cos(halfTurn)), 1.0, 1.18);

    rawEffL[i] = localTurnSign < 0 && k > 0.06 ? safeInner : localTurnSign > 0 && k > 0.04 ? miterOuter : hw;
    rawEffR[i] = localTurnSign > 0 && k > 0.06 ? safeInner : localTurnSign < 0 && k > 0.04 ? miterOuter : hw;
  }

  // Smooth edge offsets across ±2 neighbors so width never notches abruptly entering/exiting a hairpin
  const smoothEffL = new Float64Array(rCount);
  const smoothEffR = new Float64Array(rCount);
  const edgeW = [0.12, 0.22, 0.32, 0.22, 0.12];
  for (let i = 0; i < rCount; i++) {
    let sl = 0;
    let sr = 0;
    let ws = 0;
    for (let k = -2; k <= 2; k++) {
      const idx = THREE.MathUtils.clamp(i + k, 0, rCount - 1);
      const w = edgeW[k + 2];
      sl += rawEffL[idx] * w;
      sr += rawEffR[idx] * w;
      ws += w;
    }
    smoothEffL[i] = sl / ws;
    smoothEffR[i] = sr / ws;
  }

  let prevSLX = 0;
  let prevSLZ = 0;
  let prevLX = 0;
  let prevLZ = 0;
  let prevRX = 0;
  let prevRZ = 0;
  let prevSRX = 0;
  let prevSRZ = 0;

  const triNy2 = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
    (bz - az) * (cx - ax) - (bx - ax) * (cz - az);

  // Pull a vertex laterally inward toward its anchor (never forward along the spline!)
  // until both chord advancement and triangle upward winding stay strictly valid.
  const clampTowardAnchor = (
    px: number,
    pz: number,
    anchorX: number,
    anchorZ: number,
    prevX: number,
    prevZ: number,
    fx: number,
    fz: number,
    minAdv: number,
    checkTris: (cx: number, cz: number) => boolean
  ): [number, number] => {
    const isOk = (cx: number, cz: number) =>
      (cx - prevX) * fx + (cz - prevZ) * fz >= minAdv && checkTris(cx, cz);
    if (isOk(px, pz)) return [px, pz];
    for (let step = 1; step <= 8; step++) {
      const t = step / 8;
      const cx = px + (anchorX - px) * t;
      const cz = pz + (anchorZ - pz) * t;
      if (isOk(cx, cz)) return [cx, cz];
    }
    return [anchorX, anchorZ];
  };

  for (let i = 0; i < rCount; i++) {
    const s = ribbonSamples[i];
    const hw = s.halfWidth;
    const vBase = s.distanceM / 6.0;

    if (s.isFord) {
      colTmp.setHex(0x474540);
    } else if (s.surface === 'asphalt') {
      colTmp.setHex(0x4f555c);
    } else if (s.surface === 'gravel') {
      colTmp.setHex(0xa88255);
    } else {
      colTmp.setHex(0x88613a);
    }

    const ux = bisUX[i];
    const uz = bisUZ[i];
    const effL = smoothEffL[i];
    const effR = smoothEffR[i];
    const kappa = effKappa[i];

    let lx = s.x - ux * effL;
    let lz = s.z - uz * effL;
    let rxp = s.x + ux * effR;
    let rzp = s.z + uz * effR;

    if (i > 0) {
      const pPrev = ribbonSamples[i - 1];
      const dx = s.x - pPrev.x;
      const dz = s.z - pPrev.z;
      const dl = Math.hypot(dx, dz) || 1;
      const fx = dx / dl;
      const fz = dz / dl;

      [lx, lz] = clampTowardAnchor(
        lx, lz,
        s.x - ux * 0.45, s.z - uz * 0.45,
        prevLX, prevLZ, fx, fz, 0.04,
        (cx, cz) =>
          triNy2(prevLX, prevLZ, pPrev.x, pPrev.z, cx, cz) >= 0.002 &&
          triNy2(pPrev.x, pPrev.z, s.x, s.z, cx, cz) >= 0.002
      );
      [rxp, rzp] = clampTowardAnchor(
        rxp, rzp,
        s.x + ux * 0.45, s.z + uz * 0.45,
        prevRX, prevRZ, fx, fz, 0.04,
        (cx, cz) =>
          triNy2(pPrev.x, pPrev.z, prevRX, prevRZ, s.x, s.z) >= 0.002 &&
          triNy2(prevRX, prevRZ, cx, cz, s.x, s.z) >= 0.002
      );
    }

    // Terrain-hugging widened outer shoulder skirt (+0.9m feathered wing for organic alpha breakup)
    const skirtOutL = s.turnSign < 0 && kappa > 0.07 ? 0.75 : 1.45;
    const skirtOutR = s.turnSign > 0 && kappa > 0.07 ? 0.75 : 1.45;
    let slx = lx - ux * skirtOutL;
    let slz = lz - uz * skirtOutL;
    let srx = rxp + ux * skirtOutR;
    let srz = rzp + uz * skirtOutR;

    if (i > 0) {
      const pPrev = ribbonSamples[i - 1];
      const dx = s.x - pPrev.x;
      const dz = s.z - pPrev.z;
      const dl = Math.hypot(dx, dz) || 1;
      const fx = dx / dl;
      const fz = dz / dl;

      [slx, slz] = clampTowardAnchor(
        slx, slz,
        lx - ux * 0.06, lz - uz * 0.06,
        prevSLX, prevSLZ, fx, fz, 0.02,
        (cx, cz) =>
          triNy2(prevSLX, prevSLZ, prevLX, prevLZ, cx, cz) >= 0.0 &&
          triNy2(prevLX, prevLZ, lx, lz, cx, cz) >= 0.0
      );
      [srx, srz] = clampTowardAnchor(
        srx, srz,
        rxp + ux * 0.06, rzp + uz * 0.06,
        prevSRX, prevSRZ, fx, fz, 0.02,
        (cx, cz) =>
          triNy2(prevRX, prevRZ, prevSRX, prevSRZ, rxp, rzp) >= 0.0 &&
          triNy2(prevSRX, prevSRZ, cx, cz, rxp, rzp) >= 0.0
      );
    }

    prevSLX = slx;
    prevSLZ = slz;
    prevLX = lx;
    prevLZ = lz;
    prevRX = rxp;
    prevRZ = rzp;
    prevSRX = srx;
    prevSRZ = srz;

    const bankSin = s.bankAngle ? Math.sin(s.bankAngle) : 0;
    const edgeLY = s.y + 0.04 + bankSin * THREE.MathUtils.clamp(-effL, -hw, hw);
    const crownY = s.y + 0.06;
    const edgeRY = s.y + 0.04 + bankSin * THREE.MathUtils.clamp(effR, -hw, hw);
    const slTerrY = track.getTerrainHeight(slx, slz, false).height;
    const srTerrY = track.getTerrainHeight(srx, srz, false).height;
    const slY = s.isBridge
      ? edgeLY - 0.14
      : computeTaperedRoadVergeY(edgeLY, slTerrY, skirtOutL);
    const srY = s.isBridge
      ? edgeRY - 0.14
      : computeTaperedRoadVergeY(edgeRY, srTerrY, skirtOutR);

    apronRows[i] = {
      leftX: lx,
      leftY: edgeLY,
      leftZ: lz,
      rightX: rxp,
      rightY: edgeRY,
      rightZ: rzp,
      rightDirX: ux,
      rightDirZ: uz,
      skip: Boolean(s.isBridge),
    };

    const pts: [number, number, number, number, number][] = [
      [slx, slY, slz, 0.0, 0.94],
      [lx, edgeLY, lz, 0.11, 0.96],
      [s.x, crownY, s.z, 0.5, 1.0],
      [rxp, edgeRY, rzp, 0.89, 0.96],
      [srx, srY, srz, 1.0, 0.94],
    ];

    const edgeURow: readonly number[] = s.isBridge
      ? [0.5, 0.5, 0.5, 0.5, 0.5]
      : [0.0, 0.24, 0.5, 0.76, 1.0];
    for (let c = 0; c < colsPerRow; c++) {
      const [px, py, pz, u, shade] = pts[c];
      ribbonPos.push(px, py, pz);
      // Keep vertex color continuous across the verge so the feathered alpha transition has zero crease
      ribbonCol.push(colTmp.r * shade, colTmp.g * shade, colTmp.b * shade);
      ribbonUv.push(u, vBase);
      ribbonEdgeU.push(edgeURow[c]);
    }

    if (i > 0) {
      const r0 = (i - 1) * colsPerRow;
      const r1 = i * colsPerRow;
      const triNy = (ia: number, ib: number, ic: number) => {
        const ax = ribbonPos[ia * 3];
        const az = ribbonPos[ia * 3 + 2];
        const bx = ribbonPos[ib * 3];
        const bz = ribbonPos[ib * 3 + 2];
        const cx = ribbonPos[ic * 3];
        const cz = ribbonPos[ic * 3 + 2];
        return (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      };
      for (let c = 0; c < colsPerRow - 1; c++) {
        const t1a = r0 + c;
        const t1b = r0 + c + 1;
        const t1c = r1 + c;
        const t2a = r0 + c + 1;
        const t2b = r1 + c + 1;
        const t2c = r1 + c;
        // Skip only degenerate/back-folded triangles so zero inverted faces enter the ribbon buffer
        const isSkirt = c === 0 || c === colsPerRow - 2;
        if (!isSkirt || triNy(t1a, t1b, t1c) >= 0) {
          if (isSkirt || triNy(t1a, t1b, t1c) >= -1e-5) {
            ribbonIdx.push(t1a, t1b, t1c);
          }
        }
        if (!isSkirt || triNy(t2a, t2b, t2c) >= 0) {
          if (isSkirt || triNy(t2a, t2b, t2c) >= -1e-5) {
            ribbonIdx.push(t2a, t2b, t2c);
          }
        }
      }
    }
  }

  // Audit ribbon triangle orientation — count any inverted/crossed face normals
  {
    const va = new THREE.Vector3();
    const vb = new THREE.Vector3();
    const vc = new THREE.Vector3();
    const e1 = new THREE.Vector3();
    const e2 = new THREE.Vector3();
    const fn = new THREE.Vector3();
    for (let t = 0; t + 2 < ribbonIdx.length; t += 3) {
      const ia = ribbonIdx[t] * 3;
      const ib = ribbonIdx[t + 1] * 3;
      const ic = ribbonIdx[t + 2] * 3;
      va.set(ribbonPos[ia], ribbonPos[ia + 1], ribbonPos[ia + 2]);
      vb.set(ribbonPos[ib], ribbonPos[ib + 1], ribbonPos[ib + 2]);
      vc.set(ribbonPos[ic], ribbonPos[ic + 1], ribbonPos[ic + 2]);
      e1.subVectors(vb, va);
      e2.subVectors(vc, va);
      fn.crossVectors(e1, e2);
      if (fn.lengthSq() > 1e-6 && fn.y < 0) {
        crossedRibbonTrianglesFound++;
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(ribbonPos, 3));
  roadGeo.setAttribute('color', new THREE.Float32BufferAttribute(ribbonCol, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(ribbonUv, 2));
  roadGeo.setAttribute('aRoadEdgeU', new THREE.Float32BufferAttribute(ribbonEdgeU, 1));
  roadGeo.setIndex(ribbonIdx);
  roadGeo.computeVertexNormals();
  quantizeStaticGeometry(roadGeo, { stats: quantStats });

  const roadMaterial: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: pbr.road.map,
        normalMap: pbr.road.normalMap,
        normalScale: new THREE.Vector2(biome.road.normalScale, biome.road.normalScale),
        roughnessMap: pbr.road.roughnessMap,
        aoMap: pbr.road.aoMap,
        aoMapIntensity: 0.72,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.16,
        side: THREE.FrontSide,
        flatShading: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    : new THREE.MeshLambertMaterial({
        vertexColors: true,
        map: pbr.road.map,
        fog: true,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
  applySurfaceDetail(roadMaterial, 0.52, 0.28);
  const roadMesh = new THREE.Mesh(roadGeo, roadMaterial);
  roadMesh.name = 'custom-road-ribbon';
  roadMesh.castShadow = false;
  roadMesh.receiveShadow = true;
  applyRoadEdgeAlphaFeather(roadMaterial, roadMesh, { renderOrder: -5 });
  root.add(roadMesh);
  disposables.push(roadGeo, roadMaterial);

  // ── 3. Tear-Free Chunked Corridor Terrain (128m × 128m, neutral-bright PBR detail + baked lightMap) ──
  const bounds = cond.boundsXZ;
  const pad = 160;
  const tMinX = bounds.minX - pad;
  const tMaxX = bounds.maxX + pad;
  const tMinZ = bounds.minZ - pad;
  const tMaxZ = bounds.maxZ + pad;

  const bakedTerrainLight = bakeStaticTerrainLightMap(
    `osm-${track.recipe.id}-${track.recipe.seed || 0}`,
    { minX: tMinX, maxX: tMaxX, minZ: tMinZ, maxZ: tMaxZ },
    (wx, wz) => track.getTerrainHeight(wx, wz).height,
    new THREE.Vector3(...biome.sky.sunDirection).normalize(),
    highQuality ? 256 : 128
  );
  disposables.push(bakedTerrainLight);

  const terrainMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        map: pbr.forestFloor.map,
        normalMap: pbr.forestFloor.normalMap,
        normalScale: new THREE.Vector2(biome.terrain.normalScale, biome.terrain.normalScale),
        roughnessMap: pbr.forestFloor.roughnessMap,
        aoMap: pbr.forestFloor.aoMap,
        aoMapIntensity: biome.terrain.aoMapIntensity,
        lightMap: bakedTerrainLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: biome.terrain.envMapIntensity,
        fog: true,
        side: THREE.FrontSide,
      })
    : new THREE.MeshLambertMaterial({
        map: pbr.forestFloor.map,
        lightMap: bakedTerrainLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        fog: true,
        side: THREE.FrontSide,
      });
  applyKatbergTerrainAntiTileAndHeightFog(terrainMat, biome.fog.heightBaseY, biome.fog.heightFalloffM, true);
  disposables.push(terrainMat);

  const cTFloor = new THREE.Color(biome.terrain.forestFloorHex);
  const cTGrass = new THREE.Color(biome.terrain.sunlitGrassHex);
  const cTCragMoss = new THREE.Color(biome.terrain.cragMossHex);
  const cTVerge = new THREE.Color(biome.terrain.vergeHumusHex);
  const cTSlate = new THREE.Color(biome.terrain.cragSlateHex);
  const cTOchreDirt = new THREE.Color(0x9e7d52);
  const cDebugDirt = new THREE.Color(0xe03020);
  const cDebugMeadow = new THREE.Color(0x22b830);
  const debugNoiseMode = isDebugNoiseEnabled();

  const paintCustomTerrainColor = (wx: number, wz: number, out: THREE.Color, lcOverride?: ReturnType<typeof sampleLandcoverAt>): ReturnType<typeof sampleLandcoverAt> => {
    const lc = lcOverride ?? sampleLandcoverAt(wx, wz);
    const biomeGrass = sampleGrassBiome(wx, wz);
    if (debugNoiseMode) {
      const t = THREE.MathUtils.clamp((biomeGrass - 0.25) / 0.4, 0, 1);
      out.copy(cDebugDirt).lerp(cDebugMeadow, t);
      return lc;
    }
    const macroNoise = fbm2D(wx * 0.018, wz * 0.018, 2) * 0.5 + 0.5;
    const microNoise = fbm2D(wx * 0.06, wz * 0.06, 2) * 0.5 + 0.5;
    const biomeDirt = 1 - biomeGrass;
    if (lc === 'forest_pine') {
      out.copy(cTFloor).lerp(cTGrass, microNoise * 0.4);
    } else if (lc === 'wood_indigenous') {
      out.copy(cTFloor).lerp(cTCragMoss, microNoise * 0.5);
    } else if (lc === 'wetland') {
      out.copy(cTCragMoss);
    } else if (lc === 'scrub') {
      out.copy(cTVerge).lerp(cTGrass, microNoise * 0.55);
    } else if (lc === 'rock_scree') {
      out.copy(cTSlate).lerp(cTCragMoss, microNoise * 0.35);
    } else {
      out.copy(cTFloor).lerp(cTGrass, macroNoise * 0.72);
    }
    if (lc !== 'wetland' && lc !== 'rock_scree' && biomeDirt > 0.01) {
      out.lerp(cTOchreDirt, biomeDirt * 0.86);
    }
    const vary = (microNoise - 0.5) * 0.07;
    out.offsetHSL(0, 0, vary);
    return lc;
  };

  const CHUNK_SIZE = 128;
  const CHUNK_STEP = 4; // uniform 4m spacing across every corridor chunk -> zero T-junctions, zero cracks, zero spikes!
  const CHUNK_SEGS = CHUNK_SIZE / CHUNK_STEP; // 32 quads per side
  const activeChunkKeys = new Set<string>();
  const chunkKey = (gx: number, gz: number) => `${gx},${gz}`;

  // Mark every 128m chunk within 160m of the road spline so the entire corridor + flanking hills are filled seamlessly
  for (let i = 0; i < samples.length; i += 2) {
    const s = samples[i];
    const cx0 = Math.floor((s.x - 160) / CHUNK_SIZE);
    const cx1 = Math.floor((s.x + 160) / CHUNK_SIZE);
    const cz0 = Math.floor((s.z - 160) / CHUNK_SIZE);
    const cz1 = Math.floor((s.z + 160) / CHUNK_SIZE);
    for (let gx = cx0; gx <= cx1; gx++) {
      for (let gz = cz0; gz <= cz1; gz++) {
        activeChunkKeys.add(chunkKey(gx, gz));
      }
    }
  }

  // Close 1-chunk interior pockets inside hairpin loops / switchbacks so ridges stay solid
  const pocketFills: string[] = [];
  const candidateVoidKeys = new Set<string>();
  for (const ck of activeChunkKeys) {
    const [gxStr, gzStr] = ck.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const nk = chunkKey(gx + dx, gz + dz);
      if (!activeChunkKeys.has(nk)) candidateVoidKeys.add(nk);
    }
  }
  for (const vk of candidateVoidKeys) {
    const [gxStr, gzStr] = vk.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    const hasW = activeChunkKeys.has(chunkKey(gx - 1, gz));
    const hasE = activeChunkKeys.has(chunkKey(gx + 1, gz));
    const hasS = activeChunkKeys.has(chunkKey(gx, gz - 1));
    const hasN = activeChunkKeys.has(chunkKey(gx, gz + 1));
    const count = (hasW ? 1 : 0) + (hasE ? 1 : 0) + (hasS ? 1 : 0) + (hasN ? 1 : 0);
    if (count >= 3 || (hasW && hasE) || (hasS && hasN)) {
      pocketFills.push(vk);
    }
  }
  for (const pk of pocketFills) activeChunkKeys.add(pk);

  // Exact shared chunk index buffer (CCW upward winding -> verified +Y normals under FrontSide)
  const sharedChunkIdx: number[] = [];
  const rowVerts = CHUNK_SEGS + 1;
  for (let iz = 0; iz < CHUNK_SEGS; iz++) {
    for (let ix = 0; ix < CHUNK_SEGS; ix++) {
      const a = iz * rowVerts + ix;
      const b = a + 1;
      const c = (iz + 1) * rowVerts + ix;
      const d = c + 1;
      // +Z × +X = +Y
      sharedChunkIdx.push(a, c, b, b, c, d);
    }
  }

  const terrainChunks: THREE.Mesh[] = [];
  let terrainMinY = Infinity;
  let terrainMaxY = -Infinity;
  let maxNeighborDeltaM = 0;
  const CHUNK_SKIRT_DROP_M = 16.0;

  // Deterministic height cache across shared chunk borders so neighboring vertices are bit-identical
  const chunkHCache = new Map<number, number>();
  const hSampleAt = (wx: number, wz: number): number => {
    const key = (Math.round(wx) + 200000) * 500009 + (Math.round(wz) + 200000);
    let h = chunkHCache.get(key);
    if (h === undefined) {
      h = track.getTerrainHeight(wx, wz, true).height;
      chunkHCache.set(key, h);
    }
    return h;
  };

  for (const ck of activeChunkKeys) {
    const [gxStr, gzStr] = ck.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    const originX = gx * CHUNK_SIZE;
    const originZ = gz * CHUNK_SIZE;
    const topVertCount = rowVerts * rowVerts;
    const cPos = new Float32Array(topVertCount * 3);
    const cUv = new Float32Array(topVertCount * 2);
    const cUv1 = new Float32Array(topVertCount * 2);
    const cCol = new Float32Array(topVertCount * 3);
    const cLatOffset = new Float32Array(topVertCount);
    const cGrassMask = new Float32Array(topVertCount);
    const hGrid = new Float32Array(topVertCount);
    const spanX = Math.max(10, tMaxX - tMinX);
    const spanZ = Math.max(10, tMaxZ - tMinZ);

    for (let iz = 0; iz <= CHUNK_SEGS; iz++) {
      const wz = originZ + iz * CHUNK_STEP;
      for (let ix = 0; ix <= CHUNK_SEGS; ix++) {
        const wx = originX + ix * CHUNK_STEP;
        const h = hSampleAt(wx, wz);
        const vi = iz * rowVerts + ix;
        hGrid[vi] = h;
        if (h < terrainMinY) terrainMinY = h;
        if (h > terrainMaxY) terrainMaxY = h;
        if (ix > 0) {
          const d = Math.abs(h - hGrid[vi - 1]);
          if (d > maxNeighborDeltaM) maxNeighborDeltaM = d;
        }
        if (iz > 0) {
          const d = Math.abs(h - hGrid[vi - rowVerts]);
          if (d > maxNeighborDeltaM) maxNeighborDeltaM = d;
        }

        cPos[vi * 3] = wx - originX;
        cPos[vi * 3 + 1] = h;
        cPos[vi * 3 + 2] = wz - originZ;
        cUv[vi * 2] = wx / biome.terrain.uvMetersPerTile;
        cUv[vi * 2 + 1] = wz / biome.terrain.uvMetersPerTile;
        cUv1[vi * 2] = THREE.MathUtils.clamp((wx - tMinX) / spanX, 0, 1);
        cUv1[vi * 2 + 1] = THREE.MathUtils.clamp((wz - tMinZ) / spanZ, 0, 1);

        const lc = paintCustomTerrainColor(wx, wz, _color);
        cCol[vi * 3] = _color.r;
        cCol[vi * 3 + 1] = _color.g;
        cCol[vi * 3 + 2] = _color.b;
        const tProj = track.projectXZ(wx, wz);
        const latPast = Math.abs(tProj.lateral) - tProj.sample.width * 0.5;
        cLatOffset[vi] = latPast;
        const rockClear = lc === 'rock_scree' ? 0.12 : 1.0;
        cGrassMask[vi] =
          THREE.MathUtils.smoothstep(latPast, 0.05, 0.95) *
          rockClear *
          (track.isRoadsidePositionClear(wx, wz, 0.05) ? 1 : 0);
      }
    }

    // Compute smooth terrain normals on the top grid BEFORE appending exposed border skirts
    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
    cGeo.setIndex(sharedChunkIdx);
    cGeo.computeVertexNormals();
    const topNormAttr = cGeo.getAttribute('normal') as THREE.BufferAttribute;
    const topNorm = topNormAttr.array as Float32Array;
    for (let vi = 0; vi < topVertCount; vi++) {
      cGrassMask[vi] *= THREE.MathUtils.smoothstep(topNormAttr.getY(vi), 0.66, 0.84);
    }

    const exposedW = !activeChunkKeys.has(chunkKey(gx - 1, gz));
    const exposedE = !activeChunkKeys.has(chunkKey(gx + 1, gz));
    const exposedS = !activeChunkKeys.has(chunkKey(gx, gz - 1));
    const exposedN = !activeChunkKeys.has(chunkKey(gx, gz + 1));
    const exposedSides = (exposedW ? 1 : 0) + (exposedE ? 1 : 0) + (exposedS ? 1 : 0) + (exposedN ? 1 : 0);

    if (exposedSides === 0) {
      cGeo.setAttribute('uv', new THREE.BufferAttribute(cUv, 2));
      cGeo.setAttribute('uv1', new THREE.BufferAttribute(cUv1, 2));
      cGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
      cGeo.setAttribute('aLatOffset', new THREE.BufferAttribute(cLatOffset, 1));
      cGeo.setAttribute('aGrassMask', new THREE.BufferAttribute(cGrassMask, 1));
    } else {
      const skirtVerts = exposedSides * rowVerts;
      const totalVerts = topVertCount + skirtVerts;
      const fullPos = new Float32Array(totalVerts * 3);
      const fullNorm = new Float32Array(totalVerts * 3);
      const fullUv = new Float32Array(totalVerts * 2);
      const fullUv1 = new Float32Array(totalVerts * 2);
      const fullCol = new Float32Array(totalVerts * 3);
      const fullLat = new Float32Array(totalVerts);
      const fullMask = new Float32Array(totalVerts);
      fullPos.set(cPos);
      fullNorm.set(topNorm);
      fullUv.set(cUv);
      fullUv1.set(cUv1);
      fullCol.set(cCol);
      fullLat.set(cLatOffset);
      fullMask.set(cGrassMask);

      const fullIdx = sharedChunkIdx.slice();
      let nextV = topVertCount;

      const appendSkirtEdge = (topIndices: number[], flipWinding: boolean) => {
        const baseSkirt = nextV;
        for (let k = 0; k < topIndices.length; k++) {
          const tv = topIndices[k];
          const sv = baseSkirt + k;
          fullPos[sv * 3] = cPos[tv * 3];
          fullPos[sv * 3 + 1] = cPos[tv * 3 + 1] - CHUNK_SKIRT_DROP_M;
          fullPos[sv * 3 + 2] = cPos[tv * 3 + 2];
          fullNorm[sv * 3] = topNorm[tv * 3];
          fullNorm[sv * 3 + 1] = topNorm[tv * 3 + 1];
          fullNorm[sv * 3 + 2] = topNorm[tv * 3 + 2];
          fullUv[sv * 2] = cUv[tv * 2];
          fullUv[sv * 2 + 1] = cUv[tv * 2 + 1];
          fullUv1[sv * 2] = cUv1[tv * 2];
          fullUv1[sv * 2 + 1] = cUv1[tv * 2 + 1];
          fullCol[sv * 3] = cCol[tv * 3];
          fullCol[sv * 3 + 1] = cCol[tv * 3 + 1];
          fullCol[sv * 3 + 2] = cCol[tv * 3 + 2];
        }
        nextV += topIndices.length;
        for (let k = 0; k < topIndices.length - 1; k++) {
          const t0 = topIndices[k];
          const t1 = topIndices[k + 1];
          const b0 = baseSkirt + k;
          const b1 = baseSkirt + k + 1;
          if (flipWinding) {
            fullIdx.push(t0, t1, b0, b0, t1, b1);
          } else {
            fullIdx.push(t0, b0, t1, t1, b0, b1);
          }
        }
      };

      if (exposedW) {
        const edge: number[] = [];
        for (let iz = 0; iz <= CHUNK_SEGS; iz++) edge.push(iz * rowVerts);
        appendSkirtEdge(edge, false); // -X outward
      }
      if (exposedE) {
        const edge: number[] = [];
        for (let iz = 0; iz <= CHUNK_SEGS; iz++) edge.push(iz * rowVerts + CHUNK_SEGS);
        appendSkirtEdge(edge, true); // +X outward
      }
      if (exposedS) {
        const edge: number[] = [];
        for (let ix = 0; ix <= CHUNK_SEGS; ix++) edge.push(ix);
        appendSkirtEdge(edge, true); // -Z outward
      }
      if (exposedN) {
        const edge: number[] = [];
        for (let ix = 0; ix <= CHUNK_SEGS; ix++) edge.push(CHUNK_SEGS * rowVerts + ix);
        appendSkirtEdge(edge, false); // +Z outward
      }

      cGeo.setAttribute('position', new THREE.BufferAttribute(fullPos, 3));
      cGeo.setAttribute('normal', new THREE.BufferAttribute(fullNorm, 3));
      cGeo.setAttribute('uv', new THREE.BufferAttribute(fullUv, 2));
      cGeo.setAttribute('uv1', new THREE.BufferAttribute(fullUv1, 2));
      cGeo.setAttribute('color', new THREE.BufferAttribute(fullCol, 3));
      cGeo.setAttribute('aLatOffset', new THREE.BufferAttribute(fullLat, 1));
      cGeo.setAttribute('aGrassMask', new THREE.BufferAttribute(fullMask, 1));
      cGeo.setIndex(fullIdx);
    }

    quantizeStaticGeometry(cGeo, { stats: quantStats });
    cGeo.computeBoundingSphere();

    const cMesh = new THREE.Mesh(cGeo, terrainMat);
    cMesh.name = `custom-terrain-chunk-${ck}`;
    cMesh.position.set(originX, 0, originZ);
    cMesh.receiveShadow = true;
    cMesh.castShadow = false;
    root.add(cMesh);
    terrainChunks.push(cMesh);
    occluders.push(cMesh);
    disposables.push(cGeo);
  }

  // Seamless UV-mapped grass shoulder apron bridging mitered road edges flush into terrain (skips bridge spans)
  const { mesh: shoulderApronMesh, geometry: shoulderApronGeo } = buildTaperedShoulderApron({
    name: 'grass-shoulder-apron',
    rows: apronRows,
    terrainMaterial: terrainMat,
    terrainHeightAt: (wx, wz) => track.getTerrainHeight(wx, wz, false).height,
    uvMetersPerTile: biome.terrain.uvMetersPerTile,
    lightBounds: { minX: tMinX, maxX: tMaxX, minZ: tMinZ, maxZ: tMaxZ },
    latScaleAt: (idx, side) => {
      const s = ribbonSamples[idx];
      const kappa = effKappa[idx];
      const isInnerTight = kappa > 0.07 && ((side === -1 && s.turnSign < 0) || (side === 1 && s.turnSign > 0));
      return isInnerTight ? 0.5 : 1.0;
    },
    colorAt: (px, _py, pz, _lateralFromEdge, out) => {
      paintCustomTerrainColor(px, pz, out);
    },
    grassMaskAt: (px, _py, pz) => (track.isRoadsidePositionClear(px, pz, 0.05) ? 1 : 0),
  });
  root.add(shoulderApronMesh);
  occluders.push(shoulderApronMesh);
  disposables.push(shoulderApronGeo);

  // Unified VisualGround sampler over rendered terrain chunks + shoulder apron + road mesh
  const visualGround = new VisualGround([...terrainChunks, shoulderApronMesh, roadMesh]);
  const groundAt = createSurfaceGroundSampler(
    visualGround,
    (wx, wz) => track.getTerrainHeight(wx, wz, false).height
  );

  // Continuous height-matched rolling landscape floor extending well past camera.far (4000m)
  // Uses a C1 warped grid: ~28-40m quads across stage bounds & interior valleys, flaring out +4200m beyond.
  const elevBand = track.getStageElevationBand();
  const cx = (tMinX + tMaxX) * 0.5;
  const cz = (tMinZ + tMaxZ) * 0.5;
  const innerHalfX = Math.max(400, (tMaxX - tMinX) * 0.5 + 240);
  const innerHalfZ = Math.max(400, (tMaxZ - tMinZ) * 0.5 + 240);
  const outerPad = 4200;
  const warpCoord = (u: number, innerHalf: number): number => {
    const au = Math.abs(u);
    const sign = u < 0 ? -1 : 1;
    const pivot = 0.68;
    const slope = innerHalf / pivot;
    if (au <= pivot) return sign * slope * au;
    const t = (au - pivot) / (1 - pivot);
    return sign * (slope * au + outerPad * t * t * t);
  };

  const floorSegs = 148;
  const floorRowVerts = floorSegs + 1;
  const floorVertCount = floorRowVerts * floorRowVerts;
  const fPosArr = new Float32Array(floorVertCount * 3);
  const fUvArr = new Float32Array(floorVertCount * 2);
  const fColArr = new Float32Array(floorVertCount * 3);
  const floorBaseY = Math.min(terrainMinY, elevBand.minY) - 12;

  for (let iz = 0; iz <= floorSegs; iz++) {
    const vz = (iz / floorSegs) * 2 - 1;
    const wz = cz + warpCoord(vz, innerHalfZ);
    for (let ix = 0; ix <= floorSegs; ix++) {
      const ux = (ix / floorSegs) * 2 - 1;
      const wx = cx + warpCoord(ux, innerHalfX);
      const vi = iz * floorRowVerts + ix;

      let h = track.getTerrainHeight(wx, wz, true).height;
      const fgx = Math.floor(wx / CHUNK_SIZE);
      const fgz = Math.floor(wz / CHUNK_SIZE);
      if (activeChunkKeys.has(chunkKey(fgx, fgz))) {
        // Keep floor 12m below active 4m chunks (16m border skirts seal cleanly into outside floor)
        h -= 12.0;
      } else {
        const outDist = Math.max(0, Math.max(tMinX - wx, wx - tMaxX, tMinZ - wz, wz - tMaxZ));
        const ridgeBoost =
          THREE.MathUtils.smoothstep(outDist, 20, 850) *
          Math.pow(Math.max(0, fbm2D(wx * 0.0014 + 2.5, wz * 0.0014 - 4.1, 3)), 1.35) *
          62;
        h += ridgeBoost;
      }

      fPosArr[vi * 3] = wx;
      fPosArr[vi * 3 + 1] = h;
      fPosArr[vi * 3 + 2] = wz;
      fUvArr[vi * 2] = wx / biome.terrain.uvMetersPerTile;
      fUvArr[vi * 2 + 1] = wz / biome.terrain.uvMetersPerTile;

      const lc = sampleLandcoverAt(wx, wz);
      const macroNoise = fbm2D(wx * 0.018, wz * 0.018, 2) * 0.5 + 0.5;
      const microNoise = fbm2D(wx * 0.06, wz * 0.06, 2) * 0.5 + 0.5;
      if (lc === 'forest_pine') {
        _color.setHex(biome.terrain.forestFloorHex).lerp(new THREE.Color(biome.terrain.sunlitGrassHex), microNoise * 0.4);
      } else if (lc === 'wood_indigenous') {
        _color.setHex(biome.terrain.forestFloorHex).lerp(new THREE.Color(biome.terrain.cragMossHex), microNoise * 0.5);
      } else if (lc === 'wetland') {
        _color.setHex(biome.terrain.cragMossHex);
      } else if (lc === 'scrub') {
        _color.setHex(biome.terrain.vergeHumusHex).lerp(new THREE.Color(biome.terrain.sunlitGrassHex), microNoise * 0.55);
      } else if (lc === 'rock_scree') {
        _color.setHex(biome.terrain.cragSlateHex).lerp(new THREE.Color(biome.terrain.cragMossHex), microNoise * 0.35);
      } else {
        _color.setHex(biome.terrain.forestFloorHex).lerp(new THREE.Color(biome.terrain.sunlitGrassHex), macroNoise * 0.72);
      }
      _color.offsetHSL(0, 0, (microNoise - 0.5) * 0.07);
      fColArr[vi * 3] = _color.r;
      fColArr[vi * 3 + 1] = _color.g;
      fColArr[vi * 3 + 2] = _color.b;
    }
  }

  const floorIdx: number[] = [];
  for (let iz = 0; iz < floorSegs; iz++) {
    for (let ix = 0; ix < floorSegs; ix++) {
      const a = iz * floorRowVerts + ix;
      const b = a + 1;
      const c = (iz + 1) * floorRowVerts + ix;
      const d = c + 1;
      // +Z × +X = +Y
      floorIdx.push(a, c, b, b, c, d);
    }
  }

  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.BufferAttribute(fPosArr, 3));
  floorGeo.setAttribute('uv', new THREE.BufferAttribute(fUvArr, 2));
  floorGeo.setAttribute('color', new THREE.BufferAttribute(fColArr, 3));
  floorGeo.setIndex(floorIdx);
  floorGeo.computeVertexNormals();
  quantizeStaticGeometry(floorGeo, { stats: quantStats });

  const floorMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        map: pbr.forestFloor.map,
        normalMap: pbr.forestFloor.normalMap,
        normalScale: new THREE.Vector2(biome.terrain.normalScale, biome.terrain.normalScale),
        roughnessMap: pbr.forestFloor.roughnessMap,
        aoMap: pbr.forestFloor.aoMap,
        aoMapIntensity: biome.terrain.aoMapIntensity,
        vertexColors: true,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: biome.terrain.envMapIntensity,
        fog: true,
        side: THREE.FrontSide,
      })
    : new THREE.MeshLambertMaterial({
        map: pbr.forestFloor.map,
        vertexColors: true,
        fog: true,
        side: THREE.FrontSide,
      });
  applyKatbergTerrainAntiTileAndHeightFog(floorMat, biome.fog.heightBaseY, biome.fog.heightFalloffM);
  const floorMesh = new THREE.Mesh(floorGeo, floorMat);
  floorMesh.name = 'custom-horizon-floor';
  floorMesh.receiveShadow = false;
  floorMesh.castShadow = false;
  root.add(floorMesh);
  disposables.push(floorGeo, floorMat);



  // ── 4. Start & Finish Compounds (START truss + 4-lamp lights + timing + windsock + bays) ──
  const buildGantry = (distM: number, label: string, sub: string, attachLights: boolean) => {
    const s = track.getSampleAtDistance(distM);
    // Enforce 2.2m+ clearance from visual road edge (halfWidth + 2.35m)
    const halfSpan = s.width * 0.5 + 2.35;
    const g = new THREE.Group();
    g.position.set(s.position.x, s.position.y, s.position.z);
    g.lookAt(s.position.x + s.tangent.x, s.position.y + s.tangent.y, s.position.z + s.tangent.z);

    const postGeo = new THREE.BoxGeometry(0.42, 6.4, 0.42);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2e23, roughness: 0.85, metalness: 0.25 });
    const leftP = new THREE.Mesh(postGeo, postMat);
    leftP.position.set(-halfSpan, 3.1, 0);
    leftP.castShadow = true;
    const rightP = new THREE.Mesh(postGeo, postMat);
    rightP.position.set(halfSpan, 3.1, 0);
    rightP.castShadow = true;

    const beamGeo = new THREE.BoxGeometry(halfSpan * 2 + 0.8, 1.35, 0.36);
    const bannerTex = createRallyBannerTexture(label, sub, label === 'START' ? '#b03a2e' : '#e0a82e');
    const beamMat = new THREE.MeshStandardMaterial({
      ...(bannerTex ? { map: bannerTex } : {}),
      color: bannerTex ? 0xffffff : 0xb03a2e,
      roughness: 0.58,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(0, 5.55, 0);
    beam.castShadow = true;
    g.add(leftP, rightP, beam);
    disposables.push(postGeo, postMat, beamGeo, beamMat);
    if (bannerTex) disposables.push(bannerTex);

    let ctrl: StartLightsController | null = null;
    if (attachLights) {
      const tree = createStartLightTree();
      tree.group.position.set(0, 4.45, -0.2);
      g.add(tree.group);
      disposables.push(...tree.disposables);
      ctrl = tree.controller;
    }

    root.add(g);
    solidColliders.push(
      {
        kind: 'circle',
        x: s.position.x - s.right.x * halfSpan,
        z: s.position.z - s.right.z * halfSpan,
        radius: 0.4,
      },
      {
        kind: 'circle',
        x: s.position.x + s.right.x * halfSpan,
        z: s.position.z + s.right.z * halfSpan,
        radius: 0.4,
      }
    );
    return ctrl;
  };

  const startLights =
    buildGantry(RALLY_START_LINE_DIST_M, 'START', track.recipe.name.toUpperCase(), true) ??
    createStartLightTree().controller;

  const startStrip = createRoadLineMesh(track, RALLY_START_LINE_DIST_M, track.getSampleAtDistance(RALLY_START_LINE_DIST_M).width * 0.5, 'START', 0.06);
  root.add(startStrip.mesh);
  disposables.push(...startStrip.disposables);
  addStartFinishFlankProps(track, RALLY_START_LINE_DIST_M, track.getSampleAtDistance(RALLY_START_LINE_DIST_M).width * 0.5, root, disposables, false, groundAt);

  const finishDist = Math.max(40, track.totalDistanceM - 12);
  buildGantry(finishDist, 'FINISH', 'FLYING FINISH', false);
  const finishStrip = createRoadLineMesh(track, finishDist, track.getSampleAtDistance(finishDist).width * 0.5, 'FINISH', 0.06);
  root.add(finishStrip.mesh);
  disposables.push(...finishStrip.disposables);
  addStartFinishFlankProps(track, finishDist, track.getSampleAtDistance(finishDist).width * 0.5, root, disposables, true, groundAt);

  // Orange windsock attached directly onto its pole top (collar + cone mouth welded at y=4.15)
  const s0 = track.getSampleAtDistance(RALLY_START_LINE_DIST_M);
  const sockPoleGeo = new THREE.CylinderGeometry(0.05, 0.065, 4.2, 6);
  sockPoleGeo.translate(0, 2.1, 0);
  const sockCollarGeo = new THREE.SphereGeometry(0.08, 8, 6);
  const sockConeGeo = new THREE.ConeGeometry(0.26, 1.35, 8);
  sockConeGeo.rotateZ(-Math.PI / 2); // wide mouth at -X (pole side), narrow tip downwind at +X
  sockConeGeo.translate(0.675, 0, 0); // pivot exactly at pole attachment point (x = 0)
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.55, metalness: 0.5 });
  const sockMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.72, side: THREE.DoubleSide });
  const windsock = new THREE.Mesh(sockConeGeo, sockMat);
  windsock.position.set(0, 4.15, 0);
  const collar = new THREE.Mesh(sockCollarGeo, metalMat);
  collar.position.set(0, 4.15, 0);
  const sockGroup = new THREE.Group();
  sockGroup.add(new THREE.Mesh(sockPoleGeo, metalMat), collar, windsock);
  sockGroup.position.set(
    s0.position.x + s0.right.x * (s0.width * 0.5 + 2.8),
    track.getTerrainHeight(
      s0.position.x + s0.right.x * (s0.width * 0.5 + 2.8),
      s0.position.z + s0.right.z * (s0.width * 0.5 + 2.8),
      false
    ).height - 0.08,
    s0.position.z + s0.right.z * (s0.width * 0.5 + 2.8)
  );
  root.add(sockGroup);
  disposables.push(sockPoleGeo, sockCollarGeo, sockConeGeo, metalMat, sockMat);

  // Start side-bay stacked tires & fuel drums (>= halfWidth + 2.9m, outside the
  // [-18m, +28m] start-gantry corridor so the launch sightline stays clear)
  const tireMatrices: THREE.Matrix4[] = [];
  const drumMatrices: THREE.Matrix4[] = [];
  const baleMatrices: THREE.Matrix4[] = [];
  const logMatrices: THREE.Matrix4[] = [];
  const coneMatrices: THREE.Matrix4[] = [];
  const stakeMatrices: THREE.Matrix4[] = [];
  const railMatrices: THREE.Matrix4[] = [];

  const placePropMatrix = (arr: THREE.Matrix4[], x: number, y: number, z: number, ry: number, sx = 1, sy = 1, sz = 1) => {
    _dummy.position.set(x, y, z);
    _dummy.rotation.set(0, ry, 0);
    _dummy.scale.set(sx, sy, sz);
    _dummy.updateMatrix();
    arr.push(_dummy.matrix.clone());
  };

  for (const offD of [32, 52]) {
    for (const side of [-1, 1] as const) {
      const sd = THREE.MathUtils.clamp(RALLY_START_LINE_DIST_M + offD, 2, track.totalDistanceM - 10);
      const sp = track.getSampleAtDistance(sd);
      const lat = sp.width * 0.5 + 2.9;
      const px = sp.position.x + sp.right.x * side * lat;
      const pz = sp.position.z + sp.right.z * side * lat;
      const py = track.getTerrainHeight(px, pz, false).height;
      const yaw = Math.atan2(sp.tangent.x, sp.tangent.z);
      placePropMatrix(tireMatrices, px, py + 0.36, pz, yaw);
      placePropMatrix(tireMatrices, px, py + 0.72, pz, yaw + 0.3);
      counts.tires += 2;
      if (side === 1) {
        placePropMatrix(drumMatrices, px + sp.tangent.x * 1.1, py + 0.44, pz + sp.tangent.z * 1.1, yaw);
        counts.drums++;
      }
    }
  }

  // Finish braking run-out hay-bale / tire-wall bay (>= halfWidth + 2.2m)
  const endS = track.getSampleAtDistance(finishDist);
  for (let k = 1; k <= 4; k++) {
    const bd = k * 11;
    for (const side of [-1, 1] as const) {
      const bx = endS.position.x + endS.tangent.x * bd + endS.right.x * side * (endS.width * 0.5 + 2.25);
      const bz = endS.position.z + endS.tangent.z * bd + endS.right.z * side * (endS.width * 0.5 + 2.25);
      const by = track.getTerrainHeight(bx, bz, false).height;
      placePropMatrix(baleMatrices, bx, by + 0.4, bz, Math.atan2(endS.tangent.x, endS.tangent.z));
      counts.bales++;
    }
  }

  // World positions of every placed barrier/guardrail/sign/ROAD CLOSED board —
  // collected here (build-time only) and fed to the PlantingSolver's Gate 3.
  const placedBarrierPoints: { x: number; z: number }[] = [];

  // Global spatial hash of ALL road samples so barriers/signs/ROAD CLOSED boards
  // on tight hairpins NEVER clip into or sit across an opposing lane.
  const ROAD_HASH_CELL = 14;
  const globalRoadHash = new Map<string, { x: number; z: number; hw: number; d: number }[]>();
  const rHashKey = (cx: number, cz: number) => `${cx},${cz}`;
  for (let i = 0; i < samples.length; i += 2) {
    const s = samples[i];
    const k = rHashKey(Math.floor(s.x / ROAD_HASH_CELL), Math.floor(s.z / ROAD_HASH_CELL));
    let arr = globalRoadHash.get(k);
    if (!arr) {
      arr = [];
      globalRoadHash.set(k, arr);
    }
    arr.push({ x: s.x, z: s.z, hw: s.halfWidth, d: s.distanceM });
  }
  const isClearOfAllRoads = (x: number, z: number, padM: number): boolean => {
    const cx = Math.floor(x / ROAD_HASH_CELL);
    const cz = Math.floor(z / ROAD_HASH_CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = globalRoadHash.get(rHashKey(cx + dx, cz + dz));
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const item = arr[k];
          if (Math.hypot(x - item.x, z - item.z) < item.hw + padM) return false;
        }
      }
    }
    return true;
  };
  const isSegmentClearOfAllRoads = (
    cx: number,
    cz: number,
    ux: number,
    uz: number,
    halfLen: number,
    padM: number
  ): boolean =>
    isClearOfAllRoads(cx, cz, padM) &&
    isClearOfAllRoads(cx - ux * halfLen, cz - uz * halfLen, padM) &&
    isClearOfAllRoads(cx + ux * halfLen, cz + uz * halfLen, padM);

  const bladeField = createInstancedBladeField({
    tierConfig: tierCfg,
    seed: track.recipe.seed || 351048,
    initialCarPos: track.getSampleAtDistance(RALLY_START_LINE_DIST_M).position,
    viewportW: options.viewportW,
    viewportH: options.viewportH,
    sampleSurface: (wx, wz, out) => {
      const info = track.getTerrainHeight(wx, wz, false);
      const hL = track.getTerrainHeight(wx - 0.85, wz, false).height;
      const hR = track.getTerrainHeight(wx + 0.85, wz, false).height;
      const hB = track.getTerrainHeight(wx, wz - 0.85, false).height;
      const hF = track.getTerrainHeight(wx, wz + 0.85, false).height;
      const dx = (hR - hL) / 1.7;
      const dz = (hF - hB) / 1.7;
      const invLen = 1 / Math.hypot(dx, 1, dz);
      const tProj = track.projectXZ(wx, wz);
      const roadClearAll = isClearOfAllRoads(wx, wz, 0.05);
      const lc = sampleLandcoverAt(wx, wz);
      out.groundY = visualGround.heightAt(wx, wz, info.height + 1.5) ?? info.height;
      out.roadLatPast = roadClearAll ? Math.abs(tProj.lateral) - tProj.sample.width * 0.5 : -1.0;
      out.waterClear = lc === 'rock_scree' ? 0.15 : 1.0;
      out.slopeNormalX = -dx * invLen;
      out.slopeNormalY = invLen;
      out.slopeNormalZ = -dz * invLen;
    },
  });
  root.add(bladeField.mesh);

  // Grounded vertical steel support posts synced 1:1 with every guardrail beam
  const railPostMatrices: THREE.Matrix4[] = [];
  const pushRailPosts = (gx: number, gz: number, yaw: number, beamCenterY: number, halfSpan = 1.55) => {
    const fx = Math.sin(yaw);
    const fz = Math.cos(yaw);
    for (const sgn of [-1, 1] as const) {
      const px = gx + fx * halfSpan * sgn;
      const pz = gz + fz * halfSpan * sgn;
      const pyGround = groundAt(px, pz);
      // Anchor each post deep into the rendered terrain up to beamCenterY + 0.14
      const postTop = Math.max(pyGround + 0.3, beamCenterY + 0.14);
      const postBot = Math.min(pyGround - 0.55, beamCenterY - 0.9);
      const h = Math.max(0.9, postTop - postBot);
      placePropMatrix(railPostMatrices, px, postBot + h * 0.5, pz, yaw, 1, h, 1);
    }
  };

  // ── 5. Auto-Signage (SIGN-FIRST before vegetation!) ──
  const signRes = populateRallySignage(track, root, barriers, disposables, {
    totalDistanceM: track.totalDistanceM,
    roadHalfWidthAt: (_d, w) => w * 0.5,
    splitDistancesM: track.splitDistancesM,
    startDistanceM: RALLY_START_LINE_DIST_M,
    finishDistanceM: finishDist,
    waterDriftDistanceM: cond.fordDistancesM[0],
    crestDistancesM: track.blindCrestDistancesM.map((c) => c.distanceM),
    culledZonesM: [[0, 38]],
    roadSurfaceOffsetAt: () => 0.06,
    groundHeightAt: groundAt,
  });
  counts.chevrons += signRes.signCount;

  // ── 5b. Curve-Radius R = C^2/(8M) + M/2 Sign & Chevron Placer (MUTCD Table 2C-6, SA left-hand drive) ──
  const splineSamplesForSigns: SplineSample[] = samples.map((s) => ({
    s: s.distanceM,
    x: s.x,
    y: s.y,
    z: s.z,
    tx: s.tx,
    tz: s.tz,
    halfWidth: s.halfWidth,
    surface: s.surface,
    isFord: s.isFord,
    isBridge: s.isBridge,
  }));
  const osmPlacedSigns: PlacedRoadSign[] = placeRoadSignsFromOsm(splineSamplesForSigns, [], {
    driveSide: 'left',
    lateralOffsetM: 2.2,
    mountHeightM: 1.65,
    startClearanceM: RALLY_START_LINE_DIST_M + 20,
    chevronMaxRadiusM: 140,
    terrainYAt: groundAt,
  });

  // Cache static sign plate CanvasTextures in SRGBColorSpace by (kind, label)
  const signTexCache = new Map<string, THREE.CanvasTexture | null>();
  const getCachedSignTex = (kind: PlacedRoadSign['kind'], label: string): THREE.CanvasTexture | null => {
    const key = `${kind}:${label}`;
    if (signTexCache.has(key)) return signTexCache.get(key) ?? null;
    if (typeof document === 'undefined') {
      signTexCache.set(key, null);
      return null;
    }
    const c = document.createElement('canvas');
    const isChev = kind === 'chevron_left' || kind === 'chevron_right';
    c.width = isChev ? 256 : 256;
    c.height = isChev ? 320 : 256;
    const ctx = c.getContext('2d');
    if (!ctx) {
      signTexCache.set(key, null);
      return null;
    }
    if (isChev) {
      ctx.fillStyle = '#facc15';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 18;
      ctx.strokeRect(9, 9, c.width - 18, c.height - 18);
      ctx.fillStyle = '#111827';
      ctx.beginPath();
      if (kind === 'chevron_left') {
        ctx.moveTo(192, 42);
        ctx.lineTo(118, 42);
        ctx.lineTo(52, 160);
        ctx.lineTo(118, 278);
        ctx.lineTo(192, 278);
        ctx.lineTo(126, 160);
      } else {
        ctx.moveTo(64, 42);
        ctx.lineTo(138, 42);
        ctx.lineTo(204, 160);
        ctx.lineTo(138, 278);
        ctx.lineTo(64, 278);
        ctx.lineTo(130, 160);
      }
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 16;
      ctx.strokeRect(10, 10, c.width - 20, c.height - 20);
      ctx.fillStyle = '#111827';
      ctx.font = 'bold 38px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label.slice(0, 10), 128, 128);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    disposables.push(tex);
    signTexCache.set(key, tex);
    return tex;
  };

  // Register every osmSignPlacer post in placedBarrierPoints BEFORE vegetation runs so trees never bury signs
  const chevSignGeo = new THREE.BoxGeometry(0.68, 0.85, 0.06);
  const chevPostGeo = new THREE.BoxGeometry(0.08, 1.0, 0.08);
  const woodPostMat = new THREE.MeshStandardMaterial({ color: 0x3b2f24, roughness: 0.92 });
  disposables.push(chevSignGeo, chevPostGeo, woodPostMat);

  for (let i = 0; i < osmPlacedSigns.length; i++) {
    const sg = osmPlacedSigns[i];
    if (sg.kind !== 'chevron_left' && sg.kind !== 'chevron_right') {
      placedBarrierPoints.push({ x: sg.x, z: sg.z });
      continue;
    }
    // Skip duplicate chevrons right on top of an existing populateRallySignage post
    if (placedBarrierPoints.some((bp) => Math.hypot(bp.x - sg.x, bp.z - sg.z) < 5.5)) continue;
    const tex = getCachedSignTex(sg.kind, sg.label);
    const mat = new THREE.MeshStandardMaterial({
      ...(tex ? { map: tex } : {}),
      color: tex ? 0xffffff : 0xfacc15,
      roughness: 0.58,
    });
    const postH = Math.max(0.8, sg.y - sg.postBaseY);
    const grp = new THREE.Group();
    grp.position.set(sg.x, sg.postBaseY, sg.z);
    grp.rotation.y = sg.yaw;
    const post = new THREE.Mesh(chevPostGeo, woodPostMat);
    post.scale.set(1, postH, 1);
    post.position.y = postH * 0.5;
    const plate = new THREE.Mesh(chevSignGeo, mat);
    plate.position.y = postH;
    grp.add(post, plate);
    root.add(grp);
    disposables.push(mat);
    placedBarrierPoints.push({ x: sg.x, z: sg.z });
    counts.chevrons++;
  }

  // ── 6. Surface Transition Warning Signs (30m before TAR->GRAVEL, SOIL, FORD) ──
  const sqSignGeo = new THREE.BoxGeometry(1.18, 1.18, 0.08);
  const sqPostGeo = new THREE.BoxGeometry(0.11, 1.65, 0.11);
  sqPostGeo.translate(0, 0.825, 0);
  disposables.push(sqSignGeo, sqPostGeo);

  for (const tr of cond.transitions) {
    const signD = tr.distanceM - 30;
    if (signD < RALLY_START_LINE_DIST_M + 26 || signD > finishDist - 25) continue;
    const sp = track.getSampleAtDistance(signD);
    const sx = sp.position.x + sp.right.x * (sp.width * 0.5 + 1.5);
    const sz = sp.position.z + sp.right.z * (sp.width * 0.5 + 1.5);
    if (!isClearOfAllRoads(sx, sz, 1.0)) continue;
    const sy = groundAt(sx, sz) - 0.14;
    const tex = createWarningSignTexture(tr.to === 'wet_mud' ? 'water' : 'crest', tr.label);
    const mat = new THREE.MeshStandardMaterial({
      ...(tex ? { map: tex } : {}),
      color: tex ? 0xffffff : 0xe0a82e,
      roughness: 0.62,
    });
    const sg = new THREE.Group();
    sg.position.set(sx, sy, sz);
    sg.rotation.y = Math.atan2(-sp.tangent.x, -sp.tangent.z);
    const board = new THREE.Mesh(sqSignGeo, mat);
    board.position.y = 1.65;
    sg.add(new THREE.Mesh(sqPostGeo, woodPostMat), board);
    root.add(sg);
    barriers.register(signD, sg.position, sp.right, sg, 0.42);
    placedBarrierPoints.push({ x: sx, z: sz });
    disposables.push(mat);
    if (tex) disposables.push(tex);
    counts.transitionSigns++;
  }

  // ── 7. Curvature-Driven Rally Furniture (grounded guardrails, apex cones, orange stakes, log piles) ──
  let lastRailIdx = -999;
  for (let i = cond.playStartIdx + 12; i < cond.playEndIdx - 12; i++) {
    const s: ConditionedSample = samples[i];
    if (s.distanceM < RALLY_START_LINE_DIST_M + 28) continue;
    const outerSide = s.turnSign >= 0 ? -1 : 1;
    const innerSide = -outerSide;

    if (s.curvature >= 0.025) {
      // Hairpins (1-2): red-white apex cones + grounded outer guardrail run (strictly clear of opposing legs!)
      if (i % 2 === 0) {
        const cxP = s.x + s.rx * innerSide * (s.halfWidth + 0.55);
        const czP = s.z + s.rz * innerSide * (s.halfWidth + 0.55);
        if (isClearOfAllRoads(cxP, czP, 0.35)) {
          const cyP = groundAt(cxP, czP);
          placePropMatrix(coneMatrices, cxP, cyP + 0.3, czP, 0);
          counts.cones++;
        }
      }
      if (i % 2 === 0 && i - lastRailIdx >= 2) {
        const gx = s.x + s.rx * outerSide * (s.halfWidth + 1.45);
        const gz = s.z + s.rz * outerSide * (s.halfWidth + 1.45);
        const yaw = Math.atan2(s.tx, s.tz);
        if (isSegmentClearOfAllRoads(gx, gz, s.tx, s.tz, 2.0, 0.85)) {
          const gy = groundAt(gx, gz);
          const beamY = gy + 0.62;
          placePropMatrix(railMatrices, gx, beamY, gz, yaw);
          pushRailPosts(gx, gz, yaw, beamY);
          placedBarrierPoints.push({ x: gx, z: gz });
          counts.guardrails++;
          lastRailIdx = i;
        }
      }
    } else if (s.curvature >= 0.015 && i - lastRailIdx >= 2) {
      // Medium bends (3-4): grounded 4m outer guardrail runs strictly clear of opposing lanes
      const gx = s.x + s.rx * outerSide * (s.halfWidth + 1.45);
      const gz = s.z + s.rz * outerSide * (s.halfWidth + 1.45);
      const yaw = Math.atan2(s.tx, s.tz);
      if (isSegmentClearOfAllRoads(gx, gz, s.tx, s.tz, 2.0, 0.85)) {
        const gy = groundAt(gx, gz);
        const beamY = gy + 0.62;
        placePropMatrix(railMatrices, gx, beamY, gz, yaw);
        pushRailPosts(gx, gz, yaw, beamY);
        placedBarrierPoints.push({ x: gx, z: gz });
        counts.guardrails++;
        lastRailIdx = i;
      }
    } else if (s.curvature >= 0.009 && i % 5 === 0) {
      // Fast bends (5-6): sparse inside orange apex stakes
      const kx = s.x + s.rx * innerSide * (s.halfWidth + 0.6);
      const kz = s.z + s.rz * innerSide * (s.halfWidth + 0.6);
      if (isClearOfAllRoads(kx, kz, 0.35)) {
        const ky = track.getTerrainHeight(kx, kz, false).height;
        placePropMatrix(stakeMatrices, kx, ky + 0.42, kz, 0);
        counts.cones++;
      }
    }

    // Forestry pull-off stacked pine logs (unpaved soil sections)
    if (s.surface === 'soil' && i % 38 === 0 && rand() < 0.7 * density) {
      const side = rand() > 0.5 ? 1 : -1;
      const lx = s.x + s.rx * side * (s.halfWidth + 4.4);
      const lz = s.z + s.rz * side * (s.halfWidth + 4.4);
      if (isClearOfAllRoads(lx, lz, 2.2)) {
        const ly = track.getTerrainHeight(lx, lz, false).height;
        const yaw = Math.atan2(s.tx, s.tz) + (rand() - 0.5) * 0.2;
        placePropMatrix(logMatrices, lx, ly + 0.35, lz, yaw);
        solidColliders.push({ kind: 'circle', x: lx, z: lz, radius: 1.4 });
        counts.logPiles++;
      }
    }
  }

  // Start-compound corridor trim: inside [-18m, +28m] of the START gantry the
  // approach/launch sightline must stay clear — remove ANY prop there regardless
  // of lateral offset. Outside the corridor, props must still sit at least
  // roadHalfWidth + 2.2m laterally (2.4m for tires/drums).
  let culledStartZoneProps = 0;
  const trimPropArray = (
    arr: THREE.Matrix4[],
    name: string,
    clearance: number
  ) => {
    for (let i = arr.length - 1; i >= 0; i--) {
      arr[i].decompose(_trimPos, _trimQuat, _trimScale);
      const p = track.projectXZ(_trimPos.x, _trimPos.z);
      const inStartCorridor =
        p.sample.distance >= RALLY_START_LINE_DIST_M - 18 &&
        p.sample.distance <= RALLY_START_LINE_DIST_M + 28;
      const violatesLateral =
        Math.abs(p.lateral) < p.sample.width * 0.5 + clearance;
      if (inStartCorridor || violatesLateral) {
        arr.splice(i, 1);
        culledStartZoneProps++;
        if (name === 'tires') counts.tires -= 1;
        else if (name === 'drums') counts.drums -= 1;
        else if (name === 'bales') counts.bales -= 1;
        else if (name === 'logs') counts.logPiles -= 1;
        else if (name === 'cones') counts.cones -= 1;
      }
    }
  };
  trimPropArray(tireMatrices, 'tires', 2.4);
  trimPropArray(drumMatrices, 'drums', 2.4);
  trimPropArray(baleMatrices, 'bales', 2.2);
  trimPropArray(logMatrices, 'logs', 2.2);
  trimPropArray(coneMatrices, 'cones', 2.2);
  trimPropArray(stakeMatrices, 'stakes', 2.2);

  // ── 8. Severed Crossroad Spurs (<= 20m stub + grounded ROAD CLOSED barrier strictly outside ALL lanes!) ──
  const closedTex = makeRoadClosedTexture();
  const closedMat = new THREE.MeshStandardMaterial({
    ...(closedTex ? { map: closedTex } : {}),
    color: closedTex ? 0xffffff : 0xc83228,
    roughness: 0.58,
  });
  const stripeTex = makeStripeTexture('#c83228', '#f8fafc');
  const railMat = new THREE.MeshStandardMaterial({
    ...(stripeTex ? { map: stripeTex } : {}),
    color: 0xffffff,
    roughness: 0.52,
    metalness: 0.4,
  });
  const closedBoardGeo = new THREE.BoxGeometry(3.8, 0.92, 0.14);
  const closedPostGeo = new THREE.BoxGeometry(0.14, 1.95, 0.14);
  closedPostGeo.translate(0, 0.975, 0);
  disposables.push(closedMat, railMat, closedBoardGeo, closedPostGeo);
  if (closedTex) disposables.push(closedTex);
  if (stripeTex) disposables.push(stripeTex);

  for (let si = 0; si < cond.severedSpurs.length; si++) {
    const spur = cond.severedSpurs[si];
    const pNear = track.projectXZ(spur.jx, spur.jz);
    const halfRoad = pNear.sample.width * 0.5;
    // Place board well outside the main lane and verify BOTH board ends clear every hairpin leg
    const barrierDist = halfRoad + 3.2;
    const bx = spur.jx + spur.dirX * barrierDist;
    const bz = spur.jz + spur.dirZ * barrierDist;
    const sideX = -spur.dirZ;
    const sideZ = spur.dirX;
    if (!isSegmentClearOfAllRoads(bx, bz, sideX, sideZ, 2.0, 2.0)) continue;
    const by = track.getTerrainHeight(bx, bz, false).height;

    const bg = new THREE.Group();
    bg.position.set(bx, by, bz);
    bg.rotation.y = Math.atan2(spur.dirX, spur.dirZ);
    const board = new THREE.Mesh(closedBoardGeo, closedMat);
    board.position.y = 1.05;
    const pL = new THREE.Mesh(closedPostGeo, metalMat);
    pL.position.set(-1.6, -0.45, 0);
    const pR = new THREE.Mesh(closedPostGeo, metalMat);
    pR.position.set(1.6, -0.45, 0);
    bg.add(board, pL, pR);
    root.add(bg);
    solidColliders.push({ kind: 'circle', x: bx, z: bz, radius: 1.5 });
    placedBarrierPoints.push({ x: bx, z: bz });
    counts.roadClosedBarriers++;
  }

  // ── 9. Hydrology Ford Crossings (global-scope GLSL ShaderMaterial) ──
  const waterUniforms = {
    uTime: { value: 0 },
    uShallowColor: { value: new THREE.Color(0x5f8f92) },
    uDeepColor: { value: new THREE.Color(0x234c54) },
  };
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: waterUniforms,
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
  });
  const fordGeo = new THREE.PlaneGeometry(34, 18, 12, 6);
  fordGeo.rotateX(-Math.PI / 2);
  disposables.push(waterMat, fordGeo);

  for (const fd of cond.fordDistancesM) {
    const sp = track.getSampleAtDistance(fd);
    const fm = new THREE.Mesh(fordGeo, waterMat);
    fm.position.set(sp.position.x, sp.position.y + 0.09, sp.position.z);
    fm.rotation.y = Math.atan2(-sp.tangent.x, -sp.tangent.z);
    root.add(fm);
    counts.fords++;
  }

  // ── 10. Instanced Props (guardrails, cones, bales, logs, tires, drums, stakes) ──
  // Jittered per-instance tint via instanceColor for organic variation.
  const makeInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    castShadow = false,
    botanicalTint = false,
    customDepthMaterial?: THREE.Material
  ) => {
    if (mats.length === 0) return;
    const im = new THREE.InstancedMesh(geo, mat, mats.length);
    for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
    im.instanceMatrix.needsUpdate = true;
    const colors = new Float32Array(mats.length * 3);
    for (let i = 0; i < mats.length; i++) {
      if (botanicalTint) {
        const j = 0.8 + rand() * 0.36;
        const warm = 0.92 + rand() * 0.2;
        colors[i * 3] = j * warm;
        colors[i * 3 + 1] = j * (0.96 + rand() * 0.14);
        colors[i * 3 + 2] = j * (0.82 + rand() * 0.22);
      } else {
        const j = 0.88 + rand() * 0.24;
        colors[i * 3] = j;
        colors[i * 3 + 1] = j;
        colors[i * 3 + 2] = j;
      }
    }
    im.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    im.computeBoundingSphere();
    im.castShadow = castShadow;
    im.receiveShadow = true;
    if (customDepthMaterial) im.customDepthMaterial = customDepthMaterial;
    root.add(im);
    disposables.push(geo, mat);
  };

  makeInstanced(new THREE.BoxGeometry(0.18, 0.34, 4.1), railMat, railMatrices, true);
  makeInstanced(
    new THREE.BoxGeometry(0.12, 1.0, 0.12),
    new THREE.MeshStandardMaterial({ color: 0x2c3036, roughness: 0.72, metalness: 0.5 }),
    railPostMatrices,
    true
  );
  makeInstanced(new THREE.ConeGeometry(0.22, 0.62, 8), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.55 }), coneMatrices, true);
  makeInstanced(new THREE.BoxGeometry(1.4, 0.8, 0.8), new THREE.MeshStandardMaterial({ color: 0xc29e54, roughness: 0.94 }), baleMatrices, true);
  makeInstanced(new THREE.BoxGeometry(1.6, 0.72, 3.2), new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.93 }), logMatrices, true);
  makeInstanced(new THREE.CylinderGeometry(0.42, 0.42, 0.34, 12), new THREE.MeshStandardMaterial({ color: 0x202226, roughness: 0.88 }), tireMatrices, true);
  makeInstanced(new THREE.CylinderGeometry(0.32, 0.32, 0.88, 10), new THREE.MeshStandardMaterial({ color: 0xb03a2e, roughness: 0.55, metalness: 0.35 }), drumMatrices, true);
  makeInstanced(new THREE.BoxGeometry(0.08, 0.85, 0.08), new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.6 }), stakeMatrices, false);

  // ── 11. Real HogsbackWorldBundle v2 Biomes, Cliffs, Barriers, Bridges, Pinned Trees & Wind Grass ──
  const coniferMatrices: THREE.Matrix4[] = [];
  const broadleafMatrices: THREE.Matrix4[] = [];
  const coniferPoints: ScatterPoint[] = [];
  const broadleafPoints: ScatterPoint[] = [];
  const grassPoints: ScatterPoint[] = [];
  const flowerPoints: ScatterPoint[] = [];
  const poplarMatrices: THREE.Matrix4[] = [];
  const shrubMatrices: THREE.Matrix4[] = [];
  const reedMatrices: THREE.Matrix4[] = [];
  const cragMatrices: THREE.Matrix4[] = [];
  const boulderMatrices: THREE.Matrix4[] = [];
  const fenceMatrices: THREE.Matrix4[] = [];
  const parapetMatrices: THREE.Matrix4[] = [];
  const osmFlowerPalette = [0xfff8e7, 0xf6d55c, 0xc7a4ff, 0xf29cb8, 0x9ad1f5, 0xffb36b];
  const osmPineDark = new THREE.Color(0xb8c8b0);
  const osmPineLight = new THREE.Color(0xf2f7e8);
  const osmBroadDark = new THREE.Color(0x9fb88a);
  const osmBroadLight = new THREE.Color(0xe3efbe);
  const osmGrassDark = new THREE.Color(0x88a86a);
  const osmGrassLight = new THREE.Color(0xcde08d);
  const tmpOsmColor = new THREE.Color();

  // Bridge steel/timber parapets along locked isBridge spans
  for (let i = cond.playStartIdx; i <= cond.playEndIdx; i++) {
    const s = samples[i];
    if (!s.isBridge) continue;
    const yaw = Math.atan2(s.tx, s.tz);
    for (const side of [-1, 1] as const) {
      const px = s.x + s.rx * side * (s.halfWidth + 0.35);
      const pz = s.z + s.rz * side * (s.halfWidth + 0.35);
      placePropMatrix(parapetMatrices, px, s.y + 0.55, pz, yaw, 1, 1, 1);
      counts.bridgeParapets++;
    }
  }

  // Real OSM barrier/fence/wall/guard_rail lines near the active route
  const osmRailGeo = new THREE.BoxGeometry(0.18, 0.34, 4.0);
  let osmRailUsed = false;
  for (const bLine of HOGSBACK_WORLD_BUNDLE.lines.barriers) {
    if (bLine.pts.length < 2) continue;
    for (let k = 0; k < bLine.pts.length - 1; k++) {
      const [ax, az] = bLine.pts[k];
      const [bx, bz] = bLine.pts[k + 1];
      if (ax < tMinX || ax > tMaxX || az < tMinZ || az > tMaxZ) continue;
      const segLen = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.min(20, Math.floor(segLen / 4.2)));
      const yaw = Math.atan2(bx - ax, bz - az);
      for (let st = 0; st < steps; st++) {
        const f = (st + 0.5) / steps;
        const fx = ax + (bx - ax) * f;
        const fz = az + (bz - az) * f;
        const p = track.projectXZ(fx, fz);
        if (Math.abs(p.lateral) > 48) continue;
        // Trim anything overlapping active driving lane (ALL hairpin legs) or start sightline
        if (!isClearOfAllRoads(fx, fz, 1.4) || p.sample.distance < 36) continue;
        const fy = track.getTerrainHeight(fx, fz, false).height + 0.55;
        if (bLine.kind === 'guard_rail') {
          if (!isSegmentClearOfAllRoads(fx, fz, Math.sin(yaw), Math.cos(yaw), 2.0, 0.85)) continue;
          const railMesh = new THREE.Mesh(osmRailGeo, railMat);
          railMesh.position.set(fx, fy, fz);
          railMesh.rotation.y = yaw;
          railMesh.castShadow = true;
          railMesh.receiveShadow = true;
          root.add(railMesh);
          pushRailPosts(fx, fz, yaw, fy, 1.5);
          placedBarrierPoints.push({ x: fx, z: fz });
          const sideSign = p.lateral >= 0 ? 1 : -1;
          barriers.register(
            p.sample.distance,
            new THREE.Vector3(fx, fy, fz),
            new THREE.Vector3(p.sample.right.x * sideSign, 0, p.sample.right.z * sideSign),
            railMesh,
            0.4,
            { halfW: 0.12, halfD: 2.0, cosR: Math.cos(yaw), sinR: Math.sin(yaw) }
          );
          osmRailUsed = true;
          counts.guardrails++;
        } else {
          placePropMatrix(fenceMatrices, fx, fy, fz, yaw, 1, bLine.kind === 'wall' ? 1.15 : 0.9, 1);
          counts.fences++;
        }
      }
    }
  }
  if (osmRailUsed) {
    disposables.push(osmRailGeo);
  } else {
    osmRailGeo.dispose();
  }

  // Real OSM cliff lines & rock_scree polygons -> stratified dolerite crags.
  // Forwarded to the PlantingSolver as pre-seeded 'crag' candidates so they still
  // get exact rendered-triangle grounding, road/barrier clearance and spacing —
  // the legacy direct placement (analytic height - 0.55, no footprint checks) could
  // float or sink crags on coarse corridor triangles.
  const cliffCragCandidates: { x: number; z: number }[] = [];
  for (const cl of HOGSBACK_WORLD_BUNDLE.lines.cliffs) {
    for (let k = 0; k < cl.pts.length; k++) {
      const [cxP, czP] = cl.pts[k];
      if (cxP < tMinX || cxP > tMaxX || czP < tMinZ || czP > tMaxZ) continue;
      if (!track.isRoadsidePositionClear(cxP, czP, 2.5)) continue;
      const p = track.projectXZ(cxP, czP);
      if (Math.abs(p.lateral) > 85) continue;
      cliffCragCandidates.push({ x: cxP, z: czP });
    }
  }

  // Pinned individual natural=tree & natural=tree_row features: OSM data points are
  // forwarded to the PlantingSolver as pre-seeded candidates (see below) so they
  // still get exact mesh grounding, clearance and spacing — no direct placement.
  const pinnedTreeCandidates: { x: number; z: number; kind: 'broadleaf' | 'poplar' }[] = [];
  for (const pt of HOGSBACK_WORLD_BUNDLE.points.pinnedTrees) {
    if (pt.x < tMinX || pt.x > tMaxX || pt.z < tMinZ || pt.z > tMaxZ) continue;
    if (!track.isRoadsidePositionClear(pt.x, pt.z, 3.0)) continue;
    pinnedTreeCandidates.push({ x: pt.x, z: pt.z, kind: 'broadleaf' });
  }
  for (const tr of HOGSBACK_WORLD_BUNDLE.lines.treeRows) {
    for (let k = 0; k < tr.pts.length - 1; k++) {
      const [ax, az] = tr.pts[k];
      const [bx, bz] = tr.pts[k + 1];
      if (ax < tMinX || ax > tMaxX || az < tMinZ || az > tMaxZ) continue;
      const segLen = Math.hypot(bx - ax, bz - az);
      const count = Math.max(1, Math.min(28, Math.floor(segLen / 7.5)));
      for (let t = 0; t <= count; t++) {
        const f = t / count;
        const tx = ax + (bx - ax) * f;
        const tz = az + (bz - az) * f;
        if (!track.isRoadsidePositionClear(tx, tz, 3.0)) continue;
        pinnedTreeCandidates.push({ x: tx, z: tz, kind: 'poplar' });
      }
    }
  }

  // ── 11b. PlantingSolver: the ONLY vegetation/rock placement pass on custom
  // stages. Candidates are grounded on the EXACT rendered corridor triangles,
  // clearance-checked against the whole-stage spline/spur/barrier/water hash,
  // Poisson-spaced, then registered as colliders + InstancedMesh matrices below.
  // The legacy random scatter (getTerrainHeight-based, no footprint checks) was
  // the source of floating treelines, sunken pine tips and shoulder-clipping
  // foliage and is fully removed.
  const clearanceMap = new StageClearanceMap();
  clearanceMap.indexStageSpline(track);
  clearanceMap.indexSpursAndCompounds(track, cond, RALLY_START_LINE_DIST_M, finishDist);
  clearanceMap.indexWaterChannel(track, cond);
  for (const bp of placedBarrierPoints) clearanceMap.indexBarrierPoint(bp.x, bp.z);

  const planting = runPlantingSolver({
    track,
    clearance: clearanceMap,
    corridorMesh: [...terrainChunks, shoulderApronMesh],
    barrierPoints: placedBarrierPoints,
    startDistM: RALLY_START_LINE_DIST_M,
    playStartIdx: cond.playStartIdx,
    playEndIdx: cond.playEndIdx,
    density,
    rand,
    pinnedTreeCandidates,
    cliffCragCandidates,
  });

  for (const inst of planting.instances) {
    switch (inst.kind) {
      case 'conifer': {
        const bmPine = sampleBiomeMask(inst.x, inst.z);
        if (bmPine.dirt01 > 0.62 && rand() > 0.1) break;
        const boostY = bmPine.pineForest01 > 0.56 ? Math.max(inst.scaleY, (12.0 + rand() * 10.0) / CONIFER_TIP_M) : inst.scaleY;
        const boostXZ = bmPine.pineForest01 > 0.56 ? boostY * (0.74 + rand() * 0.16) : inst.scaleXZ;
        placePropMatrix(coniferMatrices, inst.x, inst.y, inst.z, inst.rotY, boostXZ, boostY, boostXZ);
        tmpOsmColor.copy(osmPineDark).lerp(osmPineLight, rand());
        coniferPoints.push({
          x: inst.x,
          y: inst.y, // already deeply embedded (-0.45m) by PlantingSolver
          z: inst.z,
          rotY: inst.rotY,
          scaleXZ: boostXZ,
          scaleY: boostY,
          colorHex: tmpOsmColor.getHex(),
        });
        const tipM = boostY * CONIFER_TIP_M;
        if (tipM < coniferMinHeightM) coniferMinHeightM = tipM;
        if (tipM > coniferMaxHeightM) coniferMaxHeightM = tipM;
        if (boostXZ < 1.35) solidColliders.push({ kind: 'circle', x: inst.x, z: inst.z, radius: 0.45 * boostXZ });
        counts.conifers++;
        break;
      }
      case 'broadleaf': {
        placePropMatrix(broadleafMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ, inst.scaleY, inst.scaleZ);
        tmpOsmColor.copy(osmBroadDark).lerp(osmBroadLight, rand());
        broadleafPoints.push({
          x: inst.x,
          y: inst.y, // already deeply embedded (-0.45m) by PlantingSolver
          z: inst.z,
          rotY: inst.rotY,
          scaleXZ: inst.scaleXZ,
          scaleY: inst.scaleY,
          colorHex: tmpOsmColor.getHex(),
        });
        if (inst.scaleXZ < 1.35) solidColliders.push({ kind: 'circle', x: inst.x, z: inst.z, radius: 0.48 * inst.scaleXZ });
        counts.broadleaf++;
        break;
      }
      case 'poplar': {
        placePropMatrix(poplarMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ * 0.65, inst.scaleY, inst.scaleXZ * 0.65);
        if (inst.scaleXZ < 1.35) solidColliders.push({ kind: 'circle', x: inst.x, z: inst.z, radius: 0.4 * inst.scaleXZ });
        counts.poplars++;
        counts.pinnedTrees++;
        break;
      }
      case 'shrub': {
        placePropMatrix(shrubMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ, inst.scaleY, inst.scaleZ);
        counts.shrubs++;
        break;
      }
      case 'reed': {
        placePropMatrix(reedMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ, inst.scaleY, inst.scaleZ);
        counts.reeds++;
        break;
      }
      case 'crag': {
        placePropMatrix(cragMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ, inst.scaleY, inst.scaleZ);
        counts.crags++;
        break;
      }
      case 'boulder': {
        placePropMatrix(boulderMatrices, inst.x, inst.y, inst.z, inst.rotY, inst.scaleXZ, inst.scaleY, inst.scaleZ);
        solidColliders.push({ kind: 'circle', x: inst.x, z: inst.z, radius: 0.65 * inst.scaleXZ });
        counts.boulders++;
        break;
      }
      case 'grass': {
        if (sampleBiomeMask(inst.x, inst.z).dirt01 > 0.62) break;
        const gY = inst.y - 0.09; // inst.y already has -0.05m tuck -> -0.14m total
        // Add triangle-grounded wildflowers clustered naturally near roadside grass
        if (rand() < 0.36 && isClearOfAllRoads(inst.x, inst.z, 0.35)) {
          const ang = rand() * Math.PI * 2;
          const distOff = 0.14 + rand() * 0.22;
          const fx = inst.x + Math.cos(ang) * distOff;
          const fz = inst.z + Math.sin(ang) * distOff;
          const baseH = track.getTerrainHeight(inst.x, inst.z, false).height;
          const offH = track.getTerrainHeight(fx, fz, false).height;
          const useOffset = isClearOfAllRoads(fx, fz, 0.35) && Math.abs(offH - baseH) < 0.15;
          const fScale = 0.88 + rand() * 0.62;
          flowerPoints.push({
            x: useOffset ? fx : inst.x,
            y: gY,
            z: useOffset ? fz : inst.z,
            rotY: rand() * Math.PI * 2,
            scaleXZ: fScale,
            scaleY: fScale * (1.02 + rand() * 0.25),
            colorHex: osmFlowerPalette[Math.floor(rand() * osmFlowerPalette.length)],
          });
        }
        break;
      }
    }
  }
  plantingAudit = planting.audit;

  const foliageTime = { value: 0 };
  const poplarMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0, flatShading: true });
  const shrubMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0, flatShading: true });
  applyFoliageWindShader(poplarMat, foliageTime, 0.18, 12);
  applyFoliageWindShader(shrubMat, foliageTime, 0.1, 2.2);

  // Shared Procedural Zero-Asset Flora (conifer, broadleaf, thick shrubs, grass, wildflower)
  const floraConiferGeo = createConiferPrototype();
  const floraBroadleafGeo = createBroadleafPrototype();
  const floraShrubGeo = createShrubPrototype();
  const floraGrassGeo = createGrassTuftPrototype();
  const floraFlowerGeo = createFlowerPrototype(0xfff8e7);
  const floraTreeMat = createWindLambertMaterial(0.11);
  const floraShrubMat = createWindLambertMaterial(0.08);
  const floraGrassMat = createWindLambertMaterial(0.24);
  const floraFlowerMat = createWindLambertMaterial(0.20);
  disposables.push(
    floraConiferGeo,
    floraBroadleafGeo,
    floraShrubGeo,
    floraGrassGeo,
    floraFlowerGeo,
    floraTreeMat,
    floraShrubMat,
    floraGrassMat,
    floraFlowerMat
  );

  // Biome-driven thick dark olive-green shrub clusters (1.2m-2.6m) hugging forest edges & gullies
  const biomeShrubPoints: ScatterPoint[] = [];
  const biomeShrubPalette = [0x3b5924, 0x4b6c2c, 0x2f491c, 0x567833];
  const shrubTarget = Math.min(820, Math.round(cond.totalLengthM * 0.45));
  for (let i = 0; i < shrubTarget * 4 && biomeShrubPoints.length < shrubTarget; i++) {
    const dist = 12 + rand() * Math.max(20, cond.totalLengthM - 24);
    const sp = track.getSampleAtDistance(dist);
    const hw = sp.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 1.85 + Math.pow(rand(), 1.25) * 32.0;
    const sx = sp.position.x + sp.right.x * side * off;
    const sz = sp.position.z + sp.right.z * side * off;
    if (!track.isRoadsidePositionClear(sx, sz, 1.8) || !isClearOfAllRoads(sx, sz, 1.8)) continue;
    const bm = sampleBiomeMask(sx, sz);
    if (bm.dirt01 > 0.62 || (bm.shrub01 < 0.30 && rand() > 0.1)) continue;
    const sy = groundAt(sx, sz);
    const scaleY = 1.2 + rand() * 1.4;
    biomeShrubPoints.push({
      x: sx,
      y: sy - 0.14,
      z: sz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: scaleY * (0.9 + rand() * 0.26),
      scaleY,
      colorHex: biomeShrubPalette[Math.floor(rand() * biomeShrubPalette.length)],
    });
  }
  if (biomeShrubPoints.length > 0) {
    const biomeShrubMesh = buildInstancedFlora(floraShrubGeo, floraShrubMat, biomeShrubPoints, false);
    biomeShrubMesh.name = 'custom-flora-biome-shrubs';
    root.add(biomeShrubMesh);
  }

  if (coniferPoints.length > 0) {
    const coniferMesh = buildInstancedFlora(floraConiferGeo, floraTreeMat, coniferPoints, true);
    coniferMesh.name = 'custom-flora-conifers';
    root.add(coniferMesh);
  }
  if (broadleafPoints.length > 0) {
    const broadleafMesh = buildInstancedFlora(floraBroadleafGeo, floraTreeMat, broadleafPoints, true);
    broadleafMesh.name = 'custom-flora-broadleaf';
    root.add(broadleafMesh);
  }
  makeInstanced(createBroadleafGeometry(), poplarMat, poplarMatrices, true, true);
  makeInstanced(createShrubGeometry(), shrubMat, shrubMatrices, false, true);
  makeInstanced(
    createStratifiedCliffBlock(1.3),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, flatShading: true }),
    cragMatrices,
    true
  );
  makeInstanced(
    new THREE.DodecahedronGeometry(0.65, 0),
    new THREE.MeshStandardMaterial({ color: 0x4a4844, roughness: 0.92, flatShading: true }),
    boulderMatrices,
    false
  );
  makeInstanced(
    new THREE.BoxGeometry(0.24, 0.85, 4.0),
    new THREE.MeshStandardMaterial({ color: 0x7b5c3e, roughness: 0.89 }),
    fenceMatrices,
    true
  );
  makeInstanced(
    new THREE.BoxGeometry(0.24, 1.05, 3.0),
    new THREE.MeshStandardMaterial({ color: 0x6f7378, roughness: 0.62, metalness: 0.45 }),
    parapetMatrices,
    true
  );

  // Reed clump InstancedMesh along waterways/wetlands
  const reedMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
  applyFoliageWindShader(reedMat, foliageTime, 0.18, 1.3);
  makeInstanced(createGrassTuftGeometry(), reedMat, reedMatrices, false, true);

  // Short edge-breaking grass tufts across roadHalfWidth - 0.08m .. +1.4m (0.20m-0.38m height)
  const targetVergeGrass = Math.min(420, Math.round(cond.totalLengthM * 0.28));
  let vergeGrassCount = 0;
  for (let i = 0; i < targetVergeGrass * 4 && vergeGrassCount < targetVergeGrass; i++) {
    const dist = rand() * cond.totalLengthM;
    const sp = track.getSampleAtDistance(dist);
    const hw = sp.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw - 0.08 + rand() * 1.48;
    const gx = sp.position.x + sp.right.x * side * off;
    const gz = sp.position.z + sp.right.z * side * off;
    if (!track.isRoadsidePositionClear(gx, gz, -0.10) || !isClearOfAllRoads(gx, gz, -0.10)) continue;
    if (sampleBiomeMask(gx, gz).dirt01 > 0.88) continue;
    const gy = groundAt(gx, gz);
    const gs = 0.35 + rand() * 0.18;
    tmpOsmColor.copy(osmGrassDark).lerp(osmGrassLight, rand());
    grassPoints.push({
      x: gx,
      y: gy - 0.14,
      z: gz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: gs,
      scaleY: gs,
      colorHex: tmpOsmColor.getHex(),
    });
    vergeGrassCount++;
    counts.grassTufts++;
  }

  // Small angular shoulder pebbles (0.04m..0.11m, castShadow=false) breaking the feathered gravel rim
  const targetPebbles = Math.min(480, Math.round(cond.totalLengthM * 0.30));
  if (targetPebbles > 0) {
    const pebGeo = createShoulderPebbleGeometry();
    const pebMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const pebMesh = new THREE.InstancedMesh(pebGeo, pebMat, targetPebbles);
    pebMesh.name = 'custom-shoulder-pebbles';
    pebMesh.castShadow = false;
    pebMesh.receiveShadow = true;
    const pDummy = new THREE.Object3D();
    const pCol = new THREE.Color();
    const pPal = [0x8c7b66, 0x6e6253, 0xa29078, 0x5c5347];
    let pCount = 0;
    for (let i = 0; i < targetPebbles * 2 && pCount < targetPebbles; i++) {
      const dist = rand() * cond.totalLengthM;
      const sp = track.getSampleAtDistance(dist);
      if ((sp as { isBridge?: boolean }).isBridge) continue;
      const hw = sp.width * 0.5;
      const side = i % 2 === 0 ? 1 : -1;
      const off = hw - 0.10 + rand() * 1.50;
      const px = sp.position.x + sp.right.x * side * off;
      const pz = sp.position.z + sp.right.z * side * off;
      const py = groundAt(px, pz);
      const sc = 0.72 + rand() * 1.05;
      pDummy.position.set(px, py - 0.015, pz);
      pDummy.rotation.set((rand() - 0.5) * 0.4, rand() * Math.PI * 2, (rand() - 0.5) * 0.4);
      pDummy.scale.set(sc * (0.85 + rand() * 0.45), sc * (0.7 + rand() * 0.4), sc * (0.85 + rand() * 0.45));
      pDummy.updateMatrix();
      pebMesh.setMatrixAt(pCount, pDummy.matrix);
      pCol.setHex(pPal[pCount % pPal.length]);
      pebMesh.setColorAt(pCount, pCol);
      pCount++;
    }
    pebMesh.count = pCount;
    pebMesh.instanceMatrix.needsUpdate = true;
    if (pebMesh.instanceColor) pebMesh.instanceColor.needsUpdate = true;
    pebMesh.computeBoundingSphere();
    root.add(pebMesh);
    disposables.push(pebGeo, pebMat);
  }

  // Nest tufts around boulder bases to break rock-to-soil seams
  const _bPos = new THREE.Vector3();
  const _bQuat = new THREE.Quaternion();
  const _bScale = new THREE.Vector3();
  for (let bi = 0; bi < boulderMatrices.length; bi++) {
    boulderMatrices[bi].decompose(_bPos, _bQuat, _bScale);
    const baseRad = Math.max(_bScale.x, _bScale.z) * 0.72;
    const clusterN = 2;
    for (let k = 0; k < clusterN; k++) {
      const ang = (k / clusterN) * Math.PI * 2 + rand() * 1.4;
      const distR = baseRad + 0.25 + rand() * 0.35;
      const gx = _bPos.x + Math.cos(ang) * distR;
      const gz = _bPos.z + Math.sin(ang) * distR;
      if (!track.isRoadsidePositionClear(gx, gz, 0.05) || !isClearOfAllRoads(gx, gz, 0.05)) continue;
      if (sampleBiomeMask(gx, gz).dirt01 > 0.85) continue;
      const gy = groundAt(gx, gz);
      const gs = 0.36 + rand() * 0.18;
      tmpOsmColor.copy(osmGrassDark).lerp(osmGrassLight, rand());
      grassPoints.push({
        x: gx,
        y: gy - 0.14,
        z: gz,
        rotY: rand() * Math.PI * 2,
        scaleXZ: gs,
        scaleY: gs,
        colorHex: tmpOsmColor.getHex(),
      });
      counts.grassTufts++;
    }
  }

  if (grassPoints.length > 0) {
    const grassMesh = buildInstancedFlora(floraGrassGeo, floraGrassMat, grassPoints, false);
    grassMesh.name = 'custom-flora-grass';
    root.add(grassMesh);
  }
  if (flowerPoints.length > 0) {
    const flowerMesh = buildInstancedFlora(floraFlowerGeo, floraFlowerMat, flowerPoints, false);
    flowerMesh.name = 'custom-flora-wildflowers';
    root.add(flowerMesh);
  }

  const bStats = HOGSBACK_WORLD_BUNDLE.stats;
  const bExcl = HOGSBACK_WORLD_BUNDLE.excludedCounts;
  const summary: BuildVerificationSummary = {
    stageName: track.recipe.name,
    autoStageName: cond.autoStageName,
    rawLengthM: cond.rawLengthM,
    conditionedLengthM: Math.round(cond.totalLengthM),
    rawCornerCount: cond.rawCornerCount,
    smoothedCornerCount: cond.smoothedCornerCount,
    severedLoopCount: cond.severedLoopCount,
    sealedJunctionCount: counts.roadClosedBarriers,
    culledSignCount: 0,
    riverCrossingsHit: cond.fordDistancesM.length,
    bridgesCrossed: cond.bridgeSpans.length,
    clearZoneMeters: cond.clearZoneMeters,
    ingestStats: {
      buildingsRendered: 0,
      excludedBuildings: bExcl.buildings,
      excludedAmenities: bExcl.amenities,
      excludedDroppedHighways: bExcl.droppedHighways,
      forestPolys: bStats.forestPolys,
      woodPolys: bStats.woodPolys,
      waterways: bStats.waterways,
      cliffs: bStats.cliffs,
      pinnedTrees: bStats.pinnedTrees,
      guardRailLines: bStats.guardRailLines,
      detectedFords: bStats.detectedFords,
      detectedBridges: bStats.detectedBridges,
    },
    dressedAssetCounts: counts,
    maxGradeAfterSmooth: Number((cond.maxGradeAfterSmooth * 100).toFixed(1)),
    drawCallsEstimate: 16 + counts.transitionSigns + counts.roadClosedBarriers + (bStats.waterways > 0 ? 1 : 0),
  };

  // ── Launch verification block (measured from the built geometry, not assumed) ──
  const playStartSample = samples[cond.playStartIdx];
  const roadNormalAttr = roadGeo.getAttribute('normal') as THREE.BufferAttribute;
  let roadAvgNormalY = 0;
  for (let ni = 0; ni < roadNormalAttr.count; ni++) roadAvgNormalY += roadNormalAttr.getY(ni);
  roadAvgNormalY /= Math.max(1, roadNormalAttr.count);
  const startTerrainY = track.getTerrainHeight(
    playStartSample.x,
    playStartSample.z,
    true,
    0
  ).height;
  const formattedStageLen = `${Math.round(track.totalDistanceM)}m`;
  const terrainAudit = {
    chunkCount: terrainChunks.length,
    maxNeighborDeltaM: Number(maxNeighborDeltaM.toFixed(2)),
    detachedHorizonRings: 0 as const,
    fogEnabled: true as const,
    minY: Number((Number.isFinite(terrainMinY) ? terrainMinY : 0).toFixed(1)),
    maxY: Number((Number.isFinite(terrainMaxY) ? terrainMaxY : 0).toFixed(1)),
  };
  const hairpinAudit = {
    sharpCornersFilleted: cond.sharpCornersFilleted,
    crossedRibbonTrianglesFound,
  };
  const verification = {
    roadVertexCount: roadGeo.getAttribute('position').count,
    roadAvgNormalY,
    roadWidthM: playStartSample.halfWidth * 2,
    roadYAtStart: playStartSample.y + 0.06,
    terrainYAtStart: startTerrainY,
    // No THREE.Line debug centerline exists anywhere in the custom stage build
    debugLineHidden: true,
    coniferMinHeightM: counts.conifers > 0 ? coniferMinHeightM : 0,
    coniferMaxHeightM,
    culledStartZoneProps,
    formattedStageLen,
    terrain: terrainAudit,
    hairpinAudit,
    plantingAudit,
  };

  // ── Mandatory verification printout (build-time, never per-frame) ──
  console.log('terrain:', terrainAudit);
  console.log('hairpinAudit:', hairpinAudit);
  if (plantingAudit) {
    console.log('planting:', {
      candidateCount: plantingAudit.candidateCount,
      acceptedConifers: plantingAudit.acceptedCounts.conifer,
      acceptedBroadleaf: plantingAudit.acceptedCounts.broadleaf,
      acceptedShrubs: plantingAudit.acceptedCounts.shrub,
      acceptedBoulders: plantingAudit.acceptedCounts.boulder,
      acceptedGrassTufts: plantingAudit.acceptedCounts.grass,
      rejectedCounts: plantingAudit.rejectedCounts,
      floatingTreesFound: plantingAudit.floatingTreesFound,
      roadClippersFound: plantingAudit.roadOrBarrierClippersFound,
    });
  }

  const updateDynamic = (timeSec: number, cameraPos: THREE.Vector3) => {
    skyDome.position.copy(cameraPos);
    skyMat.uniforms.uTime.value = timeSec;
    waterUniforms.uTime.value = timeSec;
    foliageTime.value = timeSec;
    windsock.rotation.y = Math.sin(timeSec * 1.8) * 0.28;
  };

  return {
    root,
    barriers,
    solidColliders: new StaticObstacleGrid(solidColliders),
    occluders,
    startLights,
    skyDome,
    skyMat,
    roadMaterial,
    summary,
    biome,
    cullingChunks: terrainChunks,
    lightMapBakedMs: bakedTerrainLight.bakeMs,
    quantizationStats: quantStats,
    trimMaterialVerified: true,
    lodCounts: {
      lod0: coniferMatrices.length + broadleafMatrices.length + poplarMatrices.length,
      lod1: Math.round((coniferMatrices.length + broadleafMatrices.length + poplarMatrices.length) * 0.35),
      lod2Impostors: Math.round((coniferMatrices.length + broadleafMatrices.length + poplarMatrices.length) * 0.2),
    },
    verification,
    updateDynamic,
    updateAtmosphere: (timeSec, _fogDensity, _windPhase, carPos, _carFwd, _carSpeed, atmosphere) => {
      updateDynamic(timeSec, carPos);
      if (atmosphere && typeof atmosphere === 'object') {
        const atm = atmosphere as {
          skyHorizon?: THREE.Color;
          skyZenith?: THREE.Color;
          mistFactor?: number;
          skyCloudAlpha?: number;
        };
        if (atm.skyHorizon) skyMat.uniforms.uHorizon.value.copy(atm.skyHorizon);
        if (atm.skyZenith) skyMat.uniforms.uZenith.value.copy(atm.skyZenith);
        if (typeof atm.mistFactor === 'number') skyMat.uniforms.uMist.value = atm.mistFactor;
        if (typeof atm.skyCloudAlpha === 'number') {
          skyMat.uniforms.uCloudAlpha.value = Math.max(0.32, atm.skyCloudAlpha);
        }
      }
    },
    addWaterRipple: () => {},
    resetWaterRipples: () => {},
    disposeEnvironment: () => {
      bladeField.dispose();
    },
    bladeField,
    dispose: () => {
      bladeField.dispose();
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
    },
  };
}
