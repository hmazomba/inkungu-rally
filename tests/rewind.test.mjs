import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import ts from 'typescript';
import * as THREE from 'three';

const root = process.cwd();
const require = createRequire(import.meta.url);
const cache = new Map();

function loadTs(rel) {
  const filename = path.resolve(root, rel);
  if (cache.has(filename)) return cache.get(filename);
  const src = fs.readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  cache.set(filename, mod.exports);
  const localRequire = (spec) => {
    if (spec === 'three') return THREE;
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const target = path.resolve(path.dirname(filename), spec + (spec.endsWith('.ts') ? '' : '.ts'));
      return loadTs(path.relative(root, target));
    }
    return require(spec);
  };
  vm.runInNewContext(
    `(function(require, module, exports){${outputText}})`,
    { Math, Number, Object, Array, Float32Array, Map, Set, Date, window: undefined, console }
  )(localRequire, mod, mod.exports);
  return mod.exports;
}

const { RewindBuffer, createEmptyRewindFrame } = loadTs('lib/rally/rewind.ts');
const { RallyTrack } = loadTs('lib/rally/trackSpline.ts');
const { createInitialCarState } = loadTs('lib/rally/physics.ts');
const { ReplayRecorder } = loadTs('lib/rally/replay.ts');
const { DestructibleBarrierSystem } = loadTs('lib/rally/barriers.ts');

test('RewindBuffer wraps around at max capacity and interpolates ±PI yaw smoothly', () => {
  const track = new RallyTrack();
  const state = createInitialCarState(track);
  const camPos = new THREE.Vector3(0, 5, 10);
  const camLook = new THREE.Vector3(0, 1, 0);
  const inputs = { throttle: 1, brake: 0, steer: 0, handbrake: false };
  const buf = new RewindBuffer(10);

  for (let i = 0; i < 15; i++) {
    state.pos.set(i, 2, -i);
    state.vel.set(0, 0, -10 - i);
    state.yaw = i < 7 ? Math.PI - 0.1 : -Math.PI + 0.1;
    state.distanceM = i * 5;
    camPos.set(i, 5, 10 - i);
    camLook.set(i, 1, -i);
    buf.record(i * 0.1, 0.1, state, camPos, camLook, 0.5, 0, 58 + i, inputs, true);
  }

  assert.equal(buf.getCount(), 10);
  assert.ok(Math.abs(buf.getOldestElapsed() - 0.5) < 1e-6);
  assert.ok(Math.abs(buf.getNewestElapsed() - 1.4) < 1e-6);
  assert.ok(Math.abs(buf.getAvailableSeconds() - 0.9) < 1e-6);

  // Interpolate across the ±PI seam between sample i=6 (0.6s) and i=7 (0.7s)
  const out = createEmptyRewindFrame();
  assert.equal(buf.sampleAt(0.65, out), true);
  assert.ok(Math.abs(out.posX - 6.5) < 1e-5);
  assert.ok(Math.abs(out.velZ - -16.5) < 1e-5);
  // Shortest arc across ±PI lands at ±PI, never 0
  assert.ok(Math.abs(Math.abs(out.yaw) - Math.PI) < 0.02);

  // Apply to live state and ensure prevPos/prevYaw stay synchronized
  buf.applyToState(out, state, camPos, camLook);
  assert.ok(Math.abs(state.pos.x - 6.5) < 1e-5);
  assert.ok(Math.abs(state.prevPos.x - 6.5) < 1e-5);
  assert.equal(state.impactShake, 0);
  assert.equal(state.hitstopTimer, 0);
  assert.ok(Math.abs(camPos.x - 6.5) < 1e-5);

  // Truncating drops newer entries cleanly
  buf.truncateAfter(0.8);
  assert.equal(buf.getCount(), 4); // 0.5, 0.6, 0.7, 0.8
  assert.ok(Math.abs(buf.getNewestElapsed() - 0.8) < 1e-6);
});

test('ReplayRecorder.truncateAfter removes samples after rewound timestamp', () => {
  const track = new RallyTrack();
  const state = createInitialCarState(track);
  const recorder = new ReplayRecorder();
  const inputs = { throttle: 1, brake: 0, steer: 0, handbrake: false };

  recorder.start('brz');
  for (let i = 0; i <= 30; i++) {
    state.distanceM = i * 2;
    recorder.record(i * 0.1, state, inputs);
  }
  const before = recorder.getSampleCount();
  assert.ok(before >= 20);

  recorder.truncateAfter(1.0);
  const after = recorder.getSampleCount();
  assert.ok(after < before);
  const finalized = recorder.finalize(1.2, 80, state, inputs);
  assert.ok(finalized);
  const lastT = finalized.data[finalized.data.length - finalized.stride];
  assert.ok(Math.abs(lastT - 1.2) < 1e-3);
});

test('DestructibleBarrierSystem.restoreAfter restores only barriers broken after target time', () => {
  const sys = new DestructibleBarrierSystem();
  const meshA = new THREE.Object3D();
  meshA.position.set(0, 0, 0);
  const meshB = new THREE.Object3D();
  meshB.position.set(0, 0, -5);
  sys.register(12, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), meshA, 1.5);
  sys.register(17, new THREE.Vector3(0, 0, -5), new THREE.Vector3(1, 0, 0), meshB, 1.5);

  const vel = new THREE.Vector3(0, 0, -20);
  sys.update(0.016, new THREE.Vector3(0, 0, 0), vel, 12, undefined, 0, -1, 0.9, 2.0, 2.0);
  sys.update(0.016, new THREE.Vector3(0, 0, -5), vel, 17, undefined, 0, -1, 0.9, 2.0, 5.0);

  assert.equal(sys.getAll()[0].broken, true);
  assert.equal(sys.getAll()[1].broken, true);

  sys.restoreAfter(3.5);
  assert.equal(sys.getAll()[0].broken, true); // broken at 2.0s stays broken
  assert.equal(sys.getAll()[1].broken, false); // broken at 5.0s restored
  assert.equal(meshB.visible, true);
  assert.equal(meshB.position.z, -5);
});
