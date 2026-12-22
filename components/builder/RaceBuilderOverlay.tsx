'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Download,
  Flag,
  MapPin,
  Play,
  Plus,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react';
import {
  GraphSurface,
  HOGSBACK_WORLD_BUNDLE,
} from '@/lib/rally/hogsbackWorldBundle';

const HOGSBACK_GRAPH_EDGES = HOGSBACK_WORLD_BUNDLE.edges;
const HOGSBACK_GRAPH_META = HOGSBACK_WORLD_BUNDLE;
const HOGSBACK_LANDCOVER_POLYS = HOGSBACK_WORLD_BUNDLE.landcover;
const HOGSBACK_WATER_POLYS = HOGSBACK_WORLD_BUNDLE.waterPolygons;
const HOGSBACK_WATERWAYS = HOGSBACK_WORLD_BUNDLE.lines.waterways;
const HOGSBACK_CLIFFS = HOGSBACK_WORLD_BUNDLE.lines.cliffs;
const HOGSBACK_LANDMARKS = HOGSBACK_WORLD_BUNDLE.points.landmarks;
import {
  computeRallyRoute,
  pickRandomInterestingPins,
  RouteAnchorPin,
  RouteProfile,
  snapPinToGraph,
} from '@/lib/rally/builder/rallyPathRouter';
import { conditionRallySpline } from '@/lib/rally/builder/rallySplineConditioner';
import {
  AssetDensity,
  CustomStageRecipe,
  exportRecipeJson,
  hashRecipe,
  importRecipeJson,
  saveCustomStage,
  StageStylePreset,
  STYLE_PRESETS,
} from '@/lib/rally/builder/customStageStore';

interface RaceBuilderOverlayProps {
  onClose: () => void;
  onLaunchRecipe: (recipe: CustomStageRecipe) => void;
  onSavedStagesChange: (stages: CustomStageRecipe[]) => void;
}

const SURFACE_HEX: Record<GraphSurface, string> = {
  asphalt: '#9aa3ab',
  gravel: '#d4a84f',
  soil: '#b87a4b',
  wet_mud: '#5a7a76',
};

const ROUTE_PROFILE_OPTIONS: { id: RouteProfile; label: string }[] = [
  { id: 'rally_classic', label: 'Rally Classic' },
  { id: 'gravel_hunter', label: 'Gravel Hunter' },
  { id: 'tarmac_mixed', label: 'Tarmac Mixed' },
  { id: 'direct', label: 'Direct' },
];

