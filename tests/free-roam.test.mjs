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
const build = mkdtempSync(path.join(cache, 'rally-freeroam-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/geo/hogsbackGpkgLoader.ts',
    'lib/geo/hogsbackNetworkData.ts',
    'lib/stage/FreeRoamNetworkMesh.ts',
    'lib/stage/RoadSignSystem.ts',
    'lib/stage/freeRoamPhysics.ts',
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

const THREE = require('three');
const {
  SURFACE_BLEND_DISTANCE_M,
  SURFACE_PHYSICS,
  getCuratedSpawnPresets,
  getDefaultRoadHalfWidth,
  mapOsmSurfaceTag,
} = require(path.join(build, 'geo', 'hogsbackGpkgLoader.js'));
const { HOGSBACK_FREE_ROAM_NETWORK } = require(path.join(build, 'geo', 'hogsbackNetworkData.js'));
const { FreeRoamNetworkMesh, createNetworkSurfaceQuery } = require(path.join(build, 'stage', 'FreeRoamNetworkMesh.js'));
const { RoadSignSystem } = require(path.join(build, 'stage', 'RoadSignSystem.js'));
const { applyFreeRoamSpawn, stepFreeRoamPhysics120Hz } = require(path.join(build, 'stage', 'freeRoamPhysics.js'));
const { CAR_SPECS } = require(path.join(build, 'rally', 'types.js'));
const { RallyTrack } = require(path.join(build, 'rally', 'trackSpline.js'));
const { createInitialCarState, FIXED_DT } = require(path.join(build, 'rally', 'physics.js'));
const { buildRallyWorld } = require(path.join(build, 'rally', 'worldBuilder.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function withMockCanvas(fn) {
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 128,
      getContext: () => ({
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
        strokeRect() {},
        clearRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        ellipse() {},
        closePath() {},
        fill() {},
        stroke() {},
        fillText() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        setTransform() {},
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
    globalThis.document = previousDocument;
  }
}

test('OSM network graph contains only drivable roads, snapped junctions, and all 4 rally surfaces', () => {
  const net = HOGSBACK_FREE_ROAM_NETWORK;
  assert.ok(net.nodes.length >= 200, `expected >= 200 nodes, got ${net.nodes.length}`);
  assert.ok(net.segments.length >= 200, `expected >= 200 segments, got ${net.segments.length}`);
  assert.ok(net.signs.length >= 150, `expected >= 150 signs, got ${net.signs.length}`);

  const junctions = net.nodes.filter((n) => n.degree >= 3);
  assert.ok(junctions.length >= 40, `expected >= 40 junctions, got ${junctions.length}`);

  const forbidden = new Set(['footway', 'steps', 'path', 'cycleway', 'bridleway', 'pedestrian', 'building']);
  const surfaceCounts = { asphalt: 0, soil: 0, gravel: 0, wet_mud: 0 };

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const seg of net.segments) {
    assert.ok(!forbidden.has(seg.highway), `forbidden highway type: ${seg.highway}`);
    assert.ok(seg.points.length >= 2, `segment ${seg.id} needs >= 2 points`);
    surfaceCounts[seg.surface] += 1;
    for (const p of seg.points) {
      assert.ok(Number.isFinite(p[0]) && Number.isFinite(p[1]) && Number.isFinite(p[2]));
      minX = Math.min(minX, p[0]);
      maxX = Math.max(maxX, p[0]);
      minZ = Math.min(minZ, p[2]);
      maxZ = Math.max(maxZ, p[2]);
    }
  }

  assert.ok(surfaceCounts.asphalt > 0, 'missing asphalt segments');
  assert.ok(surfaceCounts.soil > 0, 'missing soil segments');
  assert.ok(surfaceCounts.gravel > 0, 'missing gravel segments');
  assert.ok(surfaceCounts.wet_mud > 0, 'missing wet_mud ford segment');
  assert.ok(maxX - minX < 20000 && maxZ - minZ < 20000, `network bounds out of range: ${Math.round(maxX - minX)}x${Math.round(maxZ - minZ)}`);

  const presets = getCuratedSpawnPresets(net);
  assert.ok(presets.length >= 5, 'expected >= 5 curated spawn presets');
});

test('mapOsmSurfaceTag and default half-widths are deterministic', () => {
  assert.equal(mapOsmSurfaceTag('asphalt', 'secondary'), 'asphalt');
  assert.equal(mapOsmSurfaceTag('paved', 'residential'), 'asphalt');
  assert.equal(mapOsmSurfaceTag('concrete', 'service'), 'asphalt');
  assert.equal(mapOsmSurfaceTag('gravel', 'track'), 'gravel');
  assert.equal(mapOsmSurfaceTag('compacted', 'residential'), 'gravel');
  assert.equal(mapOsmSurfaceTag('dirt', 'track'), 'soil');
  assert.equal(mapOsmSurfaceTag('earth', 'residential'), 'soil');
  assert.equal(mapOsmSurfaceTag('mud', 'track'), 'wet_mud');
  assert.equal(mapOsmSurfaceTag(null, 'secondary'), 'gravel');
  assert.equal(mapOsmSurfaceTag(null, 'track'), 'soil');

  assert.equal(getDefaultRoadHalfWidth('asphalt', 'secondary'), 3.8);
  assert.equal(getDefaultRoadHalfWidth('soil', 'track'), 3.2);
  assert.equal(getDefaultRoadHalfWidth('gravel', 'residential'), 3.4);
});

test('FreeRoamNetworkMesh batches 4 surfaces with polygonOffset, -0.75m skirts, and 8m blend', () => {
  const synthNet = {
    origin: { lat: -32.6, lon: 26.9, elevationOffset: 520 },
    nodes: [
      { id: 'n0', x: 0, y: 10, z: 0, degree: 1 },
      { id: 'n1', x: 0, y: 10, z: -40, degree: 2 },
      { id: 'n2', x: 0, y: 14, z: -80, degree: 1 },
    ],
    segments: [
      {
        id: 's_asphalt',
        fromNode: 'n0',
        toNode: 'n1',
        ref: 'R345',
        name: 'Main Road',
        highway: 'secondary',
        surface: 'asphalt',
        width: 7.6,
        points: [
          [0, 10, 0],
          [0, 10, -40],
        ],
      },
      {
        id: 's_soil',
        fromNode: 'n1',
        toNode: 'n2',
        name: 'Forestry Track',
        highway: 'track',
        surface: 'soil',
        width: 6.8,
        points: [
          [0, 10, -40],
          [0, 14, -80],
        ],
      },
    ],
    signs: [],
  };

  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(synthNet);
    const asphaltMesh = netMesh.getSurfaceMesh('asphalt');
    const soilMesh = netMesh.getSurfaceMesh('soil');
    assert.ok(asphaltMesh && soilMesh, 'expected asphalt and soil meshes');
    assert.equal(asphaltMesh.material.polygonOffset, true);
    assert.equal(soilMesh.material.polygonOffset, true);

    // Check -0.75m downward side-skirts exist on ribbon geometry
    const pos = asphaltMesh.geometry.attributes.position;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      minY = Math.min(minY, pos.getY(i));
      maxY = Math.max(maxY, pos.getY(i));
    }
    assert.ok(Math.abs(maxY - minY - 0.75) < 1e-4, `expected 0.75m skirt depth, got ${maxY - minY}`);

    const q = createNetworkSurfaceQuery();
    // Deep inside asphalt segment -> unblended asphalt grip
    netMesh.querySurfaceAt(0, -10, q);
    assert.equal(q.surface, 'asphalt');
    assert.equal(q.blendFactor, 0);
    assert.equal(q.lateralGrip, SURFACE_PHYSICS.asphalt.lateralGrip);

    // Right near the join within 8m -> smooth blend toward soil
    assert.equal(SURFACE_BLEND_DISTANCE_M, 8.0);
    netMesh.querySurfaceAt(0, -39.5, q);
    assert.equal(q.surface, 'asphalt');
    assert.equal(q.secondarySurface, 'soil');
    assert.ok(q.blendFactor > 0.25 && q.blendFactor <= 0.5);
    assert.ok(
      q.lateralGrip < SURFACE_PHYSICS.asphalt.lateralGrip &&
        q.lateralGrip > SURFACE_PHYSICS.soil.lateralGrip,
      'expected smoothly blended lateralGrip across surface join'
    );

    // Ground sheet must never bury nearby road decks
    const ground = netMesh.buildGroundSheet();
    const gPos = ground.geometry.attributes.position;
    for (let i = 0; i < gPos.count; i++) {
      const gx = gPos.getX(i);
      const gz = gPos.getZ(i);
      const gq = netMesh.querySurfaceAt(gx, gz, q);
      if (gq.segment && gq.distanceToCenterM <= gq.halfWidth + 4) {
        assert.ok(gPos.getY(i) < gq.groundY, 'ground vertex buried road deck');
      }
    }

    netMesh.dispose();
  });
});

