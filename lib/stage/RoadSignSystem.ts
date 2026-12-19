import * as THREE from 'three';
import { OsmRallySurface, RoadSignSpec } from '../geo/hogsbackGpkgLoader';
import { DestructibleBarrierSystem } from '../rally/barriers';

const SIGN_MAX_VISIBLE_DIST_SQ = 260 * 260;

function createSignCanvasTexture(
  kind: RoadSignSpec['kind'],
  label: string,
  surface: OsmRallySurface
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = kind === 'name' ? 384 : 256;
  const h = kind === 'junction' ? 128 : 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  if (kind === 'route') {
    // South African regional route blade (deep green ground, white border, amber route code)
    ctx.fillStyle = '#0f4d36';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#f3eee4';
    ctx.lineWidth = 8;
    ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.fillStyle = '#f2be38';
    ctx.font = 'bold 64px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label.toUpperCase(), w / 2, h / 2 + 2);
  } else if (kind === 'name') {
    // Crisp road name blade
    ctx.fillStyle = '#143c2f';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#efe9df';
    ctx.lineWidth = 6;
    ctx.strokeRect(5, 5, w - 10, h - 10);
    ctx.fillStyle = '#faf6f0';
    ctx.font = label.length > 15 ? 'bold 34px sans-serif' : 'bold 42px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, w / 2, h / 2 + 2, w - 34);
  } else if (kind === 'surface_change') {
    // High-contrast warning signboard for asphalt/gravel/soil/wet_mud changes
    ctx.fillStyle = surface === 'wet_mud' ? '#2c4c63' : '#d99a1e';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#1c1714';
    ctx.lineWidth = 9;
    ctx.strokeRect(6, 6, w - 12, h - 12);
    ctx.fillStyle = surface === 'wet_mud' ? '#f5f7f8' : '#181412';
    ctx.font = 'bold 32px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label.toUpperCase(), w / 2, h / 2 + 2, w - 28);
  } else {
    // Junction chevron blade
    ctx.fillStyle = '#e0a82e';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#181412';
    ctx.beginPath();
    ctx.moveTo(40, 12);
    ctx.lineTo(106, 12);
    ctx.lineTo(156, h / 2);
    ctx.lineTo(106, h - 12);
    ctx.lineTo(40, h - 12);
    ctx.lineTo(90, h / 2);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(136, 12);
    ctx.lineTo(192, 12);
    ctx.lineTo(234, h / 2);
    ctx.lineTo(192, h - 12);
    ctx.lineTo(136, h - 12);
    ctx.lineTo(178, h / 2);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Modular, destructible, distance-culled road sign system derived from OSM graph tags.
 * Caches CanvasTextures by `(kind, label, surface)` to avoid allocations and duplicate VRAM.
 */
export class RoadSignSystem {
  readonly group = new THREE.Group();
  readonly barriers = new DestructibleBarrierSystem();
  readonly signGroups: THREE.Group[] = [];
  private readonly textureCache = new Map<string, THREE.CanvasTexture>();
  private readonly materialCache = new Map<string, THREE.MeshStandardMaterial>();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly sharedMaterials: THREE.Material[] = [];

  constructor(
    signs: readonly RoadSignSpec[],
    maxAnisotropy = 4,
    isClearOfRoads?: (x: number, z: number, minPadM: number) => boolean
  ) {
    this.group.name = 'HogsbackRoadSigns';

    const postGeo = new THREE.BoxGeometry(0.11, 2.3, 0.11);
    postGeo.translate(0, 0.85, 0); // Extends -0.3m below ground so posts never float
    const routeBoardGeo = new THREE.BoxGeometry(1.15, 0.56, 0.08);
    const nameBoardGeo = new THREE.BoxGeometry(1.55, 0.48, 0.08);
    const warnBoardGeo = new THREE.BoxGeometry(1.18, 0.58, 0.08);
    const jctBoardGeo = new THREE.BoxGeometry(1.15, 0.58, 0.08);
    this.geometries.push(postGeo, routeBoardGeo, nameBoardGeo, warnBoardGeo, jctBoardGeo);

    const postMat = new THREE.MeshStandardMaterial({
      color: 0x5c534a,
      roughness: 0.92,
      metalness: 0.15,
    });
    const backMat = new THREE.MeshStandardMaterial({
      color: 0x3b3530,
      roughness: 0.88,
      metalness: 0.25,
    });
    this.sharedMaterials.push(postMat, backMat);

    const getBoardMaterial = (spec: RoadSignSpec): THREE.MeshStandardMaterial => {
      const key = `${spec.kind}|${spec.label}|${spec.surface}`;
      const existing = this.materialCache.get(key);
      if (existing) return existing;
      const tex = createSignCanvasTexture(spec.kind, spec.label, spec.surface);
      if (tex) {
        tex.anisotropy = maxAnisotropy;
        this.textureCache.set(key, tex);
      }
      const mat = new THREE.MeshStandardMaterial({
        color: tex ? 0xffffff : 0xd6a128,
        map: tex ?? undefined,
        roughness: 0.55,
        metalness: 0.12,
      });
      this.materialCache.set(key, mat);
      return mat;
    };

    let barrierIdx = 0;
    let relocated = 0;
    let skipped = 0;
    const nudgeDistances = [0, 1.8, 3.2, 4.8];

    for (let i = 0; i < signs.length; i++) {
      const spec = signs[i];
      let px = spec.position[0];
      const py = spec.position[1];
      let pz = spec.position[2];

      if (isClearOfRoads) {
        let foundClear = false;
        const nLen = Math.hypot(spec.outwardNormal[0], spec.outwardNormal[2]) || 1;
        const nx = spec.outwardNormal[0] / nLen;
        const nz = spec.outwardNormal[2] / nLen;
        for (let k = 0; k < nudgeDistances.length; k++) {
          const d = nudgeDistances[k];
          const tx = spec.position[0] + nx * d;
          const tz = spec.position[2] + nz * d;
          if (isClearOfRoads(tx, tz, 1.05)) {
            px = tx;
            pz = tz;
            if (d > 0) relocated++;
            foundClear = true;
            break;
          }
        }
        if (!foundClear) {
          skipped++;
          continue;
        }
      }

      const signGroup = new THREE.Group();
      signGroup.name = spec.id;
      signGroup.position.set(px, py, pz);
      signGroup.rotation.y = spec.yaw;
      signGroup.userData.signSpec = spec;

      const post = new THREE.Mesh(postGeo, postMat);
      post.castShadow = false;
      signGroup.add(post);

      const boardGeo =
        spec.kind === 'name'
          ? nameBoardGeo
          : spec.kind === 'route'
            ? routeBoardGeo
            : spec.kind === 'surface_change'
              ? warnBoardGeo
              : jctBoardGeo;
      const faceMat = getBoardMaterial(spec);
      const board = new THREE.Mesh(boardGeo, [
        backMat,
        backMat,
        backMat,
        backMat,
        faceMat,
        faceMat,
      ]);
      board.position.y = spec.kind === 'name' ? 1.85 : 1.55;
      signGroup.add(board);

      this.group.add(signGroup);
      this.signGroups.push(signGroup);

      // Register in modular DestructibleBarrierSystem with tight OBB matching actual board/post
      const halfW = spec.kind === 'name' ? 0.77 : 0.58;
      this.barriers.register(
        barrierIdx++,
        signGroup.position,
        new THREE.Vector3(spec.outwardNormal[0], 0, spec.outwardNormal[2]),
        signGroup,
        halfW,
        {
          halfW,
          halfD: 0.08,
          cosR: Math.cos(spec.yaw),
          sinR: Math.sin(spec.yaw),
        }
      );
    }

    if (relocated > 0 || skipped > 0) {
      console.info('[RoadSigns] Cleared encroaching signs:', { relocated, skipped, placed: this.signGroups.length });
    }
  }

  getCachedTextureCount(): number {
    return this.textureCache.size;
  }

  updateCulling(cameraPos: THREE.Vector3) {
    const cx = cameraPos.x;
    const cz = cameraPos.z;
    for (let i = 0; i < this.signGroups.length; i++) {
      const g = this.signGroups[i];
      const dx = g.position.x - cx;
      const dz = g.position.z - cz;
      // Do not re-show permanently hidden debris expired by barrier physics
      if (dx * dx + dz * dz > SIGN_MAX_VISIBLE_DIST_SQ) {
        g.visible = false;
      } else {
        const entry = this.barriers.getAll()[i];
        g.visible = !entry.broken || entry.life > 0;
      }
    }
  }

  dispose() {
    for (const geo of this.geometries) geo.dispose();
    for (const mat of this.sharedMaterials) mat.dispose();
    this.materialCache.forEach((m) => m.dispose());
    this.textureCache.forEach((t) => t.dispose());
    this.materialCache.clear();
    this.textureCache.clear();
    this.geometries.length = 0;
    this.sharedMaterials.length = 0;
    this.signGroups.length = 0;
    this.group.clear();
  }
}
