import * as THREE from 'three';

export interface BakedLightMapResult {
  lightMap: THREE.DataTexture;
  bakeMs: number;
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  dispose: () => void;
}

const lightMapCache = new Map<string, { data: Uint8Array; size: number; bounds: { minX: number; maxX: number; minZ: number; maxZ: number } }>();

/**
 * Load-time sky-hemisphere + directional horizon-angle ambient occlusion / irradiance baker.
 * Writes a linear 256/512 DataTexture (NoColorSpace) for uv1 lightMap (clamped >= 0.48 so shadows
 * never crush black). Cached per track key so instant restarts don't re-bake.
 */
export function bakeStaticTerrainLightMap(
  cacheKey: string,
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number },
  getHeight: (wx: number, wz: number) => number,
  sunDirection: THREE.Vector3,
  size: 256 | 128 = 256
): BakedLightMapResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const cached = lightMapCache.get(cacheKey);
  if (cached && cached.size === size) {
    const tex = new THREE.DataTexture(cached.data.slice(), size, size, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.channel = 1;
    tex.needsUpdate = true;
    const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return {
      lightMap: tex,
      bakeMs: Number((t1 - t0).toFixed(2)),
      bounds: cached.bounds,
      dispose: () => tex.dispose(),
    };
  }

  const data = new Uint8Array(size * size * 4);
  const spanX = Math.max(10, bounds.maxX - bounds.minX);
  const spanZ = Math.max(10, bounds.maxZ - bounds.minZ);
  const sunX = sunDirection.x;
  const sunY = Math.max(0.18, sunDirection.y);
  const sunZ = sunDirection.z;
  const horizLen = Math.hypot(sunX, sunZ) || 1;
  const sdx = sunX / horizLen;
  const sdz = sunZ / horizLen;
  const rayTan = sunY / horizLen;

  // Coarse 4-direction horizon occlusion + sun ray-march
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  const stepDist = 14;

  for (let iy = 0; iy < size; iy++) {
    const vz = iy / (size - 1);
    const wz = bounds.minZ + vz * spanZ;
    for (let ix = 0; ix < size; ix++) {
      const ux = ix / (size - 1);
      const wx = bounds.minX + ux * spanX;
      const h0 = getHeight(wx, wz);

      // Sky-hemisphere horizon occlusion across 4 cardinal rays
      let skyVis = 0;
      for (let d = 0; d < 4; d++) {
        const dx = dirs[d][0];
        const dz = dirs[d][1];
        let maxSlope = 0;
        for (let step = 1; step <= 2; step++) {
          const dist = step * stepDist;
          const hs = getHeight(wx + dx * dist, wz + dz * dist);
          const slope = (hs - h0) / dist;
          if (slope > maxSlope) maxSlope = slope;
        }
        skyVis += Math.max(0, 1 - Math.atan(Math.max(0, maxSlope)) / (Math.PI * 0.5));
      }
      skyVis *= 0.25;

      // Coarse sun-side self-shadow check (never crush below 0.52)
      let sunOcc = 1.0;
      for (let step = 1; step <= 2; step++) {
        const dist = step * 18;
        const hs = getHeight(wx + sdx * dist, wz + sdz * dist);
        if (hs > h0 + dist * rayTan) {
          sunOcc = 0.62;
          break;
        }
      }

      // Clamp strictly in [0.48, 1.0] so terrain shadows remain luminous & readable
      const lum = Math.max(0.48, Math.min(1.0, 0.52 + skyVis * 0.34 + sunOcc * 0.14));
      const rByte = Math.round(Math.min(255, lum * 255));
      const gByte = Math.round(Math.min(255, (lum * 0.99 + (1 - sunOcc) * 0.02) * 255));
      const bByte = Math.round(Math.min(255, (lum * 0.97 + (1 - sunOcc) * 0.05) * 255));

      const off = (iy * size + ix) * 4;
      data[off] = rByte;
      data[off + 1] = gByte;
      data[off + 2] = bByte;
      data[off + 3] = 255;
    }
  }

  lightMapCache.set(cacheKey, { data, size, bounds });

  const tex = new THREE.DataTexture(data.slice(), size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.channel = 1;
  tex.needsUpdate = true;

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    lightMap: tex,
    bakeMs: Number((t1 - t0).toFixed(2)),
    bounds,
    dispose: () => tex.dispose(),
  };
}
