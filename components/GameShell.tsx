'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { ArrowLeftRight, Map, Play, Settings, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import RallyHud from './RallyHud';
import ReplayOverlay from './ReplayOverlay';
import {
  CustomStageRecipe,
  deleteCustomStage,
  loadCustomStages,
  reverseCustomStageRecipe,
  saveCustomStage,
} from '@/lib/rally/builder/customStageStore';
import { PACE_NOTES, STAGE_TOTAL_METERS } from '@/lib/rally/trackSpline';
import type { DrivingMode } from '@/lib/rally/semiRealPhysics';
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
  getStageMeta,
  KATBERG_SPLIT_DISTANCES_M,
  STAGE_CATALOG,
} from '@/lib/rally/stages/katbergTimberRun';
import {
  CAR_SPECS,
  CameraMode,
  ControlInputs,
  GamePhase,
  StageId,
  TelemetrySnapshot,
  VEHICLE_CATALOG,
  VehicleId,
} from '@/lib/rally/types';
import { useGraphicsStore } from '@/lib/rally/rendering/graphicsStore';

const RallyViewport = dynamic(() => import('./RallyViewport'), { ssr: false });
const RaceBuilderOverlay = dynamic(() => import('./builder/RaceBuilderOverlay'), { ssr: false });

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
  const [phase, setPhase] = useState<GamePhase>('title');
  const [selectedStage, setSelectedStage] = useState<StageId>('alice-hogsback');
  const [builderOpen, setBuilderOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customStages, setCustomStages] = useState<CustomStageRecipe[]>([]);
  const [activeCustomRecipe, setActiveCustomRecipe] = useState<CustomStageRecipe | null>(null);
  const [cameraMode, setCameraMode] = useState<CameraMode>('chase');
  const [selectedVehicle, setSelectedVehicle] = useState<VehicleId>('brz');
  const [handlingMode, setHandlingMode] = useState<DrivingMode>('easy');
  const graphicsQuality = useGraphicsStore((s) => s.graphicsQuality);
  const setGraphicsQuality = useGraphicsStore((s) => s.setGraphicsQuality);
  const hydrateGraphics = useGraphicsStore((s) => s.hydrateFromEnvironment);
  const [vehicleLoading, setVehicleLoading] = useState(false);
  const [muted, setMuted] = useState(false);
  const [coDriverMuted, setCoDriverMuted] = useState(false);
  const [resetToken, setResetToken] = useState(0);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [finishStats, setFinishStats] = useState<{ timeSec: number; topSpeedKmh: number } | null>(null);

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

  const stageMeta = getStageMeta(selectedStage);
  const radarCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageSplitDistances =
    selectedStage === 'alice-hogsback' ? ([1300, 2600, 3900] as const) : KATBERG_SPLIT_DISTANCES_M;

  useEffect(() => {
    hydrateGraphics();
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const saved = loadBestReplay(stageMeta.bestReplayKey);
      setBestReplay(saved);
      setLastReplay(null);
      setCustomStages(loadCustomStages());
      try {
        const storedMode = localStorage.getItem('rally_driving_mode');
        if (storedMode === 'easy' || storedMode === 'drift' || storedMode === 'pro') {
          setHandlingMode(storedMode);
        }
      } catch {
        // ignore storage errors
      }
    });
    return () => {
      cancelled = true;
    };
  }, [stageMeta.bestReplayKey, hydrateGraphics]);

  const handleSelectHandlingMode = useCallback((mode: DrivingMode) => {
    setHandlingMode(mode);
    try {
      localStorage.setItem('rally_driving_mode', mode);
    } catch {
      // ignore storage errors
    }
  }, []);

  const touchInputsRef = useRef<ControlInputs>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });
  const rewindHeldRef = useRef(false);

  useEffect(() => {
    if (phase !== 'playing') {
      rewindHeldRef.current = false;
    }
  }, [phase]);

  const handleStartStage = useCallback(() => {
    setSettingsOpen(false);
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
        saveBestReplay(recording, stageMeta.bestReplayKey);
        return recording;
      }
      return prev;
    });
  }, [stageMeta.bestReplayKey]);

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
    if (phase !== 'title') return;
    const onKey = (e: KeyboardEvent) => {
      if (settingsOpen) {
        if (e.code === 'Escape') {
          e.preventDefault();
          setSettingsOpen(false);
        }
        return;
      }
      if (e.code === 'Enter' || e.code === 'Space') {
        e.preventDefault();
        handleStartStage();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, settingsOpen, handleStartStage]);

  const handlingLabel = handlingMode === 'drift' ? 'Drift' : handlingMode === 'pro' ? 'Pro' : 'Easy';
  const graphicsLabel = graphicsQuality === 'HIGH_DETAIL' ? 'High Detail' : 'Standard';

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#181412]">
      <RallyViewport
        stageId={selectedStage}
        customRecipe={activeCustomRecipe}
        phase={phase}
        cameraMode={cameraMode}
        selectedVehicle={selectedVehicle}
        handlingMode={handlingMode}
        muted={muted}
        coDriverMuted={coDriverMuted}
        resetToken={resetToken}
        touchInputsRef={touchInputsRef}
        rewindHeldRef={rewindHeldRef}
        radarCanvasRef={radarCanvasRef}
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
        <div className="fixed inset-0 z-30 flex flex-col justify-between p-5 sm:p-8 bg-gradient-to-r from-[#14100E]/82 via-[#14100E]/32 to-transparent">
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              className="p-2 rounded-md bg-[#1C1714]/80 hover:bg-[#2A221E] border border-white/12 text-[#EAE2DA] transition-colors cursor-pointer"
              aria-label={muted ? 'Unmute Audio' : 'Mute Audio'}
            >
              {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
            </button>
          </div>

          <div className="max-w-xl my-auto">
            <svg
              viewBox="0 0 560 96"
              className="w-full max-w-[460px] h-auto mb-4"
              aria-label={`${stageMeta.name}: Inkungu Rally`}
            >
              <text
                x="2"
                y="50"
                fill="#F7F1EB"
                fontFamily="var(--font-display), sans-serif"
                fontWeight="800"
                fontStyle="italic"
                fontSize="48"
                letterSpacing="1"
              >
                {selectedStage === 'katberg-timber-run'
                  ? 'KATBERG TIMBER RUN'
                  : selectedStage === 'katberg-timber-run-rev'
                    ? 'KATBERG REVERSE'
                    : 'ALICE TO HOGSBACK'}
              </text>
              <text
                x="4"
                y="84"
                fill="#E0A82E"
                fontFamily="var(--font-display), sans-serif"
                fontWeight="700"
                fontStyle="italic"
                fontSize="26"
                letterSpacing="4"
              >
                INKUNGU RALLY
              </text>
            </svg>

            {/* Stage Selector Strip (+ 4th Builder Tab) */}
            <div className="mb-3 max-w-xl">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {STAGE_CATALOG.map((stage) => {
                  const active = selectedStage === stage.id;
                  return (
                    <button
                      key={stage.id}
                      type="button"
                      onClick={() => {
                        setSelectedStage(stage.id);
                        setActiveCustomRecipe(null);
                      }}
                      className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                          : 'bg-[#1C1714]/85 border-white/12 text-[#D5CBC2] hover:bg-[#2A221E] hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-bold truncate">{stage.shortName}</div>
                      <div className="text-[10px] opacity-85 font-mono-tabular">
                        {(stage.distanceM / 1000).toFixed(1)} km · {stage.elevationLabel}
                      </div>
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setBuilderOpen(true)}
                  className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                    selectedStage === 'custom-osm-stage'
                      ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                      : 'bg-[#1C1714]/85 border-[#E0A82E]/45 text-[#F5EFEA] hover:bg-[#2A221E]'
                  }`}
                >
                  <div className="text-xs font-bold flex items-center gap-1 truncate">
                    <Map className="w-3 h-3 shrink-0" />
                    <span>Builder</span>
                  </div>
                  <div className="text-[10px] opacity-85 font-mono-tabular">
                    2-Point OSM
                  </div>
                </button>
              </div>

              {customStages.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {customStages.slice(0, 4).map((cs) => {
                    const isSelected = selectedStage === 'custom-osm-stage' && activeCustomRecipe?.id === cs.id;
                    return (
                      <div
                        key={cs.id}
                        className={`flex items-center rounded-md border text-[11px] ${
                          isSelected
                            ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                            : 'bg-[#1C1714]/85 border-white/12 text-[#EAE2DA]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setActiveCustomRecipe(cs);
                            setSelectedStage('custom-osm-stage');
                          }}
                          className="px-2.5 py-1 flex items-center gap-1.5 cursor-pointer"
                        >
                          <span className="text-[9px] font-bold px-1 rounded bg-black/25">CUSTOM</span>
                          <span className="font-semibold max-w-[120px] truncate">{cs.name}</span>
                          <span className="font-mono-tabular opacity-80">{(cs.distanceM / 1000).toFixed(1)}k</span>
                        </button>
                        <button
                          type="button"
                          title="Reverse stage"
                          onClick={() => {
                            const rev = reverseCustomStageRecipe(cs);
                            const next = saveCustomStage(rev);
                            setCustomStages(next);
                            setActiveCustomRecipe(rev);
                            setSelectedStage('custom-osm-stage');
                          }}
                          className="px-1.5 py-1 opacity-75 hover:opacity-100 cursor-pointer"
                        >
                          <ArrowLeftRight className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          title="Delete custom stage"
                          onClick={() => {
                            const next = deleteCustomStage(cs.id);
                            setCustomStages(next);
                            if (activeCustomRecipe?.id === cs.id) {
                              setActiveCustomRecipe(null);
                              setSelectedStage('alice-hogsback');
                            }
                          }}
                          className="pr-2 pl-1 py-1 opacity-75 hover:opacity-100 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Vehicle Selector Strip */}
            <div className="mb-4 max-w-xl">
              {vehicleLoading && (
                <div className="text-[11px] text-[#C8BEB5] mb-1.5">Loading vehicle...</div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {VEHICLE_CATALOG.map((car) => {
                  const active = selectedVehicle === car.id;
                  return (
                    <button
                      key={car.id}
                      type="button"
                      onClick={() => setSelectedVehicle(car.id)}
                      className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#B03A2E] border-[#E0A82E] text-white'
                          : 'bg-[#1C1714]/85 border-white/12 text-[#D5CBC2] hover:bg-[#2A221E] hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-bold truncate">{car.name}</div>
                      <div className="text-[10px] opacity-80 font-mono-tabular">
                        {CAR_SPECS[car.id].drivetrain} · {CAR_SPECS[car.id].horsepower} hp
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleStartStage}
                className="px-6 py-3 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-display italic text-xl font-bold tracking-wide flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Play className="w-4 h-4 fill-current" />
                <span>Start</span>
              </button>
              {bestReplay && (
                <button
                  type="button"
                  onClick={() => handleStartReplay(bestReplay, true, 'title')}
                  className="px-4 py-3 rounded-lg bg-[#1C1714]/88 hover:bg-[#2A221E] border border-white/14 text-[#F5EFEA] text-sm font-semibold font-mono-tabular transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Replay · {formatTime(bestReplay.totalTimeSec)}
                </button>
              )}
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                aria-haspopup="dialog"
                aria-expanded={settingsOpen}
                className="px-3.5 py-2 rounded-lg bg-[#1C1714]/85 hover:bg-[#2A221E] border border-white/12 text-[#EAE2DA] hover:text-white flex items-center gap-2.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Settings className="w-4 h-4 text-[#C8BEB5] shrink-0" />
                <span className="flex flex-col text-left leading-tight">
                  <span className="text-xs font-bold tracking-wide">Settings</span>
                  <span className="text-[10px] text-[#B5AAA2] font-mono-tabular">
                    {handlingLabel} · {graphicsLabel}
                  </span>
                </span>
              </button>
            </div>
          </div>

          <div className="pl-12 sm:pl-14 text-[11px] text-[#C8BEB5] tracking-wide">
            WASD · Space Handbrake · Z Rewind · C Cam · R Reset · Esc
          </div>
        </div>
      )}

      {/* TITLE SETTINGS MODAL */}
      {phase === 'title' && settingsOpen && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4"
          onClick={() => setSettingsOpen(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="settings-modal-title"
        >
          <div
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-xl bg-[#1A1614]/95 border border-white/15 p-5 text-[#F5EFEA] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4 pb-3 border-b border-white/10">
              <div className="flex items-center gap-2">
                <Settings className="w-4 h-4 text-[#E0A82E]" />
                <h2 id="settings-modal-title" className="font-display italic text-2xl font-bold text-white tracking-wide">
                  Settings
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="Close Settings"
                className="p-1.5 rounded-md bg-white/5 hover:bg-white/12 border border-white/12 text-[#D5CBC2] hover:text-white transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Handling Mode Selector */}
            <div className="mb-4">
              <div className="text-[11px] text-[#C8BEB5] mb-1.5 uppercase tracking-wider">Handling</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
                {([
                  { id: 'easy', label: 'Easy', desc: 'Snappy arcade handling' },
                  { id: 'drift', label: 'Drift', desc: 'Nimble, spin-protected slides' },
                  { id: 'pro', label: 'Pro', desc: 'Full weight transfer & grip' },
                ] as const).map((option) => {
                  const active = handlingMode === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => handleSelectHandlingMode(option.id)}
                      className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#E0A82E] border-[#F7E3A6] text-[#181412]'
                          : 'bg-[#1C1714]/85 border-white/12 text-[#D5CBC2] hover:bg-[#2A221E] hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-bold truncate">{option.label}</div>
                      <div className="text-[10px] opacity-80 font-mono-tabular leading-tight">
                        {option.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Graphics Detail Mode Selector */}
            <div className="mb-5">
              <div className="flex flex-wrap items-baseline justify-between gap-1 mb-1.5">
                <span className="text-[11px] text-[#C8BEB5] uppercase tracking-wider">Graphics Detail</span>
                <span className="text-[10px] text-[#B5AAA2] font-mono-tabular">
                  {graphicsQuality === 'HIGH_DETAIL' ? 'Full PBR · Bloom · Reflections' : 'Fast 60 FPS · Direct Output'}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {([
                  {
                    id: 'STANDARD',
                    label: 'STANDARD',
                    desc: 'Max FPS · 1024 Shadows · Direct Render',
                    title: '512px PBR maps, 1024px PCFSoft shadows, 0.5x foliage, no post-processing composer or planar puddle reflections.',
                  },
                  {
                    id: 'HIGH_DETAIL',
                    label: 'HIGH DETAIL',
                    desc: '1024px PBR · Bloom · Motion Blur · Puddles',
                    title: 'Full 1024px PBR maps, 2048px shadows, 4x MSAA HDR bloom, velocity motion blur, sunbeams & planar puddle reflections.',
                  },
                ] as const).map((option) => {
                  const active = graphicsQuality === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      title={option.title}
                      onClick={() => setGraphicsQuality(option.id)}
                      className={`text-left px-3 py-2 rounded-md border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#2C4F34] border-[#8EC07C] text-[#F5EFEA]'
                          : 'bg-[#1C1714]/85 border-white/12 text-[#D5CBC2] hover:bg-[#2A221E] hover:text-white'
                      }`}
                    >
                      <div className="text-xs font-bold tracking-wide">{option.label}</div>
                      <div className="text-[10px] opacity-80 font-mono-tabular leading-tight truncate">
                        {option.desc}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center justify-end pt-3 border-t border-white/10">
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="px-5 py-2 rounded-lg bg-[#E0A82E] hover:bg-[#EBB63E] text-[#181412] font-bold text-xs tracking-wide uppercase transition-colors cursor-pointer"
              >
                Done
              </button>
            </div>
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
          rewindHeldRef={rewindHeldRef}
          radarCanvasRef={radarCanvasRef}
          splitDistancesM={stageSplitDistances}
          minimapLabel={stageMeta.name}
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
          onSetSpeed={setReplaySpeed}
          onSetCameraAngle={setReplayCameraAngle}
          onToggleMute={() => setMuted((m) => !m)}
          onExit={handleExitReplay}
        />
      )}

      {/* PAUSE MODAL */}
      {phase === 'paused' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/65 p-4">
          <div className="w-full max-w-sm rounded-xl bg-[#1A1614] border border-white/15 p-5 text-[#F5EFEA]">
            <h2 className="font-display italic text-2xl font-bold text-white">Paused</h2>

            <div className="mt-3 pt-3 border-t border-white/10">
              <div className="text-[10px] text-[#C8BEB5] uppercase tracking-wider mb-1.5">Graphics Detail</div>
              <div className="grid grid-cols-2 gap-1.5">
                {(['STANDARD', 'HIGH_DETAIL'] as const).map((mode) => {
                  const active = graphicsQuality === mode;
                  return (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setGraphicsQuality(mode)}
                      className={`py-1.5 px-2.5 rounded-md border text-[11px] font-bold tracking-wide transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#2C4F34] border-[#8EC07C] text-white'
                          : 'bg-white/5 border-white/12 text-[#D5CBC2] hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {mode === 'HIGH_DETAIL' ? 'HIGH DETAIL' : 'STANDARD'}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={handleTogglePause}
                className="w-full py-2.5 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors cursor-pointer"
              >
                Resume
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetToken((n) => n + 1);
                  setPhase('playing');
                }}
                className="w-full py-2 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-white font-medium text-sm transition-colors cursor-pointer"
              >
                Restart
              </button>
              {bestReplay && (
                <button
                  type="button"
                  onClick={() => handleStartReplay(bestReplay, true, 'paused')}
                  className="w-full py-2 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-[#F5EFEA] font-medium text-sm font-mono-tabular transition-colors cursor-pointer"
                >
                  Replay ({formatTime(bestReplay.totalTimeSec)})
                </button>
              )}
              <button
                type="button"
                onClick={() => setPhase('title')}
                className="w-full py-1.5 px-4 rounded-lg text-[#B5AAA2] hover:text-white text-xs transition-colors cursor-pointer"
              >
                Title
              </button>
            </div>
          </div>
        </div>
      )}

      {/* STAGE COMPLETE MODAL */}
      {phase === 'finished' && finishStats && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-xl bg-[#1A1614] border border-white/15 p-5 text-[#F5EFEA]">
            <h2 className="font-display italic text-3xl font-extrabold text-white">
              Stage Complete
            </h2>

            <div
              className={`mt-4 grid gap-3 border-y border-white/10 py-3 ${
                telemetry.bestTimeSec !== null ? 'grid-cols-3' : 'grid-cols-2'
              }`}
            >
              <div>
                <div className="text-[11px] text-[#B5AAA2]">Time</div>
                <div className="font-mono-tabular text-xl font-bold text-white mt-0.5">
                  {formatTime(finishStats.timeSec)}
                </div>
              </div>
              {telemetry.bestTimeSec !== null && (
                <div>
                  <div className="text-[11px] text-[#B5AAA2]">Best</div>
                  <div className="font-mono-tabular text-xl font-bold text-[#C8BEB5] mt-0.5">
                    {formatTime(telemetry.bestTimeSec)}
                  </div>
                </div>
              )}
              <div>
                <div className="text-[11px] text-[#B5AAA2]">Top</div>
                <div className="font-mono-tabular text-xl font-bold text-[#E0A82E] mt-0.5">
                  {finishStats.topSpeedKmh} km/h
                </div>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2">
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
                  className="w-full py-2.5 px-4 rounded-lg bg-[#E0A82E] hover:bg-[#EBB63E] text-[#181412] font-bold text-sm transition-colors cursor-pointer"
                >
                  Replay
                </button>
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleStartStage}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-[#B03A2E] hover:bg-[#C64336] text-white font-semibold text-sm transition-colors cursor-pointer"
                >
                  Restart
                </button>
                <button
                  type="button"
                  onClick={() => setPhase('title')}
                  className="py-2.5 px-4 rounded-lg bg-white/10 hover:bg-white/15 text-white text-sm font-medium transition-colors cursor-pointer"
                >
                  Title
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 2-POINT OSM RACE BUILDER OVERLAY */}
      {builderOpen && (
        <RaceBuilderOverlay
          onClose={() => setBuilderOpen(false)}
          onSavedStagesChange={setCustomStages}
          onLaunchRecipe={(recipe) => {
            setActiveCustomRecipe(recipe);
            setSelectedStage('custom-osm-stage');
            setCameraMode('chase');
            setBuilderOpen(false);
            setFinishStats(null);
            setResetToken((n) => n + 1);
            setPhase('playing');
          }}
        />
      )}
    </main>
  );
}
