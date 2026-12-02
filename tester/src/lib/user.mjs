import { chromium } from 'playwright-core';
import { CannotTest, Skip, sleep, within } from './harness.mjs';

const STATES = /\b(Live|Delayed|Stale|Disconnected|Unavailable)\b/;

/**
 * The first peer connection in a fresh Chrome process can block that browser's
 * networking for seconds (seen: 4-5 s on Windows). Spend it before the story starts,
 * or it looks like the product losing its connection.
 */
async function warmUp(context) {
  const p = await context.newPage();
  await p.evaluate(async () => {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.addTransceiver('video', { direction: 'recvonly' });
    await pc.setLocalDescription(await pc.createOffer());
    await new Promise((done) => {
      pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && done());
      setTimeout(done, 10_000);
    });
    pc.close();
  });
  await p.close();
}

/**
 * One person with their own Chrome process. Reads the screen by meaning (roles,
 * labels, visible words), not by styling, and returns facts rather than elements.
 */
export class User {
  static async open(run, name, { phone = false, location = null, headed = false } = {}) {
    // Separate processes: an outage emulated for one person must not slow the others.
    const browser = await chromium.launch({ channel: 'chrome', headless: !headed });
    const context = await browser.newContext({
      viewport: phone ? { width: 390, height: 844 } : { width: 1360, height: 820 },
      isMobile: phone,
      hasTouch: phone,
      acceptDownloads: true,
      ...(location ? { geolocation: { latitude: location.lat, longitude: location.lng, accuracy: 6 }, permissions: ['geolocation'] } : {}),
    });
    await warmUp(context);
    await context.tracing.start({ screenshots: true, snapshots: false });
    const page = await context.newPage();
    const u = new User();
    Object.assign(u, { run, name, phone, browser, context, page, errors: [] });
    page.setDefaultTimeout(12_000);
    page.on('pageerror', (e) => u.errors.push(e.message));
    page.on('dialog', (d) => d.accept());
    run.users.set(name, u);
    return u;
  }

  async close({ trace } = {}) {
    if (trace) await this.context.tracing.stop({ path: trace }).catch(() => undefined);
    this.run.users.delete(this.name);
    await this.browser.close().catch(() => undefined);
  }

  /* ----- moving around ----- */

