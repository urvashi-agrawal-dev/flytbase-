import { createServer } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as ioc, type Socket } from 'socket.io-client';
import { DEFAULT_FRESHNESS, DEVICES_TOPIC, INCIDENT_SOCKET_PATH, topic } from '@cockpit/protocol';
import type { ActionAck, ActionRequest, ChatMessage, IncidentAction, IncidentSnapshot, Participant, SessionGrant, TimelineEvent } from '@cockpit/protocol';
import { createApp } from '../src/app';
import { hashToken } from '../src/incidents/tokens';

const KEY = 'test-key';
let app: ReturnType<typeof createApp>;
let baseUrl = '';
let gatewayUrl = '';
const sockets: Socket[] = [];

const DEVICES = [
  { id: 'dock-1', type: 'dock', name: 'Dock 1', droneId: 'drone-1' },
  { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
  { id: 'dock-2', type: 'dock', name: 'Dock 2', droneId: 'drone-2' },
  { id: 'drone-2', type: 'drone', name: 'Drone 2', dockId: 'dock-2' },
];

/** Stands in for MediaMTX and for the web app's file server. */
const videoCalls: string[] = [];
let holdAnswer: Promise<void> | null = null;
const fakeVideo = createServer((req, res) => {
  videoCalls.push(`${req.method} ${req.url}`);
  void (async () => {
    if (req.method === 'POST' && req.url?.endsWith('/whep')) {
      await holdAnswer;
      res.writeHead(201, { location: `${req.url}/resource-${videoCalls.length}`, 'content-type': 'application/sdp' }).end('v=0 answer');
    } else if (req.headers.host !== 'localhost') res.writeHead(403).end(); // like the Vite dev server
    else if (req.url === '/config.js') res.writeHead(200).end("window.__config = { apiUrl: 'http://localhost:4000', whepUrl: 'http://localhost:8889' };");
    else res.writeHead(200, { 'content-type': 'text/html' }).end(`file ${req.url}`);
  })();
});

beforeAll(async () => {
  await new Promise<void>((r) => fakeVideo.listen(0, '127.0.0.1', r));
  const va = fakeVideo.address();
  const whepUrl = `http://127.0.0.1:${typeof va === 'object' && va ? va.port : 0}`;
  app = createApp({
    simSharedSecret: 's',
    simUrl: 'http://127.0.0.1:1',
    corsOrigin: ['http://cockpit.example'],
    orgId: 'flytbase',
    videoApiUrl: 'http://127.0.0.1:1',
    videoRtspInternal: '',
    videoWhepPublicUrl: 'http://localhost:8889',
    videoSampleFiles: ['/a.mp4'],
    incidents: { dataDir: ':memory:', operatorKey: KEY, freshness: DEFAULT_FRESHNESS, presenceGraceMs: 150, guestUrl: 'https://guest.example', whepInternalUrl: whepUrl },
    frontendUrl: whepUrl,
    bugsEnabled: true,
  });
  await new Promise<void>((r) => app.httpServer.listen(0, r));
  const addr = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  await new Promise<void>((r) => app.gateway.listen(0, r));
  const ga = app.gateway.address();
  gatewayUrl = `http://127.0.0.1:${typeof ga === 'object' && ga ? ga.port : 0}`;
  app.publish({ topic: DEVICES_TOPIC, payload: DEVICES });
});

afterEach(() => {
  for (const s of sockets.splice(0)) s.close();
});

afterAll(() => {
  app.incidents.close();
  app.incidents.io.close();
  app.gateway.close();
  fakeVideo.close();
  app.io.close();
  app.httpServer.close();
});

const http = () => request(app.app);
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(check: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await wait(10);
  }
}

async function createIncident(droneIds: string[] = ['drone-1']): Promise<SessionGrant> {
  const res = await http()
    .post('/api/operator/incidents')
    .set('x-operator-key', KEY)
    .send({ title: 'Warehouse fire', type: 'fire', severity: 'high', location: { lat: 18.56, lng: 73.69 }, createdBy: 'Chief', droneIds });
  expect(res.status).toBe(201);
  return res.body.session as SessionGrant;
}

async function invite(s: SessionGrant, body: object = {}): Promise<{ token: string; invitation: { id: string } }> {
  const res = await http().post(`/api/incidents/${s.incidentId}/invitations`).set(bearer(s.token)).send(body);
  expect(res.status).toBe(201);
  return res.body;
}

let guestNo = 0;
async function joinAs(token: string, displayName = `Guest ${++guestNo}`): Promise<SessionGrant> {
  const res = await http().post('/api/join').send({ token, displayName });
  expect(res.status).toBe(201);
  return res.body as SessionGrant;
}

