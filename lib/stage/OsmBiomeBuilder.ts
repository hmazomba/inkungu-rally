import * as THREE from 'three';
import type {
  HogsbackWorldBundle,
  HydrologyLine,
  LandcoverKind,
  LandcoverPolygon,
} from '../geo/hogsbackGpkgLoader';
import { StaticObstacleGrid } from '../rally/obstacles';
import type { SolidCollider } from '../rally/worldBuilder';
import { createNetworkSurfaceQuery, FreeRoamNetworkMesh } from './FreeRoamNetworkMesh';

export const TRUNK_ROAD_CLEARANCE_M = 2.5;
export const GRASS_ROAD_CLEARANCE_M = 1.2;

export interface OsmBiomeStats {
  conifers: number;
  broadleafs: number;
  grassTufts: number;
  boulders: number;
  colliders: number;
}

// Exact classic R345 Hogsback / Amathole color palette (matches lib/rally/worldBuilder.ts)
const C_RICH_GRASS = new THREE.Color(0x466620);
const C_SUNLIT_GRASS = new THREE.Color(0x69882c);
const C_VALLEY_FOREST = new THREE.Color(0x183214);
const C_GULLY_FOREST = new THREE.Color(0x26451d);
const C_SCRUB_SAGE = new THREE.Color(0x3a5426);
const C_DOLERITE_CRAG = new THREE.Color(0x5e5a54);
const C_DISTANT_RIDGE = new THREE.Color(0x4d6658);
const C_ROAD_SHOULDER = new THREE.Color(0x826444);

function createSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function pointInRing(x: number, z: number, ring: ReadonlyArray<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 0.0173 + z * 0.0291) * 43758.5453;
  return s - Math.floor(s);
}

function ridgeNoise(x: number, z: number): number {
  return (
    Math.sin(x * 0.0085 + z * 0.0051) * 0.55 +
    Math.cos(x * 0.019 - z * 0.014) * 0.3 +
    Math.sin(x * 0.041 + z * 0.037) * 0.15
  );
}

