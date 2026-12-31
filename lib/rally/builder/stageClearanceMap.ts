import type { CustomStageTrack } from './customStageTrack.ts';

/**
 * Global Obstacle & Road Exclusion Spatial Hash for the custom-stage PlantingSolver.
 *
 * Built ONCE during stage build (never in the frame loop) from exact world
 * coordinates covering the ENTIRE stage spline — every leg of every hairpin — plus
 * spur stubs, placed barriers/guardrails/signs, and water channels. The solver
 * queries `minDistanceTo` for full-canopy clearance so a tree can never land on the
 * neighbouring bend of a switchback even when it is 40m away horizontally.
 *
 * Cells are 12m. Each entry stores the closest point ON the obstacle to the cell
 * origin so distance queries are cheap and exact enough for metre-scale clearances.
 */
export interface ClearanceEntry {
  x: number;
  y: number;
  z: number;
  /** Road half-width at this point (spline entries only; 0 for hard obstacles). */
  halfWidth: number;
  /** True for water/wet-zone entries: no dry conifers or grass tufts inside. */
  isWet: boolean;
  /** 'road' | 'spur' | 'barrier' | 'sign' | 'water' — drives per-kind clearance rules. */
  kind: 'road' | 'spur' | 'barrier' | 'sign' | 'water';
}

const CELL_SIZE = 12;

export class StageClearanceMap {
  private readonly cells = new Map<number, ClearanceEntry[]>();

  private key(cx: number, cz: number): number {
    // Offset to keep keys positive & bounded (stage coords are ~±60km worst case).
    return (cx + 100000) * 400003 + (cz + 100000);
  }

  private insert(x: number, z: number, entry: ClearanceEntry) {
    const cx = Math.floor(x / CELL_SIZE);
    const cz = Math.floor(z / CELL_SIZE);
    const k = this.key(cx, cz);
    const list = this.cells.get(k);
    if (list) list.push(entry);
    else this.cells.set(k, [entry]);
  }

