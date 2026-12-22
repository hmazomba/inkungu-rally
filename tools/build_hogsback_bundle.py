#!/usr/bin/env python3
"""
Schema-agnostic GeoPackage (.gpkg) -> HogsbackWorldBundle v2 preprocessor.

Supports BOTH:
  - GDAL OSM driver schema (points, lines, multilinestrings, multipolygons + hstore other_tags)
  - Flat QuickOSM / QGIS exported tables (arbitrary table names with tag columns)

Hard-excludes ALL building=*, building:part=*, amenity=*, shop=*,
tourism=hotel|guest_house|chalet, and addr:* footprints.
Converts landuse=residential|commercial|industrial|retail into clear_zone masks ONLY
(no buildings — just prevents dense pine forests from swallowing village lanes).

Outputs: public/data/hogsback-world-v2.json
Uses only Python stdlib (sqlite3, struct, math, json, re, os).
"""

import json
import math
import os
import re
import sqlite3
import struct
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_GPKG = os.path.join(ROOT, 'map_data', 'hogsback.gpkg')
OUT_JSON = os.path.join(ROOT, 'public', 'data', 'hogsback-world-v2.json')

# Rich Hogsback / Tyhume / Gaika's Kop / Menziesberg / Tor Doone corridor
MIN_LON, MAX_LON = 26.80, 27.04
MIN_LAT, MAX_LAT = -32.74, -32.50

ORIGIN_LON = 26.920
ORIGIN_LAT = -32.615
METERS_PER_DEG_LAT = 110900.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))

SNAP_TOL_M = 4.5
TJUNC_TOL_M = 8.5
SPATIAL_HASH_CELL_M = 250.0

DRIVABLE_HIGHWAYS = {
    'primary', 'secondary', 'tertiary', 'unclassified',
    'residential', 'track', 'service', 'living_street', 'ford',
    'primary_link', 'secondary_link', 'tertiary_link',
}

HSTORE_PAIR_RE = re.compile(r'"((?:\\.|[^"\\])*)"=>"((?:\\.|[^"\\])*)"')


def to_xz(lon, lat):
    """Local ENU meters projected into Three.js XZ (X=East, Z=-North)."""
    x = (lon - ORIGIN_LON) * METERS_PER_DEG_LON
    z = -(lat - ORIGIN_LAT) * METERS_PER_DEG_LAT
    return (round(x, 1), round(z, 1))


def in_bbox_lonlat(lon, lat):
    return MIN_LON <= lon <= MAX_LON and MIN_LAT <= lat <= MAX_LAT


def env_overlaps_bbox(env):
    if env is None:
        return True  # Fallback: inspect decoded geometry directly
    minx, maxx, miny, maxy = env
    return not (maxx < MIN_LON or minx > MAX_LON or maxy < MIN_LAT or miny > MAX_LAT)


def extract_osm_tags(row_dict):
    """
    Merges flat SQLite columns and GDAL hstore `other_tags` into a unified dict.
    Also normalizes keys like `other_tags` out so downstream classifiers stay schema-agnostic.
    """
    tags = {}
    other = row_dict.get('other_tags')
    if isinstance(other, str) and other:
        for k, v in HSTORE_PAIR_RE.findall(other):
            k_clean = k.replace('\\"', '"')
            v_clean = v.replace('\\"', '"')
            if v_clean != '':
                tags[k_clean] = v_clean

    for col, val in row_dict.items():
        if col in ('id', 'fid', 'geom', 'geometry', 'other_tags', 'z_order', 'osm_id', 'osm_way_id'):
            continue
        if val is None:
            continue
        s = str(val).strip()
        if not s:
            continue
        # Flat columns take precedence over hstore when both are present
        tags[col] = s
    return tags


def parse_gpkg_env(blob):
    if not blob or len(blob) < 8 or blob[:2] != b'GP':
        return None
    et = (blob[3] >> 1) & 0x07
    if et >= 1 and len(blob) >= 40:
        return struct.unpack('<dddd', blob[8:40])
    return None


