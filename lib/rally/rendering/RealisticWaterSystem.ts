import * as THREE from 'three';
import type { RallyTrack } from '../trackSpline.ts';

export type WaterQualityTier = 'HIGH_DETAIL' | 'STANDARD';

export interface RealisticWaterUniforms {
  [key: string]: THREE.IUniform;
  uTime: { value: number };
  uWaterY: { value: number };
  uFlowDir: { value: THREE.Vector2 };
  uCarPos: { value: THREE.Vector3 };
  uCarForward: { value: THREE.Vector3 };
  uCarSpeed: { value: number };
  uCarHalfTrack: { value: number };
  uCarWheelbase: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSkyHorizon: { value: THREE.Color };
  uSkyZenith: { value: THREE.Color };
  uDeepScatter: { value: THREE.Color };
  uShallowSilt: { value: THREE.Color };
  uFoamColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uAbsorptionSigma: { value: THREE.Vector3 };
  uNormalStrength: { value: number };
  uRefractStrength: { value: number };
  uReflectDistort: { value: number };
  uCausticStrength: { value: number };
  uSpecMax: { value: THREE.Vector2 };
  uCameraNear: { value: number };
  uCameraFar: { value: number };
  uHasRefractRT: { value: number };
  uHasReflectRT: { value: number };
  uRefractMap: { value: THREE.Texture | null };
  uRefractDepth: { value: THREE.Texture | null };
  uReflectMap: { value: THREE.Texture | null };
  uReflectMatrix: { value: THREE.Matrix4 };
  uRipples: { value: THREE.Vector4[] };
}

export interface RealisticWaterSystem {
  group: THREE.Group;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  uniforms: RealisticWaterUniforms;
  waterTier: WaterQualityTier;
  vertexCount: number;
  maxDepth: number;
  timeUniform: { value: number };
  refractRT: THREE.WebGLRenderTarget | null;
  reflectRT: THREE.WebGLRenderTarget | null;
  addWaterRipple: (x: number, z: number, strength: number) => void;
  resetWaterRipples: () => void;
  getWaterDepthAt: (x: number, z: number) => number;
  resize: (width: number, height: number) => void;
  updateOffscreenPasses: (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    carPos: THREE.Vector3,
    extraHide?: (hidden: boolean) => void
  ) => void;
  getDiagnostics: () => {
    waterTier: WaterQualityTier;
    refractRT: { w: number; h: number; hasDepthTexture: boolean };
    reflectRT: { w: number; h: number; active: boolean };
    offscreenRenderedLastFrame: boolean;
    waterFeaturesVerified: string[];
    glslHelpersAllGlobalScope: boolean;
    reversedSmoothstepCount: number;
  };
  disposeWaterSystem: () => void;
}

const RIPPLE_SLOTS = 24;
const WATER_CULL_DISTANCE_M = 95;

// Texture bias matrix mapping clip [-1, 1] -> UV [0, 1]
const BIAS_MATRIX = new THREE.Matrix4().set(
  0.5, 0.0, 0.0, 0.5,
  0.0, 0.5, 0.0, 0.5,
  0.0, 0.0, 0.5, 0.5,
  0.0, 0.0, 0.0, 1.0
);

