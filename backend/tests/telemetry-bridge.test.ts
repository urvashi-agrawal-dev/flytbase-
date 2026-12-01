import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_FRESHNESS, DEVICES_TOPIC, topic } from '@cockpit/protocol';
import { TelemetryBridge, type BridgeListener } from '../src/incidents/telemetry-bridge';

const t = (attr: 'heartbeat' | 'global_position' | 'battery' | 'flight_status' | 'alerts') => topic('flytbase', 'drone-1', attr);

function setup() {
  let now = 1_000_000;
  let seq = 0;
  const bridge = new TelemetryBridge({ freshness: DEFAULT_FRESHNESS, now: () => now });
  const l: BridgeListener = {
    onTelemetry: vi.fn(),
    onAlert: vi.fn(),
    onDevices: vi.fn(),
    onSimulator: vi.fn(),
    onFlightStatus: vi.fn(),
    onLink: vi.fn(),
    onVideo: vi.fn(),
  };
  bridge.listen(l);
  bridge.ingest(DEVICES_TOPIC, [{ id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' }], now, ++seq);
  bridge.setSimulator(true);
  const beat = () => {
    bridge.ingest(t('heartbeat'), { connected: true }, now, ++seq);
    bridge.ingest(t('global_position'), {}, now, ++seq);
    bridge.checkLinks();
  };
  const pass = (ms: number) => {
    now += ms;
    bridge.checkLinks();
  };
  return { bridge, l, beat, pass, next: () => ++seq, now: () => now };
}

describe('TelemetryBridge', () => {
  it('moves live → delayed → stale as time passes with no new data, and recovers', () => {
    const { bridge, l, beat, pass } = setup();
    expect(bridge.freshness('drone-1')).toBe('unavailable');
    beat();
    expect(bridge.freshness('drone-1')).toBe('live');
    pass(2000);
    expect(bridge.freshness('drone-1')).toBe('delayed');
    expect(l.onLink).not.toHaveBeenCalled();
    pass(5000);
    expect(bridge.freshness('drone-1')).toBe('stale');
    expect(l.onLink).toHaveBeenLastCalledWith('drone-1', expect.any(String), 'stale');
    beat();
    expect(l.onLink).toHaveBeenLastCalledWith('drone-1', 'stale', 'live');
    expect(l.onLink).toHaveBeenCalledTimes(2);
  });

  it('does not call a drone live on a heartbeat alone', () => {
    const { bridge, beat, pass, next, now } = setup();
    beat();
    pass(6000);
    bridge.ingest(t('heartbeat'), { connected: true }, now(), next());
    expect(bridge.freshness('drone-1')).toBe('stale');
  });

  it('reports disconnected when the simulator link drops, even though the last heartbeat said connected', () => {
    const { bridge, l, beat } = setup();
    beat();
    bridge.setSimulator(false);
    expect(bridge.freshness('drone-1')).toBe('disconnected');
    expect(l.onLink).toHaveBeenLastCalledWith('drone-1', 'live', 'disconnected');
    bridge.setSimulator(true);
    beat();
    expect(l.onLink).toHaveBeenLastCalledWith('drone-1', 'disconnected', 'live');
  });

  it('drops messages that arrive out of order', () => {
    const { bridge, next, now } = setup();
    const first = next();
    const second = next();
    bridge.ingest(t('battery'), { percent: 70 }, now(), second);
    bridge.ingest(t('battery'), { percent: 71 }, now(), first);
    expect(bridge.samples('drone-1').battery?.payload).toEqual({ percent: 70 });
  });

  it('forgets removed drones', () => {
    const { bridge, beat, next, now } = setup();
    beat();
    bridge.ingest(DEVICES_TOPIC, [], now(), next());
    expect(bridge.samples('drone-1')).toEqual({});
    expect(bridge.freshness('drone-1')).toBe('unavailable');
  });

  it('survives missing and malformed payloads', () => {
    const { bridge, l, next, now } = setup();
    for (const payload of [null, undefined, 5, 'x', {}, []]) {
      for (const attr of ['heartbeat', 'global_position', 'battery', 'flight_status', 'alerts'] as const) bridge.ingest(t(attr), payload, now(), next());
    }
    bridge.ingest('garbage', {}, now(), next());
    bridge.ingest(DEVICES_TOPIC, 'nope', now(), next());
    expect(bridge.freshness('drone-1')).toBe('live');
    expect(l.onAlert).not.toHaveBeenCalled();
  });

  it('reports flight status changes once', () => {
    const { bridge, l, next, now } = setup();
    for (const s of ['standby', 'standby', 'taking_off', 'taking_off']) bridge.ingest(t('flight_status'), { flight_status: s }, now(), next());
    expect(l.onFlightStatus).toHaveBeenCalledTimes(1);
    expect(l.onFlightStatus).toHaveBeenCalledWith('drone-1', 'standby', 'taking_off');
  });
});
