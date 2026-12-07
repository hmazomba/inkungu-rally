import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('..', import.meta.url));
const out = mkdtempSync(path.join(root, 'node_modules', '.cache', 'race-lifecycle-'));
const compile = spawnSync(process.execPath, [require.resolve('typescript/bin/tsc'), 'lib/rally/raceLifecycle.ts', '--outDir', out,
  '--target', 'es2020', '--module', 'commonjs', '--lib', 'es2020,dom', '--skipLibCheck', '--strict'], { cwd: root, encoding: 'utf8' });
assert.equal(compile.status, 0, compile.stdout + compile.stderr);
const race = require(path.join(out, 'raceLifecycle.js'));
test('countdown holds timer at zero; clock starts on GO and finish freezes exactly once', () => {
  const s = race.createRaceLifecycle();
  race.advanceRaceClock(s, 2.5); assert.equal(s.elapsedSec, 0);
  race.advanceRaceClock(s, 0.5); assert.equal(s.countdownSec, 0); assert.equal(s.elapsedSec, 0);
  race.advanceRaceClock(s, 1); assert.equal(s.elapsedSec, 1);
  s.nextGate = 2; assert.equal(race.finishRace(s, 2), 1);
  race.advanceRaceClock(s, 9); assert.equal(s.elapsedSec, 1); assert.equal(race.finishRace(s, 2), null);
});
test('ordered route gate accepts normal crossing and rejects wrong order, reverse, skip, and teleport', () => {
  const s = race.createRaceLifecycle(); s.countdownSec = 0;
  assert.equal(race.awardRouteGate(s, 0, 100, 99, 101, true), true);
  assert.equal(race.awardRouteGate(s, 2, 200, 199, 201, true), false);
  assert.equal(race.awardRouteGate(s, 1, 200, 201, 199, true), false);
  assert.equal(race.awardRouteGate(s, 1, 200, 150, 250, true), false);
  assert.equal(race.awardRouteGate(s, 1, 200, 0, 2200, true), false);
  assert.equal(s.nextGate, 1);
});
test('restart lifecycle clears gates and timer while PB persistence retains the fastest time', () => {
  const s = race.createRaceLifecycle(24); s.countdownSec = 0; s.elapsedSec = 30; s.nextGate = 3; s.finished = true;
  const restarted = race.createRaceLifecycle(s.bestTimeSec);
  assert.equal(restarted.elapsedSec, 0); assert.equal(restarted.nextGate, 0); assert.equal(restarted.finished, false);
  const values = new Map(); const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  assert.equal(race.saveBestTime(storage, 'pb', 30), 30);
  assert.equal(race.saveBestTime(storage, 'pb', 20), 20);
  assert.equal(race.saveBestTime(storage, 'pb', 25), 20);
});
test.after(() => rmSync(out, { recursive: true, force: true }));
