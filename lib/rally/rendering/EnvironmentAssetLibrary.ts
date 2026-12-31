import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { createQuantizationStats, quantizeStaticGeometry } from './MeshQuantizer.ts';
import type { GraphicsQualityMode } from './types.ts';

export type EnvironmentAssetRole = 'pine' | 'broadleaf' | 'shrub' | 'grass' | 'rock' | 'prop';

export type AssetCategory =
  | 'pine_summer'
  | 'broadleaf_summer'
  | 'tree_autumn'
  | 'tree_winter_snow'
  | 'tree_dead_bare'
  | 'grass_green'
  | 'shrub_green'
  | 'shrub_desert'
  | 'rock_neutral'
  | 'rock_desert_pillar'
  | 'kit_prop'
  | 'ignored_junk';

export interface EnvironmentAssetPart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material | THREE.Material[];
  isFoliageCutout?: boolean;
}

export interface EnvironmentAssetPrototype {
  id: string;
  sourceFile?: string;
  role: EnvironmentAssetRole;
  category: AssetCategory;
  parts: EnvironmentAssetPart[];
  heightM: number;
  hasFoliage: boolean;
}

export interface EnvironmentAssetProgress {
  loaded: number;
  total: number;
  url: string;
  fraction: number;
}

export interface EnvironmentAssetCounts {
  files: number;
  prototypes: Record<EnvironmentAssetRole, number>;
  missingFiles: readonly string[];
  downscaledTextures: number;
  maxTextureDimension: number;
  quality: GraphicsQualityMode;
}

const TREE_PACK_URL = '/environments/gravel_rally_tree_pack/scene.gltf';

const AVAILABLE_ASSETS = [
  { id: 'coniferous-forest', url: '/environments/coniferous_forest_assets_pack.glb', textureLimit: 'props' },
  { id: 'desert-shrubs', url: '/environments/desert_shrubs.glb', textureLimit: 'props' },
  { id: 'dirt-pbr', url: '/environments/dirt_with_8k_texture.glb', textureLimit: 'dirt' },
  { id: 'free-desert', url: '/environments/free_desert_environment (1).glb', textureLimit: 'props' },
  { id: 'stylized-grass', url: '/environments/free_pack_-_stylized_grass.glb', textureLimit: 'props' },
  { id: 'seasonal-trees', url: TREE_PACK_URL, textureLimit: 'props' },
  { id: 'low-forest-tree', url: '/environments/low_poly_forest_tree.glb', textureLimit: 'props' },
  { id: 'low-poly-tree-pack', url: '/environments/low_poly_tree_pack.glb', textureLimit: 'props' },
  { id: 'hero-pine', url: '/environments/pine_tree_fbx_4k.glb', textureLimit: 'hero' },
  { id: 'modular-props', url: '/environments/low-poly_dirt_park_modular_kit.glb', textureLimit: 'props' },
  { id: 'desert-rocks', url: '/environments/rocks_desert_lowpoly.glb', textureLimit: 'props' },
] as const;

export const MISSING_ENVIRONMENT_ASSETS: readonly string[] = [];

const TARGET_HEIGHT_M: Record<EnvironmentAssetRole, number> = {
  pine: 10,
  broadleaf: 9,
  shrub: 1.5,
  grass: 0.55,
  rock: 1.8,
  prop: 1.8,
};

type SourceId = (typeof AVAILABLE_ASSETS)[number]['id'];

interface LoadedSource {
  id: SourceId;
  url: string;
  gltf: GLTF;
}

interface AssetTrackerState {
  library: EnvironmentAssetLibrary | null;
  promise: Promise<EnvironmentAssetLibrary> | null;
  quality: GraphicsQualityMode | null;
  generation: number;
}

const tracker: AssetTrackerState = {
  library: null,
  promise: null,
  quality: null,
  generation: 0,
};

/** The boot-once owner for normalized prototypes and their shared GPU textures. */
export let globalAssetTracker: EnvironmentAssetLibrary | null = null;

function statusFromError(error: unknown): number | 'unknown' {
  if (!error || typeof error !== 'object') return 'unknown';
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' ? status : 'unknown';
}

