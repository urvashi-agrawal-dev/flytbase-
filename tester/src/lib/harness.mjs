import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The person could not do what they came to do. A product problem, not a harness error. */
export class Blocked extends Error {}

/** The product could not be tested at all from here on. Ends the run as inconclusive. */
export class CannotTest extends Error {}

/** A precondition for one part of the story was not met; that part is skipped, the rest goes on. */
export class Skip extends Error {}

/** Rejects if `promise` takes longer than `ms`. Nothing the tester waits for may wait forever. */
export function within(ms, promise, what) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms)))]).finally(() => clearTimeout(timer));
}

/** A step that runs longer than this is a tester problem, not something to wait out. */
const STEP_LIMIT_MS = 240_000;
/** A gap this long between ticks of a 1 s timer means the machine froze or slept. */
const FREEZE_MS = 15_000;

/**
 * One run of the whole suite: what was done (ledger), what was checked, what was
 * wrong (findings), with evidence. Knows nothing about what might be broken.
 */
export class Run {
  constructor({ out, seed, log = true, freezeMs = FREEZE_MS }) {
    this.out = out;
    this.seed = seed;
    this.log = log;
    this.t0 = Date.now();
    this.ledger = [];
    this.checks = [];
    this.findings = [];
    this.skipped = [];
    this.testerErrors = [];
    this.unresponsive = [];
    this.freezes = [];
    this.metrics = {};
    this.users = new Map();
    this.scenario = '';
    this.cannotTest = null;
    mkdirSync(join(out, 'evidence'), { recursive: true });
    // A frozen or sleeping machine shows up as a gap between ticks.
    let last = Date.now();
    this.ticker = setInterval(() => {
      const now = Date.now();
      if (now - last > freezeMs) {
        this.freezes.push({ at: Number(((last - this.t0) / 1000).toFixed(1)), seconds: Math.round((now - last) / 1000) });
        this.save('running');
      }
      last = now;
    }, 1000);
    this.ticker.unref();
    this.save('running');
  }

  at() {
    return (Date.now() - this.t0) / 1000;
  }

