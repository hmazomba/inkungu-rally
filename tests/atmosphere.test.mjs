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
const build = mkdtempSync(path.join(cache, 'rally-atmo-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/atmosphere.ts',
    'lib/rally/worldBuilder.ts',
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
const {
  AMATHOLE_FOG_CONFIG,
  createAmatholeAtmosphereState,
  sampleAmatholeAtmosphere,
} = require(path.join(build, 'atmosphere.js'));
const { RallyTrack } = require(path.join(build, 'trackSpline.js'));
const { buildRallyWorld } = require(path.join(build, 'worldBuilder.js'));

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
    globalThis.document = previousDocument;
  }
}

test('fog density, mist opacity, and headlights intensify smoothly climbing Alice to Hogsback', () => {
  const state = createAmatholeAtmosphereState();
  const stops = [
    { elev: 520, dist: 0, tier: 'Clear Valley' },
    { elev: 760, dist: 780, tier: 'Foothill Haze' },
    { elev: 1010, dist: 1450, tier: 'Drifting Mist' },
    { elev: 1125, dist: 1950, tier: 'Inkungu Cloud' },
    { elev: 1290, dist: 4600, tier: 'Summit Mist' },
  ];

  const snapshots = stops.map((stop) => {
    sampleAmatholeAtmosphere(stop.elev, stop.dist, 0, state);
    assert.ok(Number.isFinite(state.fogDensity) && state.fogDensity >= AMATHOLE_FOG_CONFIG.minDensity);
    assert.ok(state.fogDensity <= AMATHOLE_FOG_CONFIG.maxDensity);
    assert.equal(state.tierLabel, stop.tier);
    assert.ok(state.fogColor.equals(state.skyHorizon), 'sky horizon must exactly match fog color');
    return {
      density: state.fogDensity,
      baseDensity: state.baseFogDensity,
      mistFactor: state.mistFactor,
      headlightAlpha: state.headlightAlpha,
      visibilityM: state.visibilityM,
      highBankOpacity: state.highBankOpacity,
      localVeilOpacity: state.localVeilOpacity,
      fogBlueMinusRed: state.fogColor.b - state.fogColor.r,
    };
  });

  for (let i = 1; i < snapshots.length; i++) {
    assert.ok(snapshots[i].baseDensity > snapshots[i - 1].baseDensity, `base density should climb at stop ${i}`);
    assert.ok(snapshots[i].visibilityM < snapshots[i - 1].visibilityM, `visibility should shrink at stop ${i}`);
  }
  assert.equal(snapshots[0].headlightAlpha, 0, 'headlights stay off in clear Alice valley');
  assert.ok(snapshots[4].headlightAlpha > 0.9, 'headlights ramp on in summit mist');
  assert.ok(snapshots[4].highBankOpacity > 0.4, 'ridge mist banks thicken at summit');
  assert.ok(snapshots[4].localVeilOpacity > 0.25, 'local drifting veil activates at summit');
  assert.ok(snapshots[4].fogBlueMinusRed > snapshots[0].fogBlueMinusRed, 'fog cools slightly in mountain cloud');
});

test('drifting Amathole mist waves breathe dynamically at elevation while staying calm in the valley', () => {
  const state = createAmatholeAtmosphereState();
  let valleyMin = Infinity;
  let valleyMax = -Infinity;
  let summitMin = Infinity;
  let summitMax = -Infinity;

  for (let t = 0; t <= 80; t += 2) {
    sampleAmatholeAtmosphere(520, 40, t, state);
    valleyMin = Math.min(valleyMin, state.fogDensity);
    valleyMax = Math.max(valleyMax, state.fogDensity);

    sampleAmatholeAtmosphere(1180, 2600, t, state);
    summitMin = Math.min(summitMin, state.fogDensity);
    summitMax = Math.max(summitMax, state.fogDensity);
  }

  assert.ok(valleyMax - valleyMin < 0.0001, `valley fog should remain crisp and calm, got ${valleyMax - valleyMin}`);
  assert.ok(summitMax - summitMin > 0.0008, `summit mist should visibly surge and part over time, got ${summitMax - summitMin}`);
  assert.ok(summitMin >= AMATHOLE_FOG_CONFIG.minDensity && summitMax <= AMATHOLE_FOG_CONFIG.maxDensity);
});

test('worldBuilder mounts three GPU-animated Amathole mist layers with camera sightline fade and wrapping', () => {
  const track = new RallyTrack();
  const scene = makeWorld(track);
  try {
    const banks = scene.world.root.getObjectByName('amathole-mist-banks');
    const ravines = scene.world.root.getObjectByName('amathole-ravine-wisps');
    const veil = scene.world.root.getObjectByName('amathole-local-veil');

    assert.ok(banks && banks.isMesh && banks.geometry.instanceCount > 40);
    assert.ok(ravines && ravines.isMesh && ravines.geometry.instanceCount > 25);
    assert.ok(veil && veil.isMesh && veil.geometry.instanceCount >= 20);
    assert.equal(scene.world.mistMesh, banks);

    for (const layer of [banks, ravines, veil]) {
      assert.ok(layer.material.vertexShader.includes('smoothstep(uFadeNear, uFadeFar, camDist)'));
      assert.ok(layer.material.fog === true);
      assert.ok(layer.material.depthWrite === false);
      assert.ok(layer.material.transparent === true);
    }
    assert.equal(veil.material.uniforms.uWrapToCar.value, 1.0);

    // Update with full AmatholeAtmosphereState at summit
    const atmo = createAmatholeAtmosphereState();
    sampleAmatholeAtmosphere(1280, 4200, 12.5, atmo);
    const carPos = new THREE.Vector3(-40, 118, -1950);
    const carFwd = new THREE.Vector3(0, 0, -1);
    scene.world.updateAtmosphere(12.5, atmo.fogDensity, 0, carPos, carFwd, 22, atmo);

    assert.equal(banks.material.uniforms.uOpacity.value, atmo.highBankOpacity);
    assert.equal(ravines.material.uniforms.uOpacity.value, atmo.valleyWispOpacity);
    assert.equal(veil.material.uniforms.uOpacity.value, atmo.localVeilOpacity);
    assert.deepEqual(veil.material.uniforms.uCarPos.value.toArray(), carPos.toArray());
    assert.ok(banks.material.uniforms.uMistColor.value.equals(atmo.fogColor));

    // Legacy 2-arg call remains backward-compatible
    scene.world.updateAtmosphere(20, 0.0065);
    assert.ok(banks.material.uniforms.uOpacity.value > 0.2);
    assert.ok(veil.material.uniforms.uOpacity.value > 0.1);
  } finally {
    scene.dispose();
  }
});
