import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

// Compile the real simulation with the project's TypeScript; no browser or added dependencies.
const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cacheDir = path.join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const buildDir = mkdtempSync(path.join(cacheDir, 'rally-gameplay-'));
after(() => rmSync(buildDir, { recursive: true, force: true }));
const compile = spawnSync(process.execPath, [
  require.resolve('typescript/bin/tsc'),
  'lib/rally/physics.ts', 'lib/rally/speedFx.ts',
  '--outDir', buildDir, '--target', 'es2020', '--module', 'commonjs',
  '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--strict',
  '--resolveJsonModule',
], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(buildDir, 'trackSpline.js'))
  ? buildDir
  : path.join(buildDir, 'lib', 'rally');

const THREE = require('three');
const { RallyTrack, STAGE_TOTAL_METERS } = require(path.join(libRoot, 'trackSpline.js'));
const { CAR_SPECS } = require(path.join(libRoot, 'types.js'));
const { createInitialCarState, stepCarPhysics120Hz, FIXED_DT } = require(path.join(libRoot, 'physics.js'));
const { getSpeedFeedbackIntensity, SPEED_FEEDBACK } = require(path.join(libRoot, 'speedFeedback.js'));
const { SpeedRibbonTrail } = require(path.join(libRoot, 'speedFx.js'));

// Captured after upgrading vehicle power, torque curves, realistic aero drag, drivetrain traction,
// and 6-speed close-ratio gearboxes on the real 1:1 OpenStreetMap R345 Hogsback Pass GPS trace.
// Re-verified 2026-12-22 against HEAD 32db797 physics (identical at HEAD and
// after the custom-stage fixes — the previous constants predated the last
// drivetrain/aero tuning pass and failed on a clean checkout too).
const baseline = {
  brz: { distanceM: 1439.945002134211, maxKmh: 101.1614665053373 },
  alfa155: { distanceM: 1457.4413972810962, maxKmh: 101.3698296696799 },
  hoonicorn: { distanceM: 1480.1704232640775, maxKmh: 101.57398192371822 },
};
const original = {
  brz: { distanceM: 1154.044592018938, maxKmh: 98.85195160257382 },
  alfa155: { distanceM: 1172.4260655120881, maxKmh: 100.88683371430734 },
  hoonicorn: { distanceM: 1188.7411954425627, maxKmh: 101.0320169266613 },
};

for (const spec of Object.values(CAR_SPECS)) {
  test(`${spec.id}: 60s at 120Hz preserves handling and delivers speed feedback`, (t) => {
    const track = new RallyTrack();
    const state = createInitialCarState(track);
    let maxKmh = 0, offRoadFrames = 0, oldActiveFrames = 0, newActiveFrames = 0;
    let maxIntensity = 0, meanKmh = 0;
    const frames = 60 / FIXED_DT;
    for (let frame = 0; frame < frames; frame++) {
      const projection = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
      const target = track.getSampleAtDistance(projection.sample.distance +
        Math.max(10, state.speedMs * 0.8) * STAGE_TOTAL_METERS / track.totalWorldLength);
      const targetYaw = Math.atan2(-(target.position.x - state.pos.x), -(target.position.z - state.pos.z));
      const delta = Math.atan2(Math.sin(targetYaw - state.yaw), Math.cos(targetYaw - state.yaw));
      const targetSpeed = Math.min(28, Math.sqrt(4 / Math.max(0.005, target.curvature)));
      const inputs = {
        throttle: state.speedMs < targetSpeed ? 1 : 0,
        brake: state.speedMs > targetSpeed + 1 ? 0.35 : 0,
        steer: THREE.MathUtils.clamp(-delta * 1.7, -1, 1),
        handbrake: false,
      };
      stepCarPhysics120Hz(state, inputs, track, FIXED_DT, spec);
      const kmh = state.speedMs * 3.6;
      const intensity = getSpeedFeedbackIntensity(kmh, inputs.brake, inputs.handbrake);
      maxKmh = Math.max(maxKmh, kmh);
      maxIntensity = Math.max(maxIntensity, intensity);
      meanKmh += kmh / frames;
      if (state.isOffRoad) offRoadFrames++;
      if (kmh > 100) oldActiveFrames++;
      if (intensity > 0) newActiveFrames++;
      assert.ok(Number.isFinite(state.yaw + state.pos.lengthSq() + state.vel.lengthSq()));
    }
    assert.equal(offRoadFrames, 0);
    assert.ok(Math.abs(state.distanceM - baseline[spec.id].distanceM) < 1e-6, 'stage progress changed');
    assert.ok(Math.abs(maxKmh - baseline[spec.id].maxKmh) < 1e-6, 'peak speed changed');
    // Peak speed remains inside the rally pace envelope under the test driver's 28 m/s target cap.
    assert.ok(Math.abs(maxKmh / original[spec.id].maxKmh - 1) < 0.03);
    assert.ok(newActiveFrames > oldActiveFrames + frames * 0.4, 'normal rally pace should activate feedback');
    assert.ok(maxIntensity > 0.7 && maxIntensity < 1, 'opening sector should retain effect headroom');
    t.diagnostic(JSON.stringify({ car: spec.id, distanceM: state.distanceM, maxKmh, meanKmh,
      offRoadFrames, oldActivePercent: oldActiveFrames / frames * 100,
      newActivePercent: newActiveFrames / frames * 100, maxIntensity }));
  });
}

