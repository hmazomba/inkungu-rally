#!/usr/bin/env python3
"""
Extracts a compact, zero-runtime-dependency TypeScript road-graph + landcover + hydrology
dataset from map_data/hogsback.gpkg for the 2-Point OSM Rally Race Builder.

Hard-excludes all building=* and residential polygons.
Uses only Python stdlib (sqlite3, struct, math, json, re).
"""

import json
import math
import os
import re
import sqlite3
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GPKG_CANDIDATES = [
    os.path.join(ROOT, 'map_data', 'hogsback.gpkg'),
    os.path.join(ROOT, 'hogsback.gpkg'),
]
OUT_TS = os.path.join(ROOT, 'lib', 'rally', 'hogsbackGraphData.ts')

# Hogsback / R345 / Tyhume corridor (rich gravel, forestry tracks, tarmac, rivers, forests)
MIN_LON, MAX_LON = 26.84, 26.99
MIN_LAT, MAX_LAT = -32.70, -32.55

ORIGIN_LON = 26.920
ORIGIN_LAT = -32.615
METERS_PER_DEG_LAT = 110900.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))

SNAP_TOL_M = 4.5


def to_xz(lon, lat):
    """Three.js world space: X = East, Z = -North relative to Hogsback origin."""
    x = (lon - ORIGIN_LON) * METERS_PER_DEG_LON
    z = -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT
    return (round(x, 1), round(z, 1))


def parse_gpkg_wkb(blob):
    if not blob or blob[:2] != b'GP':
        return None
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    offset = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_type, 0)
    wkb = blob[offset:]
    if len(wkb) < 5:
        return None

    def read_geom(buf, pos):
        if pos + 5 > len(buf):
            return None, pos
        endian = '<' if buf[pos] == 1 else '>'
        gtype = struct.unpack(endian + 'I', buf[pos + 1 : pos + 5])[0] % 1000
        pos += 5
        if gtype == 1:  # Point
            if pos + 16 > len(buf):
                return None, pos
            return ('Point', struct.unpack(endian + 'dd', buf[pos : pos + 16])), pos + 16
        if gtype == 2:  # LineString
            n = struct.unpack(endian + 'I', buf[pos : pos + 4])[0]
            pos += 4
            pts = []
            for _ in range(n):
                if pos + 16 > len(buf):
                    break
                pts.append(struct.unpack(endian + 'dd', buf[pos : pos + 16]))
                pos += 16
            return ('LineString', pts), pos
        if gtype == 3:  # Polygon
            n_rings = struct.unpack(endian + 'I', buf[pos : pos + 4])[0]
            pos += 4
            rings = []
            for _ in range(n_rings):
                n_pts = struct.unpack(endian + 'I', buf[pos : pos + 4])[0]
                pos += 4
                ring = []
                for _ in range(n_pts):
                    if pos + 16 > len(buf):
                        break
                    ring.append(struct.unpack(endian + 'dd', buf[pos : pos + 16]))
                    pos += 16
                if len(ring) >= 4:
                    rings.append(ring)
            return ('Polygon', rings), pos
        if gtype in (5, 6):  # MultiLineString, MultiPolygon
            n_geoms = struct.unpack(endian + 'I', buf[pos : pos + 4])[0]
            pos += 4
            items = []
            for _ in range(n_geoms):
                g, pos = read_geom(buf, pos)
                if g:
                    items.append(g)
            return ('MultiLineString' if gtype == 5 else 'MultiPolygon', items), pos
        return None, pos

    geom, _ = read_geom(wkb, 0)
    return geom


def parse_env(blob):
    if not blob or blob[:2] != b'GP':
        return None
    et = (blob[3] >> 1) & 0x07
    if et >= 1 and len(blob) >= 40:
        return struct.unpack('<dddd', blob[8:40])
    return None


