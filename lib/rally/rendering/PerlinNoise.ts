const GRAD2: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [Math.SQRT1_2, Math.SQRT1_2],
  [-Math.SQRT1_2, Math.SQRT1_2],
  [Math.SQRT1_2, -Math.SQRT1_2],
  [-Math.SQRT1_2, -Math.SQRT1_2],
];

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function buildPermTable(seed: number): Uint8Array {
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  let a = seed >>> 0;
  const rand = () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  return perm;
}

const PERM = buildPermTable(351048);

function dotGrad(hash: number, dx: number, dy: number): number {
  const g = GRAD2[hash & 7];
  return g[0] * dx + g[1] * dy;
}

/** True 2D gradient Perlin noise returning signed values in [-~0.75, +~0.75] with zero mean. */
export function perlin2D(x: number, y: number): number {
  const X = Math.floor(x) & 255;
  const Y = Math.floor(y) & 255;
  const xf = x - Math.floor(x);
  const yf = y - Math.floor(y);
  const u = fade(xf);
  const v = fade(yf);
  const aa = PERM[PERM[X] + Y];
  const ab = PERM[PERM[X] + Y + 1];
  const ba = PERM[PERM[X + 1] + Y];
  const bb = PERM[PERM[X + 1] + Y + 1];
  const x1 = dotGrad(aa, xf, yf) * (1 - u) + dotGrad(ba, xf - 1, yf) * u;
  const x2 = dotGrad(ab, xf, yf - 1) * (1 - u) + dotGrad(bb, xf - 1, yf - 1) * u;
  return x1 * (1 - v) + x2 * v;
}

/** Multi-octave 2D gradient Perlin fBm returning signed values in ~[-0.5, +0.5]. */
export function perlinFbm(x: number, y: number, octaves = 3): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * perlin2D(x * freq, y * freq);
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

/**
 * Shared domain-warped 2D Perlin biome mask driving terrain vertex coloring,
 * grass height/density, shrubs, and verge breakup:
 * Normalized from [-0.45, 0.45] -> [0, 1] (zero harsh binary clip):
 * - < 0.25: bare ochre dirt clearing
 * - > 0.65: dense lush olive meadow
 */
export function sampleGrassBiome(x: number, z: number): number {
  const wx = x * 0.022 + perlinFbm(x * 0.011 + 17.3, z * 0.011 - 9.1, 2) * 1.45;
  const wz = z * 0.022 + perlinFbm(x * 0.011 - 23.7, z * 0.011 + 31.4, 2) * 1.45;
  const raw = perlinFbm(wx, wz, 3);
  const n = (raw + 0.45) / 0.9;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/** Returns true when `?debugNoise=1` is present in the browser URL to visualize bare-dirt vs meadow patches. */
export function isDebugNoiseEnabled(): boolean {
  if (typeof window === 'undefined' || !window.location?.search) return false;
  try {
    return new URLSearchParams(window.location.search).get('debugNoise') === '1';
  } catch {
    return false;
  }
}

export interface PerlinBiomeStats {
  min: number;
  max: number;
  dirtFraction: number;
  meadowFraction: number;
}

export interface PerlinSelfTestResult {
  perlinMin: number;
  perlinMax: number;
  biomeMin: number;
  biomeMax: number;
  dirtFraction: number;
  meadowFraction: number;
}

export function runPerlinSelfTest(): PerlinSelfTestResult {
  let perlinMin = Infinity;
  let perlinMax = -Infinity;
  let biomeMin = Infinity;
  let biomeMax = -Infinity;
  let dirtHits = 0;
  let meadowHits = 0;
  let total = 0;

  for (let gz = -480; gz <= 480; gz += 12) {
    for (let gx = -480; gx <= 480; gx += 12) {
      const p = perlin2D(gx * 0.037, gz * 0.037);
      const b = sampleGrassBiome(gx, gz);
      if (p < perlinMin) perlinMin = p;
      if (p > perlinMax) perlinMax = p;
      if (b < biomeMin) biomeMin = b;
      if (b > biomeMax) biomeMax = b;
      if (b < 0.25) dirtHits++;
      if (b > 0.65) meadowHits++;
      total++;
    }
  }

  return {
    perlinMin,
    perlinMax,
    biomeMin: Number(biomeMin.toFixed(4)),
    biomeMax: Number(biomeMax.toFixed(4)),
    dirtFraction: Number((total > 0 ? dirtHits / total : 0).toFixed(4)),
    meadowFraction: Number((total > 0 ? meadowHits / total : 0).toFixed(4)),
  };
}

let _cachedStats: PerlinBiomeStats | null = null;
export function getPerlinBiomeStats(): PerlinBiomeStats {
  if (_cachedStats) return _cachedStats;
  const res = runPerlinSelfTest();
  _cachedStats = {
    min: res.biomeMin,
    max: res.biomeMax,
    dirtFraction: res.dirtFraction,
    meadowFraction: res.meadowFraction,
  };
  return _cachedStats;
}

let _selfTestLogged = false;
if (!_selfTestLogged) {
  _selfTestLogged = true;
  const res = runPerlinSelfTest();
  if (typeof console !== 'undefined' && console.info) {
    console.info(
      `[PerlinNoise] self-test perlin2D=[${res.perlinMin.toFixed(3)}, ${res.perlinMax.toFixed(3)}] ` +
        `sampleGrassBiome=[${res.biomeMin.toFixed(3)}, ${res.biomeMax.toFixed(3)}] ` +
        `dirt=${(res.dirtFraction * 100).toFixed(1)}% meadow=${(res.meadowFraction * 100).toFixed(1)}%`
    );
  }
}
