import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Shared global wind animation uniform updated once per frame in the viewport loop.
 */
export const windUniforms: { uTime: { value: number } } = {
  uTime: { value: 0 },
};

export interface ScatterPoint {
  x: number;
  y: number; // terrainY - 0.14m..-0.20m (embedded for slope grounding)
  z: number;
  rotY: number;
  scaleXZ: number;
  scaleY: number;
  colorHex: number;
}

// Module-level scratch instances (zero per-frame / per-instance GC allocations)
const _dummy = new THREE.Object3D();
const _tmpColor = new THREE.Color();
const _bottomColor = new THREE.Color();
const _topColor = new THREE.Color();

function seededRng(seed: number): () => number {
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
 * Shifts a geometry vertically so its bounding box bottom rests flush at y === 0.0,
 * then refreshes boundingBox and boundingSphere.
 */
export function pivotToBase(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.computeBoundingBox();
  if (geo.boundingBox && geo.boundingBox.min.y !== 0) {
    geo.translate(0, -geo.boundingBox.min.y, 0);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(pos.getY(i)) < 1e-5) {
        pos.setY(i, 0);
      }
    }
    pos.needsUpdate = true;
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Converts a part geometry to non-indexed form with matching normals, linear vertex color,
 * and per-vertex aTintMask (1.0 = tinted by instanceColor, 0.0 = preserved base vertex color).
 */
export function paint(
  raw: THREE.BufferGeometry,
  bottomHex: number,
  topHex: number = bottomHex,
  tintMask = 1.0
): THREE.BufferGeometry {
  const g = raw.index ? raw.toNonIndexed() : raw.clone();
  if (raw !== g) raw.dispose();

  // Drop extra attributes so mergeGeometries(parts, false) has an exact attribute schema match
  for (const key of Object.keys(g.attributes)) {
    if (key !== 'position' && key !== 'normal') {
      g.deleteAttribute(key);
    }
  }
  g.computeVertexNormals();
  g.computeBoundingBox();

  const pos = g.attributes.position;
  const minY = g.boundingBox ? g.boundingBox.min.y : 0;
  const spanY = Math.max(1e-4, (g.boundingBox ? g.boundingBox.max.y : 1) - minY);
  const colors = new Float32Array(pos.count * 3);
  const masks = new Float32Array(pos.count);

  _bottomColor.setHex(bottomHex);
  _topColor.setHex(topHex);

  for (let i = 0; i < pos.count; i++) {
    const t = THREE.MathUtils.clamp((pos.getY(i) - minY) / spanY, 0, 1);
    _tmpColor.copy(_bottomColor).lerp(_topColor, t);
    colors[i * 3] = _tmpColor.r;
    colors[i * 3 + 1] = _tmpColor.g;
    colors[i * 3 + 2] = _tmpColor.b;
    masks[i] = tintMask;
  }

  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  g.setAttribute('aTintMask', new THREE.BufferAttribute(masks, 1));
  return g;
}

function mergeFloraParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('ProceduralFlora: mergeGeometries failed due to mismatched attributes');
  }
  return pivotToBase(merged);
}

/**
 * Creates a vertex-colored MeshLambertMaterial with global-scope-safe GPU wind sway
 * strictly anchored at position.y === 0 and selective instanceColor masking via aTintMask.
 */