def rdp_simplify(pts, eps):
    if len(pts) <= 2:
        return pts
    ax, az = pts[0]
    bx, bz = pts[-1]
    dx, dz = bx - ax, bz - az
    denom = math.hypot(dx, dz)
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        px, pz = pts[i]
        if denom < 1e-9:
            d = math.hypot(px - ax, pz - az)
        else:
            d = abs(dz * px - dx * pz + bx * az - bz * ax) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = rdp_simplify(pts[: idx + 1], eps)
        right = rdp_simplify(pts[idx:], eps)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def extract_tag(other_tags, key):
    if not other_tags:
        return None
    m = re.search(rf'"{re.escape(key)}"=>"([^"]+)"', other_tags)
    return m.group(1) if m else None


def classify_surface(highway, other_tags):
    raw_surf = (extract_tag(other_tags, 'surface') or '').lower()
    if raw_surf in ('asphalt', 'paved', 'concrete', 'tarmac', 'chipseal', 'bitumen'):
        return 'asphalt'
    if raw_surf in ('gravel', 'fine_gravel', 'compacted', 'pebblestone'):
        return 'gravel'
    if raw_surf in ('mud', 'wet_mud', 'sand'):
        return 'wet_mud'
    if raw_surf in ('dirt', 'earth', 'ground', 'grass', 'unpaved'):
        if highway in ('secondary', 'tertiary'):
            return 'gravel'
        return 'soil'
    # Highway-based fallback when surface tag absent
    if highway in ('primary', 'secondary'):
        return 'asphalt'
    if highway == 'tertiary':
        return 'gravel'
    return 'soil'


def synthesize_elevation_m(x, z):
    """
    Smooth analytic Amathole/Hogsback elevation field (meters ASL) matching
    Tyhume valley (~880m south) rising up Hogsback Pass to plateau (~1260-1390m north-east).
    """
    north = -z
    east = x
    # Climb from south valley (z=+9000 -> ~860m) to Hogsback plateau (z=-1500 -> ~1260m)
    t = max(0.0, min(1.0, (north + 8500.0) / 11500.0))
    climb = t * t * (3.0 - 2.0 * t) * 410.0
    ridge = (
        math.sin(east * 0.00055 + 0.4) * 58.0
        + math.cos(north * 0.00068 - 0.3) * 46.0
        + math.sin((east - north) * 0.0011) * 24.0
    )
    # Valley dip near Tyhume channel running roughly east-west at south edge
    valley_dip = -45.0 * math.exp(-((north + 6200.0) / 2800.0) ** 2)
    return round(875.0 + climb + ridge + valley_dip, 1)


def seg_intersect(a, b, c, d):
    def cross(u, v):
        return u[0] * v[1] - u[1] * v[0]

    r = (b[0] - a[0], b[1] - a[1])
    s = (d[0] - c[0], d[1] - c[1])
    denom = cross(r, s)
    if abs(denom) < 1e-9:
        return None
    qp = (c[0] - a[0], c[1] - a[1])
    t = cross(qp, s) / denom
    u = cross(qp, r) / denom
    if 0.02 <= t <= 0.98 and 0.0 <= u <= 1.0:
        return (round(a[0] + t * r[0], 1), round(a[1] + t * r[1], 1))
    return None


