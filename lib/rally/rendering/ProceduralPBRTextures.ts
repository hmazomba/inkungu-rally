import * as THREE from 'three';
import {
  createSeededRng,
  heightFieldToNormalDataTexture,
  periodicFbm2D,
  periodicNoise2D,
  periodicRidged2D,
  scalarFieldToDataTexture,
} from './ProceduralNoise.ts';
import { BIOME_PROFILES, type BiomeProfile } from './BiomeProfiles.ts';

export interface PBRTextureSet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  aoMap: THREE.Texture;
  dispose: () => void;
}

export interface KatbergPBRLibrary {
  road: PBRTextureSet;
  forestFloor: PBRTextureSet;
  pineBark: PBRTextureSet;
  doleriteRock: PBRTextureSet;
  oilDrum: PBRTextureSet;
  katbergSign: PBRTextureSet;
  startMarkings: THREE.CanvasTexture;
  finishMarkings: THREE.CanvasTexture;
  spruceBranchCard: THREE.CanvasTexture;
  fernFrondCard: THREE.CanvasTexture;
  grassBladeCard: THREE.CanvasTexture;
  setCount: number;
  dispose: () => void;
}

function finalizeColorDataTexture(
  rgba: Uint8Array,
  size: number,
  wrapS: THREE.Wrapping,
  wrapT: THREE.Wrapping,
  anisotropy: number
): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function finalizeCanvasTexture(
  canvas: HTMLCanvasElement,
  isColor: boolean,
  wrapS: THREE.Wrapping,
  wrapT: THREE.Wrapping,
  anisotropy: number
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrapS;
  tex.wrapT = wrapT;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0 || 1e-5)));
  return t * t * (3 - 2 * t);
}

/**
 * 1. Fine Crushed Gravel / Clay Road PBR Set (1024px HIGH / 512px STANDARD):
 * - ZERO oversized blister bumps (pure fine 1-3px grit chips, max ~8%)
 * - Compacted darker tyre ruts at u = 0.31 & u = 0.69 (roughness ~0.55-0.62)
 * - Rough loose crown & shoulders (roughness ~0.92-0.96), feathered outer 12% verge
 * - Subtle Sobel normal strength (1.35) so grazing sunlight never turns into bubble glare
 */