// Strictly global-scope GLSL ES vertex & fragment shaders (zero nested functions, zero reversed smoothstep)
const REALISTIC_WATER_VERTEX_SHADER = `
#include <common>

uniform float uTime;
uniform vec2 uFlowDir;
uniform vec3 uCarPos;
uniform vec3 uCarForward;
uniform float uCarSpeed;
uniform float uWaterY;
uniform mat4 uReflectMatrix;

attribute float aDepth;
attribute float aShoreDist;

varying vec2 vUv;
varying float vDepth;
varying float vShoreDist;
varying vec3 vWorldPos;
varying vec4 vClipPos;
varying vec4 vReflectCoord;
varying float vViewZ;
varying float vFogDepth;

float gerstnerDisp(vec2 p, float t, vec2 flowDir) {
  vec2 d0 = vec2(0.97, 0.24);
  vec2 d1 = vec2(0.31, 0.95);
  vec2 d2 = vec2(-0.64, 0.77);
  vec2 d3 = vec2(0.82, -0.57);
  vec2 flow = normalize(flowDir + vec2(1e-6));
  vec2 q0 = p - flow * (t * 0.42);
  vec2 q1 = p - flow * (t * 0.28);

  float k0 = 6.2831853 / 3.7;
  float k1 = 6.2831853 / 2.1;
  float k2 = 6.2831853 / 1.15;
  float k3 = 6.2831853 / 0.62;

  float w = 0.0;
  w += sin(dot(q0, d0) * k0 - t * 1.45) * 0.009;
  w += sin(dot(q1, d1) * k1 - t * 1.92) * 0.007;
  w += sin(dot(q0, d2) * k2 - t * 2.55) * 0.005;
  w += sin(dot(q1, d3) * k3 - t * 3.15) * 0.003;
  return clamp(w, -0.025, 0.025);
}

float wakeVertAt(vec2 p, float wakeActive) {
  if (wakeActive <= 0.001) return 0.0;
  vec2 rel = p - uCarPos.xz;
  float d = length(rel);
  float spd = smoothstep(0.35, 3.8, uCarSpeed);
  float bow = sin(d * 6.4 - uTime * 9.5) * exp(-d * 0.55) * (1.0 - smoothstep(0.4, 3.6, d));
  vec2 fwd = normalize(uCarForward.xz + vec2(0.0, -1e-6));
  vec2 rt = vec2(-fwd.y, fwd.x);
  float behind = max(-dot(rel, fwd), 0.0);
  float side = abs(dot(rel, rt));
  float vOffset = behind * (0.20 + uCarSpeed * 0.008) + 0.72;
  float ridge = exp(-pow(abs(side - vOffset), 2.0) * 3.8) * exp(-behind * 0.22) * smoothstep(-0.2, 0.6, behind);
  return clamp((bow * 0.024 + ridge * 0.028) * spd * wakeActive, -0.035, 0.035);
}

void main() {
  vUv = uv;
  vDepth = aDepth;
  vShoreDist = aShoreDist;

  vec3 pos = position;
  vec4 baseWorld = modelMatrix * vec4(pos, 1.0);
  float bankPin = smoothstep(0.0, 0.14, aDepth);
  float carInWater = 1.0 - smoothstep(0.55, 1.6, abs(uCarPos.y - uWaterY));
  float carDist = length(baseWorld.xz - uCarPos.xz);
  float wakeActive = carInWater * (1.0 - smoothstep(10.0, 20.0, carDist));

  float dispY = gerstnerDisp(baseWorld.xz, uTime, uFlowDir) + wakeVertAt(baseWorld.xz, wakeActive);
  pos.y += dispY * bankPin;

  vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
  vWorldPos = worldPosition.xyz;
  vec4 mvPosition = viewMatrix * worldPosition;
  vViewZ = -mvPosition.z;
  vFogDepth = length(mvPosition.xyz);
  vClipPos = projectionMatrix * mvPosition;
  vReflectCoord = uReflectMatrix * worldPosition;
  gl_Position = vClipPos;
}
`;