  async panel(name) {
    await this.page.getByRole('navigation', { name: 'Incident sections' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  }

  async dismissCatchUp() {
    const b = this.page.getByRole('button', { name: 'Close', exact: true });
    if (await b.count()) await b.first().click();
  }

  /** Can this browser reach the product at all right now? Tells a product problem from a machine one. */
  async online() {
    return within(6000, this.page.evaluate(() => fetch(`/config.js?${Math.random()}`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok)), 'asking the page').catch(() => false);
  }

  /** Cuts this person's network, and makes sure the page really cannot reach the server any more. */
  async goOffline() {
    this.cutOff = true;
    await this.context.setOffline(true);
    const end = Date.now() + 8000;
    while (await this.online()) {
      if (Date.now() > end) {
        await this.goOnline();
        throw new Skip(`cutting ${this.name}'s network did not take effect, so offline behaviour cannot be judged`);
      }
      await sleep(300);
    }
    this.run.note('tester', `${this.name}'s network is cut (verified: the page cannot reach the server)`);
  }

  /** Restores the network and waits until the page can reach the server again. */
  async goOnline() {
    await this.context.setOffline(false);
    const end = Date.now() + 20_000;
    while (!(await this.online())) {
      if (Date.now() > end) throw new CannotTest(`${this.name}'s network did not come back after it was restored`);
      await sleep(500);
    }
    this.cutOff = false;
    this.run.note('tester', `${this.name}'s network is back (verified)`);
  }

  text = (sel = 'body') => this.page.locator(sel).innerText();

  /* ----- reading ----- */

  async people() {
    await this.panel('People');
    const rows = await this.page.getByRole('listitem').filter({ hasText: /joined \d/ }).allInnerTexts();
    return rows.map((t) => {
      const [name, state] = t.split('\n').map((x) => x.trim()).filter(Boolean);
      return { name: name.replace(' (you)', ''), state, location: t.match(STATES.source.includes('Live') ? /\b(Live|Delayed|Stale|Unavailable)\b/ : STATES)?.[1] ?? null, text: t.replace(/\s+/g, ' ') };
    });
  }

  async person(name) {
    return (await this.people()).find((p) => p.name === name) ?? null;
  }

  /** Every message on screen as plain words. */
  async messages() {
    await this.panel('Messages');
    const rows = await this.page.locator('[aria-live=polite] > li').allInnerTexts();
    return rows.map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean);
  }

  async countMessage(body) {
    return (await this.messages()).filter((m) => m.includes(body)).length;
  }

  /** What the Drones panel says about one drone. */
  async drone(name) {
    await this.panel('Drones');
    const card = this.page.getByRole('article').filter({ has: this.page.getByRole('button', { name: new RegExp(`^${name}\\b`) }) }).first();
    const lines = (await card.innerText()).split('\n').map((x) => x.trim()).filter(Boolean);
    const after = (label) => lines[lines.indexOf(label) + 1];
    const num = (label) => {
      const v = lines.includes(label) ? parseFloat(after(label)) : NaN;
      return Number.isFinite(v) ? v : null;
    };
    const pos = lines.find((l) => l.startsWith('Position '))?.match(/(-?\d+\.\d+), (-?\d+\.\d+)/);
    const w = lines.indexOf('Warnings');
    return {
      state: lines.slice(0, 3).join(' ').match(STATES)?.[1] ?? null,
      status: after('Status'),
      battery: num('Battery'),
      altitude: num('Altitude'),
      heading: num('Heading'),
      position: pos ? { lat: Number(pos[1]), lng: Number(pos[2]) } : null,
      warnings: w < 0 ? null : lines[w + 1],
      text: lines.join(' '),
    };
  }

  async droneStates() {
    await this.panel('Drones');
    const heads = await this.page.getByRole('article').getByRole('button', { expanded: undefined }).allInnerTexts();
    return Object.fromEntries(heads.filter((h) => /^Drone/.test(h)).map((h) => [h.split('\n')[0].trim(), h.match(STATES)?.[1] ?? null]));
  }

  async openDrone(name) {
    await this.panel('Drones');
    const head = this.page.getByRole('article').getByRole('button', { name: new RegExp(`^${name}\\b`) }).first();
    if ((await head.getAttribute('aria-expanded')) !== 'true') await head.click();
  }

  /** Which drone the product says is selected. */
  async selectedDrone() {
    const open = this.page.getByRole('article').getByRole('button', { expanded: true });
    return (await open.count()) ? (await open.first().innerText()).split('\n')[0].trim() : null;
  }

  /** The words next to a drone's picture. */
  async videoLabel(name) {
    const t = await this.page.locator('figure').filter({ hasText: name }).first().locator('figcaption').innerText();
    return t.match(STATES)?.[1] ?? null;
  }

  /** The picture itself: a small grey copy of what is on screen now. */
  async videoPixels(name, w = 16, h = 9) {
    return this.page.locator('figure').filter({ hasText: name }).first().locator('video').evaluate(
      (v, [w, h]) => {
        if (!v.videoWidth) return null;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d');
        g.drawImage(v, 0, 0, w, h);
        const d = g.getImageData(0, 0, w, h).data;
        return Array.from({ length: w * h }, (_, i) => Math.round(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]));
      },
      [w, h],
    );
  }

  /** Names of map items listed, one entry per row, so duplicates show. */
  async mapItems() {
    await this.panel('Reports');
    const rows = await this.page.getByRole('listitem').getByRole('button').filter({ hasText: /·/ }).allInnerTexts();
    return rows.map((t) => t.replace(/\s+/g, ' ').trim());
  }

  async countItem(title) {
    return (await this.mapItems()).filter((t) => t.startsWith(title)).length;
  }

  async alerts() {
    await this.panel('Overview');
    return (await this.page.locator('section').filter({ hasText: /Active alerts/i }).innerText()).replace(/\s+/g, ' ');
  }

  /* ----- doing ----- */

  async say(body, to = 'To everyone') {
    await this.run.act(
      this,
      `say "${body}" (${to})`,
      async () => {
        await this.panel('Messages');
        const form = this.page.locator('form').filter({ has: this.page.getByRole('button', { name: 'Send', exact: true }) });
        const sel = form.getByRole('combobox').first();
        if ((await sel.locator('option:checked').innerText()) !== to) await sel.selectOption({ label: to });
        await form.getByRole('textbox').last().fill(body);
        await form.getByRole('button', { name: 'Send', exact: true }).click();
      },
      { kind: 'message', body, to },
    );
  }

