import * as THREE from 'three';
import { NatureMaterialSet, SharedCarMaterials, WorldTextures } from './materials';
import {
  getMossyStoneWeight,
  RallyTrack,
  SAWMILL_CENTER,
  SAWMILL_ENTRY_DISTANCE,
  SAWMILL_EXIT_DISTANCE,
  SAWMILL_RADIUS,
  STAGE_SECTORS,
  STAGE_TOTAL_METERS,
} from './trackSpline';
import { DestructibleBarrierSystem } from './barriers';
import { StaticObstacleGrid } from './obstacles';
import { FORD, fordWeight, waterAlphaFor, waterDepthNorm } from './water';
import { VisualGround } from './visualGround';

export type SolidCollider =
  | { kind: 'circle'; x: number; z: number; radius: number }
  | { kind: 'obb'; x: number; z: number; halfW: number; halfD: number; cosR: number; sinR: number };

export interface WorldHandles {
  root: THREE.Group;
  visualGround: VisualGround;
  occluders: THREE.Object3D[];
  barriers: DestructibleBarrierSystem;
  solidColliders: StaticObstacleGrid;
  windsockMesh: THREE.Mesh;
  mistMesh: THREE.Mesh;
  sunbeamMeshes: THREE.Mesh[];
  waterMesh: THREE.Mesh;
  addWaterRipple: (x: number, z: number, strength: number) => void;
  gymkhanaRingMat: THREE.MeshBasicMaterial;
  updateAtmosphere: (time: number, fogDensity: number, gymkhanaProgress: number) => void;
  dispose: () => void;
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
function applySurfaceDetail(material: THREE.MeshStandardMaterial, scale: number, strength: number) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 rallyDetailPos;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
      #include <project_vertex>
      vec4 rallyDetailLocal = vec4(transformed, 1.0);
      #ifdef USE_INSTANCING
        rallyDetailLocal = instanceMatrix * rallyDetailLocal;
      #endif
      rallyDetailPos = (modelMatrix * rallyDetailLocal).xyz;
    `);
    shader.fragmentShader = `
      varying vec3 rallyDetailPos;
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
    shader.fragmentShader = shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor + (rallyDetail - 0.5) * 0.12, 0.0, 1.0);
    `);
  };
  material.customProgramCacheKey = () => `rally-detail-${scale}-${strength}`;
  material.needsUpdate = true;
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
  textures: WorldTextures
): WorldHandles {
  const root = new THREE.Group();
  const occluders: THREE.Object3D[] = [];
  const barriers = new DestructibleBarrierSystem();
  const solidColliders: SolidCollider[] = [
    { kind: 'circle', x: SAWMILL_CENTER.x, z: SAWMILL_CENTER.z, radius: 4.5 },
  ];
  const disposables: { dispose: () => void }[] = [];
  const rand = mulberry32(20260345);

  // 1. TERRAIN MESH (SRTM-style Alice valley -> R345 cuttings -> Hogsback plateau)
  const minX = -320;
  const maxX = 460;
  const minZ = -2600;
  const maxZ = 140;
  const segX = 190;
  const segZ = 500;

  const terrainGeo = new THREE.PlaneGeometry(maxX - minX, maxZ - minZ, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);
  terrainGeo.translate((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);

  // Refine only river cells: the stage-wide 4-6m grid otherwise cuts angular gaps into the banks.
  const coarsePositions = terrainGeo.getAttribute('position');
  const coarseIndices = terrainGeo.index!;
  const refinedPositions = Array.from(coarsePositions.array);
  const refinedIndices: number[] = [];
  const refinedCells = new Set<number>();
  const terrainSeams: { vertex: number; a: number; b: number; t: number }[] = [];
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
  const colors = new Float32Array(posAttr.count * 3);
  const cSavanna = new THREE.Color(0xcfb165); // Sunlit Alice valley golden grass
  const cRedClay = new THREE.Color(0xa0522d); // Locked sienna #A0522D cutting
  const cRock = new THREE.Color(0x6c635c);
  const cWetMud = new THREE.Color(0x3a2317); // Dark wet clay shoreline near Tyhume drift
  const cRiverBed = new THREE.Color(0x776c5e); // Submerged cobble/silt tone, readable through shallow water
  const cForestFloor = new THREE.Color(0x3a3228);
  const cMoss = new THREE.Color(0x4b5c34);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const vx = posAttr.getX(i);
    const vz = posAttr.getZ(i);
    const info = track.getTerrainHeight(vx, vz);
    posAttr.setY(i, info.height);

    const s = info.nearestSample;
    const dxSaw = vx - SAWMILL_CENTER.x;
    const dzSaw = vz - SAWMILL_CENTER.z;
    const sawDist = Math.hypot(dxSaw, dzSaw);

    // Smooth 8m+ shoulder & biome vertex color blending (zero hard polygon seams)
    const shoulderClay = 1 - THREE.MathUtils.smoothstep(info.roadDist, 5.5, 14.5);
    const cliffBlend =
      THREE.MathUtils.smoothstep(info.lateral, -4.0, 5.0) *
      THREE.MathUtils.smoothstep(info.roadDist, 6.0, 14.0) *
      (1 - THREE.MathUtils.smoothstep(info.roadDist, 28.0, 44.0));
    const rockMix = THREE.MathUtils.clamp((info.roadDist - 12.0) / 24.0, 0, 0.72) * cliffBlend;
    const forestWeight = THREE.MathUtils.smoothstep(s.distance, 1380, 1580);
    const sawmillWeight = 1 - THREE.MathUtils.smoothstep(sawDist, SAWMILL_RADIUS - 8, SAWMILL_RADIUS + 4);

    // Base valley savanna with subtle organic clay patches
    const patch = 0.5 + 0.5 * Math.sin(vx * 0.045 - vz * 0.04);
    tmpColor.copy(cSavanna).lerp(cRedClay, patch * 0.22);

    // Smoothly blend in 8m red-clay road shoulder and inner cutting rock
    tmpColor.lerp(cRedClay, Math.max(shoulderClay * 0.92, cliffBlend * 0.78));
    tmpColor.lerp(cRock, rockMix);

    // Wet mud & river-stone shoreline darkening within 0.45m above waterY
    const distFromFord = Math.hypot(vx - track.driftOrigin.x, vz - track.driftOrigin.z);
    if (distFromFord < 62) {
      const rInfo = track.getRiverDistance(vx, vz);
      const riverMask =
        (1 - THREE.MathUtils.smoothstep(rInfo.dist, track.riverSpec.halfWidth * 0.8, track.riverSpec.halfWidth + 8.5)) *
        THREE.MathUtils.smoothstep(rInfo.t, 0.04, 0.16) *
        (1 - THREE.MathUtils.smoothstep(rInfo.t, 0.84, 0.96));
      if (riverMask > 0.001) {
        const wetness = 1 - THREE.MathUtils.smoothstep(info.height - track.riverSpec.waterY, -0.1, 0.48);
        tmpColor.lerp(cWetMud, wetness * riverMask * 0.88);
        const submerged = 1 - THREE.MathUtils.smoothstep(info.height - track.riverSpec.waterY, -0.55, -0.12);
        tmpColor.lerp(cRiverBed, submerged * riverMask * 0.78);
      }
    }

    // Smoothly blend into Hogsback forest moss floor at plateau crest
    const mossN = 0.5 + 0.5 * Math.sin(vx * 0.08 + vz * 0.07);
    const forestColR = THREE.MathUtils.lerp(cForestFloor.r, cMoss.r, mossN * 0.65);
    const forestColG = THREE.MathUtils.lerp(cForestFloor.g, cMoss.g, mossN * 0.65);
    const forestColB = THREE.MathUtils.lerp(cForestFloor.b, cMoss.b, mossN * 0.65);
    tmpColor.r = THREE.MathUtils.lerp(tmpColor.r, forestColR, forestWeight);
    tmpColor.g = THREE.MathUtils.lerp(tmpColor.g, forestColG, forestWeight);
    tmpColor.b = THREE.MathUtils.lerp(tmpColor.b, forestColB, forestWeight);

    // Smooth Sawmill courtyard clay blend
    if (sawmillWeight > 0.001) {
      tmpColor.lerp(cRedClay, sawmillWeight * 0.88);
    }

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  for (const seam of terrainSeams) {
    posAttr.setY(seam.vertex, THREE.MathUtils.lerp(posAttr.getY(seam.a), posAttr.getY(seam.b), seam.t));
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  disposables.push(terrainGeo);

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
  });
  disposables.push(terrainMat);

  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  root.add(terrainMesh);
  occluders.push(terrainMesh);

  // 2. SMOOTH VISUAL ROAD RIBBON (Dual-Mesh separate from terrain)
  const samples = [...track.samples.filter((s) => Math.abs(s.distance - FORD.distanceM) > 28),
    ...Array.from({ length: 57 }, (_, i) => track.getSampleAtDistance(FORD.distanceM - 28 + i))]
    .sort((a, b) => a.distance - b.distance);
  const roadVerts: number[] = [];
  const roadColors: number[] = [];
  const roadUvs: number[] = [];
  const roadIndices: number[] = [];
  const fordRoadIndices: number[] = [];

  // Neutral-warm tint multiplies against procedural #b84b26 rutted clay canvas albedo
  const cRoadClay = new THREE.Color(0xc98c72);
  const cRoadGravel = new THREE.Color(0x9a948c);
  const cRoadWetApproach = new THREE.Color(0x3b261c);
  const cRoadWetMud = new THREE.Color(0x4c3a2e);
  const cRoadConcrete = new THREE.Color(0x8d968e);
  const cRoadSubmergedConcrete = new THREE.Color(0x35423c);
  const cRoadNeedles = new THREE.Color(0x744c30);

  // Build extended sample sequence: 28m behind start line + all track samples (prevents abrupt start cutoff)
  const s0 = samples[0];
  const extStartCount = 6;
  const totalRoadRows = extStartCount + samples.length;

  for (let idx = 0; idx < totalRoadRows; idx++) {
    const isExt = idx < extStartCount;
    const s = isExt ? s0 : samples[idx - extStartCount];
    const backOffset = isExt ? (extStartCount - idx) * (28 / extStartCount) : 0;
    const basePos = isExt
      ? s0.position.clone().addScaledVector(s0.tangent, -backOffset)
      : s.position;
    const distVal = isExt ? -backOffset : s.distance;

    const halfW = s.width * 0.54;
    const skirtW = halfW + 2.4;
    const leftSkirt = basePos.clone().addScaledVector(s.right, -skirtW);
    const leftPt = basePos.clone().addScaledVector(s.right, -halfW);
    const rightPt = basePos.clone().addScaledVector(s.right, halfW);
    const rightSkirt = basePos.clone().addScaledVector(s.right, skirtW);

    // 5-vertex skirted profile seats road cleanly into -0.95m terrain trench
    roadVerts.push(leftSkirt.x, leftSkirt.y - 1.15, leftSkirt.z);
    const edgeOffset = THREE.MathUtils.lerp(0.08, FORD.roadOffsetM, fordWeight(distVal));
    roadVerts.push(leftPt.x, leftPt.y + edgeOffset, leftPt.z);
    roadVerts.push(basePos.x, basePos.y + FORD.roadOffsetM, basePos.z);
    roadVerts.push(rightPt.x, rightPt.y + edgeOffset, rightPt.z);
    roadVerts.push(rightSkirt.x, rightSkirt.y - 1.15, rightSkirt.z);

    const vCoord = distVal * 0.14;
    roadUvs.push(0, vCoord, 0.05, vCoord, 0.5, vCoord, 0.95, vCoord, 1, vCoord);

    // Smooth vertex-color transitions: Red Clay <-> Damp Ford Approach <-> Submerged
    // Concrete <-> Gravel <-> Forest Mud. Damp uses the independent damp mask, so the
    // approaches darken before the coverage edge while the bed darkens only underwater.
    const localWater = track.getLocalWater(basePos.x, basePos.z);
    const wetFordBlend = localWater.coverage;
    const dampBlend = localWater.damp;
    const gravelBand =
      THREE.MathUtils.smoothstep(distVal, 250, 310) *
      (1 - THREE.MathUtils.smoothstep(distVal, 380, 440));
    const wetMudBlend = THREE.MathUtils.smoothstep(distVal, 1380, 1600);
    const stoneGravelBlend = getMossyStoneWeight(distVal);

    tmpColor.copy(cRoadClay);
    tmpColor.lerp(cRoadGravel, Math.max(gravelBand * 0.72, stoneGravelBlend * 0.8));
    tmpColor.lerp(cRoadConcrete, fordWeight(distVal));
    tmpColor.lerp(cRoadWetApproach, dampBlend * 0.55);
    tmpColor.lerp(cRoadSubmergedConcrete, wetFordBlend * 0.42);
    tmpColor.lerp(cRoadWetMud, wetMudBlend * (1 - stoneGravelBlend * 0.65));
    if ((s.zone === 'forest' || s.zone === 'plateau') && wetMudBlend < 0.7) {
      tmpColor.lerp(cRoadNeedles, 0.25);
    }

    for (let k = 0; k < 5; k++) {
      const shoulderShade = k === 2 ? 1.02 : k === 0 || k === 4 ? 0.78 : 0.94;
      roadColors.push(tmpColor.r * shoulderShade, tmpColor.g * shoulderShade, tmpColor.b * shoulderShade);
    }

    if (idx < totalRoadRows - 1) {
      const row = idx * 5;
      const next = (idx + 1) * 5;
      for (let strip = 0; strip < 4; strip++) {
        // A concrete wearing surface follows exactly the same road triangles used by the height profile.
        const indices = strip > 0 && strip < 3 && fordWeight(distVal) > 0.01 ? fordRoadIndices : roadIndices;
        indices.push(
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
  roadGeo.setIndex([...roadIndices, ...fordRoadIndices]);
  roadGeo.addGroup(0, roadIndices.length, 0);
  roadGeo.addGroup(roadIndices.length, fordRoadIndices.length, 1);
  roadGeo.computeVertexNormals();
  disposables.push(roadGeo);

  const roadMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: textures.roadClay,
    roughnessMap: textures.roadRoughness,
    bumpMap: textures.roadBump,
    bumpScale: 0.085,
    roughness: 0.92,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  applySurfaceDetail(roadMat, 0.52, 0.28);
  disposables.push(roadMat);

  const fordRoadMat = new THREE.MeshStandardMaterial({ color: 0x8f9790, vertexColors: true, roughness: 0.82,
    bumpMap: textures.roadBump, bumpScale: 0.012 });
  applySurfaceDetail(fordRoadMat, 2, 0.2);
  disposables.push(fordRoadMat);
  const roadMesh = new THREE.Mesh(roadGeo, [roadMat, fordRoadMat]);
  roadMesh.receiveShadow = true;
  root.add(roadMesh);

  // 3. TYHUME LOW-WATER RIVER DRIFT, FEATHERED CURVED WATER RIBBON & SKIRTED FORD (~178m)
  const driftOrigin = track.driftOrigin;
  const driftYaw = Math.atan2(-track.driftTanXZ.x, -track.driftTanXZ.z);
  const driftGroup = new THREE.Group();
  driftGroup.position.copy(driftOrigin);
  driftGroup.rotation.y = driftYaw;
  root.add(driftGroup);

  // Curved river ribbon with RGBA vertex-alpha bank feathering (alpha = 0 at banks/ends, 0.82 in center)
  const riverSegments = 64;
  const riverCols = 32;
  const riverWidth = 2 * (track.riverSpec.halfWidth + track.riverSpec.bankBlend);
  const rPositions: number[] = [];
  const rColors: number[] = [];
  const rMasks: number[] = [];
  const rUvs: number[] = [];
  const rIndices: number[] = [];

  const deepWaterColor = new THREE.Color(0x35705f);
  const shallowWaterColor = new THREE.Color(0x6db8a0);
  const rPt = new THREE.Vector3();
  const rTan = new THREE.Vector3();
  const rSide = new THREE.Vector3();

  for (let i = 0; i <= riverSegments; i++) {
    const v = i / riverSegments;
    track.riverCurve.getPointAt(v, rPt);
    track.riverCurve.getTangentAt(v, rTan).normalize();
    rSide.set(-rTan.z, 0, rTan.x).normalize();

    for (let j = 0; j <= riverCols; j++) {
      const u = j / riverCols;
      const centered = (u - 0.5) * 2; // -1..1

      const px = rPt.x + rSide.x * centered * (riverWidth * 0.5);
      const pz = rPt.z + rSide.z * centered * (riverWidth * 0.5);
      const water = track.getLocalWater(px, pz);
      rPositions.push(px, 0, pz);
      rUvs.push(v * 8, u * 2);

      // Independent masks: alpha comes from depth+coverage, colour from depth,
      // and the foam attribute is shipped separately so the shader never has
      // to recover the shoreline from the final alpha.
      const alpha = waterAlphaFor(water.rawDepth, water.coverage);
      const depthNorm = waterDepthNorm(water.rawDepth);
      tmpColor.copy(shallowWaterColor).lerp(deepWaterColor, THREE.MathUtils.smoothstep(depthNorm, 0.05, 0.75));
      rColors.push(tmpColor.r, tmpColor.g, tmpColor.b, alpha);
      rMasks.push(depthNorm, water.coverage, water.foam);
    }
  }

  const rStride = riverCols + 1;
  for (let i = 0; i < riverSegments; i++) {
    for (let j = 0; j < riverCols; j++) {
      const a = i * rStride + j;
      const b = a + 1;
      const c = (i + 1) * rStride + j;
      const d = c + 1;
      rIndices.push(a, b, c, b, d, c);
    }
  }

  const waterGeo = new THREE.BufferGeometry();
  waterGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPositions, 3));
  waterGeo.setAttribute('color', new THREE.Float32BufferAttribute(rColors, 4));
  waterGeo.setAttribute('aWaterData', new THREE.Float32BufferAttribute(rMasks, 3));
  waterGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUvs, 2));
  waterGeo.setIndex(rIndices);
  waterGeo.computeVertexNormals();

  const shaderTime = { value: 0 };
  const rippleUniform = { value: Array.from({ length: 8 }, () => new THREE.Vector4(0, 0, -100, 0)) };
  let rippleHead = 0;
  const addWaterRipple = (x: number, z: number, strength: number) => {
    rippleUniform.value[rippleHead].set(x, z, shaderTime.value, strength);
    rippleHead = (rippleHead + 1) % rippleUniform.value.length;
  };
  const waterMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: textures.waterSurface,
    bumpMap: textures.waterBump,
    bumpScale: 0.03,
    roughness: 0.26,
    metalness: 0.08,
    envMapIntensity: 0.8,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  waterMat.onBeforeCompile = (shader) => {
    shader.uniforms.rallyTime = shaderTime;
    shader.uniforms.rallyRipples = rippleUniform;
    shader.vertexShader = `attribute vec3 aWaterData;
