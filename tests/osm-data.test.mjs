import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-osm-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/hogsbackOsmData.ts',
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

const {
  HOGSBACK_OSM_LANDMARKS,
  HOGSBACK_OSM_META,
  HOGSBACK_OSM_PEAKS,
  HOGSBACK_R345_PATH_M,
  HOGSBACK_TYHUME_RIVER_M,
} = require(path.join(build, 'hogsbackOsmData.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

test('all three vehicle GLB models are present in public/models/', () => {
  const models = [
    'vehicle_-_subaru_brz_rocket_bunny.glb',
    'ac_-_alfa_romeo_155_v6_ti_free.glb',
    'hoonicorn_ken_block.glb',
  ];
  for (const name of models) {
    const filePath = path.join(root, 'public', 'models', name);
    assert.ok(existsSync(filePath), `missing public/models/${name}`);
    assert.ok(statSync(filePath).size > 100_000, `unexpectedly small GLB: ${name}`);
  }
});

test('extracted Hogsback OSM dataset holds real R345, Tyhume River, peaks, and landmarks', () => {
  assert.ok(HOGSBACK_OSM_META.r345LengthM > 25_000);
  assert.ok(HOGSBACK_R345_PATH_M.length >= 25);
  assert.ok(HOGSBACK_TYHUME_RIVER_M.length >= 2);
  for (const [e, n] of HOGSBACK_R345_PATH_M) {
    assert.ok(Number.isFinite(e) && Number.isFinite(n));
  }
  const peakNames = new Set(HOGSBACK_OSM_PEAKS.map((p) => p.name));
  for (const expected of ["Gaika's Kop", 'The Hogsback', 'Tor Doone', 'Menziesberg', 'Tyume Peak', 'Hogsback Pass']) {
    assert.ok(peakNames.has(expected), `missing OSM peak: ${expected}`);
  }
  const lmNames = new Set(HOGSBACK_OSM_LANDMARKS.map((l) => l.name));
  for (const expected of ['Alice', 'Hogsback', 'Tyhume Bridge']) {
    assert.ok(lmNames.has(expected), `missing OSM landmark: ${expected}`);
  }
});

test('RadarMiniMap is mounted in RallyHud and OSM stage geometry remains wired', () => {
  const mapSrc = readFileSync(path.join(root, 'components', 'OsmRouteMiniMap.tsx'), 'utf8');
  const radarSrc = readFileSync(path.join(root, 'components', 'RadarMiniMap.tsx'), 'utf8');
  const hudSrc = readFileSync(path.join(root, 'components', 'RallyHud.tsx'), 'utf8');
  const worldSrc = readFileSync(path.join(root, 'lib', 'rally', 'worldBuilder.ts'), 'utf8');
  const splineSrc = readFileSync(path.join(root, 'lib', 'rally', 'trackSpline.ts'), 'utf8');

  assert.equal(mapSrc.includes('backdrop-blur'), false);
  assert.equal(mapSrc.includes('animate-pulse'), false);
  assert.equal(radarSrc.includes('backdrop-blur'), false);
  assert.equal(radarSrc.includes('<canvas'), true);
  assert.equal(mapSrc.includes('HOGSBACK_STAGE_CONTROL_POINTS'), true);
  assert.equal(splineSrc.includes('HOGSBACK_STAGE_CONTROL_POINTS'), true);
  assert.equal(hudSrc.includes('RadarMiniMap'), true);
  assert.equal(worldSrc.includes('HOGSBACK_OSM_PEAKS'), true);
});
