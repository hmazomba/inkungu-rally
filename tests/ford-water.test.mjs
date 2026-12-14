import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-water-'));
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/physics.ts', 'lib/rally/worldBuilder.ts', 'lib/rally/skidAndParticles.ts', '--outDir', build,
  '--target', 'es2020', '--module', 'commonjs', '--moduleResolution', 'node',
  '--esModuleInterop', '--skipLibCheck', '--strict'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const THREE = require('three');
const { RallyTrack } = require(path.join(build, 'trackSpline.js'));
const { FORD, WheelWaterEmitter, fordDampWeight, waterAlphaFor, waterDepthNorm, waterFoamMask } =
  require(path.join(build, 'water.js'));
const { CAR_SPECS } = require(path.join(build, 'types.js'));
const { buildRallyWorld } = require(path.join(build, 'worldBuilder.js'));
const { SkidAndParticleSystem, DryWheelDustEmitter, dryDustPuffShape, DRY_WHEEL_GROUND_TOLERANCE_M } =
  require(path.join(build, 'skidAndParticles.js'));
const { createInitialCarState, createInitialRivalState, stepCarPhysics120Hz, stepRivalAI, FIXED_DT } =
  require(path.join(build, 'physics.js'));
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
  globalThis.document = { createElement: () => ({ getContext: () => ({
    createLinearGradient: () => ({ addColorStop() {} }), fillRect() {},
  }) }) };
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
    const n = water.geometry.getAttribute('normal');
    const c = water.geometry.getAttribute('color');
    const masks = water.geometry.getAttribute('aWaterData');
    assert.ok(masks, 'depth/coverage/foam masks are shipped as independent channels');
    const indices = water.geometry.index;
    for (let i = 0; i < indices.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i + 1));
      const d = new THREE.Vector3().fromBufferAttribute(p, indices.getX(i + 2));
      assert.ok(b.sub(a).cross(d.sub(a)).y > 0);
    }
    let visible = 0;
    let shallowCentre = false, deepOpenWater = false, shorelineFoam = false, deepBeyondCoverage = false;
    for (let i = 0; i < p.count; i++) {
      assert.ok(n.getY(i) > 0.999);
      const local = track.getLocalWater(p.getX(i), p.getZ(i));
      const expected = waterAlphaFor(local.rawDepth, local.coverage);
      assert.ok(Math.abs(c.getW(i) - expected) < 0.00003,
        `alpha from depth+coverage at vertex ${i}: ${c.getW(i)} vs ${expected}`);
      // Mask channels are float32 vertex data resampled at rounded positions, so
      // steep coverage/foam edges allow float-storage tolerance beyond alpha's.
      assert.ok(Math.abs(masks.getX(i) - waterDepthNorm(local.rawDepth)) < 0.0002);
      assert.ok(Math.abs(masks.getY(i) - local.coverage) < 0.0002);
      assert.ok(Math.abs(masks.getZ(i) - waterFoamMask(local.rawDepth, local.coverage)) < 0.0002,
        `foam mask independent of alpha at vertex ${i}`);
      if (c.getW(i) > 0.01) visible++;
      if (local.coverage > 0.95 && local.rawDepth > 0.1 && local.rawDepth < 0.25 && masks.getZ(i) < 0.1) shallowCentre = true;
      if (masks.getX(i) > 0.7 && masks.getZ(i) < 0.1) deepOpenWater = true;
      if (masks.getZ(i) > 0.35 && local.rawDepth < 0.1) shorelineFoam = true;
      if (masks.getX(i) > 0.4 && masks.getY(i) < 0.2) deepBeyondCoverage = true;
    }
    assert.ok(shallowCentre, 'shallow ford centre: full coverage, low foam');
    assert.ok(deepOpenWater, 'deep channel: high depth norm without foam');
    assert.ok(shorelineFoam, 'shoreline: foam where the bed meets the surface');
    assert.ok(deepBeyondCoverage, 'depth mask is not gated by coverage');
    // The bed must stay readable in the shallows: opacity there is far below deep water.
    assert.ok(waterAlphaFor(FORD.waterDepthM, 1) < 0.45, 'shallow ford alpha leaves the bed visible');
    assert.ok(waterAlphaFor(FORD.riverDepthM, 1) > 0.55, 'deep channel alpha reads as open water');
    assert.equal(waterAlphaFor(FORD.riverDepthM, 0), 0, 'no coverage, no surface, at any depth');
    assert.equal(waterFoamMask(FORD.riverDepthM, 1), 0, 'no foam in open channel');
    assert.ok(visible > 200);
    const center = track.getSampleAtDistance(FORD.distanceM).position;
    const hits = new THREE.Raycaster(center.clone().setY(5), new THREE.Vector3(0, -1, 0)).intersectObject(water);
    assert.ok(hits.length > 0, 'visible surface must be hittable from above with backface culling');
    assert.ok(Math.abs(hits[0].point.y - track.riverSpec.waterY) < 1e-6);
    metrics.geometry = { vertices: p.count, triangles: indices.count / 3, visibleVertices: visible, normalY: n.getY(0) };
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
    // Damp approaches: wet-looking road beyond the coverage edge, aligned with
    // the shoreline, and a superset of coverage everywhere along the centreline.
    assert.equal(waterAt(178).damp, 1);
    assert.ok(waterAt(158).damp > 0.3 && waterAt(158).coverage === 0, `damp approach at 158 (damp ${waterAt(158).damp})`);
    assert.ok(waterAt(198).damp > 0.3 && waterAt(198).coverage === 0, `damp exit at 198 (damp ${waterAt(198).damp})`);
    assert.equal(waterAt(140).damp, 0);
    assert.equal(waterAt(216).damp, 0);
    assert.ok(Math.abs(fordDampWeight(178) - 1) < 1e-9);
    assert.ok(fordDampWeight(158) > fordDampWeight(150) && fordDampWeight(150) === 0, 'damp fades outward');
    assert.ok(fordDampWeight(198) > fordDampWeight(206) && fordDampWeight(206) === 0, 'damp fades outward');
    for (let d = 140; d <= 216; d += 1) {
      const w = waterAt(d);
      assert.ok(w.damp + 1e-9 >= w.coverage, `damp is a coverage superset at ${d}`);
      if (w.coverage > 0.03) assert.ok(w.damp > 0.95, `aligned shoreline damp at ${d} (damp ${w.damp}, cov ${w.coverage})`);
    }
    // Concrete bed structure: panel seams sit on the wearing surface, facing up.
    const seams = scene.world.root.getObjectByName('ford-panel-seams');
    assert.ok(seams, 'panel seams exist on the ford bed');
    const sp = seams.geometry.getAttribute('position');
    const sn = seams.geometry.getAttribute('normal');
    const si = seams.geometry.index;
    assert.ok(sp.count > 100);
    for (let i = 0; i < si.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(sp, si.getX(i));
      const b = new THREE.Vector3().fromBufferAttribute(sp, si.getX(i + 1));
      const d = new THREE.Vector3().fromBufferAttribute(sp, si.getX(i + 2));
      assert.ok(b.sub(a).cross(d.sub(a)).y > 0, 'seam triangles face up');
    }
    for (let i = 0; i < sp.count; i++) assert.ok(sn.getY(i) > 0.9);
    metrics.profile = { maxStepPer10cmM: maxStep, centerDepthM: waterAt(178).depth, dampAt158: waterAt(158).damp, dampAt198: waterAt(198).damp };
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