async function connect(token: string): Promise<{ socket: Socket; snapshot: IncidentSnapshot }> {
  const socket = ioc(`${baseUrl}/incident`, { path: INCIDENT_SOCKET_PATH, auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  sockets.push(socket);
  const snapshot = await new Promise<IncidentSnapshot>((resolve, reject) => {
    socket.once('snapshot', resolve);
    socket.once('connect_error', reject);
  });
  return { socket, snapshot };
}

function collect<T>(socket: Socket, event: string): T[] {
  const out: T[] = [];
  socket.on(event, (x: T) => out.push(x));
  return out;
}

let actionNo = 0;
function act(socket: Socket, action: IncidentAction, clientId = `client-${++actionNo}-x`): Promise<ActionAck> {
  return new Promise((r) => socket.emit('action', { clientId, action } satisfies ActionRequest, r));
}

const say = (body: string): IncidentAction => ({ kind: 'message', channel: { kind: 'broadcast' }, body });

describe('operator access and lifecycle', () => {
  it('needs the operator key to create or list incidents', async () => {
    expect((await http().get('/api/operator/incidents')).status).toBe(401);
    expect((await http().post('/api/operator/incidents').set('x-operator-key', 'nope').send({})).status).toBe(401);
    expect((await http().get('/api/operator/incidents').set('x-operator-key', KEY)).status).toBe(200);
  });

  it('validates new incidents', async () => {
    const send = (b: object) => http().post('/api/operator/incidents').set('x-operator-key', KEY).send(b);
    const ok = { title: 'x', type: 'fire', severity: 'low', location: { lat: 1, lng: 1 }, createdBy: 'c' };
    expect((await send({ ...ok, title: '  ' })).status).toBe(400);
    expect((await send({ ...ok, type: 'party' })).status).toBe(400);
    expect((await send({ ...ok, severity: 'huge' })).status).toBe(400);
    expect((await send({ ...ok, location: { lat: 91, lng: 0 } })).status).toBe(400);
    expect((await send({ ...ok, droneIds: ['drone-99'] })).status).toBe(400);
  });

  it('closes an incident: read-only, guests out, history kept', async () => {
    const chief = await createIncident();
    const inv = await invite(chief);
    const guest = await joinAs(inv.token);
    const c = await connect(chief.token);
    const g = await connect(guest.token);
    const ended = collect<{ reason: string }>(g.socket, 'session:ended');
    expect((await act(g.socket, say('smoke on level 2'))).ok).toBe(true);

    expect((await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(guest.token))).status).toBe(403);
    const closed = await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(chief.token));
    expect(closed.status).toBe(200);
    expect(closed.body.incident).toMatchObject({ status: 'closed', closedBy: 'Chief' });
    expect(closed.body.incident.closedAt).toBeGreaterThan(0);

    await until(() => ended.length === 1 && !g.socket.connected);
    expect(ended[0].reason).toBe('incident_closed');
    expect((await act(c.socket, say('too late'))).ok).toBe(false);
    expect((await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(chief.token))).status).toBe(409);
    expect((await http().post(`/api/incidents/${chief.incidentId}/invitations`).set(bearer(chief.token)).send({})).status).toBe(409);
    expect((await http().put(`/api/incidents/${chief.incidentId}/drones`).set(bearer(chief.token)).send({ droneIds: [] })).status).toBe(409);
    expect((await http().post(`/api/incidents/${chief.incidentId}/media`).set(bearer(chief.token)).set('content-type', 'image/png').send(Buffer.alloc(50))).status).toBe(409);
    expect((await http().post('/api/join').send({ token: inv.token, displayName: 'late' })).body.code).toBe('incident_closed');
    expect((await http().get(`/api/incidents/${chief.incidentId}/snapshot`).set(bearer(guest.token))).status).toBe(401);

    const review = await http().post(`/api/operator/incidents/${chief.incidentId}/session`).set('x-operator-key', KEY).send({ name: 'Auditor' });
    expect(review.body.role).toBe('reviewer');
    const snap = (await http().get(`/api/incidents/${chief.incidentId}/snapshot`).set(bearer(review.body.token))).body as IncidentSnapshot;
    expect(snap.messages.map((m) => m.body)).toEqual(['smoke on level 2']);
    expect(snap.participants.map((p) => p.name)).not.toContain('Auditor');
    expect(snap.events.map((e) => e.type)).toEqual(expect.arrayContaining(['incident.created', 'participant.joined', 'message', 'incident.closed']));
    const report = await http().get(`/api/incidents/${chief.incidentId}/report`).set(bearer(review.body.token));
    expect(report.text).toContain('smoke on level 2');
  });

  it('streams no telemetry after close', async () => {
    const chief = await createIncident();
    const { socket } = await connect(chief.token);
    await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(chief.token));
    const seen = collect(socket, 'telemetry');
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 5 } });
    await wait(60);
    expect(seen).toEqual([]);
  });
});

describe('operator sessions', () => {
  it('gives a returning commander the same identity, and others their own', async () => {
    const chief = await createIncident();
    const open = (name: string) => http().post(`/api/operator/incidents/${chief.incidentId}/session`).set('x-operator-key', KEY).send({ name });
    expect((await open('chief')).body.participantId).toBe(chief.participantId);
    const second = (await open('Deputy')).body as SessionGrant;
    expect(second).toMatchObject({ role: 'commander' });
    expect(second.participantId).not.toBe(chief.participantId);
    expect((await http().post('/api/operator/incidents/nope/session').set('x-operator-key', KEY).send({ name: 'x' })).status).toBe(404);
  });

  it('a guest cannot take a commander name or role', async () => {
    const chief = await createIncident();
    const { token } = await invite(chief);
    expect((await http().post('/api/join').send({ token, displayName: 'chief', role: 'commander' })).body.code).toBe('name_taken');
    expect((await http().post('/api/join').send({ token, displayName: 'Eve', role: 'commander' })).body.role).toBe('responder');
  });
});

