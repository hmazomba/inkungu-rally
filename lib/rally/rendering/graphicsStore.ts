'use client';

import { create } from 'zustand';
import {
  detectDefaultGraphicsQuality,
  type GraphicsQualityMode,
} from './types.ts';

export const GRAPHICS_QUALITY_STORAGE_KEY = 'rally.graphicsQuality';

export interface GraphicsQualityState {
  graphicsQuality: GraphicsQualityMode;
  hydrated: boolean;
  setGraphicsQuality: (mode: GraphicsQualityMode) => void;
  hydrateFromEnvironment: () => void;
}

function readStoredQuality(): GraphicsQualityMode | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(GRAPHICS_QUALITY_STORAGE_KEY);
    if (raw === 'STANDARD' || raw === 'HIGH_DETAIL') return raw;
  } catch {
    // ignore storage errors
  }
  return null;
}

function probeMaxTextureSizeAndSoftwareGl(): { isSoftwareGl: boolean; maxTextureSize: number } {
  if (typeof window === 'undefined') return { isSoftwareGl: false, maxTextureSize: 4096 };
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return { isSoftwareGl: true, maxTextureSize: 2048 };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const isSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 2048;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { isSoftwareGl, maxTextureSize };
  } catch {
    return { isSoftwareGl: true, maxTextureSize: 2048 };
  }
}

export const useGraphicsStore = create<GraphicsQualityState>((set, get) => ({
  graphicsQuality: 'STANDARD',
  hydrated: false,
  setGraphicsQuality: (mode) => {
    set({ graphicsQuality: mode, hydrated: true });
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem(GRAPHICS_QUALITY_STORAGE_KEY, mode);
      } catch {
        // ignore storage errors
      }
    }
  },
  hydrateFromEnvironment: () => {
    if (get().hydrated) return;
    const stored = readStoredQuality();
    if (stored) {
      set({ graphicsQuality: stored, hydrated: true });
      return;
    }
    const { isSoftwareGl, maxTextureSize } = probeMaxTextureSizeAndSoftwareGl();
    const detected = detectDefaultGraphicsQuality(isSoftwareGl, maxTextureSize);
    set({ graphicsQuality: detected, hydrated: true });
  },
}));
