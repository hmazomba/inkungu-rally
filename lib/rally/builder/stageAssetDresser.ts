import * as THREE from 'three';
import { DestructibleBarrierSystem } from '../barriers';
import { StaticObstacleGrid } from '../obstacles';
import { applyFoliageWindShader, SolidCollider } from '../worldBuilder';
import { createStratifiedCliffBlock } from '../stages/katbergWorldBuilder';
import {
  addStartFinishFlankProps,
  createRallyBannerTexture,
  createRoadLineMesh,
  createStartLightTree,
  createWarningSignTexture,
  populateRallySignage,
  RALLY_START_LINE_DIST_M,
  StartLightsController,
} from '../rallySignage';
import {
  HOGSBACK_WORLD_BUNDLE,
  nearestWaterwayInfo,
} from '../hogsbackWorldBundle';
import { CustomStageTrack, sampleLandcoverAt } from './customStageTrack';
import { AssetDensity, STYLE_PRESETS } from './customStageStore';
import { ConditionedSample } from './rallySplineConditioner';

export interface DressedAssetCounts {
  guardrails: number;
  chevrons: number;
  cones: number;
  bales: number;
  logPiles: number;
  drums: number;
  tires: number;
  conifers: number;
  broadleaf: number;
  poplars: number;
  reeds: number;
  pinnedTrees: number;
  grassTufts: number;
  crags: number;
  boulders: number;
  fences: number;
  bridgeParapets: number;
  roadClosedBarriers: number;
  transitionSigns: number;
  fords: number;
}

export interface BuildVerificationSummary {
  stageName: string;
  autoStageName: string;
  rawLengthM: number;
  conditionedLengthM: number;
  rawCornerCount: number;
  smoothedCornerCount: number;
  severedLoopCount: number;
  sealedJunctionCount: number;
  culledSignCount: number;
  riverCrossingsHit: number;
  bridgesCrossed: number;
  clearZoneMeters: number;
  ingestStats: {
    buildingsRendered: 0;
    excludedBuildings: number;
    excludedAmenities: number;
    excludedDroppedHighways: number;
    forestPolys: number;
    woodPolys: number;
    waterways: number;
    cliffs: number;
    pinnedTrees: number;
    guardRailLines: number;
    detectedFords: number;
    detectedBridges: number;
  };
  dressedAssetCounts: DressedAssetCounts;
  maxGradeAfterSmooth: number;
  drawCallsEstimate: number;
}