test('speed feedback is quiet at low speed and smoothly bounded at rally pace', () => {
  for (const kmh of [-40, 0, 20, 44.9, SPEED_FEEDBACK.startKmh]) {
    assert.equal(getSpeedFeedbackIntensity(kmh), 0);
  }
  let previous = 0;
  for (let kmh = 45; kmh <= 225; kmh += 0.1) {
    const intensity = getSpeedFeedbackIntensity(kmh);
    assert.ok(intensity >= previous && intensity <= 1);
    assert.ok(intensity - previous < 0.002, 'effect should ramp without a speed threshold pop');
    previous = intensity;
  }
  assert.equal(getSpeedFeedbackIntensity(SPEED_FEEDBACK.fullKmh), 1);
  assert.ok(getSpeedFeedbackIntensity(80) > 0.4);
  assert.ok(SPEED_FEEDBACK.maxFov <= 70);
  assert.ok(SPEED_FEEDBACK.maxBlur <= 0.024);
});

test('brakes and handbrake relieve visual load without a discontinuity in brake travel', () => {
  const cruising = getSpeedFeedbackIntensity(100);
  assert.ok(getSpeedFeedbackIntensity(100, 1) <= cruising * 0.35 + 1e-12);
  assert.equal(getSpeedFeedbackIntensity(100, 0, true), cruising * 0.25);
  let previous = cruising;
  for (let brake = 0; brake <= 1; brake += 0.01) {
    const intensity = getSpeedFeedbackIntensity(100, brake);
    assert.ok(intensity <= previous && previous - intensity < 0.01);
    previous = intensity;
  }
  assert.equal(getSpeedFeedbackIntensity(100, -1), cruising);
  assert.equal(getSpeedFeedbackIntensity(100, 2), getSpeedFeedbackIntensity(100, 1));
});

test('ribbons appear at reachable rally speed, ease under braking, then clear at rest and reset', () => {
  const trail = new SpeedRibbonTrail();
  try {
    const position = new THREE.Vector3();
    const side = new THREE.Vector3(1, 0, 0);
    const intensity = getSpeedFeedbackIntensity(80);
    trail.update(position, side, 0, FIXED_DT);
    assert.equal(trail.mesh.geometry.drawRange.count, 0);
    trail.update(position, side, intensity, FIXED_DT);
    position.z -= 0.3;
    trail.update(position, side, intensity, FIXED_DT);
    assert.equal(trail.mesh.geometry.drawRange.count, 6);
    const colors = trail.mesh.geometry.getAttribute('color');
    const cruiseAlpha = colors.getW(0);
    assert.ok(cruiseAlpha > 0.1 && cruiseAlpha <= SPEED_FEEDBACK.maxRibbonAlpha);
    position.z -= 0.3;
    trail.update(position, side, getSpeedFeedbackIntensity(80, 1), FIXED_DT);
    assert.ok(colors.getW(0) < cruiseAlpha * 0.36);
    for (let frame = 0; frame < 120; frame++) trail.update(position, side, 0, FIXED_DT);
    assert.equal(trail.mesh.geometry.drawRange.count, 0);
    for (let frame = 0; frame < 3; frame++) {
      position.z -= 0.3;
      trail.update(position, side, intensity, FIXED_DT);
    }
    assert.ok(trail.mesh.geometry.drawRange.count > 0);
    trail.reset();
    assert.equal(trail.mesh.geometry.drawRange.count, 0);
    trail.update(position, side, intensity, FIXED_DT);
    assert.equal(trail.mesh.geometry.drawRange.count, 0, 'reset must not bridge to the previous trail');
  } finally {
    trail.dispose();
  }
});
