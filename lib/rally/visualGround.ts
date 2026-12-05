/** Height queries against the same triangles used by the road, terrain and courtyard. */
import * as THREE from 'three';

interface GroundTriangle {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  cx: number; cy: number; cz: number;
  inverse: number;
}

const CELL_SIZE = 8;

export class VisualGround {
  private cells = new Map<string, GroundTriangle[]>();

  constructor(meshes: readonly THREE.Mesh[]) {
    for (const mesh of meshes) {
      mesh.updateWorldMatrix(true, false);
      const geometry = mesh.geometry;
      const position = geometry.getAttribute('position');
      const indices = geometry.getIndex();
      const count = indices?.count ?? position.count;
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      for (let i = 0; i < count; i += 3) {
        a.fromBufferAttribute(position, indices ? indices.getX(i) : i).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(position, indices ? indices.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(position, indices ? indices.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
        const determinant = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        if (Math.abs(determinant) < 1e-9) continue;
        const triangle: GroundTriangle = { ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z,
          cx: c.x, cy: c.y, cz: c.z, inverse: 1 / determinant };
        const minX = Math.floor(Math.min(a.x, b.x, c.x) / CELL_SIZE);
        const maxX = Math.floor(Math.max(a.x, b.x, c.x) / CELL_SIZE);
        const minZ = Math.floor(Math.min(a.z, b.z, c.z) / CELL_SIZE);
        const maxZ = Math.floor(Math.max(a.z, b.z, c.z) / CELL_SIZE);
        for (let x = minX; x <= maxX; x++) for (let z = minZ; z <= maxZ; z++) {
          const key = `${x},${z}`;
          let cell = this.cells.get(key);
          if (!cell) { cell = []; this.cells.set(key, cell); }
          cell.push(triangle);
        }
      }
    }
  }

  /** Highest visible surface below maxY, or undefined outside the indexed meshes. */
  heightAt(x: number, z: number, maxY: number): number | undefined {
    const cell = this.cells.get(`${Math.floor(x / CELL_SIZE)},${Math.floor(z / CELL_SIZE)}`);
    if (!cell) return undefined;
    let height = -Infinity;
    for (const t of cell) {
      const u = ((t.bz - t.cz) * (x - t.cx) + (t.cx - t.bx) * (z - t.cz)) * t.inverse;
      const v = ((t.cz - t.az) * (x - t.cx) + (t.ax - t.cx) * (z - t.cz)) * t.inverse;
      const w = 1 - u - v;
      if (u < -1e-6 || v < -1e-6 || w < -1e-6) continue;
      const y = u * t.ay + v * t.by + w * t.cy;
      if (y <= maxY && y > height) height = y;
    }
    return Number.isFinite(height) ? height : undefined;
  }
}
