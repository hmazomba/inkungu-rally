'use client';

import React, { useId } from 'react';
import { HOGSBACK_STAGE_CONTROL_POINTS, HOGSBACK_STAGE_META } from '@/lib/rally/hogsbackOsmData';

interface OsmRouteMiniMapProps {
  progress: number;
  mistLevel: number;
}

const MAP_W = 128;
const MAP_H = 88;
const PAD = 9;

const { minX, maxX, minZ, maxZ } = HOGSBACK_STAGE_META.boundsXZ;
const SPAN_X = Math.max(1, maxX - minX);
const SPAN_Z = Math.max(1, maxZ - minZ);
const SCALE = Math.min((MAP_W - PAD * 2) / SPAN_X, (MAP_H - PAD * 2) / SPAN_Z);
const OFFSET_X = (MAP_W - SPAN_X * SCALE) * 0.5;
const OFFSET_Y = (MAP_H - SPAN_Z * SCALE) * 0.5;

// World frame: X = East (right), Z = -North (up on map -> smaller screen Y when Z is more negative)
function toMap(x: number, z: number): [number, number] {
  return [
    OFFSET_X + (x - minX) * SCALE,
    OFFSET_Y + (z - minZ) * SCALE,
  ];
}

const STAGE_SCREEN = HOGSBACK_STAGE_CONTROL_POINTS.map(([x, , z]) => toMap(x, z));
const STAGE_CUM_LEN: number[] = [0];
for (let i = 1; i < STAGE_SCREEN.length; i++) {
  const dx = STAGE_SCREEN[i][0] - STAGE_SCREEN[i - 1][0];
  const dy = STAGE_SCREEN[i][1] - STAGE_SCREEN[i - 1][1];
  STAGE_CUM_LEN.push(STAGE_CUM_LEN[i - 1] + Math.hypot(dx, dy));
}
const STAGE_TOTAL_LEN = STAGE_CUM_LEN[STAGE_CUM_LEN.length - 1] || 1;

const STAGE_PATH_D = STAGE_SCREEN.map(
  ([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`
).join(' ');

const START_PT = STAGE_SCREEN[0];
const END_PT = STAGE_SCREEN[STAGE_SCREEN.length - 1];

function sampleStageAtProgress(progress: number): [number, number] {
  const targetLen = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0)) * STAGE_TOTAL_LEN;
  for (let i = 1; i < STAGE_CUM_LEN.length; i++) {
    if (STAGE_CUM_LEN[i] >= targetLen) {
      const span = Math.max(1e-6, STAGE_CUM_LEN[i] - STAGE_CUM_LEN[i - 1]);
      const t = (targetLen - STAGE_CUM_LEN[i - 1]) / span;
      return [
        STAGE_SCREEN[i - 1][0] + (STAGE_SCREEN[i][0] - STAGE_SCREEN[i - 1][0]) * t,
        STAGE_SCREEN[i - 1][1] + (STAGE_SCREEN[i][1] - STAGE_SCREEN[i - 1][1]) * t,
      ];
    }
  }
  return END_PT;
}

export default function OsmRouteMiniMap({ progress, mistLevel }: OsmRouteMiniMapProps) {
  const uid = useId().replace(/:/g, '');
  const clamped = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const [carX, carY] = sampleStageAtProgress(clamped);
  const doneLen = clamped * STAGE_TOTAL_LEN;
  const routeStroke = mistLevel > 0.35 ? '#B7D3E3' : '#E0A82E';

  return (
    <div className="mt-2 pt-2 border-t border-white/10">
      <div className="flex items-center justify-between text-[10px] tracking-wider text-[#A89E95] mb-1">
        <span>R345 GPS · 1:1</span>
        <span>N ↑</span>
      </div>
      <div className="rounded bg-[#100D0B]/75 border border-white/8 overflow-hidden">
        <svg
          id={`osm-minimap-${uid}`}
          viewBox={`0 0 ${MAP_W} ${MAP_H}`}
          className="block w-full h-[84px]"
          role="img"
          aria-label={`Live 1 to 1 R345 Hogsback Pass GPS trace at ${Math.round(clamped * 100)} percent progress`}
        >
          {/* Real R345 switchbacks (uncompleted) */}
          <path
            d={STAGE_PATH_D}
            fill="none"
            stroke="rgba(212,200,190,0.34)"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {/* Driven R345 progress highlight */}
          <path
            d={STAGE_PATH_D}
            fill="none"
            stroke={routeStroke}
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray={`${doneLen.toFixed(1)} ${STAGE_TOTAL_LEN.toFixed(1)}`}
          />

          {/* Start & Hogsback Summit markers */}
          <circle cx={START_PT[0]} cy={START_PT[1]} r="2.2" fill="#B03A2E" />
          <circle cx={END_PT[0]} cy={END_PT[1]} r="2.4" fill="#C8DCE6" />
          <text
            x={Math.min(MAP_W - 24, START_PT[0] + 4)}
            y={Math.min(MAP_H - 2, START_PT[1] + 2)}
            fontSize="5.8"
            fill="rgba(230,213,195,0.78)"
            fontFamily="monospace"
          >
            PASS
          </text>
          <text
            x={Math.max(4, END_PT[0] - 32)}
            y={Math.max(7, END_PT[1] - 3)}
            fontSize="5.8"
            fill="rgba(204,224,235,0.88)"
            fontFamily="monospace"
          >
            HOGSBACK
          </text>

          {/* Live car marker along the real R345 GPS trace */}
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
    </div>
  );
}
