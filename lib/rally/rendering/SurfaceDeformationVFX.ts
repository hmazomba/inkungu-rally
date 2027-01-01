import * as THREE from 'three';

export type SurfaceDeformationKind = 'gravel' | 'soil' | 'dirt' | 'off_road' | 'wet_mud';

export interface SurfaceDeformationOptions {
  maxRutDecals?: number;   // default: 160 (pooled ring buffer)
  maxGravelChips?: number; // default: 90 (InstancedMesh)
  maxGrassBlades?: number; // default: 60 (InstancedMesh)
}

export interface SurfaceDeformationEmitParams {
  rearL: THREE.Vector3;
  rearR: THREE.Vector3;
  frontL: THREE.Vector3;
  frontR: THREE.Vector3;
  forwardX: number;
  forwardZ: number;
  rightX: number;
  rightZ: number;
  speedMs: number;
  rearSlide01: number;
  braking: boolean;
  grounded: boolean;
  surfaceKind: SurfaceDeformationKind;
  terrainNormal: THREE.Vector3;
  dt: number;
}

const RUT_LIFE_SEC = 16.0;
const RUT_STAMP_DIST_M = 0.55;
const LOW_SPEED_TRIGGER_KMH = 8.0;
const CAM_SAFE_FADE_M = 9.0;

const GRAVEL_CHIP_COLORS = [0x8f7455, 0x63503b, 0xb09d82] as const;
const MUD_CLOD_COLORS = [0x3b2a1c, 0x2d2015, 0x4b3523] as const;
const SOIL_CRUMB_COLORS = [0x4a3726, 0x3a2a1d, 0x5c4632] as const;
const GRASS_BLADE_COLORS = [0x6f9430, 0x4b6e24, 0x82a83b] as const;

const RUT_VERTEX_SHADER = /* glsl */ `
attribute float aRutAlpha;
varying vec2 vUv;
varying float vAlpha;

void main() {
  vUv = uv;
  vAlpha = aRutAlpha;
  vec4 mvPos = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const RUT_FRAGMENT_SHADER = /* glsl */ `
varying vec2 vUv;
varying float vAlpha;

void main() {
  if (vAlpha <= 0.01) discard;
  // Twin soft tread grooves with feathered longitudinal ends
  float edgeX = 1.0 - smoothstep(0.28, 0.5, abs(vUv.x - 0.5));
  float edgeY = 1.0 - smoothstep(0.32, 0.5, abs(vUv.y - 0.5));
  float groove = 0.65 + 0.35 * sin((vUv.x - 0.5) * 18.8495);
  float alpha = vAlpha * edgeX * edgeY * groove;
  if (alpha <= 0.01) discard;
  gl_FragColor = vec4(vec3(0.085, 0.052, 0.028), alpha);
}
`;

const DUST_VERTEX_SHADER = /* glsl */ `
attribute float aAlpha;
attribute float aSize;
uniform vec3 uCamPos;
varying float vAlpha;

void main() {
  float camDist = distance(position, uCamPos);
  float camFade = smoothstep(2.0, ${CAM_SAFE_FADE_M.toFixed(1)}, camDist);
  vAlpha = aAlpha * camFade;
  vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = clamp(aSize * (260.0 / max(1.0, -mvPos.z)), 2.0, 42.0);
  gl_Position = projectionMatrix * mvPos;
}
`;

const DUST_FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uDustColor;
varying float vAlpha;

void main() {
  if (vAlpha <= 0.01) discard;
  vec2 c = gl_PointCoord - 0.5;
  float r = length(c) * 2.0;
  if (r > 1.0) discard;
  float soft = pow(max(0.0001, 1.0 - r), 1.75);
  gl_FragColor = vec4(uDustColor, vAlpha * soft);
}
`;

/**
 * Pooled, zero-allocation surface deformation & low-speed spray VFX:
 * 1. Fading wheel-rut decal ribbons on soft gravel/soil/wet_mud (polygonOffset, depthWrite: false).
 * 2. Angular gravel chips / mud clods / soil crumbs (InstancedMesh, 0.03m–0.06m).
 * 3. Torn green grass blades when driving off-road (InstancedMesh).
 * 4. Soft low-speed dust specks starting at 8 km/h (faded cleanly within 9.0m of camera).
 */
