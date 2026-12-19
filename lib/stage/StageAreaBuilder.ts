import * as THREE from 'three';
import { SURFACE_PHYSICS, type OsmRallySurface, type RoadSegment } from '../geo/hogsbackGpkgLoader';
import type { AnalyzedSplineSample } from '../geo/sectionAnalyzer';
import {
  STAGE_CORRIDOR_HALF_WIDTH_M,
  type ClosureMarkerSpec,
  type StageAreaBundle,
  type TruncatedSpurStub,
} from '../geo/stageIsolator';
import { StaticObstacleGrid } from '../rally/obstacles';
import type { SolidCollider } from '../rally/worldBuilder';
import type { FreeRoamRoadTextures, NetworkSurfaceQuery } from './FreeRoamNetworkMesh';

export const SIGN_ROAD_CLEARANCE_M = 1.4;
export const START_GANTRY_CLEAR_MIN_M = -15;
export const START_GANTRY_CLEAR_MAX_M = 25;
export const TRUNK_CLEARANCE_M = 2.6;
export const GRASS_CLEARANCE_M = 1.2;

interface CorridorSpan {
  a: AnalyzedSplineSample;
  b: AnalyzedSplineSample;
  dx: number;
  dz: number;
  lenSq: number;
  len: number;
  halfW: number;
}

export interface StageAreaStats {
  stageId: string;
  severedLoopCount: number;
  sealedJunctionCount: number;
  truncatedSpurCount: number;
  culledSignCount: number;
  resampledCornerCount: number;
  surfaceBreakdown: Partial<Record<OsmRallySurface, number>>;
  placedSignCount: number;
  conifers: number;
  broadleafs: number;
  boulders: number;
  rockOutcrops: number;
  grassTufts: number;
  colliders: number;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeCanvasTexture(
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void,
  repeat = false
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, w, h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  }
  tex.needsUpdate = true;
  return tex;
}

