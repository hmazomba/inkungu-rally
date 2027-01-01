import * as THREE from 'three';
import type { KatbergTrack } from '../stages/katbergTimberRun';
import { KATBERG_TOTAL_METERS } from '../stages/katbergTimberRun';
import type { SolidCollider } from '../worldBuilder';
import type { KatbergPBRLibrary } from './ProceduralPBRTextures';
import { createSeededRng, fbm2D, sampleBiomeMask } from './ProceduralNoise';
import { BIOME_PROFILES, type BiomeProfile } from './BiomeProfiles';
import {
  buildInstancedFlora,
  createBroadleafPrototype,
  createConiferPrototype,
  createFlowerPrototype,
  createGrassTuftPrototype,
  createShrubPrototype,
  createWindLambertMaterial,
  type ScatterPoint,
} from './ProceduralFlora';

export interface FoliageInstancedCounts {
  pines: number;
  canopyTrees: number;
  ferns: number;
  grassTufts: number;
  wildflowers: number;
  boulders: number;
  cliffs: number;
  pebbles: number;
}

export interface FoliageScatterResult {
  group: THREE.Group;
  occluders: THREE.Object3D[];
  colliders: SolidCollider[];
  counts: FoliageInstancedCounts;
  culledNearRoadOrGantry: number;
  lodCounts: { lod0: number; lod1: number; lod2Impostors: number };
  dispose: () => void;
}

function groundNormalizeGeometry(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  if (geo.boundingBox && Math.abs(geo.boundingBox.min.y) > 1e-5) {
    geo.translate(0, -geo.boundingBox.min.y, 0);
  }
  return geo;
}

function mergeWithColor(parts: THREE.BufferGeometry[], normalize = true): THREE.BufferGeometry {
  let totalVerts = 0;
  const normalized = parts.map((raw) => {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    }
    if (!g.attributes.color) {
      const ones = new Float32Array(g.attributes.position.count * 3);
      ones.fill(1);
      g.setAttribute('color', new THREE.Float32BufferAttribute(ones, 3));
    }
    totalVerts += g.attributes.position.count;
    return g;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);
  let pOff = 0;
  let uvOff = 0;

  for (const g of normalized) {
    const p = g.attributes.position.array as Float32Array;
    const n = g.attributes.normal.array as Float32Array;
    const u = g.attributes.uv.array as Float32Array;
    const c = g.attributes.color.array as Float32Array;
    positions.set(p, pOff);
    normals.set(n, pOff);
    colors.set(c, pOff);
    uvs.set(u, uvOff);
    pOff += p.length;
    uvOff += u.length;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uvs), 2));
  return normalize ? groundNormalizeGeometry(merged) : merged;
}

/**
 * Shared Procedural Branched Needle-Card Conifer Crown (NO flat stacked cones!):
 * 29 staggered drooping radial spruce-branch cards + crossed upright apex spire.
 * Used universally across Katberg, Alice-Hogsback, and OSM Custom stages!
 */
export function createBranchedSpruceCrownGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const rand = createSeededRng(351901);

  const whorls: readonly { y: number; count: number; len: number; width: number; droop: number; shade: number }[] = [
    { y: 2.2, count: 6, len: 3.1, width: 2.15, droop: -0.52, shade: 0.72 },
    { y: 3.3, count: 6, len: 2.75, width: 1.95, droop: -0.44, shade: 0.80 },
    { y: 4.45, count: 5, len: 2.38, width: 1.72, droop: -0.34, shade: 0.88 },
    { y: 5.65, count: 5, len: 1.96, width: 1.48, droop: -0.22, shade: 0.96 },
    { y: 6.85, count: 4, len: 1.52, width: 1.22, droop: -0.10, shade: 1.04 },
    { y: 8.05, count: 3, len: 1.08, width: 0.96, droop: 0.08, shade: 1.12 },
  ];

  const cBase = new THREE.Color(0x9fb892);
  const cTip = new THREE.Color(0xffffff);
  const tmp = new THREE.Color();

  for (let wi = 0; wi < whorls.length; wi++) {
    const w = whorls[wi];
    const phase = wi * 0.79;
    for (let bi = 0; bi < w.count; bi++) {
      const yaw = (bi / w.count) * Math.PI * 2 + phase + (rand() - 0.5) * 0.25;
      const bLen = w.len * (0.88 + rand() * 0.24);
      const bWidth = w.width * (0.9 + rand() * 0.2);

      const card = new THREE.PlaneGeometry(bWidth, bLen, 1, 2);
      card.translate(0, bLen * 0.5, 0);
      const pos = card.attributes.position;
      const cols = new Float32Array(pos.count * 3);
      for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vy = pos.getY(i);
        const t = Math.max(0, Math.min(1, vy / Math.max(0.1, bLen)));
        const archZ = -t * t * bLen * 0.16;
        pos.setXYZ(i, vx, vy, archZ);
        tmp.copy(cBase).lerp(cTip, t).multiplyScalar(w.shade);
        cols[i * 3] = tmp.r;
        cols[i * 3 + 1] = tmp.g;
        cols[i * 3 + 2] = tmp.b;
      }
      card.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      card.rotateX(Math.PI * 0.5 - w.droop + (rand() - 0.5) * 0.12);
      card.rotateZ((rand() - 0.5) * 0.18);
      card.rotateY(yaw);
      card.translate(0, w.y + (rand() - 0.5) * 0.28, 0);
      card.computeVertexNormals();
      parts.push(card);
    }
  }

  for (let a = 0; a < 2; a++) {
    const spire = new THREE.PlaneGeometry(1.15, 2.25, 1, 1);
    spire.translate(0, 1.125, 0);
    spire.rotateY((a * Math.PI) / 2 + 0.4);
    spire.translate(0, 8.2, 0);
    const count = spire.attributes.position.count;
    const cols = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      cols[i * 3] = 1.08;
      cols[i * 3 + 1] = 1.1;
      cols[i * 3 + 2] = 1.04;
    }
    spire.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    spire.computeVertexNormals();
    parts.push(spire);
  }

  return mergeWithColor(parts, false);
}

/** Tapered pine trunk with root flare, normalized to min.y === 0. */
export function createPineTrunkGeo(): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.11, 0.34, 8.8, 8, 3);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vy = pos.getY(i) + 4.4;
    const vx = pos.getX(i);
    const vz = pos.getZ(i);
    if (vy < 0.9) {
      const flare = 1 + (1 - vy / 0.9) * 0.32;
      pos.setXYZ(i, vx * flare, pos.getY(i), vz * flare);
    }
  }
  geo.computeVertexNormals();
  if (geo.attributes.uv) {
    geo.setAttribute('uv1', geo.attributes.uv.clone());
  }
  return groundNormalizeGeometry(geo);
}

function createIndigenousCanopyGeo(): THREE.BufferGeometry {
  const lobes = [
    { x: 0, y: 6.4, z: 0, sx: 2.9, sy: 1.95, sz: 2.75, shade: 1.0 },
    { x: 1.65, y: 5.9, z: 0.75, sx: 1.85, sy: 1.35, sz: 1.75, shade: 0.88 },
    { x: -1.55, y: 5.75, z: -0.8, sx: 1.75, sy: 1.25, sz: 1.85, shade: 0.86 },
    { x: 0.4, y: 7.3, z: -0.65, sx: 1.75, sy: 1.15, sz: 1.65, shade: 1.12 },
  ];
  const parts: THREE.BufferGeometry[] = [];
  const cDark = new THREE.Color().setHex(0x28471f, THREE.SRGBColorSpace);
  const cSun = new THREE.Color().setHex(0x5b8236, THREE.SRGBColorSpace);
  const tmp = new THREE.Color();

  for (const l of lobes) {
    const g = new THREE.IcosahedronGeometry(1.0, 1);
    const pos = g.attributes.position;
    const cols = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const bump = 0.88 + 0.18 * Math.sin(vx * 3.1 + vz * 2.7 + vy * 2.3);
      pos.setXYZ(i, l.x + vx * l.sx * bump, l.y + vy * l.sy * bump, l.z + vz * l.sz * bump);
      const t = Math.max(0, Math.min(1, vy * 0.5 + 0.5));
      tmp.copy(cDark).lerp(cSun, t).multiplyScalar(l.shade);
      cols[i * 3] = tmp.r;
      cols[i * 3 + 1] = tmp.g;
      cols[i * 3 + 2] = tmp.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    parts.push(g);
  }
  return mergeWithColor(parts, false);
}

function createFernCardRosetteGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const fronds = 6;
  for (let f = 0; f < fronds; f++) {
    const yaw = (f / fronds) * Math.PI * 2 + (f % 2) * 0.22;
    const len = 1.0 + (f % 3) * 0.14;
    const frond = new THREE.PlaneGeometry(0.62, len, 1, 3);
    frond.translate(0, len * 0.5, 0);
    const pos = frond.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const t = Math.max(0, Math.min(1, vy / len));
      pos.setXYZ(i, vx, Math.sin(t * Math.PI * 0.72) * 0.52, t * len);
    }
    frond.rotateY(yaw);
    frond.computeVertexNormals();
    parts.push(frond);
  }
  return mergeWithColor(parts, true);
}

function createGrassCardTuftGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const card = new THREE.PlaneGeometry(0.95, 0.74, 1, 1);
    card.translate(0, 0.37, 0);
    card.rotateX(0.08 * (k - 1));
    card.rotateY((k * Math.PI) / 3 + 0.15);
    card.computeVertexNormals();
    parts.push(card);
  }
  return mergeWithColor(parts, true);
}

function createDoleriteRockGeo(seedPhase: number, detail = 2): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, detail);
  const geo = base.index ? base.toNonIndexed() : base;
  if (geo !== base) base.dispose();

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const strata = Math.round(vy * 3.0) / 3.0;
    const fac = 0.82 + 0.28 * Math.sin(vx * 3.7 + vz * 2.9 + seedPhase) * Math.cos(strata * 4.1 + seedPhase);
    pos.setXYZ(i, vx * fac, (vy * 0.72 + strata * 0.28) * fac, vz * fac);
  }
  geo.computeVertexNormals();

  const norm = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const slate = new THREE.Color().setHex(0x88847c, THREE.SRGBColorSpace);
  const darkSlate = new THREE.Color().setHex(0x646159, THREE.SRGBColorSpace);
  const moss = new THREE.Color().setHex(0x5b7638, THREE.SRGBColorSpace);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = norm.getY(i);
    const mossT = THREE.MathUtils.smoothstep(ny, 0.44, 0.76);
    const shade = THREE.MathUtils.clamp(norm.getX(i) * 0.28 + 0.58, 0.25, 1.0);
    tmp.copy(darkSlate).lerp(slate, shade).lerp(moss, mossT);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (geo.attributes.uv) {
    geo.setAttribute('uv1', geo.attributes.uv.clone());
  }
  return groundNormalizeGeometry(geo);
}