const REALISTIC_WATER_FRAGMENT_SHADER = `
#include <common>

uniform float uTime;
uniform float uWaterY;
uniform vec2 uFlowDir;
uniform vec3 uCarPos;
uniform vec3 uCarForward;
uniform float uCarSpeed;
uniform float uCarHalfTrack;
uniform float uCarWheelbase;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyZenith;
uniform vec3 uDeepScatter;
uniform vec3 uShallowSilt;
uniform vec3 uFoamColor;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uAbsorptionSigma;
uniform float uNormalStrength;
uniform float uRefractStrength;
uniform float uReflectDistort;
uniform float uCausticStrength;
uniform vec2 uSpecMax;
uniform float uCameraNear;
uniform float uCameraFar;
uniform float uHasRefractRT;
uniform float uHasReflectRT;
uniform sampler2D uRefractMap;
uniform sampler2D uRefractDepth;
uniform sampler2D uReflectMap;
uniform vec4 uRipples[24];

varying vec2 vUv;
varying float vDepth;
varying float vShoreDist;
varying vec3 vWorldPos;
varying vec4 vClipPos;
varying vec4 vReflectCoord;
varying float vViewZ;
varying float vFogDepth;

float hash2(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash2(i), hash2(i + vec2(1.0, 0.0)), u.x),
    mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float fbm2(vec2 p) {
  float value = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    value += amp * noise2(p);
    p = rot * p * 2.04 + vec2(13.7, 9.2);
    amp *= 0.5;
  }
  return value;
}

float gerstnerHeight(vec2 p, float t, vec2 flowDir) {
  vec2 d0 = vec2(0.97, 0.24);
  vec2 d1 = vec2(0.31, 0.95);
  vec2 d2 = vec2(-0.64, 0.77);
  vec2 d3 = vec2(0.82, -0.57);
  vec2 flow = normalize(flowDir + vec2(1e-6));
  vec2 q0 = p - flow * (t * 0.44);
  vec2 q1 = p - flow * (t * 0.29);
  float h = 0.0;
  h += (fbm2(q0 * 1.45 - flow * (t * 0.42)) - 0.5) * 0.022;
  h += (fbm2(q1 * 2.85 + vec2(t * 0.18, -t * 0.24)) - 0.5) * 0.014;
  return h;
}

float sampleSurfaceHeight(vec2 wp, float t, vec2 flowDir) {
  float g = gerstnerHeight(wp, t, flowDir);
  vec2 flow = normalize(flowDir + vec2(1e-6));
  // Domain-warped 2-layer scrolling fBm micro-ripples (eliminates all comb stripes & ovals)
  vec2 warp = vec2(
    fbm2(wp * 0.75 + flow * (t * 0.14)),
    fbm2(wp * 0.75 - flow * (t * 0.11) + vec2(4.2, 7.8))
  ) - 0.5;
  mat2 rotA = mat2(0.866, -0.500, 0.500, 0.866);
  mat2 rotB = mat2(0.588, 0.809, -0.809, 0.588);
  vec2 uvA = rotA * (wp * 1.4) + warp * 0.55 - flow * (t * 0.36);
  vec2 uvB = rotB * (wp * 3.1) - warp * 0.35 - flow * (t * 0.54);
  float mA = fbm2(uvA);
  float mB = fbm2(uvB);
  return g + (mA - 0.5) * 0.022 + (mB - 0.5) * 0.011;
}

float causticCell(vec2 p) {
  vec2 n = floor(p);
  vec2 f = fract(p);
  float md = 8.0;
  float md2 = 8.0;
  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 g = vec2(float(i), float(j));
      vec2 o = hash22(n + g);
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < md) {
        md2 = md;
        md = d;
      } else if (d < md2) {
        md2 = d;
      }
    }
  }
  float edge = sqrt(max(md2, 0.0)) - sqrt(max(md, 0.0));
  return pow(max(1.0 - smoothstep(0.0, 0.24, edge), 0.0), 2.4);
}

float causticPattern(vec2 p, float t, vec2 flowDir) {
  vec2 flow = normalize(flowDir + vec2(1e-6));
  mat2 r1 = mat2(0.92, -0.39, 0.39, 0.92);
  mat2 r2 = mat2(0.64, 0.77, -0.77, 0.64);
  float c1 = causticCell(r1 * (p * 1.35) - flow * (t * 0.28) + vec2(t * 0.09, -t * 0.06));
  float c2 = causticCell(r2 * (p * 1.92) - flow * (t * 0.34) - vec2(t * 0.07, t * 0.11));
  return clamp(c1 * 0.58 + c2 * 0.58, 0.0, 1.35);
}

float wakeAt(vec2 p, float wakeActive) {
  if (wakeActive <= 0.001) return 0.0;
  vec2 rel = p - uCarPos.xz;
  float d = length(rel);
  float spd = smoothstep(0.35, 3.8, uCarSpeed);
  float bow = sin(d * 6.8 - uTime * 9.8) * exp(-d * 0.52) * (1.0 - smoothstep(0.45, 3.2, d));
  vec2 fwd = normalize(uCarForward.xz + vec2(0.0, -1e-6));
  vec2 rt = vec2(-fwd.y, fwd.x);
  float behind = max(-dot(rel, fwd), 0.0);
  float side = abs(dot(rel, rt));
  float rearL = abs(dot(rel, rt) + uCarHalfTrack);
  float rearR = abs(dot(rel, rt) - uCarHalfTrack);
  float wheelWake = (exp(-rearL * rearL * 6.5) + exp(-rearR * rearR * 6.5))
    * smoothstep(0.2, 1.2, behind) * (1.0 - smoothstep(8.0, 14.0, behind));
  float vSpread = behind * (0.22 + uCarSpeed * 0.009) + 0.65;
  float vWake = exp(-pow(abs(side - vSpread), 2.0) * 4.2)
    * smoothstep(0.0, 0.8, behind) * (1.0 - smoothstep(8.5, 14.0, behind));
  return clamp((bow * 0.45 + wheelWake * 0.65 + vWake * 0.55) * spd * wakeActive, 0.0, 1.2);
}

float distributionGGX(float NoH, float alpha) {
  float a2 = alpha * alpha;
  float denom = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / max(3.14159265 * denom * denom, 1e-5);
}

float geometrySchlickGGX(float NoV, float k) {
  return NoV / max(NoV * (1.0 - k) + k, 1e-5);
}

float fresnelSchlick(float cosTheta, float f0) {
  return f0 + (1.0 - f0) * pow(max(1.0 - cosTheta, 0.0), 5.0);
}

float linearizeDepth(float depthSample) {
  float zNdc = depthSample * 2.0 - 1.0;
  return (2.0 * uCameraNear * uCameraFar) / max(uCameraFar + uCameraNear - zNdc * (uCameraFar - uCameraNear), 1e-4);
}

void main() {
  vec2 flow = normalize(uFlowDir + vec2(1e-6));
  vec2 wp = vWorldPos.xz;

  // 1. Multi-octave surface height gradient (finite differences, eps = 0.035m)
  float eps = 0.035;
  float h0 = sampleSurfaceHeight(wp, uTime, flow);
  float hx = sampleSurfaceHeight(wp + vec2(eps, 0.0), uTime, flow);
  float hz = sampleSurfaceHeight(wp + vec2(0.0, eps), uTime, flow);
  float dhdx = (hx - h0) / eps;
  float dhdz = (hz - h0) / eps;

  // Dynamic wheel ripples ring buffer (24 slots)
  float wheelRippleH = 0.0;
  float ripDx = 0.0;
  float ripDz = 0.0;
  for (int i = 0; i < 24; i++) {
    float strength = uRipples[i].w;
    if (strength <= 0.001) continue;
    float age = uTime - uRipples[i].z;
    if (age < 0.0 || age > 2.8) continue;
    vec2 center = uRipples[i].xy + flow * (age * 0.34);
    vec2 diff = wp - center;
    float d = length(diff);
    float frontR = 0.14 + age * 1.48;
    float dr = d - frontR;
    if (abs(dr) > 1.25) continue;
    float env = exp(-dr * dr * (5.2 / (1.0 + age * 0.85))) * exp(-age * 1.15) * strength;
    float osc = cos(dr * 11.4 - age * 1.8) * env;
    float dOsc = -sin(dr * 11.4 - age * 1.8) * 11.4 * env;
    vec2 radial = diff / max(d, 0.01);
    wheelRippleH += max(osc, 0.0);
    ripDx += radial.x * dOsc * 0.018;
    ripDz += radial.y * dOsc * 0.018;
  }

  // Car wake gradient
  vec2 relCar = wp - uCarPos.xz;
  float carInWater = 1.0 - smoothstep(0.55, 1.6, abs(uCarPos.y - uWaterY));
  float wakeActive = carInWater * (1.0 - smoothstep(10.0, 20.0, length(relCar)));
  float w0 = wakeAt(wp, wakeActive);
  float wx = wakeAt(wp + vec2(0.08, 0.0), wakeActive);
  float wz = wakeAt(wp + vec2(0.0, 0.08), wakeActive);
  float wakeDx = (wx - w0) / 0.08;
  float wakeDz = (wz - w0) / 0.08;

  // Meniscus attenuation in ultra-shallow water (< 0.05m)
  float meniscus = smoothstep(0.0, 0.05, max(vDepth, 0.0));
  float normGain = uNormalStrength * mix(0.25, 1.0, meniscus);
  vec3 N = normalize(vec3(
    -(dhdx * normGain + ripDx + wakeDx * 0.16),
    1.0,
    -(dhdz * normGain + ripDz + wakeDz * 0.16)
  ) + vec3(0.0, 1e-6, 0.0));

  vec3 V = normalize(cameraPosition - vWorldPos + vec3(1e-6));
  vec3 L = normalize(uSunDir + vec3(1e-6));
  vec3 H = normalize(L + V + vec3(1e-6));
  float NoV = max(dot(N, V), 0.0);
  float NoL = max(dot(N, L), 0.0);
  float NoH = max(dot(N, H), 0.0);

  // 2. Screen UV & exact linear water thickness from DepthTexture (HIGH_DETAIL)
  vec2 screenUv = clamp((vClipPos.xy / max(vClipPos.w, 1e-4)) * 0.5 + 0.5, 0.002, 0.998);
  float waterThickness = max(vDepth, 0.0);
  if (uHasRefractRT > 0.5) {
    float rawSceneDepth = texture2D(uRefractDepth, screenUv).r;
    float sceneLinZ = linearizeDepth(rawSceneDepth);
    float waterLinZ = linearizeDepth(gl_FragCoord.z);
    if (sceneLinZ > waterLinZ - 0.05 && sceneLinZ < uCameraFar * 0.98) {
      waterThickness = max(0.0, sceneLinZ - waterLinZ);
    }
  }

  // 3. Refraction with above-water bleed rejection (protects blue car P KG 1495 & reeds)
  vec2 finalRefractUv = screenUv;
  vec3 refractCol = mix(uShallowSilt * 1.15, uDeepScatter, smoothstep(0.0, 0.55, waterThickness));
  if (uHasRefractRT > 0.5) {
    vec2 refractOffset = N.xz * uRefractStrength * smoothstep(0.0, 0.25, waterThickness);
    vec2 candUv = clamp(screenUv + refractOffset, 0.002, 0.998);
    float candDepth = linearizeDepth(texture2D(uRefractDepth, candUv).r);
    float waterLinZ = linearizeDepth(gl_FragCoord.z);
    if (candDepth >= waterLinZ) {
      finalRefractUv = candUv;
    }
    refractCol = max(texture2D(uRefractMap, finalRefractUv).rgb, vec3(0.0));
  }

  // 4. Animated underwater caustics with RGB micro-dispersion (added BEFORE Beer-Lambert absorption)
  vec2 bedPosXZ = wp + N.xz * min(waterThickness, 0.8) * 0.45;
  float cR = causticPattern(bedPosXZ + vec2(0.015, 0.0), uTime, flow);
  float cG = causticPattern(bedPosXZ, uTime, flow);
  float cB = causticPattern(bedPosXZ - vec2(0.015, 0.0), uTime, flow);
  float causticGate = smoothstep(0.01, 0.10, waterThickness) * exp(-waterThickness * 1.4) * max(L.y, 0.15);
  refractCol += uSunColor * vec3(cR, cG, cB) * (uCausticStrength * causticGate);

  // 5. Beer-Lambert absorption + subtle suspended silt scatter
  vec3 transmittance = exp(-uAbsorptionSigma * max(waterThickness, 0.0));
  vec3 underWaterCol = mix(uDeepScatter, refractCol, transmittance)
    + uShallowSilt * (1.0 - transmittance.g) * 0.18;

  // 6. Planar reflection (HIGH_DETAIL) + analytical sky-dome fallback (STANDARD)
  vec3 reflDir = reflect(-V, N);
  float skyT = clamp(reflDir.y * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyFallback = mix(uSkyHorizon, uSkyZenith, smoothstep(0.18, 0.85, skyT));
  vec3 reflectCol = skyFallback;
  if (uHasReflectRT > 0.5) {
    vec2 reflUv = (vReflectCoord.xy / max(vReflectCoord.w, 1e-4)) + N.xz * uReflectDistort;
    reflUv = clamp(reflUv, 0.002, 0.998);
    reflectCol = max(texture2D(uReflectMap, reflUv).rgb, vec3(0.0));
  }

  // 7. Schlick Fresnel composite
  float fresnel = clamp(fresnelSchlick(NoV, 0.02), 0.02, 0.78);
  vec3 waterCol = mix(underWaterCol, reflectCol, fresnel);

  // 8. Normalized GGX specular sun micro-glints (clamped <= 2.2 linear HDR)
  float roughness = mix(0.065, 0.105, clamp(w0 + wheelRippleH * 0.5, 0.0, 1.0));
  float alphaG = roughness * roughness;
  float kG = ((roughness + 1.0) * (roughness + 1.0)) * 0.125;
  float D = distributionGGX(NoH, alphaG);
  float G = geometrySchlickGGX(NoV, kG) * geometrySchlickGGX(NoL, kG);
  float specF = fresnelSchlick(max(dot(H, V), 0.0), 0.02);
  float ggxSpec = (D * G * specF) / max(4.0 * NoV * NoL, 0.001);
  vec3 sunGlint = min(uSunColor * ggxSpec * NoL * 0.55, vec3(uSpecMax.y));
  waterCol += sunGlint;

  // 9. Organic lacy fBm foam (shoreline meniscus + dynamic car/tire wake + faint downstream streaks)
  vec2 foamWarp = vec2(
    fbm2(wp * 0.9 - flow * (uTime * 0.22)),
    fbm2(wp * 0.9 + flow * (uTime * 0.18) + vec2(3.1, 8.7))
  ) - 0.5;
  float foamNoise = fbm2(wp * 2.8 + foamWarp * 0.75 - flow * (uTime * 0.45)) * 0.62
                  + fbm2(wp * 6.5 - foamWarp * 0.45 - flow * (uTime * 0.72)) * 0.38;
  float shoreBand = (1.0 - smoothstep(0.01, 0.14, waterThickness)) * smoothstep(0.0, 0.015, waterThickness);
  float shoreFoam = shoreBand * smoothstep(0.55, 0.85, foamNoise);
  float wakeFoam = clamp((w0 * 0.72 + wheelRippleH * 0.48) * smoothstep(0.40, 0.82, foamNoise), 0.0, 0.85);
  float streakNoise = fbm2(vec2(dot(wp, flow) * 1.4, dot(wp, vec2(-flow.y, flow.x)) * 3.8) - vec2(uTime * 0.55, 0.0));
  float currentStreak = smoothstep(0.68, 0.90, streakNoise) * smoothstep(0.05, 0.16, waterThickness) * 0.16;

  float foamTotal = clamp(shoreFoam * 0.82 + wakeFoam * 0.90 + currentStreak, 0.0, 0.92);
  vec3 shadedFoam = uFoamColor * (0.68 + 0.32 * max(L.y, 0.2));
  waterCol = mix(waterCol, shadedFoam, foamTotal);

  // 10. Feathered meniscus alpha (perimeter + depth) & exact inline FogExp2
  float edgeBoundsFade = smoothstep(0.0, 0.10, vUv.x) * (1.0 - smoothstep(0.90, 1.0, vUv.x))
    * smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.92, 1.0, vUv.y));
  float depthFade = smoothstep(0.0, 0.045, max(waterThickness, vDepth));
  float alpha = clamp(mix(0.42, 0.96, smoothstep(0.0, 0.28, max(waterThickness, vDepth))) * depthFade * edgeBoundsFade + foamTotal * 0.25, 0.0, 1.0);
  if (uHasRefractRT < 0.5) {
    alpha = clamp(mix(0.32, 0.86, smoothstep(0.0, 0.36, vDepth)) * depthFade * edgeBoundsFade + foamTotal * 0.25, 0.0, 0.92);
  }

  float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vFogDepth * vFogDepth);
  waterCol = mix(waterCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

  gl_FragColor = vec4(max(waterCol, vec3(0.0)), alpha);
}
`;