export interface CustomStageWorldHandles {
  root: THREE.Group;
  barriers: DestructibleBarrierSystem;
  solidColliders: StaticObstacleGrid;
  occluders: THREE.Object3D[];
  startLights: StartLightsController;
  skyDome: THREE.Mesh;
  skyMat: THREE.ShaderMaterial;
  roadMaterial: THREE.MeshStandardMaterial;
  summary: BuildVerificationSummary;
  updateDynamic: (timeSec: number, cameraPos: THREE.Vector3) => void;
  updateAtmosphere: (
    timeSec: number,
    fogDensity: number,
    windPhase: number,
    carPos: THREE.Vector3,
    carFwd: THREE.Vector3,
    carSpeed: number,
    atmosphere: unknown
  ) => void;
  addWaterRipple: (x: number, z: number, intensity: number) => void;
  resetWaterRipples: () => void;
  disposeEnvironment: () => void;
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

function makeStripeTexture(a: string, b: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  for (let i = -2; i < 12; i++) {
    ctx.fillStyle = i % 2 === 0 ? a : b;
    ctx.beginPath();
    ctx.moveTo(i * 32, 0);
    ctx.lineTo(i * 32 + 24, 0);
    ctx.lineTo(i * 32 + 4, 64);
    ctx.lineTo(i * 32 - 20, 64);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeRoadClosedTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.fillStyle = '#c83228';
  ctx.fillRect(0, 0, 512, 128);
  ctx.fillStyle = '#f8fafc';
  for (let i = -1; i < 10; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 64, 0);
    ctx.lineTo(i * 64 + 32, 0);
    ctx.lineTo(i * 64 + 12, 128);
    ctx.lineTo(i * 64 - 20, 128);
    ctx.closePath();
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(24,20,18,0.88)';
  ctx.fillRect(58, 28, 396, 72);
  ctx.fillStyle = '#f8fafc';
  ctx.font = '900 44px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ROAD CLOSED', 256, 65);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDensityFactor(density: AssetDensity): number {
  return density === 'minimal' ? 0.55 : density === 'wrc' ? 1.35 : 1.0;
}

function createConiferGeometry(): THREE.BufferGeometry {
  // Base-pivoted 3-tier conifer silhouette merged manually (min.y === 0)
  const parts: { pos: Float32Array; norm: Float32Array; col: Float32Array }[] = [];
  const tiers: { y: number; r: number; h: number; c: [number, number, number] }[] = [
    { y: 1.5, r: 2.35, h: 4.2, c: [0.11, 0.28, 0.14] },
    { y: 4.1, r: 1.85, h: 3.8, c: [0.13, 0.34, 0.16] },
    { y: 6.4, r: 1.25, h: 3.3, c: [0.17, 0.39, 0.19] },
  ];
  const trunk = new THREE.CylinderGeometry(0.18, 0.28, 2.2, 6);
  trunk.translate(0, 1.1, 0);
  const trunkNI = trunk.toNonIndexed();
  trunkNI.computeVertexNormals();
  const tPos = trunkNI.getAttribute('position').array as Float32Array;
  const tNorm = trunkNI.getAttribute('normal').array as Float32Array;
  const tCol = new Float32Array(tPos.length);
  for (let i = 0; i < tPos.length; i += 3) {
    tCol[i] = 0.24;
    tCol[i + 1] = 0.16;
    tCol[i + 2] = 0.1;
  }
  parts.push({ pos: tPos, norm: tNorm, col: tCol });

  for (const tier of tiers) {
    const cone = new THREE.ConeGeometry(tier.r, tier.h, 7);
    cone.translate(0, tier.y + tier.h * 0.5, 0);
    const ni = cone.toNonIndexed();
    ni.computeVertexNormals();
    const pos = ni.getAttribute('position').array as Float32Array;
    const norm = ni.getAttribute('normal').array as Float32Array;
    const col = new Float32Array(pos.length);
    for (let i = 0; i < pos.length; i += 3) {
      col[i] = tier.c[0];
      col[i + 1] = tier.c[1];
      col[i + 2] = tier.c[2];
    }
    parts.push({ pos, norm, col });
    cone.dispose();
  }
  trunk.dispose();

  const totalLen = parts.reduce((acc, p) => acc + p.pos.length, 0);
  const outPos = new Float32Array(totalLen);
  const outNorm = new Float32Array(totalLen);
  const outCol = new Float32Array(totalLen);
  let off = 0;
  for (const p of parts) {
    outPos.set(p.pos, off);
    outNorm.set(p.norm, off);
    outCol.set(p.col, off);
    off += p.pos.length;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  return merged;
}

function createBroadleafGeometry(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.18, 0.3, 3.0, 6);
  trunk.translate(0, 1.5, 0);
  const crown = new THREE.DodecahedronGeometry(2.3, 0);
  crown.scale(1.15, 0.92, 1.05);
  crown.translate(0, 4.1, 0);

  const tNI = trunk.toNonIndexed();
  tNI.computeVertexNormals();
  const cNI = crown.toNonIndexed();
  cNI.computeVertexNormals();
  trunk.dispose();
  crown.dispose();

  const tP = tNI.getAttribute('position').array as Float32Array;
  const tN = tNI.getAttribute('normal').array as Float32Array;
  const cP = cNI.getAttribute('position').array as Float32Array;
  const cN = cNI.getAttribute('normal').array as Float32Array;
  const pos = new Float32Array(tP.length + cP.length);
  const norm = new Float32Array(tN.length + cN.length);
  const col = new Float32Array(pos.length);
  pos.set(tP, 0);
  pos.set(cP, tP.length);
  norm.set(tN, 0);
  norm.set(cN, tN.length);
  for (let i = 0; i < tP.length; i += 3) {
    col[i] = 0.28;
    col[i + 1] = 0.2;
    col[i + 2] = 0.13;
  }
  for (let i = tP.length; i < pos.length; i += 3) {
    col[i] = 0.22;
    col[i + 1] = 0.36;
    col[i + 2] = 0.14;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function createGrassTuftGeometry(): THREE.BufferGeometry {
  // Crossed triple blade tuft pivoting at y = 0
  const pos: number[] = [];
  const norm: number[] = [];
  for (let i = 0; i < 3; i++) {
    const ang = (i * Math.PI) / 3;
    const ca = Math.cos(ang) * 0.22;
    const sa = Math.sin(ang) * 0.22;
    const h = 0.42 + (i % 2) * 0.14;
    pos.push(-ca, 0, -sa, ca, 0, sa, 0, h, 0);
    norm.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  return geo;
}

/** Global-scope GLSL water shader helpers (never nested inside void main()). */
const WATER_VERT = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const WATER_FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uShallowColor;
  uniform vec3 uDeepColor;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  float waterWave(vec2 p, float t) {
    return sin(p.x * 1.9 + t * 2.4) * 0.5 + cos(p.y * 2.3 - t * 1.7) * 0.5;
  }

  void main() {
    float edgeFade = 1.0 - smoothstep(0.32, 0.50, abs(vUv.y - 0.5));
    float rip = waterWave(vWorldPos.xz * 0.85, uTime) * 0.5 + 0.5;
    float glint = pow(max(0.0, rip), 5.0) * 0.35;
    vec3 col = mix(uShallowColor, uDeepColor, clamp(edgeFade, 0.0, 1.0)) + vec3(glint * 0.7, glint * 0.8, glint * 0.85);
    float alpha = clamp(edgeFade * 0.76, 0.0, 0.82);
    gl_FragColor = vec4(col, alpha);
  }
`;

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform float uMist;
  uniform float uCloudAlpha;
  uniform float uTime;
  varying vec3 vDir;

  float skyCloud(vec2 p, float t) {
    return sin(p.x * 2.5 + t * 0.04) * cos(p.y * 2.1 - t * 0.03) * 0.5 + 0.5;
  }

  void main() {
    float h = clamp(vDir.y, 0.0, 1.0);
    vec3 base = mix(uHorizon, uZenith, pow(h, 0.62));
    float cloud = skyCloud(vDir.xz / max(0.25, vDir.y + 0.35), uTime);
    base = mix(base, vec3(0.95, 0.94, 0.92), cloud * uCloudAlpha * (1.0 - smoothstep(0.55, 0.95, h)));
    base = mix(base, uHorizon, uMist * (1.0 - smoothstep(0.0, 0.65, h)));
    gl_FragColor = vec4(base, 1.0);
  }
`;

/**
 * Builds and dresses a complete, zero-building custom OSM rally stage reusing the repo's
 * DestructibleBarrierSystem, StaticObstacleGrid, and rallySignage primitives.
 */
export function buildCustomStageWorld(track: CustomStageTrack): CustomStageWorldHandles {
  const root = new THREE.Group();
  root.name = `CustomStage_${track.recipe.id}`;

  const disposables: { dispose: () => void }[] = [];
  const occluders: THREE.Object3D[] = [];
  const solidColliders: SolidCollider[] = [];
  const barriers = new DestructibleBarrierSystem();

  const density = createDensityFactor(track.recipe.assetDensity);
  const rand = mulberry32(track.recipe.seed || 351048);
  const style = STYLE_PRESETS[track.recipe.stylePreset] ?? STYLE_PRESETS.golden_clay;
  const cond = track.conditioned;
  const samples = cond.samples;

  const counts: DressedAssetCounts = {
    guardrails: 0,
    chevrons: 0,
    cones: 0,
    bales: 0,
    logPiles: 0,
    drums: 0,
    tires: 0,
    conifers: 0,
    broadleaf: 0,
    poplars: 0,
    reeds: 0,
    pinnedTrees: 0,
    grassTufts: 0,
    crags: 0,
    boulders: 0,
    fences: 0,
    bridgeParapets: 0,
    roadClosedBarriers: 0,
    transitionSigns: 0,
    fords: 0,
  };

  // Pre-allocated scratch helpers (zero render-loop allocations)
  const _dummy = new THREE.Object3D();
  const _color = new THREE.Color();

  // ── 1. Synced BackSide Sky Dome ──
  const skyGeo = new THREE.SphereGeometry(2800, 24, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uHorizon: { value: new THREE.Color(style.skyHorizonHex) },
      uZenith: { value: new THREE.Color(style.skyZenithHex) },
      uMist: { value: style.mistPeak * 0.6 },
      uCloudAlpha: { value: 0.22 },
      uTime: { value: 0 },
    },
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.frustumCulled = false;
  root.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // ── 2. Road Ribbon Mesh (single-source conditioned spline + crown + -0.75m skirts) ──
  const ribbonPos: number[] = [];
  const ribbonCol: number[] = [];
  const ribbonUv: number[] = [];
  const ribbonIdx: number[] = [];
  const colTmp = new THREE.Color();
  const colsPerRow = 5; // outerL skirt, edgeL, center, edgeR, outerR skirt

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const hw = s.halfWidth;
    const sinB = Math.sin(s.bankAngle);
    const vBase = s.distanceM / 6.0;

    if (s.isFord) {
      colTmp.setHex(0x474540);
    } else if (s.surface === 'asphalt') {
      colTmp.setHex(0x4f555c);
    } else if (s.surface === 'gravel') {
      colTmp.setHex(0xa88255);
    } else {
      colTmp.setHex(0x88613a);
    }

    const row: [number, number, number, number][] = [
      [-(hw + 0.55), -0.75, 0.0, 0.72],
      [-hw, 0.0, 0.1, 0.92],
      [0, 0.06, 0.5, 1.0],
      [hw, 0.0, 0.9, 0.92],
      [hw + 0.55, -0.75, 1.0, 0.72],
    ];

    for (let c = 0; c < colsPerRow; c++) {
      const [lat, dy, u, shade] = row[c];
      const clampedLat = THREE.MathUtils.clamp(lat, -hw, hw);
      ribbonPos.push(
        s.x + s.rx * lat,
        s.y + dy + sinB * clampedLat,
        s.z + s.rz * lat
      );
      ribbonCol.push(colTmp.r * shade, colTmp.g * shade, colTmp.b * shade);
      ribbonUv.push(u, vBase);
    }

    if (i > 0) {
      const r0 = (i - 1) * colsPerRow;
      const r1 = i * colsPerRow;
      for (let c = 0; c < colsPerRow - 1; c++) {
        ribbonIdx.push(r0 + c, r1 + c, r0 + c + 1);
        ribbonIdx.push(r0 + c + 1, r1 + c, r1 + c + 1);
      }
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(ribbonPos, 3));
  roadGeo.setAttribute('color', new THREE.Float32BufferAttribute(ribbonCol, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(ribbonUv, 2));
  roadGeo.setIndex(ribbonIdx);
  roadGeo.computeVertexNormals();

  const roadMaterial = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: Math.max(0.5, style.roadRoughnessMin),
    metalness: 0.0,
    envMapIntensity: 0.12,
    side: THREE.FrontSide,
    flatShading: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const roadMesh = new THREE.Mesh(roadGeo, roadMaterial);
  roadMesh.name = 'custom-road-ribbon';
  roadMesh.castShadow = false;
  roadMesh.receiveShadow = true;
  root.add(roadMesh);
  disposables.push(roadGeo, roadMaterial);

  // ── 3. Dual-Ring Terrain Mesh (recessed -0.16m under road, tight smoothstep shoulder blend) ──
  const bounds = cond.boundsXZ;
  const pad = 160;
  const tMinX = bounds.minX - pad;
  const tMaxX = bounds.maxX + pad;
  const tMinZ = bounds.minZ - pad;
  const tMaxZ = bounds.maxZ + pad;

  const corridorPos: number[] = [];
  const corridorCol: number[] = [];
  const corridorIdx: number[] = [];
  const lateralSteps = [-62, -40, -24, -14, -8.5, -5.2, -3.5, 0, 3.5, 5.2, 8.5, 14, 24, 40, 62];
  const lCount = lateralSteps.length;

  for (let i = 0; i < samples.length; i += 2) {
    const s = samples[i];
    for (let j = 0; j < lCount; j++) {
      const lat = lateralSteps[j];
      const wx = s.x + s.rx * lat;
      const wz = s.z + s.rz * lat;
      const hRes = track.getTerrainHeight(wx, wz, true, i >= cond.playStartIdx ? i - cond.playStartIdx : 0);
      const lc = sampleLandcoverAt(wx, wz);
      // Natural Amathole grass/forest-floor tones driven by HogsbackWorldBundle v2 biomes
      if (Math.abs(lat) < s.halfWidth + 1.4) {
        _color.setHex(s.isBridge ? 0x5c5b56 : 0x6c593e);
      } else if (lc === 'clear_zone') {
        _color.setHex(0x557337); // Open mown grass mask (no pine forest)
      } else if (lc === 'forest_pine') {
        _color.setHex(0x2b4524);
      } else if (lc === 'wood_indigenous') {
        _color.setHex(0x345229);
      } else if (lc === 'wetland') {
        _color.setHex(0x3c5234);
      } else if (lc === 'scrub') {
        _color.setHex(0x4d6033);
      } else if (lc === 'rock_scree') {
        _color.setHex(0x5e5a54);
      } else {
        _color.setHex(0x49652f);
      }
      // Subtle elevation variation tint
      const vary = ((Math.sin(wx * 0.04) + Math.cos(wz * 0.037)) * 0.04);
      _color.offsetHSL(0, 0, vary);
      corridorPos.push(wx, hRes.height - 0.02, wz);
      corridorCol.push(_color.r, _color.g, _color.b);
    }
    const rowIdx = Math.floor(i / 2);
    if (rowIdx > 0) {
      const r0 = (rowIdx - 1) * lCount;
      const r1 = rowIdx * lCount;
      for (let j = 0; j < lCount - 1; j++) {
        corridorIdx.push(r0 + j, r1 + j, r0 + j + 1);
        corridorIdx.push(r0 + j + 1, r1 + j, r1 + j + 1);
      }
    }
  }
  const terrainGeo = new THREE.BufferGeometry();
  terrainGeo.setAttribute('position', new THREE.Float32BufferAttribute(corridorPos, 3));
  terrainGeo.setAttribute('color', new THREE.Float32BufferAttribute(corridorCol, 3));
  terrainGeo.setIndex(corridorIdx);
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.1,
    side: THREE.FrontSide,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.name = 'custom-terrain-corridor';
  terrainMesh.receiveShadow = true;
  root.add(terrainMesh);
  occluders.push(terrainMesh);
  disposables.push(terrainGeo, terrainMat);

  // Outer 360° mountain skirt enclosing the horizon seamlessly
  const cx = (tMinX + tMaxX) * 0.5;
  const cz = (tMinZ + tMaxZ) * 0.5;
  const skirtSpan = Math.max(tMaxX - tMinX, tMaxZ - tMinZ) + 2200;
  const outerGeo = new THREE.PlaneGeometry(skirtSpan, skirtSpan, 44, 44);
  outerGeo.rotateX(-Math.PI / 2);
  const oPos = outerGeo.getAttribute('position') as THREE.BufferAttribute;
  const oCol = new Float32Array(oPos.count * 3);
  for (let i = 0; i < oPos.count; i++) {
    const wx = oPos.getX(i) + cx;
    const wz = oPos.getZ(i) + cz;
    const dist = Math.hypot(wx - cx, wz - cz);
    const rim = THREE.MathUtils.smoothstep(dist, 360, skirtSpan * 0.45);
    const h =
      track.getTerrainHeight(wx, wz, false).height - 2.6 +
      rim * (72 + Math.sin(wx * 0.004) * 58 + Math.cos(wz * 0.0038) * 62);
    oPos.setXYZ(i, wx, h, wz);
    _color.setHex(rim > 0.35 ? 0x3b4e3f : 0x455f30);
    oCol[i * 3] = _color.r;
    oCol[i * 3 + 1] = _color.g;
    oCol[i * 3 + 2] = _color.b;
  }
  outerGeo.setAttribute('color', new THREE.BufferAttribute(oCol, 3));
  outerGeo.computeVertexNormals();
  const outerMesh = new THREE.Mesh(outerGeo, terrainMat);
  outerMesh.receiveShadow = false;
  root.add(outerMesh);
  disposables.push(outerGeo);

  // ── 4. Start & Finish Compounds (START truss + 4-lamp lights + timing + windsock + bays) ──
  const buildGantry = (distM: number, label: string, sub: string, attachLights: boolean) => {
    const s = track.getSampleAtDistance(distM);
    const halfSpan = s.width * 0.5 + 1.95;
    const g = new THREE.Group();
    g.position.set(s.position.x, s.position.y, s.position.z);
    g.lookAt(s.position.x + s.tangent.x, s.position.y + s.tangent.y, s.position.z + s.tangent.z);

    const postGeo = new THREE.BoxGeometry(0.42, 6.4, 0.42);
    const postMat = new THREE.MeshStandardMaterial({ color: 0x3a2e23, roughness: 0.85, metalness: 0.25 });
    const leftP = new THREE.Mesh(postGeo, postMat);
    leftP.position.set(-halfSpan, 3.1, 0);
    leftP.castShadow = true;
    const rightP = new THREE.Mesh(postGeo, postMat);
    rightP.position.set(halfSpan, 3.1, 0);
    rightP.castShadow = true;

    const beamGeo = new THREE.BoxGeometry(halfSpan * 2 + 0.8, 1.35, 0.36);
    const bannerTex = createRallyBannerTexture(label, sub, label === 'START' ? '#b03a2e' : '#e0a82e');
    const beamMat = new THREE.MeshStandardMaterial({
      ...(bannerTex ? { map: bannerTex } : {}),
      color: bannerTex ? 0xffffff : 0xb03a2e,
      roughness: 0.58,
    });
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(0, 5.55, 0);
    beam.castShadow = true;
    g.add(leftP, rightP, beam);
    disposables.push(postGeo, postMat, beamGeo, beamMat);
    if (bannerTex) disposables.push(bannerTex);

    let ctrl: StartLightsController | null = null;
    if (attachLights) {
      const tree = createStartLightTree();
      tree.group.position.set(0, 4.45, -0.2);
      g.add(tree.group);
      disposables.push(...tree.disposables);
      ctrl = tree.controller;
    }

    root.add(g);
    solidColliders.push(
      {
        kind: 'circle',
        x: s.position.x - s.right.x * halfSpan,
        z: s.position.z - s.right.z * halfSpan,
        radius: 0.4,
      },
      {
        kind: 'circle',
        x: s.position.x + s.right.x * halfSpan,
        z: s.position.z + s.right.z * halfSpan,
        radius: 0.4,
      }
    );
    return ctrl;
  };

  const startLights =
    buildGantry(RALLY_START_LINE_DIST_M, 'START', track.recipe.name.toUpperCase(), true) ??
    createStartLightTree().controller;
  const startStrip = createRoadLineMesh(track, RALLY_START_LINE_DIST_M, track.getSampleAtDistance(RALLY_START_LINE_DIST_M).width * 0.5, 'START', 0.06);
  root.add(startStrip.mesh);
  disposables.push(...startStrip.disposables);
  addStartFinishFlankProps(track, RALLY_START_LINE_DIST_M, track.getSampleAtDistance(RALLY_START_LINE_DIST_M).width * 0.5, root, disposables, false);

  const finishDist = Math.max(40, track.totalDistanceM - 12);
  buildGantry(finishDist, 'FINISH', 'FLYING FINISH', false);
  const finishStrip = createRoadLineMesh(track, finishDist, track.getSampleAtDistance(finishDist).width * 0.5, 'FINISH', 0.06);
  root.add(finishStrip.mesh);
  disposables.push(...finishStrip.disposables);
  addStartFinishFlankProps(track, finishDist, track.getSampleAtDistance(finishDist).width * 0.5, root, disposables, true);

  // Orange windsock & timing clock pedestal at Start compound
  const s0 = track.getSampleAtDistance(RALLY_START_LINE_DIST_M);
  const sockPoleGeo = new THREE.CylinderGeometry(0.05, 0.065, 4.2, 6);
  sockPoleGeo.translate(0, 2.1, 0);
  const sockConeGeo = new THREE.ConeGeometry(0.28, 1.35, 8);
  sockConeGeo.rotateZ(Math.PI / 2);
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.55, metalness: 0.5 });
  const sockMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.72, side: THREE.DoubleSide });
  const windsock = new THREE.Mesh(sockConeGeo, sockMat);
  windsock.position.set(0.65, 3.85, 0);
  const sockGroup = new THREE.Group();
  sockGroup.add(new THREE.Mesh(sockPoleGeo, metalMat), windsock);
  sockGroup.position.set(
    s0.position.x + s0.right.x * (s0.width * 0.5 + 2.8),
    track.getTerrainHeight(
      s0.position.x + s0.right.x * (s0.width * 0.5 + 2.8),
      s0.position.z + s0.right.z * (s0.width * 0.5 + 2.8),
      false
    ).height - 0.08,
    s0.position.z + s0.right.z * (s0.width * 0.5 + 2.8)
  );
  root.add(sockGroup);
  disposables.push(sockPoleGeo, sockConeGeo, metalMat, sockMat);

  // Start side-bay stacked tires & fuel drums (>= halfWidth + 2.4m)
  const tireMatrices: THREE.Matrix4[] = [];
  const drumMatrices: THREE.Matrix4[] = [];
  const baleMatrices: THREE.Matrix4[] = [];
  const logMatrices: THREE.Matrix4[] = [];
  const coneMatrices: THREE.Matrix4[] = [];
  const stakeMatrices: THREE.Matrix4[] = [];
  const railMatrices: THREE.Matrix4[] = [];

  const placePropMatrix = (arr: THREE.Matrix4[], x: number, y: number, z: number, ry: number, sx = 1, sy = 1, sz = 1) => {
    _dummy.position.set(x, y, z);
    _dummy.rotation.set(0, ry, 0);
    _dummy.scale.set(sx, sy, sz);
    _dummy.updateMatrix();
    arr.push(_dummy.matrix.clone());
  };

  for (const offD of [-8, 18]) {
    for (const side of [-1, 1] as const) {
      const sd = THREE.MathUtils.clamp(RALLY_START_LINE_DIST_M + offD, 2, track.totalDistanceM - 10);
      const sp = track.getSampleAtDistance(sd);
      const lat = sp.width * 0.5 + 2.9;
      const px = sp.position.x + sp.right.x * side * lat;
      const pz = sp.position.z + sp.right.z * side * lat;
      const py = track.getTerrainHeight(px, pz, false).height;
      const yaw = Math.atan2(sp.tangent.x, sp.tangent.z);
      placePropMatrix(tireMatrices, px, py + 0.36, pz, yaw);
      placePropMatrix(tireMatrices, px, py + 0.72, pz, yaw + 0.3);
      counts.tires += 2;
      if (side === 1) {
        placePropMatrix(drumMatrices, px + sp.tangent.x * 1.1, py + 0.44, pz + sp.tangent.z * 1.1, yaw);
        counts.drums++;
      }
    }
  }

  // Finish braking run-out hay-bale / tire-wall bay
  const endS = track.getSampleAtDistance(finishDist);
  for (let k = 1; k <= 4; k++) {
    const bd = k * 11;
    for (const side of [-1, 1] as const) {
      const bx = endS.position.x + endS.tangent.x * bd + endS.right.x * side * (endS.width * 0.5 + 1.85);
      const bz = endS.position.z + endS.tangent.z * bd + endS.right.z * side * (endS.width * 0.5 + 1.85);
      const by = track.getTerrainHeight(bx, bz, false).height;
      placePropMatrix(baleMatrices, bx, by + 0.4, bz, Math.atan2(endS.tangent.x, endS.tangent.z));
      counts.bales++;
    }
  }

  // ── 5. Auto-Signage via existing populateRallySignage (chevrons, warnings, splits, 500-100m, delineators) ──
  const signRes = populateRallySignage(track, root, barriers, disposables, {
    totalDistanceM: track.totalDistanceM,
    roadHalfWidthAt: (_d, w) => w * 0.5,
    splitDistancesM: track.splitDistancesM,
    startDistanceM: RALLY_START_LINE_DIST_M,
    finishDistanceM: finishDist,
    waterDriftDistanceM: cond.fordDistancesM[0],
    crestDistancesM: track.blindCrestDistancesM.map((c) => c.distanceM),
    culledZonesM: [[0, 38]],
    roadSurfaceOffsetAt: () => 0.06,
  });
  counts.chevrons += signRes.signCount;

  // ── 6. Surface Transition Warning Signs (30m before TAR->GRAVEL, SOIL, FORD) ──
  const sqSignGeo = new THREE.BoxGeometry(1.18, 1.18, 0.08);
  const sqPostGeo = new THREE.BoxGeometry(0.11, 1.65, 0.11);
  sqPostGeo.translate(0, 0.825, 0);
  const woodPostMat = new THREE.MeshStandardMaterial({ color: 0x3b2f24, roughness: 0.92 });
  disposables.push(sqSignGeo, sqPostGeo, woodPostMat);

  for (const tr of cond.transitions) {
    const signD = tr.distanceM - 30;
    if (signD < RALLY_START_LINE_DIST_M + 26 || signD > finishDist - 25) continue;
    const sp = track.getSampleAtDistance(signD);
    const sx = sp.position.x + sp.right.x * (sp.width * 0.5 + 1.5);
    const sz = sp.position.z + sp.right.z * (sp.width * 0.5 + 1.5);
    const sy = track.getTerrainHeight(sx, sz, false).height - 0.1;
    const tex = createWarningSignTexture(tr.to === 'wet_mud' ? 'water' : 'crest', tr.label);
    const mat = new THREE.MeshStandardMaterial({
      ...(tex ? { map: tex } : {}),
      color: tex ? 0xffffff : 0xe0a82e,
      roughness: 0.62,
    });
    const sg = new THREE.Group();
    sg.position.set(sx, sy, sz);
    sg.rotation.y = Math.atan2(-sp.tangent.x, -sp.tangent.z);
    const board = new THREE.Mesh(sqSignGeo, mat);
    board.position.y = 1.65;
    sg.add(new THREE.Mesh(sqPostGeo, woodPostMat), board);
    root.add(sg);
    barriers.register(signD, sg.position, sp.right, sg, 0.42);
    disposables.push(mat);
    if (tex) disposables.push(tex);
    counts.transitionSigns++;
  }

  // ── 7. Curvature-Driven Rally Furniture (guardrails, apex cones, catch bales, orange stakes, log piles) ──
  let lastRailIdx = -999;
  for (let i = cond.playStartIdx + 12; i < cond.playEndIdx - 12; i++) {
    const s: ConditionedSample = samples[i];
    if (s.distanceM < RALLY_START_LINE_DIST_M + 28) continue;
    const outerSide = s.turnSign >= 0 ? -1 : 1;
    const innerSide = -outerSide;

    if (s.curvature >= 0.025) {
      // Hairpins (1-2): red-white apex cones + outer hay-bale catch stacks
      if (i % 2 === 0) {
        const cxP = s.x + s.rx * innerSide * (s.halfWidth + 0.45);
        const czP = s.z + s.rz * innerSide * (s.halfWidth + 0.45);
        const cyP = track.getTerrainHeight(cxP, czP, false).height;
        placePropMatrix(coneMatrices, cxP, cyP + 0.3, czP, 0);
        counts.cones++;
      }
      if (i % 3 === 0) {
        const bx = s.x + s.rx * outerSide * (s.halfWidth + 1.6);
        const bz = s.z + s.rz * outerSide * (s.halfWidth + 1.6);
        const by = track.getTerrainHeight(bx, bz, false).height;
        placePropMatrix(baleMatrices, bx, by + 0.4, bz, Math.atan2(s.tx, s.tz));
        counts.bales++;
      }
    } else if (s.curvature >= 0.015 && i - lastRailIdx >= 2) {
      // Medium bends (3-4): modular 4m outer W-beam/timber guardrail runs
      const gx = s.x + s.rx * outerSide * (s.halfWidth + 1.15);
      const gz = s.z + s.rz * outerSide * (s.halfWidth + 1.15);
      const gy = track.getTerrainHeight(gx, gz, false).height;
      placePropMatrix(railMatrices, gx, gy + 0.56, gz, Math.atan2(s.tx, s.tz));
      counts.guardrails++;
      lastRailIdx = i;
    } else if (s.curvature >= 0.009 && i % 5 === 0) {
      // Fast bends (5-6): sparse inside orange apex stakes
      const kx = s.x + s.rx * innerSide * (s.halfWidth + 0.55);
      const kz = s.z + s.rz * innerSide * (s.halfWidth + 0.55);
      const ky = track.getTerrainHeight(kx, kz, false).height;
      placePropMatrix(stakeMatrices, kx, ky + 0.42, kz, 0);
      counts.cones++;
    }

    // Forestry pull-off stacked pine logs (unpaved soil sections)
    if (s.surface === 'soil' && i % 38 === 0 && rand() < 0.7 * density) {
      const side = rand() > 0.5 ? 1 : -1;
      const lx = s.x + s.rx * side * (s.halfWidth + 4.4);
      const lz = s.z + s.rz * side * (s.halfWidth + 4.4);
      const ly = track.getTerrainHeight(lx, lz, false).height;
      const yaw = Math.atan2(s.tx, s.tz) + (rand() - 0.5) * 0.2;
      placePropMatrix(logMatrices, lx, ly + 0.35, lz, yaw);
      solidColliders.push({ kind: 'circle', x: lx, z: lz, radius: 1.4 });
      counts.logPiles++;
    }
  }

  // ── 8. Severed Crossroad Spurs (<= 20m stub + striped ROAD CLOSED barrier) ──
  const closedTex = makeRoadClosedTexture();
  const closedMat = new THREE.MeshStandardMaterial({
    ...(closedTex ? { map: closedTex } : {}),
    color: closedTex ? 0xffffff : 0xc83228,
    roughness: 0.58,
  });
  const stripeTex = makeStripeTexture('#c83228', '#f8fafc');
  const railMat = new THREE.MeshStandardMaterial({
    ...(stripeTex ? { map: stripeTex } : {}),
    color: 0xffffff,
    roughness: 0.52,
    metalness: 0.4,
  });
  const closedBoardGeo = new THREE.BoxGeometry(3.8, 0.92, 0.14);
  const closedPostGeo = new THREE.BoxGeometry(0.14, 1.45, 0.14);
  closedPostGeo.translate(0, 0.725, 0);
  disposables.push(closedMat, railMat, closedBoardGeo, closedPostGeo);
  if (closedTex) disposables.push(closedTex);
  if (stripeTex) disposables.push(stripeTex);

  for (let si = 0; si < cond.severedSpurs.length; si++) {
    const spur = cond.severedSpurs[si];
    const pNear = track.projectXZ(spur.jx, spur.jz);
    const halfRoad = pNear.sample.width * 0.5;
    // Seat barrier orthogonal to spur tangent at halfWidth + 1.8m off main lane
    const barrierDist = halfRoad + 2.2;
    const bx = spur.jx + spur.dirX * barrierDist;
    const bz = spur.jz + spur.dirZ * barrierDist;
    const by = track.getTerrainHeight(bx, bz, false).height - 0.08;

    const bg = new THREE.Group();
    bg.position.set(bx, by, bz);
    bg.rotation.y = Math.atan2(spur.dirX, spur.dirZ);
    const board = new THREE.Mesh(closedBoardGeo, closedMat);
    board.position.y = 1.05;
    const pL = new THREE.Mesh(closedPostGeo, metalMat);
    pL.position.x = -1.6;
    const pR = new THREE.Mesh(closedPostGeo, metalMat);
    pR.position.x = 1.6;
    bg.add(board, pL, pR);
    root.add(bg);
    solidColliders.push({ kind: 'circle', x: bx, z: bz, radius: 1.5 });
    counts.roadClosedBarriers++;
  }

  // ── 9. Hydrology Ford Crossings (global-scope GLSL ShaderMaterial) ──
  const waterUniforms = {
    uTime: { value: 0 },
    uShallowColor: { value: new THREE.Color(0x5f8f92) },
    uDeepColor: { value: new THREE.Color(0x234c54) },
  };
  const waterMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: waterUniforms,
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
  });
  const fordGeo = new THREE.PlaneGeometry(34, 18, 12, 6);
  fordGeo.rotateX(-Math.PI / 2);
  disposables.push(waterMat, fordGeo);

