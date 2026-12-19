#!/usr/bin/env python3
"""
Multi-layer GeoPackage (.gpkg) extractor for Hogsback OSM landcover polygons
(forest, wood, scrub, grassland, bare_rock, water) and hydrology lines
(river, stream, canal, ditch) — strictly hard-excluding all buildings,
building_part, landuse=residential, addr:*, commercial, industrial, and retail.

Shares the exact coordinate origin & elevation model with extract-hogsback-network.py.
Outputs: lib/geo/hogsbackWorldBundleData.ts
"""

import json
import math
import os
import re
import sqlite3
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GPKG_PATH = os.path.join(ROOT, 'map_data', 'hogsback.gpkg')
OUT_TS = os.path.join(ROOT, 'lib', 'geo', 'hogsbackWorldBundleData.ts')

# Exact shared coordinate origin with lib/rally/hogsbackOsmData.ts & extract-hogsback-network.py
STAGE_ORIGIN_LON = 26.90665
STAGE_ORIGIN_LAT = -32.61425
REF_LAT_FOR_LON_SCALE = -32.78844
METERS_PER_DEG_LAT = 110900.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(REF_LAT_FOR_LON_SCALE))

# Wider natural biome bbox so every unclipped road segment sits inside real Hogsback landcover
BBOX_MIN_LON = 26.850
BBOX_MAX_LON = 26.985
BBOX_MIN_LAT = -32.655
BBOX_MAX_LAT = -32.550

EXCLUDED_LANDUSE = {
    'residential', 'commercial', 'industrial', 'retail',
    'religious', 'cemetery', 'farmyard', 'military', 'garages',
}


def load_r345_elev_anchors():
    osm_ts = os.path.join(ROOT, 'lib', 'rally', 'hogsbackOsmData.ts')
    with open(osm_ts, 'r', encoding='utf-8') as f:
        text = f.read()
    m = re.search(r'HOGSBACK_STAGE_CONTROL_POINTS[^=]*=\s*(\[\[.*?\]\]);', text, re.S)
    if not m:
        return [(0.0, 1.8, 0.0), (2858.8, 134.0, -1144.6)]
    pts = json.loads(m.group(1))
    return [(float(p[0]), float(p[1]), float(p[2])) for p in pts]


ANCHORS = load_r345_elev_anchors()


def estimate_y(x, z):
    w_sum = 0.0
    y_sum = 0.0
    for ax, ay, az in ANCHORS:
        d2 = (x - ax) ** 2 + (z - az) ** 2 + 2500.0
        w = 1.0 / (d2 * d2)
        w_sum += w
        y_sum += w * ay
    return round(y_sum / w_sum if w_sum > 0 else 12.0, 2)


def to_xz(lon, lat):
    x = (lon - STAGE_ORIGIN_LON) * METERS_PER_DEG_LON
    z = -(lat - STAGE_ORIGIN_LAT) * METERS_PER_DEG_LAT
    return round(x, 1), round(z, 1)


def bbox_ok(blob):
    if not blob or blob[:2] != b'GP' or len(blob) < 8:
        return False
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    if env_type == 0:
        return True
    endian = '<' if (flags & 1) else '>'
    bx0, bx1, by0, by1 = struct.unpack(endian + 'dddd', blob[8:40])
    return not (bx1 < BBOX_MIN_LON or bx0 > BBOX_MAX_LON or by1 < BBOX_MIN_LAT or by0 > BBOX_MAX_LAT)


def strip_gpkg_header(blob):
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    offset = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_type, 0)
    return blob[offset:]


def read_ring(wkb, pos, endian):
    n = struct.unpack(endian + 'I', wkb[pos:pos + 4])[0]
    pos += 4
    pts = []
    for _ in range(n):
        lon, lat = struct.unpack(endian + 'dd', wkb[pos:pos + 16])
        pos += 16
        pts.append((lon, lat))
    return pts, pos