  async canvasBox() {
    return this.page.locator('canvas').first().boundingBox();
  }

  async tap(x, y) {
    if (this.phone) await this.page.touchscreen.tap(x, y);
    else await this.page.mouse.click(x, y);
    await this.page.waitForTimeout(350);
  }

  async showMap() {
    if (this.phone) await this.page.getByRole('navigation', { name: 'Incident sections' }).getByRole('button', { name: 'Map', exact: true }).click();
  }

  tool = (name) => this.page.getByRole('toolbar', { name: 'Add to map' }).getByRole('button', { name, exact: true }).click();

  /** Adds something to the map the way a person does, and returns the coordinates the product showed. */
  async addToMap(kind, title, [fx, fy], { severity, note } = {}) {
    return this.run.act(
      this,
      `add ${kind.toLowerCase()} "${title}"`,
      async () => {
        await this.showMap();
        await this.tool(kind);
        const b = await this.canvasBox();
        await this.tap(b.x + b.width * fx, b.y + b.height * fy);
        const form = this.page.locator('form').filter({ has: this.page.getByRole('button', { name: new RegExp(`^Add ${kind}`, 'i') }) });
        if (severity) await form.getByLabel('Severity').selectOption(severity);
        if (kind === 'Hazard') await form.getByLabel('Description').fill(note ?? title);
        else await form.getByLabel('Title').fill(title);
        const shown = (await form.innerText()).match(/(-?\d+\.\d{4,}), (-?\d+\.\d{4,})/);
        await form.getByRole('button', { name: new RegExp(`^Add ${kind}`, 'i') }).click();
        return shown ? { lat: Number(shown[1]), lng: Number(shown[2]) } : null;
      },
      { kind: 'marker', title },
    );
  }

  /** Reads the coordinates the product shows for a point on the map, then cancels. */
  async readPoint(x, y) {
    await this.tap(x, y);
    const t = await this.page.locator('form').filter({ has: this.page.getByRole('button', { name: /^Add note/i }) }).innerText();
    const m = t.match(/(-?\d+\.\d{4,}), (-?\d+\.\d{4,})/);
    return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
  }

  async join(link) {
    await this.run.act(
      this,
      'open the invitation, type a name and double-click Join',
      async () => {
        await this.page.goto(link, { timeout: 30_000 });
        const box = this.page.getByRole('textbox').first();
        const join = this.page.getByRole('button', { name: 'Join incident' });
        // Under load the box can be re-rendered while typing; only go on with the name really in it.
        for (let i = 1; ; i++) {
          await box.fill(this.name);
          await sleep(300);
          if ((await box.inputValue()) === this.name && (await join.isEnabled())) break;
          if (i === 3) throw new Error(`the name did not stay in the box (it reads "${await box.inputValue()}")`);
          this.run.metrics['name typed again before joining'] = (this.run.metrics['name typed again before joining'] ?? 0) + 1;
        }
        // People double-click, about 120 ms apart. On a phone the network is slow, so the first
        // request is still on its way when the second click lands (§8.3). On a fast local network
        // the page has already moved on within ~30 ms, which no person could beat.
        const cdp = this.phone ? await this.context.newCDPSession(this.page) : null;
        if (cdp) {
          await cdp.send('Network.enable');
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: 200_000, uploadThroughput: 100_000 });
          this.run.note('tester', `${this.name}'s phone is on a slow mobile network while joining (300 ms)`);
        }
        await Promise.all([join.click({ noWaitAfter: true, timeout: 5000 }), sleep(120).then(() => join.click({ noWaitAfter: true, force: true, timeout: 1500 })).catch(() => undefined)]);
        await this.page.waitForURL('**/incidents/**', { timeout: 20_000 });
        if (cdp) {
          await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
          await cdp.detach().catch(() => undefined);
        }
        await this.page.getByRole('navigation', { name: 'Incident sections' }).waitFor({ timeout: 25_000 });
      },
      { kind: 'join' },
    );
  }
}
