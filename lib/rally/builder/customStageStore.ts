import type { RouteAnchorPin, RouteProfile } from './rallyPathRouter';

export type StageStylePreset = 'golden_clay' | 'dawn_mist' | 'heavy_inkungu' | 'dry_hardpack';
export type AssetDensity = 'minimal' | 'club' | 'wrc';

export interface CustomStageRecipe {
  id: string;
  name: string;
  createdAt: string;
  start: RouteAnchorPin;
  end: RouteAnchorPin;
  waypoints: RouteAnchorPin[];
  routeProfile: RouteProfile;
  smoothing: number;
  stylePreset: StageStylePreset;
  assetDensity: AssetDensity;
  distanceM: number;
  elevMinM: number;
  elevMaxM: number;
  cornerCount: number;
  seed: number;
}

export const CUSTOM_STAGES_STORAGE_KEY = 'inkungu_custom_stages_v1';

export const STYLE_PRESETS: Record<
  StageStylePreset,
  {
    label: string;
    fogDensityBase: number;
    fogDensityPeak: number;
    skyHorizonHex: number;
    skyZenithHex: number;
    fogHex: number;
    sunHex: number;
    sunIntensity: number;
    hemiSkyHex: number;
    hemiGroundHex: number;
    hemiIntensity: number;
    mistPeak: number;
    roadRoughnessMin: number;
  }
> = {
  golden_clay: {
    label: 'Golden Hour Clay',
    fogDensityBase: 0.00095,
    fogDensityPeak: 0.0022,
    skyHorizonHex: 0xefc99f,
    skyZenithHex: 0x6280a4,
    fogHex: 0xdcc0a0,
    sunHex: 0xffd2a0,
    sunIntensity: 2.35,
    hemiSkyHex: 0xdbe6f2,
    hemiGroundHex: 0x5d4c36,
    hemiIntensity: 0.92,
    mistPeak: 0.25,
    roadRoughnessMin: 0.56,
  },
  dawn_mist: {
    label: 'Dawn Forest Mist',
    fogDensityBase: 0.0018,
    fogDensityPeak: 0.0046,
    skyHorizonHex: 0xc8d4d8,
    skyZenithHex: 0x5b7285,
    fogHex: 0xbcc8cd,
    sunHex: 0xffe4c4,
    sunIntensity: 1.55,
    hemiSkyHex: 0xc5d5df,
    hemiGroundHex: 0x414d3a,
    hemiIntensity: 1.0,
    mistPeak: 0.65,
    roadRoughnessMin: 0.5,
  },
  heavy_inkungu: {
    label: 'Heavy Inkungu',
    fogDensityBase: 0.0028,
    fogDensityPeak: 0.0068,
    skyHorizonHex: 0xbec5c7,
    skyZenithHex: 0x6b777d,
    fogHex: 0xb2bac0,
    sunHex: 0xdce4ea,
    sunIntensity: 1.05,
    hemiSkyHex: 0xc4ccd0,
    hemiGroundHex: 0x3b4436,
    hemiIntensity: 1.1,
    mistPeak: 0.92,
    roadRoughnessMin: 0.5,
  },
  dry_hardpack: {
    label: 'Dry Hardpack',
    fogDensityBase: 0.00075,
    fogDensityPeak: 0.0015,
    skyHorizonHex: 0xdde5ec,
    skyZenithHex: 0x4a7bb0,
    fogHex: 0xd2dce2,
    sunHex: 0xfff3dc,
    sunIntensity: 2.55,
    hemiSkyHex: 0xe6eff8,
    hemiGroundHex: 0x635742,
    hemiIntensity: 0.96,
    mistPeak: 0.12,
    roadRoughnessMin: 0.62,
  },
};

