import type { GraphSurface } from '../hogsbackWorldBundle.ts';

export type OsmRallySurface = GraphSurface;
export type Vec2 = [number, number]; // [x, z] local meters

export interface OsmPolygon {
  id: string;
  kind: 'forest' | 'wood' | 'scrub' | 'grassland' | 'wetland' | 'rock' | 'water' | 'clear_zone';
  leafType: 'needleleaved' | 'broadleaved' | 'mixed';
  name?: string;
  outer: Vec2[];
  holes: Vec2[][];
  bounds: [number, number, number, number]; // minX, minZ, maxX, maxZ
}

export interface OsmLine {
  id: string;
  kind: 'road' | 'tree_row' | 'waterway' | 'cliff' | 'guard_rail' | 'fence';
  name?: string;
  ref?: string;
  highway?: string;
  surface?: OsmRallySurface;
  tracktype?: string;
  isBridge?: boolean;
  isFord?: boolean;
  leafType?: 'needleleaved' | 'broadleaved' | 'mixed';
  points: Vec2[];
  nodeIds: string[];
}

export interface OsmPoint {
  id: string;
  kind: 'tree' | 'traffic_sign' | 'give_way' | 'stop' | 'peak' | 'ford';
  x: number;
  z: number;
  leafType?: 'needleleaved' | 'broadleaved' | 'mixed';
  signCode?: string;
  directionDeg?: number; // Compass bearing sign face points toward (0=N, 90=E, 180=S)
  relativeDir?: 'forward' | 'backward';
  name?: string;
  ele?: number;
}

export interface ParsedOsmWorld {
  origin: { lat: number; lon: number };
  polygons: OsmPolygon[];
  lines: OsmLine[];
  points: OsmPoint[];
  excludedCounts: { buildings: number; amenities: number; droppedHighways: number };
}

const DRIVABLE_HIGHWAYS = new Set([
  'trunk', 'primary', 'secondary', 'tertiary', 'unclassified',
  'residential', 'service', 'track', 'path',
]);
const DROPPED_HIGHWAYS = new Set([
  'footway', 'steps', 'cycleway', 'bridleway', 'proposed', 'construction', 'raceway',
]);
const CARDINAL_DEG: Record<string, number> = {
  N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315,
};
const R_EARTH = 6378137;

function parseDirectionDeg(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed in CARDINAL_DEG) return CARDINAL_DEG[trimmed];
  const n = Number(trimmed);
  return Number.isFinite(n) ? ((n % 360) + 360) % 360 : undefined;
}

function classifySurface(tags: Record<string, string>): OsmRallySurface {
  const s = (tags.surface ?? '').toLowerCase();
  const tt = (tags.tracktype ?? '').toLowerCase();
  if (tags.ford === 'yes' || tags.highway === 'ford') return 'wet_mud';
  if (/^(asphalt|paved|concrete|chipseal|tarmac)$/.test(s)) return 'asphalt';
  if (/^(mud|clay|peat|wet)$/.test(s)) return 'wet_mud';
  if (/^(gravel|fine_gravel|compacted|pebblestone|crushed_limestone)$/.test(s)) return 'gravel';
  if (/^(dirt|earth|ground|unpaved|soil|sand|grass)$/.test(s)) return 'soil';
  if (tt === 'grade1' || tt === 'grade2') return 'gravel';
  if (tt === 'grade4' || tt === 'grade5') return 'wet_mud';
  if (tags.highway === 'primary' || tags.highway === 'secondary' || tags.highway === 'trunk') {
    return 'asphalt';
  }
  return tags.highway === 'track' ? 'soil' : 'gravel';
}

function parseLeafType(
  tags: Record<string, string>,
  fallback: 'needleleaved' | 'broadleaved' | 'mixed'
): 'needleleaved' | 'broadleaved' | 'mixed' {
  const lt = (tags.leaf_type ?? '').toLowerCase();
  if (lt === 'needleleaved' || lt === 'broadleaved' || lt === 'mixed') return lt;
  return fallback;
}

function readTags(el: Element): Record<string, string> {
  const tags: Record<string, string> = {};
  const tagEls = el.getElementsByTagName('tag');
  for (let i = 0; i < tagEls.length; i++) {
    const k = tagEls[i].getAttribute('k');
    const v = tagEls[i].getAttribute('v');
    if (k && v) tags[k] = v;
  }
  return tags;
}

