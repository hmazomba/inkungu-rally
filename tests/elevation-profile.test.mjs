import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const cache = path.join(root, 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const build = mkdtempSync(path.join(cache, 'rally-elev-profile-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/rally/elevationProfile.ts',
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

const {
  buildStageElevationProfile,
  getAltitudeGainM,
  sampleElevationProfileAtProgress,
} = require(path.join(build, 'elevationProfile.js'));
const { RallyTrack, STAGE_SECTORS, STAGE_TOTAL_METERS } = require(path.join(build, 'trackSpline.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

test('elevation profile matches RallyTrack altitude curve from Alice to Hogsback summit', () => {
  const track = new RallyTrack();
  const profile = buildStageElevationProfile(track, 76);

  assert.equal(profile.points.length, 77);
  assert.equal(profile.totalDistanceM, STAGE_TOTAL_METERS);
  assert.ok(profile.minElevationM <= 520);
  assert.ok(profile.maxElevationM >= 1300);

  const start = profile.points[0];
  const end = profile.points[profile.points.length - 1];
  assert.ok(Math.abs(start.elevationM - track.getSampleAtDistance(0).elevationM) <= 1);
  assert.ok(Math.abs(end.elevationM - track.getSampleAtDistance(STAGE_TOTAL_METERS).elevationM) <= 1);
  assert.ok(end.elevationM > start.elevationM + 700, 'stage must climb >700m from Alice to Hogsback');

  for (const pt of profile.points) {
    assert.ok(Number.isFinite(pt.elevationM) && pt.elevationM >= 500 && pt.elevationM <= 1350);
  }

  const forestSector = STAGE_SECTORS.find((s) => s.zone === 'forest');
  assert.ok(forestSector);
  assert.equal(profile.mistStartProgress, forestSector.startM / STAGE_TOTAL_METERS);

  const sawmill = profile.landmarks.find((l) => l.id === 'sawmill');
  const mist = profile.landmarks.find((l) => l.id === 'mist');
  const hogsback = profile.landmarks.find((l) => l.id === 'hogsback');
  assert.ok(sawmill && mist && hogsback);
  assert.ok(sawmill.elevationM > start.elevationM);
  assert.ok(mist.elevationM >= sawmill.elevationM);
  assert.ok(hogsback.elevationM >= 1295);
});

test('sampleElevationProfileAtProgress interpolates cleanly and getAltitudeGainM clamps below valley base', () => {
  const track = new RallyTrack();
  const profile = buildStageElevationProfile(track, 64);

  assert.equal(sampleElevationProfileAtProgress(profile, -0.5), profile.points[0].elevationM);
  assert.equal(sampleElevationProfileAtProgress(profile, 1.5), profile.points[profile.points.length - 1].elevationM);
  const mid = sampleElevationProfileAtProgress(profile, 0.5);
  assert.ok(Math.abs(mid - track.getSampleAtDistance(STAGE_TOTAL_METERS * 0.5).elevationM) <= 10);

  assert.equal(getAltitudeGainM(500), 0);
  assert.equal(getAltitudeGainM(520), 0);
  assert.equal(getAltitudeGainM(1045), 525);
  assert.equal(getAltitudeGainM(1300), 780);
});

test('ElevationProfileMiniMap renders clean static SVG without backdrop-filter or pulsing dots', () => {
  const comp = readFileSync(path.join(root, 'components', 'ElevationProfileMiniMap.tsx'), 'utf8');
  const hud = readFileSync(path.join(root, 'components', 'RallyHud.tsx'), 'utf8');

  assert.equal(comp.includes('backdrop-blur'), false);
  assert.equal(comp.includes('backdrop-filter'), false);
  assert.equal(comp.includes('animate-pulse'), false);
  assert.equal(comp.includes('MIST FOREST'), true);
  assert.equal(hud.includes('ElevationProfileMiniMap'), true);
  assert.equal(hud.includes('getAltitudeGainM'), true);
});