  note(who, what, data = {}) {
    const e = { t: Number(this.at().toFixed(1)), wall: Date.now(), scenario: this.scenario, who, what, ...data };
    this.ledger.push(e);
    this.progress(`${who}: ${what}`);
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
      if (err instanceof CannotTest || err instanceof Skip) throw err;
      throw new Blocked(`${user.name} could not ${what}: ${e.failed}`);
    }
  }

  /**
   * One part of the story. `setup: true` means nothing after it can be judged if it fails.
   * Only a person being unable to do something is reported as a product problem; the tester's
   * own errors and unmet preconditions are reported as such.
   */
  async scenarioStep(name, moment, fn, { setup = false, limit = STEP_LIMIT_MS } = {}) {
    if (this.cannotTest) return;
    this.scenario = name;
    if (this.log) console.log(`\n${name}  (${moment})`);
    this.progress('started');
    try {
      await within(limit, fn(), `"${name}"`);
    } catch (err) {
      const message = String(err.message).split('\n')[0];
      // A browser that waited in vain says little about the product if the browsers had stopped
      // responding at the time: that is the machine. Only with responsive browsers is it a finding.
      const timedOut = /Timeout \d+ms exceeded|aborted due to timeout/.test(message);
      if (timedOut && !(err instanceof Skip) && !(await this.#browsersResponsive())) {
        this.unresponsive.push({ scenario: name, error: message });
        if (this.log) console.log(`  BROWSERS NOT RESPONDING ${message}`);
        if (setup) this.cannotTest = `setup failed in "${name}": the browsers stopped responding (${message})`;
      } else if (err instanceof Skip) {
        this.skipped.push({ scenario: name, reason: message });
        if (this.log) console.log(`  SKIP ${message}`);
      } else if (timedOut && !(err instanceof Blocked) && !(err instanceof CannotTest)) {
        // Responsive browsers, yet something a person needed never became usable: report it.
        await this.record(this.#workflow(name), false, message);
        if (setup) this.cannotTest = `setup failed in "${name}": ${message}`;
      } else if (err instanceof CannotTest || (setup && !(err instanceof Blocked))) {
        this.cannotTest = `${name}: ${message}`;
      } else if (setup) {
        // Setup is where everyone gets in. If that fails the rest of the story cannot be judged,
        // whether the product or the machine was at fault; the evidence is kept either way.
        await this.record(this.#workflow(name), false, message);
        this.cannotTest = `setup failed in "${name}": ${message}`;
      } else if (err instanceof Blocked) {
        await this.record(this.#workflow(name), false, message);
      } else {
        this.testerErrors.push({ scenario: name, error: message });
        if (this.log) console.log(`  TESTER ERROR ${message}`);
      }
    }
    this.save('running');
  }

  #workflow(name) {
    return { req: 'G1/workflow', level: 1, category: 'End-to-end workflow', title: `"${name}" could not be completed`, expected: 'The person can finish what they set out to do', truth: 'scripted intent' };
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
    this.progress(`checking: ${c.title}`);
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
    this.progress(`watching: ${c.title}`);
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

  /** Can every browser that should be online still answer within a few seconds? */
  async #browsersResponsive() {
    for (const u of this.users.values()) {
      if (u.cutOff || u.page.isClosed()) continue;
      if (!(await u.online())) return false;
    }
    return true;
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
      const value = await within(20_000, c.read(), 'reading the screen');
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
    this.save('running');
    return ok;
  }

  async #screens(id) {
    const out = [];
    for (const u of this.users.values()) {
      if (u.page.isClosed()) continue;
      const file = `evidence/${String(id).padStart(3, '0')}-${u.name.replace(/\W+/g, '-')}.jpg`;
      try {
        await within(10_000, u.page.screenshot({ path: join(this.out, file), type: 'jpeg', quality: 70, timeout: 8000 }), 'screenshot');
        out.push({ who: u.name, file });
      } catch {
        // A page that cannot be photographed is not worth losing the finding over.
      }
    }
    return out;
  }

  /** Why this run cannot be trusted, or null. */
  doubts() {
    const reasons = [];
    if (this.cannotTest) reasons.push(this.cannotTest);
    if (this.freezes.length) reasons.push(`the machine froze or slept ${this.freezes.length} time(s), longest ${Math.max(...this.freezes.map((f) => f.seconds))} s`);
    if (this.unresponsive.length) reasons.push(`the browsers stopped responding in ${this.unresponsive.map((e) => `"${e.scenario}"`).join(', ')}`);
    if (this.testerErrors.length) reasons.push(`the tester itself failed in ${this.testerErrors.map((e) => `"${e.scenario}"`).join(', ')}`);
    if ((this.metrics['machine stalls waited out'] ?? 0) > 3) reasons.push(`browsers lost the network by themselves ${this.metrics['machine stalls waited out']} times`);
    return reasons.length ? reasons.join('; ') : null;
  }

  #result(status, extra = {}) {
    const doubt = extra.error ?? this.doubts();
    const verdict = status === 'running' ? 'incomplete' : doubt ? 'inconclusive' : this.findings.length ? 'problems' : 'healthy';
    return { verdict, status, why: doubt, seed: this.seed, startedAt: new Date(this.t0).toISOString(), seconds: Math.round(this.at()), checks: this.checks, findings: this.findings, skipped: this.skipped, testerErrors: this.testerErrors, unresponsive: this.unresponsive, freezes: this.freezes, metrics: this.metrics, ledger: this.ledger, ...extra };
  }

  /** Written after every check, so a run that is killed still leaves its evidence. */
  save(status, extra) {
    const result = this.#result(status, extra);
    const file = join(this.out, 'results.json');
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(result, null, 1));
      renameSync(`${file}.tmp`, file);
    } catch {
      // A failed save is retried at the next check.
    }
    return result;
  }

  progress(doing) {
    try {
      writeFileSync(join(this.out, 'progress.json'), JSON.stringify({ at: Number(this.at().toFixed(1)), wall: new Date().toISOString(), scenario: this.scenario, doing }));
    } catch {
      // Only a hint for a stuck run.
    }
  }

  finish(extra) {
    clearInterval(this.ticker);
    return this.save('finished', extra);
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
