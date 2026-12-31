import * as THREE from 'three';
import { SurfaceType } from './types.ts';
import { WheelWaterEmitter } from './water.ts';
import type { RallyTrack } from './trackSpline.ts';
import type { KatbergTrack } from './stages/katbergTimberRun.ts';
import type { CustomStageTrack } from './builder/customStageTrack.ts';

const MAX_SKID_QUADS = 1200;
const MAX_PARTICLES = 480;
const MAX_GRAVEL_CHIPS = 240;
const MAX_WATER_SPRITES = 64;
const SKID_FADE_SECONDS = 14;

interface GravelSlot {
  active: boolean;
  isWater: boolean;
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
  private spawnAccum = 0;
  private waterEmitter = new WheelWaterEmitter();

  // Pooled cool-grey water spray sprites with camera sightline fade
  private splashTexture: THREE.CanvasTexture | null;
  private splashSprites: SplashSpriteSlot[] = [];
  private splashHead = 0;
  private splashDisposed = false;
  private splashHidden = false;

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
  private cWaterDroplet = new THREE.Color(0xd4e0e4);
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
        uCameraPos: { value: new THREE.Vector3(0, 1000, 0) },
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
        uniform vec3 uCameraPos;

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
          vec4 worldPos = modelMatrix * vec4(p, 1.0);
          // Protect hood/onboard view while keeping chase-cam plumes (~5-6.5m away) rich and visible
          float camFade = smoothstep(1.8, 4.6, distance(worldPos.xyz, uCameraPos));
          vAlpha = aShape.z * min(t * 10.0, 1.0) * (1.0 - pow(t, 1.55)) * puffAlive * camFade;
          vColor = aColor;
          vec4 mvPosition = viewMatrix * worldPos;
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
        isWater: false,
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