export class SurfaceDeformationVFX {
  readonly group = new THREE.Group();

  private readonly maxRuts: number;
  private readonly maxChips: number;
  private readonly maxBlades: number;
  private readonly maxDust = 48;

  // Pooled rut decal ring buffer
  private readonly rutMesh: THREE.InstancedMesh;
  private readonly rutGeo: THREE.PlaneGeometry;
  private readonly rutMat: THREE.ShaderMaterial;
  private readonly rutAge: Float32Array;
  private readonly rutBaseAlpha: Float32Array;
  private readonly rutAlphaArr: Float32Array;
  private readonly rutAlphaAttr: THREE.InstancedBufferAttribute;
  private rutCursor = 0;
  private readonly lastRutX = new Float64Array(4);
  private readonly lastRutZ = new Float64Array(4);
  private readonly rutInit = new Uint8Array(4);

  // Pooled angular gravel chip / mud clod particles
  private readonly chipMesh: THREE.InstancedMesh;
  private readonly chipGeo: THREE.DodecahedronGeometry;
  private readonly chipMat: THREE.MeshStandardMaterial;
  private readonly chipPx: Float32Array;
  private readonly chipPy: Float32Array;
  private readonly chipPz: Float32Array;
  private readonly chipVx: Float32Array;
  private readonly chipVy: Float32Array;
  private readonly chipVz: Float32Array;
  private readonly chipRx: Float32Array;
  private readonly chipRy: Float32Array;
  private readonly chipRz: Float32Array;
  private readonly chipScale: Float32Array;
  private readonly chipAge: Float32Array;
  private readonly chipLife: Float32Array;
  private readonly chipGroundY: Float32Array;
  private chipCursor = 0;

  // Pooled torn grass blades
  private readonly bladeMesh: THREE.InstancedMesh;
  private readonly bladeGeo: THREE.BufferGeometry;
  private readonly bladeMat: THREE.MeshBasicMaterial;
  private readonly bladePx: Float32Array;
  private readonly bladePy: Float32Array;
  private readonly bladePz: Float32Array;
  private readonly bladeVx: Float32Array;
  private readonly bladeVy: Float32Array;
  private readonly bladeVz: Float32Array;
  private readonly bladeRx: Float32Array;
  private readonly bladeRy: Float32Array;
  private readonly bladeRz: Float32Array;
  private readonly bladeScale: Float32Array;
  private readonly bladeAge: Float32Array;
  private readonly bladeLife: Float32Array;
  private readonly bladeGroundY: Float32Array;
  private bladeCursor = 0;

  // Soft low-speed dust specks (Points)
  private readonly dustGeo: THREE.BufferGeometry;
  private readonly dustMat: THREE.ShaderMaterial;
  private readonly dustPoints: THREE.Points;
  private readonly dustPosArr: Float32Array;
  private readonly dustAlphaArr: Float32Array;
  private readonly dustSizeArr: Float32Array;
  private readonly dustVx: Float32Array;
  private readonly dustVy: Float32Array;
  private readonly dustVz: Float32Array;
  private readonly dustAge: Float32Array;
  private readonly dustLife: Float32Array;
  private readonly dustPosAttr: THREE.BufferAttribute;
  private readonly dustAlphaAttr: THREE.BufferAttribute;
  private readonly dustSizeAttr: THREE.BufferAttribute;
  private dustCursor = 0;

  // Accumulators & deterministic RNG (zero allocations)
  private chipEmitAccum = 0;
  private bladeEmitAccum = 0;
  private dustEmitAccum = 0;
  private rngState = 0x9e3779b9;

  // Pre-allocated scratch math helpers
  private readonly _dummy = new THREE.Object3D();
  private readonly _quat = new THREE.Quaternion();
  private readonly _up = new THREE.Vector3(0, 1, 0);
  private readonly _fwd = new THREE.Vector3();
  private readonly _side = new THREE.Vector3();
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _color = new THREE.Color();
  private readonly _camPos = new THREE.Vector3();

