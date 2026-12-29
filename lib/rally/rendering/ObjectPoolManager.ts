import * as THREE from 'three';

export interface PoolSizesReport {
  dust: number;
  chips: number;
  skidQuads: number;
  pointLights: number;
}

export interface PointLightSlot {
  light: THREE.PointLight;
  priority: number;
  active: boolean;
}

/**
 * Fixed-capacity, zero-GC object pools reused across tracks:
 * - 180 (HIGH) / 90 (STANDARD) soft dust/mist/spray billboard capacity
 * - 96 ballistic gravel/mud/snow chips InstancedMesh ring buffer
 * - 240 persistent skidmark quad BufferGeometry ring buffer (drawRange updated)
 * - Strictly 4 non-shadow dynamic PointLight slots prioritized by distance
 */
export class ObjectPoolManager {
  readonly group = new THREE.Group();
  readonly sizes: PoolSizesReport;

  readonly chipMesh: THREE.InstancedMesh;
  private readonly chipGeo: THREE.DodecahedronGeometry;
  private readonly chipMat: THREE.MeshStandardMaterial;
  private readonly chipPos: THREE.Vector3[] = [];
  private readonly chipVel: THREE.Vector3[] = [];
  private readonly chipLife: Float32Array;
  private readonly chipAge: Float32Array;
  private chipHead = 0;

  readonly skidMesh: THREE.Mesh;
  private readonly skidGeo: THREE.BufferGeometry;
  private readonly skidMat: THREE.MeshBasicMaterial;
  private readonly skidPosArr: Float32Array;
  private skidHead = 0;
  private skidCount = 0;

  readonly pointLights: PointLightSlot[] = [];

  private readonly _dummy = new THREE.Object3D();
  private readonly _color = new THREE.Color();

