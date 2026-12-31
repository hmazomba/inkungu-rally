import * as THREE from 'three';
import {
  heightFieldToNormalDataTexture,
  periodicFbm2D,
  periodicNoise2D,
  periodicRidged2D,
  scalarFieldToDataTexture,
} from './ProceduralNoise.ts';

export type TrimBandName =
  | 'bark'
  | 'wood_sign'
  | 'corrugated_tin'
  | 'painted_steel'
  | 'concrete'
  | 'rubber_hazard';

export const TRIM_BANDS: Record<TrimBandName, { v0: number; v1: number }> = {
  bark: { v0: 0.008, v1: 0.172 },
  wood_sign: { v0: 0.188, v1: 0.312 },
  corrugated_tin: { v0: 0.328, v1: 0.452 },
  painted_steel: { v0: 0.468, v1: 0.612 },
  concrete: { v0: 0.628, v1: 0.772 },
  rubber_hazard: { v0: 0.788, v1: 0.992 },
};

export interface TrimSheetAtlas {
  map: THREE.DataTexture;
  normalMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  aoMap: THREE.DataTexture;
  material: THREE.MeshStandardMaterial;
  size: number;
  dispose: () => void;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

/**
 * Remaps a BufferGeometry's UV (and uv1) cleanly into one horizontal band of the shared trim sheet
 * with 8px gutter margin so mipmaps never bleed between bands.
 */
export function remapGeometryToTrimBand(geo: THREE.BufferGeometry, band: TrimBandName): THREE.BufferGeometry {
  const { v0, v1 } = TRIM_BANDS[band];
  const uv = geo.getAttribute('uv');
  if (uv) {
    const out = new Float32Array(uv.count * 2);
    for (let i = 0; i < uv.count; i++) {
      const u = ((uv.getX(i) % 1) + 1) % 1;
      const vRaw = ((uv.getY(i) % 1) + 1) % 1;
      out[i * 2] = u;
      out[i * 2 + 1] = v0 + vRaw * (v1 - v0);
    }
    const attr = new THREE.BufferAttribute(out, 2);
    geo.setAttribute('uv', attr);
    geo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(out), 2));
  }
  return geo;
}

let cachedTrimAtlas: { atlas: TrimSheetAtlas; size: number; refs: number } | null = null;

/**
 * Builds ONE cached shared PBR trim sheet atlas (1024px HIGH / 512px STANDARD) packing:
 * 1. Furrowed debarked pine/timber bark (v: 0.00-0.18)
 * 2. Weathered plank wood & yellow/black signage borders (0.18-0.32)
 * 3. Corrugated galvanized & rusted tin roofing (0.32-0.46)
 * 4. Painted chipped steel (red oil drum / guardrail W-beam / gantry iron) (0.46-0.62)
 * 5. Matte concrete plinth / stone culvert / curb (0.62-0.78)
 * 6. Dark tire rubber & red-white hazard stripes (0.78-1.00)
 */
