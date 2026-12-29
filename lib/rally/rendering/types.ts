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

export function detectDefaultGraphicsQuality(isSoftwareGl: boolean, maxTextureSize = 4096): GraphicsQualityMode {
  if (isSoftwareGl) return 'STANDARD';
  if (typeof window !== 'undefined') {
    const mobile = /Mobi|Android|iPhone|iPad/i.test(window.navigator?.userAgent ?? '');
    if (mobile) return 'STANDARD';
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return 'STANDARD';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return maxTextureSize >= 4096 ? 'HIGH_DETAIL' : 'STANDARD';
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
      lod0CutoffM: 35,
      lod1CutoffM: 90,
      impostorStartM: 90,
      dprCap: 1.25,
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
    lod0CutoffM: 70,
    lod1CutoffM: 170,
    impostorStartM: 170,
    dprCap: 2.0,
    dustPoolSize: 180,
    drawCallBudget: 160,
  };
}