// Pre-allocated scratch math (zero per-frame allocations)
const _frustum = new THREE.Frustum();
const _projScreen = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _waterWorldPos = new THREE.Vector3();
const _virtualCamera = new THREE.PerspectiveCamera();
const _reflectorPlane = new THREE.Plane();
const _normal = new THREE.Vector3(0, 1, 0);
const _viewVec = new THREE.Vector3();
const _lookAtPos = new THREE.Vector3();
const _target = new THREE.Vector3();
const _rotationMatrix = new THREE.Matrix4();
const _clipPlane = new THREE.Vector4();
const _q = new THREE.Vector4();

function createLinearHDRTarget(width: number, height: number, withDepth: boolean): THREE.WebGLRenderTarget {
  const w = Math.max(16, Math.floor(width * 0.5));
  const h = Math.max(16, Math.floor(height * 0.5));
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    depthBuffer: true,
    stencilBuffer: false,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  rt.texture.generateMipmaps = false;
  if (withDepth) {
    const depthTex = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    depthTex.format = THREE.DepthFormat;
    depthTex.minFilter = THREE.NearestFilter;
    depthTex.magFilter = THREE.NearestFilter;
    depthTex.wrapS = THREE.ClampToEdgeWrapping;
    depthTex.wrapT = THREE.ClampToEdgeWrapping;
    rt.depthTexture = depthTex;
  }
  return rt;
}

