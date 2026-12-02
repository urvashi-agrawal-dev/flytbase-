import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FRESHNESS } from '@cockpit/protocol';
import type { ActionAck, ActionRequest, ChatMessage, IncidentSnapshot, Participant } from '@cockpit/protocol';
import { ServerClock } from './clock';
import { selectUnread, useIncidentStore } from './incident.store';
import { feedMap, isMappable } from './map-feed';
import { Outbox, type OutboxItem } from './outbox';
import { activeAlerts, droneLink, locationFreshness } from './status';
import { FrameCounter } from './use-video-freshness';
import type { SocketStatus } from '../socket/reconnect';
import { useTelemetryStore } from '../store/telemetry.store';

const NOW = 1_000_000;

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
}

function snapshot(over: Partial<IncidentSnapshot> = {}): IncidentSnapshot {
  return {
    serverNow: NOW,
    incident: { id: 'i1', title: 'T', type: 'fire', severity: 'high', description: '', location: { lat: 1, lng: 1 }, status: 'active', createdAt: NOW, createdBy: 'C', closedAt: null, closedBy: null, lastActivityAt: NOW, droneIds: ['drone-1'] },
    me: { id: 'me', name: 'Me', role: 'responder' },
    participants: [],
    devices: [{ id: 'drone-1', type: 'drone', name: 'Drone 1' }],
    telemetry: {},
    droneAlerts: [],
    simulatorConnected: true,
    messages: [],
    groups: [],
    markers: [],
    observations: [],
    events: [],
    catchUp: { startedAt: NOW, totalEvents: 0, messages: 0, observations: 0, openHazards: 0, zones: 0, stagingPoints: 0, participantsJoined: 0, recentImportant: [] },
    freshness: DEFAULT_FRESHNESS,
    ...over,
  };
}

const message = (seq: number, senderId = 'other'): ChatMessage => ({
  id: `m${seq}`,
  seq,
  incidentId: 'i1',
  clientId: `c${seq}`,
  senderId,
  senderName: 'x',
  channel: { kind: 'broadcast' },
  body: `b${seq}`,
  context: {},
  createdAt: NOW,
});

const person = (over: Partial<Participant> = {}): Participant => ({
  id: 'p',
  name: 'P',
  role: 'responder',
  joinedAt: 0,
  leftAt: null,
  connection: 'connected',
  lastSeenAt: NOW,
  locationStatus: 'sharing',
  location: { lat: 1, lng: 1, accuracy: 5, at: NOW },
  ...over,
});

