import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The person could not do what they came to do. A product problem, not a harness error. */
export class Blocked extends Error {}

/**
 * One run of the whole suite: what was done (ledger), what was checked, what was
 * wrong (findings), with evidence. Knows nothing about what might be broken.
 */
export class Run {
  constructor({ out, seed, log = true }) {
    this.out = out;
    this.seed = seed;
    this.log = log;
    this.t0 = Date.now();
    this.ledger = [];
    this.checks = [];
    this.findings = [];
    this.metrics = {};
    this.users = new Map();
    this.scenario = '';
    mkdirSync(join(out, 'evidence'), { recursive: true });
  }

  at() {
    return (Date.now() - this.t0) / 1000;
  }

  note(who, what, data = {}) {
    const e = { t: Number(this.at().toFixed(1)), wall: Date.now(), scenario: this.scenario, who, what, ...data };
    this.ledger.push(e);
    return e;
  }

  /** Something a person does. Recorded before it happens, so evidence shows how a problem arose. */
  async act(user, what, fn, data) {
    const e = this.note(user.name, what, data);
    try {
      const r = await fn();
      e.done = Number(this.at().toFixed(1));
      return r;
    } catch (err) {
      e.failed = String(err.message).split('\n')[0].slice(0, 200);
      throw new Blocked(`${user.name} could not ${what}: ${e.failed}`);
    }
  }

  async scenarioStep(name, moment, fn) {
    this.scenario = name;
    if (this.log) console.log(`\n${name}  (${moment})`);
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof Blocked)) err = new Blocked(`${err.message}`.split('\n')[0]);
      await this.record(
        { req: 'G1/workflow', level: 1, category: 'End-to-end workflow', title: `"${name}" could not be completed`, expected: 'The person can finish what they set out to do', truth: 'scripted intent' },
        false,
        err.message,
      );
    }
  }

  /**
   * Eventually true. Re-reads until it passes or `settle` runs out, then reads once
   * more: only what is still wrong afterwards counts.
   */
  async check(c) {
    const end = Date.now() + (c.settle ?? 8000);
    let value;
    let ok = false;
    const started = Date.now();
    do {
      ({ value, ok } = await this.#read(c));
      if (ok) break;
      await sleep(250);
    } while (Date.now() < end);
    if (!ok) {
      // Before blaming the product: is a browser cut off although nobody cut it off?
      if (await this.#waitForMachine()) {
        const again = Date.now() + (c.settle ?? 8000);
        do {
          ({ value, ok } = await this.#read(c));
        } while (!ok && Date.now() < again && (await sleep(250), true));
      } else {
        await sleep(1200);
        ({ value, ok } = await this.#read(c));
      }
    }
    return this.record(c, ok, value, Date.now() - started);
  }

  /** Must stay true for `during` ms. A single odd sample is forgiven; `tolerance` ms of it is not. */
  async holds(c) {
    const end = Date.now() + c.during;
    let badSince = null;
    let last;
    while (Date.now() < end) {
      const { value, ok } = await this.#read(c);
      if (ok) badSince = null;
      else {
        badSince ??= Date.now();
        last = value;
        if (Date.now() - badSince >= (c.tolerance ?? 700)) return this.record(c, false, last);
      }
      await sleep(200);
    }
    return this.record(c, true, undefined);
  }

  /** True when some browser had lost the network by itself; waits until it is back. */
  async #waitForMachine() {
    let stalled = false;
    for (const u of this.users.values()) {
      if (u.cutOff || u.page.isClosed()) continue;
      const end = Date.now() + 40_000;
      while (!(await u.online()) && Date.now() < end) stalled = true;
    }
    if (stalled) this.metrics['machine stalls waited out'] = (this.metrics['machine stalls waited out'] ?? 0) + 1;
    return stalled;
  }

  async #read(c) {
    try {
      const value = await c.read();
      return { value, ok: !!c.pass(value) };
    } catch (err) {
      return { value: `could not be read: ${String(err.message).split('\n')[0].slice(0, 160)}`, ok: false };
    }
  }

  async record(c, ok, value, ms) {
    const r = { id: this.checks.length + 1, t: Number(this.at().toFixed(1)), scenario: this.scenario, req: c.req, level: c.level, category: c.category, title: c.title, ok, ms };
    this.checks.push(r);
    if (this.log) console.log(`  ${ok ? 'ok  ' : 'BAD '} [${c.req}] ${c.title}`);
    if (!ok) {
      const observed = typeof value === 'string' ? value : JSON.stringify(value);
      if (this.log) console.log(`        expected: ${c.expected}\n        observed: ${String(observed).slice(0, 300)}`);
      this.findings.push({ ...r, expected: c.expected, observed, truth: c.truth, data: c.data, screenshots: await this.#screens(r.id), leadingUp: this.ledger.slice(-14) });
    }
    return ok;
  }

  async #screens(id) {
    const out = [];
    for (const u of this.users.values()) {
      if (u.page.isClosed()) continue;
      const file = `evidence/${String(id).padStart(3, '0')}-${u.name.replace(/\W+/g, '-')}.jpg`;
      try {
        await u.page.screenshot({ path: join(this.out, file), type: 'jpeg', quality: 70, timeout: 8000 });
        out.push({ who: u.name, file });
      } catch {
        // A page that cannot be photographed is not worth losing the finding over.
      }
    }
    return out;
  }

  finish(extra) {
    const verdict = extra.error ? 'inconclusive' : this.findings.length ? 'problems' : 'healthy';
    const result = { verdict, seed: this.seed, startedAt: new Date(this.t0).toISOString(), seconds: Math.round(this.at()), checks: this.checks, findings: this.findings, metrics: this.metrics, ledger: this.ledger, ...extra };
    writeFileSync(join(this.out, 'results.json'), JSON.stringify(result, null, 1));
    return result;
  }
}

/** Small deterministic generator, so a run can be repeated from its seed. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
