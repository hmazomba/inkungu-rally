import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-objectives-'));
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(build, 'trackSpline.js')) ? build : path.join(build, 'lib', 'rally');
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/physics.ts', 'lib/rally/worldBuilder.ts', '--outDir', build,
  '--target', 'es2020', '--module', 'commonjs', '--moduleResolution', 'node',
  '--esModuleInterop', '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--strict', '--resolveJsonModule'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const THREE = require('three');
const { RallyTrack, SAWMILL_CENTER, SAWMILL_ENTRY_DISTANCE, SAWMILL_EXIT_DISTANCE, STAGE_TOTAL_METERS } = require(path.join(libRoot, 'trackSpline.js'));
const { CAR_SPECS } = require(path.join(libRoot, 'types.js'));
const { createInitialCarState, stepCarPhysics120Hz, FIXED_DT } = require(path.join(libRoot, 'physics.js'));
const { buildRallyWorld } = require(path.join(libRoot, 'worldBuilder.js'));
const metrics = {};
after(() => {
  rmSync(build, { recursive: true, force: true });
  if (process.env.RALLY_METRICS_PATH) writeFileSync(process.env.RALLY_METRICS_PATH, JSON.stringify(metrics, null, 2) + '\n');
});

// No renderer is required: only the decorative sunbeam canvas is stubbed.
// All road geometry, instance transforms, barriers and solid colliders are real.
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

function flatTrack(surface = 'dry_clay', arena = false) {
  const track = new RallyTrack();
  const original = track.getSampleAtDistance(75);
  const sample = { ...original, surface, distance: surface === 'pine_needles' ? 1450 : 75,
    position: new THREE.Vector3(0, arena ? SAWMILL_CENTER.y : 0, 0),
    tangent: new THREE.Vector3(0, 0, -1), right: new THREE.Vector3(1, 0, 0), width: 10000 };
  track.projectXZ = () => ({ index: 10, sample, lateral: 0, distSq: 0, inSawmillArena: arena });
  track.getLocalWater = () => ({ coverage: 0, depth: 0 });
  return track;
}

function initialAt(track, position, speed = 0) {
  const state = createInitialCarState(track);
  state.pos.copy(position); state.prevPos.copy(position);
  state.yaw = state.prevYaw = 0;
  state.vel.set(0, 0, -speed); state.speedMs = speed;
  return state;
}

for (const spec of Object.values(CAR_SPECS)) {
  test(`${spec.id}: steering preserves momentum and handbrake creates controllable slip`, (t) => {
    const run = (surface, handbrake) => {
      const track = flatTrack(surface);
      const state = initialAt(track, new THREE.Vector3(0, 0.112, 0));
      let peak = 0;
      for (let tick = 0; tick < 6.5 / FIXED_DT; tick++) {
        stepCarPhysics120Hz(state, { throttle: 1, brake: 0, steer: tick < 480 ? 0 : -0.5,
          handbrake: handbrake && tick >= 600 }, track, FIXED_DT, spec);
        if (tick >= 600) peak = Math.max(peak, state.driftAngleDeg);
        assert.ok(Number.isFinite(state.pos.lengthSq() + state.yaw + state.speedMs));
      }
      return { peakDeg: peak, speedKmh: state.speedMs * 3.6 };
    };
    const normal = run('dry_clay', false), handbrake = run('dry_clay', true), pine = run('pine_needles', false);
    metrics[`${spec.id}/slip`] = { normal, handbrake, pine };
    t.diagnostic(JSON.stringify(metrics[`${spec.id}/slip`]));
    assert.ok(normal.peakDeg > 2 && normal.peakDeg < 35, 'normal cornering must develop bounded slip');
    assert.ok(handbrake.peakDeg > 14 && handbrake.peakDeg > normal.peakDeg + 5, 'handbrake must unlock scoring slip');
    assert.ok(handbrake.speedKmh < normal.speedKmh, 'handbrake must slow the car');
    assert.ok(pine.peakDeg > normal.peakDeg, 'lower grip must affect cornering');
  });

  test(`${spec.id}: Sawmill Timber Pass drives cleanly as a rally S-curve with no gymkhana state`, (t) => {
    const track = new RallyTrack();
    const scene = makeWorld(track);
    try {
      const startSample = track.getSampleAtDistance(SAWMILL_ENTRY_DISTANCE - 15);
      const state = initialAt(track, startSample.position.clone().add(new THREE.Vector3(0, 0.112, 0)), 18);
      state.yaw = Math.atan2(-startSample.tangent.x, -startSample.tangent.z);
      state.prevYaw = state.yaw;
      state.vel.set(startSample.tangent.x * 18, 0, startSample.tangent.z * 18);
      let offRoadFrames = 0, impacts = 0, minSpeedKmh = Infinity;
      for (let tick = 0; tick < 18 / FIXED_DT && state.distanceM < SAWMILL_EXIT_DISTANCE + 20; tick++) {
        const projection = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
        const target = track.getSampleAtDistance(projection.sample.distance + Math.max(10, state.speedMs * 0.75) * STAGE_TOTAL_METERS / track.totalWorldLength);
        const targetYaw = Math.atan2(-(target.position.x - state.pos.x), -(target.position.z - state.pos.z));
        const delta = Math.atan2(Math.sin(targetYaw - state.yaw), Math.cos(targetYaw - state.yaw));
        const targetSpeed = Math.min(24, Math.sqrt(3.8 / Math.max(0.005, target.curvature)));
        stepCarPhysics120Hz(state, {
          throttle: state.speedMs < targetSpeed ? 1 : 0,
          brake: state.speedMs > targetSpeed + 1 ? 0.35 : 0,
          steer: THREE.MathUtils.clamp(-delta * 1.7, -1, 1),
          handbrake: false,
        }, track, FIXED_DT, spec, 0.31, scene.world.solidColliders, () => impacts++);
        offRoadFrames += Number(state.isOffRoad);
        minSpeedKmh = Math.min(minSpeedKmh, state.speedMs * 3.6);
      }
      const result = { distanceM: state.distanceM, offRoadFrames, impacts, minSpeedKmh, topSpeedKmh: state.topSpeedKmh };
      metrics[`${spec.id}/sawmillPass`] = result; t.diagnostic(JSON.stringify(result));
      assert.ok(state.distanceM >= SAWMILL_EXIT_DISTANCE + 20, 'car must clear the Sawmill Timber Pass');
      assert.equal(offRoadFrames, 0, 'pass must remain fully drivable on-road');
      assert.equal(impacts, 0, 'roadway through the sawmill must be clear of colliders');
      assert.equal('gymkhanaScore' in state, false);
      assert.equal('gymkhanaAngleAccum' in state, false);
      assert.ok(state.topSpeedKmh >= 60, 'topSpeedKmh telemetry must track peak rally speed');
    } finally { scene.dispose(); }
  });
}

