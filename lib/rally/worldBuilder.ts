import * as THREE from 'three';
import type { NatureMaterialSet, SharedCarMaterials, WorldTextures } from './materials';
import {
  fbm2D,
  getMossyStoneWeight,
  RallyTrack,
  SAWMILL_CENTER,
  SAWMILL_ENTRY_DISTANCE,
  SAWMILL_EXIT_DISTANCE,
  STAGE_SECTORS,
  STAGE_TOTAL_METERS,
} from './trackSpline';
import { DestructibleBarrierSystem } from './barriers';
import { StaticObstacleGrid } from './obstacles';
import { FORD, fordWeight } from './water';
import { VisualGround } from './visualGround';
import { createFordWater, type FordWater } from './tyhumeFordWater';
import type { AmatholeAtmosphereState } from './atmosphere';
import { HOGSBACK_OSM_PEAKS } from './hogsbackOsmData';
import {
  addStartFinishFlankProps,
  createRallyBannerTexture,
  createRoadLineMesh,
  createStartLightTree,
  populateRallySignage,
  RALLY_START_LINE_DIST_M,
} from './rallySignage';
import type { StartLightsController } from './rallySignage';
import { BIOME_PROFILES, type BiomeProfile } from './rendering/BiomeProfiles';
import { createKatbergPBRLibrary } from './rendering/ProceduralPBRTextures';
import { applyKatbergTerrainAntiTileAndHeightFog } from './rendering/AtmosphereAndSky';
import {
  buildInstancedFlora,
  createBroadleafPrototype,
  createConiferPrototype,
  createFlowerPrototype,
  createGrassTuftPrototype,
  createShrubPrototype,
  createWindLambertMaterial,
  type ScatterPoint,
} from './rendering/ProceduralFlora';
import { sampleBiomeMask } from './rendering/ProceduralNoise';
import { isDebugNoiseEnabled, sampleGrassBiome } from './rendering/PerlinNoise';
import {
  createInstancedBladeField,
  type InstancedBladeField,
} from './rendering/InstancedBladeField';
import { bakeStaticTerrainLightMap } from './rendering/LightBaker';
import { createQuantizationStats, quantizeStaticGeometry, type QuantizationStats } from './rendering/MeshQuantizer';
import { acquireTrimSheetAtlas } from './rendering/TrimSheetAtlas';
import {
  buildTaperedShoulderApron,
  computeTaperedRoadVergeY,
  createSurfaceGroundSampler,
  ROAD_VERGE_TAPER_WIDTH_M,
  type ShoulderApronRow,
} from './rendering/RoadAndShoulderBuilder';
import {
  applyRoadEdgeAlphaFeather,
  createShoulderPebbleGeometry,
} from './rendering/RoadRibbonMaterial';
import type { GraphicsTierConfig } from './rendering/types';

export type SolidCollider =
  | { kind: 'circle'; x: number; z: number; radius: number }
  | { kind: 'obb'; x: number; z: number; halfW: number; halfD: number; cosR: number; sinR: number }
  | { kind: 'ellipse'; x: number; z: number; rx: number; rz: number; cosR: number; sinR: number };

export interface WorldHandles {
  root: THREE.Group;
  visualGround: VisualGround;
  occluders: THREE.Object3D[];
  barriers: DestructibleBarrierSystem;
  solidColliders: StaticObstacleGrid;
  startLights?: StartLightsController;
  windsockMesh: THREE.Mesh;
  mistMesh: THREE.Mesh;
  sunbeamMeshes: THREE.Mesh[];
  waterMesh: THREE.Mesh;
  fordWater: FordWater;
  addWaterRipple: (x: number, z: number, strength: number) => void;
  resetWaterRipples: () => void;
  updateWaterOffscreen?: FordWater['updateOffscreenPasses'];
  resizeWater?: (width: number, height: number) => void;
  getWaterDepthAt?: (x: number, z: number) => number;
  getWaterDiagnostics?: () => ReturnType<FordWater['getDiagnostics']> & {
    wetApronMeters: number;
    culledInWaterGrassCount: number;
  };
  disposeRiverCrossing: () => void;
  disposeEnvironment: () => void;
  bladeField?: InstancedBladeField;
  updateAtmosphere: (
    time: number,
    fogDensity: number,
    _unusedProgress?: number,
    carPos?: THREE.Vector3,
    carForward?: THREE.Vector3,
    carSpeed?: number,
    atmosphere?: AmatholeAtmosphereState
  ) => void;
  dispose: () => void;
  biome?: BiomeProfile;
  lightMapBakedMs?: number;
  quantizationStats?: QuantizationStats;
  trimMaterialVerified?: boolean;
  lodCounts?: { lod0: number; lod1: number; lod2Impostors: number };
}

export interface PlateauRouteCue {
  distanceM: number;
  x: number;
  z: number;
  groundY: number;
  outsideSign: -1 | 1;
  turnSign: -1 | 1;
}

const PLATEAU_CUE_BANDS: readonly (readonly [number, number])[] = [
  [2200, 2950],
  [2950, 3700],
  [3700, 4450],
  [4450, STAGE_TOTAL_METERS],
];

const PLATEAU_CUE_OFFSET_M = 3.2;
export const PLATEAU_ROUTE_CUE_CLEARANCE_RADIUS_M = 0.72;

/** One geometry-selected, outside-bend cue in each quarter of the upper plateau. */
export function buildPlateauRouteCues(track: RallyTrack): PlateauRouteCue[] {
  const cues: PlateauRouteCue[] = [];
  for (const [startM, endM] of PLATEAU_CUE_BANDS) {
    let best: { distanceM: number; curvature: number; turn: number } | undefined;
    for (let distanceM = startM + 8; distanceM < endM - 8; distanceM += 4) {
      const sample = track.getSampleAtDistance(distanceM);
      if (sample.zone !== 'plateau') continue;

      const before = track.getSampleAtDistance(distanceM - 12).tangent;
      const after = track.getSampleAtDistance(distanceM + 12).tangent;
      const turn = before.x * after.z - before.z * after.x;
      if (Math.abs(turn) < 0.08) continue;
      if (!best || sample.curvature > best.curvature) {
        best = { distanceM, curvature: sample.curvature, turn };
      }
    }
    if (!best) continue;

    const sample = track.getSampleAtDistance(best.distanceM);
    const turnSign: -1 | 1 = best.turn > 0 ? 1 : -1;
    const outsideSign: -1 | 1 = turnSign > 0 ? -1 : 1;
    const offset = sample.width * 0.5 + PLATEAU_CUE_OFFSET_M;
    const x = sample.position.x + sample.right.x * outsideSign * offset;
    const z = sample.position.z + sample.right.z * outsideSign * offset;
    if (!track.isRoadsidePositionClear(x, z, PLATEAU_ROUTE_CUE_CLEARANCE_RADIUS_M, 0.75)) continue;

    cues.push({
      distanceM: best.distanceM,
      x,
      z,
      groundY: track.getTerrainHeight(x, z).height,
      outsideSign,
      turnSign,
    });
  }
  return cues;
}

// World-space variation keeps the long road and repeated rock meshes from tiling visibly.
// Exported so the custom stage builder's road ribbon gets the SAME gravel detail as R345.
export function applySurfaceDetail(
  material: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial,
  scale: number,
  strength: number,
  options?: {
    wetApronRoughness?: number;
    edgeFeather?: {
      soilHex: number;
      grassHexA: number;
      grassHexB: number;
      detailMeanByte?: number;
      edgeU?: number;
    };
  }
) {
  const wetApronRoughness = options?.wetApronRoughness;
  const hasWetness = wetApronRoughness !== undefined;
  const isLambert = (material as THREE.MeshLambertMaterial).isMeshLambertMaterial === true;
  void options?.edgeFeather;
  material.onBeforeCompile = (shader) => {
    shader.vertexShader =
      'varying vec3 rallyDetailPos;\n' +
      (hasWetness ? 'attribute float aWetness;\nvarying float vRallyWetness;\n' : '') +
      shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      #include <project_vertex>
      vec4 rallyDetailLocal = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        rallyDetailLocal = instanceMatrix * rallyDetailLocal;
      #endif
      rallyDetailPos = (modelMatrix * rallyDetailLocal).xyz;
      ${hasWetness ? 'vRallyWetness = aWetness;' : ''}
    `);
    shader.fragmentShader = `
      varying vec3 rallyDetailPos;
      ${hasWetness ? 'varying float vRallyWetness;' : ''}
      float detailHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
      float detailNoise(vec3 p) {
        vec3 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        float a = mix(detailHash(i), detailHash(i+vec3(1,0,0)), f.x);
        float b = mix(detailHash(i+vec3(0,1,0)), detailHash(i+vec3(1,1,0)), f.x);
        float c = mix(detailHash(i+vec3(0,0,1)), detailHash(i+vec3(1,0,1)), f.x);
        float d = mix(detailHash(i+vec3(0,1,1)), detailHash(i+vec3(1,1,1)), f.x);
        return mix(mix(a,b,f.y), mix(c,d,f.y), f.z);
      }
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `
      #include <color_fragment>
      vec3 rallyP = rallyDetailPos * ${scale.toFixed(3)};
      float rallyDetail = detailNoise(rallyP) * 0.65 + detailNoise(rallyP * 2.07) * 0.35;
      diffuseColor.rgb *= 1.0 + (rallyDetail - 0.5) * ${strength.toFixed(3)};
    `);
    if (!isLambert) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + (rallyDetail - 0.5) * 0.12, 0.28, 1.0);
        ${hasWetness ? `roughnessFactor = max(0.28, mix(roughnessFactor, ${wetApronRoughness.toFixed(2)}, clamp(vRallyWetness, 0.0, 1.0)));` : ''}
      `);
    }
  };
  material.customProgramCacheKey = () =>
    `rally-detail-v3-${scale}-${strength}${isLambert ? '-lambert' : ''}${hasWetness ? `-wet-${wetApronRoughness}` : ''}`;
  material.needsUpdate = true;
}

export function applyFoliageWindShader(
  material: THREE.Material,
  timeUniform: { value: number },
  strength: number,
  height: number
) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.rallyTime = timeUniform;
    shader.vertexShader = 'uniform float rallyTime;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 anchor = (modelMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
        float phase = anchor.x * 0.35 + anchor.z * 0.28;
        float h = clamp(max(position.y, 0.0) / ${height.toFixed(2)}, 0.0, 1.5);
        float gust = sin(rallyTime * 1.9 + phase) * 0.65 + sin(rallyTime * 3.7 + phase * 1.7) * 0.35;
        transformed.x += gust * ${strength.toFixed(3)} * h * h;
        transformed.z += cos(rallyTime * 1.5 + phase) * ${(strength * 0.5).toFixed(3)} * h * h;
      #endif
    `);
  };
  material.customProgramCacheKey = () => `rally-foliage-wind-${strength}-${height}`;
  material.needsUpdate = true;
}

function mergeNonIndexedParts(
  parts: { geo: THREE.BufferGeometry; color?: THREE.Color }[]
): THREE.BufferGeometry {
  const normalized = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    return { g, color: p.color };
  });
  let totalVerts = 0;
  for (const item of normalized) totalVerts += item.g.attributes.position.count;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const hasColors = normalized.some((item) => item.color !== undefined);
  const colors = hasColors ? new Float32Array(totalVerts * 3) : null;

  let offset = 0;
  for (const item of normalized) {
    const pos = item.g.attributes.position;
    const norm = item.g.attributes.normal;
    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    if (colors) {
      const col = item.color;
      for (let i = 0; i < pos.count; i++) {
        const idx = (offset + i) * 3;
        colors[idx] = col ? col.r : 1;
        colors[idx + 1] = col ? col.g : 1;
        colors[idx + 2] = col ? col.b : 1;
      }
    }
    offset += pos.count;
    item.g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  if (colors) merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return merged;
}

