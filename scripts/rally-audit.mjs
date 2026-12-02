import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { loadSimulation, environment, root } from './audit/runtime.mjs';
import { LIMITS, PROTOCOL, runScenarios } from './audit/scenarios.mjs';
import { checkRepeats, compareBaseline, makeBaseline, markdownReport } from './audit/report.mjs';

const { values } = parseArgs({ options: {
  baseline: { type: 'string', default: 'docs/rally-audit-baseline.json' },
  output: { type: 'string', default: 'artifacts/rally-audit' },
  repeats: { type: 'string', default: '2' },
  'write-baseline': { type: 'boolean', default: false },
} });
const repeats = Number(values.repeats);
if (!Number.isInteger(repeats) || repeats < 2 || repeats > 10) {
  throw new Error('--repeats must be an integer between 2 and 10');
}
const baselinePath = path.resolve(root, values.baseline);
const output = path.resolve(root, values.output);
const report = { protocol: PROTOCOL, environment: environment(), repeats,
  completedRepeats: 0,
  baselineMode: values['write-baseline'] ? 'capture' : 'compare', baselinePath: values.baseline,
  status: 'fail', scenarios: [], determinism: [], changes: [], errors: [], limits: LIMITS };
let simulation;
try {
  simulation = loadSimulation();
  const runs = [];
  for (let repeat = 0; repeat < repeats; repeat++) {
    runs.push(runScenarios(simulation));
    report.completedRepeats = runs.length;
    console.log(`Audit repeat ${repeat + 1}/${repeats}: ${runs[repeat].filter((result) => result.status === 'pass').length}/${runs[repeat].length} scenarios passed`);
  }
  report.scenarios = runs[0];
  report.determinism = checkRepeats(runs);
  for (const result of report.scenarios) {
    if (result.status !== 'pass') report.errors.push(`${result.id}: ${result.error}`);
  }
  if (report.errors.length === 0 && report.determinism.length === 0) {
    if (values['write-baseline']) {
      const baseline = makeBaseline(report.environment, report.scenarios);
      mkdirSync(path.dirname(baselinePath), { recursive: true });
      writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + '\n');
    } else {
      report.changes = compareBaseline(JSON.parse(readFileSync(baselinePath, 'utf8')), report.scenarios);
    }
  }
  if (report.errors.length === 0 && report.determinism.length === 0 && report.changes.length === 0) report.status = 'pass';
} catch (error) {
  report.errors.push(error.message);
} finally {
  simulation?.dispose();
}
mkdirSync(output, { recursive: true });
writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(path.join(output, 'report.md'), markdownReport(report));
console.log(`Objective audit: ${report.status.toUpperCase()}; report: ${path.relative(root, output)}/report.md; human review: NOT RUN`);
for (const failure of [...report.errors, ...report.determinism, ...report.changes.map((change) => JSON.stringify(change))]) console.error(failure);
process.exitCode = report.status === 'pass' ? 0 : 1;
