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
  '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--strict',
], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const { CAMERA_MODE_ORDER, getCameraModeLabel, getCameraViewTarget, getHoodAnchorOffset, getNextCameraMode } =
  require(path.join(buildDir, 'cameraModes.js'));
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

test('camera framing targets preserve Auto, Elevated and Chase behavior', () => {
  assert.equal(getCameraViewTarget('auto', 0.45), 0);
  assert.equal(getCameraViewTarget('auto', 0.4501), 1);
  assert.equal(getCameraViewTarget('elevated', 0), 0);
  assert.equal(getCameraViewTarget('elevated', 1), 0);
  assert.equal(getCameraViewTarget('chase', 0), 1);
  assert.equal(getCameraViewTarget('chase', 1), 1);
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
});
