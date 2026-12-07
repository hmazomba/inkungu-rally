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
  RotateCw,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import { getCameraModeLabel } from '@/lib/rally/cameraModes';
import { ControlInputs, TelemetrySnapshot } from '@/lib/rally/types';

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

function PaceNoteIcon({ direction }: { direction: TelemetrySnapshot['paceNote']['direction'] }) {
  const cls = 'w-7 h-7 text-white';
  switch (direction) {
    case 'left':
    case 'hairpin-left':
      return <CornerUpLeft className={cls} strokeWidth={2.6} />;
    case 'right':
    case 'hairpin-right':
      return <CornerUpRight className={cls} strokeWidth={2.6} />;
    case 'sawmill':
      return <RotateCw className={cls} strokeWidth={2.5} />;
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
  const rpmPct = Math.min(100, Math.max(8, (telemetry.rpm / 7600) * 100));
  const gymAngleDeg = Math.round(telemetry.gymkhanaProgress * 360);
  const cameraModeLabel = getCameraModeLabel(telemetry.cameraMode);

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 sm:p-6">
      {/* TOP BAR: Compact Stage/Pace-Note Card (center) + Utility Buttons (top-right) */}
      <div className="flex items-start justify-between gap-4">
        {/* Top-Left: Stage Clock & Rival Gap */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2 text-[#F5EFEA]">
          <div className="font-mono-tabular text-lg font-bold leading-none tracking-tight">
            {telemetry.countdownSec > 0 ? `GO IN ${Math.ceil(telemetry.countdownSec)}` : formatTime(telemetry.elapsedSec)}
          </div>
          {telemetry.sectorSplit && (
            <div className="mt-1 text-xs text-[#F5EFEA]" aria-live="polite">
              Sector {telemetry.sectorSplit.sector}: {formatTime(telemetry.sectorSplit.elapsedSec)} ? {telemetry.sectorSplit.deltaSec === null ? 'No previous record' : `${telemetry.sectorSplit.deltaSec >= 0 ? '+' : '?'}${Math.abs(telemetry.sectorSplit.deltaSec).toFixed(2)}s vs sector best`}
            </div>
          )}
          <div className="mt-1 flex items-center gap-2 text-[11px] text-[#C8BEB5]">
            <span className="font-mono-tabular">{telemetry.distanceM}m / {telemetry.totalDistanceM}m</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono-tabular">
              {telemetry.rivalGapM >= 0 ? `+${telemetry.rivalGapM}m` : `${telemetry.rivalGapM}m`} vs Slate
            </span>
          </div>
        </div>

        {/* Top-Center: Reference-matched Pace Note / Sawmill Gymkhana Marker */}
        <div className="flex flex-col items-center text-center">
          <div className="bg-[#181412]/78 border border-white/14 rounded-lg px-4 py-2 flex items-center gap-3">
            {telemetry.zone === 'sawmill' ? (
              <div
                className="w-10 h-10 rounded-full flex items-center justify-center shrink-0"
                style={{
                  background: `conic-gradient(${
                    telemetry.gymkhanaComplete ? '#52C46B' : '#E0A82E'
                  } ${gymAngleDeg}deg, rgba(255,255,255,0.14) ${gymAngleDeg}deg)`,
                }}
              >
                <div className="w-7 h-7 rounded-full bg-[#181412] flex items-center justify-center">
                  <RotateCw className="w-4 h-4 text-[#E0A82E]" />
                </div>
              </div>
            ) : (
              <div className="w-10 h-10 rounded-md bg-[#D6A128] border border-white/30 flex items-center justify-center shrink-0">
                <PaceNoteIcon direction={telemetry.paceNote.direction} />
              </div>
            )}

            <div className="text-left">
              <div className="text-[11px] font-semibold tracking-wider text-[#E6D5C3]">
                {telemetry.zoneLabel}
              </div>
              <div className="font-display italic text-lg font-bold leading-tight text-white">
                {telemetry.zone === 'sawmill'
                  ? telemetry.gymkhanaComplete
                    ? 'Gymkhana Complete · North Gate Open'
                    : `Sawmill Gymkhana · ${Math.round(telemetry.gymkhanaProgress * 100)}%`
                  : telemetry.paceNote.callText}
              </div>
            </div>
          </div>

          {telemetry.offTrackWarning && (
            <div className="mt-2 px-3.5 py-1.5 rounded-md bg-[#B03A2E]/92 border border-[#E0A82E] text-white text-xs font-bold tracking-wide font-mono-tabular shadow-md">
              OFF TRACK — RESET IN {telemetry.offRoadSecondsRemaining.toFixed(1)}s [R]
            </div>
          )}

          {!telemetry.offTrackWarning && telemetry.recoveryNotice === 'cliff_drop' && (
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
            className="h-9 px-2 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/14 text-xs text-[#F5EFEA]"
          >
            {coDriverMuted ? 'Notes off' : 'Notes on'}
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

      {/* BOTTOM PERIMETER CLUSTERS (85%+ center playfield completely unobstructed) */}
      <div className="flex items-end justify-between gap-4">
        {/* Bottom-Left: Elevation, Surface Grip & Stage Progress */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2.5 w-60 text-[#F5EFEA]">
          <div className="flex items-center justify-between text-xs">
            <span className="text-[#D4C8BE] font-medium">{telemetry.surfaceLabel}</span>
            <span className="font-mono-tabular text-[#E0A82E]">{telemetry.elevationM}m ASL</span>
          </div>
          <div className="mt-2 h-1.5 w-full rounded-full bg-white/12 overflow-hidden">
            <div
              className="h-full bg-[#B03A2E] transition-[width] duration-100"
              style={{ width: `${Math.round(telemetry.progress * 100)}%` }}
            />
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#A89E95]">
            <span>Alice 520m</span>
            <span>Hogsback 1,300m</span>
          </div>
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
        </div>
      </div>
    </div>
  );
}
