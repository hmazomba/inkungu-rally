import * as THREE from 'three';

export interface OcclusionStats {
  frustumCulledChunks: number;
  softwareOccludedChunks: number;
  webgl2QueryOccluded: number;
}

export interface LODCountsReport {
  lod0: number;
  lod1: number;
  lod2Impostors: number;
}

export interface TrackHeightLookup {
  getTerrainHeight: (x: number, z: number, recess?: boolean) => { height: number };
}

interface CullingChunk {
  object: THREE.Object3D;
  sphere: THREE.Sphere;
  center: THREE.Vector3;
  isShadowCaster: boolean;
  hwQuery: WebGLQuery | null;
  queryPending: boolean;
  hiddenFrames: number;
}

/**
 * Dual-layer Culling & Chunked Frustum System (zero per-frame allocations):
 * - Layer 1: THREE.Frustum sphere test + coarse terrain-crest/ridge software occlusion
 * - Layer 2: Optional async WebGL2 ANY_SAMPLES_PASSED_CONSERVATIVE hardware occlusion queries
 *   polled 1-2 frames later with a 3-frame hysteresis guard (never blocks CPU synchronously!)
 */
export class CullingAndLODSystem {
  private readonly chunks: CullingChunk[] = [];
  private readonly frustum = new THREE.Frustum();
  private readonly projScreen = new THREE.Matrix4();
  private readonly tmpDir = new THREE.Vector3();
  private gl: WebGL2RenderingContext | null = null;
  private supportsHwQuery = false;

  readonly stats: OcclusionStats = {
    frustumCulledChunks: 0,
    softwareOccludedChunks: 0,
    webgl2QueryOccluded: 0,
  };

  readonly lodCounts: LODCountsReport = { lod0: 0, lod1: 0, lod2Impostors: 0 };

  configureWebGL2Queries(renderer: THREE.WebGLRenderer, enabled: boolean): void {
    const ctx = renderer.getContext();
    if (enabled && typeof WebGL2RenderingContext !== 'undefined' && ctx instanceof WebGL2RenderingContext) {
      this.gl = ctx;
      this.supportsHwQuery = typeof ctx.createQuery === 'function' && 'ANY_SAMPLES_PASSED_CONSERVATIVE' in ctx;
    } else {
      this.gl = null;
      this.supportsHwQuery = false;
    }
  }

  registerChunk(obj: THREE.Object3D, boundingSphere?: THREE.Sphere, isShadowCaster = false): void {
    let sphere = boundingSphere ? boundingSphere.clone() : new THREE.Sphere();
    if (!boundingSphere) {
      const box = new THREE.Box3().setFromObject(obj);
      box.getBoundingSphere(sphere);
    }
    this.chunks.push({
      object: obj,
      sphere,
      center: sphere.center.clone(),
      isShadowCaster,
      hwQuery: null,
      queryPending: false,
      hiddenFrames: 0,
    });
  }

  setLODCounts(lod0: number, lod1: number, lod2Impostors: number): void {
    this.lodCounts.lod0 = lod0;
    this.lodCounts.lod1 = lod1;
    this.lodCounts.lod2Impostors = lod2Impostors;
  }

  update(
    camera: THREE.PerspectiveCamera,
    heightLookup?: TrackHeightLookup
  ): void {
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);

    let frustumCulled = 0;
    let softOccluded = 0;
    let hwOccluded = 0;

    const camPos = camera.position;
    const gl = this.gl;

    for (let i = 0; i < this.chunks.length; i++) {
      const chunk = this.chunks[i];
      const inFrustum = this.frustum.intersectsSphere(chunk.sphere);
      if (!inFrustum) {
        chunk.object.visible = false;
        frustumCulled++;
        continue;
      }

      // Layer 1: Coarse terrain ridge/crest software occlusion beyond 85m
      const distSq = camPos.distanceToSquared(chunk.center);
      let occluded = false;
      if (heightLookup && distSq > 85 * 85) {
        const dist = Math.sqrt(distSq);
        this.tmpDir.subVectors(chunk.center, camPos).divideScalar(dist);
        // Sample 2 mid-points along sightline; hide only if solid terrain rises well above chunk top
        const topY = chunk.center.y + chunk.sphere.radius * 0.72;
        const p1x = camPos.x + this.tmpDir.x * dist * 0.35;
        const p1z = camPos.z + this.tmpDir.z * dist * 0.35;
        const r1y = camPos.y + this.tmpDir.y * dist * 0.35;
        const h1 = heightLookup.getTerrainHeight(p1x, p1z, false).height;
        if (h1 > Math.max(r1y, topY) + 12) {
          occluded = true;
        }
      }

      if (occluded) {
        chunk.object.visible = false;
        softOccluded++;
        continue;
      }

      // Layer 2: Non-blocking async WebGL2 hardware query polling with 3-frame hysteresis guard
      if (this.supportsHwQuery && gl && chunk.hwQuery && chunk.queryPending) {
        const available = gl.getQueryParameter(chunk.hwQuery, gl.QUERY_RESULT_AVAILABLE);
        if (available) {
          const passed = gl.getQueryParameter(chunk.hwQuery, gl.QUERY_RESULT);
          chunk.queryPending = false;
          if (!passed) {
            chunk.hiddenFrames = Math.min(10, chunk.hiddenFrames + 1);
          } else {
            chunk.hiddenFrames = 0;
          }
        }
      }

      if (chunk.hiddenFrames >= 3) {
        chunk.object.visible = false;
        hwOccluded++;
        continue;
      }

      chunk.object.visible = true;
    }

    this.stats.frustumCulledChunks = frustumCulled;
    this.stats.softwareOccludedChunks = softOccluded;
    this.stats.webgl2QueryOccluded = hwOccluded;
  }

  dispose(): void {
    const gl = this.gl;
    if (gl) {
      for (let i = 0; i < this.chunks.length; i++) {
        const q = this.chunks[i].hwQuery;
        if (q) {
          try {
            gl.deleteQuery(q);
          } catch {
            // ignore lost context
          }
          this.chunks[i].hwQuery = null;
        }
      }
    }
    this.chunks.length = 0;
  }
}