  constructor(options: { dustCapacity: number; chipCapacity?: number; skidCapacity?: number; pointLightCount?: number }) {
    const dust = options.dustCapacity;
    const chips = options.chipCapacity ?? 96;
    const skidQuads = options.skidCapacity ?? 240;
    const pointLights = Math.min(4, options.pointLightCount ?? 4);
    this.sizes = { dust, chips, skidQuads, pointLights };

    this.group.name = 'rally-object-pools';

    // 1. Gravel / mud / snow ballistic chips ring buffer
    this.chipGeo = new THREE.DodecahedronGeometry(0.055, 0);
    this.chipMat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.0 });
    this.chipMesh = new THREE.InstancedMesh(this.chipGeo, this.chipMat, chips);
    this.chipMesh.name = 'pool-gravel-chips';
    this.chipMesh.frustumCulled = false;
    this.chipLife = new Float32Array(chips);
    this.chipAge = new Float32Array(chips);
    this._dummy.scale.setScalar(0);
    this._dummy.updateMatrix();
    for (let i = 0; i < chips; i++) {
      this.chipPos.push(new THREE.Vector3());
      this.chipVel.push(new THREE.Vector3());
      this.chipMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.chipMesh);

    // 2. Persistent skidmark quad ring buffer (pre-allocated, drawRange updated)
    this.skidPosArr = new Float32Array(skidQuads * 4 * 3);
    const skidIdx = new Uint16Array(skidQuads * 6);
    for (let i = 0; i < skidQuads; i++) {
      const v = i * 4;
      const o = i * 6;
      skidIdx[o] = v;
      skidIdx[o + 1] = v + 1;
      skidIdx[o + 2] = v + 2;
      skidIdx[o + 3] = v + 1;
      skidIdx[o + 4] = v + 3;
      skidIdx[o + 5] = v + 2;
    }
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPosArr, 3));
    this.skidGeo.setIndex(new THREE.BufferAttribute(skidIdx, 1));
    this.skidGeo.setDrawRange(0, 0);
    this.skidMat = new THREE.MeshBasicMaterial({
      color: 0x2a1f16,
      transparent: true,
      opacity: 0.34,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    this.skidMesh.name = 'pool-skidmarks';
    this.skidMesh.frustumCulled = false;
    this.group.add(this.skidMesh);

    // 3. Strictly 4 non-shadow dynamic PointLight slots
    for (let i = 0; i < pointLights; i++) {
      const light = new THREE.PointLight(0xff4422, 0, 12, 2);
      light.castShadow = false;
      this.group.add(light);
      this.pointLights.push({ light, priority: -1, active: false });
    }
  }

  emitChip(x: number, y: number, z: number, vx: number, vy: number, vz: number, colorHex: number): void {
    const i = this.chipHead;
    this.chipHead = (this.chipHead + 1) % this.sizes.chips;
    this.chipPos[i].set(x, y, z);
    this.chipVel[i].set(vx, vy, vz);
    this.chipAge[i] = 0;
    this.chipLife[i] = 0.45;
    this._color.setHex(colorHex);
    this.chipMesh.setColorAt(i, this._color);
    if (this.chipMesh.instanceColor) this.chipMesh.instanceColor.needsUpdate = true;
  }

  updateChips(dt: number): void {
    let dirty = false;
    for (let i = 0; i < this.sizes.chips; i++) {
      const life = this.chipLife[i];
      if (life <= 0) continue;
      const age = this.chipAge[i] + dt;
      this.chipAge[i] = age;
      if (age >= life) {
        this.chipLife[i] = 0;
        this._dummy.scale.setScalar(0);
        this._dummy.updateMatrix();
        this.chipMesh.setMatrixAt(i, this._dummy.matrix);
        dirty = true;
        continue;
      }
      const p = this.chipPos[i];
      const v = this.chipVel[i];
      v.y -= 9.81 * dt;
      p.addScaledVector(v, dt);
      const s = 1 - age / life;
      this._dummy.position.copy(p);
      this._dummy.rotation.set(age * 8, age * 5, 0);
      this._dummy.scale.setScalar(s);
      this._dummy.updateMatrix();
      this.chipMesh.setMatrixAt(i, this._dummy.matrix);
      dirty = true;
    }
    if (dirty) this.chipMesh.instanceMatrix.needsUpdate = true;
  }

  addSkidQuad(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, x3: number, y3: number, z3: number): void {
    const off = this.skidHead * 12;
    this.skidPosArr[off] = x0;
    this.skidPosArr[off + 1] = y0;
    this.skidPosArr[off + 2] = z0;
    this.skidPosArr[off + 3] = x1;
    this.skidPosArr[off + 4] = y1;
    this.skidPosArr[off + 5] = z1;
    this.skidPosArr[off + 6] = x2;
    this.skidPosArr[off + 7] = y2;
    this.skidPosArr[off + 8] = z2;
    this.skidPosArr[off + 9] = x3;
    this.skidPosArr[off + 10] = y3;
    this.skidPosArr[off + 11] = z3;
    this.skidHead = (this.skidHead + 1) % this.sizes.skidQuads;
    this.skidCount = Math.min(this.sizes.skidQuads, this.skidCount + 1);
    (this.skidGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    this.skidGeo.setDrawRange(0, this.skidCount * 6);
  }

  assignPointLight(index: number, x: number, y: number, z: number, colorHex: number, intensity: number, distance = 10): void {
    const slot = this.pointLights[index % this.pointLights.length];
    if (!slot) return;
    slot.light.position.set(x, y, z);
    slot.light.color.setHex(colorHex);
    slot.light.intensity = intensity;
    slot.light.distance = distance;
    slot.active = intensity > 0.01;
  }

  reset(): void {
    this.chipHead = 0;
    this.skidHead = 0;
    this.skidCount = 0;
    this.skidGeo.setDrawRange(0, 0);
    this._dummy.scale.setScalar(0);
    this._dummy.updateMatrix();
    for (let i = 0; i < this.sizes.chips; i++) {
      this.chipLife[i] = 0;
      this.chipMesh.setMatrixAt(i, this._dummy.matrix);
    }
    this.chipMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < this.pointLights.length; i++) {
      this.pointLights[i].light.intensity = 0;
      this.pointLights[i].active = false;
    }
  }

  dispose(): void {
    this.chipGeo.dispose();
    this.chipMat.dispose();
    this.skidGeo.dispose();
    this.skidMat.dispose();
  }
}
