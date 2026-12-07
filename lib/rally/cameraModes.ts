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

export function getHoodAnchorOffset(
  bounds: { minY: number; minZ: number; maxY: number; maxZ: number },
  scale: number
): { y: number; z: number } {
  const height = bounds.maxY - bounds.minY;
  const depth = bounds.maxZ - bounds.minZ;
  return {
    // Keep the lens above the bonnet and windshield across differently scaled cars.
    y: height * scale * 0.78 + 0.16,
    // The models face -Z; place the lens over the front third of each car.
    z: (bounds.minZ + depth * 0.18 - (bounds.minZ + bounds.maxZ) * 0.5) * scale,
  };
}
