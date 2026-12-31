import type { AnyRallyTrack } from './physics.ts';

export type RadarSurfaceCode = 0 | 1 | 2 | 3; // 0: asphalt, 1: gravel, 2: soil/dirt, 3: wet_mud

export const RADAR_SURFACE_COLORS: Record<RadarSurfaceCode, string> = {
  0: '#9aa3ab', // asphalt
  1: '#d4a84f', // gravel
  2: '#b87a4b', // soil / dirt
  3: '#5a7a76', // wet_mud
};

export interface RadarPolylineData {
  xs: Float32Array;
  zs: Float32Array;
  dists: Float32Array;
  halfWidths: Float32Array;
  surfaces: Uint8Array;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  totalDistM: number;
}

export interface RadarSplitMarker {
  x: number;
  z: number;
  tx: number;
  tz: number;
  distanceM: number;
}

export interface RadarRoadData {
  primary: RadarPolylineData;
  secondaryRoads: RadarPolylineData[];
  splits: RadarSplitMarker[];
  finishX: number;
  finishZ: number;
  totalDistanceM: number;
  colorPrimaryBySurface?: boolean;
}

export interface RadarOpponentState {
  active: boolean;
  x: number;
  z: number;
}

export interface RadarFrameInput {
  carX: number;
  carZ: number;
  forwardX: number;
  forwardZ: number;
  speedKmh: number;
  distanceM: number;
  mistLevel: number;
  dt: number;
  opponent?: RadarOpponentState | null;
}

export interface RadarConfig {
  cssWidth?: number;
  cssHeight?: number;
  anchorYFrac?: number;
  minRadiusM?: number;
  maxRadiusM?: number;
  maxSpeedKmh?: number;
  cullPaddingM?: number;
}

const DEFAULT_CFG = {
  cssWidth: 168,
  cssHeight: 168,
  anchorYFrac: 0.68,
  minRadiusM: 95,
  maxRadiusM: 175,
  maxSpeedKmh: 160,
  cullPaddingM: 40,
} as const;

export function mapSurfaceToRadarCode(surface: string): RadarSurfaceCode {
  if (surface === 'asphalt' || surface === 'tarmac') return 0;
  if (surface === 'gravel' || surface === 'mossy_stone' || surface === 'rocky_gravel') return 1;
  if (surface === 'wet_mud' || surface === 'water_drift' || surface === 'pine_needles') return 3;
  return 2; // dry_clay / soil / dirt
}

export function computeRadarViewRadiusM(
  speedKmh: number,
  minRadiusM: number = DEFAULT_CFG.minRadiusM,
  maxRadiusM: number = DEFAULT_CFG.maxRadiusM,
  maxSpeedKmh: number = DEFAULT_CFG.maxSpeedKmh
): number {
  const t = Math.min(1, Math.max(0, speedKmh / Math.max(1, maxSpeedKmh)));
  return minRadiusM + (maxRadiusM - minRadiusM) * t;
}

/**
 * Heading-up radar projection from world XZ into canvas CSS coordinates:
 *   rightVec = (-fz, fx)
 *   forward  = dx * fx + dz * fz
 *   right    = dx * (-fz) + dz * fx
 *   screenX  = anchorX + right * scale
 *   screenY  = anchorY - forward * scale
 */
export function projectWorldToRadar(
  wx: number,
  wz: number,
  carX: number,
  carZ: number,
  fx: number,
  fz: number,
  anchorX: number,
  anchorY: number,
  scale: number,
  out: { x: number; y: number }
): void {
  const dx = wx - carX;
  const dz = wz - carZ;
  const forward = dx * fx + dz * fz;
  const right = dx * -fz + dz * fx;
  out.x = anchorX + right * scale;
  out.y = anchorY - forward * scale;
}

/**
 * Projects world North (0, -1) into heading-up radar space:
 *   nForward = -fz, nRight = -fx
 */
export function projectNorthToRadar(fx: number, fz: number, out: { right: number; forward: number }): void {
  out.forward = -fz;
  out.right = -fx;
}

