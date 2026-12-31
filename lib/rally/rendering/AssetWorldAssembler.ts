import * as THREE from 'three';
import type { ResourceTracker } from './ResourceTracker.ts';
import type { EnvironmentAssetLibrary, EnvironmentAssetRole, EnvironmentAssetPrototype } from './EnvironmentAssetLibrary.ts';
import type { GraphicsQualityMode } from './types.ts';
import type { EnvironmentAssetPlacement, WorldBuildContext } from './WorldBuildContext.ts';

export interface AssetWorldAssemblyResult {
  root: THREE.Group;
  placementCounts: Record<EnvironmentAssetRole, number>;
  instancedMeshCount: number;
}

interface PrototypeBatch {
  prototype: EnvironmentAssetPrototype;
  placements: EnvironmentAssetPlacement[];
}

/** Instantiates immutable library geometry into disposable, per-stage transform buffers. */
export class AssetWorldAssembler {
  private normalizedDirtMap: THREE.Texture | null = null;

  private getNormalizedDirtMap(srcMap: THREE.Texture | null): THREE.Texture | null {
    if (!srcMap || !srcMap.image) return srcMap;
    if (this.normalizedDirtMap) return this.normalizedDirtMap;
    if (typeof document === 'undefined') return srcMap;
    const img = srcMap.image as HTMLImageElement | HTMLCanvasElement | ImageBitmap;
    const w = Math.min(1024, img.width || 512);
    const h = Math.min(1024, img.height || 512);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return srcMap;
    ctx.drawImage(img as CanvasImageSource, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const d = imgData.data;
    let sr = 0, sg = 0, sb = 0;
    const n = w * h;
    for (let i = 0; i < d.length; i += 4) {
      sr += d[i]; sg += d[i + 1]; sb += d[i + 2];
    }
    const mr = Math.max(1, sr / n), mg = Math.max(1, sg / n), mb = Math.max(1, sb / n);
    const target = 215;
    const kr = target / mr, kg = target / mg, kb = target / mb;
    for (let i = 0; i < d.length; i += 4) {
      d[i] = Math.min(255, Math.round(d[i] * kr));
      d[i + 1] = Math.min(255, Math.round(d[i + 1] * kg));
      d[i + 2] = Math.min(255, Math.round(d[i + 2] * kb));
    }
    ctx.putImageData(imgData, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = srcMap.wrapS;
    tex.wrapT = srcMap.wrapT;
    tex.repeat.copy(srcMap.repeat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    this.normalizedDirtMap = tex;
    return tex;
  }

  applyDirtPbr(
    material: THREE.MeshStandardMaterial,
    library: EnvironmentAssetLibrary,
    tintHex: number,
    geometry?: THREE.BufferGeometry
  ): void {
    const dirt = library.dirtMaterial;
    if (!dirt) throw new Error('The loaded environment library has no dirt PBR material.');
    material.map = this.getNormalizedDirtMap(dirt.map);
    material.normalMap = dirt.normalMap;
    material.roughnessMap = dirt.roughnessMap;
    material.aoMap = dirt.aoMap;
    if (material.normalMap) material.normalMap.colorSpace = THREE.NoColorSpace;
    if (material.roughnessMap) material.roughnessMap.colorSpace = THREE.NoColorSpace;
    if (material.aoMap) {
      material.aoMap.colorSpace = THREE.NoColorSpace;
      material.aoMapIntensity = Math.min(0.45, material.aoMapIntensity ?? 0.45);
    }
    material.color.setHex(tintHex);
    material.metalness = 0;
    material.roughness = 1;
    material.normalScale.setScalar(Math.min(0.42, dirt.normalScale.x));
    if (material.aoMap && geometry && !geometry.getAttribute('uv1') && geometry.getAttribute('uv')) {
      geometry.setAttribute('uv1', geometry.getAttribute('uv').clone());
    }
    material.needsUpdate = true;
  }

  assembleWorld(
    context: WorldBuildContext,
    library: EnvironmentAssetLibrary,
    quality: GraphicsQualityMode,
    stageSceneTracker: ResourceTracker,
    heightProvider?: { heightAt: (x: number, z: number, fallback: number) => number | undefined }
  ): AssetWorldAssemblyResult {
    const root = new THREE.Group();
    root.name = `asset-world:${context.sourceId}`;
    const placementCounts: Record<EnvironmentAssetRole, number> = {
      pine: 0,
      broadleaf: 0,
      shrub: 0,
      grass: 0,
      rock: 0,
      prop: 0,
    };
    const batches = new Map<string, PrototypeBatch>();
    const placements = context.assetPlacements ?? [];

    for (let i = 0; i < placements.length; i++) {
      const placement = placements[i];
      placementCounts[placement.role]++;
      const variant = placement.variant ?? i;
      const prototype = library.getPrototype(placement.role, variant);
      let batch = batches.get(prototype.id);
      if (!batch) {
        batch = { prototype, placements: [] };
        batches.set(prototype.id, batch);
      }
      batch.placements.push(placement);
    }

    const dummy = new THREE.Object3D();
    const instanceColor = new THREE.Color();
    let instancedMeshCount = 0;
    for (const batch of batches.values()) {
      for (let partIndex = 0; partIndex < batch.prototype.parts.length; partIndex++) {
        const part = batch.prototype.parts[partIndex];
        const instances = new THREE.InstancedMesh(part.geometry, part.material, batch.placements.length);
        instances.name = `asset:${batch.prototype.id}:part-${partIndex}`;
        instances.castShadow = quality === 'HIGH_DETAIL';
        instances.receiveShadow = true;
        instances.frustumCulled = true;
        if (part.isFoliageCutout) {
          const primaryMat = (Array.isArray(part.material) ? part.material[0] : part.material) as THREE.MeshStandardMaterial;
          if (primaryMat) {
            const depthMat = new THREE.MeshDepthMaterial({
              depthPacking: THREE.RGBADepthPacking,
              map: primaryMat.map ?? undefined,
              alphaMap: primaryMat.alphaMap ?? undefined,
              alphaTest: 0.32,
            });
            instances.customDepthMaterial = depthMat;
            stageSceneTracker.track({ dispose: () => depthMat.dispose() });
          }
        }
        for (let i = 0; i < batch.placements.length; i++) {
          const placement = batch.placements[i];
          const y = heightProvider ? (heightProvider.heightAt(placement.x, placement.z, placement.y) ?? placement.y) : placement.y;
          dummy.position.set(placement.x, y, placement.z);
          dummy.rotation.set(placement.tiltX ?? 0, placement.headingRad, placement.tiltZ ?? 0);
          dummy.scale.set(
            placement.scaleX ?? placement.scale,
            placement.scaleY ?? placement.scale,
            placement.scaleZ ?? placement.scale
          );
          dummy.updateMatrix();
          instances.setMatrixAt(i, dummy.matrix);
          if (placement.tintHex !== undefined) {
            instanceColor.setHex(placement.tintHex);
            instances.setColorAt(i, instanceColor);
          }
          if (placement.castsShadow === false) instances.castShadow = false;
        }
        instances.instanceMatrix.needsUpdate = true;
        if (instances.instanceColor) instances.instanceColor.needsUpdate = true;
        root.add(instances);
        stageSceneTracker.track({ dispose: () => instances.dispose() });
        instancedMeshCount++;
      }
    }

    console.info('[AssetWorldAssembler]', JSON.stringify({
      sourceKind: context.sourceKind,
      mapDataset: context.mapDataset,
      graphicsQuality: quality,
      reloadedGlbCountOnStageSwitch: 0,
      loadedAssetFilesCount: library.counts.files,
      failedOrMissingFiles: library.counts.missingFiles,
      proceduralFallbackMeshesActive: 0,
      roleCounts: placementCounts,
      instancedMeshCount,
    }));

    return { root, placementCounts, instancedMeshCount };
  }
}

export const assetWorldAssembler = new AssetWorldAssembler();
