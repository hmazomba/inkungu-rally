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
const build = mkdtempSync(path.join(cache, 'wheel-ground-'));
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'),
  'lib/rally/visualGround.ts', '--outDir', build, '--target', 'es2020', '--module', 'commonjs',
  '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--allowImportingTsExtensions', '--rewriteRelativeImportExtensions', '--strict'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const THREE = require('three');
const { VisualGround } = require(path.join(build, 'visualGround.js'));
after(() => rmSync(build, { recursive: true, force: true }));

test('surface sampler agrees with raycasts on transformed, sloped and overlapping triangles', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([
    -12, 0, -8, 12, 2, -8, -12, 1, 8,
    12, 2, -8, 12, 3, 8, -12, 1, 8,
  ], 3));
  const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
  const slope = new THREE.Mesh(geometry, material);
  slope.rotation.y = 0.27;
  slope.position.set(-2, 4, 3);
  slope.updateMatrixWorld(true);
  const deck = new THREE.Mesh(new THREE.PlaneGeometry(4, 4), material);
  deck.rotation.x = -Math.PI / 2;
  deck.position.set(0, 8, 3);
  deck.updateMatrixWorld(true);
  const ground = new VisualGround([slope, deck]);
  const ray = new THREE.Raycaster();
  for (let x = -12; x <= 9; x += 0.79) for (let z = -5; z <= 10; z += 0.83) {
    for (const top of [7, 12]) {
      ray.set(new THREE.Vector3(x, top, z), new THREE.Vector3(0, -1, 0));
      const hit = ray.intersectObjects([slope, deck], false)[0];
      const sampled = ground.heightAt(x, z, top);
      if (!hit) assert.equal(sampled, undefined);
      else assert.ok(Math.abs(sampled - hit.point.y) < 1e-5, `${x},${z}: ${sampled} vs ${hit.point.y}`);
    }
  }
  geometry.dispose(); deck.geometry.dispose(); material.dispose();
});
