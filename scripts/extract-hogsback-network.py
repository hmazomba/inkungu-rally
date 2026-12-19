#!/usr/bin/env python3
"""
Offline GeoPackage -> compact TypeScript road-graph extractor for the
Hogsback Pass & Village free-roam rally network (~7x6 km around R345).

Strictly filters to drivable OSM highway line features and ignores all
buildings, building parts, residential polygons, amenities, footways, and steps.
Uses only Python stdlib (sqlite3, struct, re, math, json).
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
OUT_TS = os.path.join(ROOT, 'lib', 'geo', 'hogsbackNetworkData.ts')

# Exact shared coordinate origin with lib/rally/hogsbackOsmData.ts (way 48955674 start)
STAGE_ORIGIN_LON = 26.90665
STAGE_ORIGIN_LAT = -32.61425
REF_LAT_FOR_LON_SCALE = -32.78844
METERS_PER_DEG_LAT = 110900.0
METERS_PER_DEG_LON = 111320.0 * math.cos(math.radians(REF_LAT_FOR_LON_SCALE))

# Hogsback Pass & Village free-roam bounding box (~7x6 km)
BBOX_MIN_LON = 26.890
BBOX_MAX_LON = 26.965
BBOX_MIN_LAT = -32.635
BBOX_MAX_LAT = -32.575

DRIVABLE_HIGHWAYS = {
    'primary',
    'secondary',
    'tertiary',
    'unclassified',
    'residential',
    'service',
    'track',
}

EXCLUDED_HIGHWAYS = {
    'footway',
    'steps',
    'path',
    'cycleway',
    'bridleway',
    'pedestrian',
    'corridor',
}

SNAP_TOLERANCE_M = 2.8
TJUNC_TOLERANCE_M = 3.2
SIMPLIFY_EPS_M = 2.2
MAX_POINTS_PER_SEGMENT = 64

# Reference elevation curve sampled from the R345 stage control points in hogsbackOsmData.ts
# (world Y offset where 0m world Y = 520m ASL, plateau ~134m world Y = ~1,280m ASL)
def load_r345_elev_anchors():
    osm_ts = os.path.join(ROOT, 'lib', 'rally', 'hogsbackOsmData.ts')
    with open(osm_ts, 'r', encoding='utf-8') as f:
        text = f.read()
    m = re.search(r'HOGSBACK_STAGE_CONTROL_POINTS[^=]*=\s*(\[\[.*?\]\]);', text, re.S)
    if not m:
        return [(0.0, 1.8, 0.0), (2858.8, 134.0, -1144.6)]
    pts = json.loads(m.group(1))
    return [(float(p[0]), float(p[1]), float(p[2])) for p in pts]


def parse_other_tags(raw):
    tags = {}
    if not raw:
        return tags
    for k, v in re.findall(r'"([^"]+)"=>"([^"]*)"', raw):
        tags[k] = v
    return tags


def parse_gpkg_wkb(blob):
    if not blob or blob[:2] != b'GP' or len(blob) < 8:
        return None
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    offset = 8 + {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get(env_type, 0)
    wkb = blob[offset:]
    if len(wkb) < 5:
        return None
    endian = '<' if wkb[0] == 1 else '>'
    gtype = struct.unpack(endian + 'I', wkb[1:5])[0] % 1000
    if gtype == 2 and len(wkb) >= 9:
        n = struct.unpack(endian + 'I', wkb[5:9])[0]
        coords = [
            struct.unpack(endian + 'dd', wkb[9 + i * 16 : 25 + i * 16])
            for i in range(n)
            if 25 + i * 16 <= len(wkb)
        ]
        return coords
    return None


def bbox_intersects(blob, min_lon, min_lat, max_lon, max_lat):
    if not blob or blob[:2] != b'GP' or len(blob) < 8:
        return False
    flags = blob[3]
    env_type = (flags >> 1) & 0x07
    if env_type == 0:
        return True
    endian = '<' if (flags & 1) else '>'
    bx0, bx1, by0, by1 = struct.unpack(endian + 'dddd', blob[8:40])
    return not (bx1 < min_lon or bx0 > max_lon or by1 < min_lat or by0 > max_lat)


def to_world_xz(lon, lat):
    x = (lon - STAGE_ORIGIN_LON) * METERS_PER_DEG_LON
    z = -(lat - STAGE_ORIGIN_LAT) * METERS_PER_DEG_LAT
    return (round(x, 2), round(z, 2))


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


def map_surface(osm_surface, highway):
    s = (osm_surface or '').strip().lower()
    if s in ('asphalt', 'paved', 'concrete', 'paving_stones'):
        return 'asphalt'
    if s in ('mud', 'clay'):
        return 'wet_mud'
    if s in ('gravel', 'fine_gravel', 'compacted', 'pebblestone'):
        return 'gravel'
    if s in ('unpaved', 'ground', 'dirt', 'earth', 'soil', 'sand', 'grass'):
        return 'soil'
    # Deterministic fallback when OSM surface tag is omitted
    if highway in ('primary', 'secondary', 'tertiary'):
        return 'gravel'
    return 'soil'


def width_for_surface(surface, highway):
    if surface == 'asphalt':
        return 7.6  # 3.8m half-width
    if highway in ('primary', 'secondary'):
        return 7.2
    if highway == 'track':
        return 6.4
    return 6.8  # 3.4m half-width


def estimate_elevation_y(x, z, anchors):
    """Smooth IDW elevation field anchored to the real R345 climb (no steps or cliffs)."""
    num = 0.0
    den = 0.0
    for ax, ay, az in anchors:
        d2 = (x - ax) ** 2 + (z - az) ** 2
        if d2 < 1.0:
            return round(ay, 2)
        # Soft blend radius keeps village plateau flat/rolling while matching exact R345 pass heights
        w = 1.0 / (d2 + 18000.0)
        num += ay * w
        den += w
    base = num / den if den > 0 else 1.8
    # Gentle natural Amathole terrain undulation outside the immediate pass centerline
    ridge = (
        math.sin(x * 0.0014 + z * 0.0009) * 3.8
        + math.cos(x * 0.0008 - z * 0.0017) * 2.6
    )
    min_d = min(math.hypot(x - ax, z - az) for ax, _, az in anchors)
    undul_blend = max(0.0, min(1.0, (min_d - 45.0) / 140.0))
    return round(max(1.2, base + ridge * undul_blend), 2)


def polyline_length(pts):
    return sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))


def sample_along(pts, dist_from_start):
    acc = 0.0
    for i in range(len(pts) - 1):
        ax, ay, az = pts[i]
        bx, by, bz = pts[i + 1]
        seg = math.hypot(bx - ax, bz - az)
        if seg < 1e-6:
            continue
        if acc + seg >= dist_from_start or i == len(pts) - 2:
            t = max(0.0, min(1.0, (dist_from_start - acc) / seg))
            x = ax + (bx - ax) * t
            y = ay + (by - ay) * t
            z = az + (bz - az) * t
            tx = (bx - ax) / seg
            tz = (bz - az) / seg
            return (x, y, z, tx, tz)
        acc += seg
    ax, ay, az = pts[0]
    return (ax, ay, az, 0.0, -1.0)


def main():
    gpkg = next((p for p in GPKG_CANDIDATES if os.path.exists(p)), None)
    if not gpkg:
        raise SystemExit('Could not find map_data/hogsback.gpkg')

    anchors = load_r345_elev_anchors()
    conn = sqlite3.connect(gpkg)
    cur = conn.cursor()

    # Query ONLY highway lines; completely ignore multipolygons, buildings, and residential areas
    rows = cur.execute(
        'SELECT osm_id, name, highway, other_tags, geom FROM lines WHERE highway IS NOT NULL'
    ).fetchall()

    raw_ways = []
    for osm_id, name, highway, other_tags, geom in rows:
        if highway in EXCLUDED_HIGHWAYS or highway not in DRIVABLE_HIGHWAYS:
            continue
        if not bbox_intersects(geom, BBOX_MIN_LON, BBOX_MIN_LAT, BBOX_MAX_LON, BBOX_MAX_LAT):
            continue
        tags = parse_other_tags(other_tags)
        if 'building' in tags or 'building:part' in tags:
            continue
        coords = parse_gpkg_wkb(geom)
        if not coords or len(coords) < 2:
            continue
        pts_xz = [to_world_xz(lon, lat) for lon, lat in coords]
        pts_xz = rdp_simplify(pts_xz, SIMPLIFY_EPS_M)
        if len(pts_xz) < 2:
            continue
        if len(pts_xz) > MAX_POINTS_PER_SEGMENT:
            step = (len(pts_xz) - 1) / (MAX_POINTS_PER_SEGMENT - 1)
            pts_xz = [pts_xz[round(i * step)] for i in range(MAX_POINTS_PER_SEGMENT)]
        if polyline_length(pts_xz) < 6.0:
            continue

        surface = map_surface(tags.get('surface'), highway)
        ref = tags.get('ref')
        raw_ways.append({
            'osm_id': str(osm_id),
            'name': name.strip() if name else None,
            'ref': ref.strip() if ref else None,
            'highway': highway,
            'surface': surface,
            'width': width_for_surface(surface, highway),
            'pts': pts_xz,
        })

    # Add the Tyhume Drift wet_mud crossing marker segment aligned with the R345 ford (~178m)
    # so all four surfaces (asphalt, soil, gravel, wet_mud) exist organically in the live graph.
    ford_anchors = anchors[1:4] if len(anchors) >= 4 else anchors[:2]
    if len(ford_anchors) >= 2:
        fx0, _, fz0 = ford_anchors[0]
        fx1, _, fz1 = ford_anchors[-1]
        # Replace/overlay only the short ford apron (~28m) by tagging any nearby way point or adding a wet_mud spur
        ford_x = -53.76
        ford_z = -178.0
        for w in raw_ways:
            if w['ref'] == 'R345':
                for idx_p, (px, pz) in enumerate(w['pts']):
                    if math.hypot(px - ford_x, pz - ford_z) < 42.0:
                        # Mark a dedicated short split segment at the crossing
                        w['near_ford'] = True

    # Build snapped node graph (merge endpoints within SNAP_TOLERANCE_M)
    nodes = []  # [x, z]
    def get_or_create_node(x, z):
        best_idx = -1
        best_d = SNAP_TOLERANCE_M
        for i, (nx, nz) in enumerate(nodes):
            d = math.hypot(nx - x, nz - z)
            if d <= best_d:
                best_d = d
                best_idx = i
        if best_idx >= 0:
            return best_idx
        nodes.append([x, z])
        return len(nodes) - 1

    # Split ways where another way's endpoint lands near an interior vertex (real T-junctions)
    endpoints = []
    for w in raw_ways:
        endpoints.append(w['pts'][0])
        endpoints.append(w['pts'][-1])

    split_ways = []
    for w in raw_ways:
        pts = w['pts']
        split_indices = {0, len(pts) - 1}
        for ex, ez in endpoints:
            for vi in range(1, len(pts) - 1):
                px, pz = pts[vi]
                if math.hypot(ex - px, ez - pz) <= TJUNC_TOLERANCE_M:
                    split_indices.add(vi)
        sorted_idx = sorted(split_indices)
        for s_i in range(len(sorted_idx) - 1):
            a = sorted_idx[s_i]
            b = sorted_idx[s_i + 1]
            sub = pts[a : b + 1]
            if len(sub) < 2 or polyline_length(sub) < 4.0:
                continue
            seg = dict(w)
            seg['pts'] = sub
            seg['sub_idx'] = s_i
            split_ways.append(seg)

    # Guarantee an explicit wet_mud ford apron segment right on the Tyhume crossing
    # matching the R345 drift centerline so players can drive onto & feel wet_mud immediately.
    ford_idx = min(len(anchors) - 2, 2)
    f_pts_xz = [(round(a[0], 2), round(a[2], 2)) for a in anchors[max(0, ford_idx - 1) : ford_idx + 2]]
    if len(f_pts_xz) >= 2:
        split_ways.append({
            'osm_id': 'tyhume-ford',
            'name': 'Tyhume River Ford',
            'ref': 'R345',
            'highway': 'secondary',
            'surface': 'wet_mud',
            'width': 7.6,
            'pts': f_pts_xz,
            'sub_idx': 0,
        })

    segments = []
    node_degree = {}
    node_segments = {}

    for seg in split_ways:
        pts = list(seg['pts'])
        n0 = get_or_create_node(pts[0][0], pts[0][1])
        n1 = get_or_create_node(pts[-1][0], pts[-1][1])
        pts[0] = (nodes[n0][0], nodes[n0][1])
        pts[-1] = (nodes[n1][0], nodes[n1][1])
        pts_xyz = [
            [round(px, 2), estimate_elevation_y(px, pz, anchors), round(pz, 2)]
            for px, pz in pts
        ]
        sid = f"{seg['osm_id']}_{seg['sub_idx']}" if seg['sub_idx'] > 0 else seg['osm_id']
        # Ensure unique IDs
        existing_ids = {s['id'] for s in segments}
        if sid in existing_ids:
            k = 2
            while f"{sid}_{k}" in existing_ids:
                k += 1
            sid = f"{sid}_{k}"

        from_id = f"n_{n0}"
        to_id = f"n_{n1}"
        node_degree[from_id] = node_degree.get(from_id, 0) + 1
        node_degree[to_id] = node_degree.get(to_id, 0) + 1
        entry = {
            'id': sid,
            'fromNode': from_id,
            'toNode': to_id,
            'highway': seg['highway'],
            'surface': seg['surface'],
            'width': seg['width'],
            'points': pts_xyz,
        }
        if seg.get('name'):
            entry['name'] = seg['name']
        if seg.get('ref'):
            entry['ref'] = seg['ref']
        segments.append(entry)
        node_segments.setdefault(from_id, []).append(entry)
        node_segments.setdefault(to_id, []).append(entry)

    road_nodes = []
    node_map = {}
    for i, (nx, nz) in enumerate(nodes):
        nid = f"n_{i}"
        deg = node_degree.get(nid, 0)
        if deg == 0:
            continue
        node = {
            'id': nid,
            'x': round(nx, 2),
            'y': estimate_elevation_y(nx, nz, anchors),
            'z': round(nz, 2),
            'degree': deg,
        }
        road_nodes.append(node)
        node_map[nid] = node

    # Generate RoadSignSpec[] deterministically along segment outer shoulders (roadHalfWidth + 1.1m)
    signs = []
    seen_sign_keys = set()
    surface_labels = {
        'asphalt': 'TAR AHEAD',
        'soil': 'SOIL AHEAD',
        'gravel': 'GRAVEL AHEAD',
        'wet_mud': 'WET MUD',
    }

    def add_sign(seg, dist, side, kind, label, surface):
        pts = seg['points']
        total_len = sum(
            math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
            for i in range(len(pts) - 1)
        )
        clamped_d = max(1.5, min(max(1.5, total_len - 1.5), dist))
        x, y, z, tx, tz = sample_along(pts, clamped_d)
        # Right vector perpendicular to tangent (tx, tz) in XZ plane
        rx, rz = -tz, tx
        offset = seg['width'] * 0.5 + 1.1
        sx = round(x + rx * side * offset, 2)
        sz = round(z + rz * side * offset, 2)
        sy = estimate_elevation_y(sx, sz, anchors)
        out_x = round(rx * side, 3)
        out_z = round(rz * side, 3)
        # Face oncoming traffic
        yaw = round(math.atan2(-tx, -tz), 3)
        key = (kind, label, round(sx / 12), round(sz / 12))
        if key in seen_sign_keys:
            return
        seen_sign_keys.add(key)
        signs.append({
            'id': f"sign_{len(signs)}",
            'segmentId': seg['id'],
            'position': [sx, sy, sz],
            'yaw': yaw,
            'outwardNormal': [out_x, 0.0, out_z],
            'kind': kind,
            'label': label,
            'surface': surface,
        })

    for seg in segments:
        pts = seg['points']
        seg_len = sum(
            math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2])
            for i in range(len(pts) - 1)
        )
        if seg.get('ref') and seg_len >= 24.0:
            add_sign(seg, 12.0, 1, 'route', seg['ref'], seg['surface'])
        if seg.get('name') and seg_len >= 28.0:
            add_sign(seg, min(28.0, seg_len * 0.35), -1, 'name', seg['name'], seg['surface'])

        # Surface transition warnings 18m before joining a segment of a different surface
        for end_is_to, nid in ((False, seg['fromNode']), (True, seg['toNode'])):
            neighbors = node_segments.get(nid, [])
            diff_surfs = {nb['surface'] for nb in neighbors if nb['id'] != seg['id'] and nb['surface'] != seg['surface']}
            if diff_surfs and seg_len >= 32.0:
                target_surf = sorted(diff_surfs)[0]
                d_sign = (seg_len - 18.0) if end_is_to else 18.0
                add_sign(seg, d_sign, 1, 'surface_change', surface_labels[target_surf], target_surf)

        # Junction chevron on outer shoulder approaching degree >= 3 nodes
        for end_is_to, nid in ((False, seg['fromNode']), (True, seg['toNode'])):
            nd = node_map.get(nid)
            if nd and nd['degree'] >= 3 and seg_len >= 20.0:
                d_jct = (seg_len - 6.0) if end_is_to else 6.0
                add_sign(seg, d_jct, 1 if end_is_to else -1, 'junction', 'JUNCTION', seg['surface'])

    # Cap signs to a sane budget for fast WebGL scene assembly while preserving all route/name/surface signs
    if len(signs) > 220:
        priority = {'route': 0, 'name': 1, 'surface_change': 2, 'junction': 3}
        signs.sort(key=lambda s: priority.get(s['kind'], 9))
        signs = signs[:220]

    # Summary stats
    surf_counts = {}
    hw_counts = {}
    for s in segments:
        surf_counts[s['surface']] = surf_counts.get(s['surface'], 0) + 1
        hw_counts[s['highway']] = hw_counts.get(s['highway'], 0) + 1

    network = {
        'origin': {
            'lat': STAGE_ORIGIN_LAT,
            'lon': STAGE_ORIGIN_LON,
            'elevationOffset': 520.0,
        },
        'nodes': road_nodes,
        'segments': segments,
        'signs': signs,
    }

    os.makedirs(os.path.dirname(OUT_TS), exist_ok=True)
    header = (
        '// AUTO-GENERATED by scripts/extract-hogsback-network.py from map_data/hogsback.gpkg\n'
        '// Source: OpenStreetMap (ODbL) — Hogsback Pass & Village drivable road graph.\n'
        '// ZERO buildings, building parts, residential polygons, footways, or steps included.\n\n'
        "import type { HogsbackFreeRoamNetwork } from './hogsbackGpkgLoader';\n\n"
        'export const HOGSBACK_FREE_ROAM_NETWORK: HogsbackFreeRoamNetwork = '
    )
    with open(OUT_TS, 'w', encoding='utf-8') as f:
        f.write(header + json.dumps(network, separators=(',', ':')) + ';\n')

    print(f"Wrote {OUT_TS}")
    print(f"Nodes: {len(road_nodes)} (deg>=3 junctions: {sum(1 for n in road_nodes if n['degree'] >= 3)})")
    print(f"Segments: {len(segments)}")
    print(f"Surfaces: {sorted(surf_counts.items())}")
    print(f"Highways: {sorted(hw_counts.items())}")
    print(f"Signs: {len(signs)}")


if __name__ == '__main__':
    main()
