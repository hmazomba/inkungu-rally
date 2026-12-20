'use client';

import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { createWorldMaterials, SharedCarMaterials } from '@/lib/rally/materials';
import {
  createPlayerHeadlightRig,
  loadGlbRallyVehicle,
  RiggedRallyVehicle,
} from '@/lib/rally/vehicles';
import { RallyTrack, STAGE_TOTAL_METERS } from '@/lib/rally/trackSpline';
import { buildRallyWorld } from '@/lib/rally/worldBuilder';
import { createAmatholeAtmosphereState, sampleAmatholeAtmosphere } from '@/lib/rally/atmosphere';
import { SkidAndParticleSystem } from '@/lib/rally/skidAndParticles';
import { createRadialBlurPass, SpeedRibbonTrail } from '@/lib/rally/speedFx';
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
  FIXED_DT,
  getActivePaceNote,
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
  TelemetrySnapshot,
  VehicleId,
} from '@/lib/rally/types';

interface RallyViewportProps {
  phase: GamePhase;
  cameraMode: CameraMode;
  selectedVehicle: VehicleId;
  muted: boolean;
  coDriverMuted: boolean;
  resetToken: number;
  touchInputsRef: React.MutableRefObject<ControlInputs>;
  rewindHeldRef?: React.MutableRefObject<boolean>;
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
const _wingL = new THREE.Vector3();
const _wingR = new THREE.Vector3();
const _rearTrailL = new THREE.Vector3();
const _rearTrailR = new THREE.Vector3();
const _carRight = new THREE.Vector3();
const _targetPivot = new THREE.Vector3();
const _fwdDir = new THREE.Vector3();
const _carFwdUniform = new THREE.Vector3(0, 0, -1);
const _openSideVec = new THREE.Vector3();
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
  phase,
  cameraMode,
  selectedVehicle,
  muted,
  coDriverMuted,
  resetToken,
  touchInputsRef,
  rewindHeldRef,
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
  const mountRef = useRef<HTMLDivElement | null>(null);
  const phaseRef = useRef<GamePhase>(phase);
  const cameraModeRef = useRef<CameraMode>(cameraMode);
  const selectedVehicleRef = useRef<VehicleId>(selectedVehicle);
  const activeReplayRef = useRef<ReplayRecording | null>(activeReplay);
  const replayPlayingRef = useRef<boolean>(replayPlaying);
  const replaySpeedRef = useRef<ReplayPlaybackSpeed>(replaySpeed);
  const replayCameraAngleRef = useRef<ReplayCameraAngle>(replayCameraAngle);
  const replaySeekRef = useRef<{ timeSec: number; token: number } | null>(replaySeekRequest);
  const rewindHeldPropRef = useRef<React.MutableRefObject<boolean> | undefined>(rewindHeldRef);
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
    selectedVehicleRef.current = selectedVehicle;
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

