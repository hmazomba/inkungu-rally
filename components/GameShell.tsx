'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Code2, Compass, Film, MapPin, Play, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import RallyViewport from './RallyViewport';
import RallyHud from './RallyHud';
import ReplayOverlay from './ReplayOverlay';
import UnitySpecModal from './UnitySpecModal';
import { PACE_NOTES, STAGE_TOTAL_METERS } from '@/lib/rally/trackSpline';
import { getNextCameraMode } from '@/lib/rally/cameraModes';
import {
  getNextReplayCameraAngle,
  getReplayMeta,
  loadBestReplay,
  ReplayCameraAngle,
  ReplayPlaybackSpeed,
  ReplayRecording,
  ReplayTelemetry,
  saveBestReplay,
} from '@/lib/rally/replay';
import {
  CameraMode,
  ControlInputs,
  DriveMode,
  GamePhase,
  TelemetrySnapshot,
  VEHICLE_CATALOG,
  VehicleId,
} from '@/lib/rally/types';
import { getCuratedSpawnPresets } from '@/lib/geo/hogsbackGpkgLoader';
import { HOGSBACK_FREE_ROAM_NETWORK } from '@/lib/geo/hogsbackNetworkData';
import { getCuratedHogsbackStages } from '@/lib/stage/stageCutter';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  speedKmh: 0,
  rpm: 1150,
  redlineRpm: 7400,
  gear: 1,
  driftAngleDeg: 0,
  zone: 'drift',
  zoneLabel: 'ALICE · TYHUME DRIFT',
  surface: 'dry_clay',
  surfaceLabel: 'Gravel Pass',
  distanceM: 0,
  totalDistanceM: STAGE_TOTAL_METERS,
  elevationM: 520,
  progress: 0,
  elapsedSec: 0,
  bestTimeSec: null,
  topSpeedKmh: 0,
  fogDensity: 0.00115,
  mistLevel: 0,
  atmosphereLabel: 'Clear Valley',
  cameraMode: 'auto',
  activeCameraView: 'elevated',
  paceNote: PACE_NOTES[0],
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
  const spawnPresets = useMemo(() => getCuratedSpawnPresets(HOGSBACK_FREE_ROAM_NETWORK), []);
  const curatedStages = useMemo(() => getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK), []);
  const [phase, setPhase] = useState<GamePhase>('title');
  const [driveMode, setDriveMode] = useState<DriveMode>('stage');
  const [spawnSegmentId, setSpawnSegmentId] = useState<string | null>(
    () => spawnPresets[0]?.segmentId ?? null
  );
  const [selectedStageId, setSelectedStageId] = useState<string | null>(
    () => curatedStages[0]?.id ?? null
  );
  const [stageFilter, setStageFilter] = useState<'all' | 'asphalt' | 'gravel' | 'soil' | 'reverse'>('all');
  const filteredStages = useMemo(() => {
    if (stageFilter === 'all') return curatedStages;
    if (stageFilter === 'reverse') return curatedStages.filter((s) => s.variant === 'reverse');
    return curatedStages.filter((s) => s.dominantSurface === stageFilter && s.variant !== 'reverse');
  }, [curatedStages, stageFilter]);
  const [cameraMode, setCameraMode] = useState<CameraMode>('auto');
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleId>('brz');
  const [vehicleLoading, setVehicleLoading] = useState(false);
  const [muted, setMuted] = useState(false);
  const [coDriverMuted, setCoDriverMuted] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [finishStats, setFinishStats] = useState<{ timeSec: number; topSpeedKmh: number } | null>(null);
  const [unitySpecOpen, setUnitySpecOpen] = useState(false);

  const [bestReplay, setBestReplay] = useState<ReplayRecording | null>(null);
  const [lastReplay, setLastReplay] = useState<ReplayRecording | null>(null);
  const [activeReplay, setActiveReplay] = useState<ReplayRecording | null>(null);
  const [activeReplayIsBest, setActiveReplayIsBest] = useState(false);
  const [replayReturnPhase, setReplayReturnPhase] = useState<'title' | 'paused' | 'finished'>('title');
  const [replayPlaying, setReplayPlaying] = useState(true);
  const [replaySpeed, setReplaySpeed] = useState<ReplayPlaybackSpeed>(1);
  const [replayCameraAngle, setReplayCameraAngle] = useState<ReplayCameraAngle>('director');
  const [replaySeekRequest, setReplaySeekRequest] = useState<{ timeSec: number; token: number } | null>(null);
  const [replayTelemetry, setReplayTelemetry] = useState<ReplayTelemetry>({
    timeSec: 0,
    durationSec: 0,
    speedKmh: 0,
    rpm: 1150,
    redlineRpm: 7400,
    gear: 1,
    distanceM: 0,
    totalDistanceM: STAGE_TOTAL_METERS,
    elevationM: 520,
    progress: 0,
    mistLevel: 0,
    atmosphereLabel: 'Clear Valley',
    surfaceLabel: 'Gravel Pass',
    zoneLabel: 'ALICE · TYHUME DRIFT',
    activeShot: 'trackside',
    shotLabel: 'TRACKSIDE PAN',
  });
  const replaySeekCounterRef = useRef(0);
  const replayTimeRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const saved = loadBestReplay();
      if (saved) setBestReplay(saved);
    });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const handleFinishStage = useCallback((finalTimeSec: number, topSpeedKmh: number) => {
    setFinishStats({ timeSec: finalTimeSec, topSpeedKmh });
    setPhase('finished');
  }, []);

  const handleReplayFinishedRecording = useCallback((recording: ReplayRecording) => {
    setLastReplay(recording);
    setBestReplay((prev) => {
      if (!prev || recording.totalTimeSec <= prev.totalTimeSec) {
        saveBestReplay(recording);
        return recording;
      }
      return prev;
    });
  }, []);

  const handleStartReplay = useCallback(
    (recording: ReplayRecording, isBest: boolean, returnTo: 'title' | 'paused' | 'finished') => {
      setActiveReplay(recording);
      setActiveReplayIsBest(isBest);
      setReplayReturnPhase(returnTo);
      setReplayPlaying(true);
      setReplaySpeed(1);
      setReplayCameraAngle('director');
      replayTimeRef.current = 0;
      setReplaySeekRequest({ timeSec: 0, token: ++replaySeekCounterRef.current });
      setPhase('replay');
    },
    []
  );

  const handleExitReplay = useCallback(() => {
    setReplayPlaying(false);
    setPhase(replayReturnPhase);
  }, [replayReturnPhase]);

  const handleToggleReplayPlay = useCallback(() => {
    setReplayPlaying((prev) => !prev);
  }, []);

  const handleCycleReplayCamera = useCallback(() => {
    setReplayCameraAngle(getNextReplayCameraAngle);
  }, []);

  const handleSeekReplay = useCallback((timeSec: number) => {
    replayTimeRef.current = timeSec;
    setReplaySeekRequest({ timeSec, token: ++replaySeekCounterRef.current });
  }, []);

  const handleJumpReplay = useCallback(
    (deltaSec: number) => {
      const dur = activeReplay?.totalTimeSec ?? 0;
      const target = Math.min(dur, Math.max(0, replayTimeRef.current + deltaSec));
      replayTimeRef.current = target;
      setReplaySeekRequest({ timeSec: target, token: ++replaySeekCounterRef.current });
    },
    [activeReplay]
  );

  const handleReplayTelemetry = useCallback((snap: ReplayTelemetry) => {
    replayTimeRef.current = snap.timeSec;
    setReplayTelemetry(snap);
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
        driveMode={driveMode}
        spawnSegmentId={spawnSegmentId}
        selectedStageId={selectedStageId}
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
        activeReplay={activeReplay}
        replayPlaying={replayPlaying}
        replaySpeed={replaySpeed}
        replayCameraAngle={replayCameraAngle}
        replaySeekRequest={replaySeekRequest}
        onReplayFinishedRecording={handleReplayFinishedRecording}
        onReplayTelemetry={handleReplayTelemetry}
        onToggleReplayPlay={handleToggleReplayPlay}
        onCycleReplayCamera={handleCycleReplayCamera}
        onJumpReplay={handleJumpReplay}
        onExitReplay={handleExitReplay}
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

            <p className="text-sm sm:text-base text-[#E5DDD5] max-w-md leading-relaxed mb-4">
              {driveMode === 'freeroam'
                ? 'Explore the full real-data Hogsback road network across tar, gravel, soil, and the Tyhume river ford with zero buildings.'
                : driveMode === 'network_stage'
                  ? 'Attack point-to-point stages sliced directly from the Hogsback road graph — with splits, countdowns, reverse variants, and PB ghosts.'
                  : 'Launch across the Tyhume river drift, attack the R345 switchbacks, fly through the Hogsback Sawmill timber pass, and race the misty plateau ridge.'}
            </p>

            {/* Drive Mode Segmented Switch */}
            <div className="mb-4 max-w-md">
              <div className="text-[11px] font-semibold tracking-wider text-[#C8BEB5] mb-1.5">
                MODE
              </div>
              <div className="grid grid-cols-3 gap-1.5 p-1 rounded-lg bg-[#14100E]/80 border border-white/12">
                <button
                  type="button"
                  onClick={() => setDriveMode('stage')}
                  className={`py-2 px-2 rounded-md text-xs font-bold tracking-wide transition-colors cursor-pointer whitespace-nowrap ${
                    driveMode === 'stage'
                      ? 'bg-[#B03A2E] text-white'
                      : 'text-[#C8BEB5] hover:text-white hover:bg-white/8'
                  }`}
                >
                  Classic R345
                </button>
                <button
                  type="button"
                  onClick={() => setDriveMode('network_stage')}
                  className={`py-2 px-2 rounded-md text-xs font-bold tracking-wide transition-colors cursor-pointer whitespace-nowrap ${
                    driveMode === 'network_stage'
                      ? 'bg-[#E0A82E] text-[#181412]'
                      : 'text-[#C8BEB5] hover:text-white hover:bg-white/8'
                  }`}
                >
                  Stage Rally
                </button>
                <button
                  type="button"
                  onClick={() => setDriveMode('freeroam')}
                  className={`py-2 px-2 rounded-md text-xs font-bold tracking-wide flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                    driveMode === 'freeroam'
                      ? 'bg-[#3C7A57] text-white'
                      : 'text-[#C8BEB5] hover:text-white hover:bg-white/8'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span>Free-Roam</span>
                </button>
              </div>
            </div>

            {driveMode === 'network_stage' && (
              <div className="mb-4 max-w-xl">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-[11px] font-semibold tracking-wider text-[#C8BEB5]">
                    STAGE SELECT · {filteredStages.length} CUTS
                  </span>
                  <div className="flex items-center gap-1">
                    {(['all', 'asphalt', 'gravel', 'soil', 'reverse'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setStageFilter(f)}
                        className={`px-2 py-0.5 rounded text-[10px] font-semibold uppercase tracking-wide border cursor-pointer transition-colors ${
                          stageFilter === f
                            ? 'bg-[#E0A82E] border-[#E0A82E] text-[#181412]'
                            : 'bg-[#1C1714]/80 border-white/10 text-[#B5AAA2] hover:text-white'
                        }`}
                      >
                        {f === 'asphalt' ? 'Tar' : f}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {filteredStages.map((st) => {
                    const active = selectedStageId === st.id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setSelectedStageId(st.id)}
                        className={`text-left px-2.5 py-2 rounded-md border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2C241E] border-[#E0A82E] text-white'
                            : 'bg-[#1C1714]/84 border-white/10 text-[#D5CBC2] hover:bg-[#2A221E]'
                        }`}
                      >
                        <div className="text-[11px] font-bold truncate">{st.name}</div>
                        <div className="text-[10px] text-[#B5AAA2] font-mono-tabular mt-0.5">
                          {(st.lengthMeters / 1000).toFixed(2)} km · {st.cornerCount} corners · +{st.elevationGainMeters}m
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {driveMode === 'freeroam' && (
              <div className="mb-4 max-w-xl">
                <div className="text-[11px] font-semibold tracking-wider text-[#C8BEB5] mb-1.5">
                  SPAWN ROAD · {HOGSBACK_FREE_ROAM_NETWORK.segments.length} REAL OSM SEGMENTS
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-32 overflow-y-auto pr-1">
                  {spawnPresets.map((preset) => {
                    const active = spawnSegmentId === preset.segmentId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setSpawnSegmentId(preset.segmentId)}
                        className={`text-left px-2.5 py-1.5 rounded-md border text-[11px] font-medium truncate flex items-center gap-1.5 transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#2C241E] border-[#E0A82E] text-white'
                            : 'bg-[#1C1714]/82 border-white/10 text-[#D5CBC2] hover:bg-[#2A221E]'
                        }`}
                      >
                        <MapPin className="w-3 h-3 shrink-0 text-[#E0A82E]" />
                        <span className="truncate">{preset.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Vehicle Selector Strip */}
            <div className="mb-5">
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

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleStartStage}
                className="px-7 py-3.5 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-display italic text-xl font-bold tracking-wide flex items-center gap-2.5 shadow-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-5 h-5 fill-current" />
                <span>
                  {driveMode === 'freeroam'
                    ? 'Enter Free-Roam'
                    : driveMode === 'network_stage'
                      ? 'Start Cut Stage'
                      : 'Start Stage'}
                </span>
              </button>
              {driveMode === 'stage' && bestReplay && (
                <button
                  type="button"
                  onClick={() => handleStartReplay(bestReplay, true, 'title')}
                  className="px-5 py-3.5 rounded-lg bg-[#1C1714]/90 hover:bg-[#2A221E] border border-white/15 text-[#F5EFEA] text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Film className="w-4 h-4 text-[#E0A82E]" />
                  <span>Best Replay · {formatTime(bestReplay.totalTimeSec)}</span>
                </button>
              )}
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

      {/* REPLAY BROADCAST OVERLAY */}
      {phase === 'replay' && activeReplay && (
        <ReplayOverlay
          meta={getReplayMeta(activeReplay, activeReplayIsBest)}
          telemetry={replayTelemetry}
          playing={replayPlaying}
          speed={replaySpeed}
          cameraAngle={replayCameraAngle}
          muted={muted}
          onTogglePlay={handleToggleReplayPlay}
          onSeek={handleSeekReplay}
          onJump={handleJumpReplay}
          onSetSpeed={setReplaySpeed}
          onSetCameraAngle={setReplayCameraAngle}
          onToggleMute={() => setMuted((m) => !m)}
          onExit={handleExitReplay}
        />
      )}

      {/* PAUSE MODAL */}
      {phase === 'paused' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm rounded-xl bg-[#1A1614] border border-white/15 p-6 text-[#F5EFEA] shadow-2xl">
            <h2 className="font-display italic text-3xl font-bold text-white">
              {driveMode === 'freeroam'
                ? 'Free-Roam Paused'
                : driveMode === 'network_stage'
                  ? 'Rally Stage Paused'
                  : 'Stage Paused'}
            </h2>
            <p className="text-xs text-[#B5AAA2] mt-1">
              {driveMode === 'freeroam'
                ? `${telemetry.roadLabel ?? 'Hogsback Network'} · ${telemetry.surfaceLabel}`
                : `${telemetry.zoneLabel} · ${telemetry.distanceM}m / ${telemetry.totalDistanceM}m`}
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

            {driveMode === 'network_stage' && (
              <div className="mt-4">
                <div className="text-[11px] font-semibold tracking-wider text-[#B5AAA2] mb-1.5">
                  SWITCH STAGE CUT
                </div>
                <div className="grid grid-cols-1 gap-1 max-h-28 overflow-y-auto pr-1">
                  {curatedStages.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      onClick={() => {
                        setSelectedStageId(st.id);
                        setPhase('playing');
                      }}
                      className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium text-left truncate border transition-colors ${
                        selectedStageId === st.id
                          ? 'bg-[#2C241E] border-[#E0A82E] text-white'
                          : 'bg-white/6 border-white/10 text-[#D5CBC2] hover:bg-white/12'
                      }`}
                    >
                      {st.name} · {(st.lengthMeters / 1000).toFixed(1)} km
                    </button>
                  ))}
                </div>
              </div>
            )}

            {driveMode === 'freeroam' && (
              <div className="mt-4">
                <div className="text-[11px] font-semibold tracking-wider text-[#B5AAA2] mb-1.5">
                  TELEPORT TO ROAD
                </div>
                <div className="grid grid-cols-1 gap-1 max-h-32 overflow-y-auto pr-1">
                  {spawnPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => {
                        setSpawnSegmentId(preset.segmentId);
                        setPhase('playing');
                      }}
                      className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium text-left truncate border flex items-center gap-1.5 transition-colors ${
                        spawnSegmentId === preset.segmentId
                          ? 'bg-[#2C241E] border-[#E0A82E] text-white'
                          : 'bg-white/6 border-white/10 text-[#D5CBC2] hover:bg-white/12'
                      }`}
                    >
                      <MapPin className="w-3 h-3 shrink-0 text-[#E0A82E]" />
                      <span className="truncate">{preset.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-5 flex flex-col gap-2.5">
              <button
                type="button"
                onClick={handleTogglePause}
                className="w-full py-2.5 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors"
              >
                {driveMode === 'freeroam' ? 'Resume Free-Roam' : 'Resume Stage'}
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
                <span>{driveMode === 'freeroam' ? 'Respawn on Selected Road' : 'Restart From Alice'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDriveMode((m) => (m === 'stage' ? 'freeroam' : 'stage'));
                  setPhase('playing');
                }}
                className="w-full py-2.5 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-[#E0A82E] font-medium text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <Compass className="w-4 h-4" />
                <span>{driveMode === 'freeroam' ? 'Switch to Timed Stage' : 'Switch to Free-Roam'}</span>
              </button>
              {driveMode === 'stage' && bestReplay && (
                <button
                  type="button"
                  onClick={() => handleStartReplay(bestReplay, true, 'paused')}
                  className="w-full py-2.5 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-[#F5EFEA] font-medium text-sm flex items-center justify-center gap-2 transition-colors"
                >
                  <Film className="w-4 h-4 text-[#E0A82E]" />
                  <span>Watch Best Replay ({formatTime(bestReplay.totalTimeSec)})</span>
                </button>
              )}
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
                <div className="text-xs text-[#B5AAA2]">Top Speed</div>
                <div className="font-mono-tabular text-2xl font-bold text-[#E0A82E] mt-0.5">
                  {finishStats.topSpeedKmh} km/h
                </div>
              </div>
            </div>

            {telemetry.bestTimeSec !== null && (
              <div className="mt-3 text-xs text-[#C8BEB5] font-mono-tabular">
                Personal Best: {formatTime(telemetry.bestTimeSec)}
              </div>
            )}

            <div className="mt-6 flex flex-col gap-2.5">
              {(lastReplay || bestReplay) && (
                <button
                  type="button"
                  onClick={() => {
                    const useBest = Boolean(
                      bestReplay && (!lastReplay || bestReplay.totalTimeSec <= lastReplay.totalTimeSec)
                    );
                    const target = lastReplay ?? bestReplay;
                    if (target) handleStartReplay(target, useBest && target === bestReplay, 'finished');
                  }}
                  className="w-full py-3 px-4 rounded-lg bg-[#E0A82E] hover:bg-[#EBB63E] text-[#181412] font-bold text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  <Film className="w-4 h-4" />
                  <span>Watch Run Replay</span>
                </button>
              )}
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={handleStartStage}
                  className="flex-1 py-3 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  Drive Again
                </button>
                <button
                  type="button"
                  onClick={() => setPhase('title')}
                  className="py-3 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-white text-sm font-medium transition-colors cursor-pointer"
                >
                  Title
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <UnitySpecModal open={unitySpecOpen} onClose={() => setUnitySpecOpen(false)} />
    </main>
  );
}