def parse_gpkg_wkb(blob):
    if not blob or len(blob) < 8 or blob[:2] != b'GP':
        return None
    flags = blob[3]
    et = (flags >> 1) & 0x07
    offset = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(et, 0)
    wkb = blob[offset:]
    if len(wkb) < 5:
        return None

    def read_geom(buf, pos):
        if pos + 5 > len(buf):
            return None, pos
        endian = '<' if buf[pos] == 1 else '>'
        gtype_raw = struct.unpack(endian + 'I', buf[pos + 1: pos + 5])[0]
        has_z = (gtype_raw // 1000) in (1, 3) or bool(gtype_raw & 0x80000000)
        stride = 24 if has_z else 16
        gtype = (gtype_raw & 0x0FFFFFFF) % 1000
        pos += 5
        if gtype == 1:  # Point
            if pos + stride > len(buf):
                return None, pos
            xy = struct.unpack(endian + 'dd', buf[pos: pos + 16])
            return ('Point', xy), pos + stride
        if gtype == 2:  # LineString
            if pos + 4 > len(buf):
                return None, pos
            n = struct.unpack(endian + 'I', buf[pos: pos + 4])[0]
            pos += 4
            pts = []
            for _ in range(n):
                if pos + stride > len(buf):
                    break
                pts.append(struct.unpack(endian + 'dd', buf[pos: pos + 16]))
                pos += stride
            return ('LineString', pts), pos
        if gtype == 3:  # Polygon
            if pos + 4 > len(buf):
                return None, pos
            n_rings = struct.unpack(endian + 'I', buf[pos: pos + 4])[0]
            pos += 4
            rings = []
            for _ in range(n_rings):
                if pos + 4 > len(buf):
                    break
                n_pts = struct.unpack(endian + 'I', buf[pos: pos + 4])[0]
                pos += 4
                ring = []
                for _ in range(n_pts):
                    if pos + stride > len(buf):
                        break
                    ring.append(struct.unpack(endian + 'dd', buf[pos: pos + 16]))
                    pos += stride
                if len(ring) >= 4:
                    rings.append(ring)
            return ('Polygon', rings), pos
        if gtype in (5, 6, 7):  # MultiLineString, MultiPolygon, GeometryCollection
            if pos + 4 > len(buf):
                return None, pos
            n_geoms = struct.unpack(endian + 'I', buf[pos: pos + 4])[0]
            pos += 4
            items = []
            for _ in range(n_geoms):
                g, pos = read_geom(buf, pos)
                if g:
                    items.append(g)
            kind_name = {5: 'MultiLineString', 6: 'MultiPolygon', 7: 'GeometryCollection'}[gtype]
            return (kind_name, items), pos
        return None, pos

    geom, _ = read_geom(wkb, 0)
    return geom


def iter_atomic_geoms(geom):
    if not geom:
        return
    t, data = geom
    if t in ('Point', 'LineString', 'Polygon'):
        yield geom
    elif t in ('MultiLineString', 'MultiPolygon', 'GeometryCollection'):
        for item in data:
            yield from iter_atomic_geoms(item)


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
        d = math.hypot(px - ax, pz - az) if denom < 1e-9 else abs(dz * px - dx * pz + bx * az - bz * ax) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > eps:
        left = rdp_simplify(pts[:idx + 1], eps)
        right = rdp_simplify(pts[idx:], eps)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def ring_bbox(ring):
    xs = [p[0] for p in ring]
    zs = [p[1] for p in ring]
    return [round(min(xs), 1), round(min(zs), 1), round(max(xs), 1), round(max(zs), 1)]


def classify_surface(highway, tags):
    """surface -> tracktype -> highway fallback classifier."""
    raw_surf = (tags.get('surface') or '').lower()
    if raw_surf in ('asphalt', 'paved', 'concrete', 'tarmac', 'chipseal', 'bitumen', 'paving_stones'):
        return 'asphalt'
    if raw_surf in ('gravel', 'fine_gravel', 'compacted', 'pebblestone'):
        return 'gravel'
    if raw_surf in ('mud', 'wet_mud', 'sand'):
        return 'wet_mud'
    if raw_surf in ('dirt', 'earth', 'ground', 'grass', 'unpaved'):
        if highway in ('secondary', 'tertiary'):
            return 'gravel'
        return 'soil'

    tracktype = (tags.get('tracktype') or '').lower()
    if tracktype == 'grade1':
        return 'gravel'
    if tracktype in ('grade2', 'grade3'):
        return 'gravel' if highway in ('tertiary', 'unclassified') else 'soil'
    if tracktype in ('grade4', 'grade5', 'grade3-5'):
        return 'wet_mud' if '5' in tracktype else 'soil'

    if highway == 'ford':
        return 'wet_mud'
    if highway in ('primary', 'secondary', 'primary_link', 'secondary_link'):
        return 'asphalt'
    if highway in ('tertiary', 'tertiary_link', 'unclassified'):
        return 'gravel'
    return 'soil'


def synthesize_elevation_m(x, z):
    """Smooth analytic Amathole/Hogsback terrain elevation (m ASL)."""
    north = -z
    east = x
    t = max(0.0, min(1.0, (north + 8500.0) / 11500.0))
    climb = t * t * (3.0 - 2.0 * t) * 410.0
    ridge = (
        math.sin(east * 0.00055 + 0.4) * 58.0
        + math.cos(north * 0.00068 - 0.3) * 46.0
        + math.sin((east - north) * 0.0011) * 24.0
    )
    valley_dip = -45.0 * math.exp(-((north + 6200.0) / 2800.0) ** 2)
    return round(875.0 + climb + ridge + valley_dip, 1)


def is_excluded_building_or_amenity(tags):
    if tags.get('building') or tags.get('building:part'):
        return 'buildings'
    if tags.get('amenity') or tags.get('shop'):
        return 'amenities'
    tourism = (tags.get('tourism') or '').lower()
    if tourism in ('hotel', 'guest_house', 'chalet', 'hostel', 'motel', 'apartment'):
        return 'buildings'
    if any(k.startswith('addr:') for k in tags.keys()):
        return 'buildings'
    return None


def classify_biome_poly(tags):
    nat = (tags.get('natural') or '').lower()
    lu = (tags.get('landuse') or '').lower()
    if nat == 'water' or lu == 'reservoir':
        return 'water'
    if lu in ('residential', 'commercial', 'industrial', 'retail'):
        return 'clear_zone'
    if lu == 'forest':
        return 'forest_pine'
    if nat == 'wood':
        return 'wood_indigenous'
    if nat in ('scrub', 'heath') or lu == 'meadow':
        return 'scrub'
    if nat == 'grassland' or lu in ('farmland', 'grass', 'orchard'):
        return 'grassland'
    if nat in ('wetland', 'marsh'):
        return 'wetland'
    if nat in ('cliff', 'bare_rock', 'scree'):
        return 'rock_scree'
    return None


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
    if 0.01 <= t <= 0.99 and 0.0 <= u <= 1.0:
        return (round(a[0] + t * r[0], 1), round(a[1] + t * r[1], 1))
    return None


def build_spatial_hash(polys, cell_size=SPATIAL_HASH_CELL_M):
    grid = {}
    for idx, poly in enumerate(polys):
        minx, minz, maxx, maxz = poly['bbox']
        x0 = int(math.floor(minx / cell_size))
        x1 = int(math.floor(maxx / cell_size))
        z0 = int(math.floor(minz / cell_size))
        z1 = int(math.floor(maxz / cell_size))
        # Cap huge spans to avoid bloating JSON
        if (x1 - x0 + 1) * (z1 - z0 + 1) > 1200:
            continue
        for gx in range(x0, x1 + 1):
            for gz in range(z0, z1 + 1):
                key = f'{gx},{gz}'
                grid.setdefault(key, []).append(idx)
    return grid


def discover_feature_tables(cur):
    geom_map = {}
    try:
        for tname, gcol, gtype, srs in cur.execute(
            'SELECT table_name, column_name, geometry_type_name, srs_id FROM gpkg_geometry_columns'
        ).fetchall():
            geom_map[tname] = (gcol, gtype, srs)
    except sqlite3.Error:
        pass

    tables = []
    for (tname,) in cur.execute(
        "SELECT table_name FROM gpkg_contents WHERE data_type='features'"
    ).fetchall():
        gcol, gtype, srs = geom_map.get(tname, ('geom', 'GEOMETRY', 4326))
        cols = [r[1] for r in cur.execute(f'PRAGMA table_info("{tname}")').fetchall()]
        tables.append((tname, gcol, gtype, srs, cols))
    return tables


def main():
    gpkg_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_GPKG
    if not os.path.exists(gpkg_path):
        raise SystemExit(f'GeoPackage not found: {gpkg_path}')

    con = sqlite3.connect(gpkg_path)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    tables = discover_feature_tables(cur)

    excluded = {'buildings': 0, 'amenities': 0, 'droppedHighways': 0}
    raw_ways = []
    waterways = []
    cliffs = []
    barriers = []
    water_polys = []
    landcover = []
    pinned_trees = []
    tree_rows = []
    landmarks = []
    ford_points_osm = []
    seen_tables = []

    for tname, gcol, gtype, _srs, cols in tables:
        seen_tables.append(f'{tname}({gtype})')
        select_cols = ', '.join(f'"{c}"' for c in cols)
        for row in cur.execute(f'SELECT {select_cols} FROM "{tname}" WHERE "{gcol}" IS NOT NULL'):
            blob = row[gcol]
            if not env_overlaps_bbox(parse_gpkg_env(blob)):
                continue
            parsed = parse_gpkg_wkb(blob)
            if not parsed:
                continue

            row_dict = {c: row[c] for c in cols if c != gcol}
            tags = extract_osm_tags(row_dict)
            osm_id = str(row_dict.get('osm_id') or row_dict.get('osm_way_id') or row_dict.get('id') or '')

            excl = is_excluded_building_or_amenity(tags)
            if excl:
                excluded[excl] += 1
                continue

            for gt, gdata in iter_atomic_geoms(parsed):
                if gt == 'Point':
                    lon, lat = gdata
                    if not in_bbox_lonlat(lon, lat):
                        continue
                    x, z = to_xz(lon, lat)
                    nat = (tags.get('natural') or '').lower()
                    place = (tags.get('place') or '').lower()
                    bar = (tags.get('barrier') or '').lower()
                    if nat == 'tree':
                        pinned_trees.append({'x': x, 'z': z, 'name': tags.get('name', '')})
                    elif nat in ('peak', 'saddle') or place in ('locality', 'village', 'hamlet', 'town'):
                        ele_raw = tags.get('ele')
                        try:
                            ele_m = float(str(ele_raw).split()[0]) if ele_raw else synthesize_elevation_m(x, z)
                        except ValueError:
                            ele_m = synthesize_elevation_m(x, z)
                        landmarks.append({
                            'kind': nat if nat in ('peak', 'saddle') else 'locality',
                            'name': tags.get('name') or '',
                            'x': x,
                            'z': z,
                            'elevM': round(ele_m, 1),
                        })
                    elif tags.get('ford') == 'yes' or tags.get('highway') == 'ford':
                        ford_points_osm.append([x, z])
                    if bar in ('gate', 'fence', 'wall', 'guard_rail', 'hedge'):
                        barriers.append({'kind': bar, 'pts': [[x, z]]})

                elif gt == 'LineString':
                    if len(gdata) < 2:
                        continue
                    if not any(in_bbox_lonlat(lon, lat) for lon, lat in gdata):
                        continue
                    pts_xz = [to_xz(lon, lat) for lon, lat in gdata]
                    hw = (tags.get('highway') or '').lower()
                    ww = (tags.get('waterway') or '').lower()
                    nat = (tags.get('natural') or '').lower()
                    bar = (tags.get('barrier') or '').lower()

                    if ww in ('river', 'stream', 'canal', 'drain', 'dam', 'ditch', 'weir'):
                        simp = rdp_simplify(pts_xz, 14.0)
                        if len(simp) >= 2:
                            waterways.append({
                                'id': osm_id,
                                'kind': ww,
                                'name': tags.get('name') or '',
                                'pts': [[p[0], p[1]] for p in simp],
                            })

                    if nat in ('cliff', 'ridge'):
                        simp = rdp_simplify(pts_xz, 8.0)
                        if len(simp) >= 2:
                            cliffs.append({
                                'kind': nat,
                                'name': tags.get('name') or '',
                                'pts': [[p[0], p[1]] for p in simp],
                            })

                    if nat == 'tree_row':
                        simp = rdp_simplify(pts_xz, 6.0)
                        if len(simp) >= 2:
                            tree_rows.append({'pts': [[p[0], p[1]] for p in simp]})

                    if bar in ('fence', 'wall', 'guard_rail', 'hedge', 'gate'):
                        simp = rdp_simplify(pts_xz, 4.0)
                        if len(simp) >= 2:
                            barriers.append({'kind': bar, 'pts': [[p[0], p[1]] for p in simp]})

                    if hw:
                        if hw not in DRIVABLE_HIGHWAYS:
                            excluded['droppedHighways'] += 1
                            continue
                        simp = rdp_simplify(pts_xz, 3.0)
                        if len(simp) < 2:
                            continue
                        length = sum(
                            math.hypot(simp[i + 1][0] - simp[i][0], simp[i + 1][1] - simp[i][1])
                            for i in range(len(simp) - 1)
                        )
                        if length < 12.0:
                            continue
                        is_bridge = (tags.get('bridge') or '').lower() in ('yes', '1', 'true', 'viaduct', 'boardwalk')
                        is_ford = (tags.get('ford') or '').lower() in ('yes', '1', 'true', 'stepping_stones') or hw == 'ford'
                        ref = tags.get('ref') or ''
                        raw_ways.append({
                            'osmId': osm_id,
                            'highway': hw,
                            'name': tags.get('name') or '',
                            'ref': ref,
                            'surface': classify_surface(hw, tags),
                            'isBridge': is_bridge,
                            'isFord': is_ford,
                            'pts': simp,
                        })

                elif gt == 'Polygon':
                    if not gdata or len(gdata[0]) < 4:
                        continue
                    outer = gdata[0]
                    if not any(in_bbox_lonlat(lon, lat) for lon, lat in outer):
                        continue
                    ring_xz = [to_xz(lon, lat) for lon, lat in outer]
                    simp = rdp_simplify(ring_xz, 6.0)
                    if len(simp) < 4:
                        continue
                    if simp[0] != simp[-1]:
                        simp.append(simp[0])
                    pts_out = [[p[0], p[1]] for p in simp]
                    bbox = ring_bbox(pts_out)

                    bar = (tags.get('barrier') or '').lower()
                    if bar in ('fence', 'wall', 'guard_rail', 'hedge'):
                        barriers.append({'kind': bar, 'pts': pts_out})

                    bkind = classify_biome_poly(tags)
                    if bkind == 'water':
                        water_polys.append({'name': tags.get('name') or '', 'ring': pts_out, 'bbox': bbox})
                    elif bkind:
                        landcover.append({'kind': bkind, 'name': tags.get('name') or '', 'ring': pts_out, 'bbox': bbox})

    # ── Build snapped & T-junction-resolved drivable road graph ──
    nodes = []
    node_grid = {}

    def get_or_add_node(x, z):
        cx, cz = int(math.floor(x / SNAP_TOL_M)), int(math.floor(z / SNAP_TOL_M))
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

    TJUNC_TOL_SQ = TJUNC_TOL_M * TJUNC_TOL_M
    pending_inserts = {}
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

    water_segs = []
    for ww in waterways:
        for i in range(len(ww['pts']) - 1):
            water_segs.append((ww['pts'][i], ww['pts'][i + 1], ww['name'] or ww['kind'].title()))

    edges = []
    for wi, way in enumerate(raw_ways):
        pts = way['pts']
        split_indices = sorted(raw_split_map[wi])
        for s_idx in range(len(split_indices) - 1):
            i0, i1 = split_indices[s_idx], split_indices[s_idx + 1]
            sub = pts[i0: i1 + 1]
            if len(sub) < 2:
                continue
            na = get_or_add_node(sub[0][0], sub[0][1])
            nb = get_or_add_node(sub[-1][0], sub[-1][1])
            if na == nb and len(sub) < 4:
                continue
            sub[0] = (nodes[na][0], nodes[na][1])
            sub[-1] = (nodes[nb][0], nodes[nb][1])
            length = sum(math.hypot(sub[i + 1][0] - sub[i][0], sub[i + 1][1] - sub[i][1]) for i in range(len(sub) - 1))
            if length < 10.0:
                continue
            turns = 0
            for i in range(1, len(sub) - 1):
                v1x, v1z = sub[i][0] - sub[i - 1][0], sub[i][1] - sub[i - 1][1]
                v2x, v2z = sub[i + 1][0] - sub[i][0], sub[i + 1][1] - sub[i][1]
                l1, l2 = math.hypot(v1x, v1z), math.hypot(v2x, v2z)
                if l1 > 2.0 and l2 > 2.0:
                    cos_a = max(-1.0, min(1.0, (v1x * v2x + v1z * v2z) / (l1 * l2)))
                    if math.degrees(math.acos(cos_a)) >= 18.0:
                        turns += 1
            corner_density = round(turns / max(0.5, length / 100.0), 2)

            fords = []
            ford_names = []
            if not way['isBridge']:
                for i in range(len(sub) - 1):
                    a, b = sub[i], sub[i + 1]
                    abx0, abx1 = min(a[0], b[0]) - 2, max(a[0], b[0]) + 2
                    abz0, abz1 = min(a[1], b[1]) - 2, max(a[1], b[1]) + 2
                    for wa, wb, wname in water_segs:
                        if max(wa[0], wb[0]) < abx0 or min(wa[0], wb[0]) > abx1:
                            continue
                        if max(wa[1], wb[1]) < abz0 or min(wa[1], wb[1]) > abz1:
                            continue
                        hit = seg_intersect(a, b, wa, wb)
                        if hit:
                            fords.append([hit[0], hit[1]])
                            if wname and wname not in ford_names:
                                ford_names.append(wname)
                for fx, fz in ford_points_osm:
                    if any(math.hypot(p[0] - fx, p[1] - fz) < 18.0 for p in sub):
                        fords.append([fx, fz])

            elev_a, elev_b = nodes[na][2], nodes[nb][2]
            edges.append({
                'id': len(edges),
                'a': na,
                'b': nb,
                'highway': way['highway'],
                'name': way['name'] or way['ref'] or '',
                'ref': way['ref'],
                'surface': way['surface'],
                'len': round(length, 1),
                'elevDelta': round(elev_b - elev_a, 1),
                'cornerDensity': corner_density,
                'isBridge': way['isBridge'],
                'isFord': way['isFord'] or len(fords) > 0,
                'fordNames': ford_names[:2],
                'fords': fords[:4],
                'pts': [[round(p[0], 1), round(p[1], 1)] for p in sub],
            })

    # Keep largest connected component so every pair of pins routes cleanly
    adj = {}
    for e in edges:
        adj.setdefault(e['a'], []).append(e['b'])
        adj.setdefault(e['b'], []).append(e['a'])
    seen = set()
    comps = []
    for nid in range(len(nodes)):
        if nid in seen or nid not in adj:
            continue
        stack = [nid]
        comp = {nid}
        seen.add(nid)
        while stack:
            cn = stack.pop()
            for nxt in adj.get(cn, ()):
                if nxt not in seen:
                    seen.add(nxt)
                    comp.add(nxt)
                    stack.append(nxt)
        comps.append(comp)
    comps.sort(key=len, reverse=True)
    main_comp = comps[0] if comps else set()

    kept_edges_raw = [e for e in edges if e['a'] in main_comp and e['b'] in main_comp]
    old_to_new = {}
    compact_nodes = []
    for e in kept_edges_raw:
        for old_n in (e['a'], e['b']):
            if old_n not in old_to_new:
                old_to_new[old_n] = len(compact_nodes)
                n = nodes[old_n]
                compact_nodes.append({'x': n[0], 'z': n[1], 'elevM': n[2]})

    compact_edges = []
    for i, e in enumerate(kept_edges_raw):
        compact_edges.append({
            'id': i,
            'a': old_to_new[e['a']],
            'b': old_to_new[e['b']],
            'highway': e['highway'],
            'name': e['name'],
            'ref': e['ref'],
            'surface': e['surface'],
            'len': e['len'],
            'elevDelta': e['elevDelta'],
            'cornerDensity': e['cornerDensity'],
            'isBridge': e['isBridge'],
            'isFord': e['isFord'],
            'fordNames': e['fordNames'],
            'fords': e['fords'],
            'pts': e['pts'],
        })

    all_x = [n['x'] for n in compact_nodes]
    all_z = [n['z'] for n in compact_nodes]
    bounds = {
        'minX': round(min(all_x), 1),
        'maxX': round(max(all_x), 1),
        'minZ': round(min(all_z), 1),
        'maxZ': round(max(all_z), 1),
    }

    biome_hash = build_spatial_hash(landcover)
    water_hash = build_spatial_hash(water_polys)

    surf_counts = {}
    for e in compact_edges:
        surf_counts[e['surface']] = surf_counts.get(e['surface'], 0) + 1

    kind_counts = {}
    for poly in landcover:
        kind_counts[poly['kind']] = kind_counts.get(poly['kind'], 0) + 1

    detected_fords = sum(len(e['fords']) for e in compact_edges) + sum(1 for e in compact_edges if e['isFord'] and not e['fords'])
    detected_bridges = sum(1 for e in compact_edges if e['isBridge'])

    bundle = {
        'version': 2,
        'originLon': ORIGIN_LON,
        'originLat': ORIGIN_LAT,
        'sourceTables': seen_tables,
        'boundsXZ': bounds,
        'spatialCellM': SPATIAL_HASH_CELL_M,
        'excludedCounts': excluded,
        'stats': {
            'nodeCount': len(compact_nodes),
            'edgeCount': len(compact_edges),
            'forestPolys': kind_counts.get('forest_pine', 0),
            'woodPolys': kind_counts.get('wood_indigenous', 0),
            'scrubPolys': kind_counts.get('scrub', 0),
            'grasslandPolys': kind_counts.get('grassland', 0),
            'wetlandPolys': kind_counts.get('wetland', 0),
            'rockScreePolys': kind_counts.get('rock_scree', 0),
            'clearZonePolys': kind_counts.get('clear_zone', 0),
            'waterPolys': len(water_polys),
            'waterways': len(waterways),
            'cliffs': len(cliffs),
            'pinnedTrees': len(pinned_trees),
            'treeRows': len(tree_rows),
            'guardRailLines': len(barriers),
            'landmarks': len(landmarks),
            'detectedFords': detected_fords,
            'detectedBridges': detected_bridges,
            'surfaceEdgeCounts': surf_counts,
        },
        'nodes': compact_nodes,
        'edges': compact_edges,
        'landcover': landcover,
        'waterPolygons': water_polys,
        'lines': {
            'waterways': waterways,
            'cliffs': cliffs,
            'barriers': barriers,
            'treeRows': tree_rows,
        },
        'points': {
            'pinnedTrees': pinned_trees,
            'landmarks': landmarks,
        },
        'spatialHash': {
            'landcover': biome_hash,
            'water': water_hash,
        },
    }

    os.makedirs(os.path.dirname(OUT_JSON), exist_ok=True)
    with open(OUT_JSON, 'w', encoding='utf-8') as f:
        json.dump(bundle, f, separators=(',', ':'))

    size_kb = os.path.getsize(OUT_JSON) / 1024.0
    print(f'[HogsbackWorldBundle v2] Wrote {OUT_JSON} ({size_kb:.1f} KB)')
    print('  tables:', seen_tables)
    print('  excludedCounts:', excluded)
    print('  stats:', json.dumps(bundle['stats'], indent=2))


if __name__ == '__main__':
    main()