def parse_linestring(blob):
    if not blob or blob[:2] != b'GP':
        return None
    wkb = strip_gpkg_header(blob)
    if len(wkb) < 9:
        return None
    endian = '<' if wkb[0] == 1 else '>'
    gtype = struct.unpack(endian + 'I', wkb[1:5])[0] % 1000
    if gtype == 2:
        pts, _ = read_ring(wkb, 5, endian)
        return pts
    return None


def parse_polygon_rings(blob):
    """Returns outer rings from Polygon (3) or MultiPolygon (6)."""
    if not blob or blob[:2] != b'GP':
        return []
    wkb = strip_gpkg_header(blob)
    if len(wkb) < 9:
        return []
    endian = '<' if wkb[0] == 1 else '>'
    gtype = struct.unpack(endian + 'I', wkb[1:5])[0] % 1000
    rings = []
    if gtype == 3:
        num_rings = struct.unpack(endian + 'I', wkb[5:9])[0]
        pos = 9
        if num_rings >= 1:
            outer, pos = read_ring(wkb, pos, endian)
            if len(outer) >= 4:
                rings.append(outer)
    elif gtype == 6:
        num_polys = struct.unpack(endian + 'I', wkb[5:9])[0]
        pos = 9
        for _ in range(num_polys):
            if pos + 9 > len(wkb):
                break
            pe = '<' if wkb[pos] == 1 else '>'
            pt = struct.unpack(pe + 'I', wkb[pos + 1:pos + 5])[0] % 1000
            nr = struct.unpack(pe + 'I', wkb[pos + 5:pos + 9])[0]
            pos += 9
            if pt == 3 and nr >= 1:
                outer, pos = read_ring(wkb, pos, pe)
                if len(outer) >= 4:
                    rings.append(outer)
                for _h in range(1, nr):
                    _, pos = read_ring(wkb, pos, pe)
            else:
                break
    return rings


def simplify_ring_xz(pts, max_verts=36, min_dist=18.0):
    xz = [to_xz(lon, lat) for lon, lat in pts]
    if len(xz) < 4:
        return []
    out = [xz[0]]
    for p in xz[1:-1]:
        if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= min_dist:
            out.append(p)
    if len(out) > max_verts:
        step = len(out) / max_verts
        out = [out[int(i * step)] for i in range(max_verts)]
    if len(out) < 3:
        return []
    return [[p[0], p[1]] for p in out]


def simplify_line_xyz(pts, max_verts=48, min_dist=14.0):
    xz = [to_xz(lon, lat) for lon, lat in pts]
    if len(xz) < 2:
        return []
    out = [xz[0]]
    for p in xz[1:-1]:
        if math.hypot(p[0] - out[-1][0], p[1] - out[-1][1]) >= min_dist:
            out.append(p)
    out.append(xz[-1])
    if len(out) > max_verts:
        step = (len(out) - 1) / (max_verts - 1)
        out = [out[round(i * step)] for i in range(max_verts)]
    return [[p[0], estimate_y(p[0], p[1]), p[1]] for p in out]


def ring_area(ring):
    area = 0.0
    n = len(ring)
    for i in range(n):
        x0, z0 = ring[i]
        x1, z1 = ring[(i + 1) % n]
        area += x0 * z1 - x1 * z0
    return abs(area) * 0.5


