import type { StageId } from '../types.ts';
import type { StageStylePreset } from '../builder/customStageStore.ts';

export type BiomeId =
  | 'alice_hogsback'
  | 'katberg_timber'
  | 'golden_clay'
  | 'dawn_mist'
  | 'heavy_inkungu'
  | 'dry_hardpack';

export type RoadArchetype = 'gravel_clay' | 'crushed_gravel' | 'damp_loam' | 'hardpack_ochre';

export interface BiomeProfile {
  id: BiomeId;
  label: string;
  sky: {
    zenithHex: number;
    zenithHighHex: number;
    midSkyHex: number;
    horizonHex: number;
    mistHex: number;
    sunColorHex: number;
    sunDirection: readonly [number, number, number];
  };
  fog: {
    colorBaseHex: number;
    colorMidHex: number;
    colorHighHex: number;
    colorSummitHex: number;
    densityBase: number;
    densityMid: number;
    densityHigh: number;
    densitySummit: number;
    heightBaseY: number;
    heightFalloffM: number;
  };
  lighting: {
    hemiSkyHex: number;
    hemiGroundHex: number;
    hemiIntensity: number;
    sunHex: number;
    sunIntensity: number;
    exposure: number;
    envIntensity: number;
  };
  road: {
    archetype: RoadArchetype;
    baseRgb: readonly [number, number, number];
    rutRgb: readonly [number, number, number];
    shoulderRgb: readonly [number, number, number];
    vergeMossRgb: readonly [number, number, number];
    wetSoilHex: number;
    normalScale: number;
    roughnessRut: number;
    roughnessShoulder: number;
    uvMetersPerTile: number;
  };
  terrain: {
    /** Neutral-bright detail texture tint base (~195-220) so vertexColors never double-darken */
    detailMeanByte: number;
    normalScale: number;
    aoMapIntensity: number;
    envMapIntensity: number;
    uvMetersPerTile: number;
    vergeHumusHex: number;
    forestFloorHex: number;
    sunlitGrassHex: number;
    cragSlateHex: number;
    cragMossHex: number;
    mountainLowHex: number;
    mountainHighHex: number;
  };
  foliage: {
    pineRatio: number;
    broadleafRatio: number;
    pineTintA: number;
    pineTintB: number;
    pineSunTint: number;
    canopyTintA: number;
    canopyTintB: number;
    fernTintA: number;
    fernTintB: number;
    grassTintA: number;
    grassTintB: number;
    grassDryTint: number;
  };
  water: {
    hasPlanarPuddles: boolean;
    hasRiverFord: boolean;
    puddleOpacity: number;
  };
  ambientAudio: {
    windGain: number;
    windCenterHz: number;
    forestWhisperGain: number;
    streamGain: number;
  };
}

