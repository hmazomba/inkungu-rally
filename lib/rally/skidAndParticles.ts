import * as THREE from 'three';
import { SurfaceType } from './types';
import { WheelWaterEmitter } from './water';
import type { RallyTrack } from './trackSpline';

const MAX_SKID_QUADS = 1200;
const MAX_PARTICLES = 480;
const MAX_GRAVEL_CHIPS = 240;
const MAX_WATER_SPRITES = 40;
const SKID_FADE_SECONDS = 14;

/** A rear wheel only counts as touching dry ground within this distance of it. */
export const DRY_WHEEL_GROUND_TOLERANCE_M = 0.25;

/**
 * Tuned dry-dust puff size/opacity. The previous wake grew to roughly four
 * metres at high opacity and hid the car; these bounds keep a visible trail
 * behind the tyres without covering the driving feedback around them.
 */
export function dryDustPuffShape(intensity: number, useSmoke: boolean) {
  if (useSmoke) {
    return { startSize: 0.55 + intensity * 0.15, endSize: 1.7, peakAlpha: 0.34, life: 0.9 };
  }
  return {
    startSize: 0.42 + intensity * 0.18,
    endSize: 1.35 + intensity * 0.45,
    peakAlpha: THREE.MathUtils.clamp(0.26 + intensity * 0.1, 0.26, 0.38),
    life: 0.62 + intensity * 0.08,
  };
}

export type DustSource = 0 | 1 | 2;

/**
 * Independent elapsed-time budgets for the left rear wheel, right rear wheel
 * and the shared centre wake. Each source accumulates only while its own
 * contact is valid, so sparse emission stays balanced between the rear
 * wheels at any frame rate and an invalid wheel cannot bank puffs. (The old
 * shared counter restarted every frame, so at one puff per frame the roll
 * always landed on the left wheel.)
 */
export class DryWheelDustEmitter {
  private budgets = [0, 0, 0];

  reset() {
    this.budgets.fill(0);
  }

  update(dt: number, leftValid: boolean, rightValid: boolean,
    totalRatePerSecond: number, includeCenter: boolean): DustSource[] {
    const step = THREE.MathUtils.clamp(dt, 0, 0.05);
    const centerValid = includeCenter && leftValid && rightValid;
    const valid = [leftValid, rightValid, centerValid];
    const wheelsShare = centerValid ? 0.4 : 0.5;
    const rates = [totalRatePerSecond * wheelsShare, totalRatePerSecond * wheelsShare,
      centerValid ? totalRatePerSecond * 0.2 : 0];
    const emitted: DustSource[] = [];
    for (let i = 0; i < 3; i++) {
      if (!valid[i]) { this.budgets[i] = 0; continue; }
      this.budgets[i] += step * rates[i];
      while (this.budgets[i] >= 1) {
        this.budgets[i] -= 1;
        emitted.push(i as DustSource);
      }
    }
    return emitted;
  }
}

interface GravelSlot {
  active: boolean;
  age: number;
  life: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotSpeed: number;
  scale: number;
  color: THREE.Color;
}

interface SplashSpriteSlot {
  active: boolean;
  age: number;
  life: number;
  startScale: number;
  endScale: number;
  baseAlpha: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rotSpeed: number;
  sprite: THREE.Sprite;
  material: THREE.SpriteMaterial;
}

function createWaterSplashTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.clearRect(0, 0, size, size);
  const droplets: [number, number, number, number][] = [
    [64, 64, 34, 0.85],
    [44, 52, 22, 0.72],
    [84, 54, 20, 0.68],
    [52, 82, 20, 0.66],
    [80, 78, 18, 0.64],
    [64, 34, 15, 0.58],
    [34, 70, 13, 0.54],
    [92, 68, 12, 0.52],
  ];
  for (const [cx, cy, r, peak] of droplets) {
    const grad = ctx.createRadialGradient(cx, cy, 1, cx, cy, r);
    grad.addColorStop(0.0, `rgba(248, 252, 250, ${peak})`);
    grad.addColorStop(0.55, `rgba(236, 245, 242, ${peak * 0.55})`);
    grad.addColorStop(1.0, 'rgba(232, 242, 239, 0.0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Procedural quad-strip skid-mark mesh generator (with progressive alpha fade)
 * + soft radial-gradient billboard THREE.Points dust/smoke/splash emitter
 * + flying gravel/droplet chips in fixed-size pools.
 */
export class SkidAndParticleSystem {
  readonly group = new THREE.Group();

  // Skid marks ring buffer
  private skidGeo: THREE.BufferGeometry;
  private skidPositions: Float32Array;
  private skidColors: Float32Array;
  private skidBaseAlpha: Float32Array;
  private skidAges: Float32Array;
  private skidActive: Uint8Array;
  private skidHead = 0;
  private prevRearL = new THREE.Vector3();
  private prevRearR = new THREE.Vector3();
  private hasPrevSkid = false;
  private skidMat: THREE.MeshBasicMaterial;

  // Soft radial billboard clouds via THREE.Points (zero 3D spheres)
  private puffGeo: THREE.BufferGeometry;
  private puffMat: THREE.ShaderMaterial;
  private puffPoints: THREE.Points;
  private puffPositions: Float32Array;
  private puffVelocity: Float32Array;
  private puffTiming: Float32Array;
  private puffShape: Float32Array;
  private puffColors: Float32Array;
  private puffTime = 0;
  private puffDirty = false;
  private particleHead = 0;
  private dustEmitter = new DryWheelDustEmitter();
  private skidWheelValidPrev = [false, false];
  private waterEmitter = new WheelWaterEmitter();

  // Pooled white-water spray sprites with 7.0m camera sightline fade
  private splashTexture: THREE.CanvasTexture | null;
  private splashSprites: SplashSpriteSlot[] = [];
  private splashHead = 0;
  private splashDisposed = false;

  // Flying gravel / water droplet chips
  private chipMesh: THREE.InstancedMesh;
  private chipGeo: THREE.DodecahedronGeometry;
  private chipMat: THREE.MeshStandardMaterial;
  private chips: GravelSlot[] = [];
  private chipHead = 0;

  private dummy = new THREE.Object3D();
  private _wakeCenter = new THREE.Vector3();
  private _camDelta = new THREE.Vector3();
  private _lastCamPos = new THREE.Vector3(0, 1000, 0);
  private hasCamPos = false;

  // Pre-allocated gravel-ochre dust & earth clod colors
  private cClayDust = new THREE.Color(0xd6c3a5);
  private cGravelDust = new THREE.Color(0xd8d2c6);
  private cTyreSmoke = new THREE.Color(0xf4f0ea);
  private cWaterDroplet = new THREE.Color(0xf2f7f5);
  private cForestMud = new THREE.Color(0x9c866d);
  private cClayChip = new THREE.Color(0x594836);
  private cGravelChip = new THREE.Color(0x4a4640);

  constructor(softDustTexture: THREE.Texture) {
    this.splashTexture = createWaterSplashTexture();
    const spriteMap = this.splashTexture ?? softDustTexture;
    // 1. Skid-mark quad buffer (4 verts, 2 tris per quad)
    this.skidGeo = new THREE.BufferGeometry();
    this.skidPositions = new Float32Array(MAX_SKID_QUADS * 4 * 3);
    this.skidColors = new Float32Array(MAX_SKID_QUADS * 4 * 4);
    this.skidBaseAlpha = new Float32Array(MAX_SKID_QUADS);
    this.skidAges = new Float32Array(MAX_SKID_QUADS);
    this.skidActive = new Uint8Array(MAX_SKID_QUADS);

    const indices = new Uint16Array(MAX_SKID_QUADS * 6);
    for (let i = 0; i < MAX_SKID_QUADS; i++) {
      const v = i * 4;
      const idx = i * 6;
      indices[idx] = v;
      indices[idx + 1] = v + 1;
      indices[idx + 2] = v + 2;
      indices[idx + 3] = v + 1;
      indices[idx + 4] = v + 3;
      indices[idx + 5] = v + 2;
    }
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPositions, 3));
    this.skidGeo.setAttribute('color', new THREE.BufferAttribute(this.skidColors, 4));
    this.skidGeo.setIndex(new THREE.BufferAttribute(indices, 1));

    this.skidMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });

    const skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    skidMesh.frustumCulled = false;
    skidMesh.renderOrder = 2;
    this.group.add(skidMesh);

    // 2. Soft billboard dust/smoke/splash puffs using THREE.Points
    this.puffGeo = new THREE.BufferGeometry();
    this.puffPositions = new Float32Array(MAX_PARTICLES * 3);
    this.puffVelocity = new Float32Array(MAX_PARTICLES * 3);
    this.puffTiming = new Float32Array(MAX_PARTICLES * 4);
    this.puffShape = new Float32Array(MAX_PARTICLES * 3);
    this.puffColors = new Float32Array(MAX_PARTICLES * 3);

    this.puffGeo.setAttribute('position', new THREE.BufferAttribute(this.puffPositions, 3));
    this.puffGeo.setAttribute('aVelocity', new THREE.BufferAttribute(this.puffVelocity, 3));
    this.puffGeo.setAttribute('aTiming', new THREE.BufferAttribute(this.puffTiming, 4));
    this.puffGeo.setAttribute('aShape', new THREE.BufferAttribute(this.puffShape, 3));
    this.puffGeo.setAttribute('aColor', new THREE.BufferAttribute(this.puffColors, 3));

    this.puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: softDustTexture },
        uScale: { value: 650.0 },
        uTime: { value: 0.0 },
        uFogColor: { value: new THREE.Color(0xc9d6d2) },
        uFogDensity: { value: 0.0014 },
      },
      vertexShader: `
        attribute vec3 aVelocity;
        // spawn time, lifetime, vertical acceleration, seed
        attribute vec4 aTiming;
        // initial size, final size, peak opacity
        attribute vec3 aShape;
        attribute vec3 aColor;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vViewDepth;
        uniform float uScale;
        uniform float uTime;

        void main() {
          float age = max(uTime - aTiming.x, 0.0);
          float life = max(aTiming.y, 0.001);
          float t = clamp(age / life, 0.0, 1.0);
          float puffAlive = step(0.001, aTiming.y) * (1.0 - step(life, age));
          float drag = (1.0 - exp(-1.5 * age)) / 1.5;
          vec3 p = position + aVelocity * drag;
          p.y += aTiming.z * age * age * 0.5;
          // Curl of a smooth oscillating vector field; dust and spray retain distinct arcs.
          vec3 q = position * 0.22 + vec3(aTiming.w, uTime * 0.7, aTiming.w * 0.7);
          vec3 curl = vec3(cos(q.y) - cos(q.z), cos(q.z) - cos(q.x), cos(q.x) - cos(q.y));
          p += curl * (0.22 * age * (1.0 - t * 0.4));
          vAlpha = aShape.z * min(t * 10.0, 1.0) * (1.0 - pow(t, 1.55)) * puffAlive;
          vColor = aColor;
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          vViewDepth = -mvPosition.z;
          gl_PointSize = vAlpha > 0.002 ? mix(aShape.x, aShape.y, sqrt(t)) * (uScale / max(1.0, vViewDepth)) : 0.0;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vViewDepth;

        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha;
          if (alpha < 0.008) discard;
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * vViewDepth * vViewDepth);
          vec3 col = mix(vColor * tex.rgb, uFogColor, clamp(fogFactor, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
    });

    this.puffPoints = new THREE.Points(this.puffGeo, this.puffMat);
    this.puffPoints.frustumCulled = false;
    this.puffPoints.renderOrder = 4;
    this.group.add(this.puffPoints);

    // 3. Pooled flying gravel, dark dirt clods & water droplets
    this.chipGeo = new THREE.DodecahedronGeometry(0.056, 0);
    this.chipMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.9,
      metalness: 0.0,
      flatShading: true,
    });
    this.chipMesh = new THREE.InstancedMesh(this.chipGeo, this.chipMat, MAX_GRAVEL_CHIPS);
    this.chipMesh.frustumCulled = false;
    this.chipMesh.renderOrder = 3;

    for (let i = 0; i < MAX_GRAVEL_CHIPS; i++) {
      this.chips.push({
        active: false,
        age: 0,
        life: 0.6,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rotSpeed: 8,
        scale: 1,
        color: new THREE.Color(0x6e321a),
      });
      this.dummy.scale.setScalar(0);
      this.dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
      this.chipMesh.setColorAt(i, this.cClayChip);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;
    if (this.chipMesh.instanceColor) this.chipMesh.instanceColor.needsUpdate = true;
    this.group.add(this.chipMesh);

    // 4. Pre-allocated THREE.Sprite water splash pool (zero render-loop allocations)
    for (let i = 0; i < MAX_WATER_SPRITES; i++) {
      const material = new THREE.SpriteMaterial({
        map: spriteMap,
        color: 0xf2f7f5,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.renderOrder = 4;
      this.group.add(sprite);
      this.splashSprites.push({
        active: false,
        age: 0,
        life: 0.45,
        startScale: 0.35,
        endScale: 0.95,
        baseAlpha: 0.72,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rotSpeed: 2.2,
        sprite,
        material,
      });
    }
  }

  setAtmosphere(drawingHeightPx: number, fovDeg: number, fogColor: THREE.Color, fogDensity: number) {
    const scale = drawingHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) * 0.5));
    this.puffMat.uniforms.uScale.value = scale;
    (this.puffMat.uniforms.uFogColor.value as THREE.Color).copy(fogColor);
    this.puffMat.uniforms.uFogDensity.value = fogDensity;
  }

  reset() {
    this.skidPositions.fill(0);
    this.skidColors.fill(0);
    this.skidBaseAlpha.fill(0);
    this.skidAges.fill(0);
    this.skidActive.fill(0);
    this.skidHead = 0;
    this.hasPrevSkid = false;
    this.skidGeo.attributes.position.needsUpdate = true;
    this.skidGeo.attributes.color.needsUpdate = true;

    this.puffTiming.fill(0);
    this.puffGeo.attributes.aTiming.needsUpdate = true;
    this.dustEmitter.reset();
    this.skidWheelValidPrev = [false, false];
    this.waterEmitter.reset();
    this.particleHead = 0;
    this.puffDirty = false;

    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_GRAVEL_CHIPS; i++) {
      this.chips[i].active = false;
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.splashSprites.length; i++) {
      const slot = this.splashSprites[i];
      slot.active = false;
      slot.material.opacity = 0;
      slot.sprite.visible = false;
    }
    this.splashHead = 0;
  }

  private emitSkidQuad(p0: THREE.Vector3, p1: THREE.Vector3, right: THREE.Vector3, alpha: number, surface: SurfaceType) {
    const i = this.skidHead;
    this.skidHead = (this.skidHead + 1) % MAX_SKID_QUADS;

    const halfW = 0.17;
    const base = i * 12;
    const cBase = i * 16;

    this.skidPositions[base + 0] = p0.x - right.x * halfW;
    this.skidPositions[base + 1] = p0.y + 0.08;
    this.skidPositions[base + 2] = p0.z - right.z * halfW;

    this.skidPositions[base + 3] = p0.x + right.x * halfW;
    this.skidPositions[base + 4] = p0.y + 0.08;
    this.skidPositions[base + 5] = p0.z + right.z * halfW;

    this.skidPositions[base + 6] = p1.x - right.x * halfW;
    this.skidPositions[base + 7] = p1.y + 0.08;
    this.skidPositions[base + 8] = p1.z - right.z * halfW;

    this.skidPositions[base + 9] = p1.x + right.x * halfW;
    this.skidPositions[base + 10] = p1.y + 0.08;
    this.skidPositions[base + 11] = p1.z + right.z * halfW;

    const r = surface === 'dry_clay' ? 0.18 : 0.08;
    const g = surface === 'dry_clay' ? 0.14 : 0.07;
    const b = surface === 'dry_clay' ? 0.10 : 0.06;

    this.skidBaseAlpha[i] = alpha;
    this.skidAges[i] = 0;
    this.skidActive[i] = 1;

    for (let k = 0; k < 4; k++) {
      this.skidColors[cBase + k * 4 + 0] = r;
      this.skidColors[cBase + k * 4 + 1] = g;
      this.skidColors[cBase + k * 4 + 2] = b;
      this.skidColors[cBase + k * 4 + 3] = alpha;
    }

    this.skidGeo.attributes.position.needsUpdate = true;
    this.skidGeo.attributes.color.needsUpdate = true;
  }

  private spawnPuff(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: THREE.Color,
    startSize: number,
    endSize: number,
    life: number,
    gravity = 0,
    peakAlpha = 0.65
  ) {
    const i = this.particleHead;
    this.particleHead = (i + 1) % MAX_PARTICLES;
    const i3 = i * 3;
    const i4 = i * 4;
    this.puffPositions[i3] = x; this.puffPositions[i3 + 1] = y; this.puffPositions[i3 + 2] = z;
    this.puffVelocity[i3] = vx; this.puffVelocity[i3 + 1] = vy; this.puffVelocity[i3 + 2] = vz;
    this.puffTiming[i4] = this.puffTime; this.puffTiming[i4 + 1] = life;
    this.puffTiming[i4 + 2] = gravity > 0 ? -gravity : 0.65; this.puffTiming[i4 + 3] = Math.random() * 6.283;
    this.puffShape[i3] = startSize; this.puffShape[i3 + 1] = endSize; this.puffShape[i3 + 2] = peakAlpha;
    this.puffColors[i3] = color.r; this.puffColors[i3 + 1] = color.g; this.puffColors[i3 + 2] = color.b;
    this.puffDirty = true;
  }

  private spawnChip(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    color: THREE.Color,
    scale: number,
    life: number
  ) {
    const slot = this.chips[this.chipHead];
    this.chipHead = (this.chipHead + 1) % MAX_GRAVEL_CHIPS;
    slot.active = true;
    slot.age = 0;
    slot.life = life;
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.rotSpeed = 6 + Math.random() * 10;
    slot.scale = scale;
    slot.color.copy(color);
  }

  private spawnWaterSplashSprite(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    startScale: number,
    endScale: number,
    life: number,
    baseAlpha: number
  ) {
    if (this.splashDisposed || this.splashSprites.length === 0) return;
    const slot = this.splashSprites[this.splashHead];
    this.splashHead = (this.splashHead + 1) % this.splashSprites.length;
    slot.active = true;
    slot.age = 0;
    slot.life = life;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.baseAlpha = baseAlpha;
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.rotSpeed = (Math.random() - 0.5) * 3.8;
    slot.material.rotation = Math.random() * Math.PI * 2;
    slot.sprite.position.copy(slot.pos);
    slot.sprite.scale.setScalar(startScale);
    slot.material.opacity = this.computeSightlineOpacity(slot.pos, baseAlpha * 0.4);
    slot.sprite.visible = slot.material.opacity > 0.002;
  }

  private computeSightlineOpacity(pos: THREE.Vector3, alpha: number): number {
    if (!this.hasCamPos) return alpha;
    const dist = this._camDelta.subVectors(pos, this._lastCamPos).length();
    // Fade particle opacity strictly to 0.0 within 7.0m of camera.position
    const sightlineFade = THREE.MathUtils.smoothstep(dist, 7.0, 9.0);
    return alpha * sightlineFade;
  }

  emitWheelEffects(
    rearL: THREE.Vector3,
    rearR: THREE.Vector3,
    right: THREE.Vector3,
    speedMs: number,
    slipFactor: number,
    surface: SurfaceType,
    isSawmillGymkhana: boolean,
    frontL?: THREE.Vector3,
    frontR?: THREE.Vector3,
    dt = 1 / 60,
    contact?: { track: RallyTrack; grounded: boolean; ripple: (x: number, z: number, strength: number) => void }
  ) {
    if (!contact?.grounded) {
      this.hasPrevSkid = false;
      this.skidWheelValidPrev = [false, false];
      this.waterEmitter.reset();
      this.dustEmitter.reset();
      return;
    }
    const backX = -right.z;
    const backZ = right.x;
    this.waterEmitter.update(contact.track, [rearL, rearR, frontL ?? rearL, frontR ?? rearR],
      contact.grounded, speedMs, dt, (wheel, sideSign, waterY, entry) => {
        const speedFrac = THREE.MathUtils.clamp(speedMs / 25, 0.14, 1.0);
        const arcGain = speedFrac * (1 + THREE.MathUtils.clamp(slipFactor, 0, 1.2) * 0.65);
        const outSpeed = (1.6 + Math.random() * 1.4) * arcGain;
        const backSpeed = (1.1 + Math.random() * 1.2) * arcGain;
        const upSpeed = (2.1 + Math.random() * 1.5) * arcGain * (entry ? 1.28 : 1.0);
        const life = THREE.MathUtils.clamp(0.35 + speedFrac * 0.22 + Math.random() * 0.08, 0.35, 0.65);
        this.spawnWaterSplashSprite(
          wheel.x + (Math.random() - 0.5) * 0.18,
          waterY + 0.08,
          wheel.z + (Math.random() - 0.5) * 0.18,
          right.x * sideSign * outSpeed + backX * backSpeed,
          upSpeed,
          right.z * sideSign * outSpeed + backZ * backSpeed,
          0.32 + arcGain * 0.22,
          0.85 + arcGain * 0.72,
          life,
          entry ? 0.78 : 0.62
        );
        this.spawnChip(
          wheel.x,
          waterY + 0.04,
          wheel.z,
          right.x * sideSign * outSpeed * 1.1 + backX * backSpeed,
          upSpeed * 1.25,
          right.z * sideSign * outSpeed * 1.1 + backZ * backSpeed,
          this.cWaterDroplet,
          0.36 + speedFrac * 0.36,
          0.35 + speedFrac * 0.22
        );
      }, contact.ripple);

    // Per-wheel contact validity for dry effects. A wheel is dry-valid only when
    // it is actually touching its own ground, is not in local water, and is not
    // on the dry concrete ford deck (which can take skid marks but throws no
    // clay). Wet wheels keep their spray above; mixed contacts stay mixed.
    const track = contact.track;
    const wheelContact = (wheel: THREE.Vector3) => {
      const local = track.getLocalWater(wheel.x, wheel.z);
      const wetWheel = local.coverage > 0.03 && local.depth > 0.01;
      const groundY = track.getGroundYAt(wheel.x, wheel.z);
      return {
        wetWheel,
        touching: Math.abs(wheel.y - groundY) <= DRY_WHEEL_GROUND_TOLERANCE_M,
        onFordDeck: track.isFordDeck(wheel.x, wheel.z),
      };
    };
    const leftContact = wheelContact(rearL);
    const rightContact = wheelContact(rearR);
    const skidValid = [!leftContact.wetWheel && leftContact.touching,
      !rightContact.wetWheel && rightContact.touching];
    const dustValid = [skidValid[0] && !leftContact.onFordDeck,
      skidValid[1] && !rightContact.onFordDeck];

    const moving = speedMs > 3.5;
    const speedKmh = speedMs * 3.6;
    const rearWheels = [rearL, rearR];
    const prevRearWheels = [this.prevRearL, this.prevRearR];
    if (moving && slipFactor > 0.22) {
      const alpha = THREE.MathUtils.clamp(slipFactor * 0.78, 0.22, 0.8);
      for (let i = 0; i < 2; i++) {
        if (skidValid[i] && this.hasPrevSkid && this.skidWheelValidPrev[i]) {
          const dSq = prevRearWheels[i].distanceToSquared(rearWheels[i]);
          if (dSq > 0.16 && dSq < 16) {
            this.emitSkidQuad(prevRearWheels[i], rearWheels[i], right, alpha, surface);
          }
        }
        prevRearWheels[i].copy(rearWheels[i]);
      }
      this.skidWheelValidPrev = skidValid;
      this.hasPrevSkid = true;
    } else {
      this.hasPrevSkid = false;
      this.skidWheelValidPrev = [false, false];
    }

    // Sun-lit dust wake behind valid dry rear wheels (continuous > 32 km/h, doubled in drifts).
    // Each wheel has its own time budget above, so sparse emission stays balanced at any
    // frame rate instead of favouring whichever wheel a per-frame counter landed on.
    if (speedKmh > 32 || (moving && slipFactor > 0.16)) {
      const speedNorm = THREE.MathUtils.clamp((speedKmh - 32) / 140, 0, 1.25);
      const intensity = THREE.MathUtils.clamp(speedNorm * 0.78 + slipFactor * 1.18, 0.18, 1.65);

      const useSmoke = isSawmillGymkhana && slipFactor > 0.45 && Math.random() > 0.35;
      const puffColor = useSmoke
        ? this.cTyreSmoke
        : surface === 'pine_needles'
          ? this.cForestMud
          : surface === 'mossy_stone'
            ? this.cGravelDust
            : this.cClayDust;
      const shape = dryDustPuffShape(intensity, useSmoke);
      const backDrift = 1.6 + speedMs * 0.08;
      const chipChance = THREE.MathUtils.clamp(slipFactor * 0.9 + (speedKmh - 38) * 0.012, 0.25, 0.96);
      const chipsAllowed = speedKmh > 38 || slipFactor > 0.2;

      const emissions = this.dustEmitter.update(dt, dustValid[0], dustValid[1],
        20 + intensity * 40, speedKmh > 65);
      for (const source of emissions) {
        const startSize = shape.startSize * (0.9 + Math.random() * 0.24);
        const endSize = shape.endSize * (0.9 + Math.random() * 0.28);
        const life = shape.life * (0.9 + Math.random() * 0.24);
        if (source === 2) {
          this._wakeCenter.lerpVectors(rearL, rearR, 0.5);
          this.spawnPuff(
            this._wakeCenter.x + (Math.random() - 0.5) * 0.55,
            this._wakeCenter.y + 0.24,
            this._wakeCenter.z + (Math.random() - 0.5) * 0.55,
            backX * (backDrift * 1.18) + (Math.random() - 0.5) * 1.6,
            0.55 + Math.random() * 0.7 + intensity * 0.25,
            backZ * (backDrift * 1.18) + (Math.random() - 0.5) * 1.6,
            puffColor,
            startSize * 1.12,
            endSize * 1.15,
            life * 1.05,
            0,
            shape.peakAlpha
          );
        } else {
          const side = source === 0 ? rearL : rearR;
          const outSign = source === 0 ? -1 : 1;
          this.spawnPuff(
            side.x + (Math.random() - 0.5) * 0.38,
            side.y + 0.22,
            side.z + (Math.random() - 0.5) * 0.38,
            backX * backDrift + right.x * outSign * (0.65 + Math.random() * 0.85) + (Math.random() - 0.5) * 1.4,
            0.55 + Math.random() * 0.7 + intensity * 0.25,
            backZ * backDrift + right.z * outSign * (0.65 + Math.random() * 0.85) + (Math.random() - 0.5) * 1.4,
            puffColor,
            startSize,
            endSize,
            life,
            0,
            shape.peakAlpha
          );
          // Kicked-up clods come from the same valid wheel that threw the puff.
          if (chipsAllowed && Math.random() < chipChance) {
            const chipColor = surface === 'dry_clay' ? this.cClayChip : this.cGravelChip;
            const ejectSpeed = 4.2 + speedMs * 0.22 + Math.random() * 3.0;
            this.spawnChip(
              side.x + (Math.random() - 0.5) * 0.28,
              side.y + 0.16,
              side.z + (Math.random() - 0.5) * 0.28,
              backX * ejectSpeed + (Math.random() - 0.5) * 3.6,
              2.2 + Math.random() * 2.8,
              backZ * ejectSpeed + (Math.random() - 0.5) * 3.6,
              chipColor,
              0.55 + Math.random() * 0.55,
              0.45 + Math.random() * 0.22
            );
          }
        }
      }
    } else {
      this.dustEmitter.reset();
    }
  }

  update(dt: number, cameraPos?: THREE.Vector3) {
    if (cameraPos) {
      this._lastCamPos.copy(cameraPos);
      this.hasCamPos = true;
    }

    // 1. Fade older skidmarks smoothly
    let anySkidFade = false;
    for (let i = 0; i < MAX_SKID_QUADS; i++) {
      if (!this.skidActive[i]) continue;
      this.skidAges[i] += dt;
      const lifeRatio = 1 - this.skidAges[i] / SKID_FADE_SECONDS;
      if (lifeRatio <= 0) {
        this.skidActive[i] = 0;
        const cBase = i * 16;
        this.skidColors[cBase + 3] = 0;
        this.skidColors[cBase + 7] = 0;
        this.skidColors[cBase + 11] = 0;
        this.skidColors[cBase + 15] = 0;
        anySkidFade = true;
      } else {
        const fadedAlpha = this.skidBaseAlpha[i] * lifeRatio;
        const cBase = i * 16;
        this.skidColors[cBase + 3] = fadedAlpha;
        this.skidColors[cBase + 7] = fadedAlpha;
        this.skidColors[cBase + 11] = fadedAlpha;
        this.skidColors[cBase + 15] = fadedAlpha;
        anySkidFade = true;
      }
    }
    if (anySkidFade) {
      this.skidGeo.attributes.color.needsUpdate = true;
    }

    // The GPU advances all puffs; upload buffers only when new particles spawn.
    this.puffTime += dt;
    this.puffMat.uniforms.uTime.value = this.puffTime;
    if (this.puffDirty) {
      for (const name of ['position', 'aVelocity', 'aTiming', 'aShape', 'aColor']) {
        this.puffGeo.attributes[name].needsUpdate = true;
      }
      this.puffDirty = false;
    }

    // 3. Update flying gravel chips & water droplets
    let anyChip = false;
    for (let i = 0; i < MAX_GRAVEL_CHIPS; i++) {
      const c = this.chips[i];
      if (!c.active) continue;
      anyChip = true;
      c.age += dt;
      if (c.age >= c.life) {
        c.active = false;
        this.dummy.scale.setScalar(0);
        this.dummy.updateMatrix();
        this.chipMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      const t = c.age / c.life;
      c.vel.y -= 18.0 * dt;
      c.pos.addScaledVector(c.vel, dt);
      this.dummy.position.copy(c.pos);
      this.dummy.rotation.set(c.age * c.rotSpeed, c.age * c.rotSpeed * 0.7, 0);
      this.dummy.scale.setScalar(c.scale * (1 - t * 0.35));
      this.dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
      this.chipMesh.setColorAt(i, c.color);
    }
    if (anyChip) {
      this.chipMesh.instanceMatrix.needsUpdate = true;
      if (this.chipMesh.instanceColor) this.chipMesh.instanceColor.needsUpdate = true;
    }

    // 4. Update pooled THREE.Sprite water splash arcs & 7.0m camera sightline protection
    for (let i = 0; i < this.splashSprites.length; i++) {
      const slot = this.splashSprites[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= slot.life) {
        slot.active = false;
        slot.material.opacity = 0;
        slot.sprite.visible = false;
        continue;
      }
      const t = slot.age / slot.life;
      slot.vel.y -= 11.2 * dt;
      slot.pos.addScaledVector(slot.vel, dt);
      slot.sprite.position.copy(slot.pos);
      const scale = THREE.MathUtils.lerp(slot.startScale, slot.endScale, Math.sqrt(t));
      slot.sprite.scale.setScalar(scale);
      slot.material.rotation += slot.rotSpeed * dt;
      const lifeAlpha = slot.baseAlpha * Math.min(t * 7.0, 1.0) * (1.0 - t * t);
      const finalAlpha = this.computeSightlineOpacity(slot.pos, lifeAlpha);
      slot.material.opacity = finalAlpha;
      slot.sprite.visible = finalAlpha > 0.002;
    }
  }

  disposeRiverCrossing() {
    if (this.splashDisposed) return;
    this.splashDisposed = true;
    for (let i = 0; i < this.splashSprites.length; i++) {
      const slot = this.splashSprites[i];
      slot.active = false;
      slot.sprite.visible = false;
      this.group.remove(slot.sprite);
      slot.material.dispose();
    }
    this.splashTexture?.dispose();
    this.splashTexture = null;
  }

  dispose() {
    this.disposeRiverCrossing();
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.chipGeo.dispose();
    this.chipMat.dispose();
  }
}
