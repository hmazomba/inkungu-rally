'use client';

import React from 'react';
import {
  Camera,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Mic,
  MicOff,
  Mountain,
  Pause,
  Rewind,
  RotateCcw,
  Volume2,
  VolumeX,
  Waves,
} from 'lucide-react';
import { getCameraModeLabel } from '@/lib/rally/cameraModes';
import { ControlInputs, TelemetrySnapshot } from '@/lib/rally/types';
import RadarMiniMap from './RadarMiniMap';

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
  radarCanvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  splitDistancesM?: readonly number[];
  minimapLabel?: string;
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
  radarCanvasRef,
  splitDistancesM,
  minimapLabel,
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
        {/* Top-Left: Stage Clock, Telemetry & Heading-Up Radar Minimap */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3 py-2.5 text-[#F5EFEA] w-[194px]">
          <div className="font-mono-tabular text-lg font-bold leading-none tracking-tight">
            {formatTime(telemetry.elapsedSec)}
          </div>
          <div className="mt-1 flex items-center justify-between text-[11px] text-[#C8BEB5] font-mono-tabular">
            <span>{telemetry.distanceM} / {Math.round(telemetry.totalDistanceM)}m</span>
            {telemetry.stageId && telemetry.stageId !== 'alice-hogsback' && (
              <span>{telemetry.elevationM}m ASL</span>
            )}
          </div>
          {telemetry.stageId && telemetry.stageId !== 'alice-hogsback' && (
            <div className="mt-0.5 text-[10px] font-bold tracking-wider text-[#E0A82E]">
              {telemetry.surfaceLabel}
            </div>
          )}
          <RadarMiniMap
            canvasRef={radarCanvasRef}
            progress={telemetry.progress}
            mistLevel={telemetry.mistLevel}
            totalDistanceM={telemetry.totalDistanceM}
            splitDistancesM={splitDistancesM}
            showProgressStrip
            label={minimapLabel}
          />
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

          {!isRewinding && telemetry.splitDelta && (
            <div className="mt-2 px-3 py-1 rounded-md bg-[#181412]/88 border border-white/15 text-xs font-mono-tabular flex items-center gap-2">
              <span className="text-[#C8BEB5]">S{telemetry.splitDelta.sector} {telemetry.splitDelta.distanceM}m</span>
              {telemetry.splitDelta.deltaSec === null ? (
                <span className="text-[#F5EFEA]">{formatTime(telemetry.splitDelta.elapsedSec)}</span>
              ) : (
                <span className={telemetry.splitDelta.deltaSec <= 0 ? 'text-[#6EE7B7] font-bold' : 'text-[#FCA5A5] font-bold'}>
                  {telemetry.splitDelta.deltaSec <= 0 ? '' : '+'}
                  {telemetry.splitDelta.deltaSec.toFixed(2)}s
                </span>
              )}
            </div>
          )}
        </div>

        {/* Top-Right: Compact Icon-First Controls */}
        <div className="pointer-events-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onCycleCamera}
            aria-label={`Camera mode: ${cameraModeLabel}. Cycle camera (C)`}
            title={`Camera: ${cameraModeLabel} (C)`}
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Camera className="w-3.5 h-3.5" />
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
            className={`h-9 w-9 rounded-lg border flex items-center justify-center transition-colors select-none touch-none shrink-0 ${
              isRewinding
                ? 'bg-[#E0A82E] border-[#E0A82E] text-[#181412]'
                : canRewind
                  ? 'bg-[#181412]/80 hover:bg-[#2A221E] border-white/12 text-[#F5EFEA] cursor-pointer'
                  : 'bg-[#181412]/50 border-white/8 text-[#7C726B] cursor-not-allowed'
            }`}
          >
            <Rewind className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onResetStage}
            title="Reset Stage (R)"
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label="Reset Stage"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleCoDriver}
            title={coDriverMuted ? 'Unmute co-driver notes' : 'Mute co-driver notes'}
            aria-label={coDriverMuted ? 'Unmute co-driver' : 'Mute co-driver'}
            aria-pressed={coDriverMuted}
            className={`h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
              coDriverMuted ? 'text-[#8C8179]' : 'text-[#F5EFEA]'
            }`}
          >
            {coDriverMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onTogglePause}
            title="Pause (Esc)"
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer shrink-0"
            aria-label="Pause Game"
          >
            <Pause className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* CENTERED START COUNTDOWN LIGHT TREE */}
      {!isRewinding && telemetry.countdown && (
        <div
          className="fixed inset-x-0 top-[28%] flex justify-center pointer-events-none"
          aria-live="assertive"
          aria-label={telemetry.countdown.isGo ? 'Go!' : `Countdown ${telemetry.countdown.label}`}
        >
          <div className="bg-[#181412]/84 border border-white/15 rounded-xl px-6 py-4 flex flex-col items-center gap-2.5 shadow-2xl">
            <div className="flex items-center gap-3">
              {[0, 1, 2].map((idx) => {
                const lit = !telemetry.countdown!.isGo && idx < telemetry.countdown!.litCount;
                return (
                  <span
                    key={idx}
                    className={`w-5 h-5 rounded-full border transition-all duration-100 ${
                      lit
                        ? 'bg-[#EF4444] border-[#FCA5A5] shadow-[0_0_16px_rgba(239,68,68,0.85)]'
                        : 'bg-[#3B1010]/90 border-white/15'
                    }`}
                  />
                );
              })}
              <span
                className={`w-5 h-5 rounded-full border transition-all duration-100 ${
                  telemetry.countdown.isGo
                    ? 'bg-[#10B981] border-[#6EE7B7] shadow-[0_0_18px_rgba(16,185,129,0.9)]'
                    : 'bg-[#0F2D1B]/90 border-white/15'
                }`}
              />
            </div>
            <div
              className={`font-display italic text-6xl font-black leading-none tracking-tight ${
                telemetry.countdown.isGo ? 'text-[#34D399]' : 'text-[#F8FAFC]'
              }`}
            >
              {telemetry.countdown.isGo ? 'GO!' : telemetry.countdown.label}
            </div>
          </div>
        </div>
      )}

      {/* BOTTOM PERIMETER */}
      <div className="flex items-end justify-between md:justify-end gap-3">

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

        {/* Bottom-Right: Speedometer, Gear & Single Shift-Light Bar */}
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-2.5 min-w-[156px] text-[#F5EFEA]">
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

          {telemetry.driftAngleDeg > 8 && (
            <div className="mt-1.5 text-right text-[11px] font-mono-tabular text-[#E0A82E]">
              {telemetry.driftAngleDeg}°
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
