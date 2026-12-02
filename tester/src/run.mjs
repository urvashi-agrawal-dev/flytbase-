// Tests the running product and reports whatever is wrong.
// Exit code: 0 healthy, 1 problems found, 2 inconclusive (the product could not be tested).
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { Run, sleep, within } from './lib/harness.mjs';
import { Truth } from './lib/truth.mjs';
import { writeReport } from './lib/report.mjs';
import { story } from './scenarios.mjs';

const { values: a } = parseArgs({
  options: {
    operator: { type: 'string', default: 'http://localhost:4010' },
    api: { type: 'string', default: 'http://localhost:4000' },
    'operator-key': { type: 'string', default: process.env.OPERATOR_KEY || 'flytbase-operator' },
    seed: { type: 'string' },
    explore: { type: 'string', default: '10' },
    soak: { type: 'string', default: '0' },
    out: { type: 'string' },
    headed: { type: 'boolean', default: false },
  },
});
const seed = a.seed ? Number(a.seed) : Math.floor(Math.random() * 1e9);
const out = resolve(a.out ?? join('out', new Date().toISOString().replace(/[:.]/g, '-')));
const run = new Run({ out, seed });
const truth = new Truth(a.api);
const cfg = { operator: a.operator, api: a.api, operatorKey: a['operator-key'], explore: Number(a.explore), soak: Number(a.soak), headed: a.headed };
let error;

try {
  // Is there something to test? If not, say so instead of blaming the product's features.
  const h = await truth.health().catch(() => null);
  if (h?.simulator !== 'connected' || h?.video !== 'up') throw new Error(`the stack is not ready: ${JSON.stringify(h)}`);
  await truth.reset();
  await sleep(3000);
  await story(run, truth, cfg);
} catch (e) {
  error = e.stack?.split('\n').slice(0, 3).join(' ') ?? String(e);
} finally {
  await truth.clearFaults().catch(() => undefined);
  await truth.sim('start', 1).catch(() => undefined);
}
const traces = [];
for (const u of [...run.users.values()]) {
  const file = `trace-${u.name}.zip`;
  const keep = run.findings.length > 0 || run.doubts() !== null;
  await within(30_000, u.close({ trace: keep ? join(out, file) : undefined }), `closing ${u.name}'s browser`).catch(() => undefined);
  if (keep) traces.push(file);
}
const result = run.finish({ ...(error ? { error } : {}), traces, config: { explore: cfg.explore, soak: cfg.soak } });
writeReport(out, result);
console.log(
  `\n${result.verdict.toUpperCase()}: ${result.checks.length} checks, ${result.findings.length} problem(s), ${result.seconds} s` +
    (result.why ? `\nNot to be trusted because: ${result.why}` : '') +
    (result.skipped.length ? `\nSkipped: ${result.skipped.map((x) => `${x.scenario} (${x.reason})`).join('; ')}` : '') +
    `\nReport: ${join(out, 'report.html')}`,
);
process.exit(result.verdict === 'healthy' ? 0 : result.verdict === 'problems' ? 1 : 2);
