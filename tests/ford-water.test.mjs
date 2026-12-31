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
const build = mkdtempSync(path.join(cache, 'rally-water-'));
// The bundle's JSON import pushes the tsc common root to repo root, so emits land
// under <outDir>/lib/rally; resolve modules from wherever tsc actually put them.
const libRoot = existsSync(path.join(build, 'trackSpline.js')) ? build : path.join(build, 'lib', 'rally');
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/physics.ts', 'lib/rally/worldBuilder.ts', 'lib/rally/skidAndParticles.ts', '--outDir', build,
  '--target', 'es2020', '--module', 'commonjs', '--moduleResolution', 'node',
  '--esModuleInterop', '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--strict', '--resolveJsonModule'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const THREE = require('three');
const { RallyTrack } = require(path.join(libRoot, 'trackSpline.js'));
const { FORD, WheelWaterEmitter } = require(path.join(libRoot, 'water.js'));
const { CAR_SPECS } = require(path.join(libRoot, 'types.js'));
const { buildRallyWorld } = require(path.join(libRoot, 'worldBuilder.js'));
const { SkidAndParticleSystem } = require(path.join(libRoot, 'skidAndParticles.js'));
const { createInitialCarState, createInitialRivalState, stepCarPhysics120Hz, stepRivalAI, FIXED_DT } =
  require(path.join(libRoot, 'physics.js'));
const metrics = { traversals: [], emission: [] };
after(() => {
  rmSync(build, { recursive: true, force: true });
  if (process.env.FORD_METRICS_PATH) writeFileSync(process.env.FORD_METRICS_PATH, JSON.stringify(metrics, null, 2) + '\n');
});

function makeWorld(track) {
  const material = new THREE.MeshStandardMaterial();
  const texture = new THREE.Texture();
  const materials = new Proxy({}, { get: () => material });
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
    world.root.updateMatrixWorld(true);
    return { world, dispose() { world.dispose(); material.dispose(); texture.dispose(); } };
  } finally { globalThis.document = previousDocument; }
}

test('river triangles face up, remain FrontSide, and match the local depth footprint', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const water = scene.world.waterMesh;
    assert.equal(water.material.side, THREE.FrontSide);
    const p = water.geometry.getAttribute('position');
    const aDepth = water.geometry.getAttribute('aDepth');
    const indices = water.geometry.index;
    assert.ok(aDepth, 'water must carry per-vertex depth (aDepth)');
    for (let i = 0; i < indices.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i + 1));
      const d = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i + 2));
      assert.ok(b.sub(a).cross(d.sub(a)).y > 0);
    }
    let visible = 0;
    for (let i = 0; i < p.count; i++) {
      const local = track.getLocalWater(p.getX(i), p.getZ(i));
      const expected = local.coverage > 0.03 ? Math.min(local.depth, track.riverSpec.depth) : 0;
      assert.ok(Math.abs(aDepth.getX(i) - expected) < 0.00003);
      if (aDepth.getX(i) > 0.01) visible++;
    }
    assert.ok(visible > 200);
    const center = track.getSampleAtDistance(FORD.distanceM).position;
    const hits = new THREE.Raycaster(center.clone().setY(5), new THREE.Vector3(0, -1, 0)).intersectObject(water);
    assert.ok(hits.length > 0, 'visible surface must be hittable from above with backface culling');
    assert.ok(Math.abs(hits[0].point.y - track.riverSpec.waterY) < 1e-6);
    metrics.geometry = { vertices: p.count, triangles: indices.count / 3, visibleVertices: visible, maxDepth: Math.max(...aDepth.array) };
  } finally { scene.dispose(); }
});

test('shallow profile has no slab step, dry approaches or exits do not get water handling', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const slab = scene.world.root.getObjectByName('ford-foundation');
    let maxStep = 0;
    let previous;
    for (let d = 145; d <= 211; d += 0.1) {
      const sample = track.getSampleAtDistance(d);
      if (previous !== undefined) maxStep = Math.max(maxStep, Math.abs(sample.position.y - previous));
      previous = sample.position.y;
      if (d > 155 && d < 201) {
        const hits = new THREE.Raycaster(sample.position.clone().setY(5), new THREE.Vector3(0, -1, 0)).intersectObject(slab);
        assert.ok(hits.length, `missing slab at ${d}`);
        assert.ok(Math.abs(hits[0].point.y + 0.03 - sample.position.y - FORD.roadOffsetM) < 0.004);
      }
    }
    assert.ok(maxStep < 0.015, `bounded continuous ramp: ${maxStep}m per 0.1 stage metre`);
    const waterAt = (d) => { const p = track.getSampleAtDistance(d).position; return track.getLocalWater(p.x, p.z); };
    assert.ok(Math.abs(waterAt(178).depth - FORD.waterDepthM) < 1e-5);
    for (const d of [140, 156, 160, 196, 200, 215]) assert.equal(waterAt(d).coverage, 0, `dry road at ${d}`);
    assert.equal(track.getLocalWater(10000, 10000).coverage, 0);
    metrics.profile = { maxStepPer10cmM: maxStep, centerDepthM: waterAt(178).depth };
  } finally { scene.dispose(); }
});

