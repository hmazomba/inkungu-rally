'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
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
import { getAltitudeGainM } from '@/lib/rally/elevationProfile';

interface ReplayOverlayProps {
  meta: ReplayMeta;
  telemetry: ReplayTelemetry;
  playing: boolean;
  speed: ReplayPlaybackSpeed;
  cameraAngle: ReplayCameraAngle;
  muted: boolean;
  onTogglePlay: () => void;
  onSeek: (timeSec: number) => void;
  onJump: (deltaSec: number) => void;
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
  onJump,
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
  const rpmPct = Math.min(
    100,
    Math.max(8, (telemetry.rpm / Math.max(5000, telemetry.redlineRpm || 7500)) * 100)
  );

  const seekFromClientX = (clientX: number) => {
    const el = scrubberRef.current;
    if (!el || telemetry.durationSec <= 0) return;
    const rect = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - rect.left) / Math.max(1, rect.width)));
    onSeek(frac * telemetry.durationSec);
  };

  return (
    <div className="pointer-events-none fixed inset-0 z-30 flex flex-col justify-between p-4 sm:p-5">
      {/* TOP BROADCAST STRIP */}
      <div className="flex items-start justify-between gap-3">
        {/* Top-Left: Replay Badge */}
        <div className="bg-[#181412]/85 border border-white/14 rounded-lg px-3.5 py-2 text-[#F5EFEA]">
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-bold tracking-widest uppercase text-[#E0A82E]">
              {meta.isBest ? 'Replay · Personal Best' : 'Replay · Last Run'}
            </span>
          </div>
          <div className="mt-0.5 flex items-baseline gap-2.5">
            <span className="font-display italic text-base font-bold text-white">
              {meta.vehicleName}
            </span>
            <span className="font-mono-tabular text-[11px] text-[#C8BEB5]">
              {telemetry.distanceM}m · +{getAltitudeGainM(telemetry.elevationM)}m
            </span>
          </div>
        </div>

        {/* Top-Center: Active Broadcast Camera Label */}
        <div className="hidden sm:flex items-center gap-2 bg-[#181412]/80 border border-white/12 rounded-lg px-3.5 py-1.5 text-[11px] font-semibold tracking-wider text-[#F5EFEA]">
          <span className="text-[#E0A82E]">
            {cameraAngle === 'director' ? 'TV DIRECTOR' : 'MANUAL CAM'}
          </span>
          <span className="text-white/35">·</span>
          <span>{telemetry.shotLabel}</span>
          {telemetry.mistLevel > 0.25 && (
            <>
              <span className="text-white/35">·</span>
              <span className="text-[#C8D8E0]">{telemetry.atmosphereLabel}</span>
            </>
          )}
        </div>

        {/* Top-Right: Mute & Exit */}
        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleMute}
            title={muted ? 'Unmute Audio' : 'Mute Audio'}
            aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
            className="h-9 w-9 rounded-lg bg-[#181412]/85 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] flex items-center justify-center transition-colors cursor-pointer"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
          </button>
          <button
            type="button"
            onClick={onExit}
            className="h-9 px-3 rounded-lg bg-[#B03A2E]/95 hover:bg-[#C64336] border border-[#E0A82E]/60 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Exit Replay</span>
          </button>
        </div>
      </div>

      {/* BOTTOM AREA: Collapsible Cinema Dock + Compact Speed Readout */}
      <div className="flex flex-col items-center gap-2">
        {/* Collapse Toggle Tab */}
        <div className="pointer-events-auto flex items-center justify-center w-full relative">
          <button
            type="button"
            onClick={() => setDockCollapsed((v) => !v)}
            className="px-3 py-1 rounded-t-md bg-[#181412]/85 hover:bg-[#2A221E] border border-b-0 border-white/14 text-[11px] font-medium text-[#D5CBC2] flex items-center gap-1 transition-colors cursor-pointer"
            title="Toggle replay controls (H)"
          >
            {dockCollapsed ? (
              <>
                <ChevronUp className="w-3.5 h-3.5" />
                <span>Show Controls</span>
              </>
            ) : (
              <>
                <ChevronDown className="w-3.5 h-3.5" />
                <span>Hide Controls</span>
              </>
            )}
          </button>

          {/* Compact right-side live replay speed/gear readout */}
          {!dockCollapsed && (
            <div className="hidden md:flex items-baseline gap-3 bg-[#181412]/85 border border-white/12 rounded-lg px-3 py-1.5 text-[#F5EFEA] absolute right-0 bottom-0">
              <div className="flex items-baseline gap-1">
                <span className="font-display italic text-2xl font-extrabold leading-none font-mono-tabular text-white">
                  {telemetry.speedKmh}
                </span>
                <span className="text-[10px] text-[#C8BEB5]">km/h</span>
              </div>
              <div className="flex items-baseline gap-1 font-mono-tabular text-[11px]">
                <span className="text-[#E0A82E] font-bold">G{telemetry.gear}</span>
                <span className="text-[#B5AAA2]">{telemetry.rpm}</span>
              </div>
              <div className="w-12 h-1.5 rounded-full bg-white/12 overflow-hidden self-center">
                <div
                  className="h-full"
                  style={{
                    width: `${rpmPct}%`,
                    backgroundColor: rpmPct > 86 ? '#E0533C' : '#E0A82E',
                  }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Unified Bottom Dock */}
        {!dockCollapsed && (
          <div className="pointer-events-auto w-full max-w-4xl bg-[#181412]/90 border border-white/14 rounded-xl px-4 py-3 text-[#F5EFEA] shadow-2xl">
            {/* Timeline Scrubber */}
            <div className="flex items-center gap-3 mb-2.5">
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
                className="relative flex-1 h-4 flex items-center cursor-pointer select-none"
              >
                <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full bg-[#E0A82E]"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white border-2 border-[#B03A2E] shadow"
                  style={{ left: `${progressPct}%` }}
                />
              </div>
              <span className="font-mono-tabular text-[11px] text-[#B5AAA2] w-14 shrink-0">
                {formatTime(telemetry.durationSec)}
              </span>
            </div>

            {/* Playback Controls & Camera Angle Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              {/* Left: Transport */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onJump(-10)}
                  title="Back 10s (Left Arrow)"
                  aria-label="Rewind 10 seconds"
                  className="h-8 px-2 rounded-md bg-white/8 hover:bg-white/15 text-[#F5EFEA] text-[11px] font-mono-tabular flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>10</span>
                </button>
                <button
                  type="button"
                  onClick={onTogglePlay}
                  title={playing ? 'Pause (Space)' : 'Play (Space)'}
                  aria-label={playing ? 'Pause replay' : 'Play replay'}
                  className="h-8 w-9 rounded-md bg-[#B03A2E] hover:bg-[#C64336] text-white flex items-center justify-center transition-colors cursor-pointer"
                >
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
                </button>
                <button
                  type="button"
                  onClick={() => onJump(10)}
                  title="Forward 10s (Right Arrow)"
                  aria-label="Forward 10 seconds"
                  className="h-8 px-2 rounded-md bg-white/8 hover:bg-white/15 text-[#F5EFEA] text-[11px] font-mono-tabular flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <span>10</span>
                  <RotateCw className="w-3.5 h-3.5" />
                </button>

                <div className="ml-2 flex items-center rounded-md bg-white/6 border border-white/10 overflow-hidden">
                  {REPLAY_SPEEDS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => onSetSpeed(s)}
                      className={`px-2 h-7 text-[11px] font-mono-tabular font-semibold transition-colors cursor-pointer ${
                        speed === s
                          ? 'bg-[#E0A82E] text-[#181412]'
                          : 'text-[#C8BEB5] hover:text-white hover:bg-white/10'
                      }`}
                    >
                      {s}x
                    </button>
                  ))}
                </div>
              </div>

              {/* Right: Camera Angles */}
              <div className="flex flex-wrap items-center gap-1">
                {REPLAY_CAMERA_MODES.map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => onSetCameraAngle(mode.id)}
                    className={`h-7 px-2.5 rounded-md text-[11px] font-semibold border transition-colors cursor-pointer ${
                      cameraAngle === mode.id
                        ? 'bg-[#B03A2E] border-[#E0A82E] text-white'
                        : 'bg-white/6 border-white/10 text-[#C8BEB5] hover:text-white hover:bg-white/12'
                    }`}
                  >
                    {mode.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
