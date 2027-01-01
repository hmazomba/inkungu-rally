import * as THREE from 'three';

/** Deterministic PRNG for reproducible procedural textures & instanced scatter. */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2i(ix: number, iy: number, seed: number): number {
  let h = (ix * 374761393 + iy * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return ((h >>> 0) / 4294967295);
}

function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Deterministic 2D value noise in [0, 1]. */
export function valueNoise2D(x: number, y: number, seed = 1337): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);

  const a = hash2i(ix, iy, seed);
  const b = hash2i(ix + 1, iy, seed);
  const c = hash2i(ix, iy + 1, seed);
  const d = hash2i(ix + 1, iy + 1, seed);

  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** Seamless periodic 2D value noise tiling over [0, periodX) x [0, periodY). */
export function periodicNoise2D(
  x: number,
  y: number,
  periodX: number,
  periodY: number,
  seed = 1337
): number {
  const px = Math.max(1, Math.round(periodX));
  const py = Math.max(1, Math.round(periodY));
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = smooth(x - ix);
  const fy = smooth(y - iy);

  const x0 = ((ix % px) + px) % px;
  const x1 = (x0 + 1) % px;
  const y0 = ((iy % py) + py) % py;
  const y1 = (y0 + 1) % py;

  const a = hash2i(x0, y0, seed);
  const b = hash2i(x1, y0, seed);
  const c = hash2i(x0, y1, seed);
  const d = hash2i(x1, y1, seed);

  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

/** 4-octave fractal Brownian motion in [0, 1]. */
export function fbm2D(x: number, y: number, octaves = 4, seed = 1337): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, y * freq, seed + i * 97);
    norm += amp;
    amp *= 0.5;
    freq *= 2.02;
  }
  return norm > 0 ? value / norm : 0;
}

/** Seamless tileable fractal Brownian motion in [0, 1] for u, v in [0, 1]. */
export function periodicFbm2D(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  octaves = 4,
  seed = 1337
): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const px = Math.max(1, Math.round(basePeriodX * freq));
    const py = Math.max(1, Math.round(basePeriodY * freq));
    value += amp * periodicNoise2D(u * px, v * py, px, py, seed + i * 131);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm > 0 ? value / norm : 0;
}

/** Ridged multifractal noise in [0, 1], great for rock strata, bark furrows, and erosion. */
export function ridgedNoise2D(x: number, y: number, octaves = 4, seed = 2027): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const n = valueNoise2D(x * freq, y * freq, seed + i * 173);
    const r = 1.0 - Math.abs(n * 2.0 - 1.0);
    value += amp * r * r;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return norm > 0 ? value / norm : 0;
}

/** Tileable ridged noise in [0, 1] for u, v in [0, 1]. */
export function periodicRidged2D(
  u: number,
  v: number,
  basePeriodX: number,
  basePeriodY: number,
  octaves = 4,
  seed = 2027
): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    const px = Math.max(1, Math.round(basePeriodX * freq));
    const py = Math.max(1, Math.round(basePeriodY * freq));
    const n = periodicNoise2D(u * px, v * py, px, py, seed + i * 191);
    const r = 1.0 - Math.abs(n * 2.0 - 1.0);
    value += amp * r * r;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm > 0 ? value / norm : 0;
}

/**
 * Converts a scalar heightfield [0..1] into a tangent-space Sobel normal DataTexture.
 * Strictly linear color space (THREE.NoColorSpace).
 */
