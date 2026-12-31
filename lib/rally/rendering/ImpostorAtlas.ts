import * as THREE from 'three';
import { createSeededRng, heightFieldToNormalDataTexture, periodicFbm2D, periodicNoise2D, periodicRidged2D, scalarFieldToDataTexture } from './ProceduralNoise.ts';

/** Simple 32-bit multiply-shift PRNG (same algorithm as worldBuilder mulberry32). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    const t = Math.imul(a ^ (a >>> 15), 1 | a);
    return ((t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t) >>> 0 / 4294967296;
  };
}

/**
 * Shared distant LOD2 billboard impostor atlas: one tiny 256x64 CanvasTexture
 * (4 x 64x64 tiles) depicting procedural pine/broadleaf silhouettes.
 * Rendered via InstancedMesh of crossed vertical quads — never Sprite objects.
 */
export interface ImpostorAtlas {
  texture: THREE.Texture;
  material: THREE.Material;
  quadGeo: THREE.BufferGeometry;
  dispose: () => void;
}

let cachedImpostor: { atlas: ImpostorAtlas; refs: number } | null = null;

export function acquireImpostorAtlas(size: 256 | 512 = 256): ImpostorAtlas {
  if (cachedImpostor && cachedImpostor.atlas.texture.image instanceof HTMLCanvasElement) {
    cachedImpostor.refs++;
    return cachedImpostor.atlas;
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size / 4;
  const ctx = canvas.getContext('2d')!;
  const rand = mulberry32(0x1BADC0DE);

  // Tile layout: [pine silhouette][broadleaf][reed][grass tuft]
  for (let tile = 0; tile < 4; tile++) {
    const ox = tile * (size / 4);
    const cx = ox + size / 8;
    const cy = canvas.height * 0.5;

    const rand = createSeededRng(0x1BADC0DE + tile);

    if (tile === 0) {
      // Pine silhouette: narrow trunk + layered triangular boughs
      ctx.fillStyle = '#2d3a24';
      ctx.fillRect(cx - 2, cy - 10, 4, 24);
      const widths = [20, 16, 12];
      const heights = [14, 16, 14];
      for (let b = 0; b < 3; b++) {
        ctx.beginPath();
        ctx.moveTo(cx, cy - 10 - b * 16);
        ctx.lineTo(cx - widths[b] / 2, cy + heights[b] - 10 - b * 16);
        ctx.lineTo(cx + widths[b] / 2, cy + heights[b] - 10 - b * 16);
        ctx.closePath();
        ctx.fill();
      }
    } else if (tile === 1) {
      // Broadleaf: short trunk + rounded cloud canopy
      ctx.fillStyle = '#3d5a2e';
      ctx.fillRect(cx - 2, cy - 8, 4, 22);
      ctx.beginPath();
      ctx.arc(cx, cy - 12, 14, 0, Math.PI * 2);
      ctx.fill();
    } else if (tile === 2) {
      // Reed clump: thin vertical stalks
      ctx.fillStyle = '#4a5d34';
      for (let s = 0; s < 4; s++) {
        const sx = ox + size / 8 + (s - 1.5) * 8;
        ctx.fillRect(sx, cy - 14, 2, 26);
      }
    } else {
      // Grass tuft: fanning blades
      ctx.fillStyle = '#5a7832';
      for (let g = 0; g < 5; g++) {
        const a = (g / 5) * Math.PI - Math.PI / 2;
        ctx.beginPath();
        ctx.moveTo(cx, cy - 6);
        ctx.lineTo(cx + Math.cos(a) * 14, cy - 6 - Math.sin(a) * 14);
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.stroke();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.anisotropy = 4;
  texture.needsUpdate = true;

  const material = new THREE.MeshStandardMaterial({
    map: texture,
    alphaTest: 0.45,
    transparent: false,
    depthWrite: true,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
    side: THREE.DoubleSide,
  });

  const quadGeo = new THREE.PlaneGeometry(size / 4 * 0.9, canvas.height * 0.9);
  quadGeo.translate(0, quadGeo.parameters.height / 2, 0);

  const atlas: ImpostorAtlas = {
    texture,
    material,
    quadGeo,
    dispose: () => {
      texture.dispose();
      material.dispose();
      quadGeo.dispose();
    },
  };

  cachedImpostor = { atlas, refs: 1 };
  return atlas;
}

export function buildImpostorInstances(
  count: number,
  atlas: ImpostorAtlas,
  positions: { x: number; y: number; z: number }[],
  scales: number[],
  tints?: THREE.Color[]
): THREE.InstancedMesh | null {
  if (count === 0) return null;
  const inst = new THREE.InstancedMesh(atlas.quadGeo, atlas.material, count);
  inst.name = 'lod2-impostors';
  inst.castShadow = false;
  inst.receiveShadow = true;
  inst.frustumCulled = true;
  inst.computeBoundingSphere();
  const dummy = new THREE.Object3D();
  for (let i = 0; i < count; i++) {
    const p = positions[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(scales[i]);
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    if (tints && tints[i]) inst.setColorAt(i, tints[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}