describe('invitations', () => {
  it('stores only a hash of the token', async () => {
    const chief = await createIncident();
    const { token, invitation } = await invite(chief);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(JSON.stringify(invitation)).not.toContain(token);
    expect(app.incidents.service.people.invitationByToken(token)?.id).toBe(invitation.id);
    expect(hashToken(token)).not.toBe(token);
  });

  it('accepts a valid link and rejects unknown, expired and revoked ones', async () => {
    const chief = await createIncident();
    const good = await invite(chief);
    const preview = await http().post('/api/join/preview').send({ token: good.token });
    expect(preview.body).toEqual({ incidentId: chief.incidentId, title: 'Warehouse fire', type: 'fire', severity: 'high', createdBy: 'Chief' });
    expect((await joinAs(good.token)).role).toBe('responder');

    expect((await http().post('/api/join').send({ token: 'A'.repeat(43), displayName: 'x' })).body.code).toBe('invitation_invalid');
    expect((await http().post('/api/join').send({ token: { a: 1 }, displayName: 'x' })).body.code).toBe('invitation_invalid');
    // The public id of an invitation is not a secret and must not work as one.
    expect((await http().post('/api/join').send({ token: good.invitation.id, displayName: 'x' })).body.code).toBe('invitation_invalid');

    const svc = app.incidents.service;
    const expired = svc.people.createInvitation(chief.incidentId, 'old', 'Chief', Date.now() - 2000, Date.now() - 1000);
    expect((await http().post('/api/join').send({ token: expired.token, displayName: 'x' })).body.code).toBe('invitation_expired');

    const del = await http().delete(`/api/incidents/${chief.incidentId}/invitations/${good.invitation.id}`).set(bearer(chief.token));
    expect(del.status).toBe(200);
    expect((await http().post('/api/join').send({ token: good.token, displayName: 'x' })).body.code).toBe('invitation_revoked');
  });

  it('can remove everyone who used a revoked link', async () => {
    const chief = await createIncident();
    const inv = await invite(chief);
    const guest = await joinAs(inv.token);
    const g = await connect(guest.token);
    await http().delete(`/api/incidents/${chief.incidentId}/invitations/${inv.invitation.id}?removeParticipants=1`).set(bearer(chief.token));
    await until(() => !g.socket.connected);
    await expect(connect(guest.token)).rejects.toThrow('session_revoked');
  });

  it('is for commanders only', async () => {
    const chief = await createIncident();
    const guest = await joinAs((await invite(chief)).token);
    const url = `/api/incidents/${chief.incidentId}/invitations`;
    expect((await http().post(url).set(bearer(guest.token)).send({})).status).toBe(403);
    expect((await http().get(url).set(bearer(guest.token))).status).toBe(403);
    expect((await http().get(`/api/incidents/${chief.incidentId}/fleet`).set(bearer(guest.token))).status).toBe(403);
  });

  it('does not let two live participants share a name', async () => {
    const chief = await createIncident();
    const { token } = await invite(chief);
    await joinAs(token, 'Alex');
    expect((await http().post('/api/join').send({ token, displayName: 'alex' })).body.code).toBe('name_taken');
  });
});

