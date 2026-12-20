'use client';

import React from 'react';
import {
  Camera,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Mountain,
  Pause,
  Rewind,
  RotateCcw,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import { getCameraModeLabel } from '@/lib/rally/cameraModes';
import { getAltitudeGainM } from '@/lib/rally/elevationProfile';
import { ControlInputs, TelemetrySnapshot } from '@/lib/rally/types';
import ElevationProfileMiniMap from './ElevationProfileMiniMap';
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
  rewindHeldRef: React.MutableRefObject<boolean>;
}

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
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
  rewindHeldRef,
}: RallyHudProps) {
  const rpmPct = Math.min(100, Math.max(8, (telemetry.rpm / Math.max(5000, telemetry.redlineRpm || 7500)) * 100));
  const cameraModeLabel = getCameraModeLabel(telemetry.cameraMode);
  const isRewinding = Boolean(telemetry.isRewinding);
  const rewindAvailableSec = telemetry.rewindAvailableSec ?? 0;
  const rewindPct = Math.min(100, Math.max(0, (rewindAvailableSec / 10) * 100));
  const canRewind = isRewinding || rewindAvailableSec > 0.15;

  return (
    <div
      className={`pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-6 transition-colors duration-150 ${
        isRewinding ? 'bg-[#181412]/18' : ''
      }`}
    >
      {/* TOP BAR */}
      <div className="flex items-start justify-between gap-3">
        {/* Top-Left: Map + Stage Clock & Distance */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3 py-2 text-[#F5EFEA] w-40">
          <div className="font-mono-tabular text-lg font-bold leading-none tracking-tight">
            {formatTime(telemetry.elapsedSec)}
          </div>
          <div className="mt-1 text-[11px] text-[#C8BEB5] font-mono-tabular">
            {telemetry.distanceM} / {telemetry.totalDistanceM}m
          </div>
          <OsmRouteMiniMap progress={telemetry.progress} mistLevel={telemetry.mistLevel} />
        </div>

        {/* Top-Center: Rally Pace Note */}
        <div className="flex flex-col items-center text-center">
          <div className="bg-[#181412]/78 border border-white/14 rounded-lg px-3 py-1.5 flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-md bg-[#D6A128] flex items-center justify-center shrink-0">
              <PaceNoteIcon direction={telemetry.paceNote.direction} />
            </div>
            <div className="font-display italic text-lg font-bold leading-tight text-white text-left">
              {telemetry.paceNote.callText}
            </div>
          </div>

          {isRewinding && (
            <div className="mt-2 w-48 px-3 py-1.5 rounded-md bg-[#181412]/90 border border-[#E0A82E]/85 text-[#E0A82E]">
              <div className="flex items-center justify-between text-[11px] font-bold tracking-wider">
                <span className="flex items-center gap-1">
                  <Rewind className="w-3.5 h-3.5 fill-current" />
                  <span>REWIND</span>
                </span>
                <span className="font-mono-tabular text-[#F5EFEA]">
                  -{rewindAvailableSec.toFixed(1)}s
                </span>
              </div>
              <div className="mt-1 h-1 w-full rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-[#E0A82E] transition-[width] duration-75"
                  style={{ width: `${rewindPct}%` }}
                />
              </div>
            </div>
          )}

          {!isRewinding && telemetry.offTrackWarning && (
            <div className="mt-2 px-3 py-1 rounded-md bg-[#B03A2E]/92 border border-[#E0A82E] text-white text-xs font-bold font-mono-tabular">
              OFF TRACK · {telemetry.offRoadSecondsRemaining.toFixed(1)}s [R]
            </div>
          )}

          {!isRewinding && !telemetry.offTrackWarning && telemetry.recoveryNotice === 'cliff_drop' && (
            <div className="mt-2 px-3 py-1 rounded-md bg-[#181412]/90 border border-[#E0A82E] text-[#E0A82E] text-xs font-bold">
              Recovered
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
            onPointerDown={() => {
              if (canRewind) rewindHeldRef.current = true;
            }}
            onPointerUp={() => {
              rewindHeldRef.current = false;
            }}
            onPointerLeave={() => {
              rewindHeldRef.current = false;
            }}
            onPointerCancel={() => {
              rewindHeldRef.current = false;
            }}
            title="Hold to Rewind (Z / Backspace)"
            aria-label="Hold to Rewind"
            aria-pressed={isRewinding}
            className={`h-9 px-2.5 rounded-lg border text-xs font-medium flex items-center gap-1 transition-colors select-none touch-none ${
              isRewinding
                ? 'bg-[#E0A82E] border-[#E0A82E] text-[#181412]'
                : canRewind
                  ? 'bg-[#181412]/80 hover:bg-[#2A221E] border-white/14 text-[#F5EFEA]'
                  : 'bg-[#181412]/55 border-white/8 text-[#7C726B] cursor-not-allowed'
            }`}
          >
            <Rewind className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Rewind</span>
          </button>
          <button
            type="button"
            onClick={onResetStage}
            title="Reset Stage (R)"
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] flex items-center justify-center transition-colors"
            aria-label="Reset Stage"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleCoDriver}
            aria-label={coDriverMuted ? 'Unmute co-driver' : 'Mute co-driver'}
            aria-pressed={coDriverMuted}
            className={`h-9 px-2.5 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-xs transition-colors ${
              coDriverMuted ? 'text-[#8C8179] line-through' : 'text-[#F5EFEA]'
            }`}
          >
            Notes
          </button>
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

      {/* BOTTOM PERIMETER CLUSTERS */}
      <div className="flex items-end justify-between gap-3">
        {/* Bottom-Left: Surface, Elevation & Profile */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3 py-2 w-56 sm:w-64 text-[#F5EFEA]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="text-[#D4C8BE] font-medium truncate">
              {telemetry.surfaceLabel}
            </span>
            <span className="font-mono-tabular whitespace-nowrap">
              <span className="text-[#A89E95] mr-1.5">+{getAltitudeGainM(telemetry.elevationM)}m</span>
              <span className="text-[#E0A82E] font-semibold">{telemetry.elevationM}m</span>
            </span>
          </div>
          <ElevationProfileMiniMap
            progress={telemetry.progress}
            elevationM={telemetry.elevationM}
            mistLevel={telemetry.mistLevel}
          />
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

        {/* Bottom-Right: Speedometer, Gear & Single Grip/Slip Indicator */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2 min-w-[164px] text-[#F5EFEA]">
          <div className="flex items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-1">
              <span className="font-display italic text-4xl font-extrabold leading-none font-mono-tabular text-white">
                {telemetry.speedKmh}
              </span>
              <span className="text-[11px] font-semibold text-[#C8BEB5]">km/h</span>
            </div>
            <span className="font-display italic text-xl font-bold leading-none text-[#E0A82E]">
              G{telemetry.gear}
            </span>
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

          <div className="mt-1.5 flex items-center gap-2 text-[10px] text-[#B5AAA2] font-mono-tabular">
            <span className="shrink-0">{telemetry.rpm}</span>
            <div className="h-1 flex-1 rounded-full bg-white/12 overflow-hidden">
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${Math.min(100, Math.max(12, Math.round((telemetry.gripFactor ?? (telemetry.driftAngleDeg > 8 ? 0.62 : 0.94)) * 84)))}%`,
                  backgroundColor: (telemetry.gripFactor ?? 0.94) < 0.65 ? '#E0533C' : '#4CC982',
                }}
              />
            </div>
            {telemetry.driftAngleDeg > 8 && (
              <span className="text-[#E0A82E] shrink-0">{telemetry.driftAngleDeg}°</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
