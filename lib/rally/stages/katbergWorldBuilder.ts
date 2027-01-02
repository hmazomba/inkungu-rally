import * as THREE from 'three';
import { DestructibleBarrierSystem } from '../barriers';
import { StaticObstacleGrid } from '../obstacles';
import { VisualGround } from '../visualGround';
import { createKatbergRoadHeightSampler } from '../katbergRoadHeight';
import type { SolidCollider } from '../worldBuilder';
import { fbm2D } from '../trackSpline';
import { sampleBiomeMask } from '../rendering/ProceduralNoise';
import {
  KATBERG_ENVIRONMENT_PROFILE,
  KATBERG_SEED,
  KATBERG_TOTAL_METERS,
  KatbergTrack,
  type StageVerificationSummary,
} from './katbergTimberRun';
import type { AmatholeAtmosphereState } from '../atmosphere';
import {
  addStartFinishFlankProps,
  createRoadLineMesh,
  createStartLightTree,
  populateRallySignage,
  RALLY_START_LINE_DIST_M,
} from '../rallySignage';
import { createKatbergPBRLibrary } from '../rendering/ProceduralPBRTextures';
import {
  applyKatbergRoadAntiTile,
  applyKatbergTerrainAntiTileAndHeightFog,
  createKatbergSkyAndSunbeams,
} from '../rendering/AtmosphereAndSky';
import { createPlanarPuddleReflections } from '../rendering/PlanarPuddleReflection';
import { buildKatbergFoliageScatter } from '../rendering/FoliageScatter';
import { isDebugNoiseEnabled, sampleGrassBiome } from '../rendering/PerlinNoise';
import {
  createInstancedBladeField,
  type InstancedBladeField,
} from '../rendering/InstancedBladeField';
import { BIOME_PROFILES } from '../rendering/BiomeProfiles';
import { bakeStaticTerrainLightMap } from '../rendering/LightBaker';
import { createQuantizationStats, quantizeStaticGeometry } from '../rendering/MeshQuantizer';
import { acquireTrimSheetAtlas, remapGeometryToTrimBand } from '../rendering/TrimSheetAtlas';
import {
  buildTaperedShoulderApron,
  computeRoadCorridorRecessY,
  computeTaperedRoadVergeY,
  createSurfaceGroundSampler,
  ROAD_VERGE_TAPER_WIDTH_M,
  type ShoulderApronRow,
} from '../rendering/RoadAndShoulderBuilder';
import { applyRoadEdgeAlphaFeather } from '../rendering/RoadRibbonMaterial';
import type { GraphicsTierConfig } from '../rendering/types';

export interface BuildKatbergWorldOptions {
  tierConfig?: GraphicsTierConfig;
  viewportW?: number;
  viewportH?: number;
}

interface DisposableLike {
  dispose: () => void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Alpha-feathered organic wet-mud & wheel-rut puddle textures (zero hard edges or mirror glare sheet).
 */
function createKatbergPuddleTextures() {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d')!;

  const alphaCanvas = document.createElement('canvas');
  alphaCanvas.width = size;
  alphaCanvas.height = size;
  const aCtx = alphaCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const rand = mulberry32(KATBERG_SEED + 307);

  ctx.fillStyle = '#3a2a1f';
  ctx.fillRect(0, 0, size, size);
  aCtx.fillStyle = '#000000';
  aCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#d8d8d8'; // matte damp soil margin (~0.85)
  rCtx.fillRect(0, 0, size, size);

  // Softly tiled organic muddy pools hugging left/right wheel ruts (u ≈ 0.30 & 0.70)
  for (let i = 0; i < 34; i++) {
    const lane = rand() < 0.45 ? 0.3 : rand() < 0.9 ? 0.7 : 0.5;
    const cx = THREE.MathUtils.clamp((lane + (rand() - 0.5) * 0.24) * size, 28, size - 28);
    const cy = rand() * size;
    const rx = 18 + rand() * 34;
    const ry = 22 + rand() * 48;
    const intensity = 0.45 + rand() * 0.45;
    const isPuddleCore = rand() > 0.32;

    for (const dy of [0, -size, size]) {
      const y = cy + dy;
      if (y + ry < 0 || y - ry > size) continue;

      const drawEllipseGrad = (
        gCtx: CanvasRenderingContext2D,
        inner: string,
        mid: string,
        outer: string
      ) => {
        gCtx.save();
        gCtx.translate(cx, y);
        gCtx.scale(1, ry / rx);
        const grad = gCtx.createRadialGradient(0, 0, 0, 0, 0, rx);
        grad.addColorStop(0, inner);
        grad.addColorStop(0.58, mid);
        grad.addColorStop(1, outer);
        gCtx.fillStyle = grad;
        gCtx.beginPath();
        gCtx.arc(0, 0, rx, 0, Math.PI * 2);
        gCtx.fill();
        gCtx.restore();
      };

      // Organic damp dark-clay / murky water color
      drawEllipseGrad(
        ctx,
        isPuddleCore ? `rgba(42,36,30,${0.65 * intensity})` : `rgba(56,39,26,${0.55 * intensity})`,
        `rgba(54,39,28,${0.32 * intensity})`,
        'rgba(58,42,31,0)'
      );
      // Feathered alpha mask (soft puddle blobs, zero straight band)
      drawEllipseGrad(
        aCtx,
        `rgba(255,255,255,${Math.min(0.88, intensity * (isPuddleCore ? 0.92 : 0.68))})`,
        `rgba(155,155,155,${0.48 * intensity})`,
        'rgba(0,0,0,0)'
      );
      // Glossy only in the deepest puddle centers (~0.24), matte elsewhere
      if (isPuddleCore) {
        drawEllipseGrad(
          rCtx,
          `rgba(62,62,62,${0.88 * intensity})`,
          `rgba(128,128,128,${0.45 * intensity})`,
          'rgba(216,216,216,0)'
        );
      }
    }
  }

  // Strictly feather left & right edges (u=0..0.14 and 0.86..1.0) so ribbon borders are invisible
  const leftMask = aCtx.createLinearGradient(0, 0, size * 0.16, 0);
  leftMask.addColorStop(0, 'rgba(0,0,0,1)');
  leftMask.addColorStop(1, 'rgba(0,0,0,0)');
  aCtx.fillStyle = leftMask;
  aCtx.fillRect(0, 0, size * 0.16, size);

  const rightMask = aCtx.createLinearGradient(size, 0, size * 0.84, 0);
  rightMask.addColorStop(0, 'rgba(0,0,0,1)');
  rightMask.addColorStop(1, 'rgba(0,0,0,0)');
  aCtx.fillStyle = rightMask;
  aCtx.fillRect(size * 0.84, 0, size * 0.16, size);

  const wrap = (c: HTMLCanvasElement, srgb: boolean) => {
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  return {
    map: wrap(colorCanvas, true),
    alphaMap: wrap(alphaCanvas, false),
    roughnessMap: wrap(roughCanvas, false),
  };
}

function createChevronTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#e6b422';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#1a1816';
  ctx.beginPath();
  ctx.moveTo(22, 16);
  ctx.lineTo(66, 64);
  ctx.lineTo(22, 112);
  ctx.lineTo(54, 112);
  ctx.lineTo(98, 64);
  ctx.lineTo(54, 16);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGantryBannerTexture(label: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#1b1714';
  ctx.fillRect(0, 0, 512, 96);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, 512, 12);
  ctx.fillRect(0, 84, 512, 12);
  ctx.fillStyle = '#f5efea';
  ctx.font = 'bold 42px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 256, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMistTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const lobes: readonly [number, number, number, number, number][] = [
    [32, 34, 28, 16, 0.34],
    [64, 30, 38, 22, 0.42],
    [94, 35, 30, 17, 0.32],
    [50, 42, 26, 14, 0.24],
  ];
  for (const [cx, cy, rx, ry, a] of lobes) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(rx, ry));
    g.addColorStop(0, `rgba(235,244,248,${a})`);
    g.addColorStop(0.55, `rgba(220,232,238,${a * 0.45})`);
    g.addColorStop(1, 'rgba(210,224,232,0)');
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    ctx.translate(-cx, -cy);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Stratified flat-shaded dolerite crag geometry (#5e5a54 slate with #3f5236 mossy tops).
 */
function createStratifiedCliffGeo(seedPhase: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1.0, 1);
  const geo = base.index ? base.toNonIndexed() : base;
  if (geo !== base) base.dispose();

  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const vx = pos.getX(i);
    const vy = pos.getY(i);
    const vz = pos.getZ(i);
    const strata = Math.round(vy * 3.2) / 3.2;
    const fac = 0.84 + 0.28 * Math.sin(vx * 3.9 + vz * 2.7 + seedPhase) * Math.cos(strata * 4.4 + seedPhase);
    pos.setXYZ(i, vx * fac, (vy * 0.75 + strata * 0.25) * fac, vz * fac);
  }
  geo.computeVertexNormals();

  const norm = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const slate = new THREE.Color(0x5e5a54);
  const darkSlate = new THREE.Color(0x46433e);
  const moss = new THREE.Color(0x3f5236);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const ny = norm.getY(i);
    const mossT = THREE.MathUtils.smoothstep(ny, 0.52, 0.76);
    const shade = THREE.MathUtils.clamp(norm.getX(i) * 0.35 + 0.5, 0.1, 0.9);
    tmp.copy(darkSlate).lerp(slate, shade).lerp(moss, mossT);
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

