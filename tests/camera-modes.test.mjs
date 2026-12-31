import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cacheDir = path.join(root, 'node_modules', '.cache');
mkdirSync(cacheDir, { recursive: true });
const buildDir = mkdtempSync(path.join(cacheDir, 'rally-camera-modes-'));
const compile = spawnSync(process.execPath, [
  require.resolve('typescript/bin/tsc'), 'lib/rally/cameraModes.ts',
  '--outDir', buildDir, '--target', 'es2020', '--module', 'commonjs',
  '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--strict',
], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const {
  CAMERA_MODE_ORDER,
  HOOD_TRANSITION_DURATION_SEC,
  easeCameraBlend,
  getCameraModeLabel,
  getCameraTransitionLift,
  getCameraViewTarget,
  getHoodAnchorOffset,
  getNextCameraMode,
  stepHoodBlend,
} = require(path.join(buildDir, 'cameraModes.js'));
after(() => rmSync(buildDir, { recursive: true, force: true }));

test('camera modes cycle once in order and wrap to auto', () => {
  assert.deepEqual(CAMERA_MODE_ORDER, ['auto', 'elevated', 'chase', 'hood']);
  assert.equal(new Set(CAMERA_MODE_ORDER).size, CAMERA_MODE_ORDER.length);

  const visited = [CAMERA_MODE_ORDER[0]];
  let mode = CAMERA_MODE_ORDER[0];
  for (let i = 0; i < CAMERA_MODE_ORDER.length; i++) {
    mode = getNextCameraMode(mode);
    visited.push(mode);
  }

  assert.deepEqual(visited, ['auto', 'elevated', 'chase', 'hood', 'auto']);
});

test('mode label tracks the selected mode, including Auto', () => {
  assert.deepEqual(CAMERA_MODE_ORDER.map(getCameraModeLabel), ['Auto', 'Elevated', 'Chase', 'Hood']);
});

test('camera framing targets preserve Auto, Elevated and Chase behavior and anchor Hood to Chase', () => {
  assert.equal(getCameraViewTarget('auto', 0.45), 0);
  assert.equal(getCameraViewTarget('auto', 0.4501), 1);
  assert.equal(getCameraViewTarget('elevated', 0), 0);
  assert.equal(getCameraViewTarget('elevated', 1), 0);
  assert.equal(getCameraViewTarget('chase', 0), 1);
  assert.equal(getCameraViewTarget('chase', 1), 1);
  assert.equal(getCameraViewTarget('hood', 0), 1);
  assert.equal(getCameraViewTarget('hood', 1), 1);
});

test('hood camera anchor clears the body and advances toward the road for each car scale', () => {
  const cars = [
    { length: 4.25, height: 1.45 }, // BRZ
    { length: 4.45, height: 1.55 }, // Alfa 155
    { length: 4.55, height: 1.8 }, // Hoonicorn
  ];

  for (const { length, height } of cars) {
    const bounds = { minY: 0, maxY: height, minZ: -length / 2, maxZ: length / 2 };
    const offset = getHoodAnchorOffset(bounds, 1);
    assert.ok(offset.y > height * 0.75, `camera should clear the body at height ${height}`);
    assert.ok(offset.z < -length * 0.3, `camera should sit over the front third at length ${length}`);
  }
});

test('C and the on-screen control both invoke the shared camera cycle and display its selection', () => {
  const gameShell = readFileSync(path.join(root, 'components', 'GameShell.tsx'), 'utf8');
  const viewport = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');
  const hud = readFileSync(path.join(root, 'components', 'RallyHud.tsx'), 'utf8');

  assert.match(gameShell, /setCameraMode\(getNextCameraMode\)/);
  assert.equal([...gameShell.matchAll(/onCycleCamera=\{handleCycleCamera\}/g)].length, 2);
  assert.match(viewport, /code === 'KeyC' && phaseRef\.current === 'playing'\)\s*\{\s*callbacksRef\.current\.onCycleCamera\(\);/);
  assert.match(hud, /onClick=\{onCycleCamera\}/);
  assert.match(hud, /getCameraModeLabel\(telemetry\.cameraMode\)/);
  assert.doesNotMatch(hud, /telemetry\.activeCameraView/);
  assert.match(viewport, /activeCameraView: hoodMode \? 'hood'/);
});

test('selected vehicle hood anchor is model-specific and follows the bodyshell attitude', () => {
  const vehicles = readFileSync(path.join(root, 'lib', 'rally', 'vehicles.ts'), 'utf8');
  const viewport = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');

  assert.match(vehicles, /getHoodAnchorOffset\(\{[\s\S]*?minY: box\.min\.y[\s\S]*?maxY: box\.max\.y[\s\S]*?minZ: box\.min\.z[\s\S]*?maxZ: box\.max\.z[\s\S]*?\}, scaleFactor\)/);
  assert.match(vehicles, /hoodAnchor: THREE\.Object3D/);
  assert.match(viewport, /activePlayerRig\.hoodAnchor\.getWorldPosition\(camera\.position\)/);
  assert.match(viewport, /activePlayerRig\.root\.updateMatrixWorld\(true\)/);
  assert.match(viewport, /isHoodCameraMode\(desiredMode\)/);
  assert.match(viewport, /stepHoodBlend\(hoodBlend/);
  assert.match(viewport, /easeCameraBlend\(hoodBlend\)/);
  assert.match(viewport, /_camBlendPos\.lerpVectors\(_camCurrentPos, _hoodPos, hoodEased\)/);
  assert.match(viewport, /_camBlendLook\.lerpVectors\(_camCurrentLook, _hoodLook, hoodEased\)/);
  assert.doesNotMatch(viewport, /camera\.position\.clone\(\)/);
});

test('hood camera blend smoothly interpolates between chase and onboard across frame rates', () => {
  for (const fps of [30, 60, 120]) {
    const dt = 1 / fps;
    let blend = 0;
    let prevEased = 0;
    const stepsHalf = Math.floor((HOOD_TRANSITION_DURATION_SEC * 0.5) * fps);

    for (let i = 0; i < stepsHalf; i++) {
      blend = stepHoodBlend(blend, true, dt);
      const eased = easeCameraBlend(blend);
      assert.ok(eased > prevEased, `blend must advance monotonically at ${fps}Hz`);
      assert.ok(eased < 1, `blend must not overshoot before completion at ${fps}Hz`);
      prevEased = eased;
    }

    const midEased = easeCameraBlend(blend);
    assert.ok(midEased > 0.35 && midEased < 0.65, `midpoint eased=${midEased} at ${fps}Hz`);

    for (let i = 0; i < fps; i++) {
      blend = stepHoodBlend(blend, true, dt);
    }
    assert.equal(blend, 1);
    assert.equal(easeCameraBlend(blend), 1);

    let exitPrev = 1;
    for (let i = 0; i < stepsHalf; i++) {
      blend = stepHoodBlend(blend, false, dt);
      const eased = easeCameraBlend(blend);
      assert.ok(eased < exitPrev, `exit blend must decrease monotonically at ${fps}Hz`);
      exitPrev = eased;
    }

    for (let i = 0; i < fps; i++) {
      blend = stepHoodBlend(blend, false, dt);
    }
    assert.equal(blend, 0);
    assert.equal(easeCameraBlend(blend), 0);
  }

  assert.equal(getCameraTransitionLift(0), 0);
  assert.ok(getCameraTransitionLift(0.5) > 0.5);
  assert.ok(Math.abs(getCameraTransitionLift(1)) < 1e-12);
});