def main():
    gpkg = next((p for p in GPKG_CANDIDATES if os.path.exists(p)), None)
    if not gpkg:
        raise SystemExit('Could not find hogsback.gpkg')

    conn = sqlite3.connect(gpkg)
    cur = conn.cursor()

    # 1. Extract hydrology lines first (river/stream/drain) for ford detection & map backdrop
    waterways = []
    for osm_id, ww, name, geom in cur.execute(
        "SELECT osm_id, waterway, name, geom FROM lines WHERE waterway IN ('river','stream','drain','dam') AND geom IS NOT NULL"
    ).fetchall():
        env = parse_env(geom)
        if not env or env[1] < MIN_LON or env[0] > MAX_LON or env[3] < MIN_LAT or env[2] > MAX_LAT:
            continue
        parsed = parse_gpkg_wkb(geom)
        if not parsed or parsed[0] != 'LineString' or len(parsed[1]) < 2:
            continue
        pts = [to_xz(lon, lat) for lon, lat in parsed[1]]
        simp = rdp_simplify(pts, 18.0)
        if len(simp) >= 2:
            waterways.append({
                'id': str(osm_id),
                'kind': ww,
                'name': name or '',
                'pts': [[p[0], p[1]] for p in simp],
            })

    # 2. Extract landcover + water multipolygons (HARD-EXCLUDE buildings & residential)
    landcover = []
    water_polys = []
    excluded_buildings = 0
    for nat, lu, bld, geom in cur.execute(
        'SELECT "natural", landuse, building, geom FROM multipolygons WHERE geom IS NOT NULL'
    ).fetchall():
        env = parse_env(geom)
        if not env or env[1] < MIN_LON or env[0] > MAX_LON or env[3] < MIN_LAT or env[2] > MAX_LAT:
            continue
        if bld or lu == 'residential':
            excluded_buildings += 1
            continue
        kind = None
        if nat == 'water' or lu == 'reservoir':
            kind = 'water'
        elif lu == 'forest':
            kind = 'forest'
        elif nat == 'wood':
            kind = 'wood'
        elif nat == 'scrub':
            kind = 'scrub'
        elif nat == 'wetland':
            kind = 'wetland'
        elif nat == 'cliff':
            kind = 'cliff'
        elif lu in ('grass', 'meadow', 'farmland', 'orchard'):
            kind = 'grassland'
        if not kind:
            continue

        parsed = parse_gpkg_wkb(geom)
        if not parsed:
            continue
        rings = []
        if parsed[0] == 'Polygon' and parsed[1]:
            rings = [parsed[1][0]]
        elif parsed[0] == 'MultiPolygon':
            for sub in parsed[1]:
                if sub[0] == 'Polygon' and sub[1]:
                    rings.append(sub[1][0])

        for ring in rings:
            local = [to_xz(lon, lat) for lon, lat in ring]
            simp = rdp_simplify(local, 28.0 if kind != 'water' else 14.0)
            if len(simp) >= 4:
                entry = {'kind': kind, 'ring': [[p[0], p[1]] for p in simp]}
                if kind == 'water':
                    water_polys.append(entry['ring'])
                else:
                    landcover.append(entry)

    # 3. Extract drivable highway lines (secondary, tertiary, track, service, residential lanes)
    raw_ways = []
    for osm_id, hw, name, other, geom in cur.execute(
        "SELECT osm_id, highway, name, other_tags, geom FROM lines "
        "WHERE highway IN ('primary','secondary','tertiary','unclassified','track','service','residential') AND geom IS NOT NULL"
    ).fetchall():
        env = parse_env(geom)
        if not env or env[1] < MIN_LON or env[0] > MAX_LON or env[3] < MIN_LAT or env[2] > MAX_LAT:
            continue
        parsed = parse_gpkg_wkb(geom)
        if not parsed or parsed[0] != 'LineString' or len(parsed[1]) < 2:
            continue
        # Clip loosely to corridor padded by 0.02 deg so routes don't fly off map
        pts_xz = [to_xz(lon, lat) for lon, lat in parsed[1]]
        pts_xz = rdp_simplify(pts_xz, 3.0)
        if len(pts_xz) < 2:
            continue
        length = sum(math.hypot(pts_xz[i + 1][0] - pts_xz[i][0], pts_xz[i + 1][1] - pts_xz[i][1]) for i in range(len(pts_xz) - 1))
        if length < 12.0:
            continue
        surface = classify_surface(hw, other)
        ref = extract_tag(other, 'ref') or ''
        raw_ways.append({
            'osmId': str(osm_id),
            'highway': hw,
            'name': name or ref or '',
            'surface': surface,
            'pts': pts_xz,
        })

    # 4. Build snapped graph nodes (grid hash within SNAP_TOL_M)
    nodes = []
    node_grid = {}
    cell_size = SNAP_TOL_M

    def get_or_add_node(x, z):
        cx, cz = int(math.floor(x / cell_size)), int(math.floor(z / cell_size))
        best_id = -1
        best_d2 = SNAP_TOL_M * SNAP_TOL_M
        for gx in (cx - 1, cx, cx + 1):
            for gz in (cz - 1, cz, cz + 1):
                for nid in node_grid.get((gx, gz), ()):
                    nx, nz, _ = nodes[nid]
                    d2 = (nx - x) ** 2 + (nz - z) ** 2
                    if d2 <= best_d2:
                        best_d2 = d2
                        best_id = nid
        if best_id >= 0:
            return best_id
        nid = len(nodes)
        nodes.append([round(x, 1), round(z, 1), synthesize_elevation_m(x, z)])
        node_grid.setdefault((cx, cz), []).append(nid)
        return nid

    # First register shared interior vertices AND snap T-junction endpoints onto nearby segments (<= 8.5m)
    raw_split_map = {i: {0, len(raw_ways[i]['pts']) - 1} for i in range(len(raw_ways))}
    pt_counts = {}
    for w in raw_ways:
        for i, p in enumerate(w['pts']):
            key = (int(round(p[0] / 4.0)), int(round(p[1] / 4.0)))
            pt_counts[key] = pt_counts.get(key, 0) + (2 if i in (0, len(w['pts']) - 1) else 1)

    for wi, w in enumerate(raw_ways):
        for i in range(1, len(w['pts']) - 1):
            p = w['pts'][i]
            key = (int(round(p[0] / 4.0)), int(round(p[1] / 4.0)))
            if pt_counts.get(key, 0) >= 2:
                raw_split_map[wi].add(i)

    # Spatial index of segments for fast endpoint-to-segment T-junction snapping
    seg_buckets = {}
    SEG_CELL = 40.0
    for wi, w in enumerate(raw_ways):
        pts = w['pts']
        for si in range(len(pts) - 1):
            ax, az = pts[si]
            bx, bz = pts[si + 1]
            x0 = int(math.floor((min(ax, bx) - 10.0) / SEG_CELL))
            x1 = int(math.floor((max(ax, bx) + 10.0) / SEG_CELL))
            z0 = int(math.floor((min(az, bz) - 10.0) / SEG_CELL))
            z1 = int(math.floor((max(az, bz) + 10.0) / SEG_CELL))
            for gx in range(x0, x1 + 1):
                for gz in range(z0, z1 + 1):
                    seg_buckets.setdefault((gx, gz), []).append((wi, si))

    # Snap dangling endpoints onto the closest interior point of another way within 8.5m
    TJUNC_TOL_SQ = 8.5 * 8.5
    pending_inserts = {}  # (wi, si) -> (t, x, z)
    for wi, w in enumerate(raw_ways):
        for end_idx in (0, len(w['pts']) - 1):
            px, pz = w['pts'][end_idx]
            gx, gz = int(math.floor(px / SEG_CELL)), int(math.floor(pz / SEG_CELL))
            best = None
            for twi, tsi in seg_buckets.get((gx, gz), ()):
                if twi == wi:
                    continue
                ax, az = raw_ways[twi]['pts'][tsi]
                bx, bz = raw_ways[twi]['pts'][tsi + 1]
                dx, dz = bx - ax, bz - az
                l2 = dx * dx + dz * dz
                if l2 < 1e-4:
                    continue
                t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
                qx, qz = ax + t * dx, az + t * dz
                d2 = (px - qx) ** 2 + (pz - qz) ** 2
                if d2 <= TJUNC_TOL_SQ and (best is None or d2 < best[0]):
                    best = (d2, twi, tsi, t, qx, qz)
            if best:
                _, twi, tsi, t, qx, qz = best
                w['pts'][end_idx] = (round(qx, 1), round(qz, 1))
                if 0.05 < t < 0.95:
                    pending_inserts.setdefault((twi, tsi), []).append((t, round(qx, 1), round(qz, 1)))
                else:
                    raw_split_map[twi].add(tsi if t <= 0.05 else tsi + 1)

    # Apply pending interior splits cleanly
    for wi, w in enumerate(raw_ways):
        new_pts = []
        new_splits = set()
        orig_splits = raw_split_map[wi]
        for si in range(len(w['pts']) - 1):
            if si in orig_splits:
                new_splits.add(len(new_pts))
            new_pts.append(w['pts'][si])
            ins = pending_inserts.get((wi, si))
            if ins:
                for _, qx, qz in sorted(ins, key=lambda item: item[0]):
                    new_splits.add(len(new_pts))
                    new_pts.append((qx, qz))
        new_splits.add(len(new_pts))
        new_pts.append(w['pts'][-1])
        w['pts'] = new_pts
        raw_split_map[wi] = new_splits

    edges = []
    water_segs = []
    for ww in waterways:
        for i in range(len(ww['pts']) - 1):
            water_segs.append((ww['pts'][i], ww['pts'][i + 1]))

    def build_edge(from_nid, to_nid, pts, way):
        if from_nid == to_nid and len(pts) < 4:
            return
        length = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
        if length < 10.0:
            return
        # Corner density per 100m (count direction changes >= 18 deg)
        turns = 0
        for i in range(1, len(pts) - 1):
            v1x, v1z = pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]
            v2x, v2z = pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]
            l1, l2 = math.hypot(v1x, v1z), math.hypot(v2x, v2z)
            if l1 > 2.0 and l2 > 2.0:
                cos_a = max(-1.0, min(1.0, (v1x * v2x + v1z * v2z) / (l1 * l2)))
                if math.degrees(math.acos(cos_a)) >= 18.0:
                    turns += 1
        corner_density = round(turns / max(0.5, length / 100.0), 2)

        # Real waterway ford intersections
        fords = []
        for i in range(len(pts) - 1):
            a, b = pts[i], pts[i + 1]
            abx0, abx1 = min(a[0], b[0]) - 2, max(a[0], b[0]) + 2
            abz0, abz1 = min(a[1], b[1]) - 2, max(a[1], b[1]) + 2
            for wa, wb in water_segs:
                if max(wa[0], wb[0]) < abx0 or min(wa[0], wb[0]) > abx1:
                    continue
                if max(wa[1], wb[1]) < abz0 or min(wa[1], wb[1]) > abz1:
                    continue
                hit = seg_intersect(a, b, wa, wb)
                if hit:
                    fords.append([hit[0], hit[1]])

        elev_a = nodes[from_nid][2]
        elev_b = nodes[to_nid][2]
        edges.append({
            'id': len(edges),
            'osmId': way['osmId'],
            'a': from_nid,
            'b': to_nid,
            'highway': way['highway'],
            'name': way['name'],
            'surface': way['surface'],
            'len': round(length, 1),
            'elevDelta': round(elev_b - elev_a, 1),
            'cornerDensity': corner_density,
            'fords': fords[:3],
            'pts': [[round(p[0], 1), round(p[1], 1)] for p in pts],
        })

    for wi, way in enumerate(raw_ways):
        pts = way['pts']
        split_indices = sorted(raw_split_map[wi])
        for s_idx in range(len(split_indices) - 1):
            i0 = split_indices[s_idx]
            i1 = split_indices[s_idx + 1]
            sub = pts[i0 : i1 + 1]
            if len(sub) < 2:
                continue
            na = get_or_add_node(sub[0][0], sub[0][1])
            nb = get_or_add_node(sub[-1][0], sub[-1][1])
            sub[0] = (nodes[na][0], nodes[na][1])
            sub[-1] = (nodes[nb][0], nodes[nb][1])
            build_edge(na, nb, sub, way)

    # 5. Keep largest connected component so every pair of pins routes cleanly
    adj = {}
    for e in edges:
        adj.setdefault(e['a'], []).append(e['b'])
        adj.setdefault(e['b'], []).append(e['a'])
    seen = set()
    components = []
    for nid in range(len(nodes)):
        if nid in seen or nid not in adj:
            continue
        stack = [nid]
        comp = set([nid])
        seen.add(nid)
        while stack:
            cur_n = stack.pop()
            for nxt in adj.get(cur_n, ()):
                if nxt not in seen:
                    seen.add(nxt)
                    comp.add(nxt)
                    stack.append(nxt)
        components.append(comp)
    components.sort(key=len, reverse=True)
    main_comp = components[0] if components else set()

    # Remap node IDs to compact indices for the main connected component
    kept_edges_raw = [e for e in edges if e['a'] in main_comp and e['b'] in main_comp]
    old_to_new = {}
    compact_nodes = []
    for e in kept_edges_raw:
        for old_n in (e['a'], e['b']):
            if old_n not in old_to_new:
                old_to_new[old_n] = len(compact_nodes)
                compact_nodes.append(nodes[old_n])
    compact_edges = []
    for i, e in enumerate(kept_edges_raw):
        compact_edges.append({
            'id': i,
            'a': old_to_new[e['a']],
            'b': old_to_new[e['b']],
            'highway': e['highway'],
            'name': e['name'],
            'surface': e['surface'],
            'len': e['len'],
            'elevDelta': e['elevDelta'],
            'cornerDensity': e['cornerDensity'],
            'fords': e['fords'],
            'pts': e['pts'],
        })

    # Compute XZ bounds of road graph
    all_x = [n[0] for n in compact_nodes]
    all_z = [n[1] for n in compact_nodes]
    bounds = {
        'minX': round(min(all_x), 1),
        'maxX': round(max(all_x), 1),
        'minZ': round(min(all_z), 1),
        'maxZ': round(max(all_z), 1),
    }

    ford_count = sum(len(e['fords']) for e in compact_edges)
    surf_counts = {}
    for e in compact_edges:
        surf_counts[e['surface']] = surf_counts.get(e['surface'], 0) + 1

    ts = f"""// AUTO-GENERATED by scripts/extract-hogsback-graph.py from map_data/hogsback.gpkg
// Hard-excludes all building=* and residential polygons.
// World coordinates: X = East (m), Z = -North (m), origin = ({ORIGIN_LON}, {ORIGIN_LAT}).

export type GraphSurface = 'asphalt' | 'gravel' | 'soil' | 'wet_mud';
export type LandcoverKind = 'forest' | 'wood' | 'scrub' | 'wetland' | 'cliff' | 'grassland';

export interface GraphNode {{
  x: number;
  z: number;
  elevM: number;
}}

export interface GraphEdge {{
  id: number;
  a: number;
  b: number;
  highway: string;
  name: string;
  surface: GraphSurface;
  len: number;
  elevDelta: number;
  cornerDensity: number;
  fords: readonly (readonly [number, number])[];
  pts: readonly (readonly [number, number])[];
}}

export interface LandcoverPoly {{
  kind: LandcoverKind;
  ring: readonly (readonly [number, number])[];
}}

export interface WaterwayLine {{
  id: string;
  kind: string;
  name: string;
  pts: readonly (readonly [number, number])[];
}}

export const HOGSBACK_GRAPH_META = {{
  originLon: {ORIGIN_LON},
  originLat: {ORIGIN_LAT},
  nodeCount: {len(compact_nodes)},
  edgeCount: {len(compact_edges)},
  landcoverCount: {len(landcover)},
  waterPolyCount: {len(water_polys)},
  waterwayCount: {len(waterways)},
  fordIntersectionCount: {ford_count},
  excludedBuildingOrResidentialPolys: {excluded_buildings},
  surfaceEdgeCounts: {json.dumps(surf_counts)},
  boundsXZ: {json.dumps(bounds)},
}} as const;

export const HOGSBACK_GRAPH_NODES: readonly GraphNode[] = {json.dumps([
    {'x': n[0], 'z': n[1], 'elevM': n[2]} for n in compact_nodes
])};

export const HOGSBACK_GRAPH_EDGES: readonly GraphEdge[] = {json.dumps(compact_edges)};

export const HOGSBACK_LANDCOVER_POLYS: readonly LandcoverPoly[] = {json.dumps(landcover)};

export const HOGSBACK_WATER_POLYS: readonly (readonly (readonly [number, number])[])[] = {json.dumps(water_polys)};

export const HOGSBACK_WATERWAYS: readonly WaterwayLine[] = {json.dumps(waterways)};
"""

    os.makedirs(os.path.dirname(OUT_TS), exist_ok=True)
    with open(OUT_TS, 'w', encoding='utf-8') as f:
        f.write(ts)

    print(
        f'Wrote {OUT_TS}: {len(compact_nodes)} nodes, {len(compact_edges)} edges '
        f'(from {len(edges)} raw, {len(components)} comps), {ford_count} fords, '
        f'{len(landcover)} landcover polys, {len(water_polys)} water polys, {len(waterways)} waterways, '
        f'excluded {excluded_buildings} building/residential polys, {os.path.getsize(OUT_TS)} bytes'
    )


if __name__ == '__main__':
    main()
