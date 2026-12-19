'use client';

import React, { useId } from 'react';
import {
  buildStageElevationProfile,
  sampleElevationProfileAtProgress,
  StageElevationProfile,
} from '@/lib/rally/elevationProfile';

interface ElevationProfileMiniMapProps {
  progress: number;
  elevationM: number;
  mistLevel: number;
}

const CHART_W = 248;
const CHART_H = 56;
const PAD_X = 6;
const PAD_TOP = 8;
const PAD_BOTTOM = 7;

// Build once at module load so React HUD updates perform zero spline sampling allocations.
const STAGE_PROFILE: StageElevationProfile = buildStageElevationProfile(undefined, 76);

function toX(progress: number): number {
  return PAD_X + Math.min(1, Math.max(0, progress)) * (CHART_W - PAD_X * 2);
}

function toY(elevationM: number, minM: number, maxM: number): number {
  const span = Math.max(1, maxM - minM);
  const norm = Math.min(1, Math.max(0, (elevationM - minM) / span));
  return CHART_H - PAD_BOTTOM - norm * (CHART_H - PAD_TOP - PAD_BOTTOM);
}

const LINE_PATH = STAGE_PROFILE.points
  .map((pt, i) => {
    const x = toX(pt.progress).toFixed(1);
    const y = toY(pt.elevationM, STAGE_PROFILE.minElevationM, STAGE_PROFILE.maxElevationM).toFixed(1);
    return `${i === 0 ? 'M' : 'L'}${x},${y}`;
  })
  .join(' ');

const BASE_Y = (CHART_H - PAD_BOTTOM).toFixed(1);
const AREA_PATH = `${LINE_PATH} L${toX(1).toFixed(1)},${BASE_Y} L${toX(0).toFixed(1)},${BASE_Y} Z`;

const MIST_START_X = toX(STAGE_PROFILE.mistStartProgress);
const SAWMILL_X = toX(STAGE_PROFILE.landmarks.find((l) => l.id === 'sawmill')?.progress ?? 0.21);
const SUMMIT_Y = toY(STAGE_PROFILE.maxElevationM, STAGE_PROFILE.minElevationM, STAGE_PROFILE.maxElevationM);
const MID_Y = toY(910, STAGE_PROFILE.minElevationM, STAGE_PROFILE.maxElevationM);