function buildRoadSet(
  size: number,
  anisotropy: number,
  seed: number,
  biome: BiomeProfile
): PBRTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);
  const rand = createSeededRng(seed + 101);

  const [bR, bG, bB] = biome.road.baseRgb;
  const [rutR, rutG, rutB] = biome.road.rutRgb;
  const [shR, shG, shB] = biome.road.shoulderRgb;
  const [mR, mG, mB] = biome.road.vergeMossRgb;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      const wobble = (periodicFbm2D(u, v, 3, 3, 2, seed + 17) - 0.5) * 0.028;
      const dRutL = Math.abs(u + wobble - 0.31);
      const dRutR = Math.abs(u - wobble * 0.85 - 0.69);
      const rutMask = Math.max(
        1 - smoothstep(0.02, 0.11, dRutL),
        1 - smoothstep(0.02, 0.11, dRutR)
      );

      const edgeDist = Math.min(u, 1 - u);
      const shoulderMask = 1 - smoothstep(0.0, 0.16, edgeDist);
      const mossMask =
        (1 - smoothstep(0.0, 0.12, edgeDist)) *
        smoothstep(0.46, 0.82, periodicFbm2D(u, v, 6, 6, 3, seed + 33));

      // Fine multi-scale grain (NO low-freq ridged blobs!)
      const macro = periodicFbm2D(u, v, 4, 6, 3, seed + 51);
      const streaks = periodicFbm2D(u, v, 18, 4, 2, seed + 73);
      const fine = periodicNoise2D(u * 128, v * 128, 128, 128, seed + 113);
      const micro = periodicNoise2D(u * 256, v * 256, 256, 256, seed + 149);

      let r = bR + (macro - 0.5) * 20 + (streaks - 0.5) * 14 + (fine - 0.5) * 18 + (micro - 0.5) * 12;
      let g = bG + (macro - 0.5) * 17 + (streaks - 0.5) * 11 + (fine - 0.5) * 16 + (micro - 0.5) * 10;
      let b = bB + (macro - 0.5) * 14 + (streaks - 0.5) * 9 + (fine - 0.5) * 14 + (micro - 0.5) * 9;

      // Compacted wheel ruts
      r = r * (1 - rutMask * 0.42) + rutR * (rutMask * 0.42);
      g = g * (1 - rutMask * 0.42) + rutG * (rutMask * 0.42);
      b = b * (1 - rutMask * 0.42) + rutB * (rutMask * 0.42);

      // Soft warm dust shoulders (no baked green stripe so transparent feather reveals real grass)
      r = r * (1 - shoulderMask * 0.22) + shR * (shoulderMask * 0.22);
      g = g * (1 - shoulderMask * 0.22) + shG * (shoulderMask * 0.22);
      b = b * (1 - shoulderMask * 0.22) + shB * (shoulderMask * 0.22);
      void mR;
      void mG;
      void mB;
      void mossMask;

      const off = idx * 4;
      albedo[off] = clampByte(r);
      albedo[off + 1] = clampByte(g);
      albedo[off + 2] = clampByte(b);
      albedo[off + 3] = 255;

      // Subtle smooth heightfield for fine grit (no big blisters)
      heights[idx] = Math.max(
        0,
        Math.min(
          1,
          0.54 - rutMask * 0.14 + (macro - 0.5) * 0.08 + (fine - 0.5) * 0.18 + (micro - 0.5) * 0.14 + shoulderMask * 0.06
        )
      );

      rough[idx] = Math.max(
        0.42,
        Math.min(
          0.99,
          biome.road.roughnessShoulder -
            rutMask * (biome.road.roughnessShoulder - biome.road.roughnessRut) +
            (fine - 0.5) * 0.05
        )
      );

      ao[idx] = Math.max(0.58, Math.min(1.0, 0.94 - rutMask * 0.16 - shoulderMask * 0.08 - (1 - micro) * 0.06));
    }
  }

  // Stamp crisp 1-3px multi-tone grit chips (max ~8% density across surface)
  const chipCount = Math.min(Math.round(size * size * 0.045), 48000);
  const chipPalette: readonly [number, number, number, number][] = [
    [188, 174, 152, 0.72], // pale quartz
    [152, 134, 112, 0.62], // warm sandstone
    [118, 108, 96, 0.42],  // grey slate
    [164, 128, 90, 0.58],  // ochre grit
  ];
  for (let i = 0; i < chipCount; i++) {
    const cx = Math.floor(rand() * size);
    const cy = Math.floor(rand() * size);
    const rad = rand() < 0.82 ? 0 : rand() < 0.96 ? 1 : 2;
    const tone = chipPalette[Math.floor(rand() * chipPalette.length)];
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad + 0.5) continue;
        const px = (cx + dx + size) % size;
        const py = (cy + dy + size) % size;
        const idx = py * size + px;
        const off = idx * 4;
        albedo[off] = clampByte(albedo[off] * 0.45 + tone[0] * 0.55);
        albedo[off + 1] = clampByte(albedo[off + 1] * 0.45 + tone[1] * 0.55);
        albedo[off + 2] = clampByte(albedo[off + 2] * 0.45 + tone[2] * 0.55);
        heights[idx] = heights[idx] * 0.65 + tone[3] * 0.35;
      }
    }
  }

  const map = finalizeColorDataTexture(albedo, size, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping, anisotropy);
  const normalMap = heightFieldToNormalDataTexture(heights, size, 1.35, THREE.RepeatWrapping, anisotropy, false, true);
  normalMap.wrapS = THREE.ClampToEdgeWrapping;
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.wrapS = THREE.ClampToEdgeWrapping;
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 2. Neutral-Bright Terrain Detail Carrier (mean RGB ~206, 1024px HIGH / 512px STANDARD).
 * Designed to be multiplied by calibrated sRGB biome vertexColors with ZERO double-darkening!
 */