    // 4. Pre-allocated THREE.Sprite water splash pool (cool-grey mist #d4e0e4, zero render-loop allocations)
    for (let i = 0; i < MAX_WATER_SPRITES; i++) {
      const material = new THREE.SpriteMaterial({
        map: spriteMap,
        color: 0xd4e0e4,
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
    this.spawnAccum = 0;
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
    slot.isWater = color === this.cWaterDroplet;
    slot.age = 0;
    slot.life = life;
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.rotSpeed = 6 + Math.random() * 10;
    slot.scale = scale;
    slot.color.copy(color);
  }

  /** Hides/restores water spray sprites & water droplet chips during offscreen refraction/reflection passes. */
  setSplashVisible(visible: boolean) {
    this.splashHidden = !visible;
    for (let i = 0; i < this.splashSprites.length; i++) {
      const slot = this.splashSprites[i];
      if (!slot.active) continue;
      slot.sprite.visible = visible && slot.material.opacity > 0.002;
    }
    let changed = false;
    for (let i = 0; i < MAX_GRAVEL_CHIPS; i++) {
      const c = this.chips[i];
      if (!c.active || !c.isWater) continue;
      changed = true;
      if (!visible) {
        this.dummy.scale.setScalar(0);
      } else {
        const t = c.age / Math.max(c.life, 0.001);
        this.dummy.position.copy(c.pos);
        this.dummy.rotation.set(c.age * c.rotSpeed, c.age * c.rotSpeed * 0.7, 0);
        this.dummy.scale.setScalar(c.scale * (1 - t * 0.35));
      }
      this.dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (changed) this.chipMesh.instanceMatrix.needsUpdate = true;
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
    slot.baseAlpha = Math.min(0.34, baseAlpha);
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.rotSpeed = (Math.random() - 0.5) * 3.8;
    slot.material.rotation = Math.random() * Math.PI * 2;
    slot.sprite.position.copy(slot.pos);
    slot.sprite.scale.setScalar(startScale);
    slot.material.opacity = this.computeSightlineOpacity(slot.pos, slot.baseAlpha * 0.45);
    slot.sprite.visible = !this.splashHidden && slot.material.opacity > 0.002;
  }

  private computeSightlineOpacity(pos: THREE.Vector3, alpha: number): number {
    if (!this.hasCamPos) return alpha;
    const dist = this._camDelta.subVectors(pos, this._lastCamPos).length();
    // Fade spray opacity smoothly between 3.5m and 9.0m so it never blinds the chase camera or roof
    const sightlineFade = THREE.MathUtils.smoothstep(dist, 3.5, 9.0);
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
    contact?: {
      track?: RallyTrack | KatbergTrack | CustomStageTrack;
      grounded: boolean;
      ripple?: (x: number, z: number, strength: number) => void;
      isWet?: boolean;
      isAsphalt?: boolean;
    }
  ) {
    if (!contact?.grounded) { this.hasPrevSkid = false; this.waterEmitter.reset(); return; }
    const backX = -right.z;
    const backZ = right.x;
    let wet = false;
    if (contact.track && contact.ripple && !('stageId' in contact.track)) {
      wet = this.waterEmitter.update(contact.track, [rearL, rearR, frontL ?? rearL, frontR ?? rearR],
        contact.grounded, speedMs, dt, (wheel, sideSign, waterY, entry) => {
          const speedFrac = THREE.MathUtils.clamp(speedMs / 25, 0.14, 1.0);
          const wDepth = contact.track?.getLocalWater(wheel.x, wheel.z).depth ?? 0.12;
          const depthGain = THREE.MathUtils.clamp(wDepth / 0.18, 0.25, 1.4);
          const arcGain = speedFrac * depthGain * (1 + THREE.MathUtils.clamp(slipFactor, 0, 1.2) * 0.65);
          const outSpeed = (1.6 + Math.random() * 1.4) * Math.min(1.5, arcGain);
          const backSpeed = (1.1 + Math.random() * 1.2) * Math.min(1.5, arcGain);
          const upSpeed = (2.1 + Math.random() * 1.5) * Math.min(1.5, arcGain) * (entry ? 1.28 : 1.0);
          const life = THREE.MathUtils.clamp(0.45 + speedFrac * 0.30 + Math.random() * 0.10, 0.45, 0.85);
          this.spawnWaterSplashSprite(
            wheel.x + (Math.random() - 0.5) * 0.18,
            waterY + 0.08,
            wheel.z + (Math.random() - 0.5) * 0.18,
            right.x * sideSign * outSpeed + backX * backSpeed,
            upSpeed,
            right.z * sideSign * outSpeed + backZ * backSpeed,
            0.70,
            THREE.MathUtils.lerp(1.4, 2.8, Math.min(1, arcGain * 0.85)),
            life,
            entry ? 0.34 : 0.28
          );
          this.spawnChip(
            wheel.x,
            waterY + 0.04,
            wheel.z,
            right.x * sideSign * outSpeed * 1.15 + backX * backSpeed,
            upSpeed * 1.28,
            right.z * sideSign * outSpeed * 1.15 + backZ * backSpeed,
            this.cWaterDroplet,
            0.34 + speedFrac * 0.34,
            0.40 + speedFrac * 0.24
          );
        }, contact.ripple);
    } else if (contact.isWet && speedMs > 4.0) {
      wet = true;
      const speedFrac = THREE.MathUtils.clamp(speedMs / 25, 0.18, 1.0);
      const outSpeed = (1.4 + Math.random() * 1.3) * speedFrac;
      const backSpeed = (1.0 + Math.random() * 1.2) * speedFrac;
      const upSpeed = (1.8 + Math.random() * 1.4) * speedFrac;
      if (Math.random() < 0.65) {
        const w = Math.random() < 0.5 ? rearL : rearR;
        const sideSign = w === rearL ? -1 : 1;
        this.spawnWaterSplashSprite(
          w.x,
          w.y + 0.12,
          w.z,
          right.x * sideSign * outSpeed + backX * backSpeed,
          upSpeed,
          right.z * sideSign * outSpeed + backZ * backSpeed,
          0.70,
          THREE.MathUtils.lerp(1.2, 2.2, speedFrac),
          0.45 + speedFrac * 0.28,
          0.26
        );
      }
    }
    if (wet || surface === 'water_drift') { this.hasPrevSkid = false; return; }

    const moving = speedMs > 3.5;
    const speedKmh = speedMs * 3.6;
    if (moving && slipFactor > 0.22) {
      if (this.hasPrevSkid) {
        const dSq = this.prevRearL.distanceToSquared(rearL);
        if (dSq > 0.16 && dSq < 16) {
          const alpha = THREE.MathUtils.clamp(slipFactor * 0.78, 0.22, 0.8);
          this.emitSkidQuad(this.prevRearL, rearL, right, alpha, surface);
          this.emitSkidQuad(this.prevRearR, rearR, right, alpha, surface);
          this.prevRearL.copy(rearL);
          this.prevRearR.copy(rearR);
        }
      } else {
        this.prevRearL.copy(rearL);
        this.prevRearR.copy(rearR);
        this.hasPrevSkid = true;
      }
    } else {
      this.hasPrevSkid = false;
    }

    // The dry concrete ramps can leave tire marks, but cannot throw clay dust or gravel.
    if (contact.track && contact.track.isFordDeck(rearL.x, rearL.z) && contact.track.isFordDeck(rearR.x, rearR.z)) return;

    const isAsphalt = Boolean(contact.isAsphalt);
    // Asphalt emits subtle pale tyre smoke only when drifting; soil/gravel emits full classic R345 dust plumes.
    const shouldEmit = isAsphalt ? moving && slipFactor > 0.28 : speedKmh > 32 || (moving && slipFactor > 0.16);
    if (shouldEmit) {
      const speedNorm = THREE.MathUtils.clamp((speedKmh - 32) / 140, 0, 1.25);
      const intensity = isAsphalt
        ? THREE.MathUtils.clamp(slipFactor * 0.85, 0.12, 0.85)
        : THREE.MathUtils.clamp(speedNorm * 0.78 + slipFactor * 1.18, 0.18, 1.65);

      const useSmoke = isAsphalt;
      const puffColor = useSmoke
        ? this.cTyreSmoke
        : surface === 'pine_needles'
          ? this.cForestMud
          : surface === 'mossy_stone'
            ? this.cGravelDust
            : this.cClayDust;

      this.spawnAccum += Math.min(dt, 0.05) * (isAsphalt ? 12 + intensity * 22 : 24 + intensity * 48);
      let emittedThisFrame = 0;
      while (this.spawnAccum >= 1 && emittedThisFrame < 6) {
        this.spawnAccum -= 1;
        emittedThisFrame++;

        const startSize = (0.85 + intensity * 0.42) * (0.9 + Math.random() * 0.24);
        const endSize = (useSmoke ? 2.6 : 2.95 + intensity * 1.1) * (0.9 + Math.random() * 0.28);
        const peakAlpha = useSmoke ? 0.38 : THREE.MathUtils.clamp(0.58 + intensity * 0.22, 0.58, 0.84);
        const life = useSmoke ? 0.85 : 0.78 + Math.random() * 0.32;
        const backDrift = 2.4 + speedMs * 0.12;

        // Alternate rear tires and include center underbody rooster-tail wake at high speed
        const roll = emittedThisFrame % 3;
        if (roll === 2 && speedKmh > 65) {
          this._wakeCenter.lerpVectors(rearL, rearR, 0.5);
          this.spawnPuff(
            this._wakeCenter.x + (Math.random() - 0.5) * 0.55,
            this._wakeCenter.y + 0.32,
            this._wakeCenter.z + (Math.random() - 0.5) * 0.55,
            backX * (backDrift * 1.18) + (Math.random() - 0.5) * 1.6,
            0.85 + Math.random() * 1.1 + intensity * 0.45,
            backZ * (backDrift * 1.18) + (Math.random() - 0.5) * 1.6,
            puffColor,
            startSize * 1.12,
            endSize * 1.15,
            life * 1.05,
            0,
            peakAlpha
          );
        } else {
          const side = roll === 0 ? rearL : rearR;
          const outSign = roll === 0 ? -1 : 1;
          this.spawnPuff(
            side.x + (Math.random() - 0.5) * 0.38,
            side.y + 0.36,
            side.z + (Math.random() - 0.5) * 0.38,
            backX * backDrift + right.x * outSign * (0.65 + Math.random() * 0.85) + (Math.random() - 0.5) * 1.4,
            0.95 + Math.random() * 1.25 + intensity * 0.45,
            backZ * backDrift + right.z * outSign * (0.65 + Math.random() * 0.85) + (Math.random() - 0.5) * 1.4,
            puffColor,
            startSize,
            endSize,
            life,
            0,
            peakAlpha
          );
        }
      }

      // Kicked-up dark dirt clods & gravel chips arcing behind rear tires
      if (speedKmh > 38 || slipFactor > 0.2) {
        const chipCount = speedKmh > 125 || slipFactor > 0.55 ? 2 : 1;
        const chipChance = THREE.MathUtils.clamp(slipFactor * 0.9 + (speedKmh - 38) * 0.012, 0.25, 0.96);
        for (let c = 0; c < chipCount; c++) {
          if (Math.random() < chipChance) {
            const side = Math.random() > 0.5 ? rearL : rearR;
            const chipColor = surface === 'dry_clay' ? this.cClayChip : this.cGravelChip;
            const ejectSpeed = 4.2 + speedMs * 0.26 + Math.random() * 3.4;
            this.spawnChip(
              side.x + (Math.random() - 0.5) * 0.28,
              side.y + 0.16,
              side.z + (Math.random() - 0.5) * 0.28,
              backX * ejectSpeed + (Math.random() - 0.5) * 3.6,
              2.4 + Math.random() * 3.4,
              backZ * ejectSpeed + (Math.random() - 0.5) * 3.6,
              chipColor,
              0.8 + Math.random() * 0.85,
              0.52 + Math.random() * 0.25
            );
          }
        }
      }
    }
  }

  update(dt: number, cameraPos?: THREE.Vector3) {
    if (cameraPos) {
      this._lastCamPos.copy(cameraPos);
      (this.puffMat.uniforms.uCameraPos.value as THREE.Vector3).copy(cameraPos);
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
      slot.sprite.visible = !this.splashHidden && finalAlpha > 0.002;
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
