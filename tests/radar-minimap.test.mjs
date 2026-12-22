import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RallyTrack } from '../lib/rally/trackSpline.ts';
import { KatbergTrack, KATBERG_SPLIT_DISTANCES_M } from '../lib/rally/stages/katbergTimberRun.ts';
import {
  buildStageRadarData,
  computeRadarViewRadiusM,
  projectNorthToRadar,
  projectWorldToRadar,
  RADAR_SURFACE_COLORS,
} from '../lib/rally/radarMinimap.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

test('heading-up radar projection maps live XZ forward to UP and rightVec=(-fz,fx) to RIGHT', () => {
  const out = { x: 0, y: 0 };
  const anchorX = 84;
  const anchorY = 168 * 0.68;
  const scale = 1.0;

  // Facing North (0, -1): ahead is -Z, right is +X
  projectWorldToRadar(0, -50, 0, 0, 0, -1, anchorX, anchorY, scale, out);
  assert.ok(Math.abs(out.x - anchorX) < 1e-6);
  assert.ok(Math.abs(out.y - (anchorY - 50)) < 1e-6);

  projectWorldToRadar(30, 0, 0, 0, 0, -1, anchorX, anchorY, scale, out);
  assert.ok(Math.abs(out.x - (anchorX + 30)) < 1e-6);
  assert.ok(Math.abs(out.y - anchorY) < 1e-6);

  // Facing East (1, 0): rightVec = (0, 1) (South)
  projectWorldToRadar(40, 0, 0, 0, 1, 0, anchorX, anchorY, scale, out);
  assert.ok(Math.abs(out.x - anchorX) < 1e-6);
  assert.ok(Math.abs(out.y - (anchorY - 40)) < 1e-6);

  projectWorldToRadar(0, 20, 0, 0, 1, 0, anchorX, anchorY, scale, out);
  assert.ok(Math.abs(out.x - (anchorX + 20)) < 1e-6);
  assert.ok(Math.abs(out.y - anchorY) < 1e-6);

  // North badge projection: nForward = -fz, nRight = -fx
  const n = { right: 0, forward: 0 };
  projectNorthToRadar(0, -1, n); // facing North -> badge straight up
  assert.ok(Math.abs(n.forward - 1) < 1e-9);
  assert.ok(Math.abs(n.right - 0) < 1e-9);

  projectNorthToRadar(1, 0, n); // facing East -> North is left
  assert.ok(Math.abs(n.forward - 0) < 1e-9);
  assert.ok(Math.abs(n.right - -1) < 1e-9);
});

test('speed zoom lerps cleanly from 95m at 0 km/h to 175m at 160+ km/h', () => {
  assert.equal(computeRadarViewRadiusM(0), 95);
  assert.equal(computeRadarViewRadiusM(80), 135);
  assert.equal(computeRadarViewRadiusM(160), 175);
  assert.equal(computeRadarViewRadiusM(240), 175);
  assert.equal(computeRadarViewRadiusM(-10), 95);
});

test('buildStageRadarData builds flat typed buffers for R345 and Katberg with split markers', () => {
  const r345 = buildStageRadarData(new RallyTrack(), [1300, 2600, 3900]);
  assert.equal(r345.primary.xs instanceof Float32Array, true);
  assert.equal(r345.primary.zs instanceof Float32Array, true);
  assert.equal(r345.primary.surfaces instanceof Uint8Array, true);
  assert.ok(r345.primary.xs.length > 500);
  assert.equal(r345.splits.length, 3);

  const katberg = buildStageRadarData(new KatbergTrack(false), KATBERG_SPLIT_DISTANCES_M);
  assert.ok(katberg.primary.xs.length > 1000);
  assert.equal(katberg.splits.length, 3);
  assert.equal(katberg.totalDistanceM, 4800);

  assert.equal(RADAR_SURFACE_COLORS[0], '#9aa3ab');
  assert.equal(RADAR_SURFACE_COLORS[1], '#d4a84f');
  assert.equal(RADAR_SURFACE_COLORS[2], '#b87a4b');
  assert.equal(RADAR_SURFACE_COLORS[3], '#5a7a76');
});

test('RallyViewport drives RadarMinimapRenderer directly from live rig forward vector without React re-renders', () => {
  const vpSrc = readFileSync(path.join(root, 'components', 'RallyViewport.tsx'), 'utf8');
  const radarSrc = readFileSync(path.join(root, 'lib', 'rally', 'radarMinimap.ts'), 'utf8');
  const compSrc = readFileSync(path.join(root, 'components', 'RadarMiniMap.tsx'), 'utf8');

  assert.equal(vpSrc.includes('activePlayerRig.root.getWorldQuaternion(_radarQuat)'), true);
  assert.equal(vpSrc.includes('_radarFwd.set(0, 0, -1).applyQuaternion(_radarQuat)'), true);
  assert.equal(vpSrc.includes('radarRenderer.render(radarCanvas, _radarInput)'), true);
  assert.equal(radarSrc.includes("globalCompositeOperation = 'destination-in'"), true);
  assert.equal(radarSrc.includes("lineCap = 'round'"), true);
  assert.equal(radarSrc.includes("lineJoin = 'round'"), true);
  assert.equal(compSrc.includes('168px'), true);
});