for (const spec of Object.values(CAR_SPECS)) for (const speed of [6, 24]) {
  test(`${spec.id}: ${speed}m/s crossing stays grounded at 30/60/120Hz render cadences`, () => {
    const results = [];
    for (const hz of [30, 60, 120]) {
      const track = new RallyTrack();
      const state = createInitialCarState(track);
      const start = track.getSampleAtDistance(140);
      state.pos.copy(start.position); state.pos.y += FORD.roadOffsetM;
      state.prevPos.copy(state.pos);
      state.yaw = state.prevYaw = Math.atan2(-start.tangent.x, -start.tangent.z);
      state.vel.set(-Math.sin(state.yaw) * speed, 0, -Math.cos(state.yaw) * speed);
      state.speedMs = speed;
      state.trackHintIdx = Math.round(start.t * (track.samples.length - 1));
      let airborne = 0, wetTicks = 0, maxStep = 0;
      for (let frame = 0; frame < hz * 16; frame++) {
        for (let tick = 0; tick < 120 / hz; tick++) {
          const p = track.projectXZ(state.pos.x, state.pos.z, state.trackHintIdx);
          const target = track.getSampleAtDistance(p.sample.distance + 8);
          const yaw = Math.atan2(-(target.position.x - state.pos.x), -(target.position.z - state.pos.z));
          const delta = Math.atan2(Math.sin(yaw - state.yaw), Math.cos(yaw - state.yaw));
          const y = state.pos.y;
          stepCarPhysics120Hz(state, { throttle: state.speedMs < speed ? 0.4 : 0,
            brake: state.speedMs > speed + 0.5 ? 0.2 : 0,
            steer: THREE.MathUtils.clamp(-delta * 1.7, -1, 1), handbrake: false }, track, FIXED_DT, spec);
          if (state.distanceM > 150 && state.distanceM < 210) {
            if (!state.isGrounded) airborne++;
            if (state.surface === 'water_drift') wetTicks++;
            maxStep = Math.max(maxStep, Math.abs(state.pos.y - y));
          }
        }
        if (state.distanceM > 215) break;
      }
      assert.ok(state.distanceM > 215);
      assert.equal(airborne, 0);
      assert.ok(wetTicks > 0);
      assert.ok(maxStep < 0.04);
      results.push({ car: spec.id, speedMs: speed, hz, airborne, wetTicks, maxStepM: maxStep, distanceM: state.distanceM });
    }
    assert.ok(Math.max(...results.map((r) => r.distanceM)) - Math.min(...results.map((r) => r.distanceM)) < speed / 20);
    metrics.traversals.push(...results);
  });
}

test('rival uses the same flat ford contact height and slows in local water', () => {
  const track = new RallyTrack();
  const rival = createInitialRivalState(track);
  rival.distanceM = 145;
  let wet = 0;
  for (let tick = 0; tick < 1500 && rival.distanceM < 210; tick++) {
    stepRivalAI(rival, 0, track, FIXED_DT);
    const local = track.getLocalWater(rival.pos.x, rival.pos.z);
    if (local.coverage > 0.03) {
      wet++;
      assert.ok(Math.abs(rival.pos.y - local.groundY) < 0.005);
    }
  }
  assert.ok(wet > 0 && rival.distanceM > 210);
  metrics.rival = { wetTicks: wet, exitDistanceM: rival.distanceM };
});