function buildNeutralTerrainDetailSet(size: number, anisotropy: number, seed: number, meanByte = 206): PBRTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);
  const rand = createSeededRng(seed + 211);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const macro = periodicFbm2D(u, v, 4, 4, 3, seed + 223);
      const clump = periodicFbm2D(u, v, 10, 10, 3, seed + 239);
      const detail = periodicNoise2D(u * 96, v * 96, 96, 96, seed + 251);

      // Neutral-bright value carrier (mean ~206) with flattened low-frequency macro/clump variance
      // so tile corners never show square blotches; large-scale variation comes from world-space GLSL fBm.
      const luma = meanByte + (macro - 0.5) * 5 + (clump - 0.5) * 6 + (detail - 0.5) * 16;
      const off = idx * 4;
      const clampNeutral = (val: number) => clampByte(Math.max(meanByte - 14, Math.min(meanByte + 14, val)));
      albedo[off] = clampNeutral(luma + (clump - 0.5) * 3);
      albedo[off + 1] = clampNeutral(luma + (macro - 0.5) * 3);
      albedo[off + 2] = clampNeutral(luma - 2 + (detail - 0.5) * 4);
      albedo[off + 3] = 255;

      heights[idx] = Math.max(0, Math.min(1, 0.5 + (macro - 0.5) * 0.05 + (clump - 0.5) * 0.09 + (detail - 0.5) * 0.20));
      rough[idx] = Math.max(0.86, Math.min(0.99, 0.94 + (detail - 0.5) * 0.05));
      ao[idx] = Math.max(0.80, Math.min(0.98, 0.90 + (macro - 0.5) * 0.04 + (clump - 0.5) * 0.04 - (1 - detail) * 0.06));
    }
  }

  // Fine fallen pine needles / grass straw strokes (subtle micro-grain around neutral-bright)
  const strokes = Math.min(Math.round(size * 12), 12000);
  for (let i = 0; i < strokes; i++) {
    let x = rand() * size;
    let y = rand() * size;
    const ang = rand() * Math.PI * 2;
    const len = 3 + rand() * 7;
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    const bright = rand() > 0.45 ? meanByte + 12 : meanByte - 14;
    for (let s = 0; s < len; s++) {
      const px = ((Math.round(x) % size) + size) % size;
      const py = ((Math.round(y) % size) + size) % size;
      const idx = py * size + px;
      const off = idx * 4;
      albedo[off] = clampByte(albedo[off] * 0.76 + bright * 0.24);
      albedo[off + 1] = clampByte(albedo[off + 1] * 0.76 + bright * 0.24);
      albedo[off + 2] = clampByte(albedo[off + 2] * 0.76 + (bright - 4) * 0.24);
      heights[idx] = Math.min(1, heights[idx] + 0.06);
      x += dx;
      y += dy;
    }
  }

  const map = finalizeColorDataTexture(albedo, size, THREE.RepeatWrapping, THREE.RepeatWrapping, anisotropy);
  const normalMap = heightFieldToNormalDataTexture(heights, size, 1.4, THREE.RepeatWrapping, anisotropy);
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 3. Furrowed Pine Bark (512px HIGH / 256px STANDARD).
 */