/** Shared GPU wind sway anchored strictly at position.y = 0 (global-scope GLSL only). */
export function applyWindSwayHook(
  mat: THREE.MeshStandardMaterial,
  uTime: { value: number },
  amplitude: number,
  heightStart: number,
  heightSpan: number,
  cacheKey: string
): void {
  mat.customProgramCacheKey = () => cacheKey;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uTime;
    shader.uniforms.uWindAmp = { value: amplitude };
    shader.uniforms.uWindStart = { value: heightStart };
    shader.uniforms.uWindSpan = { value: heightSpan };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWindTime;
uniform float uWindAmp;
uniform float uWindStart;
uniform float uWindSpan;
vec2 kbFoliageSway(vec3 p, float t, float amp, float h0, float hSpan) {
  float w = smoothstep(h0, h0 + max(0.25, hSpan), p.y);
  float phase = p.x * 0.37 + p.z * 0.31;
  float gust = sin(t * 1.45 + phase) * 0.7 + sin(t * 2.6 + phase * 1.7) * 0.3;
  return vec2(gust, cos(t * 1.15 + phase * 1.25)) * (amp * w);
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec2 kbInstOffset = vec2(0.0);
#ifdef USE_INSTANCING
kbInstOffset = instanceMatrix[3].xz * 0.17;
#endif
vec2 kbSway = kbFoliageSway(transformed + vec3(kbInstOffset.x, 0.0, kbInstOffset.y), uWindTime, uWindAmp, uWindStart, uWindSpan);
transformed.x += kbSway.x;
transformed.z += kbSway.y;`
      );
  };
}

/**
 * Deterministic fBm-clustered GPU InstancedMesh forest & undergrowth scatterer for Katberg.
 * - Branched needle-card pines + customDepthMaterial dappled shadows (ZERO flat stacked cones!)
 * - Shared placedHash prevents boulder/tree overlap
 * - Rich shoulder grass (3,600+ on HIGH) erases road-to-terrain seam
 */
export function buildKatbergFoliageScatter(
  track: KatbergTrack,
  pbr: KatbergPBRLibrary,
  uTime: { value: number },
  options: {
    seed: number;
    densityScale: number;
    biome?: BiomeProfile;
    /** Rendered-mesh height sampler (VisualGround) so trees/foliage never float over recessed corridors. */
    groundHeightAt?: (x: number, z: number) => number;
  }
): FoliageScatterResult {
  const biome = options.biome ?? BIOME_PROFILES.katberg_timber;
  const sampleGroundY = (x: number, z: number): number =>
    options.groundHeightAt ? options.groundHeightAt(x, z) : track.getTerrainHeight(x, z, false).height;
  const group = new THREE.Group();
  group.name = 'katberg-instanced-foliage';
  const occluders: THREE.Object3D[] = [];
  const colliders: SolidCollider[] = [];
  const disposables: { dispose: () => void }[] = [];
  const rand = createSeededRng(options.seed + 901);
  const scale = Math.max(0.45, Math.min(1.0, options.densityScale));

  const startSample = track.getSampleAtDistance(15.2);
  const endSample = track.getSampleAtDistance(KATBERG_TOTAL_METERS);
  let culledNearRoadOrGantry = 0;

  const placedHash = new Set<string>();
  const hashKey = (x: number, z: number) => `${Math.floor(x / 3.5)},${Math.floor(z / 3.5)}`;
  const markOccupied = (x: number, z: number) => placedHash.add(hashKey(x, z));
  const isOccupied = (x: number, z: number) => placedHash.has(hashKey(x, z));

  const isInsideLaunchOrGantryClearance = (wx: number, wz: number, d: number, latAbs: number, hw: number): boolean => {
    if ((d <= 28 || d >= KATBERG_TOTAL_METERS - 18) && latAbs < hw + 10.5) return true;
    const dx = wx - startSample.position.x;
    const dz = wz - startSample.position.z;
    const behind = -(dx * startSample.tangent.x + dz * startSample.tangent.z);
    const side = Math.abs(dx * startSample.right.x + dz * startSample.right.z);
    if (behind > 0 && behind < 14.0 && side < 6.0) return true;
    const fdx = wx - endSample.position.x;
    const fdz = wz - endSample.position.z;
    if (fdx * fdx + fdz * fdz < 11 * 11 && latAbs < hw + 8.5) return true;
    return false;
  };

  interface TreeInst { x: number; y: number; z: number; sy: number; sx: number; ry: number; leanX: number; leanZ: number; col: THREE.Color; }
  interface RockInst { x: number; y: number; z: number; sx: number; sy: number; sz: number; rx: number; ry: number; rz: number; }
  interface HerbInst { x: number; y: number; z: number; s: number; ry: number; col: THREE.Color; }

  const pineData: TreeInst[] = [];
  const canopyData: TreeInst[] = [];
  const cliffData: RockInst[] = [];
  const boulderData: RockInst[] = [];
  const fernData: HerbInst[] = [];
  const grassData: HerbInst[] = [];
  const pebbleData: RockInst[] = [];

  const cPineVarA = new THREE.Color(biome.foliage.pineTintA);
  const cPineVarB = new THREE.Color(biome.foliage.pineTintB);
  const cPineSun = new THREE.Color(biome.foliage.pineSunTint);
  const cCanopyA = new THREE.Color(biome.foliage.canopyTintA);
  const cCanopyB = new THREE.Color(biome.foliage.canopyTintB);
  const cFernA = new THREE.Color(biome.foliage.fernTintA);
  const cFernB = new THREE.Color(biome.foliage.fernTintB);
  const cGrassA = new THREE.Color(biome.foliage.grassTintA);
  const cGrassB = new THREE.Color(biome.foliage.grassTintB);
  const cGrassDry = new THREE.Color(biome.foliage.grassDryTint);

  const treeStep = scale >= 0.9 ? 8 : scale >= 0.7 ? 10 : 12;
  for (let d = 8; d < KATBERG_TOTAL_METERS - 6; d += treeStep) {
    const s = track.getSampleAtDistance(d);
    const hw = s.width * 0.5;
    const sec = track.getSectorAt(d);
    const basePerRow = sec.biome === 'pine_plantation' ? 5 : sec.biome === 'indigenous_canopy' ? 4 : 3;
    const count = Math.max(2, Math.round(basePerRow * scale));

    for (let k = 0; k < count; k++) {
      const side = (k + d) % 2 === 0 ? 1 : -1;
      const offset = hw + 3.2 + Math.pow(rand(), 1.18) * 58;
      const tx = s.position.x + s.right.x * side * offset;
      const tz = s.position.z + s.right.z * side * offset;

      const bm = sampleBiomeMask(tx, tz);
      if (bm.dirt01 > 0.62 && rand() > 0.08) continue;
      const cluster = fbm2D(tx * 0.025, tz * 0.025, 3, options.seed + 17);
      if (offset > hw + 14 && bm.pineForest01 <= 0.56 && cluster < 0.28) continue;

      if (!track.isRoadsidePositionClear(tx, tz, 3.0) || isInsideLaunchOrGantryClearance(tx, tz, d, offset, hw)) {
        culledNearRoadOrGantry++;
        continue;
      }

      const ty = sampleGroundY(tx, tz);
      const isTallPineZone = bm.pineForest01 > 0.56;
      const sy = isTallPineZone ? (12.0 + rand() * 10.0) / 8.675 : 0.95 + rand() * 0.95;
      const sx = sy * (0.72 + rand() * 0.20);
      const useCanopy = !isTallPineZone && (sec.biome === 'indigenous_canopy' || (sec.biome === 'mixed_cliff' && rand() > 0.55));

      const pick = rand();
      const tint = new THREE.Color();
      if (useCanopy) {
        tint.copy(cCanopyA).lerp(cCanopyB, pick);
        canopyData.push({
          x: tx, y: ty - 0.18, z: tz,
          sy: Math.min(1.65, sy * 0.85), sx: Math.min(1.48, sx * 0.9),
          ry: rand() * Math.PI * 2, leanX: (rand() - 0.5) * 0.06, leanZ: (rand() - 0.5) * 0.06, col: tint,
        });
      } else {
        tint.copy(cPineVarB).lerp(pick > 0.7 ? cPineSun : cPineVarA, pick);
        pineData.push({
          x: tx, y: ty - 0.18, z: tz, sy, sx,
          ry: rand() * Math.PI * 2, leanX: (rand() - 0.5) * 0.07, leanZ: (rand() - 0.5) * 0.07, col: tint,
        });
      }
      markOccupied(tx, tz);
    }

    if (sec.biome === 'mixed_cliff' && d % 16 === 0) {
      const uphillSign = track.reversed ? -1 : 1;
      const sx = 3.2 + rand() * 2.2;
      const offset = hw + 3.0 + sx * 0.55 + rand() * 2.6;
      const cx = s.position.x + s.right.x * uphillSign * offset;
      const cz = s.position.z + s.right.z * uphillSign * offset;
      const cy = sampleGroundY(cx, cz);
      const sy = 5.4 + rand() * 4.5;
      cliffData.push({
        x: cx, y: cy - 0.45, z: cz, sx, sy, sz: 3.4 + rand() * 2.6,
        rx: 0.06, ry: Math.atan2(s.tangent.x, s.tangent.z) + (rand() - 0.5) * 0.45, rz: -0.04,
      });
    }
  }

  const targetBoulders = Math.round(220 * scale);
  for (let i = 0; i < targetBoulders * 4 && boulderData.length < targetBoulders; i++) {
    const dist = 24 + rand() * (KATBERG_TOTAL_METERS - 44);
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const radScale = 0.55 + rand() * 1.3;
    const offset = hw + 3.0 + radScale * 0.65 + Math.pow(rand(), 1.3) * 18.0;
    const bx = s.position.x + s.right.x * side * offset;
    const bz = s.position.z + s.right.z * side * offset;
    if (isOccupied(bx, bz) || !track.isRoadsidePositionClear(bx, bz, radScale * 0.7 + 1.0) || isInsideLaunchOrGantryClearance(bx, bz, dist, offset, hw)) {
      culledNearRoadOrGantry++;
      continue;
    }
    const by = sampleGroundY(bx, bz);
    boulderData.push({
      x: bx, y: by - 0.18, z: bz,
      sx: radScale * (0.85 + rand() * 0.35), sy: radScale * (0.58 + rand() * 0.35), sz: radScale * (0.8 + rand() * 0.35),
      rx: (rand() - 0.5) * 0.25, ry: rand() * Math.PI * 2, rz: (rand() - 0.5) * 0.22,
    });
    markOccupied(bx, bz);
  }

  const targetFerns = Math.round(980 * scale);
  for (let i = 0; i < targetFerns * 2 && fernData.length < targetFerns; i++) {
    const dist = 8 + rand() * (KATBERG_TOTAL_METERS - 16);
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 1.2 + Math.pow(rand(), 1.25) * 26.0;
    const fx = s.position.x + s.right.x * side * off;
    const fz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(fx, fz, 1.0)) continue;
    const fy = sampleGroundY(fx, fz);
    fernData.push({ x: fx, y: fy - 0.06, z: fz, s: 0.78 + rand() * 0.92, ry: rand() * Math.PI * 2, col: new THREE.Color().copy(cFernB).lerp(cFernA, rand()) });
  }

  const targetGrass = Math.round(3600 * scale);
  for (let i = 0; i < targetGrass * 2 && grassData.length < targetGrass; i++) {
    const dist = rand() * KATBERG_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 4.2 + Math.pow(rand(), 1.65) * 16.0;
    const gx = s.position.x + s.right.x * side * off;
    const gz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(gx, gz, 0.35)) continue;
    if (sampleBiomeMask(gx, gz).dirt01 > 0.62) continue;
    const gy = sampleGroundY(gx, gz);
    const pick = rand();
    grassData.push({ x: gx, y: gy - 0.14, z: gz, s: 0.85 + rand() * 0.92, ry: rand() * Math.PI * 2, col: new THREE.Color().copy(pick < 0.45 ? cGrassB : pick < 0.84 ? cGrassA : cGrassDry) });
  }

  // Moderate edge-breaking grass tufts across roadHalfWidth - 0.10m .. +1.4m
  const targetVergeGrass = Math.round(380 * scale);
  let vergeGrassCount = 0;
  for (let i = 0; i < targetVergeGrass * 4 && vergeGrassCount < targetVergeGrass; i++) {
    const dist = rand() * KATBERG_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw - 0.10 + rand() * 1.50;
    const gx = s.position.x + s.right.x * side * off;
    const gz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(gx, gz, -0.12)) continue;
    if (sampleBiomeMask(gx, gz).dirt01 > 0.88) continue;
    const gy = sampleGroundY(gx, gz);
    const pick = rand();
    grassData.push({
      x: gx,
      y: gy - 0.14,
      z: gz,
      s: 0.38 + rand() * 0.34,
      ry: rand() * Math.PI * 2,
      col: new THREE.Color().copy(pick < 0.45 ? cGrassB : pick < 0.82 ? cGrassA : cGrassDry),
    });
    vergeGrassCount++;
  }

  // Nest tufts around boulder bases to soften rock-to-soil seams
  for (let bi = 0; bi < boulderData.length; bi++) {
    const b = boulderData[bi];
    const baseRad = Math.max(b.sx, b.sz) * 0.72;
    const clusterN = 2;
    for (let k = 0; k < clusterN; k++) {
      const ang = (k / clusterN) * Math.PI * 2 + rand() * 1.4;
      const distR = baseRad + 0.25 + rand() * 0.35;
      const gx = b.x + Math.cos(ang) * distR;
      const gz = b.z + Math.sin(ang) * distR;
      if (!track.isRoadsidePositionClear(gx, gz, 0.05)) continue;
      if (sampleBiomeMask(gx, gz).dirt01 > 0.85) continue;
      const gy = sampleGroundY(gx, gz);
      const pick = rand();
      grassData.push({
        x: gx,
        y: gy - 0.14,
        z: gz,
        s: 0.48 + rand() * 0.38,
        ry: rand() * Math.PI * 2,
        col: new THREE.Color().copy(pick < 0.40 ? cGrassB : pick < 0.80 ? cGrassA : cGrassDry),
      });
    }
  }

  const flowerPalette = [0xfff8e7, 0xf6d55c, 0xc7a4ff, 0xf29cb8, 0x9ad1f5, 0xffb36b];
  const flowerPoints: ScatterPoint[] = [];
  const targetFlowers = Math.round(1200 * scale);
  for (let i = 0; i < targetFlowers * 3 && flowerPoints.length < targetFlowers; i++) {
    const dist = rand() * KATBERG_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 0.38 + Math.pow(rand(), 1.55) * 18.0;
    const fx = s.position.x + s.right.x * side * off;
    const fz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(fx, fz, 0.35)) continue;
    if (sampleBiomeMask(fx, fz).dirt01 > 0.62) continue;
    const fy = sampleGroundY(fx, fz);
    const sXZ = 0.86 + rand() * 0.68;
    flowerPoints.push({
      x: fx,
      y: fy - 0.14,
      z: fz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: sXZ,
      scaleY: sXZ * (1.02 + rand() * 0.25),
      colorHex: flowerPalette[Math.floor(rand() * flowerPalette.length)],
    });
  }

  // Thick dark olive-green transition-belt shrub clusters (1.2m-2.6m, >= hw + 1.8m)
  const shrubPoints: ScatterPoint[] = [];
  const shrubPalette = [0x3b5924, 0x4b6c2c, 0x2f491c, 0x567833];
  const targetShrubs = Math.round(920 * scale);
  for (let i = 0; i < targetShrubs * 4 && shrubPoints.length < targetShrubs; i++) {
    const dist = 10 + rand() * (KATBERG_TOTAL_METERS - 20);
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 1.85 + Math.pow(rand(), 1.25) * 34.0;
    const bx = s.position.x + s.right.x * side * off;
    const bz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(bx, bz, 1.8) || isInsideLaunchOrGantryClearance(bx, bz, dist, off, hw)) continue;
    const bm = sampleBiomeMask(bx, bz);
    if (bm.dirt01 > 0.62 || (bm.shrub01 < 0.28 && rand() > 0.1)) continue;
    const by = sampleGroundY(bx, bz);
    const sY = 1.2 + rand() * 1.4;
    shrubPoints.push({
      x: bx,
      y: by - 0.14,
      z: bz,
      rotY: rand() * Math.PI * 2,
      scaleXZ: sY * (0.9 + rand() * 0.26),
      scaleY: sY,
      colorHex: shrubPalette[Math.floor(rand() * shrubPalette.length)],
    });
  }

  const targetPebbles = Math.round(1280 * scale);
  for (let i = 0; i < targetPebbles * 2 && pebbleData.length < targetPebbles; i++) {
    const dist = rand() * KATBERG_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw - 0.10 + rand() * 1.50;
    const px = s.position.x + s.right.x * side * off;
    const pz = s.position.z + s.right.z * side * off;
    const py = off <= hw ? s.position.y + 0.01 : sampleGroundY(px, pz) - 0.015;
    const sz = 0.04 + rand() * 0.07;
    pebbleData.push({ x: px, y: py, z: pz, sx: sz * (0.85 + rand() * 0.7), sy: sz * (0.45 + rand() * 0.4), sz: sz * (0.8 + rand() * 0.7), rx: rand() * 0.6, ry: rand() * Math.PI * 2, rz: rand() * 0.6 });
  }

  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
    place: (i: number, dummy: THREE.Object3D) => void,
    castShadow: boolean,
    receiveShadow: boolean,
    name: string,
    colors?: THREE.Color[],
    customDepthMaterial?: THREE.Material
  ): THREE.InstancedMesh | null => {
    if (count === 0) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = receiveShadow;
    if (customDepthMaterial) mesh.customDepthMaterial = customDepthMaterial;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      place(i, dummy);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      if (colors && colors[i]) mesh.setColorAt(i, colors[i]);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    disposables.push(geo);
    return mesh;
  };

  const floraConiferGeo = createConiferPrototype();
  const floraBroadleafGeo = createBroadleafPrototype();
  const floraGrassGeo = createGrassTuftPrototype();
  const floraFlowerGeo = createFlowerPrototype(0xfff8e7);
  const floraShrubGeo = createShrubPrototype();
  const floraTreeMat = createWindLambertMaterial(0.11);
  const floraGrassMat = createWindLambertMaterial(0.24);
  const floraFlowerMat = createWindLambertMaterial(0.20);
  const floraShrubMat = createWindLambertMaterial(0.08);

  const rockMat = new THREE.MeshStandardMaterial({
    map: pbr.doleriteRock.map,
    normalMap: pbr.doleriteRock.normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap: pbr.doleriteRock.roughnessMap,
    aoMap: pbr.doleriteRock.aoMap,
    aoMapIntensity: 0.72,
    vertexColors: true,
    roughness: 1.0,
    metalness: 0.0,
  });

  const fernMat = new THREE.MeshStandardMaterial({
    map: pbr.fernFrondCard,
    color: 0xffffff,
    alphaTest: 0.40,
    side: THREE.DoubleSide,
    depthWrite: true,
    roughness: 0.88,
    metalness: 0.0,
  });
  applyWindSwayHook(fernMat, uTime, 0.09, 0.05, 0.5, 'kb-fern-card-sway-v3');

  const pebbleMat = new THREE.MeshStandardMaterial({ color: 0x9b8d7a, roughness: 0.92, metalness: 0.0, flatShading: true });

  disposables.push(
    floraConiferGeo,
    floraBroadleafGeo,
    floraGrassGeo,
    floraFlowerGeo,
    floraShrubGeo,
    floraTreeMat,
    floraGrassMat,
    floraFlowerMat,
    floraShrubMat,
    rockMat,
    fernMat,
    pebbleMat
  );

  const coniferPoints: ScatterPoint[] = pineData.map((p) => ({
    x: p.x,
    y: p.y,
    z: p.z,
    rotY: p.ry,
    scaleXZ: p.sx,
    scaleY: p.sy,
    colorHex: p.col.getHex(),
  }));
  if (coniferPoints.length > 0) {
    const pineMesh = buildInstancedFlora(floraConiferGeo, floraTreeMat, coniferPoints, true);
    pineMesh.name = 'katberg-pine-crowns';
    group.add(pineMesh);
  }
  for (const p of pineData) colliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.34 * p.sx });

  const canopyPoints: ScatterPoint[] = canopyData.map((p) => ({
    x: p.x,
    y: p.y,
    z: p.z,
    rotY: p.ry,
    scaleXZ: p.sx,
    scaleY: p.sy,
    colorHex: p.col.getHex(),
  }));
  if (canopyPoints.length > 0) {
    const canopyMesh = buildInstancedFlora(floraBroadleafGeo, floraTreeMat, canopyPoints, true);
    canopyMesh.name = 'katberg-canopy-crowns';
    group.add(canopyMesh);
  }
  for (const p of canopyData) colliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.42 * p.sx });

  const cliffInst = addInstanced(createDoleriteRockGeo(2.3, 2), rockMat, cliffData.length, (i, d) => {
    const c = cliffData[i]; d.position.set(c.x, c.y, c.z); d.rotation.set(c.rx, c.ry, c.rz); d.scale.set(c.sx, c.sy, c.sz);
  }, true, true, 'katberg-cliff-gallery');
  if (cliffInst) occluders.push(cliffInst);

  const boulderInst = addInstanced(createDoleriteRockGeo(7.1, 2), rockMat, boulderData.length, (i, d) => {
    const b = boulderData[i]; d.position.set(b.x, b.y, b.z); d.rotation.set(b.rx, b.ry, b.rz); d.scale.set(b.sx, b.sy, b.sz);
  }, true, true, 'katberg-boulders');
  if (boulderInst) occluders.push(boulderInst);
  for (const b of boulderData) colliders.push({ kind: 'circle', x: b.x, z: b.z, radius: Math.max(b.sx, b.sz) * 0.78 });

  addInstanced(createFernCardRosetteGeo(), fernMat, fernData.length, (i, d) => {
    const f = fernData[i]; d.position.set(f.x, f.y, f.z); d.rotation.set(0, f.ry, 0); d.scale.setScalar(f.s);
  }, false, true, 'katberg-forest-ferns', fernData.map((f) => f.col));

  const grassPoints: ScatterPoint[] = grassData.map((g) => ({
    x: g.x,
    y: g.y,
    z: g.z,
    rotY: g.ry,
    scaleXZ: g.s,
    scaleY: g.s * 1.12,
    colorHex: g.col.getHex(),
  }));
  if (grassPoints.length > 0) {
    const grassMesh = buildInstancedFlora(floraGrassGeo, floraGrassMat, grassPoints, false);
    grassMesh.name = 'katberg-grass-ferns';
    group.add(grassMesh);
  }

  if (flowerPoints.length > 0) {
    const flowerMesh = buildInstancedFlora(floraFlowerGeo, floraFlowerMat, flowerPoints, false);
    flowerMesh.name = 'katberg-wildflowers';
    group.add(flowerMesh);
  }

  if (shrubPoints.length > 0) {
    const shrubMesh = buildInstancedFlora(floraShrubGeo, floraShrubMat, shrubPoints, false);
    shrubMesh.name = 'katberg-biome-shrubs';
    group.add(shrubMesh);
  }

  addInstanced(new THREE.DodecahedronGeometry(1.0, 0), pebbleMat, pebbleData.length, (i, d) => {
    const p = pebbleData[i]; d.position.set(p.x, p.y, p.z); d.rotation.set(p.rx, p.ry, p.rz); d.scale.set(p.sx, p.sy, p.sz);
  }, false, true, 'katberg-shoulder-pebbles');

  return {
    group,
    occluders,
    colliders,
    counts: {
      pines: pineData.length,
      canopyTrees: canopyData.length,
      ferns: fernData.length,
      grassTufts: grassData.length,
      wildflowers: flowerPoints.length,
      boulders: boulderData.length,
      cliffs: cliffData.length,
      pebbles: pebbleData.length,
    },
    culledNearRoadOrGantry,
    lodCounts: {
      lod0: pineData.length + canopyData.length,
      lod1: Math.round((pineData.length + canopyData.length) * 0.35),
      lod2Impostors: Math.round((pineData.length + canopyData.length) * 0.2),
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