test('all rendered roadside rock colliders clear every road branch', (t) => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const rocks = scene.world.occluders.find((mesh) => mesh.isInstancedMesh);
    assert.ok(rocks && rocks.count > 100, 'inspect the actual boulder instances');
    const matrix = new THREE.Matrix4(), position = new THREE.Vector3(), scale = new THREE.Vector3(), rotation = new THREE.Quaternion();
    let overlaps = 0, minimumClearanceM = Infinity;
    for (let i = 0; i < rocks.count; i++) {
      rocks.getMatrixAt(i, matrix); matrix.decompose(position, rotation, scale);
      const radius = Math.max(scale.x, scale.z) * 0.7;
      let clearance = Infinity;
      for (let j = 0; j < track.samples.length - 1; j++) {
        const a = track.samples[j], b = track.samples[j + 1];
        const dx = b.position.x - a.position.x, dz = b.position.z - a.position.z;
        const u = THREE.MathUtils.clamp(((position.x - a.position.x) * dx + (position.z - a.position.z) * dz) / (dx * dx + dz * dz), 0, 1);
        clearance = Math.min(clearance, Math.hypot(position.x - a.position.x - dx * u, position.z - a.position.z - dz * u) - Math.max(a.width, b.width) / 2 - radius);
      }
      minimumClearanceM = Math.min(minimumClearanceM, clearance);
      if (clearance < 0) overlaps++;
    }
    metrics.rocks = { count: rocks.count, overlaps, minimumClearanceM };
    t.diagnostic(JSON.stringify(metrics.rocks));
    assert.equal(overlaps, 0);
    assert.ok(minimumClearanceM >= 0.9, 'leave a shoulder margin beyond the collider');
  } finally { scene.dispose(); }
});

test('plateau road has no nonlocal crossings or overlapping road ribbons', (t) => {
  const track = new RallyTrack();
  // 1m samples, independent of the runtime 720-chord projection table.
  const points = Array.from({ length: 3001 }, (_, i) => track.curve.getPointAt((2200 + i) / STAGE_TOTAL_METERS));
  let crossings = 0, minimumSeparationM = Infinity;
  const crossingDistancesM = [];
  for (let i = 0; i < points.length - 1; i++) for (let j = i + 80; j < points.length - 1; j++) {
    const a = points[i], b = points[i + 1], c = points[j], d = points[j + 1];
    const cross = (ax, az, bx, bz) => ax * bz - az * bx;
    const den = cross(b.x - a.x, b.z - a.z, d.x - c.x, d.z - c.z);
    const u = cross(c.x - a.x, c.z - a.z, d.x - c.x, d.z - c.z) / den;
    const v = cross(c.x - a.x, c.z - a.z, b.x - a.x, b.z - a.z) / den;
    if (u >= 0 && u <= 1 && v >= 0 && v <= 1) { crossings++; crossingDistancesM.push([2200 + i + u, 2200 + j + v]); }
    minimumSeparationM = Math.min(minimumSeparationM, Math.hypot(a.x - c.x, a.z - c.z));
  }
  metrics.plateau = { crossings, crossingDistancesM, minimumSeparationM, worldLengthM: track.totalWorldLength,
    start: track.curve.getPointAt(0).toArray(), finish: track.curve.getPointAt(1).toArray() };
  t.diagnostic(JSON.stringify(metrics.plateau));
  assert.equal(crossings, 0); assert.ok(minimumSeparationM > 20, 'nonlocal branches need a clear shoulder gap');
  assert.ok(track.totalWorldLength > 5100 && track.totalWorldLength < 5400, 'retain the 5.2km route');
  assert.deepEqual(metrics.plateau.start, [0, 1.8, 0]);
  const [fx, fy, fz] = metrics.plateau.finish;
  assert.ok(Math.abs(fx - 2858.75) < 0.01 && Math.abs(fy - 134) < 0.01 && Math.abs(fz - (-1144.59)) < 0.01,
    `unexpected R345 finish coordinate: ${JSON.stringify(metrics.plateau.finish)}`);
});

