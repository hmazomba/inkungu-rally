import * as THREE from 'three';
import type { HogsbackFreeRoamNetwork, OsmRallySurface } from '../geo/hogsbackGpkgLoader';
import type { PaceNote, VehicleId } from '../rally/types';
import { flattenStageEdges, RallyStageDefinition } from './stageCutter';

export interface StageSample {
  distance: number;
  x: number;
  y: number;
  z: number;
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  rz: number;
  yaw: number; // vehicle forward -Z yaw
  surface: OsmRallySurface;
  curvature: number; // rad/m signed (+ = right turn, - = left turn)
  slope: number;
  roadLabel: string;
}

export interface StageSplitResult {
  index: number;
  label: string;
  timeSec: number;
  deltaSec: number | null;
  distanceMeters: number;
}

export interface StageGhostSample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface StagePersonalBest {
  stageId: string;
  bestTimeSec: number;
  splits: number[];
  ghost: StageGhostSample[];
  vehicleId: VehicleId;
}

export interface StageRunnerSnapshot {
  stageId: string;
  stageName: string;
  variant: RallyStageDefinition['variant'];
  dominantSurface: OsmRallySurface;
  countdownSec: number;
  started: boolean;
  finished: boolean;
  elapsedSec: number;
  distanceM: number;
  totalLengthM: number;
  progress: number;
  wrongWay: boolean;
  offRoad: boolean;
  activePaceNote: PaceNote;
  lastSplit: StageSplitResult | null;
  bestTimeSec: number | null;
  liveDeltaSec: number | null;
  stagePathXZ: Array<[number, number]>;
  stageElevProfile: number[];
}

const PB_PREFIX = 'a2h_stage_pb_';
const GHOST_RECORD_DT = 0.12;
const COUNTDOWN_DURATION_S = 3.0;

