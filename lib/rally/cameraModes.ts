import type { CameraMode } from './types';

export const CAMERA_MODE_ORDER = ['auto', 'elevated', 'chase', 'hood'] as const satisfies readonly CameraMode[];

export function getNextCameraMode(mode: CameraMode): CameraMode {
  const currentIndex = CAMERA_MODE_ORDER.indexOf(mode);
  return CAMERA_MODE_ORDER[(currentIndex + 1) % CAMERA_MODE_ORDER.length];
}

export function getCameraModeLabel(mode: CameraMode): string {
  return mode[0].toUpperCase() + mode.slice(1);
}

export function getCameraViewTarget(mode: CameraMode, mistFactor: number): 0 | 1 {
  if (mode === 'chase') return 1;
  if (mode === 'elevated') return 0;
  return mistFactor > 0.45 ? 1 : 0;
}

export function isHoodCameraMode(mode: CameraMode): boolean {
  return mode === 'hood';
}
