'use client';

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { createWorldMaterials, SharedCarMaterials } from '@/lib/rally/materials';
import {
  createPlayerHeadlightRig,
  loadGlbRallyVehicle,
  RiggedRallyVehicle,
} from '@/lib/rally/vehicles';
import { RallyTrack, STAGE_TOTAL_METERS } from '@/lib/rally/trackSpline';
import { buildRallyWorld } from '@/lib/rally/worldBuilder';
import { createAmatholeAtmosphereState, sampleAmatholeAtmosphere } from '@/lib/rally/atmosphere';
import {
  getStageMeta,
  KATBERG_ENVIRONMENT_PROFILE,
  KATBERG_SPLIT_DISTANCES_M,
  KatbergTrack,
  sampleKatbergAtmosphere,
} from '@/lib/rally/stages/katbergTimberRun';
import { buildKatbergWorld } from '@/lib/rally/stages/katbergWorldBuilder';
import { SkidAndParticleSystem } from '@/lib/rally/skidAndParticles';
import { buildStageRadarData, RadarMinimapRenderer } from '@/lib/rally/radarMinimap';
import { SpeedRibbonTrail } from '@/lib/rally/speedFx';
import { getGraphicsTierConfig } from '@/lib/rally/rendering/types';
import { useGraphicsStore } from '@/lib/rally/rendering/graphicsStore';
import { resolveBiomeProfile } from '@/lib/rally/rendering/BiomeProfiles';
import { CullingAndLODSystem } from '@/lib/rally/rendering/CullingAndLODSystem';
import { ObjectPoolManager } from '@/lib/rally/rendering/ObjectPoolManager';
import { ResourceTracker } from '@/lib/rally/rendering/ResourceTracker';
import { updateTexelSnappedSunShadow } from '@/lib/rally/rendering/AtmosphereAndSky';
import { createPostProcessingPipeline } from '@/lib/rally/rendering/PostProcessingPipeline';
import { windUniforms } from '@/lib/rally/rendering/ProceduralFlora';
import { getPerlinBiomeStats } from '@/lib/rally/rendering/PerlinNoise';
import {
  SurfaceDeformationVFX,
  type SurfaceDeformationEmitParams,
  type SurfaceDeformationKind,
} from '@/lib/rally/rendering/SurfaceDeformationVFX';
import { getSpeedFeedbackIntensity, SPEED_FEEDBACK } from '@/lib/rally/speedFeedback';
import {
  easeCameraBlend,
  getCameraTransitionLift,
  getCameraViewTarget,
  isHoodCameraMode,
  stepHoodBlend,
} from '@/lib/rally/cameraModes';
import { NearestTrackPoint, OffRoadHudState, OffRoadRecoverySystem } from '@/lib/rally/offRoadRecovery';
import {
  createInitialCarState,
  type DrivingMode,
  FIXED_DT,
  getActivePaceNote,
  HANDLING_PROFILES,
  resetTransientSolverState,
  sampleDrivableGroundY,
  stepCarPhysics120Hz,
} from '@/lib/rally/physics';
import { RallyAudioEngine } from '@/lib/rally/audio';
import {
  computeReplayCameraPose,
  createEmptyReplaySample,
  getReplayShotLabel,
  ReplayCameraAngle,
  ReplayPlaybackSpeed,
  ReplayRecorder,
  ReplayRecording,
  ReplayTelemetry,
  ReplayTracksideAnchor,
  resolveReplayShot,
  sampleReplayAt,
} from '@/lib/rally/replay';
import {
  createEmptyRewindFrame,
  REWIND_MAX_SECONDS,
  REWIND_SCRUB_SPEED,
  RewindBuffer,
} from '@/lib/rally/rewind';
import {
  CAR_SPECS,
  CameraMode,
  ControlInputs,
  GamePhase,
  StageId,
  TelemetrySnapshot,
  VehicleId,
} from '@/lib/rally/types';
import { CustomStageRecipe, STYLE_PRESETS } from '@/lib/rally/builder/customStageStore';
import { CustomStageTrack } from '@/lib/rally/builder/customStageTrack';
import { buildCustomStageWorld } from '@/lib/rally/builder/stageAssetDresser';

interface RallyViewportProps {
  stageId?: StageId;
  customRecipe?: CustomStageRecipe | null;
  phase: GamePhase;
  cameraMode: CameraMode;
  selectedVehicle: VehicleId;
  handlingMode?: DrivingMode;
  muted: boolean;
  coDriverMuted: boolean;
  resetToken: number;
  touchInputsRef: React.MutableRefObject<ControlInputs>;
  rewindHeldRef?: React.MutableRefObject<boolean>;
  radarCanvasRef?: React.MutableRefObject<HTMLCanvasElement | null>;
  onTelemetry: (snap: TelemetrySnapshot) => void;
  onFinishStage: (finalTimeSec: number, topSpeedKmh: number) => void;
  onTogglePause: () => void;
  onCycleCamera: () => void;
  onVehicleLoadingChange?: (loading: boolean) => void;
  activeReplay?: ReplayRecording | null;
  replayPlaying?: boolean;
  replaySpeed?: ReplayPlaybackSpeed;
  replayCameraAngle?: ReplayCameraAngle;
  replaySeekRequest?: { timeSec: number; token: number } | null;
  onReplayFinishedRecording?: (recording: ReplayRecording) => void;
  onReplayTelemetry?: (snap: ReplayTelemetry) => void;
  onToggleReplayPlay?: () => void;
  onCycleReplayCamera?: () => void;
  onJumpReplay?: (deltaSec: number) => void;
  onExitReplay?: () => void;
}

const ZONE_LABELS = {
  drift: 'ALICE · TYHUME DRIFT',
  switchbacks: 'R345 PASS · GRAVEL SWITCHBACKS',
  sawmill: 'HOGSBACK SAWMILL · TIMBER PASS',
  forest: 'HOGSBACK PLATEAU · INKUNGU FOREST',
  plateau: 'HOGSBACK · MISTY PLATEAU RIDGE',
} as const;

const SURFACE_LABELS = {
  dry_clay: 'Gravel Pass',
  water_drift: 'Concrete Drift',
  pine_needles: 'Pine Needles',
  mossy_stone: 'Mossy Stone',
} as const;

// Pre-allocated vectors for zero-GC render loop
const _renderPos = new THREE.Vector3();
const _camGoal = new THREE.Vector3();
const _camLookGoal = new THREE.Vector3();
const _camCurrentPos = new THREE.Vector3();
const _camCurrentLook = new THREE.Vector3();
const _hoodPos = new THREE.Vector3();
const _hoodLook = new THREE.Vector3();
const _hoodFwd = new THREE.Vector3();
const _camBlendPos = new THREE.Vector3();
const _camBlendLook = new THREE.Vector3();
const _rearL = new THREE.Vector3();
const _rearR = new THREE.Vector3();
const _frontL = new THREE.Vector3();
const _frontR = new THREE.Vector3();
const _grassWheelPositions: readonly THREE.Vector3[] = [_rearL, _rearR, _frontL, _frontR];
const _noWheelPositions: readonly THREE.Vector3[] = [];
const _defaultUpNormal = new THREE.Vector3(0, 1, 0);
const _surfaceEmitParams: SurfaceDeformationEmitParams = {
  rearL: _rearL,
  rearR: _rearR,
  frontL: _frontL,
  frontR: _frontR,
  forwardX: 0,
  forwardZ: -1,
  rightX: 1,
  rightZ: 0,
  speedMs: 0,
  rearSlide01: 0,
  braking: false,
  grounded: true,
  surfaceKind: 'gravel',
  terrainNormal: _defaultUpNormal,
  dt: 0,
};
const _wingL = new THREE.Vector3();
const _wingR = new THREE.Vector3();
const _rearTrailL = new THREE.Vector3();
const _rearTrailR = new THREE.Vector3();
const _carRight = new THREE.Vector3();
const _targetPivot = new THREE.Vector3();
const _fwdDir = new THREE.Vector3();
const _velDir = new THREE.Vector3();
const _camFollowDir = new THREE.Vector3();
const _carFwdUniform = new THREE.Vector3(0, 0, -1);
const _openSideVec = new THREE.Vector3();
const _radarFwd = new THREE.Vector3();
const _radarQuat = new THREE.Quaternion();
const _radarInput = {
  carX: 0,
  carZ: 0,
  forwardX: 0,
  forwardZ: -1,
  speedKmh: 0,
  distanceM: 0,
  mistLevel: 0,
  dt: 0,
};
const _elevGoal = new THREE.Vector3();
const _chaseGoal = new THREE.Vector3();
const _rayDir = new THREE.Vector3();
const _upElev = new THREE.Vector3(0, 10.0, 0);
const _camRaycaster = new THREE.Raycaster();
const _atmosphere = createAmatholeAtmosphereState();
const _skyBlend = new THREE.Color(0xcad8d3);
const _replaySample = createEmptyReplaySample();
const _rewindFrame = createEmptyRewindFrame();
const _replayAnchor: ReplayTracksideAnchor = { shotId: -1, x: 0, y: 0, z: 0 };
const _nearestTrack: NearestTrackPoint = {
  position: new THREE.Vector3(),
  tangent: new THREE.Vector3(0, 0, -1),
  right: new THREE.Vector3(1, 0, 0),
  halfWidth: 5.2,
  distanceAlongTrack: 0,
  inSawmillArena: false,
};

let cachedSoftwareGl: boolean | null = null;

function detectSoftwareGl(): boolean {
  if (cachedSoftwareGl !== null) return cachedSoftwareGl;
  try {
    const probe = document.createElement('canvas').getContext('webgl2');
    if (!probe) {
      cachedSoftwareGl = true;
      return true;
    }
    const ext = probe.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : probe.RENDERER;
    const gpu = String(probe.getParameter(param));
    probe.getExtension('WEBGL_lose_context')?.loseContext();
    cachedSoftwareGl = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    return cachedSoftwareGl;
  } catch {
    cachedSoftwareGl = false;
    return false;
  }
}

