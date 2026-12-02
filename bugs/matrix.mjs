// Proves the tester: every bug in turn, and runs with no bug, in random order.
// The tester is started as a separate process with the same command every time.
//   node bugs/matrix.mjs [--clean 5] [--only id,id] [--out out/matrix]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { BUGS } from './catalog.mjs';
import { setBugs } from './bug.mjs';

const { values: a } = parseArgs({ options: { clean: { type: 'string', default: '5' }, only: { type: 'string' }, out: { type: 'string', default: 'out/matrix' } } });
const chosen = a.only !== undefined ? BUGS.filter((b) => a.only.split(',').includes(b.id)) : BUGS;
const jobs = [...chosen.map((b) => ({ bug: b })), ...Array.from({ length: Number(a.clean) }, () => ({ bug: null }))];
for (let i = jobs.length - 1; i > 0; i--) {
  const j = Math.floor(Math.random() * (i + 1));
  [jobs[i], jobs[j]] = [jobs[j], jobs[i]];
}
const tester = new URL('../tester/', import.meta.url);
mkdirSync(new URL(`${a.out}/`, tester), { recursive: true });
// The order is saved first, so an interrupted matrix still says which bug each run had.
writeFileSync(new URL(`${a.out}/plan.json`, tester), JSON.stringify(jobs.map((j, i) => ({ run: i + 1, bug: j.bug?.id ?? null })), null, 1));
const rows = [];
for (const [i, { bug }] of jobs.entries()) {
  await setBugs(bug ? [bug.id] : []);
  const out = `${a.out}/run-${String(i + 1).padStart(2, '0')}`;
  // Nothing here tells the tester what is on: no argument, no environment, no file name.
  spawnSync(process.execPath, ['src/run.mjs', '--out', out], { cwd: tester, stdio: 'ignore', timeout: 900_000 });
  await setBugs([]);
  let r;
  try {
    r = JSON.parse(readFileSync(new URL(`${out}/results.json`, tester), 'utf8'));
  } catch {
    r = { verdict: 'no result', findings: [], checks: [], seconds: 0 };
  }
  const titles = r.findings.map((f) => f.title);
  const row = { run: i + 1, bug: bug?.id ?? null, verdict: r.verdict, findings: titles, seconds: r.seconds, seed: r.seed, stalls: r.metrics?.['machine stalls waited out'] ?? 0, out };
  // A bug counts as caught only when a finding describes that bug, not when anything at all went wrong.
  row.ok = bug ? r.verdict === 'problems' && titles.some((t) => bug.expect.test(t)) : r.verdict === 'healthy';
  rows.push(row);
  console.log(`${row.ok ? 'ok  ' : 'MISS'} ${String(row.bug ?? '(no bug)').padEnd(16)} ${r.verdict.padEnd(12)} ${titles.length} finding(s) ${r.seconds}s  ${titles[0] ?? ''}`);
  writeFileSync(new URL(`${a.out}/matrix.json`, tester), JSON.stringify(rows, null, 1));
}
const bugs = rows.filter((r) => r.bug);
const clean = rows.filter((r) => !r.bug);
console.log(`\nBugs caught: ${bugs.filter((r) => r.ok).length}/${bugs.length}. Clean runs healthy: ${clean.filter((r) => r.ok).length}/${clean.length}.`);
