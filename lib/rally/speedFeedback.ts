import { MathUtils } from 'three';

// A 60s, 120Hz opening-sector run peaks at 99–101 km/h across the three cars.
// Let normal rally pace build intensity, with headroom for faster open sectors.
export const SPEED_FEEDBACK = {
  startKmh: 45,
  fullKmh: 125,
  baseFov: 58,
  maxFov: 70,
  maxBlur: 0.024,
  maxRibbonAlpha: 0.35,
} as const;

export function getSpeedFeedbackIntensity(
  speedKmh: number,
  brake = 0,
  handbrake = false
): number {
  const pace = MathUtils.smoothstep(speedKmh, SPEED_FEEDBACK.startKmh, SPEED_FEEDBACK.fullKmh);
  // Ease the visual load through braking zones and handbrake hairpins.
  const cornerRelief = MathUtils.lerp(1, 0.35, MathUtils.clamp(brake, 0, 1));
  return pace * cornerRelief * (handbrake ? 0.25 : 1);
}