describe('isolation between incidents', () => {
  it('refuses another incident by id on every route', async () => {
    const a = await createIncident();
    const b = await createIncident();
    const guest = await joinAs((await invite(a)).token);
    for (const t of [guest.token, a.token]) {
      for (const path of ['snapshot', 'events', 'messages', 'invitations', 'report', 'fleet', 'media/x']) {
        expect((await http().get(`/api/incidents/${b.incidentId}/${path}`).set(bearer(t))).status).toBe(403);
      }
      expect((await http().post(`/api/incidents/${b.incidentId}/close`).set(bearer(t))).status).toBe(403);
      expect((await http().delete(`/api/incidents/${b.incidentId}/participants/${b.participantId}`).set(bearer(t))).status).toBe(403);
    }
    expect((await http().get(`/api/incidents/${a.incidentId}/snapshot`)).status).toBe(401);
    expect((await http().get('/api/operator/incidents').set(bearer(guest.token))).status).toBe(401);
  });

  it('rejects sockets without a valid session', async () => {
    await expect(connect('nope')).rejects.toThrow('unauthorized');
    await expect(connect('')).rejects.toThrow('unauthorized');
  });

  it('ignores attempts to subscribe to other rooms or topics', async () => {
    const a = await createIncident(['drone-1']);
    const b = await createIncident(['drone-2']);
    const guest = await joinAs((await invite(a)).token);
    const g = await connect(guest.token);
    const bSock = await connect(b.token);
    const any: string[] = [];
    g.socket.onAny((e: string) => any.push(e));
    const other = collect<{ deviceId: string }>(g.socket, 'telemetry');
    g.socket.emit('Subscribe', { topic: topic('flytbase', 'drone-2', 'battery') });
    g.socket.emit('join', { incidentId: b.incidentId });
    g.socket.emit('Subscribe', { topic: `incident:${b.incidentId}` });
    await act(bSock.socket, say('secret'));
    app.publish({ topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 1 } });
    await wait(80);
    expect(any).not.toContain('message');
    expect(other).toEqual([]);
  });

  it('shows only assigned drones and their docks', async () => {
    app.publish({ topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 50 } });
    const a = await createIncident(['drone-1']);
    const { socket, snapshot } = await connect(a.token);
    expect(snapshot.devices.map((d) => d.id).sort()).toEqual(['dock-1', 'drone-1']);
    expect(Object.keys(snapshot.telemetry)).not.toContain('drone-2');
    const seen = collect<{ deviceId: string }>(socket, 'telemetry');
    app.publish({ topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 49 } });
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 48 } });
    await until(() => seen.length > 0);
    await wait(40);
    expect(seen.map((s) => s.deviceId)).toEqual(['drone-1']);
  });

  it('cannot reference people, markers, drones or files of another incident', async () => {
    const a = await createIncident(['drone-1']);
    const b = await createIncident(['drone-2']);
    const as = await connect(a.token);
    const bs = await connect(b.token);
    const m = await act(bs.socket, { kind: 'marker', marker: { category: 'note', title: 'x', location: { lat: 1, lng: 1 } } });
    const markerId = m.ok ? m.result.id : '';
    const tries: IncidentAction[] = [
      { kind: 'message', channel: { kind: 'direct', participantId: b.participantId }, body: 'hi' },
      { kind: 'message', channel: { kind: 'broadcast' }, body: 'hi', context: { markerId } },
      { kind: 'message', channel: { kind: 'broadcast' }, body: 'hi', context: { droneId: 'drone-2' } },
      { kind: 'marker.remove', markerId },
      { kind: 'group', name: 'g', memberIds: [b.participantId] },
      { kind: 'observation', text: 'x', mediaId: 'other' },
    ];
    for (const t of tries) expect(await act(as.socket, t)).toMatchObject({ ok: false, code: 'not_found' });
  });
});

describe('presence', () => {
  it('shows joining, reconnecting and disconnected, and merges tabs', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    const seen = collect<Participant>(c.socket, 'participant');
    const guest = await joinAs((await invite(chief)).token);
    const states = () => seen.filter((p) => p.id === guest.participantId).map((p) => p.connection);
    const one = await connect(guest.token);
    const two = await connect(guest.token);
    await until(() => states().at(-1) === 'connected');
    one.socket.close();
    await wait(60);
    expect(states().at(-1)).toBe('connected');
    two.socket.close();
    await until(() => states().at(-1) === 'reconnecting');
    const back = await connect(guest.token);
    await until(() => states().at(-1) === 'connected');
    back.socket.close();
    await until(() => states().at(-1) === 'disconnected');
    const late = (await connect(guest.token)).snapshot;
    expect(late.events.map((e) => e.type)).toEqual(expect.arrayContaining(['participant.disconnected', 'participant.reconnected']));
  });

  it('ends the session when someone leaves or is removed', async () => {
    const chief = await createIncident();
    const { token } = await invite(chief);
    const leaver = await joinAs(token);
    const l = await connect(leaver.token);
    l.socket.emit('leave', () => undefined);
    await until(() => !l.socket.connected);
    await expect(connect(leaver.token)).rejects.toThrow('session_revoked');

    const removed = await joinAs(token);
    const r = await connect(removed.token);
    expect((await http().delete(`/api/incidents/${chief.incidentId}/participants/${removed.participantId}`).set(bearer(leaver.token))).status).toBe(401);
    await http().delete(`/api/incidents/${chief.incidentId}/participants/${removed.participantId}`).set(bearer(chief.token));
    await until(() => !r.socket.connected);
    expect((await http().get(`/api/incidents/${chief.incidentId}/snapshot`).set(bearer(removed.token))).body.code).toBe('session_revoked');
  });

  it('is kicked and refused by the existing socket faults', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    await http().post('/api/control/fault').send({ kind: 'socket-refuse', seconds: 5 });
    await until(() => !c.socket.connected);
    await expect(connect(chief.token)).rejects.toThrow('unavailable');
    await http().delete('/api/control/fault');
    expect((await connect(chief.token)).snapshot.incident.id).toBe(chief.incidentId);
  });
});