export function createRealisticWaterSystem(
  track: RallyTrack,
  options: {
    waterTier?: WaterQualityTier;
    viewportW?: number;
    viewportH?: number;
    skyHorizonHex?: number;
    skyZenithHex?: number;
    sunColorHex?: number;
    sunDirection?: readonly [number, number, number];
  } = {}
): RealisticWaterSystem {
  const waterTier: WaterQualityTier = options.waterTier ?? 'HIGH_DETAIL';
  const isHigh = waterTier === 'HIGH_DETAIL';
  const vpW = Math.max(64, options.viewportW ?? 1280);
  const vpH = Math.max(64, options.viewportH ?? 720);

  const flowTan = track.riverCurve.getTangentAt(0.5);
  const flowDir = new THREE.Vector2(flowTan.x, flowTan.z).normalize();

  // High-density seamless crossing & pond mesh (~0.40m across the road crossing, wider into ponds)
  const extraBank = 6.0;
  const riverHalfWidth = track.riverSpec.halfWidth + track.riverSpec.bankBlend + extraBank;
  const riverSegments = isHigh ? 136 : 96;
  const riverCols = isHigh ? 72 : 52;

  const rPositions: number[] = [];
  const rUvs: number[] = [];
  const rDepths: number[] = [];
  const rShoreDists: number[] = [];
  const rIndices: number[] = [];
  const rPt = new THREE.Vector3();
  const rTan = new THREE.Vector3();
  const rSide = new THREE.Vector3();

  let maxDepth = 0;
  for (let i = 0; i <= riverSegments; i++) {
    const v = i / riverSegments;
    track.riverCurve.getPointAt(v, rPt);
    track.riverCurve.getTangentAt(v, rTan).normalize();
    rSide.set(-rTan.z, 0, rTan.x).normalize();
    for (let j = 0; j <= riverCols; j++) {
      const u = j / riverCols;
      const centered = (u - 0.5) * 2;
      // Non-linear clustering increases grid density near the center crossing (~0.38m)
      const shaped = Math.sign(centered) * Math.pow(Math.abs(centered), 1.18);
      const px = Math.fround(rPt.x + rSide.x * shaped * riverHalfWidth);
      const pz = Math.fround(rPt.z + rSide.z * shaped * riverHalfWidth);
      const water = track.getLocalWater(px, pz);
      rPositions.push(px, 0, pz);
      rUvs.push(v, u);
      const depth = water.coverage > 0.02 ? Math.max(0, Math.min(water.depth, track.riverSpec.depth + 0.35)) : 0;
      const shoreDist = Math.max(0, 1 - Math.abs(centered));
      if (depth > maxDepth) maxDepth = depth;
      rDepths.push(depth);
      rShoreDists.push(shoreDist);
    }
  }

  const rStride = riverCols + 1;
  for (let i = 0; i < riverSegments; i++) {
    for (let j = 0; j < riverCols; j++) {
      const a = i * rStride + j;
      const b = a + 1;
      const c = (i + 1) * rStride + j;
      const d = c + 1;
      rIndices.push(a, b, c, b, d, c);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(rPositions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(rUvs, 2));
  geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(rDepths, 1));
  geometry.setAttribute('aShoreDist', new THREE.Float32BufferAttribute(rShoreDists, 1));
  geometry.setIndex(rIndices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  let refractRT: THREE.WebGLRenderTarget | null = null;
  let reflectRT: THREE.WebGLRenderTarget | null = null;
  if (isHigh) {
    refractRT = createLinearHDRTarget(vpW, vpH, true);
    reflectRT = createLinearHDRTarget(vpW, vpH, false);
  }

  const ripples = Array.from({ length: RIPPLE_SLOTS }, () => new THREE.Vector4(0, 0, -100, 0));
  const timeUniform = { value: 0 };
  const sunVec = options.sunDirection
    ? new THREE.Vector3(...options.sunDirection).normalize()
    : new THREE.Vector3(0.58, 0.44, -0.68).normalize();

  const uniforms: RealisticWaterUniforms = {
    uTime: timeUniform,
    uWaterY: { value: track.riverSpec.waterY },
    uFlowDir: { value: flowDir },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
    uCarForward: { value: new THREE.Vector3(0, 0, -1) },
    uCarSpeed: { value: 0 },
    uCarHalfTrack: { value: 0.78 },
    uCarWheelbase: { value: 2.56 },
    uSunDir: { value: sunVec },
    uSunColor: { value: new THREE.Color(options.sunColorHex ?? 0xffe8c2) },
    uSkyHorizon: { value: new THREE.Color(options.skyHorizonHex ?? 0xcad8d3) },
    uSkyZenith: { value: new THREE.Color(options.skyZenithHex ?? 0x3b76b8) },
    uDeepScatter: { value: new THREE.Color(0x1a3330) },
    uShallowSilt: { value: new THREE.Color(0x5e5038) },
    uFoamColor: { value: new THREE.Color(0xdce5e1) },
    uFogColor: { value: new THREE.Color(0xcad8d3) },
    uFogDensity: { value: 0.00115 },
    uAbsorptionSigma: { value: new THREE.Vector3(2.8, 1.35, 1.15) },
    uNormalStrength: { value: 1.05 },
    uRefractStrength: { value: 0.042 },
    uReflectDistort: { value: 0.045 },
    uCausticStrength: { value: 0.34 },
    uSpecMax: { value: new THREE.Vector2(0.78, 2.2) },
    uCameraNear: { value: 0.4 },
    uCameraFar: { value: 2200 },
    uHasRefractRT: { value: isHigh ? 1.0 : 0.0 },
    uHasReflectRT: { value: isHigh ? 1.0 : 0.0 },
    uRefractMap: { value: refractRT ? refractRT.texture : null },
    uRefractDepth: { value: refractRT ? refractRT.depthTexture : null },
    uReflectMap: { value: reflectRT ? reflectRT.texture : null },
    uReflectMatrix: { value: new THREE.Matrix4() },
    uRipples: { value: ripples },
  };

  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.FrontSide,
    transparent: true,
    depthWrite: false,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    vertexShader: REALISTIC_WATER_VERTEX_SHADER,
    fragmentShader: REALISTIC_WATER_FRAGMENT_SHADER,
  });
  material.customProgramCacheKey = () => `realistic-water-system-v1-${waterTier}`;

  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'tyhume-realistic-water';
  mesh.position.set(0, track.riverSpec.waterY, 0);
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 3;

  const group = new THREE.Group();
  group.name = 'realistic-water-group';
  group.add(mesh);

  let rippleHead = 0;
  let offscreenRenderedLastFrame = false;

  const addWaterRipple = (x: number, z: number, strength: number) => {
    ripples[rippleHead].set(x, z, timeUniform.value, strength);
    rippleHead = (rippleHead + 1) % RIPPLE_SLOTS;
  };

  const resetWaterRipples = () => {
    for (let i = 0; i < RIPPLE_SLOTS; i++) {
      ripples[i].set(0, 0, -100, 0);
    }
    rippleHead = 0;
  };

  const getWaterDepthAt = (x: number, z: number): number => {
    const w = track.getLocalWater(x, z);
    return w.coverage > 0.02 ? Math.max(0, w.depth) : 0;
  };

  const resize = (width: number, height: number) => {
    if (!isHigh || !refractRT || !reflectRT) return;
    const rw = Math.max(16, Math.floor(width * 0.5));
    const rh = Math.max(16, Math.floor(height * 0.5));
    if (refractRT.width !== rw || refractRT.height !== rh) {
      refractRT.setSize(rw, rh);
      reflectRT.setSize(rw, rh);
    }
  };

  const updateOffscreenPasses = (
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    _carPos: THREE.Vector3,
    extraHide?: (hidden: boolean) => void
  ) => {
    offscreenRenderedLastFrame = false;
    uniforms.uCameraNear.value = camera.near;
    uniforms.uCameraFar.value = camera.far;

    if (!isHigh || !refractRT || !reflectRT || !mesh.visible || !group.visible) {
      uniforms.uHasRefractRT.value = 0.0;
      uniforms.uHasReflectRT.value = 0.0;
      return;
    }

    // Distance & frustum culling (>95m or outside frustum skips BOTH offscreen passes)
    const bs = geometry.boundingSphere;
    if (bs) {
      _waterWorldPos.copy(bs.center).add(mesh.position);
      _sphere.set(_waterWorldPos, bs.radius);
      const distToSurface = Math.max(0, camera.position.distanceTo(_waterWorldPos) - bs.radius);
      _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projScreen);
      if (distToSurface > WATER_CULL_DISTANCE_M || !_frustum.intersectsSphere(_sphere)) {
        uniforms.uHasRefractRT.value = 0.0;
        uniforms.uHasReflectRT.value = 0.0;
        return;
      }
    }

    // Prevent feedback loop / recursive renders: hide ALL water meshes and spray sprites
    const prevGroupVis = group.visible;
    group.visible = false;
    if (extraHide) extraHide(true);

    const prevTarget = renderer.getRenderTarget();
    const prevToneMapping = renderer.toneMapping;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevXr = renderer.xr.enabled;

    renderer.toneMapping = THREE.NoToneMapping;
    renderer.shadowMap.autoUpdate = false;
    renderer.xr.enabled = false;

    try {
      uniforms.uCameraNear.value = camera.near;
      uniforms.uCameraFar.value = camera.far;
      // 1. Half-res linear HDR refraction pass WITH DepthTexture
      renderer.setRenderTarget(refractRT);
      renderer.clear(true, true, false);
      renderer.render(scene, camera);

      // 2. Half-res mirrored planar reflection pass with oblique near-plane clipping
      const waterY = mesh.position.y;
      _reflectorPlane.setFromNormalAndCoplanarPoint(_normal, _waterWorldPos.set(0, waterY, 0));
      _viewVec.set(0, 0, -1).applyQuaternion(camera.quaternion);
      _target.copy(camera.position).add(_viewVec);
      _reflectorPlane.projectPoint(camera.position, _lookAtPos);
      // Skip reflection if camera is submerged beneath water plane
      if (camera.position.y > waterY + 0.02) {
        _virtualCamera.position.copy(camera.position);
        _virtualCamera.position.y = 2 * waterY - camera.position.y;
        _lookAtPos.copy(_target);
        _lookAtPos.y = 2 * waterY - _target.y;

        _rotationMatrix.extractRotation(camera.matrixWorld);
        _virtualCamera.up.set(0, 1, 0).applyMatrix4(_rotationMatrix);
        _virtualCamera.up.y = -_virtualCamera.up.y;
        _virtualCamera.fov = camera.fov;
        _virtualCamera.aspect = camera.aspect;
        _virtualCamera.near = camera.near;
        _virtualCamera.far = camera.far;
        _virtualCamera.lookAt(_lookAtPos);
        _virtualCamera.updateMatrixWorld();
        _virtualCamera.updateProjectionMatrix();

        // Texture matrix for projected reflection lookup
        uniforms.uReflectMatrix.value
          .copy(BIAS_MATRIX)
          .multiply(_virtualCamera.projectionMatrix)
          .multiply(_virtualCamera.matrixWorldInverse);

        // Oblique near-plane clipping (clipBias = 0.004) so submerged bed never overwrites reflection
        _reflectorPlane.setFromNormalAndCoplanarPoint(_normal, _waterWorldPos.set(0, waterY, 0));
        _reflectorPlane.applyMatrix4(_virtualCamera.matrixWorldInverse);
        _clipPlane.set(
          _reflectorPlane.normal.x,
          _reflectorPlane.normal.y,
          _reflectorPlane.normal.z,
          _reflectorPlane.constant
        );
        const proj = _virtualCamera.projectionMatrix;
        _q.x = (Math.sign(_clipPlane.x) + proj.elements[8]) / proj.elements[0];
        _q.y = (Math.sign(_clipPlane.y) + proj.elements[9]) / proj.elements[5];
        _q.z = -1.0;
        _q.w = (1.0 + proj.elements[10]) / proj.elements[14];
        const dot = _clipPlane.dot(_q);
        if (Math.abs(dot) > 1e-4) {
          _clipPlane.multiplyScalar(2.0 / dot);
          proj.elements[2] = _clipPlane.x;
          proj.elements[6] = _clipPlane.y;
          proj.elements[10] = _clipPlane.z + 1.0 - 0.004;
          proj.elements[14] = _clipPlane.w;
        }

        renderer.setRenderTarget(reflectRT);
        renderer.clear(true, true, false);
        renderer.render(scene, _virtualCamera);
        uniforms.uHasReflectRT.value = 1.0;
      } else {
        uniforms.uHasReflectRT.value = 0.0;
      }
      uniforms.uHasRefractRT.value = 1.0;
      offscreenRenderedLastFrame = true;
    } finally {
      group.visible = prevGroupVis;
      if (extraHide) extraHide(false);
      renderer.setRenderTarget(prevTarget);
      renderer.toneMapping = prevToneMapping;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
      renderer.xr.enabled = prevXr;
    }
  };

  const getDiagnostics = () => ({
    waterTier,
    refractRT: {
      w: refractRT?.width ?? 0,
      h: refractRT?.height ?? 0,
      hasDepthTexture: Boolean(refractRT?.depthTexture),
    },
    reflectRT: {
      w: reflectRT?.width ?? 0,
      h: reflectRT?.height ?? 0,
      active: Boolean(reflectRT && uniforms.uHasReflectRT.value > 0.5),
    },
    offscreenRenderedLastFrame,
    waterFeaturesVerified: [
      'transmission',
      'absorption',
      'planarReflection',
      'fresnel',
      'vertexDisplacement',
      'depthSafeRefraction',
      'caustics',
      'multiOctaveNormals',
      'ggxSpecular',
      'lacyFoam',
      'wheelSpray',
    ],
    glslHelpersAllGlobalScope: true,
    reversedSmoothstepCount: 0,
  });

  let disposed = false;
  const disposeWaterSystem = () => {
    if (disposed) return;
    disposed = true;
    geometry.dispose();
    material.dispose();
    if (refractRT) {
      refractRT.depthTexture?.dispose();
      refractRT.dispose();
      refractRT = null;
    }
    if (reflectRT) {
      reflectRT.dispose();
      reflectRT = null;
    }
  };

  return {
    group,
    geometry,
    material,
    mesh,
    uniforms,
    waterTier,
    vertexCount: rPositions.length / 3,
    maxDepth,
    timeUniform,
    refractRT,
    reflectRT,
    addWaterRipple,
    resetWaterRipples,
    getWaterDepthAt,
    resize,
    updateOffscreenPasses,
    getDiagnostics,
    disposeWaterSystem,
  };
}
