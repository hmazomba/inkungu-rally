import type { OsmPoint, OsmRallySurface } from '../geo/osmXmlParser.ts';

export interface SplineSample {
  s: number;
  x: number;
  y: number; // Road surface elevation
  z: number;
  tx: number; // Unit forward tangent X (XZ plane)
  tz: number; // Unit forward tangent Z (XZ plane)
  halfWidth: number;
  surface: OsmRallySurface;
  isFord: boolean;
  isBridge: boolean;
}

export interface PlacedRoadSign {
  id: string;
  kind:
    | 'chevron_left'
    | 'chevron_right'
    | 'warn_hairpin'
    | 'warn_turn'
    | 'warn_curve'
    | 'warn_surface'
    | 'warn_ford'
    | 'osm_explicit';
  label: string;
  x: number;
  y: number; // Bottom of sign plate, referenced to road edge elevation
  z: number;
  postBaseY: number;
  yaw: number; // Radians; local +Z faces oncoming driver
  postRadius: number;
  stageDistM: number;
}

export interface SignPlacerOptions {
  driveSide?: 'left' | 'right'; // 'left' for South Africa (Hogsback / R345)
  lateralOffsetM?: number; // 3.6–4.5m rural MUTCD/SA spec (use ~1.8–2.4m on tight forest tracks)
  mountHeightM?: number; // 1.5–2.1m above road edge
  startClearanceM?: number; // Matches KATBERG_ENVIRONMENT_PROFILE.startClearanceM (35m)
  chevronMaxRadiusM?: number; // Triggers chevron runs when R <= this (e.g., 190m)
  chordHalfWindowM?: number; // Half-chord distance for R = C^2 / (8M) + M/2
  terrainYAt?: (x: number, z: number) => number;
}

function sampleAtS(samples: SplineSample[], sTarget: number): SplineSample {
  const s = Math.max(samples[0].s, Math.min(samples[samples.length - 1].s, sTarget));
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi - 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const t = b.s > a.s ? (s - a.s) / (b.s - a.s) : 0;
  const tx = a.tx + (b.tx - a.tx) * t;
  const tz = a.tz + (b.tz - a.tz) * t;
  const tLen = Math.hypot(tx, tz) || 1;
  return {
    s,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
    tx: tx / tLen,
    tz: tz / tLen,
    halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * t,
    surface: t < 0.5 ? a.surface : b.surface,
    isFord: a.isFord || b.isFord,
    isBridge: a.isBridge || b.isBridge,
  };
}

// MUTCD 11th Ed. Table 2C-6 chevron spacing anchors + TTI tight-curve equation
function chevronSpacingMeters(radiusM: number): number {
  const rFt = radiusM * 3.28084;
  let spacingFt: number;
  if (rFt < 300) {
    spacingFt = Math.max(22, 3 * Math.sqrt(Math.max(0, rFt - 50)));
  } else if (rFt <= 400) {
    spacingFt = 80;
  } else if (rFt <= 875) {
    spacingFt = 80 + ((rFt - 400) / (875 - 400)) * 40;
  } else if (rFt <= 1200) {
    spacingFt = 120 + ((rFt - 875) / (1200 - 875)) * 60;
  } else {
    spacingFt = 200;
  }
  return Math.max(6.5, Math.min(55, spacingFt * 0.3048));
}

// Signed curve radius using chord C and middle ordinate M: R = C^2/(8M) + M/2
function measureCurve(samples: SplineSample[], s: number, halfWin: number) {
  const p0 = sampleAtS(samples, s - halfWin);
  const p1 = sampleAtS(samples, s);
  const p2 = sampleAtS(samples, s + halfWin);
  const vx = p2.x - p0.x;
  const vz = p2.z - p0.z;
  const C = Math.hypot(vx, vz);
  if (C < 1e-3) return { radiusM: Infinity, dir: 'left' as const };

  // Right-hand perpendicular to chord in Three.js XZ (+X east, -Z north)
  const rx = -vz / C;
  const rz = vx / C;
  const mx = (p0.x + p2.x) * 0.5;
  const mz = (p0.z + p2.z) * 0.5;
  const signedM = (p1.x - mx) * rx + (p1.z - mz) * rz;
  const absM = Math.abs(signedM);
  if (absM < 0.03) return { radiusM: Infinity, dir: 'left' as const };

  const radiusM = (C * C) / (8 * absM) + absM * 0.5;
  return {
    radiusM,
    // Chord cuts inside the turn: P1 sits left of chord (+signedM) on left turns
    dir: signedM > 0 ? ('left' as const) : ('right' as const),
  };
}

