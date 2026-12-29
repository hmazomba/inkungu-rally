import type * as THREE from 'three';

export interface DisposableItem {
  dispose: () => void;
}

/**
 * Tracks all GPU allocations (geometries, materials, textures, render targets,
 * WebGL2 occlusion queries, and custom disposables) for leak-free disposal on
 * track switch, graphics quality switch, or unmount.
 */
export class ResourceTracker {
  private readonly disposables = new Set<DisposableItem>();
  private readonly glQueries: { gl: WebGL2RenderingContext; query: WebGLQuery }[] = [];
  private disposed = false;

  track<T extends DisposableItem>(resource: T): T {
    if (resource && typeof resource.dispose === 'function') {
      this.disposables.add(resource);
    }
    return resource;
  }

  trackMany(items: readonly DisposableItem[]): void {
    for (let i = 0; i < items.length; i++) {
      this.track(items[i]);
    }
  }

  trackQuery(gl: WebGL2RenderingContext, query: WebGLQuery): WebGLQuery {
    this.glQueries.push({ gl, query });
    return query;
  }

  trackObjectTree(root: THREE.Object3D): void {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && typeof mesh.geometry.dispose === 'function') {
        this.disposables.add(mesh.geometry);
      }
      const mat = mesh.material;
      if (Array.isArray(mat)) {
        for (let i = 0; i < mat.length; i++) {
          if (mat[i] && typeof mat[i].dispose === 'function') {
            this.disposables.add(mat[i]);
          }
        }
      } else if (mat && typeof mat.dispose === 'function') {
        this.disposables.add(mat);
      }
    });
  }

  get trackedCount(): number {
    return this.disposables.size + this.glQueries.length;
  }

  disposeAll(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (let i = 0; i < this.glQueries.length; i++) {
      const { gl, query } = this.glQueries[i];
      try {
        gl.deleteQuery(query);
      } catch {
        // Context may already be lost
      }
    }
    this.glQueries.length = 0;

    for (const item of this.disposables) {
      try {
        item.dispose();
      } catch {
        // Guard against double-dispose from shared textures
      }
    }
    this.disposables.clear();
  }
}
