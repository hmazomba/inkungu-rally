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
const build = mkdtempSync(path.join(cache, 'rally-road-fillet-'));
const compile = spawnSync(
  process.execPath,
  [
    require.resolve('typescript/bin/tsc'),
    'lib/geo/hogsbackGpkgLoader.ts',
    'lib/geo/hogsbackNetworkData.ts',
    'lib/stage/roadFillet.ts',
    'lib/stage/FreeRoamNetworkMesh.ts',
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
const { HOGSBACK_FREE_ROAM_NETWORK } = require(path.join(build, 'geo', 'hogsbackNetworkData.js'));
const { computeDeflections, filletAndResampleRoad } = require(path.join(build, 'stage', 'roadFillet.js'));
const { FreeRoamNetworkMesh } = require(path.join(build, 'stage', 'FreeRoamNetworkMesh.js'));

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

test('filletAndResampleRoad rounds sharp >25 deg hairpin, smooths elevation, and pins exact endpoints', () => {
  const hairpin = [
    [0, 10, 0],
    [0, 10, -80],
    [55, 22, -25], // >130 deg hairpin with sudden vertical jump
    [120, 22, -25],
  ];
  const res = filletAndResampleRoad(hairpin);
  assert.ok(res.before.maxDeg > 90, `expected sharp hairpin before fillet, got ${res.before.maxDeg}`);
  assert.ok(
    res.after.maxDeg < res.before.maxDeg * 0.35,
    `expected dramatic corner smoothing: before=${res.before.maxDeg.toFixed(1)} after=${res.after.maxDeg.toFixed(1)}`
  );
  assert.ok(res.filletedCount >= 2, `expected >= 2 filleted corners, got ${res.filletedCount}`);

  // Intersection anchors must remain exact
  const first = res.points[0];
  const last = res.points[res.points.length - 1];
  assert.ok(Math.hypot(first[0] - 0, first[1] - 10, first[2] - 0) < 1e-4);
  assert.ok(Math.hypot(last[0] - 120, last[1] - 22, last[2] - -25) < 1e-4);
});

test('FreeRoamNetworkMesh fillets real Hogsback OSM network, uses smooth normals (flatShading:false), and toggles wireframe', () => {
  withMockCanvas(() => {
    const netMesh = new FreeRoamNetworkMesh(HOGSBACK_FREE_ROAM_NETWORK);
    const stats = netMesh.getFilletStats();
    console.log('Fillet verification stats:', stats);

    assert.ok(stats.beforeMaxDeflectionDeg > 90);
    assert.ok(stats.filletedCornerCount > 100);
    assert.ok(
      stats.afterMaxDeflectionDeg < stats.beforeMaxDeflectionDeg * 0.45,
      `expected real Hogsback max deflection to drop drastically: ${stats.beforeMaxDeflectionDeg} -> ${stats.afterMaxDeflectionDeg}`
    );

    // Every road surface ribbon uses smooth shading (flatShading: false) with finite unit normals
    for (const surf of ['asphalt', 'soil', 'gravel', 'wet_mud']) {
      const mesh = netMesh.getSurfaceMesh(surf);
      assert.ok(mesh, `missing mesh for ${surf}`);
      assert.equal(mesh.material.flatShading, false, `${surf} road must not use flatShading`);
      const nAttr = mesh.geometry.attributes.normal;
      assert.ok(nAttr && nAttr.count > 0);
      for (let i = 0; i < Math.min(200, nAttr.count); i++) {
        const len = Math.hypot(nAttr.getX(i), nAttr.getY(i), nAttr.getZ(i));
        assert.ok(Math.abs(len - 1) < 0.02, `non-unit normal on ${surf}[${i}]: ${len}`);
      }
    }

    // Wireframe inspection toggle works cleanly across road surfaces & junction caps
    netMesh.setWireframe(true);
    assert.equal(netMesh.getSurfaceMesh('asphalt').material.wireframe, true);
    assert.equal(netMesh.group.getObjectByName('free-roam-junction-aprons').material.wireframe, true);
    netMesh.setWireframe(false);
    assert.equal(netMesh.getSurfaceMesh('asphalt').material.wireframe, false);

    // Spot-check sharpest real segment after fillet
    const sharpPts = netMesh.densePointsBySegId.get(stats.sharpestSegmentId);
    const sharpCheck = computeDeflections(sharpPts, 25);
    assert.ok(
      sharpCheck.maxDeg < 35,
      `sharpest segment ${stats.sharpestSegmentId} still too angular: ${sharpCheck.maxDeg.toFixed(1)} deg`
    );

    netMesh.dispose();
  });
});
