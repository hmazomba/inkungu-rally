import * as THREE from 'three';
import { SurfaceType } from './types';

const MAX_SKID_QUADS = 1200;
const MAX_PARTICLES = 480;
const MAX_GRAVEL_CHIPS = 240;
const SKID_FADE_SECONDS = 14;

interface ParticleSlot {
  active: boolean;
  age: number;
  life: number;
  gravity: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  startSize: number;
  endSize: number;
  peakAlpha: number;
  color: THREE.Color;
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

/**
 * Procedural quad-strip skid-mark mesh generator (with progressive alpha fade)
 * + soft radial-gradient billboard THREE.Points dust/smoke/splash emitter
 * + flying gravel/droplet chips. Zero per-frame heap allocations.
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
  private puffSizes: Float32Array;
  private puffAlphas: Float32Array;
  private puffColors: Float32Array;
  private particles: ParticleSlot[] = [];
  private particleHead = 0;
  private spawnAccum = 0;

  // Flying gravel / water droplet chips
  private chipMesh: THREE.InstancedMesh;
  private chipGeo: THREE.DodecahedronGeometry;
  private chipMat: THREE.MeshStandardMaterial;
  private chips: GravelSlot[] = [];
  private chipHead = 0;

  private dummy = new THREE.Object3D();
  private _wakeCenter = new THREE.Vector3();

  // Pre-allocated high-contrast sun-lit dust & clod colors
  private cClayDust = new THREE.Color(0xf5cba3);
  private cGravelDust = new THREE.Color(0xdcd6ce);
  private cTyreSmoke = new THREE.Color(0xf4f0ea);
  private cWaterSplash = new THREE.Color(0xd4e4ec);
  private cWaterDroplet = new THREE.Color(0xd2effa);
  private cForestMud = new THREE.Color(0x9c866d);
  private cClayChip = new THREE.Color(0x52210e);
  private cGravelChip = new THREE.Color(0x423d38);

  constructor(softDustTexture: THREE.Texture) {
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
    this.puffSizes = new Float32Array(MAX_PARTICLES);
    this.puffAlphas = new Float32Array(MAX_PARTICLES);
    this.puffColors = new Float32Array(MAX_PARTICLES * 3);

    this.puffGeo.setAttribute('position', new THREE.BufferAttribute(this.puffPositions, 3));
    this.puffGeo.setAttribute('aSize', new THREE.BufferAttribute(this.puffSizes, 1));
    this.puffGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.puffAlphas, 1));
    this.puffGeo.setAttribute('aColor', new THREE.BufferAttribute(this.puffColors, 3));

    this.puffMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: softDustTexture },
        uScale: { value: 650.0 },
        uFogColor: { value: new THREE.Color(0xe6a173) },
        uFogDensity: { value: 0.0042 },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        attribute vec3 aColor;
        varying float vAlpha;
        varying vec3 vColor;
        varying float vViewDepth;
        uniform float uScale;

        void main() {
          vAlpha = aAlpha;
          vColor = aColor;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vViewDepth = -mvPosition.z;
          gl_PointSize = aAlpha > 0.002 ? aSize * (uScale / max(1.0, vViewDepth)) : 0.0;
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

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        age: 0,
        life: 0.8,
        gravity: 0,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        startSize: 0.4,
        endSize: 2.4,
        peakAlpha: 0.65,
        color: new THREE.Color(0xffffff),
      });
    }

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

    this.puffPositions.fill(0);
    this.puffSizes.fill(0);
    this.puffAlphas.fill(0);
    this.spawnAccum = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.particles[i].active = false;
    }
    this.puffGeo.attributes.position.needsUpdate = true;
    this.puffGeo.attributes.aSize.needsUpdate = true;
    this.puffGeo.attributes.aAlpha.needsUpdate = true;

    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    for (let i = 0; i < MAX_GRAVEL_CHIPS; i++) {
      this.chips[i].active = false;
      this.chipMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;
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

    const r = surface === 'dry_clay' ? 0.24 : 0.08;
    const g = surface === 'dry_clay' ? 0.12 : 0.07;
    const b = surface === 'dry_clay' ? 0.08 : 0.06;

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
    const slot = this.particles[this.particleHead];
    this.particleHead = (this.particleHead + 1) % MAX_PARTICLES;
    slot.active = true;
    slot.age = 0;
    slot.life = life;
    slot.gravity = gravity;
    slot.pos.set(x, y, z);
    slot.vel.set(vx, vy, vz);
    slot.startSize = startSize;
    slot.endSize = endSize;
    slot.peakAlpha = peakAlpha;
    slot.color.copy(color);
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
    dt = 1 / 60
  ) {
    const moving = speedMs > 3.5;
    const speedKmh = speedMs * 3.6;
    if (moving && slipFactor > 0.22 && surface !== 'water_drift') {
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

    const backX = -right.z;
    const backZ = right.x;

    // Dedicated soft billboard V-wake bow spray & water droplets across Tyhume Drift
    if (surface === 'water_drift' && moving) {
      const speedFrac = THREE.MathUtils.clamp(speedMs / 25, 0.25, 1.45);
      const sprayCount = speedMs > 12 ? 3 : 2;
      for (let s = 0; s < sprayCount; s++) {
        const isLeft = Math.random() > 0.5;
        const sideSign = isLeft ? -1 : 1;
        const useFront = frontL && frontR && Math.random() > 0.42;
        const wheel = useFront ? (isLeft ? frontL! : frontR!) : isLeft ? rearL : rearR;

        const outSpeed = (2.8 + Math.random() * 2.4) * speedFrac;
        const backSpeed = (1.3 + Math.random() * 2.2) * speedFrac;
        const upSpeed = (2.2 + Math.random() * 2.2) * speedFrac;

        this.spawnPuff(
          wheel.x + right.x * sideSign * 0.22,
          wheel.y + 0.22,
          wheel.z + right.z * sideSign * 0.22,
          right.x * sideSign * outSpeed + backX * backSpeed + (Math.random() - 0.5) * 0.6,
          upSpeed,
          right.z * sideSign * outSpeed + backZ * backSpeed + (Math.random() - 0.5) * 0.6,
          this.cWaterSplash,
          0.55 * speedFrac,
          2.4 * speedFrac,
          0.58 + Math.random() * 0.22,
          8.2,
          0.7
        );

        if (Math.random() < 0.75) {
          this.spawnChip(
            wheel.x + right.x * sideSign * 0.22,
            wheel.y + 0.16,
            wheel.z + right.z * sideSign * 0.22,
            right.x * sideSign * (outSpeed * 1.25) + backX * (backSpeed * 0.8) + (Math.random() - 0.5) * 1.4,
            upSpeed * 1.3 + Math.random() * 1.2,
            right.z * sideSign * (outSpeed * 1.25) + backZ * (backSpeed * 0.8) + (Math.random() - 0.5) * 1.4,
            this.cWaterDroplet,
            0.75 + Math.random() * 0.65,
            0.46 + Math.random() * 0.22
          );
        }
      }
      return;
    }

    // High-visibility volumetric sun-lit dust wake (continuous rooster-tail > 32 km/h, doubled in drifts)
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

      this.spawnAccum += Math.min(dt, 0.05) * (24 + intensity * 48);
      let emittedThisFrame = 0;
      while (this.spawnAccum >= 1 && emittedThisFrame < 6) {
        this.spawnAccum -= 1;
        emittedThisFrame++;

        const startSize = (0.85 + intensity * 0.42) * (0.9 + Math.random() * 0.24);
        const endSize = (useSmoke ? 3.45 : 2.95 + intensity * 1.1) * (0.9 + Math.random() * 0.28);
        const peakAlpha = useSmoke ? 0.68 : THREE.MathUtils.clamp(0.58 + intensity * 0.22, 0.58, 0.84);
        const life = useSmoke ? 1.15 : 0.78 + Math.random() * 0.32;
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

  update(dt: number) {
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

    // 2. Update soft radial billboard puffs
    let anyPuff = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyPuff = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.puffAlphas[i] = 0;
        this.puffSizes[i] = 0;
        continue;
      }
      const t = p.age / p.life;
      if (p.gravity > 0) p.vel.y -= p.gravity * dt;
      else p.vel.y += 0.65 * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - 1.5 * dt);

      const i3 = i * 3;
      this.puffPositions[i3] = p.pos.x;
      this.puffPositions[i3 + 1] = p.pos.y;
      this.puffPositions[i3 + 2] = p.pos.z;

      this.puffColors[i3] = p.color.r;
      this.puffColors[i3 + 1] = p.color.g;
      this.puffColors[i3 + 2] = p.color.b;

      // Expand smoothly (startSize -> endSize) and curl upward cleanly
      this.puffSizes[i] = THREE.MathUtils.lerp(p.startSize, p.endSize, Math.sqrt(t));
      const fadeIn = THREE.MathUtils.clamp(t / 0.1, 0, 1);
      const fadeOut = Math.max(0, 1 - Math.pow(t, 1.55));
      this.puffAlphas[i] = p.peakAlpha * fadeIn * fadeOut;
    }
    if (anyPuff) {
      this.puffGeo.attributes.position.needsUpdate = true;
      this.puffGeo.attributes.aSize.needsUpdate = true;
      this.puffGeo.attributes.aAlpha.needsUpdate = true;
      this.puffGeo.attributes.aColor.needsUpdate = true;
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
  }

  dispose() {
    this.skidGeo.dispose();
    this.skidMat.dispose();
    this.puffGeo.dispose();
    this.puffMat.dispose();
    this.chipGeo.dispose();
    this.chipMat.dispose();
  }
}