function ringBounds(pts: Vec2[]): [number, number, number, number] {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of pts) {
    if (x < minX) minX = x;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (z > maxZ) maxZ = z;
  }
  return [minX, minZ, maxX, maxZ];
}

// Connects split OSM multipolygon way fragments into closed node-ID rings
function stitchWayRings(
  fragments: string[][],
  projectNode: (id: string) => Vec2 | null
): Vec2[][] {
  const pool = fragments.filter((f) => f.length >= 2).map((f) => [...f]);
  const rings: Vec2[][] = [];

  while (pool.length > 0) {
    let chain = pool.pop()!;
    let progressed = true;

    while (progressed && chain[0] !== chain[chain.length - 1]) {
      progressed = false;
      const head = chain[0];
      const tail = chain[chain.length - 1];

      for (let i = 0; i < pool.length; i++) {
        const w = pool[i];
        const wHead = w[0];
        const wTail = w[w.length - 1];
        if (wHead === tail) {
          chain = chain.concat(w.slice(1));
        } else if (wTail === tail) {
          chain = chain.concat([...w].reverse().slice(1));
        } else if (wTail === head) {
          chain = w.slice(0, -1).concat(chain);
        } else if (wHead === head) {
          chain = [...w].reverse().slice(0, -1).concat(chain);
        } else {
          continue;
        }
        pool.splice(i, 1);
        progressed = true;
        break;
      }
    }

    if (chain.length >= 4 && chain[0] === chain[chain.length - 1]) {
      const pts: Vec2[] = [];
      for (let i = 0; i < chain.length - 1; i++) {
        const p = projectNode(chain[i]);
        if (p) pts.push(p);
      }
      if (pts.length >= 3) rings.push(pts);
    }
  }
  return rings;
}