export function acquireTrimSheetAtlas(
  size: 1024 | 512 = 1024,
  anisotropy = 8
): TrimSheetAtlas {
  if (cachedTrimAtlas && cachedTrimAtlas.size === size) {
    cachedTrimAtlas.refs++;
    const a = cachedTrimAtlas.atlas;
    return {
      ...a,
      dispose: () => {
        if (!cachedTrimAtlas) return;
        cachedTrimAtlas.refs--;
        if (cachedTrimAtlas.refs <= 0) {
          const toDispose = cachedTrimAtlas.atlas;
          cachedTrimAtlas = null;
          toDispose.dispose();
        }
      },
    };
  }

  const albedo = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const ao = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      let r = 128;
      let g = 128;
      let b = 128;
      let h = 0.5;
      let rg = 0.85;
      let a = 0.92;

      if (v < 0.18) {
        // 1. Furrowed debarked pine/timber bark
        const lv = v / 0.18;
        const warp = (periodicFbm2D(u, lv, 4, 2, 2, 307) - 0.5) * 0.08;
        const furrow = periodicRidged2D(u + warp, lv, 14, 4, 3, 317);
        r = 72 + furrow * 74;
        g = 52 + furrow * 52;
        b = 35 + furrow * 32;
        h = 0.25 + furrow * 0.7;
        rg = 0.95 - furrow * 0.08;
        a = 0.56 + furrow * 0.42;
      } else if (v < 0.32) {
        // 2. Weathered plank wood & painted yellow/black signage borders
        const lv = (v - 0.18) / 0.14;
        const grain = periodicFbm2D(u, lv, 16, 4, 3, 419);
        const plankSeam = Math.abs((lv * 3) % 1 - 0.5) > 0.46 ? 1 : 0;
        const isTrim = lv < 0.14 || lv > 0.86;
        if (isTrim) {
          const chevron = ((Math.floor(u * 12) + Math.floor(lv * 4)) % 2) === 0;
          r = chevron ? 228 : 30;
          g = chevron ? 180 : 28;
          b = chevron ? 38 : 26;
          rg = 0.68;
          h = 0.62;
        } else {
          r = 112 + (grain - 0.5) * 34 - plankSeam * 38;
          g = 86 + (grain - 0.5) * 26 - plankSeam * 30;
          b = 62 + (grain - 0.5) * 20 - plankSeam * 22;
          rg = 0.88 - grain * 0.08;
          h = 0.5 + (grain - 0.5) * 0.2 - plankSeam * 0.35;
        }
        a = plankSeam ? 0.52 : 0.92;
      } else if (v < 0.46) {
        // 3. Corrugated galvanized & rusted tin roofing
        const lv = (v - 0.32) / 0.14;
        const wave = 0.5 + 0.5 * Math.sin(u * Math.PI * 32);
        const rust = periodicFbm2D(u, lv, 8, 4, 3, 523);
        const isRust = Math.max(0, (rust - 0.52) * 2.2);
        r = 148 * (1 - isRust) + 116 * isRust + wave * 18;
        g = 152 * (1 - isRust) + 64 * isRust + wave * 18;
        b = 156 * (1 - isRust) + 42 * isRust + wave * 18;
        h = 0.2 + wave * 0.72;
        rg = 0.42 + isRust * 0.46;
        a = 0.72 + wave * 0.26;
      } else if (v < 0.62) {
        // 4. Painted chipped steel (red oil drum / guardrail W-beam / gantry iron)
        const lv = (v - 0.46) / 0.16;
        const chip = periodicFbm2D(u, lv, 12, 8, 3, 619);
        const rib = Math.exp(-Math.pow((lv - 0.28) / 0.05, 2)) + Math.exp(-Math.pow((lv - 0.72) / 0.05, 2));
        if (lv < 0.5) {
          // Galvanized steel guardrail band
          const gr = 176 + (chip - 0.5) * 26;
          r = gr;
          g = gr + 3;
          b = gr + 7;
          rg = 0.36 + (chip - 0.5) * 0.12;
        } else {
          // Painted chipped crimson steel drum band
          const wear = Math.max(0, (chip - 0.62) * 2.6);
          r = 168 * (1 - wear) + 106 * wear;
          g = 48 * (1 - wear) + 52 * wear;
          b = 38 * (1 - wear) + 34 * wear;
          rg = 0.46 + wear * 0.42;
        }
        h = 0.42 + rib * 0.36 + (chip - 0.5) * 0.08;
        a = 0.84 + rib * 0.12;
      } else if (v < 0.78) {
        // 5. Matte concrete plinth / stone culvert / curb
        const lv = (v - 0.62) / 0.16;
        const mottling = periodicFbm2D(u, lv, 8, 6, 3, 733);
        const grit = periodicNoise2D(u * 96, lv * 32, 96, 32, 751);
        const c = 162 + (mottling - 0.5) * 32 + (grit - 0.5) * 22;
        r = c;
        g = c - 2;
        b = c - 6;
        h = 0.5 + (mottling - 0.5) * 0.18 + (grit - 0.5) * 0.18;
        rg = 0.90 + (grit - 0.5) * 0.08;
        a = 0.78 + mottling * 0.2;
      } else {
        // 6. Dark tire rubber & red-white hazard stripes
        const lv = (v - 0.78) / 0.22;
        if (lv < 0.55) {
          const tread = 0.5 + 0.5 * Math.sin((u * 24 + lv * 10) * Math.PI * 2);
          r = 34 + tread * 14;
          g = 33 + tread * 13;
          b = 32 + tread * 12;
          h = 0.35 + tread * 0.38;
          rg = 0.88;
          a = 0.72 + tread * 0.22;
        } else {
          const stripe = Math.floor((u * 10 + lv * 3)) % 2 === 0;
          r = stripe ? 204 : 238;
          g = stripe ? 44 : 234;
          b = stripe ? 38 : 226;
          h = 0.55;
          rg = 0.64;
          a = 0.94;
        }
      }

      const off = idx * 4;
      albedo[off] = clampByte(r);
      albedo[off + 1] = clampByte(g);
      albedo[off + 2] = clampByte(b);
      albedo[off + 3] = 255;
      heights[idx] = Math.max(0, Math.min(1, h));
      rough[idx] = Math.max(0.32, Math.min(0.99, rg));
      ao[idx] = Math.max(0.45, Math.min(1.0, a));
    }
  }

  const map = new THREE.DataTexture(albedo, size, size, THREE.RGBAFormat);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.anisotropy = anisotropy;
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;

  const normalMap = heightFieldToNormalDataTexture(heights, size, 1.9, THREE.RepeatWrapping, anisotropy);
  normalMap.wrapT = THREE.ClampToEdgeWrapping;
  const roughnessMap = scalarFieldToDataTexture(rough, size, THREE.RepeatWrapping, anisotropy);
  roughnessMap.wrapT = THREE.ClampToEdgeWrapping;
  const aoMap = scalarFieldToDataTexture(ao, size, THREE.RepeatWrapping, anisotropy);
  aoMap.wrapT = THREE.ClampToEdgeWrapping;
  aoMap.channel = 1;

  const material = new THREE.MeshStandardMaterial({
    name: 'SharedTrimSheetMaterial',
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap,
    aoMap,
    aoMapIntensity: 0.72,
    roughness: 1.0,
    metalness: 0.08,
  });

  const rawDispose = () => {
    material.dispose();
    map.dispose();
    normalMap.dispose();
    roughnessMap.dispose();
    aoMap.dispose();
  };

  const atlas: TrimSheetAtlas = {
    map,
    normalMap,
    roughnessMap,
    aoMap,
    material,
    size,
    dispose: rawDispose,
  };

  cachedTrimAtlas = { atlas, size, refs: 1 };

  return {
    ...atlas,
    dispose: () => {
      if (!cachedTrimAtlas) return;
      cachedTrimAtlas.refs--;
      if (cachedTrimAtlas.refs <= 0) {
        const toDispose = cachedTrimAtlas.atlas;
        cachedTrimAtlas = null;
        toDispose.dispose();
      }
    },
  };
}