function normalizeAngle(a: number): number {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function loadPersonalBest(stageId: string): StagePersonalBest | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${PB_PREFIX}${stageId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StagePersonalBest;
    if (!parsed || typeof parsed.bestTimeSec !== 'number' || !Array.isArray(parsed.splits)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function savePersonalBest(pb: StagePersonalBest): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(`${PB_PREFIX}${pb.stageId}`, JSON.stringify(pb));
  } catch {
    // ignore storage quota errors
  }
}

function makeBannerTexture(title: string, bg: string, accent: string, textColor: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const w = 512;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = accent;
  ctx.fillRect(0, 0, w, 14);
  ctx.fillRect(0, h - 14, w, 14);
  ctx.fillStyle = textColor;
  ctx.font = 'bold 54px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title.toUpperCase(), w / 2, h / 2 + 2, w - 40);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function buildPaceNotesFromSamples(samples: readonly StageSample[], totalLengthM: number): PaceNote[] {
  const notes: PaceNote[] = [];
  if (samples.length < 4) return notes;

  let lastTriggerDist = -40;
  for (let i = 2; i < samples.length - 2; i++) {
    const s = samples[i];
    if (s.distance - lastTriggerDist < 48) continue;
    const absCurv = Math.abs(s.curvature);
    const lookAheadSlope = samples[Math.min(samples.length - 1, i + 2)].slope;
    const isCrest = s.slope > 0.045 && lookAheadSlope < 0.01;

    if (absCurv >= 0.028) {
      const right = s.curvature > 0;
      const severity: PaceNote['severity'] =
        absCurv > 0.095 ? 1 : absCurv > 0.068 ? 2 : absCurv > 0.05 ? 3 : absCurv > 0.038 ? 4 : 5;
      const direction: PaceNote['direction'] =
        severity === 1
          ? right
            ? 'hairpin-right'
            : 'hairpin-left'
          : right
            ? 'right'
            : 'left';
      const label =
        severity === 1
          ? `Hairpin ${right ? 'Right' : 'Left'}`
          : `${severity} ${right ? 'Right' : 'Left'}`;
      notes.push({
        id: `sn_${notes.length}`,
        direction,
        severity,
        callText: label,
        subText: s.roadLabel,
        triggerDist: Math.max(0, s.distance - 36),
      });
      lastTriggerDist = s.distance;
    } else if (isCrest) {
      notes.push({
        id: `sn_${notes.length}`,
        direction: 'crest',
        severity: 4,
        callText: 'Crest',
        subText: s.roadLabel,
        triggerDist: Math.max(0, s.distance - 32),
      });
      lastTriggerDist = s.distance;
    }
  }

  notes.push({
    id: 'sn_finish',
    direction: 'finish',
    severity: 6,
    callText: 'Finish',
    subText: 'Brake in run-out',
    triggerDist: Math.max(0, totalLengthM - 95),
  });

  if (notes.length === 1) {
    notes.unshift({
      id: 'sn_start',
      direction: 'crest',
      severity: 5,
      callText: 'Keep centre',
      subText: samples[0].roadLabel,
      triggerDist: 0,
    });
  }
  return notes;
}

/**
 * Runtime DiRT Rally-style Stage Controller running on top of `HogsbackFreeRoamNetwork`.
 * Samples ordered `StageCutEdge` polylines into a continuous distance table for:
 * - Countdown & start/finish/split gate arches (no buildings, zero duplicate roads)
 * - Split deltas & localStorage-backed personal-best ghost recording per stage ID
 * - Curvature/elevation-derived co-driver pace notes (automatically accurate on reverse cuts)
 * - Wrong-way detection & stage-tangent-aligned reset poses
 */
export class RallyStageController {
  readonly network: HogsbackFreeRoamNetwork;
  stage: RallyStageDefinition | null = null;
  samples: StageSample[] = [];
  paceNotes: PaceNote[] = [];
  stagePathXZ: Array<[number, number]> = [];
  stageElevProfile: number[] = [];
  totalLengthM = 0;

  countdownSec = 0;
  started = false;
  finished = false;
  elapsedSec = 0;
  distanceM = 0;
  hintIndex = 0;
  wrongWay = false;
  offRoad = false;
  lastSplit: StageSplitResult | null = null;
  private splitTimes: number[] = [];
  private nextSplitIdx = 0;
  private splitFlashTimer = 0;
  private pb: StagePersonalBest | null = null;
  private ghostSamples: StageGhostSample[] = [];
  private ghostTimer = 0;

  readonly archesGroup = new THREE.Group();
  private archDisposables: Array<{ dispose: () => void }> = [];

  constructor(network: HogsbackFreeRoamNetwork) {
    this.network = network;
    this.archesGroup.name = 'RallyStageGateArches';
  }

  start(stage: RallyStageDefinition): StageSample {
    this.stage = stage;
    const flat = flattenStageEdges(this.network, stage.edges);
    const samples: StageSample[] = [];
    const pathXZ: Array<[number, number]> = [];

    let totalDist = 0;
    for (let i = 0; i < flat.length; i++) {
      const cur = flat[i].point;
      const prev = flat[Math.max(0, i - 1)].point;
      const next = flat[Math.min(flat.length - 1, i + 1)].point;
      if (i > 0) {
        totalDist += Math.hypot(cur[0] - prev[0], cur[1] - prev[1], cur[2] - prev[2]);
      }
      const dx = next[0] - prev[0];
      const dy = next[1] - prev[1];
      const dz = next[2] - prev[2];
      const horiz = Math.hypot(dx, dz) || 1;
      const len3 = Math.hypot(dx, dy, dz) || 1;
      const tx = dx / horiz;
      const tz = dz / horiz;
      const ty = dy / len3;
      const rx = -tz;
      const rz = tx;
      const yaw = Math.atan2(-tx, -tz);

      let curvature = 0;
      if (i > 0 && i < flat.length - 1) {
        const a1 = Math.atan2(cur[0] - prev[0], cur[2] - prev[2]);
        const a2 = Math.atan2(next[0] - cur[0], next[2] - cur[2]);
        // Negative cross-product sign => right turn positive
        const diff = normalizeAngle(a1 - a2);
        const segD = Math.max(4, Math.hypot(cur[0] - prev[0], cur[2] - prev[2]) + Math.hypot(next[0] - cur[0], next[2] - cur[2]));
        curvature = diff / segD;
      }

      samples.push({
        distance: totalDist,
        x: cur[0],
        y: cur[1],
        z: cur[2],
        tx,
        ty,
        tz,
        rx,
        rz,
        yaw,
        surface: flat[i].surface,
        curvature,
        slope: dy / Math.max(1, horiz),
        roadLabel: flat[i].roadLabel,
      });

      if (i === 0 || i === flat.length - 1 || i % 2 === 0) {
        pathXZ.push([cur[0], cur[2]]);
      }
    }

    this.samples = samples;
    this.stagePathXZ = pathXZ;
    this.totalLengthM = Math.max(1, totalDist);
    // Compact 40-point elevation curve for crisp HUD SVG profile
    const elevPts: number[] = [];
    const targetPts = 40;
    for (let k = 0; k < targetPts; k++) {
      const idx = Math.min(samples.length - 1, Math.round((k / (targetPts - 1)) * (samples.length - 1)));
      elevPts.push(Math.round(520 + (samples[idx].y / 134) * 780));
    }
    this.stageElevProfile = elevPts;
    this.paceNotes = buildPaceNotesFromSamples(samples, this.totalLengthM);

    this.countdownSec = COUNTDOWN_DURATION_S;
    this.started = false;
    this.finished = false;
    this.elapsedSec = 0;
    this.distanceM = 0;
    this.hintIndex = 0;
    this.wrongWay = false;
    this.offRoad = false;
    this.lastSplit = null;
    this.splitTimes = [];
    this.nextSplitIdx = 0;
    this.splitFlashTimer = 0;
    this.ghostSamples = [];
    this.ghostTimer = 0;
    this.pb = loadPersonalBest(stage.id);

    return samples[0];
  }

  getSpawnSample(): StageSample | null {
    return this.samples[0] ?? null;
  }

  getActivePaceNote(leadDistM = 0): PaceNote {
    const targetD = this.distanceM + leadDistM;
    let active: PaceNote = this.paceNotes[0] ?? {
      id: 'default',
      direction: 'crest',
      severity: 5,
      callText: 'Go',
      subText: '',
      triggerDist: 0,
    };
    for (let i = 0; i < this.paceNotes.length; i++) {
      if (this.paceNotes[i].triggerDist <= targetD) {
        active = this.paceNotes[i];
      } else {
        break;
      }
    }
    return active;
  }

  /**
   * Finds the nearest sample along the active stage cut, returning a reset pose
   * aligned to the exact forward stage tangent.
   */
  getNearestResetPose(x: number, z: number): StageSample {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const dSq = (s.x - x) * (s.x - x) + (s.z - z) * (s.z - z);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    this.hintIndex = bestIdx;
    this.distanceM = this.samples[bestIdx]?.distance ?? 0;
    this.wrongWay = false;
    return this.samples[bestIdx];
  }

  update(
    dt: number,
    posX: number,
    posY: number,
    posZ: number,
    carYaw: number,
    speedMs: number,
    vehicleId: VehicleId
  ): { didFinish: boolean; finalTimeSec: number; newSplit: StageSplitResult | null } {
    if (!this.stage || this.samples.length < 2) {
      return { didFinish: false, finalTimeSec: 0, newSplit: null };
    }

    if (this.splitFlashTimer > 0) {
      this.splitFlashTimer = Math.max(0, this.splitFlashTimer - dt);
      if (this.splitFlashTimer === 0) this.lastSplit = null;
    }

    if (!this.started) {
      this.countdownSec = Math.max(0, this.countdownSec - dt);
      if (this.countdownSec <= 0) {
        this.started = true;
      } else {
        return { didFinish: false, finalTimeSec: 0, newSplit: null };
      }
    }

    if (this.finished) {
      return { didFinish: false, finalTimeSec: this.elapsedSec, newSplit: null };
    }

    this.elapsedSec += dt;

    // Local forward-biased projection onto the ordered stage centerline
    const lo = Math.max(0, this.hintIndex - 8);
    const hi = Math.min(this.samples.length - 1, this.hintIndex + 18);
    let bestIdx = this.hintIndex;
    let bestDistSq = Infinity;
    for (let i = lo; i <= hi; i++) {
      const s = this.samples[i];
      const dSq = (s.x - posX) * (s.x - posX) + (s.z - posZ) * (s.z - posZ);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    // Fallback full scan if player wandered far
    if (bestDistSq > 120 * 120) {
      for (let i = 0; i < this.samples.length; i++) {
        const s = this.samples[i];
        const dSq = (s.x - posX) * (s.x - posX) + (s.z - posZ) * (s.z - posZ);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    this.hintIndex = bestIdx;
    const sample = this.samples[bestIdx];
    this.distanceM = Math.max(0, sample.distance);
    this.offRoad = Math.sqrt(bestDistSq) > 10.5;

    // Wrong-way check against forward stage tangent
    const carFwdX = -Math.sin(carYaw);
    const carFwdZ = -Math.cos(carYaw);
    const alignDot = carFwdX * sample.tx + carFwdZ * sample.tz;
    this.wrongWay = alignDot < -0.35 && speedMs > 2.4;

    // Record PB ghost samples
    this.ghostTimer += dt;
    if (this.ghostTimer >= GHOST_RECORD_DT && this.ghostSamples.length < 4000) {
      this.ghostTimer = 0;
      this.ghostSamples.push({
        t: Number(this.elapsedSec.toFixed(2)),
        x: posX,
        y: posY,
        z: posZ,
        yaw: carYaw,
      });
    }

    // Check split gates
    let newSplit: StageSplitResult | null = null;
    const splits = this.stage.splits;
    if (this.nextSplitIdx < splits.length && this.distanceM >= splits[this.nextSplitIdx].distanceMeters) {
      const gate = splits[this.nextSplitIdx];
      const t = this.elapsedSec;
      this.splitTimes.push(t);
      const prevSplitTime = this.pb?.splits[this.nextSplitIdx];
      const delta = typeof prevSplitTime === 'number' ? t - prevSplitTime : null;
      newSplit = {
        index: gate.index,
        label: gate.label,
        timeSec: t,
        deltaSec: delta,
        distanceMeters: gate.distanceMeters,
      };
      this.lastSplit = newSplit;
      this.splitFlashTimer = 3.2;
      this.nextSplitIdx++;
    }

    // Check finish gate
    if (this.distanceM >= this.totalLengthM - 18) {
      this.finished = true;
      const finalT = this.elapsedSec;
      if (!this.pb || finalT < this.pb.bestTimeSec) {
        const nextPb: StagePersonalBest = {
          stageId: this.stage.id,
          bestTimeSec: finalT,
          splits: [...this.splitTimes],
          ghost: [...this.ghostSamples],
          vehicleId,
        };
        this.pb = nextPb;
        savePersonalBest(nextPb);
      }
      return { didFinish: true, finalTimeSec: finalT, newSplit };
    }

    return { didFinish: false, finalTimeSec: 0, newSplit };
  }

  sampleGhostAt(timeSec: number, out: StageGhostSample): boolean {
    const ghost = this.pb?.ghost;
    if (!ghost || ghost.length < 2) return false;
    if (timeSec <= ghost[0].t) {
      Object.assign(out, ghost[0]);
      return true;
    }
    const last = ghost[ghost.length - 1];
    if (timeSec >= last.t) {
      Object.assign(out, last);
      return true;
    }
    // Binary search
    let lo = 0;
    let hi = ghost.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (ghost[mid].t <= timeSec) lo = mid;
      else hi = mid;
    }
    const a = ghost[lo];
    const b = ghost[hi];
    const u = Math.max(0, Math.min(1, (timeSec - a.t) / Math.max(1e-4, b.t - a.t)));
    out.t = timeSec;
    out.x = a.x + (b.x - a.x) * u;
    out.y = a.y + (b.y - a.y) * u;
    out.z = a.z + (b.z - a.z) * u;
    out.yaw = a.yaw + normalizeAngle(b.yaw - a.yaw) * u;
    return true;
  }

  getLiveDeltaSec(): number | null {
    if (!this.pb || !this.lastSplit) return null;
    return this.lastSplit.deltaSec;
  }

  getSnapshot(): StageRunnerSnapshot {
    const st = this.stage;
    return {
      stageId: st?.id ?? '',
      stageName: st?.name ?? 'Hogsback Stage',
      variant: st?.variant ?? 'full',
      dominantSurface: st?.dominantSurface ?? 'soil',
      countdownSec: this.countdownSec,
      started: this.started,
      finished: this.finished,
      elapsedSec: this.elapsedSec,
      distanceM: Math.round(this.distanceM),
      totalLengthM: Math.round(this.totalLengthM),
      progress: Math.max(0, Math.min(1, this.distanceM / Math.max(1, this.totalLengthM))),
      wrongWay: this.wrongWay,
      offRoad: this.offRoad,
      activePaceNote: this.getActivePaceNote(42),
      lastSplit: this.lastSplit,
      bestTimeSec: this.pb?.bestTimeSec ?? null,
      liveDeltaSec: this.getLiveDeltaSec(),
      stagePathXZ: this.stagePathXZ,
      stageElevProfile: this.stageElevProfile,
    };
  }

  rebuildGateArches(maxAnisotropy = 4): void {
    this.disposeArches();
    const st = this.stage;
    if (!st) return;

    const addArch = (
      pos: [number, number, number],
      yaw: number,
      label: string,
      bg: string,
      accent: string,
      textColor: string,
      width = 9.4
    ) => {
      const group = new THREE.Group();
      group.position.set(pos[0], pos[1], pos[2]);
      group.rotation.y = yaw;
      group.name = `stage-gate-${label.toLowerCase().replace(/\s+/g, '-')}`;

      const pillarGeo = new THREE.BoxGeometry(0.32, 6.2, 0.32);
      const beamGeo = new THREE.BoxGeometry(width + 0.32, 1.0, 0.36);
      const pillarMat = new THREE.MeshStandardMaterial({ color: 0x26201c, roughness: 0.85, metalness: 0.25 });
      const bannerTex = makeBannerTexture(label, bg, accent, textColor);
      if (bannerTex) {
        bannerTex.anisotropy = maxAnisotropy;
        this.archDisposables.push(bannerTex);
      }
      const bannerMat = new THREE.MeshStandardMaterial({
        color: bannerTex ? 0xffffff : 0xd6a128,
        map: bannerTex ?? undefined,
        roughness: 0.5,
        metalness: 0.08,
      });
      this.archDisposables.push(pillarGeo, beamGeo, pillarMat, bannerMat);

      const leftPillar = new THREE.Mesh(pillarGeo, pillarMat);
      leftPillar.position.set(-width * 0.5, 2.75, 0);
      const rightPillar = new THREE.Mesh(pillarGeo, pillarMat);
      rightPillar.position.set(width * 0.5, 2.75, 0);
      const beam = new THREE.Mesh(beamGeo, [pillarMat, pillarMat, pillarMat, pillarMat, bannerMat, bannerMat]);
      beam.position.set(0, 5.55, 0);

      group.add(leftPillar, rightPillar, beam);
      this.archesGroup.add(group);
    };

    addArch(st.startGate.position, st.startGate.yaw, 'START', '#103c2a', '#d6a128', '#faf6f0');
    addArch(st.finishGate.position, st.finishGate.yaw, 'FINISH', '#b03a2e', '#f5efea', '#f5efea');

    for (const sp of st.splits) {
      addArch(sp.position, sp.yaw, sp.label, '#1c1714', '#e0a82e', '#f5efea', 9.0);
    }
  }

  disposeArches(): void {
    for (const d of this.archDisposables) d.dispose();
    this.archDisposables.length = 0;
    this.archesGroup.clear();
  }

  dispose(): void {
    this.disposeArches();
  }
}

/**
 * Lightweight translucent personal-best ghost rally car marker (1 draw call + clean dispose).
 */
export function createStageGhostMesh(): { group: THREE.Group; dispose: () => void } {
  const group = new THREE.Group();
  group.name = 'RallyStageGhostCar';
  const bodyGeo = new THREE.BoxGeometry(1.85, 0.92, 4.15);
  bodyGeo.translate(0, 0.72, 0);
  const cabinGeo = new THREE.BoxGeometry(1.52, 0.52, 1.95);
  cabinGeo.translate(0, 1.32, 0.2);
  const mat = new THREE.MeshBasicMaterial({
    color: 0xe0a82e,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const body = new THREE.Mesh(bodyGeo, mat);
  const cabin = new THREE.Mesh(cabinGeo, mat);
  group.add(body, cabin);
  group.visible = false;
  return {
    group,
    dispose: () => {
      bodyGeo.dispose();
      cabinGeo.dispose();
      mat.dispose();
    },
  };
}
