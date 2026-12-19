#!/usr/bin/env python3
"""
Extracts a compact, zero-runtime-dependency TypeScript dataset from hogsback.gpkg
(OpenStreetMap GeoPackage for Alice -> R345 Hogsback Pass -> Hogsback Village).
Uses only Python stdlib (sqlite3, struct, math, json).
"""

import json
import math
import os
import sqlite3
import struct

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
GPKG_CANDIDATES = [
    os.path.join(ROOT, 'map_data', 'hogsback.gpkg'),
    os.path.join(ROOT, 'hogsback.gpkg'),
]
OUT_TS = os.path.join(ROOT, 'lib', 'rally', 'hogsbackOsmData.ts')

ORIGIN_LON = 26.83654  # Alice town center
ORIGIN_LAT = -32.78844
METERS_PER_DEG_LAT = 110900.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))


def to_local_m(lon, lat):
    return (
        round((lon - ORIGIN_LON) * METERS_PER_DEG_LON, 1),
        round((lat - ORIGIN_LAT) * METERS_PER_DEG_LAT, 1),
    )


def parse_gpkg_wkb(blob):
    if not blob or blob[:2] != b'GP':
        return None
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    offset = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_type, 0)
    wkb = blob[offset:]
    if len(wkb) < 5:
        return None
    endian = '<' if wkb[0] == 1 else '>'
    gtype = struct.unpack(endian + 'I', wkb[1:5])[0] % 1000
    if gtype == 1 and len(wkb) >= 21:
        return ('Point', struct.unpack(endian + 'dd', wkb[5:21]))
    if gtype == 2 and len(wkb) >= 9:
        n = struct.unpack(endian + 'I', wkb[5:9])[0]
        coords = [
            struct.unpack(endian + 'dd', wkb[9 + i * 16 : 25 + i * 16])
            for i in range(n)
            if 25 + i * 16 <= len(wkb)
        ]
        return ('LineString', coords)
    return (f'type{gtype}', None)


def haversine(a, b):
    r = 6371000.0
    p1, p2 = math.radians(a[1]), math.radians(b[1])
    dp = math.radians(b[1] - a[1])
    dl = math.radians(b[0] - a[0])
    s = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(s))


def rdp_simplify(pts, epsilon_m):
    if len(pts) <= 2:
        return pts
    ax, ay = pts[0]
    bx, by = pts[-1]
    dx, dy = bx - ax, by - ay
    denom = math.hypot(dx, dy)
    max_d = -1.0
    idx = 0
    for i in range(1, len(pts) - 1):
        px, py = pts[i]
        if denom < 1e-9:
            d = math.hypot(px - ax, py - ay)
        else:
            d = abs(dy * px - dx * py + bx * ay - by * ax) / denom
        if d > max_d:
            max_d = d
            idx = i
    if max_d > epsilon_m:
        left = rdp_simplify(pts[: idx + 1], epsilon_m)
        right = rdp_simplify(pts[idx:], epsilon_m)
        return left[:-1] + right
    return [pts[0], pts[-1]]


def bearing_deg(east_m, north_m):
    return round((math.degrees(math.atan2(east_m, north_m)) + 360.0) % 360.0, 1)