    const initialW = Math.max(1, container.clientWidth);
    const initialH = Math.max(1, container.clientHeight);
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.02;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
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
      0.25,
      2500
    );

    // Camera-centred sky: horizon tracks fog.color and drifting upper Amathole clouds thicken on ascent.
    const skyGeo = new THREE.SphereGeometry(2100, 32, 20);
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
    const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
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
    sunLight.shadow.normalBias = 0.02;
    scene.add(sunLight);
    scene.add(sunLight.target);

    const track = new RallyTrack();
    const { nature, cars, textures, dispose: disposeMaterials } = createWorldMaterials(renderer);
    const world = buildRallyWorld(track, nature, cars, textures);
    world.root.visible = true;
    scene.add(world.root);

    // Persistent Player Headlight Rig (prevents SpotLight shader recompiles across swaps)
    let activePlayerRig: RiggedRallyVehicle | null = null;

    const playerHeadlights = createPlayerHeadlightRig();
    scene.add(playerHeadlights.group);

    const fx = new SkidAndParticleSystem(textures.softSprite);
    scene.add(fx.group);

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
    };

    // Post-processing pipeline (GPU only; Software WebGL renders single-pass directly)
    const radialBlurPass = createRadialBlurPass();
    let composer: EffectComposer | null = null;
    let renderPass: RenderPass | null = null;
    let outputPass: OutputPass | null = null;
    if (!isSoftwareGl) {
      const supportsHalfFloatTarget =
        renderer.extensions.has('EXT_color_buffer_float') ||
        renderer.extensions.has('EXT_color_buffer_half_float');
      const composerTarget = supportsHalfFloatTarget
        ? undefined
        : new THREE.WebGLRenderTarget(
            initialW * renderer.getPixelRatio(),
            initialH * renderer.getPixelRatio(),
            { type: THREE.UnsignedByteType }
          );
      composer = new EffectComposer(renderer, composerTarget);
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(initialW, initialH);
      renderPass = new RenderPass(scene, camera);
      outputPass = new OutputPass();
      composer.addPass(renderPass);
      composer.addPass(radialBlurPass);
      composer.addPass(outputPass);
    }

    const pixelRatio = renderer.getPixelRatio();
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
    try {
      const saved = localStorage.getItem('a2h_best_time');
      if (saved) bestTimeSec = parseFloat(saved);
    } catch {
      // ignore
    }

    let accumulator = 0;
    let totalTime = 0;
    let lastHudEmit = 0;
    let cameraViewBlend = 0;
    let hoodBlend = 0;
    let stageFinishedFlag = false;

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

    const alignVehicleToGround = (rig: RiggedRallyVehicle, grounded: boolean) => {
      if (grounded) {
        const ground = world.visualGround.heightAt(rig.root.position.x, rig.root.position.z, rig.root.position.y + 0.4);
        rig.visualGroundOffset = ground === undefined ? 0 : THREE.MathUtils.clamp(ground - rig.root.position.y, -0.75, 0.4);
      }
      rig.root.position.y += rig.visualGroundOffset;
    };

    // Suspension is visual: keep tire contact on the rendered mesh without moving the physics root.
    const settleWheels = (rig: RiggedRallyVehicle, grounded: boolean) => {
      const yaw = rig.root.rotation.y;
      const sin = Math.sin(yaw), cos = Math.cos(yaw);
      for (const rest of rig.wheelRest) {
        const x = rig.root.position.x + rest.wheel.position.x * cos + rest.wheel.position.z * sin;
        const z = rig.root.position.z - rest.wheel.position.x * sin + rest.wheel.position.z * cos;
        const ground = grounded ? world.visualGround.heightAt(x, z, rig.root.position.y + 0.4) : undefined;
        const desired = ground === undefined ? 0 : ground - (rig.root.position.y + rest.bottom);
        rest.wheel.position.y = rest.y + THREE.MathUtils.clamp(desired, -0.18, 0.18);
        rest.shadow.visible = ground !== undefined && Math.abs(desired) <= 0.18;
        if (ground !== undefined) rest.shadow.position.y = ground - rig.root.position.y + 0.012;
      }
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
        alignVehicleToGround(activePlayerRig, carState.isGrounded);
        settleWheels(activePlayerRig, carState.isGrounded);
        activePlayerRig.bodyPivot.position.y = renderBounce;
        activePlayerRig.bodyPivot.rotation.set(renderPitch, 0, renderRoll);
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
      fx.reset();
      resetAllTrails();
      radialBlurPass.uniforms.uStrength.value = 0;
      radialBlurPass.uniforms.uImpact.value = 0;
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
      const startSample = track.getSampleAtDistance(12);
      cameraViewBlend = getCameraViewTarget(cameraModeRef.current, 0);
      hoodBlend = phaseRef.current === 'playing' && isHoodCameraMode(cameraModeRef.current) ? 1 : 0;
      _camCurrentPos
        .copy(carState.pos)
        .addScaledVector(startSample.tangent, -10.5)
        .addScaledVector(startSample.right, -5.0);
      _camCurrentPos.y += 10.5;
      _camCurrentLook.set(carState.pos.x, carState.pos.y + 1.2, carState.pos.z);
      camera.position.copy(_camCurrentPos);
      camera.lookAt(_camCurrentLook);

      sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, 0, _atmosphere);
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
      viewportHeight = h;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
      composer?.setSize(w, h);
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
          skyMat.uniforms.uHorizon.value.copy(_atmosphere.skyHorizon);
          skyMat.uniforms.uZenith.value.copy(_atmosphere.skyZenith);
          for (let i = 0; i < 12; i++) {
            totalTime += 1 / 60;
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

      if (curPhase === 'title') {
        hoodBlend = 0;
        // Showcase the active player vehicle up close in a golden-hour 3D turntable orbit at the Alice start line
        const panAngle = totalTime * 0.28 + 0.55;
        _camCurrentPos.set(
          carState.pos.x + Math.cos(panAngle) * 7.6,
          carState.pos.y + 2.6 + Math.sin(totalTime * 0.4) * 0.35,
          carState.pos.z + Math.sin(panAngle) * 7.6
        );
        _camCurrentLook.set(carState.pos.x - 1.2, carState.pos.y + 0.85, carState.pos.z - 0.5);
        camera.position.copy(_camCurrentPos);
        camera.lookAt(_camCurrentLook);
        if (Math.abs(camera.fov - 46) > 0.01) {
          camera.fov = 46;
          camera.updateProjectionMatrix();
        }
        radialBlurPass.uniforms.uStrength.value = 0;
        radialBlurPass.uniforms.uImpact.value = 0;
        playerHeadlights.headlightLeft.intensity = 0;
        playerHeadlights.headlightRight.intensity = 0;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = 0;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = 0;
        resetAllTrails();

        sunLight.position.set(carState.pos.x + 68, carState.pos.y + 38, carState.pos.z - 52);
        sunLight.target.position.copy(carState.pos);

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

            if (activePlayerRig) {
              activePlayerRig.taillightMat.emissiveIntensity = _rewindFrame.braking ? 4.4 : 1.7;
            }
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

            sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, totalTime, _atmosphere);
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
            playerHeadlights.headlightLeft.intensity = beamAlpha * 46;
            playerHeadlights.headlightRight.intensity = beamAlpha * 46;
            (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;
            (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;

            sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
            sunLight.target.position.copy(_renderPos);

            resetAllTrails();
            fx.update(dt, camera.position);
            radialBlurPass.uniforms.uStrength.value = THREE.MathUtils.damp(
              radialBlurPass.uniforms.uStrength.value as number,
              0.055,
              10.0,
              dt
            );
            radialBlurPass.uniforms.uImpact.value = 0;

            audio.update(
              carState.rpm * 0.65,
              0,
              carState.speedMs * 0.5,
              0,
              carState.surface,
              false,
              activeSpec.redlineRpm
            );

            if (now - lastHudEmit >= 40) {
              lastHudEmit = now;
              const desiredMode = cameraModeRef.current;
              const hoodMode = isHoodCameraMode(desiredMode);
              const activeNote = getActivePaceNote(carState.distanceM);
              callbacksRef.current.onTelemetry({
                speedKmh: Math.round(carState.speedMs * 3.6),
                rpm: Math.round(carState.rpm),
                redlineRpm: activeSpec.redlineRpm,
                gear: carState.gear,
                driftAngleDeg: Math.round(carState.driftAngleDeg),
                zone: carState.zone,
                zoneLabel: ZONE_LABELS[carState.zone],
                surface: carState.surface,
                surfaceLabel: SURFACE_LABELS[carState.surface],
                distanceM: Math.round(carState.distanceM),
                totalDistanceM: STAGE_TOTAL_METERS,
                elevationM: carState.elevationM,
                progress: THREE.MathUtils.clamp(carState.distanceM / STAGE_TOTAL_METERS, 0, 1),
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

        elapsedSec += dt;
        accumulator += dt;
        const prevShake = carState.impactShake;
        const activeWheelRadius = activePlayerRig?.wheelRadius ?? 0.31;
        while (accumulator >= FIXED_DT) {
          stepCarPhysics120Hz(
            carState,
            inputs,
            track,
            FIXED_DT,
            activeSpec,
            activeWheelRadius,
            world.solidColliders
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
        _nearestTrack.inSawmillArena = recProj.inSawmillArena;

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

        const braking = inputs.brake > 0.1 || inputs.handbrake;
        if (activePlayerRig) {
          activePlayerRig.taillightMat.emissiveIntensity = braking ? 4.4 : 1.7;
        }

        const renderAlpha = accumulator / FIXED_DT;
        syncCarMeshes(renderAlpha);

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
          { track, grounded: carState.isGrounded, ripple: world.addWaterRipple }
        );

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

        sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, totalTime, _atmosphere);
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
        playerHeadlights.headlightLeft.intensity = beamAlpha * 46;
        playerHeadlights.headlightRight.intensity = beamAlpha * 46;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;

        const desiredMode = cameraModeRef.current;
        const hoodMode = isHoodCameraMode(desiredMode);
        const targetView = getCameraViewTarget(desiredMode, mistFactor);
        cameraViewBlend = THREE.MathUtils.damp(cameraViewBlend, targetView, 2.2, dt);

        const curSample = track.samples[Math.min(track.samples.length - 1, Math.max(0, carState.trackHintIdx))];
        _openSideVec.set(-curSample.right.x, 0, -curSample.right.z).normalize();

        _targetPivot.set(_renderPos.x, _renderPos.y + 1.2, _renderPos.z);
        _fwdDir.set(-sinY, 0, -cosY);

        // Elevated view anchored behind car & biased toward open downhill valley side (away from inner cliff wall)
        _elevGoal
          .copy(_targetPivot)
          .addScaledVector(_fwdDir, -9.5)
          .addScaledVector(_openSideVec, 5.5)
          .add(_upElev);

        _chaseGoal.set(
          _renderPos.x - _fwdDir.x * 6.9,
          _renderPos.y + 2.85,
          _renderPos.z - _fwdDir.z * 6.9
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
          _renderPos.x + _fwdDir.x * THREE.MathUtils.lerp(2.2, 9.0, cameraViewBlend),
          _renderPos.y + THREE.MathUtils.lerp(1.2, 1.35, cameraViewBlend),
          _renderPos.z + _fwdDir.z * THREE.MathUtils.lerp(2.2, 9.0, cameraViewBlend)
        );

        const camPosDamp = isOccluded ? 18.0 : THREE.MathUtils.lerp(6.5, 14.5, cameraViewBlend);
        const camLookDamp = THREE.MathUtils.lerp(12.0, 18.0, cameraViewBlend);

        _camCurrentPos.x = THREE.MathUtils.damp(_camCurrentPos.x, _camGoal.x, camPosDamp, dt);
        _camCurrentPos.y = THREE.MathUtils.damp(_camCurrentPos.y, _camGoal.y, camPosDamp, dt);
        _camCurrentPos.z = THREE.MathUtils.damp(_camCurrentPos.z, _camGoal.z, camPosDamp, dt);

        _camCurrentLook.x = THREE.MathUtils.damp(_camCurrentLook.x, _camLookGoal.x, camLookDamp, dt);
        _camCurrentLook.y = THREE.MathUtils.damp(_camCurrentLook.y, _camLookGoal.y, camLookDamp, dt);
        _camCurrentLook.z = THREE.MathUtils.damp(_camCurrentLook.z, _camLookGoal.z, camLookDamp, dt);

        hoodBlend = stepHoodBlend(hoodBlend, hoodMode && Boolean(activePlayerRig), dt);
        const hoodEased = activePlayerRig ? easeCameraBlend(hoodBlend) : 0;

        const shakeAmp = carState.impactShake * 0.12;
        const shakeX = shakeAmp * Math.sin(totalTime * 58.0);
        const shakeY = shakeAmp * Math.cos(totalTime * 71.0) * 0.85;
        const shakeZ = shakeAmp * Math.sin(totalTime * 47.0 + 1.3);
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

          camera.position.copy(_camBlendPos);
          camera.lookAt(_camBlendLook);
        } else {
          camera.position.set(
            _camCurrentPos.x + shakeX,
            _camCurrentPos.y + shakeY,
            _camCurrentPos.z + shakeZ
          );
          camera.lookAt(_camCurrentLook);
        }
        fx.update(dt, camera.position);

        const targetFov = THREE.MathUtils.lerp(SPEED_FEEDBACK.baseFov, SPEED_FEEDBACK.maxFov, speedIntensity);
        if (Math.abs(camera.fov - targetFov) > 0.02) {
          camera.fov = THREE.MathUtils.damp(camera.fov, targetFov, 4.5, dt);
          camera.updateProjectionMatrix();
        }
        radialBlurPass.uniforms.uStrength.value = THREE.MathUtils.damp(
          radialBlurPass.uniforms.uStrength.value as number,
          speedIntensity * SPEED_FEEDBACK.maxBlur,
          6.0,
          dt
        );
        radialBlurPass.uniforms.uImpact.value = THREE.MathUtils.clamp(carState.impactShake / 0.85, 0, 1);

        sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
        sunLight.target.position.copy(_renderPos);

        // The spline uses a stage-distance scale; look ahead roughly two seconds in world space.
        const noteLead = THREE.MathUtils.clamp(carState.speedMs * 2 * STAGE_TOTAL_METERS / track.totalWorldLength, 0, 100);
        const activeNote = getActivePaceNote(carState.distanceM + noteLead);
        audio.triggerPaceNoteCue(activeNote.id, activeNote.callText);
        audio.update(
          carState.rpm,
          inputs.throttle,
          carState.speedMs,
          carState.slipFactor,
          carState.surface,
          true,
          activeSpec.redlineRpm
        );

        if (!stageFinishedFlag && carState.distanceM >= STAGE_TOTAL_METERS - 15) {
          stageFinishedFlag = true;
          if (bestTimeSec === null || elapsedSec < bestTimeSec) {
            bestTimeSec = elapsedSec;
            try {
              localStorage.setItem('a2h_best_time', bestTimeSec.toFixed(2));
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

        if (!stageFinishedFlag) {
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

        if (now - lastHudEmit >= 65) {
          lastHudEmit = now;
          callbacksRef.current.onTelemetry({
            speedKmh: Math.round(carState.speedMs * 3.6),
            rpm: Math.round(carState.rpm),
            redlineRpm: activeSpec.redlineRpm,
            gear: carState.gear,
            driftAngleDeg: Math.round(carState.driftAngleDeg),
            zone: carState.zone,
            zoneLabel: ZONE_LABELS[carState.zone],
            surface: carState.surface,
            surfaceLabel: SURFACE_LABELS[carState.surface],
            distanceM: Math.round(carState.distanceM),
            totalDistanceM: STAGE_TOTAL_METERS,
            elevationM: carState.elevationM,
            progress: THREE.MathUtils.clamp(carState.distanceM / STAGE_TOTAL_METERS, 0, 1),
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
            dt * replaySpeedRef.current,
            { track, grounded: true, ripple: world.addWaterRipple }
          );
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

        sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, totalTime, _atmosphere);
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
        playerHeadlights.headlightLeft.intensity = beamAlpha * 46;
        playerHeadlights.headlightRight.intensity = beamAlpha * 46;
        (playerHeadlights.headlightConeL.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;
        (playerHeadlights.headlightConeR.material as THREE.MeshBasicMaterial).opacity = beamAlpha * 0.16;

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
        radialBlurPass.uniforms.uStrength.value = 0;
        radialBlurPass.uniforms.uImpact.value = 0;

        sunLight.position.set(_renderPos.x + 68, _renderPos.y + 38, _renderPos.z - 52);
        sunLight.target.position.copy(_renderPos);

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
            totalDistanceM: STAGE_TOTAL_METERS,
            elevationM: carState.elevationM,
            progress: THREE.MathUtils.clamp(carState.distanceM / STAGE_TOTAL_METERS, 0, 1),
            mistLevel: mistFactor,
            atmosphereLabel: _atmosphere.tierLabel,
            surfaceLabel: SURFACE_LABELS[carState.surface],
            zoneLabel: ZONE_LABELS[carState.zone],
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
        radialBlurPass.uniforms.uStrength.value = 0;
        radialBlurPass.uniforms.uImpact.value = 0;
        audio.update(1100, 0, 0, 0, carState.surface, false);
      }

      skyDome.position.copy(camera.position);
      _carFwdUniform.set(-Math.sin(renderYawNow), 0, -Math.cos(renderYawNow));
      sampleAmatholeAtmosphere(carState.elevationM, carState.distanceM, totalTime, _atmosphere);
      skyMat.uniforms.uTime.value = totalTime;
      world.updateAtmosphere(
        totalTime,
        fog.density,
        0,
        _renderPos,
        _carFwdUniform,
        carState.speedMs,
        _atmosphere
      );
      fx.setAtmosphere(viewportHeight * pixelRatio, camera.fov, _skyBlend, fog.density);

      if (!contextLost && !renderer.getContext().isContextLost()) {
        if (!isSoftwareGl && !compiledScene) {
          compiledScene = true;
          renderer.compile(scene, camera);
        }
        if (composer) {
          composer.render();
        } else {
          renderer.render(scene, camera);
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
      renderPass?.dispose();
      radialBlurPass.dispose();
      outputPass?.dispose();
      composer?.dispose();
      playerHeadlights.dispose();
      audio.dispose();
      fx.dispose();
      skyGeo.dispose();
      skyMat.dispose();
      world.disposeEnvironment();
      world.dispose();
      disposeMaterials();
      envRT.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [touchInputsRef, glRestoreEpoch]);

  return <div ref={mountRef} className="w-full h-full relative bg-[#181412]" />;
}