describe('Outbox', () => {
  function setup(send: (r: ActionRequest) => Promise<ActionAck>, storage = memoryStorage()) {
    let items: OutboxItem[] = [];
    const state = { connected: true };
    const box = new Outbox({ send, isConnected: () => state.connected, onChange: (i) => (items = i), storageKey: 'k', storage, retryMs: 5 });
    return { box, state, items: () => items, storage };
  }
  const action = { kind: 'message', channel: { kind: 'broadcast' }, body: 'hi' } as const;
  const ok: ActionAck = { ok: true, result: { id: '1' } };

  it('keeps an action until the server confirms it', async () => {
    let confirm: (a: ActionAck) => void = () => undefined;
    const t = setup(() => new Promise((r) => (confirm = r)));
    t.box.add(action);
    expect(t.items()[0].status).toBe('sending');
    confirm(ok);
    await vi.waitFor(() => expect(t.items()).toEqual([]));
  });

  it('waits while offline and sends on flush', async () => {
    const send = vi.fn(async () => ok);
    const t = setup(send);
    t.state.connected = false;
    t.box.add(action);
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
    expect(t.items()[0].status).toBe('queued');
    t.state.connected = true;
    await t.box.flush();
    expect(t.items()).toEqual([]);
  });

  it('retries with the same id after a lost acknowledgement', async () => {
    const ids: string[] = [];
    const t = setup(async (r) => {
      ids.push(r.clientId);
      if (ids.length === 1) throw new Error('timeout');
      return ok;
    });
    t.box.add(action);
    await vi.waitFor(() => expect(t.items()).toEqual([]));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('shows a rejection as failed and lets the user retry or discard', async () => {
    let reject = true;
    const t = setup(async () => (reject ? { ok: false, code: 'incident_closed', error: 'closed' } : ok));
    const id = t.box.add(action);
    await vi.waitFor(() => expect(t.items()[0]).toMatchObject({ status: 'failed', error: 'closed' }));
    reject = false;
    t.box.retry(id);
    await vi.waitFor(() => expect(t.items()).toEqual([]));
  });

  it('survives a page refresh', async () => {
    const first = setup(() => new Promise(() => undefined));
    const id = first.box.add(action);
    const sent: string[] = [];
    const second = setup(async (r) => (sent.push(r.clientId), ok), first.storage);
    expect(second.items()[0].status).toBe('queued');
    await second.box.flush();
    expect(sent).toEqual([id]);
  });
});

describe('ServerClock', () => {
  it('follows the server even when the local clock is wrong, using the least delayed sample', () => {
    let local = 5000;
    const c = new ServerClock(() => local);
    c.observe(1_000_000);
    local += 1000;
    c.observe(1_000_700);
    expect(c.now()).toBe(1_001_000);
    c.reset();
    c.observe(2_000_000);
    expect(c.now()).toBe(2_000_000);
  });
});

describe('incident store', () => {
  beforeEach(() => useIncidentStore.getState().reset());

  it('ignores duplicates and older telemetry', () => {
    const s = () => useIncidentStore.getState();
    s().applySnapshot(snapshot({ messages: [message(1)] }));
    s().addMessages([message(1), message(2)]);
    s().addMessages([message(2)]);
    expect(s().messages.map((m) => m.seq)).toEqual([1, 2]);
    s().applyTelemetry({ deviceId: 'd', attribute: 'battery', sample: { payload: 2, receivedAt: NOW, seq: 9 }, serverNow: NOW });
    s().applyTelemetry({ deviceId: 'd', attribute: 'battery', sample: { payload: 1, receivedAt: NOW, seq: 8 }, serverNow: NOW });
    expect(s().telemetry.d.battery?.payload).toBe(2);
  });

  it('counts messages missed during a disconnect as unread, but not history or own messages', () => {
    const s = () => useIncidentStore.getState();
    s().applySnapshot(snapshot({ messages: [message(1)] }));
    expect(selectUnread(s())).toBe(0);
    s().applySnapshot(snapshot({ messages: [message(1), message(2), message(3, 'me')] }));
    expect(selectUnread(s())).toBe(1);
    s().markRead();
    expect(selectUnread(s())).toBe(0);
  });

  it('does not carry anything over to another incident', () => {
    const s = () => useIncidentStore.getState();
    s().applySnapshot(snapshot({ messages: [message(1)] }));
    const other = snapshot();
    s().applySnapshot({ ...other, incident: { ...other.incident, id: 'i2' } });
    expect(s().messages).toEqual([]);
  });
});

describe('freshness in the UI', () => {
  const sample = (at: number) => ({ payload: { connected: true }, receivedAt: at, seq: 1 });
  const state = (at: number, simulatorConnected = true) => ({
    telemetry: { 'drone-1': { heartbeat: sample(at), global_position: sample(at) } },
    devices: [{ id: 'drone-1', type: 'drone' as const, name: 'D' }],
    simulatorConnected,
    socket: 'connected' as SocketStatus,
    freshness: DEFAULT_FRESHNESS,
  });

  it('ages a drone with no new data', () => {
    expect(droneLink(state(NOW), 'drone-1', NOW + 1000)).toBe('live');
    expect(droneLink(state(NOW), 'drone-1', NOW + 3000)).toBe('delayed');
    expect(droneLink(state(NOW), 'drone-1', NOW + 9000)).toBe('stale');
    expect(droneLink(state(NOW, false), 'drone-1', NOW)).toBe('disconnected');
    expect(droneLink(state(NOW), 'drone-9', NOW)).toBe('unavailable');
    expect(droneLink({ ...state(NOW), socket: 'reconnecting' }, 'drone-1', NOW)).toBe('disconnected');
  });

  it('never calls an old or orphaned position live', () => {
    const f = { freshness: DEFAULT_FRESHNESS, socket: 'connected' as SocketStatus };
    expect(locationFreshness(person(), NOW, { ...f, socket: 'reconnecting' })).toBe('disconnected');
    expect(locationFreshness(person(), NOW, f)).toBe('live');
    expect(locationFreshness(person(), NOW + 30_000, f)).toBe('delayed');
    expect(locationFreshness(person(), NOW + 90_000, f)).toBe('stale');
    expect(locationFreshness(person({ connection: 'disconnected' }), NOW, f)).toBe('disconnected');
    expect(locationFreshness(person({ connection: 'reconnecting' }), NOW, f)).toBe('delayed');
    expect(locationFreshness(person({ locationStatus: 'denied' }), NOW, f)).toBe('stale');
    expect(locationFreshness(person({ location: null }), NOW, f)).toBe('unavailable');
  });

  it('raises an alert for a lost drone', () => {
    useIncidentStore.getState().applySnapshot(snapshot({ simulatorConnected: false }));
    expect(activeAlerts(useIncidentStore.getState(), NOW)).toEqual([expect.objectContaining({ level: 'error', text: 'Drone 1 telemetry disconnected' })]);
  });
});

describe('map feed', () => {
  it('keeps incomplete payloads away from the map', () => {
    useTelemetryStore.getState().reset();
    for (const bad of [null, undefined, 3, {}, { position: null }, { position: { latitude: 1 } }, { position: { latitude: NaN, longitude: 1, height: 1, elevation: 1 } }]) {
      expect(isMappable('global_position', bad)).toBe(false);
      expect(() => feedMap('d', 'global_position', bad)).not.toThrow();
    }
    expect(useTelemetryStore.getState().data).toEqual({});
    feedMap('d', 'global_position', { position: { latitude: 1, longitude: 1, height: 1, elevation: 1 } });
    expect(useTelemetryStore.getState().data.d.global_position).toBeDefined();
  });
});

describe('FrameCounter', () => {
  it('counts only new frames on a connected stream', () => {
    const c = new FrameCounter();
    c.observe(0, true, 1);
    expect(c.lastFrameAt).toBeNull();
    c.observe(5, true, 2);
    expect(c.lastFrameAt).toBe(2);
    c.observe(5, true, 3);
    c.observe(7, false, 4); // late change while the player is reconnecting
    c.observe(0, false, 5); // counter reset by a new stream
    c.observe(0, true, 6);
    expect(c.lastFrameAt).toBe(2);
    c.observe(1, true, 7);
    expect(c.lastFrameAt).toBe(7);
  });
});
