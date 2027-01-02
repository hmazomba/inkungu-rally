import * as THREE from 'three';
import { sampleGrassBiome } from './PerlinNoise';
import type { GraphicsTierConfig, GraphicsQualityMode } from './types';

export const LOD0_RADIUS_M = 26.0;
export const LOD0_SPAN_M = LOD0_RADIUS_M * 2.0; // 52m wrapped square (0–26m ring)
export const LOD1_RADIUS_M = 68.0;
export const LOD1_SPAN_M = LOD1_RADIUS_M * 2.0; // 136m wrapped square (26–68m ring)

// Backwards-compatible constants
export const BLADE_FIELD_SIZE_M = LOD0_SPAN_M;
export const BLADE_FIELD_HALF_M = LOD0_RADIUS_M;
export const GRASS_TIRE_TRAIL_LENGTH = 24;
export const GRASS_TIRE_TRAIL_STAMP_DIST_M = 0.25;
export const GRASS_TIRE_TRAIL_RECOVER_SEC = 5.0;

export interface GrassTireTrailSample {
  x: number;
  z: number;
  pressure: number;
  age: number;
}

export interface BladeSurfaceSample {
  groundY: number;
  /** Clearance past drivable road margin: <0 inside road, >0 on verge/hillside. */
  roadLatPast: number;
  /** 0 inside water/riverbed or bridge deck/rock scree, 1 on dry terrain. */
  waterClear: number;
  /** Slope normal X/Y/Z; steeper than threshold fades blades smoothly to 0. */
  slopeNormalX?: number;
  slopeNormalY?: number;
  slopeNormalZ?: number;
}

export interface InstancedBladeFieldOptions {
  tierConfig?: GraphicsTierConfig;
  seed?: number;
  initialCarPos?: THREE.Vector3;
  viewportW?: number;
  viewportH?: number;
  customTuftGeometry?: THREE.BufferGeometry;
  sampleSurface: (wx: number, wz: number, out: BladeSurfaceSample) => void;
}

export interface BladeFieldVerificationStats {
  graphicsQuality: GraphicsQualityMode;
  lod0Instances: number;
  lod1Instances: number;
  lod0TrianglesPerClump: number;
  lod1TrianglesPerClump: number;
  totalGrassTriangles: number;
  drawCallsGrass: number;
  waterSubmergedBlades: number;
  tireTrailUniformLength: number;
}

export interface InstancedBladeField {
  mesh: THREE.Group;
  lod0Mesh: THREE.InstancedMesh;
  lod1Mesh: THREE.InstancedMesh | null;
  clumpCount: number;
  trianglesPerClump: number;
  update: (carPos: THREE.Vector3, elapsedSeconds: number, viewportW?: number, viewportH?: number) => void;
  updateTireTrail: (wheelWorldPositions: ReadonlyArray<THREE.Vector3>, dt: number) => void;
  resetTireTrail: () => void;
  getVerificationStats: () => BladeFieldVerificationStats;
  dispose: () => void;
}

