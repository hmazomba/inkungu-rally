import type { BiomeProfile } from './BiomeProfiles.ts';
import type { EnvironmentAssetRole } from './EnvironmentAssetLibrary.ts';

export type WorldSourceKind = 'preset' | 'free_roam' | 'stage_slice' | 'race_builder';
export type WorldMapDataset = 'katberg' | 'hogsback_gpkg' | 'alice_osm' | 'desert' | 'custom';
export type OsmRallySurface = 'asphalt' | 'soil' | 'gravel' | 'wet_mud' | 'bridge_deck';
export type LandcoverKind =
  | 'forest_pine'
  | 'wood_indigenous'
  | 'scrub'
  | 'grassland'
  | 'wetland'
  | 'rock_scree'
  | 'clear_zone';

export interface RoadSample {
  x: number;
  y: number;
  z: number;
  distanceM: number;
  headingRad: number;
}

export interface RoadCorridor {
  id: string;
  samples: RoadSample[];
  halfWidthM: number;
  surface: OsmRallySurface;
  isBridge: boolean;
  isFord: boolean;
}

export interface WorldPolygon {
  id: string;
  kind: LandcoverKind;
  rings: Array<Array<{ x: number; z: number }>>;
}

export interface WaterPolygon {
  id: string;
  rings: Array<Array<{ x: number; z: number }>>;
  kind: 'pond' | 'river_basin' | 'stream';
}

export interface WorldLinearFeature {
  id: string;
  kind: 'river' | 'stream' | 'cliff' | 'tree_row' | 'fence' | 'guard_rail' | 'stone_wall' | 'hedge';
  points: Array<{ x: number; y: number; z: number }>;
}

export interface WorldPointFeature {
  id: string;
  kind: 'tree' | 'peak' | 'saddle' | 'locality' | 'ford_marker' | 'gate';
  x: number;
  y: number;
  z: number;
  name?: string;
  headingRad?: number;
}

export interface GateTransform {
  x: number;
  y: number;
  z: number;
  headingRad: number;
}

export interface SeveredSpur {
  id: string;
  points: Array<{ x: number; y: number; z: number }>;
}

export interface EnvironmentAssetPlacement {
  role: EnvironmentAssetRole;
  x: number;
  y: number;
  z: number;
  headingRad: number;
  tiltX?: number;
  tiltZ?: number;
  scale: number;
  scaleX?: number;
  scaleY?: number;
  scaleZ?: number;
  variant?: number;
  tintHex?: number;
  castsShadow?: boolean;
}

/** Canonical input shared by preset, network, sliced, and custom route assembly. */
export interface WorldBuildContext {
  sourceId: string;
  sourceKind: WorldSourceKind;
  mapDataset: WorldMapDataset;
  biomeProfile: BiomeProfile;
  roadCorridors: RoadCorridor[];
  landcover: WorldPolygon[];
  waterPolygons: WaterPolygon[];
  lines: WorldLinearFeature[];
  points: WorldPointFeature[];
  startGate?: GateTransform;
  finishGate?: GateTransform;
  severedSpurs?: SeveredSpur[];
  assetPlacements?: EnvironmentAssetPlacement[];
}
