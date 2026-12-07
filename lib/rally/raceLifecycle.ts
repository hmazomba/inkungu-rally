export const RACE_COUNTDOWN_SEC = 3;

export interface RaceLifecycle {
  countdownSec: number;
  elapsedSec: number;
  nextGate: number;
  finished: boolean;
  bestTimeSec: number | null;
}

export function createRaceLifecycle(bestTimeSec: number | null = null): RaceLifecycle {
  return { countdownSec: RACE_COUNTDOWN_SEC, elapsedSec: 0, nextGate: 0, finished: false, bestTimeSec };
}

export function advanceRaceClock(state: RaceLifecycle, dt: number): void {
  if (state.finished || dt <= 0) return;
  if (state.countdownSec > 0) {
    state.countdownSec = Math.max(0, state.countdownSec - dt);
    return;
  }
  state.elapsedSec += dt;
}

export function awardRouteGate(state: RaceLifecycle, gateIndex: number, boundaryM: number,
  routeBeforeM: number, routeAfterM: number, crossedForwardPlane: boolean): boolean {
  if (state.finished || gateIndex !== state.nextGate || !crossedForwardPlane
    || routeAfterM < routeBeforeM || routeBeforeM > boundaryM || routeAfterM < boundaryM
    || routeAfterM - routeBeforeM > 12) return false;
  state.nextGate++;
  return true;
}

export function finishRace(state: RaceLifecycle, gateCount: number): number | null {
  if (state.finished || state.countdownSec > 0 || state.nextGate !== gateCount) return null;
  state.finished = true;
  if (state.bestTimeSec === null || state.elapsedSec < state.bestTimeSec) state.bestTimeSec = state.elapsedSec;
  return state.elapsedSec;
}

export function saveBestTime(storage: Pick<Storage, 'getItem' | 'setItem'>, key: string, time: number): number | null {
  if (!Number.isFinite(time) || time <= 0) return null;
  let best: number | null = null;
  try {
    const value = Number(storage.getItem(key));
    if (Number.isFinite(value) && value > 0) best = value;
    if (best === null || time < best) best = time;
    storage.setItem(key, best.toFixed(2));
  } catch { /* Storage is optional. */ }
  return best;
}