def main():
    gpkg = next((p for p in GPKG_CANDIDATES if os.path.exists(p)), None)
    if not gpkg:
        raise SystemExit('Could not find hogsback.gpkg')

    conn = sqlite3.connect(gpkg)
    cur = conn.cursor()

    # Stitch the real R345 corridor ways in driving order (Alice -> Tyhume Bridge -> Hogsback Pass -> Village)
    r345_ids = ['828810030', '828810029', '48955674', '1550347917', '1550347916']
    r345_wgs = []
    bridge_mid = None
    for oid in r345_ids:
        row = cur.execute('SELECT geom FROM lines WHERE osm_id=?', (oid,)).fetchone()
        if not row:
            continue
        parsed = parse_gpkg_wkb(row[0])
        if not parsed or parsed[0] != 'LineString':
            continue
        coords = parsed[1]
        if oid == '828810029' and len(coords) >= 2:
            bridge_mid = (
                (coords[0][0] + coords[1][0]) * 0.5,
                (coords[0][1] + coords[1][1]) * 0.5,
            )
        for pt in coords:
            if not r345_wgs or haversine(r345_wgs[-1], pt) > 1.0:
                r345_wgs.append(pt)

    total_r345_len = sum(haversine(r345_wgs[i], r345_wgs[i + 1]) for i in range(len(r345_wgs) - 1))
    r345_local_full = [to_local_m(lon, lat) for lon, lat in r345_wgs]
    r345_simplified = rdp_simplify(r345_local_full, 55.0)

    # Extract Tyhume River segments inside the Alice -> Hogsback corridor
    tyhume_segments = []
    for (geom,) in cur.execute("SELECT geom FROM lines WHERE waterway='river' AND name='Tyhume River'"):
        parsed = parse_gpkg_wkb(geom)
        if not parsed or parsed[0] != 'LineString' or len(parsed[1]) < 2:
            continue
        pts = [p for p in parsed[1] if 26.82 <= p[0] <= 26.96 and -32.81 <= p[1] <= -32.58]
        if len(pts) >= 2:
            local = rdp_simplify([to_local_m(lon, lat) for lon, lat in pts], 75.0)
            if len(local) >= 2:
                tyhume_segments.append(local)

    # Key named Amathole peaks & mountain pass from OSM
    wanted_peaks = [
        'Hogsback Pass',
        'Gaika’s Kop',
        'The Hogsback',
        'Tor Doone',
        'Menziesberg',
        'Tyume Peak',
        'Hogsback Mountain',
    ]
    peaks = []
    seen_peaks = set()
    for name, geom, other in cur.execute(
        'SELECT name, geom, other_tags FROM points WHERE name IS NOT NULL AND other_tags IS NOT NULL'
    ):
        if name not in wanted_peaks or name in seen_peaks:
            continue
        parsed = parse_gpkg_wkb(geom)
        if not parsed or parsed[0] != 'Point':
            continue
        lon, lat = parsed[1]
        if not (26.78 <= lon <= 27.06 and -32.82 <= lat <= -32.52):
            continue
        seen_peaks.add(name)
        em, nm = to_local_m(lon, lat)
        prom = None
        if other and '"prominence"=>"' in other:
            try:
                prom = float(other.split('"prominence"=>"')[1].split('"')[0])
            except ValueError:
                prom = None
        peaks.append({
            'name': name.replace('’', "'"),
            'lon': round(lon, 5),
            'lat': round(lat, 5),
            'eastM': em,
            'northM': nm,
            'bearingDeg': bearing_deg(em, nm),
            'isPass': name == 'Hogsback Pass',
            'prominenceM': prom,
        })

    # Key real landmarks & settlements along the Alice -> Hogsback corridor
    wanted_places = {
        'Alice': 'town',
        'Macfarlan': 'settlement',
        'Bergplaas': 'settlement',
        'Binfield': 'settlement',
        'KwaKayaletu': 'settlement',
        'Hala': 'settlement',
        'Hogsback': 'village',
        'Hogsback Big Tree': 'landmark',
        'Hogsback Visitors Information Centre': 'landmark',
    }
    landmarks = []
    seen_places = set()
    for name, place, geom in cur.execute('SELECT name, place, geom FROM points WHERE name IS NOT NULL'):
        if name not in wanted_places or name in seen_places:
            continue
        if name == 'Alice' and place != 'town':
            continue
        if name == 'Hogsback' and place != 'village':
            continue
        parsed = parse_gpkg_wkb(geom)
        if not parsed or parsed[0] != 'Point':
            continue
        lon, lat = parsed[1]
        if not (26.82 <= lon <= 26.97 and -32.80 <= lat <= -32.58):
            continue
        seen_places.add(name)
        em, nm = to_local_m(lon, lat)
        landmarks.append({
            'name': name,
            'kind': wanted_places[name],
            'lon': round(lon, 5),
            'lat': round(lat, 5),
            'eastM': em,
            'northM': nm,
        })

    # Summary polygon counts inside the Hogsback corridor
    forest_count = 0
    building_count = 0
    water_count = 0
    for natural, landuse, building, geom in cur.execute(
        'SELECT natural, landuse, building, geom FROM multipolygons WHERE geom IS NOT NULL'
    ):
        if len(geom) < 40 or ((geom[3] >> 1) & 0x07) < 1:
            continue
        minx, maxx, miny, maxy = struct.unpack('<dddd', geom[8:40])
        if building and minx <= 26.955 and maxx >= 26.920 and miny <= -32.580 and maxy >= -32.615:
            building_count += 1
        if (landuse == 'forest' or natural == 'wood') and minx <= 26.98 and maxx >= 26.86 and miny <= -32.56 and maxy >= -32.72:
            forest_count += 1
        if natural == 'water' and minx <= 26.98 and maxx >= 26.83 and miny <= -32.56 and maxy >= -32.80:
            water_count += 1

    # Add Tyhume River bridge landmark
    if bridge_mid:
        bm_e, bm_n = to_local_m(bridge_mid[0], bridge_mid[1])
        landmarks.append({
            'name': 'Tyhume Bridge',
            'kind': 'bridge',
            'lon': round(bridge_mid[0], 5),
            'lat': round(bridge_mid[1], 5),
            'eastM': bm_e,
            'northM': bm_n,
        })

    # Extract the real 1:1 5.3km R345 Hogsback Pass switchback stage (osm=48955674, 12300..17650m)
    pass_row = cur.execute("SELECT geom FROM lines WHERE osm_id='48955674'").fetchone()
    pass_wgs = parse_gpkg_wkb(pass_row[0])[1]
    pass_origin_lon, pass_origin_lat = pass_wgs[0]
    pass_mpd_lon = 111320.0 * math.cos(math.radians(pass_origin_lat))
    pass_local = [((lon - pass_origin_lon) * pass_mpd_lon, (lat - pass_origin_lat) * METERS_PER_DEG_LAT) for lon, lat in pass_wgs]
    pass_cum = [0.0]
    for i in range(1, len(pass_local)):
        pass_cum.append(pass_cum[-1] + math.hypot(pass_local[i][0] - pass_local[i - 1][0], pass_local[i][1] - pass_local[i - 1][1]))
    stage_raw = [
        (pass_local[i][0], pass_local[i][1], pass_wgs[i][0], pass_wgs[i][1])
        for i in range(len(pass_local))
        if 12300.0 <= pass_cum[i] <= 17650.0
    ]
    sx0, sy0 = stage_raw[0][0], stage_raw[0][1]
    # Three.js world frame: X = East, Z = -North, starting at [0, 1.8, 0]
    stage_xz_raw = [(p[0] - sx0, -(p[1] - sy0)) for p in stage_raw]
    stage_xz_simp = rdp_simplify(stage_xz_raw, 3.0)
    stage_cum = [0.0]
    for i in range(1, len(stage_xz_simp)):
        stage_cum.append(
            stage_cum[-1] + math.hypot(stage_xz_simp[i][0] - stage_xz_simp[i - 1][0], stage_xz_simp[i][1] - stage_xz_simp[i - 1][1])
        )
    stage_real_len = stage_cum[-1]

    def smoothstep(edge0, edge1, val):
        t = max(0.0, min(1.0, (val - edge0) / max(1e-6, edge1 - edge0)))
        return t * t * (3.0 - 2.0 * t)

    def stage_height_at(d_norm):
        d = d_norm * 5200.0
        if d <= 220.0:
            return 1.8
        if d <= 1080.0:
            t = smoothstep(220.0, 1080.0, d)
            return 1.8 + t * (66.0 - 1.8)
        if d <= 1265.0:
            t = smoothstep(1080.0, 1265.0, d)
            return 66.0 + t * (74.0 - 66.0)
        if d <= 2200.0:
            t = smoothstep(1265.0, 2200.0, d)
            return 74.0 + t * (116.0 - 74.0)
        t = smoothstep(2200.0, 5200.0, d)
        ridge = math.sin(t * math.pi * 2.5) * 1.4
        return 116.0 + t * (134.0 - 116.0) + ridge * (1.0 - t * 0.5)

    stage_points_3d = []
    for i, (px, pz) in enumerate(stage_xz_simp):
        d_norm = stage_cum[i] / max(1.0, stage_real_len)
        py = 134.0 if i == len(stage_xz_simp) - 1 else stage_height_at(d_norm)
        stage_points_3d.append([round(px, 2), round(py, 2), round(pz, 2)])

    stage_min_x = min(p[0] for p in stage_points_3d)
    stage_max_x = max(p[0] for p in stage_points_3d)
    stage_min_z = min(p[2] for p in stage_points_3d)
    stage_max_z = max(p[2] for p in stage_points_3d)

    # Compute normalized bounding box across R345 corridor + village
    all_e = [p[0] for p in r345_simplified]
    all_n = [p[1] for p in r345_simplified]
    for lm in landmarks:
        all_e.append(lm['eastM'])
        all_n.append(lm['northM'])

    ts = f"""// AUTO-GENERATED by scripts/extract-hogsback-osm.py from map_data/hogsback.gpkg
// Source: OpenStreetMap data (ODbL) for Alice -> R345 Hogsback Pass -> Hogsback Village (Eastern Cape)

export interface OsmPeak {{
  name: string;
  lon: number;
  lat: number;
  eastM: number;
  northM: number;
  bearingDeg: number;
  isPass: boolean;
  prominenceM: number | null;
}}

export interface OsmLandmark {{
  name: string;
  kind: 'town' | 'village' | 'settlement' | 'landmark' | 'bridge';
  lon: number;
  lat: number;
  eastM: number;
  northM: number;
}}

export const HOGSBACK_OSM_META = {{
  originLon: {ORIGIN_LON},
  originLat: {ORIGIN_LAT},
  r345SourceWayIds: {json.dumps(r345_ids)},
  r345RawPointCount: {len(r345_wgs)},
  r345LengthM: {round(total_r345_len, 1)},
  forestPolygonCount: {forest_count},
  hogsbackBuildingCount: {building_count},
  corridorWaterPolygonCount: {water_count},
  boundsM: {{
    minEast: {min(all_e)},
    maxEast: {max(all_e)},
    minNorth: {min(all_n)},
    maxNorth: {max(all_n)},
  }},
}} as const;

export const HOGSBACK_STAGE_META = {{
  sourceWayId: '48955674',
  sliceRangeM: [12300, 17650] as const,
  realLengthM: {round(stage_real_len, 1)},
  rawPointCount: {len(stage_raw)},
  controlPointCount: {len(stage_points_3d)},
  startLon: {round(stage_raw[0][2], 5)},
  startLat: {round(stage_raw[0][3], 5)},
  endLon: {round(stage_raw[-1][2], 5)},
  endLat: {round(stage_raw[-1][3], 5)},
  boundsXZ: {{
    minX: {round(stage_min_x, 1)},
    maxX: {round(stage_max_x, 1)},
    minZ: {round(stage_min_z, 1)},
    maxZ: {round(stage_max_z, 1)},
  }},
}} as const;

/** Real 1:1 GPS trace of the R345 Hogsback Pass switchbacks in Three.js world space [x, y, z] (X=East, Z=-North). */
export const HOGSBACK_STAGE_CONTROL_POINTS: readonly (readonly [number, number, number])[] = {json.dumps(stage_points_3d)};

/** Simplified real R345 Hogsback Pass centerline in local meters [eastM, northM] relative to Alice. */
export const HOGSBACK_R345_PATH_M: readonly (readonly [number, number])[] = {json.dumps(r345_simplified)};

/** Simplified real Tyhume River channel segments intersecting the Alice -> Hogsback valley. */
export const HOGSBACK_TYHUME_RIVER_M: readonly (readonly (readonly [number, number])[])[] = {json.dumps(tyhume_segments)};

/** Real Amathole mountain peaks and Hogsback Pass extracted from OSM. */
export const HOGSBACK_OSM_PEAKS: readonly OsmPeak[] = {json.dumps(peaks, indent=2)};

/** Real Eastern Cape settlements, landmarks, and the Tyhume River bridge along the R345 corridor. */
export const HOGSBACK_OSM_LANDMARKS: readonly OsmLandmark[] = {json.dumps(landmarks, indent=2)};
"""

    os.makedirs(os.path.dirname(OUT_TS), exist_ok=True)
    with open(OUT_TS, 'w', encoding='utf-8') as f:
        f.write(ts)

    print(
        f'Wrote {OUT_TS}: {len(stage_points_3d)} 1:1 stage pts ({stage_real_len:.1f}m real), '
        f'{len(r345_simplified)} overview R345 pts ({total_r345_len:.1f}m real), '
        f'{len(tyhume_segments)} river segs, {len(peaks)} peaks, {len(landmarks)} landmarks, '
        f'{os.path.getsize(OUT_TS)} bytes'
    )


if __name__ == '__main__':
    main()
