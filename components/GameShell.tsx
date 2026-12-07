'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Code2, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import RallyViewport from './RallyViewport';
import RallyHud from './RallyHud';
import UnitySpecModal from './UnitySpecModal';
import { PACE_NOTES, STAGE_TOTAL_METERS } from '@/lib/rally/trackSpline';
import { getNextCameraMode } from '@/lib/rally/cameraModes';
import { CameraMode, ControlInputs, GamePhase, TelemetrySnapshot, VEHICLE_CATALOG, VehicleId } from '@/lib/rally/types';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  speedKmh: 0,
  rpm: 1150,
  gear: 1,
  driftAngleDeg: 0,
  zone: 'drift',
  zoneLabel: 'ALICE · TYHUME DRIFT',
  surface: 'dry_clay',
  surfaceLabel: 'Red Clay',
  distanceM: 0,
  totalDistanceM: STAGE_TOTAL_METERS,
  elevationM: 520,
  progress: 0,
  elapsedSec: 0,
  countdownSec: 0,
  bestTimeSec: null,
  sectorSplit: null,
  gymkhanaScore: 0,
  gymkhanaProgress: 0,
  gymkhanaComplete: false,
  fogDensity: 0.0042,
  cameraMode: 'auto',
  activeCameraView: 'elevated',
  paceNote: PACE_NOTES[0],
  rivalGapM: -16,
  offTrackWarning: false,
  offRoadSecondsRemaining: 0,
  recoveryNotice: 'none',
};

function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const cs = Math.floor((sec * 100) % 100);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