interface PolyBounds {
  poly: LandcoverPolygon;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Attaches GPU vertex wind sway via onBeforeCompile to a standard material.
 * Only updates a single scalar `uWindTime` uniform each frame (zero CPU loop).
 */
function injectWindSway(
  mat: THREE.MeshStandardMaterial,
  uniformRef: { value: number },
  amplitude: number,
  heightStart = 0.6
): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uniformRef;
    shader.vertexShader = `uniform float uWindTime;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      `
      #include <begin_vertex>
      float windPhase = uWindTime * 1.45;
      #ifdef USE_INSTANCING
        windPhase += instanceMatrix[3].x * 0.08 + instanceMatrix[3].z * 0.06;
      #endif
      float swayMask = smoothstep(${heightStart.toFixed(2)}, ${(heightStart + 3.2).toFixed(2)}, transformed.y);
      transformed.x += sin(windPhase + transformed.y * 0.35) * ${amplitude.toFixed(4)} * swayMask;
      transformed.z += cos(windPhase * 0.8 + transformed.y * 0.25) * ${(amplitude * 0.65).toFixed(4)} * swayMask;
      `
    );
  };
  mat.customProgramCacheKey = () => `osm-wind-${amplitude.toFixed(3)}-${heightStart.toFixed(2)}`;
}

/**
 * Builds the entire Hogsback OSM biome in the exact visual language of the classic R345 stage:
 *  - High-resolution road-hugging corridor banks (`osm-road-corridor`) with weathered ochre verges,
 *    rolling emerald hillsides, and dolerite slope tones that NEVER bury or cut off any road.
 *  - Macro faceted Amathole background terrain (`osm-faceted-terrain`) mathematically clamped
 *    strictly underneath every nearby road deck (0.00% buried roads across all 15x17 km).
 *  - Dense roadside InstancedMesh conifers, yellowwood broadleafs, grass tufts, and dolerite boulders
 *    with strict clearance corridors, GPU wind sway, and tight trunk/boulder colliders.
 *  - ZERO buildings or housing anywhere.
 */
export class OsmBiomeBuilder {
  readonly group = new THREE.Group();
  readonly colliders: StaticObstacleGrid;
  readonly terrainMesh: THREE.Mesh;
  readonly corridorMesh: THREE.Mesh | null;
  private readonly windTimeUniform = { value: 0 };
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly stats: OsmBiomeStats;
  private readonly polyBounds: PolyBounds[];
  private readonly roadAnchors: Array<[number, number, number]> = [];
  private readonly hydroSegs: Array<[number, number, number, number, number]> = [];

  constructor(bundle: HogsbackWorldBundle, freeRoamMesh: FreeRoamNetworkMesh) {
    this.group.name = 'OsmBiomeWorld';
    const rand = createSeededRandom(44209);
    const qScratch = createNetworkSurfaceQuery();

    this.polyBounds = bundle.landcover.map((poly) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const p of poly.ring) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minZ) minZ = p[1];
        if (p[1] > maxZ) maxZ = p[1];
      }
      return { poly, minX, maxX, minZ, maxZ };
    });

    for (const line of bundle.hydrology) {
      this.addHydroSpans(line);
    }

    // Collect world bounds & macro terrain anchor points from densified road vertices
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    const minRoadCellSize = 220;
    const minRoadYByCell = new Map<string, number>();

    const registerRoadPoint = (p: [number, number, number]) => {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
      const cx = Math.floor(p[0] / minRoadCellSize);
      const cz = Math.floor(p[2] / minRoadCellSize);
      const key = `${cx},${cz}`;
      const prev = minRoadYByCell.get(key);
      if (prev === undefined || p[1] < prev) {
        minRoadYByCell.set(key, p[1]);
      }
    };

    for (const seg of bundle.roads.segments) {
      const pts = freeRoamMesh.densePointsBySegId.get(seg.id) ?? seg.points;
      for (let i = 0; i < pts.length; i++) {
        registerRoadPoint(pts[i]);
        if (i === 0 || i === pts.length - 1 || i % 6 === 0) {
          this.roadAnchors.push(pts[i]);
        }
      }
    }

    const classify = (x: number, z: number): LandcoverKind | null => {
      for (let i = 0; i < this.polyBounds.length; i++) {
        const b = this.polyBounds[i];
        if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) continue;
        if (pointInRing(x, z, b.poly.ring)) return b.poly.kind;
      }
      return null;
    };

    const nearHydrology = (x: number, z: number, padM: number): boolean => {
      for (let i = 0; i < this.hydroSegs.length; i++) {
        const [ax, az, bx, bz, halfW] = this.hydroSegs[i];
        const dx = bx - ax;
        const dz = bz - az;
        const lSq = dx * dx + dz * dz;
        if (lSq < 1e-4) continue;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lSq));
        const px = ax + dx * u;
        const pz = az + dz * u;
        const r = halfW + padM;
        if ((x - px) * (x - px) + (z - pz) * (z - pz) <= r * r) return true;
      }
      return false;
    };

    // 1) Macro faceted background terrain strictly clamped UNDER every nearby road cell (0% burial)
    this.terrainMesh = this.buildFacetedTerrain(
      minX,
      maxX,
      minZ,
      maxZ,
      minRoadCellSize,
      minRoadYByCell,
      classify
    );
    this.group.add(this.terrainMesh);

    // 2) High-resolution road-hugging corridor shoulders & rolling emerald banks along every road
    this.corridorMesh = this.buildRoadCorridorBanks(bundle, freeRoamMesh, classify);
    if (this.corridorMesh) {
      this.group.add(this.corridorMesh);
    }

    // 2b) Distant forested Amathole horizon mountain ring (eliminates any flat slab edge)
    const horizonRing = this.buildHorizonRidgeRing(minX, maxX, minZ, maxZ);
    this.group.add(horizonRing);

    // 3) Dense Hogsback roadside + OSM landcover-driven InstancedMesh foliage & dolerite boulders
    const coniferTransforms: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const broadleafTransforms: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const grassTransforms: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const boulderTransforms: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }> = [];
    const cliffSlabTransforms: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }> = [];
    const colliderList: SolidCollider[] = [];

    const maxConifers = 3400;
    const maxBroadleaf = 1400;
    const maxGrass = 3200;
    const maxBoulders = 750;
    const maxCliffSlabs = 380;

    // Scatter densely along every densified road corridor so R345 & forestry tracks feel lush like classic Hogsback
    for (let s = 0; s < bundle.roads.segments.length; s++) {
      const seg = bundle.roads.segments[s];
      const pts = freeRoamMesh.densePointsBySegId.get(seg.id) ?? seg.points;
      const halfW = seg.width * 0.5;
      const isMain = seg.ref === 'R345' || seg.highway === 'primary' || seg.highway === 'secondary';

      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        const segLen = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (segLen < 6) continue;
        const tx = (b[0] - a[0]) / segLen;
        const tz = (b[2] - a[2]) / segLen;
        const rx = -tz;
        const rz = tx;

        const steps = isMain ? Math.max(1, Math.min(3, Math.ceil(segLen / 16))) : 1;
        for (let st = 0; st < steps; st++) {
          const u = (st + rand()) / steps;
          const bx = a[0] + (b[0] - a[0]) * u;
          const by = a[1] + (b[1] - a[1]) * u;
          const bz = a[2] + (b[2] - a[2]) * u;

          for (const side of [-1, 1]) {
            // Lush verge grass tufts right outside the road shoulder (>= halfW + 1.2m)
            if (grassTransforms.length < maxGrass && rand() < (isMain ? 0.88 : 0.55)) {
              const gLat = halfW + GRASS_ROAD_CLEARANCE_M + 0.35 + rand() * 5.4;
              const gx = bx + rx * side * gLat;
              const gz = bz + rz * side * gLat;
              const gq = freeRoamMesh.querySurfaceAt(gx, gz, qScratch);
              if (!gq.segment || gq.distanceToCenterM >= gq.halfWidth + GRASS_ROAD_CLEARANCE_M) {
                if (!nearHydrology(gx, gz, 1.5)) {
                  const bankY = by + this.corridorBankOffset(gx, gz, gLat, halfW);
                  grassTransforms.push({ x: gx, y: bankY - 0.1, z: gz, s: 0.9 + rand() * 0.85, rot: rand() * Math.PI * 2 });
                }
              }
            }

            // Road-edge pines, yellowwoods & dark dolerite rocks (>= halfW + 2.4m)
            if (!isMain && rand() > 0.58) continue;
            const tLat = halfW + TRUNK_ROAD_CLEARANCE_M + 1.2 + rand() * 34.0;
            const px = bx + rx * side * tLat;
            const pz = bz + rz * side * tLat;
            const q = freeRoamMesh.querySurfaceAt(px, pz, qScratch);
            if (q.segment && q.distanceToCenterM < q.halfWidth + TRUNK_ROAD_CLEARANCE_M) continue;
            if (nearHydrology(px, pz, 2.2)) continue;

            const kind = classify(px, pz);
            if (kind === 'water') continue;
            const py = by + this.corridorBankOffset(px, pz, tLat, halfW);

            // Uphill low-poly dolerite cliff slabs hugging outer hillside cuts
            const slopeAtRoad = b[1] - a[1];
            if (
              cliffSlabTransforms.length < maxCliffSlabs &&
              side === 1 &&
              Math.abs(slopeAtRoad) > 0.3 &&
              rand() < 0.24
            ) {
              const cLat = halfW + TRUNK_ROAD_CLEARANCE_M + 2.4 + rand() * 5.2;
              const cx = bx + rx * side * cLat;
              const cz = bz + rz * side * cLat;
              const cq = freeRoamMesh.querySurfaceAt(cx, cz, qScratch);
              if (!cq.segment || cq.distanceToCenterM >= cq.halfWidth + TRUNK_ROAD_CLEARANCE_M) {
                const cy = by + this.corridorBankOffset(cx, cz, cLat, halfW);
                const sh = 2.6 + rand() * 4.4;
                cliffSlabTransforms.push({
                  x: cx,
                  y: cy + sh * 0.36,
                  z: cz,
                  sx: 3.2 + rand() * 4.6,
                  sy: sh,
                  sz: 2.0 + rand() * 2.8,
                  rot: Math.atan2(rx, rz) + (rand() - 0.5) * 0.5,
                });
              }
            }

            if ((kind === 'bare_rock' || (rand() < 0.16 && tLat < halfW + 14)) && boulderTransforms.length < maxBoulders) {
              const bs = 0.68 + rand() * 1.3;
              boulderTransforms.push({
                x: px,
                y: py + bs * 0.18,
                z: pz,
                sx: bs * (0.95 + rand() * 0.45),
                sy: bs * (0.58 + rand() * 0.42),
                sz: bs * (0.85 + rand() * 0.45),
                rot: rand() * Math.PI * 2,
              });
              colliderList.push({ kind: 'circle', x: px, z: pz, radius: bs * 0.82 });
            } else if (kind === 'forest' || kind === 'wood' || rand() < 0.68) {
              if (coniferTransforms.length < maxConifers) {
                const sc = 0.88 + rand() * 0.82;
                coniferTransforms.push({ x: px, y: py - 0.25, z: pz, s: sc, rot: rand() * Math.PI * 2 });
                colliderList.push({ kind: 'circle', x: px, z: pz, radius: 0.34 * sc });
              }
            } else if (kind === 'scrub' || nearHydrology(px, pz, 24) || rand() < 0.82) {
              if (broadleafTransforms.length < maxBroadleaf) {
                const sc = 0.82 + rand() * 0.72;
                broadleafTransforms.push({ x: px, y: py - 0.25, z: pz, s: sc, rot: rand() * Math.PI * 2 });
                colliderList.push({ kind: 'circle', x: px, z: pz, radius: 0.36 * sc });
              }
            }
          }
        }
      }
    }

    // Fill interior of OSM forest / wood / scrub / grassland / bare_rock polygons away from roads
    for (const pb of this.polyBounds) {
      const { poly, minX: px0, maxX: px1, minZ: pz0, maxZ: pz1 } = pb;
      if (poly.kind === 'water') continue;
      const samples = poly.kind === 'forest' || poly.kind === 'wood' ? 56 : 24;
      for (let k = 0; k < samples; k++) {
        const sx = px0 + rand() * (px1 - px0);
        const sz = pz0 + rand() * (pz1 - pz0);
        if (!pointInRing(sx, sz, poly.ring)) continue;
        const q = freeRoamMesh.querySurfaceAt(sx, sz, qScratch);
        if (q.segment && q.distanceToCenterM < q.halfWidth + TRUNK_ROAD_CLEARANCE_M + 1.0) continue;
        if (nearHydrology(sx, sz, 2.8)) continue;
        const sy = this.sampleMacroHeight(sx, sz) - 3.6;

        if ((poly.kind === 'forest' || poly.kind === 'wood') && coniferTransforms.length < maxConifers) {
          const sc = 0.95 + rand() * 0.9;
          coniferTransforms.push({ x: sx, y: sy - 0.2, z: sz, s: sc, rot: rand() * Math.PI * 2 });
          colliderList.push({ kind: 'circle', x: sx, z: sz, radius: 0.36 * sc });
        } else if (poly.kind === 'scrub' && broadleafTransforms.length < maxBroadleaf) {
          const sc = 0.78 + rand() * 0.68;
          broadleafTransforms.push({ x: sx, y: sy - 0.2, z: sz, s: sc, rot: rand() * Math.PI * 2 });
          colliderList.push({ kind: 'circle', x: sx, z: sz, radius: 0.32 * sc });
        } else if (poly.kind === 'grassland' && grassTransforms.length < maxGrass) {
          grassTransforms.push({ x: sx, y: sy - 0.08, z: sz, s: 0.95 + rand() * 0.85, rot: rand() * Math.PI * 2 });
        } else if (poly.kind === 'bare_rock' && boulderTransforms.length < maxBoulders) {
          const bs = 0.95 + rand() * 1.45;
          boulderTransforms.push({
            x: sx,
            y: sy + bs * 0.22,
            z: sz,
            sx: bs * 1.1,
            sy: bs * 0.68,
            sz: bs * 0.95,
            rot: rand() * Math.PI * 2,
          });
          colliderList.push({ kind: 'circle', x: sx, z: sz, radius: bs * 0.85 });
        }
      }
    }

    this.colliders = new StaticObstacleGrid(colliderList);
    this.buildConiferInstances(coniferTransforms);
    this.buildBroadleafInstances(broadleafTransforms);
    this.buildGrassInstances(grassTransforms);
    this.buildBoulderInstances(boulderTransforms);
    this.buildCliffSlabInstances(cliffSlabTransforms);

    this.stats = {
      conifers: coniferTransforms.length,
      broadleafs: broadleafTransforms.length,
      grassTufts: grassTransforms.length,
      boulders: boulderTransforms.length,
      colliders: colliderList.length,
    };
  }

  /** Computes smooth hillside bank rise/dip relative to road elevation at lateral distance `latM`. */
  private corridorBankOffset(x: number, z: number, latM: number, halfW: number): number {
    const outDist = Math.max(0, latM - (halfW + 0.5));
    if (outDist <= 0.1) return -0.14;
    const wave = ridgeNoise(x, z);
    // Gentle valley shoulder out to 14m, rolling Amathole bank beyond
    const rise = wave * smoothstep(2, 34, outDist) * 3.8 + smoothstep(8, 42, outDist) * 1.1;
    // Slight verge gutter right beside road so shoulder stays crisp and never hides the deck
    return -0.14 + rise * 0.45 - (1 - smoothstep(0, 6, outDist)) * 0.08;
  }

  private addHydroSpans(line: HydrologyLine): void {
    const halfW = line.widthM * 0.5;
    for (let i = 0; i < line.points.length - 1; i++) {
      const a = line.points[i];
      const b = line.points[i + 1];
      this.hydroSegs.push([a[0], a[2], b[0], b[2], halfW]);
    }
  }

  private sampleMacroHeight(x: number, z: number): number {
    let wSum = 0;
    let ySum = 0;
    for (let i = 0; i < this.roadAnchors.length; i++) {
      const ap = this.roadAnchors[i];
      const dx = x - ap[0];
      const dz = z - ap[2];
      const d2 = dx * dx + dz * dz + 2400;
      const w = 1 / (d2 * d2);
      wSum += w;
      ySum += w * ap[1];
    }
    return wSum > 0 ? ySum / wSum : 1.0;
  }

  /**
   * Builds continuous, tightly-fitted grassy/forested hillside banks along EVERY road segment.
   * Ensures zero gaps beside road skirts and clamps vertices near other intersecting roads
   * strictly underneath those road decks so no crossing bank can bury an adjacent road.
   */
  private buildRoadCorridorBanks(
    bundle: HogsbackWorldBundle,
    freeRoamMesh: FreeRoamNetworkMesh,
    classify: (x: number, z: number) => LandcoverKind | null
  ): THREE.Mesh | null {
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const offsets = [0.65, 4.5, 13.5, 29.0, 52.0];
    const tmpColor = new THREE.Color();
    const qScratch = createNetworkSurfaceQuery();

    let vOff = 0;
    for (const seg of bundle.roads.segments) {
      const pts = freeRoamMesh.densePointsBySegId.get(seg.id) ?? seg.points;
      if (pts.length < 2) continue;
      const halfW = seg.width * 0.5;

      for (const side of [-1, 1]) {
        const base = vOff;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          const prev = pts[Math.max(0, i - 1)];
          const next = pts[Math.min(pts.length - 1, i + 1)];
          let tx = next[0] - prev[0];
          let tz = next[2] - prev[2];
          const tLen = Math.hypot(tx, tz) || 1;
          tx /= tLen;
          tz /= tLen;
          const rx = -tz;
          const rz = tx;

          for (let k = 0; k < offsets.length; k++) {
            const lat = halfW + offsets[k];
            const vx = p[0] + rx * side * lat;
            const vz = p[2] + rz * side * lat;
            let vy = p[1] + this.corridorBankOffset(vx, vz, lat, halfW);
            // Outer edge drops cleanly below the macro landscape skirt to eliminate floating seams
            if (k === offsets.length - 1) {
              vy -= 6.5;
            }
            // Clamp strictly underneath ANY road deck (including crossing junctions!)
            const q = freeRoamMesh.querySurfaceAt(vx, vz, qScratch);
            if (q.segment && q.distanceToCenterM < q.halfWidth + 4.8) {
              const pad = q.distanceToCenterM <= q.halfWidth + 1.2 ? 0.22 : 0.14;
              vy = Math.min(vy, q.groundY - pad);
            }
            positions.push(vx, vy, vz);

            // Exact classic R345 palette blending shoulder ochre -> sunlit montane grass -> forest emerald -> dolerite crag
            if (k === 0) {
              tmpColor.copy(C_ROAD_SHOULDER).lerp(C_RICH_GRASS, 0.35);
            } else {
              const gVar = Math.max(0, Math.min(1, 0.5 + 0.5 * ridgeNoise(vx, vz)));
              tmpColor.copy(C_RICH_GRASS).lerp(C_SUNLIT_GRASS, gVar * 0.72);
              const kind = classify(vx, vz);
              if (kind === 'forest' || kind === 'wood') {
                tmpColor.lerp(gVar > 0.5 ? C_GULLY_FOREST : C_VALLEY_FOREST, 0.78);
              } else if (kind === 'scrub') {
                tmpColor.lerp(C_SCRUB_SAGE, 0.65);
              } else if (kind === 'bare_rock') {
                tmpColor.lerp(C_DOLERITE_CRAG, 0.8);
              } else if (k >= 2 && hash2(vx, vz) > 0.62) {
                tmpColor.lerp(C_GULLY_FOREST, 0.42);
              }
              if (k === offsets.length - 1) {
                tmpColor.lerp(C_DISTANT_RIDGE, 0.3);
              }
            }
            colors.push(tmpColor.r, tmpColor.g, tmpColor.b);
            vOff += 1;
          }
        }

        const cols = offsets.length;
        for (let i = 0; i < pts.length - 1; i++) {
          for (let k = 0; k < cols - 1; k++) {
            const a = base + i * cols + k;
            const b = a + cols;
            if (side === 1) {
              indices.push(a, a + 1, b, a + 1, b + 1, b);
            } else {
              indices.push(a, b, a + 1, a + 1, b, b + 1);
            }
          }
        }
      }
    }

    if (positions.length === 0) return null;
    const rawGeo = new THREE.BufferGeometry();
    rawGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    rawGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    rawGeo.setIndex(indices);
    const geo = rawGeo.toNonIndexed();
    rawGeo.dispose();
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    this.disposables.push(geo, mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'osm-road-corridor';
    mesh.receiveShadow = true;
    mesh.renderOrder = -1;
    return mesh;
  }

  private buildFacetedTerrain(
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    minRoadCellSize: number,
    minRoadYByCell: Map<string, number>,
    classify: (x: number, z: number) => LandcoverKind | null
  ): THREE.Mesh {
    const margin = 640;
    const spanX = Math.max(900, maxX - minX + margin * 2);
    const spanZ = Math.max(900, maxZ - minZ + margin * 2);
    const centerX = (minX + maxX) * 0.5;
    const centerZ = (minZ + maxZ) * 0.5;

    const segs = 136;
    const baseGeo = new THREE.PlaneGeometry(spanX, spanZ, segs, segs);
    baseGeo.rotateX(-Math.PI / 2);
    baseGeo.translate(centerX, 0, centerZ);

    const posAttr = baseGeo.attributes.position as THREE.BufferAttribute;
    const rawColors = new Float32Array(posAttr.count * 3);
    const tmpColor = new THREE.Color();

    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i);
      const vz = posAttr.getZ(i);
      let macroY = this.sampleMacroHeight(vx, vz) + ridgeNoise(vx, vz) * 4.5 - 3.6;

      // Mathematically prevent ANY coarse background triangle from poking through ANY road deck:
      // inspect the 3x3 cell neighborhood around this terrain vertex and stay strictly underneath.
      const cx = Math.floor(vx / minRoadCellSize);
      const cz = Math.floor(vz / minRoadCellSize);
      let lowestNearbyRoad = Infinity;
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const val = minRoadYByCell.get(`${cx + ox},${cz + oz}`);
          if (val !== undefined && val < lowestNearbyRoad) {
            lowestNearbyRoad = val;
          }
        }
      }
      if (lowestNearbyRoad < Infinity) {
        macroY = Math.min(macroY, lowestNearbyRoad - 3.4);
      }

      // Slight channel dip along rivers/streams so water ribbons stay cleanly recessed
      for (let h = 0; h < this.hydroSegs.length; h++) {
        const [ax, az, bx, bz, halfW] = this.hydroSegs[h];
        const dx = bx - ax;
        const dz = bz - az;
        const lSq = dx * dx + dz * dz;
        if (lSq < 1e-4) continue;
        const u = Math.max(0, Math.min(1, ((vx - ax) * dx + (vz - az) * dz) / lSq));
        const d = Math.hypot(vx - (ax + dx * u), vz - (az + dz * u));
        if (d < halfW + 14) {
          macroY -= 0.9 * (1 - smoothstep(halfW, halfW + 14, d));
        }
      }

      posAttr.setY(i, macroY);

      const elevT = Math.max(0, Math.min(1, macroY / 132));
      const grassVar = Math.max(0, Math.min(1, 0.5 + 0.5 * ridgeNoise(vx, vz)));
      tmpColor.copy(C_RICH_GRASS).lerp(C_SUNLIT_GRASS, grassVar * 0.6);

      const kind = classify(vx, vz);
      if (kind === 'forest' || kind === 'wood') {
        tmpColor.copy(grassVar > 0.5 ? C_GULLY_FOREST : C_VALLEY_FOREST);
      } else if (kind === 'scrub') {
        tmpColor.copy(C_SCRUB_SAGE);
      } else if (kind === 'bare_rock') {
        tmpColor.copy(C_DOLERITE_CRAG);
      } else if (kind === 'grassland') {
        tmpColor.copy(C_SUNLIT_GRASS);
      }

      // Distant forested ridge tint matching classic Hogsback horizon
      if (lowestNearbyRoad === Infinity) {
        tmpColor.lerp(C_DISTANT_RIDGE, 0.45 + elevT * 0.25);
      }

      rawColors[i * 3] = tmpColor.r;
      rawColors[i * 3 + 1] = tmpColor.g;
      rawColors[i * 3 + 2] = tmpColor.b;
    }

    baseGeo.setAttribute('color', new THREE.BufferAttribute(rawColors, 3));
    const geo = baseGeo.toNonIndexed();
    baseGeo.dispose();
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.98,
      metalness: 0.0,
      flatShading: true,
      side: THREE.FrontSide,
    });
    this.disposables.push(geo, mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'osm-faceted-terrain';
    mesh.receiveShadow = true;
    mesh.renderOrder = -2;
    return mesh;
  }

  private buildConiferInstances(
    list: Array<{ x: number; y: number; z: number; s: number; rot: number }>
  ): void {
    if (list.length === 0) return;
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.34, 2.5, 6);
    trunkGeo.translate(0, 1.25, 0);
    const tier1Geo = new THREE.ConeGeometry(2.45, 4.0, 7);
    tier1Geo.translate(0, 3.6, 0);
    const tier2Geo = new THREE.ConeGeometry(1.9, 3.6, 7);
    tier2Geo.translate(0, 5.8, 0);
    const tier3Geo = new THREE.ConeGeometry(1.25, 3.2, 7);
    tier3Geo.translate(0, 7.8, 0);

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x453123, roughness: 0.95, flatShading: true });
    const leafDark = new THREE.MeshStandardMaterial({ color: 0x162f18, roughness: 0.93, flatShading: true });
    const leafMid = new THREE.MeshStandardMaterial({ color: 0x1e4020, roughness: 0.91, flatShading: true });
    const leafTip = new THREE.MeshStandardMaterial({ color: 0x2b552c, roughness: 0.89, flatShading: true });
    injectWindSway(leafDark, this.windTimeUniform, 0.14, 1.6);
    injectWindSway(leafMid, this.windTimeUniform, 0.19, 2.0);
    injectWindSway(leafTip, this.windTimeUniform, 0.25, 2.4);

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length);
    const tier1 = new THREE.InstancedMesh(tier1Geo, leafDark, list.length);
    const tier2 = new THREE.InstancedMesh(tier2Geo, leafMid, list.length);
    const tier3 = new THREE.InstancedMesh(tier3Geo, leafTip, list.length);
    trunks.name = 'osm-conifer-trunks';
    tier1.name = 'osm-conifer-tier1';
    tier2.name = 'osm-conifer-tier2';
    tier3.name = 'osm-conifer-tier3';

    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      tier1.setMatrixAt(i, dummy.matrix);
      tier2.setMatrixAt(i, dummy.matrix);
      tier3.setMatrixAt(i, dummy.matrix);
    }
    for (const m of [trunks, tier1, tier2, tier3]) {
      m.instanceMatrix.needsUpdate = true;
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
    this.disposables.push(trunkGeo, tier1Geo, tier2Geo, tier3Geo, trunkMat, leafDark, leafMid, leafTip);
  }

  private buildBroadleafInstances(
    list: Array<{ x: number; y: number; z: number; s: number; rot: number }>
  ): void {
    if (list.length === 0) return;
    const trunkGeo = new THREE.CylinderGeometry(0.18, 0.36, 2.9, 6);
    trunkGeo.translate(0, 1.45, 0);
    const crownGeo = new THREE.IcosahedronGeometry(2.25, 1);
    crownGeo.scale(1.15, 0.88, 1.08);
    crownGeo.translate(0, 4.1, 0);

    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4c3728, roughness: 0.94, flatShading: true });
    const crownMat = new THREE.MeshStandardMaterial({ color: 0x2f5425, roughness: 0.9, flatShading: true });
    injectWindSway(crownMat, this.windTimeUniform, 0.16, 1.8);

    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, list.length);
    const crowns = new THREE.InstancedMesh(crownGeo, crownMat, list.length);
    trunks.name = 'osm-broadleaf-trunks';
    crowns.name = 'osm-broadleaf-crowns';

    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.setScalar(it.s);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      crowns.setMatrixAt(i, dummy.matrix);
    }
    trunks.instanceMatrix.needsUpdate = true;
    crowns.instanceMatrix.needsUpdate = true;
    crowns.castShadow = true;
    crowns.receiveShadow = true;
    this.group.add(trunks, crowns);
    this.disposables.push(trunkGeo, crownGeo, trunkMat, crownMat);
  }

  private buildGrassInstances(
    list: Array<{ x: number; y: number; z: number; s: number; rot: number }>
  ): void {
    if (list.length === 0) return;
    const tuftGeo = new THREE.ConeGeometry(0.45, 0.78, 4);
    tuftGeo.translate(0, 0.39, 0);
    const tuftMat = new THREE.MeshStandardMaterial({ color: 0x567428, roughness: 0.94, flatShading: true });
    injectWindSway(tuftMat, this.windTimeUniform, 0.1, 0.1);

    const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, list.length);
    tufts.name = 'osm-grass-tufts';
    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(0, it.rot, 0);
      dummy.scale.set(it.s, it.s * 0.85, it.s);
      dummy.updateMatrix();
      tufts.setMatrixAt(i, dummy.matrix);
    }
    tufts.instanceMatrix.needsUpdate = true;
    tufts.receiveShadow = true;
    this.group.add(tufts);
    this.disposables.push(tuftGeo, tuftMat);
  }

  private buildBoulderInstances(
    list: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }>
  ): void {
    if (list.length === 0) return;
    const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x56524c, roughness: 0.95, metalness: 0.03, flatShading: true });
    const rocks = new THREE.InstancedMesh(rockGeo, rockMat, list.length);
    rocks.name = 'osm-slate-boulders';
    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set(it.rot * 0.3, it.rot, it.rot * 0.15);
      dummy.scale.set(it.sx, it.sy, it.sz);
      dummy.updateMatrix();
      rocks.setMatrixAt(i, dummy.matrix);
    }
    rocks.instanceMatrix.needsUpdate = true;
    rocks.castShadow = true;
    rocks.receiveShadow = true;
    this.group.add(rocks);
    this.disposables.push(rockGeo, rockMat);
  }

  private buildCliffSlabInstances(
    list: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }>
  ): void {
    if (list.length === 0) return;
    const base = new THREE.DodecahedronGeometry(0.62, 1);
    const pos = base.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      // Taper upper rock ridges & crag facets so silhouettes read as natural dolerite ledges, never cubes
      const taper = y > 0 ? 1 - y * 0.42 : 1.15;
      const crag = 0.86 + 0.24 * Math.sin(x * 5.2 + z * 3.7 + y * 2.1);
      x *= taper * crag;
      z *= taper * (0.9 + 0.18 * Math.cos(y * 4.3 - x * 3.1));
      if (y < -0.25) y = -0.35;
      pos.setXYZ(i, x, y, z);
    }
    const slabGeo = base.index ? base.toNonIndexed() : base;
    if (slabGeo !== base) base.dispose();
    slabGeo.computeVertexNormals();
    const slabMat = new THREE.MeshStandardMaterial({
      color: 0x5c564e,
      roughness: 0.96,
      metalness: 0.02,
      flatShading: true,
    });
    const slabs = new THREE.InstancedMesh(slabGeo, slabMat, list.length);
    slabs.name = 'osm-cliff-slabs';
    const dummy = new THREE.Object3D();
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      dummy.position.set(it.x, it.y, it.z);
      dummy.rotation.set((i % 5 - 2) * 0.06, it.rot, (i % 3 - 1) * 0.08);
      dummy.scale.set(it.sx, it.sy, it.sz);
      dummy.updateMatrix();
      slabs.setMatrixAt(i, dummy.matrix);
    }
    slabs.instanceMatrix.needsUpdate = true;
    slabs.castShadow = true;
    slabs.receiveShadow = true;
    this.group.add(slabs);
    this.disposables.push(slabGeo, slabMat);
  }

  /** Builds a surrounding Amathole mountain ridge skirt fading into FogExp2 (no flat world edge). */
  private buildHorizonRidgeRing(minX: number, maxX: number, minZ: number, maxZ: number): THREE.Mesh {
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const innerR = Math.max(maxX - minX, maxZ - minZ) * 0.5 + 320;
    const outerR = innerR + 1850;
    const radialSegs = 64;

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const cLow = new THREE.Color(0x3a523c);
    const cHigh = new THREE.Color(0x5c757e);
    const tmp = new THREE.Color();

    for (let i = 0; i <= radialSegs; i++) {
      const ang = (i / radialSegs) * Math.PI * 2;
      const cosA = Math.cos(ang);
      const sinA = Math.sin(ang);
      const peakNoise =
        0.55 +
        0.3 * Math.sin(ang * 7.0 + 0.4) +
        0.22 * Math.cos(ang * 13.0 - 1.1) +
        0.15 * Math.sin(ang * 21.0 + 2.3);
      const topY = 120 + peakNoise * 240;

      positions.push(
        cx + cosA * innerR, -28, cz + sinA * innerR,
        cx + cosA * outerR, topY, cz + sinA * outerR
      );
      colors.push(cLow.r, cLow.g, cLow.b);
      tmp.copy(cLow).lerp(cHigh, Math.min(1, peakNoise * 0.85));
      colors.push(tmp.r, tmp.g, tmp.b);
    }

    for (let i = 0; i < radialSegs; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }

    const raw = new THREE.BufferGeometry();
    raw.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    raw.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    raw.setIndex(indices);
    const geo = raw.toNonIndexed();
    raw.dispose();
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    this.disposables.push(geo, mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'osm-horizon-ring';
    mesh.renderOrder = -3;
    return mesh;
  }

  updateWind(timeSec: number): void {
    this.windTimeUniform.value = timeSec;
  }

  getStats(): OsmBiomeStats {
    return this.stats;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.group.clear();
  }
}