/** Deterministic integer-cell hash returning [0, 1). */
function cellHash(gx: number, gz: number, salt: number): number {
  let h = (Math.imul(gx | 0, 374761393) + Math.imul(gz | 0, 668265263) + Math.imul(salt | 0, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967296;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstepRange(lo: number, hi: number, x: number): number {
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

interface InternalBladeSpec {
  yaw: number;
  offsetR: number;
  width: number;
  height: number;
  lean: number;
  seed: number;
  segments: 1 | 2;
}

const LOD0_BLADES_HIGH: ReadonlyArray<InternalBladeSpec> = [
  { yaw: 0.32, offsetR: 0.015, width: 0.068, height: 0.45, lean: 0.11, seed: 0.13, segments: 2 },
  { yaw: 1.54, offsetR: 0.082, width: 0.062, height: 0.38, lean: 0.14, seed: 0.37, segments: 2 },
  { yaw: 2.81, offsetR: 0.086, width: 0.060, height: 0.35, lean: 0.13, seed: 0.59, segments: 2 },
  { yaw: 4.08, offsetR: 0.079, width: 0.064, height: 0.40, lean: 0.15, seed: 0.74, segments: 2 },
  { yaw: 5.34, offsetR: 0.074, width: 0.058, height: 0.33, lean: 0.12, seed: 0.91, segments: 2 },
];

// 14 tris total (4 × 3-tri 2-segment blades + 1 × 2-tri card blade): 6,500 * 14 = 91,000 <= 95k cap
const LOD0_BLADES_STANDARD: ReadonlyArray<InternalBladeSpec> = [
  { yaw: 0.32, offsetR: 0.015, width: 0.070, height: 0.45, lean: 0.11, seed: 0.13, segments: 2 },
  { yaw: 1.54, offsetR: 0.082, width: 0.064, height: 0.39, lean: 0.14, seed: 0.37, segments: 2 },
  { yaw: 2.81, offsetR: 0.086, width: 0.062, height: 0.36, lean: 0.13, seed: 0.59, segments: 2 },
  { yaw: 4.08, offsetR: 0.079, width: 0.066, height: 0.41, lean: 0.15, seed: 0.74, segments: 2 },
  { yaw: 5.34, offsetR: 0.074, width: 0.064, height: 0.35, lean: 0.12, seed: 0.91, segments: 1 },
];

// 4 tris total (2 crossed 1-segment tapered cards): 9,000 * 4 = 36,000 -> total HIGH_DETAIL = 216k <= 220k
const LOD1_BLADES: ReadonlyArray<InternalBladeSpec> = [
  { yaw: 0.45, offsetR: 0.0, width: 0.16, height: 0.44, lean: 0.11, seed: 0.25, segments: 1 },
  { yaw: 2.02, offsetR: 0.0, width: 0.16, height: 0.42, lean: 0.10, seed: 0.75, segments: 1 },
];

/**
 * Adapter that normalizes any external low-poly grass tuft BufferGeometry to min.y === 0.0
 * and populates aBladeParams, aBladeOrigin, aBladeDims, and root-to-tip olive vertex colors.
 */
function adaptCustomTuftGeometry(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const geo = source.clone();
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const minY = bb ? bb.min.y : 0;
  const maxY = bb ? bb.max.y : 0.45;
  const hSpan = Math.max(0.1, maxY - minY);
  if (Math.abs(minY) > 1e-5) {
    geo.translate(0, -minY, 0);
  }
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const count = pos.count;
  const params = new Float32Array(count * 3);
  const origins = new Float32Array(count * 3);
  const dims = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);

  const cRoot = new THREE.Color(0x4d6929);
  const cMid = new THREE.Color(0x688c31);
  const cTip = new THREE.Color(0x94ba42);
  const tmpC = new THREE.Color();

  for (let i = 0; i < count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i);
    const pz = pos.getZ(i);
    const v = clamp01(py / hSpan);
    const yaw = Math.atan2(px, pz);
    const u = i % 2 === 0 ? 0 : 1;
    params[i * 3] = v;
    params[i * 3 + 1] = u;
    params[i * 3 + 2] = ((i * 2654435761) >>> 0) / 4294967296;
    origins[i * 3] = px * 0.25;
    origins[i * 3 + 1] = pz * 0.25;
    origins[i * 3 + 2] = yaw;
    dims[i * 3] = hSpan;
    dims[i * 3 + 1] = 0.065;
    dims[i * 3 + 2] = 0.12;

    if (v < 0.5) tmpC.copy(cRoot).lerp(cMid, v * 2);
    else tmpC.copy(cMid).lerp(cTip, (v - 0.5) * 2);
    colors[i * 3] = tmpC.r;
    colors[i * 3 + 1] = tmpC.g;
    colors[i * 3 + 2] = tmpC.b;
  }
  geo.setAttribute('aBladeParams', new THREE.BufferAttribute(params, 3));
  geo.setAttribute('aBladeOrigin', new THREE.BufferAttribute(origins, 3));
  geo.setAttribute('aBladeDims', new THREE.BufferAttribute(dims, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a base-pivoted (`min.y === 0.0`) curved grass clump BufferGeometry with:
 * - tapered profile + optional V-crease displacement
 * - root-to-tip vertex color gradient (#4d6929 root -> #688c31 mid -> #94ba42 sunlit tip)
 * - `aBladeParams` (`v` height ratio, `u` width ratio, `randomSeed`)
 */
export function createBladeClumpGeometry(
  bladeCount = 5,
  segmentsPerBlade = 2,
  addVCrease = true,
  customSpecs?: ReadonlyArray<InternalBladeSpec>,
  externalGeometry?: THREE.BufferGeometry
): THREE.BufferGeometry {
  if (externalGeometry) {
    return adaptCustomTuftGeometry(externalGeometry);
  }

  const specs: InternalBladeSpec[] = customSpecs
    ? [...customSpecs]
    : Array.from({ length: bladeCount }, (_, i) => ({
        yaw: (i / Math.max(1, bladeCount)) * Math.PI * 2 + 0.32,
        offsetR: i === 0 ? 0.015 : 0.078,
        width: 0.062 - (i % 3) * 0.002,
        height: 0.34 + ((i * 37) % 10) * 0.012,
        lean: 0.12 + (i % 3) * 0.015,
        seed: ((i * 0.271) % 1),
        segments: segmentsPerBlade >= 2 ? 2 : 1,
      }));

  let totalVerts = 0;
  let totalTris = 0;
  for (let b = 0; b < specs.length; b++) {
    if (specs[b].segments === 2) {
      totalVerts += 5;
      totalTris += 3;
    } else {
      totalVerts += 4;
      totalTris += 2;
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const bladeParams = new Float32Array(totalVerts * 3);
  const bladeOrigin = new Float32Array(totalVerts * 3);
  const bladeDims = new Float32Array(totalVerts * 3);
  const indices = new Uint16Array(totalTris * 3);

  const cRoot = new THREE.Color(0x4d6929);
  const cMid = new THREE.Color(0x688c31);
  const cTip = new THREE.Color(0x94ba42);
  const tmpCol = new THREE.Color();

  const setVertex = (
    vi: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number,
    vRatio: number,
    uRatio: number,
    spec: InternalBladeSpec,
    ox: number,
    oz: number
  ) => {
    positions[vi * 3] = px;
    positions[vi * 3 + 1] = py;
    positions[vi * 3 + 2] = pz;
    normals[vi * 3] = nx;
    normals[vi * 3 + 1] = ny;
    normals[vi * 3 + 2] = nz;

    if (vRatio <= 0.5) {
      tmpCol.copy(cRoot).lerp(cMid, vRatio * 2.0);
    } else {
      tmpCol.copy(cMid).lerp(cTip, (vRatio - 0.5) * 2.0);
    }
    colors[vi * 3] = tmpCol.r;
    colors[vi * 3 + 1] = tmpCol.g;
    colors[vi * 3 + 2] = tmpCol.b;

    bladeParams[vi * 3] = vRatio;
    bladeParams[vi * 3 + 1] = uRatio;
    bladeParams[vi * 3 + 2] = spec.seed;

    bladeOrigin[vi * 3] = ox;
    bladeOrigin[vi * 3 + 1] = oz;
    bladeOrigin[vi * 3 + 2] = spec.yaw;

    bladeDims[vi * 3] = spec.height;
    bladeDims[vi * 3 + 1] = spec.width;
    bladeDims[vi * 3 + 2] = spec.lean;
  };

  let vCursor = 0;
  let iCursor = 0;

  for (let b = 0; b < specs.length; b++) {
    const spec = specs[b];
    const cosY = Math.cos(spec.yaw);
    const sinY = Math.sin(spec.yaw);
    const leanX = sinY;
    const leanZ = cosY;
    const sideX = cosY;
    const sideZ = -sinY;

    const ox = leanX * spec.offsetR;
    const oz = leanZ * spec.offsetR;
    const hw0 = spec.width * 0.5;

    const baseIdx = vCursor;

    // Root row (y === 0.0 strictly)
    const rnLen = Math.hypot(-leanX, 0.35, -leanZ) || 1;
    const rnx = -leanX / rnLen;
    const rny = 0.35 / rnLen;
    const rnz = -leanZ / rnLen;

    setVertex(vCursor++, ox - sideX * hw0, 0, oz - sideZ * hw0, rnx, rny, rnz, 0.0, 0.0, spec, ox, oz);
    setVertex(vCursor++, ox + sideX * hw0, 0, oz + sideZ * hw0, rnx, rny, rnz, 0.0, 1.0, spec, ox, oz);

    if (spec.segments === 2) {
      const hMid = spec.height * 0.52;
      const leanMid = spec.lean * 0.34;
      const tMidL = 0.5 - 0.5 * (1 - Math.max(0.52 - 0.25, 0) / 0.75);
      const tMidR = 1.0 - tMidL;
      const creaseMid = addVCrease ? spec.width * (0.5 - 0.5 * (1 - 0.52)) * 0.45 : 0;
      const mnLen = Math.hypot(-leanX, 0.6, -leanZ) || 1;
      const mnx = -leanX / mnLen;
      const mny = 0.6 / mnLen;
      const mnz = -leanZ / mnLen;

      setVertex(
        vCursor++,
        ox + leanX * leanMid + sideX * ((tMidL - 0.5) * spec.width) + mnx * creaseMid,
        hMid + mny * creaseMid,
        oz + leanZ * leanMid + sideZ * ((tMidL - 0.5) * spec.width) + mnz * creaseMid,
        mnx,
        mny,
        mnz,
        0.52,
        0.0,
        spec,
        ox,
        oz
      );
      setVertex(
        vCursor++,
        ox + leanX * leanMid + sideX * ((tMidR - 0.5) * spec.width) + mnx * creaseMid,
        hMid + mny * creaseMid,
        oz + leanZ * leanMid + sideZ * ((tMidR - 0.5) * spec.width) + mnz * creaseMid,
        mnx,
        mny,
        mnz,
        0.52,
        1.0,
        spec,
        ox,
        oz
      );

      const creaseTip = addVCrease ? spec.width * 0.5 * 0.45 : 0;
      setVertex(
        vCursor++,
        ox + leanX * spec.lean + mnx * creaseTip,
        spec.height + mny * creaseTip,
        oz + leanZ * spec.lean + mnz * creaseTip,
        0,
        1,
        0,
        1.0,
        0.5,
        spec,
        ox,
        oz
      );

      indices[iCursor++] = baseIdx;
      indices[iCursor++] = baseIdx + 1;
      indices[iCursor++] = baseIdx + 2;

      indices[iCursor++] = baseIdx + 1;
      indices[iCursor++] = baseIdx + 3;
      indices[iCursor++] = baseIdx + 2;

      indices[iCursor++] = baseIdx + 2;
      indices[iCursor++] = baseIdx + 3;
      indices[iCursor++] = baseIdx + 4;
    } else {
      // 1-segment tapered quad blade (2 triangles, u=0 & u=1 at tip for clean screen-space AA)
      const tipHalfW = spec.width * 0.14;
      setVertex(
        vCursor++,
        ox + leanX * spec.lean - sideX * tipHalfW,
        spec.height,
        oz + leanZ * spec.lean - sideZ * tipHalfW,
        0,
        1,
        0,
        1.0,
        0.0,
        spec,
        ox,
        oz
      );
      setVertex(
        vCursor++,
        ox + leanX * spec.lean + sideX * tipHalfW,
        spec.height,
        oz + leanZ * spec.lean + sideZ * tipHalfW,
        0,
        1,
        0,
        1.0,
        1.0,
        spec,
        ox,
        oz
      );

      indices[iCursor++] = baseIdx;
      indices[iCursor++] = baseIdx + 1;
      indices[iCursor++] = baseIdx + 2;

      indices[iCursor++] = baseIdx + 1;
      indices[iCursor++] = baseIdx + 3;
      indices[iCursor++] = baseIdx + 2;
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aBladeParams', new THREE.BufferAttribute(bladeParams, 3));
  geo.setAttribute('aBladeOrigin', new THREE.BufferAttribute(bladeOrigin, 3));
  geo.setAttribute('aBladeDims', new THREE.BufferAttribute(bladeDims, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

export function createGrassClumpGeometry(): THREE.BufferGeometry {
  return createBladeClumpGeometry(5, 2, true, LOD0_BLADES_HIGH);
}

export function resolveInstancedBladeRings(tierConfig?: GraphicsTierConfig): {
  qualityMode: GraphicsQualityMode;
  lod0ColsX: number;
  lod0ColsZ: number;
  lod0Count: number;
  lod0TrisPerClump: number;
  lod1ColsX: number;
  lod1ColsZ: number;
  lod1Count: number;
  lod1TrisPerClump: number;
} {
  const isHighDetail =
    !tierConfig || (tierConfig.tier === 'HIGH' && tierConfig.qualityMode === 'HIGH_DETAIL');
  if (isHighDetail) {
    return {
      qualityMode: 'HIGH_DETAIL',
      lod0ColsX: 120,
      lod0ColsZ: 100,
      lod0Count: 12000,
      lod0TrisPerClump: 15,
      lod1ColsX: 100,
      lod1ColsZ: 90,
      lod1Count: 9000,
      lod1TrisPerClump: 4,
    };
  }
  return {
    qualityMode: 'STANDARD',
    lod0ColsX: 100,
    lod0ColsZ: 65,
    lod0Count: 6500,
    lod0TrisPerClump: 14,
    lod1ColsX: 0,
    lod1ColsZ: 0,
    lod1Count: 0,
    lod1TrisPerClump: 0,
  };
}

// Backwards-compatible resolver alias
export function resolveInstancedBladeGrid(tierConfig?: GraphicsTierConfig): {
  colsX: number;
  colsZ: number;
  count: number;
} {
  const r = resolveInstancedBladeRings(tierConfig);
  return { colsX: r.lod0ColsX, colsZ: r.lod0ColsZ, count: r.lod0Count };
}

export interface GrassMaterialUniforms {
  uTime: { value: number };
  uCarPos: { value: THREE.Vector3 };
  uResolution: { value: THREE.Vector2 };
  uTireTrail: { value: THREE.Vector4[] };
  uHasTireTrail: { value: number };
}

/**
 * Creates a strictly non-PBR `THREE.MeshLambertMaterial` (`zero normalMap/roughnessMap/aoMap/alphaTest`)
 * patched with global-scope Jahrmann & Wimmer (2017) GLSL wind + Gravesen arc-length Bézier bend +
 * persistent 4-wheel tire flattening + screen-space AA width correction + upward-blended front/back normals.
 */
export function createGrassMaterial(
  qualityTier: GraphicsQualityMode,
  isLod1: boolean,
  sharedUniforms: GrassMaterialUniforms,
  hasLod1Ring: boolean
): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    fog: true,
    transparent: false,
  });

  const minDist = isLod1 ? 18.5 : 0.0;
  const fadeInEnd = isLod1 ? 25.0 : 0.0;
  const thinStart = isLod1 ? 34.0 : 14.0;
  const maxDist = isLod1 ? LOD1_RADIUS_M : LOD0_RADIUS_M;
  const fadeOutStart = isLod1 ? 56.0 : hasLod1Ring ? 21.0 : 19.5;
  const enableVCrease = !isLod1;
  const rimBoost = qualityTier === 'HIGH_DETAIL' ? 0.14 : 0.10;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = sharedUniforms.uTime;
    shader.uniforms.uCarPos = sharedUniforms.uCarPos;
    shader.uniforms.uResolution = sharedUniforms.uResolution;
    shader.uniforms.uTireTrail = sharedUniforms.uTireTrail;
    shader.uniforms.uHasTireTrail = sharedUniforms.uHasTireTrail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec3 uCarPos;
uniform vec2 uResolution;
uniform vec4 uTireTrail[${GRASS_TIRE_TRAIL_LENGTH}];
uniform float uHasTireTrail;

attribute vec3 aBladeParams;
attribute vec3 aBladeOrigin;
attribute vec3 aBladeDims;

varying vec3 vUpViewNormal;
varying float vWaveCrest;
varying float vTireShade;
varying float vBladeV;

float bfHash21(vec2 p) {
  p = fract(p * vec2(127.1, 311.7));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float bfNoise2D(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = bfHash21(i);
  float b = bfHash21(i + vec2(1.0, 0.0));
  float c = bfHash21(i + vec2(0.0, 1.0));
  float d = bfHash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

void computeTireFlatten(vec2 worldXZ, out float flattenOut, out float etaOut, out vec2 pushOut) {
  flattenOut = 0.0;
  etaOut = 0.0;
  pushOut = vec2(0.0);
  if (uHasTireTrail <= 0.5) return;
  for (int ti = 0; ti < ${GRASS_TIRE_TRAIL_LENGTH}; ti++) {
    vec4 stamp = uTireTrail[ti];
    float activeStamp = step(0.005, stamp.z) * step(stamp.w, ${GRASS_TIRE_TRAIL_RECOVER_SEC.toFixed(1)});
    vec2 diff = worldXZ - stamp.xy;
    float d = length(diff);
    float inRad = step(d, 0.68) * activeStamp;
    float spring = 1.0 - smoothstep(0.0, ${GRASS_TIRE_TRAIL_RECOVER_SEC.toFixed(1)}, stamp.w);
    float radial = 1.0 - smoothstep(0.0, 0.68, d);
    float eta = clamp(stamp.z * spring * radial * inRad, 0.0, 1.0);
    etaOut = max(etaOut, eta);
    flattenOut = max(flattenOut, eta);
    vec2 pushDir = d > 0.001 ? diff / d : vec2(1.0, 0.0);
    pushOut += pushDir * eta;
  }
  pushOut = clamp(pushOut, vec2(-1.15), vec2(1.15));
}

vec2 computeWind(vec2 worldXZ, vec2 bladeWidthDir, float recoverSuppress, float timeSec, out float crestOut) {
  vec2 windDir = vec2(0.76, 0.65);
  float slowPhase = dot(worldXZ, windDir) * 0.14 + timeSec * 1.65 + bfNoise2D(worldXZ * 0.055) * 2.2;
  float wSlow = sin(slowPhase) * 0.5 + 0.5;
  float wFast = sin(worldXZ.x * 0.9 + worldXZ.y * 0.7 + timeSec * 4.2);
  float alignFactor = 1.0 - abs(dot(windDir, bladeWidthDir)) * 0.6;
  float mag = (0.04 + wSlow * 0.24 + wFast * 0.055) * alignFactor * recoverSuppress;
  vec2 crossDir = vec2(-windDir.y, windDir.x);
  crestOut = wSlow;
  return windDir * mag + crossDir * (wFast * 0.025 * alignFactor * recoverSuppress);
}

void computeBladeBend(
  vec3 p0,
  vec3 upDir,
  vec3 sideDir,
  vec3 frontDir,
  float bladeH,
  float bladeW,
  float bladeLean,
  float heightScale,
  float vRatio,
  float uRatio,
  float dCar,
  vec2 windXZ,
  float flatten,
  vec2 tirePush,
  out vec3 worldVertOut,
  out vec3 bladeNormOut
) {
  vec3 p2 = p0
    + upDir * (bladeH * mix(1.0, 0.18, flatten))
    + frontDir * (bladeLean * heightScale)
    + vec3(windXZ.x + tirePush.x * 0.42, 0.0, windXZ.y + tirePush.y * 0.42) * heightScale;

  // Enforce tip stays above local tangent plane (Eq. 9)
  p2 -= upDir * min(dot(upDir, p2 - p0), 0.0);

  // Mid hinge p1 + Gravesen quadratic Bezier arc-length preservation (Eq. 10-13)
  vec3 delta02 = p2 - p0;
  float lProj = length(delta02 - upDir * dot(delta02, upDir));
  float hSafe = max(bladeH, 0.002);
  float v1Frac = max(1.0 - lProj / hSafe, 0.05 * max(lProj / hSafe, 1.0));
  vec3 p1 = p0 + upDir * (hSafe * v1Frac);

  float L0 = length(p2 - p0);
  float L1 = length(p1 - p0) + length(p2 - p1);
  float L = (2.0 * L0 + L1) / 3.0;
  float rLen = hSafe / max(L, 0.002);
  float lenFix = mix(rLen, min(rLen, 1.0), flatten);
  vec3 p1Corr = p0 + lenFix * (p1 - p0);
  vec3 p2Corr = p1Corr + lenFix * (p2 - p1);

  vec3 aPt = mix(p0, p1Corr, vRatio);
  vec3 bPt = mix(p1Corr, p2Corr, vRatio);
  vec3 cPt = mix(aPt, bPt, vRatio);
  vec3 curveTan = normalize(bPt - aPt + upDir * 0.0001);
  bladeNormOut = normalize(cross(curveTan, sideDir));

  // Tapered triangle-tip width interpolation (tau = 0.25) + Screen-Space AA (d > 14m)
  float tShape = 0.5 + (uRatio - 0.5) * (1.0 - max(vRatio - 0.25, 0.0) / 0.75);
  if (dCar > 14.0) {
    vec4 clipL = projectionMatrix * viewMatrix * vec4(cPt - sideDir * (bladeW * 0.5), 1.0);
    vec4 clipR = projectionMatrix * viewMatrix * vec4(cPt + sideDir * (bladeW * 0.5), 1.0);
    vec2 ndcL = clipL.xy / max(abs(clipL.w), 0.0001);
    vec2 ndcR = clipR.xy / max(abs(clipR.w), 0.0001);
    float wp = length((ndcR - ndcL) * 0.5 * uResolution);
    float phi = (1.0 - min(max((wp - 1.0) / 2.0, 0.0), 1.0)) * smoothstep(14.0, 18.0, dCar);
    tShape = tShape * (1.0 - phi) + uRatio * phi * phi;
  }

  vec3 c0 = cPt - sideDir * (bladeW * 0.5);
  vec3 c1 = cPt + sideDir * (bladeW * 0.5);
  worldVertOut = mix(c0, c1, tShape);
  ${
    enableVCrease
      ? `worldVertOut += bladeNormOut * (bladeW * (0.5 - abs(uRatio - 0.5) * (1.0 - vRatio)) * 0.45);`
      : ''
  }
}`
      )
      .replace(
        '#include <defaultnormal_vertex>',
        `vec3 bfWorldVert = vec3(0.0);
vec3 bfUpWorld = vec3(0.0, 1.0, 0.0);
vec3 bfGeoNormWorld = vec3(0.0, 1.0, 0.0);
vec3 bfOriginWorld = vec3(0.0);
float bfActiveVert = 0.0;

#ifdef USE_INSTANCING
  vec3 instCol0 = instanceMatrix[0].xyz;
  vec3 instCol1 = instanceMatrix[1].xyz;
  float bfSXZ = length(instCol0);
  float bfSY = length(instCol1);
  bfOriginWorld = instanceMatrix[3].xyz;
  float bfDistCar = length(bfOriginWorld.xz - uCarPos.xz);

  float bfRimOut = 1.0 - smoothstep(${fadeOutStart.toFixed(1)}, ${maxDist.toFixed(1)}, bfDistCar);
  float bfRimIn = ${isLod1 ? `smoothstep(${minDist.toFixed(1)}, ${fadeInEnd.toFixed(1)}, bfDistCar)` : '1.0'};
  float bfCarSquash = ${isLod1 ? '1.0' : 'mix(0.14, 1.0, smoothstep(1.0, 2.35, bfDistCar))'};

  // Index-modulo distance thinning (sorted toroidal spatial slots, smooth fade before collapse)
  float bfThinFrac = clamp((bfDistCar - ${thinStart.toFixed(1)}) / ${Math.max(1, maxDist - thinStart).toFixed(1)}, 0.0, 1.0);
  float bfSlotRank = mod(float(gl_InstanceID) * 5.0 + floor(float(gl_InstanceID) / 16.0) * 3.0, 16.0) / 16.0;
  float bfThinKeep = smoothstep(bfThinFrac * 0.90 - 0.08, bfThinFrac * 0.90 + 0.04, bfSlotRank);
  float bfHeightScale = bfRimOut * bfRimIn * bfCarSquash * mix(1.0, bfThinKeep, smoothstep(${thinStart.toFixed(1)}, ${(thinStart + 4.0).toFixed(1)}, bfDistCar));

  if (bfSY > 0.001 && bfSXZ > 0.001 && bfHeightScale > 0.005) {
    bfActiveVert = 1.0;
    bfUpWorld = instCol1 / bfSY;
    vec3 bfP0 = (instanceMatrix * vec4(aBladeOrigin.x, 0.0, aBladeOrigin.y, 1.0)).xyz;
    float cBl = cos(aBladeOrigin.z);
    float sBl = sin(aBladeOrigin.z);
    mat3 bfInstRot = mat3(instCol0 / bfSXZ, bfUpWorld, instanceMatrix[2].xyz / bfSXZ);
    vec3 bfSideDir = normalize(bfInstRot * vec3(cBl, 0.0, -sBl));
    vec3 bfFrontDir = normalize(bfInstRot * vec3(sBl, 0.0, cBl));

    float bfFlatten = 0.0;
    float bfEta = 0.0;
    vec2 bfTirePush = vec2(0.0);
    ${
      isLod1
        ? ''
        : 'computeTireFlatten(bfOriginWorld.xz, bfFlatten, bfEta, bfTirePush);'
    }

    float bfWaveCrest = 0.0;
    float bfSuppress = max(1.0 - bfEta, 0.1);
    vec2 bfWindXZ = computeWind(bfOriginWorld.xz, bfSideDir.xz, bfSuppress, uTime, bfWaveCrest);

    computeBladeBend(
      bfP0,
      bfUpWorld,
      bfSideDir,
      bfFrontDir,
      aBladeDims.x * bfSY * bfHeightScale,
      aBladeDims.y * bfSXZ,
      aBladeDims.z * bfSXZ,
      bfHeightScale,
      aBladeParams.x,
      aBladeParams.y,
      bfDistCar,
      bfWindXZ,
      bfFlatten,
      bfTirePush,
      bfWorldVert,
      bfGeoNormWorld
    );

    bfGeoNormWorld = normalize(bfGeoNormWorld + bfSideDir * ((aBladeParams.y - 0.5) * 0.52));
    vWaveCrest = bfWaveCrest;
    vTireShade = mix(1.0, 0.78, bfFlatten);
  } else {
    bfWorldVert = bfOriginWorld;
    vWaveCrest = 0.0;
    vTireShade = 1.0;
  }
#else
  bfWorldVert = transformed;
  vWaveCrest = 0.0;
  vTireShade = 1.0;
#endif

vBladeV = aBladeParams.x;
vec3 transformedNormal = mat3(viewMatrix) * bfGeoNormWorld;
transformedNormal = length(transformedNormal) > 0.0001 ? normalize(transformedNormal) : vec3(0.0, 1.0, 0.0);
vec3 bfUpView = mat3(viewMatrix) * bfUpWorld;
vUpViewNormal = length(bfUpView) > 0.0001 ? normalize(bfUpView) : vec3(0.0, 1.0, 0.0);`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = bfActiveVert > 0.5 ? (viewMatrix * vec4(bfWorldVert, 1.0)) : vec4(0.0, 0.0, 10.0, 1.0);
gl_Position = bfActiveVert > 0.5 ? (projectionMatrix * mvPosition) : vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined ( USE_SHADOWMAP ) || defined ( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
  vec4 worldPosition = vec4(bfWorldVert, 1.0);
#endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vUpViewNormal;
varying float vWaveCrest;
varying float vTireShade;
varying float vBladeV;`
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
vec3 bfUpN = length(vUpViewNormal) > 0.0001 ? normalize(vUpViewNormal) : vec3(0.0, 1.0, 0.0);
normal = normalize(mix(normal, bfUpN, 0.78));
nonPerturbedNormal = normal;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float bfRootAo = mix(0.68, 1.0, vBladeV);
float bfCrest = 1.0 + vWaveCrest * ${rimBoost.toFixed(2)} * vBladeV;
diffuseColor.rgb = max(diffuseColor.rgb * bfRootAo * bfCrest * vTireShade, vec3(0.0));`
      );
  };

  material.customProgramCacheKey = () =>
    `instanced-blade-field-v2-${qualityTier}-${isLod1 ? 'lod1' : 'lod0'}-${hasLod1Ring ? 'dual' : 'single'}`;

  return material;
}

interface RingRunner {
  mesh: THREE.InstancedMesh;
  count: number;
  trisPerClump: number;
  update: (carPos: THREE.Vector3) => void;
  getWaterSubmergedCount: () => number;
}

function createRingRunner(
  name: string,
  geometry: THREE.BufferGeometry,
  material: THREE.MeshLambertMaterial,
  colsX: number,
  colsZ: number,
  spanM: number,
  trisPerClump: number,
  seed: number,
  isLod1: boolean,
  sampleSurface: InstancedBladeFieldOptions['sampleSurface']
): RingRunner {
  const count = colsX * colsZ;
  const stepX = spanM / colsX;
  const stepZ = spanM / colsZ;

  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.name = name;
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  // Color multipliers close to white so root->tip vertex colors (#4d6929 -> #688c31 -> #94ba42) shine cleanly
  const cMeadowMul = new THREE.Color(1.0, 1.0, 1.0);
  const cSunlitMul = new THREE.Color(1.10, 1.08, 0.96);
  const cDryStrawMul = new THREE.Color(1.12, 0.96, 0.72);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < count; i++) {
    mesh.setColorAt(i, cMeadowMul);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  const cachedGX = new Int32Array(count);
  const cachedGZ = new Int32Array(count);
  cachedGX.fill(-2147483648);
  cachedGZ.fill(-2147483648);
  const submergedFlags = new Uint8Array(count);
  let submergedTotal = 0;

  const surfOut: BladeSurfaceSample = {
    groundY: 0,
    roadLatPast: 10,
    waterClear: 1,
    slopeNormalX: 0,
    slopeNormalY: 1,
    slopeNormalZ: 0,
  };

  const matArr = mesh.instanceMatrix.array as Float32Array;
  let lastCenterCellX = -2147483648;
  let lastCenterCellZ = -2147483648;

  const collapseSlot = (slot: number, wx: number, wz: number, wy: number) => {
    const mOff = slot * 16;
    matArr[mOff] = 0;
    matArr[mOff + 1] = 0;
    matArr[mOff + 2] = 0;
    matArr[mOff + 3] = 0;
    matArr[mOff + 4] = 0;
    matArr[mOff + 5] = 0;
    matArr[mOff + 6] = 0;
    matArr[mOff + 7] = 0;
    matArr[mOff + 8] = 0;
    matArr[mOff + 9] = 0;
    matArr[mOff + 10] = 0;
    matArr[mOff + 11] = 0;
    matArr[mOff + 12] = wx;
    matArr[mOff + 13] = wy;
    matArr[mOff + 14] = wz;
    matArr[mOff + 15] = 1;
    if (submergedFlags[slot] === 1) {
      submergedFlags[slot] = 0;
      submergedTotal--;
    }
  };

  const update = (carPos: THREE.Vector3) => {
    const centerCellX = Math.round(carPos.x / stepX);
    const centerCellZ = Math.round(carPos.z / stepZ);
    if (centerCellX === lastCenterCellX && centerCellZ === lastCenterCellZ) {
      return;
    }
    lastCenterCellX = centerCellX;
    lastCenterCellZ = centerCellZ;

    const minGX = centerCellX - (colsX >> 1);
    const minGZ = centerCellZ - (colsZ >> 1);
    let anyMatrixDirty = false;
    let anyColorDirty = false;

    for (let dz = 0; dz < colsZ; dz++) {
      const gz = minGZ + dz;
      const sz = ((gz % colsZ) + colsZ) % colsZ;
      for (let dx = 0; dx < colsX; dx++) {
        const gx = minGX + dx;
        const sx = ((gx % colsX) + colsX) % colsX;
        const slot = sz * colsX + sx;

        if (cachedGX[slot] === gx && cachedGZ[slot] === gz) {
          continue;
        }
        cachedGX[slot] = gx;
        cachedGZ[slot] = gz;
        anyMatrixDirty = true;

        // Hybrid Poisson-disk tuft center attraction (65%) + jittered meadow fill (35%)
        const ptx = Math.floor(gx / 3);
        const ptz = Math.floor(gz / 3);
        const tuftCx = (ptx + 0.25 + cellHash(ptx, ptz, seed + 101) * 0.5) * 3.0;
        const tuftCz = (ptz + 0.25 + cellHash(ptx, ptz, seed + 103) * 0.5) * 3.0;
        const isTuft = cellHash(gx, gz, seed + 7) < 0.65;
        const jx = (cellHash(gx, gz, seed) - 0.5) * stepX * 0.94;
        const jz = (cellHash(gx, gz, seed + 17) - 0.5) * stepZ * 0.94;
        const rawX = gx * stepX + jx;
        const rawZ = gz * stepZ + jz;
        const wx = isTuft ? rawX * 0.55 + (tuftCx * stepX + jx * 0.45) * 0.45 : rawX;
        const wz = isTuft ? rawZ * 0.55 + (tuftCz * stepZ + jz * 0.45) * 0.45 : rawZ;

        const biome = sampleGrassBiome(wx, wz);
        if (biome < 0.20) {
          collapseSlot(slot, wx, wz, -999.0);
          continue;
        }

        surfOut.slopeNormalX = 0;
        surfOut.slopeNormalY = 1;
        surfOut.slopeNormalZ = 0;
        sampleSurface(wx, wz, surfOut);

        // Domain-warped road verge overlap (+0.02m..1.15m); hard-collapse inside active road core (< -0.08m) or water
        const edgeJitter = (cellHash(gx, gz, seed + 53) - 0.5) * 0.58;
        const roadClear =
          surfOut.roadLatPast < -0.08
            ? 0
            : smoothstepRange(-0.08, 1.12, surfOut.roadLatPast + edgeJitter);
        const slopeNY = surfOut.slopeNormalY ?? 1.0;
        const slopeClear = slopeNY < 0.62 ? 0 : smoothstepRange(0.62, 0.80, slopeNY);
        const waterMask = surfOut.waterClear > 0 ? surfOut.waterClear : 0;

        const biomeDensity = smoothstepRange(0.18, 0.65, biome);
        const densityH = biomeDensity * roadClear * waterMask * slopeClear;

        if (densityH < 0.04) {
          collapseSlot(slot, wx, wz, surfOut.groundY - 2.0);
          continue;
        }

        const rYaw = cellHash(gx, gz, seed + 31) * Math.PI * 2;
        const rScale = cellHash(gx, gz, seed + 47);
        const rTone = cellHash(gx, gz, seed + 71);
        const ringScaleBoost = isLod1 ? 1.25 : 1.0;
        const sXZ = (0.86 + rScale * 0.48) * (0.60 + 0.42 * densityH) * ringScaleBoost;
        const sY = (0.76 + rScale * 0.58) * (0.42 + 0.68 * densityH);

        // 35% terrain slope normal tilt + 65% world +Y
        const nx = Math.max(-0.7, Math.min(0.7, surfOut.slopeNormalX ?? 0));
        const ny = Math.max(0.4, Math.min(1.0, slopeNY));
        const nz = Math.max(-0.7, Math.min(0.7, surfOut.slopeNormalZ ?? 0));
        let ux = nx * 0.35;
        let uy = ny * 0.35 + 0.65;
        let uz = nz * 0.35;
        const uLen = Math.hypot(ux, uy, uz) || 1;
        ux /= uLen;
        uy /= uLen;
        uz /= uLen;

        const c = Math.cos(rYaw);
        const s = Math.sin(rYaw);
        let zx = s * uy;
        let zy = -s * ux - c * uz;
        let zz = c * uy;
        const zLen = Math.hypot(zx, zy, zz) || 1;
        zx /= zLen;
        zy /= zLen;
        zz /= zLen;
        const xx = uy * zz - uz * zy;
        const xy = uz * zx - ux * zz;
        const xz = ux * zy - uy * zx;

        const mOff = slot * 16;
        matArr[mOff] = xx * sXZ;
        matArr[mOff + 1] = xy * sXZ;
        matArr[mOff + 2] = xz * sXZ;
        matArr[mOff + 3] = 0;
        matArr[mOff + 4] = ux * sY;
        matArr[mOff + 5] = uy * sY;
        matArr[mOff + 6] = uz * sY;
        matArr[mOff + 7] = 0;
        matArr[mOff + 8] = zx * sXZ;
        matArr[mOff + 9] = zy * sXZ;
        matArr[mOff + 10] = zz * sXZ;
        matArr[mOff + 11] = 0;
        matArr[mOff + 12] = wx;
        matArr[mOff + 13] = surfOut.groundY - 0.04;
        matArr[mOff + 14] = wz;
        matArr[mOff + 15] = 1;

        if (submergedFlags[slot] === 1) {
          submergedFlags[slot] = 0;
          submergedTotal--;
        }

        tmpCol.copy(cMeadowMul).lerp(cSunlitMul, clamp01(rTone * 0.72 + biome * 0.28));
        if (biome < 0.55) {
          tmpCol.lerp(cDryStrawMul, (1 - smoothstepRange(0.20, 0.55, biome)) * 0.62);
        }
        tmpCol.multiplyScalar(0.92 + rScale * 0.16);
        mesh.setColorAt(slot, tmpCol);
        anyColorDirty = true;
      }
    }

    if (anyMatrixDirty) mesh.instanceMatrix.needsUpdate = true;
    if (anyColorDirty && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  };

  return {
    mesh,
    count,
    trisPerClump,
    update,
    getWaterSubmergedCount: () => submergedTotal,
  };
}

export function createInstancedBladeField(options: InstancedBladeFieldOptions): InstancedBladeField {
  const {
    tierConfig,
    seed = 351048,
    initialCarPos,
    viewportW = 1280,
    viewportH = 720,
    customTuftGeometry,
    sampleSurface,
  } = options;

  const rings = resolveInstancedBladeRings(tierConfig);
  const hasLod1Ring = rings.lod1Count > 0;

  const sharedUniforms: GrassMaterialUniforms = {
    uTime: { value: 0 },
    uCarPos: { value: new THREE.Vector3() },
    uResolution: { value: new THREE.Vector2(viewportW, viewportH) },
    uHasTireTrail: { value: 0 },
    uTireTrail: { value: [] },
  };

  const tireSamples: GrassTireTrailSample[] = [];
  for (let i = 0; i < GRASS_TIRE_TRAIL_LENGTH; i++) {
    sharedUniforms.uTireTrail.value.push(new THREE.Vector4(0, 0, 0, 99.0));
    tireSamples.push({ x: 0, z: 0, pressure: 0, age: 99.0 });
  }

  let trailCursor = 0;
  const lastWheelX = new Float64Array(8);
  const lastWheelZ = new Float64Array(8);
  const wheelInitialized = new Uint8Array(8);

  const lod0Specs = rings.qualityMode === 'HIGH_DETAIL' ? LOD0_BLADES_HIGH : LOD0_BLADES_STANDARD;
  const lod0Geo = createBladeClumpGeometry(lod0Specs.length, 2, true, lod0Specs, customTuftGeometry);
  const lod0Mat = createGrassMaterial(rings.qualityMode, false, sharedUniforms, hasLod1Ring);
  const lod0Runner = createRingRunner(
    'instanced-blade-field-lod0',
    lod0Geo,
    lod0Mat,
    rings.lod0ColsX,
    rings.lod0ColsZ,
    LOD0_SPAN_M,
    rings.lod0TrisPerClump,
    seed,
    false,
    sampleSurface
  );

  const group = new THREE.Group();
  group.name = 'instanced-blade-field';
  group.add(lod0Runner.mesh);

  let lod1Geo: THREE.BufferGeometry | null = null;
  let lod1Mat: THREE.MeshLambertMaterial | null = null;
  let lod1Runner: RingRunner | null = null;

  if (hasLod1Ring) {
    lod1Geo = createBladeClumpGeometry(LOD1_BLADES.length, 1, false, LOD1_BLADES);
    lod1Mat = createGrassMaterial(rings.qualityMode, true, sharedUniforms, true);
    lod1Runner = createRingRunner(
      'instanced-blade-field-lod1',
      lod1Geo,
      lod1Mat,
      rings.lod1ColsX,
      rings.lod1ColsZ,
      LOD1_SPAN_M,
      rings.lod1TrisPerClump,
      seed + 919,
      true,
      sampleSurface
    );
    group.add(lod1Runner.mesh);
  }

  const update = (
    carPos: THREE.Vector3,
    elapsedSeconds: number,
    curViewportW?: number,
    curViewportH?: number
  ) => {
    sharedUniforms.uTime.value = elapsedSeconds;
    sharedUniforms.uCarPos.value.copy(carPos);
    if (curViewportW && curViewportH) {
      sharedUniforms.uResolution.value.set(curViewportW, curViewportH);
    }
    lod0Runner.update(carPos);
    if (lod1Runner) lod1Runner.update(carPos);
  };

  const resetTireTrail = () => {
    trailCursor = 0;
    wheelInitialized.fill(0);
    sharedUniforms.uHasTireTrail.value = 0;
    const trailVecs = sharedUniforms.uTireTrail.value;
    for (let i = 0; i < tireSamples.length; i++) {
      tireSamples[i].x = 0;
      tireSamples[i].z = 0;
      tireSamples[i].pressure = 0;
      tireSamples[i].age = 99.0;
      trailVecs[i].set(0, 0, 0, 99.0);
    }
  };

  const updateTireTrail = (wheelWorldPositions: ReadonlyArray<THREE.Vector3>, dt: number) => {
    const safeDt = Math.max(0, Math.min(dt, 0.1));
    const len = tireSamples.length;
    if (len === 0) return;

    const decayRate = 1.0 / GRASS_TIRE_TRAIL_RECOVER_SEC;
    for (let i = 0; i < len; i++) {
      const s = tireSamples[i];
      if (s.pressure > 0 && s.age < GRASS_TIRE_TRAIL_RECOVER_SEC + 0.5) {
        s.age += safeDt;
        s.pressure = Math.max(s.pressure - decayRate * safeDt, 0.0);
        if (s.age >= GRASS_TIRE_TRAIL_RECOVER_SEC) {
          s.pressure = 0;
        }
      }
    }

    const wheelCount = Math.min(wheelWorldPositions.length, 8);
    const stampDistSq = GRASS_TIRE_TRAIL_STAMP_DIST_M * GRASS_TIRE_TRAIL_STAMP_DIST_M;
    for (let w = 0; w < wheelCount; w++) {
      const wp = wheelWorldPositions[w];
      if (!wheelInitialized[w]) {
        lastWheelX[w] = wp.x;
        lastWheelZ[w] = wp.z;
        wheelInitialized[w] = 1;
        continue;
      }
      const dx = wp.x - lastWheelX[w];
      const dz = wp.z - lastWheelZ[w];
      if (dx * dx + dz * dz >= stampDistSq) {
        lastWheelX[w] = wp.x;
        lastWheelZ[w] = wp.z;
        const slot = tireSamples[trailCursor % len];
        slot.x = wp.x;
        slot.z = wp.z;
        slot.pressure = 1.0;
        slot.age = 0.0;
        trailCursor = (trailCursor + 1) % len;
      }
    }

    const trailVecs = sharedUniforms.uTireTrail.value;
    let hasActive = 0;
    for (let i = 0; i < len; i++) {
      const s = tireSamples[i];
      if (s.pressure > 0.005 && s.age < GRASS_TIRE_TRAIL_RECOVER_SEC) {
        hasActive = 1;
      }
      trailVecs[i].set(s.x, s.z, s.pressure, s.age);
    }
    sharedUniforms.uHasTireTrail.value = hasActive;
  };

  if (initialCarPos) {
    update(initialCarPos, 0);
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    group.remove(lod0Runner.mesh);
    lod0Geo.dispose();
    lod0Mat.dispose();
    lod0Runner.mesh.dispose();
    if (lod1Runner && lod1Geo && lod1Mat) {
      group.remove(lod1Runner.mesh);
      lod1Geo.dispose();
      lod1Mat.dispose();
      lod1Runner.mesh.dispose();
    }
  };

  const getVerificationStats = (): BladeFieldVerificationStats => {
    const lod0Tris = rings.lod0Count * rings.lod0TrisPerClump;
    const lod1Tris = rings.lod1Count * rings.lod1TrisPerClump;
    return {
      graphicsQuality: rings.qualityMode,
      lod0Instances: rings.lod0Count,
      lod1Instances: rings.lod1Count,
      lod0TrianglesPerClump: rings.lod0TrisPerClump,
      lod1TrianglesPerClump: rings.lod1TrisPerClump,
      totalGrassTriangles: lod0Tris + lod1Tris,
      drawCallsGrass: hasLod1Ring ? 2 : 1,
      waterSubmergedBlades:
        lod0Runner.getWaterSubmergedCount() + (lod1Runner ? lod1Runner.getWaterSubmergedCount() : 0),
      tireTrailUniformLength: GRASS_TIRE_TRAIL_LENGTH,
    };
  };

  return {
    mesh: group,
    lod0Mesh: lod0Runner.mesh,
    lod1Mesh: lod1Runner ? lod1Runner.mesh : null,
    clumpCount: rings.lod0Count + rings.lod1Count,
    trianglesPerClump: rings.lod0TrisPerClump,
    update,
    updateTireTrail,
    resetTireTrail,
    getVerificationStats,
    dispose,
  };
}
