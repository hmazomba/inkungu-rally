import * as THREE from 'three';
import type { VisualGround } from '../visualGround';

/**
 * Unified road-to-terrain transition constants shared across R345, Katberg, and Custom OSM builders.
 * Eliminates the divergent vertical cliff skirts (-0.24m / 0.10m) and excessive trenches (-0.65m / 14m).
 */
export const ROAD_TERRAIN_RECESS_M = 0.16;
export const ROAD_TERRAIN_RECESS_PAD_M = 0.6;
export const ROAD_TERRAIN_BLEND_END_M = 4.5;

/** Default horizontal verge taper width (m) on each side of the drivable gravel edge (widened +0.9m for alpha feather). */
export const ROAD_VERGE_TAPER_WIDTH_M = 1.85;

/**
 * 6-column cross-section per side of the seamless grass-shoulder apron:
 *  k=0: tucked beneath the gravel road edge (-0.22m)
 *  k=1: tight verge lip (+0.12m)
 *  k=2: mid soil-to-grass transition (+0.92m)
 *  k=3: outer shoulder meeting natural terrain (+1.75m)
 *  k=4: bridge span crossing the terrain trench transition (+4.4m)
 *  k=5: tucked skirt anchoring cleanly under the terrain mesh (+5.6m)
 */
export const SHOULDER_APRON_LAT_OFFSETS = [-0.22, 0.12, 0.92, 1.75, 4.4, 5.6] as const;
export const SHOULDER_APRON_VERT_TUCKS = [-0.045, -0.012, -0.004, 0, -0.03, -0.45] as const;

/**
 * Smoothly blends a road-ribbon outer verge vertex down to meet the surrounding terrain / apron flush.
 * Replaces vertical cake-slice drop walls and steep bevels with a gentle low-angle shoulder grade.
 */
export function computeTaperedRoadVergeY(
  roadEdgeY: number,
  skirtTerrainY: number,
  vergeWidthM = ROAD_VERGE_TAPER_WIDTH_M,
  endTaperM = 0
): number {
  const safeW = Math.max(0.15, vergeWidthM);
  const blend = THREE.MathUtils.smoothstep(safeW, 0, 2.2);
  const liftY = endTaperM !== 0 ? 0 : 0.018;
  const blended = THREE.MathUtils.lerp(roadEdgeY, skirtTerrainY + endTaperM, blend) + liftY;
  const maxDrop = endTaperM !== 0 ? Math.max(0.22, Math.abs(endTaperM)) : Math.min(0.18, safeW * 0.095);
  return THREE.MathUtils.clamp(blended, roadEdgeY - maxDrop, roadEdgeY + 0.028);
}

/**
 * Consistent terrain recess height for vertices under/near the road corridor so terrain never stabs
 * through the gravel road while avoiding deep surrounding moats that cause roadside props to float.
 */
export function computeRoadCorridorRecessY(
  naturalTerrainY: number,
  roadY: number,
  roadDist: number,
  roadHalfWidth: number,
  recessM = ROAD_TERRAIN_RECESS_M,
  padM = ROAD_TERRAIN_RECESS_PAD_M,
  blendEndM = ROAD_TERRAIN_BLEND_END_M
): number {
  if (roadDist > roadHalfWidth + blendEndM) return naturalTerrainY;
  const blend = THREE.MathUtils.smoothstep(roadDist, roadHalfWidth + padM, roadHalfWidth + blendEndM);
  const targetY = roadY - recessM;
  return Math.min(naturalTerrainY, THREE.MathUtils.lerp(targetY, naturalTerrainY, blend));
}

export interface ShoulderApronRow {
  /** Road edge world position on the left side. */
  leftX: number;
  leftY: number;
  leftZ: number;
  /** Road edge world position on the right side. */
  rightX: number;
  rightY: number;
  rightZ: number;
  /** Unit outward horizontal vector pointing toward the right shoulder (+right). */
  rightDirX: number;
  rightDirZ: number;
  /** Optional end-cap vertical drop (e.g. behind start extension row 0). */
  endTaperM?: number;
  /** When true, apron triangles touching this row are skipped (e.g. bridge deck spans). */
  skip?: boolean;
}

export interface BuildShoulderApronOptions {
  name?: string;
  rows: readonly ShoulderApronRow[];
  terrainMaterial: THREE.Material;
  /** Analytic terrain height query (uncarved natural ground height outside trench). */
  terrainHeightAt: (x: number, z: number) => number;
  /** World-space UV tile size matching terrainMat.map. */
  uvMetersPerTile: number;
  /** Normalized world bounds matching terrainMat.lightMap uv1 space. */
  lightBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  /** Computes vertex sRGB/linear color for each apron vertex (dirt -> grass -> biome transition). */
  colorAt: (px: number, py: number, pz: number, lateralFromEdge: number, outColor: THREE.Color) => void;
  /** Optional lateral scale for tighter inner-hairpin shoulders (default 1.0). */
  latScaleAt?: (rowIndex: number, side: -1 | 1) => number;
  /** Optional multiplier (0..1) zeroing grass inside water channels or intersecting road legs. */
  grassMaskAt?: (px: number, py: number, pz: number, lateralFromEdge: number) => number;
}

/**
 * Builds one seamless, UV-mapped, CCW upward-winding grass shoulder apron bridging BOTH edges
 * of any road ribbon flush across the terrain recess transition.
 */