export function parseOsmXml(
  xmlText: string,
  originOverride?: { lat: number; lon: number }
): ParsedOsmWorld {
  const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error(`Invalid .osm XML: ${parseErr.textContent?.slice(0, 140)}`);
  }

  // 1. Collect raw nodes & determine origin
  const rawNodes = new Map<string, { lat: number; lon: number; el: Element }>();
  const nodeEls = doc.getElementsByTagName('node');
  let sumLat = 0;
  let sumLon = 0;
  let count = 0;

  for (let i = 0; i < nodeEls.length; i++) {
    const el = nodeEls[i];
    const id = el.getAttribute('id');
    const lat = Number(el.getAttribute('lat'));
    const lon = Number(el.getAttribute('lon'));
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    rawNodes.set(id, { lat, lon, el });
    sumLat += lat;
    sumLon += lon;
    count++;
  }

  const boundsEl = doc.getElementsByTagName('bounds')[0];
  const origin = originOverride ?? (boundsEl
    ? {
        lat: (Number(boundsEl.getAttribute('minlat')) + Number(boundsEl.getAttribute('maxlat'))) * 0.5,
        lon: (Number(boundsEl.getAttribute('minlon')) + Number(boundsEl.getAttribute('maxlon'))) * 0.5,
      }
    : { lat: sumLat / Math.max(1, count), lon: sumLon / Math.max(1, count) });

  const cosLat = Math.cos((origin.lat * Math.PI) / 180);
  const project = (lat: number, lon: number): Vec2 => [
    (((lon - origin.lon) * Math.PI) / 180) * R_EARTH * cosLat,
    -(((lat - origin.lat) * Math.PI) / 180) * R_EARTH, // +North -> -Z
  ];
  const projNodeCache = new Map<string, Vec2>();
  const projectNode = (id: string): Vec2 | null => {
    const hit = projNodeCache.get(id);
    if (hit) return hit;
    const rn = rawNodes.get(id);
    if (!rn) return null;
    const p = project(rn.lat, rn.lon);
    projNodeCache.set(id, p);
    return p;
  };

  const polygons: OsmPolygon[] = [];
  const lines: OsmLine[] = [];
  const points: OsmPoint[] = [];
  const excludedCounts = { buildings: 0, amenities: 0, droppedHighways: 0 };

  const classifyPolyKind = (tags: Record<string, string>): OsmPolygon['kind'] | null => {
    if (tags.landuse === 'forest') return 'forest';
    if (tags.natural === 'wood') return 'wood';
    if (tags.natural === 'scrub' || tags.natural === 'heath' || tags.landuse === 'meadow') return 'scrub';
    if (tags.natural === 'grassland' || tags.landuse === 'farmland' || tags.landuse === 'grass') return 'grassland';
    if (tags.natural === 'wetland' || tags.natural === 'marsh') return 'wetland';
    if (tags.natural === 'bare_rock' || tags.natural === 'scree' || tags.natural === 'rock') return 'rock';
    if (tags.natural === 'water' || tags.landuse === 'reservoir') return 'water';
    if (/^(residential|commercial|industrial|retail)$/.test(tags.landuse ?? '')) return 'clear_zone';
    return null;
  };

  // 2. Parse tagged point nodes (trees, explicit signs, peaks, fords)
  for (const [id, rn] of rawNodes) {
    if (!rn.el.getElementsByTagName('tag').length) continue;
    const tags = readTags(rn.el);
    if (tags.building || tags['building:part']) { excludedCounts.buildings++; continue; }
    if (tags.amenity || tags.shop) { excludedCounts.amenities++; continue; }

    const p = projectNode(id);
    if (!p) continue;

    if (tags.natural === 'tree') {
      points.push({ id, kind: 'tree', x: p[0], z: p[1], leafType: parseLeafType(tags, 'broadleaved') });
    } else if (tags.natural === 'peak') {
      points.push({ id, kind: 'peak', x: p[0], z: p[1], name: tags.name, ele: Number(tags.ele) || undefined });
    } else if (tags.highway === 'ford' || tags.ford === 'yes') {
      points.push({ id, kind: 'ford', x: p[0], z: p[1], name: tags.name });
    } else if (tags.highway === 'give_way') {
      points.push({ id, kind: 'give_way', x: p[0], z: p[1], directionDeg: parseDirectionDeg(tags.direction) });
    } else if (tags.highway === 'stop') {
      points.push({ id, kind: 'stop', x: p[0], z: p[1], directionDeg: parseDirectionDeg(tags.direction) });
    }

    // Parse traffic_sign, :forward, :backward (semicolon = multiple plates on one post)
    const signEntries: Array<{ raw: string; rel?: 'forward' | 'backward' }> = [];
    if (tags.traffic_sign) signEntries.push({ raw: tags.traffic_sign });
    if (tags['traffic_sign:forward']) signEntries.push({ raw: tags['traffic_sign:forward'], rel: 'forward' });
    if (tags['traffic_sign:backward']) signEntries.push({ raw: tags['traffic_sign:backward'], rel: 'backward' });

    for (const entry of signEntries) {
      for (const code of entry.raw.split(';')) {
        const clean = code.trim();
        if (!clean) continue;
        points.push({
          id: `${id}:${clean}`,
          kind: 'traffic_sign',
          x: p[0],
          z: p[1],
          signCode: clean,
          directionDeg: parseDirectionDeg(tags.direction),
          relativeDir:
            entry.rel ??
            (tags['traffic_sign:direction'] === 'backward'
              ? 'backward'
              : tags['traffic_sign:direction'] === 'forward'
                ? 'forward'
                : undefined),
        });
      }
    }
  }

  // 3. Parse ways (index nodeIds for multipolygon relation stitching)
  const wayNodeMap = new Map<string, string[]>();
  const wayEls = doc.getElementsByTagName('way');

  for (let i = 0; i < wayEls.length; i++) {
    const el = wayEls[i];
    const id = el.getAttribute('id');
    if (!id) continue;

    const ndEls = el.getElementsByTagName('nd');
    const nodeIds: string[] = [];
    for (let j = 0; j < ndEls.length; j++) {
      const ref = ndEls[j].getAttribute('ref');
      if (ref) nodeIds.push(ref);
    }
    wayNodeMap.set(id, nodeIds);
    if (nodeIds.length < 2) continue;

    const tags = readTags(el);
    if (tags.building || tags['building:part']) { excludedCounts.buildings++; continue; }
    if (tags.amenity || tags.shop || /^(hotel|guest_house|chalet)$/.test(tags.tourism ?? '')) {
      excludedCounts.amenities++;
      continue;
    }

    const isClosed = nodeIds.length >= 4 && nodeIds[0] === nodeIds[nodeIds.length - 1];
    const pts: Vec2[] = [];
    for (const nid of nodeIds) {
      const p = projectNode(nid);
      if (p) pts.push(p);
    }
    if (pts.length < 2) continue;

    if (tags.highway) {
      if (DROPPED_HIGHWAYS.has(tags.highway)) { excludedCounts.droppedHighways++; continue; }
      if (DRIVABLE_HIGHWAYS.has(tags.highway)) {
        lines.push({
          id, kind: 'road', name: tags.name, ref: tags.ref, highway: tags.highway,
          surface: classifySurface(tags), tracktype: tags.tracktype,
          isBridge: tags.bridge === 'yes' || tags.bridge === 'viaduct',
          isFord: tags.ford === 'yes' || tags.highway === 'ford',
          points: pts, nodeIds,
        });
      }
      continue;
    }

    if (isClosed) {
      const polyKind = classifyPolyKind(tags);
      if (polyKind) {
        const outer = pts.slice(0, -1);
        polygons.push({
          id, kind: polyKind,
          leafType: parseLeafType(tags, polyKind === 'forest' ? 'needleleaved' : 'broadleaved'),
          name: tags.name, outer, holes: [], bounds: ringBounds(outer),
        });
        continue;
      }
    }

    if (tags.natural === 'tree_row') {
      lines.push({ id, kind: 'tree_row', leafType: parseLeafType(tags, 'broadleaved'), points: pts, nodeIds });
    } else if (/^(river|stream|canal)$/.test(tags.waterway ?? '')) {
      lines.push({ id, kind: 'waterway', name: tags.name, points: pts, nodeIds });
    } else if (tags.natural === 'cliff') {
      lines.push({ id, kind: 'cliff', points: pts, nodeIds });
    } else if (tags.barrier === 'guard_rail') {
      lines.push({ id, kind: 'guard_rail', points: pts, nodeIds });
    } else if (tags.barrier === 'fence' || tags.barrier === 'wall') {
      lines.push({ id, kind: 'fence', points: pts, nodeIds });
    }
  }

  // 4. Parse multipolygon relations (essential for large Hogsback forest/wood areas)
  const relEls = doc.getElementsByTagName('relation');
  for (let i = 0; i < relEls.length; i++) {
    const el = relEls[i];
    const id = el.getAttribute('id') ?? `rel-${i}`;
    const tags = readTags(el);
    if (tags.type !== 'multipolygon') continue;
    if (tags.building || tags['building:part']) { excludedCounts.buildings++; continue; }

    const polyKind = classifyPolyKind(tags);
    if (!polyKind) continue;

    const outerFrags: string[][] = [];
    const innerFrags: string[][] = [];
    const memEls = el.getElementsByTagName('member');
    for (let j = 0; j < memEls.length; j++) {
      if (memEls[j].getAttribute('type') !== 'way') continue;
      const ref = memEls[j].getAttribute('ref');
      const role = memEls[j].getAttribute('role') ?? 'outer';
      const nodes = ref ? wayNodeMap.get(ref) : undefined;
      if (!nodes) continue;
      if (role === 'inner') innerFrags.push(nodes);
      else outerFrags.push(nodes);
    }

    const outers = stitchWayRings(outerFrags, projectNode);
    const inners = stitchWayRings(innerFrags, projectNode);
    outers.forEach((outer, idx) => {
      const b = ringBounds(outer);
      const matchedHoles = inners.filter((h) => {
        const [hx, hz] = h[0];
        return hx >= b[0] && hx <= b[2] && hz >= b[1] && hz <= b[3];
      });
      polygons.push({
        id: `${id}:${idx}`, kind: polyKind,
        leafType: parseLeafType(tags, polyKind === 'forest' ? 'needleleaved' : 'broadleaved'),
        name: tags.name, outer, holes: matchedHoles, bounds: b,
      });
    });
  }

  return { origin, polygons, lines, points, excludedCounts };
}