test('chevron faces oncoming traffic and its visible arrow follows the signed bend', (t) => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    scene.world.root.updateMatrixWorld(true);
    const boards = [];
    scene.world.root.traverse((node) => {
      if (node.geometry?.parameters?.width === 1.1 && node.geometry?.parameters?.height === 1.1 &&
        !node.parent?.userData?.plateauRouteCue) boards.push(node);
    });
    assert.equal(boards.length, 6);
    const results = boards.map((board, i) => {
      const distanceM = [420, 460, 700, 740, 1020, 1080][i];
      const s = track.getSampleAtDistance(distanceM);
      const facing = new THREE.Vector3(0, 0, 1).transformDirection(board.matrixWorld);
      const incoming = s.tangent.clone().setY(0).normalize().negate();
      const before = track.getSampleAtDistance(distanceM - 12).tangent;
      const after = track.getSampleAtDistance(distanceM + 12).tangent;
      const turn = before.x * after.z - before.z * after.x;
      // Original texture points local +X; flipping board X mirrors both geometry and UVs.
      const visibleArrow = new THREE.Vector3(1, 0, 0).transformDirection(board.matrixWorld);
      return { distanceM, facingDot: facing.dot(incoming), arrowTurnDot: visibleArrow.dot(s.right) * Math.sign(turn) };
    });
    metrics.chevrons = results; t.diagnostic(JSON.stringify(results));
    for (const result of results) { assert.ok(result.facingDot > 0.999); assert.ok(result.arrowTurnDot > 0.999); }
  } finally { scene.dispose(); }
});

test('all three cars finish the connected stage with solid scenery enabled and no resets', (t) => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  const failures = [];
  try {
    for (const spec of Object.values(CAR_SPECS)) {
      const state = createInitialCarState(track);
      let offRoadFrames = 0, impacts = 0, maxProgressJumpM = 0, previousDistanceM = state.distanceM, tick = 0;
      const contactSectors = {};
      for (; tick < 600 / FIXED_DT && state.distanceM < STAGE_TOTAL_METERS - 2; tick++) {
        const projection = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
        const target = track.getSampleAtDistance(projection.sample.distance + Math.max(10, state.speedMs * 0.8) * STAGE_TOTAL_METERS / track.totalWorldLength);
        const targetYaw = Math.atan2(-(target.position.x - state.pos.x), -(target.position.z - state.pos.z));
        const delta = Math.atan2(Math.sin(targetYaw - state.yaw), Math.cos(targetYaw - state.yaw));
        const targetSpeed = Math.min(28, Math.sqrt(4 / Math.max(0.005, target.curvature)));
        stepCarPhysics120Hz(state, { throttle: state.speedMs < targetSpeed ? 1 : 0,
          brake: state.speedMs > targetSpeed + 1 ? 0.35 : 0, steer: THREE.MathUtils.clamp(-delta * 1.7, -1, 1), handbrake: false },
          track, FIXED_DT, spec, 0.31, scene.world.solidColliders, () => {
            impacts++;
            const sector = Math.floor(state.distanceM / 100) * 100;
            contactSectors[sector] = (contactSectors[sector] ?? 0) + 1;
          });
        offRoadFrames += Number(state.isOffRoad);
        maxProgressJumpM = Math.max(maxProgressJumpM, Math.abs(state.distanceM - previousDistanceM));
        previousDistanceM = state.distanceM;
      }
      const result = { distanceM: state.distanceM, seconds: tick * FIXED_DT, offRoadFrames, impacts, contactSectors, maxProgressJumpM };
      metrics[`${spec.id}/stage`] = result; t.diagnostic(JSON.stringify({ car: spec.id, ...result }));
      if (state.distanceM < STAGE_TOTAL_METERS - 2) failures.push(`${spec.id}: stage did not finish`);
      if (offRoadFrames > 0) failures.push(`${spec.id}: route left the drivable surface`);
      if (maxProgressJumpM >= 5) failures.push(`${spec.id}: projection jumped to a distant branch`);
    }
    assert.deepEqual(failures, []);
  } finally { scene.dispose(); }
});