test('wheel spray uses elapsed time at slow and fast speed; dry, lifted, airborne and stationary contacts emit nothing', () => {
  const track = new RallyTrack();
  const point = track.getSampleAtDistance(178).position.clone(); point.y += FORD.roadOffsetM;
  for (const speed of [6, 24]) {
    const counts = [];
    for (const hz of [30, 60, 120]) {
      const emitter = new WheelWaterEmitter();
      let spray = 0, entries = 0, rings = 0;
      for (let i = 0; i < hz * 2; i++) emitter.update(track, [point, point, point, point], true, speed, 1 / hz,
        (_p, _s, y, entry) => { assert.equal(y, track.riverSpec.waterY); spray++; if (entry) entries++; }, () => rings++);
      assert.equal(entries, 4); assert.equal(rings, 4);
      counts.push(spray);
      metrics.emission.push({ hz, speedMs: speed, seconds: 2, spray, entries, rings });
    }
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 4, 'at most one fractional particle per wheel');
  }
  const dry = track.getSampleAtDistance(156).position.clone(); dry.y += FORD.roadOffsetM;
  const raised = point.clone(); raised.y += 0.1;
  for (const [p, grounded, speed] of [[dry, true, 24], [point, false, 24], [raised, true, 24], [point, true, 0]]) {
    const emitter = new WheelWaterEmitter();
    for (let frame = 0; frame < 120; frame++) emitter.update(track, [p, p, p, p], grounded, speed, FIXED_DT,
      () => assert.fail('spray without water contact'), () => assert.fail('ripple without water contact'));
  }
  const emitter = new WheelWaterEmitter();
  let count = 0;
  emitter.update(track, [point, dry, raised, dry], true, 24, 1 / 30, (p) => { assert.equal(p, point); count++; }, () => {});
  assert.ok(count > 0);
  emitter.reset();
  // Reset must rearm an entry response, without carrying a spray time budget.
  count = 0;
  emitter.update(track, [point], true, 6, 0, () => count++, () => {});
  assert.equal(count, 1);
});

test('moving wheel contacts emit comparable spray on the real approach, crossing and exit at all cadences', () => {
  const track = new RallyTrack();
  for (const speed of [6, 24]) {
    const counts = [];
    for (const hz of [30, 60, 120]) {
      const emitter = new WheelWaterEmitter();
      let count = 0, entries = 0;
      const duration = 75 * track.totalWorldLength / 5200 / speed;
      for (let frame = 0; frame < duration * hz; frame++) {
        const distance = 140 + frame / hz * speed * 5200 / track.totalWorldLength;
        const sample = track.getSampleAtDistance(distance);
        const point = sample.position.clone(); point.y += FORD.roadOffsetM;
        emitter.update(track, [point, point, point, point], true, speed, 1 / hz, (p, _side, _y, entry) => {
          assert.ok(track.getLocalWater(p.x, p.z).coverage > 0.03);
          count++; if (entry) entries++;
        }, () => {});
      }
      assert.equal(entries, 4);
      counts.push(count);
      metrics.emission.push({ kind: 'moving-crossing', hz, speedMs: speed, spray: count, entries });
    }
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 4);
  }
});

test('water drag and surface label depend on local depth rather than the old distance band', () => {
  const coast = (dry) => {
    const track = new RallyTrack();
    if (dry) track.riverSpec.waterY -= 5;
    const state = createInitialCarState(track);
    const s = track.getSampleAtDistance(178);
    state.pos.copy(s.position); state.pos.y += FORD.roadOffsetM;
    state.yaw = Math.atan2(-s.tangent.x, -s.tangent.z);
    state.vel.set(-Math.sin(state.yaw) * 10, 0, -Math.cos(state.yaw) * 10);
    for (let i = 0; i < 20; i++) stepCarPhysics120Hz(state,
      { throttle: 0, brake: 0, steer: 0, handbrake: false }, track, FIXED_DT, CAR_SPECS.brz);
    return state;
  };
  const wet = coast(false), dry = coast(true);
  assert.equal(wet.surface, 'water_drift');
  assert.equal(dry.surface, 'dry_clay');
  assert.ok(wet.vel.length() < dry.vel.length());
  metrics.drag = { wetKmh: wet.vel.length() * 3.6, dryKmh: dry.vel.length() * 3.6 };
});

test('dry concrete ramps do not throw clay puffs or gravel', () => {
  const track = new RallyTrack();
  const texture = new THREE.Texture();
  const fx = new SkidAndParticleSystem(texture);
  try {
    for (const d of [158, 198]) {
      const s = track.getSampleAtDistance(d);
      const point = s.position.clone(); point.y += FORD.roadOffsetM;
      assert.ok(track.isFordDeck(point.x, point.z));
      for (let frame = 0; frame < 60; frame++) fx.emitWheelEffects(point, point, s.right, 24, 0,
        'dry_clay', false, point, point, 1 / 60, { track, grounded: true, ripple() {} });
    }
    const timing = fx.group.children.find((node) => node.isPoints).geometry.getAttribute('aTiming');
    assert.ok(Array.from(timing.array).every((v) => v === 0));
  } finally { fx.dispose(); texture.dispose(); }
});

