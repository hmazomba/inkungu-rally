import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-stagecutter-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/geo/hogsbackGpkgLoader.ts',
    'lib/geo/hogsbackNetworkData.ts',
    'lib/stage/stageCutter.ts',
    'lib/stage/RallyStageController.ts',
    '--outDir',
    build,
    '--target',
    'es2020',
    '--module',
    'commonjs',
    '--moduleResolution',
    'node',
    '--esModuleInterop',
    '--skipLibCheck',
    '--strict',
  ],
  { cwd: root, encoding: 'utf8' }
);
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

const { HOGSBACK_FREE_ROAM_NETWORK } = require(path.join(build, 'geo', 'hogsbackNetworkData.js'));
const { getCuratedHogsbackStages, sliceRallyStages } = require(path.join(build, 'stage', 'stageCutter.js'));
const { RallyStageController, createStageGhostMesh } = require(path.join(build, 'stage', 'RallyStageController.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function withMockCanvas(fn) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 512,
      height: 128,
      getContext: () => ({
        fillRect() {},
        fillText() {},
        fillStyle: '',
        font: '',
        textAlign: 'center',
        textBaseline: 'middle',
      }),
    }),
  };
  try {
    return fn();
  } finally {
    globalThis.document = prevDoc;
  }
}

test('getCuratedHogsbackStages produces deterministic tarmac, gravel, soil, endurance, and reverse cuts', () => {
  const a = getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK);
  const b = getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK);
  assert.ok(a.length >= 10, `expected >= 10 curated stages, got ${a.length}`);
  assert.deepEqual(
    a.map((s) => s.id),
    b.map((s) => s.id),
    'stage manifest must be deterministic'
  );

  const ids = new Set();
  const surfaces = new Set();
  const variants = new Set();
  for (const s of a) {
    assert.ok(!ids.has(s.id), `duplicate stage id: ${s.id}`);
    ids.add(s.id);
    surfaces.add(s.dominantSurface);
    variants.add(s.variant);
    assert.ok(s.lengthMeters >= 1500, `stage ${s.id} too short: ${s.lengthMeters}`);
    assert.ok(s.edges.length >= 1);
    assert.ok(s.splits.length >= 1);
    const mixSum = Object.values(s.surfaceMix).reduce((acc, v) => acc + (v ?? 0), 0);
    assert.ok(Math.abs(mixSum - 1) < 0.02, `expected surfaceMix sum ~1.0, got ${mixSum}`);
  }

  assert.ok(surfaces.has('asphalt'), 'missing asphalt stage');
  assert.ok(surfaces.has('gravel'), 'missing gravel stage');
  assert.ok(surfaces.has('soil'), 'missing soil stage');
  assert.ok(variants.has('reverse'), 'missing reverse stage variant');
  assert.ok(variants.has('full'), 'missing endurance/full stage variant');
});

test('sliceRallyStages reverse variant flips start/finish gates and swaps elevation gain/loss', () => {
  const cuts = sliceRallyStages(HOGSBACK_FREE_ROAM_NETWORK, {
    minLengthMeters: 1800,
    maxLengthMeters: 3600,
    targetSurface: 'asphalt',
    includeReverse: true,
    maxStages: 1,
  });
  assert.equal(cuts.length, 2);
  const fwd = cuts[0];
  const rev = cuts[1];
  assert.equal(rev.variant, 'reverse');
  assert.deepEqual(rev.startGate.position, fwd.finishGate.position);
  assert.deepEqual(rev.finishGate.position, fwd.startGate.position);
  assert.equal(rev.elevationGainMeters, fwd.elevationLossMeters);
  assert.equal(rev.elevationLossMeters, fwd.elevationGainMeters);
});

test('RallyStageController handles countdown, splits, wrong-way check, reset tangent, and PB ghost', () => {
  const prevStorage = globalThis.localStorage;
  const mem = new Map();
  globalThis.localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
  };

  try {
    const stage = getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK).find((s) => s.cornerCount >= 10);
    assert.ok(stage, 'expected a twisty curated stage');

    const ctrl = new RallyStageController(HOGSBACK_FREE_ROAM_NETWORK);
    const start = ctrl.start(stage);
    assert.ok(ctrl.samples.length >= 10);
    assert.ok(ctrl.paceNotes.length >= 2);
    assert.equal(ctrl.started, false);

    // Distance must be monotonically non-decreasing
    for (let i = 1; i < ctrl.samples.length; i++) {
      assert.ok(ctrl.samples[i].distance >= ctrl.samples[i - 1].distance);
    }

    // Countdown holds start for 3.0s
    ctrl.update(1.5, start.x, start.y, start.z, start.yaw, 0, 'brz');
    assert.equal(ctrl.started, false);
    ctrl.update(1.6, start.x, start.y, start.z, start.yaw, 0, 'brz');
    assert.equal(ctrl.started, true);

    // Wrong-way check triggers when heading opposite stage tangent at speed
    ctrl.update(0.1, start.x, start.y, start.z, start.yaw + Math.PI, 8.0, 'brz');
    assert.equal(ctrl.wrongWay, true);

    // Reset pose aligns forward tangent and clears wrong-way
    const pose = ctrl.getNearestResetPose(start.x, start.z);
    assert.equal(ctrl.wrongWay, false);
    assert.equal(pose.yaw, start.yaw);

    // Walk samples to finish to record splits + PB ghost
    let sawSplit = false;
    let finished = false;
    for (let i = 0; i < ctrl.samples.length; i++) {
      const s = ctrl.samples[i];
      const res = ctrl.update(0.25, s.x, s.y, s.z, s.yaw, 18.0, 'brz');
      if (res.newSplit) sawSplit = true;
      if (res.didFinish) {
        finished = true;
        break;
      }
    }
    assert.equal(sawSplit, true, 'expected at least one split gate trigger');
    assert.equal(finished, true, 'expected finish gate trigger');

    // Second run loads PB ghost & interpolates cleanly
    ctrl.start(stage);
    const ghostOut = { t: 0, x: 0, y: 0, z: 0, yaw: 0 };
    assert.equal(ctrl.sampleGhostAt(0.5, ghostOut), true);
    assert.ok(Number.isFinite(ghostOut.x) && Number.isFinite(ghostOut.z));

    // Gate arches build without errors & dispose cleanly
    withMockCanvas(() => {
      ctrl.rebuildGateArches();
      assert.ok(ctrl.archesGroup.children.length >= 2 + stage.splits.length);
      ctrl.disposeArches();
      assert.equal(ctrl.archesGroup.children.length, 0);
      const ghost = createStageGhostMesh();
      assert.equal(ghost.group.visible, false);
      ghost.dispose();
    });

    ctrl.dispose();
  } finally {
    globalThis.localStorage = prevStorage;
  }
});
