export type GraphicsTier = 'HIGH' | 'BALANCED';
export type GraphicsQualityMode = 'HIGH_DETAIL' | 'STANDARD';

export interface GraphicsTierConfig {
  tier: GraphicsTier;
  qualityMode: GraphicsQualityMode;
  shadowMapSize: 2048 | 1024;
  textureSize: 1024 | 512;
  enableComposer: boolean;
  enableSunbeams: boolean;
  enablePlanarReflections: boolean;
  maxAnisotropy: number;
  foliageDensityScale: number;
  composerSamples: 4 | 0;
  puddleResolutionScale: number;
  lod0CutoffM: number;
  lod1CutoffM: number;
  impostorStartM: number;
  dprCap: number;
  dustPoolSize: number;
  drawCallBudget: number;
}

export function qualityModeToTier(mode: GraphicsQualityMode): GraphicsTier {
  return mode === 'HIGH_DETAIL' ? 'HIGH' : 'BALANCED';
}

export function tierToQualityMode(tier: GraphicsTier): GraphicsQualityMode {
  return tier === 'HIGH' ? 'HIGH_DETAIL' : 'STANDARD';
}

export function detectDefaultGraphicsQuality(_isSoftwareGl: boolean, _maxTextureSize = 4096): GraphicsQualityMode {
  return 'STANDARD';
}

export function detectDefaultGraphicsTier(isSoftwareGl: boolean): GraphicsTier {
  return qualityModeToTier(detectDefaultGraphicsQuality(isSoftwareGl));
}

export function getGraphicsTierConfig(
  tierOrMode: GraphicsTier | GraphicsQualityMode,
  isSoftwareGl: boolean
): GraphicsTierConfig {
  const isHigh = tierOrMode === 'HIGH' || tierOrMode === 'HIGH_DETAIL';
  if (isSoftwareGl || !isHigh) {
    return {
      tier: 'BALANCED',
      qualityMode: 'STANDARD',
      shadowMapSize: 1024,
      textureSize: 512,
      enableComposer: false,
      enableSunbeams: false,
      enablePlanarReflections: false,
      maxAnisotropy: isSoftwareGl ? 1 : 2,
      foliageDensityScale: isSoftwareGl ? 0.45 : 0.5,
      composerSamples: 0,
      puddleResolutionScale: 0.5,
      lod0CutoffM: 100,
      lod1CutoffM: 240,
      impostorStartM: 240,
      dprCap: 1.0,
      dustPoolSize: 90,
      drawCallBudget: 85,
    };
  }
  return {
    tier: 'HIGH',
    qualityMode: 'HIGH_DETAIL',
    shadowMapSize: 2048,
    textureSize: 1024,
    enableComposer: true,
    enableSunbeams: true,
    enablePlanarReflections: true,
    maxAnisotropy: 8,
    foliageDensityScale: 1.0,
    composerSamples: 4,
    puddleResolutionScale: 0.5,
    lod0CutoffM: 180,
    lod1CutoffM: 420,
    impostorStartM: 420,
    dprCap: 1.75,
    dustPoolSize: 180,
    drawCallBudget: 160,
  };
}