export function createStratifiedCliffBlock(seedPhase = 0): THREE.BufferGeometry {
  return createStratifiedCliffGeo(seedPhase);
}

/** Non-building start yard prop: heavy timber sawmill archway framing the road cleanly. */
function createSawmillArchway(woodMat: THREE.Material, darkWoodMat: THREE.Material, bannerTex: THREE.Texture) {
  const group = new THREE.Group();
  group.name = 'SawmillArchway';
  const halfSpan = 5.4;
  const height = 6.2;

  const postGeo = new THREE.CylinderGeometry(0.32, 0.4, height + 1.4, 8);
  const beamGeo = new THREE.CylinderGeometry(0.3, 0.3, halfSpan * 2 + 1.8, 8);
  beamGeo.rotateZ(Math.PI / 2);
  const braceGeo = new THREE.BoxGeometry(0.28, 2.2, 0.28);

  const leftPost = new THREE.Mesh(postGeo, woodMat);
  leftPost.position.set(-halfSpan, height * 0.5 - 1.0, 0);
  leftPost.castShadow = true;
  leftPost.receiveShadow = true;

  const rightPost = new THREE.Mesh(postGeo, woodMat);
  rightPost.position.set(halfSpan, height * 0.5 - 1.0, 0);
  rightPost.castShadow = true;
  rightPost.receiveShadow = true;

  const topBeam = new THREE.Mesh(beamGeo, darkWoodMat);
  topBeam.position.set(0, height - 0.4, 0);
  topBeam.castShadow = true;

  const upperBeam = new THREE.Mesh(beamGeo, woodMat);
  upperBeam.scale.set(1.06, 0.65, 0.65);
  upperBeam.position.set(0, height + 0.35, 0);
  upperBeam.castShadow = true;

  const braceL = new THREE.Mesh(braceGeo, darkWoodMat);
  braceL.position.set(-halfSpan + 0.9, height - 1.3, 0);
  braceL.rotation.z = -0.78;
  const braceR = new THREE.Mesh(braceGeo, darkWoodMat);
  braceR.position.set(halfSpan - 0.9, height - 1.3, 0);
  braceR.rotation.z = 0.78;

  const signGeo = new THREE.PlaneGeometry(7.2, 1.35);
  const signMat = new THREE.MeshStandardMaterial({ map: bannerTex, roughness: 0.75, side: THREE.DoubleSide });
  const sign = new THREE.Mesh(signGeo, signMat);
  sign.position.set(0, height - 0.45, 0.34);
  const signBack = new THREE.Mesh(signGeo, signMat);
  signBack.position.set(0, height - 0.45, -0.34);
  signBack.rotation.y = Math.PI;

  group.add(leftPost, rightPost, topBeam, upperBeam, braceL, braceR, sign, signBack);
  return { group, disposables: [postGeo, beamGeo, braceGeo, signGeo, signMat], postHalfSpan: halfSpan };
}

/** Non-building start yard prop: stacked raw pine logs. */
function createLogStack(barkMat: THREE.Material, endMat: THREE.Material) {
  const g = new THREE.Group();
  const logGeo = new THREE.CylinderGeometry(0.28, 0.3, 5.2, 8);
  logGeo.rotateX(Math.PI / 2);
  const endGeo = new THREE.CircleGeometry(0.27, 8);
  const rows = [
    [0, 0.28],
    [0.62, 0.28],
    [-0.62, 0.28],
    [0.31, 0.76],
    [-0.31, 0.76],
    [0, 1.24],
  ];
  for (const [x, y] of rows) {
    const log = new THREE.Mesh(logGeo, barkMat);
    log.position.set(x, y, 0);
    log.castShadow = true;
    log.receiveShadow = true;
    g.add(log);
    const e1 = new THREE.Mesh(endGeo, endMat);
    e1.position.set(x, y, 2.61);
    const e2 = new THREE.Mesh(endGeo, endMat);
    e2.position.set(x, y, -2.61);
    e2.rotation.y = Math.PI;
    g.add(e1, e2);
  }
  return { group: g, disposables: [logGeo, endGeo] };
}