function errorStack(error: unknown): string {
  return error instanceof Error ? (error.stack ?? error.message) : String(error);
}

function maxTextureDimension(quality: GraphicsQualityMode, kind: 'dirt' | 'hero' | 'props'): number {
  if (quality === 'STANDARD') return 512;
  return kind === 'dirt' || kind === 'hero' ? 1024 : 512;
}

function resizeTexture(texture: THREE.Texture, maxDimension: number): boolean {
  if (typeof document === 'undefined') return false;
  const image = texture.image as CanvasImageSource & { width?: number; height?: number; close?: () => void };
  const width = Number(image?.width ?? 0);
  const height = Number(image?.height ?? 0);
  if (!width || !height || Math.max(width, height) <= maxDimension) return false;

  const scale = maxDimension / Math.max(width, height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return false;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close?.();
  texture.image = canvas;
  texture.needsUpdate = true;
  return true;
}

function configureMaterial(
  material: THREE.Material,
  textureLimit: number,
  quality: GraphicsQualityMode,
  downscaled: Set<THREE.Texture>
): void {
  const standard = material as THREE.MeshStandardMaterial;
  const mapProperties = [
    'map', 'emissiveMap', 'normalMap', 'roughnessMap', 'aoMap', 'lightMap', 'metalnessMap',
  ] as const;
  for (const key of mapProperties) {
    const texture = standard[key];
    if (!texture) continue;
    if (key === 'map' || key === 'emissiveMap') texture.colorSpace = THREE.SRGBColorSpace;
    else texture.colorSpace = THREE.NoColorSpace;
    const limit = maxTextureDimension(quality, textureLimit === 1024 ? 'dirt' : 'props');
    if (resizeTexture(texture, limit)) downscaled.add(texture);
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = quality === 'HIGH_DETAIL' ? 8 : 2;
    texture.needsUpdate = true;
  }
  if (standard.roughnessMap) standard.roughness = 1;
  standard.metalness = 0;
  if (standard.normalScale) standard.normalScale.setScalar(Math.min(0.45, standard.normalScale.x));
  if ('aoMap' in standard && standard.aoMap) material.side = THREE.DoubleSide;
  if (standard.alphaMap || standard.transparent || standard.alphaTest > 0) {
    standard.alphaTest = 0.18;
    standard.transparent = false;
    standard.depthWrite = true;
    standard.side = THREE.DoubleSide;
  }
  material.needsUpdate = true;
}

function collectTextures(root: THREE.Object3D): Set<THREE.Texture> {
  const textures = new Set<THREE.Texture>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      const candidate = material as THREE.MeshStandardMaterial;
      for (const key of [
        'map', 'emissiveMap', 'normalMap', 'roughnessMap', 'aoMap', 'lightMap', 'metalnessMap', 'alphaMap',
      ] as const) {
        const texture = candidate[key];
        if (texture) textures.add(texture);
      }
    }
  });
  return textures;
}

function containsMesh(node: THREE.Object3D): boolean {
  let found = false;
  node.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) found = true;
  });
  return found;
}

function collectNamedRoots(
  root: THREE.Object3D,
  predicate: (name: string) => boolean
): THREE.Object3D[] {
  const matches: THREE.Object3D[] = [];
  const walk = (node: THREE.Object3D, matchedAncestor: boolean) => {
    const matchesHere = !matchedAncestor && Boolean(node.name) && predicate(node.name) && containsMesh(node);
    if (matchesHere) matches.push(node);
    for (const child of node.children) walk(child, matchedAncestor || matchesHere);
  };
  walk(root, false);
  return matches;
}

const JUNK_NAME_RE = /cloud|sky|dome|sun|moon|ground|plane|floor|terrain|backdrop|base|grid|platform|camera|light|house|building|shack|hut|cabin|barn|wall_room|bunker|shelter/i;
const WINTER_NAME_RE = /snow|winter|frost|ice|birch_white/i;
const DEAD_NAME_RE = /dead|bare|snag|stump|dry_trunk/i;

