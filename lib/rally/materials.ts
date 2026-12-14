import * as THREE from 'three';

export interface NatureMaterialSet {
  pineNeedle: THREE.MeshStandardMaterial;
  pineBark: THREE.MeshStandardMaterial;
  yellowwoodLeaf: THREE.MeshStandardMaterial;
  yellowwoodBark: THREE.MeshStandardMaterial;
  acaciaCanopy: THREE.MeshStandardMaterial;
  cliffRock: THREE.MeshStandardMaterial;
  mossRock: THREE.MeshStandardMaterial;
  fernGrass: THREE.MeshStandardMaterial;
  wildFlower: THREE.MeshStandardMaterial;
  deadWood: THREE.MeshStandardMaterial;
  clayCutting: THREE.MeshStandardMaterial;
}

export interface SharedCarMaterials {
  emberBody: THREE.MeshStandardMaterial;
  slateBody: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  headlight: THREE.MeshStandardMaterial;
  taillight: THREE.MeshStandardMaterial;
  metallic: THREE.MeshStandardMaterial;
  tireRubber: THREE.MeshStandardMaterial;
}

export interface WorldTextures {
  roadClay: THREE.CanvasTexture;
  roadRoughness: THREE.CanvasTexture;
  roadBump: THREE.CanvasTexture;
  corrugatedRust: THREE.CanvasTexture;
  chevronSign: THREE.CanvasTexture;
  softSprite: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  mistPuff: THREE.CanvasTexture;
  waterSurface: THREE.CanvasTexture;
  waterBump: THREE.CanvasTexture;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

/**
 * Generates paired procedural CanvasTextures (Albedo, Roughness, Bump) for the weathered Eastern Cape gravel/earth road:
 * - Natural ochre-earth gravel base (#8f6d4a)
 * - Compacted darker wheel-track grooves at u = 0.32 and u = 0.68 (#634830)
 * - Weathered gravel edges at u < 0.14 and u > 0.86
 */
function createRuttedRoadTextures(maxAniso: number): {
  albedo: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 512;
  const [cAlb, ctxAlb] = makeCanvas(S, S);
  const [cRgh, ctxRgh] = makeCanvas(S, S);
  const [cBmp, ctxBmp] = makeCanvas(S, S);

  // 1. Base fills: weathered ochre-earth (#8f6d4a)
  ctxAlb.fillStyle = '#8f6d4a';
  ctxAlb.fillRect(0, 0, S, S);

  ctxRgh.fillStyle = '#efefef'; // ~0.94 matte gravel roughness
  ctxRgh.fillRect(0, 0, S, S);

  ctxBmp.fillStyle = '#909090'; // mid elevation
  ctxBmp.fillRect(0, 0, S, S);

  // 2. Lighter weathered gravel shoulders (u < 0.16 and u > 0.84)
  const shoulderL = ctxAlb.createLinearGradient(0, 0, S * 0.18, 0);
  shoulderL.addColorStop(0, 'rgba(176, 152, 120, 0.72)');
  shoulderL.addColorStop(1, 'rgba(176, 152, 120, 0)');
  ctxAlb.fillStyle = shoulderL;
  ctxAlb.fillRect(0, 0, S * 0.18, S);

  const shoulderR = ctxAlb.createLinearGradient(S, 0, S * 0.82, 0);
  shoulderR.addColorStop(0, 'rgba(176, 152, 120, 0.72)');
  shoulderR.addColorStop(1, 'rgba(176, 152, 120, 0)');
  ctxAlb.fillStyle = shoulderR;
  ctxAlb.fillRect(S * 0.82, 0, S * 0.18, S);

  // Shoulders are rougher in roughnessMap
  ctxRgh.fillStyle = 'rgba(250, 250, 250, 0.75)';
  ctxRgh.fillRect(0, 0, S * 0.12, S);
  ctxRgh.fillRect(S * 0.88, 0, S * 0.12, S);

  // 3. Compacted darker wheel-track grooves at u = 0.32 and u = 0.68 (#634830)
  const drawRut = (uCenter: number) => {
    const cx = uCenter * S;
    const halfW = S * 0.085;

    const gAlb = ctxAlb.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
    gAlb.addColorStop(0, 'rgba(99, 72, 48, 0)');
    gAlb.addColorStop(0.5, 'rgba(99, 72, 48, 0.72)');
    gAlb.addColorStop(1, 'rgba(99, 72, 48, 0)');
    ctxAlb.fillStyle = gAlb;
    ctxAlb.fillRect(cx - halfW, 0, halfW * 2, S);

    // Compacted gravel grooves remain matte (~0.81) rather than glossy plastic
    const gRgh = ctxRgh.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
    gRgh.addColorStop(0, 'rgba(235, 235, 235, 0)');
    gRgh.addColorStop(0.5, 'rgba(206, 206, 206, 0.75)');
    gRgh.addColorStop(1, 'rgba(235, 235, 235, 0)');
    ctxRgh.fillStyle = gRgh;
    ctxRgh.fillRect(cx - halfW, 0, halfW * 2, S);

    // Depressed groove in bumpMap
    const gBmp = ctxBmp.createLinearGradient(cx - halfW, 0, cx + halfW, 0);
    gBmp.addColorStop(0, 'rgba(40, 40, 40, 0)');
    gBmp.addColorStop(0.5, 'rgba(32, 32, 32, 0.88)');
    gBmp.addColorStop(1, 'rgba(40, 40, 40, 0)');
    ctxBmp.fillStyle = gBmp;
    ctxBmp.fillRect(cx - halfW, 0, halfW * 2, S);
  };
  drawRut(0.32);
  drawRut(0.68);

  // 4. Longitudinal scrape streaks & scattered gravel/earth grain
  for (let i = 0; i < 6500; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const sz = 1 + Math.random() * 2.4;
    const dark = Math.random() > 0.45;
    ctxAlb.fillStyle = dark ? 'rgba(84, 62, 42, 0.24)' : 'rgba(196, 174, 142, 0.24)';
    ctxAlb.fillRect(x, y, sz, sz * (1.2 + Math.random() * 2.5));

    const bVal = dark ? 80 + Math.floor(Math.random() * 40) : 170 + Math.floor(Math.random() * 60);
    ctxBmp.fillStyle = `rgba(${bVal},${bVal},${bVal},0.38)`;
    ctxBmp.fillRect(x, y, sz, sz);
  }

  const setupTex = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = maxAniso;
    return tex;
  };

