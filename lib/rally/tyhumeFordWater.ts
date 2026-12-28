import * as THREE from 'three';
import type { RallyTrack } from './trackSpline';

export interface FordWaterUniforms {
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
  uSkyReflect: { value: THREE.Color };
  uDeepColor: { value: THREE.Color };
  uShallowColor: { value: THREE.Color };
  uFoamColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uSpecMax: { value: THREE.Vector2 };
  uRipples: { value: THREE.Vector4[] };
}

export interface FordWater {
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  uniforms: FordWaterUniforms;
  vertexCount: number;
  maxDepth: number;
  timeUniform: { value: number };
  addWaterRipple: (x: number, z: number, strength: number) => void;
  resetWaterRipples: () => void;
}

const RIPPLE_SLOTS = 24;

export function createFordWater(track: RallyTrack): FordWater {
  const flowTan = track.riverCurve.getTangentAt(0.5);
  const flowDir = new THREE.Vector2(flowTan.x, flowTan.z).normalize();

  // Wider than the carved channel so the outer mesh edges tuck beneath the
  // rising riverbanks on both sides (depth falls to zero there -> invisible).
  const extraBank = 5.5;
  const riverHalfWidth = track.riverSpec.halfWidth + track.riverSpec.bankBlend + extraBank;
  const riverSegments = 104;
  const riverCols = 52;

  const rPositions: number[] = [];
  const rUvs: number[] = [];
  const rDepths: number[] = [];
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
      const px = Math.fround(rPt.x + rSide.x * centered * riverHalfWidth);
      const pz = Math.fround(rPt.z + rSide.z * centered * riverHalfWidth);
      const water = track.getLocalWater(px, pz);
      rPositions.push(px, 0, pz);
      rUvs.push(v, u);
      // Only carry depth where the channel is actually filled; a thin end-fade coverage
      // over uncarved terrain would otherwise report metres of phantom depth.
      const depth = water.coverage > 0.03 ? Math.min(water.depth, track.riverSpec.depth) : 0;
      if (depth > maxDepth) maxDepth = depth;
      rDepths.push(depth);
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
  geometry.setIndex(rIndices);

  const ripples = Array.from({ length: RIPPLE_SLOTS }, () => new THREE.Vector4(0, 0, -100, 0));
  const timeUniform = { value: 0 };
  const uniforms: FordWaterUniforms = {
    uTime: timeUniform,
    uWaterY: { value: track.riverSpec.waterY },
    uFlowDir: { value: flowDir },
    uCarPos: { value: new THREE.Vector3(0, -100, 0) },
    uCarForward: { value: new THREE.Vector3(0, 0, -1) },
    uCarSpeed: { value: 0 },
    uCarHalfTrack: { value: 0.78 },
    uCarWheelbase: { value: 2.56 },
    uSunDir: { value: new THREE.Vector3(68, 38, -52).normalize() },
    uSunColor: { value: new THREE.Color(0xfff0d4) },
    uSkyReflect: { value: new THREE.Color(0xc9d6d2) },
    uDeepColor: { value: new THREE.Color(0x1f3d3b) },
    uShallowColor: { value: new THREE.Color(0x6c6148) },
    uFoamColor: { value: new THREE.Color(0xf3f0e8) },
    uFogColor: { value: new THREE.Color(0xcad8d3) },
    uFogDensity: { value: 0.00115 },
    uSpecMax: { value: new THREE.Vector2(0.55, 0.85) },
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
    vertexShader: `
      #include <common>

      uniform float uTime;
      uniform vec2 uFlowDir;

      attribute float aDepth;

      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      void main() {
        vUv = uv;
        vDepth = aDepth;
        vec3 pos = position;
        float edgeDamp = smoothstep(0.02, 0.12, aDepth);
        float along = dot(position.xz, uFlowDir);
        float wave = sin(along * 2.6 - uTime * 2.2) * 0.008 + sin(along * 5.1 - uTime * 3.4) * 0.005;
        pos.y += wave * edgeDamp;

        vec4 worldPosition = modelMatrix * vec4(pos, 1.0);
        vWorldPos = worldPosition.xyz;
        vec4 mvPosition = viewMatrix * worldPosition;
        vFogDepth = length(mvPosition.xyz);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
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
      uniform vec3 uSkyReflect;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uFoamColor;
      uniform vec3 uFogColor;
      uniform float uFogDensity;
      uniform vec2 uSpecMax;
      uniform vec4 uRipples[24];

      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vWorldPos;
      varying float vFogDepth;

      float fordHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float fordNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(fordHash(i), fordHash(i + vec2(1.0, 0.0)), u.x),
          mix(fordHash(i + vec2(0.0, 1.0)), fordHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      float fordFbm(vec2 p) {
        float value = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 3; i++) {
          value += amp * fordNoise(p);
          p = p * 2.04 + vec2(11.3, 7.1);
          amp *= 0.5;
        }
        return value;
      }

      float flowOctave(vec2 basis, float speed, float rot) {
        float s = sin(rot);
        float c = cos(rot);
        vec2 q = vec2(c * basis.x - s * basis.y, s * basis.x + c * basis.y);
        return sin(q.x * 3.1 - uTime * speed * 1.0 + q.y * 2.2)
             + 0.55 * sin(q.x * 6.7 - uTime * speed * 1.8 - q.y * 5.4);
      }

      float wakeAt(vec2 p, float wakeActive) {
        vec2 r = p - uCarPos.xz;
        float d = length(r);
        float rings = sin(d * 7.0 - uTime * 9.0) * exp(-d * 0.45);
        rings *= (1.0 - smoothstep(0.5, 2.0, d)) * smoothstep(0.3, 4.0, uCarSpeed) * wakeActive;
        vec2 fwd = normalize(uCarForward.xz + vec2(0.0, -1e-5));
        vec2 cRight = vec2(-fwd.y, fwd.x);
        float behind = max(-dot(r, fwd), 0.0);
        float side = abs(dot(r, cRight));
        float vHalf = 0.16 + uCarSpeed * 0.012;
        float vMask = smoothstep(-0.4, 0.2, behind) *
          (1.0 - smoothstep(behind * vHalf, behind * vHalf + 1.1, side));
        return rings * 0.55 + vMask * smoothstep(0.3, 3.5, uCarSpeed) * wakeActive * 0.65;
      }

      void main() {
        vec2 f = normalize(uFlowDir);
        vec2 perp = vec2(-f.y, f.x);
        vec2 wp = vWorldPos.xz;
        vec2 basis = vec2(dot(wp, f), dot(wp, perp));

        float eps = 0.35;
        float h0 = flowOctave(basis, 0.45, 0.10);
        float h1 = flowOctave(basis, 0.28, 0.42);
        float hx = flowOctave(basis + vec2(eps, 0.0), 0.45, 0.10);
        float h1x = flowOctave(basis + vec2(eps, 0.0), 0.28, 0.42);
        float hz = flowOctave(basis + vec2(0.0, eps), 0.45, 0.10);
        float h1z = flowOctave(basis + vec2(0.0, eps), 0.28, 0.42);

        float dhAlong = ((hx - h0) * 0.62 + (h1x - h1) * 0.38) / eps;
        float dhAcross = ((hz - h0) * 0.62 + (h1z - h1) * 0.38) / eps;

        vec3 flowNormal = vec3(-dhAlong * f.x - dhAcross * perp.x, 1.0,
                               -dhAlong * f.y - dhAcross * perp.y);

        vec2 rel = wp - uCarPos.xz;
        float distCar = length(rel);
        float carInWater = 1.0 - smoothstep(0.6, 1.5, abs(uCarPos.y - uWaterY));
        float wakeActive = carInWater * (1.0 - smoothstep(14.0, 26.0, distCar));

        float w0 = wakeAt(wp, wakeActive);
        float wx = wakeAt(wp + vec2(eps, 0.0), wakeActive);
        float wz = wakeAt(wp + vec2(0.0, eps), wakeActive);
        float dwAlong = ((wx - w0) * f.x + (wz - w0) * perp.x) / eps;
        float dwAcross = ((wx - w0) * f.y + (wz - w0) * perp.y) / eps;

        vec3 N = normalize(flowNormal + vec3(-dwAlong, 0.0, -dwAcross) * 0.55);

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 sunDir = normalize(uSunDir);
        vec3 H = normalize(sunDir + V);
        float ndv = max(dot(N, V), 0.0);
        float fresnel = clamp(0.02 + 0.98 * pow(1.0 - ndv, 5.0), 0.02, uSpecMax.x);
        float glint = pow(max(dot(N, H), 0.0), 190.0) * 0.70;
        vec3 sunGlint = min(uSunColor * glint, vec3(uSpecMax.y));

        float depthMix = smoothstep(0.0, 0.48, vDepth);
        vec3 baseWater = mix(uShallowColor, uDeepColor, depthMix);
        vec3 waterColor = mix(baseWater, uSkyReflect, fresnel * 0.45);
        waterColor += sunGlint;

        float foamBand = smoothstep(0.015, 0.045, vDepth) * (1.0 - smoothstep(0.06, 0.16, vDepth));
        float foamNoise = fordFbm(vec2(basis.x * 2.6, basis.y * 3.8) - vec2(uTime * 0.72, uTime * 0.3));
        float foamMask = smoothstep(0.62, 0.88, foamNoise);
        float shoreFoam = foamBand * foamMask;

        float streakNoise = fordFbm(vec2(basis.x * 3.4, basis.y * 1.6) + vec2(uTime * 0.9, 0.0));
        float streakMask = smoothstep(0.66, 0.86, streakNoise) * foamBand;

        vec3 color = mix(waterColor, uFoamColor, clamp(shoreFoam * 0.9 + streakMask * 0.5, 0.0, 0.94));

        float wheelRipples = 0.0;
        for (int i = 0; i < 24; i++) {
          float strength = uRipples[i].w;
          if (strength <= 0.001) continue;
          float age = uTime - uRipples[i].z;
          if (age < 0.0 || age > 2.8) continue;
          vec2 center = uRipples[i].xy + f * (age * 0.34);
          float d = length(wp - center);
          float frontR = 0.14 + age * 1.48;
          float dr = d - frontR;
          if (abs(dr) > 1.35) continue;
          float envelope = exp(-dr * dr * (5.4 / (1.0 + age * 0.85)));
          float decay = exp(-age * 1.15) * strength;
          wheelRipples += cos(dr * 11.2 - age * 1.8) * envelope * decay;
        }
        color = mix(color, uFoamColor, clamp(wheelRipples * 0.16 + w0 * 0.12, 0.0, 0.35));

        float alphaBase = mix(0.28, 0.78, smoothstep(0.0, 0.35, vDepth));
        float foamAlpha = clamp(shoreFoam * 0.36 + streakMask * 0.18 +
          wheelRipples * 0.12 + w0 * 0.10, 0.0, 0.42);
        float finalAlpha = clamp(alphaBase + foamAlpha, 0.0, 0.88);

        float edgeFade = smoothstep(0.0, 0.08, vDepth)
          * smoothstep(0.0, 0.14, vUv.x) * (1.0 - smoothstep(0.86, 1.0, vUv.x))
          * smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.88, 1.0, vUv.y));
        finalAlpha *= edgeFade;

        gl_FragColor = vec4(color, finalAlpha);

        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });

  material.customProgramCacheKey = () => 'rally-tyhume-ford-water-v1';

  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(0, track.riverSpec.waterY, 0);
  mesh.renderOrder = 2;

  let rippleHead = 0;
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

  return {
    geometry,
    material,
    mesh,
    uniforms,
    vertexCount: rPositions.length / 3,
    maxDepth,
    timeUniform,
    addWaterRipple,
    resetWaterRipples,
  };
}