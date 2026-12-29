import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

export const RallyMotionBlurShader = {
  name: 'RallyMotionBlurShader',
  uniforms: {
    tDiffuse: { value: null },
    uSpeedBlur: { value: 0.0 },
    uChromatic: { value: 0.0 },
    uImpact: { value: 0.0 },
    uShockTime: { value: 0.0 },
  },
  vertexShader: `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
  fragmentShader: `
uniform sampler2D tDiffuse;
uniform float uSpeedBlur;
uniform float uChromatic;
uniform float uImpact;
uniform float uShockTime;
varying vec2 vUv;

void main() {
  vec2 center = vec2(0.5, 0.44);
  vec2 dir = vUv - center;
  float dist = length(dir);
  float edgeMask = smoothstep(0.18, 0.78, dist);

  // Velocity-driven radial motion blur (6 taps)
  vec2 blurStep = dir * (uSpeedBlur * edgeMask);
  vec3 acc = vec3(0.0);
  if (uSpeedBlur > 0.0004 || uImpact > 0.002) {
    float impactBoost = uImpact * 0.012 * edgeMask;
    vec2 totalDir = blurStep + dir * impactBoost;
    vec2 uvBase = vUv;
    acc += max(texture2D(tDiffuse, clamp(uvBase - totalDir * 0.45, 0.0, 1.0)).rgb, vec3(0.0));
    acc += max(texture2D(tDiffuse, clamp(uvBase - totalDir * 0.25, 0.0, 1.0)).rgb, vec3(0.0));
    acc += max(texture2D(tDiffuse, uvBase).rgb, vec3(0.0));
    acc += max(texture2D(tDiffuse, clamp(uvBase + totalDir * 0.25, 0.0, 1.0)).rgb, vec3(0.0));
    acc += max(texture2D(tDiffuse, clamp(uvBase + totalDir * 0.50, 0.0, 1.0)).rgb, vec3(0.0));
    acc += max(texture2D(tDiffuse, clamp(uvBase + totalDir * 0.75, 0.0, 1.0)).rgb, vec3(0.0));
    acc /= 6.0;
  } else {
    acc = max(texture2D(tDiffuse, vUv).rgb, vec3(0.0));
  }

  // Subtle chromatic edge fringing at high speed or impact shock
  float chrom = (uChromatic + uImpact * 0.0022) * edgeMask;
  if (chrom > 0.0002) {
    vec2 offset = dir * chrom;
    float r = max(texture2D(tDiffuse, clamp(vUv + offset, 0.0, 1.0)).r, 0.0);
    float b = max(texture2D(tDiffuse, clamp(vUv - offset, 0.0, 1.0)).b, 0.0);
    acc.r = mix(acc.r, r, 0.65);
    acc.b = mix(acc.b, b, 0.65);
  }

  // Optional brief impact shock pulse
  if (uImpact > 0.02) {
    float ring = sin((dist - uShockTime * 1.4) * 32.0) * 0.5 + 0.5;
    acc *= 1.0 + ring * uImpact * 0.08 * edgeMask;
  }

  // Clamp strictly >= 0.0 to prevent negative HalfFloat NaNs/artifacts
  gl_FragColor = vec4(max(acc, vec3(0.0)), 1.0);
}`,
};

export interface RallyPostPipeline {
  composer: EffectComposer;
  renderPass: RenderPass;
  bloomPass: UnrealBloomPass;
  motionBlurPass: ShaderPass;
  outputPass: OutputPass;
  passNames: string[];
  updateMotion: (speedKmh: number, impactShake: number, shockTimeSec: number, dt: number, isRewinding?: boolean) => void;
  resize: (width: number, height: number, pixelRatio: number) => void;
  dispose: () => void;
}

/**
 * Builds the exact linear HDR post-processing pipeline:
 * RenderPass -> UnrealBloomPass(0.90, 0.26, 0.45) -> RallyMotionBlurPass -> OutputPass.
 */
export function createPostProcessingPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  width: number,
  height: number,
  pixelRatio: number,
  samples: 4 | 0
): RallyPostPipeline {
  const gl = renderer.getContext();
  const isWebGL2 = gl instanceof WebGL2RenderingContext;
  const supportsHalfFloat =
    renderer.extensions.has('EXT_color_buffer_float') ||
    renderer.extensions.has('EXT_color_buffer_half_float');

  const rtW = Math.max(1, Math.floor(width * pixelRatio));
  const rtH = Math.max(1, Math.floor(height * pixelRatio));
  const renderTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
    type: supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: isWebGL2 && supportsHalfFloat ? samples : 0,
    depthBuffer: true,
    stencilBuffer: false,
  });

  const composer = new EffectComposer(renderer, renderTarget);
  composer.setPixelRatio(pixelRatio);
  composer.setSize(width, height);

  const renderPass = new RenderPass(scene, camera);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(Math.max(1, Math.floor(width * 0.5)), Math.max(1, Math.floor(height * 0.5))),
    0.25, // strength
    0.45, // radius
    0.90  // threshold
  );
  const motionBlurPass = new ShaderPass(RallyMotionBlurShader);
  const outputPass = new OutputPass();

  composer.addPass(renderPass);
  composer.addPass(bloomPass);
  composer.addPass(motionBlurPass);
  composer.addPass(outputPass);

  const updateMotion = (
    speedKmh: number,
    impactShake: number,
    shockTimeSec: number,
    dt: number,
    isRewinding = false
  ) => {
    const speedT = THREE.MathUtils.clamp((speedKmh - 25) / (160 - 25), 0, 1);
    const targetBlur = isRewinding ? 0.020 : speedT * speedT * 0.028;
    const targetChrom = isRewinding ? 0.0030 : speedT * 0.0038;

    motionBlurPass.uniforms.uSpeedBlur.value = THREE.MathUtils.damp(
      motionBlurPass.uniforms.uSpeedBlur.value as number,
      targetBlur,
      8.0,
      dt
    );
    motionBlurPass.uniforms.uChromatic.value = THREE.MathUtils.damp(
      motionBlurPass.uniforms.uChromatic.value as number,
      targetChrom,
      8.0,
      dt
    );
    motionBlurPass.uniforms.uImpact.value = THREE.MathUtils.clamp(impactShake / 0.85, 0, 1);
    motionBlurPass.uniforms.uShockTime.value = shockTimeSec;
  };

  const resize = (w: number, h: number, pr: number) => {
    const cw = Math.max(1, w);
    const ch = Math.max(1, h);
    renderer.setPixelRatio(pr);
    renderer.setSize(cw, ch);
    composer.setPixelRatio(pr);
    composer.setSize(cw, ch);
    bloomPass.resolution.set(Math.max(1, Math.floor(cw * 0.5)), Math.max(1, Math.floor(ch * 0.5)));
  };

  const dispose = () => {
    renderPass.dispose();
    bloomPass.dispose();
    motionBlurPass.dispose();
    outputPass.dispose();
    renderTarget.dispose();
    composer.dispose();
  };

  return {
    composer,
    renderPass,
    bloomPass,
    motionBlurPass,
    outputPass,
    passNames: ['RenderPass', 'UnrealBloomPass', 'RallyMotionBlurPass', 'OutputPass'],
    updateMotion,
    resize,
    dispose,
  };
}