  constructor(options: SurfaceDeformationOptions = {}) {
    this.group.name = 'surface-deformation-vfx';
    this.maxRuts = Math.max(16, options.maxRutDecals ?? 160);
    this.maxChips = Math.max(16, options.maxGravelChips ?? 90);
    this.maxBlades = Math.max(16, options.maxGrassBlades ?? 60);

    // 1. Pooled tire rut decal strips
    this.rutGeo = new THREE.PlaneGeometry(0.46, 0.78);
    this.rutGeo.rotateX(-Math.PI / 2);
    this.rutAlphaArr = new Float32Array(this.maxRuts);
    this.rutAlphaAttr = new THREE.InstancedBufferAttribute(this.rutAlphaArr, 1);
    this.rutAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.rutGeo.setAttribute('aRutAlpha', this.rutAlphaAttr);
    this.rutMat = new THREE.ShaderMaterial({
      name: 'SurfaceDeformationRut',
      vertexShader: RUT_VERTEX_SHADER,
      fragmentShader: RUT_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    this.rutMesh = new THREE.InstancedMesh(this.rutGeo, this.rutMat, this.maxRuts);
    this.rutMesh.name = 'tire-rut-decals';
    this.rutMesh.frustumCulled = false;
    this.rutMesh.renderOrder = 2;
    this.rutMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.rutAge = new Float32Array(this.maxRuts);
    this.rutBaseAlpha = new Float32Array(this.maxRuts);
    this.group.add(this.rutMesh);

    // 2. Angular gravel chip / mud clod pool (0.03m..0.06m)
    this.chipGeo = new THREE.DodecahedronGeometry(0.044, 0);
    this.chipMat = new THREE.MeshStandardMaterial({
      name: 'SurfaceDeformationChip',
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      flatShading: true,
    });
    this.chipMesh = new THREE.InstancedMesh(this.chipGeo, this.chipMat, this.maxChips);
    this.chipMesh.name = 'gravel-chip-specks';
    this.chipMesh.frustumCulled = false;
    this.chipMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.chipPx = new Float32Array(this.maxChips);
    this.chipPy = new Float32Array(this.maxChips);
    this.chipPz = new Float32Array(this.maxChips);
    this.chipVx = new Float32Array(this.maxChips);
    this.chipVy = new Float32Array(this.maxChips);
    this.chipVz = new Float32Array(this.maxChips);
    this.chipRx = new Float32Array(this.maxChips);
    this.chipRy = new Float32Array(this.maxChips);
    this.chipRz = new Float32Array(this.maxChips);
    this.chipScale = new Float32Array(this.maxChips);
    this.chipAge = new Float32Array(this.maxChips);
    this.chipLife = new Float32Array(this.maxChips);
    this.chipGroundY = new Float32Array(this.maxChips);
    this.group.add(this.chipMesh);

    // 3. Torn grass blades pool (slender tapered diamond blade)
    this.bladeGeo = new THREE.BufferGeometry();
    const bladeVerts = new Float32Array([
      -0.018, 0.0, 0.0,
       0.018, 0.0, 0.0,
       0.0,   0.14, 0.025,
      -0.018, 0.0, 0.0,
       0.0,   0.14, 0.025,
       0.0,  -0.04, -0.01,
    ]);
    this.bladeGeo.setAttribute('position', new THREE.BufferAttribute(bladeVerts, 3));
    this.bladeGeo.computeVertexNormals();
    this.bladeMat = new THREE.MeshBasicMaterial({
      name: 'SurfaceDeformationBlade',
      color: 0xffffff,
      side: THREE.DoubleSide,
    });
    this.bladeMesh = new THREE.InstancedMesh(this.bladeGeo, this.bladeMat, this.maxBlades);
    this.bladeMesh.name = 'torn-grass-blades';
    this.bladeMesh.frustumCulled = false;
    this.bladeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.bladePx = new Float32Array(this.maxBlades);
    this.bladePy = new Float32Array(this.maxBlades);
    this.bladePz = new Float32Array(this.maxBlades);
    this.bladeVx = new Float32Array(this.maxBlades);
    this.bladeVy = new Float32Array(this.maxBlades);
    this.bladeVz = new Float32Array(this.maxBlades);
    this.bladeRx = new Float32Array(this.maxBlades);
    this.bladeRy = new Float32Array(this.maxBlades);
    this.bladeRz = new Float32Array(this.maxBlades);
    this.bladeScale = new Float32Array(this.maxBlades);
    this.bladeAge = new Float32Array(this.maxBlades);
    this.bladeLife = new Float32Array(this.maxBlades);
    this.bladeGroundY = new Float32Array(this.maxBlades);
    this.group.add(this.bladeMesh);

    // 4. Low-speed dust specks (Points with camera-safe 9.0m fade)
    this.dustPosArr = new Float32Array(this.maxDust * 3);
    this.dustAlphaArr = new Float32Array(this.maxDust);
    this.dustSizeArr = new Float32Array(this.maxDust);
    this.dustVx = new Float32Array(this.maxDust);
    this.dustVy = new Float32Array(this.maxDust);
    this.dustVz = new Float32Array(this.maxDust);
    this.dustAge = new Float32Array(this.maxDust);
    this.dustLife = new Float32Array(this.maxDust);
    this.dustGeo = new THREE.BufferGeometry();
    this.dustPosAttr = new THREE.BufferAttribute(this.dustPosArr, 3);
    this.dustAlphaAttr = new THREE.BufferAttribute(this.dustAlphaArr, 1);
    this.dustSizeAttr = new THREE.BufferAttribute(this.dustSizeArr, 1);
    this.dustPosAttr.setUsage(THREE.DynamicDrawUsage);
    this.dustAlphaAttr.setUsage(THREE.DynamicDrawUsage);
    this.dustSizeAttr.setUsage(THREE.DynamicDrawUsage);
    this.dustGeo.setAttribute('position', this.dustPosAttr);
    this.dustGeo.setAttribute('aAlpha', this.dustAlphaAttr);
    this.dustGeo.setAttribute('aSize', this.dustSizeAttr);
    this.dustMat = new THREE.ShaderMaterial({
      name: 'SurfaceDeformationDust',
      uniforms: {
        uCamPos: { value: this._camPos },
        uDustColor: { value: new THREE.Color(0x9a8364) },
      },
      vertexShader: DUST_VERTEX_SHADER,
      fragmentShader: DUST_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
    });
    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.name = 'low-speed-dust-specks';
    this.dustPoints.frustumCulled = false;
    this.group.add(this.dustPoints);

    this.reset();
  }

  private rand(): number {
    let x = this.rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x >>> 0;
    return this.rngState / 4294967296;
  }

  reset(): void {
    this.rutCursor = 0;
    this.rutInit.fill(0);
    this.rutAge.fill(99);
    this.rutBaseAlpha.fill(0);
    this.rutAlphaArr.fill(0);
    this.chipCursor = 0;
    this.chipAge.fill(99);
    this.chipLife.fill(1);
    this.bladeCursor = 0;
    this.bladeAge.fill(99);
    this.bladeLife.fill(1);
    this.dustCursor = 0;
    this.dustAge.fill(99);
    this.dustLife.fill(1);
    this.dustAlphaArr.fill(0);
    this.chipEmitAccum = 0;
    this.bladeEmitAccum = 0;
    this.dustEmitAccum = 0;

    this._dummy.scale.set(0, 0, 0);
    this._dummy.position.set(0, -1000, 0);
    this._dummy.updateMatrix();
    for (let i = 0; i < this.maxRuts; i++) this.rutMesh.setMatrixAt(i, this._dummy.matrix);
    for (let i = 0; i < this.maxChips; i++) {
      this.chipMesh.setMatrixAt(i, this._dummy.matrix);
      this.chipMesh.setColorAt(i, this._color.setHex(GRAVEL_CHIP_COLORS[0]));
    }
    for (let i = 0; i < this.maxBlades; i++) {
      this.bladeMesh.setMatrixAt(i, this._dummy.matrix);
      this.bladeMesh.setColorAt(i, this._color.setHex(GRASS_BLADE_COLORS[0]));
    }
    this.rutMesh.instanceMatrix.needsUpdate = true;
    this.rutAlphaAttr.needsUpdate = true;
    this.chipMesh.instanceMatrix.needsUpdate = true;
    if (this.chipMesh.instanceColor) this.chipMesh.instanceColor.needsUpdate = true;
    this.bladeMesh.instanceMatrix.needsUpdate = true;
    if (this.bladeMesh.instanceColor) this.bladeMesh.instanceColor.needsUpdate = true;
    this.dustPosAttr.needsUpdate = true;
    this.dustAlphaAttr.needsUpdate = true;
    this.dustSizeAttr.needsUpdate = true;
  }

  private stampRut(
    wheelIndex: number,
    wp: THREE.Vector3,
    forwardX: number,
    forwardZ: number,
    normal: THREE.Vector3,
    baseAlpha: number
  ): void {
    if (!this.rutInit[wheelIndex]) {
      this.lastRutX[wheelIndex] = wp.x;
      this.lastRutZ[wheelIndex] = wp.z;
      this.rutInit[wheelIndex] = 1;
      return;
    }
    const dx = wp.x - this.lastRutX[wheelIndex];
    const dz = wp.z - this.lastRutZ[wheelIndex];
    if (dx * dx + dz * dz < RUT_STAMP_DIST_M * RUT_STAMP_DIST_M) return;

    this.lastRutX[wheelIndex] = wp.x;
    this.lastRutZ[wheelIndex] = wp.z;

    const idx = this.rutCursor;
    this.rutCursor = (this.rutCursor + 1) % this.maxRuts;
    this.rutAge[idx] = 0;
    this.rutBaseAlpha[idx] = baseAlpha;
    this.rutAlphaArr[idx] = baseAlpha;

    // Align decal basis to terrain normal + car forward direction
    this._up.copy(normal).normalize();
    this._fwd.set(forwardX, 0, forwardZ);
    const fLen = this._fwd.length();
    if (fLen < 1e-4) this._fwd.set(0, 0, -1);
    else this._fwd.divideScalar(fLen);
    this._side.crossVectors(this._up, this._fwd).normalize();
    this._fwd.crossVectors(this._side, this._up).normalize();
    this._mat4.makeBasis(this._side, this._up, this._fwd);
    this._quat.setFromRotationMatrix(this._mat4);

    this._dummy.position.set(wp.x, wp.y + 0.025, wp.z);
    this._dummy.quaternion.copy(this._quat);
    this._dummy.scale.set(1, 1, 1);
    this._dummy.updateMatrix();
    this.rutMesh.setMatrixAt(idx, this._dummy.matrix);
    this.rutMesh.instanceMatrix.needsUpdate = true;
    this.rutAlphaAttr.needsUpdate = true;
  }

  private spawnChip(
    wp: THREE.Vector3,
    forwardX: number,
    forwardZ: number,
    rightX: number,
    rightZ: number,
    speedMs: number,
    colorHex: number
  ): void {
    const idx = this.chipCursor;
    this.chipCursor = (this.chipCursor + 1) % this.maxChips;
    const kick = Math.min(8.5, 1.4 + speedMs * 0.28 + this.rand() * 2.1);
    const lat = (this.rand() - 0.5) * (1.2 + speedMs * 0.06);
    this.chipPx[idx] = wp.x + (this.rand() - 0.5) * 0.24;
    this.chipPy[idx] = wp.y + 0.06 + this.rand() * 0.06;
    this.chipPz[idx] = wp.z + (this.rand() - 0.5) * 0.24;
    this.chipVx[idx] = -forwardX * kick + rightX * lat;
    this.chipVy[idx] = 1.15 + this.rand() * 1.9 + Math.min(1.6, speedMs * 0.06);
    this.chipVz[idx] = -forwardZ * kick + rightZ * lat;
    this.chipRx[idx] = this.rand() * Math.PI * 2;
    this.chipRy[idx] = this.rand() * Math.PI * 2;
    this.chipRz[idx] = this.rand() * Math.PI * 2;
    this.chipScale[idx] = 0.68 + this.rand() * 0.68; // ~0.03m to 0.06m
    this.chipAge[idx] = 0;
    this.chipLife[idx] = 0.42 + this.rand() * 0.44;
    this.chipGroundY[idx] = wp.y;
    this._color.setHex(colorHex);
    this.chipMesh.setColorAt(idx, this._color);
    if (this.chipMesh.instanceColor) this.chipMesh.instanceColor.needsUpdate = true;
  }

  private spawnBlade(
    wp: THREE.Vector3,
    forwardX: number,
    forwardZ: number,
    rightX: number,
    rightZ: number,
    speedMs: number,
    colorHex: number
  ): void {
    const idx = this.bladeCursor;
    this.bladeCursor = (this.bladeCursor + 1) % this.maxBlades;
    const kick = Math.min(6.8, 1.2 + speedMs * 0.24 + this.rand() * 1.8);
    const lat = (this.rand() - 0.5) * (1.4 + speedMs * 0.08);
    this.bladePx[idx] = wp.x + (this.rand() - 0.5) * 0.28;
    this.bladePy[idx] = wp.y + 0.07 + this.rand() * 0.07;
    this.bladePz[idx] = wp.z + (this.rand() - 0.5) * 0.28;
    this.bladeVx[idx] = -forwardX * kick + rightX * lat;
    this.bladeVy[idx] = 1.45 + this.rand() * 2.1 + Math.min(1.4, speedMs * 0.05);
    this.bladeVz[idx] = -forwardZ * kick + rightZ * lat;
    this.bladeRx[idx] = this.rand() * Math.PI * 2;
    this.bladeRy[idx] = this.rand() * Math.PI * 2;
    this.bladeRz[idx] = this.rand() * Math.PI * 2;
    this.bladeScale[idx] = 0.72 + this.rand() * 0.75;
    this.bladeAge[idx] = 0;
    this.bladeLife[idx] = 0.5 + this.rand() * 0.55;
    this.bladeGroundY[idx] = wp.y;
    this._color.setHex(colorHex);
    this.bladeMesh.setColorAt(idx, this._color);
    if (this.bladeMesh.instanceColor) this.bladeMesh.instanceColor.needsUpdate = true;
  }

  private spawnDust(
    wp: THREE.Vector3,
    forwardX: number,
    forwardZ: number,
    rightX: number,
    rightZ: number,
    speedMs: number
  ): void {
    const idx = this.dustCursor;
    this.dustCursor = (this.dustCursor + 1) % this.maxDust;
    const kick = 0.6 + this.rand() * 1.1 + speedMs * 0.08;
    const lat = (this.rand() - 0.5) * 0.9;
    this.dustPosArr[idx * 3] = wp.x + (this.rand() - 0.5) * 0.35;
    this.dustPosArr[idx * 3 + 1] = wp.y + 0.14 + this.rand() * 0.16;
    this.dustPosArr[idx * 3 + 2] = wp.z + (this.rand() - 0.5) * 0.35;
    this.dustVx[idx] = -forwardX * kick + rightX * lat;
    this.dustVy[idx] = 0.45 + this.rand() * 0.85;
    this.dustVz[idx] = -forwardZ * kick + rightZ * lat;
    this.dustSizeArr[idx] = 0.45 + this.rand() * 0.55;
    this.dustAge[idx] = 0;
    this.dustLife[idx] = 0.55 + this.rand() * 0.55;
    this.dustAlphaArr[idx] = 0.32;
  }

  emit(p: SurfaceDeformationEmitParams): void {
    if (!p.grounded) return;
    const speedKmh = p.speedMs * 3.6;
    if (speedKmh <= LOW_SPEED_TRIGGER_KMH) return;

    const safeDt = Math.max(0, Math.min(p.dt, 0.05));
    const speedNorm = Math.min(1, (speedKmh - LOW_SPEED_TRIGGER_KMH) / 48);
    const intensity = Math.min(2.2, 0.45 + speedNorm + p.rearSlide01 * 0.85 + (p.braking ? 0.55 : 0));

    // 1. Stamp fading tire rut decals on soft surfaces (zero ruts when stationary)
    const isSoftRoad =
      p.surfaceKind === 'gravel' ||
      p.surfaceKind === 'soil' ||
      p.surfaceKind === 'dirt' ||
      p.surfaceKind === 'wet_mud';
    if (isSoftRoad) {
      const rutAlpha = p.surfaceKind === 'wet_mud' ? 0.58 : 0.38;
      this.stampRut(0, p.rearL, p.forwardX, p.forwardZ, p.terrainNormal, rutAlpha);
      this.stampRut(1, p.rearR, p.forwardX, p.forwardZ, p.terrainNormal, rutAlpha);
      this.stampRut(2, p.frontL, p.forwardX, p.forwardZ, p.terrainNormal, rutAlpha * 0.72);
      this.stampRut(3, p.frontR, p.forwardX, p.forwardZ, p.terrainNormal, rutAlpha * 0.72);
    }

    // 2. Emit angular gravel chips / mud clods / soil crumbs immediately above 8 km/h
    const chipPalette =
      p.surfaceKind === 'wet_mud'
        ? MUD_CLOD_COLORS
        : p.surfaceKind === 'off_road'
          ? SOIL_CRUMB_COLORS
          : GRAVEL_CHIP_COLORS;
    const chipRate = (p.surfaceKind === 'off_road' ? 16 : 32) * intensity;
    this.chipEmitAccum += chipRate * safeDt;
    while (this.chipEmitAccum >= 1) {
      this.chipEmitAccum -= 1;
      const wp = this.rand() < 0.5 ? p.rearL : p.rearR;
      const hex = chipPalette[Math.floor(this.rand() * chipPalette.length)];
      this.spawnChip(wp, p.forwardX, p.forwardZ, p.rightX, p.rightZ, p.speedMs, hex);
    }

    // 3. Emit torn green grass blades on off-road grass (instead of bright tan road dust)
    if (p.surfaceKind === 'off_road') {
      const bladeRate = 28 * intensity;
      this.bladeEmitAccum += bladeRate * safeDt;
      while (this.bladeEmitAccum >= 1) {
        this.bladeEmitAccum -= 1;
        const wp = this.rand() < 0.5 ? p.rearL : p.rearR;
        const hex = GRASS_BLADE_COLORS[Math.floor(this.rand() * GRASS_BLADE_COLORS.length)];
        this.spawnBlade(wp, p.forwardX, p.forwardZ, p.rightX, p.rightZ, p.speedMs, hex);
      }
    } else {
      // Soft low-speed road dust specks (muted warm ochre, camera-safe fade < 9.0m)
      const dustRate = (p.surfaceKind === 'wet_mud' ? 6 : 18) * intensity;
      this.dustEmitAccum += dustRate * safeDt;
      while (this.dustEmitAccum >= 1) {
        this.dustEmitAccum -= 1;
        const wp = this.rand() < 0.5 ? p.rearL : p.rearR;
        this.spawnDust(wp, p.forwardX, p.forwardZ, p.rightX, p.rightZ, p.speedMs);
      }
    }
  }

  update(dt: number, cameraPos: THREE.Vector3): void {
    const safeDt = Math.max(0, Math.min(dt, 0.05));
    this._camPos.copy(cameraPos);

    // 1. Fade rut decals smoothly with zero wraparound popping
    let rutDirty = false;
    for (let i = 0; i < this.maxRuts; i++) {
      if (this.rutAlphaArr[i] > 0.001) {
        this.rutAge[i] += safeDt;
        const t = Math.min(1, this.rutAge[i] / RUT_LIFE_SEC);
        const fade = (1 - t) * (1 - t);
        this.rutAlphaArr[i] = this.rutBaseAlpha[i] * fade;
        if (this.rutAlphaArr[i] <= 0.005) this.rutAlphaArr[i] = 0;
        rutDirty = true;
      }
    }
    if (rutDirty) this.rutAlphaAttr.needsUpdate = true;

    // 2. Step angular gravel chips with gravity + camera proximity fade
    for (let i = 0; i < this.maxChips; i++) {
      if (this.chipAge[i] >= this.chipLife[i]) {
        this._dummy.scale.set(0, 0, 0);
        this._dummy.position.set(0, -1000, 0);
        this._dummy.updateMatrix();
        this.chipMesh.setMatrixAt(i, this._dummy.matrix);
        continue;
      }
      this.chipAge[i] += safeDt;
      this.chipVy[i] -= 9.81 * safeDt;
      this.chipPx[i] += this.chipVx[i] * safeDt;
      this.chipPy[i] += this.chipVy[i] * safeDt;
      this.chipPz[i] += this.chipVz[i] * safeDt;
      this.chipRx[i] += 7.5 * safeDt;
      this.chipRy[i] += 5.2 * safeDt;
      this.chipRz[i] += 6.1 * safeDt;
      if (this.chipPy[i] < this.chipGroundY[i]) {
        this.chipPy[i] = this.chipGroundY[i];
        this.chipVy[i] *= -0.3;
        this.chipVx[i] *= 0.65;
        this.chipVz[i] *= 0.65;
      }
      const lifeFade = Math.max(0, 1 - this.chipAge[i] / this.chipLife[i]);
      const cdx = this.chipPx[i] - cameraPos.x;
      const cdy = this.chipPy[i] - cameraPos.y;
      const cdz = this.chipPz[i] - cameraPos.z;
      const camDist = Math.hypot(cdx, cdy, cdz);
      const camFade = camDist >= CAM_SAFE_FADE_M ? 1 : Math.max(0, (camDist - 2.0) / (CAM_SAFE_FADE_M - 2.0));
      const sc = this.chipScale[i] * lifeFade * camFade;
      this._dummy.position.set(this.chipPx[i], this.chipPy[i], this.chipPz[i]);
      this._dummy.rotation.set(this.chipRx[i], this.chipRy[i], this.chipRz[i]);
      this._dummy.scale.setScalar(sc);
      this._dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;

    // 3. Step tumbling torn grass blades with gravity + camera proximity fade
    for (let i = 0; i < this.maxBlades; i++) {
      if (this.bladeAge[i] >= this.bladeLife[i]) {
        this._dummy.scale.set(0, 0, 0);
        this._dummy.position.set(0, -1000, 0);
        this._dummy.updateMatrix();
        this.bladeMesh.setMatrixAt(i, this._dummy.matrix);
        continue;
      }
      this.bladeAge[i] += safeDt;
      this.bladeVy[i] -= 7.2 * safeDt;
      this.bladeVx[i] *= Math.max(0, 1 - 1.8 * safeDt);
      this.bladeVz[i] *= Math.max(0, 1 - 1.8 * safeDt);
      this.bladePx[i] += this.bladeVx[i] * safeDt;
      this.bladePy[i] += this.bladeVy[i] * safeDt;
      this.bladePz[i] += this.bladeVz[i] * safeDt;
      this.bladeRx[i] += 9.5 * safeDt;
      this.bladeRy[i] += 6.8 * safeDt;
      this.bladeRz[i] += 8.2 * safeDt;
      const lifeFade = Math.max(0, 1 - this.bladeAge[i] / this.bladeLife[i]);
      const cdx = this.bladePx[i] - cameraPos.x;
      const cdy = this.bladePy[i] - cameraPos.y;
      const cdz = this.bladePz[i] - cameraPos.z;
      const camDist = Math.hypot(cdx, cdy, cdz);
      const camFade = camDist >= CAM_SAFE_FADE_M ? 1 : Math.max(0, (camDist - 2.0) / (CAM_SAFE_FADE_M - 2.0));
      const sc = this.bladeScale[i] * lifeFade * camFade;
      this._dummy.position.set(this.bladePx[i], this.bladePy[i], this.bladePz[i]);
      this._dummy.rotation.set(this.bladeRx[i], this.bladeRy[i], this.bladeRz[i]);
      this._dummy.scale.setScalar(sc);
      this._dummy.updateMatrix();
      this.bladeMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.bladeMesh.instanceMatrix.needsUpdate = true;

    // 4. Step soft low-speed dust specks
    for (let i = 0; i < this.maxDust; i++) {
      if (this.dustAge[i] >= this.dustLife[i]) {
        this.dustAlphaArr[i] = 0;
        continue;
      }
      this.dustAge[i] += safeDt;
      this.dustPosArr[i * 3] += this.dustVx[i] * safeDt;
      this.dustPosArr[i * 3 + 1] += this.dustVy[i] * safeDt;
      this.dustPosArr[i * 3 + 2] += this.dustVz[i] * safeDt;
      this.dustVx[i] *= Math.max(0, 1 - 1.6 * safeDt);
      this.dustVz[i] *= Math.max(0, 1 - 1.6 * safeDt);
      const t = Math.min(1, this.dustAge[i] / this.dustLife[i]);
      this.dustAlphaArr[i] = 0.28 * (1 - t) * (1 - t);
      this.dustSizeArr[i] += 0.65 * safeDt;
    }
    this.dustPosAttr.needsUpdate = true;
    this.dustAlphaAttr.needsUpdate = true;
    this.dustSizeAttr.needsUpdate = true;
  }

  dispose(): void {
    this.rutGeo.dispose();
    this.rutMat.dispose();
    this.rutMesh.dispose();
    this.chipGeo.dispose();
    this.chipMat.dispose();
    this.chipMesh.dispose();
    this.bladeGeo.dispose();
    this.bladeMat.dispose();
    this.bladeMesh.dispose();
    this.dustGeo.dispose();
    this.dustMat.dispose();
    this.group.clear();
  }
}