describe('messages', () => {
  it('reaches everyone and is returned to late joiners', async () => {
    const chief = await createIncident();
    const { token } = await invite(chief);
    const a = await connect((await joinAs(token)).token);
    const b = await connect((await joinAs(token)).token);
    const got = collect<ChatMessage>(b.socket, 'message');
    await act(a.socket, { kind: 'message', channel: { kind: 'broadcast' }, body: 'east exit clear', context: { droneId: 'drone-1', location: { lat: 1, lng: 2 } } });
    await until(() => got.length === 1);
    expect(got[0]).toMatchObject({ body: 'east exit clear', context: { droneId: 'drone-1', location: { lat: 1, lng: 2 } } });
    const late = await connect((await joinAs(token)).token);
    expect(late.snapshot.messages.map((m) => m.body)).toEqual(['east exit clear']);
    expect(late.snapshot.catchUp).toMatchObject({ messages: 1 });
    expect(late.snapshot.catchUp.recentImportant.map((e) => e.type)).toContain('incident.created');
  });

  it('keeps direct and group messages private everywhere', async () => {
    const chief = await createIncident();
    const { token } = await invite(chief);
    const [sa, sb, sc] = [await joinAs(token), await joinAs(token), await joinAs(token)];
    const [a, b, c] = [await connect(sa.token), await connect(sb.token), await connect(sc.token)];
    const gotB = collect<ChatMessage>(b.socket, 'message');
    const gotC = collect<ChatMessage>(c.socket, 'message');
    const lineC = collect<TimelineEvent>(c.socket, 'timeline');
    await act(a.socket, { kind: 'message', channel: { kind: 'direct', participantId: sb.participantId }, body: 'just you' });
    const g = await act(a.socket, { kind: 'group', name: 'Alpha', memberIds: [sb.participantId] });
    const groupId = g.ok ? g.result.id : '';
    await act(a.socket, { kind: 'message', channel: { kind: 'group', groupId }, body: 'alpha only' });
    expect(await act(c.socket, { kind: 'message', channel: { kind: 'group', groupId }, body: 'let me in' })).toMatchObject({ ok: false, code: 'not_found' });
    await until(() => gotB.length === 2);
    expect(gotC).toEqual([]);
    expect(JSON.stringify(lineC)).not.toContain('just you');
    const again = JSON.stringify((await connect(sc.token)).snapshot);
    expect(again).not.toContain('just you');
    expect(again).not.toContain('alpha only');
    expect((await connect(sb.token)).snapshot.messages).toHaveLength(2);
    const chiefReport = await http().get(`/api/incidents/${chief.incidentId}/report`).set(bearer(chief.token));
    expect(chiefReport.text).not.toContain('just you');
  });

  it('runs a repeated action once', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    const first = await act(c.socket, say('once'), 'same-client-id');
    const second = await act(c.socket, say('once'), 'same-client-id');
    expect(second).toEqual(first);
    expect((await connect(chief.token)).snapshot.messages).toHaveLength(1);
  });

  it('rejects empty, oversized and malformed actions without crashing', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    expect((await act(c.socket, say('   '))).ok).toBe(false);
    expect((await act(c.socket, say('x'.repeat(2001)))).ok).toBe(false);
    for (const bad of [null, 5, 'x', {}, { clientId: 'long-enough' }, { clientId: 'long-enough', action: { kind: 'zzz' } }]) {
      expect(await new Promise<ActionAck>((r) => c.socket.emit('action', bad, r))).toMatchObject({ ok: false });
    }
    c.socket.emit('action');
    c.socket.emit('location', null);
    expect((await act(c.socket, say('still here'))).ok).toBe(true);
  });

  it('limits floods', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    const acks = await Promise.all(Array.from({ length: 45 }, (_, i) => act(c.socket, say(`m${i}`))));
    expect(acks.some((a) => !a.ok && a.code === 'rate_limited')).toBe(true);
  });
});

describe('locations', () => {
  it('shares a position with its real age and keeps the last one when sharing stops', async () => {
    const chief = await createIncident();
    const c = await connect(chief.token);
    const seen = collect<Participant>(c.socket, 'participant');
    const guest = await joinAs((await invite(chief)).token);
    const g = await connect(guest.token);
    const send = (body: unknown) => new Promise<ActionAck>((r) => g.socket.emit('location', body, r));
    expect((await send({ lat: 18.5, lng: 73.7, accuracy: 10, ageMs: 5000 })).ok).toBe(true);
    const me = () => seen.filter((p) => p.id === guest.participantId).at(-1)!;
    await until(() => me()?.location !== null && me()?.location !== undefined);
    expect(me()).toMatchObject({ locationStatus: 'sharing', location: { lat: 18.5, lng: 73.7, accuracy: 10 } });
    expect(Date.now() - me().location!.at).toBeGreaterThanOrEqual(5000);
    expect((await send({ lat: 100, lng: 0 })).ok).toBe(false);
    await new Promise((r) => g.socket.emit('location:status', 'denied', r));
    await until(() => me().locationStatus === 'denied');
    expect(me().location).toMatchObject({ lat: 18.5 });
    expect(await new Promise<ActionAck>((r) => g.socket.emit('location:status', 'bogus', r))).toMatchObject({ ok: false });
  });
});