function isFoliageMaterial(material: THREE.Material): boolean {
  const std = material as THREE.MeshStandardMaterial;
  const name = material.name ?? '';
  return Boolean(std.alphaMap || std.alphaTest > 0 || std.transparent || /leaf|leaves|foliage|needle|canopy|frond|branch|pine/i.test(name));
}

function normalizePrototype(
  id: string,
  sourceFile: string,
  role: EnvironmentAssetRole,
  category: AssetCategory,
  source: THREE.Object3D,
  quality: GraphicsQualityMode,
  downscaled: Set<THREE.Texture>,
  stats: ReturnType<typeof createQuantizationStats>
): EnvironmentAssetPrototype | null {
  if (category === 'ignored_junk' || JUNK_NAME_RE.test(source.name)) return null;
  source.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3().setFromObject(source);
  const size = new THREE.Vector3();
  bounds.getSize(size);
  if (!Number.isFinite(size.y) || size.y < 1e-4) return null;
  const uniformScale = TARGET_HEIGHT_M[role] / size.y;
  const parts: EnvironmentAssetPart[] = [];
  let hasFoliage = false;
  let hasAnyMap = false;
  let hasUntexturedWhitePart = false;
  const worldToMeters = new THREE.Matrix4()
    .makeTranslation(-bounds.min.x, -bounds.min.y, -bounds.min.z)
    .premultiply(new THREE.Matrix4().makeScale(uniformScale, uniformScale, uniformScale));

  source.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    if (JUNK_NAME_RE.test(mesh.name)) return;
    const geometry = mesh.geometry.clone();
    geometry.applyMatrix4(mesh.matrixWorld);
    geometry.applyMatrix4(worldToMeters);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    let partCutout = false;
    const clonedMaterials = materials.map((item) => {
      const clone = item.clone();
      configureMaterial(clone, role === 'pine' ? 1024 : 512, quality, downscaled);
      const standard = clone as THREE.MeshStandardMaterial;
      if (standard.map) {
        hasAnyMap = true;
      } else {
        if (role === 'rock') {
          standard.color.setHex(0x52544d);
          standard.roughness = 0.94;
          standard.metalness = 0.0;
        } else if (role === 'pine' || role === 'broadleaf' || role === 'shrub') {
          if (standard.color && standard.color.r > 0.65 && standard.color.g > 0.65 && standard.color.b > 0.65) {
            hasUntexturedWhitePart = true;
          }
        }
      }
      if (standard.aoMap && !geometry.getAttribute('uv1') && geometry.getAttribute('uv')) {
        geometry.setAttribute('uv1', geometry.getAttribute('uv').clone());
      }
      if (isFoliageMaterial(clone)) {
        partCutout = true;
        hasFoliage = true;
      }
      return clone;
    });
    quantizeStaticGeometry(geometry, { stats });
    parts.push({
      geometry,
      material: Array.isArray(mesh.material) ? clonedMaterials : clonedMaterials[0],
      isFoliageCutout: partCutout,
    });
  });

  if ((role === 'pine' || role === 'broadleaf' || role === 'shrub') && (!hasAnyMap || hasUntexturedWhitePart)) {
    return null;
  }
  return parts.length ? { id, sourceFile, role, category, parts, heightM: TARGET_HEIGHT_M[role], hasFoliage } : null;
}

function loadGltf(
  loader: GLTFLoader,
  manager: THREE.LoadingManager,
  url: string
): Promise<GLTF> {
  return new Promise((resolve, reject) => {
    loader.load(
      encodeURI(url),
      resolve,
      undefined,
      (error) => {
        const status = statusFromError(error);
        console.error(
          `[EnvironmentAssetLibrary] Failed to load ${url}; HTTP status ${status}.`,
          errorStack(error)
        );
        reject(error);
      }
    );
  });
}