/**
 * Builds pre-allocated flat typed-array road data from any RallyTrack or KatbergTrack.
 */
export function buildStageRadarData(
  track: AnyRallyTrack,
  splitDistancesM: readonly number[] = [],
  secondaryRoads: RadarPolylineData[] = []
): RadarRoadData {
  const samples = track.samples;
  const n = samples.length;
  const xs = new Float32Array(n);
  const zs = new Float32Array(n);
  const dists = new Float32Array(n);
  const halfWidths = new Float32Array(n);
  const surfaces = new Uint8Array(n);

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  const isKatberg = 'stageId' in track;
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    const x = s.position.x;
    const z = s.position.z;
    xs[i] = x;
    zs[i] = z;
    dists[i] = s.distance;
    halfWidths[i] = isKatberg ? s.width * 0.5 : 3.6;
    if (isKatberg) {
      const kSurf = track.getBlendedSurfaceAt(s.distance).activeKey;
      surfaces[i] = mapSurfaceToRadarCode(kSurf);
    } else {
      surfaces[i] = mapSurfaceToRadarCode(s.surface);
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const totalDistanceM = isKatberg ? track.totalDistanceM : dists[n - 1] || 1;
  const splits: RadarSplitMarker[] = [];
  for (let i = 0; i < splitDistancesM.length; i++) {
    const d = splitDistancesM[i];
    if (d <= 0 || d >= totalDistanceM) continue;
    const s = track.getSampleAtDistance(d);
    const tLen = Math.hypot(s.tangent.x, s.tangent.z) || 1;
    splits.push({
      x: s.position.x,
      z: s.position.z,
      tx: s.tangent.x / tLen,
      tz: s.tangent.z / tLen,
      distanceM: d,
    });
  }

  const finishSample = samples[n - 1];
  return {
    primary: {
      xs,
      zs,
      dists,
      halfWidths,
      surfaces,
      minX,
      maxX,
      minZ,
      maxZ,
      totalDistM: totalDistanceM,
    },
    secondaryRoads,
    splits,
    finishX: finishSample ? finishSample.position.x : 0,
    finishZ: finishSample ? finishSample.position.z : 0,
    totalDistanceM,
    colorPrimaryBySurface: false,
  };
}

/**
 * Zero-GC Canvas 2D heading-up radar minimap renderer with offscreen radial edge fade.
 */
export class RadarMinimapRenderer {
  private readonly cfg: Required<RadarConfig>;
  private roadData: RadarRoadData | null = null;

  private mapCanvas: HTMLCanvasElement | null = null;
  private mapCtx: CanvasRenderingContext2D | null = null;
  private lastW = 0;
  private lastH = 0;
  private lastDpr = 0;

  private smoothedFx = 0;
  private smoothedFz = -1;
  private smoothedRadiusM: number = DEFAULT_CFG.minRadiusM;
  private hasInitialState = false;

  // Pre-allocated scratch objects (zero per-frame GC)
  private readonly _pt = { x: 0, y: 0 };
  private readonly _ptNext = { x: 0, y: 0 };
  private readonly _north = { right: 0, forward: 1 };
  private readonly _splitPt = { x: 0, y: 0 };
  private _lastScale = 1;
  private _fadeGrad: CanvasGradient | null = null;

  constructor(config?: RadarConfig) {
    this.cfg = {
      cssWidth: config?.cssWidth ?? DEFAULT_CFG.cssWidth,
      cssHeight: config?.cssHeight ?? DEFAULT_CFG.cssHeight,
      anchorYFrac: config?.anchorYFrac ?? DEFAULT_CFG.anchorYFrac,
      minRadiusM: config?.minRadiusM ?? DEFAULT_CFG.minRadiusM,
      maxRadiusM: config?.maxRadiusM ?? DEFAULT_CFG.maxRadiusM,
      maxSpeedKmh: config?.maxSpeedKmh ?? DEFAULT_CFG.maxSpeedKmh,
      cullPaddingM: config?.cullPaddingM ?? DEFAULT_CFG.cullPaddingM,
    };
  }

  setRoadData(data: RadarRoadData | null): void {
    this.roadData = data;
    this.hasInitialState = false;
  }

  resetSmoothing(): void {
    this.hasInitialState = false;
    this.smoothedRadiusM = this.cfg.minRadiusM;
  }

  dispose(): void {
    this.mapCanvas = null;
    this.mapCtx = null;
    this._fadeGrad = null;
    this.lastW = 0;
    this.lastH = 0;
    this.lastDpr = 0;
  }

  private ensureBuffers(targetCanvas: HTMLCanvasElement, dpr: number): CanvasRenderingContext2D | null {
    const w = this.cfg.cssWidth;
    const h = this.cfg.cssHeight;
    const pxW = Math.max(1, Math.round(w * dpr));
    const pxH = Math.max(1, Math.round(h * dpr));

    if (targetCanvas.width !== pxW || targetCanvas.height !== pxH) {
      targetCanvas.width = pxW;
      targetCanvas.height = pxH;
    }

    if (!this.mapCanvas && typeof document !== 'undefined') {
      this.mapCanvas = document.createElement('canvas');
      this.mapCtx = this.mapCanvas.getContext('2d');
    }

    if (this.mapCanvas && (this.lastW !== w || this.lastH !== h || this.lastDpr !== dpr)) {
      this.mapCanvas.width = pxW;
      this.mapCanvas.height = pxH;
      this.lastW = w;
      this.lastH = h;
      this.lastDpr = dpr;
      this._fadeGrad = null;
    }

    if (this.mapCtx && !this._fadeGrad) {
      const cx = w * 0.5;
      const cy = h * 0.5;
      const outerR = Math.min(w, h) * 0.5 - 2;
      const grad = this.mapCtx.createRadialGradient(cx, cy, outerR * 0.68, cx, cy, outerR);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(0.84, 'rgba(255,255,255,0.88)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      this._fadeGrad = grad;
    }

    return targetCanvas.getContext('2d');
  }

  private updateSmoothing(input: RadarFrameInput): void {
    let fx = input.forwardX;
    let fz = input.forwardZ;
    const fLen = Math.hypot(fx, fz);
    if (fLen < 1e-5) {
      fx = this.smoothedFx;
      fz = this.smoothedFz;
    } else {
      fx /= fLen;
      fz /= fLen;
    }

    const targetRadius = computeRadarViewRadiusM(
      input.speedKmh,
      this.cfg.minRadiusM,
      this.cfg.maxRadiusM,
      this.cfg.maxSpeedKmh
    );

    if (!this.hasInitialState || !Number.isFinite(input.dt) || input.dt <= 0) {
      this.smoothedFx = fx;
      this.smoothedFz = fz;
      this.smoothedRadiusM = targetRadius;
      this.hasInitialState = true;
      return;
    }

    const dt = Math.min(0.1, input.dt);
    // Slight heading damping keeps drifts readable without jittering
    const curAngle = Math.atan2(this.smoothedFx, this.smoothedFz);
    const tgtAngle = Math.atan2(fx, fz);
    let diff = tgtAngle - curAngle;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const headAlpha = 1 - Math.exp(-12 * dt);
    const nextAngle = curAngle + diff * headAlpha;
    this.smoothedFx = Math.sin(nextAngle);
    this.smoothedFz = Math.cos(nextAngle);

    const zoomAlpha = 1 - Math.exp(-4.2 * dt);
    this.smoothedRadiusM += (targetRadius - this.smoothedRadiusM) * zoomAlpha;
  }

  private strokePolylineRun(
    ctx: CanvasRenderingContext2D,
    poly: RadarPolylineData,
    startIdx: number,
    endIdx: number,
    carX: number,
    carZ: number,
    fx: number,
    fz: number,
    anchorX: number,
    anchorY: number,
    scale: number,
    extraX: number | null,
    extraZ: number | null,
    prependExtra: boolean,
    strokeStyle: string,
    lineWidth: number
  ): void {
    const count = endIdx - startIdx + 1 + (extraX !== null ? 1 : 0);
    if (count < 2) return;

    ctx.beginPath();
    let started = false;
    if (prependExtra && extraX !== null && extraZ !== null) {
      projectWorldToRadar(extraX, extraZ, carX, carZ, fx, fz, anchorX, anchorY, scale, this._pt);
      ctx.moveTo(this._pt.x, this._pt.y);
      started = true;
    }
    for (let i = startIdx; i <= endIdx; i++) {
      projectWorldToRadar(poly.xs[i], poly.zs[i], carX, carZ, fx, fz, anchorX, anchorY, scale, this._pt);
      if (!started) {
        ctx.moveTo(this._pt.x, this._pt.y);
        started = true;
      } else {
        ctx.lineTo(this._pt.x, this._pt.y);
      }
    }
    if (!prependExtra && extraX !== null && extraZ !== null) {
      projectWorldToRadar(extraX, extraZ, carX, carZ, fx, fz, anchorX, anchorY, scale, this._pt);
      ctx.lineTo(this._pt.x, this._pt.y);
    }

    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  private drawCulledSecondaryRoad(
    ctx: CanvasRenderingContext2D,
    poly: RadarPolylineData,
    carX: number,
    carZ: number,
    cullR: number,
    fx: number,
    fz: number,
    anchorX: number,
    anchorY: number,
    scale: number
  ): void {
    // Fast AABB rejection
    if (
      carX + cullR < poly.minX ||
      carX - cullR > poly.maxX ||
      carZ + cullR < poly.minZ ||
      carZ - cullR > poly.maxZ
    ) {
      return;
    }

    const cullSq = cullR * cullR;
    const n = poly.xs.length;
    if (n < 2) return;

    let avgHalfW = 3.2;
    let runStart = -1;
    for (let pass = 0; pass < 2; pass++) {
      runStart = -1;
      for (let i = 0; i < n; i++) {
        const dx = poly.xs[i] - carX;
        const dz = poly.zs[i] - carZ;
        const inside = dx * dx + dz * dz <= cullSq;
        if (inside) {
          if (runStart < 0) {
            runStart = Math.max(0, i - 1);
            avgHalfW = poly.halfWidths[i];
          }
        } else if (runStart >= 0) {
          const runEnd = i;
          const roadW = avgHalfW * 2 * scale;
          const w = pass === 0 ? Math.max(8, roadW + 2.8) : Math.max(4.5, roadW);
          const color =
            pass === 0
              ? 'rgba(0,0,0,0.48)'
              : RADAR_SURFACE_COLORS[(poly.surfaces[runStart] & 3) as RadarSurfaceCode];
          if (pass === 1) ctx.globalAlpha = 0.58;
          this.strokePolylineRun(ctx, poly, runStart, runEnd, carX, carZ, fx, fz, anchorX, anchorY, scale, null, null, false, color, w);
          if (pass === 1) ctx.globalAlpha = 1;
          runStart = -1;
        }
      }
      if (runStart >= 0) {
        const roadW = avgHalfW * 2 * scale;
        const w = pass === 0 ? Math.max(8, roadW + 2.8) : Math.max(4.5, roadW);
        const color =
          pass === 0
            ? 'rgba(0,0,0,0.48)'
            : RADAR_SURFACE_COLORS[(poly.surfaces[runStart] & 3) as RadarSurfaceCode];
        if (pass === 1) ctx.globalAlpha = 0.58;
        this.strokePolylineRun(ctx, poly, runStart, n - 1, carX, carZ, fx, fz, anchorX, anchorY, scale, null, null, false, color, w);
        if (pass === 1) ctx.globalAlpha = 1;
      }
    }
  }

  private drawPrimaryRoad(
    ctx: CanvasRenderingContext2D,
    poly: RadarPolylineData,
    carX: number,
    carZ: number,
    carDistM: number,
    cullR: number,
    fx: number,
    fz: number,
    anchorX: number,
    anchorY: number,
    scale: number,
    mistLevel: number,
    colorBySurface: boolean
  ): void {
    const n = poly.xs.length;
    if (n < 2) return;
    const cullSq = cullR * cullR;

    // Locate closest vertex index within cull radius and compute split point at carDistM
    let splitIdx = 0;
    while (splitIdx < n - 1 && poly.dists[splitIdx + 1] < carDistM) {
      splitIdx++;
    }
    let splitX = poly.xs[splitIdx];
    let splitZ = poly.zs[splitIdx];
    if (splitIdx < n - 1) {
      const d0 = poly.dists[splitIdx];
      const d1 = poly.dists[splitIdx + 1];
      const span = d1 - d0;
      const u = span > 1e-4 ? Math.min(1, Math.max(0, (carDistM - d0) / span)) : 0;
      splitX = poly.xs[splitIdx] + (poly.xs[splitIdx + 1] - poly.xs[splitIdx]) * u;
      splitZ = poly.zs[splitIdx] + (poly.zs[splitIdx + 1] - poly.zs[splitIdx]) * u;
    }

    // Determine visible index bounds (tight range around cull radius)
    let firstVis = -1;
    let lastVis = -1;
    let sampleHalfW = poly.halfWidths[splitIdx];
    for (let i = 0; i < n; i++) {
      const dx = poly.xs[i] - carX;
      const dz = poly.zs[i] - carZ;
      if (dx * dx + dz * dz <= cullSq) {
        if (firstVis < 0) firstVis = i;
        lastVis = i;
      }
    }
    if (firstVis < 0) return;
    const visStart = Math.max(0, firstVis - 1);
    const visEnd = Math.min(n - 1, lastVis + 1);

    const innerWidth = Math.max(4.5, sampleHalfW * 2 * scale);
    const casingWidth = Math.max(8.0, innerWidth + 3.4);
    const behindColor = 'rgba(208,160,54,0.78)'; // muted amber/gold
    const aheadColor = mistLevel > 0.35 ? '#d9e9f2' : '#eef2f6'; // crisp light grey/white

    // Pass 1: dark outer casing
    this.strokePolylineRun(
      ctx,
      poly,
      visStart,
      visEnd,
      carX,
      carZ,
      fx,
      fz,
      anchorX,
      anchorY,
      scale,
      null,
      null,
      false,
      'rgba(0,0,0,0.65)',
      casingWidth
    );

    if (colorBySurface) {
      // Surface color-coded inner ribbon (Free-Roam mode)
      let segStart = visStart;
      let curSurf = poly.surfaces[visStart] & 3;
      for (let i = visStart + 1; i <= visEnd; i++) {
        const s = poly.surfaces[i] & 3;
        if (s !== curSurf || i === visEnd) {
          this.strokePolylineRun(
            ctx,
            poly,
            segStart,
            i,
            carX,
            carZ,
            fx,
            fz,
            anchorX,
            anchorY,
            scale,
            null,
            null,
            false,
            RADAR_SURFACE_COLORS[curSurf as RadarSurfaceCode],
            innerWidth
          );
          segStart = i;
          curSurf = s;
        }
      }
      return;
    }

    // Pass 2: inner ribbon split cleanly at carDistM (muted amber behind, crisp light grey/white ahead)
    if (splitIdx >= visStart) {
      const behindEnd = Math.min(splitIdx, visEnd);
      this.strokePolylineRun(
        ctx,
        poly,
        visStart,
        behindEnd,
        carX,
        carZ,
        fx,
        fz,
        anchorX,
        anchorY,
        scale,
        splitIdx < visEnd ? splitX : null,
        splitIdx < visEnd ? splitZ : null,
        false,
        behindColor,
        innerWidth
      );
    }

    if (splitIdx < visEnd) {
      const aheadStart = Math.max(visStart, splitIdx + 1);
      this.strokePolylineRun(
        ctx,
        poly,
        aheadStart,
        visEnd,
        carX,
        carZ,
        fx,
        fz,
        anchorX,
        anchorY,
        scale,
        splitX,
        splitZ,
        true,
        aheadColor,
        innerWidth
      );
    }
  }

  private drawFinishPip(
    ctx: CanvasRenderingContext2D,
    px: number,
    py: number,
    clamped: boolean
  ): void {
    ctx.save();
    ctx.translate(px, py);

    // Outer white-blue ring
    ctx.beginPath();
    ctx.arc(0, 0, clamped ? 5.2 : 6.0, 0, Math.PI * 2);
    ctx.fillStyle = clamped ? 'rgba(24,20,18,0.88)' : 'rgba(24,20,18,0.92)';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = clamped ? '#93c5fd' : '#e0f2fe';
    ctx.stroke();

    // Crisp 2x2 checkered core
    const s = clamped ? 2.1 : 2.5;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(-s, -s, s, s);
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = '#1e3a5f';
    ctx.fillRect(0, -s, s, s);
    ctx.fillRect(-s, 0, s, s);

    ctx.restore();
  }

  render(targetCanvas: HTMLCanvasElement, input: RadarFrameInput): void {
    const data = this.roadData;
    if (!data) return;

    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const ctx = this.ensureBuffers(targetCanvas, dpr);
    const mapCtx = this.mapCtx;
    const mapCanvas = this.mapCanvas;
    if (!ctx || !mapCtx || !mapCanvas) return;

    this.updateSmoothing(input);

    const w = this.cfg.cssWidth;
    const h = this.cfg.cssHeight;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const rimR = Math.min(w, h) * 0.5 - 3;
    const anchorX = w * 0.5;
    const anchorY = h * this.cfg.anchorYFrac;
    const viewRadiusM = this.smoothedRadiusM;
    const scale = (anchorY - 8) / Math.max(1, viewRadiusM);
    this._lastScale = scale;
    const cullR = viewRadiusM + this.cfg.cullPaddingM;
    const fx = this.smoothedFx;
    const fz = this.smoothedFz;

    // 1. Render roads & in-world markers to isolated offscreen mask canvas
    mapCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    mapCtx.clearRect(0, 0, w, h);
    mapCtx.lineCap = 'round';
    mapCtx.lineJoin = 'round';

    // Subtle concentric distance range arc (for immediate spatial feel)
    mapCtx.beginPath();
    mapCtx.arc(anchorX, anchorY, (viewRadiusM * 0.5) * scale, 0, Math.PI * 2);
    mapCtx.strokeStyle = 'rgba(255,255,255,0.06)';
    mapCtx.lineWidth = 1;
    mapCtx.stroke();

    // Secondary Free-Roam road network (culled to viewRadiusM + 40m)
    const secRoads = data.secondaryRoads;
    for (let i = 0; i < secRoads.length; i++) {
      this.drawCulledSecondaryRoad(
        mapCtx,
        secRoads[i],
        input.carX,
        input.carZ,
        cullR,
        fx,
        fz,
        anchorX,
        anchorY,
        scale
      );
    }

    // Active stage / route ribbon (2-pass casing + behind/ahead or surface tint)
    this.drawPrimaryRoad(
      mapCtx,
      data.primary,
      input.carX,
      input.carZ,
      input.distanceM,
      cullR,
      fx,
      fz,
      anchorX,
      anchorY,
      scale,
      input.mistLevel,
      Boolean(data.colorPrimaryBySurface)
    );

    // Split diamond markers
    for (let i = 0; i < data.splits.length; i++) {
      const sp = data.splits[i];
      const dx = sp.x - input.carX;
      const dz = sp.z - input.carZ;
      if (dx * dx + dz * dz > cullR * cullR) continue;
      projectWorldToRadar(sp.x, sp.z, input.carX, input.carZ, fx, fz, anchorX, anchorY, scale, this._splitPt);
      const passed = input.distanceM > sp.distanceM;
      mapCtx.save();
      mapCtx.translate(this._splitPt.x, this._splitPt.y);
      mapCtx.rotate(Math.PI * 0.25);
      mapCtx.fillStyle = passed ? 'rgba(214,161,40,0.45)' : '#E0A82E';
      mapCtx.strokeStyle = 'rgba(24,20,18,0.85)';
      mapCtx.lineWidth = 1.1;
      const half = passed ? 2.4 : 3.2;
      mapCtx.fillRect(-half, -half, half * 2, half * 2);
      mapCtx.strokeRect(-half, -half, half * 2, half * 2);
      mapCtx.restore();
    }

    // Opponent / ghost dot (when active)
    if (input.opponent?.active) {
      projectWorldToRadar(
        input.opponent.x,
        input.opponent.z,
        input.carX,
        input.carZ,
        fx,
        fz,
        anchorX,
        anchorY,
        scale,
        this._ptNext
      );
      mapCtx.beginPath();
      mapCtx.arc(this._ptNext.x, this._ptNext.y, 3.6, 0, Math.PI * 2);
      mapCtx.fillStyle = 'rgba(148,163,184,0.82)';
      mapCtx.fill();
      mapCtx.lineWidth = 1.2;
      mapCtx.strokeStyle = 'rgba(15,23,42,0.85)';
      mapCtx.stroke();
    }

    // Soft radial alpha fade on map layer canvas (does not cut into card background)
    if (this._fadeGrad) {
      mapCtx.globalCompositeOperation = 'destination-in';
      mapCtx.fillStyle = this._fadeGrad;
      mapCtx.fillRect(0, 0, w, h);
      mapCtx.globalCompositeOperation = 'source-over';
    }

    // 2. Composite onto visible canvas with subtle backing circle, rim, finish pip, N badge, & player chevron
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle recessed radar disc tint inside the card
    ctx.beginPath();
    ctx.arc(cx, cy, rimR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(10, 9, 8, 0.42)';
    ctx.fill();

    // Draw masked road layer
    ctx.drawImage(mapCanvas, 0, 0, w, h);

    // Hairline circular rim
    ctx.beginPath();
    ctx.arc(cx, cy, rimR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Finish marker (in-map if inside rim, softly clamped to rim otherwise)
    projectWorldToRadar(
      data.finishX,
      data.finishZ,
      input.carX,
      input.carZ,
      fx,
      fz,
      anchorX,
      anchorY,
      scale,
      this._pt
    );
    const fdx = this._pt.x - cx;
    const fdy = this._pt.y - cy;
    const fDist = Math.hypot(fdx, fdy);
    const maxFinishR = rimR - 7;
    if (fDist > maxFinishR && fDist > 1e-4) {
      this.drawFinishPip(ctx, cx + (fdx / fDist) * maxFinishR, cy + (fdy / fDist) * maxFinishR, true);
    } else {
      this.drawFinishPip(ctx, this._pt.x, this._pt.y, false);
    }

    // Rotating North 'N' badge on rim: world North (0, -1) -> nForward = -fz, nRight = -fx
    projectNorthToRadar(fx, fz, this._north);
    const nLen = Math.hypot(this._north.right, this._north.forward) || 1;
    const nx = cx + (this._north.right / nLen) * rimR;
    const ny = cy - (this._north.forward / nLen) * rimR;
    ctx.beginPath();
    ctx.arc(nx, ny, 7, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(24, 20, 18, 0.92)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#E0A82E';
    ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', nx, ny + 0.5);

    // Fixed UP-pointing white-outlined directional player chevron at (anchorX, anchorY)
    ctx.save();
    ctx.translate(anchorX, anchorY);
    ctx.beginPath();
    ctx.moveTo(0, -8.5);
    ctx.lineTo(6.2, 6.2);
    ctx.lineTo(0, 3.0);
    ctx.lineTo(-6.2, 6.2);
    ctx.closePath();
    ctx.fillStyle = input.mistLevel > 0.35 ? '#B7D3E3' : '#E0A82E';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
  }
}
