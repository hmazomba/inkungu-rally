import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SPEED_FEEDBACK } from './speedFeedback.ts';

export const RadialMotionBlurShader = {
  name: 'RadialMotionBlurShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uStrength: { value: 0.0 },
    uImpact: { value: 0.0 },
    uCenter: { value: new THREE.Vector2(0.5, 0.45) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uStrength;
    uniform float uImpact;
    uniform vec2 uCenter;
    varying vec2 vUv;

    void main() {
      if (uStrength <= 0.0001 && uImpact <= 0.0001) {
        gl_FragColor = texture2D(tDiffuse, vUv);
        return;
      }

      vec2 dir = vUv - uCenter;
      float dist = length(dir);
      // Keep car and center screen sharp at speed; impact adds gentle whole-frame jolt blur & edge chroma
      float mask = smoothstep(0.28, 0.95, dist);
      float blurAmt = uStrength * mask + uImpact * 0.020 * mix(0.35, 1.0, mask);
      vec2 blurStep = dir * blurAmt;
      vec2 chroma = dir * uStrength * 0.13 * mask
        + (dir * 0.018 + vec2(0.0045, 0.0)) * uImpact * mix(0.25, 1.0, mask);

      vec4 accum = vec4(0.0);
      for (int i = 0; i < 8; i++) {
        float t = float(i) / 7.0;
        vec2 sampleUv = clamp(vUv - dir * (t * blurAmt), 0.001, 0.999);
        accum += texture2D(tDiffuse, sampleUv);
      }

      vec4 blurred = accum * 0.125;
      // Two extra taps provide colour separation without tripling every blur sample.
      vec2 chromaUv = clamp(vUv - blurStep * 0.5, 0.001, 0.999);
      vec3 middle = texture2D(tDiffuse, chromaUv).rgb;
      blurred.r += texture2D(tDiffuse, clamp(chromaUv + chroma, 0.001, 0.999)).r - middle.r;
      blurred.b += texture2D(tDiffuse, clamp(chromaUv - chroma, 0.001, 0.999)).b - middle.b;
      gl_FragColor = blurred;
    }
  `,
};

export function createRadialBlurPass(): ShaderPass {
  const pass = new ShaderPass(RadialMotionBlurShader);
  pass.uniforms.uStrength.value = 0.0;
  pass.uniforms.uImpact.value = 0.0;
  return pass;
}

/**
 * Zero-GC dynamic 3D ribbon trail attached to rear wingtips & rear tires.
 * Uses a pre-allocated ring buffer and the shared, braking-aware speed intensity.
 */
export class SpeedRibbonTrail {
  readonly mesh: THREE.Mesh;

  private readonly maxPoints: number;
  private readonly points: THREE.Vector3[];
  private readonly sides: THREE.Vector3[];
  private readonly pointAlphas: Float32Array;
  private readonly positions: Float32Array;
  private readonly colors: Float32Array;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.MeshBasicMaterial;
  private readonly baseColor: THREE.Color;

  private head = 0;
  private count = 0;

  constructor(colorHex = 0xfff2dc, maxPoints = 24) {
    this.maxPoints = maxPoints;
    this.baseColor = new THREE.Color(colorHex);
    this.points = Array.from({ length: maxPoints }, () => new THREE.Vector3());
    this.sides = Array.from({ length: maxPoints }, () => new THREE.Vector3(1, 0, 0));
    this.pointAlphas = new Float32Array(maxPoints);

    this.positions = new Float32Array(maxPoints * 2 * 3);
    this.colors = new Float32Array(maxPoints * 2 * 4);

    const indices = new Uint16Array((maxPoints - 1) * 6);
    for (let i = 0; i < maxPoints - 1; i++) {
      const v = i * 2;
      const idx = i * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 4));
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.setDrawRange(0, 0);

    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });

    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
  }

  reset() {
    this.head = 0;
    this.count = 0;
    this.pointAlphas.fill(0);
    this.geometry.setDrawRange(0, 0);
  }

  update(
    worldPos: THREE.Vector3,
    sideVec: THREE.Vector3,
    intensity: number,
    dt: number,
    halfWidth = 0.08
  ) {
    const targetAlpha = THREE.MathUtils.clamp(intensity, 0, 1) * SPEED_FEEDBACK.maxRibbonAlpha;

    if (targetAlpha > 0.001) {
      if (this.count === 0) {
        this.head = 0;
        this.count = 1;
        this.points[0].copy(worldPos);
        this.sides[0].copy(sideVec).normalize();
        this.pointAlphas[0] = targetAlpha;
      } else {
        const distSq = this.points[this.head].distanceToSquared(worldPos);
        if (distSq > 0.02) {
          this.head = (this.head + 1) % this.maxPoints;
          this.count = Math.min(this.maxPoints, this.count + 1);
          this.points[this.head].copy(worldPos);
          this.sides[this.head].copy(sideVec).normalize();
          this.pointAlphas[this.head] = targetAlpha;
        }
      }
    } else if (this.count > 0) {
      let maxA = 0;
      const decay = Math.max(0, 1 - dt * 5.5);
      for (let i = 0; i < this.count; i++) {
        const ringIdx = (this.head - i + this.maxPoints) % this.maxPoints;
        this.pointAlphas[ringIdx] *= decay;
        if (this.pointAlphas[ringIdx] > maxA) maxA = this.pointAlphas[ringIdx];
      }
      if (maxA < 0.004) {
        this.reset();
        return;
      }
    }

    if (this.count < 2) {
      this.geometry.setDrawRange(0, 0);
      return;
    }

    const r = this.baseColor.r;
    const g = this.baseColor.g;
    const b = this.baseColor.b;
    const denom = this.count - 1;

    for (let i = 0; i < this.count; i++) {
      const ringIdx = (this.head - i + this.maxPoints) % this.maxPoints;
      const pt = this.points[ringIdx];
      const side = this.sides[ringIdx];
      const t = i / denom;
      const fade = 1 - t;
      const w = halfWidth * (1 - t * 0.85);
      const a = this.pointAlphas[ringIdx] * fade * fade;

      const pBase = i * 6;
      this.positions[pBase + 0] = pt.x - side.x * w;
      this.positions[pBase + 1] = pt.y - side.y * w;
      this.positions[pBase + 2] = pt.z - side.z * w;

      this.positions[pBase + 3] = pt.x + side.x * w;
      this.positions[pBase + 4] = pt.y + side.y * w;
      this.positions[pBase + 5] = pt.z + side.z * w;

      const cBase = i * 8;
      this.colors[cBase + 0] = r;
      this.colors[cBase + 1] = g;
      this.colors[cBase + 2] = b;
      this.colors[cBase + 3] = a;

      this.colors[cBase + 4] = r;
      this.colors[cBase + 5] = g;
      this.colors[cBase + 6] = b;
      this.colors[cBase + 7] = a;
    }

    this.geometry.setDrawRange(0, (this.count - 1) * 6);
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}