  return {
    albedo: setupTex(cAlb, true),
    roughness: setupTex(cRgh, false),
    bump: setupTex(cBmp, false),
  };
}

function createCorrugatedRustTexture(maxAniso: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  ctx.fillStyle = '#85898E';
  ctx.fillRect(0, 0, 256, 256);

  for (let x = 0; x < 256; x += 8) {
    ctx.fillStyle = x % 16 === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(25,25,30,0.22)';
    ctx.fillRect(x, 0, 4, 256);
  }
  for (let i = 0; i < 42; i++) {
    const rx = Math.random() * 230;
    const ry = Math.random() * 230;
    const rw = 16 + Math.random() * 44;
    const rh = 12 + Math.random() * 38;
    ctx.fillStyle = 'rgba(184, 75, 38, 0.54)';
    ctx.fillRect(rx, ry, rw, rh);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = maxAniso;
  return tex;
}

function createChevronTexture(maxAniso: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#E0A82E';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = '#1E1D1B';
  ctx.beginPath();
  ctx.moveTo(26, 16);
  ctx.lineTo(66, 16);
  ctx.lineTo(104, 64);
  ctx.lineTo(66, 112);
  ctx.lineTo(26, 112);
  ctx.lineTo(64, 64);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAniso;
  return tex;
}

function createRadialSprite(innerColor: string, outerColor: string, size = 128): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(size, size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, innerColor);
  grad.addColorStop(0.45, innerColor);
  grad.addColorStop(1, outerColor);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function createSoftDustTexture(): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);
  ctx.clearRect(0, 0, size, size);

  // Dense 5-lobe overlapping warm cloud-puff silhouette for thick billowing rally wake
  const lobes: [number, number, number, number][] = [
    [64, 64, 56, 0.92],
    [46, 56, 38, 0.72],
    [82, 58, 36, 0.70],
    [62, 78, 38, 0.64],
    [64, 44, 34, 0.62],
  ];
  for (const [cx, cy, r, peak] of lobes) {
    const grad = ctx.createRadialGradient(cx, cy, 3, cx, cy, r);
    grad.addColorStop(0.0, `rgba(255, 244, 230, ${peak})`);
    grad.addColorStop(0.48, `rgba(252, 232, 210, ${peak * 0.62})`);
    grad.addColorStop(1.0, 'rgba(248, 212, 178, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWaterTextures(maxAniso: number): {
  surface: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 256;
  const [cSurf, ctxSurf] = makeCanvas(S, S);
  const [cBmp, ctxBmp] = makeCanvas(S, S);

  // Deep river teal base bright enough to read as water over the pale ford bed
  // without blowing out into white under the directional sun.
  ctxSurf.fillStyle = '#3d6f66';
  ctxSurf.fillRect(0, 0, S, S);
  ctxBmp.fillStyle = '#808080';
  ctxBmp.fillRect(0, 0, S, S);

  // Seamless horizontal current streaks (X = river flow direction)
  for (let i = 0; i < 160; i++) {
    const y = (i / 160) * S + (Math.random() - 0.5) * 3;
    const x = Math.random() * S;
    const w = 24 + Math.random() * 68;
    const h = 1.2 + Math.random() * 2.2;
    const bright = Math.random() > 0.42;
    ctxSurf.fillStyle = bright ? 'rgba(165, 208, 198, 0.28)' : 'rgba(24, 52, 48, 0.26)';
    ctxSurf.fillRect(x, y, w, h);
    if (x + w > S) {
      ctxSurf.fillRect(x - S, y, w, h);
    }

    const bVal = bright ? 164 + Math.floor(Math.random() * 52) : 68 + Math.floor(Math.random() * 40);
    ctxBmp.fillStyle = `rgba(${bVal},${bVal},${bVal},0.46)`;
    ctxBmp.fillRect(x, y, w, h + 1);
    if (x + w > S) {
      ctxBmp.fillRect(x - S, y, w, h + 1);
    }
  }

  // Subtle muted ripple foam flecks
  for (let i = 0; i < 36; i++) {
    const x = Math.random() * S;
    const y = Math.random() * S;
    const w = 8 + Math.random() * 16;
    ctxSurf.fillStyle = 'rgba(205, 224, 218, 0.22)';
    ctxSurf.fillRect(x, y, w, 1.4);
    if (x + w > S) ctxSurf.fillRect(x - S, y, w, 1.4);
  }

  const setup = (canvas: HTMLCanvasElement, isColor: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3.5, 1.8);
    tex.anisotropy = maxAniso;
    return tex;
  };

  return {
    surface: setup(cSurf, true),
    bump: setup(cBmp, false),
  };
}

