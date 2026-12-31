import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import type { KatbergTrack } from '../stages/katbergTimberRun.ts';
import { RALLY_START_LINE_DIST_M } from '../rallySignage.ts';

export interface PlanarPuddleSystem {
  group: THREE.Group;
  isActive: boolean;
  update: (camera: THREE.Camera, timeSec: number) => void;
  dispose: () => void;
}

const PuddleReflectorShader = {
  name: 'KatbergPuddleReflectorShader',
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    uTime: { value: 0.0 },
    uMudColor: { value: new THREE.Color(0x2d2219) },
    uOpacity: { value: 0.92 },
  },
  vertexShader: `
uniform mat4 textureMatrix;
varying vec4 vRefUv;
varying vec2 vLocalUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

void main() {
  vLocalUv = uv;
  vRefUv = textureMatrix * vec4(position, 1.0);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}`,
  fragmentShader: `
uniform vec3 color;
uniform sampler2D tDiffuse;
uniform float uTime;
uniform vec3 uMudColor;
uniform float uOpacity;

varying vec4 vRefUv;
varying vec2 vLocalUv;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;

float pdlHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}

float pdlNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(pdlHash(i), pdlHash(i + vec2(1.0, 0.0)), u.x),
    mix(pdlHash(i + vec2(0.0, 1.0)), pdlHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float pdlFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * pdlNoise(p);
    p *= 2.04;
    a *= 0.5;
  }
  return v;
}

void main() {
  // Organic puddle shape centered inside local quad with fBm edge wobble
  vec2 centered = (vLocalUv - 0.5) * 2.0;
  centered.x *= 1.08;
  float shapeNoise = pdlFbm(vWorldPos.xz * 0.42) * 0.68;
  float distField = length(centered) - shapeNoise * 0.46;

  // Damp mud halo outside water edge -> crisp reflective pool inside
  float haloAlpha = 1.0 - smoothstep(0.45, 0.92, distField);
  float waterMask = 1.0 - smoothstep(0.28, 0.64, distField);
  if (haloAlpha < 0.008) discard;

  // Subtle animated wind ripples distorting projected reflection UV
  vec2 ripUv = vWorldPos.xz * 2.1;
  float rA = pdlNoise(ripUv + vec2(uTime * 0.42, uTime * 0.18));
  float rB = pdlNoise(ripUv * 1.75 - vec2(uTime * 0.31, -uTime * 0.24));
  vec2 rippleOffset = (vec2(rA, rB) - 0.5) * 0.014 * waterMask;

  vec4 projUv = vRefUv;
  projUv.xy += rippleOffset * max(projUv.w, 0.25);
  vec3 reflCol = texture2DProj(tDiffuse, projUv).rgb * color;

  // Grazing-angle Fresnel (water stays earthy at steep downward angles, reflects sky at grazing)
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  vec3 normal = normalize(vWorldNormal);
  float ndotv = max(dot(normal, viewDir), 0.0);
  float fresnel = 0.16 + 0.84 * pow(1.0 - ndotv, 4.0);

  vec3 shallowMud = mix(uMudColor, reflCol, clamp(fresnel * 0.92, 0.08, 0.86));
  vec3 finalRgb = mix(uMudColor * 0.82, shallowMud, waterMask);
  float alpha = mix(haloAlpha * 0.58, 0.88, waterMask) * uOpacity;

  gl_FragColor = vec4(max(finalRgb, vec3(0.0)), alpha);
}`,
};

const _frustum = new THREE.Frustum();
const _projScreenMat = new THREE.Matrix4();
const _sphere = new THREE.Sphere();
const _worldPos = new THREE.Vector3();

/**
 * Creates localized 0.5x resolution planar Reflector puddles just past the Katberg start line
 * (z = +10m to +28m along road tangent), with frustum + 85m distance culling.
 * Automatically disabled on BALANCED tier / software WebGL.
 */
