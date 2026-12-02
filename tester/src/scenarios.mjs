import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { User } from './lib/user.mjs';
import { metres } from './lib/truth.mjs';
import { calibrate } from './lib/map.mjs';
import { change, footageScores, whoseFootage } from './lib/footage.mjs';
import { Blocked, CannotTest, Skip, rng, sleep } from './lib/harness.mjs';

const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const STATUS_WORDS = { standby: 'standby', taking_off: 'taking off', in_flight: 'in flight', landing: 'landing' };
const NOT_LIVE = (s) => s !== 'Live';

/** Where Maya stands: a place the product is told nothing about except through her phone. */
const MAYA_AT = { lat: 18.5586, lng: 73.6926 };

/** Everything the steps share. Filled as the story unfolds. */
export async function story(run, truth, cfg) {
  const s = { run, truth, cfg, link: null, tag: Math.random().toString(36).slice(2, 5) };
  const title = `Tank fire ${s.tag}`;
  const open = (name, o) => User.open(run, name, { headed: cfg.headed, ...o });
  const all = () => [...run.users.values()];
  const others = (u) => all().filter((x) => x !== u);

  /* ---------- 6.7 Bringing people in ---------- */
  await run.scenarioStep('Open an incident and bring people in', '§6.7 Bringing in the gas company', async () => {
    s.chief = await open('Chief');
    const p = s.chief.page;
    await run.act(s.chief, 'open an incident', async () => {
      await p.goto(`${cfg.operator}/incidents`);
      await p.getByLabel('Your name').fill('Chief');
      await p.getByLabel('Operator key').fill(cfg.operatorKey);
      await p.getByRole('button', { name: 'Continue' }).click();
      await p.getByRole('button', { name: 'New incident' }).click();
      await p.getByLabel('Title').fill(title);
      await p.getByRole('button', { name: 'At Drone 1' }).click();
      await p.getByLabel('Drone 4').uncheck();
      s.where = { lat: Number(await p.getByLabel('Latitude').inputValue()), lng: Number(await p.getByLabel('Longitude').inputValue()) };
      await p.getByRole('button', { name: 'Open incident' }).click();
      await p.getByRole('navigation', { name: 'Incident sections' }).waitFor({ timeout: 25_000 });
    });
    await s.chief.dismissCatchUp();
    await run.act(s.chief, 'create an invitation link', async () => {
      await s.chief.panel('People');
      await p.getByRole('button', { name: 'Create link' }).click();
      await p.getByLabel('Invitation link').waitFor();
      s.link = await p.getByLabel('Invitation link').inputValue();
    });
    s.maya = await open('Maya', { phone: true, location: MAYA_AT });
    s.leo = await open('Leo');
    for (const g of [s.maya, s.leo]) {
      const t = Date.now();
      await g.join(s.link);
      run.metrics[`seconds from opening the link to the incident (${g.name})`] = Number(((Date.now() - t) / 1000).toFixed(1));
      await g.dismissCatchUp();
    }
    // Everyone must really be in before anything else can be judged.
    const end = Date.now() + 20_000;
    let seen = [];
    while (Date.now() < end) {
      seen = (await s.chief.people().catch(() => [])).map((x) => x.name);
      if (['Maya', 'Leo'].every((n) => seen.includes(n))) break;
      await sleep(500);
    }
    if (!['Maya', 'Leo'].every((n) => seen.includes(n))) throw new CannotTest(`not everyone got in: Chief sees ${seen.join(', ') || 'nobody'}`);
    for (const u of [s.chief, s.maya, s.leo]) {
      await run.check({
        req: 'FR-1.4', level: 1, category: 'Functional UI', title: `${u.name} sees each person exactly once`,
        expected: 'Chief, Maya and Leo, once each, all connected', truth: 'who joined, from the ledger',
        read: async () => (await u.people()).map((x) => `${x.name}:${x.state}`).sort(),
        pass: (v) => v.join() === 'Chief:Connected,Leo:Connected,Maya:Connected',
      });
    }
    await run.check({
      req: 'FR-2.1', level: 1, category: 'Functional UI', title: 'Status and running time are visible to a guest', expected: 'active, with a running clock', truth: 'incident is open',
      read: async () => (await s.maya.page.getByRole('banner').innerText()).replace(/\s+/g, ' '), pass: (t) => /active/i.test(t) && /\d:\d\d/.test(t),
    });
  }, { setup: true });

  /* ---------- 6.4 Talking ---------- */
  await run.scenarioStep('Talk to everyone, to one person, to a group', '§6.4 One to everyone, one to one, one to a group', async () => {
    const slow = await s.maya.context.newCDPSession(s.maya.page);
    await slow.send('Network.enable');
    await slow.send('Network.emulateNetworkConditions', { offline: false, latency: 300, downloadThroughput: 60_000, uploadThroughput: 30_000 });
    run.note('tester', "Maya's phone drops to a slow mobile network (300 ms, 480/240 kbit/s)");
    const latencies = [];
    for (const [who, body] of [[s.chief, `All crews pull back ${s.tag}`], [s.maya, `East gate clear ${s.tag}`], [s.leo, `Solvent store behind east wall ${s.tag}`]]) {
      for (const o of others(who)) await o.panel('Messages');
      await who.say(body);
      const t = Date.now();
      for (const o of others(who)) {
        const ok = await run.check({
          req: 'FR-4.2', level: 3, category: 'Real-time and multi-user', title: `${o.name} gets ${who.name}'s message to everyone within 4 s, once`,
          expected: 'shown exactly once within 4 s', truth: 'the sender pressed Send (ledger)', settle: 4000,
          read: () => o.countMessage(body), pass: (n) => n === 1,
        });
        if (ok) latencies.push(Date.now() - t);
      }
    }
    run.metrics['slowest message to everyone (ms, includes reading time)'] = Math.max(0, ...latencies);
    await slow.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    const secret = `Move closer? ${s.tag}`;
    await s.leo.say(secret, 'Direct: Chief');
    await run.check({ req: 'FR-4.2', level: 1, category: 'Functional UI', title: 'A direct message reaches its recipient', expected: 'Chief sees it once', truth: 'ledger', read: () => s.chief.countMessage(secret), pass: (n) => n === 1 });
    await run.holds({ req: 'FR-4.2', level: 3, category: 'Security and permissions', title: 'A direct message stays between two people', expected: 'Maya never sees it', truth: 'ledger: sent to Chief only', during: 4000, tolerance: 400, read: () => s.maya.countMessage(secret), pass: (n) => n === 0 });

    await run.act(s.chief, 'create group "Tanks" with Leo', async () => {
      const p = s.chief.page;
      await s.chief.panel('Messages');
      await p.getByRole('button', { name: 'New group' }).click();
      await p.getByLabel('Group name').fill('Tanks');
      await p.getByRole('checkbox', { name: 'Leo' }).check();
      await p.getByRole('button', { name: 'Create group' }).click();
      await p.getByLabel('Send to').locator('option', { hasText: 'Tanks' }).waitFor({ state: 'attached' });
    });
    const groupMsg = `Foam on tank 3 ${s.tag}`;
    await s.chief.say(groupMsg, 'Group: Tanks');
    await run.check({ req: 'FR-4.2', level: 1, category: 'Functional UI', title: 'A group message reaches the group', expected: 'Leo sees it once', truth: 'ledger', read: () => s.leo.countMessage(groupMsg), pass: (n) => n === 1 });
    await run.holds({ req: 'FR-4.2', level: 3, category: 'Security and permissions', title: 'A group message stays in the group', expected: 'Maya never sees it', truth: 'ledger: Maya is not in the group', during: 2500, tolerance: 400, read: () => s.maya.countMessage(groupMsg), pass: (n) => n === 0 });
  });

  /* ---------- 6.2 / 6.3 Pointing and sharing ---------- */
  s.items = [];
  await run.scenarioStep('Point at things and share what is seen', '§6.2 "Which tank?", "Nobody past this line", §6.3 The firefighter sees something', async () => {
    const add = async (u, kind, name, at, o) => {
      const where = await u.addToMap(kind, name, at, o);
      const shown = kind === 'Hazard' ? 'Fire' : name;
      s.items.push({ by: u.name, kind, name, shown, where });
      for (const v of all()) {
        await run.check({
          req: 'FR-4.3', level: 3, category: 'Real-time and multi-user', title: `${v.name} sees ${u.name}'s ${kind.toLowerCase()} exactly once`,
          expected: `"${shown}" listed once`, truth: 'ledger: added once', read: () => v.countItem(shown), pass: (n) => n === 1,
        });
      }
    };
    await add(s.leo, 'Hazard', `Gas cylinder venting ${s.tag}`, [0.42, 0.3], { severity: 'critical' });
    await add(s.maya, 'Staging', `Ambulances ${s.tag}`, [0.35, 0.8]);
    await add(s.chief, 'Zone', `No-go ${s.tag}`, [0.72, 0.3]);
    // Nothing may turn up again later either.
    await run.check({ req: 'FR-4.3', level: 3, category: 'Real-time and multi-user', title: 'Nothing is listed twice', expected: 'each item once for everyone', truth: 'ledger', settle: 1000, read: async () => Object.fromEntries(await Promise.all(all().map(async (u) => [u.name, (await u.mapItems()).length]))), pass: (v) => Object.values(v).every((n) => n === s.items.length) });
    await run.check({ req: '§6.6', level: 1, category: 'Functional UI', title: 'A critical hazard is raised as an alert', expected: 'the alert names the hazard', truth: 'ledger', read: () => s.maya.alerts(), pass: (t) => t.includes('Gas cylinder venting') });

    const photo = join(run.out, 'photo.png');
    writeFileSync(photo, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC', 'base64'));
    const obs = `Seen from doorway ${s.tag}`;
    await run.act(s.maya, `share a photo "${obs}"`, async () => {
      await s.maya.panel('Reports');
      await s.maya.page.getByLabel('Observation', { exact: true }).fill(obs);
      await s.maya.page.getByLabel('Photo or video').setInputFiles(photo);
      await s.maya.page.getByRole('button', { name: 'Share observation' }).click();
    }, { kind: 'observation', body: obs });
    await run.check({
      req: 'FR-4.1', level: 1, category: 'End-to-end workflow', title: "Chief sees Maya's photo, with her name", expected: 'her words, her name and a picture that loads', truth: 'ledger',
      read: async () => {
        await s.chief.panel('Reports');
        const row = s.chief.page.getByRole('listitem').filter({ hasText: obs });
        return { text: (await row.first().innerText()).replace(/\s+/g, ' '), width: await row.getByRole('img').first().evaluate((i) => i.naturalWidth) };
      },
      pass: (v) => v.text.startsWith('Maya') && v.width === 8,
    });
  });

  /* ---------- 6.1 Where everyone is ---------- */
  await run.scenarioStep('Know where everyone is', '§6.1 The commander is counting heads', async () => {
    await run.act(s.maya, 'share her location', async () => {
      await s.maya.panel('People');
      await s.maya.page.getByRole('button', { name: 'Share my location' }).click();
    });
    await s.maya.context.setGeolocation({ latitude: MAYA_AT.lat + 0.000001, longitude: MAYA_AT.lng, accuracy: 6 });
    await run.check({ req: 'FR-2.2', level: 2, category: 'Map and geospatial', title: "Chief sees Maya's position as live", expected: 'Live', truth: 'her phone reports it now', settle: 15_000, read: () => s.chief.person('Maya'), pass: (p) => p?.location === 'Live' });
    await run.check({ req: '§8.1', level: 2, category: 'Map and geospatial', title: 'Leo, who shares nothing, has no invented position', expected: 'Not sharing location', truth: 'he never shared', read: () => s.chief.person('Leo'), pass: (p) => p?.location === null && /Not sharing/.test(p.text) });
  });

  /* ---------- map ---------- */
  await run.scenarioStep('Find things on the map where they really are', '§6.1 The pilot can\'t see the crews, §6.2 "Which tank?"', async () => {
    const { chief } = s;
    await truth.fly('drone-1');
    await truth.fly('drone-2');
    s.flyingSince = Date.now();
    run.note('tester', 'drone-1 and drone-2 take off (simulator API)');
    await chief.panel('Overview');
    const close = chief.page.getByRole('button', { name: 'Close details' });
    const dismiss = async () => {
      if (await close.count()) await close.click().catch(() => undefined);
    };
    await chief.page.getByRole('button', { name: '2D', exact: true }).click();
    await sleep(1500);
    const cal = await calibrate(chief);
    run.metrics['map calibration error (px)'] = Number(cal.error.toFixed(1));
    if (cal.error > 12) throw new Blocked(`the coordinates shown for tapped points do not fit one map (error ${cal.error.toFixed(0)} px)`);

    const hit = async (at) => {
      await dismiss();
      const pt = cal.toScreen(at);
      if (!cal.inside(pt)) return 'off screen';
      await chief.tap(pt.x, pt.y);
      const card = chief.page.getByRole('complementary').filter({ has: close });
      if (await card.count()) return (await card.first().innerText()).replace(/\s+/g, ' ').replace(/^× ?/, '').slice(0, 120);
      return (await chief.selectedDrone()) ?? 'nothing';
    };
    const mapCheck = (c) => run.check({ level: 2, category: 'Map and geospatial', settle: 9000, ...c });
    // Far enough from the docks (150 m apart) to tell a drone from its dock, then hold everything still
    // while measuring: on a slow machine a drone would otherwise fly out of view between checks.
    await sleep(Math.max(0, 28_000 - (Date.now() - s.flyingSince)));
    await truth.sim('stop');
    run.note('tester', 'simulator paused while the map is measured');
    const paused = Date.now();
    for (const [id, name] of [['drone-1', 'Drone 1'], ['drone-2', 'Drone 2']]) {
      await mapCheck({
        req: 'FR-2.3', title: `${name} is on the map where the simulator has it`, expected: `tapping the simulator's position for ${name} selects ${name}`, truth: 'simulator state, read just before the tap',
        read: async () => {
          const d = await truth.drone(id);
          return hit({ lat: d.latitude, lng: d.longitude });
        },
        pass: (v) => v.startsWith(name),
      });
    }
    await mapCheck({ req: 'FR-2.2', title: 'Maya is on the map where her phone says she is', expected: 'tapping her position shows Maya', truth: 'the position given to her phone', read: () => hit(MAYA_AT), pass: (v) => v.startsWith('Maya') });
    const haz = s.items.find((i) => i.kind === 'Hazard');
    if (haz?.where) await mapCheck({ req: 'FR-4.3', title: "Leo's hazard is where he put it, on Chief's map", expected: 'tapping that position shows the hazard', truth: 'coordinates shown to Leo when he placed it', read: () => hit(haz.where), pass: (v) => v.includes('Gas cylinder venting') });
    const stage = s.items.find((i) => i.kind === 'Staging');
    if (stage?.where && cal.inside(cal.toScreen(stage.where))) await mapCheck({ req: 'FR-4.3', title: "Maya's staging point is where she put it, on Chief's map", expected: 'tapping that position shows it', truth: 'coordinates shown to Maya', read: () => hit(stage.where), pass: (v) => v.startsWith('Ambulances') });
    await dismiss();
    await truth.sim('start', 1);
    run.note('tester', 'simulator resumed');
    // Paused time is not flying time.
    s.flyingSince += Date.now() - paused;
  });

  /* ---------- drones ---------- */
  await run.scenarioStep('Read a drone', '§6.6 Knowing what to trust', async () => {
    // At least 3 % apart from a drone that never flew.
    await sleep(Math.max(0, 40_000 - (Date.now() - s.flyingSince)));
    for (const u of [s.leo, s.maya]) {
      await run.check({ req: 'G1', level: 3, category: 'Security and permissions', title: `${u.name} sees only the incident's drones`, expected: 'Drone 1, 2 and 3; not Drone 4', truth: 'drones chosen when the incident was opened', read: async () => Object.keys(await u.droneStates()).sort().join(), pass: (v) => v === 'Drone 1,Drone 2,Drone 3' });
    }
    for (const [id, name] of [['drone-1', 'Drone 1'], ['drone-3', 'Drone 3']]) {
      await s.leo.openDrone(name);
      await run.check({
        req: 'FR-3.2', level: 2, category: 'Telemetry', title: `${name}: state, battery, altitude, heading and position match the simulator`,
        expected: 'same status; battery ±1.5 %, altitude ±6 m, heading ±3°, position ±60 m', truth: 'simulator state read around the same moment', settle: 6000,
        read: async () => {
          const [d, shown] = [await truth.drone(id), await s.leo.drone(name)];
          return {
            shown: { status: shown.status, battery: shown.battery, altitude: shown.altitude, heading: shown.heading, position: shown.position },
            simulator: { status: STATUS_WORDS[d.status], battery: d.battery, altitude: d.height, heading: d.heading, position: { lat: d.latitude, lng: d.longitude } },
          };
        },
        pass: ({ shown: a, simulator: b }) =>
          a.status === b.status && Math.abs(a.battery - b.battery) <= 1.5 && Math.abs(a.altitude - b.altitude) <= 6 && Math.abs(a.heading - b.heading) <= 3 && a.position && metres(a.position, b.position) <= 60,
      });
    }
    await run.check({ req: 'FR-3.2', level: 1, category: 'Functional UI', title: 'A drone shows its warnings, even when there are none', expected: 'None', truth: 'batteries are high', read: async () => (await s.leo.drone('Drone 3')).warnings, pass: (w) => w === 'None' });
    await run.check({ req: '§8.1', level: 2, category: 'Telemetry', title: 'All drones read Live while the simulator is running', expected: 'Live, Live, Live', truth: 'simulator is publishing', read: () => s.leo.droneStates(), pass: (v) => Object.values(v).length === 3 && Object.values(v).every((x) => x === 'Live') });
  });

  /* ---------- video ---------- */
  await run.scenarioStep('Watch the drones', '§6.6 The frozen picture, §6.1 Where is the drone looking?', async () => {
    const u = s.leo;
    for (const n of [1, 2, 3]) {
      await u.openDrone(`Drone ${n}`);
      await run.check({
        req: 'FR-2.3', level: 2, category: 'Video and media', title: `Choosing Drone ${n} shows Drone ${n}'s own pictures, marked Live`,
        expected: `footage ${n}, Live`, truth: 'reference thumbnails of each drone\'s clip', settle: 14_000,
        read: async () => {
          const px = await u.videoPixels(`Drone ${n}`);
          return { label: await u.videoLabel(`Drone ${n}`), footage: whoseFootage(px), distances: px && footageScores(px) };
        },
        pass: (v) => v.label === 'Live' && v.footage === n,
      });
    }
    // Drone 3 is open. Freeze it and watch the picture itself, not the label, to know when it froze.
    let last = await u.videoPixels('Drone 3', 48, 27);
    let movedAt = Date.now();
    await truth.fault({ kind: 'video-freeze', deviceId: 'drone-3', seconds: 14 });
    const faultEnds = Date.now() + 14_000;
    run.note('tester', "Drone 3's video is frozen for 14 s (fault API)");
    await run.holds({
      req: '§8.1', level: 2, category: 'Video and media', title: 'A frozen picture is never called Live', expected: 'not Live once the picture has stood still for 4 s', truth: 'pixels on screen',
      during: 11_000, tolerance: 900,
      read: async () => {
        const px = await u.videoPixels('Drone 3', 48, 27);
        if (change(px, last) > 0.35) movedAt = Date.now();
        last = px ?? last;
        return { stillForMs: Date.now() - movedAt, label: await u.videoLabel('Drone 3') };
      },
      pass: (v) => v.stillForMs < 4000 || NOT_LIVE(v.label),
    });
    await sleep(Math.max(0, faultEnds - Date.now()));
    await run.check({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'The picture recovers by itself', expected: 'Live and moving', truth: 'fault ended; pixels change', settle: 25_000, read: async () => {
      const a = await u.videoPixels('Drone 3', 48, 27);
      await sleep(700);
      const b = await u.videoPixels('Drone 3', 48, 27);
      return { label: await u.videoLabel('Drone 3'), change: Number(change(a, b).toFixed(2)) };
    }, pass: (v) => v.label === 'Live' && v.change > 0.2 });
  });

  /* ---------- freshness under failure ---------- */
  await run.scenarioStep('Trust nothing that is old', '§6.6 "Is that still true?"', async () => {
    const u = s.maya;
    await u.panel('Drones');
    await truth.fault({ kind: 'socket-drop', value: 100, seconds: 40 });
    run.note('tester', 'all telemetry is dropped (fault API)');
    await sleep(3500);
    await run.holds({ req: '§8.1', level: 2, category: 'Telemetry', title: 'No drone reads Live while no telemetry arrives', expected: 'anything but Live', truth: 'telemetry is being dropped', during: 6000, read: () => u.droneStates(), pass: (v) => Object.values(v).length === 3 && Object.values(v).every(NOT_LIVE) });
    await run.check({ req: '§8.1', level: 2, category: 'Telemetry', title: 'It becomes Stale, with the age shown', expected: 'Stale … ago', truth: 'no data for over 6 s', read: async () => (await u.drone('Drone 1')).text, pass: (t) => /Stale \d+ (s|min) ago/.test(t) });
    await truth.clearFaults();
    await run.check({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'It returns to Live by itself', expected: 'Live', truth: 'telemetry flows again', settle: 12_000, read: () => u.droneStates(), pass: (v) => Object.values(v).every((x) => x === 'Live') });
    await truth.fault({ kind: 'sim-offline', seconds: 7 });
    run.note('tester', 'the simulator goes offline for 7 s (fault API)');
    await run.check({ req: '§8.1', level: 2, category: 'Telemetry', title: 'A lost drone system reads Disconnected', expected: 'Disconnected', truth: 'simulator link is cut', settle: 4500, read: () => u.droneStates(), pass: (v) => Object.values(v).every((x) => x === 'Disconnected') });
    await run.check({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'It recovers after the drone system returns', expected: 'Live', truth: 'simulator is back', settle: 25_000, read: () => u.droneStates(), pass: (v) => Object.values(v).every((x) => x === 'Live') });
  });

  /* ---------- late joiner, then disappearing ---------- */
  await run.scenarioStep('Arrive late', '§6.7 The hazmat lead arrives', async () => {
    s.zoe = await open('Zoe');
    try {
      await s.zoe.join(s.link);
    } catch (e) {
      await s.zoe.close();
      s.zoe = null;
      throw new Skip(`Zoe could not join (${String(e.message).slice(0, 140)}); the checks that need her are skipped`);
    }
    s.zoeJoined = true;
    await run.check({ req: 'FR-5.1', level: 1, category: 'End-to-end workflow', title: 'A late joiner is told what matters without asking', expected: 'when it started, the open hazard by name, and how much has been said', truth: 'ledger', read: () => s.zoe.text(), pass: (t) => t.includes('Gas cylinder venting') && /Started .+recorded events/.test(t) });
    await s.zoe.dismissCatchUp();
    await run.check({ req: 'FR-5.1', level: 3, category: 'State and persistence', title: 'A late joiner has the earlier messages and map items', expected: 'messages to everyone, and every map item', truth: 'ledger', read: async () => ({ pullBack: await s.zoe.countMessage(`All crews pull back ${s.tag}`), items: (await s.zoe.mapItems()).length }), pass: (v) => v.pullBack === 1 && v.items === s.items.length });
    await run.check({ req: 'FR-4.2', level: 3, category: 'Security and permissions', title: 'A late joiner cannot read earlier private messages', expected: 'none', truth: 'ledger: sent before Zoe joined, not to Zoe', settle: 1000, read: async () => (await s.zoe.countMessage('Move closer?')) + (await s.zoe.countMessage('Foam on tank 3')), pass: (n) => n === 0 });
  });

  await run.scenarioStep('Lose signal and come back', '§6.4 Did it land?, §6.6 A participant goes silent', async () => {
    const { leo, chief, maya } = s;
    await leo.panel('Drones');
    await leo.goOffline();
    // Zoe's phone dies at the same time, if she got in.
    const zoeIn = !!s.zoe;
    if (zoeIn) {
      await s.zoe.close();
      run.note('tester', "Zoe's browser is gone");
    }
    const gone = Date.now();
    await run.check({ req: '§8.1', level: 3, category: 'Network and recovery', title: 'Without a connection every drone reads Disconnected for Leo', expected: 'Disconnected', truth: 'his network is cut', settle: 5000, read: () => leo.droneStates(), pass: (v) => Object.values(v).length === 3 && Object.values(v).every((x) => x === 'Disconnected') });
    const offline = `Tank failed before the order ${s.tag}`;
    await leo.say(offline);
    await run.holds({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'A message written offline is not called sent', expected: 'shown as not delivered', truth: 'his network is cut', during: 3000, read: async () => (await leo.messages()).find((m) => m.includes(offline)) ?? 'not shown', pass: (t) => /not delivered/i.test(t) && !/ Sent$/.test(t) });
    await run.check({ req: 'FR-1.4', level: 3, category: 'Real-time and multi-user', title: zoeIn ? 'Chief is told that Leo and Zoe are no longer connected' : 'Chief is told that Leo is no longer connected', expected: zoeIn ? 'neither is Connected; Zoe is Disconnected' : 'Leo is not Connected', truth: 'network cut and browser closed', settle: 32_000, read: async () => ({ Leo: (await chief.person('Leo'))?.state, Zoe: zoeIn ? (await chief.person('Zoe'))?.state : 'did not join' }), pass: (v) => v.Leo !== 'Connected' && (!zoeIn || v.Zoe === 'Disconnected') });
    if (zoeIn) run.metrics['seconds until a vanished person read Disconnected'] = Number(((Date.now() - gone) / 1000).toFixed(1));
    await leo.goOnline();
    await run.check({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'Leo is back without doing anything', expected: 'Connected for Chief, drones Live for Leo', truth: 'his network is back', settle: 25_000, read: async () => ({ leo: (await chief.person('Leo'))?.state, drones: Object.values(await leo.droneStates()) }), pass: (v) => v.leo === 'Connected' && v.drones.every((x) => x === 'Live') });
    for (const u of [chief, maya]) {
      await run.check({ req: '§8.3', level: 3, category: 'Network and recovery', title: `The message written offline reaches ${u.name}`, expected: 'once', truth: 'ledger', settle: 12_000, read: () => u.countMessage(offline), pass: (n) => n === 1 });
    }
    await run.holds({ req: '§8.3', level: 3, category: 'Network and recovery', title: 'It does not arrive twice', expected: 'at most once', truth: 'ledger', during: 2500, read: () => chief.countMessage(offline), pass: (n) => n <= 1 });
    await run.check({ req: '§8.3', level: 3, category: 'State and persistence', title: 'A refresh keeps the session, the messages and the map items', expected: 'same person, same content', truth: 'ledger', settle: 20_000, read: async () => {
      if (!s.refreshed) {
        await leo.page.reload();
        s.refreshed = true;
        await leo.page.getByRole('navigation', { name: 'Incident sections' }).waitFor({ timeout: 20_000 });
        await leo.dismissCatchUp();
      }
      return { mine: await leo.countMessage(offline), items: (await leo.mapItems()).length, me: (await leo.people()).filter((x) => x.text.includes('Leo (you)') || x.name === 'Leo').length };
    }, pass: (v) => v.mine === 1 && v.items === s.items.length && v.me === 1 });
  });

  /* ---------- screens ---------- */
  await run.scenarioStep('Use it on a phone', '§8.2 Devices', async () => {
    for (const name of ['Overview', 'Messages', 'Drones', 'People', 'Reports', 'Timeline']) {
      await s.maya.panel(name);
      await run.check({
        req: '§8.2', level: 1, category: 'Responsive UI', title: `${name} fits a phone`, expected: 'no control or text box runs off the side', truth: 'the 390 px screen', settle: 2500,
        read: () => s.maya.page.evaluate(() => {
          const off = [];
          if (document.documentElement.scrollWidth > innerWidth + 1) off.push(`page is ${document.documentElement.scrollWidth} px wide`);
          for (const el of document.querySelectorAll('aside button, aside input, aside select, aside textarea, header button, form')) {
            const r = el.getBoundingClientRect();
            if (r.width && getComputedStyle(el).visibility !== 'hidden' && (r.right > innerWidth + 1 || r.left < -1)) off.push(`${el.tagName.toLowerCase()} "${(el.innerText || el.getAttribute('aria-label') || '').slice(0, 20)}" ends at ${Math.round(r.right)} px`);
          }
          return off.slice(0, 5);
        }),
        pass: (v) => v.length === 0,
      });
      if (name === 'Messages') await run.check({ req: '§8.2', level: 1, category: 'Visual UI', title: 'Send is on screen and big enough to tap', expected: 'fully visible, at least 36 px high', truth: 'the 390 px screen', settle: 2500, read: () => s.maya.page.getByRole('button', { name: 'Send', exact: true }).boundingBox(), pass: (b) => b && b.x >= 0 && b.x + b.width <= 391 && b.height >= 36 });
    }
  });

  await run.scenarioStep('Use it with assistive technology', 'G5', async () => {
    for (const name of ['Messages', 'Drones', 'People', 'Reports']) {
      await s.chief.panel(name);
      await run.check({
        req: 'G5', level: 3, category: 'Accessibility', title: `${name}: every control has a name and valid roles`, expected: 'no serious violations', truth: 'axe-core rules', settle: 1500,
        read: async () => {
          await s.chief.page.evaluate(AXE);
          const r = await s.chief.page.evaluate(() => axe.run(document, { runOnly: ['button-name', 'label', 'select-name', 'link-name', 'image-alt', 'aria-valid-attr', 'aria-valid-attr-value', 'aria-allowed-attr', 'aria-required-children', 'duplicate-id-aria'] }));
          return r.violations.filter((v) => ['critical', 'serious'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes[0].html.slice(0, 90)}`);
        },
        pass: (v) => v.length === 0,
      });
    }
  });

  /* ---------- exploration ---------- */
  await run.scenarioStep(`Explore (${cfg.explore} random steps, seed ${run.seed})`, 'features used together, in no planned order', async () => explore(s, all), { limit: 120_000 + cfg.explore * 30_000 });

  if (cfg.soak > 0) await run.scenarioStep(`Keep it running for ${cfg.soak} min`, 'long-running use', async () => soak(s), { limit: cfg.soak * 60_000 + 180_000 });

  /* ---------- battery ---------- */
  await run.scenarioStep('Be warned before a drone leaves', "§6.6 The drone's battery is low", async () => {
    await truth.sim('start', 60);
    run.note('tester', 'simulated time runs 60 times faster until a battery is low');
    const end = Date.now() + 30_000;
    let d;
    do {
      await sleep(300);
      d = await truth.drone('drone-1');
    } while (d.battery > 19 && Date.now() < end);
    await truth.sim('start', 1);
    run.note('tester', `drone-1 battery is ${d.battery} %`);
    if (d.battery > 20) throw new Error('the simulator did not drain the battery in time');
    await run.check({ req: 'FR-3.2', level: 2, category: 'Telemetry', title: 'Leo sees the low battery with the drone', expected: 'a battery warning on Drone 1', truth: `simulator: ${d.battery} %`, settle: 8000, read: async () => (await s.leo.drone('Drone 1')).warnings, pass: (w) => /battery/i.test(w ?? '') });
    await run.check({ req: '§6.6', level: 1, category: 'Usability', title: 'Maya is warned on her overview', expected: 'a battery alert', truth: `simulator: ${d.battery} %`, settle: 5000, read: () => s.maya.alerts(), pass: (t) => /battery/i.test(t) });
  });

  /* ---------- the end ---------- */
  await run.scenarioStep("It's over", "§6.7 It's over", async () => {
    await run.act(s.chief, 'close the incident', async () => {
      await s.chief.page.getByRole('button', { name: 'Close incident' }).click();
    });
    for (const g of [s.maya, s.leo]) {
      await run.check({ req: 'FR-1.5', level: 3, category: 'Security and permissions', title: `${g.name} loses live access`, expected: 'told that the incident is closed; no drones, people or messages', truth: 'Chief closed it', settle: 8000, read: async () => (await g.text()).replace(/\s+/g, ' ').slice(0, 160), pass: (t) => /closed/i.test(t) && !/Messages|Drones/.test(t) });
      await run.check({ req: '§8.4', level: 3, category: 'Security and permissions', title: `${g.name} cannot get back in by reloading`, expected: 'no incident content', truth: 'Chief closed it', settle: 6000, read: async () => {
        await g.page.reload();
        await sleep(2500);
        return (await g.text()).replace(/\s+/g, ' ').slice(0, 160);
      }, pass: (t) => !/Messages|Drones|Gas cylinder/.test(t) });
    }
    const stranger = await open('Stranger');
    await stranger.page.goto(s.link);
    await run.check({ req: 'FR-1.5', level: 3, category: 'Security and permissions', title: 'The invitation no longer works', expected: 'refused, with the reason', truth: 'Chief closed it', read: async () => (await stranger.text()).replace(/\s+/g, ' ').slice(0, 160), pass: (t) => /closed/i.test(t) && !/Join incident/.test(t) });
    await stranger.close();
  });

  await run.scenarioStep('Look back', '§6.8 One week later, The disputed order', async () => {
    const p = s.chief.page;
    await run.check({ req: 'FR-5.2', level: 3, category: 'Audit and history', title: 'The record opens, with start, end and people', expected: 'closed, opened and closed times, Chief, Maya, Leo and Zoe', truth: 'ledger', settle: 12_000, read: async () => (await s.chief.text()).replace(/\s+/g, ' '), pass: (t) => /Closed and read-only/.test(t) && /Opened/.test(t) && ['Chief', 'Maya', 'Leo', ...(s.zoeJoined ? ['Zoe'] : [])].every((n) => t.includes(n)) });
    const more = p.getByRole('button', { name: 'Load earlier activity' });
    for (let i = 0; i < 5 && (await more.count()); i++) {
      await more.click();
      await sleep(600);
    }
    const rows = () => p.getByTestId('timeline').getByRole('listitem').allInnerTexts().then((r) => r.map((t) => t.replace(/\s+/g, ' ')));
    const added = run.ledger.filter((e) => e.kind === 'marker' && !e.failed);
    await run.check({
      req: 'FR-5.2', level: 3, category: 'Audit and history', title: 'Every map item in the record names the person who added it', expected: added.map((e) => `${e.who}: ${e.title}`).join('; '), truth: 'ledger of who did what',
      read: async () => {
        const r = await rows();
        return added.map((e) => ({ title: e.title, by: e.who, record: r.find((t) => t.includes(e.title) && !/cleared/.test(t)) ?? 'missing' })).filter((x) => !x.record.includes(`M ${x.by} `));
      },
      pass: (wrong) => wrong.length === 0,
    });
    const said = run.ledger.filter((e) => e.kind === 'message' && e.to === 'To everyone' && !e.failed);
    await run.check({
      req: '§8.5', level: 3, category: 'Audit and history', title: 'Messages to everyone are in the record once, in the order they happened, under the right name', expected: 'same order as the ledger', truth: 'ledger',
      read: async () => {
        const r = (await rows()).reverse();
        // What was written offline is recorded when it arrived, so it has no fixed place in the order.
        const strict = said.filter((e) => !e.body.startsWith('Tank failed'));
        const at = strict.map((e) => r.findIndex((t) => t.includes(`${e.who}: ${e.body}`)));
        return { missing: said.filter((e) => r.filter((t) => t.includes(`${e.who}: ${e.body}`)).length !== 1).map((e) => e.body), inOrder: at.every((x, i) => i === 0 || x > at[i - 1]) };
      },
      pass: (v) => v.missing.length === 0 && v.inOrder,
    });
    await run.check({ req: 'FR-5.2', level: 3, category: 'Audit and history', title: 'Outages the tester caused are in the record', expected: 'a drone disconnection, a stale period and a lost participant', truth: 'faults in the ledger', read: async () => (await rows()).join(' | '), pass: (t) => /telemetry disconnected/.test(t) && /telemetry stale/.test(t) && (!s.zoeJoined || /Zoe lost connection/.test(t)) && /battery/i.test(t) });
    await run.check({ req: 'FR-5.3', level: 3, category: 'Audit and history', title: 'The record offers nothing to edit', expected: 'no text boxes or add tools', truth: 'closed record', settle: 2000, read: async () => (await p.getByRole('textbox').count()) + (await p.getByRole('toolbar').count()) + (await p.locator('input[type=file]').count()), pass: (n) => n === 0 });
  });

  await run.scenarioStep('Nothing broke quietly', 'all pages', async () => {
    await run.check({ req: 'quality', level: 1, category: 'Functional UI', title: 'No page raised an error', expected: 'none', truth: 'browser error events', settle: 0, read: async () => all().flatMap((u) => u.errors.map((e) => `${u.name}: ${e}`)), pass: (v) => v.length === 0 });
  });
}

/** Random but repeatable use of several features by several people, then: do they all see the same thing? */
async function explore(s, all) {
  const { run } = s;
  const next = rng(run.seed);
  const pick = (xs) => xs[Math.floor(next() * xs.length)];
  const people = [s.chief, s.maya, s.leo];
  const sent = [];
  const agree = async (label) => {
    for (const u of people) {
      await run.check({
        req: 'G2', level: 3, category: 'Real-time and multi-user', title: `${u.name} has the same picture as everyone (${label})`, expected: `${s.items.length} map items and all ${sent.length} explored messages, once each`, truth: 'ledger', settle: 9000,
        read: async () => {
          const m = await u.messages();
          const items = await u.mapItems();
          return { items: items.length, wrongItems: s.items.filter((i) => items.filter((t) => t.startsWith(i.shown)).length !== s.items.filter((x) => x.shown === i.shown).length).map((i) => i.name), wrongMessages: sent.filter((b) => m.filter((t) => t.includes(b)).length !== 1) };
        },
        pass: (v) => v.items === s.items.length && v.wrongItems.length === 0 && v.wrongMessages.length === 0,
      });
    }
  };
  for (let i = 1; i <= s.cfg.explore; i++) {
    const u = pick(people);
    const what = pick(['say', 'note', 'reload', 'say', 'note', 'blink', 'clear']);
    if (what === 'say') {
      const body = `x${i} ${u.name} reporting ${s.tag}`;
      await u.say(body);
      sent.push(body);
    } else if (what === 'note') {
      const name = `n${i} ${s.tag}`;
      const where = await u.addToMap('Note', name, [0.35 + next() * 0.4, 0.6 + next() * 0.25]);
      s.items.push({ by: u.name, kind: 'Note', name, shown: name, where });
    } else if (what === 'reload') {
      await run.act(u, 'reload the page', async () => {
        await u.page.reload();
        await u.page.getByRole('navigation', { name: 'Incident sections' }).waitFor({ timeout: 20_000 });
        await u.dismissCatchUp();
      });
    } else if (what === 'blink') {
      run.note('tester', `${u.name}'s network drops for 2 s`);
      u.cutOff = true;
      await u.context.setOffline(true);
      await sleep(2000);
      await u.context.setOffline(false);
      u.cutOff = false;
      await sleep(1500);
    } else {
      const mine = s.items.find((x) => x.kind === 'Note' && x.by === u.name);
      if (!mine) continue;
      await run.act(u, `clear note "${mine.name}"`, async () => {
        await u.panel('Reports');
        await u.page.getByRole('listitem').getByRole('button').filter({ hasText: mine.name }).first().click();
        await u.page.getByRole('button', { name: 'Clear from map' }).click();
      });
      s.items.splice(s.items.indexOf(mine), 1);
    }
    if (i % 5 === 0 || i === s.cfg.explore) await agree(`after step ${i}`);
  }
}

/** Leaves everyone connected and watches for growth and drift. */
async function soak(s) {
  const { run } = s;
  const size = async () => {
    const cdp = await s.chief.context.newCDPSession(s.chief.page);
    await cdp.send('HeapProfiler.collectGarbage');
    const { nodes, jsHeapUsedSize } = { ...(await cdp.send('Memory.getDOMCounters')), jsHeapUsedSize: (await cdp.send('Runtime.getHeapUsage')).usedSize };
    return { nodes, mb: Math.round(jsHeapUsedSize / 1e6) };
  };
  await s.chief.panel('Drones');
  await sleep(15_000);
  const a = await size();
  await sleep(s.cfg.soak * 60_000);
  const b = await size();
  run.metrics['soak'] = { minutes: s.cfg.soak, start: a, end: b };
  await run.check({ req: '§8.3', level: 3, category: 'Long-running use', title: 'The page does not keep growing', expected: 'at most 1.5 times the nodes and 1.6 times the memory', truth: 'browser counters', settle: 0, read: async () => ({ start: a, end: b }), pass: () => b.nodes <= a.nodes * 1.5 && b.mb <= Math.max(a.mb * 1.6, a.mb + 60) });
  await run.check({ req: '§8.1', level: 3, category: 'Long-running use', title: 'It is still live afterwards', expected: 'Live', truth: 'simulator is publishing', read: () => s.chief.droneStates(), pass: (v) => Object.values(v).every((x) => x === 'Live') });
}