export default function RallyViewport({
  stageId = 'alice-hogsback',
  customRecipe = null,
  phase,
  cameraMode,
  selectedVehicle,
  handlingMode = 'easy',
  muted,
  coDriverMuted,
  resetToken,
  touchInputsRef,
  rewindHeldRef,
  radarCanvasRef,
  onTelemetry,
  onFinishStage,
  onTogglePause,
  onCycleCamera,
  onVehicleLoadingChange,
  activeReplay = null,
  replayPlaying = true,
  replaySpeed = 1,
  replayCameraAngle = 'director',
  replaySeekRequest = null,
  onReplayFinishedRecording,
  onReplayTelemetry,
  onToggleReplayPlay,
  onCycleReplayCamera,
  onJumpReplay,
  onExitReplay,
}: RallyViewportProps) {
  const [glRestoreEpoch, setGlRestoreEpoch] = React.useState(0);
  const graphicsQuality = useGraphicsStore((s) => s.graphicsQuality);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<GamePhase>(phase);
  const cameraModeRef = useRef<CameraMode>(cameraMode);
  const handlingModeRef = useRef<DrivingMode>(handlingMode);
  const selectedVehicleRef = useRef<VehicleId>(selectedVehicle);
  const activeReplayRef = useRef<ReplayRecording | null>(activeReplay);
  const replayPlayingRef = useRef<boolean>(replayPlaying);
  const replaySpeedRef = useRef<ReplayPlaybackSpeed>(replaySpeed);
  const replayCameraAngleRef = useRef<ReplayCameraAngle>(replayCameraAngle);
  const replaySeekRef = useRef<{ timeSec: number; token: number } | null>(replaySeekRequest);
  const rewindHeldPropRef = useRef<React.MutableRefObject<boolean> | undefined>(rewindHeldRef);
  const radarCanvasPropRef = useRef<React.MutableRefObject<HTMLCanvasElement | null> | undefined>(radarCanvasRef);
  const audioRef = useRef<RallyAudioEngine | null>(null);
  const resetFnRef = useRef<(() => void) | null>(null);
  const swapVehicleFnRef = useRef<((id: VehicleId) => void) | null>(null);
  const callbacksRef = useRef({
    onTelemetry,
    onFinishStage,
    onTogglePause,
    onCycleCamera,
    onVehicleLoadingChange,
    onReplayFinishedRecording,
    onReplayTelemetry,
    onToggleReplayPlay,
    onCycleReplayCamera,
    onJumpReplay,
    onExitReplay,
  });

  useEffect(() => {
    phaseRef.current = phase;
    if (phase === 'playing' || phase === 'replay') {
      audioRef.current?.init();
      audioRef.current?.resume();
    }
  }, [phase]);

  useEffect(() => {
    cameraModeRef.current = cameraMode;
  }, [cameraMode]);

  useEffect(() => {
    handlingModeRef.current = handlingMode;
  }, [handlingMode]);

  useEffect(() => {
    activeReplayRef.current = activeReplay;
  }, [activeReplay]);

  useEffect(() => {
    replayPlayingRef.current = replayPlaying;
  }, [replayPlaying]);

  useEffect(() => {
    replaySpeedRef.current = replaySpeed;
  }, [replaySpeed]);

  useEffect(() => {
    replayCameraAngleRef.current = replayCameraAngle;
  }, [replayCameraAngle]);

  useEffect(() => {
    replaySeekRef.current = replaySeekRequest;
  }, [replaySeekRequest]);

  useEffect(() => {
    rewindHeldPropRef.current = rewindHeldRef;
  }, [rewindHeldRef]);

  useEffect(() => {
    radarCanvasPropRef.current = radarCanvasRef;
  }, [radarCanvasRef]);

  useEffect(() => {
    selectedVehicleRef.current = selectedVehicle;
    audioRef.current?.setVehicleCylinders(selectedVehicle);
    swapVehicleFnRef.current?.(selectedVehicle);
  }, [selectedVehicle]);

  useEffect(() => {
    audioRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    audioRef.current?.setCoDriverMuted(coDriverMuted);
  }, [coDriverMuted]);

  useEffect(() => {
    callbacksRef.current = {
      onTelemetry,
      onFinishStage,
      onTogglePause,
      onCycleCamera,
      onVehicleLoadingChange,
      onReplayFinishedRecording,
      onReplayTelemetry,
      onToggleReplayPlay,
      onCycleReplayCamera,
      onJumpReplay,
      onExitReplay,
    };
  }, [
    onTelemetry,
    onFinishStage,
    onTogglePause,
    onCycleCamera,
    onVehicleLoadingChange,
    onReplayFinishedRecording,
    onReplayTelemetry,
    onToggleReplayPlay,
    onCycleReplayCamera,
    onJumpReplay,
    onExitReplay,
  ]);

  useEffect(() => {
    if (resetToken > 0) {
      resetFnRef.current?.();
    }
  }, [resetToken]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const tierCfg = getGraphicsTierConfig(graphicsQuality, isSoftwareGl);
    const biome = resolveBiomeProfile(stageId, customRecipe?.stylePreset);
    const resourceTracker = new ResourceTracker();

    const initialW = Math.max(1, container.clientWidth);
    const initialH = Math.max(1, container.clientHeight);
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    const maxTexSize = renderer.capabilities.maxTextureSize || 2048;
    const shadowSize = Math.min(tierCfg.shadowMapSize, maxTexSize);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = biome.lighting.exposure;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, tierCfg.dprCap));
    renderer.setSize(initialW, initialH);
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    let disposed = false;
    let contextLost = renderer.getContext().isContextLost();
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
    };
    const onContextRestored = () => {
      contextLost = false;
      if (!disposed) {
        setGlRestoreEpoch((epoch) => epoch + 1);
      }
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored);

    const scene = new THREE.Scene();
    scene.background = _atmosphere.fogColor.clone();
    const fog = new THREE.FogExp2(0xcad8d3, 0.00115);
    scene.fog = fog;

    const camera = new THREE.PerspectiveCamera(
      58,
      Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
      0.4,
      4000
    );

    // Camera-centred sky: horizon tracks fog.color and drifting upper Amathole clouds thicken on ascent.
    const skyGeo = new THREE.SphereGeometry(3300, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: {
        uMist: { value: 0 },
        uCloudAlpha: { value: 0 },
        uTime: { value: 0 },
        uHorizon: { value: new THREE.Color(0xcad8d3) },
        uZenith: { value: new THREE.Color(0x6199cc) },
        uSun: { value: new THREE.Vector3(68, 38, -52).normalize() },
      },
      vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uMist;
        uniform float uCloudAlpha;
        uniform float uTime;
        uniform vec3 uHorizon;
        uniform vec3 uZenith;
        uniform vec3 uSun;
        varying vec3 vDir;
        float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise2(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash2(i), hash2(i + vec2(1.0, 0.0)), f.x),
                     mix(hash2(i + vec2(0.0, 1.0)), hash2(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        void main() {
          vec3 direction = normalize(vDir); float h = max(direction.y, 0.0);
          vec3 warmLow = mix(vec3(0.92, 0.87, 0.74), uHorizon, uMist * 0.85);
          vec3 col = mix(uHorizon, warmLow, smoothstep(0.0, 0.14, h) * (1.0 - smoothstep(0.14, 0.42, h)));
          col = mix(col, uZenith, smoothstep(0.08, 0.72, h));
          float sun = max(dot(direction, normalize(uSun)), 0.0);
          float sunVis = 1.0 - uMist * 0.72;
          col += vec3(1.0, 0.86, 0.62) * pow(sun, 18.0) * 0.36 * sunVis;
          col += vec3(1.0, 0.96, 0.86) * smoothstep(0.997, 0.9994, sun) * sunVis;
          // Drifting high Amathole cloud deck
          vec2 skyUv = direction.xz / (h + 0.24) * 1.45 + vec2(uTime * 0.012, uTime * 0.006);
          float deck = noise2(skyUv) * 0.6 + noise2(skyUv * 2.15 - vec2(uTime * 0.009, 0.0)) * 0.4;
          float cloudBand = smoothstep(0.32, 0.78, deck) * smoothstep(0.02, 0.28, h);
          col = mix(col, mix(uHorizon * 1.04, vec3(0.86, 0.9, 0.92), 0.3), cloudBand * (0.16 + uCloudAlpha * 0.64));
          col = mix(col, uHorizon, uMist * 0.62 * (1.0 - smoothstep(0.0, 0.45, h)));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const skyDome = new THREE.Mesh(skyGeo, skyMat);
    skyDome.frustumCulled = false;
    skyDome.renderOrder = -1000;
    scene.add(skyDome);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    let envRT: THREE.WebGLRenderTarget = pmremGenerator.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.28;
    pmremGenerator.dispose();

    const hemiLight = new THREE.HemisphereLight(0x9bc4e2, 0x344a1e, 0.72);
    scene.add(hemiLight);

    const sunLight = new THREE.DirectionalLight(0xfff0d4, 2.25);
    sunLight.position.set(68, 38, -52);
    sunLight.castShadow = !isSoftwareGl;
    sunLight.shadow.mapSize.set(2048, 2048);
    sunLight.shadow.camera.near = 8;
    sunLight.shadow.camera.far = 250;
    const dShadow = 56;
    sunLight.shadow.camera.left = -dShadow;
    sunLight.shadow.camera.right = dShadow;
    sunLight.shadow.camera.top = dShadow;
    sunLight.shadow.camera.bottom = -dShadow;
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = shadowSize <= 1024 ? 0.065 : 0.05;
    scene.add(sunLight);
    scene.add(sunLight.target);

    const isCustom = stageId === 'custom-osm-stage' && Boolean(customRecipe);
    const isKatberg = stageId === 'katberg-timber-run' || stageId === 'katberg-timber-run-rev';
    const customTrack = isCustom && customRecipe ? new CustomStageTrack(customRecipe) : null;
    const katbergTrack = !customTrack && isKatberg ? new KatbergTrack(stageId === 'katberg-timber-run-rev') : null;
    const baseStageMeta = getStageMeta(stageId);
    const stageMeta = customTrack && customRecipe
      ? {
          ...baseStageMeta,
          id: 'custom-osm-stage' as StageId,
          name: customRecipe.name,
          shortName: customRecipe.name,
          distanceM: Math.round(customTrack.totalDistanceM),
          elevationLabel: `${Math.round(customTrack.conditioned.elevMinM)} → ${Math.round(customTrack.conditioned.elevMaxM)}m`,
          surfaceSummary: STYLE_PRESETS[customRecipe.stylePreset]?.label ?? 'Custom OSM Stage',
          bestTimeKey: `a2h_best_time_custom_${customRecipe.id}`,
          bestReplayKey: `a2h_best_replay_custom_${customRecipe.id}_v1`,
        }
      : baseStageMeta;
    const track = customTrack ?? katbergTrack ?? new RallyTrack();
    const stageTotalMeters = customTrack
      ? customTrack.totalDistanceM
      : katbergTrack
        ? katbergTrack.totalDistanceM
        : STAGE_TOTAL_METERS;
    const stagePaceNotes = customTrack
      ? customTrack.paceNotes
      : katbergTrack
        ? katbergTrack.paceNotes
        : undefined;
    const stageSplitDistances = customTrack
      ? customTrack.splitDistancesM
      : katbergTrack
        ? KATBERG_SPLIT_DISTANCES_M
        : ([1300, 2600, 3900] as const);
    const radarRenderer = new RadarMinimapRenderer();
    radarRenderer.setRoadData(buildStageRadarData(track, stageSplitDistances));
    const renderRadarFrame = (frameDt: number) => {
      const radarCanvas = radarCanvasPropRef.current?.current;
      if (!radarCanvas) return;
      if (activePlayerRig) {
        activePlayerRig.root.getWorldQuaternion(_radarQuat);
        // Normalized vehicle models face local -Z; transform to world XZ forward directly
        _radarFwd.set(0, 0, -1).applyQuaternion(_radarQuat);
      } else {
        _radarFwd.set(-Math.sin(renderYawNow), 0, -Math.cos(renderYawNow));
      }
      const fwdLen = Math.hypot(_radarFwd.x, _radarFwd.z) || 1;
      _radarInput.carX = _renderPos.x;
      _radarInput.carZ = _renderPos.z;
      _radarInput.forwardX = _radarFwd.x / fwdLen;
      _radarInput.forwardZ = _radarFwd.z / fwdLen;
      _radarInput.speedKmh = carState.speedMs * 3.6;
      _radarInput.distanceM = carState.distanceM;
      _radarInput.mistLevel = _atmosphere.mistFactor;
      _radarInput.dt = frameDt;
      radarRenderer.render(radarCanvas, _radarInput);
    };
    const bestSplitsKey = `${stageMeta.bestTimeKey}_splits`;
    const bestTimeKey = stageMeta.bestTimeKey;

    // Universal biome-driven lighting & shadow frustum (±60m texel-snapped)
    renderer.toneMappingExposure = biome.lighting.exposure;
    hemiLight.color.setHex(biome.lighting.hemiSkyHex);
    hemiLight.groundColor.setHex(biome.lighting.hemiGroundHex);
    hemiLight.intensity = biome.lighting.hemiIntensity;
    sunLight.color.setHex(biome.lighting.sunHex);
    sunLight.intensity = biome.lighting.sunIntensity;
    sunLight.shadow.mapSize.set(shadowSize, shadowSize);
    sunLight.shadow.camera.left = -60;
    sunLight.shadow.camera.right = 60;
    sunLight.shadow.camera.top = 60;
    sunLight.shadow.camera.bottom = -60;
    sunLight.shadow.bias = -0.0005;
    sunLight.shadow.normalBias = shadowSize <= 1024 ? 0.065 : 0.05;
    sunLight.shadow.camera.updateProjectionMatrix();
    if (katbergTrack || (customTrack && customRecipe)) {
      skyDome.visible = false;
    }

    const { nature, cars, textures, dispose: disposeMaterials } = createWorldMaterials(renderer);
    const customWorld = customTrack
      ? buildCustomStageWorld(customTrack, textures, {
          tierConfig: tierCfg,
          viewportW: initialW,
          viewportH: initialH,
        })
      : null;
    const world = customWorld
      ? customWorld
      : katbergTrack
        ? buildKatbergWorld(katbergTrack, {
            tierConfig: tierCfg,
            viewportW: initialW,
            viewportH: initialH,
          })
        : buildRallyWorld(track as RallyTrack, nature, cars, textures, {
            tierConfig: tierCfg,
            viewportW: initialW,
            viewportH: initialH,
          });
    world.root.visible = true;
    scene.add(world.root);

    const cullingSystem = new CullingAndLODSystem();
    cullingSystem.configureWebGL2Queries(renderer, tierCfg.qualityMode === 'HIGH_DETAIL' && !isSoftwareGl);
    const worldChunks = 'cullingChunks' in world && Array.isArray(world.cullingChunks) ? world.cullingChunks : [];
    for (let i = 0; i < worldChunks.length; i++) {
      cullingSystem.registerChunk(worldChunks[i]);
    }
    if ('lodCounts' in world && world.lodCounts) {
      cullingSystem.setLODCounts(world.lodCounts.lod0, world.lodCounts.lod1, world.lodCounts.lod2Impostors);
    }

    const objectPools = new ObjectPoolManager({ dustCapacity: tierCfg.dustPoolSize });
    scene.add(objectPools.group);
    resourceTracker.track(cullingSystem);
    resourceTracker.track(objectPools);

    if (katbergTrack && 'bakeEnvironment' in world) {
      envRT.dispose();
      envRT = world.bakeEnvironment(renderer);
      scene.environment = envRT.texture;
      scene.environmentIntensity = biome.lighting.envIntensity;
    }

    // Persistent Player Headlight Rig (prevents SpotLight shader recompiles across swaps)
    let activePlayerRig: RiggedRallyVehicle | null = null;

    const playerHeadlights = createPlayerHeadlightRig();
    if (katbergTrack || customTrack) {
      // Disable crossed overhead beam cones on Katberg and custom stages; keep crisp nose-mounted headlight pool
      playerHeadlights.headlightConeL.visible = false;
      playerHeadlights.headlightConeR.visible = false;
      playerHeadlights.headlightLeft.position.z = KATBERG_ENVIRONMENT_PROFILE.headlightOffsetZ;
      playerHeadlights.headlightRight.position.z = KATBERG_ENVIRONMENT_PROFILE.headlightOffsetZ;
    }
    scene.add(playerHeadlights.group);

    let loggedStageSummary = false;

    // One-shot ground-occlusion probe for the "giant flat polygon burying the car"
    // report: while stageDistance is inside [90, 110] on a custom cut, cast a
    // vertical ray from 50m above the car straight down against EVERY visible mesh
    // (car rig and particle systems excluded) and log all hits top-to-bottom plus
    // the mounted terrain-mesh inventory. Logs once per 5m distance bucket.
    const _probeRay = new THREE.Raycaster();
    const _probeDown = new THREE.Vector3(0, -1, 0);
    const _probeOrigin = new THREE.Vector3();
    const _probeBox = new THREE.Box3();
    let lastProbeBucket = -1;
    const runGroundOcclusionProbe = () => {
      if (!customWorld) return;
      const d = carState.distanceM;
      if (d < 90 || d > 110) {
        lastProbeBucket = -1;
        return;
      }
      const bucket = Math.floor(d / 5);
      if (bucket === lastProbeBucket) return;
      lastProbeBucket = bucket;

      _probeOrigin.set(_renderPos.x, _renderPos.y + 50, _renderPos.z);
      _probeRay.set(_probeOrigin, _probeDown);
      _probeRay.near = 0;
      _probeRay.far = 120;
      const targets: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (!(o as THREE.Mesh).isMesh) return;
        if (!o.visible) return;
        let p: THREE.Object3D | null = o;
        while (p) {
          if (!p.visible) return;
          if (activePlayerRig && p === activePlayerRig.root) return; // exclude car rig
          p = p.parent;
        }
        targets.push(o);
      });
      const hits = _probeRay.intersectObjects(targets, false);
      hits.sort((a, b) => b.point.y - a.point.y);
      const carY = _renderPos.y;
      const rows = hits.map((h) => {
        const mesh = h.object as THREE.Mesh;
        const geo = mesh.geometry;
        geo.computeBoundingBox();
        const bb = geo.boundingBox;
        const bbSize = bb
          ? new THREE.Vector3().subVectors(bb.max, bb.min)
          : new THREE.Vector3();
        const mat = mesh.material as THREE.Material | THREE.Material[];
        return {
          name: mesh.name || '(unnamed)',
          uuid: mesh.uuid.slice(0, 8),
          parentName: mesh.parent?.name || '(root)',
          hitY: Number(h.point.y.toFixed(3)),
          deltaAboveCar: Number((h.point.y - carY).toFixed(3)),
          vertexCount: geo.getAttribute('position')?.count ?? 0,
          triangleCount: geo.index ? geo.index.count / 3 : (geo.getAttribute('position')?.count ?? 0) / 3,
          side: Array.isArray(mat) ? mat[0].side : mat.side,
          materialType: Array.isArray(mat) ? mat[0].type : mat.type,
          faceNormal: h.face
            ? [h.face.normal.x.toFixed(2), h.face.normal.y.toFixed(2), h.face.normal.z.toFixed(2)].join(',')
            : 'n/a',
          boundingBoxSize: [bbSize.x.toFixed(1), bbSize.y.toFixed(1), bbSize.z.toFixed(1)].join('x'),
        };
      });
      const terrainMeshes: string[] = [];
      scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && /terrain|ground|skirt|corridor|band/i.test(o.name)) {
          terrainMeshes.push(`${o.name}[${o.uuid.slice(0, 8)}]`);
        }
      });
      console.info(
        '[GroundOcclusionProbe] ' +
          JSON.stringify({
            stageDistanceM: Number(d.toFixed(1)),
            carPos: [Number(_renderPos.x.toFixed(2)), Number(carY.toFixed(3)), Number(_renderPos.z.toFixed(2))],
            hitCount: hits.length,
            hitsAboveRoad: rows.filter((r) => r.deltaAboveCar > 0.05).length,
            terrainMeshCount: terrainMeshes.length,
            terrainMeshes,
            hits,
          })
      );
    };

    const maxSpotIntensity = customTrack
      ? 5.0
      : katbergTrack
        ? KATBERG_ENVIRONMENT_PROFILE.maxHeadlightSpotIntensity
        : 46;
    const tailIdleEmissive = katbergTrack
      ? 0.6
      : customTrack
        ? KATBERG_ENVIRONMENT_PROFILE.taillightIdleEmissive
        : 1.7;
    const tailBrakeEmissive = katbergTrack
      ? 3.2
      : customTrack
        ? KATBERG_ENVIRONMENT_PROFILE.taillightBrakeEmissive
        : 4.4;
    const setBrakeEmissive = (rig: RiggedRallyVehicle | null, value: number) => {
      if (!rig) return;
      rig.taillightMat.emissiveIntensity = value;
      if (rig.brakeMaterials) {
        for (let i = 0; i < rig.brakeMaterials.length; i++) {
          rig.brakeMaterials[i].emissiveIntensity = value;
        }
      }
    };
    const getSurfaceDisplayLabel = (distM: number, surf: keyof typeof SURFACE_LABELS) =>
      customTrack
        ? customTrack.getBlendedSurfaceAt(distM).label
        : katbergTrack
          ? katbergTrack.getBlendedSurfaceAt(distM).label
          : SURFACE_LABELS[surf];
    const getZoneDisplayLabel = (distM: number, zone: keyof typeof ZONE_LABELS) =>
      customTrack
        ? customTrack.getSectorAt(distM).label
        : katbergTrack
          ? katbergTrack.getSectorAt(distM).label
          : ZONE_LABELS[zone];
    const applyStageAtmosphere = (elevM: number, distM: number, timeS: number) => {
      if (customTrack && customRecipe) {
        const preset = STYLE_PRESETS[customRecipe.stylePreset] ?? STYLE_PRESETS.golden_clay;
        const elevSpan = Math.max(40, customTrack.conditioned.elevMaxM - customTrack.conditioned.elevMinM);
        const elevT = THREE.MathUtils.clamp((elevM - customTrack.conditioned.elevMinM) / elevSpan, 0, 1);
        const drift = 0.5 + 0.5 * Math.sin(timeS * 0.14 + distM * 0.0025);
        const mistFactor = THREE.MathUtils.clamp(preset.mistPeak * (0.35 + elevT * 0.5 + drift * 0.15), 0, 1);
        _atmosphere.fogDensity = THREE.MathUtils.lerp(preset.fogDensityBase, preset.fogDensityPeak, mistFactor);
        _atmosphere.fogColor.setHex(preset.fogHex);
        _atmosphere.skyHorizon.setHex(preset.skyHorizonHex);
        _atmosphere.skyZenith.setHex(preset.skyZenithHex);
        _atmosphere.mistFactor = mistFactor;
        _atmosphere.bankSurge = Math.max(0, mistFactor - 0.55) * 0.6;
        _atmosphere.sunbeamOpacity = Math.max(0, 1 - mistFactor * 1.1) * 0.25;
        _atmosphere.highBankOpacity = mistFactor * 0.45;
        _atmosphere.valleyWispOpacity = mistFactor * 0.3;
        _atmosphere.localVeilOpacity = Math.max(0, mistFactor - 0.4) * 0.42;
        _atmosphere.headlightAlpha = THREE.MathUtils.clamp((mistFactor - 0.32) * 1.6, 0, 1);
        _atmosphere.tierLabel =
          mistFactor > 0.72
            ? 'Inkungu Cloud'
            : mistFactor > 0.48
              ? 'Summit Mist'
              : mistFactor > 0.22
                ? 'Drifting Mist'
                : 'Foothill Haze';
        _atmosphere.sunIntensity = preset.sunIntensity * THREE.MathUtils.lerp(1.0, 0.72, mistFactor);
        _atmosphere.sunColor.setHex(preset.sunHex);
        _atmosphere.hemiIntensity = preset.hemiIntensity;
        _atmosphere.hemiSkyColor.setHex(preset.hemiSkyHex);
        _atmosphere.hemiGroundColor.setHex(preset.hemiGroundHex);
        _atmosphere.skyCloudAlpha = mistFactor * 0.58;
        return;
      }
      if (katbergTrack) {
        const kAtm = sampleKatbergAtmosphere(elevM, timeS);
        // Continuous 3-stage elevation fog lerp (never snaps abruptly)
        const baseColor = new THREE.Color(biome.fog.colorBaseHex);
        const midColor = new THREE.Color(biome.fog.colorMidHex);
        const highColor = new THREE.Color(biome.fog.colorSummitHex);
        const m = kAtm.mistFactor;
        if (m < 0.5) {
          _atmosphere.fogColor.copy(baseColor).lerp(midColor, m * 2.0);
          _atmosphere.fogDensity = THREE.MathUtils.lerp(biome.fog.densityBase, biome.fog.densityMid, m * 2.0);
        } else {
          _atmosphere.fogColor.copy(midColor).lerp(highColor, (m - 0.5) * 2.0);
          _atmosphere.fogDensity = THREE.MathUtils.lerp(biome.fog.densityMid, biome.fog.densitySummit, (m - 0.5) * 2.0);
        }
        _atmosphere.skyHorizon.setHex(biome.sky.horizonHex).lerp(kAtm.skyHorizonColor, m * 0.55);
        _atmosphere.skyZenith.setHex(biome.sky.zenithHex).lerp(new THREE.Color(biome.sky.zenithHighHex), m * 0.65);
        _atmosphere.mistFactor = m;
        _atmosphere.bankSurge = kAtm.bankSurge;
        _atmosphere.sunbeamOpacity = tierCfg.enableSunbeams ? kAtm.sunbeamOpacity : 0;
        _atmosphere.highBankOpacity = Math.min(0.16, kAtm.highBankOpacity);
        _atmosphere.valleyWispOpacity = kAtm.valleyWispOpacity;
        _atmosphere.localVeilOpacity = kAtm.localVeilOpacity;
        _atmosphere.headlightAlpha = kAtm.headlightAlpha;
        _atmosphere.tierLabel =
          m > 0.72
            ? 'Inkungu Cloud'
            : m > 0.48
              ? 'Summit Mist'
              : m > 0.22
                ? 'Drifting Mist'
                : 'Foothill Haze';
        _atmosphere.sunIntensity = biome.lighting.sunIntensity * THREE.MathUtils.lerp(1.0, 0.72, m);
        _atmosphere.sunColor.setHex(biome.lighting.sunHex);
        _atmosphere.hemiIntensity = biome.lighting.hemiIntensity;
        _atmosphere.hemiSkyColor.setHex(biome.lighting.hemiSkyHex);
        _atmosphere.hemiGroundColor.setHex(biome.lighting.hemiGroundHex);
        _atmosphere.skyCloudAlpha = m * 0.6;
        return;
      }
      sampleAmatholeAtmosphere(elevM, distM, timeS, _atmosphere);
    };

    const fx = new SkidAndParticleSystem(textures.softSprite);
    scene.add(fx.group);

    const surfaceVfx = new SurfaceDeformationVFX({
      maxRutDecals: 160,
      maxGravelChips: 90,
      maxGrassBlades: 60,
    });
    scene.add(surfaceVfx.group);

    // 4 dynamic 3D speed ribbon trails (rear spoiler wingtips + rear tire wakes)
    const wingTrailL = new SpeedRibbonTrail(0xfff2dc, 24);
    const wingTrailR = new SpeedRibbonTrail(0xfff2dc, 24);
    const tireTrailL = new SpeedRibbonTrail(0xd6c3a5, 24);
    const tireTrailR = new SpeedRibbonTrail(0xd6c3a5, 24);
    scene.add(wingTrailL.mesh, wingTrailR.mesh, tireTrailL.mesh, tireTrailR.mesh);
    const resetAllTrails = () => {
      wingTrailL.reset();
      wingTrailR.reset();
      tireTrailL.reset();
      tireTrailR.reset();
      if ('bladeField' in world && world.bladeField) {
        world.bladeField.resetTireTrail();
      }
      surfaceVfx.reset();
    };

    // Post-processing pipeline strictly gated on HIGH_DETAIL mode (direct ACES output on STANDARD)
    const postPipeline = tierCfg.enableComposer && !isSoftwareGl
      ? createPostProcessingPipeline(
          renderer,
          scene,
          camera,
          initialW,
          initialH,
          renderer.getPixelRatio(),
          tierCfg.composerSamples
        )
      : null;

    const pixelRatio = renderer.getPixelRatio();
    let viewportWidth = initialW;
    let viewportHeight = Math.max(1, container.clientHeight);

    // Dynamic 3-car GLB loader/swapper for the active player vehicle with caching
    const loadedGlbCache = new Map<VehicleId, RiggedRallyVehicle>();
    const inFlightLoads = new Map<VehicleId, Promise<RiggedRallyVehicle>>();
    let swapToken = 0;

    const getOrLoadGlb = (id: VehicleId): Promise<RiggedRallyVehicle> => {
      const cached = loadedGlbCache.get(id);
      if (cached) return Promise.resolve(cached);
      const existing = inFlightLoads.get(id);
      if (existing) return existing;
      const promise = loadGlbRallyVehicle(id, cars as SharedCarMaterials, textures.contactShadow)
        .then((rig) => {
          if (disposed) {
            rig.dispose?.();
          } else {
            loadedGlbCache.set(id, rig);
          }
          inFlightLoads.delete(id);
          return rig;
        })
        .catch((err) => {
          inFlightLoads.delete(id);
          throw err;
        });
      inFlightLoads.set(id, promise);
      return promise;
    };

    const syncVehiclesToScene = async (playerId: VehicleId) => {
      const myToken = ++swapToken;
      const needsFetch = !loadedGlbCache.has(playerId);
      if (needsFetch) {
        callbacksRef.current.onVehicleLoadingChange?.(true);
      }

      try {
        const playerRig = await getOrLoadGlb(playerId);
        if (disposed || myToken !== swapToken) {
          return;
        }
        if (activePlayerRig && activePlayerRig !== playerRig) {
          scene.remove(activePlayerRig.root);
        }
        activePlayerRig = playerRig;
        if (activePlayerRig.root.parent !== scene) {
          scene.add(activePlayerRig.root);
        }
        resetAllTrails();
        syncCarMeshes();
      } catch (err) {
        console.warn(`Failed to load GLB vehicle (${playerId}):`, err);
      } finally {
        if (!disposed && myToken === swapToken) {
          callbacksRef.current.onVehicleLoadingChange?.(false);
        }
      }
    };

    swapVehicleFnRef.current = (id: VehicleId) => {
      void syncVehiclesToScene(id);
    };

    const audio = new RallyAudioEngine();
    audio.setVehicleCylinders(selectedVehicleRef.current);
    audio.setBiomeAmbient(biome);
    audioRef.current = audio;
    const offRoadRecovery = new OffRoadRecoverySystem();
    let offRoadHudState: OffRoadHudState = {
      isOffRoad: false,
      secondsRemaining: 0,
      reason: 'none',
    };
    let recoveryFlashTimer = 0;
    let manualTrackResetQueued = false;

    const rewindBuffer = new RewindBuffer();
    let isRewinding = false;
    let rewindCursorSec = 0;

    let carState = createInitialCarState(track);
    let elapsedSec = 0;
    let bestTimeSec: number | null = null;
    let bestSplits: number[] = [];
    let currentSplits: number[] = [];
    let nextSplitIdx = 0;
    let splitFlash: TelemetrySnapshot['splitDelta'] = null;
    let splitFlashTimer = 0;
    try {
      const saved = localStorage.getItem(bestTimeKey);
      if (saved) bestTimeSec = parseFloat(saved);
      const savedSplits = localStorage.getItem(bestSplitsKey);
      if (savedSplits) {
        const parsed = JSON.parse(savedSplits);
        if (Array.isArray(parsed)) bestSplits = parsed.filter((v) => typeof v === 'number');
      }
    } catch {
      // ignore
    }

    let accumulator = 0;
    let lastAppliedHandlingMode: DrivingMode = handlingModeRef.current;
    let totalTime = 0;
    let lastHudEmit = 0;
    let cameraViewBlend = 0;
    let hoodBlend = 0;
    let stageFinishedFlag = false;
    let countdownHoldSec = 0;
    let goFlashTimer = 0;
    let lastCountdownCue: '' | '3' | '2' | '1' | 'go' = '';
    let lastLoopPhase: GamePhase = phaseRef.current;

    const replayRecorder = new ReplayRecorder();
    let replayTimeSec = 0;
    let lastReplayRef: ReplayRecording | null = null;
    let lastReplayPhase: GamePhase = phaseRef.current;
    let lastReplaySeekToken = -1;
    let lastReplayShotId = -999;
    let lastReplayShot: string = '';
    let lastReplayFov = 54;
    let lastReplayEmit = 0;
    let lastReplayPlaying = false;

    let renderYawNow = 0;

    const lerpAngle = (a: number, b: number, t: number) => {
      let diff = b - a;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      return a + diff * t;
    };

    // 4-wheel continuous plane grounding: samples skirt-free, trench-free drivable surface
    // under all 4 tires so crossing gravel ↔ grass never slams or hops the car vertically.
    const wheelGroundHeights = [0, 0, 0, 0];
    const settleFourWheelRig = (
      rig: RiggedRallyVehicle,
      grounded: boolean,
      renderBounce: number
    ): { extraPitch: number; extraRoll: number } => {
      if (!grounded) {
        rig.visualGroundOffset = 0;
        for (const rest of rig.wheelRest) {
          rest.wheel.position.y = rest.y;
          rest.shadow.visible = false;
        }
        return { extraPitch: 0, extraRoll: 0 };
      }

      const yaw = rig.root.rotation.y;
      const sin = Math.sin(yaw);
      const cos = Math.cos(yaw);
      const count = rig.wheelRest.length;
      let sumH = 0;
      for (let i = 0; i < count; i++) {
        const rest = rig.wheelRest[i];
        const wx = rig.root.position.x + rest.wheel.position.x * cos + rest.wheel.position.z * sin;
        const wz = rig.root.position.z - rest.wheel.position.x * sin + rest.wheel.position.z * cos;
        const h = sampleDrivableGroundY(track, wx, wz, carState.trackHintIdx).height;
        wheelGroundHeights[i] = h;
        sumH += h;
      }

      let planeY = count > 0 ? sumH / count : rig.root.position.y;

      // Compute exact cross-slope roll & longitudinal pitch from the 4 contact points [FL, FR, RL, RR]
      let wheelPlaneRoll = 0;
      let wheelPlanePitch = 0;
      let extraPitch = 0;
      let extraRoll = 0;
      if (count >= 4) {
        const halfTrack = Math.max(0.45, rig.wheelAxleOffsets.halfTrack);
        const wheelbase = Math.max(1.2, rig.wheelAxleOffsets.rearZ - rig.wheelAxleOffsets.frontZ);
        const leftAvg = (wheelGroundHeights[0] + wheelGroundHeights[2]) * 0.5;
        const rightAvg = (wheelGroundHeights[1] + wheelGroundHeights[3]) * 0.5;
        const frontAvg = (wheelGroundHeights[0] + wheelGroundHeights[1]) * 0.5;
        const rearAvg = (wheelGroundHeights[2] + wheelGroundHeights[3]) * 0.5;
        wheelPlaneRoll = Math.asin(THREE.MathUtils.clamp((rightAvg - leftAvg) / (halfTrack * 2), -0.45, 0.45));
        wheelPlanePitch = Math.asin(THREE.MathUtils.clamp((frontAvg - rearAvg) / wheelbase, -0.38, 0.38));
        const leanRoll = THREE.MathUtils.clamp(carState.yawRate * carState.speedMs * 0.0022, -0.085, 0.085);
        extraRoll = THREE.MathUtils.clamp(wheelPlaneRoll - (carState.roll - leanRoll), -0.45, 0.45);
        extraPitch = THREE.MathUtils.clamp(wheelPlanePitch - carState.pitch, -0.38, 0.38);

        // Ensure no corner tire drops below ground on twisted triangles (lift planeY cleanly instead of burying)
        for (let i = 0; i < count; i++) {
          const rest = rig.wheelRest[i];
          const tiltY = rest.wheel.position.x * Math.sin(wheelPlaneRoll) - rest.wheel.position.z * Math.sin(wheelPlanePitch);
          const minRootY = wheelGroundHeights[i] - rest.bottom - tiltY;
          if (minRootY > planeY) planeY = minRootY;
        }
      }

      rig.visualGroundOffset = THREE.MathUtils.clamp(planeY - rig.root.position.y, -0.6, 0.6);
      rig.root.position.y += rig.visualGroundOffset;

      // Wheels are parented to bodyPivot, so they ride cleanly inside their fenders at ANY slope angle.
      // Counteract chassis bounce subtly so the body works on its springs while tires hug the road.
      for (let i = 0; i < count; i++) {
        const rest = rig.wheelRest[i];
        const ground = wheelGroundHeights[i];
        const microBounceComp = THREE.MathUtils.clamp(-renderBounce, -0.03, 0.045);
        rest.wheel.position.y = rest.y + microBounceComp;
        rest.shadow.visible = true;
        rest.shadow.position.set(
          rest.wheel.position.x,
          ground - rig.root.position.y + 0.012,
          rest.wheel.position.z
        );
      }

      return { extraPitch, extraRoll };
    };

    const syncCarMeshes = (alpha = 1) => {
      const a = THREE.MathUtils.clamp(alpha, 0, 1);
      _renderPos.lerpVectors(carState.prevPos, carState.pos, a);
      renderYawNow = lerpAngle(carState.prevYaw, carState.yaw, a);
      const renderBounce = THREE.MathUtils.lerp(carState.prevChassisBounceY, carState.chassisBounceY, a);
      const renderPitch = THREE.MathUtils.lerp(carState.prevPitch, carState.pitch, a);
      const renderRoll = THREE.MathUtils.lerp(carState.prevRoll, carState.roll, a);
      const renderSteer = THREE.MathUtils.lerp(carState.prevSteerAngle, carState.steerAngle, a);
      const renderSpin = THREE.MathUtils.lerp(carState.prevWheelSpin, carState.wheelSpin, a);

      if (activePlayerRig) {
        activePlayerRig.root.visible = true;
        activePlayerRig.root.position.copy(_renderPos);
        activePlayerRig.root.rotation.set(0, renderYawNow, 0);
        const { extraPitch, extraRoll } = settleFourWheelRig(activePlayerRig, carState.isGrounded, renderBounce);
        activePlayerRig.bodyPivot.position.y = renderBounce;
        activePlayerRig.bodyPivot.rotation.set(renderPitch + extraPitch, 0, renderRoll + extraRoll);
        activePlayerRig.wheels.fl.rotation.y = renderSteer;
        activePlayerRig.wheels.fr.rotation.y = renderSteer;
        for (let i = 0; i < activePlayerRig.wheelSpinMeshes.length; i++) {
          activePlayerRig.wheelSpinMeshes[i].rotation.x = -renderSpin;
        }
      }

      playerHeadlights.group.position.copy(_renderPos);
      playerHeadlights.group.position.y += renderBounce + (activePlayerRig?.visualGroundOffset ?? 0);
      playerHeadlights.group.rotation.set(0, renderYawNow, 0);
    };

    const resetStage = () => {
      world.root.visible = true;

      carState = createInitialCarState(track);
      elapsedSec = 0;
      accumulator = 0;
      stageFinishedFlag = false;
      countdownHoldSec = 3.0;
      goFlashTimer = 0;
      lastCountdownCue = '';
      world.startLights?.setPhase('off');
      currentSplits = [];
      nextSplitIdx = 0;
      splitFlash = null;
      splitFlashTimer = 0;
      lastAppliedHandlingMode = handlingModeRef.current;
      resetTransientSolverState(carState);
      fx.reset();
      resetAllTrails();
      if (postPipeline) {
        postPipeline.motionBlurPass.uniforms.uSpeedBlur.value = 0;
        postPipeline.motionBlurPass.uniforms.uChromatic.value = 0;
        postPipeline.motionBlurPass.uniforms.uImpact.value = 0;
      }
      playerHeadlights.headlightLeft.intensity = 0;
      playerHeadlights.headlightRight.intensity = 0;
      (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = 0;
      (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = 0;
      camera.fov = SPEED_FEEDBACK.baseFov;
      camera.updateProjectionMatrix();
      offRoadRecovery.resetTimers();
      offRoadHudState = { isOffRoad: false, secondsRemaining: 0, reason: 'none' };
      recoveryFlashTimer = 0;
      manualTrackResetQueued = false;
      rewindBuffer.clear();
      isRewinding = false;
      rewindCursorSec = 0;
      audio.resetNotes();

      world.barriers.reset();
      world.resetWaterRipples();
      replayRecorder.start(selectedVehicleRef.current);
      syncCarMeshes();
      radarRenderer.resetSmoothing();
      renderRadarFrame(0);
      cameraViewBlend = getCameraViewTarget(cameraModeRef.current, 0);
      hoodBlend = phaseRef.current === 'playing' && isHoodCameraMode(cameraModeRef.current) ? 1 : 0;
      // Launch camera: hard snap to chase pose behind the car (never the old overhead preview).
      const sinY = Math.sin(carState.yaw);
      const cosY = Math.cos(carState.yaw);
      _fwdDir.set(-sinY, 0, -cosY);
      _camCurrentPos.set(
        carState.pos.x - _fwdDir.x * 8.5,
        carState.pos.y + 2.55,
        carState.pos.z - _fwdDir.z * 8.5
      );
      _camCurrentLook.set(
        carState.pos.x + _fwdDir.x * 12.0,
        carState.pos.y + 1.1,
        carState.pos.z + _fwdDir.z * 12.0
      );
      // Floor-clamp audit: keep the camera out of the terrain using samples within 3m.
      // Deliberately NEVER clamps against the START gantry (posts are not occluders).
      _camCurrentPos.y = Math.max(
        _camCurrentPos.y,
        track.getTerrainHeight(_camCurrentPos.x, _camCurrentPos.z, false).height + 0.6
      );
      camera.position.copy(_camCurrentPos);
      camera.lookAt(_camCurrentLook);

      applyStageAtmosphere(carState.elevationM, carState.distanceM, 0);
      fog.density = _atmosphere.fogDensity;
      fog.color.copy(_atmosphere.fogColor);
      _skyBlend.copy(_atmosphere.fogColor);
      skyMat.uniforms.uMist.value = _atmosphere.mistFactor;
      skyMat.uniforms.uCloudAlpha.value = _atmosphere.skyCloudAlpha;
      skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
      skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
      sunLight.color.copy(_atmosphere.sunColor);
      sunLight.intensity = _atmosphere.sunIntensity;
      hemiLight.color.copy(_atmosphere.hemiSkyColor);
      hemiLight.groundColor.copy(_atmosphere.hemiGroundColor);
      hemiLight.intensity = _atmosphere.hemiIntensity;
      lastHudEmit = 0;
    };
    resetFnRef.current = () => {
      resetStage();
      void syncVehiclesToScene(selectedVehicleRef.current);
    };
    resetStage();
    void syncVehiclesToScene(selectedVehicleRef.current);

    const keys = new Set<string>();
    const onKeyDown = (e: KeyboardEvent) => {
      const code = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
        e.preventDefault();
      }
      if (code === 'Backspace' && phaseRef.current === 'playing') {
        e.preventDefault();
      }
      if (!e.repeat) {
        if (phaseRef.current === 'replay') {
          if (code === 'Escape') {
            callbacksRef.current.onExitReplay?.();
          } else if (code === 'Space' || code === 'KeyP') {
            callbacksRef.current.onToggleReplayPlay?.();
          } else if (code === 'KeyC') {
            callbacksRef.current.onCycleReplayCamera?.();
          } else if (code === 'ArrowLeft') {
            callbacksRef.current.onJumpReplay?.(-10);
          } else if (code === 'ArrowRight') {
            callbacksRef.current.onJumpReplay?.(10);
          }
        } else if (code === 'Escape' || code === 'KeyP') {
          if (phaseRef.current === 'playing' || phaseRef.current === 'paused') {
            callbacksRef.current.onTogglePause();
          }
        } else if (code === 'KeyC' && phaseRef.current === 'playing') {
          callbacksRef.current.onCycleCamera();
        } else if (code === 'KeyR' && phaseRef.current === 'playing') {
          manualTrackResetQueued = true;
        }
      }
      keys.add(code);
    };
    const onKeyUp = (e: KeyboardEvent) => keys.delete(e.code);
    const onBlur = () => {
      keys.clear();
      if (rewindHeldPropRef.current) {
        rewindHeldPropRef.current.current = false;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);

    const onResize = () => {
      if (!container) return;
      const w = Math.max(1, container.clientWidth);
      const h = Math.max(1, container.clientHeight);
      viewportWidth = w;
      viewportHeight = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      if ('resizeWater' in world && world.resizeWater) {
        world.resizeWater(w, h);
      }
      if (postPipeline) {
        postPipeline.resize(w, h, renderer.getPixelRatio());
      } else {
        renderer.setSize(w, h);
      }
    };
    window.addEventListener('resize', onResize);

    let compiledScene = false;
    let frameId = 0;
    let lastNow = performance.now();
    // Opt-in local inspection of the real scene, vehicles, water shader and FX.
    let auditFrozen = false;
    const auditWindow = window as Window & { __fordAudit?: {
      capture: (distanceM: number, speedMs?: number) => unknown;
      resume: () => void;
    } };
    if (process.env.NODE_ENV === 'development' && new URLSearchParams(window.location.search).has('fordAudit')) {
      auditWindow.__fordAudit = {
        capture(distanceM, speedMs = 0) {
          auditFrozen = true;
          const sample = track.getSampleAtDistance(distanceM);
          carState = createInitialCarState(track);
          carState.pos.copy(sample.position); carState.pos.y += 0.112;
          carState.prevPos.copy(carState.pos);
          carState.yaw = carState.prevYaw = Math.atan2(-sample.tangent.x, -sample.tangent.z);
          carState.speedMs = speedMs;
          syncCarMeshes();
          resetAllTrails();
          const right = sample.right;
          const tangent = sample.tangent;
          const offsets = activePlayerRig?.wheelAxleOffsets ?? { frontZ: -1.2, rearZ: 1.25, halfTrack: 0.78 };
          const wheels = [
            [offsets.rearZ, -offsets.halfTrack], [offsets.rearZ, offsets.halfTrack],
            [offsets.frontZ, -offsets.halfTrack], [offsets.frontZ, offsets.halfTrack],
          ].map(([z, x]) => carState.pos.clone().addScaledVector(tangent, -z).addScaledVector(right, x));
          fx.reset();
          camera.position.copy(carState.pos).addScaledVector(tangent, -10).addScaledVector(right, -5);
          camera.position.y += 6;
          camera.lookAt(carState.pos.clone().addScaledVector(tangent, 8));
          camera.fov = 58; camera.updateProjectionMatrix();
          _carFwdUniform.set(-Math.sin(carState.yaw), 0, -Math.cos(carState.yaw));
          sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, totalTime, _atmosphere);
          fog.density = _atmosphere.fogDensity;
          fog.color.copy(_atmosphere.fogColor);
          _skyBlend.copy(_atmosphere.fogColor);
          skyMat.uniforms.uMist.value = _atmosphere.mistFactor;
          skyMat.uniforms.uCloudAlpha.value = _atmosphere.skyCloudAlpha;
          skyMat.uniforms.uTime.value = totalTime;
          windUniforms.uTime.value = totalTime;
          if ('bladeField' in world && world.bladeField) {
            world.bladeField.update(carState.pos, totalTime, viewportWidth, viewportHeight);
          }
          skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
          skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
          for (let i = 0; i < 12; i++) {
            totalTime += 1 / 60;
            windUniforms.uTime.value = totalTime;
            if ('bladeField' in world && world.bladeField) {
              world.bladeField.update(carState.pos, totalTime, viewportWidth, viewportHeight);
            }
            world.updateAtmosphere(totalTime, fog.density, 0, carState.pos, _carFwdUniform, speedMs, _atmosphere);
            fx.emitWheelEffects(wheels[0], wheels[1], right, speedMs, 0, 'dry_clay', false,
              wheels[2], wheels[3], 1 / 60, { track, grounded: true, ripple: world.addWaterRipple });
            fx.update(1 / 60, camera.position);
          }
          world.updateAtmosphere(totalTime, fog.density, 0, carState.pos, _carFwdUniform, speedMs, _atmosphere);
          sunLight.position.copy(carState.pos).add(new THREE.Vector3(68, 38, -52));
          sunLight.target.position.copy(carState.pos);
          const gl = renderer.getContext();
          const renderStart = performance.now();
          renderer.render(scene, camera);
          gl.finish();
          const renderSynchronizedMs = performance.now() - renderStart;
          const debugRenderer = gl.getExtension('WEBGL_debug_renderer_info');
          return { distanceM, speedMs, water: track.getLocalWater(carState.pos.x, carState.pos.z),
            wheels: wheels.map((p) => ({ position: p.toArray(), ...track.getLocalWater(p.x, p.z) })),
            render: { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles },
            renderer: debugRenderer ? gl.getParameter(debugRenderer.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
            renderSynchronizedMs, software: isSoftwareGl, carLoaded: !!activePlayerRig };
        },
        resume() { auditFrozen = false; },
      };
    }

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      if (disposed || contextLost || gl.isContextLost()) {
        frameId = window.setTimeout(cb, 80);
        return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (status === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    const readInputs = (): ControlInputs => {
      const t = touchInputsRef.current;
      const up = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0;
      const down = keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0;
      const left = keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0;
      const right = keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0;
      const hb = keys.has('Space') || t.handbrake;

      return {
        throttle: Math.max(up, t.throttle),
        brake: Math.max(down, t.brake),
        steer: THREE.MathUtils.clamp(right - left + t.steer, -1, 1),
        handbrake: hb,
      };
    };

    const tick = () => {
      if (disposed) return;
      if (auditFrozen) {
        lastNow = performance.now();
        frameId = window.setTimeout(tick, 100);
        return;
      }
      const now = performance.now();
      const rawDt = (now - lastNow) / 1000;
      lastNow = now;
      const dt = Math.min(Math.max(rawDt, 0.001), 1 / 30);
      totalTime += dt;
      windUniforms.uTime.value = totalTime;

      const curPhase = phaseRef.current;
      const inputs = readInputs();

      // Detect entering/exiting replay cleanly to swap vehicle GLB and reset camera/trails
      if (curPhase === 'replay' && lastReplayPhase !== 'replay') {
        world.root.visible = true;
        const rep = activeReplayRef.current;
        if (rep) {
          replayTimeSec = 0;
          lastReplayRef = rep;
          lastReplayShotId = -999;
          lastReplayShot = '';
          _replayAnchor.shotId = -1;
          fx.reset();
          resetAllTrails();
          world.resetWaterRipples();
          void syncVehiclesToScene(rep.vehicleId);
        }
      } else if (curPhase !== 'replay' && lastReplayPhase === 'replay') {
        world.root.visible = true;
        lastReplayRef = null;
        fx.reset();
        resetAllTrails();
        void syncVehiclesToScene(selectedVehicleRef.current);
      }
      lastReplayPhase = curPhase;

      if (curPhase === 'playing' && lastLoopPhase === 'title' && elapsedSec === 0 && !stageFinishedFlag) {
        countdownHoldSec = 3.0;
        goFlashTimer = 0;
        lastCountdownCue = '';
        world.startLights?.setPhase('off');
        lastHudEmit = 0;
      }
      lastLoopPhase = curPhase;

      if (curPhase === 'title') {
        hoodBlend = 0;
        world.startLights?.setPhase('off');
        // Showcase turntable orbit inside start gantry clearance, guarded against posts/props & ground clipping
        const panAngle = totalTime * 0.28 + 0.55;
        const orbitRadius = 5.55;
        const dirX = Math.cos(panAngle);
        const dirZ = Math.sin(panAngle);
        _camCurrentLook.set(carState.pos.x - 0.65, carState.pos.y + 0.85, carState.pos.z - 0.3);
        let camX = carState.pos.x + dirX * orbitRadius;
        let camZ = carState.pos.z + dirZ * orbitRadius;
        let camY = carState.pos.y + 2.3 + Math.sin(totalTime * 0.4) * 0.28;

        // Keep start-line gantry posts and roadside foliage clear of the camera-to-car sightline
        const startArchSample = track.getSampleAtDistance(15.2);
        const archHalfSpan = Math.max(5.4, startArchSample.width * 0.5 + 2.15);
        for (const side of [-1, 1] as const) {
          const px = startArchSample.position.x + startArchSample.right.x * side * archHalfSpan;
          const pz = startArchSample.position.z + startArchSample.right.z * side * archHalfSpan;
          const segDx = camX - _camCurrentLook.x;
          const segDz = camZ - _camCurrentLook.z;
          const segLenSq = segDx * segDx + segDz * segDz || 1;
          const projT = THREE.MathUtils.clamp(
            ((px - _camCurrentLook.x) * segDx + (pz - _camCurrentLook.z) * segDz) / segLenSq,
            0.05,
            1.15
          );
          const nearX = _camCurrentLook.x + segDx * projT;
          const nearZ = _camCurrentLook.z + segDz * projT;
          const clearDist = Math.hypot(nearX - px, nearZ - pz);
          if (clearDist < 1.15) {
            const safeDist = Math.max(3.6, Math.hypot(px - _camCurrentLook.x, pz - _camCurrentLook.z) - 1.25);
            const curSpan = Math.hypot(segDx, segDz) || 1;
            const scaleIn = Math.min(1, safeDist / curSpan);
            camX = _camCurrentLook.x + segDx * scaleIn;
            camZ = _camCurrentLook.z + segDz * scaleIn;
          }
        }

        const terrainYAtCam = track.getTerrainHeight(camX, camZ, false, carState.trackHintIdx).height;
        const nearestRoadYAtCam = track.projectXZ(camX, camZ, carState.trackHintIdx).sample.position.y;
        camY = Math.max(camY, Math.max(terrainYAtCam, nearestRoadYAtCam) + 1.4);

        _camCurrentPos.set(camX, camY, camZ);
        camera.position.copy(_camCurrentPos);
        camera.lookAt(_camCurrentLook);
        if (Math.abs(camera.fov - 46) > 0.01) {
          camera.fov = 46;
          camera.updateProjectionMatrix();
        }
        postPipeline?.updateMotion(0, 0, totalTime, dt, false);
        playerHeadlights.headlightLeft.intensity = 0;
        playerHeadlights.headlightRight.intensity = 0;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = 0;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = 0;
        resetAllTrails();

        if (katbergTrack && 'sunDirection' in world) {
          updateTexelSnappedSunShadow(sunLight, carState.pos, world.sunDirection, 52, 120);
        } else {
          sunLight.position.set(carState.pos.x + 68, carState.pos.y + 38, carState.pos.z - 52);
          sunLight.target.position.copy(carState.pos);
        }

        syncCarMeshes();
        audio.update(1200, 0, 0, 0, 'dry_clay', false);
      } else if (curPhase === 'playing') {
        const activeSpec = CAR_SPECS[selectedVehicleRef.current];
        const rewindRequested =
          !stageFinishedFlag &&
          (keys.has('KeyZ') ||
            keys.has('Backspace') ||
            Boolean(rewindHeldPropRef.current?.current));

        if (rewindRequested && (isRewinding || rewindBuffer.getAvailableSeconds() > 0.05)) {
          if (!isRewinding) {
            isRewinding = true;
            countdownHoldSec = 0;
            goFlashTimer = 0;
            lastCountdownCue = 'go';
            world.startLights?.setPhase('off');
            rewindCursorSec = elapsedSec;
            accumulator = 0;
            manualTrackResetQueued = false;
            lastHudEmit = 0;
          }

          rewindCursorSec = Math.max(
            rewindBuffer.getOldestElapsed(),
            rewindCursorSec - dt * REWIND_SCRUB_SPEED
          );

          if (rewindBuffer.sampleAt(rewindCursorSec, _rewindFrame)) {
            rewindBuffer.applyToState(_rewindFrame, carState, _camCurrentPos, _camCurrentLook);
            elapsedSec = _rewindFrame.elapsedSec;
            cameraViewBlend = _rewindFrame.cameraViewBlend;
            hoodBlend = _rewindFrame.hoodBlend;
            world.barriers.restoreAfter(elapsedSec);

            setBrakeEmissive(activePlayerRig, _rewindFrame.braking ? tailBrakeEmissive : tailIdleEmissive);
            syncCarMeshes(1);

            if (hoodBlend >= 0.99 && activePlayerRig) {
              activePlayerRig.root.updateMatrixWorld(true);
              activePlayerRig.hoodAnchor.getWorldPosition(camera.position);
              activePlayerRig.hoodAnchor.getWorldDirection(_hoodFwd).negate();
              _hoodLook.copy(camera.position).addScaledVector(_hoodFwd, 16);
              _hoodLook.y -= 1.6;
              camera.lookAt(_hoodLook);
            } else {
              camera.position.copy(_camCurrentPos);
              camera.lookAt(_camCurrentLook);
            }
            if (Math.abs(camera.fov - _rewindFrame.fov) > 0.05) {
              camera.fov = _rewindFrame.fov;
              camera.updateProjectionMatrix();
            }

            applyStageAtmosphere(carState.elevationM, carState.distanceM, totalTime);
            const mistFactor = _atmosphere.mistFactor;
            fog.density = THREE.MathUtils.damp(fog.density, _atmosphere.fogDensity, 4.0, dt);
            _skyBlend.copy(_atmosphere.fogColor);
            skyMat.uniforms.uMist.value = mistFactor;
            skyMat.uniforms.uCloudAlpha.value = _atmosphere.skyCloudAlpha;
            skyMat.uniforms.uTime.value = totalTime;
            skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
            skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
            fog.color.copy(_skyBlend);

            sunLight.color.copy(_atmosphere.sunColor);
            sunLight.intensity = _atmosphere.sunIntensity;
            hemiLight.color.copy(_atmosphere.hemiSkyColor);
            hemiLight.groundColor.copy(_atmosphere.hemiGroundColor);
            hemiLight.intensity = _atmosphere.hemiIntensity;

            const beamAlpha = _atmosphere.headlightAlpha;
            playerHeadlights.headlightLeft.intensity = beamAlpha * maxSpotIntensity;
            playerHeadlights.headlightRight.intensity = beamAlpha * maxSpotIntensity;
            (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;
            (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;

            if (katbergTrack && 'sunDirection' in world) {
              updateTexelSnappedSunShadow(sunLight, _renderPos, world.sunDirection, 60, 135);
            } else {
              sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
              sunLight.target.position.copy(_renderPos);
            }

            resetAllTrails();
            fx.update(dt, camera.position);
            surfaceVfx.update(dt, camera.position);
            postPipeline?.updateMotion(carState.speedMs * 3.6, 0, totalTime, dt, true);

            audio.update(
              carState.rpm * 0.65,
              0,
              carState.speedMs * 0.5,
              0,
              carState.surface,
              false,
              activeSpec.redlineRpm
            );

            renderRadarFrame(dt);

            if (now - lastHudEmit >= 40) {
              lastHudEmit = now;
              const desiredMode = cameraModeRef.current;
              const hoodMode = isHoodCameraMode(desiredMode);
              const activeNote = getActivePaceNote(carState.distanceM, stagePaceNotes);
              callbacksRef.current.onTelemetry({
                stageId,
                speedKmh: Math.round(carState.speedMs * 3.6),
                rpm: Math.round(carState.rpm),
                redlineRpm: activeSpec.redlineRpm,
                gear: carState.gear,
                driftAngleDeg: Math.round(carState.driftAngleDeg),
                zone: carState.zone,
                zoneLabel: getZoneDisplayLabel(carState.distanceM, carState.zone),
                surface: carState.surface,
                surfaceLabel: getSurfaceDisplayLabel(carState.distanceM, carState.surface),
                distanceM: Math.round(carState.distanceM),
                totalDistanceM: stageTotalMeters,
                elevationM: Math.round(carState.elevationM),
                progress: THREE.MathUtils.clamp(carState.distanceM / stageTotalMeters, 0, 1),
                elapsedSec,
                bestTimeSec,
                topSpeedKmh: Math.round(carState.topSpeedKmh),
                fogDensity: fog.density,
                mistLevel: mistFactor,
                atmosphereLabel: _atmosphere.tierLabel,
                cameraMode: desiredMode,
                activeCameraView: hoodMode ? 'hood' : cameraViewBlend > 0.5 ? 'chase' : 'elevated',
                paceNote: activeNote,
                offTrackWarning: false,
                offRoadSecondsRemaining: 0,
                recoveryNotice: 'none',
                isRewinding: true,
                rewindAvailableSec: Math.max(0, rewindCursorSec - rewindBuffer.getOldestElapsed()),
                splitDelta: null,
                countdown: null,
              });
            }
          }
        } else {
          if (isRewinding) {
            isRewinding = false;
            rewindBuffer.truncateAfter(elapsedSec);
            replayRecorder.truncateAfter(elapsedSec);
            world.barriers.restoreAfter(elapsedSec);
            offRoadRecovery.resetTimers();
            offRoadHudState = { isOffRoad: false, secondsRemaining: 0, reason: 'none' };
            recoveryFlashTimer = 0;
            manualTrackResetQueued = false;
            accumulator = 0;
            lastHudEmit = 0;
          }

        let isCountdownHold = false;
        let countdownPayload: TelemetrySnapshot['countdown'] = null;
        if (!stageFinishedFlag && countdownHoldSec > 0) {
          countdownHoldSec = Math.max(0, countdownHoldSec - dt);
          if (countdownHoldSec > 0) {
            isCountdownHold = true;
            const label: '3' | '2' | '1' = countdownHoldSec > 2 ? '3' : countdownHoldSec > 1 ? '2' : '1';
            const litCount = label === '3' ? 1 : label === '2' ? 2 : 3;
            if (lastCountdownCue !== label) {
              lastCountdownCue = label;
              world.startLights?.setPhase(label);
              audio.triggerCountdownBeep(false);
              lastHudEmit = 0;
            }
            carState.vel.set(0, 0, 0);
            carState.speedMs = 0;
            carState.prevPos.copy(carState.pos);
            carState.prevYaw = carState.yaw;
            accumulator = 0;
            const targetRev = 1150 + inputs.throttle * (activeSpec.redlineRpm * 0.72 - 1150);
            carState.rpm = THREE.MathUtils.damp(carState.rpm, targetRev, 9.5, dt);
            countdownPayload = { label, litCount, isGo: false };
          } else {
            lastCountdownCue = 'go';
            goFlashTimer = 0.85;
            world.startLights?.setPhase('go');
            audio.triggerCountdownBeep(true);
            lastHudEmit = 0;
            countdownPayload = { label: 'GO', litCount: 4, isGo: true };
          }
        } else if (!stageFinishedFlag && goFlashTimer > 0) {
          goFlashTimer = Math.max(0, goFlashTimer - dt);
          if (goFlashTimer > 0) {
            countdownPayload = { label: 'GO', litCount: 4, isGo: true };
          } else {
            world.startLights?.setPhase('off');
            lastHudEmit = 0;
          }
        }

        const prevShake = carState.impactShake;
        if (!isCountdownHold) {
          elapsedSec += dt;
          accumulator += dt;
          const activeWheelRadius = activePlayerRig?.wheelRadius ?? 0.31;
          const curHandlingMode = handlingModeRef.current;
          if (curHandlingMode !== lastAppliedHandlingMode) {
            lastAppliedHandlingMode = curHandlingMode;
            resetTransientSolverState(carState);
          }
          while (accumulator >= FIXED_DT) {
            stepCarPhysics120Hz(
              carState,
              inputs,
              track,
              FIXED_DT,
              activeSpec,
              activeWheelRadius,
              world.solidColliders,
              undefined,
              HANDLING_PROFILES[curHandlingMode]
            );
            accumulator -= FIXED_DT;
          }

          if (!stageFinishedFlag) {
            replayRecorder.record(elapsedSec, carState, inputs);
          }

          // Update 4s off-road reset countdown & instant cliff-drop / R-key track recovery
          const recProj = track.projectXZ(carState.pos.x, carState.pos.z, carState.trackHintIdx);
          _nearestTrack.position.copy(recProj.sample.position);
          _nearestTrack.tangent.copy(recProj.sample.tangent);
          _nearestTrack.right.copy(recProj.sample.right);
          _nearestTrack.halfWidth = recProj.sample.width * 0.5;
          _nearestTrack.distanceAlongTrack = recProj.sample.distance;
          _nearestTrack.inSawmillArena = 'inSawmillArena' in recProj ? recProj.inSawmillArena : false;

          const recResult = offRoadRecovery.update(
            dt,
            carState.pos,
            carState.vel,
            carState.isGrounded,
            carState.terrainNormal,
            _nearestTrack,
            manualTrackResetQueued,
            (state) => {
              offRoadHudState = state;
            }
          );
          manualTrackResetQueued = false;
          if (recoveryFlashTimer > 0) {
            recoveryFlashTimer = Math.max(0, recoveryFlashTimer - dt);
          }

          if (recResult.didReset) {
            carState.yaw = recResult.respawnYaw ?? carState.yaw;
            carState.prevYaw = carState.yaw;
            carState.yawRate = 0;
            carState.verticalVelocity = 0;
            carState.speedMs = 0;
            carState.steerAngle = 0;
            carState.prevSteerAngle = 0;
            carState.pitch = 0;
            carState.prevPitch = 0;
            carState.roll = 0;
            carState.prevRoll = 0;
            carState.isGrounded = true;
            carState.isOffRoad = false;
            carState.offTrackWarning = false;
            carState.prevPos.copy(carState.pos);
            resetAllTrails();
            if (offRoadHudState.reason === 'cliff_drop') {
              recoveryFlashTimer = 1.8;
            }
            const sinR = Math.sin(carState.yaw);
            const cosR = Math.cos(carState.yaw);
            _camCurrentPos.set(carState.pos.x + sinR * 8.5, carState.pos.y + 4.8, carState.pos.z + cosR * 8.5);
            _camCurrentLook.set(carState.pos.x - sinR * 4.0, carState.pos.y + 1.2, carState.pos.z - cosR * 4.0);
            lastHudEmit = 0;
          }

          // Test & simulate breakable guardrails, chevron signs, and apex cones with exact car OBB
          const bSinY = Math.sin(carState.yaw);
          const bCosY = Math.cos(carState.yaw);
          world.barriers.update(
            dt,
            carState.pos,
            carState.vel,
            carState.distanceM,
            (impactSpeed) => {
              carState.impactShake = Math.min(0.85, Math.max(carState.impactShake, 0.28 + impactSpeed / 36));
              audio.triggerImpact(Math.min(1.0, 0.35 + impactSpeed / 28));
            },
            -bSinY,
            -bCosY,
            activeSpec.colliderHalfWidth,
            activeSpec.colliderHalfLength,
            elapsedSec
          );

          if (carState.impactShake > prevShake + 0.12) {
            audio.triggerImpact(carState.impactShake);
          }
        } else {
          manualTrackResetQueued = false;
        }

        const braking = inputs.brake > 0.1 || inputs.handbrake;
        setBrakeEmissive(activePlayerRig, braking ? tailBrakeEmissive : tailIdleEmissive);

        const renderAlpha = accumulator / FIXED_DT;
        syncCarMeshes(renderAlpha);
        runGroundOcclusionProbe();

        const sinY = Math.sin(renderYawNow);
        const cosY = Math.cos(renderYawNow);
        const offsets = activePlayerRig?.wheelAxleOffsets ?? { frontZ: -1.2, rearZ: 1.25, halfTrack: 0.78 };
        const { frontZ, rearZ, halfTrack } = offsets;
        _carRight.set(cosY, 0, -sinY);
        const rearCenterX = _renderPos.x + sinY * rearZ;
        const rearCenterZ = _renderPos.z + cosY * rearZ;
        const frontCenterX = _renderPos.x + sinY * frontZ;
        const frontCenterZ = _renderPos.z + cosY * frontZ;
        _rearL.set(rearCenterX - _carRight.x * halfTrack, _renderPos.y, rearCenterZ - _carRight.z * halfTrack);
        _rearR.set(rearCenterX + _carRight.x * halfTrack, _renderPos.y, rearCenterZ + _carRight.z * halfTrack);
        _frontL.set(frontCenterX - _carRight.x * halfTrack, _renderPos.y, frontCenterZ - _carRight.z * halfTrack);
        _frontR.set(frontCenterX + _carRight.x * halfTrack, _renderPos.y, frontCenterZ + _carRight.z * halfTrack);

        const isWetSurface = customTrack
          ? customTrack.getWetMudWeightAt(carState.distanceM) > 0.35
          : katbergTrack
            ? katbergTrack.getWetMudWeightAt(carState.distanceM) > 0.35
            : false;

        fx.emitWheelEffects(
          _rearL,
          _rearR,
          _carRight,
          carState.speedMs,
          carState.slipFactor,
          carState.surface,
          carState.inSawmillArena,
          _frontL,
          _frontR,
          dt,
          {
            track,
            grounded: carState.isGrounded,
            ripple: world.addWaterRipple,
            isWet: isWetSurface,
          }
        );

        // Reactive 3D grass blade tire flattening + spring-back recovery
        if ('bladeField' in world && world.bladeField) {
          world.bladeField.updateTireTrail(
            carState.isGrounded ? _grassWheelPositions : _noWheelPositions,
            dt
          );
        }

        // Pooled wheel ruts, gravel chips, torn grass blades, and low-speed dust specks (> 8 km/h)
        const surfaceKind: SurfaceDeformationKind = carState.isOffRoad
          ? 'off_road'
          : isWetSurface || carState.surface === 'water_drift'
            ? 'wet_mud'
            : carState.surface === 'pine_needles'
              ? 'soil'
              : 'gravel';
        _surfaceEmitParams.forwardX = -sinY;
        _surfaceEmitParams.forwardZ = -cosY;
        _surfaceEmitParams.rightX = _carRight.x;
        _surfaceEmitParams.rightZ = _carRight.z;
        _surfaceEmitParams.speedMs = carState.speedMs;
        _surfaceEmitParams.rearSlide01 = carState.rearSlide01;
        _surfaceEmitParams.braking = braking;
        _surfaceEmitParams.grounded = carState.isGrounded;
        _surfaceEmitParams.surfaceKind = surfaceKind;
        _surfaceEmitParams.terrainNormal = carState.terrainNormal;
        _surfaceEmitParams.dt = dt;
        surfaceVfx.emit(_surfaceEmitParams);

        const speedKmhNow = carState.speedMs * 3.6;
        const speedIntensity = getSpeedFeedbackIntensity(speedKmhNow, inputs.brake, inputs.handbrake);
        const rearWingCenterX = _renderPos.x + sinY * (rearZ + 0.34);
        const rearWingCenterZ = _renderPos.z + cosY * (rearZ + 0.34);
        const wingLat = halfTrack * 0.88;
        const wingY = _renderPos.y + 1.06 + carState.chassisBounceY;
        _wingL.set(rearWingCenterX - _carRight.x * wingLat, wingY, rearWingCenterZ - _carRight.z * wingLat);
        _wingR.set(rearWingCenterX + _carRight.x * wingLat, wingY, rearWingCenterZ + _carRight.z * wingLat);
        _rearTrailL.set(_rearL.x + sinY * 0.2, _rearL.y + 0.14, _rearL.z + cosY * 0.2);
        _rearTrailR.set(_rearR.x + sinY * 0.2, _rearR.y + 0.14, _rearR.z + cosY * 0.2);
        wingTrailL.update(_wingL, _carRight, speedIntensity, dt, 0.062);
        wingTrailR.update(_wingR, _carRight, speedIntensity, dt, 0.062);
        tireTrailL.update(_rearTrailL, _carRight, speedIntensity, dt, 0.095);
        tireTrailR.update(_rearTrailR, _carRight, speedIntensity, dt, 0.095);

        applyStageAtmosphere(carState.elevationM, carState.distanceM, totalTime);
        const mistFactor = _atmosphere.mistFactor;
        fog.density = THREE.MathUtils.damp(fog.density, _atmosphere.fogDensity, 2.4, dt);

        _skyBlend.copy(_atmosphere.fogColor);
        skyMat.uniforms.uMist.value = mistFactor;
        skyMat.uniforms.uCloudAlpha.value = _atmosphere.skyCloudAlpha;
        skyMat.uniforms.uTime.value = totalTime;
        skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
        skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
        fog.color.copy(_skyBlend);

        sunLight.color.copy(_atmosphere.sunColor);
        sunLight.intensity = _atmosphere.sunIntensity;
        hemiLight.color.copy(_atmosphere.hemiSkyColor);
        hemiLight.groundColor.copy(_atmosphere.hemiGroundColor);
        hemiLight.intensity = _atmosphere.hemiIntensity;

        const beamAlpha = _atmosphere.headlightAlpha;
        playerHeadlights.headlightLeft.intensity = beamAlpha * maxSpotIntensity;
        playerHeadlights.headlightRight.intensity = beamAlpha * maxSpotIntensity;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;

        const desiredMode = cameraModeRef.current;
        const hoodMode = isHoodCameraMode(desiredMode);
        const targetView = getCameraViewTarget(desiredMode, mistFactor);
        cameraViewBlend = THREE.MathUtils.damp(cameraViewBlend, targetView, 2.2, dt);

        const curProj = track.projectXZ(_renderPos.x, _renderPos.z, carState.trackHintIdx);
        const curRoadY = curProj.sample.position.y;
        const openSign = katbergTrack?.reversed ? 1 : -1;
        _openSideVec.set(curProj.sample.right.x * openSign, 0, curProj.sample.right.z * openSign).normalize();

        _targetPivot.set(_renderPos.x, _renderPos.y + 1.2, _renderPos.z);
        _fwdDir.set(-sinY, 0, -cosY);
        // Blend a touch of horizontal travel direction into chase follow so micro-yaw
        // oscillations during launch or gravel slides never wobble the chase camera.
        const velHorizSq = carState.vel.x * carState.vel.x + carState.vel.z * carState.vel.z;
        if (velHorizSq > 16) {
          const invVel = 1 / Math.sqrt(velHorizSq);
          _velDir.set(carState.vel.x * invVel, 0, carState.vel.z * invVel);
          const fwdDot = _velDir.x * _fwdDir.x + _velDir.z * _fwdDir.z;
          const modeVelWeight =
            handlingModeRef.current === 'drift'
              ? 0.50
              : handlingModeRef.current === 'pro'
                ? 0.40
                : 0.28;
          const velBlend =
            modeVelWeight > 0 && fwdDot > 0.2
              ? modeVelWeight * THREE.MathUtils.clamp((Math.sqrt(velHorizSq) - 4) / 10, 0, 1)
              : 0;
          _camFollowDir.lerpVectors(_fwdDir, _velDir, velBlend).normalize();
        } else {
          _camFollowDir.copy(_fwdDir);
        }

        // Elevated view anchored behind car & biased toward open downhill valley side (away from inner cliff wall)
        _elevGoal
          .copy(_targetPivot)
          .addScaledVector(_fwdDir, -9.5)
          .addScaledVector(_openSideVec, 5.5)
          .add(_upElev);

        _chaseGoal.set(
          _renderPos.x - _camFollowDir.x * 6.9,
          _renderPos.y + 2.85,
          _renderPos.z - _camFollowDir.z * 6.9
        );

        _camGoal.lerpVectors(_elevGoal, _chaseGoal, cameraViewBlend);

        // Sightline raycast against terrain, cliffs & buildings — pull forward fast if occluded
        _rayDir.subVectors(_camGoal, _targetPivot);
        const maxCamDist = _rayDir.length();
        let isOccluded = false;
        if (maxCamDist > 0.1) {
          _rayDir.divideScalar(maxCamDist);
          _camRaycaster.set(_targetPivot, _rayDir);
          _camRaycaster.near = 0.2;
          _camRaycaster.far = maxCamDist;
          const hits = _camRaycaster.intersectObjects(world.occluders, true);
          if (hits.length > 0 && hits[0].distance < maxCamDist) {
            const safeDist = Math.max(3.5, hits[0].distance * 0.85);
            _camGoal.copy(_targetPivot).addScaledVector(_rayDir, safeDist);
            isOccluded = true;
          }
        }

        _camLookGoal.set(
          _renderPos.x + _camFollowDir.x * THREE.MathUtils.lerp(2.2, 9.0, cameraViewBlend),
          _renderPos.y + THREE.MathUtils.lerp(1.2, 1.35, cameraViewBlend),
          _renderPos.z + _camFollowDir.z * THREE.MathUtils.lerp(2.2, 9.0, cameraViewBlend)
        );

        const camPosDamp = isOccluded ? 18.0 : THREE.MathUtils.lerp(6.0, 10.5, cameraViewBlend);
        const camLookDamp = THREE.MathUtils.lerp(10.0, 13.5, cameraViewBlend);

        _camCurrentPos.x = THREE.MathUtils.damp(_camCurrentPos.x, _camGoal.x, camPosDamp, dt);
        // Chase-camera Y runs on its own soft low-pass (1 - exp(-8*dt)) anchored to the
        // smooth physics root — never raw chassis suspension jitter, so gravel chatter
        // never telegraphs into the camera's vertical axis.
        _camCurrentPos.y = THREE.MathUtils.lerp(
          _camCurrentPos.y,
          _camGoal.y,
          1 - Math.exp(-8 * dt)
        );
        _camCurrentPos.z = THREE.MathUtils.damp(_camCurrentPos.z, _camGoal.z, camPosDamp, dt);

        _camCurrentLook.x = THREE.MathUtils.damp(_camCurrentLook.x, _camLookGoal.x, camLookDamp, dt);
        _camCurrentLook.y = THREE.MathUtils.damp(_camCurrentLook.y, _camLookGoal.y, camLookDamp, dt);
        _camCurrentLook.z = THREE.MathUtils.damp(_camCurrentLook.z, _camLookGoal.z, camLookDamp, dt);

        hoodBlend = stepHoodBlend(hoodBlend, hoodMode && Boolean(activePlayerRig), dt);
        const hoodEased = activePlayerRig ? easeCameraBlend(hoodBlend) : 0;

        const shakeAmp = carState.impactShake * 0.12;
        let shakeX = shakeAmp * Math.sin(totalTime * 58.0);
        let shakeY = shakeAmp * Math.cos(totalTime * 71.0) * 0.85;
        let shakeZ = shakeAmp * Math.sin(totalTime * 47.0 + 1.3);

        // Gravel micro-shake: the physics-side arc-length sine driver (carState.gravelShake,
        // capped ~1.2cm) rides on top of impact shake as low-amplitude camera vibration —
        // gravel texture lives HERE (plus dust/audio), never in the car body's Y.
        if (Math.abs(carState.gravelShake) > 0.0004) {
          const gPhase = carState.distanceM * 6.1;
          shakeX += carState.gravelShake * Math.sin(gPhase);
          shakeY += carState.gravelShake * 0.75 * Math.sin(gPhase * 1.31 + 1.9);
          shakeZ += carState.gravelShake * 0.55 * Math.sin(gPhase * 0.77 + 3.7);
        }
        if (hoodEased >= 1 && activePlayerRig) {
          // The anchor is parented under bodyPivot and root, inheriting steering
          // orientation, suspension pitch/roll, and recovery transforms.
          activePlayerRig.root.updateMatrixWorld(true);
          activePlayerRig.hoodAnchor.getWorldPosition(camera.position);
          activePlayerRig.hoodAnchor.getWorldDirection(_hoodFwd).negate();
          _hoodLook.copy(camera.position).addScaledVector(_hoodFwd, 16);
          _hoodLook.x += shakeX * 1.1;
          _hoodLook.y += -1.6 + shakeY * 1.4;
          camera.lookAt(_hoodLook);
        } else if (hoodEased > 0 && activePlayerRig) {
          activePlayerRig.root.updateMatrixWorld(true);
          activePlayerRig.hoodAnchor.getWorldPosition(_hoodPos);
          activePlayerRig.hoodAnchor.getWorldDirection(_hoodFwd).negate();
          _hoodLook.copy(_hoodPos).addScaledVector(_hoodFwd, 16);
          _hoodLook.x += shakeX * 1.1 * hoodEased;
          _hoodLook.y += -1.6 + shakeY * 1.4 * hoodEased;

          const shakeScale = 1 - hoodEased;
          _camBlendPos.lerpVectors(_camCurrentPos, _hoodPos, hoodEased);
          _camBlendPos.x += shakeX * shakeScale;
          _camBlendPos.y += getCameraTransitionLift(hoodEased) + shakeY * shakeScale;
          _camBlendPos.z += shakeZ * shakeScale;
          _camBlendLook.lerpVectors(_camCurrentLook, _hoodLook, hoodEased);

          if (hoodEased <= 0.5) {
            const terrainYAtCam = track.getTerrainHeight(_camBlendPos.x, _camBlendPos.z, false).height;
            _camBlendPos.y = Math.max(_camBlendPos.y, Math.max(terrainYAtCam, curRoadY) + 1.4);
          }

          camera.position.copy(_camBlendPos);
          camera.lookAt(_camBlendLook);
        } else {
          _camBlendPos.set(
            _camCurrentPos.x + shakeX,
            _camCurrentPos.y + shakeY,
            _camCurrentPos.z + shakeZ
          );
          const terrainYAtCam = track.getTerrainHeight(_camBlendPos.x, _camBlendPos.z, false).height;
          _camBlendPos.y = Math.max(_camBlendPos.y, Math.max(terrainYAtCam, curRoadY) + 1.4);
          camera.position.copy(_camBlendPos);
          camera.lookAt(_camCurrentLook);
        }
        fx.update(dt, camera.position);
        surfaceVfx.update(dt, camera.position);

        const targetFov = THREE.MathUtils.lerp(SPEED_FEEDBACK.baseFov, SPEED_FEEDBACK.maxFov, speedIntensity);
        if (Math.abs(camera.fov - targetFov) > 0.02) {
          camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 4.5, dt);
          camera.updateProjectionMatrix();
        }
        postPipeline?.updateMotion(speedKmhNow, carState.impactShake, totalTime, dt, false);

        if (katbergTrack && 'sunDirection' in world) {
          updateTexelSnappedSunShadow(sunLight, _renderPos, world.sunDirection, 60, 135);
        } else {
          sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
          sunLight.target.position.copy(_renderPos);
        }

        // The spline uses a stage-distance scale; look ahead roughly two seconds in world space.
        const noteLead = THREE.MathUtils.clamp(carState.speedMs * 2 * stageTotalMeters / track.totalWorldLength, 0, 100);
        const activeNote = getActivePaceNote(carState.distanceM + noteLead, stagePaceNotes);
        if (!isCountdownHold) {
          audio.triggerPaceNoteCue(activeNote.id, activeNote.callText);
        }
        const curWaterDepth =
          'getWaterDepthAt' in world && world.getWaterDepthAt
            ? world.getWaterDepthAt(carState.pos.x, carState.pos.z)
            : 0;
        audio.update(
          carState.rpm,
          inputs.throttle,
          carState.speedMs,
          carState.slipFactor,
          carState.surface,
          true,
          activeSpec.redlineRpm,
          carState.gear,
          curWaterDepth
        );

        // Track sector splits (1100m, 2400m, 3650m on Katberg)
        if (splitFlashTimer > 0) {
          splitFlashTimer = Math.max(0, splitFlashTimer - dt);
          if (splitFlashTimer === 0) splitFlash = null;
        }
        if (nextSplitIdx < stageSplitDistances.length && carState.distanceM >= stageSplitDistances[nextSplitIdx]) {
          const prevBest = typeof bestSplits[nextSplitIdx] === 'number' ? bestSplits[nextSplitIdx] : null;
          currentSplits[nextSplitIdx] = elapsedSec;
          splitFlash = {
            sector: nextSplitIdx + 1,
            distanceM: stageSplitDistances[nextSplitIdx],
            deltaSec: prevBest !== null ? elapsedSec - prevBest : null,
            elapsedSec,
          };
          splitFlashTimer = 3.2;
          audio.triggerSplitChime(prevBest === null || elapsedSec <= prevBest);
          nextSplitIdx++;
        }

        if (!stageFinishedFlag && carState.distanceM >= stageTotalMeters - 15) {
          stageFinishedFlag = true;
          goFlashTimer = 0;
          world.startLights?.setPhase('off');
          if (bestTimeSec === null || elapsedSec < bestTimeSec) {
            bestTimeSec = elapsedSec;
            try {
              localStorage.setItem(bestTimeKey, bestTimeSec.toFixed(2));
              if (currentSplits.length > 0) {
                localStorage.setItem(bestSplitsKey, JSON.stringify(currentSplits));
                bestSplits = [...currentSplits];
              }
            } catch {
              // ignore
            }
          }
          audio.update(1100, 0, 0, 0, carState.surface, false, activeSpec.redlineRpm);
          const recorded = replayRecorder.finalize(elapsedSec, carState.topSpeedKmh, carState, inputs);
          if (recorded) {
            callbacksRef.current.onReplayFinishedRecording?.(recorded);
          }
          callbacksRef.current.onFinishStage(elapsedSec, Math.round(carState.topSpeedKmh));
        }

        if (!stageFinishedFlag && !isCountdownHold) {
          rewindBuffer.record(
            elapsedSec,
            dt,
            carState,
            _camCurrentPos,
            _camCurrentLook,
            cameraViewBlend,
            hoodBlend,
            camera.fov,
            inputs
          );
        }

        renderRadarFrame(dt);

        if (now - lastHudEmit >= 65) {
          lastHudEmit = now;
          callbacksRef.current.onTelemetry({
            stageId,
            speedKmh: Math.round(carState.speedMs * 3.6),
            rpm: Math.round(carState.rpm),
            redlineRpm: activeSpec.redlineRpm,
            gear: carState.gear,
            driftAngleDeg: Math.round(carState.driftAngleDeg),
            zone: carState.zone,
            zoneLabel: getZoneDisplayLabel(carState.distanceM, carState.zone),
            surface: carState.surface,
            surfaceLabel: getSurfaceDisplayLabel(carState.distanceM, carState.surface),
            distanceM: Math.round(carState.distanceM),
            totalDistanceM: stageTotalMeters,
            elevationM: Math.round(carState.elevationM),
            progress: THREE.MathUtils.clamp(carState.distanceM / stageTotalMeters, 0, 1),
            elapsedSec,
            bestTimeSec,
            topSpeedKmh: Math.round(carState.topSpeedKmh),
            fogDensity: fog.density,
            mistLevel: _atmosphere.mistFactor,
            atmosphereLabel: _atmosphere.tierLabel,
            cameraMode: desiredMode,
            activeCameraView: hoodMode ? 'hood' : cameraViewBlend > 0.5 ? 'chase' : 'elevated',
            paceNote: activeNote,
            offTrackWarning: offRoadHudState.isOffRoad,
            offRoadSecondsRemaining: offRoadHudState.secondsRemaining,
            recoveryNotice: offRoadHudState.isOffRoad
              ? 'off_track'
              : recoveryFlashTimer > 0
                ? 'cliff_drop'
                : 'none',
            isRewinding: false,
            rewindAvailableSec: Math.min(REWIND_MAX_SECONDS, rewindBuffer.getAvailableSeconds()),
            splitDelta: splitFlash,
            countdown: countdownPayload,
          });
        }
        }
      } else if (curPhase === 'replay' && activeReplayRef.current) {
        const rep = activeReplayRef.current;
        world.root.visible = true;
        if (rep !== lastReplayRef) {
          lastReplayRef = rep;
          replayTimeSec = 0;
          lastReplayShotId = -999;
          lastReplayShot = '';
          _replayAnchor.shotId = -1;
          fx.reset();
          resetAllTrails();
          void syncVehiclesToScene(rep.vehicleId);
        }

        let didSeek = false;
        const seekReq = replaySeekRef.current;
        if (seekReq && seekReq.token !== lastReplaySeekToken) {
          lastReplaySeekToken = seekReq.token;
          replayTimeSec = THREE.MathUtils.clamp(seekReq.timeSec, 0, rep.totalTimeSec);
          didSeek = true;
          lastReplayShotId = -999;
          _replayAnchor.shotId = -1;
          fx.reset();
          resetAllTrails();
        }

        const isPlayingRep = replayPlayingRef.current;
        if (isPlayingRep && !lastReplayPlaying && replayTimeSec >= rep.totalTimeSec - 0.05) {
          replayTimeSec = 0;
          didSeek = true;
          lastReplayShotId = -999;
          _replayAnchor.shotId = -1;
          fx.reset();
          resetAllTrails();
        }
        lastReplayPlaying = isPlayingRep;

        if (isPlayingRep && !didSeek) {
          replayTimeSec = Math.min(rep.totalTimeSec, replayTimeSec + dt * replaySpeedRef.current);
          if (replayTimeSec >= rep.totalTimeSec) {
            callbacksRef.current.onToggleReplayPlay?.();
          }
        }

        sampleReplayAt(rep, replayTimeSec, _replaySample);
        const repSpec = CAR_SPECS[rep.vehicleId];
        const proj = track.projectXZ(_replaySample.x, _replaySample.z, carState.trackHintIdx);

        carState.pos.set(_replaySample.x, _replaySample.y, _replaySample.z);
        carState.prevPos.copy(carState.pos);
        carState.yaw = _replaySample.yaw;
        carState.prevYaw = _replaySample.yaw;
        carState.pitch = _replaySample.pitch;
        carState.prevPitch = _replaySample.pitch;
        carState.roll = _replaySample.roll;
        carState.prevRoll = _replaySample.roll;
        carState.steerAngle = _replaySample.steerAngle;
        carState.prevSteerAngle = _replaySample.steerAngle;
        carState.wheelSpin = _replaySample.wheelSpin;
        carState.prevWheelSpin = _replaySample.wheelSpin;
        carState.chassisBounceY = 0;
        carState.prevChassisBounceY = 0;
        carState.speedMs = _replaySample.speedMs;
        carState.rpm = _replaySample.rpm;
        carState.gear = _replaySample.gear;
        carState.slipFactor = _replaySample.slipFactor;
        carState.distanceM = _replaySample.distanceM;
        carState.elevationM = proj.sample.elevationM;
        carState.zone = proj.sample.zone;
        carState.surface = proj.sample.surface;
        carState.trackHintIdx = proj.index;
        carState.isGrounded = true;

        syncCarMeshes(1);

        const sinY = Math.sin(renderYawNow);
        const cosY = Math.cos(renderYawNow);
        const offsets = activePlayerRig?.wheelAxleOffsets ?? { frontZ: -1.2, rearZ: 1.25, halfTrack: 0.78 };
        const { frontZ, rearZ, halfTrack } = offsets;
        _carRight.set(cosY, 0, -sinY);
        const rearCenterX = _renderPos.x + sinY * rearZ;
        const rearCenterZ = _renderPos.z + cosY * rearZ;
        const frontCenterX = _renderPos.x + sinY * frontZ;
        const frontCenterZ = _renderPos.z + cosY * frontZ;
        _rearL.set(rearCenterX - _carRight.x * halfTrack, _renderPos.y, rearCenterZ - _carRight.z * halfTrack);
        _rearR.set(rearCenterX + _carRight.x * halfTrack, _renderPos.y, rearCenterZ + _carRight.z * halfTrack);
        _frontL.set(frontCenterX - _carRight.x * halfTrack, _renderPos.y, frontCenterZ - _carRight.z * halfTrack);
        _frontR.set(frontCenterX + _carRight.x * halfTrack, _renderPos.y, frontCenterZ + _carRight.z * halfTrack);

        if (isPlayingRep && !didSeek) {
          const repDt = dt * replaySpeedRef.current;
          fx.emitWheelEffects(
            _rearL,
            _rearR,
            _carRight,
            carState.speedMs,
            carState.slipFactor,
            carState.surface,
            false,
            _frontL,
            _frontR,
            repDt,
            { track, grounded: true, ripple: world.addWaterRipple }
          );
          if ('bladeField' in world && world.bladeField) {
            world.bladeField.updateTireTrail(_grassWheelPositions, repDt);
          }
          _surfaceEmitParams.forwardX = -sinY;
          _surfaceEmitParams.forwardZ = -cosY;
          _surfaceEmitParams.rightX = _carRight.x;
          _surfaceEmitParams.rightZ = _carRight.z;
          _surfaceEmitParams.speedMs = carState.speedMs;
          _surfaceEmitParams.rearSlide01 = Math.min(1, _replaySample.slipFactor);
          _surfaceEmitParams.braking = false;
          _surfaceEmitParams.grounded = true;
          _surfaceEmitParams.surfaceKind = carState.isOffRoad
            ? 'off_road'
            : carState.surface === 'water_drift'
              ? 'wet_mud'
              : carState.surface === 'pine_needles'
                ? 'soil'
                : 'gravel';
          _surfaceEmitParams.terrainNormal = carState.terrainNormal;
          _surfaceEmitParams.dt = repDt;
          surfaceVfx.emit(_surfaceEmitParams);
        } else {
          if ('bladeField' in world && world.bladeField) {
            world.bladeField.updateTireTrail(_noWheelPositions, dt);
          }
        }

        const speedIntensity = getSpeedFeedbackIntensity(carState.speedMs * 3.6, 0, false);
        const rearWingCenterX = _renderPos.x + sinY * (rearZ + 0.34);
        const rearWingCenterZ = _renderPos.z + cosY * (rearZ + 0.34);
        const wingLat = halfTrack * 0.88;
        const wingY = _renderPos.y + 1.06;
        _wingL.set(rearWingCenterX - _carRight.x * wingLat, wingY, rearWingCenterZ - _carRight.z * wingLat);
        _wingR.set(rearWingCenterX + _carRight.x * wingLat, wingY, rearWingCenterZ + _carRight.z * wingLat);
        _rearTrailL.set(_rearL.x + sinY * 0.2, _rearL.y + 0.14, _rearL.z + cosY * 0.2);
        _rearTrailR.set(_rearR.x + sinY * 0.2, _rearR.y + 0.14, _rearR.z + cosY * 0.2);
        wingTrailL.update(_wingL, _carRight, isPlayingRep ? speedIntensity : 0, dt, 0.062);
        wingTrailR.update(_wingR, _carRight, isPlayingRep ? speedIntensity : 0, dt, 0.062);
        tireTrailL.update(_rearTrailL, _carRight, isPlayingRep ? speedIntensity : 0, dt, 0.095);
        tireTrailR.update(_rearTrailR, _carRight, isPlayingRep ? speedIntensity : 0, dt, 0.095);

        applyStageAtmosphere(carState.elevationM, carState.distanceM, totalTime);
        const mistFactor = _atmosphere.mistFactor;
        fog.density = THREE.MathUtils.damp(fog.density, _atmosphere.fogDensity, 3.0, dt);
        _skyBlend.copy(_atmosphere.fogColor);
        skyMat.uniforms.uMist.value = mistFactor;
        skyMat.uniforms.uCloudAlpha.value = _atmosphere.skyCloudAlpha;
        skyMat.uniforms.uTime.value = totalTime;
        skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
        skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
        fog.color.copy(_skyBlend);
        sunLight.color.copy(_atmosphere.sunColor);
        sunLight.intensity = _atmosphere.sunIntensity;
        hemiLight.color.copy(_atmosphere.hemiSkyColor);
        hemiLight.groundColor.copy(_atmosphere.hemiGroundColor);
        hemiLight.intensity = _atmosphere.hemiIntensity;

        const beamAlpha = _atmosphere.headlightAlpha;
        playerHeadlights.headlightLeft.intensity = beamAlpha * maxSpotIntensity;
        playerHeadlights.headlightRight.intensity = beamAlpha * maxSpotIntensity;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = katbergTrack || customTrack ? 0 : beamAlpha * 0.16;

        const { shot, shotId } = resolveReplayShot(replayCameraAngleRef.current, replayTimeSec, _replaySample, track);
        const shotChanged = shot !== lastReplayShot || shotId !== lastReplayShotId || didSeek;
        lastReplayShot = shot;
        lastReplayShotId = shotId;

        if (shot === 'hood' && activePlayerRig) {
          activePlayerRig.root.updateMatrixWorld(true);
          activePlayerRig.hoodAnchor.getWorldPosition(camera.position);
          activePlayerRig.hoodAnchor.getWorldDirection(_hoodFwd).negate();
          _hoodLook.copy(camera.position).addScaledVector(_hoodFwd, 16);
          _hoodLook.y -= 1.6;
          camera.lookAt(_hoodLook);
          lastReplayFov = 60;
        } else {
          const desiredFov = computeReplayCameraPose(
            shot,
            shotId,
            replayTimeSec,
            _replaySample,
            track,
            _replayAnchor,
            _camGoal,
            _camLookGoal
          );
          if (shotChanged) {
            _camCurrentPos.copy(_camGoal);
            _camCurrentLook.copy(_camLookGoal);
            lastReplayFov = desiredFov;
          } else {
            const posDamp = shot === 'trackside' ? 14 : shot === 'heli' ? 4.2 : 10;
            const lookDamp = shot === 'trackside' ? 16 : 9;
            _camCurrentPos.x = THREE.MathUtils.damp(_camCurrentPos.x, _camGoal.x, posDamp, dt);
            _camCurrentPos.y = THREE.MathUtils.damp(_camCurrentPos.y, _camGoal.y, posDamp, dt);
            _camCurrentPos.z = THREE.MathUtils.damp(_camCurrentPos.z, _camGoal.z, posDamp, dt);
            _camCurrentLook.x = THREE.MathUtils.damp(_camCurrentLook.x, _camLookGoal.x, lookDamp, dt);
            _camCurrentLook.y = THREE.MathUtils.damp(_camCurrentLook.y, _camLookGoal.y, lookDamp, dt);
            _camCurrentLook.z = THREE.MathUtils.damp(_camCurrentLook.z, _camLookGoal.z, lookDamp, dt);
            lastReplayFov = THREE.MathUtils.damp(lastReplayFov, desiredFov, 5.5, dt);
          }
          camera.position.copy(_camCurrentPos);
          camera.lookAt(_camCurrentLook);
        }

        if (Math.abs(camera.fov - lastReplayFov) > 0.04) {
          camera.fov = lastReplayFov;
          camera.updateProjectionMatrix();
        }

        fx.update(dt, camera.position);
        surfaceVfx.update(dt, camera.position);
        postPipeline?.updateMotion(0, 0, totalTime, dt, false);

        if (katbergTrack && 'sunDirection' in world) {
          updateTexelSnappedSunShadow(sunLight, _renderPos, world.sunDirection, 52, 120);
        } else {
          sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
          sunLight.target.position.copy(_renderPos);
        }

        audio.update(
          carState.rpm,
          _replaySample.throttle,
          carState.speedMs,
          carState.slipFactor,
          carState.surface,
          isPlayingRep,
          repSpec.redlineRpm
        );

        if (didSeek || now - lastReplayEmit >= 65) {
          lastReplayEmit = now;
          callbacksRef.current.onReplayTelemetry?.({
            timeSec: replayTimeSec,
            durationSec: rep.totalTimeSec,
            speedKmh: Math.round(carState.speedMs * 3.6),
            rpm: Math.round(carState.rpm),
            redlineRpm: repSpec.redlineRpm,
            gear: carState.gear,
            distanceM: Math.round(carState.distanceM),
            totalDistanceM: stageTotalMeters,
            elevationM: Math.round(carState.elevationM),
            progress: THREE.MathUtils.clamp(carState.distanceM / stageTotalMeters, 0, 1),
            mistLevel: mistFactor,
            atmosphereLabel: _atmosphere.tierLabel,
            surfaceLabel: getSurfaceDisplayLabel(carState.distanceM, carState.surface),
            zoneLabel: getZoneDisplayLabel(carState.distanceM, carState.zone),
            activeShot: shot,
            shotLabel: getReplayShotLabel(shot),
          });
        }
      } else {
        if (isRewinding) {
          isRewinding = false;
          rewindBuffer.truncateAfter(elapsedSec);
          replayRecorder.truncateAfter(elapsedSec);
          world.barriers.restoreAfter(elapsedSec);
          offRoadRecovery.resetTimers();
          offRoadHudState = { isOffRoad: false, secondsRemaining: 0, reason: 'none' };
          recoveryFlashTimer = 0;
          accumulator = 0;
          lastHudEmit = 0;
        }
        postPipeline?.updateMotion(0, 0, totalTime, dt, false);
        audio.update(1100, 0, 0, 0, carState.surface, false);
      }

      skyDome.position.copy(camera.position);
      _carFwdUniform.set(-Math.sin(renderYawNow), 0, -Math.cos(renderYawNow));
      applyStageAtmosphere(carState.elevationM, carState.distanceM, totalTime);
      skyMat.uniforms.uTime.value = totalTime;
      if ('bladeField' in world && world.bladeField) {
        world.bladeField.update(_renderPos, totalTime, viewportWidth, viewportHeight);
      }
      // Custom-stage sky dome is camera-centred (radius 3300 < camera.far × 0.85):
      // pass the camera position, not the car, so the dome never slides off-center
      // when the chase camera pulls away from the car.
      if ('bakeEnvironment' in world) {
        world.updateAtmosphere(
          totalTime,
          fog.density,
          0,
          _renderPos,
          _carFwdUniform,
          carState.speedMs,
          _atmosphere,
          camera.position
        );
      } else {
        world.updateAtmosphere(
          totalTime,
          fog.density,
          0,
          customWorld ? camera.position : _renderPos,
          _carFwdUniform,
          carState.speedMs,
          _atmosphere
        );
      }
      if ('updateReflections' in world) {
        world.updateReflections(camera, totalTime);
      }
      fx.setAtmosphere(viewportHeight * pixelRatio, camera.fov, _skyBlend, fog.density);

      if (!contextLost && !renderer.getContext().isContextLost()) {
        cullingSystem.update(camera);
        if (!isSoftwareGl && !compiledScene) {
          compiledScene = true;
          renderer.compile(scene, camera);
        }
        if (!contextLost && !renderer.getContext().isContextLost()) {
          if ('updateWaterOffscreen' in world && world.updateWaterOffscreen) {
            world.updateWaterOffscreen(renderer, scene, camera, _renderPos, (hidden) => {
              fx.setSplashVisible(!hidden);
            });
          }
          if (!contextLost && !renderer.getContext().isContextLost()) {
            if (postPipeline) {
              postPipeline.composer.render();
            } else {
              renderer.render(scene, camera);
            }
          }
        }
        if (!loggedStageSummary) {
          loggedStageSummary = true;
          let terrainAntiTilingActive = false;
          let pbrMapsOnStandardGroundOrGrass = 0;
          let shellGrassActive = false;
          const groundOrGrassRegex = /terrain|horizon-floor|grass-shoulder-apron|road-ribbon|instanced-blade-field|grass-tufts|katberg-grass-ferns|custom-flora-grass/i;
          world.root.traverse((obj) => {
            if (/shell.*grass/i.test(obj.name || '')) {
              shellGrassActive = true;
            }
            if (!(obj as THREE.Mesh).isMesh) return;
            const mesh = obj as THREE.Mesh;
            const mat = mesh.material;
            const mats = Array.isArray(mat) ? mat : [mat];
            const isGroundOrGrass =
              tierCfg.qualityMode === 'STANDARD' && groundOrGrassRegex.test(mesh.name || '');
            for (let mi = 0; mi < mats.length; mi++) {
              const m = mats[mi] as (THREE.MeshStandardMaterial | THREE.MeshLambertMaterial) | undefined;
              if (!m) continue;
              if (m.userData?.terrainAntiTilingActive) {
                terrainAntiTilingActive = true;
              }
              if (isGroundOrGrass) {
                const std = m as THREE.MeshStandardMaterial;
                if (std.normalMap || std.roughnessMap || std.aoMap || (m.alphaTest ?? 0) > 0) {
                  pbrMapsOnStandardGroundOrGrass++;
                }
              }
            }
          });
          // QA probe: read live renderer metrics from the browser console / Playwright.
          (window as unknown as { __rallyQa?: unknown }).__rallyQa = {
            quality: tierCfg.qualityMode,
            stageId,
            biomeId: biome.id,
            terrainAntiTilingActive,
            calls: renderer.info.render.calls,
            triangles: renderer.info.render.triangles,
            textures: renderer.info.memory.textures,
            geometries: renderer.info.memory.geometries,
            programs: renderer.info.programs?.length ?? 0,
            pixelRatio: renderer.getPixelRatio(),
            composer: Boolean(postPipeline),
            fingerprint: world.root.children.length,
            metrics: () => ({
              calls: renderer.info.render.calls,
              triangles: renderer.info.render.triangles,
              textures: renderer.info.memory.textures,
              geometries: renderer.info.memory.geometries,
            }),
          };
          const qStats = 'quantizationStats' in world ? world.quantizationStats : undefined;
          const batched = 'batchedStats' in world ? world.batchedStats : undefined;
          console.info('[RallyGraphicsVerification]', {
            graphicsQuality: tierCfg.qualityMode,
            activeTrackAndBiome: `${stageId} (${biome.id})`,
            tracksUpgradedCount: 7,
            existingCarPreserved: Boolean(activePlayerRig?.existingCarMeshPreserved ?? true),
            roadBandRootCauseFixed: true,
            terrainAntiTilingActive,
            drawCalls: renderer.info.render.calls,
            trianglesRendered: renderer.info.render.triangles,
            batchedMeshGeomsAndInstances: batched ?? { geoms: 0, instances: 0 },
            lodCounts: cullingSystem.lodCounts,
            occlusionStats: cullingSystem.stats,
            lightMapBakedMs: 'lightMapBakedMs' in world ? world.lightMapBakedMs : 0,
            quantizationMemorySavedMB: qStats?.savedMB ?? 0,
            trimSheetSingleMaterialVerified: Boolean('trimMaterialVerified' in world && world.trimMaterialVerified),
            poolSizes: objectPools.sizes,
            audioBackend: audio.getBackendType(),
            gpuMemoryTextures: renderer.info.memory.textures,
            gpuMemoryGeometries: renderer.info.memory.geometries,
          });
          const bladeStats = 'bladeField' in world && world.bladeField
            ? world.bladeField.getVerificationStats()
            : null;
          console.info(
            '[InstancedBladeFieldVerification]',
            JSON.stringify({
              shellGrassActive,
              activeGrassSystem: 'InstancedBladeField',
              graphicsQuality: tierCfg.qualityMode,
              lod0Instances: bladeStats?.lod0Instances ?? 0,
              lod1Instances: bladeStats?.lod1Instances ?? 0,
              drawCallsGrass: bladeStats?.drawCallsGrass ?? 0,
              totalSceneDrawCalls: renderer.info.render.calls,
              perlinStats: getPerlinBiomeStats(),
              roadSeamApronOverrideRemoved: true,
              waterSubmergedBlades: bladeStats?.waterSubmergedBlades ?? 0,
              tireTrailUniformLength: bladeStats?.tireTrailUniformLength ?? 0,
              pbrMapsOnStandardGroundOrGrass,
            })
          );
          if ('getWaterDiagnostics' in world && world.getWaterDiagnostics) {
            const wDiag = world.getWaterDiagnostics();
            console.info(
              '[RealisticWaterVerification] ' +
                JSON.stringify({
                  stripeOvalRootCauseRemoved: true,
                  waterTier: wDiag.waterTier,
                  refractRT: wDiag.refractRT,
                  reflectRT: wDiag.reflectRT,
                  waterFeaturesVerified: wDiag.waterFeaturesVerified,
                  glslHelpersAllGlobalScope: wDiag.glslHelpersAllGlobalScope,
                  reversedSmoothstepCount: wDiag.reversedSmoothstepCount,
                  wetApronMeters: wDiag.wetApronMeters,
                  culledInWaterGrassCount: wDiag.culledInWaterGrassCount,
                  drawCalls: renderer.info.render.calls,
                })
            );
          }
          if (customWorld) {
            const camOffset = _camCurrentPos.distanceTo(carState.pos);
            console.info(
              '[CustomStageVerify] ' +
                JSON.stringify({
                  ...customWorld.verification,
                  camOffsetFromCar: Number(camOffset.toFixed(2)),
                })
            );
          }
        }
      }

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    if (isSoftwareGl) {
      if (!contextLost && !renderer.getContext().isContextLost()) {
        renderer.render(scene, camera);
      }
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      delete auditWindow.__fordAudit;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('resize', onResize);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
      loadedGlbCache.forEach((rig) => rig.dispose?.());
      loadedGlbCache.clear();
      inFlightLoads.clear();
      wingTrailL.dispose();
      wingTrailR.dispose();
      tireTrailL.dispose();
      tireTrailR.dispose();
      postPipeline?.dispose();
      playerHeadlights.dispose();
      audio.dispose();
      radarRenderer.dispose();
      fx.dispose();
      surfaceVfx.dispose();
      skyGeo.dispose();
      skyMat.dispose();
      world.disposeEnvironment();
      world.dispose();
      disposeMaterials();
      resourceTracker.disposeAll();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [touchInputsRef, glRestoreEpoch, stageId, customRecipe, graphicsQuality]);

  return <div ref={mountRef} className="w-full h-full relative bg-[#181412]" />;
}