export function heightFieldToNormalDataTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  wrapMode: THREE.Wrapping = THREE.RepeatWrapping,
  anisotropy = 8,
  wrapX = true,
  wrapY = true
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const idx = (x: number, y: number): number => {
    const wx = wrapX ? ((x % size) + size) % size : Math.max(0, Math.min(size - 1, x));
    const wy = wrapY ? ((y % size) + size) % size : Math.max(0, Math.min(size - 1, y));
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = idx(x - 1, y - 1);
      const t = idx(x, y - 1);
      const tr = idx(x + 1, y - 1);
      const l = idx(x - 1, y);
      const r = idx(x + 1, y);
      const bl = idx(x - 1, y + 1);
      const b = idx(x, y + 1);
      const br = idx(x + 1, y + 1);

      // Sobel gradient in tangent space
      const dX = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dY = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -dX * strength;
      let ny = -dY * strength;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const off = (y * size + x) * 4;
      data[off] = Math.round((nx * 0.5 + 0.5) * 255);
      data[off + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[off + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[off + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = wrapMode;
  tex.wrapT = wrapMode;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Wraps a grayscale [0..1] array into a linear RGBA DataTexture (for roughnessMap / aoMap).
 */
export function scalarFieldToDataTexture(
  values: Float32Array,
  size: number,
  wrapMode: THREE.Wrapping = THREE.RepeatWrapping,
  anisotropy = 8
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = Math.max(0, Math.min(255, Math.round(values[i] * 255)));
    const off = i * 4;
    data[off] = v;
    data[off + 1] = v;
    data[off + 2] = v;
    data[off + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = wrapMode;
  tex.wrapT = wrapMode;
  tex.anisotropy = anisotropy;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

import { perlinFbm, sampleGrassBiome } from './PerlinNoise';

/** World-space frequency for bare-dirt vs. lush grass biome patches (matched identically across terrain & 3D blades). */
export const BIOME_PATCH_FREQ = 0.024;
/** World-space frequency for tall pine plantation macro-zones (matched identically across CPU & shaders). */
export const BIOME_FOREST_FREQ = 0.018;
/** Threshold below which grass fades out for bare ochre-earth clearings. */
export const BIOME_DIRT_THRESHOLD = 0.36;
/** Threshold above which grass reaches full lush density. */
export const BIOME_GRASS_FULL_THRESHOLD = 0.64;
/** Threshold above which dense tall pine plantations spawn. */
export const BIOME_FOREST_THRESHOLD = 0.56;

export interface BiomeMask {
  dirt01: number;       // 0..1 bare earth / exposed soil clearing
  grass01: number;      // 0..1 lush wind-swept meadow grass density
  shrub01: number;      // 0..1 thick edge/gully shrub density
  pineForest01: number; // 0..1 tall conifer plantation density
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstepRange(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Shared deterministic biome classifier anchored to true 2D gradient Perlin fBm (`sampleGrassBiome`).
 * - grass01: 0 (bare ochre earth clearing) -> 1 (dense lush olive meadow)
 * - dirt01: 1 - grass01 (exact complement for terrain vertex colors and foliage cull checks)
 * - pineForest01: macro conifer plantation Perlin noise at 0.018 freq (> 0.56 dense stands)
 * - shrub01: thick dark-olive shrub belts hugging forest edges and dirt-to-meadow transitions
 */
export function sampleBiomeMask(x: number, z: number): BiomeMask {
  const grass01 = sampleGrassBiome(x, z);
  const dirt01 = 1 - grass01;

  const forestNoise = clamp01(0.5 + 0.72 * perlinFbm(x * BIOME_FOREST_FREQ + 31.7, z * BIOME_FOREST_FREQ - 17.3, 2));
  const gullyNoise = clamp01(0.5 + 0.72 * perlinFbm(x * 0.014, z * 0.014, 2));

  const pineForest01 = forestNoise;

  // Forest-edge transition band + gully margins + grass/dirt edge feather
  const forestEdgeBand =
    smoothstepRange(0.38, 0.46, forestNoise) *
    (1 - smoothstepRange(0.54, 0.63, forestNoise));
  const gullyBand = 1 - smoothstepRange(0.02, 0.14, Math.abs(gullyNoise - 0.5));
  const grassTransitionBand =
    smoothstepRange(0.15, 0.42, grass01) *
    (1 - smoothstepRange(0.62, 0.90, grass01));
  // Keep bare dirt clearings strictly clear of shrubs
  const notBareDirt = smoothstepRange(0.18, 0.36, grass01);

  const shrub01 = clamp01(
    Math.max(forestEdgeBand, gullyBand * 0.72, grassTransitionBand * 0.68) * notBareDirt
  );

  return { dirt01, grass01, shrub01, pineForest01 };
}