test('dry dust budgets stay balanced between rear wheels at sparse rates and every cadence', () => {
  const run = (hz, seconds, rate, center) => {
    const emitter = new DryWheelDustEmitter();
    const counts = [0, 0, 0];
    for (let i = 0; i < Math.round(hz * seconds); i++) {
      for (const source of emitter.update(1 / hz, true, true, rate, center)) counts[source]++;
    }
    return counts;
  };
  for (const center of [false, true]) {
    for (const rate of [6, 30, 90]) {
      const [left, right, wake] = run(60, 5, rate, center);
      assert.ok(Math.abs(left - right) <= 1, `sparse balance rate=${rate} center=${center}: L=${left} R=${right}`);
      assert.ok(left > 0 && right > 0, `both rear wheels emit at rate=${rate}`);
      if (center) assert.ok(wake > 0 && wake <= left, `centre wake is a minority share: ${wake} vs L=${left}`);
      else assert.equal(wake, 0);
    }
  }
  // Elapsed-time budgets: the same emission total at 30/60/120Hz render cadences.
  for (const rate of [10, 45]) {
    const perWheel = [30, 60, 120].map((hz) => run(hz, 4, rate, false).slice(0, 2));
    for (const wheel of [0, 1]) {
      const counts = perWheel.map((c) => c[wheel]);
      assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `cadence-independent wheel ${wheel} at rate ${rate}: ${counts}`);
    }
  }
  // An invalid wheel cannot bank emission: nothing bursts on the first valid frame.
  const emitter = new DryWheelDustEmitter();
  for (let i = 0; i < 120; i++) {
    assert.deepEqual(emitter.update(1 / 60, false, false, 90, true), []);
  }
  assert.deepEqual(emitter.update(1 / 60, true, true, 90, true), [], 'no banked burst when contact becomes valid');
  let later = 0;
  for (let i = 0; i < 120; i++) later += emitter.update(1 / 60, true, true, 90, true).length;
  assert.ok(later > 0, 'emission resumes once contact is valid');
  // One valid wheel emits alone at its own rate; the other stays silent.
  const single = new DryWheelDustEmitter();
  const singleCounts = [0, 0, 0];
  for (let i = 0; i < 300; i++) for (const s of single.update(1 / 60, true, false, 30, true)) singleCounts[s]++;
  assert.ok(singleCounts[0] > 20 && singleCounts[1] === 0 && singleCounts[2] === 0,
    `single-wheel emission: ${singleCounts}`);
  // Reset clears any partial budget.
  const resettable = new DryWheelDustEmitter();
  resettable.update(1 / 60, true, true, 30, false);
  resettable.reset();
  assert.deepEqual(resettable.update(1 / 60, true, true, 30, false), [], 'reset rearms without banking');
});

