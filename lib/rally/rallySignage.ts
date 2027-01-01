import * as THREE from 'three';
import type { AnyRallyTrack } from './physics.ts';
import type { DestructibleBarrierSystem } from './barriers.ts';

export type StartLightPhase = 'off' | '3' | '2' | '1' | 'go';

export interface StartLightsController {
  setPhase: (phase: StartLightPhase) => void;
  dispose: () => void;
}

export interface RallySignageHandles {
  startLights: StartLightsController;
  signCount: number;
  delineatorCount: number;
  dispose: () => void;
}

export interface RallySignageOptions {
  totalDistanceM: number;
  roadHalfWidthAt: (distanceM: number, sampleWidth: number) => number;
  splitDistancesM: readonly number[];
  startDistanceM?: number;
  finishDistanceM?: number;
  waterDriftDistanceM?: number;
  crestDistancesM?: readonly number[];
  culledZonesM?: readonly (readonly [number, number])[];
  roadSurfaceOffsetAt?: (distanceM: number) => number;
  /** Optional rendered-mesh height sampler (VisualGround) so posts/signs never float above recessed shoulders. */
  groundHeightAt?: (x: number, z: number) => number;
}

export const RALLY_START_LINE_DIST_M = 15.2;

function makeCanvas(w: number, h: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D | null } | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  return { canvas, ctx };
}

function finalizeTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function createStartFinishLineTexture(label: 'START' | 'FINISH'): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 160);
  if (!pair?.ctx) return null;
  const { canvas, ctx } = pair;
  ctx.clearRect(0, 0, 512, 160);

  // Checkered band
  const cols = 16;
  const cellW = 512 / cols;
  const rowH = 26;
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < cols; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? 'rgba(248,250,252,0.92)' : 'rgba(24,20,18,0.86)';
      ctx.fillRect(c * cellW, r * rowH, cellW, rowH);
    }
  }

  // Painted solid edge strip + bold road text
  ctx.fillStyle = label === 'START' ? 'rgba(224,168,46,0.94)' : 'rgba(176,58,46,0.94)';
  ctx.fillRect(0, 54, 512, 10);

  ctx.fillStyle = 'rgba(248,250,252,0.95)';
  ctx.font = '900 72px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, 256, 114);

  return finalizeTexture(canvas);
}

export function createRallyBannerTexture(
  title: string,
  subtitle: string,
  accentHex: string
): THREE.CanvasTexture | null {
  const pair = makeCanvas(512, 112);
  if (!pair?.ctx) return null;
  const { canvas, ctx } = pair;

  ctx.fillStyle = '#191512';
  ctx.fillRect(0, 0, 512, 112);

  // Top & bottom motorsport accent bars
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 512, 12);
  ctx.fillRect(0, 100, 512, 12);

  // Subtle checkered end tabs
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 2; c++) {
      const dark = (r + c) % 2 === 0;
      ctx.fillStyle = dark ? '#f5efea' : '#2a2420';
      ctx.fillRect(8 + c * 14, 28 + r * 14, 14, 14);
      ctx.fillRect(476 + c * 14, 28 + r * 14, 14, 14);
    }
  }

  const maxTextW = 416;
  ctx.fillStyle = '#f8f5f0';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let titlePx = 36;
  while (titlePx > 18) {
    ctx.font = `900 ${titlePx}px sans-serif`;
    if (ctx.measureText(title).width <= maxTextW) break;
    titlePx -= 2;
  }
  ctx.fillText(title, 256, 40, maxTextW);

  ctx.fillStyle = accentHex;
  let subPx = 19;
  while (subPx > 11) {
    ctx.font = `800 ${subPx}px sans-serif`;
    if (ctx.measureText(subtitle).width <= maxTextW) break;
    subPx -= 1;
  }
  let fitSub = subtitle;
  if (ctx.measureText(fitSub).width > maxTextW) {
    while (fitSub.length > 4 && ctx.measureText(fitSub + '…').width > maxTextW) {
      fitSub = fitSub.slice(0, -1);
    }
    fitSub = fitSub.trimEnd() + '…';
  }
  ctx.fillText(fitSub, 256, 78, maxTextW);

  return finalizeTexture(canvas);
}

