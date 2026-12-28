import * as THREE from 'three';
import { DestructibleBarrierSystem } from '../barriers';
import { StaticObstacleGrid } from '../obstacles';
import { VisualGround } from '../visualGround';
import { createKatbergRoadHeightSampler } from '../katbergRoadHeight';
import type { SolidCollider } from '../worldBuilder';
import { fbm2D } from '../trackSpline';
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
 * Deterministic Eastern Cape gravel / ochre-earth road texture (#8f6d4a base, #634830 compacted ruts at u=0.32/0.68).
 */
function createKatbergRoadTextures() {
  const size = 256;
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = size;
  colorCanvas.height = size;
  const ctx = colorCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = size;
  bumpCanvas.height = size;
  const bCtx = bumpCanvas.getContext('2d')!;

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;

  const rand = mulberry32(KATBERG_SEED + 101);
  ctx.fillStyle = '#8f6d4a';
  ctx.fillRect(0, 0, size, size);
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#ebebeb';
  rCtx.fillRect(0, 0, size, size);

  // Subtle compacted tyre ruts centered at u = 0.32 and u = 0.68
  const rutPositions = [0.32, 0.68];
  for (const u of rutPositions) {
    const cx = u * size;
    const grad = ctx.createLinearGradient(cx - 28, 0, cx + 28, 0);
    grad.addColorStop(0, 'rgba(99,72,48,0)');
    grad.addColorStop(0.5, 'rgba(99,72,48,0.86)');
    grad.addColorStop(1, 'rgba(99,72,48,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - 28, 0, 56, size);

    const bGrad = bCtx.createLinearGradient(cx - 22, 0, cx + 22, 0);
    bGrad.addColorStop(0, 'rgba(128,128,128,0)');
    bGrad.addColorStop(0.5, 'rgba(72,72,72,0.75)');
    bGrad.addColorStop(1, 'rgba(128,128,128,0)');
    bCtx.fillStyle = bGrad;
    bCtx.fillRect(cx - 22, 0, 44, size);

    const rGrad = rCtx.createLinearGradient(cx - 20, 0, cx + 20, 0);
    rGrad.addColorStop(0, 'rgba(235,235,235,0)');
    rGrad.addColorStop(0.5, 'rgba(185,185,185,0.65)');
    rGrad.addColorStop(1, 'rgba(235,235,235,0)');
    rCtx.fillStyle = rGrad;
    rCtx.fillRect(cx - 20, 0, 40, size);
  }

  // Dark verge shadow bands at road edges
  for (const edge of [0, size]) {
    const eGrad = ctx.createLinearGradient(edge, 0, edge === 0 ? 22 : size - 22, 0);
    eGrad.addColorStop(0, 'rgba(54,44,30,0.65)');
    eGrad.addColorStop(1, 'rgba(54,44,30,0)');
    ctx.fillStyle = eGrad;
    ctx.fillRect(edge === 0 ? 0 : size - 22, 0, 22, size);
  }

  // Rocky gravel grit speckles for crisp bump micro-detail
  for (let i = 0; i < 4200; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 0.6 + rand() * 1.9;
    const light = rand() > 0.48;
    ctx.fillStyle = light ? 'rgba(176,144,108,0.22)' : 'rgba(66,46,28,0.28)';
    ctx.fillRect(x, y, r, r);

    const bv = Math.floor(90 + rand() * 125);
    bCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    bCtx.fillRect(x, y, r, r);
  }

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
    bumpMap: wrap(bumpCanvas, false),
    roughnessMap: wrap(roughCanvas, false),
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
 * Merges indexed/non-indexed BufferGeometries into one BufferGeometry for low-draw-call instancing.
 */
function mergeSimpleGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const normalized = parts.map((raw) => {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    totalVerts += g.attributes.position.count;
    return g;
  });

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of normalized) {
    const p = g.attributes.position.array as Float32Array;
    const n = g.attributes.normal.array as Float32Array;
    positions.set(p, offset);
    normals.set(n, offset);
    offset += p.length;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * 3-tier stacked conifer crown for Sectors 1–2 pine plantations.
 */
function createStackedPineCrownGeo(): THREE.BufferGeometry {
  const c1 = new THREE.ConeGeometry(2.35, 3.8, 6);
  c1.translate(0, 4.2, 0);
  const c2 = new THREE.ConeGeometry(1.85, 3.4, 6);
  c2.translate(0, 6.2, 0);
  const c3 = new THREE.ConeGeometry(1.25, 2.8, 6);
  c3.translate(0, 8.0, 0);
  const merged = mergeSimpleGeometries([c1, c2, c3]);
  c1.dispose();
  c2.dispose();
  c3.dispose();
  return merged;
}

/**
 * Multi-lobe rounded indigenous Afromontane / yellowwood canopy for Sector 4 summit.
 */
function createIndigenousCanopyGeo(): THREE.BufferGeometry {
  const main = new THREE.IcosahedronGeometry(2.4, 1);
  main.scale(1.15, 0.78, 1.1);
  main.translate(0, 6.8, 0);
  const lobeA = new THREE.IcosahedronGeometry(1.65, 1);
  lobeA.scale(1.05, 0.8, 1.0);
  lobeA.translate(1.4, 6.3, 0.6);
  const lobeB = new THREE.IcosahedronGeometry(1.55, 1);
  lobeB.scale(1.0, 0.78, 1.05);
  lobeB.translate(-1.35, 6.1, -0.7);
  const merged = mergeSimpleGeometries([main, lobeA, lobeB]);
  main.dispose();
  lobeA.dispose();
  lobeB.dispose();
  return merged;
}

function createGrassTuftGeo(): THREE.BufferGeometry {
  const blades: readonly [number, number, number, number, number, number][] = [
    // [yaw, lean, width, height, xOffset, zOffset]
    [0.0, 0.24, 0.11, 0.56, 0.0, 0.0],
    [1.26, 0.34, 0.1, 0.48, 0.04, -0.02],
    [2.51, 0.38, 0.095, 0.42, -0.03, 0.03],
    [3.77, 0.32, 0.1, 0.5, 0.02, 0.04],
    [5.03, 0.42, 0.09, 0.38, -0.04, -0.03],
  ];
  const positions: number[] = [];
  for (const [yaw, lean, halfW, h, ox, oz] of blades) {
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const midY = h * 0.52;
    const midLean = Math.sin(lean) * midY * 0.6;
    const tipLean = Math.sin(lean) * h;
    const midW = halfW * 0.58;

    const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
      ox + lx * cy + lz * sy,
      ly,
      oz - lx * sy + lz * cy,
    ];

    const bl = pt(-halfW, -0.05, 0);
    const br = pt(halfW, -0.05, 0);
    const ml = pt(-midW, midY, midLean);
    const mr = pt(midW, midY, midLean);
    const tip = pt(0, h, tipLean);

    // Lower quad (2 triangles) + pointed upper tip (1 triangle)
    positions.push(...bl, ...br, ...ml, ...br, ...mr, ...ml, ...ml, ...mr, ...tip);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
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

/**
 * Global-scope safe wind sway shader hook (no nested GLSL helpers, no reversed smoothstep).
 */
function applyWindSway(
  mat: THREE.MeshStandardMaterial,
  uTime: { value: number },
  amplitude: number,
  heightStart: number
) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uWindTime = uTime;
    shader.uniforms.uWindAmp = { value: amplitude };
    shader.uniforms.uWindHeight = { value: heightStart };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWindTime;
uniform float uWindAmp;
uniform float uWindHeight;
vec2 kbWindOffset(vec3 pos, float t, float amp, float hStart) {
  float w = smoothstep(hStart, hStart + 2.5, pos.y);
  float phase = pos.x * 0.35 + pos.z * 0.29;
  return vec2(sin(t * 1.6 + phase), cos(t * 1.25 + phase * 1.3)) * (amp * w);
}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec2 kbSway = kbWindOffset(transformed, uWindTime, uWindAmp, uWindHeight);
transformed.x += kbSway.x;
transformed.z += kbSway.y;`
      );
  };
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

export function buildKatbergWorld(track: KatbergTrack) {
  const root = new THREE.Group();
  root.name = `katberg-world-${track.stageId}`;
  const disposables: DisposableLike[] = [];
  const occluders: THREE.Object3D[] = [];
  const solidColliders: SolidCollider[] = [];
  const barriers = new DestructibleBarrierSystem();
  const rand = mulberry32(KATBERG_SEED + (track.reversed ? 999 : 0));
  const shaderTime = { value: 0 };

  const roadTextures = createKatbergRoadTextures();
  const puddleTextures = createKatbergPuddleTextures();
  const chevronTex = createChevronTexture();
  const startBannerTex = createGantryBannerTexture(
    track.reversed ? 'KATBERG REV · START' : 'KATBERG TIMBER RUN',
    '#E0A82E'
  );
  const finishBannerTex = createGantryBannerTexture('FINISH · 60M RUN-OUT', '#B03A2E');
  const mistTex = createMistTexture();
  disposables.push(
    roadTextures.map,
    roadTextures.bumpMap,
    roadTextures.roughnessMap,
    puddleTextures.map,
    puddleTextures.alphaMap,
    puddleTextures.roughnessMap,
    chevronTex,
    startBannerTex,
    finishBannerTex,
    mistTex
  );

  // 1. BackSide Sky Dome synced to KATBERG_ENVIRONMENT_PROFILE.skyHorizonHex
  const skyGeo = new THREE.SphereGeometry(4200, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTopColor: { value: new THREE.Color(KATBERG_ENVIRONMENT_PROFILE.skyZenithHex) },
      uHorizonColor: { value: new THREE.Color(KATBERG_ENVIRONMENT_PROFILE.skyHorizonHex) },
    },
    vertexShader: `
varying vec3 vWorldDir;
void main() {
  vWorldDir = normalize(position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `
uniform vec3 uTopColor;
uniform vec3 uHorizonColor;
varying vec3 vWorldDir;
void main() {
  float h = clamp(vWorldDir.y * 1.6 + 0.08, 0.0, 1.0);
  vec3 col = mix(uHorizonColor, uTopColor, smoothstep(0.0, 0.85, h));
  gl_FragColor = vec4(col, 1.0);
}`,
  });
  const skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.name = 'katberg-sky-dome';
  root.add(skyDome);
  disposables.push(skyGeo, skyMat);

  // 2. Skirted Continuous Road Ribbon (-25m behind start line to +65m run-out, -0.75m side skirts)
  const extSamples = track.getExtendedSamples(4);
  const segCount = extSamples.length;
  // Cross-section: [leftSkirtBottom, leftEdge, leftMid, center, rightMid, rightEdge, rightSkirtBottom]
  const cols = 7;
  const rPositions = new Float32Array(segCount * cols * 3);
  const rUvs = new Float32Array(segCount * cols * 2);
  const rColors = new Float32Array(segCount * cols * 3);
  const rIndices: number[] = [];

  const cDryRoad = new THREE.Color(0xffffff);
  const cRockyTint = new THREE.Color(0xd9cfc4);
  const cWetMud = new THREE.Color(0x5c4635);
  const cSkirt = new THREE.Color(0x4a3d2d);
  const cTmp = new THREE.Color();

  for (let i = 0; i < segCount; i++) {
    const s = extSamples[i];
    const hw = s.halfWidth;
    const bankSin = Math.sin(s.bankRad);
    const vCoord = s.distance / 14;
    const isRocky = s.distance >= 2400 && s.distance <= 3650 && !track.reversed
      ? 1
      : track.reversed && s.distance >= 1150 && s.distance <= 2400
        ? 1
        : 0;
    cTmp.copy(cDryRoad).lerp(cRockyTint, isRocky * 0.45).lerp(cWetMud, s.wetWeight);

    const offsets: readonly [number, number, number, boolean][] = [
      [-hw - 0.1, -0.24, 0.0, true],
      [-hw, 0.0, 0.0, false],
      [-hw * 0.45, 0.04, 0.28, false],
      [0, 0.06, 0.5, false],
      [hw * 0.45, 0.04, 0.72, false],
      [hw, 0.0, 1.0, false],
      [hw + 0.1, -0.24, 1.0, true],
    ];

    for (let c = 0; c < cols; c++) {
      const [lat, yOff, u, isSkirt] = offsets[c];
      const vIdx = i * cols + c;
      const bankY = isSkirt ? 0 : lat * bankSin;
      rPositions[vIdx * 3] = s.position.x + s.right.x * lat;
      rPositions[vIdx * 3 + 1] = s.position.y + yOff + bankY;
      rPositions[vIdx * 3 + 2] = s.position.z + s.right.z * lat;

      rUvs[vIdx * 2] = u;
      rUvs[vIdx * 2 + 1] = vCoord;

      const vc = isSkirt ? cSkirt : cTmp;
      rColors[vIdx * 3] = vc.r;
      rColors[vIdx * 3 + 1] = vc.g;
      rColors[vIdx * 3 + 2] = vc.b;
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
  roadGeo.setAttribute('color', new THREE.BufferAttribute(rColors, 3));
  roadGeo.setIndex(rIndices);
  roadGeo.computeVertexNormals();

  const roadMat = new THREE.MeshStandardMaterial({
    map: roadTextures.map,
    bumpMap: roadTextures.bumpMap,
    bumpScale: 0.056,
    roughnessMap: roadTextures.roughnessMap,
    roughness: 0.94,
    metalness: 0.02,
    vertexColors: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const roadMesh = new THREE.Mesh(roadGeo, roadMat);
  roadMesh.name = 'katberg-road-ribbon';
  roadMesh.castShadow = false;
  roadMesh.receiveShadow = true;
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
      opacity: 0.86,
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

  // 3. Seamless Chunked Corridor Terrain (128m × 128m, uniform 4m grid, continuous Afromontane heightfield)
  const cVergeDirt = new THREE.Color(0x5c4b34);
  const cPineFloor = new THREE.Color(0x2f4324);
  const cLushSlope = new THREE.Color(0x3a5425);
  const cCanopyFloor = new THREE.Color(0x253b1b);
  const cT = new THREE.Color();

  const terrainMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.1,
    fog: true,
    side: THREE.FrontSide,
  });
  disposables.push(terrainMat);

  const CHUNK_SIZE = 128;
  const CHUNK_STEP = 4; // uniform 4m spacing -> bit-identical border vertices, zero T-junctions or cracks
  const CHUNK_SEGS = CHUNK_SIZE / CHUNK_STEP;
  const rowVerts = CHUNK_SEGS + 1;
  const activeChunkKeys = new Set<string>();
  const chunkKey = (gx: number, gz: number) => `${gx},${gz}`;

  for (let i = 0; i < extSamples.length; i += 3) {
    const sp = extSamples[i];
    const cx0 = Math.floor((sp.position.x - 135) / CHUNK_SIZE);
    const cx1 = Math.floor((sp.position.x + 135) / CHUNK_SIZE);
    const cz0 = Math.floor((sp.position.z - 135) / CHUNK_SIZE);
    const cz1 = Math.floor((sp.position.z + 135) / CHUNK_SIZE);
    for (let gx = cx0; gx <= cx1; gx++) {
      for (let gz = cz0; gz <= cz1; gz++) {
        activeChunkKeys.add(chunkKey(gx, gz));
      }
    }
  }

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
      if (road && road.distance <= road.halfWidth + 14) {
        const blend = THREE.MathUtils.smoothstep(road.distance, road.halfWidth + .6, road.halfWidth + 14);
        hit.h = Math.min(hit.h, THREE.MathUtils.lerp(road.height - .65, hit.h, blend));
      }
      chunkCache.set(key, hit);
    }
    return hit;
  };

  const terrainChunks: THREE.Mesh[] = [];
  for (const ck of activeChunkKeys) {
    const [gxStr, gzStr] = ck.split(',');
    const originX = Number(gxStr) * CHUNK_SIZE;
    const originZ = Number(gzStr) * CHUNK_SIZE;
    const cPos = new Float32Array(rowVerts * rowVerts * 3);
    const cCol = new Float32Array(rowVerts * rowVerts * 3);

    for (let iz = 0; iz <= CHUNK_SEGS; iz++) {
      const wz = originZ + iz * CHUNK_STEP;
      for (let ix = 0; ix <= CHUNK_SEGS; ix++) {
        const wx = originX + ix * CHUNK_STEP;
        const { h, d } = sampleAtChunk(wx, wz);
        const vi = iz * rowVerts + ix;
        cPos[vi * 3] = wx - originX;
        cPos[vi * 3 + 1] = h;
        cPos[vi * 3 + 2] = wz - originZ;

        const shoulderT = THREE.MathUtils.smoothstep(d, 3.8, 7.5);
        const macro = THREE.MathUtils.clamp(fbm2D(wx * 0.018, wz * 0.018, 2), 0, 1);
        const canopyMask = THREE.MathUtils.smoothstep(fbm2D(wx * 0.004, wz * 0.004, 2), 0.35, 0.7);
        cT.copy(cPineFloor)
          .lerp(cCanopyFloor, canopyMask * 0.6)
          .lerp(cLushSlope, macro * 0.85)
          .lerp(cVergeDirt, (1 - shoulderT) * 0.68);
        cCol[vi * 3] = cT.r;
        cCol[vi * 3 + 1] = cT.g;
        cCol[vi * 3 + 2] = cT.b;
      }
    }

    const cGeo = new THREE.BufferGeometry();
    cGeo.setAttribute('position', new THREE.BufferAttribute(cPos, 3));
    cGeo.setAttribute('color', new THREE.BufferAttribute(cCol, 3));
    cGeo.setIndex(sharedChunkIdx);
    cGeo.computeVertexNormals();
    cGeo.computeBoundingSphere();

    const cMesh = new THREE.Mesh(cGeo, terrainMat);
    cMesh.name = `katberg-terrain-chunk-${ck}`;
    cMesh.position.set(originX, 0, originZ);
    cMesh.receiveShadow = true;
    cMesh.castShadow = false;
    root.add(cMesh);
    terrainChunks.push(cMesh);
    disposables.push(cGeo);
  }

  // Circular radial horizon disc (outer 120m taper down to -65m — zero square horizon corner spikes)
  const midX = (track.minimapBoundsXZ.minX + track.minimapBoundsXZ.maxX) * 0.5;
  const midZ = (track.minimapBoundsXZ.minZ + track.minimapBoundsXZ.maxZ) * 0.5;
  const spanX = track.minimapBoundsXZ.maxX - track.minimapBoundsXZ.minX;
  const spanZ = track.minimapBoundsXZ.maxZ - track.minimapBoundsXZ.minZ;
  const discRadius = Math.max(900, Math.hypot(spanX, spanZ) * 0.56 + 420);

  const radialGeo = new THREE.CircleGeometry(discRadius, 160);
  radialGeo.rotateX(-Math.PI / 2);
  const rdPos = radialGeo.attributes.position;
  for (let i = 0; i < rdPos.count; i++) {
    const lx = rdPos.getX(i);
    const lz = rdPos.getZ(i);
    const r = Math.hypot(lx, lz);
    const ridge = (fbm2D((lx + midX) * 0.0022, (lz + midZ) * 0.0022, 3) - 0.35) * 48;
    const taper = THREE.MathUtils.smoothstep(r, discRadius - 120, discRadius);
    const y = THREE.MathUtils.lerp(-18 + ridge, -65, taper);
    rdPos.setY(i, y);
  }
  radialGeo.computeVertexNormals();
  const radialMat = new THREE.MeshStandardMaterial({
    color: 0x3b5442,
    roughness: 1.0,
    metalness: 0.0,
    flatShading: true,
  });
  const radialDisc = new THREE.Mesh(radialGeo, radialMat);
  radialDisc.name = 'katberg-radial-horizon';
  radialDisc.position.set(midX, 0, midZ);
  root.add(radialDisc);
  disposables.push(radialGeo, radialMat);

  // 4. Start Yard Timber Props ONLY (Zero Buildings or Houses!)
  const barkMat = new THREE.MeshStandardMaterial({ color: 0x4b3826, roughness: 0.96, flatShading: true });
  const darkWoodMat = new THREE.MeshStandardMaterial({ color: 0x332518, roughness: 0.94, flatShading: true });
  const logEndMat = new THREE.MeshStandardMaterial({ color: 0x9c7b52, roughness: 0.92 });
  const drumMat = new THREE.MeshStandardMaterial({ color: 0x9e3628, roughness: 0.55, metalness: 0.32 });
  const tyreMat = new THREE.MeshStandardMaterial({ color: 0x1d1c1b, roughness: 0.92 });
  disposables.push(barkMat, darkWoodMat, logEndMat, drumMat, tyreMat);

  const startSample = track.getSampleAtDistance(RALLY_START_LINE_DIST_M);
  const arch = createSawmillArchway(barkMat, darkWoodMat, startBannerTex);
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
  root.add(startLineStrip.mesh);
  disposables.push(...startLineStrip.disposables);
  addStartFinishFlankProps(track, RALLY_START_LINE_DIST_M, startSample.width * 0.5, root, disposables, false);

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

  // Start yard stacked pine logs, fuel drums & tyre stacks (strictly non-building props)
  const logPlacements: readonly [number, number, number][] = [
    [-8, 9.2, 0.08],
    [2, 10.6, -0.05],
    [-10, -8.8, 0.12],
    [6, -9.8, -0.08],
  ];
  for (const [dOff, lat, yawOff] of logPlacements) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const py = track.getTerrainHeight(px, pz, false).height;
    const logs = createLogStack(barkMat, logEndMat);
    logs.group.position.set(px, py - 0.14, pz);
    logs.group.rotation.y = Math.atan2(startSample.tangent.x, startSample.tangent.z) + yawOff;
    root.add(logs.group);
    disposables.push(...logs.disposables);
  }
  const drumOffsets: readonly [number, number][] = [
    [-2.5, 6.6],
    [-1.7, 7.1],
    [3.5, -6.5],
  ];
  for (const [dOff, lat] of drumOffsets) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const drum = createFuelDrum(drumMat);
    drum.mesh.position.set(px, track.getTerrainHeight(px, pz, false).height - 0.05, pz);
    root.add(drum.mesh);
    disposables.push(...drum.disposables);
  }
  const tyreOffsets: readonly [number, number][] = [
    [1.8, 6.4],
    [-2.8, -6.4],
  ];
  for (const [dOff, lat] of tyreOffsets) {
    const px = startSample.position.x + startSample.tangent.x * dOff + startSample.right.x * lat;
    const pz = startSample.position.z + startSample.tangent.z * dOff + startSample.right.z * lat;
    const stack = createTireStack(tyreMat);
    stack.group.position.set(px, track.getTerrainHeight(px, pz, false).height - 0.05, pz);
    root.add(stack.group);
    disposables.push(...stack.disposables);
  }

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
  root.add(finishLineStrip.mesh);
  disposables.push(...finishLineStrip.disposables);
  addStartFinishFlankProps(track, KATBERG_TOTAL_METERS - 12, endSample.width * 0.5, root, disposables, true);

  // 5. Biome Scatter: Stacked Pines (Sectors 1-2), Mixed Cliff (Sector 3), Indigenous Yellowwood Canopy (Sector 4)
  const pineData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const canopyData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cliffData: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const boulderData: { x: number; y: number; z: number; sx: number; sy: number; sz: number; r: number }[] = [];
  const needlePatches: { x: number; y: number; z: number; s: number; r: number }[] = [];

  const cPineA = new THREE.Color(0x1d3822);
  const cPineB = new THREE.Color(0x2f5430);
  const cCanopyA = new THREE.Color(0x1b3617);
  const cCanopyB = new THREE.Color(0x2b4d21);

  for (let d = 16; d < KATBERG_TOTAL_METERS - 10; d += 12) {
    const s = track.getSampleAtDistance(d);
    const hw = s.width * 0.5;
    const sec = track.getSectorAt(d);

    const treesPerRow = sec.biome === 'pine_plantation' ? 4 : sec.biome === 'indigenous_canopy' ? 3 : 2;
    for (let k = 0; k < treesPerRow; k++) {
      const side = (k + d) % 2 === 0 ? 1 : -1;
      const offset = hw + 3.2 + Math.pow(rand(), 1.25) * 44;
      const tx = s.position.x + s.right.x * side * offset;
      const tz = s.position.z + s.right.z * side * offset;
      if (!track.isRoadsidePositionClear(tx, tz, 2.4)) continue;
      // Keep start gantry launch clear
      if (d < 40 && Math.abs(offset) < hw + 10) continue;
      const ty = track.getTerrainHeight(tx, tz, false).height;
      const scale = 0.82 + rand() * 0.58;
      const useCanopy =
        sec.biome === 'indigenous_canopy' || (sec.biome === 'mixed_cliff' && rand() > 0.52);

      if (useCanopy) {
        canopyData.push({
          x: tx,
          y: ty - 0.55,
          z: tz,
          s: scale,
          r: rand() * Math.PI * 2,
          col: new THREE.Color().copy(cCanopyA).lerp(cCanopyB, rand()),
        });
      } else {
        pineData.push({
          x: tx,
          y: ty - 0.55,
          z: tz,
          s: scale,
          r: rand() * Math.PI * 2,
          col: new THREE.Color().copy(cPineA).lerp(cPineB, rand()),
        });
      }
    }

    // Pine-needle carpet verge patches in indigenous canopy sector (Sector 4)
    if (sec.biome === 'indigenous_canopy' && d % 24 === 0) {
      const side = rand() > 0.5 ? 1 : -1;
      const nx = s.position.x + s.right.x * side * (hw + 1.15);
      const nz = s.position.z + s.right.z * side * (hw + 1.15);
      needlePatches.push({
        x: nx,
        y: s.position.y + 0.02,
        z: nz,
        s: 1.0 + rand() * 0.8,
        r: rand() * Math.PI * 2,
      });
    }

    // Sector 3 rock-cut dolerite cliff gallery >= 2.5m back from uphill road shoulder
    if (sec.biome === 'mixed_cliff' && d % 16 === 0) {
      const uphillSign = track.reversed ? -1 : 1;
      const sx = 3.2 + rand() * 2.2;
      const offset = hw + 2.8 + sx * 0.55 + rand() * 2.8;
      const cx = s.position.x + s.right.x * uphillSign * offset;
      const cz = s.position.z + s.right.z * uphillSign * offset;
      const cy = track.getTerrainHeight(cx, cz, false).height;
      const sy = 5.4 + rand() * 4.5;
      cliffData.push({
        x: cx,
        y: cy + sy * 0.25 - 1.2,
        z: cz,
        sx,
        sy,
        sz: 3.4 + rand() * 2.6,
        r: Math.atan2(s.tangent.x, s.tangent.z) + (rand() - 0.5) * 0.45,
      });
    }

    // Roadside boulders (0.9m - 2.2m) registered in StaticObstacleGrid
    if (d % 48 === 0) {
      const side = rand() > 0.5 ? 1 : -1;
      const radScale = 0.9 + rand() * 1.3;
      const offset = hw + 2.4 + radScale * 0.7 + rand() * 4.5;
      const bx = s.position.x + s.right.x * side * offset;
      const bz = s.position.z + s.right.z * side * offset;
      if (track.isRoadsidePositionClear(bx, bz, radScale * 0.7 + 1.0)) {
        const by = track.getTerrainHeight(bx, bz, false).height;
        boulderData.push({
          x: bx,
          y: by + radScale * 0.28 - 0.3,
          z: bz,
          sx: radScale * 0.8,
          sy: radScale * 0.65,
          sz: radScale * 0.78,
          r: rand() * Math.PI * 2,
        });
      }
    }
  }

  const addInstanced = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    count: number,
    place: (i: number, dummy: THREE.Object3D) => void,
    castShadow = true,
    colors?: THREE.Color[],
    name?: string
  ) => {
    if (count === 0) return null;
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    if (name) mesh.name = name;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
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
    root.add(mesh);
    disposables.push(geo);
    return mesh;
  };

  const pineTrunkGeo = new THREE.CylinderGeometry(0.24, 0.34, 6.2, 6);
  pineTrunkGeo.translate(0, 2.8, 0);
  const pineCrownGeo = createStackedPineCrownGeo();
  const pineCrownMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    flatShading: true,
  });
  applyWindSway(pineCrownMat, shaderTime, 0.14, 3.0);
  disposables.push(pineCrownMat);

  addInstanced(
    pineTrunkGeo,
    barkMat,
    pineData.length,
    (i, d) => {
      const p = pineData[i];
      d.position.set(p.x, p.y, p.z);
      d.rotation.set(0, p.r, 0);
      d.scale.setScalar(p.s);
    },
    true,
    undefined,
    'katberg-pine-trunks'
  );
  addInstanced(
    pineCrownGeo,
    pineCrownMat,
    pineData.length,
    (i, d) => {
      const p = pineData[i];
      d.position.set(p.x, p.y, p.z);
      d.rotation.set(0, p.r, 0);
      d.scale.setScalar(p.s);
    },
    true,
    pineData.map((p) => p.col),
    'katberg-pine-crowns'
  );
  for (const p of pineData) {
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.31 * p.s });
  }

  const ywTrunkGeo = new THREE.CylinderGeometry(0.32, 0.44, 6.8, 6);
  ywTrunkGeo.translate(0, 3.1, 0);
  const ywCrownGeo = createIndigenousCanopyGeo();
  const ywCrownMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.96,
    flatShading: true,
  });
  applyWindSway(ywCrownMat, shaderTime, 0.12, 3.5);
  disposables.push(ywCrownMat);

  addInstanced(
    ywTrunkGeo,
    darkWoodMat,
    canopyData.length,
    (i, d) => {
      const p = canopyData[i];
      d.position.set(p.x, p.y, p.z);
      d.rotation.set(0, p.r, 0);
      d.scale.setScalar(p.s);
    },
    true,
    undefined,
    'katberg-canopy-trunks'
  );
  addInstanced(
    ywCrownGeo,
    ywCrownMat,
    canopyData.length,
    (i, d) => {
      const p = canopyData[i];
      d.position.set(p.x, p.y, p.z);
      d.rotation.set(0, p.r, 0);
      d.scale.setScalar(p.s);
    },
    true,
    canopyData.map((p) => p.col),
    'katberg-canopy-crowns'
  );
  for (const p of canopyData) {
    solidColliders.push({ kind: 'circle', x: p.x, z: p.z, radius: 0.39 * p.s });
  }

  // Stratified Dolerite Cliff Gallery & Boulders
  const cliffGeo = createStratifiedCliffGeo(2.3);
  const boulderGeo = createStratifiedCliffGeo(7.1);
  const rockMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.96,
    metalness: 0.0,
    flatShading: true,
  });
  disposables.push(rockMat);

  const cliffInst = addInstanced(
    cliffGeo,
    rockMat,
    cliffData.length,
    (i, d) => {
      const c = cliffData[i];
      d.position.set(c.x, c.y, c.z);
      d.rotation.set(0.08, c.r, -0.04);
      d.scale.set(c.sx, c.sy, c.sz);
    },
    true,
    undefined,
    'katberg-cliff-gallery'
  );
  if (cliffInst) occluders.push(cliffInst);

  const boulderInst = addInstanced(
    boulderGeo,
    rockMat,
    boulderData.length,
    (i, d) => {
      const b = boulderData[i];
      d.position.set(b.x, b.y, b.z);
      d.rotation.set(b.r * 0.2, b.r, 0);
      d.scale.set(b.sx, b.sy, b.sz);
    },
    true,
    undefined,
    'katberg-boulders'
  );
  if (boulderInst) occluders.push(boulderInst);
  for (const b of boulderData) {
    solidColliders.push({ kind: 'circle', x: b.x, z: b.z, radius: Math.max(b.sx, b.sz) * 0.78 });
  }

  // Pine-needle carpet verge patches
  const needleGeo = new THREE.CircleGeometry(1.1, 7);
  needleGeo.rotateX(-Math.PI / 2);
  const needleMat = new THREE.MeshStandardMaterial({ color: 0x5c4228, roughness: 1.0, side: THREE.DoubleSide });
  disposables.push(needleMat);
  addInstanced(
    needleGeo,
    needleMat,
    needlePatches.length,
    (i, d) => {
      const n = needlePatches[i];
      d.position.set(n.x, n.y, n.z);
      d.rotation.set(0, n.r, 0);
      d.scale.set(n.s * 1.1, 1, n.s * 1.9);
    },
    false,
    undefined,
    'katberg-needle-patches'
  );

  // 3,550+ wind-swaying grass/fern tufts
  const grassCount = 3600;
  const grassData: { x: number; y: number; z: number; s: number; r: number; col: THREE.Color }[] = [];
  const cGrassA = new THREE.Color(0x5b7a2a);
  const cGrassB = new THREE.Color(0x3a5b1e);
  const cFern = new THREE.Color(0x274219);
  for (let i = 0; i < 6200 && grassData.length < grassCount; i++) {
    const dist = rand() * KATBERG_TOTAL_METERS;
    const s = track.getSampleAtDistance(dist);
    const hw = s.width * 0.5;
    const side = i % 2 === 0 ? 1 : -1;
    const off = hw + 0.7 + Math.pow(rand(), 1.35) * 42;
    const gx = s.position.x + s.right.x * side * off;
    const gz = s.position.z + s.right.z * side * off;
    if (!track.isRoadsidePositionClear(gx, gz, 0.65)) continue;
    const gy = track.getTerrainHeight(gx, gz, false).height;
    const pick = rand();
    grassData.push({
      x: gx,
      y: gy - 0.04,
      z: gz,
      s: 0.72 + rand() * 0.9,
      r: rand() * Math.PI * 2,
      col: new THREE.Color().copy(pick < 0.42 ? cGrassA : pick < 0.8 ? cGrassB : cFern),
    });
  }
  const grassGeo = createGrassTuftGeo();
  const grassMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.94,
    side: THREE.DoubleSide,
    flatShading: true,
  });
  applyWindSway(grassMat, shaderTime, 0.14, 0.08);
  disposables.push(grassMat);
  addInstanced(
    grassGeo,
    grassMat,
    grassData.length,
    (i, d) => {
      const g = grassData[i];
      d.position.set(g.x, g.y, g.z);
      d.rotation.set(0, g.r, 0);
      d.scale.setScalar(g.s);
    },
    false,
    grassData.map((g) => g.col),
    'katberg-grass-ferns'
  );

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

    const seg = new THREE.Group();
    seg.position.set(gx, s.position.y, gz);
    seg.lookAt(gx + s.tangent.x, s.position.y + s.tangent.y, gz + s.tangent.z);
    const rail = new THREE.Mesh(wBeamGeo, wBeamMat);
    rail.position.y = 0.62;
    rail.castShadow = true;
    const post = new THREE.Mesh(railPostGeo, darkWoodMat);
    post.scale.y = 0.88;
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
        const signGroup = new THREE.Group();
        signGroup.position.set(
          s.position.x + s.right.x * outerSide * (hw + 1.05),
          s.position.y,
          s.position.z + s.right.z * outerSide * (hw + 1.05)
        );
        signGroup.rotation.y = Math.atan2(-s.tangent.x, -s.tangent.z);
        const sPost = new THREE.Mesh(railPostGeo, darkWoodMat);
        sPost.scale.y = 1.45;
        const board = new THREE.Mesh(chevronGeo, chevronMat);
        board.position.y = 1.38;
        board.scale.x = turn >= 0 ? 1 : -1;
        signGroup.add(sPost, board);
        root.add(signGroup);
        barriers.register(d, signGroup.position, s.right.clone().multiplyScalar(outerSide), signGroup, 0.45);
      }
    }

    // Red-white apex cones on opposite inner apex
    if (d % 44 === 0 && !isNearGantry(d)) {
      const innerSide = -outerSide;
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.set(
        s.position.x + s.right.x * innerSide * (hw - 0.12),
        s.position.y + 0.04,
        s.position.z + s.right.z * innerSide * (hw - 0.12)
      );
      root.add(cone);
      barriers.register(d, cone.position, s.right.clone().multiplyScalar(innerSide), cone, 0.25);
    }
  }

  // Seal severed loop/spur mouths from StageAreaBundle
  for (const anchor of track.bundle.junctionAnchors) {
    const cg = new THREE.Group();
    cg.position.copy(anchor.position);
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
      uFadeNear: { value: KATBERG_ENVIRONMENT_PROFILE.mistSpriteFadeDistanceM },
      uFadeFar: { value: 24.0 },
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

  const updateAtmosphere = (
    time: number,
    fogDensity: number,
    _progress = 0,
    _carPos?: THREE.Vector3,
    _carForward?: THREE.Vector3,
    _carSpeed = 0,
    atmosphere?: AmatholeAtmosphereState
  ) => {
    void _progress;
    void _carPos;
    void _carForward;
    void _carSpeed;
    shaderTime.value = time;
    if (atmosphere) {
      mistMat.uniforms.uMistColor.value.copy(atmosphere.fogColor);
      mistMat.uniforms.uOpacity.value = atmosphere.highBankOpacity;
      skyMat.uniforms.uHorizonColor.value.copy(atmosphere.skyHorizon);
      skyMat.uniforms.uTopColor.value.copy(atmosphere.skyZenith);
    } else {
      const m = THREE.MathUtils.clamp((fogDensity - 0.0011) / 0.0074, 0, 1);
      mistMat.uniforms.uOpacity.value = THREE.MathUtils.lerp(0.06, 0.34, m);
    }
  };

  // VisualGround triangle lookup over all rendered terrain chunks and road mesh (matching R345 worldBuilder)
  const visualGround = new VisualGround([...terrainChunks, roadMesh]);

  const obstacleGrid = new StaticObstacleGrid(solidColliders);
  const stageSummary: Omit<StageVerificationSummary, 'drawCalls'> = {
    stageId: track.stageId,
    lengthMeters: track.bundle.lengthMeters,
    elevationGainMeters: track.bundle.elevationGainMeters,
    resampledCornerCount: track.bundle.resampledCornerCount,
    severedLoopCount: track.bundle.severedLoopCount,
    sealedJunctionCount: track.bundle.sealedJunctionCount,
    culledSignCount,
    obstacleCount: solidColliders.length,
  };

  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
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
    sunbeamMeshes: [] as THREE.Mesh[],
    waterMesh: dummyWater,
    addWaterRipple: () => {},
    resetWaterRipples: () => {},
    disposeRiverCrossing: () => {},
    disposeEnvironment: dispose,
    updateAtmosphere,
    dispose,
    stageSummary,
    roadMat,
    skyMat,
  };
}
