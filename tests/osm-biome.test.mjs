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
const build = mkdtempSync(path.join(cache, 'rally-osm-biome-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/geo/hogsbackGpkgLoader.ts',
    'lib/geo/hogsbackNetworkData.ts',
    'lib/geo/hogsbackWorldBundleData.ts',
    'lib/stage/FreeRoamNetworkMesh.ts',
    'lib/stage/OsmBiomeBuilder.ts',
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
const { HOGSBACK_WORLD_BUNDLE } = require(path.join(build, 'geo', 'hogsbackWorldBundleData.js'));
const { FreeRoamNetworkMesh, createNetworkSurfaceQuery } = require(path.join(build, 'stage', 'FreeRoamNetworkMesh.js'));
const {
  GRASS_ROAD_CLEARANCE_M,
  OsmBiomeBuilder,
  TRUNK_ROAD_CLEARANCE_M,
} = require(path.join(build, 'stage', 'OsmBiomeBuilder.js'));

after(() => {
  rmSync(build, { recursive: true, force: true });
});

function withMockCanvas(fn) {
  const previousDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 256,
      height: 256,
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

test('HOGSBACK_WORLD_BUNDLE carries real landcover and hydrology with zero buildings', () => {
  assert.ok(HOGSBACK_WORLD_BUNDLE.roads.segments.length >= 200);
  assert.ok(HOGSBACK_WORLD_BUNDLE.landcover.length >= 15);
  assert.ok(HOGSBACK_WORLD_BUNDLE.hydrology.length >= 5);

  const lcKinds = new Set(HOGSBACK_WORLD_BUNDLE.landcover.map((p) => p.kind));
  for (const required of ['forest', 'scrub', 'grassland', 'water', 'bare_rock']) {
    assert.ok(lcKinds.has(required), `missing landcover kind: ${required}`);
  }
  const forbidden = /(building|residential|house|shack|shed|commercial|industrial)/i;
  for (const p of HOGSBACK_WORLD_BUNDLE.landcover) {
    assert.ok(!forbidden.test(p.kind), `forbidden landcover kind: ${p.kind}`);
    assert.ok(p.ring.length >= 3, 'polygon needs >= 3 vertices');
  }

  const hydroKinds = new Set(HOGSBACK_WORLD_BUNDLE.hydrology.map((h) => h.kind));
  assert.ok(hydroKinds.has('river'), 'missing river hydrology');
  assert.ok(hydroKinds.has('stream'), 'missing stream hydrology');
});

test('OsmBiomeBuilder builds faceted terrain, cleared InstancedMesh trees, colliders, and disposes cleanly', () => {
  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(HOGSBACK_WORLD_BUNDLE.roads, 4, HOGSBACK_WORLD_BUNDLE.hydrology);
    const biome = new OsmBiomeBuilder(HOGSBACK_WORLD_BUNDLE, netMesh);
    const stats = biome.getStats();

    assert.ok(stats.conifers > 100, `expected > 100 conifers, got ${stats.conifers}`);
    assert.ok(stats.broadleafs > 50, `expected > 50 broadleafs, got ${stats.broadleafs}`);
    assert.ok(stats.grassTufts > 100, `expected > 100 grass tufts, got ${stats.grassTufts}`);
    assert.ok(stats.boulders > 20, `expected > 20 boulders, got ${stats.boulders}`);
    assert.equal(stats.colliders, stats.conifers + stats.broadleafs + stats.boulders);

    // Faceted non-indexed terrain with vertexColors & flatShading
    assert.equal(biome.terrainMesh.geometry.index, null, 'terrain must be non-indexed for crisp facets');
    assert.equal(biome.terrainMesh.material.flatShading, true);
    assert.equal(biome.terrainMesh.material.vertexColors, true);

    // Zero buildings/housing anywhere in biome scene graph
    const badNames = [];
    biome.group.traverse((obj) => {
      if (/(shack|shed|house|building|residential)/i.test(obj.name)) badNames.push(obj.name);
    });
    assert.deepEqual(badNames, []);

    // Verify strict road clearance corridor for every instanced trunk, boulder, and grass tuft
    const q = createNetworkSurfaceQuery();
    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();

    const checkClearance = (meshName, minClearance) => {
      const mesh = biome.group.getObjectByName(meshName);
      assert.ok(mesh && mesh.isInstancedMesh, `missing InstancedMesh ${meshName}`);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, mat4);
        pos.setFromMatrixPosition(mat4);
        netMesh.querySurfaceAt(pos.x, pos.z, q);
        if (q.segment) {
          assert.ok(
            q.distanceToCenterM >= q.halfWidth + minClearance - 1e-3,
            `${meshName}[${i}] too close to road: ${q.distanceToCenterM.toFixed(2)}m < ${(q.halfWidth + minClearance).toFixed(2)}m`
          );
        }
      }
    };

    assert.equal(TRUNK_ROAD_CLEARANCE_M, 2.5);
    assert.ok(biome.group.getObjectByName('osm-road-corridor'), 'missing road corridor bank mesh');
    assert.ok(biome.group.getObjectByName('osm-horizon-ring'), 'missing horizon mountain ridge ring');
    assert.ok(biome.group.getObjectByName('osm-cliff-slabs'), 'missing uphill roadside cliff slabs');

    checkClearance('osm-conifer-trunks', TRUNK_ROAD_CLEARANCE_M);
    checkClearance('osm-broadleaf-trunks', TRUNK_ROAD_CLEARANCE_M);
    checkClearance('osm-slate-boulders', TRUNK_ROAD_CLEARANCE_M);
    checkClearance('osm-grass-tufts', GRASS_ROAD_CLEARANCE_M);

    // Wind sway uniform updates without allocation errors
    biome.updateWind(3.5);
    const tier1 = biome.group.getObjectByName('osm-conifer-tier1');
    assert.equal(typeof tier1.material.onBeforeCompile, 'function');

    biome.dispose();
    assert.equal(biome.group.children.length, 0);
    netMesh.dispose();
  });
});

