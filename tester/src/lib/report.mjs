import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** One self-explaining page: what is wrong, how we know, and what led up to it. */
export function writeReport(out, r) {
  const groups = new Map();
  for (const c of r.checks) {
    const k = `${c.level}|${c.category}`;
    const g = groups.get(k) ?? { n: 0, bad: 0 };
    g.n += 1;
    g.bad += c.ok ? 0 : 1;
    groups.set(k, g);
  }
  const rows = [...groups].sort().map(([k, g]) => `<tr><td>${k.split('|')[0]}</td><td>${esc(k.split('|')[1])}</td><td>${g.n}</td><td class="${g.bad ? 'bad' : ''}">${g.bad}</td></tr>`).join('');
  const findings = r.findings
    .map(
      (f) => `<article><h3>${esc(f.title)}</h3><p class="tags">${esc(f.req)} · Level ${f.level} · ${esc(f.category)} · during “${esc(f.scenario)}” at ${f.t} s</p>
<dl><dt>Expected</dt><dd>${esc(f.expected)}</dd><dt>Observed</dt><dd class="bad">${esc(f.observed)}</dd><dt>How we know</dt><dd>${esc(f.truth)}</dd></dl>
<details open><summary>What led up to it</summary><ol>${f.leadingUp.map((e) => `<li><time>${e.t} s</time> <b>${esc(e.who)}</b> ${esc(e.what)}${e.failed ? ` <span class="bad">(${esc(e.failed)})</span>` : ''}</li>`).join('')}</ol></details>
<div class="shots">${f.screenshots.map((s) => `<figure><a href="${esc(s.file)}"><img loading="lazy" src="${esc(s.file)}" alt="${esc(s.who)}'s screen"></a><figcaption>${esc(s.who)}</figcaption></figure>`).join('')}</div></article>`,
    )
    .join('');
  const checks = r.checks.map((c) => `<tr><td>${c.t}</td><td class="${c.ok ? 'ok' : 'bad'}">${c.ok ? 'ok' : 'BAD'}</td><td>${esc(c.req)}</td><td>${c.level}</td><td>${esc(c.category)}</td><td>${esc(c.title)}</td></tr>`).join('');
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${r.verdict}: incident tester</title><style>
body{font:15px/1.5 system-ui;margin:0 auto;max-width:1100px;padding:24px;background:#111113;color:#e6e6e8}h1{margin:0}a{color:#92a7de}
.verdict{font-size:15px;padding:10px 14px;border-radius:8px;margin:14px 0}.healthy{background:#12402c}.problems{background:#55201c}.inconclusive{background:#4a3408}
table{border-collapse:collapse;width:100%;margin:8px 0 24px}td,th{border-bottom:1px solid #333;padding:5px 8px;text-align:left;vertical-align:top;font-size:13px}
article{border:1px solid #444;border-left:4px solid #f8473a;border-radius:8px;padding:12px 16px;margin:14px 0;background:#1a1a1c}h3{margin:0}.tags{color:#9a9aa0;margin:2px 0 8px;font-size:13px}
dl{display:grid;grid-template-columns:110px 1fr;gap:4px 12px;margin:0 0 8px}dt{color:#9a9aa0}dd{margin:0;overflow-wrap:anywhere}.bad{color:#fb9189}.ok{color:#78cea7}
ol{margin:6px 0;padding-left:22px;font-size:13px}time{color:#9a9aa0;font-variant-numeric:tabular-nums}.shots{display:flex;gap:10px;flex-wrap:wrap}figure{margin:0}.shots img{height:190px;border-radius:6px;border:1px solid #444}figcaption{font-size:12px;color:#9a9aa0}
</style><h1>Live Incident Response: product test</h1>
<div class="verdict ${r.verdict}"><b>${r.verdict.toUpperCase()}</b> · ${r.checks.length} checks, ${r.findings.length} problem${r.findings.length === 1 ? '' : 's'} · ${r.seconds} s · seed ${r.seed} · ${esc(r.startedAt)}${r.why ? `<br>Not to be trusted because: ${esc(r.why)}` : ''}</div>
${r.skipped?.length ? `<h2>Skipped</h2><ul>${r.skipped.map((x) => `<li>${esc(x.scenario)}: ${esc(x.reason)}</li>`).join('')}</ul>` : ''}
${r.testerErrors?.length ? `<h2>Tester errors (not product problems)</h2><ul>${r.testerErrors.map((x) => `<li>${esc(x.scenario)}: ${esc(x.error)}</li>`).join('')}</ul>` : ''}
${r.freezes?.length ? `<h2>Machine froze</h2><ul>${r.freezes.map((x) => `<li>at ${x.at} s for ${x.seconds} s</li>`).join('')}</ul>` : ''}
<p>Repeat this run: <code>npm run test:product -- --seed ${r.seed} --explore ${r.config?.explore ?? ''}</code>${r.traces?.length ? ` · Screen recordings: ${r.traces.map((t) => `<a href="${esc(t)}">${esc(t)}</a>`).join(', ')}` : ''}</p>
${r.findings.length ? `<h2>Problems</h2>${findings}` : ''}
<h2>Coverage</h2><table><tr><th>Level</th><th>Category</th><th>Checks</th><th>Problems</th></tr>${rows}</table>
<h2>Measurements</h2><table>${Object.entries(r.metrics).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</td></tr>`).join('')}</table>
<details><summary><b>All checks</b></summary><table>${checks}</table></details>
<details><summary><b>Everything that was done</b></summary><table>${r.ledger.map((e) => `<tr><td>${e.t}</td><td>${esc(e.who)}</td><td>${esc(e.what)}${e.failed ? ` <span class="bad">${esc(e.failed)}</span>` : ''}</td></tr>`).join('')}</table></details>`;
  writeFileSync(join(out, 'report.html'), html);
}