export function createWindLambertMaterial(strength = 0.14): THREE.MeshLambertMaterial {
  const safeStrength = Number.isFinite(strength) ? Math.max(0, strength) : 0.14;
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
  });

  mat.customProgramCacheKey = () => `rally-foliage-wind-lambert-${safeStrength.toFixed(3)}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniforms.uTime;
    shader.uniforms.uWindStrength = { value: safeStrength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform float uWindStrength;
attribute float aTintMask;`
      )
      .replace(
        '#include <color_vertex>',
        `#if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA ) || defined( USE_INSTANCING_COLOR ) || defined( USE_BATCHING_COLOR )
	vColor = vec4( 1.0 );
#endif
#ifdef USE_COLOR_ALPHA
	vColor *= color;
#elif defined( USE_COLOR )
	vColor.rgb *= color;
#endif
#ifdef USE_INSTANCING_COLOR
	vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, aTintMask );
#endif
#ifdef USE_BATCHING_COLOR
	vColor *= getBatchingColor( getIndirectIndex( gl_DrawID ) );
#endif`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  vec2 floraPhaseOrigin = vec2( 0.0 );
  #ifdef USE_INSTANCING
    floraPhaseOrigin = instanceMatrix[3].xz;
  #endif
  float heightAnchor = max( 0.0, position.y );
  float swayWeight = heightAnchor * ( 0.35 + 0.65 * clamp( heightAnchor / 4.5, 0.0, 1.0 ) );
  float phase = floraPhaseOrigin.x * 0.21 + floraPhaseOrigin.y * 0.17;
  float gust = sin( uTime * 1.45 + phase ) + 0.42 * sin( uTime * 2.65 + phase * 1.7 + position.x * 0.9 );
  float crossGust = cos( uTime * 1.15 + phase * 1.3 + position.z * 0.8 );
  transformed.x += gust * uWindStrength * swayWeight * 0.18;
  transformed.z += crossGust * uWindStrength * swayWeight * 0.12;
}`
      );
  };

  return mat;
}

/**
 * Low-poly tapered Afromontane pine/conifer prototype (trunk + root flare + 4 layered needle tiers).
 * Single non-indexed vertex-colored BufferGeometry pivoted at y === 0.0.
 */
export function createConiferPrototype(): THREE.BufferGeometry {
  const rand = seededRng(351109);
  const parts: THREE.BufferGeometry[] = [];

  // Tapered bark trunk (aTintMask = 0 so canopy instanceColor never tints bark)
  const trunk = new THREE.CylinderGeometry(0.16, 0.34, 5.2, 7);
  trunk.translate(0, 2.6, 0);
  parts.push(paint(trunk, 0x3b291a, 0x5c402a, 0.0));

  // Subtle root flare seated at base
  const flare = new THREE.CylinderGeometry(0.30, 0.46, 0.75, 6);
  flare.translate(0, 0.375, 0);
  parts.push(paint(flare, 0x332316, 0x4b3421, 0.0));

  // 4 staggered organic needle whorls shaded darker inside -> brighter at sunlit tips
  const tiers: readonly { r: number; h: number; y: number; lowHex: number; highHex: number }[] = [
    { r: 2.35, h: 3.1, y: 3.3, lowHex: 0x24421d, highHex: 0x3c642b },
    { r: 1.92, h: 2.85, y: 4.85, lowHex: 0x294c21, highHex: 0x467332 },
    { r: 1.46, h: 2.55, y: 6.25, lowHex: 0x2f5625, highHex: 0x52823a },
    { r: 0.94, h: 2.25, y: 7.55, lowHex: 0x38632b, highHex: 0x629644 },
  ];

  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i];
    const cone = new THREE.ConeGeometry(t.r, t.h, 7, 1);
    const pos = cone.attributes.position;
    for (let vi = 0; vi < pos.count; vi++) {
      const vx = pos.getX(vi);
      const vy = pos.getY(vi);
      const vz = pos.getZ(vi);
      if (vy < 0) {
        const jag = 0.88 + 0.22 * Math.sin(Math.atan2(vz, vx) * 3.0 + i * 1.4);
        const droop = (rand() - 0.5) * 0.16;
        pos.setXYZ(vi, vx * jag, vy + droop, vz * jag);
      }
    }
    cone.rotateY(i * 0.45 + (rand() - 0.5) * 0.18);
    cone.translate((rand() - 0.5) * 0.12, t.y, (rand() - 0.5) * 0.12);
    parts.push(paint(cone, t.lowHex, t.highHex, 1.0));
  }

  return mergeFloraParts(parts);
}

/**
 * Low-poly indigenous broadleaf / yellowwood prototype (trunk + 2 branches + 5 canopy lobes).
 * Single non-indexed vertex-colored BufferGeometry pivoted at y === 0.0.
 */
export function createBroadleafPrototype(): THREE.BufferGeometry {
  const rand = seededRng(351217);
  const parts: THREE.BufferGeometry[] = [];

  // Slightly gnarled main trunk (aTintMask = 0)
  const trunk = new THREE.CylinderGeometry(0.24, 0.46, 4.4, 7);
  trunk.translate(0, 2.2, 0);
  parts.push(paint(trunk, 0x3a2a1d, 0x5d4531, 0.0));

  // Two spreading primary branches (aTintMask = 0)
  const bLeft = new THREE.CylinderGeometry(0.11, 0.2, 2.2, 5);
  bLeft.rotateZ(0.56);
  bLeft.translate(-0.78, 3.85, 0.12);
  parts.push(paint(bLeft, 0x443222, 0x5c4430, 0.0));

  const bRight = new THREE.CylinderGeometry(0.1, 0.19, 2.0, 5);
  bRight.rotateZ(-0.5);
  bRight.rotateY(0.45);
  bRight.translate(0.7, 3.7, -0.18);
  parts.push(paint(bRight, 0x443222, 0x5c4430, 0.0));

  // 5 clustered organic rounded canopy lobes (aTintMask = 1)
  const lobes: readonly { x: number; y: number; z: number; rx: number; ry: number; rz: number; low: number; high: number }[] = [
    { x: 0.0, y: 5.55, z: 0.0, rx: 2.35, ry: 1.75, rz: 2.25, low: 0x2e4e20, high: 0x5a8634 },
    { x: -1.45, y: 4.85, z: 0.35, rx: 1.65, ry: 1.32, rz: 1.55, low: 0x29461d, high: 0x4e792d },
    { x: 1.35, y: 4.7, z: -0.45, rx: 1.62, ry: 1.28, rz: 1.58, low: 0x2a481e, high: 0x527f30 },
    { x: 0.25, y: 4.9, z: 1.35, rx: 1.48, ry: 1.2, rz: 1.42, low: 0x2d4b20, high: 0x568232 },
    { x: -0.35, y: 6.45, z: -0.25, rx: 1.55, ry: 1.15, rz: 1.48, low: 0x3a6128, high: 0x6b9a3d },
  ];

  for (const l of lobes) {
    const ico = new THREE.IcosahedronGeometry(1.0, 1);
    const pos = ico.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const n = 0.88 + 0.2 * Math.sin(vx * 2.9 + vz * 2.3 + l.x) * Math.cos(vy * 3.1 + rand() * 0.05);
      pos.setXYZ(i, vx * l.rx * n, vy * l.ry * n, vz * l.rz * n);
    }
    ico.translate(l.x, l.y, l.z);
    parts.push(paint(ico, l.low, l.high, 1.0));
  }

  return mergeFloraParts(parts);
}

/**
 * Builds a single gracefully arched tapered grass blade geometry (non-indexed).
 */
function createArchedBlade(width: number, height: number, bend: number): THREE.BufferGeometry {
  const hw0 = width * 0.5;
  const hw1 = width * 0.36;
  const hw2 = width * 0.17;
  const y1 = height * 0.38;
  const y2 = height * 0.72;
  const z1 = bend * 0.2;
  const z2 = bend * 0.55;
  const z3 = bend;

  const verts = new Float32Array([
    // Segment 1 (quad = 2 tris)
    -hw0, 0, 0,   hw0, 0, 0,   hw1, y1, z1,
    -hw0, 0, 0,   hw1, y1, z1, -hw1, y1, z1,
    // Segment 2 (quad = 2 tris)
    -hw1, y1, z1, hw1, y1, z1, hw2, y2, z2,
    -hw1, y1, z1, hw2, y2, z2, -hw2, y2, z2,
    // Tip triangle
    -hw2, y2, z2, hw2, y2, z2, 0, height, z3,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

/**
 * Low-poly arched radial grass tuft prototype (9 curved blades, darker roots -> sunlit tips).
 * Single non-indexed vertex-colored BufferGeometry pivoted at y === 0.0.
 */
export function createGrassTuftPrototype(): THREE.BufferGeometry {
  const rand = seededRng(351331);
  const parts: THREE.BufferGeometry[] = [];
  const bladeCount = 9;

  for (let i = 0; i < bladeCount; i++) {
    const yaw = (i / bladeCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const h = 0.38 + rand() * 0.34;
    const w = 0.075 + rand() * 0.035;
    const bend = 0.12 + rand() * 0.16;
    const blade = createArchedBlade(w, h, bend);
    blade.rotateY(yaw);
    const rad = 0.04 + rand() * 0.09;
    blade.translate(Math.sin(yaw) * rad, 0, Math.cos(yaw) * rad);
    parts.push(paint(blade, 0x2b4b1c, 0x739c36, 1.0));
  }

  return mergeFloraParts(parts);
}

/**
 * Low-poly wildflower cluster prototype:
 * 3 green stems + 4 basal leaves (aTintMask = 0 so instanceColor never washes out stems/leaves),
 * warm golden flower centers (aTintMask = 0), and radial multi-petal heads (aTintMask = 1)
 * that tint cleanly into varied wildflower hues via instanceColor.
 */
export function createFlowerPrototype(petalHex = 0xfff8e7): THREE.BufferGeometry {
  const rand = seededRng(351497);
  const parts: THREE.BufferGeometry[] = [];

  // 4 arching basal green leaves (un-tinted by instanceColor)
  for (let i = 0; i < 4; i++) {
    const yaw = (i / 4) * Math.PI * 2 + 0.35 + (rand() - 0.5) * 0.3;
    const leaf = createArchedBlade(0.085, 0.24 + rand() * 0.08, 0.16);
    leaf.rotateY(yaw);
    leaf.translate(Math.sin(yaw) * 0.04, 0, Math.cos(yaw) * 0.04);
    parts.push(paint(leaf, 0x2d5420, 0x4f8431, 0.0));
  }

  const blooms: readonly { ox: number; oz: number; h: number; tiltX: number; tiltZ: number; radius: number }[] = [
    { ox: 0.0, oz: 0.0, h: 0.48, tiltX: 0.06, tiltZ: -0.05, radius: 0.14 },
    { ox: 0.12, oz: 0.09, h: 0.38, tiltX: 0.18, tiltZ: -0.14, radius: 0.115 },
    { ox: -0.11, oz: 0.07, h: 0.34, tiltX: -0.15, tiltZ: 0.16, radius: 0.105 },
  ];

  for (let bi = 0; bi < blooms.length; bi++) {
    const b = blooms[bi];
    // Slender green stem (aTintMask = 0)
    const stem = new THREE.CylinderGeometry(0.016, 0.024, b.h, 4);
    stem.translate(0, b.h * 0.5, 0);
    stem.rotateX(b.tiltX);
    stem.rotateZ(b.tiltZ);
    stem.translate(b.ox, 0, b.oz);
    parts.push(paint(stem, 0x2e5821, 0x528836, 0.0));

    // Compute exact bloom head tip matching stem tilt
    const tip = new THREE.Vector3(0, b.h, 0)
      .applyAxisAngle(new THREE.Vector3(1, 0, 0), b.tiltX)
      .applyAxisAngle(new THREE.Vector3(0, 0, 1), b.tiltZ)
      .add(new THREE.Vector3(b.ox, 0, b.oz));

    // Warm golden stamen center (aTintMask = 0)
    const center = new THREE.CylinderGeometry(b.radius * 0.36, b.radius * 0.32, 0.032, 6);
    center.rotateX(b.tiltX);
    center.rotateZ(b.tiltZ);
    center.translate(tip.x, tip.y, tip.z);
    parts.push(paint(center, 0xd89c1d, 0xf6cf45, 0.0));

    // 6 angled radial flower petals (aTintMask = 1 -> vividly tinted via instanceColor)
    const petalCount = 6;
    for (let pi = 0; pi < petalCount; pi++) {
      const ang = (pi / petalCount) * Math.PI * 2 + bi * 0.5;
      const petal = new THREE.PlaneGeometry(b.radius * 0.58, b.radius * 0.88);
      petal.translate(0, b.radius * 0.58, 0);
      petal.rotateX(-Math.PI * 0.44);
      petal.rotateY(ang);
      petal.rotateX(b.tiltX);
      petal.rotateZ(b.tiltZ);
      petal.translate(tip.x, tip.y, tip.z);
      parts.push(paint(petal, petalHex, petalHex, 1.0));
    }
  }

  return mergeFloraParts(parts);
}

/**
 * Low-poly thick fynbos / indigenous edge shrub prototype (~1.0m tall unit base).
 * Scale Y by 1.2–2.6 for dense 1.2m–2.6m dark olive-green transition-belt clusters.
 * Woody inner stems carry aTintMask = 0 so instanceColor tints only foliage lobes.
 */
export function createShrubPrototype(): THREE.BufferGeometry {
  const rand = seededRng(351613);
  const parts: THREE.BufferGeometry[] = [];

  // 3 compact woody base stems anchored at y = 0
  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2 + (rand() - 0.5) * 0.5;
    const stem = new THREE.CylinderGeometry(0.035, 0.065, 0.42, 4);
    stem.translate(0, 0.21, 0);
    stem.rotateZ((rand() - 0.5) * 0.35);
    stem.rotateY(ang);
    stem.translate(Math.sin(ang) * 0.08, 0, Math.cos(ang) * 0.08);
    parts.push(paint(stem, 0x36281a, 0x4b3824, 0.0));
  }

  // 6 overlapping organic foliage mounds (darker inner base -> sunlit olive tips)
  const mounds: readonly { x: number; y: number; z: number; rx: number; ry: number; rz: number; low: number; high: number }[] = [
    { x: 0.0, y: 0.46, z: 0.0, rx: 0.58, ry: 0.44, rz: 0.56, low: 0x203516, high: 0x456328 },
    { x: 0.34, y: 0.36, z: 0.18, rx: 0.42, ry: 0.34, rz: 0.40, low: 0x1c2f13, high: 0x3c5822 },
    { x: -0.32, y: 0.34, z: 0.22, rx: 0.40, ry: 0.32, rz: 0.42, low: 0x1d3114, high: 0x3f5b24 },
    { x: 0.16, y: 0.38, z: -0.32, rx: 0.44, ry: 0.35, rz: 0.38, low: 0x1c2f13, high: 0x415f25 },
    { x: -0.22, y: 0.40, z: -0.26, rx: 0.38, ry: 0.32, rz: 0.40, low: 0x1e3215, high: 0x436126 },
    { x: 0.02, y: 0.68, z: -0.04, rx: 0.36, ry: 0.30, rz: 0.34, low: 0x28411b, high: 0x527330 },
  ];

  for (const m of mounds) {
    const ico = new THREE.IcosahedronGeometry(1.0, 1);
    const pos = ico.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const vz = pos.getZ(i);
      const wobble = 0.86 + 0.24 * Math.sin(vx * 3.1 + vz * 2.7 + m.x * 4.0) * Math.cos(vy * 2.8 + rand() * 0.06);
      pos.setXYZ(i, vx * m.rx * wobble, vy * m.ry * wobble, vz * m.rz * wobble);
    }
    ico.translate(m.x, m.y, m.z);
    parts.push(paint(ico, m.low, m.high, 1.0));
  }

  return mergeFloraParts(parts);
}

/**
 * Builds a single-draw-call InstancedMesh from scatter points using module-level scratch helpers.
 */
export function buildInstancedFlora(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  points: ScatterPoint[],
  castShadow = false
): THREE.InstancedMesh {
  const count = Math.max(0, points.length);
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;

  for (let i = 0; i < count; i++) {
    const p = points[i];
    _dummy.position.set(p.x, p.y, p.z);
    _dummy.rotation.set(0, p.rotY, 0);
    _dummy.scale.set(p.scaleXZ, p.scaleY, p.scaleXZ);
    _dummy.updateMatrix();
    mesh.setMatrixAt(i, _dummy.matrix);
    _tmpColor.setHex(p.colorHex);
    mesh.setColorAt(i, _tmpColor);
  }

  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  if (mesh.boundingSphere) {
    // Pad slightly for GPU wind sway displacement so edge instances never frustum-pop
    mesh.boundingSphere.radius += 1.2;
  }
  return mesh;
}
