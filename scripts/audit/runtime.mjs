import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

// Keep output beneath node_modules so the compiled simulation resolves the same Three.js.
export function loadSimulation() {
  const cache = path.join(root, 'node_modules', '.cache');
  mkdirSync(cache, { recursive: true });
  const directory = mkdtempSync(path.join(cache, 'rally-audit-'));
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    const compile = spawnSync(process.execPath, [
      require.resolve('typescript/bin/tsc'),
      'lib/rally/physics.ts', 'lib/rally/offRoadRecovery.ts', 'lib/rally/obstacles.ts',
      '--outDir', directory, '--target', 'es2020', '--module', 'commonjs',
      '--moduleResolution', 'node', '--esModuleInterop', '--skipLibCheck', '--strict',
    ], { cwd: root, encoding: 'utf8' });
    assert.equal(compile.status, 0, compile.error?.message ?? compile.stdout + compile.stderr);
    return {
      THREE: require('three'),
      ...require(path.join(directory, 'physics.js')),
      ...require(path.join(directory, 'trackSpline.js')),
      ...require(path.join(directory, 'types.js')),
      ...require(path.join(directory, 'offRoadRecovery.js')),
      ...require(path.join(directory, 'obstacles.js')),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}

export function environment() {
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  return {
    commit: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain').length > 0,
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    typescript: require('typescript/package.json').version,
    three: require('three').REVISION,
    sourceSha256: Object.fromEntries([
      'lib/rally/physics.ts', 'lib/rally/trackSpline.ts', 'lib/rally/water.ts', 'lib/rally/types.ts',
      'lib/rally/offRoadRecovery.ts', 'lib/rally/obstacles.ts', 'scripts/audit/scenarios.mjs', 'bun.lock',
    ].map((file) => [file, createHash('sha256').update(readFileSync(path.join(root, file))).digest('hex')])),
  };
}