describe('map content', () => {
  it('creates, shares, persists and clears hazards, notes, zones and staging points', async () => {
    const chief = await createIncident();
    const guest = await joinAs((await invite(chief)).token);
    const c = await connect(chief.token);
    const g = await connect(guest.token);
    const seen = collect<{ id: string; category: string; removedAt: number | null }>(c.socket, 'marker');
    const at = { lat: 18.5, lng: 73.7 };
    const tri = [at, { lat: 18.6, lng: 73.7 }, { lat: 18.6, lng: 73.8 }];
    const good = [
      { category: 'hazard', subtype: 'fire', severity: 'critical', location: at },
      { category: 'note', title: 'Hydrant', location: at },
      { category: 'zone', subtype: 'danger', radiusM: 100, location: at },
      { category: 'zone', subtype: 'search', points: tri, location: at },
      { category: 'staging', title: 'Car park', location: at },
    ] as const;
    for (const marker of good) expect((await act(g.socket, { kind: 'marker', marker: marker as never })).ok).toBe(true);
    const bad = [
      { category: 'hazard', subtype: 'dragon', location: at },
      { category: 'zone', subtype: 'danger', location: at },
      { category: 'zone', subtype: 'danger', points: [at], location: at },
      { category: 'note', location: at },
      { category: 'note', title: 'x' },
    ];
    for (const marker of bad) expect((await act(g.socket, { kind: 'marker', marker: marker as never })).ok).toBe(false);
    await until(() => seen.length === 5);

    const own = await act(c.socket, { kind: 'marker', marker: { category: 'note', title: 'mine', location: at } });
    expect(await act(g.socket, { kind: 'marker.remove', markerId: own.ok ? own.result.id : '' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect((await act(c.socket, { kind: 'marker.remove', markerId: seen[0].id })).ok).toBe(true);
    const snap = (await connect(guest.token)).snapshot;
    expect(snap.markers).toHaveLength(6);
    expect(snap.catchUp).toMatchObject({ openHazards: 0, zones: 2, stagingPoints: 1 });
    expect(snap.events.filter((e) => e.type === 'marker.created')).toHaveLength(6);
  });
});

describe('media', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);

  it('stores a photo, attaches it once and serves it only inside the incident', async () => {
    const chief = await createIncident();
    const other = await createIncident();
    const c = await connect(chief.token);
    const up = await http().post(`/api/incidents/${chief.incidentId}/media`).set(bearer(chief.token)).set('content-type', 'image/png').send(PNG);
    expect(up.status).toBe(201);
    expect((await act(c.socket, { kind: 'observation', text: 'roof', mediaId: up.body.media.id })).ok).toBe(true);
    const url = `/api/incidents/${chief.incidentId}/media/${up.body.media.id}`;
    const file = await http().get(url).set(bearer(chief.token));
    expect(file.headers['content-type']).toBe('image/png');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect((await http().get(url)).status).toBe(401);
    expect((await http().get(url).set(bearer(other.token))).status).toBe(403);
    expect((await http().get(`/api/incidents/${other.incidentId}/media/${up.body.media.id}`).set(bearer(other.token))).status).toBe(404);
    expect((await connect(chief.token)).snapshot.observations[0]).toMatchObject({ text: 'roof', media: { mime: 'image/png' } });
  });

  it('checks the real file type and the size', async () => {
    const chief = await createIncident();
    const post = (b: Buffer) => http().post(`/api/incidents/${chief.incidentId}/media`).set(bearer(chief.token)).set('content-type', 'image/png').send(b);
    expect((await post(Buffer.from('<html><script>alert(1)</script></html>'))).status).toBe(415);
    expect((await post(Buffer.alloc(0))).status).toBe(400);
    expect((await post(Buffer.concat([PNG, Buffer.alloc(26 * 1024 * 1024)]))).status).toBe(413);
  });
});

describe('drone video', () => {
  const offer = (s: SessionGrant, drone: string, token = s.token) =>
    http().post(`/api/incidents/${s.incidentId}/drones/${drone}/whep`).set(bearer(token)).set('content-type', 'application/sdp').send('v=0 offer');
  const deleted = (drone: string) => videoCalls.filter((c) => c.startsWith(`DELETE /${drone}/whep/`)).length;

  it('plays assigned drones only, and never reveals the stream address', async () => {
    app.publish({ topic: topic('flytbase', 'drone-1', 'video'), payload: { enabled: true, url: 'http://localhost:8889/drone-1/whep' } });
    const chief = await createIncident(['drone-1']);
    const guest = await joinAs((await invite(chief)).token);
    const ok = await offer(guest, 'drone-1');
    expect(ok.status).toBe(201);
    expect(ok.text).toBe('v=0 answer');
    expect(ok.headers.location).toBeUndefined();
    expect((await offer(guest, 'drone-2')).status).toBe(404);
    expect((await offer(guest, '..%2Fdrone-2')).status).toBe(404);
    expect((await offer(guest, 'drone-1', 'bad-token')).status).toBe(401);
    const other = await createIncident(['drone-1']);
    expect((await offer(other, 'drone-1', guest.token)).status).toBe(403);
    const g = await connect(guest.token);
    expect(g.snapshot.telemetry['drone-1'].video?.payload).toEqual({ enabled: true, url: null });
    const seen = collect<{ attribute: string; sample: { payload: { url: unknown } } }>(g.socket, 'telemetry');
    app.publish({ topic: topic('flytbase', 'drone-1', 'video'), payload: { enabled: true, url: 'http://localhost:8889/drone-1/whep' } });
    await until(() => seen.length > 0);
    expect(JSON.stringify(seen)).not.toContain('8889');
  });

  it('ends playback when access ends', async () => {
    const chief = await createIncident(['drone-1', 'drone-2']);
    const { token } = await invite(chief);
    const [a, b] = [await joinAs(token), await joinAs(token)];
    await offer(a, 'drone-1');
    await offer(b, 'drone-2');
    const [one, two] = [deleted('drone-1'), deleted('drone-2')];
    await http().delete(`/api/incidents/${chief.incidentId}/participants/${a.participantId}`).set(bearer(chief.token));
    await until(() => deleted('drone-1') === one + 1);
    expect(deleted('drone-2')).toBe(two);
    await http().put(`/api/incidents/${chief.incidentId}/drones`).set(bearer(chief.token)).send({ droneIds: ['drone-1'] });
    await until(() => deleted('drone-2') === two + 1);
    expect((await offer(b, 'drone-2')).status).toBe(404);
    await offer(b, 'drone-1');
    await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(chief.token));
    await until(() => deleted('drone-1') === one + 2);
    expect((await offer(chief, 'drone-1')).status).toBe(409);
  });

  it('refuses when access ends while the video server is answering', async () => {
    const chief = await createIncident(['drone-1']);
    const guest = await joinAs((await invite(chief)).token);
    let release: () => void = () => undefined;
    holdAnswer = new Promise((r) => (release = r));
    const before = videoCalls.length;
    const pending = offer(guest, 'drone-1').then((r) => r);
    await until(() => videoCalls.length > before);
    await http().delete(`/api/incidents/${chief.incidentId}/participants/${guest.participantId}`).set(bearer(chief.token));
    release();
    holdAnswer = null;
    expect((await pending).status).toBe(401);
  });
});