test('dry dust requires valid grounded dry-wheel contact and stays tuned down', () => {
  const track = new RallyTrack();
  const texture = new THREE.Texture();
  const drySample = track.getSampleAtDistance(70);
  const rearL = drySample.position.clone().addScaledVector(drySample.right, -0.78); rearL.y += FORD.roadOffsetM;
  const rearR = drySample.position.clone().addScaledVector(drySample.right, 0.78); rearR.y += FORD.roadOffsetM;
  // The parked audit pose at 70m differs from physics ground by slope only.
  assert.ok(Math.abs(rearL.y - track.getGroundYAt(rearL.x, rearL.z)) < DRY_WHEEL_GROUND_TOLERANCE_M);
  assert.ok(Math.abs(rearR.y - track.getGroundYAt(rearR.x, rearR.z)) < DRY_WHEEL_GROUND_TOLERANCE_M);
  // Gravel-pass rebrand: dry dust now carries the warm gravel-ochre tint.
  const gravelDust = new THREE.Color(0xd6c3a5);
  const puffSlots = (fx) => {
    const points = fx.group.children.find((node) => node.isPoints);
    const geo = points.geometry;
    const timing = geo.getAttribute('aTiming');
    const position = geo.getAttribute('position');
    const color = geo.getAttribute('aColor');
    const shape = geo.getAttribute('aShape');
    const slots = [];
    for (let i = 0; i < timing.count; i++) {
      if (timing.getY(i) > 0) slots.push({
        x: position.getX(i), z: position.getZ(i),
        dry: Math.abs(color.getX(i) - gravelDust.r) < 0.02 && Math.abs(color.getY(i) - gravelDust.g) < 0.02 && Math.abs(color.getZ(i) - gravelDust.b) < 0.02,
        endSize: shape.getY(i), peakAlpha: shape.getZ(i),
      });
    }
    return slots;
  };
  const runFx = (left, right, grounded, speed, seconds = 2) => {
    const fx = new SkidAndParticleSystem(texture);
    try {
      const frames = Math.round(seconds * 60);
      for (let i = 0; i < frames; i++) fx.emitWheelEffects(left, right, drySample.right, speed, 0,
        'dry_clay', false, left, right, 1 / 60, { track, grounded, ripple() {} });
      fx.update(1 / 60);
      return puffSlots(fx);
    } finally { fx.dispose(); }
  };
  // Both wheels valid on dry clay: dry puffs from both sides, tuned below the old wall.
  const both = runFx(rearL, rearR, true, 24);
  const dryBoth = both.filter((s) => s.dry);
  assert.ok(dryBoth.length > 40, `dry dust emits on valid contact (${dryBoth.length})`);
  const near = (slots, wheel) => slots.filter((s) => Math.hypot(s.x - wheel.x, s.z - wheel.z) < 0.75).length;
  assert.ok(near(dryBoth, rearL) > 10, `left rear wheel throws dust (${near(dryBoth, rearL)})`);
  assert.ok(near(dryBoth, rearR) > 10, `right rear wheel throws dust (${near(dryBoth, rearR)})`);
  for (const s of dryBoth) {
    assert.ok(s.endSize <= dryDustPuffShape(1.65, false).endSize * 1.15 + 0.05, `puff end size tuned: ${s.endSize}`);
    assert.ok(s.peakAlpha <= 0.4, `puff opacity tuned: ${s.peakAlpha}`);
  }
  // One lifted wheel: only the grounded wheel throws dry dust.
  const lifted = rearL.clone(); lifted.y += 0.6;
  const oneSide = runFx(lifted, rearR, true, 24).filter((s) => s.dry);
  assert.ok(oneSide.length > 10, 'grounded wheel still emits');
  assert.ok(oneSide.every((s) => Math.hypot(s.x - rearR.x, s.z - rearR.z) < 1.1),
    'no dry dust from the lifted wheel');
  // Both lifted, whole car airborne and stationary cases: no dry dust at all.
  const liftedR = rearR.clone(); liftedR.y += 0.6;
  assert.equal(runFx(lifted, liftedR, true, 24).filter((s) => s.dry).length, 0, 'lifted wheels emit nothing');
  assert.equal(runFx(rearL, rearR, false, 24).filter((s) => s.dry).length, 0, 'airborne car emit nothing');
  assert.equal(runFx(rearL, rearR, true, 0).filter((s) => s.dry).length, 0, 'stationary car emit nothing');
  // Wet ford centre: no dry dust, but the water-contact spray is preserved.
  const wetSample = track.getSampleAtDistance(178);
  const wetL = wetSample.position.clone().addScaledVector(wetSample.right, -0.78); wetL.y += FORD.roadOffsetM;
  const wetR = wetSample.position.clone().addScaledVector(wetSample.right, 0.78); wetR.y += FORD.roadOffsetM;
  const fx = new SkidAndParticleSystem(texture);
  try {
    for (let i = 0; i < 120; i++) fx.emitWheelEffects(wetL, wetR, wetSample.right, 24, 0,
      'water_drift', false, wetL, wetR, 1 / 60, { track, grounded: true, ripple() {} });
    const wetSlots = puffSlots(fx);
    assert.equal(wetSlots.filter((s) => s.dry).length, 0, 'wet wheels throw no dry dust');
    // Water spray is pooled splash sprites (plus droplet chips), not dust puffs.
    const spraySprites = fx.group.children.filter((n) => n.isSprite && n.visible && n.material.opacity > 0);
    assert.ok(spraySprites.length > 20, `water spray preserved in the ford (${spraySprites.length} sprites)`);
    // Reset clears dry budgets: the first frame after reset emits nothing at this rate.
    fx.reset();
    fx.emitWheelEffects(rearL, rearR, drySample.right, 24, 0, 'dry_clay', false, rearL, rearR, 1 / 60,
      { track, grounded: true, ripple() {} });
    assert.equal(puffSlots(fx).filter((s) => s.dry).length, 0, 'no banked dry puff survives reset');
  } finally { fx.dispose(); texture.dispose(); }
  const tuned = dryDustPuffShape(1.65, false);
  assert.ok(tuned.endSize <= 2.2 && tuned.startSize <= 0.8 && tuned.peakAlpha <= 0.4 && tuned.life <= 0.8,
    `max-intensity puff stays compact: ${JSON.stringify(tuned)}`);
  metrics.dust = { dryPuffsAt70m: dryBoth.length, maxTunedEndSize: tuned.endSize, maxTunedAlpha: tuned.peakAlpha };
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
