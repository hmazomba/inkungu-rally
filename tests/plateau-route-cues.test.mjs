import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'plateau-route-cues-'));
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(build, 'trackSpline.js')) ? build : path.join(build, 'lib', 'rally');
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/worldBuilder.ts', '--outDir', build, '--target', 'es2020', '--module', 'commonjs',
  '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--strict', '--resolveJsonModule'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

const THREE = require('three');
const { PACE_NOTES, RallyTrack } = require(path.join(libRoot, 'trackSpline.js'));
const { buildPlateauRouteCues, buildRallyWorld, PLATEAU_ROUTE_CUE_CLEARANCE_RADIUS_M } = require(path.join(libRoot, 'worldBuilder.js'));
after(() => rmSync(build, { recursive: true, force: true }));

function makeWorld(track) {
  const material = new THREE.MeshStandardMaterial();
  const materials = new Proxy({}, { get: () => material });
  const texture = new THREE.Texture();
  const textures = new Proxy({}, { get: () => texture });
  const previousDocument = globalThis.document;
  const ctx2d = () => ({
    createLinearGradient: () => ({ addColorStop() {} }), fillRect() {},
    fillText() {}, measureText: () => ({ width: 0 }),
    beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, fill() {}, stroke() {},
    arc() {}, save() {}, restore() {}, translate() {}, rotate() {}, scale() {},
    clearRect() {}, strokeRect() {}, setTransform() {}, drawImage() {},
    quadraticCurveTo() {}, bezierCurveTo() {}, setLineDash() {}, clip() {}, rect() {}, ellipse() {},
  });
  globalThis.document = { createElement: () => ({ getContext: () => ctx2d() }) };
  try {
    const world = buildRallyWorld(track, materials, materials, textures);
    return { world, dispose() { world.dispose(); material.dispose(); texture.dispose(); } };
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

test('plateau cue positions repeat and cover all four fixed route bands', () => {
  const track = new RallyTrack();
  const first = buildPlateauRouteCues(track);
  const second = buildPlateauRouteCues(track);
  assert.deepEqual(first, second);
  assert.equal(first.length, 4, 'one cue should cover each plateau quarter');

  const bandAt = (distanceM) => Math.min(3, Math.floor((distanceM - 2200) / 750));
  assert.deepEqual(first.map((cue) => bandAt(cue.distanceM)), [0, 1, 2, 3]);
  for (const cue of first) {
    const sample = track.getSampleAtDistance(cue.distanceM);
    const before = track.getSampleAtDistance(cue.distanceM - 12).tangent;
    const after = track.getSampleAtDistance(cue.distanceM + 12).tangent;
    const signedTurn = before.x * after.z - before.z * after.x;
    assert.equal(sample.zone, 'plateau');
    assert.ok(sample.curvature > 0.003, `${cue.distanceM}m should be a meaningful bend`);
    assert.equal(cue.turnSign, Math.sign(signedTurn));
    assert.equal(cue.outsideSign, -cue.turnSign, 'cue belongs on the outside of its bend');
  }
});

test('plateau route cues sit on terrain beyond every drivable road branch', () => {
  const track = new RallyTrack();
  const cues = buildPlateauRouteCues(track);
  assert.equal(cues.length, 4);
  for (const cue of cues) {
    const sample = track.getSampleAtDistance(cue.distanceM);
    const lateral = (cue.x - sample.position.x) * sample.right.x + (cue.z - sample.position.z) * sample.right.z;
    assert.ok(lateral * cue.outsideSign > sample.width * 0.5 + 2.4, `${cue.distanceM}m cue should clear the road shoulder`);
    assert.ok(track.isRoadsidePositionClear(cue.x, cue.z, PLATEAU_ROUTE_CUE_CLEARANCE_RADIUS_M, 0.75),
      `${cue.distanceM}m cue intersects the road corridor or another branch`);
    assert.equal(cue.groundY, track.getTerrainHeight(cue.x, cue.z).height,
      `${cue.distanceM}m cue must be placed on the terrain surface`);
  }
});

test('plateau left/right pace notes agree with their local spline turns', () => {
  const track = new RallyTrack();
  const expected = new Map([
    ['pn_plateau_hairpin', { direction: 'hairpin-right', turnSign: 1 }],
    ['pn_plateau_saddle', { direction: 'left', turnSign: -1 }],
    ['pn_summit_shelf', { direction: 'left', turnSign: -1 }],
  ]);
  for (const note of PACE_NOTES.filter((item) => expected.has(item.id))) {
    const check = expected.get(note.id);
    const before = track.getSampleAtDistance(note.triggerDist - 12).tangent;
    const after = track.getSampleAtDistance(note.triggerDist + 12).tangent;
    const turnSign = Math.sign(before.x * after.z - before.z * after.x);
    assert.equal(note.direction, check.direction, note.id);
    assert.equal(turnSign, check.turnSign, `${note.id} should describe the spline turn at ${note.triggerDist}m`);
  }
});

test('rendered cues match the deterministic placements and stay outside collision systems', () => {
  const track = new RallyTrack();
  const expected = buildPlateauRouteCues(track);
  const scene = makeWorld(track);
  try {
    const cueRoot = scene.world.root.getObjectByName('PlateauRouteCues');
    assert.ok(cueRoot);
    scene.world.root.updateMatrixWorld(true);
    assert.equal(cueRoot.children.length, expected.length);
    for (let i = 0; i < expected.length; i++) {
      const node = cueRoot.children[i];
      const cue = expected[i];
      const sample = track.getSampleAtDistance(cue.distanceM);
      const board = node.children.find((child) => child.geometry?.parameters?.width === 1.1);
      assert.ok(board, 'each route cue should render its chevron board');
      assert.equal(node.userData.plateauRouteCue.distanceM, cue.distanceM);
      assert.ok(node.position.distanceTo(new THREE.Vector3(cue.x, cue.groundY, cue.z)) < 1e-9);
      const facing = new THREE.Vector3(0, 0, 1).transformDirection(board.matrixWorld);
      const incoming = sample.tangent.clone().setY(0).normalize().negate();
      const arrow = new THREE.Vector3(1, 0, 0).transformDirection(board.matrixWorld);
      assert.ok(facing.dot(incoming) > 0.999, 'board should face approaching drivers');
      assert.ok(arrow.dot(sample.right) * cue.turnSign > 0.999, 'visible arrow should follow the bend');
      assert.equal(scene.world.barriers.barriers.some((barrier) => barrier.mesh === node), false,
        'visual cues must not join the destructible barrier system');
    }
  } finally { scene.dispose(); }
});