test('FreeRoamNetworkMesh creates DoubleSide road ribbons, roughness/bump maps, -0.75m skirts, hydrology shader, and wet crossing spray', () => {
  const synthNet = {
    origin: { lat: -32.6, lon: 26.9, elevationOffset: 520 },
    nodes: [
      { id: 'n0', x: 0, y: 10, z: 0, degree: 1 },
      { id: 'n1', x: 0, y: 10, z: -60, degree: 1 },
    ],
    segments: [
      {
        id: 's_gravel',
        fromNode: 'n0',
        toNode: 'n1',
        highway: 'track',
        surface: 'gravel',
        width: 7.0,
        points: [
          [0, 10, 0],
          [0, 10, -60],
        ],
      },
    ],
    signs: [],
  };
  const synthHydro = [
    {
      id: 'h_stream',
      kind: 'stream',
      name: 'Ford Creek',
      widthM: 6,
      points: [
        [-20, 9.9, -30],
        [20, 9.9, -30],
      ],
    },
  ];

  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(synthNet, 4, synthHydro);
    const gravel = netMesh.getSurfaceMesh('gravel');
    assert.ok(gravel);
    assert.equal(gravel.material.side, THREE.DoubleSide);
    assert.equal(gravel.material.polygonOffset, true);
    assert.equal(gravel.material.polygonOffsetFactor, -3);
    assert.equal(gravel.material.polygonOffsetUnits, -3);
    assert.equal(gravel.renderOrder, 2);
    assert.ok(gravel.material.roughnessMap, 'expected procedural roughnessMap');
    assert.ok(gravel.material.bumpMap, 'expected procedural bumpMap');
    assert.ok(netMesh.getRoadVertexCountNear(0, -30, 50) > 0, 'expected road vertices near start/center');

    const pos = gravel.geometry.attributes.position;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      minY = Math.min(minY, pos.getY(i));
      maxY = Math.max(maxY, pos.getY(i));
    }
    assert.ok(Math.abs(maxY - minY - 0.75) < 1e-4, `expected 0.75m skirt, got ${maxY - minY}`);

    const hydro = netMesh.getHydrologyMesh();
    assert.ok(hydro && hydro.name === 'osm-hydrology-ribbons');
    assert.ok(hydro.material.isShaderMaterial);
    netMesh.updateWater(4.2);
    assert.equal(hydro.material.uniforms.uTime.value, 4.2);

    const q = createNetworkSurfaceQuery();
    netMesh.querySurfaceAt(0, -10, q);
    assert.equal(q.waterSprayFactor, 0);

    netMesh.querySurfaceAt(0, -30, q);
    assert.equal(q.waterSprayFactor, 1);

    netMesh.dispose();
  });
});

test('FreeRoamNetworkMesh deduplicates identical node-pair edges and stacks surface priorities without z-fighting', () => {
  const synthNet = {
    origin: { lat: -32.6, lon: 26.9, elevationOffset: 520 },
    nodes: [
      { id: 'n0', x: 0, y: 10, z: 0, degree: 2 },
      { id: 'n1', x: 0, y: 10, z: -40, degree: 2 },
      { id: 'n2', x: 40, y: 10, z: -40, degree: 1 },
      { id: 'n3', x: -40, y: 10, z: -40, degree: 1 },
    ],
    segments: [
      {
        id: 'dup_soil',
        fromNode: 'n0',
        toNode: 'n1',
        highway: 'track',
        surface: 'soil',
        width: 5.0,
        points: [
          [0, 10, 0],
          [0, 10, -40],
        ],
      },
      {
        id: 'dup_asphalt',
        fromNode: 'n1',
        toNode: 'n0',
        highway: 'secondary',
        surface: 'asphalt',
        width: 8.0,
        points: [
          [0, 10, -40],
          [0, 10, 0],
        ],
      },
      {
        id: 's_gravel',
        fromNode: 'n1',
        toNode: 'n2',
        highway: 'unclassified',
        surface: 'gravel',
        width: 6.5,
        points: [
          [0, 10, -40],
          [40, 10, -40],
        ],
      },
      {
        id: 's_mud',
        fromNode: 'n1',
        toNode: 'n3',
        highway: 'track',
        surface: 'wet_mud',
        width: 5.5,
        points: [
          [0, 10, -40],
          [-40, 10, -40],
        ],
      },
    ],
    signs: [],
  };

  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(synthNet, 4);
    assert.equal(netMesh.getSurfaceMesh('soil'), undefined, 'lower-priority duplicate soil edge should be dropped');
    const asphalt = netMesh.getSurfaceMesh('asphalt');
    const wetMud = netMesh.getSurfaceMesh('wet_mud');
    const gravel = netMesh.getSurfaceMesh('gravel');
    const junctions = netMesh.group.getObjectByName('free-roam-junction-aprons');
    assert.ok(asphalt && wetMud && gravel && junctions);
    assert.ok(asphalt.renderOrder > wetMud.renderOrder);
    assert.ok(wetMud.renderOrder > gravel.renderOrder);
    assert.ok(gravel.renderOrder > junctions.renderOrder);
    assert.ok(asphalt.material.polygonOffsetFactor < wetMud.material.polygonOffsetFactor);
    assert.ok(wetMud.material.polygonOffsetFactor < gravel.material.polygonOffsetFactor);
    netMesh.dispose();
  });
});