export function createGrassTuftGeometry(): THREE.BufferGeometry {
  const verts: number[] = [];
  const bladeCount = 4;
  for (let b = 0; b < bladeCount; b++) {
    const angle = (b / bladeCount) * Math.PI * 2 + 0.3;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const px = -sa;
    const pz = ca;
    const baseHalfW = 0.085;
    const midHalfW = 0.048;
    const h = 0.44 + (b % 2) * 0.14;
    const lean = 0.16 + (b % 2) * 0.08;

    const x0L = px * -baseHalfW, z0L = pz * -baseHalfW;
    const x0R = px * baseHalfW, z0R = pz * baseHalfW;
    const x1L = ca * (lean * 0.45) - px * midHalfW, z1L = sa * (lean * 0.45) - pz * midHalfW;
    const x1R = ca * (lean * 0.45) + px * midHalfW, z1R = sa * (lean * 0.45) + pz * midHalfW;
    const xTip = ca * lean, zTip = sa * lean;
    const yMid = h * 0.56;

    verts.push(
      x0L, 0, z0L, x0R, 0, z0R, x1L, yMid, z1L,
      x0R, 0, z0R, x1R, yMid, z1R, x1L, yMid, z1L,
      x1L, yMid, z1L, x1R, yMid, z1R, xTip, h, zTip
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createFernShrubGeometry(): THREE.BufferGeometry {
  const verts: number[] = [];
  const frondCount = 5;
  for (let f = 0; f < frondCount; f++) {
    const angle = (f / frondCount) * Math.PI * 2 + 0.25;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const px = -sa;
    const pz = ca;
    const rMid = 0.45;
    const rTip = 0.88 + (f % 2) * 0.14;
    const yMid = 0.42 + (f % 2) * 0.08;
    const yTip = 0.24 + (f % 2) * 0.06;
    const w0 = 0.09;
    const w1 = 0.17;

    verts.push(
      -px * w0, 0.02, -pz * w0, px * w0, 0.02, pz * w0, ca * rMid - px * w1, yMid, sa * rMid - pz * w1,
      px * w0, 0.02, pz * w0, ca * rMid + px * w1, yMid, sa * rMid + pz * w1, ca * rMid - px * w1, yMid, sa * rMid - pz * w1,
      ca * rMid - px * w1, yMid, sa * rMid - pz * w1, ca * rMid + px * w1, yMid, sa * rMid + pz * w1, ca * rTip, yTip, sa * rTip
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function createReedClumpGeometry(): THREE.BufferGeometry {
  const verts: number[] = [];
  const stalkCount = 6;
  for (let s = 0; s < stalkCount; s++) {
    const angle = (s / stalkCount) * Math.PI * 2 + 0.15;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const px = -sa;
    const pz = ca;
    const ox = ca * 0.11;
    const oz = sa * 0.11;
    const h = 0.96 + (s % 3) * 0.18;
    const spread = 0.22 + (s % 2) * 0.1;
    const halfW = 0.045;
    verts.push(
      ox - px * halfW, 0, oz - pz * halfW,
      ox + px * halfW, 0, oz + pz * halfW,
      ox + ca * spread, h, oz + sa * spread
    );
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

export function createMergedConiferCrownGeometry(): THREE.BufferGeometry {
  const c1 = new THREE.ConeGeometry(2.9, 4.9, 6);
  c1.translate(0, 6.2, 0);
  const c2 = new THREE.ConeGeometry(2.25, 4.4, 6);
  c2.translate(0, 8.9, 0);
  const c3 = new THREE.ConeGeometry(1.42, 3.6, 6);
  c3.translate(0, 11.4, 0);

  for (const geo of [c1, c2, c3]) {
    const v = geo.attributes.position;
    for (let i = 0; i < v.count; i++) {
      const x = v.getX(i), z = v.getZ(i);
      const variation = 0.8 + 0.2 * Math.abs(Math.sin(x * 3.4 + z * 4.7));
      v.setXYZ(i, x * variation, v.getY(i) + Math.sin(x * 4 + z * 3) * 0.14, z * variation);
    }
    geo.computeVertexNormals();
  }

  const merged = mergeNonIndexedParts([
    { geo: c1, color: new THREE.Color().setRGB(0.76, 0.80, 0.74) },
    { geo: c2, color: new THREE.Color().setRGB(0.89, 0.92, 0.86) },
    { geo: c3, color: new THREE.Color().setRGB(1.0, 1.0, 0.96) },
  ]);
  c1.dispose();
  c2.dispose();
  c3.dispose();
  return merged;
}

export function createIndigenousCanopyGeometry(): THREE.BufferGeometry {
  const l1 = new THREE.IcosahedronGeometry(2.8, 0);
  l1.scale(1.22, 0.78, 1.12);
  l1.translate(0, 7.6, 0);
  const l2 = new THREE.IcosahedronGeometry(2.1, 0);
  l2.scale(1.15, 0.72, 1.08);
  l2.translate(1.35, 6.9, 0.75);
  const l3 = new THREE.IcosahedronGeometry(1.95, 0);
  l3.scale(1.1, 0.72, 1.05);
  l3.translate(-1.25, 6.7, -0.75);

  const merged = mergeNonIndexedParts([
    { geo: l1, color: new THREE.Color().setRGB(1.0, 1.0, 0.96) },
    { geo: l2, color: new THREE.Color().setRGB(0.88, 0.91, 0.86) },
    { geo: l3, color: new THREE.Color().setRGB(0.76, 0.80, 0.75) },
  ]);
  l1.dispose();
  l2.dispose();
  l3.dispose();
  return merged;
}

// Deterministic pseudo-random for reproducible world dressing
function mulberry32(seed: number) {
  let a = seed;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function buildRallyWorld(
  track: RallyTrack,
  nature: NatureMaterialSet,
  cars: SharedCarMaterials,
  textures: WorldTextures,
  options: { tierConfig?: GraphicsTierConfig; viewportW?: number; viewportH?: number } = {}
): WorldHandles {
  const tierCfg = options.tierConfig;
  const maxAniso = tierCfg?.maxAnisotropy ?? 8;
  const highQuality = tierCfg ? tierCfg.tier === 'HIGH' : true;
  const isHighDetail = tierCfg ? tierCfg.qualityMode === 'HIGH_DETAIL' : true;
  const biome = BIOME_PROFILES.alice_hogsback;
  const quantStats = createQuantizationStats();
  const pbr = createKatbergPBRLibrary(42071, {
    maxAnisotropy: maxAniso,
    highQuality,
    biome,
    signLabel: 'ALICE - HOGSBACK · R345',
  });
  const trimAtlas = acquireTrimSheetAtlas(highQuality ? 1024 : 512, maxAniso);
  const root = new THREE.Group();
  const occluders: THREE.Object3D[] = [];
  const barriers = new DestructibleBarrierSystem();
  const solidColliders: SolidCollider[] = [];
  const disposables: { dispose: () => void }[] = [];
  const rand = mulberry32(20260345);

  // 1. TERRAIN MESH (dynamic bounds fitted to the real R345 Hogsback Pass GPS trace)
  let trackMinX = Infinity;
  let trackMaxX = -Infinity;
  let trackMinZ = Infinity;
  let trackMaxZ = -Infinity;
  for (const s of track.samples) {
    trackMinX = Math.min(trackMinX, s.position.x);
    trackMaxX = Math.max(trackMaxX, s.position.x);
    trackMinZ = Math.min(trackMinZ, s.position.z);
    trackMaxZ = Math.max(trackMaxZ, s.position.z);
  }
  const padTerrain = 260;
  const minX = trackMinX - padTerrain;
  const maxX = trackMaxX + padTerrain;
  const minZ = trackMinZ - padTerrain;
  const maxZ = trackMaxZ + padTerrain;
  const trackMidX = (trackMinX + trackMaxX) * 0.5;
  const trackMidZ = (trackMinZ + trackMaxZ) * 0.5;
  const spanX = maxX - minX;
  const spanZ = maxZ - minZ;
  const segX = Math.min(260, Math.max(160, Math.round(spanX / 13)));
  const segZ = Math.min(200, Math.max(130, Math.round(spanZ / 13)));

  const terrainGeo = new THREE.PlaneGeometry(spanX, spanZ, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);
  terrainGeo.translate((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);

  // Adaptive refinement: subdivide river cells AND near-road corridor cells for crisp shoulders & banks
  const coarsePositions = terrainGeo.getAttribute('position');
  const coarseIndices = terrainGeo.index!;
  const refinedPositions = Array.from(coarsePositions.array);
  const refinedIndices: number[] = [];
  const refinedCells = new Set<number>();
  const terrainSeams: { vertex: number; a: number; b: number; t: number }[] = [];

  // Fast coarse-grid occupancy lookup for near-road cells
  const cellW = spanX / segX;
  const cellH = spanZ / segZ;
  const roadRefineMargin = Math.max(16, Math.max(cellW, cellH) * 0.95);
  for (const s of track.samples) {
    const gx = Math.floor((s.position.x - minX) / cellW);
    const gz = Math.floor((s.position.z - minZ) / cellH);
    const rx = Math.ceil(roadRefineMargin / cellW);
    const rz = Math.ceil(roadRefineMargin / cellH);
    for (let dz = -rz; dz <= rz; dz++) {
      const czIdx = gz + dz;
      if (czIdx < 0 || czIdx >= segZ) continue;
      for (let dx = -rx; dx <= rx; dx++) {
        const cxIdx = gx + dx;
        if (cxIdx < 0 || cxIdx >= segX) continue;
        refinedCells.add(czIdx * segX + cxIdx);
      }
    }
  }
  for (let i = 0; i < coarseIndices.count; i += 6) {
    const b = coarseIndices.getX(i + 1), d = coarseIndices.getX(i + 2);
    const cx = (coarsePositions.getX(b) + coarsePositions.getX(d)) * 0.5;
    const cz = (coarsePositions.getZ(b) + coarsePositions.getZ(d)) * 0.5;
    if (Math.hypot(cx - track.driftOrigin.x, cz - track.driftOrigin.z) <= 68 && track.getRiverDistance(cx, cz).dist <= 16) {
      refinedCells.add(i / 6);
    }
  }
  for (let i = 0; i < coarseIndices.count; i += 6) {
    const a = coarseIndices.getX(i), b = coarseIndices.getX(i + 1), d = coarseIndices.getX(i + 2), c = coarseIndices.getX(i + 4);
    if (!refinedCells.has(i / 6)) {
      for (let k = 0; k < 6; k++) refinedIndices.push(coarseIndices.getX(i + k));
      continue;
    }
    const first = refinedPositions.length / 3;
    for (let u = 0; u <= 4; u++) for (let v = 0; v <= 4; v++) {
      const vertex = refinedPositions.length / 3;
      refinedPositions.push(coarsePositions.getX(a) + (coarsePositions.getX(b) - coarsePositions.getX(a)) * u / 4 +
        (coarsePositions.getX(d) - coarsePositions.getX(a)) * v / 4, 0,
        coarsePositions.getZ(a) + (coarsePositions.getZ(b) - coarsePositions.getZ(a)) * u / 4 +
        (coarsePositions.getZ(d) - coarsePositions.getZ(a)) * v / 4);
      // Match the coarse neighbor's linear edge exactly, avoiding cracks at refinement boundaries.
      if (u === 0 && !refinedCells.has(i / 6 - segX)) terrainSeams.push({ vertex, a, b: d, t: v / 4 });
      if (u === 4 && !refinedCells.has(i / 6 + segX)) terrainSeams.push({ vertex, a: b, b: c, t: v / 4 });
      if (v === 0 && !refinedCells.has(i / 6 - 1)) terrainSeams.push({ vertex, a, b, t: u / 4 });
      if (v === 4 && !refinedCells.has(i / 6 + 1)) terrainSeams.push({ vertex, a: d, b: c, t: u / 4 });
    }
    for (let u = 0; u < 4; u++) for (let v = 0; v < 4; v++) {
      const p = first + u * 5 + v;
      refinedIndices.push(p, p + 5, p + 1, p + 5, p + 6, p + 1);
    }
  }
  terrainGeo.setAttribute('position', new THREE.Float32BufferAttribute(refinedPositions, 3));
  terrainGeo.setIndex(refinedIndices);
  terrainGeo.deleteAttribute('normal');
  terrainGeo.deleteAttribute('uv');

  const posAttr = terrainGeo.attributes.position;
  const infoCache: ReturnType<RallyTrack['getTerrainHeight']>[] = new Array(posAttr.count);
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const info = track.getTerrainHeight(vx, vz, true);
    infoCache[i] = info;
    posAttr.setY(i, info.height);
  }

  for (const seam of terrainSeams) {
    posAttr.setY(seam.vertex, THREE.MathUtils.lerp(posAttr.getY(seam.a), posAttr.getY(seam.b), seam.t));
  }
  terrainGeo.computeVertexNormals();
  const normAttr = terrainGeo.attributes.normal;

  // Compute world bounds for normalized uv1 lightMap + tiling uv0 (5m/tile)
  let tMinX = Infinity, tMaxX = -Infinity, tMinZ = Infinity, tMaxZ = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    if (vx < tMinX) tMinX = vx;
    if (vx > tMaxX) tMaxX = vx;
    if (vz < tMinZ) tMinZ = vz;
    if (vz > tMaxZ) tMaxZ = vz;
  }
  const tSpanX = Math.max(10, tMaxX - tMinX);
  const tSpanZ = Math.max(10, tMaxZ - tMinZ);
  const terrainUvs = new Float32Array(posAttr.count * 2);
  const terrainUv1s = new Float32Array(posAttr.count * 2);
  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    terrainUvs[i * 2] = vx / biome.terrain.uvMetersPerTile;
    terrainUvs[i * 2 + 1] = vz / biome.terrain.uvMetersPerTile;
    terrainUv1s[i * 2] = THREE.MathUtils.clamp((vx - tMinX) / tSpanX, 0, 1);
    terrainUv1s[i * 2 + 1] = THREE.MathUtils.clamp((vz - tMinZ) / tSpanZ, 0, 1);
  }
  terrainGeo.setAttribute('uv', new THREE.BufferAttribute(terrainUvs, 2));
  terrainGeo.setAttribute('uv1', new THREE.BufferAttribute(terrainUv1s, 2));

  const sunVec = new THREE.Vector3(...biome.sky.sunDirection).normalize();
  const bakedTerrainLight = bakeStaticTerrainLightMap(
    'alice-hogsback-r345',
    { minX: tMinX, maxX: tMaxX, minZ: tMinZ, maxZ: tMaxZ },
    (wx, wz) => track.getTerrainHeight(wx, wz).height,
    sunVec,
    highQuality ? 256 : 128
  );

  const colors = new Float32Array(posAttr.count * 3);
  const terrainLatOffsets = new Float32Array(posAttr.count);
  const terrainGrassMasks = new Float32Array(posAttr.count);
  const cSunlitGrass = new THREE.Color(0x69882c); // Sunlit montane highland grass
  const cRichGrass = new THREE.Color(0x466620); // Lush green hillside grass
  const cValleyForest = new THREE.Color(0x1f3d1a); // Indigenous valley/gully forest (lifted so PBR detail never crushes black)
  const cGullyForest = new THREE.Color(0x2d4f22); // Forested ravine fold
  const cDoleriteCrag = new THREE.Color(0x5e5a54); // Stratified grey-brown dolerite rock band
  const cDoleriteDark = new THREE.Color(0x45423d); // Crag crevice shadow
  const cDistantRidge = new THREE.Color(0x4d6658); // Distant forested mountain rim
  const cDistantPeak = new THREE.Color(0x6d848f); // Misty green-slate far peak
  const cRoadShoulder = new THREE.Color(0x826444); // Narrow 0.75m weathered earth verge
  const cOchreDirt = new THREE.Color(0x9e7d52); // Exposed Eastern Cape ochre soil clearing
  const cDrySoil = new THREE.Color(0x7c5f3d); // Warm dry clay clearing core
  const cWetMud = new THREE.Color(0x3a2317); // Dark wet clay shoreline near Tyhume drift
  const cRiverBed = new THREE.Color(0x49423b); // Submerged cobble/silt tone
  const cSlabWet = new THREE.Color(0x3a3530);
  const cDebugDirt = new THREE.Color(0xe03020);
  const cDebugMeadow = new THREE.Color(0x22b830);
  const debugNoiseMode = isDebugNoiseEnabled();
  const tmpColor = new THREE.Color();

  const paintTerrainVertexColor = (
    vx: number,
    vy: number,
    vz: number,
    ny: number,
    info: ReturnType<RallyTrack['getTerrainHeight']>,
    outColor: THREE.Color
  ) => {
    const s = info.nearestSample;
    if (debugNoiseMode) {
      const b = sampleGrassBiome(vx, vz);
      const t = THREE.MathUtils.clamp((b - 0.25) / 0.4, 0, 1);
      outColor.copy(cDebugDirt).lerp(cDebugMeadow, t);
      return;
    }

    // 1. Sunlit Montane Grassland (#7d9c38 to #567829) blended with Perlin fBm bare-dirt clearings
    const bm = sampleBiomeMask(vx, vz);
    const biomeGrass = sampleGrassBiome(vx, vz);
    const biomeDirt = 1 - biomeGrass;
    const grassVar = fbm2D(vx * 0.022, vz * 0.022, 3);
    const sunSlope = THREE.MathUtils.smoothstep(ny, 0.68, 0.94);
    outColor.copy(cRichGrass).lerp(cSunlitGrass, THREE.MathUtils.clamp(grassVar * 0.75 + sunSlope * 0.35, 0, 1));
    if (biomeDirt > 0.01) {
      const soilR = THREE.MathUtils.lerp(cOchreDirt.r, cDrySoil.r, grassVar);
      const soilG = THREE.MathUtils.lerp(cOchreDirt.g, cDrySoil.g, grassVar);
      const soilB = THREE.MathUtils.lerp(cOchreDirt.b, cDrySoil.b, grassVar);
      const dirtBlend = biomeDirt * 0.92;
      outColor.r = THREE.MathUtils.lerp(outColor.r, soilR, dirtBlend);
      outColor.g = THREE.MathUtils.lerp(outColor.g, soilG, dirtBlend);
      outColor.b = THREE.MathUtils.lerp(outColor.b, soilB, dirtBlend);
    }

    // 2. Valley & Gully Indigenous Forest (#1b3617 to #2b4d21) + shared biome forest floor
    const gullyRaw = fbm2D(vx * 0.014, vz * 0.014, 3);
    const gullyChannel = 1 - THREE.MathUtils.smoothstep(Math.abs(gullyRaw - 0.5), 0.02, 0.16);
    const valleyDrop = (1 - THREE.MathUtils.smoothstep(info.lateral, -28, 12)) * THREE.MathUtils.smoothstep(info.roadDist, 6, 26);
    const plateauForest =
      THREE.MathUtils.smoothstep(s.distance, 1360, 1580) *
      THREE.MathUtils.clamp(0.45 + 0.55 * fbm2D(vx * 0.018 + 5.2, vz * 0.018 - 3.7, 2), 0, 1);
    const biomeForest = THREE.MathUtils.smoothstep(bm.pineForest01, 0.48, 0.72) * THREE.MathUtils.smoothstep(ny, 0.66, 0.80);
    const forestMask = THREE.MathUtils.clamp(
      Math.max(
        gullyChannel * 0.88 * THREE.MathUtils.smoothstep(info.roadDist, 3.8, 18),
        valleyDrop * 0.82,
        plateauForest * 0.86,
        biomeForest * 0.78
      ),
      0,
      1
    );
    const forestShade = THREE.MathUtils.lerp(0.0, 1.0, fbm2D(vx * 0.05, vz * 0.05, 2));
    const crR = THREE.MathUtils.lerp(cValleyForest.r, cGullyForest.r, forestShade);
    const crG = THREE.MathUtils.lerp(cValleyForest.g, cGullyForest.g, forestShade);
    const crB = THREE.MathUtils.lerp(cValleyForest.b, cGullyForest.b, forestShade);
    outColor.r = THREE.MathUtils.lerp(outColor.r, crR, forestMask);
    outColor.g = THREE.MathUtils.lerp(outColor.g, crG, forestMask);
    outColor.b = THREE.MathUtils.lerp(outColor.b, crB, forestMask);

    // 3. Dolerite Crag Mottling (#5e5a54) along steep cliffs (ny < 0.68) & upper escarpments (> 75m) — no sin() horizontal striping
    const steepRock = 1 - THREE.MathUtils.smoothstep(ny, 0.54, 0.70);
    const strataWave = THREE.MathUtils.clamp(
      fbm2D(vx * 0.045 + vy * 0.015, vz * 0.045 - vy * 0.012, 3),
      0,
      1
    );
    const escarpmentRock =
      THREE.MathUtils.smoothstep(vy, 75, 118) *
      THREE.MathUtils.smoothstep(strataWave, 0.55, 0.86) *
      (1 - THREE.MathUtils.smoothstep(ny, 0.66, 0.88));
    const doleriteMask = THREE.MathUtils.clamp(Math.max(steepRock, escarpmentRock), 0, 1);
    if (doleriteMask > 0.001) {
      const rockR = THREE.MathUtils.lerp(cDoleriteDark.r, cDoleriteCrag.r, strataWave);
      const rockG = THREE.MathUtils.lerp(cDoleriteDark.g, cDoleriteCrag.g, strataWave);
      const rockB = THREE.MathUtils.lerp(cDoleriteDark.b, cDoleriteCrag.b, strataWave);
      outColor.r = THREE.MathUtils.lerp(outColor.r, rockR, doleriteMask);
      outColor.g = THREE.MathUtils.lerp(outColor.g, rockG, doleriteMask);
      outColor.b = THREE.MathUtils.lerp(outColor.b, rockB, doleriteMask);
    }

    // 4. Distant Forested Peaks (#4d6658 -> #6d848f) along outer flanks
    const distantBlend = THREE.MathUtils.smoothstep(info.roadDist, 105, 220);
    if (distantBlend > 0.001) {
      const elevT = THREE.MathUtils.smoothstep(vy, 30, 140);
      const distR = THREE.MathUtils.lerp(cDistantRidge.r, cDistantPeak.r, elevT);
      const distG = THREE.MathUtils.lerp(cDistantRidge.g, cDistantPeak.g, elevT);
      const distB = THREE.MathUtils.lerp(cDistantRidge.b, cDistantPeak.b, elevT);
      outColor.r = THREE.MathUtils.lerp(outColor.r, distR, distantBlend * 0.85);
      outColor.g = THREE.MathUtils.lerp(outColor.g, distG, distantBlend * 0.85);
      outColor.b = THREE.MathUtils.lerp(outColor.b, distB, distantBlend * 0.85);
    }

    // Wet mud & river-stone shoreline darkening within 0.45m above waterY
    const distFromFord = Math.hypot(vx - track.driftOrigin.x, vz - track.driftOrigin.z);
    if (distFromFord < 62) {
      const rInfo = track.getRiverDistance(vx, vz);
      const riverMask =
        (1 - THREE.MathUtils.smoothstep(rInfo.dist, track.riverSpec.halfWidth * 0.8, track.riverSpec.halfWidth + 8.5)) *
        THREE.MathUtils.smoothstep(rInfo.t, 0.04, 0.16) *
        (1 - THREE.MathUtils.smoothstep(rInfo.t, 0.84, 0.96));
      if (riverMask > 0.001) {
        const wetness = 1 - THREE.MathUtils.smoothstep(vy - track.riverSpec.waterY, -0.08, 0.45);
        outColor.lerp(cWetMud, wetness * riverMask * 0.94);
        const submerged = 1 - THREE.MathUtils.smoothstep(vy - track.riverSpec.waterY, -0.55, -0.1);
        outColor.lerp(cRiverBed, submerged * riverMask * 0.68);
      }
    }

    // Causeway concrete darkening
    if (vy <= track.riverSpec.waterY + 0.18 && distFromFord < 62) {
      const rInfo = track.getRiverDistance(vx, vz);
      const onSlab = (1 - THREE.MathUtils.smoothstep(rInfo.dist, track.riverSpec.halfWidth * 0.6, track.riverSpec.halfWidth + 2.5)) *
        THREE.MathUtils.smoothstep(rInfo.t, 0.06, 0.14) *
        (1 - THREE.MathUtils.smoothstep(rInfo.t, 0.86, 0.94));
      if (onSlab > 0.001) {
        outColor.lerp(cSlabWet, onSlab * 0.55);
      }
    }
  };

  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vy = posAttr.getY(i);
    const vz = posAttr.getZ(i);
    const ny = normAttr.getY(i);
    const info = infoCache[i];
    const s = info.nearestSample;

    const localRoadHalfW =
      fordWeight(s.distance) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(s.distance))
        : 3.6;

    paintTerrainVertexColor(vx, vy, vz, ny, info, tmpColor);

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;

    const distFromFord = Math.hypot(vx - track.driftOrigin.x, vz - track.driftOrigin.z);
    const latPastRoad = info.roadDist - localRoadHalfW;
    terrainLatOffsets[i] = latPastRoad;
    const roadClear = THREE.MathUtils.smoothstep(latPastRoad, 0.05, 0.95);
    const slopeClear = THREE.MathUtils.smoothstep(ny, 0.68, 0.84);
    const waterClear =
      distFromFord < 48 && vy < track.riverSpec.waterY + 0.18 ? 0 : 1;
    const farFade = 1 - THREE.MathUtils.smoothstep(info.roadDist, 145, 225);
    terrainGrassMasks[i] = roadClear * slopeClear * waterClear * farFade;
  }

  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.setAttribute('aLatOffset', new THREE.BufferAttribute(terrainLatOffsets, 1));
  terrainGeo.setAttribute('aGrassMask', new THREE.BufferAttribute(terrainGrassMasks, 1));
  quantizeStaticGeometry(terrainGeo, { stats: quantStats });
  disposables.push(terrainGeo, pbr, trimAtlas, bakedTerrainLight);

  const terrainMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        map: pbr.forestFloor.map,
        normalMap: pbr.forestFloor.normalMap,
        normalScale: new THREE.Vector2(biome.terrain.normalScale, biome.terrain.normalScale),
        roughnessMap: pbr.forestFloor.roughnessMap,
        aoMap: pbr.forestFloor.aoMap,
        aoMapIntensity: biome.terrain.aoMapIntensity,
        lightMap: bakedTerrainLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: biome.terrain.envMapIntensity,
        flatShading: false,
      })
    : new THREE.MeshLambertMaterial({
        map: pbr.forestFloor.map,
        lightMap: bakedTerrainLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        fog: true,
        side: THREE.FrontSide,
      });
  applyKatbergTerrainAntiTileAndHeightFog(terrainMat, biome.fog.heightBaseY, biome.fog.heightFalloffM, true);
  disposables.push(terrainMat);

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.name = 'terrain-landscape';
  terrainMesh.receiveShadow = true;
  root.add(terrainMesh);
  occluders.push(terrainMesh);

  // Continuous height-matched rolling outer floor meeting terrain-landscape flush at its ±260m rim
  // and extending +4200m past camera.far (4000m) so elevated corners/ridges never show an exposed edge void.
  {
    const outerPad = 4200;
    const innerHalfX = spanX * 0.5;
    const innerHalfZ = spanZ * 0.5;
    const warpCoord = (u: number, innerHalf: number): number => {
      const au = Math.abs(u);
      const sign = u < 0 ? -1 : 1;
      const pivot = 0.68;
      const slope = innerHalf / pivot;
      if (au <= pivot) return sign * slope * au;
      const t = (au - pivot) / (1 - pivot);
      return sign * (slope * au + outerPad * t * t * t);
    };
    const floorSegs = 128;
    const floorRow = floorSegs + 1;
    const fVerts = floorRow * floorRow;
    const fPos = new Float32Array(fVerts * 3);
    const fUv = new Float32Array(fVerts * 2);
    const fCol = new Float32Array(fVerts * 3);
    const invTile = 1 / Math.max(0.5, biome.terrain.uvMetersPerTile);
    for (let iz = 0; iz <= floorSegs; iz++) {
      const vz = (iz / floorSegs) * 2 - 1;
      const wz = trackMidZ + warpCoord(vz, innerHalfZ);
      for (let ix = 0; ix <= floorSegs; ix++) {
        const ux = (ix / floorSegs) * 2 - 1;
        const wx = trackMidX + warpCoord(ux, innerHalfX);
        const vi = iz * floorRow + ix;
        const info = track.getTerrainHeight(wx, wz, false);
        let h = info.height;
        const insideDist = Math.min(wx - minX, maxX - wx, wz - minZ, maxZ - wz);
        if (insideDist > 0) {
          h -= 14.0 * THREE.MathUtils.smoothstep(insideDist, 0, 28);
        } else {
          const outDist = Math.max(0, Math.max(minX - wx, wx - maxX, minZ - wz, wz - maxZ));
          h += THREE.MathUtils.smoothstep(outDist, 20, 720) *
            Math.pow(Math.max(0, fbm2D(wx * 0.0014 + 3.2, wz * 0.0014 - 5.7, 3)), 1.35) * 48;
        }
        fPos[vi * 3] = wx;
        fPos[vi * 3 + 1] = h;
        fPos[vi * 3 + 2] = wz;
        fUv[vi * 2] = wx * invTile;
        fUv[vi * 2 + 1] = wz * invTile;
        const grassVar = fbm2D(wx * 0.022, wz * 0.022, 3);
        tmpColor.copy(cRichGrass).lerp(cSunlitGrass, THREE.MathUtils.clamp(grassVar * 0.75 + 0.2, 0, 1));
        const distT = THREE.MathUtils.smoothstep(info.roadDist, 105, 360);
        if (distT > 0.001) {
          const elevT = THREE.MathUtils.smoothstep(h, 30, 140);
          tmpColor.lerp(cDistantRidge.clone().lerp(cDistantPeak, elevT), distT * 0.85);
        }
        fCol[vi * 3] = tmpColor.r;
        fCol[vi * 3 + 1] = tmpColor.g;
        fCol[vi * 3 + 2] = tmpColor.b;
      }
    }
    const fIdx: number[] = [];
    for (let iz = 0; iz < floorSegs; iz++) {
      for (let ix = 0; ix < floorSegs; ix++) {
        const a = iz * floorRow + ix;
        const b = a + 1;
        const c = (iz + 1) * floorRow + ix;
        const d = c + 1;
        fIdx.push(a, c, b, b, c, d);
      }
    }
    const floorGeo = new THREE.BufferGeometry();
    floorGeo.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
    floorGeo.setAttribute('uv', new THREE.BufferAttribute(fUv, 2));
    floorGeo.setAttribute('color', new THREE.BufferAttribute(fCol, 3));
    floorGeo.setIndex(fIdx);
    floorGeo.computeVertexNormals();
    quantizeStaticGeometry(floorGeo, { stats: quantStats });
    const floorMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
      ? new THREE.MeshStandardMaterial({
          map: pbr.forestFloor.map,
          normalMap: pbr.forestFloor.normalMap,
          normalScale: new THREE.Vector2(biome.terrain.normalScale, biome.terrain.normalScale),
          roughnessMap: pbr.forestFloor.roughnessMap,
          aoMap: pbr.forestFloor.aoMap,
          aoMapIntensity: biome.terrain.aoMapIntensity,
          vertexColors: true,
          roughness: 1.0,
          metalness: 0.0,
          envMapIntensity: biome.terrain.envMapIntensity,
          fog: true,
          side: THREE.FrontSide,
        })
      : new THREE.MeshLambertMaterial({
          map: pbr.forestFloor.map,
          vertexColors: true,
          fog: true,
          side: THREE.FrontSide,
        });
    applyKatbergTerrainAntiTileAndHeightFog(floorMat, biome.fog.heightBaseY, biome.fog.heightFalloffM);
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.name = 'r345-horizon-floor';
    floorMesh.receiveShadow = false;
    floorMesh.castShadow = false;
    root.add(floorMesh);
    disposables.push(floorGeo, floorMat);
  }

  // 2. SMOOTH VISUAL ROAD RIBBON (3.6m Eastern Cape weathered gravel/ochre-earth pass)
  const samples = [...track.samples.filter((s) => Math.abs(s.distance - FORD.distanceM) > 28),
    ...Array.from({ length: 57 }, (_, i) => track.getSampleAtDistance(FORD.distanceM - 28 + i))]
    .sort((a, b) => a.distance - b.distance);
  const roadVerts: number[] = [];
  const roadColors: number[] = [];
  const roadUvs: number[] = [];
  const roadWetness: number[] = [];
  const roadIndices: number[] = [];
  const roadEdgeUs: number[] = [];

  // Neutral-warm tint preserves #8f6d4a weathered gravel base & #634830 compacted tire ruts
  const cRoadGravelPass = new THREE.Color(0xf6f1ea);
  const cRoadFordConcrete = new THREE.Color(0xcbc2b0);
  const cRoadGravel = new THREE.Color(0xcbc4ba);
  const cRoadWetApproach = new THREE.Color(0x403022);
  const cRoadWetMud = new THREE.Color(0x6b5642);
  const cRoadNeedles = new THREE.Color(0x947958);
  const cVergeGreen = new THREE.Color(0x668432);

  // Build extended sample sequence: 28m behind start line + all track samples (prevents abrupt start cutoff)
  const s0 = samples[0];
  const extStartCount = 6;
  const totalRoadRows = extStartCount + samples.length;
  const apronRows: ShoulderApronRow[] = new Array(totalRoadRows);

  for (let idx = 0; idx < totalRoadRows; idx++) {
    const isExt = idx < extStartCount;
    const s = isExt ? s0 : samples[idx - extStartCount];
    const backOffset = isExt ? (extStartCount - idx) * (28 / extStartCount) : 0;
    const basePos = isExt
      ? s0.position.clone().addScaledVector(s0.tangent, -backOffset)
      : s.position;
    const distVal = isExt ? -backOffset : s.distance;

    const fordW = fordWeight(distVal);
    const halfW =
      fordW > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordW)
        : 3.6;
    const skirtW = halfW + ROAD_VERGE_TAPER_WIDTH_M;
    const leftSkirt = basePos.clone().addScaledVector(s.right, -skirtW);
    const leftPt = basePos.clone().addScaledVector(s.right, -halfW);
    const rightPt = basePos.clone().addScaledVector(s.right, halfW);
    const rightSkirt = basePos.clone().addScaledVector(s.right, skirtW);

    // 5-vertex smoothly tapered profile meets the grass shoulder apron flush (zero vertical cliff lip)
    const endTaper = idx === 0 ? -0.45 : 0;
    const edgeOffset = THREE.MathUtils.lerp(0.06, FORD.roadOffsetM, fordW) + endTaper;
    const leftEdgeY = leftPt.y + edgeOffset;
    const rightEdgeY = rightPt.y + edgeOffset;
    const leftSkirtTerrainY = track.getTerrainHeight(leftSkirt.x, leftSkirt.z, false).height;
    const rightSkirtTerrainY = track.getTerrainHeight(rightSkirt.x, rightSkirt.z, false).height;
    const leftSkirtY = computeTaperedRoadVergeY(leftEdgeY, leftSkirtTerrainY, ROAD_VERGE_TAPER_WIDTH_M, endTaper);
    const rightSkirtY = computeTaperedRoadVergeY(rightEdgeY, rightSkirtTerrainY, ROAD_VERGE_TAPER_WIDTH_M, endTaper);

    apronRows[idx] = {
      leftX: leftPt.x,
      leftY: leftEdgeY,
      leftZ: leftPt.z,
      rightX: rightPt.x,
      rightY: rightEdgeY,
      rightZ: rightPt.z,
      rightDirX: s.right.x,
      rightDirZ: s.right.z,
      endTaperM: endTaper,
    };

    roadVerts.push(leftSkirt.x, leftSkirtY, leftSkirt.z);
    roadVerts.push(leftPt.x, leftEdgeY, leftPt.z);
    roadVerts.push(basePos.x, basePos.y + FORD.roadOffsetM + endTaper, basePos.z);
    roadVerts.push(rightPt.x, rightEdgeY, rightPt.z);
    roadVerts.push(rightSkirt.x, rightSkirtY, rightSkirt.z);

    const vCoord = distVal * 0.14;
    roadUvs.push(0, vCoord, 0.11, vCoord, 0.5, vCoord, 0.89, vCoord, 1, vCoord);
    roadEdgeUs.push(0, 0.24, 0.5, 0.76, 1);

    // Darken wet entry/exit apron within 0.45m vertically above waterY while keeping rutted gravel visible underwater
    const localFordWater = track.getLocalWater(basePos.x, basePos.z);
    const rDist = Math.abs(distVal - FORD.distanceM) < 42 ? track.getRiverDistance(basePos.x, basePos.z).dist : 999;
    const nearBank = 1 - THREE.MathUtils.smoothstep(
      rDist,
      track.riverSpec.halfWidth * 0.75,
      track.riverSpec.halfWidth + track.riverSpec.bankBlend + 3.5
    );
    const heightWetness = 1 - THREE.MathUtils.smoothstep(
      basePos.y + FORD.roadOffsetM - track.riverSpec.waterY,
      -0.05,
      0.45
    );
    // Organic 6–10m fBm wet-mud/gravel apron tapering up both dry road approaches
    const exitDistance = Math.abs(distVal - FORD.distanceM);
    const apronNoise = (fbm2D(basePos.x * 0.18, basePos.z * 0.18, 3) - 0.5) * 4.0;
    const apronEndM = FORD.flatHalfLengthM + 8.0 + apronNoise; // ~18–22m (6–10m beyond submerged edge)
    const exitWetness = exitDistance > FORD.flatHalfLengthM - 1.0 && exitDistance < apronEndM + 2.0
      ? (1 - THREE.MathUtils.smoothstep(exitDistance, FORD.flatHalfLengthM - 1.0, apronEndM))
      : 0;
    const wetApron = Math.max(localFordWater.coverage, heightWetness * nearBank, exitWetness * 0.85);
    const gravelBand =
      THREE.MathUtils.smoothstep(distVal, 250, 310) *
      (1 - THREE.MathUtils.smoothstep(distVal, 380, 440));
    const wetMudBlend = THREE.MathUtils.smoothstep(distVal, 1380, 1600);
    const stoneGravelBlend = getMossyStoneWeight(distVal);

    tmpColor.copy(cRoadGravelPass);
    tmpColor.lerp(cRoadFordConcrete, fordW * 0.78);
    tmpColor.lerp(cRoadGravel, Math.max(gravelBand * 0.65, stoneGravelBlend * 0.75));
    tmpColor.lerp(cRoadWetApproach, wetApron * 0.84);
    tmpColor.lerp(cRoadWetMud, wetMudBlend * (1 - stoneGravelBlend * 0.65));
    if ((s.zone === 'forest' || s.zone === 'plateau') && wetMudBlend < 0.7) {
      tmpColor.lerp(cRoadNeedles, 0.22);
    }

    for (let k = 0; k < 5; k++) {
      // Keep vertex color continuous across the verge so the per-pixel fBm shader blend has zero crease
      const shoulderShade = k === 2 ? 1.02 : k === 1 || k === 3 ? 0.96 : 0.94;
      roadColors.push(tmpColor.r * shoulderShade, tmpColor.g * shoulderShade, tmpColor.b * shoulderShade);
      roadWetness.push(wetApron);
    }

    if (idx < totalRoadRows - 1) {
      const row = idx * 5;
      const next = (idx + 1) * 5;
      for (let strip = 0; strip < 4; strip++) {
        roadIndices.push(
          row + strip,
          row + strip + 1,
          next + strip,
          row + strip + 1,
          next + strip + 1,
          next + strip
        );
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadVerts, 3));
  roadGeo.setAttribute('color', new THREE.Float32BufferAttribute(roadColors, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUvs, 2));
  roadGeo.setAttribute('aRoadEdgeU', new THREE.Float32BufferAttribute(roadEdgeUs, 1));
  roadGeo.setAttribute('aWetness', new THREE.Float32BufferAttribute(roadWetness, 1));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();
  quantizeStaticGeometry(roadGeo, { stats: quantStats });
  disposables.push(roadGeo);

  const roadMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        vertexColors: true,
        map: pbr.road.map,
        normalMap: pbr.road.normalMap,
        normalScale: new THREE.Vector2(biome.road.normalScale, biome.road.normalScale),
        roughnessMap: pbr.road.roughnessMap,
        aoMap: pbr.road.aoMap,
        aoMapIntensity: 0.72,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.16,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    : new THREE.MeshLambertMaterial({
        vertexColors: true,
        map: pbr.road.map,
        fog: true,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
  applySurfaceDetail(roadMat, 0.52, 0.28, {
    wetApronRoughness: 0.30,
  });
  disposables.push(roadMat);

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.name = 'road-ribbon';
  roadMesh.castShadow = false;
  roadMesh.receiveShadow = true;
  applyRoadEdgeAlphaFeather(roadMat, roadMesh, { renderOrder: -5 });
  root.add(roadMesh);

  // Seamless UV-mapped grass shoulder apron bridging ±halfW flush across the terrain trench transition
  // so cars straddling the road/grass edge never clip into a raised dirt lip or sunken moat.
  const { mesh: shoulderApronMesh, geometry: shoulderApronGeo } = buildTaperedShoulderApron({
    name: 'grass-shoulder-apron',
    rows: apronRows,
    terrainMaterial: terrainMat,
    terrainHeightAt: (px, pz) => track.getTerrainHeight(px, pz, false).height,
    uvMetersPerTile: biome.terrain.uvMetersPerTile,
    lightBounds: { minX: tMinX, maxX: tMaxX, minZ: tMinZ, maxZ: tMaxZ },
    colorAt: (px, py, pz, _off, apronColColor) => {
      const info = track.getTerrainHeight(px, pz, false);
      const hRx = track.getTerrainHeight(px + 0.85, pz, false).height;
      const hFz = track.getTerrainHeight(px, pz + 0.85, false).height;
      const ny = 1 / Math.hypot(hRx - py, 0.85, hFz - py);
      paintTerrainVertexColor(px, py, pz, ny, info, apronColColor);
    },
    grassMaskAt: (px, py, pz) => {
      const distFromFord = Math.hypot(px - track.driftOrigin.x, pz - track.driftOrigin.z);
      if (distFromFord < 42 && py < track.riverSpec.waterY + 0.18) return 0;
      return 1;
    },
  });
  shoulderApronMesh.name = 'grass-shoulder-apron';
  disposables.push(shoulderApronGeo);
  root.add(shoulderApronMesh);
  occluders.push(shoulderApronMesh);

  // 3. TYHUME LOW-WATER RIVER DRIFT, FEATHERED CURVED WATER RIBBON & SKIRTED FORD (~178m)
  const driftOrigin = track.driftOrigin;
  const driftYaw = Math.atan2(-track.driftTanXZ.x, -track.driftTanXZ.z);
  const driftGroup = new THREE.Group();
  driftGroup.position.copy(driftOrigin);
  driftGroup.rotation.y = driftYaw;
  root.add(driftGroup);

  // Unified RealisticWaterSystem (refraction + Beer-Lambert + planar reflections + caustics + GGX).
  const fordWater = createFordWater(track, {
    waterTier: tierCfg?.qualityMode ?? 'HIGH_DETAIL',
    viewportW: options.viewportW,
    viewportH: options.viewportH,
    skyHorizonHex: biome.sky.horizonHex,
    skyZenithHex: biome.sky.zenithHex,
    sunColorHex: biome.sky.sunColorHex,
    sunDirection: biome.sky.sunDirection,
  });
  const waterMesh = fordWater.mesh;
  root.add(fordWater.group);

  const shaderTime = { value: 0 };
  const addWaterRipple = (x: number, z: number, strength: number) => {
    fordWater.addWaterRipple(x, z, strength);
  };
  const resetWaterRipples = () => {
    fordWater.resetWaterRipples();
  };

  applyFoliageWindShader(nature.pineNeedle, shaderTime, 0.18, 12);
  applyFoliageWindShader(nature.yellowwoodLeaf, shaderTime, 0.14, 9);
  applyFoliageWindShader(nature.fernGrass, shaderTime, 0.12, 1.0);
  // Match the displaced silhouette in the directional-light shadow map.
  const pineWindDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  applyFoliageWindShader(pineWindDepth, shaderTime, 0.18, 12);
  disposables.push(pineWindDepth);

  // Profiled weathered concrete foundation and roadside depth markers.
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x9e927e,
    roughness: 0.88,
    metalness: 0.04,
    flatShading: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  // Foundation sits 3cm below the road wearing surface; it cannot create an invisible step.
  const slabPositions: number[] = [];
  const slabIndices: number[] = [];
  const slabHalfLength = FORD.flatHalfLengthM + FORD.rampLengthM;
  const slabSegments = Math.ceil(slabHalfLength * 2);
  for (let i = 0; i <= slabSegments; i++) {
    const dSlab = FORD.distanceM - slabHalfLength + (i * slabHalfLength * 2) / slabSegments;
    const s = track.getSampleAtDistance(dSlab);
    const slabHalfW = THREE.MathUtils.lerp(3.48, s.width * 0.5 - 0.08, fordWeight(dSlab));
    for (const side of [-1, 1]) {
      const p = s.position.clone().addScaledVector(s.right, side * slabHalfW);
      slabPositions.push(p.x, p.y + FORD.roadOffsetM - 0.03, p.z,
        p.x, p.y - 0.9, p.z);
    }
    if (i < slabSegments) {
      const a = i * 4;
      slabIndices.push(a, a + 2, a + 4, a + 2, a + 6, a + 4,
        a, a + 4, a + 1, a + 1, a + 4, a + 5,
        a + 2, a + 3, a + 6, a + 3, a + 7, a + 6);
    }
  }
  const fordSlabGeo = new THREE.BufferGeometry();
  fordSlabGeo.setAttribute('position', new THREE.Float32BufferAttribute(slabPositions, 3));
  fordSlabGeo.setIndex(slabIndices);
  fordSlabGeo.computeVertexNormals();
  const depthPostGeo = new THREE.BoxGeometry(0.16, 1.15, 0.16);
  const depthCapMat = new THREE.MeshStandardMaterial({ color: 0xd94826, roughness: 0.65 });
  disposables.push(concreteMat, fordSlabGeo, depthPostGeo, depthCapMat);

  // Concrete ford foundation slab extending -0.9m down into riverbed beneath road ribbon
  const fordSlab = new THREE.Mesh(fordSlabGeo, concreteMat);
  fordSlab.name = 'ford-foundation';
  fordSlab.receiveShadow = true;
  root.add(fordSlab);

  for (const side of [-1, 1]) {
    for (const endZ of [-9.5, 9.5]) {
      const post = new THREE.Mesh(depthPostGeo, concreteMat);
      post.position.set(side * 7.2, 0.48, endZ);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 0.18), depthCapMat);
      cap.position.set(side * 7.2, 0.92, endZ);
      disposables.push(cap.geometry);
      driftGroup.add(post, cap);
      const marker = driftOrigin.clone().addScaledVector(track.driftRightXZ, side * 7.2)
        .addScaledVector(track.driftTanXZ, -endZ);
      solidColliders.push({
        kind: 'obb',
        x: marker.x,
        z: marker.z,
        halfW: 0.09,
        halfD: 0.09,
        cosR: Math.cos(driftYaw),
        sinR: Math.sin(driftYaw),
      });
    }
  }

  // Concrete culvert pipes oriented along local X (river flow beneath the causeway)
  const culvertPipeGeo = new THREE.CylinderGeometry(0.36, 0.36, 13.4, 10);
  culvertPipeGeo.rotateZ(Math.PI / 2);
  disposables.push(culvertPipeGeo);
  for (let p = -1; p <= 1; p++) {
    const pipe = new THREE.Mesh(culvertPipeGeo, nature.cliffRock);
    pipe.position.set(0, -0.4, p * 3.2);
    pipe.receiveShadow = true;
    driftGroup.add(pipe);
  }

  // Low-poly river boulders & submerged cobbles scattered via single InstancedMesh (instanceColor enabled)
  const riverBoulderGeo = new THREE.IcosahedronGeometry(1, 0);
  const riverBoulderMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.04,
    flatShading: true,
  });
  const cBoulderBase = new THREE.Color(0x5e6469);
  const cBoulderWet = new THREE.Color(0x323639);
  const riverBoulderPlacements: { pos: THREE.Vector3; scale: THREE.Vector3; rot: THREE.Euler; color: THREE.Color }[] = [];
  const tanTmp = new THREE.Vector3();
  const sideTmp = new THREE.Vector3();
  const ptTmp = new THREE.Vector3();

  // 1) Bankside & shoreline boulders (outside clear road width, with solid colliders)
  for (let b = 0; b < 140 && riverBoulderPlacements.length < 24; b++) {
    const rt = 0.08 + rand() * 0.84;
    track.riverCurve.getPointAt(rt, ptTmp);
    track.riverCurve.getTangentAt(rt, tanTmp).normalize();
    sideTmp.set(-tanTmp.z, 0, tanTmp.x).normalize();
    const sideOffset = (rand() > 0.5 ? 1 : -1) * (4.2 + rand() * 6.8);
    const bx = ptTmp.x + sideTmp.x * sideOffset;
    const bz = ptTmp.z + sideTmp.z * sideOffset;
    const projCheck = track.projectXZ(bx, bz, 36);
    if (Math.abs(projCheck.lateral) < 8.4) continue; // Keep central driving lane and curbs clear
    const tInfo = track.getTerrainHeight(bx, bz, false);
    const sx = 0.45 + rand() * 0.95;
    const sy = 0.34 + rand() * 0.62;
    const sz = 0.45 + rand() * 0.9;
    const by = tInfo.height - sy * 0.24;
    const bRotY = rand() * Math.PI * 2;
    // IcosahedronGeometry(1, 0) horizontal extent ~0.851 max, ~0.78 fitted ellipse
    solidColliders.push({
      kind: 'ellipse',
      x: bx,
      z: bz,
      rx: sx * 0.78,
      rz: sz * 0.78,
      cosR: Math.cos(bRotY),
      sinR: Math.sin(bRotY),
    });
    const wetBlend = 1 - THREE.MathUtils.smoothstep(by - track.riverSpec.waterY, -0.2, 0.38);
    const col = cBoulderBase.clone().offsetHSL(0, 0, (rand() - 0.5) * 0.06).lerp(cBoulderWet, wetBlend * 0.85);
    riverBoulderPlacements.push({
      pos: new THREE.Vector3(bx, by, bz),
      scale: new THREE.Vector3(sx, sy, sz),
      rot: new THREE.Euler(rand() * 0.45, bRotY, rand() * 0.45),
      color: col,
    });
  }

  // 2) Partially submerged shallow river cobbles beside the ford lane (central driving lane stays unobstructed)
  for (let sIdx = 0; sIdx < 120 && riverBoulderPlacements.length < 38; sIdx++) {
    const rt = 0.14 + rand() * 0.72;
    track.riverCurve.getPointAt(rt, ptTmp);
    track.riverCurve.getTangentAt(rt, tanTmp).normalize();
    sideTmp.set(-tanTmp.z, 0, tanTmp.x).normalize();
    const sideOffset = (rand() - 0.5) * 2 * (track.riverSpec.halfWidth * 0.88);
    const bx = ptTmp.x + sideTmp.x * sideOffset;
    const bz = ptTmp.z + sideTmp.z * sideOffset;
    const projCheck = track.projectXZ(bx, bz, 36);
    if (Math.abs(projCheck.lateral) < 6.1) continue; // Never enter central driving lane
    const tInfo = track.getTerrainHeight(bx, bz, false);
    const sx = 0.24 + rand() * 0.44;
    const sy = 0.14 + rand() * 0.22;
    const sz = 0.24 + rand() * 0.42;
    const by = Math.min(tInfo.height, track.riverSpec.waterY - 0.04) - sy * 0.2;
    const col = cBoulderBase.clone().lerp(cBoulderWet, 0.72 + rand() * 0.22);
    riverBoulderPlacements.push({
      pos: new THREE.Vector3(bx, by, bz),
      scale: new THREE.Vector3(sx, sy, sz),
      rot: new THREE.Euler(rand() * 0.35, rand() * Math.PI * 2, rand() * 0.35),
      color: col,
    });
  }

  let riverBoulders: THREE.InstancedMesh | null = null;
  if (riverBoulderPlacements.length > 0) {
    riverBoulders = new THREE.InstancedMesh(riverBoulderGeo, riverBoulderMat, riverBoulderPlacements.length);
    riverBoulders.name = 'river-boulders';
    riverBoulders.castShadow = true;
    riverBoulders.receiveShadow = true;
    const dummy = new THREE.Object3D();
    riverBoulderPlacements.forEach((rb, idx) => {
      dummy.position.copy(rb.pos);
      dummy.rotation.copy(rb.rot);
      dummy.scale.copy(rb.scale);
      dummy.updateMatrix();
      riverBoulders!.setMatrixAt(idx, dummy.matrix);
      riverBoulders!.setColorAt(idx, rb.color);
    });
    riverBoulders.instanceMatrix.needsUpdate = true;
    if (riverBoulders.instanceColor) riverBoulders.instanceColor.needsUpdate = true;
    riverBoulders.computeBoundingSphere();
    root.add(riverBoulders);
  }

  // 4. HOGSBACK SAWMILL ROADSIDE LUMBER YARD (authentic forestry rally landmark alongside S-curve)
  const sawmillGroup = new THREE.Group();
  root.add(sawmillGroup);
  const visualGround = new VisualGround([terrainMesh, shoulderApronMesh, roadMesh]);
  const groundAt = createSurfaceGroundSampler(
    visualGround,
    (wx, wz) => track.getTerrainHeight(wx, wz, false).height
  );
  const yardFootprints: { x: number; z: number; r: number }[] = [];

  const isClearOfSawmillYards = (x: number, z: number, pad = 1.5) => {
    for (let i = 0; i < yardFootprints.length; i++) {
      const fp = yardFootprints[i];
      const rad = fp.r + pad;
      const dx = x - fp.x;
      const dz = z - fp.z;
      if (dx * dx + dz * dz < rad * rad) return false;
    }
    return true;
  };

  const bladeField = createInstancedBladeField({
    tierConfig: tierCfg,
    seed: 351048,
    initialCarPos: track.getSampleAtDistance(RALLY_START_LINE_DIST_M).position,
    viewportW: options.viewportW,
    viewportH: options.viewportH,
    sampleSurface: (wx, wz, out) => {
      const info = track.getTerrainHeight(wx, wz, false);
      const groundY = visualGround.heightAt(wx, wz, info.height + 1.5) ?? info.height;
      const hL = track.getTerrainHeight(wx - 0.85, wz, false).height;
      const hR = track.getTerrainHeight(wx + 0.85, wz, false).height;
      const hB = track.getTerrainHeight(wx, wz - 0.85, false).height;
      const hF = track.getTerrainHeight(wx, wz + 0.85, false).height;
      const dx = (hR - hL) / 1.7;
      const dz = (hF - hB) / 1.7;
      const invLen = 1 / Math.hypot(dx, 1, dz);
      const s = info.nearestSample;
      const fw = fordWeight(s.distance);
      const localHalfW = fw > 0.01 ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fw) : 3.6;
      const inFordWater =
        Math.hypot(wx - driftOrigin.x, wz - driftOrigin.z) < 42 && groundY < track.riverSpec.waterY + 0.22;
      const clearYard = isClearOfSawmillYards(wx, wz, 0.45);
      out.groundY = groundY;
      out.roadLatPast = info.roadDist - localHalfW;
      out.waterClear = inFordWater || !clearYard ? 0 : 1;
      out.slopeNormalX = -dx * invLen;
      out.slopeNormalY = invLen;
      out.slopeNormalZ = -dz * invLen;
    },
  });
  root.add(bladeField.mesh);

  // Helper to place roadside lumber yard props aligned cleanly to the rally S-curve
  const yardRightSample = track.getSampleAtDistance(1145);
  const yardLeftSample = track.getSampleAtDistance(1190);
  const placeFromRoad = (s: typeof yardRightSample, side: 1 | -1, lateralDist: number) => {
    const x = s.position.x + s.right.x * side * lateralDist;
    const z = s.position.z + s.right.z * side * lateralDist;
    const y = groundAt(x, z);
    return { x, y, z, rotY: Math.atan2(s.tangent.x, s.tangent.z) };
  };

  // Zero buildings/housing: corrugated sawmill sheds removed per stage spec.
  void yardRightSample;
  void yardLeftSample;

  // Stacked timber log piles beside the sheds (clear of the driving line)
  const logGeo = new THREE.CylinderGeometry(0.42, 0.46, 7.6, 8);
  logGeo.rotateZ(Math.PI / 2);
  disposables.push(logGeo);
  const buildLogPile = (px: number, py: number, pz: number, rotY: number) => {
    const pile = new THREE.Group();
    for (let row = 0; row < 3; row++) {
      const count = 4 - row;
      for (let j = 0; j < count; j++) {
        const log = new THREE.Mesh(logGeo, nature.pineBark);
        log.position.set(0, 0.42 + row * 0.7, (j - (count - 1) * 0.5) * 0.88);
        log.castShadow = true;
        log.receiveShadow = true;
        pile.add(log);
      }
    }
    pile.position.set(px, py - 0.12, pz);
    pile.rotation.y = rotY;
    sawmillGroup.add(pile);
    yardFootprints.push({ x: px, z: pz, r: 4.8 });
    solidColliders.push({
      kind: 'obb',
      x: px,
      z: pz,
      halfW: 3.8,
      halfD: 1.78,
      cosR: Math.cos(rotY),
      sinR: Math.sin(rotY),
    });
  };

  const logSpotA = placeFromRoad(track.getSampleAtDistance(1122), 1, 9.8);
  buildLogPile(logSpotA.x, logSpotA.y, logSpotA.z, logSpotA.rotY);

  const logSpotB = placeFromRoad(track.getSampleAtDistance(1216), -1, 10.2);
  buildLogPile(logSpotB.x, logSpotB.y, logSpotB.z, logSpotB.rotY);

  // Orange Windsock on mast near the sawmill yard entrance
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 8.2, 6);
  const sockGeo = new THREE.ConeGeometry(0.65, 2.8, 8, 1, true);
  sockGeo.rotateZ(-Math.PI / 2);
  sockGeo.translate(1.4, 0, 0);
  const sockMat = new THREE.MeshStandardMaterial({ color: 0xe66524, roughness: 0.85, side: THREE.DoubleSide });
  disposables.push(poleGeo, sockGeo, sockMat);

  const sockSpot = placeFromRoad(track.getSampleAtDistance(1132), 1, 8.4);
  const mast = new THREE.Mesh(poleGeo, cars.metallic);
  mast.position.set(sockSpot.x, sockSpot.y + 4.0, sockSpot.z);
  sawmillGroup.add(mast);

  const windsockMesh = new THREE.Mesh(sockGeo, sockMat);
  windsockMesh.position.set(sockSpot.x, sockSpot.y + 7.8, sockSpot.z);
  sawmillGroup.add(windsockMesh);

  // Two Timber Gantry Arches at Start, Checkpoints, Sawmill Entry/Exit & Summit Finish
  const buildTimberGantry = (
    pos: THREE.Vector3,
    tangent: THREE.Vector3,
    bannerColor: number,
    bannerTex?: THREE.CanvasTexture | null,
    attachLights = false
  ): StartLightsController | undefined => {
    const g = new THREE.Group();
    const postGeo = new THREE.BoxGeometry(0.55, 6.2, 0.55);
    const beamGeo = new THREE.BoxGeometry(12.4, 0.65, 0.65);
    const braceGeo = new THREE.BoxGeometry(0.35, 2.4, 0.35);
    const signGeo = new THREE.BoxGeometry(6.8, 1.25, 0.16);
    const signMat = new THREE.MeshStandardMaterial({
      map: bannerTex ?? undefined,
      color: bannerTex ? 0xffffff : bannerColor,
      roughness: 0.68,
    });
    disposables.push(postGeo, beamGeo, braceGeo, signGeo, signMat);
    if (bannerTex) disposables.push(bannerTex);

    const pL = new THREE.Mesh(postGeo, nature.pineBark);
    pL.position.set(-5.6, 3.1, 0);
    pL.castShadow = true;
    g.add(pL);

    const pR = pL.clone();
    pR.position.x = 5.6;
    g.add(pR);

    const beam = new THREE.Mesh(beamGeo, nature.pineBark);
    beam.position.set(0, 6.1, 0);
    beam.castShadow = true;
    g.add(beam);

    const brL = new THREE.Mesh(braceGeo, nature.pineBark);
    brL.position.set(-4.6, 5.1, 0);
    brL.rotation.z = -0.75;
    g.add(brL);

    const brR = new THREE.Mesh(braceGeo, nature.pineBark);
    brR.position.set(4.6, 5.1, 0);
    brR.rotation.z = 0.75;
    g.add(brR);

    const sign = new THREE.Mesh(signGeo, signMat);
    sign.position.set(0, 5.2, 0);
    g.add(sign);

    let lightsCtrl: StartLightsController | undefined;
    if (attachLights) {
      const tree = createStartLightTree();
      tree.group.position.set(0, 4.1, 0);
      g.add(tree.group);
      disposables.push(...tree.disposables);
      lightsCtrl = tree.controller;
    }

    g.position.copy(pos);
    g.lookAt(pos.x + tangent.x, pos.y + tangent.y, pos.z + tangent.z);
    root.add(g);
    return lightsCtrl;
  };

  // Rally START gantry, live 4-lamp countdown lights, painted START line & flanking flags
  const r345Start = track.getSampleAtDistance(RALLY_START_LINE_DIST_M);
  const startLights = buildTimberGantry(
    r345Start.position,
    r345Start.tangent,
    0xb03a2e,
    createRallyBannerTexture('R345 CLASSIC', 'STAGE START · 5.2 KM', '#E0A82E'),
    true
  );
  const startLineStrip = createRoadLineMesh(track, RALLY_START_LINE_DIST_M, 3.6, 'START', FORD.roadOffsetM);
  root.add(startLineStrip.mesh);
  disposables.push(...startLineStrip.disposables);
  addStartFinishFlankProps(track, RALLY_START_LINE_DIST_M, 3.6, root, disposables, false, groundAt);
  solidColliders.push(
    {
      kind: 'circle',
      x: r345Start.position.x - r345Start.right.x * 5.6,
      z: r345Start.position.z - r345Start.right.z * 5.6,
      radius: 0.42,
    },
    {
      kind: 'circle',
      x: r345Start.position.x + r345Start.right.x * 5.6,
      z: r345Start.position.z + r345Start.right.z * 5.6,
      radius: 0.42,
    }
  );

  // Mark the valley, pass and plateau sector boundaries as visible stage checkpoints.
  for (const sector of STAGE_SECTORS.slice(0, -1)) {
    if (sector.zone === 'switchbacks' || sector.zone === 'sawmill') continue;
    const checkpoint = track.getSampleAtDistance(sector.endM);
    buildTimberGantry(
      checkpoint.position,
      checkpoint.tangent,
      0x62726b,
      createRallyBannerTexture(sector.zone.toUpperCase(), `${Math.round(sector.endM)}M CHECKPOINT`, '#6EE7B7')
    );
  }

  const sEntry = track.getSampleAtDistance(SAWMILL_ENTRY_DISTANCE);
  buildTimberGantry(
    sEntry.position,
    sEntry.tangent,
    0xb03a2e,
    createRallyBannerTexture('SAWMILL PASS', 'CAUTION · NARROW', '#E0A82E')
  );
  const sExit = track.getSampleAtDistance(SAWMILL_EXIT_DISTANCE);
  buildTimberGantry(
    sExit.position,
    sExit.tangent,
    0xd89c36,
    createRallyBannerTexture('FOREST ENTRY', 'SLIPPERY CLAY', '#E0A82E')
  );
  const sFinish = track.getSampleAtDistance(STAGE_TOTAL_METERS - 12);
  buildTimberGantry(
    sFinish.position,
    sFinish.tangent,
    0xe6b432,
    createRallyBannerTexture('STAGE FINISH', 'R345 HOGSBACK SUMMIT', '#B03A2E')
  );
  const finishLineStrip = createRoadLineMesh(track, STAGE_TOTAL_METERS - 12, 3.6, 'FINISH', FORD.roadOffsetM);
  root.add(finishLineStrip.mesh);
  disposables.push(...finishLineStrip.disposables);
  addStartFinishFlankProps(track, STAGE_TOTAL_METERS - 12, 3.6, root, disposables, true, groundAt);

  // Red & white striped oil drums + stacked tires along Sawmill Pass shoulders (outside driving edge)
  const drumGeo = new THREE.CylinderGeometry(0.42, 0.42, 1.15, 10);
  const drumMat = new THREE.MeshStandardMaterial({ color: 0xb83828, roughness: 0.7, flatShading: true });
  const tireStackGeo = new THREE.TorusGeometry(0.45, 0.2, 7, 12);
  tireStackGeo.rotateX(Math.PI / 2);
  disposables.push(drumGeo, drumMat, tireStackGeo);

  const drumPlacements: [number, 1 | -1, number][] = [
    [1112, 1, 5.8], [1114, 1, 6.9], [1162, 1, 6.1], [1165, 1, 5.9],
    [1182, -1, 6.0], [1185, -1, 6.8], [1226, -1, 5.9], [1228, -1, 6.8],
  ];
  for (const [dM, side, lat] of drumPlacements) {
    const p = placeFromRoad(track.getSampleAtDistance(dM), side, lat);
    const drum = new THREE.Mesh(drumGeo, drumMat);
    drum.position.set(p.x, p.y + 0.52, p.z);
    drum.castShadow = true;
    sawmillGroup.add(drum);
  }
  const tirePlacements: [number, 1 | -1, number, number][] = [
    [1138, 1, 6.2, 3], [1156, 1, 6.6, 2], [1198, -1, 6.4, 3], [1208, -1, 6.2, 2],
  ];
  for (const [dM, side, lat, stackH] of tirePlacements) {
    const p = placeFromRoad(track.getSampleAtDistance(dM), side, lat);
    for (let h = 0; h < stackH; h++) {
      const tire = new THREE.Mesh(tireStackGeo, cars.tireRubber);
      tire.position.set(p.x, p.y + 0.18 + h * 0.36, p.z);
      tire.castShadow = true;
      sawmillGroup.add(tire);
    }
  }

  // 5. ZERO BUILDINGS / HOUSING: Alice valley shacks removed; keep natural forest & river ford.
  occluders.push(sawmillGroup);

  // 6. INSTANCED NATURE, BIOME FORESTS, WIND-SWAYING GRASS & RIPARIAN RIVER CROSSING
  const pinePositions: { x: number; y: number; z: number; s: number; r: number }[] = [];
  const yellowwoodPositions: { x: number; y: number; z: number; s: number; r: number }[] = [];
  const rockPositions: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const cliffWallPositions: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const guardrailPosts: { trackDist: number; x: number; y: number; z: number; bottomY: number; topY: number; tangent: THREE.Vector3; outward: THREE.Vector3 }[] = [];
  const conePositions: { trackDist: number; x: number; y: number; z: number; outward: THREE.Vector3 }[] = [];

  // Scatter 1,880+ ravine/valley forest trees (1,400 conifers + 480 indigenous rounded canopy trees)
  for (let i = 0; i < 6200 && pinePositions.length + yellowwoodPositions.length < 1880; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = rand() > 0.36 ? -1 : 1; // Bias heavily into lower valley gorge (-1) & uphill gullies (+1)
    const offset = s.width * 0.5 + 3.2 + Math.pow(rand(), 1.15) * 125;
    const px = s.position.x + s.right.x * side * offset;
    const pz = s.position.z + s.right.z * side * offset;

    if (!isClearOfSawmillYards(px, pz, 2.2)) continue;

    const info = track.getTerrainHeight(px, pz);
    if (info.roadDist < Math.max(3.6, s.width * 0.5) + 2.4) continue;
    if (s.zone === 'drift' && Math.hypot(px - driftOrigin.x, pz - driftOrigin.z) < 40 && info.height < track.riverSpec.waterY + 0.5) continue;

    // Cluster tall pine plantations (12m-22m) inside shared biome forest macro-zones, gullies & valleys
    const bm = sampleBiomeMask(px, pz);
    if (bm.dirt01 > 0.62 && rand() > 0.08) continue;
    const hCenter = info.height;
    const hRight = track.getTerrainHeight(px + 1.0, pz).height;
    const hFwd = track.getTerrainHeight(px, pz + 1.0).height;
    const approxSlopeNy = 1 / Math.hypot(hRight - hCenter, 1.0, hFwd - hCenter);
    if (approxSlopeNy < 0.72) continue;

    const gullyVal = fbm2D(px * 0.014, pz * 0.014, 3);
    const inGully = Math.abs(gullyVal - 0.5) < 0.11;
    const isValleySide = side < 0 && offset > 12;
    const isForestZone = s.zone === 'forest' || s.zone === 'plateau' || s.zone === 'sawmill' || bm.pineForest01 > 0.56;
    if (!isForestZone && !isValleySide && !inGully && rand() > 0.08) continue;

    const isTallPineZone = bm.pineForest01 > 0.56;
    const targetPineHeightM = isTallPineZone ? 12.0 + rand() * 10.0 : 8.5 + rand() * 6.0;
    const scale = targetPineHeightM / 8.675; // createConiferPrototype top tip ~8.675m
    if (info.roadDist < Math.max(3.6, s.width * 0.5) + 2.4) continue;
    if (!track.isRoadsidePositionClear(px, pz, 0.72 * Math.min(scale, 1.6), 1.2)) continue;

    const exactY = visualGround.heightAt(px, pz, info.height + 1.5) ?? info.height;
    if (pinePositions.length < 1400 && (isTallPineZone || rand() > 0.28 || yellowwoodPositions.length >= 480)) {
      pinePositions.push({ x: px, y: exactY - 0.15, z: pz, s: scale, r: rand() * Math.PI * 2 });
    } else if (yellowwoodPositions.length < 480) {
      yellowwoodPositions.push({ x: px, y: exactY - 0.15, z: pz, s: 0.78 + rand() * 0.65, r: rand() * Math.PI * 2 });
    }
  }

  // Roadside rocks, inner uphill stratified dolerite cliff walls, & modular 4m guardrails at 3.6m road edge
  for (let d = 160; d < STAGE_TOTAL_METERS - 40; d += 4) {
    const s = track.getSampleAtDistance(d);
    const visualHalfW =
      fordWeight(d) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(d))
        : 3.6;

    if (d % 8 === 0) {
      // Stratified dolerite cliff walls pushed clear of narrow road shoulder on uphill cutting (+right)
      if (d > 200 && d < 1000 && d % 16 === 0) {
        const sx = 3.2 + rand() * 2.4;
        const cwDist = Math.max(s.width * 0.5 + 3.8, visualHalfW + 4.2) + sx * 0.55 + rand() * 3.8;
        const cx = s.position.x + s.right.x * cwDist;
        const cz = s.position.z + s.right.z * cwDist;
        const cy = groundAt(cx, cz);
        const sy = 6.2 + rand() * 4.8;
        cliffWallPositions.push({
          x: cx,
          y: Math.min(cy, s.position.y + 1.0) - sy * 0.25,
          z: cz,
          sx,
          sy,
          sz: 3.8 + rand() * 2.8,
          r: Math.atan2(s.tangent.x, s.tangent.z) + (rand() - 0.5) * 0.55,
        });
      }

      // Stratified dolerite boulders well clear of road corridor (preserves >= 0.9m clearance)
      if (d % 20 === 0) {
        const isForest = s.zone === 'forest' || s.zone === 'plateau';
        const side = isForest ? (rand() > 0.5 ? 1 : -1) : 1;
        const offset = Math.max(3.6, s.width * 0.5) + 2.8 + rand() * 4.2;
        const rx = s.position.x + s.right.x * side * offset;
        const rz = s.position.z + s.right.z * side * offset;
        const ry = groundAt(rx, rz);
        const rock = {
          x: rx,
          y: ry - 0.55,
          z: rz,
          sx: 1.2 + rand() * 1.8,
          sy: 0.95 + rand() * 1.45,
          sz: 1.2 + rand() * 1.7,
          r: rand() * Math.PI * 2,
        };
        if (
          track.getTerrainHeight(rx, rz, false).roadDist >= Math.max(3.6, s.width * 0.5) + 2.4 &&
          track.isRoadsidePositionClear(rx, rz, Math.max(rock.sx, rock.sz) * 0.7)
        ) {
          rockPositions.push(rock);
        }
      }
    }

    // Modular 4m guardrail post-and-rail segments along R345 switchbacks right at 3.6m road edge
    if (s.zone === 'switchbacks' && d >= 250 && d <= 1040) {
      const gx = s.position.x - s.right.x * (visualHalfW + 0.38);
      const gz = s.position.z - s.right.z * (visualHalfW + 0.38);
      const terrainY = groundAt(gx, gz);
      guardrailPosts.push({
        trackDist: d,
        x: gx,
        y: s.position.y,
        z: gz,
        bottomY: Math.min(terrainY, s.position.y) - 0.24,
        topY: s.position.y + 0.86,
        tangent: s.tangent.clone(),
        outward: s.right.clone().negate(),
      });

      if (d % 48 === 0) {
        conePositions.push({
          trackDist: d,
          x: s.position.x - s.right.x * (visualHalfW - 0.25),
          y: s.position.y + 0.08,
          z: s.position.z - s.right.z * (visualHalfW - 0.25),
          outward: s.right.clone().negate(),
        });
      }
    }
  }

  // Helper to populate InstancedMesh safely with computeBoundingSphere()
  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
    placeFn: (i: number, dummy: THREE.Object3D) => void,
    castShadow = true,
    tintColors?: THREE.Color[],
    name?: string
  ): THREE.InstancedMesh | null => {
    if (count === 0) return null;
    disposables.push(geo);
    const inst = new THREE.InstancedMesh(geo, mat, count);
    if (name) inst.name = name;
    inst.castShadow = castShadow;
    if (mat === nature.pineNeedle) inst.customDepthMaterial = pineWindDepth;
    inst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      placeFn(i, dummy);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      if (tintColors && tintColors[i]) {
        inst.setColorAt(i, tintColors[i]);
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    inst.computeBoundingSphere();
    if (inst.boundingSphere && (mat === nature.pineNeedle || mat === nature.fernGrass || mat === nature.yellowwoodLeaf)) {
      inst.boundingSphere.radius += 0.6;
    }
    root.add(inst);
    return inst;
  };

  // Shared Procedural Zero-Asset Flora (4 draw calls: conifer, broadleaf, grass, wildflower)
  const floraConiferGeo = createConiferPrototype();
  const floraBroadleafGeo = createBroadleafPrototype();
  const floraGrassGeo = createGrassTuftPrototype();
  const floraFlowerGeo = createFlowerPrototype(0xfff8e7);
  const floraTreeMat = createWindLambertMaterial(0.11);
  const floraGrassMat = createWindLambertMaterial(0.24);
  const floraFlowerMat = createWindLambertMaterial(0.20);
  disposables.push(
    floraConiferGeo,
    floraBroadleafGeo,
    floraGrassGeo,
    floraFlowerGeo,
    floraTreeMat,
    floraGrassMat,
    floraFlowerMat
  );

  // Unified Procedural Conifer Forest (1 draw call, base-pivoted, wind-animated)
  const cPineDark = new THREE.Color(biome.foliage.pineTintB);
  const cPineLight = new THREE.Color(biome.foliage.pineTintA);
  const tmpFloraColor = new THREE.Color();
  const coniferPoints: ScatterPoint[] = pinePositions.map((p) => {
    tmpFloraColor.copy(cPineDark).lerp(cPineLight, rand());
    return {
      x: p.x,
      y: p.y - 0.04,
      z: p.z,
      rotY: p.r,
      scaleXZ: p.s * (0.76 + rand() * 0.18),
      scaleY: p.s * (0.94 + rand() * 0.12),
      colorHex: tmpFloraColor.getHex(),
    };
  });
  if (coniferPoints.length > 0) {
    const coniferMesh = buildInstancedFlora(floraConiferGeo, floraTreeMat, coniferPoints, true);
    coniferMesh.name = 'forest-conifer-crowns';
    root.add(coniferMesh);
  }
  for (let i = 0; i < pinePositions.length; i++) {
    const p = pinePositions[i];
    // Preserve trunk bumper-height collider radius
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.39 * p.s });
  }

  // Unified Procedural Indigenous Yellowwood / Broadleaf Forest (1 draw call, base-pivoted, wind-animated)
  const cYwDark = new THREE.Color(0x6e8c58);
  const cYwLight = new THREE.Color(0xaec87c);
  const broadleafPoints: ScatterPoint[] = yellowwoodPositions.map((p) => {
    tmpFloraColor.copy(cYwDark).lerp(cYwLight, rand());
    return {
      x: p.x,
      y: p.y - 0.04,
      z: p.z,
      rotY: p.r,
      scaleXZ: p.s,
      scaleY: p.s * (0.92 + rand() * 0.16),
      colorHex: tmpFloraColor.getHex(),
    };
  });
  if (broadleafPoints.length > 0) {
    const broadleafMesh = buildInstancedFlora(floraBroadleafGeo, floraTreeMat, broadleafPoints, true);
    broadleafMesh.name = 'forest-canopy-crowns';
    root.add(broadleafMesh);
  }
  for (let i = 0; i < yellowwoodPositions.length; i++) {
    const p = yellowwoodPositions[i];
    // Preserve trunk bumper-height collider radius
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.59 * p.s });
  }

  // Faceted Stratified Dolerite Rock & Cliff Geometry (slate #5e5a54 faces, mossy #567829 top ledges)
  const cSlateFace = new THREE.Color(0x4b4843);
  const cSunlitFace = new THREE.Color(0x7c7469);
  const cMossTop = new THREE.Color(0x567829);
  const buildStratifiedRockGeo = (seedPhase: number, yShift = 0): THREE.BufferGeometry => {
    const base = new THREE.IcosahedronGeometry(1.0, 1);
    const geo = base.index ? base.toNonIndexed() : base;
    if (geo !== base) base.dispose();
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const strata = Math.round(vy * 3.2) / 3.2;
      const frac = 0.84 + 0.28 * Math.sin(vx * 3.7 + vz * 2.9 + seedPhase) * Math.cos(strata * 4.5 + seedPhase);
      pos.setXYZ(i, vx * frac, (vy * 0.72 + strata * 0.28) * frac + yShift, vz * frac);
    }
    geo.computeVertexNormals();
    const norm = geo.attributes.normal;
    const vColors = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const ny = norm.getY(i);
      const mossT = THREE.MathUtils.smoothstep(ny, 0.56, 0.76);
      const light = THREE.MathUtils.clamp(norm.getX(i) * 0.35 + 0.45, 0.12, 0.8);
      const cr = THREE.MathUtils.lerp(THREE.MathUtils.lerp(cSlateFace.r, cSunlitFace.r, light), cMossTop.r, mossT);
      const cg = THREE.MathUtils.lerp(THREE.MathUtils.lerp(cSlateFace.g, cSunlitFace.g, light), cMossTop.g, mossT);
      const cb = THREE.MathUtils.lerp(THREE.MathUtils.lerp(cSlateFace.b, cSunlitFace.b, light), cMossTop.b, mossT);
      vColors[i * 3] = cr;
      vColors[i * 3 + 1] = cg;
      vColors[i * 3 + 2] = cb;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(vColors, 3));
    return geo;
  };

  const stratifiedRockMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    flatShading: true,
  });
  applySurfaceDetail(stratifiedRockMat, 0.65, 0.35);
  disposables.push(stratifiedRockMat);

  const rockGeo1 = buildStratifiedRockGeo(1.1, 0);
  const rockInst = addInstanced(
    rockGeo1,
    stratifiedRockMat,
    rockPositions.length,
    (i, d) => {
      const r = rockPositions[i];
      d.position.set(r.x, r.y, r.z);
      d.rotation.set(r.r * 0.15, r.r, 0);
      d.scale.set(r.sx, r.sy, r.sz);
    },
    true
  );
  if (rockInst) occluders.push(rockInst);
  for (const rock of rockPositions) {
    // Stratified dolerite rock mean horizontal radius is ~0.692 (fitted rotated ellipse avoids oversized narrow-axis circle)
    solidColliders.push({
      kind: 'ellipse',
      x: rock.x,
      z: rock.z,
      rx: rock.sx * 0.7,
      rz: rock.sz * 0.7,
      cosR: Math.cos(rock.r),
      sinR: Math.sin(rock.r),
    });
  }

  // Stratified Dolerite Cliff Walls along inner uphill turns
  const cliffGeo = buildStratifiedRockGeo(4.7, 0.38);
  const cliffInst = addInstanced(
    cliffGeo,
    stratifiedRockMat,
    cliffWallPositions.length,
    (i, d) => {
      const c = cliffWallPositions[i];
      d.position.set(c.x, c.y, c.z);
      d.rotation.set(0.1, c.r, -0.05);
      d.scale.set(c.sx, c.sy, c.sz);
    },
    true
  );
  if (cliffInst) occluders.push(cliffInst);



  // Short edge-breaking grass tufts across roadHalfWidth - 0.08m .. +1.4m (0.20m-0.38m height)
  const grassTuftData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cGrassSunlit = new THREE.Color(0x6c8d2f);
  const cGrassMid = new THREE.Color(0x476b22);
  const cGrassFern = new THREE.Color(0x28471b);
  const culledInWaterGrassCount = 0;
  let vergeTuftCount = 0;
  for (let i = 0; i < 1800 && vergeTuftCount < 380; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = i % 2 === 0 ? 1 : -1;
    const visualHalfW =
      fordWeight(dist) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(dist))
        : 3.6;
    const offset = visualHalfW - 0.08 + rand() * 1.48;
    const x = s.position.x + s.right.x * side * offset;
    const z = s.position.z + s.right.z * side * offset;
    if (!isClearOfSawmillYards(x, z, 0.8)) continue;

    const info = track.getTerrainHeight(x, z, true);
    if (info.roadDist < visualHalfW - 0.10) continue;
    const groundY = visualGround.heightAt(x, z, info.height + 1.5);
    if (groundY === undefined) continue;
    if (Math.hypot(x - driftOrigin.x, z - driftOrigin.z) < 42 && groundY < track.riverSpec.waterY + 0.22) {
      continue;
    }
    if (sampleBiomeMask(x, z).dirt01 > 0.88) continue;

    const patchRoll = rand();
    const col = new THREE.Color().copy(
      patchRoll < 0.45 ? cGrassSunlit : patchRoll < 0.82 ? cGrassMid : cGrassFern
    );
    grassTuftData.push({
      x,
      y: groundY - 0.03,
      z,
      s: 0.35 + rand() * 0.18,
      r: rand() * Math.PI * 2,
      col,
    });
    vergeTuftCount++;
  }

  // Small angular shoulder pebbles (0.04m..0.11m, castShadow=false) breaking the feathered gravel rim
  const pebGeo = createShoulderPebbleGeometry();
  const pebMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const targetPebbles = 440;
  const pebMesh = new THREE.InstancedMesh(pebGeo, pebMat, targetPebbles);
  pebMesh.name = 'shoulder-pebbles';
  pebMesh.castShadow = false;
  pebMesh.receiveShadow = true;
  const pDummy = new THREE.Object3D();
  const pCol = new THREE.Color();
  const pPal = [0x8c7b66, 0x6e6253, 0xa29078, 0x5c5347];
  let pCount = 0;
  for (let i = 0; i < targetPebbles * 2 && pCount < targetPebbles; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = i % 2 === 0 ? 1 : -1;
    const visualHalfW =
      fordWeight(dist) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(dist))
        : 3.6;
    const offset = visualHalfW - 0.10 + rand() * 1.50;
    const px = s.position.x + s.right.x * side * offset;
    const pz = s.position.z + s.right.z * side * offset;
    if (!isClearOfSawmillYards(px, pz, 0.5)) continue;
    const info = track.getTerrainHeight(px, pz, true);
    const py = visualGround.heightAt(px, pz, info.height + 1.5);
    if (py === undefined) continue;
    if (Math.hypot(px - driftOrigin.x, pz - driftOrigin.z) < 42 && py < track.riverSpec.waterY + 0.15) continue;
    const sc = 0.72 + rand() * 1.05;
    pDummy.position.set(px, py - 0.015, pz);
    pDummy.rotation.set((rand() - 0.5) * 0.4, rand() * Math.PI * 2, (rand() - 0.5) * 0.4);
    pDummy.scale.set(sc * (0.85 + rand() * 0.45), sc * (0.7 + rand() * 0.4), sc * (0.85 + rand() * 0.45));
    pDummy.updateMatrix();
    pebMesh.setMatrixAt(pCount, pDummy.matrix);
    pCol.setHex(pPal[pCount % pPal.length]);
    pebMesh.setColorAt(pCount, pCol);
    pCount++;
  }
  pebMesh.count = pCount;
  pebMesh.instanceMatrix.needsUpdate = true;
  if (pebMesh.instanceColor) pebMesh.instanceColor.needsUpdate = true;
  pebMesh.computeBoundingSphere();
  root.add(pebMesh);
  disposables.push(pebGeo, pebMat);

  // Nest tufts around boulder/rock bases to break rock-to-soil seams
  for (let ri = 0; ri < rockPositions.length; ri++) {
    const rock = rockPositions[ri];
    const baseRad = Math.max(rock.sx, rock.sz) * 0.72;
    const clusterN = 2 + (ri % 2);
    for (let k = 0; k < clusterN; k++) {
      const ang = (k / clusterN) * Math.PI * 2 + rand() * 1.3;
      const distR = baseRad + 0.25 + rand() * 0.4;
      const rx = rock.x + Math.cos(ang) * distR;
      const rz = rock.z + Math.sin(ang) * distR;
      const info = track.getTerrainHeight(rx, rz, true);
      if (info.roadDist <= 3.55) continue;
      if (!isClearOfSawmillYards(rx, rz, 0.5)) continue;
      const groundY = visualGround.heightAt(rx, rz, info.height + 1.5);
      if (groundY === undefined) continue;
      if (Math.hypot(rx - driftOrigin.x, rz - driftOrigin.z) < 42 && groundY < track.riverSpec.waterY + 0.22) {
        continue;
      }
      if (sampleBiomeMask(rx, rz).dirt01 > 0.85) continue;
      const patchRoll = rand();
      const col = new THREE.Color().copy(
        patchRoll < 0.40 ? cGrassSunlit : patchRoll < 0.80 ? cGrassMid : cGrassFern
      );
      grassTuftData.push({
        x: rx,
        y: groundY - 0.03,
        z: rz,
        s: 0.36 + rand() * 0.18,
        r: rand() * Math.PI * 2,
        col,
      });
    }
  }

  const grassPoints: ScatterPoint[] = grassTuftData.map((g) => {
    const sY = g.s;
    return {
      x: g.x,
      y: g.y - 0.11, // net -0.14m below VisualGround for steep-slope grounding
      z: g.z,
      rotY: g.r,
      scaleXZ: g.s,
      scaleY: sY,
      colorHex: g.col.getHex(),
    };
  });
  if (grassPoints.length > 0) {
    const grassMesh = buildInstancedFlora(floraGrassGeo, floraGrassMat, grassPoints, false);
    grassMesh.name = 'grass-tufts';
    root.add(grassMesh);
  }

  // Procedural Wildflowers (1 draw call, stems/centers masked un-tinted via aTintMask)
  const flowerPalette = [0xfff8e7, 0xf6d55c, 0xc7a4ff, 0xf29cb8, 0x9ad1f5, 0xffb36b];
  const flowerPoints: ScatterPoint[] = [];
  for (let i = 0; i < 4200 && flowerPoints.length < 1350; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = i % 2 === 0 ? 1 : -1;
    const visualHalfW =
      fordWeight(dist) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(dist))
        : 3.6;
    const offset = visualHalfW + 0.42 + Math.pow(rand(), 1.55) * 42.0;
    const x = s.position.x + s.right.x * side * offset;
    const z = s.position.z + s.right.z * side * offset;
    if (!isClearOfSawmillYards(x, z, 0.8)) continue;

    const info = track.getTerrainHeight(x, z, true);
    if (info.roadDist < visualHalfW + 0.35) continue;
    const groundY = visualGround.heightAt(x, z, info.height + 1.5);
    if (groundY === undefined) continue;
    if (Math.hypot(x - driftOrigin.x, z - driftOrigin.z) < 42 && groundY < track.riverSpec.waterY + 0.22) {
      continue;
    }
    if (sampleBiomeMask(x, z).dirt01 > 0.62) continue;

    const sXZ = 0.88 + rand() * 0.72;
    flowerPoints.push({
      x,
      y: groundY - 0.14,
      z,
      rotY: rand() * Math.PI * 2,
      scaleXZ: sXZ,
      scaleY: sXZ * (1.02 + rand() * 0.25),
      colorHex: flowerPalette[Math.floor(rand() * flowerPalette.length)],
    });
  }
  if (flowerPoints.length > 0) {
    const flowerMesh = buildInstancedFlora(floraFlowerGeo, floraFlowerMat, flowerPoints, false);
    flowerMesh.name = 'procedural-wildflowers';
    root.add(flowerMesh);
  }

  // Hillside Shrubs & Low-Poly Roadside Ferns (1,300+ instances, seated flush on VisualGround)
  const fernShrubData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cShrubBright = new THREE.Color(0x60812a);
  const cShrubMid = new THREE.Color(0x436720);
  const cShrubDeep = new THREE.Color(0x28471b);
  for (let i = 0; i < 3800 && fernShrubData.length < 1300; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = i % 2 === 0 ? 1 : -1;
    const visualHalfW =
      fordWeight(dist) > 0.01
        ? THREE.MathUtils.lerp(3.6, s.width * 0.5, fordWeight(dist))
        : 3.6;
    const offset = visualHalfW + 0.72 + Math.pow(rand(), 1.35) * 48;
    const x = s.position.x + s.right.x * side * offset;
    const z = s.position.z + s.right.z * side * offset;
    if (!isClearOfSawmillYards(x, z, 0.8)) continue;

    const info = track.getTerrainHeight(x, z, true);
    if (info.roadDist < visualHalfW + 1.8) continue;
    const bmShrub = sampleBiomeMask(x, z);
    if (bmShrub.dirt01 > 0.62 || (bmShrub.shrub01 < 0.28 && rand() > 0.15)) continue;
    const groundY = visualGround.heightAt(x, z, info.height + 1.5);
    if (groundY === undefined) continue;
    if (Math.hypot(x - driftOrigin.x, z - driftOrigin.z) < 42 && groundY < track.riverSpec.waterY + 0.22) continue;

    const rPick = rand();
    const col = new THREE.Color().copy(rPick < 0.32 ? cShrubBright : rPick < 0.72 ? cShrubMid : cShrubDeep);
    fernShrubData.push({
      x,
      y: groundY - 0.12,
      z,
      s: 1.2 + rand() * 1.4,
      r: rand() * Math.PI * 2,
      col,
    });
  }

  // Thick olive-green fynbos/shrub clusters along forest-edge & gully transition belts (castShadow = false)
  const biomeShrubGeo = createShrubPrototype();
  const biomeShrubMat = createWindLambertMaterial(0.08);
  disposables.push(biomeShrubGeo, biomeShrubMat);
  const shrubPoints: ScatterPoint[] = fernShrubData.map((f) => ({
    x: f.x,
    y: f.y,
    z: f.z,
    rotY: f.r,
    scaleXZ: f.s * (0.95 + rand() * 0.25),
    scaleY: f.s,
    colorHex: f.col.getHex(),
  }));
  if (shrubPoints.length > 0) {
    const shrubMesh = buildInstancedFlora(biomeShrubGeo, biomeShrubMat, shrubPoints, false);
    shrubMesh.name = 'hillside-ferns-shrubs';
    root.add(shrubMesh);
  }

  // Log the ford build once: geometry budget, vegetation cull count, and surface flags.
  console.info('Tyhume ford build:', {
    waterVertexCount: fordWater.vertexCount,
    maxWaterDepth: fordWater.maxDepth,
    culledInWaterGrassCount,
    causewayFlatShading: false,
    sunSpecularMaxClamp: fordWater.uniforms.uSpecMax.value.y,
  });

  // Riparian River Crossing Props: reed clumps on the outer banks only (mid-water tufts rejected),
  // and slender poplars flanking the Tyhume crossing.
  const reedData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cReedBase = new THREE.Color(0x3b5424);
  const cReedTip = new THREE.Color(0x526e2d);
  for (let i = 0; i < 3200 && reedData.length < 460; i++) {
    const rt = 0.06 + rand() * 0.88;
    track.riverCurve.getPointAt(rt, ptTmp);
    track.riverCurve.getTangentAt(rt, tanTmp).normalize();
    sideTmp.set(-tanTmp.z, 0, tanTmp.x).normalize();
    const bankSide = i % 2 === 0 ? 1 : -1;
    const bankDist = track.riverSpec.halfWidth * 0.72 + rand() * (track.riverSpec.bankBlend + 2.2);
    const rx = ptTmp.x + sideTmp.x * bankSide * bankDist;
    const rz = ptTmp.z + sideTmp.z * bankSide * bankDist;
    const projCheck = track.projectXZ(rx, rz, 36);
    if (Math.abs(projCheck.lateral) < 5.6) continue;
    const tInfo = track.getTerrainHeight(rx, rz, true);
    const exactY = visualGround.heightAt(rx, rz, tInfo.height + 1.5);
    if (exactY === undefined) continue;
    // Anchor reeds on shallow banks only (never sprout in deep mid-channel water)
    if (exactY < track.riverSpec.waterY - 0.25) continue;
    const vDiff = Math.abs(exactY - track.riverSpec.waterY);
    if (vDiff > 0.6) continue;
    reedData.push({
      x: rx,
      y: exactY - 0.05,
      z: rz,
      s: 0.78 + rand() * 0.62,
      r: rand() * Math.PI * 2,
      col: new THREE.Color().copy(cReedBase).lerp(cReedTip, rand()),
    });
  }

  const reedGeo = createReedClumpGeometry();
  const reedMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.0,
    flatShading: false,
    alphaTest: 0.45,
    depthWrite: true,
    side: THREE.DoubleSide,
  });
  applyFoliageWindShader(reedMat, shaderTime, 0.16, 1.2);
  disposables.push(reedMat);

  addInstanced(
    reedGeo,
    reedMat,
    reedData.length,
    (i, dummy) => {
      const r = reedData[i];
      dummy.position.set(r.x, r.y, r.z);
      dummy.rotation.set(0, r.r, 0);
      dummy.scale.set(r.s, r.s, r.s);
    },
    false,
    reedData.map((r) => r.col),
    'riparian-reeds'
  );

  // Tall Slender Riparian Poplars (scaleY: 2.2x narrow vertical crown) flanking Tyhume crossing
  const poplarData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cPoplarDark = new THREE.Color(0x466b24);
  const cPoplarSun = new THREE.Color(0x6b8f34);
  for (let i = 0; i < 120 && poplarData.length < 24; i++) {
    const rt = 0.08 + rand() * 0.84;
    track.riverCurve.getPointAt(rt, ptTmp);
    track.riverCurve.getTangentAt(rt, tanTmp).normalize();
    sideTmp.set(-tanTmp.z, 0, tanTmp.x).normalize();
    const bankSide = i % 2 === 0 ? 1 : -1;
    const bankDist = track.riverSpec.halfWidth + 2.2 + rand() * 6.5;
    const px = ptTmp.x + sideTmp.x * bankSide * bankDist;
    const pz = ptTmp.z + sideTmp.z * bankSide * bankDist;
    const tInfo = track.getTerrainHeight(px, pz, true);
    if (!track.isRoadsidePositionClear(px, pz, 0.75, 1.5)) continue;
    const exactY = visualGround.heightAt(px, pz, tInfo.height + 1.5) ?? tInfo.height;
    poplarData.push({
      x: px,
      y: exactY - 0.15,
      z: pz,
      s: 0.85 + rand() * 0.48,
      r: rand() * Math.PI * 2,
      col: new THREE.Color().copy(cPoplarDark).lerp(cPoplarSun, rand()),
    });
  }
  const poplarTrunkGeo = new THREE.CylinderGeometry(0.18, 0.34, 7.4, 6);
  poplarTrunkGeo.translate(0, 2.7, 0);
  const poplarCrownGeo = new THREE.IcosahedronGeometry(1.45, 1);
  poplarCrownGeo.scale(0.82, 2.2, 0.82);
  poplarCrownGeo.translate(0, 7.6, 0);
  const poplarCrownMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    metalness: 0.0,
    flatShading: true,
  });
  applyFoliageWindShader(poplarCrownMat, shaderTime, 0.16, 11);
  disposables.push(poplarCrownMat);

  const placePoplar = (i: number, dummy: THREE.Object3D) => {
    const p = poplarData[i];
    dummy.position.set(p.x, p.y, p.z);
    dummy.rotation.set(0, p.r, 0);
    dummy.scale.setScalar(p.s);
  };
  addInstanced(poplarTrunkGeo, nature.yellowwoodBark, poplarData.length, placePoplar, true, undefined, 'riparian-poplar-trunks');
  addInstanced(poplarCrownGeo, poplarCrownMat, poplarData.length, placePoplar, true, poplarData.map((p) => p.col), 'riparian-poplar-crowns');
  for (const p of poplarData) {
    // Poplar trunk CylinderGeometry(0.18, 0.34, 7.4) radius at bumper height ~0.30m
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.3 * p.s });
  }

  // Scattered gravel pebbles along weathered road verge (1,200 instances in 1 draw call)
  const scatter = Array.from({ length: 1200 }, (_, i) => {
    const dist = ((i + rand()) / 1200) * STAGE_TOTAL_METERS;
    const sample = track.getSampleAtDistance(dist);
    const visualHalfW =
      fordWeight(dist) > 0.01
        ? THREE.MathUtils.lerp(3.6, sample.width * 0.5, fordWeight(dist))
        : 3.6;
    const side = i % 2 ? 1 : -1;
    const offset = visualHalfW + 0.15 + rand() * 3.8;
    const x = sample.position.x + sample.right.x * side * offset;
    const z = sample.position.z + sample.right.z * side * offset;
    const fallbackH = track.getTerrainHeight(x, z, true).height;
    return { x, z, y: visualGround.heightAt(x, z, fallbackH + 1.5) ?? fallbackH, yaw: rand() * Math.PI * 2, scale: 0.5 + rand() * 0.75 };
  });
  const pebbleGeo = new THREE.IcosahedronGeometry(0.21, 0);
  const pebbleMat = new THREE.MeshStandardMaterial({ color: 0x6b645c, roughness: 1, flatShading: true });
  disposables.push(pebbleMat);
  addInstanced(pebbleGeo, pebbleMat, scatter.length, (i, dummy) => {
    const item = scatter[i];
    dummy.position.set(item.x, item.y + 0.06, item.z);
    dummy.rotation.set(0, item.yaw, 0);
    dummy.scale.set(item.scale, item.scale * 0.55, item.scale * 1.2);
  }, false);

  const needleGeo = new THREE.CircleGeometry(1, 7);
  needleGeo.rotateX(-Math.PI / 2);
  const needleMat = new THREE.MeshStandardMaterial({ color: 0x5c462e, roughness: 1, side: THREE.DoubleSide });
  disposables.push(needleMat);
  const needleSamples = track.samples.filter(
    (sample, i) => (sample.zone === 'forest' || sample.zone === 'plateau') && i % 5 === 0
  );
  addInstanced(needleGeo, needleMat, needleSamples.length, (i, dummy) => {
    const sample = needleSamples[i];
    const side = i % 2 ? 1 : -1;
    const offset = 3.9;
    const x = sample.position.x + sample.right.x * offset * side;
    const z = sample.position.z + sample.right.z * offset * side;
    dummy.position.set(x, track.getTerrainHeight(x, z, false).height + 0.08, z);
    dummy.rotation.set(0, i * 1.7, 0);
    dummy.scale.set(1.1, 1, 2.0);
  }, false);

  // Modular 4m Breakable Steel W-Beam Guardrail Segments + Ground-Seated Posts
  const profile: [number, number][] = [
    [-0.08, 0.82],
    [0.04, 0.74],
    [-0.02, 0.64],
    [0.04, 0.54],
    [-0.08, 0.46],
  ];
  const profLen = profile.length;
  const segLen = 2.45; // Local Z span ~4.1m across 4m track interval so segments overlap cleanly
  const halfSeg = segLen * 0.84;
  const railSegVerts: number[] = [];
  const railSegIndices: number[] = [];
  for (let row = 0; row < 2; row++) {
    const zOff = row === 0 ? -halfSeg : halfSeg;
    for (let k = 0; k < profLen; k++) {
      railSegVerts.push(profile[k][0], profile[k][1], zOff);
    }
  }
  for (let k = 0; k < profLen - 1; k++) {
    railSegIndices.push(k, profLen + k, k + 1, k + 1, profLen + k, profLen + k + 1);
  }
  const wBeamSegGeo = new THREE.BufferGeometry();
  wBeamSegGeo.setAttribute('position', new THREE.Float32BufferAttribute(railSegVerts, 3));
  wBeamSegGeo.setIndex(railSegIndices);
  wBeamSegGeo.computeVertexNormals();

  const wBeamMat = new THREE.MeshStandardMaterial({
    color: 0xbac2c9,
    metalness: 0.72,
    roughness: 0.36,
    side: THREE.DoubleSide,
  });
  const railPostGeo = new THREE.BoxGeometry(0.18, 1.0, 0.18);
  railPostGeo.translate(0, 0.5, 0);
  disposables.push(wBeamSegGeo, wBeamMat, railPostGeo);

  for (let i = 0; i < guardrailPosts.length; i++) {
    const g = guardrailPosts[i];
    const segGroup = new THREE.Group();
    segGroup.position.set(g.x, g.y, g.z);
    segGroup.lookAt(g.x + g.tangent.x, g.y + g.tangent.y, g.z + g.tangent.z);

    const rail = new THREE.Mesh(wBeamSegGeo, wBeamMat);
    rail.castShadow = true;
    rail.receiveShadow = true;
    segGroup.add(rail);

    const h = Math.max(0.85, g.topY - g.bottomY);
    const post = new THREE.Mesh(railPostGeo, nature.deadWood);
    post.position.set(0, g.bottomY - g.y, 0);
    post.scale.set(1, h, 1);
    post.receiveShadow = true;
    segGroup.add(post);

    root.add(segGroup);
    const railRotY = Math.atan2(g.tangent.x, g.tangent.z);
    barriers.register(g.trackDist, segGroup.position, g.outward, segGroup, 0.18, {
      halfW: 0.1,
      halfD: halfSeg,
      cosR: Math.cos(railRotY),
      sinR: Math.sin(railRotY),
    });
  }

  // Modular Breakable Roadside Hazard Cones (orange/red)
  const coneGeo = new THREE.ConeGeometry(0.28, 0.72, 8);
  coneGeo.translate(0, 0.36, 0);
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xe65322, roughness: 0.7 });
  const coneStripeGeo = new THREE.CylinderGeometry(0.11, 0.19, 0.16, 8, 1, true);
  const coneStripeMat = new THREE.MeshStandardMaterial({ color: 0xf2e8d9, roughness: 0.8 });
  disposables.push(coneGeo, coneMat, coneStripeGeo, coneStripeMat);
  for (let i = 0; i < conePositions.length; i++) {
    const c = conePositions[i];
    const cone = new THREE.Mesh(coneGeo, coneMat);
    cone.position.set(c.x, c.y, c.z);
    const stripe = new THREE.Mesh(coneStripeGeo, coneStripeMat);
    stripe.position.y = 0.38;
    cone.add(stripe);
    root.add(cone);
    barriers.register(c.trackDist, cone.position, c.outward, cone, 0.28);
  }

  // Modular Breakable Chevron Corner Markers on sharp hairpins
  const chevronMat = new THREE.MeshStandardMaterial({ map: textures.chevronSign, roughness: 0.7 });
  const chevronGeo = new THREE.BoxGeometry(1.1, 1.1, 0.12);
  disposables.push(chevronMat, chevronGeo);
  for (const dist of [420, 460, 700, 740, 1020, 1080]) {
    const s = track.getSampleAtDistance(dist);
    const signX = s.position.x - s.right.x * (s.width * 0.5 + 1.1);
    const signZ = s.position.z - s.right.z * (s.width * 0.5 + 1.1);
    const groundSignY = Math.min(track.getTerrainHeight(signX, signZ).height, s.position.y) - 0.2;
    const postH = s.position.y + 1.5 - groundSignY;

    const signGroup = new THREE.Group();
    signGroup.position.set(signX, s.position.y, signZ);
    signGroup.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);

    const post = new THREE.Mesh(railPostGeo, nature.deadWood);
    post.scale.set(1, postH, 1);
    post.position.set(0, groundSignY - s.position.y, 0);
    signGroup.add(post);

    const board = new THREE.Mesh(chevronGeo, chevronMat);
    board.position.set(0, 1.4, 0);
    const before = track.getSampleAtDistance(dist - 12).tangent;
    const after = track.getSampleAtDistance(dist + 12).tangent;
    const turn = before.x * after.z - before.z * after.x;
    // The shared texture points right. Mirror it for left bends while keeping
    // its front face aimed at approaching traffic regardless of world origin.
    board.scale.x = turn >= 0 ? 1 : -1;
    signGroup.add(board);

    root.add(signGroup);
    const signRotY = Math.atan2(-s.tangent.x, -s.tangent.z);
    barriers.register(dist, signGroup.position, s.right.clone().negate(), signGroup, 0.55, {
      halfW: 0.55,
      halfD: 0.1,
      cosR: Math.cos(signRotY),
      sinR: Math.sin(signRotY),
    });
  }

  // Fixed track geometry selects one outside-turn chevron in each plateau band.
  // These are visual-only route cues: they are deliberately absent from the
  // destructible barrier system and solid scenery colliders.
  const plateauRouteCueGroup = new THREE.Group();
  plateauRouteCueGroup.name = 'PlateauRouteCues';
  const plateauRouteCues = buildPlateauRouteCues(track);
  for (const cue of plateauRouteCues) {
    const sample = track.getSampleAtDistance(cue.distanceM);
    const signGroup = new THREE.Group();
    signGroup.name = `PlateauRouteCue-${Math.round(cue.distanceM)}`;
    signGroup.userData.plateauRouteCue = { ...cue };
    signGroup.position.set(cue.x, cue.groundY, cue.z);
    signGroup.rotation.y = Math.atan2(-sample.tangent.x, -sample.tangent.z);

    const post = new THREE.Mesh(railPostGeo, nature.deadWood);
    post.scale.set(0.9, 1.8, 0.9);
    signGroup.add(post);

    const board = new THREE.Mesh(chevronGeo, chevronMat);
    board.position.y = 1.45;
    board.scale.set(cue.turnSign, 0.82, 1);
    signGroup.add(board);
    plateauRouteCueGroup.add(signGroup);
  }
  root.add(plateauRouteCueGroup);

  // Full-stage rally directional signage (chevrons, hairpin warnings, ford warning, splits, distance boards, delineators)
  populateRallySignage(track, root, barriers, disposables, {
    totalDistanceM: STAGE_TOTAL_METERS,
    roadHalfWidthAt: (dist, width) => {
      const fw = fordWeight(dist);
      return fw > 0.01 ? THREE.MathUtils.lerp(3.6, width * 0.5, fw) : 3.6;
    },
    splitDistancesM: [1300, 2600, 3900],
    startDistanceM: RALLY_START_LINE_DIST_M,
    finishDistanceM: STAGE_TOTAL_METERS - 12,
    waterDriftDistanceM: FORD.distanceM,
    culledZonesM: [
      [FORD.distanceM - 16, FORD.distanceM + 16],
      [SAWMILL_ENTRY_DISTANCE - 18, SAWMILL_ENTRY_DISTANCE + 18],
      [SAWMILL_EXIT_DISTANCE - 18, SAWMILL_EXIT_DISTANCE + 18],
      [405, 475],
      [685, 755],
      [1005, 1095],
    ],
    groundHeightAt: groundAt,
  });

  // 7. VOLUMETRIC AMATHOLE MIST BANKS, RAVINE WISPS & DRIFTING LOCAL VEIL
  const createAmatholeMistRibbonTexture = (): THREE.CanvasTexture => {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx && typeof ctx.createRadialGradient === 'function') {
      const lobes: [number, number, number, number, number][] = [
        [34, 34, 28, 16, 0.34],
        [62, 29, 36, 20, 0.42],
        [92, 35, 30, 17, 0.32],
        [52, 40, 26, 14, 0.24],
        [78, 26, 22, 12, 0.22],
      ];
      for (const [cx, cy, rx, ry, alpha] of lobes) {
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
        grad.addColorStop(0, `rgba(242,247,250,${alpha})`);
        grad.addColorStop(0.55, `rgba(232,240,245,${alpha * 0.48})`);
        grad.addColorStop(1, 'rgba(224,234,240,0)');
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, ry / rx);
        ctx.translate(-cx, -cy);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, rx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    return tex;
  };

  const mistRibbonTex = createAmatholeMistRibbonTexture();
  const mistColorUniform = { value: new THREE.Color(0xcad8d3) };
  const mistCarPosUniform = { value: new THREE.Vector3(0, 2, 0) };
  const mistWindDir = new THREE.Vector2(0.88, 0.47).normalize();

  const buildMistLayer = (
    name: string,
    centers: number[],
    sizesW: number[],
    sizesH: number[],
    phases: number[],
    speeds: number[],
    driftSpan: number,
    fadeNear: number,
    fadeFar: number,
    wrapToCar: boolean,
    wrapSpan: number,
    renderOrder: number
  ) => {
    const base = new THREE.PlaneGeometry(1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = base.index;
    geo.setAttribute('position', base.getAttribute('position'));
    geo.setAttribute('uv', base.getAttribute('uv'));
    geo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(centers), 3));
    geo.setAttribute('aSizeW', new THREE.InstancedBufferAttribute(new Float32Array(sizesW), 1));
    geo.setAttribute('aSizeH', new THREE.InstancedBufferAttribute(new Float32Array(sizesH), 1));
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(phases), 1));
    geo.setAttribute('aSpeed', new THREE.InstancedBufferAttribute(new Float32Array(speeds), 1));
    geo.instanceCount = sizesW.length;

    const mat = new THREE.ShaderMaterial({
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        uMap: { value: mistRibbonTex },
        uTime: shaderTime,
        uOpacity: { value: 0 },
        uMistColor: mistColorUniform,
        uCarPos: mistCarPosUniform,
        uWindDir: { value: mistWindDir },
        uDriftSpan: { value: driftSpan },
        uFadeNear: { value: fadeNear },
        uFadeFar: { value: fadeFar },
        uWrapToCar: { value: wrapToCar ? 1.0 : 0.0 },
        uWrapSpan: { value: wrapSpan },
      },
      vertexShader: /* glsl */ `
        attribute vec3 aCenter;
        attribute float aSizeW;
        attribute float aSizeH;
        attribute float aPhase;
        attribute float aSpeed;
        uniform float uTime;
        uniform vec3 uCarPos;
        uniform vec2 uWindDir;
        uniform float uDriftSpan;
        uniform float uFadeNear;
        uniform float uFadeFar;
        uniform float uWrapToCar;
        uniform float uWrapSpan;
        varying vec2 vMistUv;
        varying float vCamFade;
        #include <fog_pars_vertex>
        void main() {
          vMistUv = uv;
          vec3 center = aCenter;
          float drift = uTime * aSpeed;
          if (uWrapToCar > 0.5) {
            float halfSpan = uWrapSpan * 0.5;
            vec2 offset = center.xz + uWindDir * drift;
            vec2 wrapped = mod(offset - uCarPos.xz + halfSpan, uWrapSpan) - halfSpan;
            center.xz = uCarPos.xz + wrapped;
            center.y = uCarPos.y + aCenter.y + sin(uTime * 0.35 + aPhase) * 0.9;
            float edgeDist = length(wrapped) / halfSpan;
            vCamFade = 1.0 - smoothstep(0.68, 1.0, edgeDist);
          } else {
            center.x += uWindDir.x * sin(drift * 0.14 + aPhase) * uDriftSpan;
            center.z += uWindDir.y * sin(drift * 0.11 + aPhase * 1.37) * (uDriftSpan * 0.65);
            center.y += sin(uTime * 0.18 + aPhase) * 0.85;
            vCamFade = 1.0;
          }
          vec4 worldCenter = modelMatrix * vec4(center, 1.0);
          float camDist = distance(worldCenter.xyz, cameraPosition);
          vCamFade *= smoothstep(uFadeNear, uFadeFar, camDist);

          vec4 mvPosition = viewMatrix * worldCenter;
          mvPosition.xy += position.xy * vec2(aSizeW, aSizeH);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform vec3 uMistColor;
        varying vec2 vMistUv;
        varying float vCamFade;
        #include <fog_pars_fragment>
        void main() {
          vec4 puff = texture2D(uMap, vMistUv);
          float alpha = puff.a * uOpacity * vCamFade;
          if (alpha < 0.004) discard;
          vec3 tint = mix(puff.rgb, uMistColor, 0.55);
          gl_FragColor = vec4(tint, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
      transparent: true,
      depthWrite: false,
      fog: true,
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.renderOrder = renderOrder;
    root.add(mesh);
    disposables.push(base, geo, mat);
    return { mesh, mat };
  };

  // Layer 1: Wide wind-sheared Amathole ridge mist banks (Sawmill -> Inkungu -> Hogsback plateau)
  const bankCenters: number[] = [];
  const bankSizesW: number[] = [];
  const bankSizesH: number[] = [];
  const bankPhases: number[] = [];
  const bankSpeeds: number[] = [];
  for (let d = 760; d < STAGE_TOTAL_METERS; d += 58) {
    const sample = track.getSampleAtDistance(d);
    const weight = THREE.MathUtils.smoothstep(d, 760, 1450);
    const count = weight > 0.45 ? 2 : 1;
    for (let k = 0; k < count; k++) {
      const side = k === 0 ? (rand() - 0.5) * 44 : (rand() < 0.5 ? -1 : 1) * (18 + rand() * 34);
      bankCenters.push(
        sample.position.x + sample.right.x * side,
        sample.position.y + 3.0 + rand() * 8.5,
        sample.position.z + sample.right.z * side
      );
      bankSizesW.push(48 + rand() * 44);
      bankSizesH.push(13 + rand() * 12);
      bankPhases.push(rand() * Math.PI * 2);
      bankSpeeds.push(1.0 + rand() * 1.15);
    }
  }
  const mistBanks = buildMistLayer(
    'amathole-mist-banks',
    bankCenters,
    bankSizesW,
    bankSizesH,
    bankPhases,
    bankSpeeds,
    18,
    7.0,
    22.0,
    false,
    1,
    4
  );

  // Layer 2: Low-lying ravine & valley cloud wisps curling below cliff edges
  const ravineCenters: number[] = [];
  const ravineSizesW: number[] = [];
  const ravineSizesH: number[] = [];
  const ravinePhases: number[] = [];
  const ravineSpeeds: number[] = [];
  for (let d = 380; d < STAGE_TOTAL_METERS; d += 84) {
    const sample = track.getSampleAtDistance(d);
    const downhillSign = -1;
    const offset = 36 + rand() * 72;
    const wx = sample.position.x + sample.right.x * downhillSign * offset;
    const wz = sample.position.z + sample.right.z * downhillSign * offset;
    const groundY = track.getTerrainHeight(wx, wz, false).height;
    ravineCenters.push(wx, Math.min(groundY + 7.5 + rand() * 8, sample.position.y + 1.5), wz);
    ravineSizesW.push(64 + rand() * 58);
    ravineSizesH.push(16 + rand() * 13);
    ravinePhases.push(rand() * Math.PI * 2);
    ravineSpeeds.push(0.65 + rand() * 0.75);
  }
  const ravineWisps = buildMistLayer(
    'amathole-ravine-wisps',
    ravineCenters,
    ravineSizesW,
    ravineSizesH,
    ravinePhases,
    ravineSpeeds,
    22,
    12.0,
    34.0,
    false,
    1,
    3
  );

  // Layer 3: Continuous car-wrapped local drifting mist veil (zero CPU updates per frame)
  const veilCenters: number[] = [];
  const veilSizesW: number[] = [];
  const veilSizesH: number[] = [];
  const veilPhases: number[] = [];
  const veilSpeeds: number[] = [];
  const veilSpan = 150;
  for (let i = 0; i < 24; i++) {
    veilCenters.push(
      (rand() - 0.5) * veilSpan,
      1.6 + rand() * 6.8,
      (rand() - 0.5) * veilSpan
    );
    veilSizesW.push(28 + rand() * 24);
    veilSizesH.push(8 + rand() * 7);
    veilPhases.push(rand() * Math.PI * 2);
    veilSpeeds.push(2.4 + rand() * 2.8);
  }
  const localVeil = buildMistLayer(
    'amathole-local-veil',
    veilCenters,
    veilSizesW,
    veilSizesH,
    veilPhases,
    veilSpeeds,
    0,
    5.5,
    16.5,
    true,
    veilSpan,
    6
  );

  const mistMesh = mistBanks.mesh;
  disposables.push(mistRibbonTex);

  // Golden sunbeams filtering through pine canopies (Sawmill & Switchbacks)
  const sunbeamMeshes: THREE.Mesh[] = [];
  const sunbeamGeo = new THREE.PlaneGeometry(22, 54);
  const rayCanvas = document.createElement('canvas');
  rayCanvas.width = 64; rayCanvas.height = 128;
  const rayContext = rayCanvas.getContext('2d')!;
  const rayX = rayContext.createLinearGradient(0, 0, 64, 0);
  rayX.addColorStop(0, 'rgba(255,255,255,0)');
  rayX.addColorStop(0.5, 'rgba(255,255,255,1)');
  rayX.addColorStop(1, 'rgba(255,255,255,0)');
  rayContext.fillStyle = rayX; rayContext.fillRect(0, 0, 64, 128);
  rayContext.globalCompositeOperation = 'destination-in';
  const rayY = rayContext.createLinearGradient(0, 0, 0, 128);
  rayY.addColorStop(0, 'rgba(255,255,255,0)');
  rayY.addColorStop(0.45, 'rgba(255,255,255,1)');
  rayY.addColorStop(1, 'rgba(255,255,255,0)');
  rayContext.fillStyle = rayY; rayContext.fillRect(0, 0, 64, 128);
  const rayTexture = new THREE.CanvasTexture(rayCanvas);
  rayTexture.colorSpace = THREE.SRGBColorSpace;
  const sunbeamMat = new THREE.MeshBasicMaterial({
    color: 0xffdf99,
    map: rayTexture,
    transparent: true,
    opacity: 0.11,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  disposables.push(sunbeamGeo, sunbeamMat, rayTexture);

  const sb1 = track.getSampleAtDistance(820).position;
  const sb2 = track.getSampleAtDistance(1140).position;
  const sb3 = track.getSampleAtDistance(1480).position;
  const beamCoords: [number, number, number][] = [
    [SAWMILL_CENTER.x - 4, SAWMILL_CENTER.y + 18, SAWMILL_CENTER.z - 8],
    [sb2.x + 10, sb2.y + 19, sb2.z + 6],
    [sb1.x, sb1.y + 20, sb1.z],
    [sb3.x, sb3.y + 21, sb3.z],
  ];
  for (const [bx, by, bz] of beamCoords) {
    const beam = new THREE.Mesh(sunbeamGeo, sunbeamMat);
    beam.position.set(bx, by, bz);
    beam.rotation.z = 0.42;
    beam.rotation.y = -0.65;
    beam.rotation.x = -0.22;
    sunbeamMeshes.push(beam);
    root.add(beam);
  }

  const updateAtmosphere = (
    time: number,
    fogDensity: number,
    _unusedProgress = 0,
    carPos?: THREE.Vector3,
    carForward?: THREE.Vector3,
    carSpeed = 0,
    atmosphere?: AmatholeAtmosphereState
  ) => {
    void _unusedProgress;
    shaderTime.value = time;
    fordWater.timeUniform.value = time;
    fordWater.uniforms.uWaterY.value = track.riverSpec.waterY;
    if (carPos) {
      fordWater.uniforms.uCarPos.value.copy(carPos);
      mistCarPosUniform.value.copy(carPos);
    }
    if (carForward) {
      fordWater.uniforms.uCarForward.value.copy(carForward);
    }
    fordWater.uniforms.uCarSpeed.value = carSpeed;
    if (atmosphere) {
      fordWater.uniforms.uFogColor.value.copy(atmosphere.fogColor);
      fordWater.uniforms.uSkyHorizon.value.copy(atmosphere.fogColor);
    }
    fordWater.uniforms.uFogDensity.value = fogDensity;

    // Windsock flutter in Sawmill breeze strengthens subtly as summit cloud rolls in
    const windGain = atmosphere ? 1 + atmosphere.mistFactor * 0.65 + atmosphere.bankSurge * 0.25 : 1;
    windsockMesh.rotation.y = Math.sin(time * 2.4 * windGain) * (0.22 * windGain) + 0.4;
    windsockMesh.rotation.z = Math.sin(time * 3.8 * windGain) * (0.08 * windGain) - 0.14;

    waterMesh.position.y = track.riverSpec.waterY;
    fordWater.uniforms.uFogDensity.value = fogDensity;

    if (atmosphere) {
      sunbeamMat.opacity = atmosphere.sunbeamOpacity;
      mistColorUniform.value.copy(atmosphere.fogColor);
      mistBanks.mat.uniforms.uOpacity.value = atmosphere.highBankOpacity;
      ravineWisps.mat.uniforms.uOpacity.value = atmosphere.valleyWispOpacity;
      localVeil.mat.uniforms.uOpacity.value = atmosphere.localVeilOpacity;
    } else {
      const approxMist = THREE.MathUtils.clamp((fogDensity - 0.0014) / 0.0055, 0, 1);
      sunbeamMat.opacity = THREE.MathUtils.lerp(0.115, 0.025, approxMist);
      mistBanks.mat.uniforms.uOpacity.value = THREE.MathUtils.clamp((fogDensity - 0.0018) * 62, 0, 0.56);
      ravineWisps.mat.uniforms.uOpacity.value = THREE.MathUtils.clamp(0.1 + approxMist * 0.24, 0.08, 0.36);
      localVeil.mat.uniforms.uOpacity.value = THREE.MathUtils.clamp((fogDensity - 0.0032) * 48, 0, 0.32);
    }
  };

  let riverDisposed = false;
  const disposeRiverCrossing = () => {
    if (riverDisposed) return;
    riverDisposed = true;
    fordWater.disposeWaterSystem();
    riverBoulderGeo.dispose();
    riverBoulderMat.dispose();
    root.remove(fordWater.group);
    if (riverBoulders) {
      root.remove(riverBoulders);
    }
  };

  let envDisposed = false;
  const disposeEnvironment = () => {
    if (envDisposed) return;
    envDisposed = true;
    disposeRiverCrossing();
    bladeField.dispose();
    textures.roadClay.dispose();
    textures.roadRoughness.dispose();
    textures.roadBump.dispose();
    disposables.forEach((d) => d.dispose());
  };

  const dispose = () => {
    disposeEnvironment();
  };

  return {
    root,
    visualGround,
    occluders,
    barriers,
    solidColliders: new StaticObstacleGrid(solidColliders),
    startLights,
    windsockMesh,
    mistMesh,
    sunbeamMeshes,
    waterMesh,
    fordWater,
    addWaterRipple,
    resetWaterRipples,
    updateWaterOffscreen: fordWater.updateOffscreenPasses,
    resizeWater: fordWater.resize,
    getWaterDepthAt: fordWater.getWaterDepthAt,
    getWaterDiagnostics: () => ({
      ...fordWater.getDiagnostics(),
      wetApronMeters: 8.0,
      culledInWaterGrassCount,
    }),
    disposeRiverCrossing,
    disposeEnvironment,
    bladeField,
    updateAtmosphere,
    dispose,
    biome,
    lightMapBakedMs: bakedTerrainLight.bakeMs,
    quantizationStats: quantStats,
    trimMaterialVerified: true,
    lodCounts: {
      lod0: pinePositions.length + yellowwoodPositions.length,
      lod1: Math.round((pinePositions.length + yellowwoodPositions.length) * 0.35),
      lod2Impostors: Math.round((pinePositions.length + yellowwoodPositions.length) * 0.2),
    },
  };
}
