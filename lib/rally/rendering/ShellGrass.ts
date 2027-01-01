import * as THREE from 'three';
import type { GraphicsTierConfig } from './types';

/**
 * Legacy shell-grass module replaced by solid curved 3D instanced grass blades
 * (`InstancedBladeField.ts`). Zero fragment `discard` shell layers are created or mounted.
 */

export const TIRE_TRAIL_LENGTH = 24;
export const TIRE_TRAIL_STAMP_DIST_M = 0.25;
export const TIRE_TRAIL_RECOVER_SEC = 5.0;

export interface TireTrailSample {
  x: number;
  z: number;
  pressure: number;
  age: number;
}

export interface ShellGrassUniforms {
  uTime: { value: number };
  uCarPos: { value: THREE.Vector3 };
  uSunDir: { value: THREE.Vector3 };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uTireTrail: { value: THREE.Vector4[] };
  uHasTireTrail: { value: number };
}

function createInitialTireTrailUniforms(): THREE.Vector4[] {
  const arr: THREE.Vector4[] = [];
  for (let i = 0; i < TIRE_TRAIL_LENGTH; i++) {
    arr.push(new THREE.Vector4(0, 0, 0, 99.0));
  }
  return arr;
}

function createInitialTireTrailSamples(): TireTrailSample[] {
  const arr: TireTrailSample[] = [];
  for (let i = 0; i < TIRE_TRAIL_LENGTH; i++) {
    arr.push({ x: 0, z: 0, pressure: 0, age: 99.0 });
  }
  return arr;
}

export const shellGrassUniforms: ShellGrassUniforms = {
  uTime: { value: 0 },
  uCarPos: { value: new THREE.Vector3() },
  uSunDir: { value: new THREE.Vector3(0.62, 0.56, -0.55).normalize() },
  uFogColor: { value: new THREE.Color(0xc2cdc3) },
  uFogDensity: { value: 0.0022 },
  uTireTrail: { value: createInitialTireTrailUniforms() },
  uHasTireTrail: { value: 0 },
};

export const tireTrailSamples: TireTrailSample[] = createInitialTireTrailSamples();

export function resetGrassTireTrail(samples: TireTrailSample[] = tireTrailSamples): void {
  shellGrassUniforms.uHasTireTrail.value = 0;
  const trailVecs = shellGrassUniforms.uTireTrail.value;
  for (let i = 0; i < samples.length; i++) {
    samples[i].x = 0;
    samples[i].z = 0;
    samples[i].pressure = 0;
    samples[i].age = 99.0;
    if (trailVecs[i]) {
      trailVecs[i].set(0, 0, 0, 99.0);
    }
  }
}

export function updateGrassTireTrail(): void {
  // No-op: replaced by InstancedBladeField tire trail ring buffer.
}

export interface ShellGrassOptions {
  roadClearanceM?: number;
  fadeStartM?: number;
  cullDistanceM?: number;
}

export function resolveShellGrassLayerCount(_tierCfg?: GraphicsTierConfig): number {
  void _tierCfg;
  return 0;
}

export function createShellGrassLayers(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'shell-grass-disabled';
  group.userData.shellMaterials = [];
  group.userData.layerCount = 0;
  return group;
}

export function disposeShellGrass(_group: THREE.Group | null | undefined): void {
  void _group;
}