export function hashRecipe(recipe: Pick<CustomStageRecipe, 'start' | 'end' | 'waypoints' | 'routeProfile' | 'smoothing'>): string {
  const raw = JSON.stringify({
    s: [recipe.start.edgeId, Math.round(recipe.start.t * 1000)],
    e: [recipe.end.edgeId, Math.round(recipe.end.t * 1000)],
    w: recipe.waypoints.map((w) => [w.edgeId, Math.round(w.t * 1000)]),
    p: recipe.routeProfile,
    sm: Math.round(recipe.smoothing * 100),
  });
  let h = 2166136261 >>> 0;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h.toString(36);
}

export function loadCustomStages(): CustomStageRecipe[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_STAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CustomStageRecipe =>
        Boolean(item && typeof item.id === 'string' && item.start && item.end && typeof item.distanceM === 'number')
    );
  } catch {
    return [];
  }
}

export function saveCustomStage(recipe: CustomStageRecipe): CustomStageRecipe[] {
  const existing = loadCustomStages().filter((r) => r.id !== recipe.id);
  const next = [recipe, ...existing].slice(0, 24);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CUSTOM_STAGES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }
  return next;
}

export function deleteCustomStage(id: string): CustomStageRecipe[] {
  const next = loadCustomStages().filter((r) => r.id !== id);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CUSTOM_STAGES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  return next;
}

export function reverseCustomStageRecipe(recipe: CustomStageRecipe): CustomStageRecipe {
  const reversed: CustomStageRecipe = {
    ...recipe,
    id: `${recipe.id}_rev`,
    name: recipe.name.endsWith(' (Rev)') ? recipe.name.slice(0, -6) : `${recipe.name} (Rev)`,
    start: recipe.end,
    end: recipe.start,
    waypoints: [...recipe.waypoints].reverse(),
    createdAt: new Date().toISOString(),
  };
  return { ...reversed, id: `custom_${hashRecipe(reversed)}` };
}

export function exportRecipeJson(recipe: CustomStageRecipe): string {
  return JSON.stringify(recipe, null, 2);
}

export function importRecipeJson(json: string): CustomStageRecipe | null {
  try {
    const parsed = JSON.parse(json) as Partial<CustomStageRecipe>;
    if (!parsed.start || !parsed.end || typeof parsed.routeProfile !== 'string') return null;
    if (typeof parsed.start.edgeId !== 'number' || typeof parsed.end.edgeId !== 'number') return null;
    const waypoints = Array.isArray(parsed.waypoints) ? parsed.waypoints : [];
    const smoothing = typeof parsed.smoothing === 'number' ? Math.max(0, Math.min(1, parsed.smoothing)) : 0.65;
    const stylePreset: StageStylePreset =
      parsed.stylePreset && parsed.stylePreset in STYLE_PRESETS ? parsed.stylePreset : 'golden_clay';
    const assetDensity: AssetDensity =
      parsed.assetDensity === 'minimal' || parsed.assetDensity === 'club' || parsed.assetDensity === 'wrc'
        ? parsed.assetDensity
        : 'club';
    const id = `custom_${hashRecipe({ start: parsed.start, end: parsed.end, waypoints, routeProfile: parsed.routeProfile as RouteProfile, smoothing })}`;
    return {
      id,
      name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 40) : 'Imported Stage',
      createdAt: new Date().toISOString(),
      start: parsed.start,
      end: parsed.end,
      waypoints,
      routeProfile: parsed.routeProfile as RouteProfile,
      smoothing,
      stylePreset,
      assetDensity,
      distanceM: typeof parsed.distanceM === 'number' ? parsed.distanceM : 0,
      elevMinM: typeof parsed.elevMinM === 'number' ? parsed.elevMinM : 950,
      elevMaxM: typeof parsed.elevMaxM === 'number' ? parsed.elevMaxM : 1200,
      cornerCount: typeof parsed.cornerCount === 'number' ? parsed.cornerCount : 0,
      seed: typeof parsed.seed === 'number' ? parsed.seed : 42,
    };
  } catch {
    return null;
  }
}