varying vec3 rallyWorldPos;
varying vec3 vWaterData;
` + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
 rallyWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
 vWaterData = aWaterData;`);
    shader.fragmentShader = `
      uniform float rallyTime;
      uniform vec4 rallyRipples[8];
      varying vec3 rallyWorldPos;
      varying vec3 vWaterData;
      float rallyHash(vec2 p) { return fract(sin(dot(p, vec2(127.1,311.7))) * 43758.5453); }
      float rallyNoise(vec2 p) {
        vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        return mix(mix(rallyHash(i),rallyHash(i+vec2(1.,0.)),f.x),mix(rallyHash(i+vec2(0.,1.)),rallyHash(i+vec2(1.)),f.x),f.y);
      }
      float rallyFbm(vec2 p) { float v=0.0, a=0.5; for(int i=0;i<4;i++){v+=a*rallyNoise(p);p=p*2.03;a*=0.5;} return v; }
    ` + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      float foamMask = vWaterData.z;
      vec2 flow = vMapUv * vec2(1.0, 2.0) - vec2(rallyTime * 0.1, rallyTime * 0.015);
      float warp = rallyFbm(flow * 0.9);
      float ripple = rallyFbm(flow * 1.7 + vec2(warp * 0.9, -rallyTime * 0.03));
      float foamPattern = smoothstep(0.48, 0.8, ripple + foamMask * 0.25);
      float foam = foamMask * (0.35 + 0.65 * foamPattern);
      float fresnel = pow(1.0 - abs(dot(normalize(cameraPosition - rallyWorldPos), vec3(0.0,1.0,0.0))), 2.6);
      diffuseColor.rgb *= 0.88 + ripple * 0.24;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.75,0.68,0.55), fresnel * 0.18);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85,0.9,0.86), foam * 0.65);
      for (int i = 0; i < 8; i++) {
        float age = rallyTime - rallyRipples[i].z;
        float dist = length(rallyWorldPos.xz - rallyRipples[i].xy);
        float ring = (1.0 - smoothstep(0.03, 0.11, abs(dist - age * 1.5))) *
          max(0.0, 1.0 - age / 1.1) * step(0.0, age) * rallyRipples[i].w;
        diffuseColor.rgb += ring * 0.22;
      }
    `);
  };
  const applyWind = (material: THREE.Material, strength: number, height: number) => {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.rallyTime = shaderTime;
      shader.vertexShader = 'uniform float rallyTime;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 anchor = (modelMatrix * instanceMatrix * vec4(0.0,0.0,0.0,1.0)).xyz;
          float phase = anchor.x * 0.35 + anchor.z * 0.28;
          float h = max(position.y, 0.0) / ${height.toFixed(1)};
          float gust = sin(rallyTime * 1.9 + phase) * 0.65 + sin(rallyTime * 3.7 + phase * 1.7) * 0.35;
          transformed.x += gust * ${strength.toFixed(3)} * h * h;
          transformed.z += cos(rallyTime * 1.5 + phase) * ${ (strength * 0.5).toFixed(3) } * h * h;
        #endif
      `);
    };
    material.customProgramCacheKey = () => `rally-wind-${strength}-${height}`;
    material.needsUpdate = true;
  };
  applyWind(nature.pineNeedle, 0.18, 12);
  applyWind(nature.fernGrass, 0.10, 1);
  // Match the displaced silhouette in the directional-light shadow map.
  const pineWindDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  applyWind(pineWindDepth, 0.18, 12);
  disposables.push(pineWindDepth);
  disposables.push(waterGeo, waterMat);
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, track.riverSpec.waterY, 0);
  waterMesh.renderOrder = 2;
  waterMesh.receiveShadow = true;
  root.add(waterMesh);

  // Profiled concrete foundation and roadside depth markers.
  const concreteMat = new THREE.MeshStandardMaterial({
    color: 0x8a8c86,
    roughness: 0.9,
    metalness: 0.04,
    flatShading: true,
  });
  // Foundation sits 3cm below the road wearing surface; it cannot create an invisible step.
  const slabPositions: number[] = [];
  const slabIndices: number[] = [];
  const slabHalfLength = FORD.flatHalfLengthM + FORD.rampLengthM;
  const slabSegments = Math.ceil(slabHalfLength * 2);
  for (let i = 0; i <= slabSegments; i++) {
    const s = track.getSampleAtDistance(FORD.distanceM - slabHalfLength + i * slabHalfLength * 2 / slabSegments);
    for (const side of [-1, 1]) {
      const p = s.position.clone().addScaledVector(s.right, side * s.width * 0.5);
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

  // Panel seams and worn edge lines on the concrete bed. They follow the same
  // road cross-section as the wearing surface (centre offset easing to the
  // edge offset on the ramps) and stay readable through the shallow water.
  const seamPositions: number[] = [];
  const seamIndices: number[] = [];
  const seamVertex = (distanceM: number, lateralM: number) => {
    const s = track.getSampleAtDistance(distanceM);
    const halfW = s.width * 0.5;
    const edgeOffset = THREE.MathUtils.lerp(0.08, FORD.roadOffsetM, fordWeight(distanceM));
    const offset = FORD.roadOffsetM + (edgeOffset - FORD.roadOffsetM) * Math.min(1, Math.abs(lateralM) / halfW);
    const p = s.position.clone().addScaledVector(s.right, lateralM);
    seamPositions.push(p.x, s.position.y + offset + 0.006, p.z);
    return seamPositions.length / 3 - 1;
  };
  const seamQuad = (d0: number, d1: number, lat0: number, lat1: number) => {
    const a = seamVertex(d0, lat0), b = seamVertex(d0, lat1);
    const c = seamVertex(d1, lat0), d = seamVertex(d1, lat1);
    if (lat1 >= lat0) seamIndices.push(a, b, c, b, d, c);
    else seamIndices.push(a, c, b, b, c, d);
  };
  for (let d = FORD.distanceM - 20; d < FORD.distanceM + 20; d += 4) {
    const s = track.getSampleAtDistance(d + 2);
    seamQuad(d + 1.82, d + 2.18, -s.width * 0.5, s.width * 0.5);
  }
  for (const side of [-1, 1]) {
    for (let d = FORD.distanceM - 24; d < FORD.distanceM + 24; d += 2) {
      const s = track.getSampleAtDistance(d + 1);
      const edgeLat = side * (s.width * 0.5 - 0.45);
      seamQuad(d, d + 2, edgeLat - side * 0.09, edgeLat + side * 0.09);
    }
  }
  const seamGeo = new THREE.BufferGeometry();
  seamGeo.setAttribute('position', new THREE.Float32BufferAttribute(seamPositions, 3));
  seamGeo.setIndex(seamIndices);
  seamGeo.computeVertexNormals();
  const seamMat = new THREE.MeshStandardMaterial({
    color: 0x3f4440, roughness: 0.95, metalness: 0.02, polygonOffset: true,
    polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  disposables.push(seamGeo, seamMat);
  const fordSeams = new THREE.Mesh(seamGeo, seamMat);
  fordSeams.name = 'ford-panel-seams';
  fordSeams.receiveShadow = true;
  root.add(fordSeams);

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
      solidColliders.push({ kind: 'circle', x: marker.x, z: marker.z, radius: 0.18 });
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

  // Low-poly river boulders scattered along carved riverbanks & shallows (strictly outside road width)
  const riverBoulderGeo = new THREE.DodecahedronGeometry(1.0, 0);
  const riverBoulderMat = new THREE.MeshStandardMaterial({
    color: 0x625c54,
    roughness: 0.94,
    metalness: 0.04,
    flatShading: true,
  });
  disposables.push(riverBoulderGeo, riverBoulderMat);
  const riverBoulderPositions: { pos: THREE.Vector3; scale: THREE.Vector3; rot: THREE.Euler }[] = [];
  for (let b = 0; b < 46; b++) {
    const rt = 0.08 + rand() * 0.84;
    const centerPt = track.riverCurve.getPointAt(rt);
    const tan = track.riverCurve.getTangentAt(rt).normalize();
    const sideDir = new THREE.Vector3(-tan.z, 0, tan.x).normalize();
    const sideOffset = (rand() > 0.5 ? 1 : -1) * (4.5 + rand() * 7.2);
    const bx = centerPt.x + sideDir.x * sideOffset;
    const bz = centerPt.z + sideDir.z * sideOffset;
    const projCheck = track.projectXZ(bx, bz, 36);
    if (Math.abs(projCheck.lateral) < 8.4) continue; // Never obstruct the road or ford curbs
    const tInfo = track.getTerrainHeight(bx, bz);
    const sx = 0.55 + rand() * 1.15;
    const sy = 0.42 + rand() * 0.75;
    const sz = 0.55 + rand() * 1.1;
    solidColliders.push({ kind: 'circle', x: bx, z: bz, radius: Math.max(sx, sz) * 0.8 });
    riverBoulderPositions.push({
      pos: new THREE.Vector3(bx, tInfo.height - sy * 0.22, bz),
      scale: new THREE.Vector3(sx, sy, sz),
      rot: new THREE.Euler(rand() * 0.4, rand() * Math.PI * 2, rand() * 0.4),
    });
  }
  if (riverBoulderPositions.length > 0) {
    const riverBoulders = new THREE.InstancedMesh(riverBoulderGeo, riverBoulderMat, riverBoulderPositions.length);
    riverBoulders.castShadow = true;
    riverBoulders.receiveShadow = true;
    const dummy = new THREE.Object3D();
    riverBoulderPositions.forEach((rb, idx) => {
      dummy.position.copy(rb.pos);
      dummy.rotation.copy(rb.rot);
      dummy.scale.copy(rb.scale);
      dummy.updateMatrix();
      riverBoulders.setMatrixAt(idx, dummy.matrix);
    });
    riverBoulders.instanceMatrix.needsUpdate = true;
    root.add(riverBoulders);
  }

  // 4. SAWMILL GYMKHANA COURTYARD & TIMBER/CORRUGATED COMPOUND (Screenshot 1)
  const sawmillGroup = new THREE.Group();
  root.add(sawmillGroup);

  const padGeo = new THREE.CircleGeometry(SAWMILL_RADIUS, 36);
  padGeo.rotateX(-Math.PI / 2);
  const padMat = new THREE.MeshStandardMaterial({
    color: 0xdcc4b4,
    map: textures.roadClay,
    roughnessMap: textures.roadRoughness,
    bumpMap: textures.roadBump,
    bumpScale: 0.06,
    roughness: 0.94,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  disposables.push(padGeo, padMat);
  const padMesh = new THREE.Mesh(padGeo, padMat);
  padMesh.position.set(SAWMILL_CENTER.x, SAWMILL_CENTER.y + 0.04, SAWMILL_CENTER.z);
  padMesh.receiveShadow = true;
  sawmillGroup.add(padMesh);

  // Chalk/progress donut drift ring around log stack
  const ringGeo = new THREE.RingGeometry(11.5, 12.6, 48);
  ringGeo.rotateX(-Math.PI / 2);
  const gymkhanaRingMat = new THREE.MeshBasicMaterial({
    color: 0xe6b432,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });
  disposables.push(ringGeo, gymkhanaRingMat);
  const gymkhanaRing = new THREE.Mesh(ringGeo, gymkhanaRingMat);
  gymkhanaRing.position.set(SAWMILL_CENTER.x, SAWMILL_CENTER.y + 0.08, SAWMILL_CENTER.z);
  sawmillGroup.add(gymkhanaRing);

  // Central Sawmill stacked logs (4-tier pyramid)
  const logGeo = new THREE.CylinderGeometry(0.45, 0.48, 8.2, 8);
  logGeo.rotateZ(Math.PI / 2);
  disposables.push(logGeo);
  for (let row = 0; row < 3; row++) {
    const count = 4 - row;
    for (let j = 0; j < count; j++) {
      const log = new THREE.Mesh(logGeo, nature.pineBark);
      log.position.set(
        SAWMILL_CENTER.x,
        SAWMILL_CENTER.y + 0.45 + row * 0.74,
        SAWMILL_CENTER.z + (j - (count - 1) * 0.5) * 0.92
      );
      log.castShadow = true;
      log.receiveShadow = true;
      sawmillGroup.add(log);
    }
  }

  // Corrugated-iron farm sheds (with rusty corrugated roofs)
  const shedWallMat = new THREE.MeshStandardMaterial({
    color: 0x9aa0a6,
    map: textures.corrugatedRust,
    roughness: 0.85,
    metalness: 0.25,
    flatShading: true,
  });
  const shedRoofMat = new THREE.MeshStandardMaterial({
    color: 0xc2b7ae,
    map: textures.corrugatedRust,
    roughness: 0.78,
    metalness: 0.35,
    flatShading: true,
  });
  disposables.push(shedWallMat, shedRoofMat);

  const buildCorrugatedShed = (sx: number, sy: number, sz: number, rotY: number, scale = 1) => {
    const shed = new THREE.Group();
    const w = 9 * scale;
    const h = 4.2 * scale;
    const d = 12 * scale;

    const backWall = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.35), shedWallMat);
    backWall.position.set(0, h * 0.5, -d * 0.5);
    backWall.castShadow = true;
    shed.add(backWall);

    const sideL = new THREE.Mesh(new THREE.BoxGeometry(0.35, h, d), shedWallMat);
    sideL.position.set(-w * 0.5, h * 0.5, 0);
    sideL.castShadow = true;
    shed.add(sideL);

    const sideR = sideL.clone();
    sideR.position.x = w * 0.5;
    shed.add(sideR);

    const roofL = new THREE.Mesh(new THREE.BoxGeometry(w * 0.58, 0.25, d + 1.2), shedRoofMat);
    roofL.position.set(-w * 0.25, h + 0.85 * scale, 0);
    roofL.rotation.z = 0.34;
    roofL.castShadow = true;
    shed.add(roofL);

    const roofR = new THREE.Mesh(new THREE.BoxGeometry(w * 0.58, 0.25, d + 1.2), shedRoofMat);
    roofR.position.set(w * 0.25, h + 0.85 * scale, 0);
    roofR.rotation.z = -0.34;
    roofR.castShadow = true;
    shed.add(roofR);

    shed.position.set(sx, sy, sz);
    shed.rotation.y = rotY;
    sawmillGroup.add(shed);
    solidColliders.push({
      kind: 'obb',
      x: sx,
      z: sz,
      halfW: w * 0.5,
      halfD: d * 0.5,
      cosR: Math.cos(rotY),
      sinR: Math.sin(rotY),
    });
  };

  // Keep the eastern shed clear of the northbound exit while retaining the yard landmark.
  buildCorrugatedShed(SAWMILL_CENTER.x + 38, SAWMILL_CENTER.y, SAWMILL_CENTER.z - 16, -0.65, 1.0);
  buildCorrugatedShed(SAWMILL_CENTER.x - 27, SAWMILL_CENTER.y, SAWMILL_CENTER.z - 15, -1.35, 0.88);

  // Orange Windsock on mast (Screenshot 1 right side)
  const poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 8.2, 6);
  const sockGeo = new THREE.ConeGeometry(0.65, 2.8, 8, 1, true);
  sockGeo.rotateZ(-Math.PI / 2);
  sockGeo.translate(1.4, 0, 0);
  const sockMat = new THREE.MeshStandardMaterial({ color: 0xe66524, roughness: 0.85, side: THREE.DoubleSide });
  disposables.push(poleGeo, sockGeo, sockMat);

  const mast = new THREE.Mesh(poleGeo, cars.metallic);
  mast.position.set(SAWMILL_CENTER.x + 21, SAWMILL_CENTER.y + 4.1, SAWMILL_CENTER.z - 22);
  sawmillGroup.add(mast);

  const windsockMesh = new THREE.Mesh(sockGeo, sockMat);
  windsockMesh.position.set(SAWMILL_CENTER.x + 21, SAWMILL_CENTER.y + 7.9, SAWMILL_CENTER.z - 22);
  sawmillGroup.add(windsockMesh);

  // Two Timber Gantry Arches at Sawmill Entry & Exit + Summit Finish Banner
  const buildTimberGantry = (pos: THREE.Vector3, tangent: THREE.Vector3, bannerColor: number) => {
    const g = new THREE.Group();
    const postGeo = new THREE.BoxGeometry(0.55, 6.2, 0.55);
    const beamGeo = new THREE.BoxGeometry(12.4, 0.65, 0.65);
    const braceGeo = new THREE.BoxGeometry(0.35, 2.4, 0.35);
    const signGeo = new THREE.BoxGeometry(6.4, 1.1, 0.16);
    const signMat = new THREE.MeshStandardMaterial({ color: bannerColor, roughness: 0.7 });
    disposables.push(postGeo, beamGeo, braceGeo, signGeo, signMat);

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

    g.position.copy(pos);
    g.lookAt(pos.x + tangent.x, pos.y + tangent.y, pos.z + tangent.z);
    root.add(g);
  };

  // Mark the valley, pass and plateau sector boundaries as visible stage checkpoints.
  for (const sector of STAGE_SECTORS.slice(0, -1)) {
    if (sector.zone === 'switchbacks' || sector.zone === 'sawmill') continue;
    const checkpoint = track.getSampleAtDistance(sector.endM);
    buildTimberGantry(checkpoint.position, checkpoint.tangent, 0x62726b);
  }

  const sEntry = track.getSampleAtDistance(SAWMILL_ENTRY_DISTANCE);
  buildTimberGantry(sEntry.position, sEntry.tangent, 0xb03a2e);
  const sExit = track.getSampleAtDistance(SAWMILL_EXIT_DISTANCE);
  buildTimberGantry(sExit.position, sExit.tangent, 0xd89c36);
  const sFinish = track.getSampleAtDistance(STAGE_TOTAL_METERS - 12);
  buildTimberGantry(sFinish.position, sFinish.tangent, 0xe6b432);

  // Red & white striped oil drums + stacked tires around Sawmill
  const drumGeo = new THREE.CylinderGeometry(0.42, 0.42, 1.15, 10);
  const drumMat = new THREE.MeshStandardMaterial({ color: 0xb83828, roughness: 0.7, flatShading: true });
  const tireStackGeo = new THREE.TorusGeometry(0.45, 0.2, 7, 12);
  tireStackGeo.rotateX(Math.PI / 2);
  disposables.push(drumGeo, drumMat, tireStackGeo);

  const drumSpots: [number, number][] = [
    [-7, -5], [-6.2, -6.2], [7.5, 4.5], [8.5, 5.2], [-18, 12], [-19, 10.5], [14, -15], [15.2, -14.2],
  ];
  for (const [ox, oz] of drumSpots) {
    const drum = new THREE.Mesh(drumGeo, drumMat);
    drum.position.set(SAWMILL_CENTER.x + ox, SAWMILL_CENTER.y + 0.58, SAWMILL_CENTER.z + oz);
    drum.castShadow = true;
    sawmillGroup.add(drum);
  }
  const tireSpots: [number, number, number][] = [
    [-6, 5, 3], [6.5, -5, 2], [-22, -8, 4], [27, -18, 3],
  ];
  for (const [tx, tz, stackH] of tireSpots) {
    for (let h = 0; h < stackH; h++) {
      const tire = new THREE.Mesh(tireStackGeo, cars.tireRubber);
      tire.position.set(SAWMILL_CENTER.x + tx, SAWMILL_CENTER.y + 0.2 + h * 0.36, SAWMILL_CENTER.z + tz);
      tire.castShadow = true;
      sawmillGroup.add(tire);
    }
  }

  // 5. GROUNDED RUSTIC ALICE TOWN FARM / SAWMILL SHACKS & YARD PROPS (0..90m)
  const plinthMat = new THREE.MeshStandardMaterial({ color: 0x4a4542, roughness: 0.95, flatShading: true });
  const shackWallPlasterMat = new THREE.MeshStandardMaterial({ color: 0xc9b79c, roughness: 0.9, flatShading: true });
  const shackWallOchreMat = new THREE.MeshStandardMaterial({ color: 0xb59876, roughness: 0.9, flatShading: true });
  const shackOpeningMat = new THREE.MeshStandardMaterial({ color: 0x241d1a, roughness: 0.92 });
  const shackRoofMat = new THREE.MeshStandardMaterial({
    color: 0xa86446,
    map: textures.corrugatedRust,
    roughness: 0.68,
    metalness: 0.28,
    flatShading: true,
  });
  disposables.push(plinthMat, shackWallPlasterMat, shackWallOchreMat, shackOpeningMat, shackRoofMat);

  const aliceShackGroup = new THREE.Group();
  root.add(aliceShackGroup);
  occluders.push(aliceShackGroup, sawmillGroup);

  const createRusticShack = (
    width: number,
    depth: number,
    height: number,
    wallMat: THREE.MeshStandardMaterial
  ): THREE.Group => {
    const group = new THREE.Group();

    // 1. Deep -1.8m stone foundation plinth so shacks never float on sloped hills
    const plinthGeo = new THREE.BoxGeometry(width + 0.36, 2.2, depth + 0.36);
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = -0.75;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    group.add(plinth);

    // 2. Weathered timber/plaster walls + dark corner posts
    const wallGeo = new THREE.BoxGeometry(width, height, depth);
    const walls = new THREE.Mesh(wallGeo, wallMat);
    walls.position.y = height * 0.5;
    walls.castShadow = true;
    walls.receiveShadow = true;
    group.add(walls);

    const postGeo = new THREE.BoxGeometry(0.24, height + 0.2, 0.24);
    disposables.push(plinthGeo, wallGeo, postGeo);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const post = new THREE.Mesh(postGeo, nature.deadWood);
        post.position.set(sx * (width * 0.5 - 0.05), height * 0.5, sz * (depth * 0.5 - 0.05));
        post.castShadow = true;
        group.add(post);
      }
    }

    // 3. Overhanging pitched corrugated metal roof
    const overhangW = width + 1.1;
    const overhangD = depth + 1.1;
    const roofHalfGeo = new THREE.BoxGeometry(overhangW * 0.56, 0.16, overhangD);
    const roofPitch = 0.34;
    const ridgeH = Math.sin(roofPitch) * (overhangW * 0.25);

    const roofL = new THREE.Mesh(roofHalfGeo, shackRoofMat);
    roofL.position.set(-overhangW * 0.24, height + ridgeH * 0.65, 0);
    roofL.rotation.z = roofPitch;
    roofL.castShadow = true;
    roofL.receiveShadow = true;

    const roofR = new THREE.Mesh(roofHalfGeo, shackRoofMat);
    roofR.position.set(overhangW * 0.24, height + ridgeH * 0.65, 0);
    roofR.rotation.z = -roofPitch;
    roofR.castShadow = true;
    roofR.receiveShadow = true;

    const ridgeBeamGeo = new THREE.BoxGeometry(0.26, 0.26, overhangD + 0.1);
    const ridgeBeam = new THREE.Mesh(ridgeBeamGeo, nature.deadWood);
    ridgeBeam.position.set(0, height + ridgeH * 1.18, 0);
    disposables.push(roofHalfGeo, ridgeBeamGeo);
    group.add(roofL, roofR, ridgeBeam);

    // 4. Recessed dark doorway + timber-framed windows on road-facing and side walls
    const doorGeo = new THREE.BoxGeometry(1.15, 2.05, 0.16);
    const doorFrameGeo = new THREE.BoxGeometry(1.35, 2.18, 0.12);
    const door = new THREE.Mesh(doorGeo, shackOpeningMat);
    door.position.set(0, 1.02, depth * 0.5 + 0.03);
    const doorFrame = new THREE.Mesh(doorFrameGeo, nature.deadWood);
    doorFrame.position.set(0, 1.05, depth * 0.5 + 0.01);

    const winGeo = new THREE.BoxGeometry(0.16, 0.95, 1.25);
    const winFrameGeo = new THREE.BoxGeometry(0.12, 1.12, 1.44);
    const winL = new THREE.Mesh(winGeo, shackOpeningMat);
    winL.position.set(-width * 0.5 - 0.03, height * 0.56, 0);
    const winFrameL = new THREE.Mesh(winFrameGeo, nature.deadWood);
    winFrameL.position.set(-width * 0.5 - 0.01, height * 0.56, 0);

    const winR = new THREE.Mesh(winGeo, shackOpeningMat);
    winR.position.set(width * 0.5 + 0.03, height * 0.56, 0);
    const winFrameR = new THREE.Mesh(winFrameGeo, nature.deadWood);
    winFrameR.position.set(width * 0.5 + 0.01, height * 0.56, 0);

    disposables.push(doorGeo, doorFrameGeo, winGeo, winFrameGeo);
    group.add(door, doorFrame, winL, winFrameL, winR, winFrameR);

    return group;
  };

  const aliceShacks: { x: number; z: number; w: number; d: number; h: number; rotY: number; ochre: boolean }[] = [
    { x: -16, z: -18, w: 6.4, d: 8.2, h: 3.4, rotY: 1.48, ochre: false },
    { x: 17.5, z: -28, w: 7.2, d: 9.0, h: 3.8, rotY: -1.62, ochre: true },
    { x: -18.5, z: -55, w: 6.0, d: 7.6, h: 3.2, rotY: 1.38, ochre: true },
  ];
  const yardLogGeo = new THREE.CylinderGeometry(0.28, 0.3, 3.6, 7);
  yardLogGeo.rotateZ(Math.PI / 2);
  disposables.push(yardLogGeo);

  for (const b of aliceShacks) {
    const gy = track.getTerrainHeight(b.x, b.z).height;
    const shack = createRusticShack(b.w, b.d, b.h, b.ochre ? shackWallOchreMat : shackWallPlasterMat);
    shack.position.set(b.x, gy, b.z);
    shack.rotation.y = b.rotY;
    aliceShackGroup.add(shack);
    solidColliders.push({
      kind: 'obb',
      x: b.x,
      z: b.z,
      halfW: b.w * 0.5 + 0.18,
      halfD: b.d * 0.5 + 0.18,
      cosR: Math.cos(b.rotY),
      sinR: Math.sin(b.rotY),
    });

    // Clustered yard props beside each shack (fuel drum + stacked tires + timber logs)
    const propDir = b.x < 0 ? 1 : -1;
    const px = b.x + propDir * (b.w * 0.5 + 1.8);
    const pz = b.z + 2.2;
    const py = track.getTerrainHeight(px, pz).height;

    const drum = new THREE.Mesh(drumGeo, drumMat);
    drum.position.set(px, py + 0.56, pz);
    drum.castShadow = true;
    aliceShackGroup.add(drum);

    const tire = new THREE.Mesh(tireStackGeo, cars.tireRubber);
    tire.position.set(px + propDir * 0.9, py + 0.2, pz - 0.8);
    tire.castShadow = true;
    aliceShackGroup.add(tire);

    for (let l = 0; l < 2; l++) {
      const log = new THREE.Mesh(yardLogGeo, nature.pineBark);
      log.position.set(b.x, py + 0.28, b.z - b.d * 0.5 - 1.1 - l * 0.65);
      log.rotation.y = b.rotY;
      log.castShadow = true;
      aliceShackGroup.add(log);
    }
  }

  // 6. INSTANCED NATURE & ROADSIDE PROPS (Individual prefabs via InstancedMesh for frustum culling!)
  const pinePositions: { x: number; y: number; z: number; s: number; r: number }[] = [];
  const yellowwoodPositions: { x: number; y: number; z: number; s: number; r: number }[] = [];
  const rockPositions: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const cliffWallPositions: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const bushPositions: { x: number; y: number; z: number; s: number; r: number }[] = [];
  const guardrailPosts: { trackDist: number; x: number; y: number; z: number; bottomY: number; topY: number; tangent: THREE.Vector3; outward: THREE.Vector3 }[] = [];
  const conePositions: { trackDist: number; x: number; y: number; z: number; outward: THREE.Vector3 }[] = [];

  // Scatter trees & boulders deterministically respecting road clearance
  for (let i = 0; i < 1050; i++) {
    const dist = rand() * STAGE_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const side = rand() > 0.5 ? 1 : -1;
    const offset = s.width * 0.5 + 4.5 + rand() * 58;
    const px = s.position.x + s.right.x * side * offset;
    const pz = s.position.z + s.right.z * side * offset;

    // Skip inside Sawmill courtyard
    const dxSaw = px - SAWMILL_CENTER.x;
    const dzSaw = pz - SAWMILL_CENTER.z;
    if (dxSaw * dxSaw + dzSaw * dzSaw < SAWMILL_RADIUS * SAWMILL_RADIUS + 16) continue;

    const info = track.getTerrainHeight(px, pz);
    if (info.roadDist < s.width * 0.5 + 3.2) continue;
    if (s.zone === 'drift' && Math.hypot(px - driftOrigin.x, pz - driftOrigin.z) < 38 && info.height < driftOrigin.y + 0.3) continue;

    if (s.zone === 'forest' || s.zone === 'plateau' || (s.zone === 'sawmill' && rand() > 0.25)) {
      if (rand() > 0.24) {
        pinePositions.push({ x: px, y: info.height - 0.15, z: pz, s: 0.9 + rand() * 0.85, r: rand() * Math.PI * 2 });
      } else {
        yellowwoodPositions.push({ x: px, y: info.height - 0.15, z: pz, s: 0.9 + rand() * 0.65, r: rand() * Math.PI * 2 });
      }
      if (rand() > 0.4) {
        bushPositions.push({ x: px + (rand() - 0.5) * 3.8, y: info.height - 0.06, z: pz + (rand() - 0.5) * 3.8, s: 0.75 + rand() * 0.7, r: rand() * Math.PI * 2 });
      }
    } else if (rand() > 0.36) {
      // Unified multi-tier conifer pine clusters across valley & slopes (no umbrella trees)
      pinePositions.push({ x: px, y: info.height - 0.15, z: pz, s: 0.75 + rand() * 0.75, r: rand() * Math.PI * 2 });
    }
  }

  // Roadside rocks, inner uphill stratified cliff walls, dark shoulder scrub & modular 4m guardrails
  for (let d = 160; d < STAGE_TOTAL_METERS - 40; d += 4) {
    const s = track.getSampleAtDistance(d);
    const halfW = s.width * 0.5 + 0.6;

    if (d % 8 === 0) {
      // Stratified faceted cliff walls pushed >= 4.5m outside road shoulder on inside uphill cutting (+right)
      if (d > 200 && d < 1000 && d % 16 === 0) {
        const sx = 3.2 + rand() * 2.4;
        const cwDist = halfW + 4.5 + sx * 0.55 + rand() * 3.8;
        const cx = s.position.x + s.right.x * cwDist;
        const cz = s.position.z + s.right.z * cwDist;
        const cy = track.getTerrainHeight(cx, cz).height;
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

      // Stratified boulders well clear of road shoulders (>= 2.8m outside shoulder)
      if (d % 24 === 0) {
        const isForest = s.zone === 'forest' || s.zone === 'plateau';
        const side = isForest ? (rand() > 0.5 ? 1 : -1) : 1;
        const offset = halfW + 3.0 + rand() * 4.0;
        const rx = s.position.x + s.right.x * side * offset;
        const rz = s.position.z + s.right.z * side * offset;
        const ry = track.getTerrainHeight(rx, rz).height;
        const rock = {
          x: rx,
          y: ry - 0.55,
          z: rz,
          sx: 1.3 + rand() * 1.9,
          sy: 1.0 + rand() * 1.6,
          sz: 1.3 + rand() * 1.8,
          r: rand() * Math.PI * 2,
        };
        // An offset from this section can still land on another road branch.
        // Use the same radius for placement and collision, leaving 1m shoulder.
        if (track.isRoadsidePositionClear(rx, rz, Math.max(rock.sx, rock.sz) * 0.7)) rockPositions.push(rock);
      }

      // Upright dark scrub bushes along road shoulders, firmly seated into slope
      const isForest = s.zone === 'forest' || s.zone === 'plateau';
      if ((d % 16 === 0 || isForest) && s.surface !== 'water_drift') {
        for (const side of [-1, 1]) {
          if (!isForest && rand() < 0.35) continue;
          const fx = s.position.x + s.right.x * side * (halfW + 1.4 + rand() * 2.4);
          const fz = s.position.z + s.right.z * side * (halfW + 1.4 + rand() * 2.4);
          const infoB = track.getTerrainHeight(fx, fz);
          if (infoB.inSawmill) continue;
          bushPositions.push({ x: fx, y: infoB.height - 0.22, z: fz, s: 0.75 + rand() * 0.55, r: rand() * Math.PI * 2 });
        }
      }
    }

    // Modular 4m guardrail post-and-rail segments along R345 switchbacks
    if (s.zone === 'switchbacks' && d >= 250 && d <= 1040) {
      const gx = s.position.x - s.right.x * (halfW + 0.38);
      const gz = s.position.z - s.right.z * (halfW + 0.38);
      const terrainY = track.getTerrainHeight(gx, gz).height;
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
          x: s.position.x - s.right.x * (halfW - 0.35),
          y: s.position.y + 0.08,
          z: s.position.z - s.right.z * (halfW - 0.35),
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
    tintColors?: THREE.Color[]
  ): THREE.InstancedMesh | null => {
    if (count === 0) return null;
    disposables.push(geo);
    const inst = new THREE.InstancedMesh(geo, mat, count);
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
    // Vertex displacement extends beyond the original geometry bounds.
    if (inst.boundingSphere && (mat === nature.pineNeedle || mat === nature.fernGrass)) {
      inst.boundingSphere.radius += 0.5;
    }
    root.add(inst);
    return inst;
  };

  // Unified 3-Tier Pine Conifer Forest (#2a4a28 to #3d6134)
  const pineTrunkGeo = new THREE.CylinderGeometry(0.28, 0.42, 6.2, 6);
  pineTrunkGeo.translate(0, 3.1, 0);
  const pineCone1Geo = new THREE.ConeGeometry(3.1, 5.2, 7);
  pineCone1Geo.translate(0, 6.4, 0);
  const pineCone2Geo = new THREE.ConeGeometry(2.4, 4.6, 7);
  pineCone2Geo.translate(0, 9.2, 0);
  const pineCone3Geo = new THREE.ConeGeometry(1.5, 3.8, 7);
  pineCone3Geo.translate(0, 11.7, 0);

  for (const geo of [pineCone1Geo, pineCone2Geo, pineCone3Geo]) {
    const vertices = geo.attributes.position;
    for (let i = 0; i < vertices.count; i++) {
      const x = vertices.getX(i), z = vertices.getZ(i);
      const variation = 0.78 + 0.22 * Math.abs(Math.sin(x * 3.4 + z * 4.7));
      vertices.setXYZ(i, x * variation, vertices.getY(i) + Math.sin(x * 4 + z * 3) * 0.16, z * variation);
    }
    geo.computeVertexNormals();
  }

  const cPineDark = new THREE.Color(0x2a4a28);
  const cPineLight = new THREE.Color(0x3d6134);
  const pineTints = pinePositions.map(() => {
    const c = new THREE.Color().copy(cPineDark).lerp(cPineLight, rand());
    return c;
  });

  const placePine = (i: number, d: THREE.Object3D) => {
    const p = pinePositions[i];
    d.position.set(p.x, p.y, p.z);
    d.rotation.set(0, p.r, 0);
    d.scale.setScalar(p.s);
  };
  addInstanced(pineTrunkGeo, nature.pineBark, pinePositions.length, placePine, true);
  addInstanced(pineCone1Geo, nature.pineNeedle, pinePositions.length, placePine, true, pineTints);
  addInstanced(pineCone2Geo, nature.pineNeedle, pinePositions.length, placePine, true, pineTints);
  addInstanced(pineCone3Geo, nature.pineNeedle, pinePositions.length, placePine, false, pineTints);
  for (let i = 0; i < pinePositions.length; i++) {
    const p = pinePositions[i];
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.45 * p.s });
  }

  // Indigenous Yellowwood Trees (tall broad flat-shaded canopy)
  const ywTrunkGeo = new THREE.CylinderGeometry(0.45, 0.72, 7.5, 6);
  ywTrunkGeo.translate(0, 3.75, 0);
  const ywCrownGeo = new THREE.DodecahedronGeometry(3.8, 0);
  ywCrownGeo.scale(1.25, 0.78, 1.15);
  ywCrownGeo.translate(0, 9.2, 0);

  const placeYW = (i: number, d: THREE.Object3D) => {
    const p = yellowwoodPositions[i];
    d.position.set(p.x, p.y, p.z);
    d.rotation.set(0, p.r, 0);
    d.scale.setScalar(p.s);
  };
  addInstanced(ywTrunkGeo, nature.yellowwoodBark, yellowwoodPositions.length, placeYW, true);
  addInstanced(ywCrownGeo, nature.yellowwoodLeaf, yellowwoodPositions.length, placeYW, true);
  for (let i = 0; i < yellowwoodPositions.length; i++) {
    const p = yellowwoodPositions[i];
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.72 * p.s });
  }

  // Faceted Stratified Rock & Cliff Geometry (slate #594f49 on steep faces, mossy #4e6135 on upward faces)
  const cSlateFace = new THREE.Color(0x45484f);
  const cSunlitFace = new THREE.Color(0x8c725e);
  const cMossTop = new THREE.Color(0x4e6135);
  const buildStratifiedRockGeo = (seedPhase: number, yShift = 0): THREE.BufferGeometry => {
    const base = new THREE.IcosahedronGeometry(1.0, 1);
    const geo = base.toNonIndexed();
    base.dispose();
    const pos = geo.attributes.position;
    // Displace vertices into stratified horizontal ledges + angular rock fractures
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
      const mossT = THREE.MathUtils.smoothstep(ny, 0.58, 0.76);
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
    solidColliders.push({ kind: 'circle', x: rock.x, z: rock.z, radius: Math.max(rock.sx, rock.sz) * 0.7 });
  }

  // Stratified Faceted Cliff Walls along inner uphill turns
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

  // Low-poly valley ridges sit beyond the switchback guardrail.
  const valleyHills = Array.from({ length: 16 }, (_, i) => {
    const sample = track.getSampleAtDistance(350 + i * 65);
    const offset = 175 + (i % 3) * 32;
    return { x: sample.position.x - sample.right.x * offset,
      z: sample.position.z - sample.right.z * offset,
      y: sample.position.y - 48 - (i % 3) * 5, scale: 42 + (i % 4) * 5 };
  });
  const hillGeo = new THREE.IcosahedronGeometry(1, 1);
  const hillMat = new THREE.MeshStandardMaterial({ color: 0xb9985b, flatShading: true, roughness: 1 });
  disposables.push(hillMat);
  addInstanced(hillGeo, hillMat, valleyHills.length, (i, dummy) => {
    const hill = valleyHills[i];
    dummy.position.set(hill.x, hill.y, hill.z);
    dummy.rotation.set(0, i * 1.7, 0);
    dummy.scale.set(hill.scale * 1.8, 20, hill.scale);
  }, false);
  const acaciaTrunk = new THREE.CylinderGeometry(0.45, 0.75, 6, 5);
  const acaciaCrown = new THREE.DodecahedronGeometry(1, 0);
  const acaciaBark = new THREE.MeshStandardMaterial({ color: 0x514535, roughness: 1, flatShading: true });
  const acaciaLeaf = new THREE.MeshStandardMaterial({ color: 0x62673d, roughness: 1, flatShading: true });
  disposables.push(acaciaBark, acaciaLeaf);
  addInstanced(acaciaTrunk, acaciaBark, valleyHills.length, (i, dummy) => {
    const hill = valleyHills[i]; dummy.position.set(hill.x, hill.y + 22, hill.z);
  }, false);
  addInstanced(acaciaCrown, acaciaLeaf, valleyHills.length, (i, dummy) => {
    const hill = valleyHills[i]; dummy.position.set(hill.x, hill.y + 26, hill.z);
    dummy.rotation.set(0, i, 0); dummy.scale.set(8, 2.1, 6);
  }, false);

  // Reproducible shoulder scatter, batched into two draw calls.
  const scatter = Array.from({ length: 1200 }, (_, i) => {
    const sample = track.getSampleAtDistance((i + rand()) / 1200 * STAGE_TOTAL_METERS);
    const side = i % 2 ? 1 : -1;
    const offset = sample.width * 0.5 + 1.5 + rand() * 8;
    const x = sample.position.x + sample.right.x * side * offset;
    const z = sample.position.z + sample.right.z * side * offset;
    return { x, z, y: track.getTerrainHeight(x, z).height, yaw: rand() * Math.PI * 2, scale: 0.6 + rand() * 0.8 };
  });
  const fernGeo = new THREE.ConeGeometry(0.42, 1.0, 5);
  fernGeo.translate(0, 0.35, 0);
  addInstanced(fernGeo, nature.fernGrass, 800, (i, dummy) => {
    const item = scatter[i];
    dummy.position.set(item.x, item.y, item.z);
    dummy.rotation.set(0, item.yaw, 0.16);
    dummy.scale.set(item.scale * 1.4, item.scale, item.scale * 1.4);
  }, false);
  const pebbleGeo = new THREE.IcosahedronGeometry(0.23, 0);
  const pebbleMat = new THREE.MeshStandardMaterial({ color: 0x62594f, roughness: 1, flatShading: true });
  disposables.push(pebbleMat);
  addInstanced(pebbleGeo, pebbleMat, scatter.length, (i, dummy) => {
    const item = scatter[i];
    dummy.position.set(item.x + 0.5, item.y + 0.08, item.z - 0.35);
    dummy.rotation.set(0, item.yaw, 0);
    dummy.scale.set(item.scale, item.scale * 0.55, item.scale * 1.2);
  }, false);

  // Fine roadside grasses and a broken carpet of pine needles on the plateau.
  const tuftGeo = new THREE.ConeGeometry(0.32, 0.85, 4);
  tuftGeo.translate(0, 0.35, 0);
  addInstanced(tuftGeo, nature.fernGrass, bushPositions.length * 2, (i, dummy) => {
    const bush = bushPositions[Math.floor(i / 2)];
    dummy.position.set(bush.x + (i % 2 ? 1.0 : -0.9), bush.y + 0.12, bush.z + (i % 2 ? -0.5 : 0.6));
    dummy.rotation.set(0, bush.r, (i % 2 ? 1 : -1) * 0.15);
    dummy.scale.setScalar(bush.s * 0.8);
  }, false);

  const needleGeo = new THREE.CircleGeometry(1, 7);
  needleGeo.rotateX(-Math.PI / 2);
  const needleMat = new THREE.MeshStandardMaterial({ color: 0x69492e, roughness: 1, side: THREE.DoubleSide });
  disposables.push(needleMat);
  const needleSamples = track.samples.filter(
    (sample, i) => (sample.zone === 'forest' || sample.zone === 'plateau') && i % 5 === 0
  );
  addInstanced(needleGeo, needleMat, needleSamples.length, (i, dummy) => {
    const sample = needleSamples[i];
    const side = i % 2 ? 1 : -1;
    const offset = sample.width * 0.5 + 0.7;
    const x = sample.position.x + sample.right.x * offset * side;
    const z = sample.position.z + sample.right.z * offset * side;
    dummy.position.set(x, track.getTerrainHeight(x, z).height + 0.09, z);
    dummy.rotation.set(0, i * 1.7, 0);
    dummy.scale.set(1.3, 1, 2.2);
  }, false);

  // Upright Multi-Lobe Dark Scrub Bushes along road shoulders (replaces inverted cones)
  const bushLobe1 = new THREE.DodecahedronGeometry(0.65, 0);
  bushLobe1.scale(1.15, 0.78, 1.05);
  bushLobe1.translate(0, 0.42, 0);
  const bushLobe2 = new THREE.DodecahedronGeometry(0.52, 0);
  bushLobe2.scale(1.0, 0.75, 1.0);
  bushLobe2.translate(0.45, 0.34, 0.25);
  const bushLobe3 = new THREE.DodecahedronGeometry(0.48, 0);
  bushLobe3.scale(1.0, 0.72, 1.0);
  bushLobe3.translate(-0.4, 0.32, -0.22);

  addInstanced(
    bushLobe1,
    nature.fernGrass,
    bushPositions.length,
    (i, d) => {
      const f = bushPositions[i];
      d.position.set(f.x, f.y, f.z);
      d.rotation.set(0, f.r, 0);
      d.scale.set(f.s * 1.15, f.s * 0.9, f.s * 1.15);
    },
    false
  );
  addInstanced(
    bushLobe2,
    nature.fernGrass,
    bushPositions.length,
    (i, d) => {
      const f = bushPositions[i];
      d.position.set(f.x, f.y, f.z);
      d.rotation.set(0, f.r + 0.6, 0);
      d.scale.set(f.s, f.s * 0.85, f.s);
    },
    false
  );
  addInstanced(
    bushLobe3,
    nature.fernGrass,
    bushPositions.length,
    (i, d) => {
      const f = bushPositions[i];
      d.position.set(f.x, f.y, f.z);
      d.rotation.set(0, f.r - 0.5, 0);
      d.scale.set(f.s, f.s * 0.82, f.s);
    },
    false
  );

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
    barriers.register(g.trackDist, segGroup.position, g.outward, segGroup, 1.45);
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
    barriers.register(c.trackDist, cone.position, c.outward, cone, 0.85);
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
    barriers.register(dist, signGroup.position, s.right.clone().negate(), signGroup, 1.2);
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

  // 7. VOLUMETRIC INKUNGU MIST BANKS & GOLDEN SUNBEAM SHAFTS
  const mistCenters: number[] = [];
  const mistSizes: number[] = [];
  const mistPhases: number[] = [];
  for (let d = 1380; d < STAGE_TOTAL_METERS; d += 72) {
    const sample = track.getSampleAtDistance(d);
    const spread = (rand() - 0.5) * 24;
    mistCenters.push(
      sample.position.x + sample.right.x * spread,
      sample.position.y + 3.2 + rand() * 4.5,
      sample.position.z + sample.right.z * spread
    );
    mistSizes.push(24 + rand() * 18);
    mistPhases.push(rand() * Math.PI * 2);
  }

  // Camera-facing quads avoid hardware point-size limits while remaining one draw call.
  const mistBase = new THREE.PlaneGeometry(1, 1);
  const mistGeo = new THREE.InstancedBufferGeometry();
  mistGeo.index = mistBase.index;
  mistGeo.setAttribute('position', mistBase.getAttribute('position'));
  mistGeo.setAttribute('uv', mistBase.getAttribute('uv'));
  mistGeo.setAttribute('aCenter', new THREE.InstancedBufferAttribute(new Float32Array(mistCenters), 3));
  mistGeo.setAttribute('aSize', new THREE.InstancedBufferAttribute(new Float32Array(mistSizes), 1));
  mistGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(new Float32Array(mistPhases), 1));
  mistGeo.instanceCount = mistSizes.length;
  const mistMat = new THREE.ShaderMaterial({
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uMap: { value: textures.mistPuff },
      uTime: shaderTime,
      uOpacity: { value: 0 },
    },
    vertexShader: `
      attribute vec3 aCenter;
      attribute float aSize;
      attribute float aPhase;
      uniform float uTime;
      varying vec2 vMistUv;
      #include <fog_pars_vertex>
      void main() {
        vMistUv = uv;
        vec3 center = aCenter;
        center.x += sin(uTime * 0.28 + aPhase) * 3.5;
        center.z += sin(uTime * 0.19 + aPhase * 1.7) * 1.3;
        center.y += sin(uTime * 0.16 + aPhase) * 0.5;
        vec4 mvPosition = modelViewMatrix * vec4(center, 1.0);
        mvPosition.xy += position.xy * vec2(aSize, aSize * 0.65);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uOpacity;
      varying vec2 vMistUv;
      #include <fog_pars_fragment>
      void main() {
        vec4 puff = texture2D(uMap, vMistUv);
        gl_FragColor = vec4(puff.rgb, puff.a * uOpacity);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
    fog: true,
  });
  const mistMesh = new THREE.Mesh(mistGeo, mistMat);
  // The banks span much of the stage, and are displaced in the shader.
  mistMesh.frustumCulled = false;
  root.add(mistMesh);
  disposables.push(mistBase, mistGeo, mistMat);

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

  const beamCoords: [number, number, number][] = [
    [SAWMILL_CENTER.x - 4, SAWMILL_CENTER.y + 18, SAWMILL_CENTER.z - 8],
    [SAWMILL_CENTER.x + 12, SAWMILL_CENTER.y + 19, SAWMILL_CENTER.z + 6],
    [185, 76, -605],
    [15, 114, -1185],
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

  const updateAtmosphere = (time: number, fogDensity: number, gymkhanaProgress: number) => {
    sunbeamMat.opacity = THREE.MathUtils.lerp(0.11, 0.035, THREE.MathUtils.clamp((fogDensity - 0.0042) / 0.017, 0, 1));
    shaderTime.value = time;
    // Windsock flutter in Sawmill breeze
    windsockMesh.rotation.y = Math.sin(time * 2.4) * 0.22 + 0.4;
    windsockMesh.rotation.z = Math.sin(time * 3.8) * 0.08 - 0.14;

    // Restrained Tyhume water current scroll & subtle surface ripple
    textures.waterSurface.offset.x = (-time * 0.025) % 1;
    textures.waterBump.offset.x = (-time * 0.035) % 1;
    textures.waterBump.offset.y = Math.sin(time * 0.65) * 0.02;
    waterMesh.position.y = track.riverSpec.waterY;

    // Mist density scales smoothly as player ascends into Inkungu plateau
    mistMat.uniforms.uTime.value = time;
    mistMat.uniforms.uOpacity.value = THREE.MathUtils.clamp((fogDensity - 0.004) * 28, 0.08, 0.55);

    // Sawmill Gymkhana ring feedback
    gymkhanaRingMat.opacity = gymkhanaProgress >= 1 ? 0.72 : 0.35 + Math.sin(time * 3.0) * 0.12;
    gymkhanaRingMat.color.setHex(gymkhanaProgress >= 1 ? 0x52c46b : 0xe6b432);
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return {
    root,
    visualGround: new VisualGround([terrainMesh, roadMesh, padMesh]),
    occluders,
    barriers,
    solidColliders: new StaticObstacleGrid(solidColliders),
    windsockMesh,
    mistMesh,
    sunbeamMeshes,
    waterMesh,
    addWaterRipple,
    gymkhanaRingMat,
    updateAtmosphere,
    dispose,
  };
}