export function buildTaperedShoulderApron(options: BuildShoulderApronOptions): {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
} {
  const {
    name = 'grass-shoulder-apron',
    rows,
    terrainMaterial,
    terrainHeightAt,
    uvMetersPerTile,
    lightBounds,
    colorAt,
    latScaleAt,
    grassMaskAt,
  } = options;

  const apronCols = SHOULDER_APRON_LAT_OFFSETS.length;
  const apronVerts: number[] = [];
  const apronUvs: number[] = [];
  const apronUv1s: number[] = [];
  const apronColors: number[] = [];
  const apronLatOffsets: number[] = [];
  const apronGrassMasks: number[] = [];
  const apronIndices: number[] = [];
  const tmpColor = new THREE.Color();
  const invTile = 1 / Math.max(0.5, uvMetersPerTile);
  const spanX = Math.max(10, lightBounds.maxX - lightBounds.minX);
  const spanZ = Math.max(10, lightBounds.maxZ - lightBounds.minZ);
  const rowCount = rows.length;

  const appendSide = (side: -1 | 1) => {
    const baseVertex = apronVerts.length / 3;
    for (let idx = 0; idx < rowCount; idx++) {
      const r = rows[idx];
      const endTaper = r.endTaperM ?? 0;
      const edgeX = side === -1 ? r.leftX : r.rightX;
      const edgeY = side === -1 ? r.leftY : r.rightY;
      const edgeZ = side === -1 ? r.leftZ : r.rightZ;
      const latScale = latScaleAt ? latScaleAt(idx, side) : 1;

      // Left side ordered outer -> inner, right side inner -> outer => CCW upward (+Y) winding
      for (let step = 0; step < apronCols; step++) {
        const k = side === -1 ? apronCols - 1 - step : step;
        const rawOff = SHOULDER_APRON_LAT_OFFSETS[k];
        const off = k === 0 ? rawOff : rawOff * latScale;
        const px = edgeX + r.rightDirX * side * off;
        const pz = edgeZ + r.rightDirZ * side * off;
        const terrainY = terrainHeightAt(px, pz) + endTaper;
        let py: number;
        if (k === 0) {
          py = edgeY + SHOULDER_APRON_VERT_TUCKS[k];
        } else if (k === 1 || k === 2) {
          const blendT = THREE.MathUtils.smoothstep(Math.max(0, off), 0, 1.45);
          py = THREE.MathUtils.lerp(edgeY, terrainY, blendT) + SHOULDER_APRON_VERT_TUCKS[k];
        } else {
          py = terrainY + SHOULDER_APRON_VERT_TUCKS[k];
        }

        apronVerts.push(px, py, pz);
        apronUvs.push(px * invTile, pz * invTile);
        apronUv1s.push(
          THREE.MathUtils.clamp((px - lightBounds.minX) / spanX, 0, 1),
          THREE.MathUtils.clamp((pz - lightBounds.minZ) / spanZ, 0, 1)
        );
        colorAt(px, py, pz, off, tmpColor);
        apronColors.push(tmpColor.r, tmpColor.g, tmpColor.b);
        apronLatOffsets.push(off);
        const innerFade = THREE.MathUtils.smoothstep(off, -0.05, 0.95);
        const outerSkirtFade = 1 - THREE.MathUtils.smoothstep(off, 3.85, 5.25);
        const customMask = grassMaskAt ? grassMaskAt(px, py, pz, off) : 1;
        apronGrassMasks.push(THREE.MathUtils.clamp(innerFade * outerSkirtFade * customMask, 0, 1));
      }

      if (idx < rowCount - 1) {
        const nextRow = rows[idx + 1];
        if (r.skip || nextRow.skip) continue;
        const rowBase = baseVertex + idx * apronCols;
        const nextBase = baseVertex + (idx + 1) * apronCols;
        for (let strip = 0; strip < apronCols - 1; strip++) {
          const a = rowBase + strip;
          const b = rowBase + strip + 1;
          const c = nextBase + strip;
          const d = nextBase + strip + 1;
          apronIndices.push(a, b, c, b, d, c);
        }
      }
    }
  };

  appendSide(-1);
  appendSide(1);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(apronVerts, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(apronUvs, 2));
  geometry.setAttribute('uv1', new THREE.Float32BufferAttribute(apronUv1s, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(apronColors, 3));
  geometry.setAttribute('aLatOffset', new THREE.Float32BufferAttribute(apronLatOffsets, 1));
  geometry.setAttribute('aGrassMask', new THREE.Float32BufferAttribute(apronGrassMasks, 1));
  geometry.setIndex(apronIndices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();

  const mesh = new THREE.Mesh(geometry, terrainMaterial);
  mesh.name = name;
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  return { mesh, geometry };
}

/**
 * Resolves exact rendered ground height from VisualGround (terrain + shoulder apron + road triangles),
 * falling back cleanly to the analytic terrain sampler outside indexed meshes.
 * Eliminates floating trees, signs, flags, grass, guardrails, and yard props inside recessed corridors.
 */
export function createSurfaceGroundSampler(
  visualGround: VisualGround,
  fallbackHeightAt: (x: number, z: number) => number,
  maxUpwardOffsetM = 2.5
): (x: number, z: number) => number {
  return (x: number, z: number): number => {
    const fallback = fallbackHeightAt(x, z);
    const exact = visualGround.heightAt(x, z, fallback + maxUpwardOffsetM);
    return exact !== undefined ? exact : fallback;
  };
}
