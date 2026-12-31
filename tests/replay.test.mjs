import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-replay-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/replay.ts',
    'lib/rally/physics.ts',
    '--outDir',
    build,
    '--target',
    'es2020',
    '--module',
    'commonjs',
    '--moduleResolution',
    'node',
    '--esModuleInterop',
    '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions',
    '--strict',
    '--resolveJsonModule',
  ],
  { cwd: root, encoding: 'utf8' }
);
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(build, 'trackSpline.js'))
  ? build
  : path.join(build, 'lib', 'rally');

const THREE = require('three');
const { RallyTrack } = require(path.join(libRoot, 'trackSpline.js'));
const { CAR_SPECS } = require(path.join(libRoot, 'types.js'));
const { createInitialCarState, stepCarPhysics120Hz, FIXED_DT } = require(path.join(libRoot, 'physics.js'));
const {
  REPLAY_SAMPLE_DT,
  REPLAY_STRIDE,
  REPLAY_VERSION,
  ReplayRecorder,
  computeReplayCameraPose,
  createEmptyReplaySample,
  getNextReplayCameraAngle,
  isValidReplay,
  resolveReplayShot,
  sampleReplayAt,
} = require(path.join(libRoot, 'replay.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

test('ReplayRecorder records fixed-interval telemetry and rejects short runs', () => {
  const track = new RallyTrack();
  const state = createInitialCarState(track);
  const recorder = new ReplayRecorder();

  recorder.start('brz');
  recorder.record(0.1, state, { throttle: 1, brake: 0, steer: 0, handbrake: false });
  assert.equal(recorder.finalize(0.2, 10, state, { throttle: 0, brake: 0, steer: 0, handbrake: false }), null);

  recorder.start('alfa155');
  for (let i = 0; i < 600; i++) {
    const inputs = { throttle: 1, brake: 0, steer: 0, handbrake: false };
    stepCarPhysics120Hz(state, inputs, track, FIXED_DT, CAR_SPECS.alfa155);
    recorder.record(i * FIXED_DT, state, inputs);
  }
  const recording = recorder.finalize(600 * FIXED_DT, state.topSpeedKmh, state, {
    throttle: 1,
    brake: 0,
    steer: 0,
    handbrake: false,
  });

  assert.ok(recording);
  assert.equal(recording.version, REPLAY_VERSION);
  assert.equal(recording.vehicleId, 'alfa155');
  assert.equal(recording.stride, REPLAY_STRIDE);
  assert.equal(isValidReplay(recording), true);
  assert.ok(recording.data.length / REPLAY_STRIDE >= Math.floor(5 / REPLAY_SAMPLE_DT) - 1);
  assert.equal(isValidReplay({ ...recording, version: 999 }), false);
  assert.equal(isValidReplay({ ...recording, data: [1, 2, 3] }), false);
});

test('sampleReplayAt interpolates smoothly across ±PI yaw wraparound', () => {
  const data = [];
  const push = (t, x, y, z, yaw, speed) => {
    data.push(t, x, y, z, yaw, 0, 0, 0, t * 10, speed, 5000, 3, 0.2, 1, t * 20);
  };
  push(0, 0, 2, 0, Math.PI - 0.1, 20);
  push(1, 10, 4, -10, -Math.PI + 0.1, 30);
  push(2, 20, 6, -20, -Math.PI + 0.2, 40);
  push(3, 30, 8, -30, -Math.PI + 0.3, 50);
  push(4, 40, 10, -40, -Math.PI + 0.4, 60);

  const recording = {
    version: REPLAY_VERSION,
    vehicleId: 'hoonicorn',
    totalTimeSec: 4,
    topSpeedKmh: 216,
    distanceM: 80,
    recordedAt: 1,
    sampleDt: 1,
    stride: REPLAY_STRIDE,
    data,
  };

  const out = createEmptyReplaySample();
  sampleReplayAt(recording, 0.5, out);
  assert.ok(Math.abs(out.x - 5) < 1e-6);
  assert.ok(Math.abs(out.speedMs - 25) < 1e-6);
  // Halfway across +0.2 rad crossing PI should sit right at PI / -PI, not near 0.
  assert.ok(Math.abs(Math.abs(out.yaw) - Math.PI) < 0.02, `unexpected wrapped yaw: ${out.yaw}`);
});

test('cinematic replay camera director produces grounded, finite poses along the real R345 stage', () => {
  const track = new RallyTrack();
  const sample = createEmptyReplaySample();
  const anchor = { shotId: -1, x: 0, y: 0, z: 0 };
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();

  for (const distM of [120, 950, 1650, 3050, 4800]) {
    const s = track.getSampleAtDistance(distM);
    sample.t = distM / 20;
    sample.x = s.position.x;
    sample.y = s.position.y + 0.12;
    sample.z = s.position.z;
    sample.yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
    sample.speedMs = 28;
    sample.distanceM = distM;

    const dir = resolveReplayShot('director', sample.t, sample, track);
    assert.ok(['trackside', 'heli', 'low'].includes(dir.shot));

    for (const shot of ['trackside', 'heli', 'low']) {
      anchor.shotId = -1;
      const fov = computeReplayCameraPose(shot, 1, sample.t, sample, track, anchor, pos, look);
      assert.ok(Number.isFinite(pos.x + pos.y + pos.z + look.x + look.y + look.z + fov));
      assert.ok(fov >= 30 && fov <= 70);
      const groundY = track.getTerrainHeight(pos.x, pos.z, false).height;
      assert.ok(pos.y > groundY + 0.5, `${shot} camera clipped below ground at ${distM}m`);
    }
  }

  assert.equal(getNextReplayCameraAngle('director'), 'trackside');
  assert.equal(getNextReplayCameraAngle('hood'), 'director');
});

test('ReplayOverlay follows clean WebGL HUD rules and GameShell mounts replay controls', () => {
  const overlaySrc = readFileSync(path.join(root, 'components', 'ReplayOverlay.tsx'), 'utf8');
  const shellSrc = readFileSync(path.join(root, 'components', 'GameShell.tsx'), 'utf8');
  const viewportSrc = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');

  assert.equal(overlaySrc.includes('backdrop-blur'), false);
  assert.equal(overlaySrc.includes('animate-pulse'), false);
  assert.equal(shellSrc.includes('ReplayOverlay'), true);
  assert.equal(shellSrc.includes('saveBestReplay'), true);
  assert.equal(viewportSrc.includes('ReplayRecorder'), true);
  assert.equal(viewportSrc.includes('computeReplayCameraPose'), true);
});
