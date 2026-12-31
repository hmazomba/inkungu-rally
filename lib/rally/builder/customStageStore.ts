import type { RouteAnchorPin, RouteProfile } from './rallyPathRouter.ts';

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
    fogDensityBase: 0.00052,
    fogDensityPeak: 0.00145,
    skyHorizonHex: 0xdccbb2,
    skyZenithHex: 0x3b76b8,
    fogHex: 0xcfd2cc,
    sunHex: 0xffd7a4,
    sunIntensity: 2.45,
    hemiSkyHex: 0x9ec7ea,
    hemiGroundHex: 0x4b5332,
    hemiIntensity: 0.88,
    mistPeak: 0.2,
    roadRoughnessMin: 0.62,
  },
  dawn_mist: {
    label: 'Dawn Forest Mist',
    fogDensityBase: 0.00105,
    fogDensityPeak: 0.0032,
    skyHorizonHex: 0xc9d7df,
    skyZenithHex: 0x426b92,
    fogHex: 0xbfd0d7,
    sunHex: 0xffe4c4,
    sunIntensity: 1.75,
    hemiSkyHex: 0xbad3e6,
    hemiGroundHex: 0x3b4a33,
    hemiIntensity: 0.96,
    mistPeak: 0.52,
    roadRoughnessMin: 0.52,
  },
  heavy_inkungu: {
    label: 'Heavy Inkungu',
    fogDensityBase: 0.00195,
    fogDensityPeak: 0.0052,
    skyHorizonHex: 0xbec8cc,
    skyZenithHex: 0x566c7c,
    fogHex: 0xb4bfc4,
    sunHex: 0xdce4ea,
    sunIntensity: 1.18,
    hemiSkyHex: 0xbecbd2,
    hemiGroundHex: 0x364232,
    hemiIntensity: 1.05,
    mistPeak: 0.82,
    roadRoughnessMin: 0.5,
  },
  dry_hardpack: {
    label: 'Dry Hardpack',
    fogDensityBase: 0.00042,
    fogDensityPeak: 0.00105,
    skyHorizonHex: 0xcde0ef,
    skyZenithHex: 0x2e6fb8,
    fogHex: 0xc6d9e8,
    sunHex: 0xfff5e0,
    sunIntensity: 2.6,
    hemiSkyHex: 0xbadcf7,
    hemiGroundHex: 0x57523a,
    hemiIntensity: 0.92,
    mistPeak: 0.08,
    roadRoughnessMin: 0.65,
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
