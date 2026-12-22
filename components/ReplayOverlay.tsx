'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Pause,
  Play,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  REPLAY_CAMERA_MODES,
  REPLAY_SPEEDS,
  ReplayCameraAngle,
  ReplayMeta,
  ReplayPlaybackSpeed,
  ReplayTelemetry,
} from '@/lib/rally/replay';

interface ReplayOverlayProps {
  meta: ReplayMeta;
  telemetry: ReplayTelemetry;
  playing: boolean;
  speed: ReplayPlaybackSpeed;
  cameraAngle: ReplayCameraAngle;
  muted: boolean;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onSetSpeed: (speed: ReplayPlaybackSpeed) => void;
  onSetCameraAngle: (angle: ReplayCameraAngle) => void;
  onToggleMute: () => void;
  onExit: () => void;
}

function formatTime(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.floor((safe * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export default function ReplayOverlay({
  meta,
  telemetry,
  playing,
  speed,
  cameraAngle,
  muted,
  onTogglePlay,
  onSeek,
  onSetSpeed,
  onSetCameraAngle,
  onToggleMute,
  onExit,
}: ReplayOverlayProps) {
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const scrubberRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.repeat && e.code === 'KeyH') {
        setDockCollapsed((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const progressPct =
    telemetry.durationSec > 0
      ? Math.min(100, Math.max(0, (telemetry.timeSec / telemetry.durationSec) * 100))
      : 0;

  const seekFromClientX = (clientX: number) => {
    const el = scrubberRef.current;
    if (!el || telemetry.durationSec <= 0) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(frac * telemetry.durationSec);
  };

  const handleCycleSpeed = () => {
    const idx = REPLAY_SPEEDS.indexOf(speed);
    const next = REPLAY_SPEEDS[(idx + 1) % REPLAY_SPEEDS.length];
    onSetSpeed(next);
  };

  const handleCycleCamera = () => {
    const idx = REPLAY_CAMERA_MODES.findIndex((m) => m.id === cameraAngle);
    const next = REPLAY_CAMERA_MODES[(idx + 1) % REPLAY_CAMERA_MODES.length];
    onSetCameraAngle(next.id);
  };

  const activeCameraLabel =
    REPLAY_CAMERA_MODES.find((m) => m.id === cameraAngle)?.label ?? 'Auto TV';

  return (
    <div className="pointer-events-none fixed inset-0 z-30 flex flex-col justify-between p-4 sm:p-5">
      {/* TOP STRIP */}
      <div className="flex items-start justify-between gap-3">
        <div className="bg-[#181412]/80 border border-white/12 rounded-lg px-3 py-2 text-[#F5EFEA] flex items-center gap-2 text-xs whitespace-nowrap">
          <span className="font-semibold text-[#E0A82E]">
            {meta.isBest ? 'Personal Best' : 'Last Run'}
          </span>
          <span className="text-white/30" aria-hidden="true">·</span>
          <span className="font-display italic font-bold text-white text-sm">
            {meta.vehicleName}
          </span>
          <span className="hidden sm:inline text-white/30" aria-hidden="true">·</span>
          <span className="hidden sm:inline font-mono-tabular text-[#C8BEB5]">
            {telemetry.speedKmh} km/h G{telemetry.gear}
          </span>
        </div>

        <div className="pointer-events-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="h-9 w-9 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer shrink-0"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onExit}
            title="Exit replay (Esc)"
            aria-label="Exit replay"
            className="h-9 px-3 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <X className="w-3.5 h-3.5" />
            <span>Exit</span>
          </button>
        </div>
      </div>

      {/* COMPACT BOTTOM DOCK */}
      <div className="flex justify-center">
        {dockCollapsed ? (
          <button
            type="button"
            onClick={() => setDockCollapsed(false)}
            title="Show replay controls (H)"
            aria-label="Show replay controls"
            className="pointer-events-auto px-3 py-1.5 rounded-lg bg-[#181412]/80 hover:bg-[#2A221E] border border-white/12 text-[11px] font-medium text-[#D5CBC2] transition-colors cursor-pointer whitespace-nowrap"
          >
            Controls
          </button>
        ) : (
          <div className="pointer-events-auto w-full max-w-3xl bg-[#181412]/88 border border-white/12 rounded-xl px-3 py-2 text-[#F5EFEA] flex items-center gap-2.5">
            <button
              type="button"
              onClick={onTogglePlay}
              title={playing ? 'Pause (Space)' : 'Play (Space)'}
              aria-label={playing ? 'Pause replay' : 'Play replay'}
              className="h-9 w-9 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white flex items-center justify-center transition-colors cursor-pointer shrink-0"
            >
              {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
            </button>

            <span className="font-mono-tabular text-[11px] font-semibold text-white w-14 text-right shrink-0">
              {formatTime(telemetry.timeSec)}
            </span>

            <div
              ref={scrubberRef}
              role="slider"
              aria-label="Replay timeline"
              aria-valuemin={0}
              aria-valuemax={Math.round(telemetry.durationSec)}
              aria-valuenow={Math.round(telemetry.timeSec)}
              tabIndex={0}
              onPointerDown={(e) => {
                draggingRef.current = true;
                (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
                seekFromClientX(e.clientX);
              }}
              onPointerMove={(e) => {
                if (draggingRef.current) seekFromClientX(e.clientX);
              }}
              onPointerUp={() => {
                draggingRef.current = false;
              }}
              onPointerCancel={() => {
                draggingRef.current = false;
              }}
              className="relative flex-1 h-5 flex items-center cursor-pointer select-none min-w-[80px]"
            >
              <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-[#E0A82E]"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div
                className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#B03A2E]"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            <span className="hidden sm:inline font-mono-tabular text-[11px] text-[#B5AAA2] w-14 shrink-0">
              {formatTime(telemetry.durationSec)}
            </span>

            <button
              type="button"
              onClick={handleCycleSpeed}
              title="Cycle playback speed"
              aria-label={`Playback speed ${speed}x. Click to change`}
              className="h-9 px-2.5 rounded-lg bg-white/8 hover:bg-white/14 text-[#E0A82E] text-xs font-mono-tabular font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {speed}x
            </button>

            <button
              type="button"
              onClick={handleCycleCamera}
              title="Cycle replay camera"
              aria-label={`Replay camera ${activeCameraLabel}. Click to change`}
              className="h-9 px-2.5 rounded-lg bg-white/8 hover:bg-white/14 text-[#F5EFEA] text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Camera className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">{activeCameraLabel}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