export function createMultiChevronTexture(
  chevrons: 1 | 2 | 3,
  bgHex: string,
  fgHex: string
): THREE.CanvasTexture | null {
  const w = chevrons === 1 ? 160 : chevrons === 2 ? 256 : 320;
  const pair = makeCanvas(w, 128);
  if (!pair?.ctx) return null;
  const { canvas, ctx } = pair;

  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, w, 128);
  ctx.strokeStyle = '#181412';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, w - 8, 120);

  ctx.fillStyle = fgHex;
  const step = w / chevrons;
  for (let i = 0; i < chevrons; i++) {
    const cx = i * step + step * 0.5;
    const halfW = step * 0.28;
    const thick = step * 0.24;
    ctx.beginPath();
    ctx.moveTo(cx - halfW, 18);
    ctx.lineTo(cx - halfW + thick, 18);
    ctx.lineTo(cx + halfW, 64);
    ctx.lineTo(cx - halfW + thick, 110);
    ctx.lineTo(cx - halfW, 110);
    ctx.lineTo(cx + halfW - thick, 64);
    ctx.closePath();
    ctx.fill();
  }

  return finalizeTexture(canvas);
}

export function createWarningSignTexture(
  symbol: 'hairpin-l' | 'hairpin-r' | 'crest' | 'water' | 'split' | 'dist',
  text: string
): THREE.CanvasTexture | null {
  const pair = makeCanvas(256, 256);
  if (!pair?.ctx) return null;
  const { canvas, ctx } = pair;

  if (symbol === 'dist') {
    ctx.fillStyle = '#f8f5f0';
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = '#181412';
    ctx.lineWidth = 18;
    ctx.strokeRect(9, 9, 238, 238);
    ctx.fillStyle = '#b03a2e';
    ctx.fillRect(18, 18, 220, 44);
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 28px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FINISH', 128, 42);
    ctx.fillStyle = '#181412';
    ctx.font = '900 84px sans-serif';
    ctx.fillText(text, 128, 160);
    return finalizeTexture(canvas);
  }

  if (symbol === 'split') {
    ctx.fillStyle = '#191512';
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = '#e0a82e';
    ctx.lineWidth = 16;
    ctx.strokeRect(8, 8, 240, 240);
    ctx.fillStyle = '#e0a82e';
    ctx.font = '900 40px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('SECTOR', 128, 84);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 92px sans-serif';
    ctx.fillText(text, 128, 168);
    return finalizeTexture(canvas);
  }

  // High-visibility yellow/black diamond warning board
  ctx.fillStyle = '#e6b42e';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = '#181412';
  ctx.lineWidth = 18;
  ctx.strokeRect(9, 9, 238, 238);

  ctx.strokeStyle = '#181412';
  ctx.fillStyle = '#181412';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 18;

  if (symbol === 'hairpin-l' || symbol === 'hairpin-r') {
    const dir = symbol === 'hairpin-r' ? 1 : -1;
    ctx.save();
    ctx.translate(128, 118);
    ctx.scale(dir, 1);
    ctx.beginPath();
    ctx.moveTo(-42, 62);
    ctx.lineTo(-42, -32);
    ctx.arc(0, -32, 42, Math.PI, 0, false);
    ctx.lineTo(42, 22);
    ctx.stroke();
    // Arrowhead
    ctx.beginPath();
    ctx.moveTo(14, 10);
    ctx.lineTo(42, 50);
    ctx.lineTo(70, 10);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else if (symbol === 'crest') {
    ctx.beginPath();
    ctx.moveTo(36, 152);
    ctx.quadraticCurveTo(128, 28, 220, 152);
    ctx.stroke();
  } else if (symbol === 'water') {
    ctx.lineWidth = 14;
    for (let r = 0; r < 2; r++) {
      const y = 96 + r * 40;
      ctx.beginPath();
      ctx.moveTo(40, y);
      ctx.quadraticCurveTo(84, y - 24, 128, y);
      ctx.quadraticCurveTo(172, y + 24, 216, y);
      ctx.stroke();
    }
  }

  ctx.fillStyle = '#181412';
  ctx.font = '900 34px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 128, 206);

  return finalizeTexture(canvas);
}

/**
 * Adds a painted road start/finish checkered strip slightly lifted above the ribbon surface.
 */
export function createRoadLineMesh(
  track: AnyRallyTrack,
  distanceM: number,
  halfWidth: number,
  label: 'START' | 'FINISH',
  surfaceOffset = 0.112
): { mesh: THREE.Mesh; disposables: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] } {
  const s = track.getSampleAtDistance(distanceM);
  const tex = createStartFinishLineTexture(label);
  // Decal spans ~90% of the road width, hugging the ribbon surface
  const geo = new THREE.PlaneGeometry(halfWidth * 1.8, 2.35);
  geo.rotateX(-Math.PI / 2);
  // Orient so label reads right-side up when driving forward along s.tangent
  const mat = new THREE.MeshBasicMaterial({
    map: tex ?? undefined,
    color: tex ? 0xffffff : label === 'START' ? 0xe0a82e : 0xf8fafc,
    transparent: Boolean(tex),
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = label === 'START' ? 'rally-start-line' : 'rally-finish-line';
  mesh.position.set(s.position.x, s.position.y + surfaceOffset + 0.035, s.position.z);
  const yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
  const slopePitch = Math.asin(THREE.MathUtils.clamp(s.tangent.y, -0.35, 0.35));
  mesh.rotation.order = 'YXZ';
  mesh.rotation.y = yaw;
  mesh.rotation.x = slopePitch;
  mesh.renderOrder = 2;

  const disposables: (THREE.BufferGeometry | THREE.Material | THREE.Texture)[] = [geo, mat];
  if (tex) disposables.push(tex);
  return { mesh, disposables };
}

/**
 * Creates a rally feather flag (red/amber/white) mounted beside start/finish gantries.
 */
function createRallyFlag(
  colorHex: number,
  poleMat: THREE.Material,
  poleGeo: THREE.BufferGeometry,
  bannerGeo: THREE.BufferGeometry
): { group: THREE.Group; mat: THREE.MeshStandardMaterial } {
  const group = new THREE.Group();
  const pole = new THREE.Mesh(poleGeo, poleMat);
  pole.castShadow = true;
  group.add(pole);
  const mat = new THREE.MeshStandardMaterial({
    color: colorHex,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  const banner = new THREE.Mesh(bannerGeo, mat);
  banner.position.set(0.32, 2.35, 0);
  banner.castShadow = true;
  group.add(banner);
  return { group, mat };
}

/**
 * Creates a gantry-mounted 4-lamp start light tree (3 red + 1 green GO) synced with countdown.
 */
export function createStartLightTree(): {
  group: THREE.Group;
  controller: StartLightsController;
  disposables: (THREE.BufferGeometry | THREE.Material)[];
} {
  const group = new THREE.Group();
  group.name = 'rally-start-light-tree';

  const housingGeo = new THREE.BoxGeometry(2.55, 0.68, 0.28);
  const housingMat = new THREE.MeshStandardMaterial({ color: 0x161412, roughness: 0.6, metalness: 0.35 });
  const housing = new THREE.Mesh(housingGeo, housingMat);
  housing.castShadow = true;
  group.add(housing);

  const lensGeo = new THREE.CircleGeometry(0.19, 16);
  const mats: THREE.MeshStandardMaterial[] = [];
  const xs = [-0.84, -0.28, 0.28, 0.84];
  const baseColors = [0x3b1010, 0x3b1010, 0x3b1010, 0x0f2d1b];

  for (let i = 0; i < 4; i++) {
    const mat = new THREE.MeshStandardMaterial({
      color: baseColors[i],
      emissive: i === 3 ? 0x10b981 : 0xef4444,
      emissiveIntensity: 0,
      roughness: 0.25,
    });
    mats.push(mat);
    const lens = new THREE.Mesh(lensGeo, mat);
    // Face approaching cars (local +Z on a group oriented with lookAt(pos + tangent) -> wait, lookAt faces +Z forward, so approaching car sees -Z!)
    lens.position.set(xs[i], 0, -0.145);
    lens.rotation.y = Math.PI;
    group.add(lens);

    // Rear mirror lens for consistency on title camera angle
    const lensBack = new THREE.Mesh(lensGeo, mat);
    lensBack.position.set(xs[i], 0, 0.145);
    group.add(lensBack);
  }

  const disposables: (THREE.BufferGeometry | THREE.Material)[] = [housingGeo, housingMat, lensGeo, ...mats];

  const setPhase = (phase: StartLightPhase) => {
    const litReds = phase === '3' ? 1 : phase === '2' ? 2 : phase === '1' ? 3 : 0;
    const isGo = phase === 'go';
    for (let i = 0; i < 3; i++) {
      const active = i < litReds;
      mats[i].color.setHex(active ? 0xff4433 : 0x3b1010);
      mats[i].emissiveIntensity = active ? 3.2 : 0;
    }
    mats[3].color.setHex(isGo ? 0x34d399 : 0x0f2d1b);
    mats[3].emissiveIntensity = isGo ? 3.4 : 0;
  };

  return {
    group,
    controller: {
      setPhase,
      dispose: () => {
        // disposed via outer disposables array
      },
    },
    disposables,
  };
}

/**
 * Adds flanking rally feather flags + red/white timing bollards beside a start or finish line.
 */
export function addStartFinishFlankProps(
  track: AnyRallyTrack,
  distanceM: number,
  halfWidth: number,
  root: THREE.Group,
  disposables: { dispose: () => void }[],
  isFinish: boolean,
  groundHeightAt?: (x: number, z: number) => number
): void {
  const s = track.getSampleAtDistance(distanceM);
  const poleGeo = new THREE.CylinderGeometry(0.04, 0.055, 3.3, 6);
  poleGeo.translate(0, 1.65, 0);
  const bannerGeo = new THREE.PlaneGeometry(0.62, 1.65);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x262320, roughness: 0.75, metalness: 0.35 });
  disposables.push(poleGeo, bannerGeo, poleMat);

  const offsets: readonly [number, -1 | 1, number][] = isFinish
    ? [
        [-8, -1, 0xf8fafc],
        [-8, 1, 0xf8fafc],
        [6, -1, 0xb03a2e],
        [6, 1, 0xb03a2e],
      ]
    : [
        [-10, -1, 0xb03a2e],
        [-10, 1, 0xb03a2e],
        [1.5, -1, 0xe0a82e],
        [1.5, 1, 0xe0a82e],
        [9.5, -1, 0xb03a2e],
        [9.5, 1, 0xb03a2e],
      ];

  for (const [dOff, side, color] of offsets) {
    const sample = track.getSampleAtDistance(Math.max(0, Math.min(track.samples[track.samples.length - 1].distance, distanceM + dOff)));
    const lat = side * (halfWidth + 2.75);
    const fx = sample.position.x + sample.right.x * lat;
    const fz = sample.position.z + sample.right.z * lat;
    const fy = groundHeightAt ? groundHeightAt(fx, fz) : track.getTerrainHeight(fx, fz, false).height;
    const flag = createRallyFlag(color, poleMat, poleGeo, bannerGeo);
    flag.group.position.set(fx, fy - 0.14, fz);
    flag.group.rotation.y = Math.atan2(s.right.x, s.right.z);
    root.add(flag.group);
    disposables.push(flag.mat);
  }
}

/**
 * Populates directional rally signage across ANY track (R345 Classic, Katberg R351, Katberg Rev):
 * - Single/double/triple high-contrast chevron turn boards on outside bends
 * - Advance hairpin warning diamonds ahead of tight corners
 * - Stage hazard signs (water drift / blind crests)
 * - Sector split boards matching splitDistancesM
 * - Distance-to-finish countdown boards (500m, 300m, 200m, 100m)
 * - Subtle white/amber reflective roadside delineator posts on straighter sections
 */
export function populateRallySignage(
  track: AnyRallyTrack,
  root: THREE.Group,
  barriers: DestructibleBarrierSystem,
  disposables: { dispose: () => void }[],
  opts: RallySignageOptions
): { signCount: number; delineatorCount: number } {
  const signageGroup = new THREE.Group();
  signageGroup.name = 'RallyDirectionalSignage';

  const postGeo = new THREE.BoxGeometry(0.11, 1.0, 0.11);
  postGeo.translate(0, 0.5, 0);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x3b2f24, roughness: 0.92 });
  const delinGeo = new THREE.BoxGeometry(0.1, 0.92, 0.04);
  delinGeo.translate(0, 0.46, 0);
  const delinMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.55 });
  const reflGeo = new THREE.BoxGeometry(0.11, 0.18, 0.055);
  const reflAmberMat = new THREE.MeshStandardMaterial({
    color: 0xe8a832,
    emissive: 0xb87414,
    emissiveIntensity: 0.25,
    roughness: 0.35,
  });
  const reflWhiteMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: 0xbfd4e0,
    emissiveIntensity: 0.18,
    roughness: 0.35,
  });

  const chev1Tex = createMultiChevronTexture(1, '#e8b42a', '#181412');
  const chev2Tex = createMultiChevronTexture(2, '#e8b42a', '#181412');
  const chev3Tex = createMultiChevronTexture(3, '#c23c2a', '#f8fafc');
  const chev1Mat = new THREE.MeshStandardMaterial({ map: chev1Tex ?? undefined, color: chev1Tex ? 0xffffff : 0xe8b42a, roughness: 0.65 });
  const chev2Mat = new THREE.MeshStandardMaterial({ map: chev2Tex ?? undefined, color: chev2Tex ? 0xffffff : 0xe8b42a, roughness: 0.65 });
  const chev3Mat = new THREE.MeshStandardMaterial({ map: chev3Tex ?? undefined, color: chev3Tex ? 0xffffff : 0xc23c2a, roughness: 0.65 });

  const chev1Geo = new THREE.BoxGeometry(1.15, 0.86, 0.08);
  const chev2Geo = new THREE.BoxGeometry(1.85, 0.88, 0.08);
  const chev3Geo = new THREE.BoxGeometry(2.35, 0.92, 0.08);
  const squareSignGeo = new THREE.BoxGeometry(1.12, 1.12, 0.08);

  const hpLTex = createWarningSignTexture('hairpin-l', 'SHARP L');
  const hpRTex = createWarningSignTexture('hairpin-r', 'SHARP R');
  const crestTex = createWarningSignTexture('crest', 'CREST');
  const waterTex = createWarningSignTexture('water', 'FORD');

  const hpLMat = new THREE.MeshStandardMaterial({ map: hpLTex ?? undefined, color: hpLTex ? 0xffffff : 0xe6b42e, roughness: 0.65 });
  const hpRMat = new THREE.MeshStandardMaterial({ map: hpRTex ?? undefined, color: hpRTex ? 0xffffff : 0xe6b42e, roughness: 0.65 });
  const crestMat = new THREE.MeshStandardMaterial({ map: crestTex ?? undefined, color: crestTex ? 0xffffff : 0xe6b42e, roughness: 0.65 });
  const waterMat = new THREE.MeshStandardMaterial({ map: waterTex ?? undefined, color: waterTex ? 0xffffff : 0xe6b42e, roughness: 0.65 });

  disposables.push(
    postGeo, postMat, delinGeo, delinMat, reflGeo, reflAmberMat, reflWhiteMat,
    chev1Mat, chev2Mat, chev3Mat, chev1Geo, chev2Geo, chev3Geo, squareSignGeo,
    hpLMat, hpRMat, crestMat, waterMat
  );
  for (const t of [chev1Tex, chev2Tex, chev3Tex, hpLTex, hpRTex, crestTex, waterTex]) {
    if (t) disposables.push(t);
  }

  const total = opts.totalDistanceM;
  const startM = opts.startDistanceM ?? RALLY_START_LINE_DIST_M;
  const finishM = opts.finishDistanceM ?? total - 12;

  const isCulled = (d: number): boolean => {
    if (d < startM + 26 || d > finishM - 24) return true;
    if (opts.culledZonesM) {
      for (const [a, b] of opts.culledZonesM) {
        if (d >= a && d <= b) return true;
      }
    }
    return false;
  };

  const placeSign = (
    dist: number,
    side: -1 | 1,
    extraLat: number,
    boardGeo: THREE.BufferGeometry,
    boardMat: THREE.Material,
    mirrorX = 1,
    tiltZ = 0,
    boardHeight = 1.48,
    knockable = true
  ) => {
    const s = track.getSampleAtDistance(dist);
    const hw = opts.roadHalfWidthAt(dist, s.width);
    const x = s.position.x + s.right.x * side * (hw + extraLat);
    const z = s.position.z + s.right.z * side * (hw + extraLat);
    const terrainY = opts.groundHeightAt ? opts.groundHeightAt(x, z) : track.getTerrainHeight(x, z, false).height;
    const baseY = Math.min(terrainY, s.position.y) - 0.18;
    const postH = Math.max(1.2, s.position.y + boardHeight - baseY);

    const g = new THREE.Group();
    g.position.set(x, baseY, z);
    // Face approaching car (local +Z faces back toward lower distanceM)
    g.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);

    const post = new THREE.Mesh(postGeo, postMat);
    post.scale.y = postH;
    post.castShadow = true;
    g.add(post);

    const board = new THREE.Mesh(boardGeo, boardMat);
    board.position.y = postH;
    board.scale.x = mirrorX;
    board.rotation.z = tiltZ;
    board.castShadow = true;
    g.add(board);

    signageGroup.add(g);
    if (knockable) {
      barriers.register(dist, g.position, s.right.clone().multiplyScalar(side), g, 0.42);
    }
    signCount++;
  };

  let signCount = 0;
  let delineatorCount = 0;
  let lastWarningDist = -999;
  let lastChevronDist = -999;
  let lastDelineatorDist = -999;

  // 1. Directional curve chevrons + advance sharp-turn warnings across the entire stage
  for (let d = Math.round(startM + 36); d < finishM - 30; d += 12) {
    if (isCulled(d)) continue;
    const s = track.getSampleAtDistance(d);
    const prevT = track.getSampleAtDistance(Math.max(0, d - 14)).tangent;
    const nextT = track.getSampleAtDistance(Math.min(total, d + 14)).tangent;
    const turn = prevT.x * nextT.z - prevT.z * nextT.x;
    const curv = s.curvature;

    if (curv >= 0.011 && d - lastChevronDist >= 24) {
      const outerSide: -1 | 1 = turn >= 0 ? -1 : 1;
      const mirror = turn >= 0 ? 1 : -1;
      if (curv >= 0.026) {
        placeSign(d, outerSide, 1.35, chev3Geo, chev3Mat, mirror, 0, 1.52, true);
        // Advance warning board ~36m earlier on the outer verge
        if (d - lastWarningDist >= 110 && !isCulled(d - 36)) {
          placeSign(
            d - 36,
            outerSide,
            1.45,
            squareSignGeo,
            turn >= 0 ? hpRMat : hpLMat,
            1,
            0,
            1.65,
            true
          );
          lastWarningDist = d;
        }
      } else if (curv >= 0.017) {
        placeSign(d, outerSide, 1.3, chev2Geo, chev2Mat, mirror, 0, 1.48, true);
      } else {
        placeSign(d, outerSide, 1.25, chev1Geo, chev1Mat, mirror, 0, 1.44, true);
      }
      lastChevronDist = d;
    } else if (d - lastDelineatorDist >= 36) {
      // Alternating reflective delineator posts along straighter sections
      const side: -1 | 1 = delineatorCount % 2 === 0 ? 1 : -1;
      const hw = opts.roadHalfWidthAt(d, s.width);
      const x = s.position.x + s.right.x * side * (hw + 0.85);
      const z = s.position.z + s.right.z * side * (hw + 0.85);
      const py = (opts.groundHeightAt ? opts.groundHeightAt(x, z) : track.getTerrainHeight(x, z, false).height) - 0.12;
      const dg = new THREE.Group();
      dg.position.set(x, py, z);
      dg.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);
      const post = new THREE.Mesh(delinGeo, delinMat);
      const refl = new THREE.Mesh(reflGeo, side === 1 ? reflAmberMat : reflWhiteMat);
      refl.position.y = 0.72;
      dg.add(post, refl);
      signageGroup.add(dg);
      delineatorCount++;
      lastDelineatorDist = d;
    }
  }

  // 2. Water drift / ford advance warnings
  if (opts.waterDriftDistanceM !== undefined) {
    for (const off of [-48, -22]) {
      const wd = opts.waterDriftDistanceM + off;
      if (wd > startM + 20 && !isCulled(wd)) {
        placeSign(wd, 1, 1.45, squareSignGeo, waterMat, 1, 0, 1.65, true);
      }
    }
  }

  // 3. Blind crest advance warning signs
  if (opts.crestDistancesM) {
    for (const cd of opts.crestDistancesM) {
      const wd = cd - 38;
      if (wd > startM + 30 && wd < finishM - 40 && !isCulled(wd)) {
        placeSign(wd, 1, 1.45, squareSignGeo, crestMat, 1, 0, 1.65, true);
      }
    }
  }

  // 4. Sector split checkpoint boards (matching telemetry splitDistancesM)
  for (let i = 0; i < opts.splitDistancesM.length; i++) {
    const sd = opts.splitDistancesM[i];
    if (sd <= startM + 40 || sd >= finishM - 40 || isCulled(sd)) continue;
    const splitTex = createWarningSignTexture('split', String(i + 1));
    const splitMat = new THREE.MeshStandardMaterial({
      map: splitTex ?? undefined,
      color: splitTex ? 0xffffff : 0xe0a82e,
      roughness: 0.62,
    });
    disposables.push(splitMat);
    if (splitTex) disposables.push(splitTex);
    placeSign(sd, 1, 1.55, squareSignGeo, splitMat, 1, 0, 1.85, false);
    placeSign(sd, -1, 1.55, squareSignGeo, splitMat, 1, 0, 1.85, false);
  }

  // 5. Distance-to-finish countdown boards (500m, 300m, 200m, 100m)
  for (const rem of [500, 300, 200, 100]) {
    const d = finishM - rem;
    if (d <= startM + 80 || isCulled(d)) continue;
    const distTex = createWarningSignTexture('dist', `${rem}m`);
    const distMat = new THREE.MeshStandardMaterial({
      map: distTex ?? undefined,
      color: distTex ? 0xffffff : 0xf8f5f0,
      roughness: 0.6,
    });
    disposables.push(distMat);
    if (distTex) disposables.push(distTex);
    placeSign(d, 1, 1.45, squareSignGeo, distMat, 1, 0, 1.72, true);
    if (rem <= 200) {
      placeSign(d, -1, 1.45, squareSignGeo, distMat, 1, 0, 1.72, true);
    }
  }

  root.add(signageGroup);
  return { signCount, delineatorCount };
}