  for (const fd of cond.fordDistancesM) {
    const sp = track.getSampleAtDistance(fd);
    const fm = new THREE.Mesh(fordGeo, waterMat);
    fm.position.set(sp.position.x, sp.position.y + 0.09, sp.position.z);
    fm.rotation.y = Math.atan2(-sp.tangent.x, -sp.tangent.z);
    root.add(fm);
    counts.fords++;
  }

  // ── 10. Instanced Props (guardrails, cones, bales, logs, tires, drums, stakes) ──
  const makeInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    mats: THREE.Matrix4[],
    castShadow = false
  ) => {
    if (mats.length === 0) return;
    const im = new THREE.InstancedMesh(geo, mat, mats.length);
    for (let i = 0; i < mats.length; i++) im.setMatrixAt(i, mats[i]);
    im.instanceMatrix.needsUpdate = true;
    im.castShadow = castShadow;
    im.receiveShadow = true;
    root.add(im);
    disposables.push(geo, mat);
  };

  makeInstanced(new THREE.BoxGeometry(0.18, 0.34, 4.1), railMat, railMatrices, true);
  makeInstanced(new THREE.ConeGeometry(0.22, 0.62, 8), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.55 }), coneMatrices, true);
  makeInstanced(new THREE.BoxGeometry(1.4, 0.8, 0.8), new THREE.MeshStandardMaterial({ color: 0xc29e54, roughness: 0.94 }), baleMatrices, true);
  makeInstanced(new THREE.BoxGeometry(1.6, 0.72, 3.2), new THREE.MeshStandardMaterial({ color: 0x5c4028, roughness: 0.93 }), logMatrices, true);
  makeInstanced(new THREE.CylinderGeometry(0.42, 0.42, 0.34, 12), new THREE.MeshStandardMaterial({ color: 0x202226, roughness: 0.88 }), tireMatrices, true);
  makeInstanced(new THREE.CylinderGeometry(0.32, 0.32, 0.88, 10), new THREE.MeshStandardMaterial({ color: 0xb03a2e, roughness: 0.55, metalness: 0.35 }), drumMatrices, true);
  makeInstanced(new THREE.BoxGeometry(0.08, 0.85, 0.08), new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.6 }), stakeMatrices, false);

  // ── 11. Real HogsbackWorldBundle v2 Biomes, Cliffs, Barriers, Bridges, Pinned Trees & Wind Grass ──
  const coniferMatrices: THREE.Matrix4[] = [];
  const broadleafMatrices: THREE.Matrix4[] = [];
  const poplarMatrices: THREE.Matrix4[] = [];
  const reedMatrices: THREE.Matrix4[] = [];
  const cragMatrices: THREE.Matrix4[] = [];
  const boulderMatrices: THREE.Matrix4[] = [];
  const fenceMatrices: THREE.Matrix4[] = [];
  const parapetMatrices: THREE.Matrix4[] = [];
  const grassMatrices: THREE.Matrix4[] = [];

  // Bridge steel/timber parapets along locked isBridge spans
  for (let i = cond.playStartIdx; i <= cond.playEndIdx; i++) {
    const s = samples[i];
    if (!s.isBridge) continue;
    const yaw = Math.atan2(s.tx, s.tz);
    for (const side of [-1, 1] as const) {
      const px = s.x + s.rx * side * (s.halfWidth + 0.35);
      const pz = s.z + s.rz * side * (s.halfWidth + 0.35);
      placePropMatrix(parapetMatrices, px, s.y + 0.55, pz, yaw, 1, 1, 1);
      counts.bridgeParapets++;
    }
  }

  // Real OSM barrier/fence/wall/guard_rail lines near the active route
  const osmRailGeo = new THREE.BoxGeometry(0.18, 0.34, 4.0);
  let osmRailUsed = false;
  for (const bLine of HOGSBACK_WORLD_BUNDLE.lines.barriers) {
    if (bLine.pts.length < 2) continue;
    for (let k = 0; k < bLine.pts.length - 1; k++) {
      const [ax, az] = bLine.pts[k];
      const [bx, bz] = bLine.pts[k + 1];
      if (ax < tMinX || ax > tMaxX || az < tMinZ || az > tMaxZ) continue;
      const segLen = Math.hypot(bx - ax, bz - az);
      const steps = Math.max(1, Math.min(20, Math.floor(segLen / 4.2)));
      const yaw = Math.atan2(bx - ax, bz - az);
      for (let st = 0; st < steps; st++) {
        const f = (st + 0.5) / steps;
        const fx = ax + (bx - ax) * f;
        const fz = az + (bz - az) * f;
        const p = track.projectXZ(fx, fz);
        if (Math.abs(p.lateral) > 48) continue;
        // Trim anything overlapping active driving lane or start sightline
        if (Math.abs(p.lateral) < p.sample.width * 0.5 + 1.4 || p.sample.distance < 36) continue;
        const fy = track.getTerrainHeight(fx, fz, false).height + 0.42;
        if (bLine.kind === 'guard_rail') {
          const railMesh = new THREE.Mesh(osmRailGeo, railMat);
          railMesh.position.set(fx, fy, fz);
          railMesh.rotation.y = yaw;
          railMesh.castShadow = true;
          railMesh.receiveShadow = true;
          root.add(railMesh);
          const sideSign = p.lateral >= 0 ? 1 : -1;
          barriers.register(
            p.sample.distance,
            new THREE.Vector3(fx, fy, fz),
            new THREE.Vector3(p.sample.right.x * sideSign, 0, p.sample.right.z * sideSign),
            railMesh,
            0.4,
            { halfW: 0.12, halfD: 2.0, cosR: Math.cos(yaw), sinR: Math.sin(yaw) }
          );
          osmRailUsed = true;
          counts.guardrails++;
        } else {
          placePropMatrix(fenceMatrices, fx, fy, fz, yaw, 1, bLine.kind === 'wall' ? 1.15 : 0.9, 1);
          counts.fences++;
        }
      }
    }
  }
  if (osmRailUsed) {
    disposables.push(osmRailGeo);
  } else {
    osmRailGeo.dispose();
  }

  // Real OSM cliff lines & rock_scree polygons -> stratified dolerite crags (>= 2.5m off shoulder)
  for (const cl of HOGSBACK_WORLD_BUNDLE.lines.cliffs) {
    for (let k = 0; k < cl.pts.length; k++) {
      const [cxP, czP] = cl.pts[k];
      if (cxP < tMinX || cxP > tMaxX || czP < tMinZ || czP > tMaxZ) continue;
      if (!track.isRoadsidePositionClear(cxP, czP, 2.5)) continue;
      const p = track.projectXZ(cxP, czP);
      if (Math.abs(p.lateral) > 85) continue;
      const cyP = track.getTerrainHeight(cxP, czP, false).height - 0.55;
      placePropMatrix(
        cragMatrices,
        cxP,
        cyP,
        czP,
        rand() * Math.PI * 2,
        2.2 + rand() * 2.4,
        1.8 + rand() * 2.2,
        1.9 + rand() * 2.0
      );
      counts.crags++;
    }
  }

  // Pinned individual natural=tree & natural=tree_row features (respecting roadHalfWidth + 3.0m)
  for (const pt of HOGSBACK_WORLD_BUNDLE.points.pinnedTrees) {
    if (pt.x < tMinX || pt.x > tMaxX || pt.z < tMinZ || pt.z > tMaxZ) continue;
    if (!track.isRoadsidePositionClear(pt.x, pt.z, 3.0)) continue;
    const ty = track.getTerrainHeight(pt.x, pt.z, false).height - 0.1;
    const scale = 1.05 + rand() * 0.45;
    placePropMatrix(broadleafMatrices, pt.x, ty, pt.z, rand() * Math.PI * 2, scale, scale * 1.08, scale);
    solidColliders.push({ kind: 'circle', x: pt.x, z: pt.z, radius: 0.52 * scale });
    counts.broadleaf++;
    counts.pinnedTrees++;
  }
  for (const tr of HOGSBACK_WORLD_BUNDLE.lines.treeRows) {
    for (let k = 0; k < tr.pts.length - 1; k++) {
      const [ax, az] = tr.pts[k];
      const [bx, bz] = tr.pts[k + 1];
      if (ax < tMinX || ax > tMaxX || az < tMinZ || az > tMaxZ) continue;
      const segLen = Math.hypot(bx - ax, bz - az);
      const count = Math.max(1, Math.min(28, Math.floor(segLen / 7.5)));
      for (let t = 0; t <= count; t++) {
        const f = t / count;
        const tx = ax + (bx - ax) * f;
        const tz = az + (bz - az) * f;
        if (!track.isRoadsidePositionClear(tx, tz, 3.0)) continue;
        const ty = track.getTerrainHeight(tx, tz, false).height - 0.1;
        const scale = 0.9 + rand() * 0.4;
        placePropMatrix(poplarMatrices, tx, ty, tz, rand() * Math.PI * 2, scale * 0.72, scale * 2.2, scale * 0.72);
        solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.42 * scale });
        counts.poplars++;
        counts.pinnedTrees++;
      }
    }
  }

  // Corridor biome-driven flora & geology
  const treeStep = Math.max(2, Math.round(4 / Math.max(0.5, density)));
  for (let i = cond.playStartIdx; i < cond.playEndIdx; i += treeStep) {
    const s = samples[i];
    for (const side of [-1, 1] as const) {
      const distLat = s.halfWidth + 4.8 + rand() * 34;
      const tx = s.x + s.rx * side * distLat;
      const tz = s.z + s.rz * side * distLat;
      if (!track.isRoadsidePositionClear(tx, tz, 3.0)) continue;
      const lc = sampleLandcoverAt(tx, tz);
      const nearWW = nearestWaterwayInfo(tx, tz, 24);
      const ty = track.getTerrainHeight(tx, tz, false).height - 0.1;
      const scale = 0.78 + rand() * 0.82;

      if (lc === 'clear_zone') {
        // Village lane mask: NO dense forest — open mown grass + occasional post-and-rail verge
        if (distLat < s.halfWidth + 8.5 && rand() < 0.28) {
          const yaw = Math.atan2(s.tx, s.tz);
          placePropMatrix(fenceMatrices, s.x + s.rx * side * (s.halfWidth + 2.4), s.y + 0.42, s.z + s.rz * side * (s.halfWidth + 2.4), yaw, 1, 0.85, 1);
          counts.fences++;
        }
        continue;
      }

      if (nearWW || lc === 'wetland') {
        // Riparian zone: slender poplars (scaleY: 2.2x) + reeds + wet cobbles
        placePropMatrix(poplarMatrices, tx, ty, tz, rand() * Math.PI * 2, scale * 0.65, scale * 2.2, scale * 0.65);
        if (distLat < s.halfWidth + 12) {
          solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.4 * scale });
        }
        counts.poplars++;
        for (let rr = 0; rr < 3; rr++) {
          const rx = tx + (rand() - 0.5) * 4.5;
          const rz = tz + (rand() - 0.5) * 4.5;
          if (!track.isRoadsidePositionClear(rx, rz, 1.8)) continue;
          const ry = track.getTerrainHeight(rx, rz, false).height - 0.05;
          placePropMatrix(reedMatrices, rx, ry, rz, rand() * Math.PI * 2, 0.8 + rand() * 0.6, 1.1 + rand() * 0.7, 0.8 + rand() * 0.6);
          counts.reeds++;
        }
      } else if (lc === 'forest_pine') {
        placePropMatrix(coniferMatrices, tx, ty, tz, rand() * Math.PI * 2, scale, scale * (0.95 + rand() * 0.35), scale);
        if (distLat < s.halfWidth + 11) {
          solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.45 * scale });
        }
        counts.conifers++;
      } else if (lc === 'wood_indigenous') {
        placePropMatrix(broadleafMatrices, tx, ty, tz, rand() * Math.PI * 2, scale, scale * 0.96, scale);
        if (distLat < s.halfWidth + 11) {
          solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.48 * scale });
        }
        counts.broadleaf++;
      } else if (lc === 'rock_scree') {
        placePropMatrix(cragMatrices, tx, ty - 0.4, tz, rand() * Math.PI * 2, 1.6 + rand() * 1.9, 1.2 + rand() * 1.5, 1.4 + rand() * 1.7);
        counts.crags++;
      } else if (lc === 'scrub' || lc === 'grassland') {
        // Mostly open scrub/grassland with sparse scattered trees
        if (rand() < 0.24) {
          placePropMatrix(broadleafMatrices, tx, ty, tz, rand() * Math.PI * 2, scale * 0.85, scale * 0.82, scale * 0.85);
          if (distLat < s.halfWidth + 11) {
            solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.42 * scale });
          }
          counts.broadleaf++;
        }
      } else if (rand() < 0.56) {
        placePropMatrix(coniferMatrices, tx, ty, tz, rand() * Math.PI * 2, scale, scale * (0.95 + rand() * 0.32), scale);
        if (distLat < s.halfWidth + 11) {
          solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.45 * scale });
        }
        counts.conifers++;
      } else {
        placePropMatrix(broadleafMatrices, tx, ty, tz, rand() * Math.PI * 2, scale, scale * 0.9, scale);
        if (distLat < s.halfWidth + 11) {
          solidColliders.push({ kind: 'circle', x: tx, z: tz, radius: 0.48 * scale });
        }
        counts.broadleaf++;
      }

      if (rand() < 0.08 * density) {
        const cxP = s.x + s.rx * side * (s.halfWidth + 5.0 + rand() * 14);
        const czP = s.z + s.rz * side * (s.halfWidth + 5.0 + rand() * 14);
        const cyP = track.getTerrainHeight(cxP, czP, false).height - 0.4;
        if (track.isRoadsidePositionClear(cxP, czP, 2.5)) {
          placePropMatrix(cragMatrices, cxP, cyP, czP, rand() * Math.PI * 2, 1.4 + rand() * 1.8, 1.1 + rand() * 1.5, 1.2 + rand() * 1.6);
          counts.crags++;
        }
      }
      if (rand() < 0.22 * density) {
        const bx = s.x + s.rx * side * (s.halfWidth + 1.8 + rand() * 8);
        const bz = s.z + s.rz * side * (s.halfWidth + 1.8 + rand() * 8);
        const by = track.getTerrainHeight(bx, bz, false).height - 0.1;
        if (track.isRoadsidePositionClear(bx, bz, 1.2)) {
          const bs = 0.5 + rand() * 1.1;
          placePropMatrix(boulderMatrices, bx, by, bz, rand() * Math.PI * 2, bs, bs * 0.72, bs);
          solidColliders.push({ kind: 'circle', x: bx, z: bz, radius: 0.55 * bs });
          counts.boulders++;
        }
      }
    }
  }

  // Wind-swaying grass/fern tufts (>= 3,500 target scaled by assetDensity, denser in grassland/scrub)
  const targetGrass = Math.round(3600 * density);
  for (let gi = 0; gi < targetGrass; gi++) {
    const s = samples[cond.playStartIdx + Math.floor(rand() * (cond.playEndIdx - cond.playStartIdx))];
    const side = rand() > 0.5 ? 1 : -1;
    const lat = s.halfWidth + 0.45 + Math.pow(rand(), 1.4) * 24;
    const gx = s.x + s.rx * side * lat;
    const gz = s.z + s.rz * side * lat;
    if ((s.isFord || s.isBridge) && lat < s.halfWidth + 3.0) continue;
    const gy = track.getTerrainHeight(gx, gz, false).height - 0.04;
    const gs = 0.7 + rand() * 0.9;
    placePropMatrix(grassMatrices, gx, gy, gz, rand() * Math.PI * 2, gs, gs * (0.85 + rand() * 0.5), gs);
    counts.grassTufts++;
  }

  const foliageTime = { value: 0 };
  const pineMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.0 });
  const ywMat = pineMat.clone();
  const poplarMat = pineMat.clone();
  applyFoliageWindShader(pineMat, foliageTime, 0.16, 11);
  applyFoliageWindShader(ywMat, foliageTime, 0.13, 8.5);
  applyFoliageWindShader(poplarMat, foliageTime, 0.18, 12);

  makeInstanced(createConiferGeometry(), pineMat, coniferMatrices, true);
  makeInstanced(createBroadleafGeometry(), ywMat, broadleafMatrices, true);
  makeInstanced(createBroadleafGeometry(), poplarMat, poplarMatrices, true);
  makeInstanced(
    createStratifiedCliffBlock(1.3),
    new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, flatShading: true }),
    cragMatrices,
    true
  );
  makeInstanced(
    new THREE.DodecahedronGeometry(0.65, 0),
    new THREE.MeshStandardMaterial({ color: 0x6b6d67, roughness: 0.94, flatShading: true }),
    boulderMatrices,
    false
  );
  makeInstanced(
    new THREE.BoxGeometry(0.24, 0.85, 4.0),
    new THREE.MeshStandardMaterial({ color: 0x7b5c3e, roughness: 0.89 }),
    fenceMatrices,
    true
  );
  makeInstanced(
    new THREE.BoxGeometry(0.24, 1.05, 3.0),
    new THREE.MeshStandardMaterial({ color: 0x6f7378, roughness: 0.62, metalness: 0.45 }),
    parapetMatrices,
    true
  );

  // Reed clump InstancedMesh along waterways/wetlands
  const reedMat = new THREE.MeshStandardMaterial({ color: 0x5c733c, roughness: 0.92, side: THREE.DoubleSide });
  applyFoliageWindShader(reedMat, foliageTime, 0.18, 1.3);
  makeInstanced(createGrassTuftGeometry(), reedMat, reedMatrices, false);

  // Grass InstancedMesh reusing shared global-scope applyFoliageWindShader
  const grassGeo = createGrassTuftGeometry();
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0x547533,
    roughness: 0.94,
    side: THREE.DoubleSide,
  });
  applyFoliageWindShader(grassMat, foliageTime, 0.12, 0.75);
  makeInstanced(grassGeo, grassMat, grassMatrices, false);

  const bStats = HOGSBACK_WORLD_BUNDLE.stats;
  const bExcl = HOGSBACK_WORLD_BUNDLE.excludedCounts;
  const summary: BuildVerificationSummary = {
    stageName: track.recipe.name,
    autoStageName: cond.autoStageName,
    rawLengthM: cond.rawLengthM,
    conditionedLengthM: Math.round(cond.totalLengthM),
    rawCornerCount: cond.rawCornerCount,
    smoothedCornerCount: cond.smoothedCornerCount,
    severedLoopCount: cond.severedLoopCount,
    sealedJunctionCount: counts.roadClosedBarriers,
    culledSignCount: 0,
    riverCrossingsHit: cond.fordDistancesM.length,
    bridgesCrossed: cond.bridgeSpans.length,
    clearZoneMeters: cond.clearZoneMeters,
    ingestStats: {
      buildingsRendered: 0,
      excludedBuildings: bExcl.buildings,
      excludedAmenities: bExcl.amenities,
      excludedDroppedHighways: bExcl.droppedHighways,
      forestPolys: bStats.forestPolys,
      woodPolys: bStats.woodPolys,
      waterways: bStats.waterways,
      cliffs: bStats.cliffs,
      pinnedTrees: bStats.pinnedTrees,
      guardRailLines: bStats.guardRailLines,
      detectedFords: bStats.detectedFords,
      detectedBridges: bStats.detectedBridges,
    },
    dressedAssetCounts: counts,
    maxGradeAfterSmooth: Number((cond.maxGradeAfterSmooth * 100).toFixed(1)),
    drawCallsEstimate: 16 + counts.transitionSigns + counts.roadClosedBarriers + (bStats.waterways > 0 ? 1 : 0),
  };

  const updateDynamic = (timeSec: number, cameraPos: THREE.Vector3) => {
    skyDome.position.copy(cameraPos);
    skyMat.uniforms.uTime.value = timeSec;
    waterUniforms.uTime.value = timeSec;
    foliageTime.value = timeSec;
    windsock.rotation.y = Math.sin(timeSec * 1.8) * 0.28;
  };

  return {
    root,
    barriers,
    solidColliders: new StaticObstacleGrid(solidColliders),
    occluders,
    startLights,
    skyDome,
    skyMat,
    roadMaterial,
    summary,
    updateDynamic,
    updateAtmosphere: (timeSec, _fogDensity, _windPhase, carPos) => {
      updateDynamic(timeSec, carPos);
    },
    addWaterRipple: () => {},
    resetWaterRipples: () => {},
    disposeEnvironment: () => {},
    dispose: () => {
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          // ignore
        }
      }
    },
  };
}
