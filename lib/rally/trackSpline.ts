import * as THREE from 'three';
import { PaceNote, StageZone, SurfaceType } from './types';
import { FORD, fordDampWeight, fordWeight, LocalWater, waterFoamMask } from './water';

export interface TrackSample {
  t: number;
  distance: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  right: THREE.Vector3;
  width: number;
  elevationM: number;
  zone: StageZone;
  surface: SurfaceType;
  curvature: number;
}

function hash2D(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

export function fbm2D(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, z * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return value;
}

export interface RiverCrossSection {
  waterY: number;
  halfWidth: number;
  bankBlend: number;
  depth: number;
}

export function carveRiverChannel(
  baseHeight: number,
  distToRiverCenter: number,
  river: RiverCrossSection
): number {
  const inner = river.halfWidth;
  const outer = river.halfWidth + river.bankBlend;
  const mask = 1 - THREE.MathUtils.smoothstep(distToRiverCenter, inner * 0.6, outer);
  const targetBedY = river.waterY - river.depth;
  return THREE.MathUtils.lerp(baseHeight, targetBedY, mask);
}

// World coordinates are metres, so the completed spline itself measures about 5.2km.
// It climbs from the Tyhume valley through the R345, the sawmill gymkhana,
// Inkungu Forest and two connected upper-plateau ridge sectors.
const CONTROL_POINTS: [number, number, number][] = [
  // 0..4: Alice town approach & Tyhume River Drift (flat valley floor, ~520m ASL)
  [0, 1.8, 0],
  [2, 1.4, -52],
  [8, 0.35, -88], // Tyhume concrete low-water drift entry (~153m)
  [16, 0.35, -118], // Tyhume concrete low-water drift exit (~207m)
  [42, 2.0, -185],

  // 4..12: R345 Clay Switchbacks climbing the Amatole escarpment
  [110, 9, -295],
  [185, 18, -335], // Hairpin 1 Right overlooking Alice valley
  [155, 27, -410],
  [75, 36, -455], // Hairpin 2 Left
  [105, 46, -540],
  [195, 56, -595], // Sweeping sienna clay bend (Screenshot 3 hero corner)
  [215, 65, -695],
  [155, 72, -775],

  // 13..: Hogsback Sawmill Gymkhana Hub (plateau ledge, ~980m ASL)
  [115, 75, -855], // South timber gantry entry
  [134, 75.2, -890], // Approach the eastern loop around the log stack
  [134, 75.2, -910], // Figure-eight entry, south of the central log stack
  [128, 75.2, -918],
  [114, 75.2, -910], // First crossing, clear of the central logs
  [100, 75.2, -902],
  [94, 75.2, -910],
  [100, 75.2, -918],
  [114, 75.2, -910], // Second crossing completes both gymkhana loops
  [128, 75.2, -902],
  [134, 75.2, -910], // Figure-eight exit
  [120, 77, -1015], // North timber gantry exit

  // Inkungu Forest (misty pine & yellowwood canopy, up to 1,300m ASL)
  [80, 84, -1105],
  [15, 92, -1175],
  [-30, 100, -1265],
  [35, 108, -1355], // Misty pine S-bend (Screenshot 2)
  [95, 116, -1440],
  [40, 123, -1535],
  [-15, 129, -1625],
  [-5, 134, -1710], // Former summit marker; now the entrance to the upper plateau

  // New misty plateau sector: linked ridges and a long return through open yellowwood country
  [-85, 133, -1790],
  [-190, 132, -1860],
  [-240, 132, -1960],
  [-205, 132, -2070],
  [-105, 133, -2140],
  [25, 133, -2170],
  [165, 133, -2150],
  [285, 132, -2070],
  [340, 132, -1960],
  [330, 133, -1835],
  [250, 133, -1815],
  [145, 134, -1830],
  [90, 134, -1835], // Upper plateau approach; the route continues around the ridge

  // Extended Hogsback ridge loop: traverse the eastern escarpment, then return across the southern shelf
  [190, 133, -1740], // Cross the northern shelf before turning down the eastern ridge
  [375, 132, -1760], // Stay east of the preceding ridge instead of crossing it
  [400, 131, -1975],
  [410, 130, -2110],
  [350, 130, -2240],
  [260, 131, -2320],
  [140, 133, -2355],
  [20, 133, -2325],
  [-80, 132, -2280],
  [-180, 132, -2310],
  [-250, 132, -2410],
  [-210, 132, -2470],
  [-150, 134, -2500], // Hogsback Summit Finish Arch at 1,300m ASL
];

export const SAWMILL_CENTER = new THREE.Vector3(114, 75.2, -928);
export const SAWMILL_RADIUS = 40;
export const STAGE_TOTAL_METERS = 5200;
export const SAWMILL_ENTRY_DISTANCE = 1080;
export const SAWMILL_EXIT_DISTANCE = 1360;

export interface StageSector {
  id: string;
  zone: StageZone;
  startM: number;
  endM: number;
}

export const STAGE_SECTORS: readonly StageSector[] = [
  { id: 'tyhume-valley', zone: 'drift', startM: 0, endM: 265 },
  { id: 'r345-switchbacks', zone: 'switchbacks', startM: 265, endM: 1080 },
  { id: 'sawmill-gymkhana', zone: 'sawmill', startM: 1080, endM: 1380 },
  { id: 'inkungu-forest', zone: 'forest', startM: 1380, endM: 2200 },
  { id: 'misty-plateau', zone: 'plateau', startM: 2200, endM: STAGE_TOTAL_METERS },
];

export const MOSSY_STONE_SECTORS: readonly (readonly [number, number])[] = [
  [1700, 1940],
  [4450, 4720],
];

export function getMossyStoneWeight(distanceM: number): number {
  return Math.max(
    ...MOSSY_STONE_SECTORS.map(([start, end]) =>
      THREE.MathUtils.smoothstep(distanceM, start, start + 30) *
      (1 - THREE.MathUtils.smoothstep(distanceM, end - 30, end))
    )
  );
}

export const PACE_NOTES: PaceNote[] = [
  {
    id: 'pn_start',
    direction: 'drift',
    severity: 4,
    callText: 'Into Tyhume Drift',
    subText: '520m ASL · Keep momentum across culvert slab',
    triggerDist: 0,
  },
  {
    id: 'pn_hairpin1',
    direction: 'hairpin-right',
    severity: 1,
    callText: 'Hairpin Right · Steep Climb',
    subText: 'Alice clay switchbacks · Guardrail outside',
    triggerDist: 250,
  },
  {
    id: 'pn_hairpin2',
    direction: 'hairpin-left',
    severity: 2,
    callText: 'Hairpin Left · Loose Red Clay',
    subText: 'Watch cliff cutting on inside apex',
    triggerDist: 460,
  },
  {
    id: 'pn_r345_bend',
    direction: 'right',
    severity: 3,
    callText: '3 Right Long · Opens',
    subText: 'R345 Pass · Open sweeping gravel camber',
    triggerDist: 700,
  },
  {
    id: 'pn_sawmill',
    direction: 'sawmill',
    severity: 4,
    callText: 'Sawmill Gymkhana Ahead',
    subText: 'Slide around central log stack or push north gate',
    triggerDist: 970,
  },
  {
    id: 'pn_inkungu_enter',
    direction: 'crest',
    severity: 5,
    callText: 'Crest Into Inkungu Mist',
    subText: 'Headlights on · Wet pine needles ahead',
    triggerDist: 1280,
  },
  {
    id: 'pn_forest_left',
    direction: 'left',
    severity: 3,
    callText: '3 Left Tightens · Mossy Rock',
    subText: 'Hogsback Plateau · Low grip in mist',
    triggerDist: 1550,
  },
  {
    id: 'pn_forest_right',
    direction: 'right',
    severity: 4,
    callText: '4 Right Over Crest',
    subText: 'Yellowwood canopy arch · open ridge ahead',
    triggerDist: 1800,
  },
  {
    id: 'pn_plateau_hairpin',
    direction: 'hairpin-right',
    severity: 2,
    callText: 'Hairpin Right Across the Ridge',
    subText: 'Misty plateau shelf · stay wide on loose stone',
    triggerDist: 2500,
  },
  {
    id: 'pn_plateau_crest',
    direction: 'crest',
    severity: 4,
    callText: 'Crest Into Yellowwood',
    subText: 'Upper Hogsback ridge · narrow road beyond',
    triggerDist: 3200,
  },
  {
    id: 'pn_plateau_saddle',
    direction: 'left',
    severity: 3,
    callText: '3 Left Into the Saddle',
    subText: 'Exposed ridge line · loose stone outside',
    triggerDist: 3850,
  },
  {
    id: 'pn_summit_shelf',
    direction: 'left',
    severity: 4,
    callText: 'Left Onto the Summit Shelf',
    subText: 'Yellowwood edge · keep momentum to finish',
    triggerDist: 4550,
  },
  {
    id: 'pn_finish',
    direction: 'finish',
    severity: 6,
    callText: 'Final Crest · Hogsback Finish',
    subText: '1,300m ASL · drive through the summit banner',
    triggerDist: 5100,
  },
];

const SAMPLE_COUNT = 720;

export class RallyTrack {
  readonly curve: THREE.CatmullRomCurve3;
  readonly samples: TrackSample[] = [];
  readonly totalWorldLength: number;
  readonly driftOrigin: THREE.Vector3;
  readonly driftRightXZ: THREE.Vector3;
  readonly driftTanXZ: THREE.Vector3;
  readonly riverCurve: THREE.CatmullRomCurve3;
  readonly riverSpec: RiverCrossSection;
  private readonly riverSamplesXZ: { x: number; z: number; t: number }[] = [];

  constructor() {
    const vecs = CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    this.curve = new THREE.CatmullRomCurve3(vecs, false, 'catmullrom', 0.48);
    // Use a fine arc-length table so long-stage distance and pace remain physically grounded.
    this.curve.arcLengthDivisions = 4096;
    this.totalWorldLength = this.curve.getLength();

    const up = new THREE.Vector3(0, 1, 0);
    const prevT = new THREE.Vector3();
    const nextT = new THREE.Vector3();

    for (let i = 0; i <= SAMPLE_COUNT; i++) {
      const t = i / SAMPLE_COUNT;
      const position = this.curve.getPointAt(t);
      const tangent = this.curve.getTangentAt(t).normalize();
      const right = new THREE.Vector3().crossVectors(tangent, up).normalize();

      const tPrev = Math.max(0, t - 0.004);
      const tNext = Math.min(1, t + 0.004);
      this.curve.getTangentAt(tPrev, prevT);
      this.curve.getTangentAt(tNext, nextT);
      const curvature = prevT.angleTo(nextT) / Math.max(0.001, (tNext - tPrev) * this.totalWorldLength);

      const distance = t * STAGE_TOTAL_METERS;
      const sector = STAGE_SECTORS.find((item) => distance < item.endM) ?? STAGE_SECTORS[STAGE_SECTORS.length - 1];
      const zone = sector.zone;
      let surface: SurfaceType = 'dry_clay';
      let width = 10.2;

      if (zone === 'drift') {
        if (fordWeight(distance) > 0) {
          width = 11.5;
        } else {
          surface = 'dry_clay';
          width = 10.4;
        }
      } else if (zone === 'switchbacks') {
        surface = 'dry_clay';
        width = 10.6;
      } else if (zone === 'sawmill') {
        surface = 'dry_clay';
        width = 15.5;
      } else {
        surface = MOSSY_STONE_SECTORS.some(([start, end]) => distance >= start && distance <= end)
          ? 'mossy_stone'
          : 'pine_needles';
        width = 9.8;
      }

      const elevationM = Math.round(520 + (position.y / 134) * (1300 - 520));

      this.samples.push({
        t,
        distance,
        position,
        tangent,
        right,
        width,
        elevationM,
        zone,
        surface,
        curvature,
      });
    }

    const driftCenter = this.getSampleAtDistance(FORD.distanceM);
    this.driftOrigin = driftCenter.position.clone();
    this.driftTanXZ = new THREE.Vector3(driftCenter.tangent.x, 0, driftCenter.tangent.z).normalize();
    this.driftRightXZ = new THREE.Vector3(driftCenter.right.x, 0, driftCenter.right.z).normalize();

    const waterY = this.driftOrigin.y + FORD.roadOffsetM + FORD.waterDepthM;
    this.riverSpec = {
      waterY,
      halfWidth: 6.2,
      bankBlend: 5.2,
      depth: FORD.riverDepthM,
    };

    // Build gently meandering river centerline perpendicular to the concrete ford
    const riverOffsets: [number, number][] = [
      [-52, -4.5],
      [-34, -2.5],
      [-16, -0.5],
      [0, 0],
      [16, 0.8],
      [34, 3.2],
      [52, 5.2],
    ];
    const riverPts = riverOffsets.map(([along, across]) =>
      this.driftOrigin
        .clone()
        .addScaledVector(this.driftRightXZ, along)
        .addScaledVector(this.driftTanXZ, across)
        .setY(0)
    );
    this.riverCurve = new THREE.CatmullRomCurve3(riverPts, false, 'catmullrom', 0.5);
    const riverSegs = 48;
    for (let i = 0; i <= riverSegs; i++) {
      const rt = i / riverSegs;
      const p = this.riverCurve.getPointAt(rt);
      this.riverSamplesXZ.push({ x: p.x, z: p.z, t: rt });
    }
    for (const sample of this.samples) {
      this.applyFordProfile(sample.position, sample.tangent, sample.distance);
      if (sample.zone === 'drift') sample.surface = this.getLocalWater(sample.position.x, sample.position.z).depth > 0.01
        ? 'water_drift' : 'dry_clay';
    }
  }

  private applyFordProfile(position: THREE.Vector3, tangent: THREE.Vector3, distance: number) {
    if (!this.driftOrigin || Math.abs(distance - FORD.distanceM) > 32) return;
    const height = (d: number) => {
      const base = this.curve.getPointAt(THREE.MathUtils.clamp(d / STAGE_TOTAL_METERS, 0, 1)).y;
      return THREE.MathUtils.lerp(base, this.driftOrigin.y, fordWeight(d));
    };
    position.y = height(distance);
    const slope = (height(distance + 0.1) - height(distance - 0.1)) /
      (0.2 * this.totalWorldLength / STAGE_TOTAL_METERS);
    tangent.set(tangent.x, 0, tangent.z).normalize();
    tangent.y = slope;
    tangent.normalize();
  }

  /**
   * One physical water footprint, clipped to the actual road/river bed and faded banks.
   * Depth, coverage, foam and damp are reported as separate masks: `depth` keeps its
   * historical coverage-gated meaning for physics/spray, while `rawDepth`, `foam` and
   * `damp` let rendering place foam at the real shoreline and keep the approaches damp
   * without deriving either from the surface alpha.
   */
  getLocalWater(x: number, z: number): LocalWater {
    const surfaceY = this.riverSpec?.waterY ?? 0;
    if (!this.riverSpec || Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z) > 68) {
      return { surfaceY, groundY: Infinity, depth: 0, rawDepth: 0, coverage: 0, foam: 0, damp: 0 };
    }
    const river = this.getRiverDistance(x, z);
    const extent = this.riverSpec.halfWidth + this.riverSpec.bankBlend;
    const end = THREE.MathUtils.smoothstep(river.t, 0.02, 0.14) *
      (1 - THREE.MathUtils.smoothstep(river.t, 0.86, 0.98));
    const lateral = 1 - THREE.MathUtils.smoothstep(river.dist, this.riverSpec.halfWidth * 0.8, extent);
    const projection = this.projectXZ(x, z);
    const roadY = projection.sample.position.y + FORD.roadOffsetM;
    const terrainY = this.getTerrainHeight(x, z, false).height;
    const offRoad = THREE.MathUtils.smoothstep(Math.abs(projection.lateral),
      projection.sample.width * 0.5, projection.sample.width * 0.5 + 1.4);
    const groundY = THREE.MathUtils.lerp(roadY, terrainY + 0.08, offRoad);
    const rawDepth = Math.max(0, surfaceY - groundY);
    const coverage = end * lateral * THREE.MathUtils.smoothstep(rawDepth, 0, 0.06);
    const roadDamp = fordDampWeight(projection.sample.distance) *
      (1 - THREE.MathUtils.smoothstep(Math.abs(projection.lateral),
        projection.sample.width * 0.5 + 0.8, projection.sample.width * 0.5 + 3.2));
    const bankDamp = end *
      (1 - THREE.MathUtils.smoothstep(river.dist, this.riverSpec.halfWidth * 0.8, extent + 3.2)) *
      (1 - THREE.MathUtils.smoothstep(groundY - surfaceY, 0, 0.48));
    const damp = THREE.MathUtils.clamp(Math.max(coverage, roadDamp, bankDamp), 0, 1);
    return {
      surfaceY, groundY,
      depth: coverage > 0.001 ? rawDepth : 0,
      rawDepth, coverage,
      foam: waterFoamMask(rawDepth, coverage),
      damp,
    };
  }

  /** Physics-consistent ground height at any XZ (road ribbon, sawmill pad or terrain). */
  getGroundYAt(x: number, z: number): number {
    const projection = this.projectXZ(x, z);
    const curveGroundY = projection.sample.position.y + FORD.roadOffsetM;
    const distToSawmill = Math.hypot(x - SAWMILL_CENTER.x, z - SAWMILL_CENTER.z);
    const sawmillWeight = 1 - THREE.MathUtils.smoothstep(distToSawmill, SAWMILL_RADIUS - 8, SAWMILL_RADIUS);
    let groundY = THREE.MathUtils.lerp(curveGroundY, SAWMILL_CENTER.y + 0.048, sawmillWeight);
    const halfRoad = projection.sample.width * 0.5;
    const offRoadBlend = projection.inSawmillArena
      ? 0
      : THREE.MathUtils.smoothstep(Math.abs(projection.lateral), halfRoad, halfRoad + 1.4);
    if (offRoadBlend > 0.001) {
      const terrainY = this.getTerrainHeight(x, z, false, projection.index).height + 0.08;
      groundY = THREE.MathUtils.lerp(groundY, terrainY, offRoadBlend);
    }
    return groundY;
  }

  isFordDeck(x: number, z: number): boolean {
    if (Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z) > 40) return false;
    const p = this.projectXZ(x, z);
    return fordWeight(p.sample.distance) > 0.01 && Math.abs(p.lateral) < p.sample.width * 0.54;
  }

  getRiverDistance(x: number, z: number): { dist: number; t: number } {
    let bestDistSq = Infinity;
    let bestT = 0.5;
    for (let i = 0; i < this.riverSamplesXZ.length - 1; i++) {
      const a = this.riverSamplesXZ[i];
      const b = this.riverSamplesXZ[i + 1];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz || 1;
      const u = THREE.MathUtils.clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
      const px = a.x + abx * u;
      const pz = a.z + abz * u;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestT = THREE.MathUtils.lerp(a.t, b.t, u);
      }
    }
    return { dist: Math.sqrt(bestDistSq), t: bestT };
  }

  getSampleAtDistance(distanceM: number): TrackSample {
    const clamped = THREE.MathUtils.clamp(distanceM, 0, STAGE_TOTAL_METERS);
    const idxFloat = (clamped / STAGE_TOTAL_METERS) * SAMPLE_COUNT;
    const i0 = Math.min(SAMPLE_COUNT - 1, Math.floor(idxFloat));
    const frac = idxFloat - i0;
    const a = this.samples[i0];
    const b = this.samples[i0 + 1];

    const position = new THREE.Vector3().lerpVectors(a.position, b.position, frac);
    const tangent = new THREE.Vector3().lerpVectors(a.tangent, b.tangent, frac).normalize();
    this.applyFordProfile(position, tangent, clamped);
    return {
      t: THREE.MathUtils.lerp(a.t, b.t, frac),
      distance: clamped,
      position,
      tangent,
      right: new THREE.Vector3().lerpVectors(a.right, b.right, frac).normalize(),
      width: THREE.MathUtils.lerp(a.width, b.width, frac),
      elevationM: Math.round(THREE.MathUtils.lerp(a.elevationM, b.elevationM, frac)),
      zone: frac < 0.5 ? a.zone : b.zone,
      surface: frac < 0.5 ? a.surface : b.surface,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, frac),
    };
  }

  /** Check the whole road corridor, including nearby branches and the arena. */
  isRoadsidePositionClear(x: number, z: number, radius: number, margin = 1): boolean {
    if (Math.hypot(x - SAWMILL_CENTER.x, z - SAWMILL_CENTER.z) < SAWMILL_RADIUS + radius + margin) return false;
    for (let i = 0; i < this.samples.length - 1; i++) {
      const a = this.samples[i];
      const b = this.samples[i + 1];
      const dx = b.position.x - a.position.x;
      const dz = b.position.z - a.position.z;
      const u = THREE.MathUtils.clamp(((x - a.position.x) * dx + (z - a.position.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const clearance = Math.max(a.width, b.width) * 0.5 + radius + margin;
      if (Math.hypot(x - a.position.x - dx * u, z - a.position.z - dz * u) < clearance) return false;
    }
    return true;
  }

  /**
   * Projects world (x, z) onto the continuous piecewise-linear track spline (zero staircase Y hopping).
   */
  projectXZ(
    x: number,
    z: number,
    hintIndex?: number
  ): {
    index: number;
    sample: TrackSample;
    lateral: number;
    distSq: number;
    inSawmillArena: boolean;
  } {
    let bestIdx = 0;
    let bestDistSq = Infinity;

    // Keep local searches tight so the nearby figure-eight crossing cannot swap lanes.
    const hintWindow = 4;
    const start = hintIndex !== undefined ? Math.max(0, hintIndex - hintWindow) : 0;
    const end = hintIndex !== undefined ? Math.min(SAMPLE_COUNT, hintIndex + hintWindow) : SAMPLE_COUNT;

    for (let i = start; i <= end; i++) {
      const p = this.samples[i].position;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }

    if (hintIndex !== undefined && bestDistSq > 900) {
      for (let i = 0; i <= SAMPLE_COUNT; i++) {
        const p = this.samples[i].position;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    // Continuous projection onto adjacent spline segments [bestIdx-1, bestIdx] and [bestIdx, bestIdx+1]
    const projectSeg = (iA: number, iB: number) => {
      const a = this.samples[iA].position;
      const b = this.samples[iB].position;
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz || 1;
      const u = THREE.MathUtils.clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
      const px = a.x + abx * u;
      const pz = a.z + abz * u;
      const d2 = (x - px) * (x - px) + (z - pz) * (z - pz);
      return { iA, iB, u, d2 };
    };

    const segPrev = bestIdx > 0 ? projectSeg(bestIdx - 1, bestIdx) : null;
    const segNext = bestIdx < SAMPLE_COUNT ? projectSeg(bestIdx, bestIdx + 1) : null;
    const chosen =
      segPrev && segNext
        ? segPrev.d2 <= segNext.d2
          ? segPrev
          : segNext
        : segPrev || segNext || { iA: bestIdx, iB: bestIdx, u: 0, d2: bestDistSq };

    const a = this.samples[chosen.iA];
    const b = this.samples[chosen.iB];
    const u = chosen.u;
    const tContinuous = THREE.MathUtils.clamp(THREE.MathUtils.lerp(a.t, b.t, u), 0, 1);

    const pos = this.curve.getPointAt(tContinuous);
    const tangent = this.curve.getTangentAt(tContinuous).normalize();
    const right = new THREE.Vector3(-tangent.z, 0, tangent.x).normalize();

    const distContinuous = tContinuous * STAGE_TOTAL_METERS;
    this.applyFordProfile(pos, tangent, distContinuous);
    const sample: TrackSample = {
      t: tContinuous,
      distance: distContinuous,
      position: pos,
      tangent,
      right,
      width: THREE.MathUtils.lerp(a.width, b.width, u),
      elevationM: Math.round(520 + (pos.y / 134) * (1300 - 520)),
      zone: u < 0.5 ? a.zone : b.zone,
      surface: u < 0.5 ? a.surface : b.surface,
      curvature: THREE.MathUtils.lerp(a.curvature, b.curvature, u),
    };

    const dx = x - pos.x;
    const dz = z - pos.z;
    const lateral = dx * right.x + dz * right.z;

    const dxSaw = x - SAWMILL_CENTER.x;
    const dzSaw = z - SAWMILL_CENTER.z;
    const inSawmillArena = dxSaw * dxSaw + dzSaw * dzSaw <= SAWMILL_RADIUS * SAWMILL_RADIUS;

    return {
      index: chosen.iA,
      sample,
      lateral,
      distSq: chosen.d2,
      inSawmillArena,
    };
  }

  /**
   * Dual-purpose terrain height function:
   * - Inside road ribbon & Sawmill courtyard: smoothly matches road elevation
   * - Left side (-X relative to uphill): drops off into sweeping Alice valley savanna
   * - Right side (+X relative to uphill): rises steeply into sienna clay & rock cuttings
   */
  getTerrainHeight(
    x: number,
    z: number,
    includeRoadTrench = true,
    hintIdx?: number
  ): {
    height: number;
    nearestSample: TrackSample;
    lateral: number;
    roadDist: number;
    inSawmill: boolean;
  } {
    // Scan spline samples for nearest cross-section (use hint window first when available)
    let bestIdx = 0;
    let bestDistSq = Infinity;
    const hintWindow = 6;
    const start = hintIdx !== undefined ? Math.max(0, hintIdx - hintWindow) : 0;
    const end = hintIdx !== undefined ? Math.min(SAMPLE_COUNT, hintIdx + hintWindow) : SAMPLE_COUNT;
    for (let i = start; i <= end; i++) {
      const p = this.samples[i].position;
      const dx = x - p.x;
      const dz = z - p.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestIdx = i;
      }
    }
    if (hintIdx !== undefined && bestDistSq > 1600) {
      for (let i = 0; i <= SAMPLE_COUNT; i++) {
        const p = this.samples[i].position;
        const dx = x - p.x;
        const dz = z - p.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestDistSq) {
          bestDistSq = d2;
          bestIdx = i;
        }
      }
    }

    const s = this.samples[bestIdx];
    const dx = x - s.position.x;
    const dz = z - s.position.z;
    const lateral = dx * s.right.x + dz * s.right.z;
    const absLat = Math.abs(lateral);
    const halfW = s.width * 0.5;

    // Check Sawmill courtyard circular plateau
    const dxSaw = x - SAWMILL_CENTER.x;
    const dzSaw = z - SAWMILL_CENTER.z;
    const sawDist = Math.sqrt(dxSaw * dxSaw + dzSaw * dzSaw);
    const inSawmill = sawDist < SAWMILL_RADIUS;

    if (inSawmill) {
      const edgeT = THREE.MathUtils.smoothstep(sawDist, SAWMILL_RADIUS - 8, SAWMILL_RADIUS);
      const cliffBoost = dxSaw > 18 ? (dxSaw - 18) * 0.85 : 0;
      return {
        height: SAWMILL_CENTER.y + cliffBoost * edgeT * 0.65,
        nearestSample: s,
        lateral,
        roadDist: absLat,
        inSawmill: true,
      };
    }

    const ridgeNoise =
      Math.sin(x * 0.032) * Math.cos(z * 0.028) * 3.8 +
      Math.sin(x * 0.075 + z * 0.06) * 1.2;

    let height = s.position.y;
    const visualHalfW =
      s.zone === 'sawmill'
        ? halfW
        : fordWeight(s.distance) > 0.01
          ? THREE.MathUtils.lerp(3.6, halfW, fordWeight(s.distance))
          : 3.6;
    const trenchWidth = visualHalfW + 1.15;
    const alongStart =
      bestIdx === 0
        ? (x - s.position.x) * s.tangent.x + (z - s.position.z) * s.tangent.z
        : 0;
    const inRoadTrench = includeRoadTrench && absLat <= trenchWidth && (bestIdx > 0 || alongStart >= -28);

    if (inRoadTrench) {
      // Deep enough below road ribbon (+0.08..0.11m) that coarse terrain triangles never poke through
      height = s.position.y - 0.95;
    } else {
      const refEdge = includeRoadTrench ? trenchWidth : visualHalfW;
      const outside =
        bestIdx === 0 && alongStart < -28
          ? Math.max(absLat - refEdge, -28 - alongStart)
          : Math.max(0, absLat - refEdge);
      const blend = THREE.MathUtils.smoothstep(outside, 0, 14);
      const sideBlend = THREE.MathUtils.smoothstep(lateral, -6, 6);
      const shoulderDrop = includeRoadTrench ? 1 : THREE.MathUtils.smoothstep(outside, 0, 3.6);
      const baseY = s.position.y - 0.06 * shoulderDrop;
      const gullyNoise = fbm2D(x * 0.014, z * 0.014, 3);
      const gullyCrease = 1 - THREE.MathUtils.smoothstep(Math.abs(gullyNoise - 0.5), 0.02, 0.14);

      if (s.zone === 'drift') {
        const upH = Math.min(18, outside * 0.38);
        const downH = -Math.min(6, outside * 0.12);
        height = baseY + THREE.MathUtils.lerp(downH, upH, sideBlend) * blend + ridgeNoise * 0.35 * blend;

        // Carve smooth sunken Tyhume river channel flanked by raised earthen banks so water never floats
        const distFromFord = Math.hypot(x - this.driftOrigin.x, z - this.driftOrigin.z);
        if (distFromFord < 68) {
          const rInfo = this.getRiverDistance(x, z);
          const endFade =
            THREE.MathUtils.smoothstep(rInfo.t, 0.02, 0.14) *
            (1 - THREE.MathUtils.smoothstep(rInfo.t, 0.86, 0.98));
          const bankOuter = this.riverSpec.halfWidth + this.riverSpec.bankBlend + 12.0;
          const bankMask =
            (1 - THREE.MathUtils.smoothstep(rInfo.dist, this.riverSpec.halfWidth + 4.5, bankOuter)) *
            endFade;
          if (bankMask > 0.001) {
            const minBankHeight = Math.max(height, this.riverSpec.waterY + 0.78);
            const bankedHeight = THREE.MathUtils.lerp(height, minBankHeight, bankMask);
            const carvedHeight = carveRiverChannel(bankedHeight, rInfo.dist, this.riverSpec);
            height = THREE.MathUtils.lerp(height, carvedHeight, endFade);
          }
        }
      } else if (s.zone === 'switchbacks' || s.zone === 'sawmill') {
        const upH = Math.min(36, Math.pow(outside, 1.1) * 0.58);
        const downH = -Math.min(s.position.y - 1.5, Math.pow(outside, 1.05) * 0.44);
        height =
          baseY +
          THREE.MathUtils.lerp(downH, upH, sideBlend) * blend +
          ridgeNoise * 0.52 * blend -
          gullyCrease * 2.4 * THREE.MathUtils.smoothstep(outside, 3, 22);
      } else {
        const upH = Math.min(26, outside * 0.44);
        const downH = Math.min(14, outside * 0.24) * (Math.sin(z * 0.015) > -0.2 ? 1 : -0.6);
        height =
          baseY +
          THREE.MathUtils.lerp(downH, upH, sideBlend) * blend +
          ridgeNoise * 0.65 * blend -
          gullyCrease * 2.1 * THREE.MathUtils.smoothstep(outside, 3, 22);
      }
    }

    return {
      height,
      nearestSample: s,
      lateral,
      roadDist: absLat,
      inSawmill: false,
    };
  }

  /**
   * Samples continuous off-road terrain elevation + central-difference surface normal (zero GC).
   */
  getTerrainSurface(x: number, z: number, outNormal: THREE.Vector3, hintIdx?: number): number {
    const eps = 0.65;
    const hCenter = this.getTerrainHeight(x, z, false, hintIdx).height;
    const hL = this.getTerrainHeight(x - eps, z, false, hintIdx).height;
    const hR = this.getTerrainHeight(x + eps, z, false, hintIdx).height;
    const hB = this.getTerrainHeight(x, z - eps, false, hintIdx).height;
    const hF = this.getTerrainHeight(x, z + eps, false, hintIdx).height;
    outNormal.set(hL - hR, 2 * eps, hB - hF).normalize();
    return hCenter;
  }
}