function buildPineBarkSet(size: number, anisotropy: number, seed: number): PBRTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const warp = (periodicFbm2D(u, v, 4, 2, 3, seed + 307) - 0.5) * 0.08;
      const furrow = periodicRidged2D(u + warp, v, 14, 4, 4, seed + 317);
      const flake = periodicFbm2D(u, v, 10, 6, 3, seed + 331);
      const mossLichen = smoothstep(0.68, 0.88, periodicFbm2D(u, v, 5, 5, 3, seed + 349)) * smoothstep(0.25, 0.65, furrow);

      let r = 68 + furrow * 78 + (flake - 0.5) * 18;
      let g = 48 + furrow * 54 + (flake - 0.5) * 14;
      let b = 34 + furrow * 34 + (flake - 0.5) * 10;

      r = r * (1 - mossLichen * 0.45) + 84 * (mossLichen * 0.45);
      g = g * (1 - mossLichen * 0.45) + 106 * (mossLichen * 0.45);
      b = b * (1 - mossLichen * 0.45) + 58 * (mossLichen * 0.45);

      const off = idx * 4;
      albedo[off] = clampByte(r);
      albedo[off + 1] = clampByte(g);
      albedo[off + 2] = clampByte(b);
      albedo[off + 3] = 255;

      heights[idx] = Math.max(0, Math.min(1, furrow * 0.8 + flake * 0.2));
      rough[idx] = Math.max(0.82, Math.min(0.99, 0.96 - furrow * 0.08));
      ao[idx] = Math.max(0.45, Math.min(1.0, 0.52 + furrow * 0.46));
    }
  }

  const map = finalizeColorDataTexture(albedo, size, THREE.RepeatWrapping, THREE.RepeatWrapping, anisotropy);
  const normalMap = heightFieldToNormalDataTexture(heights, size, 2.8, THREE.RepeatWrapping, anisotropy);
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 4. Neutral-Bright Stratified Dolerite Rock Detail Carrier (mean RGB ~190-218).
 * Paired with calibrated slate/moss vertex colors so boulders NEVER crush black!
 */
function buildDoleriteRockSet(size: number, anisotropy: number, seed: number): PBRTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const ridge = periodicRidged2D(u, v, 6, 8, 3, seed + 409);
      const strata = 0.5 + 0.5 * Math.sin((v * 9.0 + periodicFbm2D(u, v, 3, 3, 2, seed + 421) * 1.4) * Math.PI * 2);
      const grit = periodicNoise2D(u * 80, v * 80, 80, 80, seed + 433);

      const base = 178 + ridge * 30 + strata * 16 + (grit - 0.5) * 18;
      const off = idx * 4;
      albedo[off] = clampByte(base + 2);
      albedo[off + 1] = clampByte(base + 1);
      albedo[off + 2] = clampByte(base - 2);
      albedo[off + 3] = 255;

      heights[idx] = Math.max(0, Math.min(1, ridge * 0.55 + strata * 0.25 + grit * 0.2));
      rough[idx] = Math.max(0.76, Math.min(0.98, 0.86 + (grit - 0.5) * 0.08));
      ao[idx] = Math.max(0.56, Math.min(1.0, 0.62 + ridge * 0.34 + strata * 0.04));
    }
  }

  const map = finalizeColorDataTexture(albedo, size, THREE.RepeatWrapping, THREE.RepeatWrapping, anisotropy);
  const normalMap = heightFieldToNormalDataTexture(heights, size, 2.2, THREE.RepeatWrapping, anisotropy);
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 5. Rusted Red Steel Oil Drum (legacy direct texture for non-trim fallback).
 */