export function placeRoadSignsFromOsm(
  samples: SplineSample[],
  osmPoints: OsmPoint[],
  opts: SignPlacerOptions = {}
): PlacedRoadSign[] {
  if (samples.length < 4) return [];

  const driveSide = opts.driveSide ?? 'left';
  const lateralOffsetM = opts.lateralOffsetM ?? 3.6;
  const mountHeightM = opts.mountHeightM ?? 1.65;
  const startClearanceM = opts.startClearanceM ?? 35;
  const maxR = opts.chevronMaxRadiusM ?? 190;
  const halfWin = opts.chordHalfWindowM ?? 10;
  const nearSignSide = driveSide === 'left' ? -1 : 1;
  const totalLen = samples[samples.length - 1].s;
  const terrainY = opts.terrainYAt ?? (() => sampleAtS(samples, 0).y);

  // Spatial road clearance check so signs on sharp hairpin shoulders NEVER sit inside an opposing leg
  const cellSize = 14;
  const roadBuckets = new Map<string, SplineSample[]>();
  for (let i = 0; i < samples.length; i += 2) {
    const sp = samples[i];
    const k = `${Math.floor(sp.x / cellSize)},${Math.floor(sp.z / cellSize)}`;
    let arr = roadBuckets.get(k);
    if (!arr) {
      arr = [];
      roadBuckets.set(k, arr);
    }
    arr.push(sp);
  }
  const isClearOfAllLanes = (x: number, z: number, padM: number): boolean => {
    const cx = Math.floor(x / cellSize);
    const cz = Math.floor(z / cellSize);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const arr = roadBuckets.get(`${cx + dx},${cz + dz}`);
        if (!arr) continue;
        for (let k = 0; k < arr.length; k++) {
          const sp = arr[k];
          if (Math.hypot(x - sp.x, z - sp.z) < sp.halfWidth + padM) return false;
        }
      }
    }
    return true;
  };

  const out: PlacedRoadSign[] = [];
  const tryPush = (sign: PlacedRoadSign, minGapM = 2.5) => {
    if (sign.stageDistM < startClearanceM || sign.stageDistM > totalLen - 25) return;
    if (!isClearOfAllLanes(sign.x, sign.z, 1.15)) return;
    for (const prev of out) {
      if (Math.hypot(sign.x - prev.x, sign.z - prev.z) < minGapM) return;
    }
    out.push(sign);
  };

  // --- Pass 1: Explicit .osm sign/give_way/stop nodes snapped near the stage ---
  for (const pt of osmPoints) {
    if (pt.kind !== 'traffic_sign' && pt.kind !== 'give_way' && pt.kind !== 'stop') continue;
    let bestIdx = -1;
    let bestDistSq = 18 * 18;
    for (let i = 0; i < samples.length; i++) {
      const dx = pt.x - samples[i].x;
      const dz = pt.z - samples[i].z;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) continue;

    const sp = samples[bestIdx];
    const rightX = -sp.tz;
    const rightZ = sp.tx;
    const dx = pt.x - sp.x;
    const dz = pt.z - sp.z;
    let lat = dx * rightX + dz * rightZ;
    const minLat = sp.halfWidth + 1.4;
    if (Math.abs(lat) < minLat) lat = nearSignSide * (sp.halfWidth + lateralOffsetM * 0.75);

    const sx = sp.x + rightX * lat;
    const sz = sp.z + rightZ * lat;
    let yaw: number;
    if (pt.directionDeg !== undefined) {
      const rad = (pt.directionDeg * Math.PI) / 180;
      yaw = Math.atan2(Math.sin(rad), -Math.cos(rad));
    } else {
      const dirSign = pt.relativeDir === 'backward' ? 1 : -1;
      yaw = Math.atan2(sp.tx * dirSign, sp.tz * dirSign);
    }

    tryPush({
      id: `osm-sign-${pt.id}`,
      kind: 'osm_explicit',
      label: pt.signCode ?? pt.kind.toUpperCase(),
      x: sx,
      y: sp.y + mountHeightM,
      z: sz,
      postBaseY: terrainY(sx, sz) - 0.15,
      yaw,
      postRadius: 0.28,
      stageDistM: sp.s,
    });
  }

  // --- Pass 2: Group contiguous curved runs -> W405/W406 chevrons + advance warnings ---
  interface CurveRun {
    startS: number;
    endS: number;
    dir: 'left' | 'right';
    minR: number;
  }
  const runs: CurveRun[] = [];
  let active: CurveRun | null = null;
  const step = 3.0;

  for (let s = halfWin; s <= totalLen - halfWin; s += step) {
    const c = measureCurve(samples, s, halfWin);
    if (c.radiusM <= maxR) {
      if (active && active.dir === c.dir && s - active.endS <= step * 2.5) {
        active.endS = s;
        active.minR = Math.min(active.minR, c.radiusM);
      } else {
        if (active && active.endS - active.startS >= 12) runs.push(active);
        active = { startS: s, endS: s, dir: c.dir, minR: c.radiusM };
      }
    } else if (active) {
      if (active.endS - active.startS >= 12) runs.push(active);
      active = null;
    }
  }
  if (active && active.endS - active.startS >= 12) runs.push(active);

  const warningStations: number[] = [];
  runs.forEach((run, idx) => {
    const arcLen = run.endS - run.startS;
    const spacing = chevronSpacingMeters(run.minR);
    const count = Math.max(2, Math.ceil(arcLen / spacing));
    // Outside shoulder: right edge (+1) on left turns, left edge (-1) on right turns
    const outsideSign = run.dir === 'left' ? 1 : -1;

    for (let k = 0; k < count; k++) {
      const s = run.startS + ((k + 0.5) / count) * arcLen;
      const sp = sampleAtS(samples, s);
      const upstream = sampleAtS(samples, s - 14);
      const rightX = -sp.tz;
      const rightZ = sp.tx;
      const lat = sp.halfWidth + Math.min(lateralOffsetM, sp.halfWidth * 0.95);
      const sx = sp.x + rightX * outsideSign * lat;
      const sz = sp.z + rightZ * outsideSign * lat;
      const yaw = Math.atan2(upstream.x - sx, upstream.z - sz);

      tryPush(
        {
          id: `chev-${idx}-${k}`,
          kind: run.dir === 'left' ? 'chevron_left' : 'chevron_right',
          label: run.dir === 'left' ? '<<<' : '>>>',
          x: sx,
          y: sp.y + mountHeightM,
          z: sz,
          postBaseY: terrainY(sx, sz) - 0.15,
          yaw,
          postRadius: 0.35,
          stageDistM: s,
        },
        4.0
      );
    }

    // Rural SA advance warning lead distances: Hairpin >=200m, Curve 150-300m, Turn 100-200m
    const warnKind = run.minR < 35 ? 'warn_hairpin' : run.minR < 85 ? 'warn_turn' : 'warn_curve';
    const leadM = run.minR < 35 ? 200 : run.minR < 85 ? 120 : 150;
    const ws = Math.max(startClearanceM + 5, run.startS - leadM);
    if (ws < run.startS - 20 && !warningStations.some((p) => Math.abs(p - ws) < 35)) {
      warningStations.push(ws);
      const sp = sampleAtS(samples, ws);
      const rightX = -sp.tz;
      const rightZ = sp.tx;
      const sx = sp.x + rightX * nearSignSide * (sp.halfWidth + lateralOffsetM);
      const sz = sp.z + rightZ * nearSignSide * (sp.halfWidth + lateralOffsetM);
      tryPush(
        {
          id: `warn-${idx}`,
          kind: warnKind,
          label: warnKind === 'warn_hairpin' ? 'HAIRPIN' : warnKind === 'warn_turn' ? 'TURN' : 'CURVE',
          x: sx,
          y: sp.y + mountHeightM,
          z: sz,
          postBaseY: terrainY(sx, sz) - 0.15,
          yaw: Math.atan2(-sp.tx, -sp.tz),
          postRadius: 0.35,
          stageDistM: ws,
        },
        4.0
      );
    }
  });

  // --- Pass 3: Surface transition & ford warnings (30m upstream) ---
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const cur = samples[i];
    const fordStart = !prev.isFord && cur.isFord;
    const surfChange = prev.surface !== cur.surface;
    if (!fordStart && !surfChange) continue;

    const ws = cur.s - 30;
    const sp = sampleAtS(samples, ws);
    const rightX = -sp.tz;
    const rightZ = sp.tx;
    const sx = sp.x + rightX * nearSignSide * (sp.halfWidth + Math.min(lateralOffsetM, 2.8));
    const sz = sp.z + rightZ * nearSignSide * (sp.halfWidth + Math.min(lateralOffsetM, 2.8));
    tryPush(
      {
        id: `surf-${i}`,
        kind: fordStart ? 'warn_ford' : 'warn_surface',
        label: fordStart ? 'FORD' : `${cur.surface.replace('_', ' ').toUpperCase()} AHEAD`,
        x: sx,
        y: sp.y + mountHeightM,
        z: sz,
        postBaseY: terrainY(sx, sz) - 0.15,
        yaw: Math.atan2(-sp.tx, -sp.tz),
        postRadius: 0.32,
        stageDistM: ws,
      },
      6.0
    );
  }

  return out;
}