export function createPlanarPuddleReflections(
  track: KatbergTrack,
  options: { enabled: boolean; viewportW?: number; viewportH?: number; resolutionScale?: number }
): PlanarPuddleSystem {
  const group = new THREE.Group();
  group.name = 'katberg-planar-puddles';

  if (!options.enabled) {
    return {
      group,
      isActive: false,
      update: () => {},
      dispose: () => {},
    };
  }

  const resScale = options.resolutionScale ?? 0.5;
  const texW = Math.max(256, Math.min(640, Math.round((options.viewportW ?? 1024) * resScale)));
  const texH = Math.max(256, Math.min(640, Math.round((options.viewportH ?? 576) * resScale)));

  // Puddle placements hugging the wheel ruts at +10m..+28m past the start line
  const configs: readonly { dOff: number; lat: number; width: number; length: number }[] = [
    { dOff: 12.5, lat: -1.15, width: 2.35, length: 5.8 },
    { dOff: 22.0, lat: 1.05, width: 2.55, length: 6.8 },
  ];

  const reflectors: Reflector[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < configs.length; i++) {
    const cfg = configs[i];
    const s = track.getSampleAtDistance(RALLY_START_LINE_DIST_M + cfg.dOff);
    const geo = new THREE.PlaneGeometry(cfg.width, cfg.length, 1, 1);
    geometries.push(geo);

    const reflector = new Reflector(geo, {
      clipBias: 0.003,
      textureWidth: texW,
      textureHeight: texH,
      color: 0xaab4b8,
      multisample: 0,
      shader: PuddleReflectorShader,
    });

    const mat = reflector.material as THREE.ShaderMaterial;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -4;
    mat.polygonOffsetUnits = -4;

    // Align Reflector normal (+Z local) to road slope normal (tangent x right)
    const bankSin = Math.sin(track.getBankAngleAt(s.distance));
    const px = s.position.x + s.right.x * cfg.lat;
    const pz = s.position.z + s.right.z * cfg.lat;
    const crownY = 0.06 - Math.abs(cfg.lat / Math.max(0.5, s.width * 0.5)) * 0.045;
    const py = s.position.y + crownY + cfg.lat * bankSin + 0.018;

    const roadNormal = new THREE.Vector3().crossVectors(s.right, s.tangent).normalize();
    if (roadNormal.y < 0) roadNormal.negate();
    if (roadNormal.y < 0.7) roadNormal.copy(up);

    // Orient plane so local +Z points along roadNormal and local +Y runs along s.tangent
    const localX = new THREE.Vector3().crossVectors(s.tangent, roadNormal).normalize();
    const localY = new THREE.Vector3().crossVectors(roadNormal, localX).normalize();
    const basis = new THREE.Matrix4().makeBasis(localX, localY, roadNormal);
    reflector.quaternion.setFromRotationMatrix(basis);
    reflector.position.set(px, py, pz);
    reflector.renderOrder = 3;
    reflector.name = `katberg-planar-puddle-${i}`;
    reflector.userData.cullRadius = Math.max(cfg.width, cfg.length) * 0.6;

    group.add(reflector);
    reflectors.push(reflector);
  }

  const update = (camera: THREE.Camera, timeSec: number) => {
    camera.updateMatrixWorld();
    _projScreenMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projScreenMat);

    for (let i = 0; i < reflectors.length; i++) {
      const ref = reflectors[i];
      ref.getWorldPosition(_worldPos);
      const dist = _worldPos.distanceTo(camera.position);
      _sphere.center.copy(_worldPos);
      _sphere.radius = (ref.userData.cullRadius as number) ?? 4.0;
      const inRange = dist <= 85.0 && _frustum.intersectsSphere(_sphere);
      ref.visible = inRange;
      if (inRange) {
        const mat = ref.material as THREE.ShaderMaterial;
        mat.uniforms.uTime.value = timeSec;
      }
    }
  };

  const dispose = () => {
    for (const ref of reflectors) {
      ref.getRenderTarget().dispose();
      (ref.material as THREE.Material).dispose();
    }
    for (const geo of geometries) {
      geo.dispose();
    }
  };

  return {
    group,
    isActive: reflectors.length > 0,
    update,
    dispose,
  };
}