function buildOilDrumSet(size: number, anisotropy: number, seed: number): PBRTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const ribA = Math.exp(-Math.pow((v - 0.33) / 0.025, 2));
    const ribB = Math.exp(-Math.pow((v - 0.67) / 0.025, 2));
    const rim = Math.max(1 - smoothstep(0.0, 0.04, v), 1 - smoothstep(0.0, 0.04, 1 - v));
    const rib = Math.min(1, ribA + ribB + rim);

    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const rustNoise = periodicFbm2D(u, v, 6, 6, 3, seed + 521);
      const streak = periodicFbm2D(u, v, 16, 3, 2, seed + 541);
      const rustMask = smoothstep(0.46, 0.72, rustNoise * 0.7 + streak * 0.3 + rim * 0.28 + rib * 0.12);

      const band = smoothstep(0.44, 0.448, v) * (1 - smoothstep(0.552, 0.56, v));
      const bandPaint = band * (1 - rustMask * 0.65);

      let r = (162 + (streak - 0.5) * 18) * (1 - rustMask) + (96 + (rustNoise - 0.5) * 28) * rustMask;
      let g = (46 + (streak - 0.5) * 10) * (1 - rustMask) + (48 + (rustNoise - 0.5) * 16) * rustMask;
      let b = (34 + (streak - 0.5) * 8) * (1 - rustMask) + (28 + (rustNoise - 0.5) * 10) * rustMask;
      r = r * (1 - bandPaint * 0.72) + 216 * (bandPaint * 0.72);
      g = g * (1 - bandPaint * 0.72) + 206 * (bandPaint * 0.72);
      b = b * (1 - bandPaint * 0.72) + 188 * (bandPaint * 0.72);

      const off = idx * 4;
      albedo[off] = clampByte(r);
      albedo[off + 1] = clampByte(g);
      albedo[off + 2] = clampByte(b);
      albedo[off + 3] = 255;

      heights[idx] = Math.max(0, Math.min(1, 0.35 + rib * 0.55 + rustMask * 0.08));
      rough[idx] = Math.max(0.44, Math.min(0.94, 0.46 + rustMask * 0.44));
      ao[idx] = Math.max(0.52, Math.min(1.0, 0.94 - Math.abs(rib - 0.4) * 0.2 - rustMask * 0.14));
    }
  }

  const map = finalizeColorDataTexture(albedo, size, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping, anisotropy);
  const normalMap = heightFieldToNormalDataTexture(heights, size, 2.2, THREE.RepeatWrapping, anisotropy);
  normalMap.wrapT = THREE.ClampToEdgeWrapping;
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.wrapT = THREE.ClampToEdgeWrapping;
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 6. Weathered Timber Banner Sign (512x128).
 */
function buildBannerSignSet(label: string, accentHex: string, anisotropy: number, seed: number): PBRTextureSet {
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRng(seed + 601);

  ctx.fillStyle = '#1f1914';
  ctx.fillRect(0, 0, w, h);
  for (let y = 0; y < h; y++) {
    const grain = Math.sin(y * 0.31) * 6 + (rand() - 0.5) * 10;
    const base = Math.round(32 + grain);
    ctx.fillStyle = `rgb(${base + 6},${base},${Math.max(0, base - 6)})`;
    ctx.fillRect(0, y, w, 1);
  }
  ctx.fillStyle = 'rgba(10,8,6,0.75)';
  ctx.fillRect(0, 62, w, 3);

  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, w, 14);
  ctx.fillRect(0, h - 14, w, 14);
  for (let i = 0; i < 65; i++) {
    const cx = rand() * w;
    const cy = rand() < 0.5 ? rand() * 14 : h - 14 + rand() * 14;
    ctx.fillStyle = 'rgba(28,22,18,0.65)';
    ctx.fillRect(cx, cy, 2 + rand() * 9, 2 + rand() * 5);
  }

  ctx.fillStyle = '#f2eadc';
  ctx.font = 'bold 39px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, w / 2, h / 2 + 1);

  for (let i = 0; i < 200; i++) {
    ctx.fillStyle = `rgba(38,28,18,${0.12 + rand() * 0.25})`;
    ctx.fillRect(rand() * w, rand() * h, 1 + rand() * 4, 1 + rand() * 2);
  }

  const map = finalizeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, anisotropy);

  const nSize = 128;
  const heights = new Float32Array(nSize * nSize);
  const rough = new Float32Array(nSize * nSize);
  const ao = new Float32Array(nSize * nSize);
  for (let y = 0; y < nSize; y++) {
    const v = y / nSize;
    for (let x = 0; x < nSize; x++) {
      const u = x / nSize;
      const idx = y * nSize + x;
      const grain = periodicFbm2D(u, v, 3, 18, 2, seed + 617);
      const seam = Math.abs(v - 0.5) < 0.02 ? 0.35 : 0;
      heights[idx] = Math.max(0, Math.min(1, grain - seam));
      rough[idx] = Math.max(0.68, Math.min(0.95, 0.8 + (grain - 0.5) * 0.16));
      ao[idx] = Math.max(0.55, Math.min(1.0, 0.94 - seam * 0.8));
    }
  }
  const normalMap = heightFieldToNormalDataTexture(heights, nSize, 1.8, THREE.RepeatWrapping, anisotropy);
  const roughnessMap = scalarFieldToDataTexture(rough, nSize, THREE.RepeatWrapping, anisotropy);
  const aoMap = scalarFieldToDataTexture(ao, nSize, THREE.RepeatWrapping, anisotropy);
  aoMap.channel = 0;

  return {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
    },
  };
}