const DENSITY_OPTIONS: { id: AssetDensity; label: string }[] = [
  { id: 'minimal', label: 'Minimal' },
  { id: 'club', label: 'Club' },
  { id: 'wrc', label: 'WRC' },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.round(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function RaceBuilderOverlay({
  onClose,
  onLaunchRecipe,
  onSavedStagesChange,
}: RaceBuilderOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const initialCut = useMemo(() => pickRandomInterestingPins(351048), []);
  const [startPin, setStartPin] = useState<RouteAnchorPin | null>(initialCut.start);
  const [endPin, setEndPin] = useState<RouteAnchorPin | null>(initialCut.end);
  const [waypoints, setWaypoints] = useState<RouteAnchorPin[]>([]);
  const [addingWaypoint, setAddingWaypoint] = useState(false);

  const [routeProfile, setRouteProfile] = useState<RouteProfile>('rally_classic');
  const [smoothing, setSmoothing] = useState(0.65);
  const [stylePreset, setStylePreset] = useState<StageStylePreset>('golden_clay');
  const [assetDensity, setAssetDensity] = useState<AssetDensity>('club');
  const [stageName, setStageName] = useState('Hogsback Custom Cut');
  const [manualName, setManualName] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Pan & zoom viewport in world XZ coordinates
  const bounds = HOGSBACK_GRAPH_META.boundsXZ;
  const centerX0 = (bounds.minX + bounds.maxX) * 0.5;
  const centerZ0 = (bounds.minZ + bounds.maxZ) * 0.5;
  const [view, setView] = useState({ cx: centerX0, cz: centerZ0, zoom: 1.0 });
  const dragRef = useRef<{ active: boolean; moved: boolean; lx: number; ly: number }>({
    active: false,
    moved: false,
    lx: 0,
    ly: 0,
  });

  // Compute routed & conditioned stage live
  const route = useMemo(() => {
    if (!startPin || !endPin) return null;
    return computeRallyRoute(startPin, endPin, waypoints, routeProfile);
  }, [startPin, endPin, waypoints, routeProfile]);

  const conditioned = useMemo(() => {
    if (!route) return null;
    return conditionRallySpline(route, smoothing);
  }, [route, smoothing]);

  useEffect(() => {
    if (!manualName && conditioned?.autoStageName) {
      setStageName(conditioned.autoStageName);
    }
  }, [conditioned?.autoStageName, manualName]);

  const getScale = useCallback(
    (w: number, h: number) => {
      const spanX = Math.max(100, bounds.maxX - bounds.minX);
      const spanZ = Math.max(100, bounds.maxZ - bounds.minZ);
      return Math.min((w - 56) / spanX, (h - 56) / spanZ) * view.zoom;
    },
    [bounds.maxX, bounds.maxZ, bounds.minX, bounds.minZ, view.zoom]
  );

  // Draw map canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(240, container.clientWidth);
    const h = Math.max(240, container.clientHeight);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const scale = getScale(w, h);
    const toSX = (wx: number) => w * 0.5 + (wx - view.cx) * scale;
    const toSY = (wz: number) => h * 0.5 + (wz - view.cz) * scale;

    // Background
    ctx.fillStyle = '#151210';
    ctx.fillRect(0, 0, w, h);

    // Subtle topographic grid
    ctx.strokeStyle = 'rgba(255,255,255,0.035)';
    ctx.lineWidth = 1;
    const stepM = 1000;
    const xStart = Math.floor((view.cx - w / (2 * scale)) / stepM) * stepM;
    const xEnd = view.cx + w / (2 * scale);
    for (let gx = xStart; gx <= xEnd; gx += stepM) {
      const sx = toSX(gx);
      ctx.beginPath();
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, h);
      ctx.stroke();
    }
    const zStart = Math.floor((view.cz - h / (2 * scale)) / stepM) * stepM;
    const zEnd = view.cz + h / (2 * scale);
    for (let gz = zStart; gz <= zEnd; gz += stepM) {
      const sy = toSY(gz);
      ctx.beginPath();
      ctx.moveTo(0, sy);
      ctx.lineTo(w, sy);
      ctx.stroke();
    }

    // 1. Landcover polygons (HogsbackWorldBundle v2 biomes + clear_zone open grass — zero buildings)
    for (let i = 0; i < HOGSBACK_LANDCOVER_POLYS.length; i++) {
      const poly = HOGSBACK_LANDCOVER_POLYS[i];
      if (poly.ring.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(toSX(poly.ring[0][0]), toSY(poly.ring[0][1]));
      for (let j = 1; j < poly.ring.length; j++) {
        ctx.lineTo(toSX(poly.ring[j][0]), toSY(poly.ring[j][1]));
      }
      ctx.closePath();
      if (poly.kind === 'forest_pine') {
        ctx.fillStyle = 'rgba(34, 82, 42, 0.42)';
      } else if (poly.kind === 'wood_indigenous') {
        ctx.fillStyle = 'rgba(52, 104, 52, 0.36)';
      } else if (poly.kind === 'scrub') {
        ctx.fillStyle = 'rgba(92, 114, 54, 0.28)';
      } else if (poly.kind === 'wetland') {
        ctx.fillStyle = 'rgba(58, 112, 98, 0.34)';
      } else if (poly.kind === 'rock_scree') {
        ctx.fillStyle = 'rgba(130, 128, 120, 0.34)';
      } else if (poly.kind === 'clear_zone') {
        ctx.fillStyle = 'rgba(128, 146, 98, 0.22)';
      } else {
        ctx.fillStyle = 'rgba(96, 124, 62, 0.2)';
      }
      ctx.fill();
    }

    // 2. Hydrology water bodies & waterways
    ctx.fillStyle = 'rgba(66, 138, 152, 0.42)';
    for (let i = 0; i < HOGSBACK_WATER_POLYS.length; i++) {
      const ring = HOGSBACK_WATER_POLYS[i].ring;
      if (ring.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(toSX(ring[0][0]), toSY(ring[0][1]));
      for (let j = 1; j < ring.length; j++) ctx.lineTo(toSX(ring[j][0]), toSY(ring[j][1]));
      ctx.closePath();
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(84, 178, 198, 0.56)';
    ctx.lineWidth = Math.max(1.1, scale * 7);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = 0; i < HOGSBACK_WATERWAYS.length; i++) {
      const ww = HOGSBACK_WATERWAYS[i];
      if (ww.pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toSX(ww.pts[0][0]), toSY(ww.pts[0][1]));
      for (let j = 1; j < ww.pts.length; j++) ctx.lineTo(toSX(ww.pts[j][0]), toSY(ww.pts[j][1]));
      ctx.stroke();
    }

    // 2b. Real cliff / escarpment lines
    ctx.strokeStyle = 'rgba(186, 168, 142, 0.58)';
    ctx.lineWidth = Math.max(1.2, scale * 5);
    for (let i = 0; i < HOGSBACK_CLIFFS.length; i++) {
      const cl = HOGSBACK_CLIFFS[i];
      if (cl.pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(toSX(cl.pts[0][0]), toSY(cl.pts[0][1]));
      for (let j = 1; j < cl.pts.length; j++) ctx.lineTo(toSX(cl.pts[j][0]), toSY(cl.pts[j][1]));
      ctx.stroke();
    }

    // 3. Road graph edges color-coded by surface (+ bridge/ford highlights)
    for (let i = 0; i < HOGSBACK_GRAPH_EDGES.length; i++) {
      const e = HOGSBACK_GRAPH_EDGES[i];
      ctx.strokeStyle = e.isBridge ? '#e2e8f0cc' : SURFACE_HEX[e.surface] + '77';
      ctx.lineWidth = e.highway === 'primary' || e.highway === 'secondary'
        ? Math.max(2.2, scale * 13)
        : e.highway === 'tertiary'
          ? Math.max(1.6, scale * 9)
          : Math.max(1.1, scale * 6);
      ctx.beginPath();
      ctx.moveTo(toSX(e.pts[0][0]), toSY(e.pts[0][1]));
      for (let j = 1; j < e.pts.length; j++) ctx.lineTo(toSX(e.pts[j][0]), toSY(e.pts[j][1]));
      ctx.stroke();
    }

    // 3b. Peaks & locality landmark labels
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < HOGSBACK_LANDMARKS.length; i++) {
      const lm = HOGSBACK_LANDMARKS[i];
      if (!lm.name) continue;
      const sx = toSX(lm.x);
      const sy = toSY(lm.z);
      if (sx < -40 || sx > w + 40 || sy < -20 || sy > h + 20) continue;
      if (lm.kind === 'peak' || lm.kind === 'saddle') {
        ctx.fillStyle = '#e7d5a8';
        ctx.beginPath();
        ctx.moveTo(sx, sy - 4.5);
        ctx.lineTo(sx - 4, sy + 3);
        ctx.lineTo(sx + 4, sy + 3);
        ctx.closePath();
        ctx.fill();
        ctx.font = '700 10px sans-serif';
        ctx.fillStyle = 'rgba(245, 239, 234, 0.85)';
        ctx.fillText(lm.name, sx, sy + 11);
      } else if (view.zoom >= 1.15) {
        ctx.font = '600 9px sans-serif';
        ctx.fillStyle = 'rgba(214, 206, 196, 0.58)';
        ctx.fillText(lm.name, sx, sy);
      }
    }

    // 4. Dashed raw OSM route
    if (route && route.points.length >= 2) {
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(toSX(route.points[0].x), toSY(route.points[0].z));
      for (let i = 1; i < route.points.length; i++) {
        ctx.lineTo(toSX(route.points[i].x), toSY(route.points[i].z));
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. Bold conditioned smoothed rally line (outer casing + surface-tinted core)
    if (conditioned && conditioned.samples.length >= 2) {
      const sArr = conditioned.samples;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.lineWidth = 6.5;
      ctx.beginPath();
      ctx.moveTo(toSX(sArr[conditioned.playStartIdx].x), toSY(sArr[conditioned.playStartIdx].z));
      for (let i = conditioned.playStartIdx + 1; i <= conditioned.playEndIdx; i++) {
        ctx.lineTo(toSX(sArr[i].x), toSY(sArr[i].z));
      }
      ctx.stroke();

      ctx.lineWidth = 3.5;
      for (let i = conditioned.playStartIdx; i < conditioned.playEndIdx; i++) {
        const a = sArr[i];
        const b = sArr[i + 1];
        ctx.strokeStyle = a.isBridge ? '#e2e8f0' : a.isFord ? '#38bdf8' : SURFACE_HEX[a.surface];
        ctx.beginPath();
        ctx.moveTo(toSX(a.x), toSY(a.z));
        ctx.lineTo(toSX(b.x), toSY(b.z));
        ctx.stroke();
      }
    }

    // 6. Draw pins (Start A, Waypoints, Finish B)
    const drawPin = (wx: number, wz: number, label: string, color: string) => {
      const sx = toSX(wx);
      const sy = toSY(wz);
      ctx.beginPath();
      ctx.arc(sx, sy, 10, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#181412';
      ctx.stroke();
      ctx.fillStyle = '#181412';
      ctx.font = '800 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, sx, sy + 0.5);
    };

    waypoints.forEach((wp, idx) => drawPin(wp.x, wp.z, String(idx + 1), '#f8fafc'));
    if (startPin) drawPin(startPin.x, startPin.z, 'A', '#22c55e');
    if (endPin) drawPin(endPin.x, endPin.z, 'B', '#ef4444');
  }, [conditioned, endPin, getScale, route, startPin, view, waypoints]);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const scale = getScale(rect.width, rect.height);
    return {
      wx: view.cx + (sx - rect.width * 0.5) / scale,
      wz: view.cz + (sy - rect.height * 0.5) / scale,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    dragRef.current = { active: true, moved: false, lx: e.clientX, ly: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current.active) return;
    const dx = e.clientX - dragRef.current.lx;
    const dy = e.clientY - dragRef.current.ly;
    if (Math.hypot(dx, dy) > 3) dragRef.current.moved = true;
    dragRef.current.lx = e.clientX;
    dragRef.current.ly = e.clientY;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scale = getScale(rect.width, rect.height);
    setView((prev) => ({ ...prev, cx: prev.cx - dx / scale, cz: prev.cz - dy / scale }));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasClick = dragRef.current.active && !dragRef.current.moved;
    dragRef.current.active = false;
    if (!wasClick) return;
    const world = screenToWorld(e.clientX, e.clientY);
    if (!world) return;
    const snapped = snapPinToGraph(world.wx, world.wz);
    if (addingWaypoint || e.button === 2) {
      setWaypoints((prev) => [...prev, snapped].slice(0, 5));
      setAddingWaypoint(false);
    } else if (!startPin || (startPin && endPin)) {
      setStartPin(snapped);
      setEndPin(null);
      setWaypoints([]);
    } else {
      setEndPin(snapped);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.18 : 0.85;
    setView((prev) => ({ ...prev, zoom: Math.max(0.7, Math.min(8.5, prev.zoom * factor)) }));
  };

  const buildRecipeObject = (): CustomStageRecipe | null => {
    if (!startPin || !endPin || !conditioned) return null;
    const base = {
      start: startPin,
      end: endPin,
      waypoints,
      routeProfile,
      smoothing,
    };
    return {
      id: `custom_${hashRecipe(base)}`,
      name: stageName.trim() || 'Hogsback Custom Cut',
      createdAt: new Date().toISOString(),
      ...base,
      stylePreset,
      assetDensity,
      distanceM: Math.round(conditioned.totalLengthM),
      elevMinM: Math.round(conditioned.elevMinM),
      elevMaxM: Math.round(conditioned.elevMaxM),
      cornerCount: conditioned.smoothedCornerCount,
      seed: Math.abs(parseInt(hashRecipe(base), 36)) || 351048,
    };
  };

  const handleBuildAndDrive = () => {
    const recipe = buildRecipeObject();
    if (!recipe) return;
    const next = saveCustomStage(recipe);
    onSavedStagesChange(next);
    onLaunchRecipe(recipe);
  };

  const handleSaveOnly = () => {
    const recipe = buildRecipeObject();
    if (!recipe) return;
    const next = saveCustomStage(recipe);
    onSavedStagesChange(next);
    setNotice(`Saved "${recipe.name}"`);
    setTimeout(() => setNotice(null), 2200);
  };

  const handleExport = () => {
    const recipe = buildRecipeObject();
    if (!recipe) return;
    const blob = new Blob([exportRecipeJson(recipe)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${recipe.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const txt = await file.text();
    const rec = importRecipeJson(txt);
    if (!rec) {
      setNotice('Invalid recipe JSON');
      return;
    }
    setStartPin(rec.start);
    setEndPin(rec.end);
    setWaypoints(rec.waypoints);
    setRouteProfile(rec.routeProfile);
    setSmoothing(rec.smoothing);
    setStylePreset(rec.stylePreset);
    setAssetDensity(rec.assetDensity);
    setStageName(rec.name);
    setManualName(true);
    setNotice(`Imported "${rec.name}"`);
    setTimeout(() => setNotice(null), 2200);
  };

  // Surface % breakdown
  const surfacePcts = useMemo(() => {
    if (!conditioned) return null;
    const total = Math.max(1, conditioned.totalLengthM);
    const s = conditioned.surfaceMeters;
    return {
      asphalt: Math.round((s.asphalt / total) * 100),
      gravel: Math.round((s.gravel / total) * 100),
      soil: Math.round((s.soil / total) * 100),
      wet_mud: Math.round((s.wet_mud / total) * 100),
    };
  }, [conditioned]);

  // Elevation sparkline SVG path
  const sparkPath = useMemo(() => {
    if (!conditioned || conditioned.samples.length < 2) return '';
    const minE = conditioned.elevMinM;
    const spanE = Math.max(8, conditioned.elevMaxM - minE);
    const pts: string[] = [];
    const lo = conditioned.playStartIdx;
    const hi = conditioned.playEndIdx;
    const step = Math.max(1, Math.floor((hi - lo) / 48));
    for (let i = lo; i <= hi; i += step) {
      const x = ((i - lo) / Math.max(1, hi - lo)) * 220;
      const y = 38 - ((conditioned.samples[i].elevM - minE) / spanE) * 32;
      pts.push(`${i === lo ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`);
    }
    return pts.join(' ');
  }, [conditioned]);

  return (
    <div className="fixed inset-0 z-50 flex flex-col lg:flex-row bg-[#14100E] text-[#F5EFEA]">
      {/* LEFT: Interactive 2D Hogsback OSM Map Canvas */}
      <div
        ref={containerRef}
        className="relative flex-1 min-h-[45vh] lg:min-h-0 select-none overflow-hidden"
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas
          ref={canvasRef}
          className="w-full h-full block cursor-crosshair touch-none"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onWheel={handleWheel}
        />

        {/* Top-left map header & graph legend */}
        <div className="pointer-events-none absolute top-3 left-3 bg-[#181412]/88 border border-white/12 rounded-lg px-3 py-2 text-[11px]">
          <div className="font-display italic text-base font-bold text-white leading-tight">
            HOGSBACK 2-POINT RACE BUILDER
          </div>
          <div className="text-[#C8BEB5] mt-0.5 font-mono-tabular">
            {HOGSBACK_GRAPH_META.stats.nodeCount} nodes · {HOGSBACK_GRAPH_META.stats.edgeCount} edges · {HOGSBACK_GRAPH_META.landcover.length} biomes · {HOGSBACK_GRAPH_META.stats.waterways} waterways · {HOGSBACK_GRAPH_META.stats.cliffs} cliffs
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[10px]">
            <span className="flex items-center gap-1"><i className="w-2.5 h-1 inline-block rounded bg-[#9aa3ab]" />Tar</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-1 inline-block rounded bg-[#d4a84f]" />Gravel</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-1 inline-block rounded bg-[#b87a4b]" />Soil</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-1 inline-block rounded bg-[#38bdf8]" />Ford</span>
            <span className="flex items-center gap-1"><i className="w-2.5 h-1 inline-block rounded bg-[#e2e8f0]" />Bridge</span>
            <span className="text-[#9e948c]">Dashed = Raw · Solid = Rally</span>
          </div>
        </div>

        {/* Bottom-left quick map hints */}
        <div className="pointer-events-none absolute bottom-3 left-3 bg-[#181412]/85 border border-white/10 rounded-md px-2.5 py-1 text-[10px] text-[#C8BEB5]">
          Click A (Start) then B (Finish) · Drag to pan · Scroll to zoom · Right-click for waypoint
        </div>

        <button
          type="button"
          onClick={onClose}
          className="absolute top-3 right-3 p-2 rounded-lg bg-[#181412]/90 hover:bg-[#2A221E] border border-white/14 text-white cursor-pointer"
          aria-label="Close Race Builder"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* RIGHT: Controls & Live Conditioned Stage Preview */}
      <div className="w-full lg:w-[348px] bg-[#1A1614] border-t lg:border-t-0 lg:border-l border-white/12 p-4 flex flex-col gap-3 overflow-y-auto max-h-[55vh] lg:max-h-full">
        <div>
          <label className="text-[10px] font-bold tracking-wider text-[#B5AAA2] uppercase">Stage Name</label>
          <input
            type="text"
            value={stageName}
            onChange={(e) => {
              setStageName(e.target.value);
              setManualName(e.target.value.trim().length > 0);
            }}
            maxLength={36}
            className="mt-1 w-full px-2.5 py-1.5 rounded-md bg-[#120F0D] border border-white/14 text-sm text-white focus:outline-none focus:border-[#E0A82E]"
          />
        </div>

        {/* Quick Pin Actions */}
        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => {
              if (!startPin || !endPin) return;
              setStartPin(endPin);
              setEndPin(startPin);
              setWaypoints((prev) => [...prev].reverse());
            }}
            className="px-2 py-1.5 rounded-md bg-white/8 hover:bg-white/14 border border-white/10 text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
          >
            <ArrowLeftRight className="w-3 h-3" /> Swap
          </button>
          <button
            type="button"
            onClick={() => setAddingWaypoint((v) => !v)}
            className={`px-2 py-1.5 rounded-md border text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer ${
              addingWaypoint
                ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                : 'bg-white/8 hover:bg-white/14 border-white/10 text-white'
            }`}
          >
            <Plus className="w-3 h-3" /> Via ({waypoints.length})
          </button>
          <button
            type="button"
            onClick={() => {
              const cut = pickRandomInterestingPins(Math.floor(Math.random() * 1e9));
              setStartPin(cut.start);
              setEndPin(cut.end);
              setWaypoints([]);
              setManualName(false);
            }}
            className="px-2 py-1.5 rounded-md bg-white/8 hover:bg-white/14 border border-white/10 text-[11px] font-semibold flex items-center justify-center gap-1 cursor-pointer"
          >
            <Shuffle className="w-3 h-3" /> Random
          </button>
        </div>

        {waypoints.length > 0 && (
          <button
            type="button"
            onClick={() => setWaypoints([])}
            className="text-[10px] text-[#C8BEB5] hover:text-white flex items-center gap-1 self-start cursor-pointer"
          >
            <Trash2 className="w-3 h-3" /> Clear waypoints
          </button>
        )}

        {/* Route Profile */}
        <div>
          <div className="text-[10px] font-bold tracking-wider text-[#B5AAA2] uppercase mb-1">Route Profile</div>
          <div className="grid grid-cols-2 gap-1.5">
            {ROUTE_PROFILE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRouteProfile(opt.id)}
                className={`px-2 py-1.5 rounded-md border text-xs font-semibold cursor-pointer ${
                  routeProfile === opt.id
                    ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                    : 'bg-white/6 border-white/10 text-[#D5CBC2] hover:bg-white/12'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Corner Smoothing Slider */}
        <div>
          <div className="flex items-center justify-between text-[10px] font-bold tracking-wider text-[#B5AAA2] uppercase">
            <span>Corner Smoothing</span>
            <span className="font-mono-tabular text-[#E0A82E]">{Math.round(smoothing * 100)}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={smoothing}
            onChange={(e) => setSmoothing(parseFloat(e.target.value))}
            className="mt-1 w-full accent-[#E0A82E]"
          />
        </div>

        {/* Stage Style Preset */}
        <div>
          <div className="text-[10px] font-bold tracking-wider text-[#B5AAA2] uppercase mb-1">Stage Weather</div>
          <select
            value={stylePreset}
            onChange={(e) => setStylePreset(e.target.value as StageStylePreset)}
            className="w-full px-2.5 py-1.5 rounded-md bg-[#120F0D] border border-white/14 text-xs text-white"
          >
            {(Object.keys(STYLE_PRESETS) as StageStylePreset[]).map((k) => (
              <option key={k} value={k}>
                {STYLE_PRESETS[k].label}
              </option>
            ))}
          </select>
        </div>

        {/* Asset Density */}
        <div>
          <div className="text-[10px] font-bold tracking-wider text-[#B5AAA2] uppercase mb-1">Rally Dressing</div>
          <div className="grid grid-cols-3 gap-1.5">
            {DENSITY_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setAssetDensity(opt.id)}
                className={`px-2 py-1 rounded-md border text-[11px] font-semibold cursor-pointer ${
                  assetDensity === opt.id
                    ? 'bg-[#B03A2E] border-[#E0A82E] text-white'
                    : 'bg-white/6 border-white/10 text-[#D5CBC2] hover:bg-white/12'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Live Telemetry & Elevation Sparkline */}
        {conditioned && surfacePcts ? (
          <div className="rounded-lg bg-[#120F0D] border border-white/12 p-3 flex flex-col gap-2">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div>
                <div className="text-[10px] text-[#9e948c]">Length</div>
                <div className="font-mono-tabular text-sm font-bold text-white">
                  {(conditioned.totalLengthM / 1000).toFixed(2)} km
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#9e948c]">Corners</div>
                <div className="font-mono-tabular text-sm font-bold text-[#E0A82E]">
                  {conditioned.smoothedCornerCount}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-[#9e948c]">Est. Time</div>
                <div className="font-mono-tabular text-sm font-bold text-white">
                  {formatDuration(conditioned.estimatedDriveSec)}
                </div>
              </div>
            </div>

            <div>
              <div className="flex justify-between text-[10px] text-[#B5AAA2] font-mono-tabular mb-0.5">
                <span>{Math.round(conditioned.elevMinM)}m</span>
                <span>{Math.round(conditioned.elevMaxM)}m ASL · {conditioned.severedSpurs.length} spurs</span>
              </div>
              <svg viewBox="0 0 220 42" className="w-full h-10 bg-white/4 rounded">
                <path d={sparkPath} fill="none" stroke="#E0A82E" strokeWidth="2" strokeLinejoin="round" />
              </svg>
            </div>

            {/* Surface Split Bar */}
            <div className="h-2 w-full rounded-full overflow-hidden flex bg-white/10">
              {surfacePcts.asphalt > 0 && (
                <div style={{ width: `${surfacePcts.asphalt}%`, backgroundColor: SURFACE_HEX.asphalt }} />
              )}
              {surfacePcts.gravel > 0 && (
                <div style={{ width: `${surfacePcts.gravel}%`, backgroundColor: SURFACE_HEX.gravel }} />
              )}
              {surfacePcts.soil > 0 && (
                <div style={{ width: `${surfacePcts.soil}%`, backgroundColor: SURFACE_HEX.soil }} />
              )}
              {surfacePcts.wet_mud > 0 && (
                <div style={{ width: `${surfacePcts.wet_mud}%`, backgroundColor: '#38bdf8' }} />
              )}
            </div>
            <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10px] text-[#C8BEB5] font-mono-tabular">
              {surfacePcts.asphalt > 0 && <span>Tar {surfacePcts.asphalt}%</span>}
              {surfacePcts.gravel > 0 && <span>Gravel {surfacePcts.gravel}%</span>}
              {surfacePcts.soil > 0 && <span>Soil {surfacePcts.soil}%</span>}
              {surfacePcts.wet_mud > 0 && <span>Ford {surfacePcts.wet_mud}%</span>}
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-[#120F0D] border border-white/12 p-3 text-xs text-[#B5AAA2] flex items-center gap-2">
            <MapPin className="w-4 h-4 text-[#E0A82E] shrink-0" />
            <span>{startPin ? 'Click a road point to place Finish (B).' : 'Click a road point to place Start (A).'}</span>
          </div>
        )}

        {notice && <div className="text-[11px] text-[#6EE7B7] font-semibold">{notice}</div>}

        {/* Action Buttons */}
        <button
          type="button"
          disabled={!conditioned}
          onClick={handleBuildAndDrive}
          className="w-full py-2.5 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] disabled:opacity-45 text-white font-display italic text-lg font-bold flex items-center justify-center gap-2 cursor-pointer"
        >
          <Play className="w-4 h-4 fill-current" />
          <span>Build &amp; Drive Stage</span>
        </button>

        <div className="grid grid-cols-3 gap-1.5 text-[11px]">
          <button
            type="button"
            disabled={!conditioned}
            onClick={handleSaveOnly}
            className="py-1.5 rounded-md bg-white/8 hover:bg-white/14 disabled:opacity-40 border border-white/10 font-semibold flex items-center justify-center gap-1 cursor-pointer"
          >
            <Flag className="w-3 h-3" /> Save
          </button>
          <button
            type="button"
            disabled={!conditioned}
            onClick={handleExport}
            className="py-1.5 rounded-md bg-white/8 hover:bg-white/14 disabled:opacity-40 border border-white/10 font-semibold flex items-center justify-center gap-1 cursor-pointer"
          >
            <Download className="w-3 h-3" /> JSON
          </button>
          <label className="py-1.5 rounded-md bg-white/8 hover:bg-white/14 border border-white/10 font-semibold flex items-center justify-center gap-1 cursor-pointer">
            Import
            <input type="file" accept="application/json" className="hidden" onChange={handleImport} />
          </label>
        </div>
      </div>
    </div>
  );
}