def main():
    con = sqlite3.connect(GPKG_PATH)
    cur = con.cursor()

    landcover = []
    lc_counts = {}
    for row_id, blob, name, nat, lu, bldg, ot in cur.execute(
        'SELECT id, geom, name, natural, landuse, building, other_tags FROM multipolygons'
    ):
        # HARD EXCLUSION: zero buildings, residential zones, or addresses
        if bldg:
            continue
        if lu in EXCLUDED_LANDUSE:
            continue
        if ot and ('addr:' in ot or '"building' in ot or 'residential' in ot):
            continue
        if not bbox_ok(blob):
            continue

        kind = None
        if lu == 'forest':
            kind = 'forest'
        elif nat == 'wood':
            kind = 'wood'
        elif nat == 'scrub':
            kind = 'scrub'
        elif lu in ('grass', 'meadow', 'farmland', 'orchard') or nat == 'grassland':
            kind = 'grassland'
        elif nat in ('cliff', 'bare_rock', 'scree', 'rock'):
            kind = 'bare_rock'
        elif nat in ('water', 'wetland') or lu == 'reservoir':
            kind = 'water'
        if not kind:
            continue

        rings = parse_polygon_rings(blob)
        for ri, raw in enumerate(rings):
            ring = simplify_ring_xz(raw)
            if len(ring) < 3 or ring_area(ring) < 900.0:
                continue
            item = {'id': f'lc_{row_id}_{ri}', 'kind': kind, 'ring': ring}
            if name:
                item['name'] = name
            landcover.append(item)
            lc_counts[kind] = lc_counts.get(kind, 0) + 1

    hydrology = []
    hy_counts = {}
    width_by_kind = {'river': 8.5, 'stream': 4.0, 'canal': 3.5, 'ditch': 2.2}
    for row_id, blob, name, ww, ot in cur.execute(
        'SELECT id, geom, name, waterway, other_tags FROM lines WHERE waterway IS NOT NULL'
    ):
        if ww not in width_by_kind:
            continue
        if ot and ('"building' in ot or 'addr:' in ot):
            continue
        if not bbox_ok(blob):
            continue
        raw = parse_linestring(blob)
        if not raw:
            continue
        pts = simplify_line_xyz(raw)
        if len(pts) < 2:
            continue
        item = {'id': f'hy_{row_id}', 'kind': ww, 'widthM': width_by_kind[ww], 'points': pts}
        if name:
            item['name'] = name
        hydrology.append(item)
        hy_counts[ww] = hy_counts.get(ww, 0) + 1

    # Limit massive distant polygons if any to keep TS bundle compact & fast
    landcover.sort(key=lambda x: -ring_area(x['ring']))
    landcover = landcover[:90]
    hydrology = hydrology[:48]

    os.makedirs(os.path.dirname(OUT_TS), exist_ok=True)
    with open(OUT_TS, 'w', encoding='utf-8') as f:
        f.write('// Auto-generated from map_data/hogsback.gpkg by scripts/extract-hogsback-world-bundle.py\n')
        f.write('// Strictly excludes all buildings, building_part, landuse=residential, and addr:* features.\n')
        f.write("import type { HogsbackWorldBundle, HydrologyLine, LandcoverPolygon } from './hogsbackGpkgLoader';\n")
        f.write("import { HOGSBACK_FREE_ROAM_NETWORK } from './hogsbackNetworkData';\n\n")
        f.write('export const HOGSBACK_LANDCOVER: LandcoverPolygon[] = ')
        json.dump(landcover, f, separators=(',', ':'))
        f.write(';\n\nexport const HOGSBACK_HYDROLOGY: HydrologyLine[] = ')
        json.dump(hydrology, f, separators=(',', ':'))
        f.write(';\n\nexport const HOGSBACK_WORLD_BUNDLE: HogsbackWorldBundle = {\n')
        f.write('  origin: HOGSBACK_FREE_ROAM_NETWORK.origin,\n')
        f.write('  roads: HOGSBACK_FREE_ROAM_NETWORK,\n')
        f.write('  landcover: HOGSBACK_LANDCOVER,\n')
        f.write('  hydrology: HOGSBACK_HYDROLOGY,\n')
        f.write('};\n')

    print(f'Extracted {len(landcover)} landcover polygons:', lc_counts)
    print(f'Extracted {len(hydrology)} hydrology lines:', hy_counts)
    print(f'Wrote {OUT_TS} ({os.path.getsize(OUT_TS)} bytes)')


if __name__ == '__main__':
    main()