export class EnvironmentAssetLibrary {
  readonly prototypes: Record<EnvironmentAssetRole, EnvironmentAssetPrototype[]> = {
    pine: [],
    broadleaf: [],
    shrub: [],
    grass: [],
    rock: [],
    prop: [],
  };
  readonly dirtMaterial: THREE.MeshStandardMaterial | null;
  readonly counts: EnvironmentAssetCounts;
  readonly quality: GraphicsQualityMode;
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();
  private readonly ownedMaterials = new Set<THREE.Material>();
  private readonly ownedTextures = new Set<THREE.Texture>();
  private disposed = false;

  private constructor(
    sources: LoadedSource[],
    quality: GraphicsQualityMode,
    downscaledTextures: Set<THREE.Texture>,
    stats: ReturnType<typeof createQuantizationStats>
  ) {
    this.quality = quality;
    const seasonal = sources.find((source) => source.id === 'seasonal-trees');
    const conifers = sources.find((source) => source.id === 'coniferous-forest');
    const desertShrubs = sources.find((source) => source.id === 'desert-shrubs');
    const desertEnvironment = sources.find((source) => source.id === 'free-desert');
    const lowForestTree = sources.find((source) => source.id === 'low-forest-tree');
    const lowPolyTrees = sources.find((source) => source.id === 'low-poly-tree-pack');
    const heroPine = sources.find((source) => source.id === 'hero-pine');
    const grass = sources.find((source) => source.id === 'stylized-grass');
    const rocks = sources.find((source) => source.id === 'desert-rocks');
    const modular = sources.find((source) => source.id === 'modular-props');
    const dirt = sources.find((source) => source.id === 'dirt-pbr');

    const add = (
      role: EnvironmentAssetRole,
      category: AssetCategory,
      source: LoadedSource,
      node: THREE.Object3D
    ) => {
      if (category === 'ignored_junk' || category === 'tree_dead_bare' || category === 'tree_winter_snow') return;
      if (category === 'shrub_desert' || category === 'rock_desert_pillar' || category === 'tree_autumn') return;
      const prototype = normalizePrototype(
        `${source.id}:${node.name}`,
        source.url,
        role,
        category,
        node,
        quality,
        downscaledTextures,
        stats
      );
      if (!prototype) return;
      if ((role === 'pine' || role === 'broadleaf') && !prototype.hasFoliage) return;
      this.prototypes[role].push(prototype);
      for (const part of prototype.parts) {
        this.ownedGeometries.add(part.geometry);
        const materials = Array.isArray(part.material) ? part.material : [part.material];
        for (const material of materials) {
          this.ownedMaterials.add(material);
          for (const texture of collectMaterialTextures(material)) this.ownedTextures.add(texture);
        }
      }
    };

    if (conifers) {
      for (const node of collectNamedRoots(conifers.gltf.scene, (name) => /^(FirTree|PineTree|NobleFirTree)/i.test(name))) {
        add('pine', 'pine_summer', conifers, node);
      }
      for (const node of collectNamedRoots(conifers.gltf.scene, (name) => /ConiferousShrub|Sapling/i.test(name))) {
        add('shrub', 'shrub_green', conifers, node);
      }
      for (const node of collectNamedRoots(conifers.gltf.scene, (name) => /Boulder/i.test(name))) {
        add('rock', 'rock_neutral', conifers, node);
      }
    }
    if (desertShrubs) {
      for (const node of collectNamedRoots(desertShrubs.gltf.scene, (name) => /agave|yacca|ocotillo|creosote|cholla|shrub|bush/i.test(name))) {
        add('shrub', 'shrub_desert', desertShrubs, node);
      }
    }
    if (seasonal) {
      const summerRoots = collectNamedRoots(seasonal.gltf.scene, (name) => /^Summer_82$/i.test(name));
      const searchRoots = summerRoots.length ? summerRoots : [seasonal.gltf.scene];
      for (const seasonRoot of searchRoots) {
        for (const node of collectNamedRoots(seasonRoot, (name) => /(^|[^a-z])(pine|fir|cypress)([^a-z]|$)/i.test(name) && !WINTER_NAME_RE.test(name) && !DEAD_NAME_RE.test(name))) {
          add('pine', 'pine_summer', seasonal, node);
        }
        for (const node of collectNamedRoots(seasonRoot, (name) => /(^|[^a-z])(poplar|plane_tree|london_plane|beech|oak|locust|walnut|willow|hornbeam|fruit tree|hazel)([^a-z]|$)/i.test(name) && !WINTER_NAME_RE.test(name) && !DEAD_NAME_RE.test(name))) {
          add('broadleaf', 'broadleaf_summer', seasonal, node);
        }
        for (const node of collectNamedRoots(seasonRoot, (name) => /(^|[^a-z])(thicket|bush|juniper|broom|scrub|bramble|sapling)([^a-z]|$)/i.test(name) && !WINTER_NAME_RE.test(name) && !DEAD_NAME_RE.test(name))) {
          add('shrub', 'shrub_green', seasonal, node);
        }
      }
    }
    if (grass) {
      for (const node of collectNamedRoots(grass.gltf.scene, (name) => /^SM_Grass_\d+/i.test(name))) add('grass', 'grass_green', grass, node);
    }
    if (rocks) {
      for (const node of collectNamedRoots(rocks.gltf.scene, (name) => /^Rock\d+/i.test(name))) add('rock', 'rock_desert_pillar', rocks, node);
    }
    if (desertEnvironment) {
      for (const node of collectNamedRoots(desertEnvironment.gltf.scene, (name) =>
        /rock|stone|cube|cylinder|icosphere/i.test(name) && !JUNK_NAME_RE.test(name)
      )) add('rock', 'rock_desert_pillar', desertEnvironment, node);
    }
    if (modular) {
      for (const node of collectNamedRoots(modular.gltf.scene, (name) =>
        /Fence|Rail|Barrier|Log|Drum|Tire|Cone/i.test(name) &&
        !JUNK_NAME_RE.test(name)
      )) add('prop', 'kit_prop', modular, node);
    }

    let dirtMaterial: THREE.MeshStandardMaterial | null = null;
    if (dirt) {
      dirt.gltf.scene.traverse((object) => {
        if (dirtMaterial) return;
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        const candidate = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
        if (!candidate) return;
        dirtMaterial = candidate.clone() as THREE.MeshStandardMaterial;
        configureMaterial(dirtMaterial, 1024, quality, downscaledTextures);
        dirtMaterial.metalness = 0;
        dirtMaterial.roughness = 1;
      });
    }
    this.dirtMaterial = dirtMaterial;
    if (dirtMaterial) {
      this.ownedMaterials.add(dirtMaterial);
      for (const texture of collectMaterialTextures(dirtMaterial)) this.ownedTextures.add(texture);
    }

    for (const source of sources) {
      source.gltf.scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) material?.dispose();
      });
    }

    for (const texture of downscaledTextures) this.ownedTextures.add(texture);
    const prototypeCounts = Object.fromEntries(
      (Object.keys(this.prototypes) as EnvironmentAssetRole[]).map((role) => [role, this.prototypes[role].length])
    ) as Record<EnvironmentAssetRole, number>;
    const largestTexture = Math.max(
      0,
      ...Array.from(this.ownedTextures, (texture) => {
        const image = texture.image as { width?: number; height?: number } | undefined;
        return Math.max(image?.width ?? 0, image?.height ?? 0);
      })
    );
    this.counts = {
      files: sources.length,
      prototypes: prototypeCounts,
      missingFiles: MISSING_ENVIRONMENT_ASSETS,
      downscaledTextures: downscaledTextures.size,
      maxTextureDimension: largestTexture,
      quality,
    };

    const requiredRoles: EnvironmentAssetRole[] = ['pine', 'broadleaf', 'shrub', 'grass', 'rock'];
    const missingRoles = requiredRoles.filter((role) => this.prototypes[role].length === 0);
    if (missingRoles.length || !this.dirtMaterial) {
      throw new Error(`Environment assets are incomplete: missing ${[...missingRoles, ...(!this.dirtMaterial ? ['dirt PBR material'] : [])].join(', ')}`);
    }
  }

  getPrototype(role: EnvironmentAssetRole, variant = 0): EnvironmentAssetPrototype {
    if (this.disposed) throw new Error('EnvironmentAssetLibrary has been disposed.');
    const list = this.prototypes[role];
    if (!list.length) throw new Error(`No loaded environment prototype for role "${role}".`);
    return list[((variant % list.length) + list.length) % list.length];
  }

  getAssetCounts(): EnvironmentAssetCounts {
    return this.counts;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const geometry of this.ownedGeometries) geometry.dispose();
    for (const material of this.ownedMaterials) material.dispose();
    for (const texture of this.ownedTextures) texture.dispose();
    this.ownedGeometries.clear();
    this.ownedMaterials.clear();
    this.ownedTextures.clear();
    for (const role of Object.keys(this.prototypes) as EnvironmentAssetRole[]) this.prototypes[role].length = 0;
  }

  static async load(
    quality: GraphicsQualityMode,
    onProgress?: (progress: EnvironmentAssetProgress) => void
  ): Promise<EnvironmentAssetLibrary> {
    const downscaledTextures = new Set<THREE.Texture>();
    const stats = createQuantizationStats();
    const manager = new THREE.LoadingManager();
    const total = AVAILABLE_ASSETS.length;
    let completed = 0;
    manager.onError = (url) => {
      void fetch(url, { method: 'HEAD' })
        .then((response) => console.error(`[EnvironmentAssetLibrary] Failed dependency ${url}; HTTP status ${response.status}.`))
        .catch((error) => console.error(`[EnvironmentAssetLibrary] Failed dependency ${url}; HTTP status unknown.`, errorStack(error)));
    };
    const loader = new GLTFLoader(manager);
    const sources = await Promise.all(AVAILABLE_ASSETS.map(async (asset) => {
      const promise = loadGltf(loader, manager, asset.url);
      try {
        const gltf = await promise;
        completed++;
        onProgress?.({ loaded: completed, total, url: asset.url, fraction: completed / total });
        return { id: asset.id, url: asset.url, gltf } as LoadedSource;
      } catch (error) {
        console.error(`[EnvironmentAssetLibrary] Required available pack failed: ${asset.url}; stack: ${errorStack(error)}`);
        throw error;
      }
    }));
    return new EnvironmentAssetLibrary(sources, quality, downscaledTextures, stats);
  }
}

