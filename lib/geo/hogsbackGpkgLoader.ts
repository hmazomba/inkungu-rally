export type OsmRallySurface = 'asphalt' | 'soil' | 'gravel' | 'wet_mud';

export interface RoadNode {
  id: string;
  x: number;
  y: number;
  z: number;
  degree: number;
}

export interface RoadSegment {
  id: string;
  fromNode: string;
  toNode: string;
  name?: string;
  ref?: string;
  highway: string;
  surface: OsmRallySurface;
  width: number;
  points: Array<[number, number, number]>; // local meters, elevation-sampled
}

export interface RoadSignSpec {
  id: string;
  segmentId: string;
  position: [number, number, number];
  yaw: number;
  outwardNormal: [number, number, number];
  kind: 'route' | 'name' | 'surface_change' | 'junction';
  label: string;
  surface: OsmRallySurface;
}

export interface HogsbackFreeRoamNetwork {
  origin: { lat: number; lon: number; elevationOffset: number };
  nodes: RoadNode[];
  segments: RoadSegment[];
  signs: RoadSignSpec[];
}

export type LandcoverKind = 'forest' | 'wood' | 'scrub' | 'grassland' | 'bare_rock' | 'water';

export interface LandcoverPolygon {
  id: string;
  kind: LandcoverKind;
  name?: string;
  ring: Array<[number, number]>; // local [x, z] meters
}

export type HydrologyKind = 'river' | 'stream' | 'canal' | 'ditch';

export interface HydrologyLine {
  id: string;
  kind: HydrologyKind;
  name?: string;
  widthM: number;
  points: Array<[number, number, number]>; // local [x, y, z] meters
}

export interface HogsbackWorldBundle {
  origin: { lat: number; lon: number; elevationOffset: number };
  roads: HogsbackFreeRoamNetwork;
  landcover: LandcoverPolygon[];
  hydrology: HydrologyLine[];
}

export interface SurfacePhysicsProfile {
  surface: OsmRallySurface;
  label: string;
  lateralGrip: number;
  rollingDrag: number;
  visualRoughness: number;
  albedoHex: number;
  fxSurface: 'dry_clay' | 'water_drift' | 'pine_needles' | 'mossy_stone';
}

export const SURFACE_PHYSICS: Record<OsmRallySurface, SurfacePhysicsProfile> = {
  asphalt: {
    surface: 'asphalt',
    label: 'Asphalt',
    lateralGrip: 1.18,
    rollingDrag: 0.012,
    visualRoughness: 0.62,
    albedoHex: 0x3b3e42,
    fxSurface: 'dry_clay',
  },
  soil: {
    surface: 'soil',
    label: 'Soil',
    lateralGrip: 0.94,
    rollingDrag: 0.022,
    visualRoughness: 0.94,
    albedoHex: 0x8a5b3b,
    fxSurface: 'dry_clay',
  },
  gravel: {
    surface: 'gravel',
    label: 'Gravel',
    lateralGrip: 0.84,
    rollingDrag: 0.028,
    visualRoughness: 0.97,
    albedoHex: 0x7a7165,
    fxSurface: 'mossy_stone',
  },
  wet_mud: {
    surface: 'wet_mud',
    label: 'Wet Mud',
    lateralGrip: 0.66,
    rollingDrag: 0.058,
    visualRoughness: 0.42,
    albedoHex: 0x453528,
    fxSurface: 'water_drift',
  },
};

export const SURFACE_BLEND_DISTANCE_M = 8.0;

/**
 * Deterministic OSM `surface` / `highway` tag mapping to rally surfaces.
 */
export function mapOsmSurfaceTag(
  osmSurface: string | null | undefined,
  highway: string
): OsmRallySurface {
  const s = (osmSurface ?? '').trim().toLowerCase();
  if (s === 'asphalt' || s === 'paved' || s === 'concrete' || s === 'paving_stones') {
    return 'asphalt';
  }
  if (s === 'mud' || s === 'clay') {
    return 'wet_mud';
  }
  if (s === 'gravel' || s === 'fine_gravel' || s === 'compacted' || s === 'pebblestone') {
    return 'gravel';
  }
  if (s === 'unpaved' || s === 'ground' || s === 'dirt' || s === 'earth' || s === 'soil') {
    return 'soil';
  }
  if (highway === 'primary' || highway === 'secondary' || highway === 'tertiary') {
    return 'gravel';
  }
  return 'soil';
}

export function getDefaultRoadHalfWidth(surface: OsmRallySurface, highway: string): number {
  if (surface === 'asphalt') return 3.8;
  if (highway === 'primary' || highway === 'secondary') return 3.6;
  if (highway === 'track') return 3.2;
  return 3.4;
}

export interface FreeRoamSpawnPreset {
  id: string;
  segmentId: string;
  label: string;
  surface: OsmRallySurface;
  ref?: string;
}

export function getCuratedSpawnPresets(network: HogsbackFreeRoamNetwork): FreeRoamSpawnPreset[] {
  const presets: FreeRoamSpawnPreset[] = [];
  const usedLabels = new Set<string>();

  const scoreSegment = (seg: RoadSegment): number => {
    let score = 0;
    const isIsolatedFord = seg.id === 'tyhume-ford';
    if (seg.ref === 'R345' && seg.surface === 'asphalt') score += 60;
    if (seg.ref === 'R345' && seg.surface === 'gravel') score += 55;
    if (seg.points.length >= 10) score += 12;
    if (seg.surface === 'wet_mud') score += isIsolatedFord ? 24 : 50;
    if (seg.name?.includes('Wolfridge')) score += 35;
    if (seg.name?.includes('Plaatjieskraal')) score += 30;
    if (seg.name?.includes('Wattle')) score += 25;
    if (seg.name?.includes('Waterfall')) score += 22;
    if (seg.name?.includes('Winding')) score += 20;
    if (seg.name) score += 10;
    return score;
  };

  const sorted = [...network.segments].sort((a, b) => scoreSegment(b) - scoreSegment(a));
  for (const seg of sorted) {
    if (seg.points.length < 2) continue;
    const label = seg.ref && seg.name
      ? `${seg.ref} · ${seg.name}`
      : seg.name ?? seg.ref ?? `${seg.highway} (${SURFACE_PHYSICS[seg.surface].label})`;
    const uniqueKey = `${label}|${seg.surface}`;
    if (usedLabels.has(uniqueKey)) continue;
    usedLabels.add(uniqueKey);
    presets.push({
      id: `spawn_${seg.id}`,
      segmentId: seg.id,
      label: `${label} · ${SURFACE_PHYSICS[seg.surface].label}`,
      surface: seg.surface,
      ref: seg.ref,
    });
    if (presets.length >= 10) break;
  }
  return presets;
}

export function getSegmentSpawnPose(seg: RoadSegment): {
  x: number;
  y: number;
  z: number;
  yaw: number;
  tangentX: number;
  tangentZ: number;
} {
  const midIdx = Math.min(seg.points.length - 2, Math.floor((seg.points.length - 1) * 0.5));
  const a = seg.points[midIdx];
  const b = seg.points[midIdx + 1];
  const x = (a[0] + b[0]) * 0.5;
  const y = (a[1] + b[1]) * 0.5;
  const z = (a[2] + b[2]) * 0.5;
  const dx = b[0] - a[0];
  const dz = b[2] - a[2];
  const len = Math.hypot(dx, dz) || 1;
  const tx = dx / len;
  const tz = dz / len;
  return {
    x,
    y,
    z,
    yaw: Math.atan2(-tx, -tz),
    tangentX: tx,
    tangentZ: tz,
  };
}