export const BIOME_PROFILES: Record<BiomeId, BiomeProfile> = {
  alice_hogsback: {
    id: 'alice_hogsback',
    label: 'Amathole Pass · R345',
    sky: {
      zenithHex: 0x3b76b8,
      zenithHighHex: 0x567b9b,
      midSkyHex: 0xdcc5a4,
      horizonHex: 0xcad8d3,
      mistHex: 0xb4c4c7,
      sunColorHex: 0xffe8c2,
      sunDirection: [0.58, 0.44, -0.68],
    },
    fog: {
      colorBaseHex: 0xd2dcd6,
      colorMidHex: 0xc6d3d0,
      colorHighHex: 0xbdcbcd,
      colorSummitHex: 0xb4c4c7,
      densityBase: 0.0012,
      densityMid: 0.0026,
      densityHigh: 0.0048,
      densitySummit: 0.0076,
      heightBaseY: 0,
      heightFalloffM: 76,
    },
    lighting: {
      hemiSkyHex: 0xa4c6e2,
      hemiGroundHex: 0x4f4933,
      hemiIntensity: 1.24,
      sunHex: 0xffe8c4,
      sunIntensity: 2.65,
      exposure: 1.05,
      envIntensity: 0.65,
    },
    road: {
      archetype: 'gravel_clay',
      baseRgb: [162, 128, 94],
      rutRgb: [112, 84, 58],
      shoulderRgb: [176, 152, 120],
      vergeMossRgb: [96, 114, 62],
      wetSoilHex: 0x4b3727,
      normalScale: 0.42,
      roughnessRut: 0.60,
      roughnessShoulder: 0.94,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 206,
      normalScale: 0.35,
      aoMapIntensity: 0.65,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x625039,
      forestFloorHex: 0x3e5629,
      sunlitGrassHex: 0x627a34,
      cragSlateHex: 0x6c6860,
      cragMossHex: 0x496030,
      mountainLowHex: 0x52685e,
      mountainHighHex: 0x7b8f91,
    },
    foliage: {
      pineRatio: 0.72,
      broadleafRatio: 0.28,
      pineTintA: 0xe6f0d6,
      pineTintB: 0xadc896,
      pineSunTint: 0xf4f9dc,
      canopyTintA: 0xcbe0aa,
      canopyTintB: 0x94b57d,
      fernTintA: 0xe2efca,
      fernTintB: 0x9fc083,
      grassTintA: 0xecf0c2,
      grassTintB: 0xb6cd84,
      grassDryTint: 0xdac689,
    },
    water: {
      hasPlanarPuddles: true,
      hasRiverFord: true,
      puddleOpacity: 0.56,
    },
    ambientAudio: {
      windGain: 0.045,
      windCenterHz: 420,
      forestWhisperGain: 0.032,
      streamGain: 0.025,
    },
  },
  katberg_timber: {
    id: 'katberg_timber',
    label: 'Katberg Timber Run',
    sky: {
      zenithHex: 0x4a6b8c,
      zenithHighHex: 0x5f7f9e,
      midSkyHex: 0xd9a77e,
      horizonHex: 0xd0d9d5,
      mistHex: 0xb4c4c7,
      sunColorHex: 0xffe1b8,
      sunDirection: [0.46, 0.34, -0.82],
    },
    fog: {
      colorBaseHex: 0xd0d9d5,
      colorMidHex: 0xc5d2d1,
      colorHighHex: 0xbdcbcd,
      colorSummitHex: 0xb4c4c7,
      densityBase: 0.0022,
      densityMid: 0.0040,
      densityHigh: 0.0058,
      densitySummit: 0.0085,
      heightBaseY: 0,
      heightFalloffM: 68,
    },
    lighting: {
      hemiSkyHex: 0xa6c5e0,
      hemiGroundHex: 0x564836,
      hemiIntensity: 1.30,
      sunHex: 0xffe1b8,
      sunIntensity: 2.75,
      exposure: 1.06,
      envIntensity: 0.85,
    },
    road: {
      archetype: 'crushed_gravel',
      baseRgb: [152, 124, 96],
      rutRgb: [104, 80, 58],
      shoulderRgb: [164, 142, 114],
      vergeMossRgb: [82, 98, 56],
      wetSoilHex: 0x4b3727,
      normalScale: 0.42,
      roughnessRut: 0.55,
      roughnessShoulder: 0.92,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 206,
      normalScale: 0.35,
      aoMapIntensity: 0.65,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x5d4d38,
      forestFloorHex: 0x3f5229,
      sunlitGrassHex: 0x5c7335,
      cragSlateHex: 0x646159,
      cragMossHex: 0x435730,
      mountainLowHex: 0x556862,
      mountainHighHex: 0x7b8d8f,
    },
    foliage: {
      pineRatio: 0.78,
      broadleafRatio: 0.22,
      pineTintA: 0xeaf2dc,
      pineTintB: 0xb6cda0,
      pineSunTint: 0xf6fae0,
      canopyTintA: 0xd0e2b4,
      canopyTintB: 0x9cb886,
      fernTintA: 0xe4f0cc,
      fernTintB: 0xa6c48c,
      grassTintA: 0xeef2c6,
      grassTintB: 0xbad08a,
      grassDryTint: 0xdcc88e,
    },
    water: {
      hasPlanarPuddles: true,
      hasRiverFord: false,
      puddleOpacity: 0.56,
    },
    ambientAudio: {
      windGain: 0.055,
      windCenterHz: 380,
      forestWhisperGain: 0.042,
      streamGain: 0.0,
    },
  },
  golden_clay: {
    id: 'golden_clay',
    label: 'Golden Hour Clay',
    sky: {
      zenithHex: 0x3b76b8,
      zenithHighHex: 0x5280b2,
      midSkyHex: 0xe2bc8e,
      horizonHex: 0xdccbb2,
      mistHex: 0xcfd2cc,
      sunColorHex: 0xffd7a4,
      sunDirection: [0.55, 0.36, -0.75],
    },
    fog: {
      colorBaseHex: 0xcfd2cc,
      colorMidHex: 0xc9cec8,
      colorHighHex: 0xc2c8c3,
      colorSummitHex: 0xbcc4c0,
      densityBase: 0.00075,
      densityMid: 0.00125,
      densityHigh: 0.0018,
      densitySummit: 0.0024,
      heightBaseY: 0,
      heightFalloffM: 75,
    },
    lighting: {
      hemiSkyHex: 0xa2c8e8,
      hemiGroundHex: 0x584c33,
      hemiIntensity: 1.22,
      sunHex: 0xffd7a4,
      sunIntensity: 2.75,
      exposure: 1.06,
      envIntensity: 0.72,
    },
    road: {
      archetype: 'gravel_clay',
      baseRgb: [174, 124, 84],
      rutRgb: [122, 82, 54],
      shoulderRgb: [184, 146, 108],
      vergeMossRgb: [94, 108, 56],
      wetSoilHex: 0x543422,
      normalScale: 0.42,
      roughnessRut: 0.62,
      roughnessShoulder: 0.94,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 206,
      normalScale: 0.35,
      aoMapIntensity: 0.65,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x6b5236,
      forestFloorHex: 0x45592b,
      sunlitGrassHex: 0x697d36,
      cragSlateHex: 0x70695d,
      cragMossHex: 0x4f6132,
      mountainLowHex: 0x5e6d63,
      mountainHighHex: 0x899692,
    },
    foliage: {
      pineRatio: 0.65,
      broadleafRatio: 0.35,
      pineTintA: 0xebf0d2,
      pineTintB: 0xb6c894,
      pineSunTint: 0xf8f5d4,
      canopyTintA: 0xd4e2a8,
      canopyTintB: 0x9fb87d,
      fernTintA: 0xe6eec4,
      fernTintB: 0xaac082,
      grassTintA: 0xf2eeba,
      grassTintB: 0xc2ce84,
      grassDryTint: 0xe2c484,
    },
    water: {
      hasPlanarPuddles: true,
      hasRiverFord: false,
      puddleOpacity: 0.46,
    },
    ambientAudio: {
      windGain: 0.04,
      windCenterHz: 460,
      forestWhisperGain: 0.028,
      streamGain: 0.0,
    },
  },
  dawn_mist: {
    id: 'dawn_mist',
    label: 'Dawn Forest Mist',
    sky: {
      zenithHex: 0x426b92,
      zenithHighHex: 0x5c7d9b,
      midSkyHex: 0xc8c2be,
      horizonHex: 0xc9d7df,
      mistHex: 0xbfd0d7,
      sunColorHex: 0xffe4c4,
      sunDirection: [0.42, 0.32, -0.85],
    },
    fog: {
      colorBaseHex: 0xc9d7df,
      colorMidHex: 0xc2d2da,
      colorHighHex: 0xbbccd4,
      colorSummitHex: 0xb2c3cc,
      densityBase: 0.0014,
      densityMid: 0.0024,
      densityHigh: 0.0036,
      densitySummit: 0.0048,
      heightBaseY: 0,
      heightFalloffM: 66,
    },
    lighting: {
      hemiSkyHex: 0xb4d0e6,
      hemiGroundHex: 0x46523a,
      hemiIntensity: 1.32,
      sunHex: 0xffe4c4,
      sunIntensity: 2.25,
      exposure: 1.06,
      envIntensity: 0.78,
    },
    road: {
      archetype: 'damp_loam',
      baseRgb: [134, 114, 92],
      rutRgb: [92, 74, 58],
      shoulderRgb: [148, 134, 112],
      vergeMossRgb: [72, 94, 54],
      wetSoilHex: 0x3f3023,
      normalScale: 0.40,
      roughnessRut: 0.48,
      roughnessShoulder: 0.88,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 206,
      normalScale: 0.35,
      aoMapIntensity: 0.65,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x564c3a,
      forestFloorHex: 0x39512b,
      sunlitGrassHex: 0x526c34,
      cragSlateHex: 0x5d615e,
      cragMossHex: 0x3f5732,
      mountainLowHex: 0x4f6468,
      mountainHighHex: 0x7e9299,
    },
    foliage: {
      pineRatio: 0.75,
      broadleafRatio: 0.25,
      pineTintA: 0xdcecd8,
      pineTintB: 0x9fc09e,
      pineSunTint: 0xeef6dc,
      canopyTintA: 0xc2d8b4,
      canopyTintB: 0x8cae86,
      fernTintA: 0xdcecc8,
      fernTintB: 0x99bc8a,
      grassTintA: 0xe4eec4,
      grassTintB: 0xa6c48a,
      grassDryTint: 0xc8c092,
    },
    water: {
      hasPlanarPuddles: true,
      hasRiverFord: false,
      puddleOpacity: 0.60,
    },
    ambientAudio: {
      windGain: 0.05,
      windCenterHz: 340,
      forestWhisperGain: 0.04,
      streamGain: 0.015,
    },
  },
  heavy_inkungu: {
    id: 'heavy_inkungu',
    label: 'Heavy Inkungu',
    sky: {
      zenithHex: 0x566c7c,
      zenithHighHex: 0x677c8a,
      midSkyHex: 0xbac4c8,
      horizonHex: 0xbec8cc,
      mistHex: 0xb4bfc4,
      sunColorHex: 0xdce4ea,
      sunDirection: [0.32, 0.55, -0.77],
    },
    fog: {
      colorBaseHex: 0xbec8cc,
      colorMidHex: 0xb9c3c8,
      colorHighHex: 0xb4bfc4,
      colorSummitHex: 0xaeb9be,
      densityBase: 0.0024,
      densityMid: 0.0038,
      densityHigh: 0.0052,
      densitySummit: 0.0068,
      heightBaseY: 0,
      heightFalloffM: 60,
    },
    lighting: {
      hemiSkyHex: 0xc2cfd6,
      hemiGroundHex: 0x454c3c,
      hemiIntensity: 1.38,
      sunHex: 0xe4ecf2,
      sunIntensity: 1.85,
      exposure: 1.04,
      envIntensity: 0.80,
    },
    road: {
      archetype: 'damp_loam',
      baseRgb: [128, 114, 98],
      rutRgb: [86, 74, 62],
      shoulderRgb: [142, 132, 116],
      vergeMossRgb: [68, 86, 54],
      wetSoilHex: 0x3b3126,
      normalScale: 0.38,
      roughnessRut: 0.44,
      roughnessShoulder: 0.86,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 206,
      normalScale: 0.35,
      aoMapIntensity: 0.65,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x4e4a3d,
      forestFloorHex: 0x384d2d,
      sunlitGrassHex: 0x4e6436,
      cragSlateHex: 0x5c605f,
      cragMossHex: 0x3e5134,
      mountainLowHex: 0x536266,
      mountainHighHex: 0x829096,
    },
    foliage: {
      pineRatio: 0.80,
      broadleafRatio: 0.20,
      pineTintA: 0xd4e2d4,
      pineTintB: 0x99b09b,
      pineSunTint: 0xe6eee4,
      canopyTintA: 0xbacdb2,
      canopyTintB: 0x89a084,
      fernTintA: 0xd4e2c6,
      fernTintB: 0x94b088,
      grassTintA: 0xdce4c2,
      grassTintB: 0xa2b88a,
      grassDryTint: 0xbebaa0,
    },
    water: {
      hasPlanarPuddles: true,
      hasRiverFord: false,
      puddleOpacity: 0.62,
    },
    ambientAudio: {
      windGain: 0.068,
      windCenterHz: 300,
      forestWhisperGain: 0.052,
      streamGain: 0.02,
    },
  },
  dry_hardpack: {
    id: 'dry_hardpack',
    label: 'Dry Hardpack',
    sky: {
      zenithHex: 0x2e6fb8,
      zenithHighHex: 0x4580c2,
      midSkyHex: 0xe2d6be,
      horizonHex: 0xcde0ef,
      mistHex: 0xc6d9e8,
      sunColorHex: 0xfff5e0,
      sunDirection: [0.62, 0.52, -0.58],
    },
    fog: {
      colorBaseHex: 0xcde0ef,
      colorMidHex: 0xc8dceb,
      colorHighHex: 0xc4d8e8,
      colorSummitHex: 0xc0d4e4,
      densityBase: 0.00055,
      densityMid: 0.0009,
      densityHigh: 0.00125,
      densitySummit: 0.0016,
      heightBaseY: 0,
      heightFalloffM: 90,
    },
    lighting: {
      hemiSkyHex: 0xb4dcf8,
      hemiGroundHex: 0x625a3f,
      hemiIntensity: 1.25,
      sunHex: 0xfff2d8,
      sunIntensity: 2.85,
      exposure: 1.05,
      envIntensity: 0.68,
    },
    road: {
      archetype: 'hardpack_ochre',
      baseRgb: [182, 152, 114],
      rutRgb: [138, 110, 78],
      shoulderRgb: [192, 170, 136],
      vergeMossRgb: [108, 116, 66],
      wetSoilHex: 0x6e5438,
      normalScale: 0.36,
      roughnessRut: 0.72,
      roughnessShoulder: 0.96,
      uvMetersPerTile: 5.5,
    },
    terrain: {
      detailMeanByte: 208,
      normalScale: 0.35,
      aoMapIntensity: 0.62,
      envMapIntensity: 0.12,
      uvMetersPerTile: 5.0,
      vergeHumusHex: 0x766042,
      forestFloorHex: 0x526430,
      sunlitGrassHex: 0x7a8a3e,
      cragSlateHex: 0x7e7668,
      cragMossHex: 0x5a6838,
      mountainLowHex: 0x66746c,
      mountainHighHex: 0x94a4ab,
    },
    foliage: {
      pineRatio: 0.55,
      broadleafRatio: 0.45,
      pineTintA: 0xeef2d4,
      pineTintB: 0xbbc992,
      pineSunTint: 0xfbf8dc,
      canopyTintA: 0xd9e4ac,
      canopyTintB: 0xa4ba82,
      fernTintA: 0xe8f0c2,
      fernTintB: 0xb2c284,
      grassTintA: 0xf5f0be,
      grassTintB: 0xc8d084,
      grassDryTint: 0xe6ca84,
    },
    water: {
      hasPlanarPuddles: false,
      hasRiverFord: false,
      puddleOpacity: 0.0,
    },
    ambientAudio: {
      windGain: 0.036,
      windCenterHz: 520,
      forestWhisperGain: 0.022,
      streamGain: 0.0,
    },
  },
};

export function resolveBiomeProfile(
  stageId: StageId,
  customStylePreset?: StageStylePreset
): BiomeProfile {
  if (stageId === 'custom-osm-stage' && customStylePreset) {
    return BIOME_PROFILES[customStylePreset] ?? BIOME_PROFILES.golden_clay;
  }
  if (stageId === 'katberg-timber-run' || stageId === 'katberg-timber-run-rev') {
    return BIOME_PROFILES.katberg_timber;
  }
  return BIOME_PROFILES.alice_hogsback;
}