function collectMaterialTextures(material: THREE.Material): Set<THREE.Texture> {
  const result = new Set<THREE.Texture>();
  const candidate = material as THREE.MeshStandardMaterial;
  for (const key of [
    'map', 'emissiveMap', 'normalMap', 'roughnessMap', 'aoMap', 'lightMap', 'metalnessMap', 'alphaMap',
  ] as const) {
    if (candidate[key]) result.add(candidate[key]);
  }
  return result;
}

/** Returns one memoized library across all stage rebuilds. Quality changes replace it once. */
export function ensureEnvironmentLibraryLoaded(
  quality: GraphicsQualityMode,
  onProgress?: (progress: EnvironmentAssetProgress) => void
): Promise<EnvironmentAssetLibrary> {
  if (tracker.library && tracker.quality === quality) return Promise.resolve(tracker.library);
  if (tracker.promise && tracker.quality === quality) return tracker.promise;

  const generation = ++tracker.generation;
  tracker.library?.dispose();
  tracker.library = null;
  tracker.quality = quality;
  const pending = EnvironmentAssetLibrary.load(quality, onProgress).then((library) => {
    if (generation !== tracker.generation) {
      library.dispose();
      throw new Error('Environment library load was superseded by a graphics quality change.');
    }
    tracker.library = library;
    globalAssetTracker = library;
    tracker.promise = null;
    return library;
  }).catch((error) => {
    if (generation === tracker.generation) {
      tracker.promise = null;
      tracker.quality = null;
    }
    throw error;
  });
  tracker.promise = pending;
  return pending;
}

/** Full app teardown only. Stage switches reuse the same prototypes and textures. */
export function disposeEnvironmentLibrary(): void {
  tracker.generation++;
  tracker.library?.dispose();
  tracker.library = null;
  tracker.promise = null;
  tracker.quality = null;
  globalAssetTracker = null;
}
