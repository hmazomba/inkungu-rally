import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { root } from '../scripts/audit/runtime.mjs';
import { checkRepeats, compareBaseline, makeBaseline, validateBaseline } from '../scripts/audit/report.mjs';

const baseline = JSON.parse(readFileSync(path.join(root, 'docs/rally-audit-baseline.json'), 'utf8'));
const copy = () => structuredClone(baseline.scenarios);

test('baseline accepts unchanged measurements and tiny continuous floating-point variation', () => {
  assert.deepEqual(compareBaseline(baseline, copy()), []);
  const scenarios = copy();
  scenarios[0].metrics.progressM += 1e-7;
  scenarios[0].evidence.traceSha256 = 'different-runtime-trace';
  assert.deepEqual(compareBaseline(baseline, scenarios), [], 'cross-runtime traces must not be golden hashes');
});

test('baseline catches changed physics metrics, exact frame counts and lost coverage', () => {
  const scenarios = copy();
  scenarios[0].metrics.progressM += 0.1;
  scenarios[0].metrics.offRoadFrames++;
  scenarios[0].evidence.surfaces = ['dry_clay'];
  const changes = compareBaseline(baseline, scenarios);
  assert.ok(changes.some((change) => change.metric === 'progressM' && change.delta > 0.09));
  assert.ok(changes.some((change) => change.metric === 'offRoadFrames' && change.tolerance === 0));
  assert.ok(changes.some((change) => change.reason.includes('coverage')));
});

test('missing, extra, duplicate and failed scenarios cannot silently pass', () => {
  assert.ok(compareBaseline(baseline, copy().slice(1)).some((change) => change.reason === 'missing scenario'));
  const extra = copy();
  extra.push({ ...structuredClone(extra[0]), id: 'unexpected' });
  assert.ok(compareBaseline(baseline, extra).some((change) => change.reason === 'unexpected scenario'));
  const duplicate = copy();
  duplicate.push(structuredClone(duplicate[0]));
  assert.throws(() => compareBaseline(baseline, duplicate), /duplicate scenario/);
  const failed = copy();
  failed[0].status = 'fail';
  failed[0].error = 'brakes did not slow car';
  assert.ok(compareBaseline(baseline, failed).some((change) => change.reason === failed[0].error));
  assert.throws(() => makeBaseline(baseline.environment, failed), /failed baseline/);
});

test('missing and non-finite metrics, bad schema and weakened tolerances fail closed', () => {
  for (const value of [NaN, Infinity, null, '1142']) {
    const scenarios = copy();
    scenarios[0].metrics.progressM = value;
    assert.throws(() => compareBaseline(baseline, scenarios), /non-finite metric/);
  }
  const scenarios = copy();
  delete scenarios[0].metrics.progressM;
  assert.ok(compareBaseline(baseline, scenarios).some((change) => change.reason === 'metric set changed'));
  assert.throws(() => validateBaseline({ ...baseline, protocol: 'stale-v0' }), /protocol mismatch/);
  assert.throws(() => validateBaseline({ ...baseline, tolerance: { absolute: 1, relative: 1 } }), /exceeds protocol/);
});

test('repeat gate detects tick-trace divergence even with identical aggregate metrics', () => {
  assert.deepEqual(checkRepeats([copy(), copy()]), []);
  const second = copy();
  second[0].evidence.traceSha256 = 'diverged';
  assert.equal(checkRepeats([copy(), second]).length, 1);
  assert.throws(() => checkRepeats([copy()]), /at least two/);
});

test('CLI reports a missing baseline, exits nonzero, and does not create an accepted baseline', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'rally-audit-test-'));
  try {
    const missing = path.join(directory, 'missing.json');
    const result = spawnSync(process.execPath, ['scripts/rally-audit.mjs', '--baseline', missing,
      '--output', directory], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout + result.stderr);
    const report = JSON.parse(readFileSync(path.join(directory, 'report.json'), 'utf8'));
    assert.equal(report.status, 'fail');
    assert.ok(report.errors.some((error) => error.includes('ENOENT')));
    assert.ok(report.scenarios.length > 30 && report.scenarios.every((scenario) => scenario.status === 'pass'));
    assert.throws(() => readFileSync(missing), /ENOENT/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
