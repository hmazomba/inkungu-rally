import * as THREE from 'three';
import { sampleGrassBiome } from './PerlinNoise';
import type { GraphicsTierConfig } from './types';

export const BLADE_FIELD_SIZE_M = 48.0;
export const BLADE_FIELD_HALF_M = BLADE_FIELD_SIZE_M * 0.5;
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
  /** Clearance past drivable road margin: 0 inside road, >0 on verge/hillside. */
  roadLatPast: number;
  /** 0 inside water/riverbed or bridge deck, 1 on dry terrain. */
  waterClear: number;
  /** Optional slope normal Y (0..1); slopes steeper than threshold fade blades down cleanly. */
  slopeNormalY?: number;
}

export interface InstancedBladeFieldOptions {
  tierConfig?: GraphicsTierConfig;
  seed?: number;
  initialCarPos?: THREE.Vector3;
  sampleSurface: (wx: number, wz: number, out: BladeSurfaceSample) => void;
}

export interface InstancedBladeField {
  mesh: THREE.InstancedMesh;
  clumpCount: number;
  trianglesPerClump: number;
  update: (carPos: THREE.Vector3, elapsedSeconds: number) => void;
  updateTireTrail: (wheelWorldPositions: ReadonlyArray<THREE.Vector3>, dt: number) => void;
  resetTireTrail: () => void;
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

/**
 * Builds one clump geometry containing 5 curved, 2-segment tapered grass blades
 * (25 vertices, 15 triangles total — 3 triangles per blade, zero discard/alphaTest).
 */
export function createGrassClumpGeometry(): THREE.BufferGeometry {
  const bladeSpecs: ReadonlyArray<{
    yaw: number;
    offsetR: number;
    width0: number;
    width1: number;
    height: number;
    lean: number;
  }> = [
    { yaw: 0.35, offsetR: 0.015, width0: 0.068, width1: 0.044, height: 0.44, lean: 0.095 },
    { yaw: 0.05, offsetR: 0.078, width0: 0.062, width1: 0.040, height: 0.37, lean: 0.135 },
    { yaw: 1.68, offsetR: 0.084, width0: 0.060, width1: 0.038, height: 0.34, lean: 0.125 },
    { yaw: 3.18, offsetR: 0.080, width0: 0.064, width1: 0.041, height: 0.39, lean: 0.145 },
    { yaw: 4.82, offsetR: 0.075, width0: 0.058, width1: 0.036, height: 0.32, lean: 0.118 },
  ];

  const bladeCount = bladeSpecs.length;
  const vertsPerBlade = 5;
  const trisPerBlade = 3;
  const vertCount = bladeCount * vertsPerBlade;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const bladeTip = new Float32Array(vertCount);
  const indices = new Uint16Array(bladeCount * trisPerBlade * 3);

  // Normalized vertical root-to-tip shading (multiplies cleanly with clump instanceColor)
  const rootR = 0.38;
  const rootG = 0.46;
  const rootB = 0.28;
  const midR = 0.80;
  const midG = 0.90;
  const midB = 0.68;
  const tipR = 1.00;
  const tipG = 1.00;
  const tipB = 0.84;

  const setVertex = (
    vi: number,
    px: number,
    py: number,
    pz: number,
    r: number,
    g: number,
    b: number,
    tipFactor: number
  ) => {
    positions[vi * 3] = px;
    positions[vi * 3 + 1] = py;
    positions[vi * 3 + 2] = pz;
    normals[vi * 3] = 0;
    normals[vi * 3 + 1] = 1;
    normals[vi * 3 + 2] = 0;
    colors[vi * 3] = r;
    colors[vi * 3 + 1] = g;
    colors[vi * 3 + 2] = b;
    bladeTip[vi] = tipFactor;
  };

  let vCursor = 0;
  let iCursor = 0;

  for (let b = 0; b < bladeCount; b++) {
    const spec = bladeSpecs[b];
    const cosY = Math.cos(spec.yaw);
    const sinY = Math.sin(spec.yaw);
    // Outward lean direction (local +Z rotated by yaw), width direction (local +X rotated by yaw)
    const leanX = sinY;
    const leanZ = cosY;
    const sideX = cosY;
    const sideZ = -sinY;

    const ox = leanX * spec.offsetR;
    const oz = leanZ * spec.offsetR;

    const hMid = spec.height * 0.54;
    const leanMid = spec.lean * 0.34;
    const hw0 = spec.width0 * 0.5;
    const hw1 = spec.width1 * 0.5;

    const baseIdx = vCursor;

    // v0, v1: root pair
    setVertex(
      vCursor++,
      ox - sideX * hw0,
      0,
      oz - sideZ * hw0,
      rootR,
      rootG,
      rootB,
      0.0
    );
    setVertex(
      vCursor++,
      ox + sideX * hw0,
      0,
      oz + sideZ * hw0,
      rootR,
      rootG,
      rootB,
      0.0
    );

    // v2, v3: mid pair curved slightly outward
    setVertex(
      vCursor++,
      ox + leanX * leanMid - sideX * hw1,
      hMid,
      oz + leanZ * leanMid - sideZ * hw1,
      midR,
      midG,
      midB,
      0.48
    );
    setVertex(
      vCursor++,
      ox + leanX * leanMid + sideX * hw1,
      hMid,
      oz + leanZ * leanMid + sideZ * hw1,
      midR,
      midG,
      midB,
      0.48
    );

    // v4: sharp curved tip
    setVertex(
      vCursor++,
      ox + leanX * spec.lean,
      spec.height,
      oz + leanZ * spec.lean,
      tipR,
      tipG,
      tipB,
      1.0
    );

    // 3 triangles per blade (lower quad + upper tip triangle)
    indices[iCursor++] = baseIdx;
    indices[iCursor++] = baseIdx + 1;
    indices[iCursor++] = baseIdx + 2;

    indices[iCursor++] = baseIdx + 1;
    indices[iCursor++] = baseIdx + 3;
    indices[iCursor++] = baseIdx + 2;

    indices[iCursor++] = baseIdx + 2;
    indices[iCursor++] = baseIdx + 3;
    indices[iCursor++] = baseIdx + 4;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('aBladeTip', new THREE.BufferAttribute(bladeTip, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

export function resolveInstancedBladeGrid(tierConfig?: GraphicsTierConfig): {
  colsX: number;
  colsZ: number;
  count: number;
} {
  const isHighDetail =
    !tierConfig || (tierConfig.tier === 'HIGH' && tierConfig.qualityMode === 'HIGH_DETAIL');
  return isHighDetail
    ? { colsX: 110, colsZ: 100, count: 11000 }
    : { colsX: 100, colsZ: 75, count: 7500 };
}

export function createInstancedBladeField(options: InstancedBladeFieldOptions): InstancedBladeField {
  const { tierConfig, seed = 351048, initialCarPos, sampleSurface } = options;
  const grid = resolveInstancedBladeGrid(tierConfig);
  const clumpCount = grid.count;
  const colsX = grid.colsX;
  const colsZ = grid.colsZ;
  const stepX = BLADE_FIELD_SIZE_M / colsX;
  const stepZ = BLADE_FIELD_SIZE_M / colsZ;

  const geometry = createGrassClumpGeometry();

  const uTime = { value: 0 };
  const uCarPos = { value: new THREE.Vector3() };
  const uHasTireTrail = { value: 0 };
  const uTireTrail: { value: THREE.Vector4[] } = { value: [] };
  const tireSamples: GrassTireTrailSample[] = [];
  for (let i = 0; i < GRASS_TIRE_TRAIL_LENGTH; i++) {
    uTireTrail.value.push(new THREE.Vector4(0, 0, 0, 99.0));
    tireSamples.push({ x: 0, z: 0, pressure: 0, age: 99.0 });
  }

  // Ring cursor and per-wheel last stamp coordinates (zero GC allocations)
  let trailCursor = 0;
  const lastWheelX = new Float64Array(8);
  const lastWheelZ = new Float64Array(8);
  const wheelInitialized = new Uint8Array(8);

  const material = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uTime;
    shader.uniforms.uCarPos = uCarPos;
    shader.uniforms.uTireTrail = uTireTrail;
    shader.uniforms.uHasTireTrail = uHasTireTrail;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec3 uCarPos;
uniform vec4 uTireTrail[${GRASS_TIRE_TRAIL_LENGTH}];
uniform float uHasTireTrail;

attribute float aBladeTip;

varying vec3 vUpViewNormal;
varying float vWaveCrest;
varying float vTireShade;
varying float vBladeTipOut;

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
}`
      )
      .replace(
        '#include <defaultnormal_vertex>',
        `vec3 transformedNormal = normalMatrix * vec3(0.0, 1.0, 0.0);
vUpViewNormal = length(transformedNormal) > 0.0001 ? normalize(transformedNormal) : vec3(0.0, 1.0, 0.0);`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 mvPosition = vec4(transformed, 1.0);
vec3 bfOriginWorld = vec3(0.0);
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  bfOriginWorld = vec3(instanceMatrix[3].xyz);
  mvPosition = instanceMatrix * mvPosition;
#endif

float bfDistCar = length(bfOriginWorld.xz - uCarPos.xz);
float bfRimFade = 1.0 - smoothstep(17.5, 23.6, bfDistCar);
float bfCarSquash = mix(0.16, 1.0, smoothstep(0.95, 2.35, bfDistCar));

float bfTireFlatten = 0.0;
vec2 bfTirePush = vec2(0.0);
if (uHasTireTrail > 0.5 && bfRimFade > 0.01) {
  for (int ti = 0; ti < ${GRASS_TIRE_TRAIL_LENGTH}; ti++) {
    vec4 stamp = uTireTrail[ti];
    float activeStamp = step(0.005, stamp.z) * step(stamp.w, ${GRASS_TIRE_TRAIL_RECOVER_SEC.toFixed(1)});
    vec2 diff = bfOriginWorld.xz - stamp.xy;
    float d = length(diff);
    float inRad = step(d, 0.62) * activeStamp;
    float spring = 1.0 - smoothstep(0.0, ${GRASS_TIRE_TRAIL_RECOVER_SEC.toFixed(1)}, stamp.w);
    float radial = 1.0 - smoothstep(0.0, 0.62, d);
    float f = clamp(radial * stamp.z * spring * inRad, 0.0, 1.0);
    bfTireFlatten = max(bfTireFlatten, f);
    vec2 pushDir = d > 0.001 ? diff / d : vec2(1.0, 0.0);
    bfTirePush += pushDir * f;
  }
  bfTirePush = clamp(bfTirePush, vec2(-1.1), vec2(1.1));
}

float bfHeightScale = bfRimFade * bfCarSquash * mix(1.0, 0.18, bfTireFlatten);
mvPosition.y = bfOriginWorld.y + (mvPosition.y - bfOriginWorld.y) * bfHeightScale;

// Diagonal travelling wind waves across hillsides + subtle flutter
float bfDiag = dot(bfOriginWorld.xz, vec2(0.76, 0.65));
float bfMainGust = sin(bfDiag * 0.24 - uTime * 2.15 + bfNoise2D(bfOriginWorld.xz * 0.065) * 3.1) * 0.5 + 0.5;
float bfCrossGust = bfNoise2D(bfOriginWorld.xz * 0.14 + vec2(-uTime * 0.42, uTime * 0.29));
float bfFlutter = sin(uTime * 3.6 + bfOriginWorld.x * 0.83 + bfOriginWorld.z * 0.67) * 0.11;
float bfBend = aBladeTip * aBladeTip;

vec2 bfWindXZ = (vec2(0.76, 0.65) * (0.03 + bfMainGust * 0.23 + bfCrossGust * 0.10 + bfFlutter)
  + vec2(-0.65, 0.76) * ((bfCrossGust - 0.5) * 0.09)) * (1.0 - bfTireFlatten * 0.72);
mvPosition.xz += (bfWindXZ + bfTirePush * 0.22) * bfBend * bfRimFade;
mvPosition.y -= bfBend * bfMainGust * 0.045 * bfHeightScale;

vWaveCrest = bfMainGust;
vBladeTipOut = aBladeTip;
vTireShade = mix(1.0, 0.78, bfTireFlatten);

mvPosition = modelViewMatrix * mvPosition;
gl_Position = projectionMatrix * mvPosition;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vUpViewNormal;
varying float vWaveCrest;
varying float vTireShade;
varying float vBladeTipOut;`
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
normal = length(vUpViewNormal) > 0.0001 ? normalize(vUpViewNormal) : vec3(0.0, 1.0, 0.0);
nonPerturbedNormal = normal;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float bfShimmer = mix(1.0, 0.90 + 0.26 * vWaveCrest, vBladeTipOut);
diffuseColor.rgb *= bfShimmer * vTireShade;`
      );
  };

  material.customProgramCacheKey = () => 'instanced-blade-field-v1';

  const mesh = new THREE.InstancedMesh(geometry, material, clumpCount);
  mesh.name = 'instanced-blade-field';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  // Color palette matching hillside terrain (Montane olive greens + sun-bleached dry tips near dirt patches)
  const cOliveDeep = new THREE.Color(0x527323);
  const cOliveSunlit = new THREE.Color(0x88a73a);
  const cDryFescue = new THREE.Color(0xa69844);
  const tmpCol = new THREE.Color();

  // Initialize instance color buffer cleanly up front
  for (let i = 0; i < clumpCount; i++) {
    mesh.setColorAt(i, cOliveDeep);
  }
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  // Pre-allocated toroidal coordinate cache (sentinel guarantees initial populate)
  const cachedGX = new Int32Array(clumpCount);
  const cachedGZ = new Int32Array(clumpCount);
  cachedGX.fill(-2147483648);
  cachedGZ.fill(-2147483648);

  const surfOut: BladeSurfaceSample = {
    groundY: 0,
    roadLatPast: 10,
    waterClear: 1,
    slopeNormalY: 1,
  };

  const matArr = mesh.instanceMatrix.array as Float32Array;
  let lastCenterCellX = -2147483648;
  let lastCenterCellZ = -2147483648;

  const update = (carPos: THREE.Vector3, elapsedSeconds: number) => {
    uTime.value = elapsedSeconds;
    uCarPos.value.copy(carPos);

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

    for (let dx = 0; dx < colsX; dx++) {
      const gx = minGX + dx;
      const sx = ((gx % colsX) + colsX) % colsX;
      for (let dz = 0; dz < colsZ; dz++) {
        const gz = minGZ + dz;
        const sz = ((gz % colsZ) + colsZ) % colsZ;
        const slot = sz * colsX + sx;

        if (cachedGX[slot] === gx && cachedGZ[slot] === gz) {
          continue;
        }
        cachedGX[slot] = gx;
        cachedGZ[slot] = gz;
        anyMatrixDirty = true;

        const jx = (cellHash(gx, gz, seed) - 0.5) * stepX * 0.92;
        const jz = (cellHash(gx, gz, seed + 17) - 0.5) * stepZ * 0.92;
        const wx = gx * stepX + jx;
        const wz = gz * stepZ + jz;

        const biome = sampleGrassBiome(wx, wz);
        const mOff = slot * 16;

        if (biome < 0.04) {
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
          matArr[mOff + 13] = -999.0;
          matArr[mOff + 14] = wz;
          matArr[mOff + 15] = 1;
          continue;
        }

        sampleSurface(wx, wz, surfOut);
        // Domain-warped road verge taper across 0.05m .. 1.15m so gravel edge breaks up naturally
        const edgeJitter = (cellHash(gx, gz, seed + 53) - 0.5) * 0.55;
        const roadClear = smoothstepRange(0.05, 1.15, surfOut.roadLatPast + edgeJitter);
        const slopeClear =
          surfOut.slopeNormalY !== undefined
            ? smoothstepRange(0.62, 0.82, surfOut.slopeNormalY)
            : 1.0;

        const densityH = biome * roadClear * surfOut.waterClear * slopeClear;

        if (densityH < 0.04) {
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
          matArr[mOff + 13] = surfOut.groundY - 2.0;
          matArr[mOff + 14] = wz;
          matArr[mOff + 15] = 1;
          continue;
        }

        const rYaw = cellHash(gx, gz, seed + 31) * Math.PI * 2;
        const rScale = cellHash(gx, gz, seed + 47);
        const rTone = cellHash(gx, gz, seed + 71);
        const sXZ = (0.88 + rScale * 0.48) * (0.55 + 0.45 * densityH);
        const sY = (0.76 + rScale * 0.62) * (0.35 + 0.72 * densityH);

        const c = Math.cos(rYaw);
        const s = Math.sin(rYaw);
        // Column-major Y-rotation + (sXZ, sY, sXZ) scale + translation
        matArr[mOff] = c * sXZ;
        matArr[mOff + 1] = 0;
        matArr[mOff + 2] = -s * sXZ;
        matArr[mOff + 3] = 0;
        matArr[mOff + 4] = 0;
        matArr[mOff + 5] = sY;
        matArr[mOff + 6] = 0;
        matArr[mOff + 7] = 0;
        matArr[mOff + 8] = s * sXZ;
        matArr[mOff + 9] = 0;
        matArr[mOff + 10] = c * sXZ;
        matArr[mOff + 11] = 0;
        matArr[mOff + 12] = wx;
        matArr[mOff + 13] = surfOut.groundY - 0.025;
        matArr[mOff + 14] = wz;
        matArr[mOff + 15] = 1;

        tmpCol.copy(cOliveDeep).lerp(cOliveSunlit, clamp01(rTone * 0.72 + biome * 0.28));
        if (biome < 0.58) {
          tmpCol.lerp(cDryFescue, (1 - smoothstepRange(0.12, 0.58, biome)) * 0.65);
        }
        tmpCol.multiplyScalar(0.95 + rScale * 0.20);
        mesh.setColorAt(slot, tmpCol);
        anyColorDirty = true;
      }
    }

    if (anyMatrixDirty) {
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (anyColorDirty && mesh.instanceColor) {
      mesh.instanceColor.needsUpdate = true;
    }
  };

  const resetTireTrail = () => {
    trailCursor = 0;
    wheelInitialized.fill(0);
    uHasTireTrail.value = 0;
    const trailVecs = uTireTrail.value;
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

    for (let i = 0; i < len; i++) {
      const s = tireSamples[i];
      if (s.pressure > 0 && s.age < GRASS_TIRE_TRAIL_RECOVER_SEC + 0.5) {
        s.age += safeDt;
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

    const trailVecs = uTireTrail.value;
    let hasActive = 0;
    for (let i = 0; i < len; i++) {
      const s = tireSamples[i];
      if (s.pressure > 0.005 && s.age < GRASS_TIRE_TRAIL_RECOVER_SEC) {
        hasActive = 1;
      }
      trailVecs[i].set(s.x, s.z, s.pressure, s.age);
    }
    uHasTireTrail.value = hasActive;
  };

  if (initialCarPos) {
    update(initialCarPos, 0);
  }

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    geometry.dispose();
    material.dispose();
    mesh.dispose();
  };

  return {
    mesh,
    clumpCount,
    trianglesPerClump: 15,
    update,
    updateTireTrail,
    resetTireTrail,
    dispose,
  };
}