test('river shader uniforms, wet road apron, instanced stones, sprite splash 7m fade, and disposeRiverCrossing work cleanly', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  const texture = new THREE.Texture();
  const fx = new SkidAndParticleSystem(texture);
  try {
    const water = scene.world.waterMesh;
    const mat = water.material;
    assert.ok(mat.isShaderMaterial, 'water must use custom ShaderMaterial');
    assert.equal(mat.transparent, true);
    assert.equal(mat.depthWrite, false);
    assert.equal(mat.polygonOffset, true);
    assert.equal(mat.polygonOffsetFactor, -1);
    for (const key of ['uTime', 'uCarPos', 'uCarForward', 'uCarSpeed', 'uSkyReflect', 'uDeepColor', 'uShallowColor', 'uFoamColor']) {
      assert.ok(key in mat.uniforms, `missing uniform ${key}`);
    }

    const carPos = track.getSampleAtDistance(FORD.distanceM).position.clone();
    const carFwd = new THREE.Vector3(0.2, 0, -0.98).normalize();
    scene.world.updateAtmosphere(3.5, 0.0042, 0.25, carPos, carFwd, 19.5);
    assert.equal(mat.uniforms.uTime.value, 3.5);
    assert.ok(mat.uniforms.uCarPos.value.distanceTo(carPos) < 1e-6);
    assert.ok(mat.uniforms.uCarForward.value.distanceTo(carFwd) < 1e-6);
    assert.equal(mat.uniforms.uCarSpeed.value, 19.5);

    const boulders = scene.world.root.getObjectByName('river-boulders');
    assert.ok(boulders && boulders.isInstancedMesh, 'river boulders must use InstancedMesh');
    assert.ok(boulders.count >= 30 && boulders.count <= 40, `expected 30..40 boulders, got ${boulders.count}`);
    assert.ok(boulders.instanceColor, 'river boulders must enable instanceColor');

    const roadMesh = scene.world.root.getObjectByName('road-ribbon');
    assert.ok(roadMesh && roadMesh.isMesh, 'road-ribbon mesh must exist');
    const wetnessAttr = roadMesh.geometry.getAttribute('aWetness');
    assert.ok(wetnessAttr, 'road geometry must provide aWetness attribute for wet apron roughness');
    const wetnessVals = Array.from(wetnessAttr.array);
    assert.ok(Math.max(...wetnessVals) > 0.9, 'ford apron must reach wet state');
    assert.equal(Math.min(...wetnessVals), 0, 'dry mountain road must remain dry');

    // Emit water spray splashes at crossing center and test 7.0m camera sightline fade
    const wheel = carPos.clone();
    wheel.y += FORD.roadOffsetM;
    for (let i = 0; i < 12; i++) {
      fx.emitWheelEffects(wheel, wheel, new THREE.Vector3(1, 0, 0), 20, 0.4, 'water_drift', false,
        wheel, wheel, 1 / 60, { track, grounded: true, ripple: scene.world.addWaterRipple });
      fx.update(1 / 60, carPos.clone().add(new THREE.Vector3(0, 10, 12)));
    }
    const sprites = fx.group.children.filter((n) => n.isSprite);
    assert.ok(sprites.length >= 20, 'pooled water splash sprites must be pre-allocated');
    const activeFar = sprites.filter((s) => s.visible && s.material.opacity > 0);
    assert.ok(activeFar.length > 0, 'splashes beyond 9m from camera must be visible');
    for (const s of sprites) {
      assert.equal(s.material.depthWrite, false);
      assert.equal(s.material.color.getHex(), 0xf2f7f5);
    }

    // Move camera within 7.0m (e.g., onboard hood lens): all splash sprites must fade to 0.0 opacity
    fx.update(1 / 60, carPos.clone().add(new THREE.Vector3(0, 1.3, 0)));
    const visibleNear = sprites.filter((s) => s.material.opacity > 0 || s.visible);
    assert.equal(visibleNear.length, 0, 'all spray sprites within 7.0m of camera must fade opacity to 0.0');

    // Resource cleanup idempotency check
    scene.world.disposeRiverCrossing();
    scene.world.disposeRiverCrossing();
    fx.disposeRiverCrossing();
    fx.disposeRiverCrossing();
  } finally {
    fx.dispose();
    texture.dispose();
    scene.dispose();
  }
});
