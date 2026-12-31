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
const build = mkdtempSync(path.join(cache, 'rally-colliders-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/obstacles.ts',
    'lib/rally/barriers.ts',
    'lib/rally/worldBuilder.ts',
    'lib/rally/water.ts',
    '--outDir',
    build,
    '--target',
    'es2020',
    '--module',
    'commonjs',
    '--moduleResolution',
    'node',
    '--esModuleInterop',
    '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions',
    '--strict',
  ],
  { cwd: root, encoding: 'utf8' }
);
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

const THREE = require('three');
const { CAR_SPECS } = require(path.join(build, 'types.js'));
const { RallyTrack } = require(path.join(build, 'trackSpline.js'));
const { StaticObstacleGrid } = require(path.join(build, 'obstacles.js'));
const { DestructibleBarrierSystem } = require(path.join(build, 'barriers.js'));
const { buildRallyWorld } = require(path.join(build, 'worldBuilder.js'));
const { WheelWaterEmitter, FORD } = require(path.join(build, 'water.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function makeWorld(track) {
  const material = new THREE.MeshStandardMaterial();
  const texture = new THREE.Texture();
  const materials = new Proxy({}, { get: () => material });
  const textures = new Proxy({}, { get: () => texture });
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({
        createLinearGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }),
    }),
  };
  try {
    const world = buildRallyWorld(track, materials, materials, textures);
    return {
      world,
      dispose() {
        world.dispose();
        material.dispose();
        texture.dispose();
      },
    };
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

test('car OBB matches per-vehicle GLB width and avoids phantom corner hits', () => {
  const grid = new StaticObstacleGrid([{ kind: 'circle', x: 0, z: 0, radius: 0.3 }]);

  // Alfa 155 (halfW 0.84) clearing a 0.30m tree by 0.05m (center X = 1.19) must NOT hit
  const alfaPos = new THREE.Vector3(1.19, 0, 0);
  const alfaVel = new THREE.Vector3(0, 0, -10);
  assert.equal(
    grid.resolve(alfaPos, alfaVel, 0, -1, CAR_SPECS.alfa155.colliderHalfWidth, CAR_SPECS.alfa155.colliderHalfLength),
    0
  );

  // Rocket Bunny BRZ (halfW 0.94) at the exact same X = 1.19 DOES overlap by 0.05m
  const brzPos = new THREE.Vector3(1.19, 0, 0);
  const brzVel = new THREE.Vector3(0, 0, -10);
  assert.ok(
    grid.resolve(brzPos, brzVel, 0, -1, CAR_SPECS.brz.colliderHalfWidth, CAR_SPECS.brz.colliderHalfLength) > 0 ||
      brzPos.x > 1.19
  );
  assert.ok(brzPos.x > 1.235, 'BRZ should be pushed cleanly to halfW + r = 1.24');

  // Empty corner outside bumper/fender diagonal must NOT trigger a phantom hit
  const cornerTreeGrid = new StaticObstacleGrid([{ kind: 'circle', x: 1.1, z: -2.3, radius: 0.25 }]);
  const cornerPos = new THREE.Vector3(0, 0, 0);
  const cornerVel = new THREE.Vector3(0, 0, -15);
  assert.equal(
    cornerTreeGrid.resolve(
      cornerPos,
      cornerVel,
      0,
      -1,
      CAR_SPECS.alfa155.colliderHalfWidth,
      CAR_SPECS.alfa155.colliderHalfLength
    ),
    0
  );
});

test('rotated ellipse collider hugs elongated rock narrow axis instead of oversized circle', () => {
  // Rock elongated along Z (rz = 2.0) and narrow along X (rx = 0.7)
  const grid = new StaticObstacleGrid([
    { kind: 'ellipse', x: 0, z: 0, rx: 0.7, rz: 2.0, cosR: 1, sinR: 0 },
  ]);
  const alfa = CAR_SPECS.alfa155;

  // Passing at x = 1.65 (gap = 1.65 - 0.84 - 0.7 = 0.11m from narrow side) must NOT hit!
  // Old Math.max(sx, sz) circle would have falsely hit out to x = 2.84m+
  const clearPos = new THREE.Vector3(1.65, 0, 0);
  const clearVel = new THREE.Vector3(0, 0, -12);
  grid.resolve(clearPos, clearVel, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.equal(clearPos.x, 1.65);

  // Passing at x = 1.40 overlaps narrow side by 0.14m -> pushed out smoothly
  const hitPos = new THREE.Vector3(1.4, 0, 0);
  const hitVel = new THREE.Vector3(-4, 0, -12);
  const impact = grid.resolve(hitPos, hitVel, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.ok(impact > 0);
  assert.ok(hitPos.x >= 1.539, `expected push >= 1.54, got ${hitPos.x}`);
});

test('destructible guardrails, cones, and chevrons trigger only on actual contact', () => {
  const alfa = CAR_SPECS.alfa155;

  // 1. Guardrail oriented along Z (halfW = 0.10, halfD = 2.06)
  const railSys = new DestructibleBarrierSystem();
  const railMesh = new THREE.Group();
  railSys.register(100, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), railMesh, 0.18, {
    halfW: 0.1,
    halfD: 2.06,
    cosR: 1,
    sinR: 0,
  });
  let hits = 0;
  // Car 1.5m sideways away (old 2.7m trigger falsely shattered it!) -> NO hit
  railSys.update(1 / 60, new THREE.Vector3(1.5, 0, 0), new THREE.Vector3(0, 0, -15), 100, () => hits++, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.equal(hits, 0);
  // Car grazing at x = 0.90 (0.84 + 0.10 = 0.94 -> 0.04m overlap) -> HIT
  railSys.update(1 / 60, new THREE.Vector3(0.9, 0, 0), new THREE.Vector3(0, 0, -15), 100, () => hits++, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.equal(hits, 1);

  // 2. Hazard cone (actual radius = 0.28m)
  const coneSys = new DestructibleBarrierSystem();
  coneSys.register(100, new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0), new THREE.Group(), 0.28);
  hits = 0;
  // Old trigger was 1.25 + 0.85 = 2.10m! At 1.30m (0.18m clear of alfa) -> NO hit
  coneSys.update(1 / 60, new THREE.Vector3(1.3, 0, 0), new THREE.Vector3(0, 0, -15), 100, () => hits++, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.equal(hits, 0);
  // Real contact at x = 1.05 (0.84 + 0.28 = 1.12) -> HIT
  coneSys.update(1 / 60, new THREE.Vector3(1.05, 0, 0), new THREE.Vector3(0, 0, -15), 100, () => hits++, 0, -1, alfa.colliderHalfWidth, alfa.colliderHalfLength);
  assert.equal(hits, 1);

  // 3. World check: verify every registered barrier uses tight realistic dimensions
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const all = scene.world.barriers.getAll();
    assert.ok(all.length > 50);
    for (const b of all) {
      assert.ok(b.radius <= 0.6, `unexpectedly large barrier radius: ${b.radius}`);
      if (b.obb) {
        assert.ok(Math.min(b.obb.halfW, b.obb.halfD) <= 0.12, 'guardrails and chevrons must be thin OBBs');
      }
    }
  } finally {
    scene.dispose();
  }
});

test('river shader uses shallow-water 4-wheel wake interference and world-pinned dispersive ripples', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const mat = scene.world.waterMesh.material;
    assert.equal(mat.uniforms.uRipples.value.length, 24);
    assert.equal(mat.uniforms.uWaterDepth.value, FORD.waterDepthM);
    assert.ok(mat.uniforms.uFlowDir.value.length() > 0.99);
    assert.ok(mat.uniforms.uCarHalfTrack.value > 0.5);
    assert.ok(mat.uniforms.uCarWheelbase.value > 2.0);
    assert.ok(mat.fragmentShader.includes('cShallow'), 'must compute shallow-water wave celerity');
    assert.ok(mat.fragmentShader.includes('wheelWakeHeight'), 'must simulate 4-wheel wake interference');
    assert.ok(mat.fragmentShader.includes('bowSurge'), 'must include supercritical bow wave surge');
    assert.ok(!mat.fragmentShader.includes('concentricWave'), 'must not use fake car-centered bullseye rings');

    // Moving wheel emits continuous world-pinned dispersive trail ripples every ~1.15m
    const emitter = new WheelWaterEmitter();
    const rings = [];
    for (let i = 0; i < 60; i++) {
      const d = 170 + i * 0.25;
      const p = track.getSampleAtDistance(d).position.clone();
      p.y += FORD.roadOffsetM;
      emitter.update(
        track,
        [p],
        true,
        15,
        1 / 60,
        () => {},
        (x, z, s) => rings.push({ x, z, s })
      );
    }
    assert.ok(rings.length >= 8, `expected trail ripple packets across ford, got ${rings.length}`);
  } finally {
    scene.dispose();
  }
});
