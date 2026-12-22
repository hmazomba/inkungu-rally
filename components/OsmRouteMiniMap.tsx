'use client';

import React, { useId, useMemo } from 'react';
import { HOGSBACK_STAGE_CONTROL_POINTS, HOGSBACK_STAGE_META } from '@/lib/rally/hogsbackOsmData';

interface OsmRouteMiniMapProps {
  progress: number;
  mistLevel: number;
  controlPoints?: readonly (readonly [number, number, number])[];
  boundsXZ?: { minX: number; maxX: number; minZ: number; maxZ: number };
  label?: string;
}

const MAP_W = 128;
const MAP_H = 88;
const PAD = 9;

interface ProjectedTrace {
  screen: [number, number][];
  cumLen: number[];
  totalLen: number;
  pathD: string;
  startPt: [number, number];
  endPt: [number, number];
}

function projectTrace(
  points: readonly (readonly [number, number, number])[],
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
): ProjectedTrace {
  const spanX = Math.max(1, bounds.maxX - bounds.minX);
  const spanZ = Math.max(1, bounds.maxZ - bounds.minZ);
  const scale = Math.min((MAP_W - PAD * 2) / spanX, (MAP_H - PAD * 2) / spanZ);
  const offsetX = (MAP_W - spanX * scale) * 0.5;
  const offsetY = (MAP_H - spanZ * scale) * 0.5;

  const screen: [number, number][] = points.map(([x, , z]) => [
    offsetX + (x - bounds.minX) * scale,
    offsetY + (z - bounds.minZ) * scale,
  ]);
  const cumLen: number[] = [0];
  for (let i = 1; i < screen.length; i++) {
    cumLen.push(cumLen[i - 1] + Math.hypot(screen[i][0] - screen[i - 1][0], screen[i][1] - screen[i - 1][1]));
  }
  const totalLen = cumLen[cumLen.length - 1] || 1;
  const pathD = screen.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  return {
    screen,
    cumLen,
    totalLen,
    pathD,
    startPt: screen[0] ?? [MAP_W / 2, MAP_H / 2],
    endPt: screen[screen.length - 1] ?? [MAP_W / 2, MAP_H / 2],
  };
}

function sampleTraceAtProgress(trace: ProjectedTrace, progress: number): [number, number] {
  const targetLen = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0)) * trace.totalLen;
  for (let i = 1; i < trace.cumLen.length; i++) {
    if (trace.cumLen[i] >= targetLen) {
      const span = Math.max(1e-6, trace.cumLen[i] - trace.cumLen[i - 1]);
      const t = (targetLen - trace.cumLen[i - 1]) / span;
      return [
        trace.screen[i - 1][0] + (trace.screen[i][0] - trace.screen[i - 1][0]) * t,
        trace.screen[i - 1][1] + (trace.screen[i][1] - trace.screen[i - 1][1]) * t,
      ];
    }
  }
  return trace.endPt;
}

const DEFAULT_TRACE = projectTrace(HOGSBACK_STAGE_CONTROL_POINTS, HOGSBACK_STAGE_META.boundsXZ);

export default function OsmRouteMiniMap({
  progress,
  mistLevel,
  controlPoints,
  boundsXZ,
  label = 'R345 Hogsback Pass',
}: OsmRouteMiniMapProps) {
  const uid = useId().replace(/:/g, '');
  const trace = useMemo(
    () => (controlPoints && boundsXZ ? projectTrace(controlPoints, boundsXZ) : DEFAULT_TRACE),
    [controlPoints, boundsXZ]
  );
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const [carX, carY] = sampleTraceAtProgress(trace, clamped);
  const doneLen = clamped * trace.totalLen;
  const routeStroke = mistLevel > 0.35 ? '#B7D3E3' : '#E0A82E';

  return (
    <div className="mt-1.5">
      <svg
        id={`osm-minimap-${uid}`}
        viewBox={`0 0 ${MAP_W} ${MAP_H}`}
        className="block w-full h-[76px]"
        role="img"
        aria-label={`Live ${label} GPS trace at ${Math.round(clamped * 100)} percent progress`}
      >
        <path
          d={trace.pathD}
          fill="none"
          stroke="rgba(212,200,190,0.34)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d={trace.pathD}
          fill="none"
          stroke={routeStroke}
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={`${doneLen.toFixed(1)} ${trace.totalLen.toFixed(1)}`}
        />
        <circle cx={trace.startPt[0]} cy={trace.startPt[1]} r="2.4" fill="#B03A2E" />
        <circle cx={trace.endPt[0]} cy={trace.endPt[1]} r="2.4" fill="#C8DCE6" />
        <circle
          cx={carX}
          cy={carY}
          r="3.1"
          fill={routeStroke}
          stroke="#FFFFFF"
          strokeWidth="1.3"
        />
      </svg>
    </div>
  );
}