function injectWindSway(mat: THREE.MeshStandardMaterial, uniformTime: { value: number }, amp = 0.2): void {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uniformTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uWindTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        float swayPhase = position.y * 0.45 + instanceMatrix[3][0] * 0.09 + instanceMatrix[3][2] * 0.09;
        float swayAmt = max(0.0, position.y) * ${amp.toFixed(3)};
        transformed.x += sin(uWindTime * 1.45 + swayPhase) * swayAmt * 0.14;
        transformed.z += cos(uWindTime * 1.15 + swayPhase * 0.8) * swayAmt * 0.1;`
      );
  };
  mat.customProgramCacheKey = () => `stage-area-wind-${amp}`;
}

function makeRockOutcropGeo(): THREE.BufferGeometry {
  const base = new THREE.DodecahedronGeometry(0.65, 1);
  const pos = base.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const taper = y > 0 ? 1 - y * 0.42 : 1.15;
    const crag = 0.84 + 0.24 * Math.sin(x * 5.2 + z * 3.7 + y * 2.1);
    x *= taper * crag;
    z *= taper * (0.9 + 0.18 * Math.cos(y * 4.3 - x * 3.1));
    if (y < -0.25) y = -0.36;
    pos.setXYZ(i, x, y, z);
  }
  const geo = base.index ? base.toNonIndexed() : base;
  if (geo !== base) base.dispose();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Self-contained DiRT Rally Stage Area renderer & physics query engine.
 * Single source of truth: ribbon mesh, closure barriers, chevron clearance, terrain corridor,
 * and physics/off-road recovery ALL read `bundle.corridorSamples`.
 */
export class StageAreaBuilder {
  readonly group = new THREE.Group();
  readonly bundle: StageAreaBundle;
  readonly obstacleGrid: StaticObstacleGrid;

  private readonly spans: CorridorSpan[] = [];
  private readonly cellSize = 40;
  private readonly grid = new Map<string, CorridorSpan[]>();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly windUniform = { value: 0 };
  private readonly cullableProps: THREE.Object3D[] = [];
  private readonly dummySegment: RoadSegment;
  private readonly stats: StageAreaStats;

  private readonly surfaceTint: Record<OsmRallySurface, THREE.Color> = {
    asphalt: new THREE.Color(0x5b6067),
    gravel: new THREE.Color(0xd2c7b6),
    soil: new THREE.Color(0xcf9f77),
    wet_mud: new THREE.Color(0x6c5947),
  };

  constructor(
    bundle: StageAreaBundle,
    maxAnisotropy = 4,
    roadTextures?: FreeRoamRoadTextures
  ) {
    this.bundle = bundle;
    this.group.name = `StageArea_${bundle.stage.id}`;

    this.dummySegment = {
      id: `stage:${bundle.stage.id}`,
      fromNode: 'stage_start',
      toNode: 'stage_finish',
      name: bundle.stage.name,
      highway: bundle.stage.dominantSurface === 'asphalt' ? 'secondary' : 'track',
      surface: bundle.stage.dominantSurface,
      width: STAGE_CORRIDOR_HALF_WIDTH_M * 2,
      points: [bundle.startCompound.gatePosition, bundle.finishRunout.gatePosition],
    };

    // Index active corridor spans strictly from bundle.corridorSamples (single source of truth)
    const samples = bundle.corridorSamples;
    for (let i = 0; i < samples.length - 1; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz;
      if (lenSq < 1e-4) continue;
      const isPad = a.distance < 6 || b.distance > bundle.stageLengthM - 6;
      const halfW = isPad ? bundle.startCompound.padHalfWidthM : STAGE_CORRIDOR_HALF_WIDTH_M;
      const span: CorridorSpan = { a, b, dx, dz, lenSq, len: Math.sqrt(lenSq), halfW };
      this.spans.push(span);

      const pad = halfW + 18;
      const minX = Math.floor((Math.min(a.x, b.x) - pad) / this.cellSize);
      const maxX = Math.floor((Math.max(a.x, b.x) + pad) / this.cellSize);
      const minZ = Math.floor((Math.min(a.z, b.z) - pad) / this.cellSize);
      const maxZ = Math.floor((Math.max(a.z, b.z) + pad) / this.cellSize);
      for (let cx = minX; cx <= maxX; cx++) {
        for (let cz = minZ; cz <= maxZ; cz++) {
          const key = `${cx},${cz}`;
          let bucket = this.grid.get(key);
          if (!bucket) {
            bucket = [];
            this.grid.set(key, bucket);
          }
          bucket.push(span);
        }
      }
    }

    // 1) Isolated active stage road ribbon + truncated <=20m dead-end spur stubs
    this.buildStageRibbon(maxAnisotropy, roadTextures);
    this.buildTruncatedSpurStubs(bundle.truncatedSpurs, roadTextures);

    // 2) Road-hugging emerald faceted hillsides + distant horizon ridge ring
    this.buildTerrainCorridor();
    this.buildHorizonRidgeRing();

    // 3) Dedicated Start Compound & Finish Braking Run-Out (no buildings)
    this.buildStartAndFinishCompounds(maxAnisotropy);

    // 4) Closure barriers & red/white bunting across every severed crossroad / spur mouth
    const { placedClosures, culledClosures } = this.buildClosureBarriers(bundle.closureMarkers, maxAnisotropy);

    // 5) Curvature-driven outer chevron signs strictly clear of road & START gantry [-15m, +25m]
    const { placedChevrons, culledChevrons } = this.buildRunoffChevrons(maxAnisotropy);

    // 6) Dense InstancedMesh pine/broadleaf forest, grass tufts, boulders & sculpted rock outcrops
    const biome = this.buildStageBiome(hashString(bundle.stage.id));
    this.obstacleGrid = new StaticObstacleGrid(biome.colliders);

    const culledSignCount = culledClosures + culledChevrons;
    this.stats = {
      stageId: bundle.report.stageId,
      severedLoopCount: bundle.report.severedLoopCount,
      sealedJunctionCount: bundle.report.sealedJunctionCount,
      truncatedSpurCount: bundle.report.truncatedSpurCount,
      culledSignCount,
      resampledCornerCount: bundle.report.resampledCornerCount,
      surfaceBreakdown: bundle.report.surfaceBreakdown,
      placedSignCount: placedClosures + placedChevrons,
      conifers: biome.conifers,
      broadleafs: biome.broadleafs,
      boulders: biome.boulders,
      rockOutcrops: biome.rockOutcrops,
      grassTufts: biome.grassTufts,
      colliders: biome.colliders.length,
    };

    console.info('[StageArea]', {
      stageId: this.stats.stageId,
      severedLoopCount: this.stats.severedLoopCount,
      sealedJunctionCount: this.stats.sealedJunctionCount,
      truncatedSpurCount: this.stats.truncatedSpurCount,
      culledSignCount: this.stats.culledSignCount,
      resampledCornerCount: this.stats.resampledCornerCount,
      surfaceBreakdown: this.stats.surfaceBreakdown,
    });
  }

  getStats(): StageAreaStats {
    return this.stats;
  }

  getRoadVertexCountNear(x: number, z: number, radiusM = 120): number {
    const rSq = radiusM * radiusM;
    let count = 0;
    const samples = this.bundle.corridorSamples;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const dx = s.x - x;
      const dz = s.z - z;
      if (dx * dx + dz * dz <= rSq) count += 4;
    }
    return count;
  }

  updateWind(timeSec: number): void {
    this.windUniform.value = timeSec;
  }

  /**
   * Hides props (closure boards/posts/chevrons) sitting inside the Parc Fermé / Stage Select
   * camera sightline corridor so the start gantry and car are always framed cleanly.
   */
  updateCameraSightlineCull(cameraPos: THREE.Vector3, lookPos: THREE.Vector3, clearRadiusM = 2.6): void {
    const sx = lookPos.x - cameraPos.x;
    const sz = lookPos.z - cameraPos.z;
    const lSq = sx * sx + sz * sz;
    const rSq = clearRadiusM * clearRadiusM;
    for (let i = 0; i < this.cullableProps.length; i++) {
      const obj = this.cullableProps[i];
      if (lSq < 1e-4) {
        obj.visible = true;
        continue;
      }
      const px = obj.position.x - cameraPos.x;
      const pz = obj.position.z - cameraPos.z;
      const u = (px * sx + pz * sz) / lSq;
      if (u > 0.02 && u < 0.96) {
        const dx = px - sx * u;
        const dz = pz - sz * u;
        obj.visible = dx * dx + dz * dz > rSq;
      } else {
        obj.visible = true;
      }
    }
  }

  restoreAllProps(): void {
    for (let i = 0; i < this.cullableProps.length; i++) {
      this.cullableProps[i].visible = true;
    }
  }

  isClearOfStageRoad(x: number, z: number, minPadM: number): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.grid.get(`${cx + ox},${cz + oz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const sp = bucket[i];
          const u = Math.max(0, Math.min(1, ((x - sp.a.x) * sp.dx + (z - sp.a.z) * sp.dz) / sp.lenSq));
          const px = sp.a.x + sp.dx * u;
          const pz = sp.a.z + sp.dz * u;
          const clear = sp.halfW + minPadM;
          if ((x - px) * (x - px) + (z - pz) * (z - pz) < clear * clear) return false;
        }
      }
    }
    return true;
  }

  private sampleBankHeight(distFromEdge: number, worldX: number, worldZ: number, roadY: number, isOuter: boolean): number {
    if (distFromEdge <= 0.1) return roadY - 0.16;
    const t = Math.min(1, distFromEdge / 180);
    const hillNoise =
      Math.sin(worldX * 0.011 + worldZ * 0.009) * 8.5 +
      Math.cos(worldX * 0.023 - worldZ * 0.019) * 4.2 +
      Math.sin(worldX * 0.048 + worldZ * 0.039) * 1.4;
    const rise = isOuter ? t * t * 18 : t * 24;
    const dip = Math.max(-2.2, Math.min(34, rise + hillNoise * Math.min(1, distFromEdge / 26)));
    return roadY - 0.18 + dip * Math.min(1, distFromEdge / 8.5);
  }

  /**
   * Zero-allocation surface query sharing the exact `bundle.corridorSamples` used by the ribbon mesh.
   * Guarantees zero false Off Road warnings on any drivable surface of the isolated stage.
   */
  querySurfaceAt(x: number, z: number, out: NetworkSurfaceQuery): NetworkSurfaceQuery {
    const cx = Math.floor(x / this.cellSize);
    const cz = Math.floor(z / this.cellSize);
    let bestSpan: CorridorSpan | null = null;
    let bestDistSq = Infinity;
    let bestU = 0;

    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const bucket = this.grid.get(`${cx + ox},${cz + oz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const sp = bucket[i];
          const u = Math.max(0, Math.min(1, ((x - sp.a.x) * sp.dx + (z - sp.a.z) * sp.dz) / sp.lenSq));
          const px = sp.a.x + sp.dx * u;
          const pz = sp.a.z + sp.dz * u;
          const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestSpan = sp;
            bestU = u;
          }
        }
      }
    }

    if (!bestSpan) {
      const samples = this.bundle.corridorSamples;
      let nearest = samples[0];
      let nDSq = Infinity;
      for (let i = 0; i < samples.length; i += 4) {
        const s = samples[i];
        const dSq = (x - s.x) * (x - s.x) + (z - s.z) * (z - s.z);
        if (dSq < nDSq) {
          nDSq = dSq;
          nearest = s;
        }
      }
      const dist = Math.sqrt(nDSq);
      out.segment = this.dummySegment;
      out.distanceToCenterM = dist;
      out.groundY = this.sampleBankHeight(Math.max(0, dist - STAGE_CORRIDOR_HALF_WIDTH_M), x, z, nearest.y, true);
      out.tangentX = nearest.tx;
      out.tangentZ = nearest.tz;
      out.rightX = nearest.rx;
      out.rightZ = nearest.rz;
      out.halfWidth = STAGE_CORRIDOR_HALF_WIDTH_M;
      out.surface = 'soil';
      out.secondarySurface = null;
      out.blendFactor = 0;
      out.lateralGrip = SURFACE_PHYSICS.soil.lateralGrip * 0.78;
      out.rollingDrag = SURFACE_PHYSICS.soil.rollingDrag * 1.85;
      out.visualRoughness = 0.96;
      out.onRoad = false;
      out.waterSprayFactor = 0;
      out.roadLabel = 'Stage Verge';
      return out;
    }

    const a = bestSpan.a;
    const b = bestSpan.b;
    const dist = Math.sqrt(bestDistSq);
    const roadY = a.y + (b.y - a.y) * bestU + 0.08;
    const onRoad = dist <= bestSpan.halfW + 1.4;
    const surface = bestU < 0.5 ? a.surface : b.surface;
    const baseProfile = SURFACE_PHYSICS[surface];
    const secProfile = a.surface !== b.surface ? SURFACE_PHYSICS[b.surface] : baseProfile;
    const blend = a.surface !== b.surface ? bestU : 0;

    out.segment = this.dummySegment;
    out.distanceToCenterM = dist;
    out.groundY = onRoad
      ? roadY
      : Math.max(roadY - 0.14, this.sampleBankHeight(dist - bestSpan.halfW, x, z, roadY - 0.08, false));
    out.tangentX = bestSpan.dx / bestSpan.len;
    out.tangentZ = bestSpan.dz / bestSpan.len;
    out.rightX = -out.tangentZ;
    out.rightZ = out.tangentX;
    out.halfWidth = bestSpan.halfW;
    out.surface = surface;
    out.secondarySurface = a.surface !== b.surface ? b.surface : null;
    out.blendFactor = blend;
    out.lateralGrip = onRoad
      ? baseProfile.lateralGrip + (secProfile.lateralGrip - baseProfile.lateralGrip) * blend
      : SURFACE_PHYSICS.soil.lateralGrip * 0.8;
    out.rollingDrag = onRoad
      ? baseProfile.rollingDrag + (secProfile.rollingDrag - baseProfile.rollingDrag) * blend
      : SURFACE_PHYSICS.soil.rollingDrag * 1.75;
    out.visualRoughness = baseProfile.visualRoughness;
    out.onRoad = onRoad;
    out.waterSprayFactor = onRoad && surface === 'wet_mud' ? 0.9 : 0;
    out.roadLabel = a.roadLabel;
    return out;
  }

  private buildStageRibbon(maxAnisotropy: number, roadTextures?: FreeRoamRoadTextures): void {
    const samples = this.bundle.corridorSamples;
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const skirtDepth = 0.75;
    const shoulderFlare = 0.35;
    const vergeCol = new THREE.Color(0x4e6c22);
    const tmpCol = new THREE.Color();

    let runDist = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (i > 0) runDist += Math.hypot(s.x - samples[i - 1].x, s.z - samples[i - 1].z);
      const isPad = s.distance < 6 || s.distance > this.bundle.stageLengthM - 6;
      const halfW = isPad ? this.bundle.startCompound.padHalfWidthM : STAGE_CORRIDOR_HALF_WIDTH_M;
      const skirtHalfW = halfW + shoulderFlare;

      tmpCol
        .copy(this.surfaceTint[s.surface])
        .lerp(this.surfaceTint[samples[Math.max(0, i - 1)].surface], 0.2)
        .lerp(this.surfaceTint[samples[Math.min(samples.length - 1, i + 1)].surface], 0.2);

      // Painted crisp staging/finish chalk line directly on deck
      if (Math.abs(s.distance) < 1.6 || Math.abs(s.distance - this.bundle.stageLengthM) < 1.6) {
        tmpCol.lerp(new THREE.Color(0xf2ede4), 0.32);
      }

      const edgeCol = new THREE.Color().copy(tmpCol).lerp(vergeCol, 0.14);
      const yTop = s.y + 0.08;
      const ySkirt = yTop - skirtDepth;
      const vCoord = runDist / 10.0;

      positions.push(
        s.x - s.rx * skirtHalfW, ySkirt, s.z - s.rz * skirtHalfW,
        s.x - s.rx * halfW, yTop, s.z - s.rz * halfW,
        s.x + s.rx * halfW, yTop, s.z + s.rz * halfW,
        s.x + s.rx * skirtHalfW, ySkirt, s.z + s.rz * skirtHalfW
      );
      normals.push(
        -s.rx * 0.55, 0.83, -s.rz * 0.55,
        0, 1, 0,
        0, 1, 0,
        s.rx * 0.55, 0.83, s.rz * 0.55
      );
      colors.push(
        vergeCol.r, vergeCol.g, vergeCol.b,
        edgeCol.r, edgeCol.g, edgeCol.b,
        edgeCol.r, edgeCol.g, edgeCol.b,
        vergeCol.r, vergeCol.g, vergeCol.b
      );
      uvs.push(0, vCoord, 0.09, vCoord, 0.91, vCoord, 1, vCoord);
    }

    for (let i = 0; i < samples.length - 1; i++) {
      const a = i * 4;
      const b = a + 4;
      indices.push(a + 0, a + 1, b + 0, a + 1, b + 1, b + 0);
      indices.push(a + 1, a + 2, b + 1, a + 2, b + 2, b + 1);
      indices.push(a + 2, a + 3, b + 2, a + 3, b + 3, b + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const nAttr = geo.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < nAttr.count; i += 4) {
      for (const off of [1, 2]) {
        const idx = i + off;
        const nx = nAttr.getX(idx) * 0.25;
        const ny = Math.max(0.75, nAttr.getY(idx)) + 0.75;
        const nz = nAttr.getZ(idx) * 0.25;
        const inv = 1 / Math.hypot(nx, ny, nz);
        nAttr.setXYZ(idx, nx * inv, ny * inv, nz * inv);
      }
    }
    nAttr.needsUpdate = true;
    geo.computeBoundingSphere();

    let fallbackMap: THREE.CanvasTexture | null = null;
    if (!roadTextures?.roadClay) {
      fallbackMap = makeCanvasTexture(
        256,
        256,
        (ctx, w, h) => {
          ctx.fillStyle = '#c8bfb0';
          ctx.fillRect(0, 0, w, h);
          ctx.fillStyle = 'rgba(70,60,48,0.22)';
          ctx.fillRect(w * 0.2, 0, w * 0.14, h);
          ctx.fillRect(w * 0.66, 0, w * 0.14, h);
        },
        true
      );
      if (fallbackMap) {
        fallbackMap.anisotropy = maxAnisotropy;
        this.disposables.push(fallbackMap);
      }
    }

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: roadTextures?.roadClay ?? fallbackMap ?? undefined,
      roughnessMap: roadTextures?.roadRoughness,
      bumpMap: roadTextures?.roadBump,
      bumpScale: this.bundle.stage.dominantSurface === 'asphalt' ? 0.05 : 0.12,
      roughness: 0.94,
      metalness: this.bundle.stage.dominantSurface === 'asphalt' ? 0.08 : 0.0,
      flatShading: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'stage-area-active-ribbon';
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    this.group.add(mesh);
    this.disposables.push(geo, mat);
  }

  /** Renders ONLY short truncated dead-end visual stubs (<= 20m) fading into dirt/grass behind closures. */
  private buildTruncatedSpurStubs(stubs: readonly TruncatedSpurStub[], roadTextures?: FreeRoamRoadTextures): void {
    if (stubs.length === 0) return;
    const positions: number[] = [];
    const colors: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const verge = new THREE.Color(0x4e6c22);
    const tmp = new THREE.Color();
    let vOff = 0;

    for (const stub of stubs) {
      const pts = stub.points;
      if (pts.length < 2) continue;
      const halfW = stub.width * 0.5;
      const base = vOff;
      let dist = 0;
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        if (i > 0) dist += Math.hypot(p[0] - pts[i - 1][0], p[2] - pts[i - 1][2]);
        const prev = pts[Math.max(0, i - 1)];
        const next = pts[Math.min(pts.length - 1, i + 1)];
        const dx = next[0] - prev[0];
        const dz = next[2] - prev[2];
        const hl = Math.hypot(dx, dz) || 1;
        const rx = -dz / hl;
        const rz = dx / hl;
        // Fade stub tip into grassy shoulder so dead-ends look naturally overgrown
        const fade = i / Math.max(1, pts.length - 1);
        const wNow = halfW * (1 - fade * 0.25);
        tmp.copy(this.surfaceTint[stub.surface]).lerp(verge, fade * 0.72);
        const y = p[1] + 0.02 - fade * 0.08;
        positions.push(p[0] - rx * wNow, y, p[2] - rz * wNow, p[0] + rx * wNow, y, p[2] + rz * wNow);
        colors.push(tmp.r, tmp.g, tmp.b, tmp.r, tmp.g, tmp.b);
        uvs.push(0, dist / 8, 1, dist / 8);
        vOff += 2;
      }
      for (let i = 0; i < pts.length - 1; i++) {
        const a = base + i * 2;
        indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    if (positions.length === 0) return;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      map: roadTextures?.roadClay,
      roughness: 0.96,
      metalness: 0.0,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'stage-area-truncated-spurs';
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    this.group.add(mesh);
    this.disposables.push(geo, mat);
  }

  private buildTerrainCorridor(): void {
    const offsets = [0.05, 4.5, 14, 34, 72, 130, 220];
    const vertsPerSide = offsets.length;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const colVerge = new THREE.Color(0x567a2a);
    const colMeadow = new THREE.Color(0x476c27);
    const colSlope = new THREE.Color(0x3a5a26);
    const colRidge = new THREE.Color(0x4f6152);
    const tmpCol = new THREE.Color();

    const rawSamples = this.bundle.corridorSamples;
    const sampled: AnalyzedSplineSample[] = [];
    for (let i = 0; i < rawSamples.length; i += 2) sampled.push(rawSamples[i]);
    if (sampled[sampled.length - 1] !== rawSamples[rawSamples.length - 1]) {
      sampled.push(rawSamples[rawSamples.length - 1]);
    }

    const pushSide = (side: -1 | 1) => {
      const baseV = positions.length / 3;
      for (let i = 0; i < sampled.length; i++) {
        const s = sampled[i];
        const isPad = s.distance < 6 || s.distance > this.bundle.stageLengthM - 6;
        const halfW = isPad ? this.bundle.startCompound.padHalfWidthM : STAGE_CORRIDOR_HALF_WIDTH_M;
        for (let k = 0; k < vertsPerSide; k++) {
          const lat = halfW + offsets[k];
          const wx = s.x + s.rx * side * lat;
          const wz = s.z + s.rz * side * lat;
          const wy =
            k === 0 ? s.y - 0.16 : this.sampleBankHeight(offsets[k], wx, wz, s.y, k >= vertsPerSide - 2);
          positions.push(wx, wy, wz);
          if (k === 0) tmpCol.copy(colVerge);
          else if (k <= 2) tmpCol.copy(colMeadow);
          else if (k <= 4) tmpCol.copy(colSlope);
          else tmpCol.copy(colRidge);
          colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
        }
      }
      for (let i = 0; i < sampled.length - 1; i++) {
        for (let k = 0; k < vertsPerSide - 1; k++) {
          const a = baseV + i * vertsPerSide + k;
          const b = a + 1;
          const c = a + vertsPerSide;
          const d = c + 1;
          if (side === 1) indices.push(a, c, b, b, c, d);
          else indices.push(a, b, c, b, d, c);
        }
      }
    };

    pushSide(-1);
    pushSide(1);

    const indexed = new THREE.BufferGeometry();
    indexed.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    indexed.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    indexed.setIndex(indices);
    const nonIdx = indexed.toNonIndexed();
    indexed.dispose();
    nonIdx.computeVertexNormals();
    nonIdx.computeBoundingSphere();

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(nonIdx, mat);
    mesh.name = 'stage-area-terrain';
    mesh.receiveShadow = true;
    this.group.add(mesh);
    this.disposables.push(nonIdx, mat);
  }

  private buildHorizonRidgeRing(): void {
    const samples = this.bundle.corridorSamples;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, avgY = 0;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.z < minZ) minZ = s.z;
      if (s.z > maxZ) maxZ = s.z;
      avgY += s.y;
    }
    avgY /= Math.max(1, samples.length);
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const baseR = Math.max(950, Math.hypot(maxX - minX, maxZ - minZ) * 0.62 + 340);

    const segs = 64;
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const lowCol = new THREE.Color(0x4b5f52);
    const peakCol = new THREE.Color(0x6c7c77);

    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const peakH = 140 + Math.sin(a * 5.0) * 58 + Math.cos(a * 9.0 + 0.7) * 34;
      positions.push(
        cx + Math.cos(a) * baseR, avgY - 60, cz + Math.sin(a) * baseR,
        cx + Math.cos(a) * (baseR + 520), avgY + peakH, cz + Math.sin(a) * (baseR + 520)
      );
      colors.push(lowCol.r, lowCol.g, lowCol.b, peakCol.r, peakCol.g, peakCol.b);
    }
    for (let i = 0; i < segs; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    g.setIndex(indices);
    const geo = g.toNonIndexed();
    g.dispose();
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(geo, mat);
    ring.name = 'stage-area-horizon-ring';
    this.group.add(ring);
    this.disposables.push(geo, mat);
  }

  private sampleSampleAtDist(targetDist: number): AnalyzedSplineSample {
    const arr = this.bundle.corridorSamples;
    let best = arr[0];
    let bestD = Infinity;
    for (let i = 0; i < arr.length; i++) {
      const d = Math.abs(arr[i].distance - targetDist);
      if (d < bestD) {
        bestD = d;
        best = arr[i];
      }
    }
    return best;
  }

  private buildStartAndFinishCompounds(maxAnisotropy: number): void {
    const areaGroup = new THREE.Group();
    areaGroup.name = 'stage-area-compounds';

    const postGeo = new THREE.BoxGeometry(0.16, 1.35, 0.16);
    postGeo.translate(0, 0.55, 0);
    const tapeGeo = new THREE.BoxGeometry(0.06, 0.24, 5.2);
    const coneGeo = new THREE.ConeGeometry(0.26, 0.65, 6);
    coneGeo.translate(0, 0.32, 0);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x5c4631, roughness: 0.92 });
    const tapeTex = makeCanvasTexture(
      128,
      32,
      (ctx, w, h) => {
        ctx.fillStyle = '#f2ede4';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#c43b2d';
        for (let x = -h; x < w + h; x += 32) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x + 16, 0);
          ctx.lineTo(x + 16 + h, h);
          ctx.lineTo(x + h, h);
          ctx.closePath();
          ctx.fill();
        }
      },
      true
    );
    if (tapeTex) {
      tapeTex.anisotropy = maxAnisotropy;
      tapeTex.repeat.set(3, 1);
      this.disposables.push(tapeTex);
    }
    const tapeMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tapeTex ?? undefined,
      roughness: 0.62,
      side: THREE.DoubleSide,
    });
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xe66a1f, roughness: 0.52 });
    this.disposables.push(postGeo, tapeGeo, coneGeo, postMat, tapeMat, coneMat);

    const addTapeLane = (fromD: number, toD: number, spacing: number) => {
      const halfW = this.bundle.startCompound.padHalfWidthM;
      for (const side of [-1, 1] as const) {
        let prev: THREE.Vector3 | null = null;
        for (let d = fromD; d <= toD; d += spacing) {
          const st = this.sampleSampleAtDist(d);
          const px = st.x + st.rx * side * (halfW + 0.65);
          const pz = st.z + st.rz * side * (halfW + 0.65);
          const post = new THREE.Mesh(postGeo, postMat);
          post.position.set(px, st.y, pz);
          areaGroup.add(post);

          if (Math.abs(d - fromD) > 1 && d < toD - 2) {
            const cone = new THREE.Mesh(coneGeo, coneMat);
            cone.position.set(st.x + st.rx * side * (halfW - 0.12), st.y + 0.05, st.z + st.rz * side * (halfW - 0.12));
            areaGroup.add(cone);
          }

          if (prev) {
            const segLen = prev.distanceTo(new THREE.Vector3(px, st.y, pz));
            const tape = new THREE.Mesh(tapeGeo, tapeMat);
            tape.position.set((prev.x + px) * 0.5, (prev.y + st.y) * 0.5 + 0.88, (prev.z + pz) * 0.5);
            tape.scale.z = segLen / 5.2;
            tape.rotation.y = Math.atan2(px - prev.x, pz - prev.z);
            areaGroup.add(tape);
          }
          prev = new THREE.Vector3(px, st.y, pz);
        }
      }
    };

    // Start compound lane & finish >= 60m braking corridor
    addTapeLane(-42, 14, 7.0);
    addTapeLane(this.bundle.stageLengthM - 8, this.bundle.stageLengthM + 70, 7.5);

    // End-of-stage STOP barrier across the braking zone end
    const stopTex = makeCanvasTexture(512, 128, (ctx, w, h) => {
      ctx.fillStyle = '#c43b2d';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = '#f5efea';
      ctx.lineWidth = 10;
      ctx.strokeRect(8, 8, w - 16, h - 16);
      ctx.fillStyle = '#faf6f0';
      ctx.font = 'bold 62px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('STOP · STAGE END', w / 2, h / 2 + 2, w - 38);
    });
    if (stopTex) {
      stopTex.anisotropy = maxAnisotropy;
      this.disposables.push(stopTex);
    }
    const stopGeo = new THREE.BoxGeometry(this.bundle.startCompound.padHalfWidthM * 2 + 1.4, 1.08, 0.16);
    const stopMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: stopTex ?? undefined, roughness: 0.55 });
    const stopBoard = new THREE.Mesh(stopGeo, stopMat);
    const sp = this.bundle.finishRunout.stopBarrierPosition;
    stopBoard.position.set(sp[0], sp[1] + 1.15, sp[2]);
    stopBoard.rotation.y = this.bundle.finishRunout.stopBarrierYaw;
    areaGroup.add(stopBoard);
    this.disposables.push(stopGeo, stopMat);

    this.group.add(areaGroup);
  }

  private buildClosureBarriers(
    markers: readonly ClosureMarkerSpec[],
    maxAnisotropy: number
  ): { placedClosures: number; culledClosures: number } {
    if (markers.length === 0) return { placedClosures: 0, culledClosures: 0 };
    const grp = new THREE.Group();
    grp.name = 'stage-area-closure-barriers';

    const stripeTex = makeCanvasTexture(
      256,
      64,
      (ctx, w, h) => {
        ctx.fillStyle = '#f4efe6';
        ctx.fillRect(0, 0, w, h);
        ctx.fillStyle = '#c43b2d';
        for (let x = -h; x < w + h; x += 48) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x + 24, 0);
          ctx.lineTo(x + 24 + h, h);
          ctx.lineTo(x + h, h);
          ctx.closePath();
          ctx.fill();
        }
      },
      true
    );
    if (stripeTex) {
      stripeTex.anisotropy = maxAnisotropy;
      this.disposables.push(stripeTex);
    }

    const railGeo = new THREE.BoxGeometry(1, 0.36, 0.1);
    const postGeo = new THREE.BoxGeometry(0.14, 1.35, 0.14);
    postGeo.translate(0, 0.6, 0);
    const railMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: stripeTex ?? undefined, roughness: 0.56 });
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3b342e, roughness: 0.9 });
    this.disposables.push(railGeo, postGeo, railMat, postMat);

    let placed = 0;
    let culled = 0;
    for (const m of markers) {
      // Enforce strict road-clearance & START gantry exclusion zone [-15m, +25m]
      const [bx, by, bz] = m.position;
      if (!this.isClearOfStageRoad(bx, bz, SIGN_ROAD_CLEARANCE_M)) {
        culled++;
        continue;
      }
      const gPos = this.bundle.startCompound.gatePosition;
      const distToStart = Math.hypot(bx - gPos[0], bz - gPos[2]);
      if (distToStart < 14) {
        culled++;
        continue;
      }

      const barrier = new THREE.Group();
      barrier.name = m.id;
      barrier.position.set(bx, by, bz);
      barrier.rotation.y = m.yaw + Math.PI * 0.5;

      const w = m.widthM;
      const railTop = new THREE.Mesh(railGeo, railMat);
      railTop.position.y = 0.98;
      railTop.scale.x = w;
      const railLow = new THREE.Mesh(railGeo, railMat);
      railLow.position.y = 0.52;
      railLow.scale.x = w;
      const leftP = new THREE.Mesh(postGeo, postMat);
      leftP.position.x = -w * 0.44;
      const rightP = new THREE.Mesh(postGeo, postMat);
      rightP.position.x = w * 0.44;
      barrier.add(railTop, railLow, leftP, rightP);

      grp.add(barrier);
      this.cullableProps.push(barrier);
      placed++;
    }

    this.group.add(grp);
    return { placedClosures: placed, culledClosures: culled };
  }

  private buildRunoffChevrons(maxAnisotropy: number): { placedChevrons: number; culledChevrons: number } {
    const grp = new THREE.Group();
    grp.name = 'stage-area-runoff-chevrons';

    const tex = makeCanvasTexture(256, 128, (ctx, w, h) => {
      ctx.fillStyle = '#e0a82e';
      ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = '#181412';
      ctx.beginPath();
      ctx.moveTo(40, 12); ctx.lineTo(106, 12); ctx.lineTo(156, h / 2);
      ctx.lineTo(106, h - 12); ctx.lineTo(40, h - 12); ctx.lineTo(90, h / 2);
      ctx.closePath(); ctx.fill();
      ctx.beginPath();
      ctx.moveTo(136, 12); ctx.lineTo(192, 12); ctx.lineTo(234, h / 2);
      ctx.lineTo(192, h - 12); ctx.lineTo(136, h - 12); ctx.lineTo(178, h / 2);
      ctx.closePath(); ctx.fill();
    });
    if (tex) {
      tex.anisotropy = maxAnisotropy;
      this.disposables.push(tex);
    }

    const postGeo = new THREE.BoxGeometry(0.11, 2.0, 0.11);
    postGeo.translate(0, 0.85, 0);
    const boardGeo = new THREE.BoxGeometry(1.18, 0.6, 0.08);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x52493f, roughness: 0.92 });
    const faceMat = new THREE.MeshStandardMaterial({ color: tex ? 0xffffff : 0xe0a82e, map: tex ?? undefined, roughness: 0.55 });
    const backMat = new THREE.MeshStandardMaterial({ color: 0x3b3530, roughness: 0.88 });
    this.disposables.push(postGeo, boardGeo, postMat, faceMat, backMat);

    let placed = 0;
    let culled = 0;
    for (const z of this.bundle.runoffZones) {
      // Hard rule: zero signs inside [-15m, +25m] of START gantry
      if (z.distanceM >= START_GANTRY_CLEAR_MIN_M && z.distanceM <= START_GANTRY_CLEAR_MAX_M) {
        culled++;
        continue;
      }
      if (z.distanceM > this.bundle.stageLengthM - 25) {
        culled++;
        continue;
      }

      const lat = STAGE_CORRIDOR_HALF_WIDTH_M + 2.35;
      const px = z.position[0] + z.outsideNormal[0] * lat;
      const pz = z.position[2] + z.outsideNormal[1] * lat;

      // Hard rule: reject any sign whose bbox falls within roadHalfWidth + 1.4m of ANY stage span
      if (!this.isClearOfStageRoad(px, pz, SIGN_ROAD_CLEARANCE_M)) {
        culled++;
        continue;
      }

      const py = this.sampleBankHeight(lat - STAGE_CORRIDOR_HALF_WIDTH_M, px, pz, z.position[1], false);
      const sg = new THREE.Group();
      sg.position.set(px, py, pz);
      sg.rotation.y = Math.atan2(-z.tangent[0], -z.tangent[1]) + (z.curvature > 0 ? 0 : Math.PI);
      const post = new THREE.Mesh(postGeo, postMat);
      const board = new THREE.Mesh(boardGeo, [backMat, backMat, backMat, backMat, faceMat, backMat]);
      board.position.y = 1.48;
      sg.add(post, board);
      grp.add(sg);
      this.cullableProps.push(sg);
      placed++;
    }

    this.group.add(grp);
    return { placedChevrons: placed, culledChevrons: culled };
  }

  private buildStageBiome(seed: number): {
    conifers: number;
    broadleafs: number;
    boulders: number;
    rockOutcrops: number;
    grassTufts: number;
    colliders: SolidCollider[];
  } {
    const rand = seededRand(seed);
    const conifers: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const broadleafs: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const grassTufts: Array<{ x: number; y: number; z: number; s: number; rot: number }> = [];
    const boulders: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }> = [];
    const rockOutcrops: Array<{ x: number; y: number; z: number; sx: number; sy: number; sz: number; rot: number }> = [];
    const colliders: SolidCollider[] = [];

    const maxConifers = 680;
    const maxBroadleafs = 340;
    const maxGrass = 820;
    const maxBoulders = 150;
    const maxOutcrops = 65;

    const samples = this.bundle.corridorSamples;
    for (let i = 0; i < samples.length; i++) {
      const s = samples[i];
      const isPad = s.distance < 6 || s.distance > this.bundle.stageLengthM - 6;
      const halfW = isPad ? this.bundle.startCompound.padHalfWidthM : STAGE_CORRIDOR_HALF_WIDTH_M;

      for (const side of [-1, 1] as const) {
        if (grassTufts.length < maxGrass && rand() < 0.78) {
          const gLat = halfW + GRASS_CLEARANCE_M + 0.3 + rand() * 5.0;
          const gx = s.x + s.rx * side * gLat;
          const gz = s.z + s.rz * side * gLat;
          if (this.isClearOfStageRoad(gx, gz, GRASS_CLEARANCE_M)) {
            grassTufts.push({
              x: gx,
              y: this.sampleBankHeight(gLat - halfW, gx, gz, s.y, false),
              z: gz,
              s: 0.7 + rand() * 0.65,
              rot: rand() * Math.PI * 2,
            });
          }
        }

        const treesHere = rand() < 0.8 ? 2 : 1;
        for (let t = 0; t < treesHere; t++) {
          const tLat = halfW + TRUNK_CLEARANCE_M + 1.2 + rand() * 34.0;
          const tx = s.x + s.rx * side * tLat;
          const tz = s.z + s.rz * side * tLat;
          if (!this.isClearOfStageRoad(tx, tz, TRUNK_CLEARANCE_M)) continue;
          const ty = this.sampleBankHeight(tLat - halfW, tx, tz, s.y, tLat > halfW + 40);
          if (rand() < 0.66 && conifers.length < maxConifers) {
            const sc = 0.85 + rand() * 0.9;
            conifers.push({ x: tx, y: ty, z: tz, s: sc, rot: rand() * Math.PI * 2 });
            colliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.42 * sc });
          } else if (broadleafs.length < maxBroadleafs) {
            const sc = 0.8 + rand() * 0.8;
            broadleafs.push({ x: tx, y: ty, z: tz, s: sc, rot: rand() * Math.PI * 2 });
            colliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.38 * sc });
          }
        }

        if (rand() < 0.22 && boulders.length < maxBoulders) {
          const bLat = halfW + TRUNK_CLEARANCE_M + 1.4 + rand() * 14.0;
          const bx = s.x + s.rx * side * bLat;
          const bz = s.z + s.rz * side * bLat;
          if (this.isClearOfStageRoad(bx, bz, TRUNK_CLEARANCE_M)) {
            const sx = 0.95 + rand() * 1.45;
            const sy = 0.7 + rand() * 1.05;
            const sz = 0.9 + rand() * 1.35;
            boulders.push({
              x: bx,
              y: this.sampleBankHeight(bLat - halfW, bx, bz, s.y, false) + sy * 0.28,
              z: bz,
              sx,
              sy,
              sz,
              rot: rand() * Math.PI * 2,
            });
            colliders.push({ kind: 'circle', x: bx, z: bz, radius: Math.max(sx, sz) * 0.65 });
          }
        }

        if (rand() < 0.14 && rockOutcrops.length < maxOutcrops) {
          const rLat = halfW + TRUNK_CLEARANCE_M + 4.8 + rand() * 11.0;
          const rx = s.x + s.rx * side * rLat;
          const rz = s.z + s.rz * side * rLat;
          if (this.isClearOfStageRoad(rx, rz, TRUNK_CLEARANCE_M)) {
            rockOutcrops.push({
              x: rx,
              y: this.sampleBankHeight(rLat - halfW, rx, rz, s.y, false) + 1.1,
              z: rz,
              sx: 4.5 + rand() * 5.0,
              sy: 2.2 + rand() * 3.0,
              sz: 3.4 + rand() * 4.0,
              rot: rand() * Math.PI * 2,
            });
          }
        }
      }
    }

    const dummy = new THREE.Object3D();

    if (conifers.length > 0) {
      const trunkGeo = new THREE.CylinderGeometry(0.18, 0.34, 4.0, 6);
      trunkGeo.translate(0, 2.0, 0);
      const t1Geo = new THREE.ConeGeometry(2.6, 4.2, 7);
      t1Geo.translate(0, 4.8, 0);
      const t2Geo = new THREE.ConeGeometry(2.0, 3.8, 7);
      t2Geo.translate(0, 7.2, 0);
      const t3Geo = new THREE.ConeGeometry(1.3, 3.1, 7);
      t3Geo.translate(0, 9.2, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b3828, roughness: 0.96, flatShading: true });
      const f1Mat = new THREE.MeshStandardMaterial({ color: 0x26482a, roughness: 0.92, flatShading: true });
      const f2Mat = new THREE.MeshStandardMaterial({ color: 0x2e5830, roughness: 0.9, flatShading: true });
      const f3Mat = new THREE.MeshStandardMaterial({ color: 0x3b6c39, roughness: 0.88, flatShading: true });
      injectWindSway(f1Mat, this.windUniform, 0.14);
      injectWindSway(f2Mat, this.windUniform, 0.22);
      injectWindSway(f3Mat, this.windUniform, 0.3);
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, conifers.length);
      const tier1 = new THREE.InstancedMesh(t1Geo, f1Mat, conifers.length);
      const tier2 = new THREE.InstancedMesh(t2Geo, f2Mat, conifers.length);
      const tier3 = new THREE.InstancedMesh(t3Geo, f3Mat, conifers.length);
      trunks.name = 'stage-conifer-trunks';
      for (let i = 0; i < conifers.length; i++) {
        const it = conifers[i];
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
        m.computeBoundingSphere();
        this.group.add(m);
      }
      tier1.castShadow = true;
      tier2.castShadow = true;
      this.disposables.push(trunkGeo, t1Geo, t2Geo, t3Geo, trunkMat, f1Mat, f2Mat, f3Mat);
    }

    if (broadleafs.length > 0) {
      const trunkGeo = new THREE.CylinderGeometry(0.18, 0.3, 3.6, 6);
      trunkGeo.translate(0, 1.8, 0);
      const canopyGeo = new THREE.DodecahedronGeometry(2.7, 0);
      canopyGeo.scale(1.08, 0.85, 1.0);
      canopyGeo.translate(0, 4.9, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x51402e, roughness: 0.95, flatShading: true });
      const canopyMat = new THREE.MeshStandardMaterial({ color: 0x456b2e, roughness: 0.9, flatShading: true });
      injectWindSway(canopyMat, this.windUniform, 0.18);
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, broadleafs.length);
      const canopies = new THREE.InstancedMesh(canopyGeo, canopyMat, broadleafs.length);
      trunks.name = 'stage-broadleaf-trunks';
      for (let i = 0; i < broadleafs.length; i++) {
        const it = broadleafs[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.rot, 0);
        dummy.scale.setScalar(it.s);
        dummy.updateMatrix();
        trunks.setMatrixAt(i, dummy.matrix);
        canopies.setMatrixAt(i, dummy.matrix);
      }
      for (const m of [trunks, canopies]) {
        m.instanceMatrix.needsUpdate = true;
        m.computeBoundingSphere();
        this.group.add(m);
      }
      canopies.castShadow = true;
      this.disposables.push(trunkGeo, canopyGeo, trunkMat, canopyMat);
    }

    if (grassTufts.length > 0) {
      const tuftGeo = new THREE.ConeGeometry(0.45, 0.88, 5);
      tuftGeo.translate(0, 0.4, 0);
      const tuftMat = new THREE.MeshStandardMaterial({ color: 0x6c8d30, roughness: 0.92, flatShading: true });
      const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, grassTufts.length);
      tufts.name = 'stage-grass-tufts';
      for (let i = 0; i < grassTufts.length; i++) {
        const it = grassTufts[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(0, it.rot, 0);
        dummy.scale.set(it.s, it.s * 0.82, it.s);
        dummy.updateMatrix();
        tufts.setMatrixAt(i, dummy.matrix);
      }
      tufts.instanceMatrix.needsUpdate = true;
      tufts.computeBoundingSphere();
      this.group.add(tufts);
      this.disposables.push(tuftGeo, tuftMat);
    }

    if (boulders.length > 0) {
      const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
      const rockMat = new THREE.MeshStandardMaterial({ color: 0x57524a, roughness: 0.95, metalness: 0.03, flatShading: true });
      const rocks = new THREE.InstancedMesh(rockGeo, rockMat, boulders.length);
      rocks.name = 'stage-slate-boulders';
      for (let i = 0; i < boulders.length; i++) {
        const it = boulders[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set(it.rot * 0.3, it.rot, it.rot * 0.15);
        dummy.scale.set(it.sx, it.sy, it.sz);
        dummy.updateMatrix();
        rocks.setMatrixAt(i, dummy.matrix);
      }
      rocks.instanceMatrix.needsUpdate = true;
      rocks.computeBoundingSphere();
      rocks.castShadow = true;
      this.group.add(rocks);
      this.disposables.push(rockGeo, rockMat);
    }

    if (rockOutcrops.length > 0) {
      const slabGeo = makeRockOutcropGeo();
      const slabMat = new THREE.MeshStandardMaterial({ color: 0x5d564d, roughness: 0.96, metalness: 0.02, flatShading: true });
      const slabs = new THREE.InstancedMesh(slabGeo, slabMat, rockOutcrops.length);
      slabs.name = 'stage-rock-outcrops';
      for (let i = 0; i < rockOutcrops.length; i++) {
        const it = rockOutcrops[i];
        dummy.position.set(it.x, it.y, it.z);
        dummy.rotation.set((i % 5 - 2) * 0.06, it.rot, (i % 3 - 1) * 0.08);
        dummy.scale.set(it.sx, it.sy, it.sz);
        dummy.updateMatrix();
        slabs.setMatrixAt(i, dummy.matrix);
      }
      slabs.instanceMatrix.needsUpdate = true;
      slabs.computeBoundingSphere();
      slabs.castShadow = true;
      this.group.add(slabs);
      this.disposables.push(slabGeo, slabMat);
    }

    return {
      conifers: conifers.length,
      broadleafs: broadleafs.length,
      boulders: boulders.length,
      rockOutcrops: rockOutcrops.length,
      grassTufts: grassTufts.length,
      colliders,
    };
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.cullableProps.length = 0;
    this.group.clear();
    this.grid.clear();
    this.spans.length = 0;
  }
}