export function createWorldMaterials(renderer: THREE.WebGLRenderer): {
  nature: NatureMaterialSet;
  cars: SharedCarMaterials;
  textures: WorldTextures;
  dispose: () => void;
} {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const roadTex = createRuttedRoadTextures(maxAniso);
  const waterTex = createWaterTextures(maxAniso);

  const textures: WorldTextures = {
    roadClay: roadTex.albedo,
    roadRoughness: roadTex.roughness,
    roadBump: roadTex.bump,
    corrugatedRust: createCorrugatedRustTexture(maxAniso),
    chevronSign: createChevronTexture(maxAniso),
    softSprite: createSoftDustTexture(),
    contactShadow: createRadialSprite('rgba(15,10,8,0.78)', 'rgba(15,10,8,0)', 128),
    mistPuff: createRadialSprite('rgba(232,238,242,0.34)', 'rgba(232,238,242,0)', 128),
    waterSurface: waterTex.surface,
    waterBump: waterTex.bump,
  };

  // Strict 11 shared Nature materials (smoothness = 0 -> roughness = 1.0, flatShading = true)
  const nature: NatureMaterialSet = {
    pineNeedle: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    pineBark: new THREE.MeshStandardMaterial({
      color: 0x453326,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    yellowwoodLeaf: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    yellowwoodBark: new THREE.MeshStandardMaterial({
      color: 0x5c4c3e,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    acaciaCanopy: new THREE.MeshStandardMaterial({
      color: 0x567829,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    cliffRock: new THREE.MeshStandardMaterial({
      color: 0x5e5a54,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    mossRock: new THREE.MeshStandardMaterial({
      color: 0x4f6830,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    fernGrass: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      flatShading: true,
      side: THREE.DoubleSide,
    }),
    wildFlower: new THREE.MeshStandardMaterial({
      color: 0xd99e36,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    deadWood: new THREE.MeshStandardMaterial({
      color: 0x3b3128, // Dark guardrail post & scrub timber
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
    clayCutting: new THREE.MeshStandardMaterial({
      color: 0x8f6d4a,
      map: textures.roadClay,
      roughness: 1.0,
      metalness: 0.0,
      flatShading: true,
    }),
  };

  const cars: SharedCarMaterials = {
    emberBody: new THREE.MeshStandardMaterial({
      color: 0xb03a2e,
      roughness: 0.65,
      metalness: 0.15,
      flatShading: true,
    }),
    slateBody: new THREE.MeshStandardMaterial({
      color: 0x2c4a63,
      roughness: 0.65,
      metalness: 0.15,
      flatShading: true,
    }),
    glass: new THREE.MeshStandardMaterial({
      color: 0x182028,
      roughness: 0.1,
      metalness: 0.1,
      transparent: true,
      opacity: 0.65,
    }),
    headlight: new THREE.MeshStandardMaterial({
      color: 0xfff5d6,
      emissive: 0xffe5a3,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    }),
    taillight: new THREE.MeshStandardMaterial({
      color: 0xff2b1c,
      emissive: 0xff1e0e,
      emissiveIntensity: 1.8,
      roughness: 0.2,
    }),
    metallic: new THREE.MeshStandardMaterial({
      color: 0xc2c8ce,
      metalness: 0.85,
      roughness: 0.42,
      flatShading: true,
    }),
    tireRubber: new THREE.MeshStandardMaterial({
      color: 0x232325,
      roughness: 0.92,
      metalness: 0.05,
      flatShading: true,
    }),
  };

  const dispose = () => {
    Object.values(nature).forEach((m) => m.dispose());
    Object.values(cars).forEach((m) => m.dispose());
    Object.values(textures).forEach((t) => t.dispose());
  };

  return { nature, cars, textures, dispose };
}