  /** Stamp an entry across every cell its radius touches (for hard obstacles). */
  insertWithRadius(x: number, z: number, radius: number, entry: ClearanceEntry) {
    const x0 = Math.floor((x - radius) / CELL_SIZE);
    const x1 = Math.floor((x + radius) / CELL_SIZE);
    const z0 = Math.floor((z - radius) / CELL_SIZE);
    const z1 = Math.floor((z + radius) / CELL_SIZE);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const k = this.key(cx, cz);
        const list = this.cells.get(k);
        if (list) list.push(entry);
        else this.cells.set(k, [entry]);
      }
    }
  }

  /**
   * Index the ENTIRE stage spline (dense ~1m resample — NOT just the active segment).
   * Opposite legs of hairpins land in different cells; both are queried, so a canopy
   * near the neighbouring bend is always measured.
   */
  indexStageSpline(track: CustomStageTrack) {
    const resampled = track.getResampledSpline();
    for (let i = 0; i < resampled.length; i++) {
      const s = resampled[i];
      this.insert(s.position.x, s.position.z, {
        x: s.position.x,
        y: s.position.y,
        z: s.position.z,
        halfWidth: s.width * 0.5,
        isWet: false,
        kind: 'road',
      });
    }
  }

  /** Severed spur stubs + start/finish compound sightline boxes. */
  indexSpursAndCompounds(track: CustomStageTrack, cond: { severedSpurs: readonly { jx: number; jz: number; dirX: number; dirZ: number; lengthM: number }[] }, startDistM: number, finishDistM: number) {
    for (const spur of cond.severedSpurs) {
      const steps = Math.max(2, Math.ceil(spur.lengthM / 4));
      for (let k = 0; k <= steps; k++) {
        const f = k / steps;
        this.insert(spur.jx + spur.dirX * spur.lengthM * f, spur.jz + spur.dirZ * spur.lengthM * f, {
          x: spur.jx,
          y: 0,
          z: spur.jz,
          halfWidth: 2.6,
          isWet: false,
          kind: 'spur',
        });
      }
    }
    // Start sightline box [-18m, +28m] and finish run-out: sample the spline directly.
    const resampled = track.getResampledSpline();
    for (const s of resampled) {
      const d = s.distance;
      if ((d >= startDistM - 18 && d <= startDistM + 28) || d >= finishDistM - 30) {
        this.insert(s.position.x, s.position.z, {
          x: s.position.x,
          y: s.position.y,
          z: s.position.z,
          halfWidth: 40, // wide exclusion: sightlines/run-out stay clear of props
          isWet: false,
          kind: 'spur',
        });
      }
    }
  }

  /** Placed barriers, guardrails, signs, ROAD CLOSED boards — hard 2m+ clearance. */
  indexBarrierPoint(x: number, z: number, kind: 'barrier' | 'sign' = 'barrier') {
    this.insertWithRadius(x, z, 6, { x, y: 0, z, halfWidth: 0, isWet: false, kind });
  }

  /** Water/ford zones: dry vegetation must stay out. */
  indexWaterChannel(track: CustomStageTrack, cond: { fordDistancesM: readonly number[] }) {
    const resampled = track.getResampledSpline();
    for (const fd of cond.fordDistancesM) {
      for (const s of resampled) {
        if (Math.abs(s.distance - fd) > 22) continue;
        // Ford footprint ~34m long × 18m wide: stamp wet cells along ±17m.
        this.insertWithRadius(s.position.x, s.position.z, 17, {
          x: s.position.x,
          y: s.position.y,
          z: s.position.z,
          halfWidth: 0,
          isWet: true,
          kind: 'water',
        });
      }
    }
    // Wet-mud surface stretches also count as wet.
    for (const s of resampled) {
      if (track.getWetMudWeightAt(s.distance) > 0.35) {
        this.insertWithRadius(s.position.x, s.position.z, 8, {
          x: s.position.x,
          y: s.position.y,
          z: s.position.z,
          halfWidth: 0,
          isWet: true,
          kind: 'water',
        });
      }
    }
  }

  /**
   * Min horizontal distance from (x,z) to any indexed obstacle within `maxRadius`,
   * plus the kind/halfWidth of the closest entry. Returns Infinity when the
   * neighbourhood is empty (caller treats that as clear).
   */
  minDistanceTo(
    x: number,
    z: number,
    maxRadius: number
  ): { dist: number; kind: ClearanceEntry['kind'] | null; halfWidth: number; wet: boolean } {
    const c0x = Math.floor((x - maxRadius) / CELL_SIZE);
    const c1x = Math.floor((x + maxRadius) / CELL_SIZE);
    const c0z = Math.floor((z - maxRadius) / CELL_SIZE);
    const c1z = Math.floor((z + maxRadius) / CELL_SIZE);
    let best = maxRadius * maxRadius + 1; // exclusive bound
    let bestKind: ClearanceEntry['kind'] | null = null;
    let bestHalf = 0;
    let wet = false;
    const r2 = maxRadius * maxRadius;
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const list = this.cells.get(this.key(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const e = list[i];
          const dx = e.x - x;
          const dz = e.z - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < best && d2 <= r2) {
            best = d2;
            bestKind = e.kind;
            bestHalf = e.halfWidth;
            wet = e.isWet;
          }
        }
      }
    }
    if (bestKind === null) return { dist: Infinity, kind: null, halfWidth: 0, wet: false };
    return { dist: Math.sqrt(best), kind: bestKind, halfWidth: bestHalf, wet };
  }

  /** True when the candidate footprint overlaps any wet zone (no dry flora in rivers). */
  overlapsWet(x: number, z: number, radius: number): boolean {
    const c0x = Math.floor((x - radius) / CELL_SIZE);
    const c1x = Math.floor((x + radius) / CELL_SIZE);
    const c0z = Math.floor((z - radius) / CELL_SIZE);
    const c1z = Math.floor((z + radius) / CELL_SIZE);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const list = this.cells.get(this.key(cx, cz));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          if (!list[i].isWet) continue;
          const e = list[i];
          const dx = e.x - x;
          const dz = e.z - z;
          const rr = radius + 4;
          if (dx * dx + dz * dz < rr * rr) return true;
        }
      }
    }
    return false;
  }
}

