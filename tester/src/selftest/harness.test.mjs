// The harness must classify honestly and never lose what it found.
import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Blocked, CannotTest, Run, Skip, sleep } from '../lib/harness.mjs';

const fresh = (o = {}) => new Run({ out: mkdtempSync(join(tmpdir(), 'tester-')), seed: 1, log: false, ...o });
const saved = (run) => JSON.parse(readFileSync(join(run.out, 'results.json'), 'utf8'));
const bad = { req: 'X', level: 1, category: 'Functional UI', title: 't', expected: 'e', truth: 't', settle: 0 };

test('results are on disk after every check, before the run ends', async () => {
  const run = fresh();
  await run.check({ ...bad, read: async () => 1, pass: () => false });
  const r = saved(run);
  strictEqual(r.verdict, 'incomplete');
  strictEqual(r.findings.length, 1);
  run.finish({});
});

test('a failed setup ends the run as inconclusive and nothing after it runs', async () => {
  const run = fresh();
  let later = false;
  await run.scenarioStep('setup', '', async () => {
    throw new Blocked('Chief could not open an incident');
  }, { setup: true });
  await run.scenarioStep('later', '', async () => {
    later = true;
  });
  strictEqual(later, false);
  const r = run.finish({});
  strictEqual(r.verdict, 'inconclusive');
  ok(r.why.includes('setup failed'));
});

test('a precondition that cannot be met ends the run as inconclusive', async () => {
  const run = fresh();
  await run.scenarioStep('s', '', async () => {
    throw new CannotTest('not everyone got in');
  });
  strictEqual(run.finish({}).verdict, 'inconclusive');
});

test("the tester's own errors are not product findings", async () => {
  const run = fresh();
  await run.scenarioStep('s', '', async () => {
    const x = undefined;
    return x.context;
  });
  const r = run.finish({});
  strictEqual(r.findings.length, 0);
  strictEqual(r.testerErrors.length, 1);
  strictEqual(r.verdict, 'inconclusive');
});

test('a person who cannot do something is a product finding', async () => {
  const run = fresh();
  await run.scenarioStep('s', '', async () => {
    throw new Blocked('Maya could not send');
  });
  const r = run.finish({});
  strictEqual(r.verdict, 'problems');
  strictEqual(r.findings.length, 1);
});

test('a skipped part is reported, not counted as a problem', async () => {
  const run = fresh();
  await run.scenarioStep('s', '', async () => {
    throw new Skip('Zoe could not join');
  });
  const r = run.finish({});
  strictEqual(r.verdict, 'healthy');
  deepStrictEqual(r.skipped.map((x) => x.scenario), ['s']);
});

test('a step that never ends is stopped and counted against the tester', async () => {
  const run = fresh();
  await run.scenarioStep('stuck', '', () => new Promise(() => undefined), { limit: 200 });
  const r = run.finish({});
  strictEqual(r.testerErrors.length, 1);
  ok(r.testerErrors[0].error.includes('took longer'));
  strictEqual(r.verdict, 'inconclusive');
});

test('a frozen machine makes the run inconclusive', async () => {
  const run = fresh({ freezeMs: 1500 });
  await sleep(1100);
  const until = Date.now() + 2600;
  while (Date.now() < until); // nothing else can run: like a machine that slept
  await sleep(1200);
  const r = run.finish({});
  strictEqual(r.freezes.length, 1);
  strictEqual(r.verdict, 'inconclusive');
});

test('a timeout with responsive browsers is a finding, not a tester error', async () => {
  const run = fresh();
  await run.scenarioStep('s', '', async () => {
    throw new Error('locator.click: Timeout 12000ms exceeded.');
  });
  const r = run.finish({});
  strictEqual(r.findings.length, 1);
  strictEqual(r.testerErrors.length, 0);
});

test('a timeout while a browser is not responding is put down to the machine', async () => {
  const run = fresh();
  run.users.set('Slow', { name: 'Slow', page: { isClosed: () => false }, online: async () => false });
  await run.scenarioStep('s', '', async () => {
    throw new Error('locator.click: Timeout 12000ms exceeded.');
  });
  run.users.clear();
  const r = run.finish({});
  strictEqual(r.findings.length, 0);
  strictEqual(r.unresponsive.length, 1);
  strictEqual(r.verdict, 'inconclusive');
  ok(r.why.includes('stopped responding'));
});
