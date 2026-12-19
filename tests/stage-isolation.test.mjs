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
const build = mkdtempSync(path.join(cache, 'rally-stage-iso-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/geo/hogsbackGpkgLoader.ts',
    'lib/geo/hogsbackNetworkData.ts',
    'lib/geo/sectionAnalyzer.ts',
    'lib/geo/stageIsolator.ts',
    'lib/stage/roadFillet.ts',
    'lib/stage/stageCutter.ts',
    'lib/stage/FreeRoamNetworkMesh.ts',
    'lib/stage/RoadSignSystem.ts',
    'lib/stage/StageAreaBuilder.ts',
    'lib/rally/obstacles.ts',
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
    '--skipLibCheck',
    '--strict',
  ],
  { cwd: root, encoding: 'utf8' }
);
assert.equal(compile.status, 0, compile.stdout + compile.stderr);

const { HOGSBACK_FREE_ROAM_NETWORK } = require(path.join(build, 'geo', 'hogsbackNetworkData.js'));
const { getCuratedHogsbackStages } = require(path.join(build, 'stage', 'stageCutter.js'));
const { isolateStageArea, STAGE_SPUR_MAX_LENGTH_M } = require(path.join(build, 'geo', 'stageIsolator.js'));
const { StageAreaBuilder, SIGN_ROAD_CLEARANCE_M } = require(path.join(build, 'stage', 'StageAreaBuilder.js'));
const { createNetworkSurfaceQuery, FreeRoamNetworkMesh } = require(path.join(build, 'stage', 'FreeRoamNetworkMesh.js'));
const { RoadSignSystem } = require(path.join(build, 'stage', 'RoadSignSystem.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function withMockCanvas(fn) {
  const prev = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 256,
      getContext: () => ({
        fillRect() {},
        strokeRect() {},
        clearRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        fillText() {},
        arc() {},
        ellipse() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4) }),
        putImageData() {},
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'center',
        textBaseline: 'middle',
      }),
    }),
  };
  try {
    return fn();
  } finally {
    globalThis.document = prev;
  }
}

test('isolateStageArea + StageAreaBuilder isolate Hogsback stages, fix corner counts, truncate spurs <=20m, and keep centerlines on-road', () => {
  const stages = getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK);
  assert.ok(stages.length >= 8);

  const tarmacPass = stages.find((s) => s.id === 'tarmac-3') ?? stages[0];
  const gravelSwitch = stages.find((s) => s.name.includes('Gravel Switchbacks')) ?? stages[4];

  for (const st of [tarmacPass, gravelSwitch]) {
    const bundle = isolateStageArea(HOGSBACK_FREE_ROAM_NETWORK, st);
    assert.ok(bundle.finishRunout.runOutLengthM >= 60, 'finish braking zone must be >= 60m');
    assert.equal(bundle.startCompound.clearSightlineRangeM[0], -15);
    assert.equal(bundle.startCompound.clearSightlineRangeM[1], 25);

    // Every truncated spur must be <= 20m
    for (const spur of bundle.truncatedSpurs) {
      let len = 0;
      for (let i = 1; i < spur.points.length; i++) {
        len += Math.hypot(
          spur.points[i][0] - spur.points[i - 1][0],
          spur.points[i][2] - spur.points[i - 1][2]
        );
      }
      assert.ok(len <= STAGE_SPUR_MAX_LENGTH_M + 0.1, `spur ${spur.id} too long: ${len.toFixed(1)}m`);
    }

    // Check StageAreaBuilder verification report & sign clearance
    withMockCanvas(() => {
      const area = new StageAreaBuilder(bundle, 4);
      const stats = area.getStats();
      assert.equal(typeof stats.severedLoopCount, 'number');
      assert.equal(typeof stats.sealedJunctionCount, 'number');
      assert.equal(typeof stats.truncatedSpurCount, 'number');
      assert.equal(typeof stats.culledSignCount, 'number');
      assert.ok(stats.resampledCornerCount >= 1);
      assert.ok(Object.keys(stats.surfaceBreakdown).length >= 1);
      assert.ok(area.group.getObjectByName('stage-area-active-ribbon'));
      assert.ok(area.group.getObjectByName('stage-area-compounds'));

      // Single source of truth: every sample along the isolated centerline is strictly on-road
      const q = createNetworkSurfaceQuery();
      for (let i = 0; i < bundle.corridorSamples.length; i += 3) {
        const s = bundle.corridorSamples[i];
        area.querySurfaceAt(s.x, s.z, q);
        assert.equal(q.onRoad, true, `false off-road at stage sample ${i} (${s.distance.toFixed(1)}m)`);
      }

      // Every placed chevron and closure barrier respects roadHalfWidth + 1.4m clearance
      const chevrons = area.group.getObjectByName('stage-area-runoff-chevrons');
      if (chevrons) {
        for (const sg of chevrons.children) {
          assert.ok(
            area.isClearOfStageRoad(sg.position.x, sg.position.z, SIGN_ROAD_CLEARANCE_M - 1e-3),
            `chevron placed too close to road: ${sg.position.x},${sg.position.z}`
          );
        }
      }

      area.dispose();
      assert.equal(area.group.children.length, 0);
    });
  }
});

test('RoadSignSystem clears all encroaching signs when wired to FreeRoamNetworkMesh.isClearOfAllRoads', () => {
  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(HOGSBACK_FREE_ROAM_NETWORK, 4);
    const signSys = new RoadSignSystem(
      HOGSBACK_FREE_ROAM_NETWORK.signs,
      4,
      (x, z, pad) => netMesh.isClearOfAllRoads(x, z, pad)
    );
    assert.ok(signSys.signGroups.length > 0);
    for (const g of signSys.signGroups) {
      assert.ok(
        netMesh.isClearOfAllRoads(g.position.x, g.position.z, 1.0),
        `sign ${g.name} still encroaches on a road ribbon`
      );
    }
    signSys.dispose();
    netMesh.dispose();
  });
});

test('Curated tarmac stages report honest resampled corner counts (> 1)', () => {
  const stages = getCuratedHogsbackStages(HOGSBACK_FREE_ROAM_NETWORK);
  const tarmac = stages.filter((s) => s.id.startsWith('tarmac-'));
  assert.ok(tarmac.length >= 2);
  for (const s of tarmac) {
    console.info('[TarmacStageCorners]', s.id, s.name, s.lengthMeters + 'm', 'corners:', s.cornerCount);
    assert.ok(s.cornerCount > 1, `expected > 1 resampled corners on ${s.id}, got ${s.cornerCount}`);
  }
});
