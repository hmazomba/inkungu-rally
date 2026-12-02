import assert from 'node:assert/strict';
import { PROTOCOL } from './scenarios.mjs';

export const TOLERANCE = { absolute: 1e-6, relative: 1e-7 };

function indexResults(results) {
  assert.ok(Array.isArray(results) && results.length > 0, 'empty or missing scenarios');
  const index = new Map();
  for (const result of results) {
    assert.ok(typeof result.id === 'string' && result.id.length > 0, 'missing scenario ID');
    assert.ok(!index.has(result.id), `duplicate scenario: ${result.id}`);
    assert.ok(result.status === 'pass' || result.status === 'fail', `${result.id}: invalid status`);
    assert.ok(result.metrics && typeof result.metrics === 'object' && !Array.isArray(result.metrics),
      `${result.id}: missing metrics`);
    const entries = Object.entries(result.metrics);
    assert.ok(result.status === 'fail' || entries.length > 0, `${result.id}: empty metrics`);
    for (const [key, value] of entries) {
      assert.ok(typeof value === 'number' && Number.isFinite(value), `${result.id}/${key}: non-finite metric`);
    }
    index.set(result.id, result);
  }
  return index;
}

export function validateBaseline(baseline) {
  assert.equal(baseline.protocol, PROTOCOL, 'baseline protocol mismatch');
  assert.ok(baseline.environment?.commit, 'baseline missing source revision');
  const { absolute, relative } = baseline.tolerance ?? {};
  for (const value of [absolute, relative]) {
    assert.ok(Number.isFinite(value) && value >= 0, 'invalid baseline tolerance');
  }
  // A baseline must not silently weaken the protocol's regression thresholds.
  assert.ok(absolute <= TOLERANCE.absolute && relative <= TOLERANCE.relative, 'baseline tolerance exceeds protocol');
  const index = indexResults(baseline.scenarios);
  for (const result of index.values()) assert.equal(result.status, 'pass', 'cannot accept a failed baseline');
  return baseline;
}

export function makeBaseline(environment, scenarios) {
  return validateBaseline({ protocol: PROTOCOL, environment, tolerance: TOLERANCE, scenarios });
}

export function compareBaseline(baseline, scenarios) {
  validateBaseline(baseline);
  const actual = indexResults(scenarios), expected = indexResults(baseline.scenarios);
  const changes = [];
  for (const id of new Set([...expected.keys(), ...actual.keys()])) {
    const before = expected.get(id), after = actual.get(id);
    if (!before || !after) {
      changes.push({ scenario: id, reason: before ? 'missing scenario' : 'unexpected scenario' });
      continue;
    }
    if (after.status !== 'pass') {
      changes.push({ scenario: id, reason: after.error ?? 'scenario failed' });
      continue;
    }
    for (const key of new Set([...Object.keys(before.metrics), ...Object.keys(after.metrics)])) {
      const value = after.metrics[key], reference = before.metrics[key];
      if (value === undefined || reference === undefined) {
        changes.push({ scenario: id, metric: key, reason: 'metric set changed' });
        continue;
      }
      // Frame/event counts are exact; continuous quantities allow small cross-platform FP drift.
      const count = /Frames$|^impacts$/.test(key);
      const tolerance = count ? 0 : Math.max(baseline.tolerance.absolute,
        Math.abs(reference) * baseline.tolerance.relative);
      if (Math.abs(value - reference) > tolerance) {
        changes.push({ scenario: id, metric: key, expected: reference, actual: value,
          delta: value - reference, tolerance, reason: 'outside baseline tolerance' });
      }
    }
    // Trace hashes are compared between repeats, never across runtimes or revisions.
    const evidence = (result) => {
      const { traceSha256: _traceSha256, ...rest } = result.evidence ?? {};
      return rest;
    };
    if (JSON.stringify(evidence(before)) !== JSON.stringify(evidence(after))) {
      changes.push({ scenario: id, reason: 'fixture or surface/zone coverage changed' });
    }
  }
  return changes;
}

export function checkRepeats(runs) {
  assert.ok(runs.length >= 2, 'at least two repeats are required');
  runs.forEach(indexResults);
  const failures = [];
  for (let i = 1; i < runs.length; i++) {
    if (JSON.stringify(runs[i]) !== JSON.stringify(runs[0])) {
      failures.push(`Repeat ${i + 1} differs from repeat 1 (metrics, coverage, status or tick trace)`);
    }
  }
  return failures;
}

export function markdownReport(report) {
  const lines = [
    '# Inkungu Rally audit', '',
    `Objective result: **${report.status.toUpperCase()}**. Human rally-authenticity review: **NOT RUN**.`, '',
    `Protocol: \`${report.protocol}\`. Commit: \`${report.environment.commit}\`. Dirty tree: ${report.environment.dirty}.`,
    `Node ${report.environment.node}; ${report.environment.platform}/${report.environment.arch}; ` +
      `TypeScript ${report.environment.typescript}; Three.js r${report.environment.three}.`,
    `Repeats completed: ${report.completedRepeats}/${report.repeats}; deterministic: ` +
      `${report.completedRepeats >= 2 ? report.determinism.length === 0 : 'unverified'}; baseline: ${report.baselineMode}.`, '',
    '| Scenario | Result | Metrics |', '| --- | --- | --- |',
  ];
  for (const scenario of report.scenarios) {
    const metrics = Object.entries(scenario.metrics).map(([key, value]) => `${key}=${Number(value.toFixed(6))}`).join('; ');
    lines.push(`| ${scenario.id} | ${scenario.status} | ${metrics || scenario.error?.replaceAll('|', '/') || ''} |`);
  }
  lines.push('', '## Failures and baseline differences', '');
  const failures = [...report.errors, ...report.determinism, ...report.changes.map((change) => JSON.stringify(change))];
  lines.push(...(failures.length ? failures.map((failure) => `- ${failure}`) : ['None.']));
  lines.push('', '## Limits', '', ...report.limits.map((limit) => `- ${limit}`), '');
  return lines.join('\n');
}
