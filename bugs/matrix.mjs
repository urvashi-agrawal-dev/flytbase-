// Proves the tester: every bug in turn, and runs with no bug, in random order.
// The tester is started as a separate process with the same command every time.
//   node bugs/matrix.mjs [--clean 5] [--only id,id] [--out out/matrix]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { freemem } from 'node:os';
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
    r = { verdict: 'no result', status: 'none', findings: [], checks: [], seconds: 0 };
  }
  const titles = r.findings.map((f) => f.title);
  const row = { run: i + 1, bug: bug?.id ?? null, verdict: r.verdict, status: r.status, why: r.why ?? null, findings: titles, seconds: r.seconds, seed: r.seed, freeMemoryGB: Number((freemem() / 2 ** 30).toFixed(2)), out };
  row.outcome = outcome(bug, r, titles);
  rows.push(row);
  console.log(`${row.outcome.padEnd(16)} ${String(row.bug ?? '(no bug)').padEnd(16)} ${String(r.verdict).padEnd(12)} ${titles.length} finding(s) ${r.seconds}s  ${row.why ?? titles[0] ?? ''}`);
  writeFileSync(new URL(`${a.out}/matrix.json`, tester), JSON.stringify(rows, null, 1));
}

/**
 * Six outcomes. A run that never reached a judgement is not a miss: it is "not tested", with
 * the reason the tester gave. A bug counts as caught only when a finding describes that bug.
 */
function outcome(bug, r, titles) {
  if (r.status !== 'finished') return 'not tested';
  if (r.verdict === 'inconclusive') return /froze|slept|stall|stopped responding|did not come back|not everyone got in|setup failed/.test(r.why ?? '') ? 'infrastructure' : /tester itself/.test(r.why ?? '') ? 'tester failure' : 'inconclusive';
  if (!bug) return r.verdict === 'healthy' ? 'healthy' : 'false alarm?';
  return titles.some((t) => bug.expect.test(t)) ? 'detected' : 'missed';
}

const count = (rs, o) => rs.filter((x) => x.outcome === o).length;
const bugs = rows.filter((x) => x.bug);
const clean = rows.filter((x) => !x.bug);
const judged = bugs.filter((x) => ['detected', 'missed'].includes(x.outcome));
console.log(`\nInjected bugs: ${count(bugs, 'detected')} detected, ${count(bugs, 'missed')} missed, ${bugs.length - judged.length} not judged (${bugs.filter((x) => !judged.includes(x)).map((x) => `${x.bug}: ${x.outcome}`).join(', ') || 'none'}).`);
console.log(`Detection rate over judged runs: ${judged.length ? `${count(bugs, 'detected')}/${judged.length}` : 'n/a'}.`);
console.log(`Clean runs: ${count(clean, 'healthy')} healthy, ${count(clean, 'false alarm?')} with findings to review, ${clean.length - count(clean, 'healthy') - count(clean, 'false alarm?')} not judged.`);