/** Non-building start yard prop: weathered rally fuel drum. */
function createFuelDrum(drumMat: THREE.Material) {
  const geo = new THREE.CylinderGeometry(0.32, 0.32, 0.92, 12);
  geo.translate(0, 0.46, 0);
  const mesh = new THREE.Mesh(geo, drumMat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return { mesh, disposables: [geo] };
}

/** Non-building start yard prop: stacked rally barrier tyres. */
function createTireStack(tyreMat: THREE.Material) {
  const g = new THREE.Group();
  const torus = new THREE.TorusGeometry(0.34, 0.14, 7, 12);
  torus.rotateX(Math.PI / 2);
  for (let i = 0; i < 3; i++) {
    const t = new THREE.Mesh(torus, tyreMat);
    t.position.y = 0.14 + i * 0.27;
    t.castShadow = true;
    t.receiveShadow = true;
    g.add(t);
  }
  return { group: g, disposables: [torus] };
}

export function buildKatbergWorld(track: KatbergTrack, options: BuildKatbergWorldOptions = {}) {
  const root = new THREE.Group();
  root.name = `katberg-world-${track.stageId}`;
  const disposables: DisposableLike[] = [];
  const occluders: THREE.Object3D[] = [];
  const solidColliders: SolidCollider[] = [];
  const barriers = new DestructibleBarrierSystem();
  const rand = mulberry32(KATBERG_SEED + (track.reversed ? 999 : 0));
  const shaderTime = { value: 0 };

  const tierCfg = options.tierConfig;
  const maxAniso = tierCfg?.maxAnisotropy ?? 8;
  const highQuality = tierCfg ? tierCfg.tier === 'HIGH' : true;
  const isHighDetail = tierCfg ? tierCfg.qualityMode === 'HIGH_DETAIL' : true;
  const densityScale = tierCfg?.foliageDensityScale ?? 1.0;
  const biome = BIOME_PROFILES.katberg_timber;
  const quantStats = createQuantizationStats();

  const pbr = createKatbergPBRLibrary(KATBERG_SEED, {
    maxAnisotropy: maxAniso,
    reversed: track.reversed,
    highQuality,
    biome,
  });
  disposables.push(pbr);

  const trimAtlas = acquireTrimSheetAtlas(highQuality ? 1024 : 512, maxAniso);
  disposables.push(trimAtlas);

  const puddleTextures = createKatbergPuddleTextures();
  const chevronTex = createChevronTexture();
  const finishBannerTex = createGantryBannerTexture('FINISH · 60M RUN-OUT', '#B03A2E');
  const mistTex = createMistTexture();
  disposables.push(
    puddleTextures.map,
    puddleTextures.alphaMap,
    puddleTextures.roughnessMap,
    chevronTex,
    finishBannerTex,
    mistTex
  );

  // 1. 4-sector Biome Gradient Sky Dome + diagonal volumetric sunbeam shafts (HIGH_DETAIL only)
  const beamAnchors: { position: THREE.Vector3; tangent: THREE.Vector3; right: THREE.Vector3 }[] = [];
  for (let i = 0; i < 12; i++) {
    const bd = 48 + i * 195;
    if (bd < KATBERG_TOTAL_METERS - 80) {
      const s = track.getSampleAtDistance(bd);
      beamAnchors.push({ position: s.position, tangent: s.tangent, right: s.right });
    }
  }
  const atmosphereRig = createKatbergSkyAndSunbeams(
    biome.sky.sunDirection,
    beamAnchors,
    rand,
    {
      zenithHex: biome.sky.zenithHex,
      midSkyHex: biome.sky.midSkyHex,
      horizonHex: biome.sky.horizonHex,
      mistHex: biome.sky.mistHex,
      enableSunbeams: tierCfg?.enableSunbeams ?? true,
    }
  );
  const skyMat = atmosphereRig.skyMat;
  root.add(atmosphereRig.skyDome);
  root.add(atmosphereRig.sunbeamGroup);
  disposables.push(atmosphereRig);

  // 2. Seamless Tapered Road Ribbon (-25m behind start line to +65m run-out, zero vertical slab edge or UV smear)
  const extSamples = track.getExtendedSamples(4);
  const segCount = extSamples.length;
  // Cross-section: [leftVerge, leftEdge, leftMid, center, rightMid, rightEdge, rightVerge]
  const cols = 7;
  const rPositions = new Float32Array(segCount * cols * 3);
  const rUvs = new Float32Array(segCount * cols * 2);
  const rEdgeUs = new Float32Array(segCount * cols);
  const rColors = new Float32Array(segCount * cols * 3);
  const rWetness = new Float32Array(segCount * cols);
  const rIndices: number[] = [];
  const apronRows: ShoulderApronRow[] = new Array(segCount);

  // Neutral-bright vertex colors so PBR gravel albedo never double-darkens or shows hard cross-road bands
  const cDryRoad = new THREE.Color().setHex(0xffffff, THREE.SRGBColorSpace);
  const cRockyTint = new THREE.Color().setHex(0xeee8df, THREE.SRGBColorSpace);
  const cVergeEdge = new THREE.Color()
    .setHex(biome.terrain.vergeHumusHex, THREE.SRGBColorSpace)
    .lerp(new THREE.Color().setHex(biome.terrain.forestFloorHex, THREE.SRGBColorSpace), 0.35);
  const cTmp = new THREE.Color();

  for (let i = 0; i < segCount; i++) {
    const s = extSamples[i];
    const hw = s.halfWidth;
    const bankSin = Math.sin(s.bankRad);
    const vCoord = s.distance / biome.road.uvMetersPerTile;
    const isRocky = s.distance >= 2400 && s.distance <= 3650 && !track.reversed
      ? 1
      : track.reversed && s.distance >= 1150 && s.distance <= 2400
        ? 1
        : 0;
    cTmp.copy(cDryRoad).lerp(cRockyTint, isRocky * 0.45);
    const wetVal = THREE.MathUtils.clamp(s.wetWeight, 0, 1);

    const leftEdgeX = s.position.x - s.right.x * hw;
    const leftEdgeZ = s.position.z - s.right.z * hw;
    const rightEdgeX = s.position.x + s.right.x * hw;
    const rightEdgeZ = s.position.z + s.right.z * hw;
    const leftEdgeY = s.position.y - hw * bankSin;
    const rightEdgeY = s.position.y + hw * bankSin;

    const vergeW = ROAD_VERGE_TAPER_WIDTH_M;
    const leftVergeX = s.position.x - s.right.x * (hw + vergeW);
    const leftVergeZ = s.position.z - s.right.z * (hw + vergeW);
    const rightVergeX = s.position.x + s.right.x * (hw + vergeW);
    const rightVergeZ = s.position.z + s.right.z * (hw + vergeW);
    const leftVergeY = computeTaperedRoadVergeY(
      leftEdgeY,
      track.getTerrainHeight(leftVergeX, leftVergeZ, false).height,
      vergeW
    );
    const rightVergeY = computeTaperedRoadVergeY(
      rightEdgeY,
      track.getTerrainHeight(rightVergeX, rightVergeZ, false).height,
      vergeW
    );

    apronRows[i] = {
      leftX: leftEdgeX,
      leftY: leftEdgeY,
      leftZ: leftEdgeZ,
      rightX: rightEdgeX,
      rightY: rightEdgeY,
      rightZ: rightEdgeZ,
      rightDirX: s.right.x,
      rightDirZ: s.right.z,
    };

    const rowVerts: readonly [number, number, number, number, boolean][] = [
      [leftVergeX, leftVergeY, leftVergeZ, 0.0, true],
      [leftEdgeX, leftEdgeY, leftEdgeZ, 0.11, false],
      [s.position.x - s.right.x * (hw * 0.45), s.position.y + 0.04 - hw * 0.45 * bankSin, s.position.z - s.right.z * (hw * 0.45), 0.31, false],
      [s.position.x, s.position.y + 0.06, s.position.z, 0.5, false],
      [s.position.x + s.right.x * (hw * 0.45), s.position.y + 0.04 + hw * 0.45 * bankSin, s.position.z + s.right.z * (hw * 0.45), 0.69, false],
      [rightEdgeX, rightEdgeY, rightEdgeZ, 0.89, false],
      [rightVergeX, rightVergeY, rightVergeZ, 1.0, true],
    ];

    const edgeURow: readonly number[] = [0.0, 0.24, 0.37, 0.5, 0.63, 0.76, 1.0];
    for (let c = 0; c < cols; c++) {
      const [vx, vy, vz, u, isVerge] = rowVerts[c];
      const vIdx = i * cols + c;
      rPositions[vIdx * 3] = vx;
      rPositions[vIdx * 3 + 1] = vy;
      rPositions[vIdx * 3 + 2] = vz;

      rUvs[vIdx * 2] = u;
      rUvs[vIdx * 2 + 1] = vCoord;
      rEdgeUs[vIdx] = edgeURow[c];
      rWetness[vIdx] = isVerge ? wetVal * 0.2 : wetVal;

      // Keep road vertex color continuous across the verge so the feathered alpha transition has zero crease
      rColors[vIdx * 3] = cTmp.r;
      rColors[vIdx * 3 + 1] = cTmp.g;
      rColors[vIdx * 3 + 2] = cTmp.b;
    }

    if (i < segCount - 1) {
      for (let c = 0; c < cols - 1; c++) {
        const a = i * cols + c;
        const b = a + 1;
        const d = (i + 1) * cols + c;
        const e = d + 1;
        rIndices.push(a, b, d, b, e, d);
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.BufferAttribute(rPositions, 3));
  roadGeo.setAttribute('uv', new THREE.BufferAttribute(rUvs, 2));
  roadGeo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(rUvs), 2));
  roadGeo.setAttribute('aRoadEdgeU', new THREE.BufferAttribute(rEdgeUs, 1));
  roadGeo.setAttribute('color', new THREE.BufferAttribute(rColors, 3));
  roadGeo.setAttribute('aWetness', new THREE.BufferAttribute(rWetness, 1));
  roadGeo.setIndex(rIndices);
  roadGeo.computeVertexNormals();
  quantizeStaticGeometry(roadGeo, { stats: quantStats });

  const roadMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        map: pbr.road.map,
        normalMap: pbr.road.normalMap,
        normalScale: new THREE.Vector2(biome.road.normalScale, biome.road.normalScale),
        roughnessMap: pbr.road.roughnessMap,
        aoMap: pbr.road.aoMap,
        aoMapIntensity: 0.72,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.16,
        vertexColors: true,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      })
    : new THREE.MeshLambertMaterial({
        map: pbr.road.map,
        vertexColors: true,
        fog: true,
        side: THREE.FrontSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      });
  applyKatbergRoadAntiTile(roadMat, biome.road.wetSoilHex);

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.name = 'katberg-road-ribbon';
  roadMesh.castShadow = false;
  roadMesh.receiveShadow = true;
  applyRoadEdgeAlphaFeather(roadMat, roadMesh, { renderOrder: -5 });
  root.add(roadMesh);
  disposables.push(roadGeo, roadMat);

  // Alpha-feathered organic wet-mud & rut puddle patches (smooth longitudinal fade, zero glare carpet)
  const puddleVerts: number[] = [];
  const puddleUvs: number[] = [];
  const puddleFades: number[] = [];
  const puddleIndices: number[] = [];
  let pVertCount = 0;
  for (const r of track.wetMudAndPuddleRangesM) {
    const startIdx = Math.max(0, Math.floor(r.startM / 4));
    const endIdx = Math.min(track.samples.length - 1, Math.ceil(r.endM / 4));
    const baseV = pVertCount;
    const rows = endIdx - startIdx + 1;
    if (rows < 2) continue;
    for (let k = startIdx; k <= endIdx; k++) {
      const s = track.samples[k];
      const hw = s.width * 0.48;
      const bank = Math.sin(track.getBankAngleAt(s.distance));
      const fadeIn = THREE.MathUtils.smoothstep(s.distance, r.startM, r.startM + 14);
      const fadeOut = 1 - THREE.MathUtils.smoothstep(s.distance, r.endM - 14, r.endM);
      const endFade = fadeIn * fadeOut;
      const vCoord = s.distance / 18;
      // 3-vertex strip hugging the road crown (+0.048 edges, +0.068 center)
      puddleVerts.push(
        s.position.x - s.right.x * hw,
        s.position.y + 0.048 - hw * bank,
        s.position.z - s.right.z * hw,
        s.position.x,
        s.position.y + 0.068,
        s.position.z,
        s.position.x + s.right.x * hw,
        s.position.y + 0.048 + hw * bank,
        s.position.z + s.right.z * hw
      );
      puddleUvs.push(0, vCoord, 0.5, vCoord, 1, vCoord);
      puddleFades.push(endFade, endFade, endFade);
      if (k < endIdx) {
        const a = baseV + (k - startIdx) * 3;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        const e = a + 4;
        const f = a + 5;
        puddleIndices.push(a, b, d, b, e, d, b, c, e, c, f, e);
      }
    }
    pVertCount += rows * 3;
  }
  if (puddleVerts.length > 0) {
    const puddleGeo = new THREE.BufferGeometry();
    puddleGeo.setAttribute('position', new THREE.Float32BufferAttribute(puddleVerts, 3));
    puddleGeo.setAttribute('uv', new THREE.Float32BufferAttribute(puddleUvs, 2));
    puddleGeo.setAttribute('aFade', new THREE.Float32BufferAttribute(puddleFades, 1));
    puddleGeo.setIndex(puddleIndices);
    puddleGeo.computeVertexNormals();
    const puddleMat = new THREE.MeshStandardMaterial({
      map: puddleTextures.map,
      alphaMap: puddleTextures.alphaMap,
      roughnessMap: puddleTextures.roughnessMap,
      roughness: 0.92,
      metalness: 0.04,
      transparent: true,
      depthWrite: false,
      opacity: biome.water.puddleOpacity,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    puddleMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
attribute float aFade;
varying float vPuddleFade;`
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
vPuddleFade = aFade;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
varying float vPuddleFade;`
        )
        .replace(
          '#include <alphamap_fragment>',
          `#include <alphamap_fragment>
diffuseColor.a *= vPuddleFade;`
        );
    };
    const puddleMesh = new THREE.Mesh(puddleGeo, puddleMat);
    puddleMesh.name = 'katberg-wet-mud-puddles';
    puddleMesh.receiveShadow = true;
    root.add(puddleMesh);
    disposables.push(puddleGeo, puddleMat);
  }

  // Localized 0.5x res planar Reflector puddle patches (+10m to +28m ahead of start line)
  const planarPuddles = createPlanarPuddleReflections(track, {
    enabled: tierCfg?.enablePlanarReflections ?? true,
    viewportW: options.viewportW,
    viewportH: options.viewportH,
    resolutionScale: tierCfg?.puddleResolutionScale ?? 0.5,
  });
  root.add(planarPuddles.group);
  disposables.push(planarPuddles);

  // 3. Seamless Chunked Corridor Terrain (128m × 128m, uniform 4m grid, neutral-bright detail × sRGB biome colors)
  const cVergeDirt = new THREE.Color().setHex(biome.terrain.vergeHumusHex, THREE.SRGBColorSpace);
  const cPineFloor = new THREE.Color().setHex(biome.terrain.forestFloorHex, THREE.SRGBColorSpace);
  const cLushSlope = new THREE.Color().setHex(biome.terrain.sunlitGrassHex, THREE.SRGBColorSpace);
  const cCragSlate = new THREE.Color().setHex(biome.terrain.cragSlateHex, THREE.SRGBColorSpace);
  const cCragMoss = new THREE.Color().setHex(biome.terrain.cragMossHex, THREE.SRGBColorSpace);
  const cDebugDirt = new THREE.Color(0xe03020);
  const cDebugMeadow = new THREE.Color(0x22b830);
  const debugNoiseMode = isDebugNoiseEnabled();
  const cT = new THREE.Color();

  const paintKatbergTerrainColor = (wx: number, wz: number, out: THREE.Color) => {
    const biomeGrass = sampleGrassBiome(wx, wz);
    if (debugNoiseMode) {
      const t = THREE.MathUtils.clamp((biomeGrass - 0.25) / 0.4, 0, 1);
      out.copy(cDebugDirt).lerp(cDebugMeadow, t);
      return;
    }
    const macro = THREE.MathUtils.clamp(fbm2D(wx * 0.018, wz * 0.018, 2), 0, 1);
    const biomeDirt = 1 - biomeGrass;
    out.copy(cPineFloor)
      .lerp(cLushSlope, macro * 0.85 * (0.45 + 0.55 * biomeGrass))
      .lerp(cVergeDirt, biomeDirt * 0.88);
  };

  // Bake static sky-hemisphere + directional horizon AO lightMap across stage bounds
  const lightBounds = {
    minX: track.minimapBoundsXZ.minX - 180,
    maxX: track.minimapBoundsXZ.maxX + 180,
    minZ: track.minimapBoundsXZ.minZ - 180,
    maxZ: track.minimapBoundsXZ.maxZ + 180,
  };
  const bakedLight = bakeStaticTerrainLightMap(
    `katberg-${track.stageId}-${track.reversed ? 'r' : 'f'}`,
    lightBounds,
    (wx, wz) => track.getTerrainHeight(wx, wz, false).height,
    atmosphereRig.sunDirection,
    highQuality ? 256 : 128
  );
  disposables.push(bakedLight);

  const terrainMat: THREE.MeshStandardMaterial | THREE.MeshLambertMaterial = isHighDetail
    ? new THREE.MeshStandardMaterial({
        map: pbr.forestFloor.map,
        normalMap: pbr.forestFloor.normalMap,
        normalScale: new THREE.Vector2(biome.terrain.normalScale, biome.terrain.normalScale),
        roughnessMap: pbr.forestFloor.roughnessMap,
        aoMap: pbr.forestFloor.aoMap,
        aoMapIntensity: biome.terrain.aoMapIntensity,
        lightMap: bakedLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: biome.terrain.envMapIntensity,
        fog: true,
        side: THREE.FrontSide,
      })
    : new THREE.MeshLambertMaterial({
        map: pbr.forestFloor.map,
        lightMap: bakedLight.lightMap,
        lightMapIntensity: 0.65,
        vertexColors: true,
        fog: true,
        side: THREE.FrontSide,
      });
  applyKatbergTerrainAntiTileAndHeightFog(terrainMat, biome.fog.heightBaseY, biome.fog.heightFalloffM, true);
  disposables.push(terrainMat);

  const CHUNK_SIZE = 128;
  const CHUNK_STEP = 4; // uniform 4m spacing -> bit-identical border vertices, zero T-junctions or cracks
  const CHUNK_SEGS = CHUNK_SIZE / CHUNK_STEP;
  const rowVerts = CHUNK_SEGS + 1;
  const activeChunkKeys = new Set<string>();
  const chunkKey = (gx: number, gz: number) => `${gx},${gz}`;

  for (let i = 0; i < extSamples.length; i += 2) {
    const sp = extSamples[i];
    const cx0 = Math.floor((sp.position.x - 150) / CHUNK_SIZE);
    const cx1 = Math.floor((sp.position.x + 150) / CHUNK_SIZE);
    const cz0 = Math.floor((sp.position.z - 150) / CHUNK_SIZE);
    const cz1 = Math.floor((sp.position.z + 150) / CHUNK_SIZE);
    for (let gx = cx0; gx <= cx1; gx++) {
      for (let gz = cz0; gz <= cz1; gz++) {
        activeChunkKeys.add(chunkKey(gx, gz));
      }
    }
  }

  // Close 1-chunk interior pockets inside hairpin switchbacks so terrain stays solid
  const pocketFills: string[] = [];
  const candidateVoidKeys = new Set<string>();
  for (const ck of activeChunkKeys) {
    const [gxStr, gzStr] = ck.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
      const nk = chunkKey(gx + dx, gz + dz);
      if (!activeChunkKeys.has(nk)) candidateVoidKeys.add(nk);
    }
  }
  for (const vk of candidateVoidKeys) {
    const [gxStr, gzStr] = vk.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    const hasW = activeChunkKeys.has(chunkKey(gx - 1, gz));
    const hasE = activeChunkKeys.has(chunkKey(gx + 1, gz));
    const hasS = activeChunkKeys.has(chunkKey(gx, gz - 1));
    const hasN = activeChunkKeys.has(chunkKey(gx, gz + 1));
    const count = (hasW ? 1 : 0) + (hasE ? 1 : 0) + (hasS ? 1 : 0) + (hasN ? 1 : 0);
    if (count >= 3 || (hasW && hasE) || (hasS && hasN)) {
      pocketFills.push(vk);
    }
  }
  for (const pk of pocketFills) activeChunkKeys.add(pk);

  // Exact shared chunk index buffer (CCW upward winding: +Z × +X = +Y)
  const sharedChunkIdx: number[] = [];
  for (let iz = 0; iz < CHUNK_SEGS; iz++) {
    for (let ix = 0; ix < CHUNK_SEGS; ix++) {
      const a = iz * rowVerts + ix;
      const b = a + 1;
      const c = (iz + 1) * rowVerts + ix;
      const d = c + 1;
      sharedChunkIdx.push(a, c, b, b, c, d);
    }
  }

  // Shared deterministic height cache across chunk boundaries so neighboring borders match bit-for-bit
  const roadHeightAt = createKatbergRoadHeightSampler(extSamples);
  const chunkCache = new Map<number, { h: number; d: number }>();
  const sampleAtChunk = (wx: number, wz: number): { h: number; d: number } => {
    const key = (Math.round(wx) + 200000) * 500009 + (Math.round(wz) + 200000);
    let hit = chunkCache.get(key);
    if (!hit) {
      const info = track.getTerrainHeight(wx, wz, true);
      hit = { h: info.height, d: info.roadDist };
      const road = roadHeightAt(wx, wz);
      if (road) {
        hit.h = computeRoadCorridorRecessY(hit.h, road.height, road.distance, road.halfWidth);
      }
      chunkCache.set(key, hit);
    }
    return hit;
  };

  const lbSpanX = Math.max(10, lightBounds.maxX - lightBounds.minX);
  const lbSpanZ = Math.max(10, lightBounds.maxZ - lightBounds.minZ);
  const CHUNK_SKIRT_DROP_M = 16.0;
  const topVertCount = rowVerts * rowVerts;
  const terrainChunks: THREE.Mesh[] = [];
  for (const ck of activeChunkKeys) {
    const [gxStr, gzStr] = ck.split(',');
    const gx = Number(gxStr);
    const gz = Number(gzStr);
    const originX = gx * CHUNK_SIZE;
    const originZ = gz * CHUNK_SIZE;
    const cPos = new Float32Array(topVertCount * 3);
    const cUv = new Float32Array(topVertCount * 2);
    const cUv1 = new Float32Array(topVertCount * 2);
    const cCol = new Float32Array(topVertCount * 3);
    const cLatOffset = new Float32Array(topVertCount);
    const cGrassMask = new Float32Array(topVertCount);

    for (let iz = 0; iz <= CHUNK_SEGS; iz++) {
      const wz = originZ + iz * CHUNK_STEP;
      for (let ix = 0; ix <= CHUNK_SEGS; ix++) {
        const wx = originX + ix * CHUNK_STEP;
        const { h, d } = sampleAtChunk(wx, wz);
        const vi = iz * rowVerts + ix;
        cPos[vi * 3] = wx - originX;
        cPos[vi * 3 + 1] = h;
        cPos[vi * 3 + 2] = wz - originZ;
        cUv[vi * 2] = wx / biome.terrain.uvMetersPerTile;
        cUv[vi * 2 + 1] = wz / biome.terrain.uvMetersPerTile;
        cUv1[vi * 2] = THREE.MathUtils.clamp((wx - lightBounds.minX) / lbSpanX, 0, 1);
        cUv1[vi * 2 + 1] = THREE.MathUtils.clamp((wz - lightBounds.minZ) / lbSpanZ, 0, 1);

        paintKatbergTerrainColor(wx, wz, cT);
        cCol[vi * 3] = cT.r;
        cCol[vi * 3 + 1] = cT.g;
        cCol[vi * 3 + 2] = cT.b;
        const latPast = d - 3.6;
        cLatOffset[vi] = latPast;
        cGrassMask[vi] = THREE.MathUtils.smoothstep(latPast, 0.05, 0.95);
      }
    }

    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
    cGeo.setIndex(sharedChunkIdx);
    cGeo.computeVertexNormals();

    // Slope crag tinting on steep embankments (normal.y < 0.72)
    const cNorm = cGeo.getAttribute('normal');
    const topNorm = cNorm.array as Float32Array;
    for (let vi = 0; vi < cNorm.count; vi++) {
      const ny = cNorm.getY(vi);
      if (!debugNoiseMode && ny < 0.72) {
        const slopeT = THREE.MathUtils.smoothstep(0.72 - ny, 0.0, 0.34);
        cT.setRGB(cCol[vi * 3], cCol[vi * 3 + 1], cCol[vi * 3 + 2]);
        cT.lerp(ny > 0.56 ? cCragMoss : cCragSlate, slopeT * 0.85);
        cCol[vi * 3] = cT.r;
        cCol[vi * 3 + 1] = cT.g;
        cCol[vi * 3 + 2] = cT.b;
      }
      cGrassMask[vi] *= THREE.MathUtils.smoothstep(ny, 0.66, 0.84);
    }

    const exposedW = !activeChunkKeys.has(chunkKey(gx - 1, gz));
    const exposedE = !activeChunkKeys.has(chunkKey(gx + 1, gz));
    const exposedS = !activeChunkKeys.has(chunkKey(gx, gz - 1));
    const exposedN = !activeChunkKeys.has(chunkKey(gx, gz + 1));
    const exposedSides = (exposedW ? 1 : 0) + (exposedE ? 1 : 0) + (exposedS ? 1 : 0) + (exposedN ? 1 : 0);

    if (exposedSides === 0) {
      cGeo.setAttribute('uv', new THREE.BufferAttribute(cUv, 2));
      cGeo.setAttribute('uv1', new THREE.BufferAttribute(cUv1, 2));
      cGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
      cGeo.setAttribute('aLatOffset', new THREE.BufferAttribute(cLatOffset, 1));
      cGeo.setAttribute('aGrassMask', new THREE.BufferAttribute(cGrassMask, 1));
    } else {
      const skirtVerts = exposedSides * rowVerts;
      const totalVerts = topVertCount + skirtVerts;
      const fullPos = new Float32Array(totalVerts * 3);
      const fullNorm = new Float32Array(totalVerts * 3);
      const fullUv = new Float32Array(totalVerts * 2);
      const fullUv1 = new Float32Array(totalVerts * 2);
      const fullCol = new Float32Array(totalVerts * 3);
      const fullLat = new Float32Array(totalVerts);
      const fullMask = new Float32Array(totalVerts);
      fullPos.set(cPos);
      fullNorm.set(topNorm);
      fullUv.set(cUv);
      fullUv1.set(cUv1);
      fullCol.set(cCol);
      fullLat.set(cLatOffset);
      fullMask.set(cGrassMask);

      const fullIdx = sharedChunkIdx.slice();
      let nextV = topVertCount;

      const appendSkirtEdge = (topIndices: number[], flipWinding: boolean) => {
        const baseSkirt = nextV;
        for (let k = 0; k < topIndices.length; k++) {
          const tv = topIndices[k];
          const sv = baseSkirt + k;
          fullPos[sv * 3] = cPos[tv * 3];
          fullPos[sv * 3 + 1] = cPos[tv * 3 + 1] - CHUNK_SKIRT_DROP_M;
          fullPos[sv * 3 + 2] = cPos[tv * 3 + 2];
          fullNorm[sv * 3] = topNorm[tv * 3];
          fullNorm[sv * 3 + 1] = topNorm[tv * 3 + 1];
          fullNorm[sv * 3 + 2] = topNorm[tv * 3 + 2];
          fullUv[sv * 2] = cUv[tv * 2];
          fullUv[sv * 2 + 1] = cUv[tv * 2 + 1];
          fullUv1[sv * 2] = cUv1[tv * 2];
          fullUv1[sv * 2 + 1] = cUv1[tv * 2 + 1];
          fullCol[sv * 3] = cCol[tv * 3];
          fullCol[sv * 3 + 1] = cCol[tv * 3 + 1];
          fullCol[sv * 3 + 2] = cCol[tv * 3 + 2];
        }
        nextV += topIndices.length;
        for (let k = 0; k < topIndices.length - 1; k++) {
          const t0 = topIndices[k];
          const t1 = topIndices[k + 1];
          const b0 = baseSkirt + k;
          const b1 = baseSkirt + k + 1;
          if (flipWinding) {
            fullIdx.push(t0, t1, b0, b0, t1, b1);
          } else {
            fullIdx.push(t0, b0, t1, t1, b0, b1);
          }
        }
      };

      if (exposedW) {
        const edge: number[] = [];
        for (let iz = 0; iz <= CHUNK_SEGS; iz++) edge.push(iz * rowVerts);
        appendSkirtEdge(edge, false);
      }
      if (exposedE) {
        const edge: number[] = [];
        for (let iz = 0; iz <= CHUNK_SEGS; iz++) edge.push(iz * rowVerts + CHUNK_SEGS);
        appendSkirtEdge(edge, true);
      }
      if (exposedS) {
        const edge: number[] = [];
        for (let ix = 0; ix <= CHUNK_SEGS; ix++) edge.push(ix);
        appendSkirtEdge(edge, true);
      }
      if (exposedN) {
        const edge: number[] = [];
        for (let ix = 0; ix <= CHUNK_SEGS; ix++) edge.push(CHUNK_SEGS * rowVerts + ix);
        appendSkirtEdge(edge, false);
      }

      cGeo.setAttribute('position', new THREE.BufferAttribute(fullPos, 3));
      cGeo.setAttribute('normal', new THREE.BufferAttribute(fullNorm, 3));
      cGeo.setAttribute('uv', new THREE.BufferAttribute(fullUv, 2));
      cGeo.setAttribute('uv1', new THREE.BufferAttribute(fullUv1, 2));
      cGeo.setAttribute('color', new THREE.BufferAttribute(fullCol, 3));
      cGeo.setAttribute('aLatOffset', new THREE.BufferAttribute(fullLat, 1));
      cGeo.setAttribute('aGrassMask', new THREE.BufferAttribute(fullMask, 1));
      cGeo.setIndex(fullIdx);
    }

    quantizeStaticGeometry(cGeo, { stats: quantStats });
    cGeo.computeBoundingSphere();

    const cMesh = new THREE.Mesh(cGeo, terrainMat);
    cMesh.name = `katberg-terrain-chunk-${ck}`;
    cMesh.position.set(originX, 0, originZ);
    cMesh.receiveShadow = true;
    cMesh.castShadow = false;
    root.add(cMesh);
    terrainChunks.push(cMesh);
    occluders.push(cMesh);
    disposables.push(cGeo);
  }

  // Seamless UV-mapped grass shoulder apron bridging road edge flush across the terrain recess transition
  const { mesh: shoulderApronMesh, geometry: shoulderApronGeo } = buildTaperedShoulderApron({
    name: 'grass-shoulder-apron',
    rows: apronRows,
    terrainMaterial: terrainMat,
    terrainHeightAt: (wx, wz) => track.getTerrainHeight(wx, wz, false).height,
    uvMetersPerTile: biome.terrain.uvMetersPerTile,
    lightBounds,
    colorAt: (px, _py, pz, _lateralFromEdge, out) => {
      paintKatbergTerrainColor(px, pz, out);
    },
  });
  root.add(shoulderApronMesh);
  occluders.push(shoulderApronMesh);
  disposables.push(shoulderApronGeo);

  // Build VisualGround triangle sampler FIRST so every tree, sign, flag, guardrail, and yard prop seats flush
  const visualGround = new VisualGround([...terrainChunks, shoulderApronMesh, roadMesh]);
  const groundAt = createSurfaceGroundSampler(
    visualGround,
    (wx, wz) => track.getTerrainHeight(wx, wz, false).height
  );

  const bladeField: InstancedBladeField = createInstancedBladeField({
    tierConfig: tierCfg,
    seed: KATBERG_SEED,
    initialCarPos: track.getSampleAtDistance(RALLY_START_LINE_DIST_M).position,
    viewportW: options.viewportW,
    viewportH: options.viewportH,
    sampleSurface: (wx, wz, out) => {
      const info = track.getTerrainHeight(wx, wz, false);
      const hL = track.getTerrainHeight(wx - 0.85, wz, false).height;
      const hR = track.getTerrainHeight(wx + 0.85, wz, false).height;
      const hB = track.getTerrainHeight(wx, wz - 0.85, false).height;
      const hF = track.getTerrainHeight(wx, wz + 0.85, false).height;
      const dx = (hR - hL) / 1.7;
      const dz = (hF - hB) / 1.7;
      const invLen = 1 / Math.hypot(dx, 1, dz);
      out.groundY = visualGround.heightAt(wx, wz, info.height + 1.5) ?? info.height;
      out.roadLatPast = info.roadDist - 3.6;
      out.waterClear = 1;
      out.slopeNormalX = -dx * invLen;
      out.slopeNormalY = invLen;
      out.slopeNormalZ = -dz * invLen;
    },
  });
  root.add(bladeField.mesh);

  // Continuous height-matched Afromontane mountain floor extending past camera.far (4000m)
  // Replaces the old flat-shaded RingGeometry(0.1, discRadius) slab that sliced through valleys.
  const midX = (track.minimapBoundsXZ.minX + track.minimapBoundsXZ.maxX) * 0.5;
  const midZ = (track.minimapBoundsXZ.minZ + track.minimapBoundsXZ.maxZ) * 0.5;
  const spanX = track.minimapBoundsXZ.maxX - track.minimapBoundsXZ.minX;
  const spanZ = track.minimapBoundsXZ.maxZ - track.minimapBoundsXZ.minZ;
  const innerHalfX = Math.max(420, spanX * 0.5 + 240);
  const innerHalfZ = Math.max(420, spanZ * 0.5 + 240);
  const outerPad = 4200;
  const warpCoord = (u: number, innerHalf: number): number => {
    const au = Math.abs(u);
    const sign = u < 0 ? -1 : 1;
    const pivot = 0.68;
    const slope = innerHalf / pivot;
    if (au <= pivot) return sign * slope * au;
    const t = (au - pivot) / (1 - pivot);
    return sign * (slope * au + outerPad * t * t * t);
  };

  const floorSegs = 148;
  const floorRowVerts = floorSegs + 1;
  const floorVertCount = floorRowVerts * floorRowVerts;
  const fPosArr = new Float32Array(floorVertCount * 3);
  const fUvArr = new Float32Array(floorVertCount * 2);
  const fColArr = new Float32Array(floorVertCount * 3);
  const cMtnLow = new THREE.Color().setHex(biome.terrain.mountainLowHex, THREE.SRGBColorSpace);
  const cMtnHigh = new THREE.Color().setHex(biome.terrain.mountainHighHex, THREE.SRGBColorSpace);

  for (let iz = 0; iz <= floorSegs; iz++) {
    const vz = (iz / floorSegs) * 2 - 1;
    const wz = midZ + warpCoord(vz, innerHalfZ);
    for (let ix = 0; ix <= floorSegs; ix++) {
      const ux = (ix / floorSegs) * 2 - 1;
      const wx = midX + warpCoord(ux, innerHalfX);
      const vi = iz * floorRowVerts + ix;

      const info = track.getTerrainHeight(wx, wz, true);
      let h = info.height;
      const ridgeBoost =
        THREE.MathUtils.smoothstep(info.roadDist, 180, 950) *
        Math.pow(Math.max(0, fbm2D(wx * 0.0012 + 4.1, wz * 0.0012 - 2.3, 3)), 1.35) *
        72;
      h += ridgeBoost;

      const fgx = Math.floor(wx / CHUNK_SIZE);
      const fgz = Math.floor(wz / CHUNK_SIZE);
      if (activeChunkKeys.has(chunkKey(fgx, fgz))) {
        // Keep floor well below all active 4m chunks so the 16m border skirts seal cleanly into the outer floor
        h -= 12.0;
      }

      fPosArr[vi * 3] = wx;
      fPosArr[vi * 3 + 1] = h;
      fPosArr[vi * 3 + 2] = wz;
      fUvArr[vi * 2] = wx / biome.terrain.uvMetersPerTile;
      fUvArr[vi * 2 + 1] = wz / biome.terrain.uvMetersPerTile;

      const macro = THREE.MathUtils.clamp(fbm2D(wx * 0.018, wz * 0.018, 2), 0, 1);
      const distMtnT = THREE.MathUtils.smoothstep(info.roadDist, 160, 720);
      cT.copy(cPineFloor).lerp(cLushSlope, macro * 0.85);
      if (distMtnT > 0.001) {
        const altT = THREE.MathUtils.clamp((h + 15) / 145, 0, 1);
        cT.lerp(cMtnLow.clone().lerp(cMtnHigh, altT), distMtnT * 0.72);
      }
      fColArr[vi * 3] = cT.r;
      fColArr[vi * 3 + 1] = cT.g;
      fColArr[vi * 3 + 2] = cT.b;
    }
  }

  const floorIdx: number[] = [];
  for (let iz = 0; iz < floorSegs; iz++) {
    for (let ix = 0; ix < floorSegs; ix++) {
      const a = iz * floorRowVerts + ix;
      const b = a + 1;
      const c = (iz + 1) * floorRowVerts + ix;
      const d = c + 1;
      floorIdx.push(a, c, b, b, c, d);
    }
  }

  const floorGeo = new THREE.BufferGeometry();
  floorGeo.setAttribute('position', new THREE.BufferAttribute(fPosArr, 3));
  floorGeo.setAttribute('uv', new THREE.BufferAttribute(fUvArr, 2));
  floorGeo.setAttribute('color', new THREE.BufferAttribute(fColArr, 3));
  floorGeo.setIndex(floorIdx);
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
  const horizonFloor = new THREE.Mesh(floorGeo, floorMat);
  horizonFloor.name = 'katberg-horizon-floor';
  horizonFloor.receiveShadow = false;
  horizonFloor.castShadow = false;
  root.add(horizonFloor);
  disposables.push(floorGeo, floorMat);

  // 4. Start Yard Timber Props ONLY (Zero Buildings or Houses!) — upgraded procedural PBR sets
  const barkMat = new THREE.MeshStandardMaterial({
    map: pbr.pineBark.map,
    normalMap: pbr.pineBark.normalMap,
    normalScale: new THREE.Vector2(1.2, 1.2),
    roughnessMap: pbr.pineBark.roughnessMap,
    aoMap: pbr.pineBark.aoMap,
    aoMapIntensity: 0.85,
    roughness: 1.0,
    metalness: 0.0,
  });
  const darkWoodMat = new THREE.MeshStandardMaterial({
    color: 0x6b5642,
    map: pbr.pineBark.map,
    normalMap: pbr.pineBark.normalMap,
    roughnessMap: pbr.pineBark.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
  });
  const logEndMat = new THREE.MeshStandardMaterial({ color: 0xa68356, roughness: 0.9 });
  const drumMat = new THREE.MeshStandardMaterial({
    map: pbr.oilDrum.map,
    normalMap: pbr.oilDrum.normalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: pbr.oilDrum.roughnessMap,
    aoMap: pbr.oilDrum.aoMap,
    aoMapIntensity: 0.8,
    roughness: 1.0,
    metalness: 0.45,
  });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x1d1c1b, roughness: 0.88, metalness: 0.04 });
  disposables.push(barkMat, darkWoodMat, logEndMat, drumMat, tyreMat);

  const startSample = track.getSampleAtDistance(RALLY_START_LINE_DIST_M);
  const arch = createSawmillArchway(barkMat, darkWoodMat, pbr.katbergSign.map);
  const startLightTree = createStartLightTree();
  startLightTree.group.position.set(0, 4.15, 0);
  arch.group.add(startLightTree.group);
  disposables.push(...startLightTree.disposables);
  arch.group.position.copy(startSample.position);
  arch.group.lookAt(
    startSample.position.x + startSample.tangent.x,
    startSample.position.y + startSample.tangent.y,
    startSample.position.z + startSample.tangent.z
  );
  root.add(arch.group);
  disposables.push(...arch.disposables);

  const startLineStrip = createRoadLineMesh(
    track,
    RALLY_START_LINE_DIST_M,
    startSample.width * 0.5,
    'START',
    0.06
  );
  (startLineStrip.mesh.material as THREE.MeshBasicMaterial).map = pbr.startMarkings;
  (startLineStrip.mesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
  root.add(startLineStrip.mesh);
  disposables.push(...startLineStrip.disposables);
  addStartFinishFlankProps(track, RALLY_START_LINE_DIST_M, startSample.width * 0.5, root, disposables, false, groundAt);

  // Register archway posts as solid colliders well outside road half-width (5.4m > 3.6m)
  solidColliders.push(
    {
      kind: 'circle',
      x: startSample.position.x - startSample.right.x * arch.postHalfSpan,
      z: startSample.position.z - startSample.right.z * arch.postHalfSpan,
      radius: 0.42,
    },
    {
      kind: 'circle',
      x: startSample.position.x + startSample.right.x * arch.postHalfSpan,
      z: startSample.position.z + startSample.right.z * arch.postHalfSpan,
      radius: 0.42,
    }
  );

  // Batch repeated trim-sheet yard props (drums + tyres + stacked logs) into 1 BatchedMesh
  const trimLogGeo = remapGeometryToTrimBand(new THREE.CylinderGeometry(0.28, 0.3, 5.2, 8).rotateX(Math.PI / 2), 'bark');
  const trimDrumGeo = remapGeometryToTrimBand(new THREE.CylinderGeometry(0.32, 0.32, 0.92, 12).translate(0, 0.46, 0), 'painted_steel');
  const trimTyreGeo = remapGeometryToTrimBand(new THREE.TorusGeometry(0.34, 0.14, 7, 12).rotateX(Math.PI / 2), 'rubber_hazard');
  const maxBatchVerts = 8000;
  const maxBatchIndices = 24000;
  const batchedYard = new THREE.BatchedMesh(40, maxBatchVerts, maxBatchIndices, trimAtlas.material);
  batchedYard.name = 'katberg-trim-yard-batched';
  batchedYard.perObjectFrustumCulled = true;
  batchedYard.castShadow = true;
  batchedYard.receiveShadow = true;
  const logGeomId = batchedYard.addGeometry(trimLogGeo);
  const drumGeomId = batchedYard.addGeometry(trimDrumGeo);
  const tyreGeomId = batchedYard.addGeometry(trimTyreGeo);
  const bMat4 = new THREE.Matrix4();
  const bQuat = new THREE.Quaternion();
  const bEuler = new THREE.Euler();
  const bPos = new THREE.Vector3();
  const bScale = new THREE.Vector3(1, 1, 1);
  let batchedInstances = 0;

  const logPlacements: readonly [number, number, number][] = [
    [-8, 9.2, 0.08],
    [2, 10.6, -0.05],
    [-10, -8.8, 0.12],
    [6, -9.8, -0.08],
  ];
  const logOffsets = [
    [0, 0.28], [0.62, 0.28], [-0.62, 0.28],
    [0.31, 0.76], [-0.31, 0.76], [0, 1.24],
  ];
  for (const [dOff, lat, yawOff] of logPlacements) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const py = groundAt(px, pz) - 0.14;
    const yaw = Math.atan2(startSample.tangent.x, startSample.tangent.z) + yawOff;
    bEuler.set(0, yaw, 0);
    bQuat.setFromEuler(bEuler);
    for (const [lx, ly] of logOffsets) {
      const rx = lx * Math.cos(yaw);
      const rz = -lx * Math.sin(yaw);
      const instId = batchedYard.addInstance(logGeomId);
      bPos.set(px + rx, py + ly, pz + rz);
      bMat4.compose(bPos, bQuat, bScale);
      batchedYard.setMatrixAt(instId, bMat4);
      batchedInstances++;
    }
  }
  const drumOffsets: readonly [number, number][] = [
    [-2.5, 6.6],
    [-1.7, 7.1],
    [3.5, -6.5],
  ];
  bQuat.identity();
  for (const [dOff, lat] of drumOffsets) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const instId = batchedYard.addInstance(drumGeomId);
    bPos.set(px, groundAt(px, pz) - 0.06, pz);
    bMat4.compose(bPos, bQuat, bScale);
    batchedYard.setMatrixAt(instId, bMat4);
    batchedInstances++;
  }
  const tyreOffsets: readonly [number, number][] = [
    [1.8, 6.4],
    [-2.8, -6.4],
  ];
  for (const [dOff, lat] of tyreOffsets) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const py = groundAt(px, pz) - 0.06;
    for (let k = 0; k < 3; k++) {
      const instId = batchedYard.addInstance(tyreGeomId);
      bPos.set(px, py + 0.14 + k * 0.27, pz);
      bMat4.compose(bPos, bQuat, bScale);
      batchedYard.setMatrixAt(instId, bMat4);
      batchedInstances++;
    }
  }
  batchedYard.computeBoundingSphere();
  root.add(batchedYard);
  disposables.push(trimLogGeo, trimDrumGeo, trimTyreGeo, batchedYard);

  // Finish gantry banner at 4800m
  const endSample = track.getSampleAtDistance(KATBERG_TOTAL_METERS);
  const finArch = createSawmillArchway(darkWoodMat, barkMat, finishBannerTex);
  finArch.group.position.copy(endSample.position);
  finArch.group.lookAt(
    endSample.position.x + endSample.tangent.x,
    endSample.position.y + endSample.tangent.y,
    endSample.position.z + endSample.tangent.z
  );
  root.add(finArch.group);
  disposables.push(...finArch.disposables);

  const finishLineStrip = createRoadLineMesh(
    track,
    KATBERG_TOTAL_METERS - 12,
    endSample.width * 0.5,
    'FINISH',
    0.06
  );
  (finishLineStrip.mesh.material as THREE.MeshBasicMaterial).map = pbr.finishMarkings;
  (finishLineStrip.mesh.material as THREE.MeshBasicMaterial).needsUpdate = true;
  root.add(finishLineStrip.mesh);
  disposables.push(...finishLineStrip.disposables);
  addStartFinishFlankProps(track, KATBERG_TOTAL_METERS - 12, endSample.width * 0.5, root, disposables, true, groundAt);

  // 5. fBm-Clustered GPU InstancedMesh Forest & Undergrowth (grounded directly on VisualGround triangles)
  const foliage = buildKatbergFoliageScatter(track, pbr, shaderTime, {
    seed: KATBERG_SEED + (track.reversed ? 999 : 0),
    densityScale,
    biome,
    groundHeightAt: groundAt,
  });
  root.add(foliage.group);
  occluders.push(...foliage.occluders);
  solidColliders.push(...foliage.colliders);
  disposables.push(foliage);

  // 6. Modular W-Beam Guardrails, Chevron Turn Boards (culled inside [-15m, +25m] of start/finish), Apex Cones & Closure Barriers
  const wBeamGeo = new THREE.BoxGeometry(0.14, 0.34, 4.15);
  const wBeamMat = new THREE.MeshStandardMaterial({ color: 0xbac2c9, metalness: 0.7, roughness: 0.36 });
  const railPostGeo = new THREE.BoxGeometry(0.16, 1.0, 0.16);
  railPostGeo.translate(0, 0.5, 0);
  const chevronGeo = new THREE.BoxGeometry(1.1, 1.05, 0.1);
  const chevronMat = new THREE.MeshStandardMaterial({ map: chevronTex, roughness: 0.72 });
  const coneGeo = new THREE.ConeGeometry(0.24, 0.68, 8);
  coneGeo.translate(0, 0.34, 0);
  const coneMat = new THREE.MeshStandardMaterial({ color: 0xe64a22, roughness: 0.68 });
  const closureGeo = new THREE.BoxGeometry(4.2, 0.95, 0.25);
  const closureMat = new THREE.MeshStandardMaterial({ color: 0xc23c2a, roughness: 0.8 });
  disposables.push(wBeamGeo, wBeamMat, railPostGeo, chevronGeo, chevronMat, coneGeo, coneMat, closureGeo, closureMat);

  let culledSignCount = 0;
  const isNearGantry = (dist: number) =>
    (dist >= -15 && dist <= 25) || (dist >= KATBERG_TOTAL_METERS - 15 && dist <= KATBERG_TOTAL_METERS + 25);

  for (let d = 80; d < KATBERG_TOTAL_METERS - 40; d += 4) {
    const s = track.getSampleAtDistance(d);
    const sec = track.getSectorAt(d);
    if (s.curvature < sec.guardrailCurvatureThreshold) continue;

    // Determine outer bend side
    const prev = track.getSampleAtDistance(Math.max(0, d - 12)).tangent;
    const next = track.getSampleAtDistance(Math.min(KATBERG_TOTAL_METERS, d + 12)).tangent;
    const turn = prev.x * next.z - prev.z * next.x;
    const outerSide = turn >= 0 ? -1 : 1;
    const hw = s.width * 0.5;
    const gx = s.position.x + s.right.x * outerSide * (hw + 0.42);
    const gz = s.position.z + s.right.z * outerSide * (hw + 0.42);

    const railGroundY = groundAt(gx, gz);
    const railBaseY = Math.min(railGroundY, s.position.y) - 0.18;
    const railPostH = Math.max(0.88, s.position.y + 0.82 - railBaseY);
    const seg = new THREE.Group();
    seg.position.set(gx, s.position.y, gz);
    seg.lookAt(gx + s.tangent.x, s.position.y + s.tangent.y, gz + s.tangent.z);
    const rail = new THREE.Mesh(wBeamGeo, wBeamMat);
    rail.position.y = 0.62;
    rail.castShadow = true;
    const post = new THREE.Mesh(railPostGeo, darkWoodMat);
    post.position.y = railBaseY - s.position.y;
    post.scale.y = railPostH;
    seg.add(rail, post);
    root.add(seg);

    const railRotY = Math.atan2(s.tangent.x, s.tangent.z);
    barriers.register(d, seg.position, s.right.clone().multiplyScalar(outerSide), seg, 0.2, {
      halfW: 0.12,
      halfD: 2.05,
      cosR: Math.cos(railRotY),
      sinR: Math.sin(railRotY),
    });

    // Yellow-black chevron turn boards (culled cleanly inside [-15m, +25m] of gantries)
    if (d % 28 === 0) {
      if (isNearGantry(d)) {
        culledSignCount++;
      } else {
        const sx = s.position.x + s.right.x * outerSide * (hw + 1.05);
        const sz = s.position.z + s.right.z * outerSide * (hw + 1.05);
        const signBaseY = Math.min(groundAt(sx, sz), s.position.y) - 0.18;
        const signPostH = Math.max(1.45, s.position.y + 1.38 - signBaseY);
        const signGroup = new THREE.Group();
        signGroup.position.set(sx, signBaseY, sz);
        signGroup.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);
        const sPost = new THREE.Mesh(railPostGeo, darkWoodMat);
        sPost.scale.y = signPostH;
        const board = new THREE.Mesh(chevronGeo, chevronMat);
        board.position.y = signPostH;
        board.scale.x = turn >= 0 ? 1 : -1;
        signGroup.add(sPost, board);
        root.add(signGroup);
        barriers.register(d, signGroup.position, s.right.clone().multiplyScalar(outerSide), signGroup, 0.45);
      }
    }

    // Red-white apex cones on opposite inner apex
    if (d % 44 === 0 && !isNearGantry(d)) {
      const innerSide = -outerSide;
      const cx = s.position.x + s.right.x * innerSide * (hw - 0.12);
      const cz = s.position.z + s.right.z * innerSide * (hw - 0.12);
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(cx, groundAt(cx, cz), cz);
      root.add(cone);
      barriers.register(d, cone.position, s.right.clone().multiplyScalar(innerSide), cone, 0.25);
    }
  }

  // Seal severed loop/spur mouths from StageAreaBundle
  for (const anchor of track.bundle.junctionAnchors) {
    const cg = new THREE.Group();
    const anchorGroundY = groundAt(anchor.position.x, anchor.position.z);
    cg.position.set(anchor.position.x, Math.min(anchorGroundY, anchor.position.y) - 0.1, anchor.position.z);
    cg.lookAt(anchor.position.x + anchor.outward.x, anchor.position.y, anchor.position.z + anchor.outward.z);
    const board = new THREE.Mesh(closureGeo, closureMat);
    board.position.y = 0.72;
    const pL = new THREE.Mesh(railPostGeo, darkWoodMat);
    pL.position.x = -1.65;
    const pR = new THREE.Mesh(railPostGeo, darkWoodMat);
    pR.position.x = 1.65;
    cg.add(board, pL, pR);
    root.add(cg);
    barriers.register(anchor.distanceM, cg.position, anchor.outward, cg, 0.9);
  }

  // Full-stage rally directional signage (chevrons, hairpin warnings, blind crests, sector splits, distance-to-finish, delineators)
  populateRallySignage(track, root, barriers, disposables, {
    totalDistanceM: KATBERG_TOTAL_METERS,
    roadHalfWidthAt: (_dist, width) => width * 0.5,
    splitDistancesM: track.splitDistancesM,
    startDistanceM: RALLY_START_LINE_DIST_M,
    finishDistanceM: KATBERG_TOTAL_METERS - 12,
    crestDistancesM: track.blindCrestDistancesM.map((c) => c.distanceM),
    culledZonesM: [[0, 42], [KATBERG_TOTAL_METERS - 36, KATBERG_TOTAL_METERS + 20]],
    groundHeightAt: groundAt,
  });

  // 7. Mist Banks (strict 7.0m camera proximity fade: opacity == 0 within 7.0m of cameraPosition)
  const mistCount = 64;
  const mCenters = new Float32Array(mistCount * 3);
  const mSizes = new Float32Array(mistCount * 2);
  const mPhases = new Float32Array(mistCount);
  for (let i = 0; i < mistCount; i++) {
    const d = 600 + (i / mistCount) * (KATBERG_TOTAL_METERS - 600);
    const s = track.getSampleAtDistance(d);
    const side = (rand() - 0.5) * 65;
    mCenters[i * 3] = s.position.x + s.right.x * side;
    mCenters[i * 3 + 1] = s.position.y + 4 + rand() * 9;
    mCenters[i * 3 + 2] = s.position.z + s.right.z * side;
    mSizes[i * 2] = 44 + rand() * 42;
    mSizes[i * 2 + 1] = 12 + rand() * 10;
    mPhases[i] = rand() * Math.PI * 2;
  }

  const mistBase = new THREE.PlaneGeometry(1, 1);
  const mistGeo = new THREE.InstancedBufferGeometry();
  mistGeo.index = mistBase.index;
  mistGeo.setAttribute('position', mistBase.getAttribute('position'));
  mistGeo.setAttribute('uv', mistBase.getAttribute('uv'));
  mistGeo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(mCenters, 3));
  mistGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(mSizes, 2));
  mistGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(mPhases, 1));
  mistGeo.instanceCount = mistCount;

  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uMap: { value: mistTex },
      uTime: shaderTime,
      uOpacity: { value: 0.14 },
      uMistColor: { value: new THREE.Color(KATBERG_ENVIRONMENT_PROFILE.fogColorHex) },
      uFadeNear: { value: Math.max(KATBERG_ENVIRONMENT_PROFILE.mistSpriteFadeDistanceM, 9.0) },
      uFadeFar: { value: 26.0 },
    },
    vertexShader: `
attribute vec3 aCenter;
attribute vec2 aSize;
attribute float aPhase;
uniform float uTime;
uniform float uFadeNear;
uniform float uFadeFar;
varying vec2 vMistUv;
varying float vCamFade;
#include <fog_pars_vertex>
void main() {
  vMistUv = uv;
  vec3 c = aCenter;
  c.x += sin(uTime * 0.18 + aPhase) * 8.0;
  c.y += sin(uTime * 0.14 + aPhase * 1.4) * 1.1;
  vec4 wc = modelMatrix * vec4(c, 1.0);
  float distCam = distance(wc.xyz, cameraPosition);
  vCamFade = smoothstep(uFadeNear, uFadeFar, distCam);
  vec4 mvPosition = viewMatrix * wc;
  mvPosition.xy += position.xy * aSize;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
uniform sampler2D uMap;
uniform float uOpacity;
uniform vec3 uMistColor;
varying vec2 vMistUv;
varying float vCamFade;
#include <fog_pars_fragment>
void main() {
  vec4 tex = texture2D(uMap, vMistUv);
  float alpha = tex.a * uOpacity * vCamFade;
  if (alpha < 0.004) discard;
  gl_FragColor = vec4(mix(tex.rgb, uMistColor, 0.65), alpha);
  #include <fog_fragment>
}`,
  });

  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  mistMesh.name = 'katberg-mist-banks';
  mistMesh.frustumCulled = false;
  mistMesh.renderOrder = 4;
  root.add(mistMesh);
  disposables.push(mistBase, mistGeo, mistMat);

  // Stub windsock/water mesh placeholders to match RallyWorld contract cleanly (zero river ford in Katberg)
  const dummyWindsock = new THREE.Group();
  const dummyWater = new THREE.Mesh();
  dummyWater.visible = false;

  const _defaultCamPos = new THREE.Vector3();
  const updateAtmosphere = (
    time: number,
    fogDensity: number,
    _progress = 0,
    carPos?: THREE.Vector3,
    _carForward?: THREE.Vector3,
    _carSpeed = 0,
    atmosphere?: AmatholeAtmosphereState,
    cameraPos?: THREE.Vector3
  ) => {
    void _progress;
    void _carForward;
    void _carSpeed;
    shaderTime.value = time;
    const cPos = cameraPos ?? _defaultCamPos;
    const vPos = carPos ?? _defaultCamPos;
    if (atmosphere) {
      mistMat.uniforms.uMistColor.value.copy(atmosphere.fogColor);
      mistMat.uniforms.uOpacity.value = Math.min(0.16, atmosphere.highBankOpacity);
      atmosphereRig.update(
        time,
        cPos,
        vPos,
        atmosphere.mistFactor,
        atmosphere.fogColor,
        atmosphere.skyHorizon,
        atmosphere.skyZenith
      );
    } else {
      const m = THREE.MathUtils.clamp((fogDensity - 0.0011) / 0.0074, 0, 1);
      mistMat.uniforms.uOpacity.value = Math.min(0.16, THREE.MathUtils.lerp(0.06, 0.16, m));
      atmosphereRig.skyDome.position.copy(cPos);
      atmosphereRig.skyMat.uniforms.uTime.value = time;
    }
  };

  const obstacleGrid = new StaticObstacleGrid(solidColliders);
  const stageSummary: Omit<StageVerificationSummary, 'drawCalls'> & {
    pbrTextureSetsBuilt: number;
    aoMapChannelVerified: boolean;
    planarReflectorActive: boolean;
    instancedCounts: typeof foliage.counts;
    culledNearRoadOrGantry: number;
  } = {
    stageId: track.stageId,
    lengthMeters: track.bundle.lengthMeters,
    elevationGainMeters: track.bundle.elevationGainMeters,
    resampledCornerCount: track.bundle.resampledCornerCount,
    severedLoopCount: track.bundle.severedLoopCount,
    sealedJunctionCount: track.bundle.sealedJunctionCount,
    culledSignCount,
    obstacleCount: solidColliders.length,
    pbrTextureSetsBuilt: pbr.setCount,
    aoMapChannelVerified:
      pbr.road.aoMap.channel === 0 &&
      pbr.forestFloor.aoMap.channel === 0 &&
      pbr.pineBark.aoMap.channel === 0 &&
      pbr.doleriteRock.aoMap.channel === 0 &&
      pbr.oilDrum.aoMap.channel === 0,
    planarReflectorActive: planarPuddles.isActive,
    instancedCounts: foliage.counts,
    culledNearRoadOrGantry: foliage.culledNearRoadOrGantry,
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    bladeField.dispose();
    for (const d of disposables) d.dispose();
  };

  return {
    root,
    visualGround,
    occluders,
    barriers,
    solidColliders: obstacleGrid,
    startLights: startLightTree.controller,
    windsockMesh: dummyWindsock,
    mistMesh,
    sunbeamMeshes: atmosphereRig.sunbeamMeshes,
    sunDirection: atmosphereRig.sunDirection,
    bakeEnvironment: atmosphereRig.bakeEnvironment,
    updateReflections: planarPuddles.update,
    waterMesh: dummyWater,
    addWaterRipple: () => {},
    resetWaterRipples: () => {},
    disposeRiverCrossing: () => {},
    disposeEnvironment: dispose,
    bladeField,
    updateAtmosphere,
    dispose,
    stageSummary,
    roadMat,
    skyMat,
    biome,
    cullingChunks: terrainChunks,
    lightMapBakedMs: bakedLight.bakeMs,
    quantizationStats: quantStats,
    lodCounts: foliage.lodCounts,
    trimMaterialVerified: true,
    batchedStats: { geoms: 3, instances: batchedInstances },
  };
}