describe('drone assignment', () => {
  it('adds and removes drones for everyone while the incident runs', async () => {
    app.publish({ topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 64 } });
    const chief = await createIncident(['drone-1']);
    const guest = await joinAs((await invite(chief)).token);
    const g = await connect(guest.token);
    const devices = collect<Array<{ id: string }>>(g.socket, 'devices');
    const seen = collect<{ deviceId: string; attribute: string }>(g.socket, 'telemetry');
    const set = (droneIds: string[], t = chief.token) => http().put(`/api/incidents/${chief.incidentId}/drones`).set(bearer(t)).send({ droneIds });
    expect((await set(['drone-1'], guest.token)).status).toBe(403);
    expect((await set(['drone-9'])).status).toBe(400);
    expect((await set(['drone-2'])).status).toBe(200);
    await until(() => devices.length === 1 && seen.some((s) => s.deviceId === 'drone-2' && s.attribute === 'battery'));
    expect(devices[0].map((d) => d.id).sort()).toEqual(['dock-2', 'drone-2']);
    seen.length = 0;
    app.publish({ topic: topic('flytbase', 'drone-1', 'battery'), payload: { percent: 1 } });
    app.publish({ topic: topic('flytbase', 'drone-2', 'battery'), payload: { percent: 2 } });
    await until(() => seen.length > 0);
    await wait(40);
    expect(seen.map((s) => s.deviceId)).toEqual(['drone-2']);
  });
});

describe('guest gateway', () => {
  const gw = () => request(gatewayUrl);

  it('serves join, the incident API, the incident socket and the app', async () => {
    const chief = await createIncident();
    const inv = await http().post(`/api/incidents/${chief.incidentId}/invitations`).set(bearer(chief.token)).send({});
    expect(inv.body.guestUrl).toBe('https://guest.example');
    const joined = await gw().post('/api/join').send({ token: inv.body.token, displayName: 'Gate Guest' });
    expect(joined.status).toBe(201);
    expect((await gw().get(`/api/incidents/${chief.incidentId}/snapshot`).set(bearer(joined.body.token))).status).toBe(200);
    const s = ioc(`${gatewayUrl}/incident`, { path: INCIDENT_SOCKET_PATH, auth: { token: joined.body.token }, transports: ['websocket'], reconnection: false, forceNew: true });
    sockets.push(s);
    expect(await new Promise((r) => s.once('snapshot', (x: IncidentSnapshot) => r(x.me.name)))).toBe('Gate Guest');
    const page = await gw().get(`/join/${inv.body.token}`);
    expect(page.text).toBe('file /index.html');
    expect(page.headers['referrer-policy']).toBe('strict-origin');
    expect(videoCalls.join()).not.toContain(inv.body.token);
    expect((await gw().get('/assets/x.js')).text).toBe('file /assets/x.js');
    expect((await gw().get('/config.js')).text).toContain("apiUrl: '', whepUrl: ''");
  });

  it('has no flight control, operator API, device list or dashboard', async () => {
    for (const p of ['/api/control/state', '/api/control/fault', '/api/devices', '/api/health', '/api/operator/incidents', '/api/operator/verify']) {
      expect((await gw().get(p).set('x-operator-key', KEY)).status).toBe(404);
    }
    for (const p of ['/api/control/command', '/api/control/sim', '/api/control/drones', '/api/control/video', '/api/control/fault']) {
      expect((await gw().post(p).send({ deviceId: 'drone-1', type: 'takeoff', action: 'reset', kind: 'socket-kick' })).status).toBe(404);
    }
    expect((await gw().delete('/api/control/fault')).status).toBe(404);
    for (const p of ['/', '/incidents', '/dashboard', '/anything/else', '/incidents/x/y/z']) expect((await gw().get(p)).text).toContain('Open the invitation link');
    expect((await gw().post('/anything')).status).toBe(405);
  });

  it('has no cockpit, simulator or default namespace', async () => {
    const attempt = (url: string, path: string, auth: object) =>
      new Promise<string>((r) => {
        const s = ioc(url, { path, auth, transports: ['websocket'], reconnection: false, forceNew: true, timeout: 400 });
        sockets.push(s);
        s.on('connect', () => r('connected'));
        s.on('connect_error', () => r('refused'));
      });
    expect(await attempt(gatewayUrl, '/socket.io', {})).toBe('refused');
    expect(await attempt(`${gatewayUrl}/sim`, '/socket.io', { secret: 's' })).toBe('refused');
    expect(await attempt(gatewayUrl, INCIDENT_SOCKET_PATH, {})).toBe('refused');
    expect(await attempt(`${gatewayUrl}/sim`, INCIDENT_SOCKET_PATH, { secret: 's' })).toBe('refused');
  });
});