export default function ElevationProfileMiniMap({
  progress,
  elevationM,
  mistLevel,
}: ElevationProfileMiniMapProps) {
  const uid = useId().replace(/:/g, '');
  const clipDoneId = `elev-done-${uid}`;
  const clipMistId = `elev-mist-${uid}`;
  const doneGradId = `elev-grad-${uid}`;
  const fillDoneGradId = `elev-fill-${uid}`;
  const mistGradId = `elev-mist-bg-${uid}`;

  const clampedProgress = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  const carX = toX(clampedProgress);
  const curveElev = sampleElevationProfileAtProgress(STAGE_PROFILE, clampedProgress);
  const markerElev = Number.isFinite(elevationM) ? elevationM : curveElev;
  const carY = toY(markerElev, STAGE_PROFILE.minElevationM, STAGE_PROFILE.maxElevationM);

  const markerFill = mistLevel > 0.35 ? '#C8DCE6' : '#E0A82E';

  return (
    <div className="mt-2 rounded bg-[#100D0B]/70 border border-white/8 px-1 py-0.5">
      <svg
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        className="block w-full h-14"
        role="img"
        aria-label={`Stage elevation profile at ${Math.round(clampedProgress * 100)} percent and ${Math.round(markerElev)} meters`}
      >
        <defs>
          <clipPath id={clipDoneId}>
            <rect x="0" y="0" width={carX} height={CHART_H} />
          </clipPath>
          <clipPath id={clipMistId}>
            <rect x={MIST_START_X} y="0" width={CHART_W - MIST_START_X} height={CHART_H} />
          </clipPath>
          <linearGradient id={doneGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#B03A2E" />
            <stop offset="28%" stopColor="#E0A82E" />
            <stop offset="52%" stopColor="#9FC0D1" />
            <stop offset="100%" stopColor="#C8DCE6" />
          </linearGradient>
          <linearGradient id={fillDoneGradId} x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor={mistLevel > 0.35 ? '#9FC0D1' : '#E0A82E'} stopOpacity="0.34" />
            <stop offset="100%" stopColor="#181412" stopOpacity="0.04" />
          </linearGradient>
          <linearGradient id={mistGradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#A9C4D4" stopOpacity="0.02" />
            <stop offset="22%" stopColor="#A9C4D4" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#C6D9E4" stopOpacity="0.24" />
          </linearGradient>
        </defs>

        {/* Amathole mist forest zone shading */}
        <g clipPath={`url(#${clipMistId})`}>
          <rect
            x={MIST_START_X}
            y={PAD_TOP - 2}
            width={CHART_W - MIST_START_X - PAD_X}
            height={CHART_H - PAD_TOP - PAD_BOTTOM + 2}
            fill={`url(#${mistGradId})`}
          />
          {/* Subtle static cloud wisps marking the misty plateau band */}
          <path
            d={`M${(MIST_START_X + 6).toFixed(1)},26 Q${(MIST_START_X + 26).toFixed(1)},20 ${(MIST_START_X + 48).toFixed(1)},26 T${(CHART_W - 14).toFixed(1)},24`}
            fill="none"
            stroke="rgba(218,232,240,0.22)"
            strokeWidth="1.2"
          />
        </g>

        {/* Horizontal altitude guide lines */}
        <line
          x1={PAD_X}
          y1={SUMMIT_Y}
          x2={CHART_W - PAD_X}
          y2={SUMMIT_Y}
          stroke="rgba(255,255,255,0.08)"
          strokeDasharray="2 3"
          strokeWidth="0.75"
        />
        <line
          x1={PAD_X}
          y1={MID_Y}
          x2={CHART_W - PAD_X}
          y2={MID_Y}
          stroke="rgba(255,255,255,0.08)"
          strokeDasharray="2 3"
          strokeWidth="0.75"
        />

        {/* Landmark vertical ticks (Sawmill & Amathole Mist entry) */}
        <line
          x1={SAWMILL_X}
          y1={PAD_TOP}
          x2={SAWMILL_X}
          y2={CHART_H - PAD_BOTTOM}
          stroke="rgba(224,168,46,0.28)"
          strokeDasharray="1.5 2.5"
          strokeWidth="0.75"
        />
        <line
          x1={MIST_START_X}
          y1={PAD_TOP}
          x2={MIST_START_X}
          y2={CHART_H - PAD_BOTTOM}
          stroke="rgba(169,196,212,0.45)"
          strokeDasharray="2 2"
          strokeWidth="0.8"
        />

        {/* Baseline */}
        <line
          x1={PAD_X}
          y1={CHART_H - PAD_BOTTOM}
          x2={CHART_W - PAD_X}
          y2={CHART_H - PAD_BOTTOM}
          stroke="rgba(255,255,255,0.14)"
          strokeWidth="0.8"
        />

        {/* Uncompleted stage terrain silhouette */}
        <path d={AREA_PATH} fill="rgba(255,255,255,0.06)" />
        <path
          d={LINE_PATH}
          fill="none"
          stroke="rgba(212,200,190,0.42)"
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* Completed climb fill & route line */}
        <g clipPath={`url(#${clipDoneId})`}>
          <path d={AREA_PATH} fill={`url(#${fillDoneGradId})`} />
          <path
            d={LINE_PATH}
            fill="none"
            stroke={`url(#${doneGradId})`}
            strokeWidth="2.2"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </g>

        {/* Mist zone & Sawmill micro labels */}
        <text
          x={SAWMILL_X + 2}
          y={CHART_H - 1.2}
          fontSize="6"
          fill="rgba(224,168,46,0.72)"
          fontFamily="monospace"
        >
          SAW
        </text>
        <text
          x={MIST_START_X + 3}
          y={PAD_TOP + 5.5}
          fontSize="6.2"
          fill="rgba(204,224,235,0.78)"
          fontFamily="monospace"
        >
          MIST FOREST
        </text>

        {/* Current car vertical reference line & static marker */}
        <line
          x1={carX}
          y1={carY}
          x2={carX}
          y2={CHART_H - PAD_BOTTOM}
          stroke="rgba(255,255,255,0.42)"
          strokeWidth="0.85"
        />
        <circle
          cx={carX}
          cy={carY}
          r="3.2"
          fill={markerFill}
          stroke="#FFFFFF"
          strokeWidth="1.4"
        />
      </svg>
    </div>
  );
}
