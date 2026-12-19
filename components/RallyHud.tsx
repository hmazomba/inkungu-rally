'use client';

import React from 'react';
import {
  Camera,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Mountain,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import { getCameraModeLabel } from '@/lib/rally/cameraModes';
import { getAltitudeGainM } from '@/lib/rally/elevationProfile';
import { ControlInputs, TelemetrySnapshot } from '@/lib/rally/types';
import ElevationProfileMiniMap from './ElevationProfileMiniMap';
import FreeRoamMiniMap from './FreeRoamMiniMap';
import OsmRouteMiniMap from './OsmRouteMiniMap';

interface RallyHudProps {
  telemetry: TelemetrySnapshot;
  muted: boolean;
  coDriverMuted: boolean;
  onToggleCoDriver: () => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onCycleCamera: () => void;
  onResetStage: () => void;
  touchInputsRef: React.MutableRefObject<ControlInputs>;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function StageElevationProfile({
  profile,
  progress,
}: {
  profile: readonly number[];
  progress: number;
}) {
  if (profile.length < 2) return null;
  const w = 236;
  const h = 38;
  const minE = Math.min(...profile);
  const maxE = Math.max(...profile);
  const span = Math.max(10, maxE - minE);
  const pts = profile.map((e, i) => {
    const x = (i / (profile.length - 1)) * w;
    const y = h - 5 - ((e - minE) / span) * (h - 10);
    return [x, y] as const;
  });
  const lineD = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const fillD = `${lineD} L${w},${h} L0,${h} Z`;
  const idx = Math.min(pts.length - 1, Math.max(0, Math.round(progress * (pts.length - 1))));
  const [px, py] = pts[idx];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="mt-1.5 block w-full h-[38px]" aria-label="Stage elevation profile">
      <path d={fillD} fill="rgba(224,168,46,0.16)" />
      <path d={lineD} fill="none" stroke="#E0A82E" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx={px} cy={py} r="3.2" fill="#F5EFEA" stroke="#181412" strokeWidth="1" />
    </svg>
  );
}

function PaceNoteIcon({ direction }: { direction: TelemetrySnapshot['paceNote']['direction'] }) {
  const cls = 'w-7 h-7 text-white';
  switch (direction) {
    case 'left':
    case 'hairpin-left':
      return <CornerUpLeft className={cls} strokeWidth={2.6} />;
    case 'right':
    case 'hairpin-right':
      return <CornerUpRight className={cls} strokeWidth={2.6} />;
    case 'drift':
      return <Waves className={cls} strokeWidth={2.4} />;
    case 'finish':
      return <Flag className={cls} strokeWidth={2.4} />;
    default:
      return <Mountain className={cls} strokeWidth={2.4} />;
  }
}

export default function RallyHud({
  telemetry,
  muted,
  coDriverMuted,
  onToggleCoDriver,
  onToggleMute,
  onTogglePause,
  onCycleCamera,
  onResetStage,
  touchInputsRef,
}: RallyHudProps) {
  const rpmPct = Math.min(100, Math.max(8, (telemetry.rpm / Math.max(5000, telemetry.redlineRpm || 7500)) * 100));
  const cameraModeLabel = getCameraModeLabel(telemetry.cameraMode);
  const isFreeRoam = telemetry.driveMode === 'freeroam';
  const isNetworkStage = telemetry.driveMode === 'network_stage';
  const showCountdown =
    isNetworkStage && !telemetry.stageStarted && (telemetry.stageCountdownSec ?? 0) > 0.05;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-6">
      {/* Start Line Countdown for Sliced Rally Stages */}
      {showCountdown && (
        <div className="fixed inset-x-0 top-1/3 flex justify-center pointer-events-none z-30">
          <div className="font-display italic font-extrabold text-7xl sm:text-8xl text-[#E0A82E] drop-shadow-[0_4px_18px_rgba(0,0,0,0.75)]">
            {Math.ceil(telemetry.stageCountdownSec ?? 1)}
          </div>
        </div>
      )}

      {/* TOP BAR: Compact Stage/Pace-Note Card (center) + Utility Buttons (top-right) */}
      <div className="flex items-start justify-between gap-4">
        {/* Top-Left: Free-Roam / Stage Cut Network Map OR Stage Clock & R345 Mini-Map */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2 text-[#F5EFEA] w-44">
          {isFreeRoam ? (
            <FreeRoamMiniMap
              posX={telemetry.posX ?? 0}
              posZ={telemetry.posZ ?? 0}
              yaw={telemetry.yaw ?? 0}
              surface={telemetry.osmSurface ?? 'soil'}
            />
          ) : isNetworkStage ? (
            <>
              <div className="font-mono-tabular text-lg font-bold leading-none tracking-tight">
                {formatTime(telemetry.elapsedSec)}
              </div>
              <div className="mt-1 flex items-center justify-between gap-1 text-[11px] text-[#C8BEB5]">
                <span className="font-mono-tabular">{telemetry.distanceM}m / {telemetry.totalDistanceM}m</span>
              </div>
              <FreeRoamMiniMap
                posX={telemetry.posX ?? 0}
                posZ={telemetry.posZ ?? 0}
                yaw={telemetry.yaw ?? 0}
                surface={telemetry.osmSurface ?? 'soil'}
                stagePathXZ={telemetry.stagePathXZ}
              />
            </>
          ) : (
            <>
              <div className="font-mono-tabular text-lg font-bold leading-none tracking-tight">
                {formatTime(telemetry.elapsedSec)}
              </div>
              <div className="mt-1 flex items-center gap-2 text-[11px] text-[#C8BEB5]">
                <span className="font-mono-tabular">{telemetry.distanceM}m / {telemetry.totalDistanceM}m</span>
              </div>
              <OsmRouteMiniMap progress={telemetry.progress} mistLevel={telemetry.mistLevel} />
            </>
          )}
        </div>

        {/* Top-Center: Active Road & Surface (Free-Roam) OR Rally Pace Note (Stage / Stage Rally) */}
        <div className="flex flex-col items-center text-center">
          {isFreeRoam ? (
            <div className="bg-[#181412]/78 border border-white/14 rounded-lg px-4 py-2 text-center">
              <div className="text-[11px] font-semibold tracking-wider text-[#E6D5C3]">
                {telemetry.roadLabel ?? telemetry.zoneLabel}
                <span className="mx-1.5 text-white/40" aria-hidden="true">·</span>
                <span className="text-[#E0A82E]">{telemetry.surfaceLabel}</span>
              </div>
              <div className="text-[10px] tracking-wide text-[#B5AAA2] mt-0.5">
                FREE-ROAM · HOGSBACK OSM NETWORK
              </div>
            </div>
          ) : (
            <div className="bg-[#181412]/78 border border-white/14 rounded-lg px-4 py-2 flex items-center gap-3">
              <div className="w-10 h-10 rounded-md bg-[#D6A128] border border-white/30 flex items-center justify-center shrink-0">
                <PaceNoteIcon direction={telemetry.paceNote.direction} />
              </div>

              <div className="text-left">
                <div className="text-[11px] font-semibold tracking-wider text-[#E6D5C3]">
                  {telemetry.zoneLabel}
                </div>
                <div className="font-display italic text-lg font-bold leading-tight text-white">
                  {telemetry.paceNote.callText}
                </div>
              </div>
            </div>
          )}

          {isNetworkStage && telemetry.stageWrongWay && (
            <div className="mt-2 px-3.5 py-1.5 rounded-md bg-[#B03A2E]/94 border border-[#E0A82E] text-white text-xs font-bold tracking-wider">
              WRONG WAY — TURN AROUND [R]
            </div>
          )}

          {isNetworkStage && !telemetry.stageWrongWay && telemetry.stageSplitLabel && (
            <div className="mt-2 px-3.5 py-1 rounded-md bg-[#181412]/90 border border-white/16 text-xs font-bold font-mono-tabular">
              <span className="text-[#E6D5C3]">{telemetry.stageSplitLabel}</span>
              {typeof telemetry.stageSplitDeltaSec === 'number' && (
                <span
                  className={
                    telemetry.stageSplitDeltaSec <= 0 ? 'ml-2 text-[#4CC982]' : 'ml-2 text-[#E86655]'
                  }
                >
                  {telemetry.stageSplitDeltaSec <= 0 ? '' : '+'}
                  {telemetry.stageSplitDeltaSec.toFixed(2)}s
                </span>
              )}
            </div>
          )}

          {(isFreeRoam || isNetworkStage) && !telemetry.stageWrongWay && telemetry.offTrackWarning && (
            <div className="mt-2 px-3 py-1 rounded-md bg-[#181412]/86 border border-white/16 text-[#E6D5C3] text-[11px] font-medium tracking-wide">
              Off Road · Press R to snap back
            </div>
          )}

          {!isFreeRoam && !isNetworkStage && telemetry.offTrackWarning && (
            <div className="mt-2 px-3.5 py-1.5 rounded-md bg-[#B03A2E]/92 border border-[#E0A82E] text-white text-xs font-bold tracking-wide font-mono-tabular shadow-md">
              OFF TRACK — RESET IN {telemetry.offRoadSecondsRemaining.toFixed(1)}s [R]
            </div>
          )}

          {!isFreeRoam && !isNetworkStage && !telemetry.offTrackWarning && telemetry.recoveryNotice === 'cliff_drop' && (
            <div className="mt-2 px-3.5 py-1.5 rounded-md bg-[#181412]/90 border border-[#E0A82E] text-[#E0A82E] text-xs font-bold tracking-wide shadow-md">
              CLIFF DROP — RECOVERED TO TRACK
            </div>
          )}
        </div>

        {/* Top-Right: Minimal Functional Controls */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onCycleCamera}
            aria-label={`Camera mode: ${cameraModeLabel}. Cycle camera (C)`}
            title={`Camera mode: ${cameraModeLabel} (Cycle with C)`}
            className="h-9 px-2.5 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-xs font-medium text-[#F5EFEA] flex items-center gap-1.5 transition-colors"
          >
            <Camera className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{cameraModeLabel}</span>
          </button>
          <button
            type="button"
            onClick={onResetStage}
            title={isFreeRoam ? 'Respawn on Spawn Road (R)' : 'Reset Stage (R)'}
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] flex items-center justify-center transition-colors"
            aria-label={isFreeRoam ? 'Respawn on Spawn Road' : 'Reset Stage'}
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          {!isFreeRoam && (
            <button
              type="button"
              onClick={onToggleCoDriver}
              aria-label={coDriverMuted ? 'Unmute co-driver' : 'Mute co-driver'}
              aria-pressed={coDriverMuted}
              className="h-9 px-2 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-xs text-[#F5EFEA]"
            >
              {coDriverMuted ? 'Notes off' : 'Notes on'}
            </button>
          )}
          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] flex items-center justify-center transition-colors"
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            title="Pause (Esc)"
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] flex items-center justify-center transition-colors"
            aria-label="Pause Game"
          >
            <Pause className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* BOTTOM PERIMETER CLUSTERS (85%+ center playfield completely unobstructed) */}
      <div className="flex items-end justify-between gap-4">
        {/* Bottom-Left: Elevation Profile (Classic Stage & Sliced Stage) OR Current Elevation & Surface (Free-Roam) */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2.5 w-64 sm:w-72 text-[#F5EFEA]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-[#D4C8BE] font-medium truncate">
              {telemetry.roadRef ? `${telemetry.roadRef} · ` : ''}
              {telemetry.surfaceLabel}
            </span>
            <span className="font-mono-tabular whitespace-nowrap">
              {!isFreeRoam && !isNetworkStage && (
                <span className="text-[#A89E95] mr-1.5">+{getAltitudeGainM(telemetry.elevationM)}m</span>
              )}
              <span className="text-[#E0A82E] font-semibold">{telemetry.elevationM}m ASL</span>
            </span>
          </div>
          {isNetworkStage && telemetry.stageElevProfile && telemetry.stageElevProfile.length >= 2 ? (
            <>
              <StageElevationProfile profile={telemetry.stageElevProfile} progress={telemetry.progress} />
              <div className="mt-1 flex items-center justify-between text-[11px] text-[#A89E95]">
                <span className="truncate">{telemetry.roadLabel ?? telemetry.stageName ?? 'Stage Cut'}</span>
                <span className="font-mono-tabular ml-2 shrink-0 text-[#C8D8E0]">
                  {Math.min(...telemetry.stageElevProfile)}–{Math.max(...telemetry.stageElevProfile)}m
                </span>
              </div>
            </>
          ) : isFreeRoam || isNetworkStage ? (
            <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#A89E95]">
              <span className="truncate">{telemetry.roadLabel ?? telemetry.stageName ?? 'Hogsback Network'}</span>
              <span className={telemetry.mistLevel > 0.25 ? 'text-[#C8D8E0] font-medium ml-2 shrink-0' : 'text-[#A89E95] ml-2 shrink-0'}>
                {telemetry.atmosphereLabel}
              </span>
            </div>
          ) : (
            <>
              <ElevationProfileMiniMap
                progress={telemetry.progress}
                elevationM={telemetry.elevationM}
                mistLevel={telemetry.mistLevel}
              />
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#A89E95]">
                <span>Alice 520m</span>
                <span className={telemetry.mistLevel > 0.25 ? 'text-[#C8D8E0] font-medium' : 'text-[#A89E95]'}>
                  {telemetry.atmosphereLabel}
                </span>
                <span>Hogsback 1,300m</span>
              </div>
            </>
          )}
        </div>

        {/* Touch Controls (visible on touch / small screens only) */}
        <div className="pointer-events-auto flex md:hidden items-center gap-2">
          <button
            type="button"
            onPointerDown={() => (touchInputsRef.current.steer = -1)}
            onPointerUp={() => (touchInputsRef.current.steer = 0)}
            onPointerLeave={() => (touchInputsRef.current.steer = 0)}
            className="w-12 h-12 rounded-lg bg-[#181412]/85 border border-white/20 text-white font-bold"
          >
            L
          </button>
          <button
            type="button"
            onPointerDown={() => (touchInputsRef.current.steer = 1)}
            onPointerUp={() => (touchInputsRef.current.steer = 0)}
            onPointerLeave={() => (touchInputsRef.current.steer = 0)}
            className="w-12 h-12 rounded-lg bg-[#181412]/85 border border-white/20 text-white font-bold"
          >
            R
          </button>
          <button
            type="button"
            onPointerDown={() => (touchInputsRef.current.handbrake = true)}
            onPointerUp={() => (touchInputsRef.current.handbrake = false)}
            onPointerLeave={() => (touchInputsRef.current.handbrake = false)}
            className="px-3 h-12 rounded-lg bg-[#D6A128]/90 text-[#181412] text-xs font-bold"
          >
            HB
          </button>
          <button
            type="button"
            onPointerDown={() => (touchInputsRef.current.throttle = 1)}
            onPointerUp={() => (touchInputsRef.current.throttle = 0)}
            onPointerLeave={() => (touchInputsRef.current.throttle = 0)}
            className="px-4 h-12 rounded-lg bg-[#B03A2E] text-white text-xs font-bold"
          >
            GAS
          </button>
        </div>

        {/* Bottom-Right: Italic Speedometer, Gear & Slip Angle */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-4 py-2.5 min-w-[180px] text-[#F5EFEA]">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-1.5">
              <span className="font-display italic text-4xl font-extrabold leading-none font-mono-tabular text-white">
                {telemetry.speedKmh}
              </span>
              <span className="text-[11px] font-semibold text-[#C8BEB5]">km/h</span>
            </div>
            <div className="flex flex-col items-end">
              <span className="text-[10px] text-[#A89E95]">GEAR</span>
              <span className="font-display italic text-xl font-bold leading-none text-[#E0A82E]">
                {telemetry.gear}
              </span>
            </div>
          </div>

          <div className="mt-2 h-1.5 w-full rounded-full bg-white/12 overflow-hidden">
            <div
              className="h-full transition-[width] duration-75"
              style={{
                width: `${rpmPct}%`,
                backgroundColor: rpmPct > 86 ? '#E0533C' : '#E0A82E',
              }}
            />
          </div>

          <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#B5AAA2] font-mono-tabular">
            <span>{telemetry.rpm} RPM</span>
            <span>
              {telemetry.driftAngleDeg > 8 ? `SLIP ${telemetry.driftAngleDeg}°` : 'GRIP'}
            </span>
          </div>

          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[#A89E95] font-mono-tabular">
            <span>GRIP</span>
            <div className="h-1 flex-1 rounded-full bg-white/12 overflow-hidden">
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${Math.min(100, Math.max(12, Math.round((telemetry.gripFactor ?? (telemetry.driftAngleDeg > 8 ? 0.62 : 0.94)) * 84)))}%`,
                  backgroundColor: (telemetry.gripFactor ?? 0.94) < 0.65 ? '#E0533C' : '#4CC982',
                }}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