test('RoadSignSystem caches CanvasTextures by (kind, label, surface) and culls far signs', () => {
  withMockCanvas(() => {
    const signs = HOGSBACK_FREE_ROAM_NETWORK.signs;
    const sys = new RoadSignSystem(signs);
    const cached = sys.getCachedTextureCount();
    assert.ok(cached > 0, 'expected cached CanvasTextures');
    assert.ok(cached < signs.length, `expected texture deduplication: ${cached} < ${signs.length}`);

    const entries = sys.barriers.getAll();
    assert.equal(entries.length, signs.length);
    for (const e of entries) {
      assert.ok(e.obb && e.obb.halfD <= 0.12, 'expected tight sign post OBB depth');
    }

    const first = signs[0].position;
    sys.updateCulling(new THREE.Vector3(first[0], first[1], first[2]));
    assert.equal(sys.signGroups[0].visible, true);

    sys.updateCulling(new THREE.Vector3(first[0] + 500, first[1], first[2] + 500));
    assert.equal(sys.signGroups[0].visible, false);

    sys.dispose();
  });
});

test('stepFreeRoamPhysics120Hz accelerates faster on asphalt than wet_mud', () => {
  const makeStraightNet = (surface) => ({
    origin: { lat: -32.6, lon: 26.9, elevationOffset: 520 },
    nodes: [
      { id: 'a', x: 0, y: 2, z: 0, degree: 1 },
      { id: 'b', x: 0, y: 2, z: -200, degree: 1 },
    ],
    segments: [
      {
        id: 'seg',
        fromNode: 'a',
        toNode: 'b',
        highway: 'secondary',
        surface,
        width: 7.6,
        points: [
          [0, 2, 0],
          [0, 2, -200],
        ],
      },
    ],
    signs: [],
  });

  const runOnSurface = (surface) =>
    withMockCanvas(() => {
      const net = makeStraightNet(surface);
      const netMesh = new FreeRoamNetworkMesh(net);
      const track = new RallyTrack();
      const state = createInitialCarState(track);
      applyFreeRoamSpawn(state, net.segments[0]);
      const spec = CAR_SPECS.alfa155;
      for (let i = 0; i < 180; i++) {
        stepFreeRoamPhysics120Hz(
          state,
          { throttle: 1, brake: 0, steer: 0, handbrake: false },
          netMesh,
          FIXED_DT,
          spec
        );
      }
      netMesh.dispose();
      return state.speedMs;
    });

  const asphaltSpeed = runOnSurface('asphalt');
  const mudSpeed = runOnSurface('wet_mud');
  assert.ok(asphaltSpeed > mudSpeed + 2.0, `expected asphalt (${asphaltSpeed.toFixed(2)}) faster than wet_mud (${mudSpeed.toFixed(2)})`);
});

test('worldBuilder contains zero shacks, sheds, or housing props', () => {
  withMockCanvas(() => {
    const track = new RallyTrack();
    const material = new THREE.MeshStandardMaterial();
    const texture = new THREE.Texture();
    const materials = new Proxy({}, { get: () => material });
    const textures = new Proxy({}, { get: () => texture });
    const world = buildRallyWorld(track, materials, materials, textures);
    const badNames = [];
    world.root.traverse((obj) => {
      if (/(shack|shed|house|building|corrugated)/i.test(obj.name)) {
        badNames.push(obj.name);
      }
    });
    assert.deepEqual(badNames, [], `found unexpected building objects: ${badNames.join(', ')}`);
    world.disposeEnvironment();
    world.dispose();
  });
});
