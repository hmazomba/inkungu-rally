import * as THREE from 'three';
import type { RallyTrack } from './trackSpline.ts';
import {
  createRealisticWaterSystem,
  type RealisticWaterSystem,
  type RealisticWaterUniforms,
  type WaterQualityTier,
} from './rendering/RealisticWaterSystem.ts';

export type { RealisticWaterSystem, RealisticWaterUniforms, WaterQualityTier };

export interface FordWaterOptions {
  waterTier?: WaterQualityTier;
  viewportW?: number;
  viewportH?: number;
  skyHorizonHex?: number;
  skyZenithHex?: number;
  sunColorHex?: number;
  sunDirection?: readonly [number, number, number];
}

export interface FordWaterUniforms extends RealisticWaterUniforms {
  /** Legacy alias kept for downstream consumers expecting a single sky tint color. */
  uSkyReflect: { value: THREE.Color };
  /** Legacy alias kept for downstream consumers reading shallow tint. */
  uShallowColor: { value: THREE.Color };
  /** Legacy alias kept for downstream consumers reading deep tint. */
  uDeepColor: { value: THREE.Color };
}

export interface FordWater {
  group: THREE.Group;
  geometry: THREE.BufferGeometry;
  material: THREE.ShaderMaterial;
  mesh: THREE.Mesh;
  uniforms: FordWaterUniforms;
  waterSystem: RealisticWaterSystem;
  waterTier: WaterQualityTier;
  vertexCount: number;
  maxDepth: number;
  timeUniform: { value: number };
  addWaterRipple: (x: number, z: number, strength: number) => void;
  resetWaterRipples: () => void;
  getWaterDepthAt: (x: number, z: number) => number;
  resize: (width: number, height: number) => void;
  updateOffscreenPasses: RealisticWaterSystem['updateOffscreenPasses'];
  getDiagnostics: RealisticWaterSystem['getDiagnostics'];
  disposeWaterSystem: () => void;
}

/**
 * Bridges legacy `createFordWater(track)` callers onto the unified
 * `RealisticWaterSystem` (Gerstner displacement, depth-safe refraction,
 * Beer-Lambert absorption, RGB caustics, half-res planar reflections,
 * normalized GGX specular, and lacy domain-warped foam).
 */
export function createFordWater(track: RallyTrack, options: FordWaterOptions = {}): FordWater {
  const waterSystem = createRealisticWaterSystem(track, options);
  const uniforms = waterSystem.uniforms as FordWaterUniforms;
  uniforms.uSkyReflect = uniforms.uSkyHorizon;
  uniforms.uShallowColor = uniforms.uShallowSilt;
  uniforms.uDeepColor = uniforms.uDeepScatter;

  return {
    group: waterSystem.group,
    geometry: waterSystem.geometry,
    material: waterSystem.material,
    mesh: waterSystem.mesh,
    uniforms,
    waterSystem,
    waterTier: waterSystem.waterTier,
    vertexCount: waterSystem.vertexCount,
    maxDepth: waterSystem.maxDepth,
    timeUniform: waterSystem.timeUniform,
    addWaterRipple: waterSystem.addWaterRipple,
    resetWaterRipples: waterSystem.resetWaterRipples,
    getWaterDepthAt: waterSystem.getWaterDepthAt,
    resize: waterSystem.resize,
    updateOffscreenPasses: waterSystem.updateOffscreenPasses,
    getDiagnostics: waterSystem.getDiagnostics,
    disposeWaterSystem: waterSystem.disposeWaterSystem,
  };
}