/**
 * 7. Noise-eroded checkered START/FINISH road strip (rut wear at u=0.31 & 0.69).
 */
function buildErodedRoadMarking(
  label: 'START' | 'FINISH',
  anisotropy: number,
  seed: number
): THREE.CanvasTexture {
  const w = 512;
  const h = 192;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRng(seed + (label === 'START' ? 701 : 733));
  ctx.clearRect(0, 0, w, h);

  const cols = 16;
  const cellW = w / cols;
  const rowH = 26;
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? 'rgba(244,240,228,0.88)' : 'rgba(24,20,16,0.78)';
      ctx.fillRect(c * cellW, r * rowH + 6, cellW, rowH);
    }
  }

  ctx.fillStyle = label === 'START' ? 'rgba(224,168,46,0.9)' : 'rgba(176,58,46,0.9)';
  ctx.fillRect(0, 62, w, 10);

  ctx.fillStyle = 'rgba(244,240,228,0.92)';
  ctx.font = '900 76px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, w / 2, 130);

  ctx.globalCompositeOperation = 'destination-out';
  for (const rutU of [0.31, 0.69]) {
    const grad = ctx.createLinearGradient((rutU - 0.1) * w, 0, (rutU + 0.1) * w, 0);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0.52)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect((rutU - 0.1) * w, 0, 0.2 * w, h);
  }
  for (let i = 0; i < 1600; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.25 + rand() * 0.65})`;
    ctx.fillRect(rand() * w, rand() * h, 0.8 + rand() * 3.4, 0.8 + rand() * 3.4);
  }
  ctx.globalCompositeOperation = 'source-over';

  return finalizeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, anisotropy);
}

/**
 * 8. 512x512 Alpha-Tested Spruce/Pine Branch Card (used for branched conifer crowns + dappled shadows).
 */
function buildSpruceBranchCard(anisotropy: number, seed: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRng(seed + 811);
  ctx.clearRect(0, 0, S, S);

  // Central woody stem (base at bottom y=S -> tip at top y=24)
  ctx.strokeStyle = '#5a412d';
  ctx.lineCap = 'round';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo(S * 0.5, S - 6);
  ctx.quadraticCurveTo(S * 0.5 + 4, S * 0.55, S * 0.5, 32);
  ctx.stroke();

  // Layered side twigs radiating outward (wider at base, tapering to pointed bough tip)
  const twigRows = 13;
  for (let r = 0; r < twigRows; r++) {
    const t = r / (twigRows - 1); // 0 = base, 1 = tip
    const baseY = S - 28 - t * (S - 72);
    const maxReach = (1 - Math.pow(t, 1.35)) * 210 + 28;
    for (const side of [-1, 1]) {
      const reach = maxReach * (0.86 + rand() * 0.26);
      const tipX = S * 0.5 + side * reach;
      const tipY = baseY - 22 - (1 - t) * 18 + (rand() - 0.5) * 14;
      const ctrlX = S * 0.5 + side * reach * 0.45;
      const ctrlY = baseY - 6 + (rand() - 0.5) * 8;

      ctx.strokeStyle = '#4e3926';
      ctx.lineWidth = Math.max(2, 5.5 - t * 3.5);
      ctx.beginPath();
      ctx.moveTo(S * 0.5, baseY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
      ctx.stroke();

      // Dense overlapping spruce needles fanning along each side twig
      const needleCount = Math.round(28 + (1 - t) * 26);
      for (let n = 0; n < needleCount; n++) {
        const u = n / needleCount;
        const bx = (1 - u) * (1 - u) * S * 0.5 + 2 * (1 - u) * u * ctrlX + u * u * tipX;
        const by = (1 - u) * (1 - u) * baseY + 2 * (1 - u) * u * ctrlY + u * u * tipY;
        const tx = tipX - S * 0.5;
        const ty = tipY - baseY;
        const twigAng = Math.atan2(ty, tx);
        const nSide = n % 2 === 0 ? 1 : -1;
        const nAng = twigAng + nSide * (0.42 + rand() * 0.42);
        const nLen = (18 + rand() * 20) * (1 - t * 0.28) * (1 - u * 0.22);

        const gShift = Math.round(u * 26 + t * 22 + (rand() - 0.5) * 18);
        const red = clampByte(56 + gShift * 0.68);
        const grn = clampByte(96 + gShift * 1.05);
        const blu = clampByte(44 + gShift * 0.55);

        ctx.strokeStyle = `rgb(${red},${grn},${blu})`;
        ctx.lineWidth = 3.6 + rand() * 2.0;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx + Math.cos(nAng) * nLen, by + Math.sin(nAng) * nLen);
        ctx.stroke();
      }
    }
  }

  // Crown needles right at stem apex
  for (let i = 0; i < 24; i++) {
    const a = -Math.PI * 0.5 + (rand() - 0.5) * 1.4;
    const len = 18 + rand() * 20;
    ctx.strokeStyle = `rgb(${clampByte(76 + rand() * 22)},${clampByte(122 + rand() * 24)},${clampByte(56 + rand() * 14)})`;
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.moveTo(S * 0.5, 48 + rand() * 24);
    ctx.lineTo(S * 0.5 + Math.cos(a) * len, 48 + Math.sin(a) * len);
    ctx.stroke();
  }

  return finalizeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, anisotropy);
}

/**
 * 9. 512x512 Alpha-Tested Forest Fern Frond Card.
 */
function buildFernFrondCard(anisotropy: number, seed: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRng(seed + 859);
  ctx.clearRect(0, 0, S, S);

  ctx.strokeStyle = '#3d5824';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(S * 0.5, S - 6);
  ctx.lineTo(S * 0.5, 22);
  ctx.stroke();

  const pairs = 15;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1);
    const y = S - 42 - t * (S - 84);
    const env = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.94);
    const len = 40 + env * 185;
    for (const side of [-1, 1]) {
      const ang = side === 1 ? -0.22 - t * 0.25 : Math.PI + 0.22 + t * 0.25;
      const gVar = Math.round(t * 28 + (rand() - 0.5) * 16);
      ctx.fillStyle = `rgb(${clampByte(72 + gVar * 0.7)},${clampByte(120 + gVar)},${clampByte(46 + gVar * 0.45)})`;
      ctx.save();
      ctx.translate(S * 0.5, y);
      ctx.rotate(ang);
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(len * 0.45, -14 - env * 6, len, 0);
      ctx.quadraticCurveTo(len * 0.45, 14 + env * 6, 0, 0);
      ctx.fill();
      ctx.restore();
    }
  }

  return finalizeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, anisotropy);
}

/**
 * 10. 512x512 Alpha-Tested Wild Highland Grass Tuft Card.
 */
function buildGrassBladeCard(anisotropy: number, seed: number): THREE.CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = S;
  canvas.height = S;
  const ctx = canvas.getContext('2d')!;
  const rand = createSeededRng(seed + 907);
  ctx.clearRect(0, 0, S, S);

  const bladeCount = 34;
  for (let i = 0; i < bladeCount; i++) {
    const baseX = S * (0.12 + rand() * 0.76);
    const bend = (rand() - 0.5) * 130;
    const height = S * (0.42 + rand() * 0.48);
    const width = 10 + rand() * 14;
    const dry = rand() > 0.76;

    const grad = ctx.createLinearGradient(baseX, S, baseX + bend, S - height);
    if (dry) {
      grad.addColorStop(0, '#4f4e27');
      grad.addColorStop(0.55, '#8c8344');
      grad.addColorStop(1, '#c4b068');
    } else {
      grad.addColorStop(0, '#364d21');
      grad.addColorStop(0.55, '#628234');
      grad.addColorStop(1, '#9ab856');
    }
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(baseX - width * 0.5, S);
    ctx.quadraticCurveTo(baseX + bend * 0.42 - width * 0.2, S - height * 0.55, baseX + bend, S - height);
    ctx.quadraticCurveTo(baseX + bend * 0.42 + width * 0.2, S - height * 0.55, baseX + width * 0.5, S);
    ctx.closePath();
    ctx.fill();
  }

  return finalizeCanvasTexture(canvas, true, THREE.ClampToEdgeWrapping, THREE.ClampToEdgeWrapping, anisotropy);
}

const pbrCache = new Map<string, { lib: KatbergPBRLibrary; refs: number }>();

/**
 * Generates and caches procedural PBR texture sets + alpha-tested botanical cards
 * for ANY biome profile (`HIGH_DETAIL`: 1024px road/terrain, `STANDARD`: 512px).
 */
export function createKatbergPBRLibrary(
  seed: number,
  options: {
    maxAnisotropy?: number;
    reversed?: boolean;
    highQuality?: boolean;
    biome?: BiomeProfile;
    signLabel?: string;
  } = {}
): KatbergPBRLibrary {
  const biome = options.biome ?? BIOME_PROFILES.katberg_timber;
  const anisotropy = options.maxAnisotropy ?? 8;
  const hi = options.highQuality ?? true;
  const cacheKey = `${biome.id}|${hi ? 'HI' : 'STD'}|${options.reversed ? 'R' : 'F'}|${seed}|${options.signLabel ?? ''}`;

  const hit = pbrCache.get(cacheKey);
  if (hit) {
    hit.refs++;
    const base = hit.lib;
    return {
      ...base,
      dispose: () => {
        hit.refs--;
        if (hit.refs <= 0) {
          pbrCache.delete(cacheKey);
          base.dispose();
        }
      },
    };
  }

  const roadSize = hi ? 1024 : 512;
  const terrainSize = hi ? 1024 : 512;
  const propSize = hi ? 512 : 256;

  const road = buildRoadSet(roadSize, anisotropy, seed, biome);
  const forestFloor = buildNeutralTerrainDetailSet(terrainSize, anisotropy, seed, biome.terrain.detailMeanByte);
  const pineBark = buildPineBarkSet(propSize, anisotropy, seed);
  const doleriteRock = buildDoleriteRockSet(propSize, anisotropy, seed);
  const oilDrum = buildOilDrumSet(propSize, anisotropy, seed);
  const katbergSign = buildBannerSignSet(
    options.signLabel ?? (options.reversed ? 'KATBERG REV · START' : 'KATBERG TIMBER RUN'),
    '#e0a82e',
    anisotropy,
    seed
  );
  const startMarkings = buildErodedRoadMarking('START', anisotropy, seed);
  const finishMarkings = buildErodedRoadMarking('FINISH', anisotropy, seed);
  const spruceBranchCard = buildSpruceBranchCard(anisotropy, seed);
  const fernFrondCard = buildFernFrondCard(anisotropy, seed);
  const grassBladeCard = buildGrassBladeCard(anisotropy, seed);

  const rawDispose = () => {
    road.dispose();
    forestFloor.dispose();
    pineBark.dispose();
    doleriteRock.dispose();
    oilDrum.dispose();
    katbergSign.dispose();
    startMarkings.dispose();
    finishMarkings.dispose();
    spruceBranchCard.dispose();
    fernFrondCard.dispose();
    grassBladeCard.dispose();
  };

  const lib: KatbergPBRLibrary = {
    road,
    forestFloor,
    pineBark,
    doleriteRock,
    oilDrum,
    katbergSign,
    startMarkings,
    finishMarkings,
    spruceBranchCard,
    fernFrondCard,
    grassBladeCard,
    setCount: 9,
    dispose: rawDispose,
  };

  const entry = { lib, refs: 1 };
  pbrCache.set(cacheKey, entry);

  return {
    ...lib,
    dispose: () => {
      entry.refs--;
      if (entry.refs <= 0) {
        pbrCache.delete(cacheKey);
        rawDispose();
      }
    },
  };
}