export default function GameShell() {
  const [phase, setPhase] = useState<GamePhase>('title');
  const [cameraMode, setCameraMode] = useState<CameraMode>('auto');
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleId>('brz');
  const [vehicleLoading, setVehicleLoading] = useState(false);
  const [muted, setMuted] = useState(false);
  const [coDriverMuted, setCoDriverMuted] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [finishStats, setFinishStats] = useState<{ timeSec: number; gymkhanaScore: number } | null>(null);
  const [unitySpecOpen, setUnitySpecOpen] = useState(false);

  const touchInputsRef = useRef<ControlInputs>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });

  const handleStartStage = useCallback(() => {
    setFinishStats(null);
    setResetToken((n) => n + 1);
    setPhase('playing');
  }, []);

  const handleTogglePause = useCallback(() => {
    setPhase((prev) => (prev === 'playing' ? 'paused' : prev === 'paused' ? 'playing' : prev));
  }, []);

  const handleCycleCamera = useCallback(() => {
    setCameraMode(getNextCameraMode);
  }, []);

  const handleFinishStage = useCallback((finalTimeSec: number, gymkhanaScore: number) => {
    setFinishStats({ timeSec: finalTimeSec, gymkhanaScore });
    setPhase('finished');
  }, []);

  useEffect(() => {
    if (phase !== 'title' || unitySpecOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        handleStartStage();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, unitySpecOpen, handleStartStage]);

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#181412]">
      <RallyViewport
        phase={phase}
        cameraMode={cameraMode}
        selectedVehicle={selectedVehicle}
        muted={muted}
        coDriverMuted={coDriverMuted}
        resetToken={resetToken}
        touchInputsRef={touchInputsRef}
        onTelemetry={setTelemetry}
        onFinishStage={handleFinishStage}
        onTogglePause={handleTogglePause}
        onCycleCamera={handleCycleCamera}
        onVehicleLoadingChange={setVehicleLoading}
      />

      {/* TITLE SCREEN OVERLAY */}
      {phase === 'title' && (
        <div className="fixed inset-0 z-30 flex flex-col justify-between p-6 sm:p-10 bg-gradient-to-r from-[#14100E]/90 via-[#14100E]/42 to-transparent">
          <div className="flex items-center justify-between">
            <div className="text-xs font-medium tracking-wider text-[#E0D6CE]">
              EASTERN CAPE STAGE · R345 PASS · 520M TO 1,300M ASL
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setUnitySpecOpen(true)}
                className="px-3 py-2 rounded-lg bg-[#1C1714]/85 hover:bg-[#2A221E] border border-white/15 text-xs font-medium text-[#EAE2DA] flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
              >
                <Code2 className="w-3.5 h-3.5 text-[#E0A82E]" />
                <span>Unity 6.3 URP Scripts</span>
              </button>
              <button
                type="button"
                onClick={() => setMuted((m) => !m)}
                className="p-2 rounded-lg bg-[#1C1714]/85 hover:bg-[#2A221E] border border-white/15 text-[#EAE2DA] transition-colors"
                aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
              >
                {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="max-w-xl my-auto">
            <svg
              viewBox="0 0 540 132"
              className="w-full max-w-[500px] h-auto mb-4"
              aria-label="Alice to Hogsback: Inkungu Rally"
            >
              <path d="M4 18 L52 18 L44 24 L4 24 Z" fill="#B03A2E" />
              <path d="M58 18 L92 18 L84 24 L58 24 Z" fill="#D6A128" />
              <text
                x="4"
                y="68"
                fill="#F7F1EB"
                fontFamily="var(--font-display), sans-serif"
                fontWeight="800"
                fontStyle="italic"
                fontSize="50"
                letterSpacing="1"
              >
                ALICE TO HOGSBACK
              </text>
              <text
                x="6"
                y="108"
                fill="#E0A82E"
                fontFamily="var(--font-display), sans-serif"
                fontWeight="700"
                fontStyle="italic"
                fontSize="28"
                letterSpacing="4"
              >
                INKUNGU RALLY · HOGSBACK STAGE
              </text>
            </svg>

            <p className="text-sm sm:text-base text-[#E5DDD5] max-w-md leading-relaxed mb-5">
              Launch across the Tyhume river drift, battle Slate up the R345 switchbacks, thread the Sawmill figure-eight, and race the misty Hogsback plateau ridge.
            </p>

            {/* Vehicle Selector Strip */}
            <div className="mb-6">
              <div className="text-[11px] font-semibold tracking-wider text-[#C8BEB5] mb-2">
                SELECT STAGE CAR {vehicleLoading ? '· LOADING MODEL...' : ''}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 max-w-xl">
                {VEHICLE_CATALOG.map((car) => {
                  const active = selectedVehicle === car.id;
                  return (
                    <button
                      key={car.id}
                      type="button"
                      onClick={() => setSelectedVehicle(car.id)}
                      className={`text-left px-3 py-2 rounded-lg border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#B03A2E] border-[#E0A82E] text-white'
                          : 'bg-[#1C1714]/85 border-white/12 text-[#D5CBC2] hover:bg-[#2A221E] hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-bold truncate">{car.name}</div>
                      <div className="text-[10px] opacity-80 truncate">{car.subtitle}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={handleStartStage}
                className="px-7 py-3.5 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-display italic text-xl font-bold tracking-wide flex items-center gap-2.5 shadow-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-5 h-5 fill-current" />
                <span>Start Stage</span>
              </button>
            </div>
          </div>

          <div className="text-xs text-[#D5CBC2] tracking-wide">
            WASD / Arrows Drive · Space Handbrake · C Camera · R Reset · Esc Pause
          </div>
        </div>
      )}

      {/* LIVE GAMEPLAY HUD */}
      {phase === 'playing' && (
        <RallyHud
          telemetry={telemetry}
          muted={muted}
          coDriverMuted={coDriverMuted}
          onToggleCoDriver={() => setCoDriverMuted((value) => !value)}
          onToggleMute={() => setMuted((m) => !m)}
          onTogglePause={handleTogglePause}
          onCycleCamera={handleCycleCamera}
          onResetStage={() => setResetToken((n) => n + 1)}
          touchInputsRef={touchInputsRef}
        />
      )}

      {/* PAUSE MODAL */}
      {phase === 'paused' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm rounded-xl bg-[#1A1614] border border-white/15 p-6 text-[#F5EFEA] shadow-2xl">
            <h2 className="font-display italic text-3xl font-bold text-white">Stage Paused</h2>
            <p className="text-xs text-[#B5AAA2] mt-1">
              {telemetry.zoneLabel} · {telemetry.distanceM}m / {telemetry.totalDistanceM}m
            </p>

            <div className="mt-4">
              <div className="text-[11px] font-semibold tracking-wider text-[#B5AAA2] mb-1.5">
                SWITCH VEHICLE
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                {VEHICLE_CATALOG.map((car) => (
                  <button
                    key={car.id}
                    type="button"
                    onClick={() => setSelectedVehicle(car.id)}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium text-left truncate border transition-colors ${
                      selectedVehicle === car.id
                        ? 'bg-[#B03A2E] border-[#E0A82E] text-white'
                        : 'bg-white/6 border-white/10 text-[#D5CBC2] hover:bg-white/12'
                    }`}
                  >
                    {car.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleTogglePause}
                className="w-full py-2.5 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors"
              >
                Resume Stage
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetToken((n) => n + 1);
                  setPhase('playing');
                }}
                className="w-full py-2.5 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-white font-medium text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Restart From Alice</span>
              </button>
              <button
                type="button"
                onClick={() => setUnitySpecOpen(true)}
                className="w-full py-2.5 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-[#E0A82E] font-medium text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <Code2 className="w-4 h-4" />
                <span>Unity 6.3 URP Scripts</span>
              </button>
              <button
                type="button"
                onClick={() => setPhase('title')}
                className="w-full py-2 px-4 rounded-lg text-[#B5AAA2] hover:text-white text-xs transition-colors"
              >
                Return to Title
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STAGE COMPLETE MODAL */}
      {phase === 'finished' && finishStats && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl bg-[#1A1614] border border-white/15 p-6 text-[#F5EFEA] shadow-2xl">
            <div className="text-xs font-semibold tracking-wider text-[#E0A82E]">
              HOGSBACK SUMMIT · 1,300M ASL
            </div>
            <h2 className="font-display italic text-4xl font-extrabold text-white mt-1">
              Stage Complete
            </h2>

            <div className="mt-5 grid grid-cols-2 gap-3 border-y border-white/10 py-4">
              <div>
                <div className="text-xs text-[#B5AAA2]">Stage Time</div>
                <div className="font-mono-tabular text-2xl font-bold text-white mt-0.5">
                  {formatTime(finishStats.timeSec)}
                </div>
              </div>
              <div>
                <div className="text-xs text-[#B5AAA2]">Sawmill Gymkhana</div>
                <div className="font-mono-tabular text-2xl font-bold text-[#E0A82E] mt-0.5">
                  {finishStats.gymkhanaScore} pts
                </div>
              </div>
            </div>

            {telemetry.sectorSplit && (
              <div className="mt-3 text-sm text-[#C8BEB5]">
                Sector {telemetry.sectorSplit.sector}: {formatTime(telemetry.sectorSplit.elapsedSec)} ? {telemetry.sectorSplit.deltaSec === null ? 'No previous record' : `${telemetry.sectorSplit.deltaSec >= 0 ? '+' : '?'}${Math.abs(telemetry.sectorSplit.deltaSec).toFixed(2)}s vs sector best`}
              </div>
            )}

            {telemetry.bestTimeSec !== null && (
              <div className="mt-3 text-xs text-[#C8BEB5] font-mono-tabular">
                Personal Best: {formatTime(telemetry.bestTimeSec)}
              </div>
            )}

            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={handleStartStage}
                className="flex-1 py-3 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors"
              >
                Drive Again
              </button>
              <button
                type="button"
                onClick={() => setPhase('title')}
                className="py-3 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-white text-sm font-medium transition-colors"
              >
                Title
              </button>
            </div>
          </div>
        </div>
      )}

      <UnitySpecModal open={unitySpecOpen} onClose={() => setUnitySpecOpen(false)} />
    </main>
  );
}