describe('other websites', () => {
  const from = (origin: string) => ({ origin });

  it('cannot use flight control, while the cockpit, dashboard and scripts can', async () => {
    const post = (h: object) => http().post('/api/control/command').set(h as Record<string, string>).send({ deviceId: 'drone-1', type: 'takeoff' });
    expect((await post(from('https://evil.example'))).status).toBe(403);
    expect((await post(from('null'))).status).toBe(403);
    expect((await http().post('/api/control/drones').set(from('https://evil.example')).set('content-type', 'text/plain').send('{}')).status).toBe(403);
    // 502: allowed through to a simulator that is not running in this test.
    expect((await post(from('http://cockpit.example'))).status).toBe(502);
    expect((await post({})).status).toBe(502);
    expect((await request(baseUrl).post('/api/control/command').set(from(baseUrl)).send({ deviceId: 'drone-1', type: 'takeoff' })).status).toBe(502);
  });

  it('cannot open the cockpit socket', async () => {
    const attempt = (origin: string) =>
      new Promise<string>((r) => {
        const s = ioc(baseUrl, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders: { origin } });
        sockets.push(s);
        s.on('connect', () => r('connected'));
        s.on('connect_error', () => r('refused'));
      });
    expect(await attempt('https://evil.example')).toBe('refused');
    expect(await attempt('http://cockpit.example')).toBe('connected');
  });
});

describe('sessions', () => {
  it('expire', async () => {
    const chief = await createIncident();
    const p = app.incidents.service.people.participant(chief.participantId)!;
    const old = app.incidents.service.people.createSession(p, null, Date.now() - 2000, 1000);
    expect((await http().get(`/api/incidents/${chief.incidentId}/snapshot`).set(bearer(old))).body.code).toBe('session_expired');
    await expect(connect(old)).rejects.toThrow('session_expired');
  });

  it('lose access mid-connection, on HTTP, socket actions and uploads alike', async () => {
    const chief = await createIncident();
    const guest = await joinAs((await invite(chief)).token);
    const g = await connect(guest.token);
    // Revoked in the database only, so the open socket is still there to try.
    app.incidents.service.people.revokeParticipantSessions(guest.participantId, Date.now());
    expect(await act(g.socket, say('still in?'))).toMatchObject({ ok: false, code: 'session_revoked' });
    expect(await new Promise<ActionAck>((r) => g.socket.emit('location', { lat: 1, lng: 1 }, r))).toMatchObject({ ok: false });
    expect((await http().post(`/api/incidents/${chief.incidentId}/media`).set(bearer(guest.token)).set('content-type', 'image/png').send(Buffer.alloc(50))).status).toBe(401);
  });

  it('of a reviewer cannot change anything', async () => {
    const chief = await createIncident();
    await http().post(`/api/incidents/${chief.incidentId}/close`).set(bearer(chief.token));
    const r = (await http().post(`/api/operator/incidents/${chief.incidentId}/session`).set('x-operator-key', KEY).send({ name: 'R' })).body as SessionGrant;
    const s = await connect(r.token);
    const at = { lat: 1, lng: 1 };
    const tries: IncidentAction[] = [say('x'), { kind: 'marker', marker: { category: 'note', title: 'x', location: at } }, { kind: 'observation', text: 'x' }, { kind: 'group', name: 'g', memberIds: [chief.participantId] }];
    for (const t of tries) expect(await act(s.socket, t)).toMatchObject({ ok: false, code: 'incident_closed' });
    expect(await new Promise<ActionAck>((res) => s.socket.emit('location', at, res))).toMatchObject({ ok: false, code: 'incident_closed' });
    for (const path of ['invitations', 'fleet']) expect((await http().get(`/api/incidents/${chief.incidentId}/${path}`).set(bearer(r.token))).status).toBe(403);
    expect((await http().delete(`/api/incidents/${chief.incidentId}/participants/${chief.participantId}`).set(bearer(r.token))).status).toBe(403);
  });
});
