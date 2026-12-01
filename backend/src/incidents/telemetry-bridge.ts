import { DEVICES_TOPIC, droneFreshness, parseTopic } from '@cockpit/protocol';
import type {
  AlertPayload,
  DeviceInfo,
  DeviceSamples,
  DroneAlert,
  FlightStatusPayload,
  Freshness,
  FreshnessConfig,
  TelemetryAttribute,
  TelemetrySample,
  VideoPayload,
} from '@cockpit/protocol';

export interface BridgeListener {
  onTelemetry(deviceId: string, attribute: TelemetryAttribute, sample: TelemetrySample): void;
  onAlert(alert: DroneAlert): void;
  onDevices(): void;
  onSimulator(connected: boolean): void;
  onFlightStatus(droneId: string, from: string, to: string): void;
  onLink(droneId: string, from: Freshness, to: Freshness): void;
  onVideo(droneId: string, available: boolean): void;
}

export interface BridgeOptions {
  freshness: FreshnessConfig;
  /** Paths MediaMTX is currently serving, or null when it cannot be reached. */
  videoReady?: () => Promise<Set<string> | null>;
  now?: () => number;
}

const MAX_ALERTS = 50;
const VIDEO_POLL_EVERY = 3;
/** Flickering streams must hold a state for this many polls before it is recorded. */
const VIDEO_STABLE_POLLS = 2;

const isUsable = (f: Freshness) => f === 'live' || f === 'delayed';

/**
 * Keeps the last value of every attribute together with the time the backend
 * received it. The starter's RetainedStore replays values without a time, which
 * would make a dead drone look current to anyone joining later.
 */
export class TelemetryBridge {
  private devicesList: DeviceInfo[] = [];
  private samplesById = new Map<string, DeviceSamples>();
  private alerts: DroneAlert[] = [];
  private links = new Map<string, Freshness>();
  private videoState = new Map<string, boolean>();
  private videoStreak = new Map<string, { value: boolean; count: number }>();
  private listeners: BridgeListener[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticks = 0;
  private readonly now: () => number;
  simulatorConnected = false;

  constructor(private opts: BridgeOptions) {
    this.now = opts.now ?? (() => Date.now());
  }

  listen(l: BridgeListener): void {
    this.listeners.push(l);
  }

  start(): void {
    this.timer ??= setInterval(() => {
      this.checkLinks();
      if (this.ticks++ % VIDEO_POLL_EVERY === 0) void this.checkVideo();
    }, 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  devices(): DeviceInfo[] {
    return this.devicesList;
  }

  drones(): DeviceInfo[] {
    return this.devicesList.filter((d) => d.type === 'drone');
  }

  droneName(id: string): string {
    return this.devicesList.find((d) => d.id === id)?.name ?? id;
  }

  samples(deviceId: string): DeviceSamples {
    return this.samplesById.get(deviceId) ?? {};
  }

  recentAlerts(droneIds: ReadonlySet<string>): DroneAlert[] {
    return this.alerts.filter((a) => droneIds.has(a.deviceId));
  }

  /** Drones plus the docks they belong to: everything an incident with these drones may see. */
  deviceScope(droneIds: string[]): Set<string> {
    const scope = new Set(droneIds);
    for (const d of this.devicesList) if (d.type === 'drone' && d.dockId && scope.has(d.id)) scope.add(d.dockId);
    return scope;
  }

  freshness(droneId: string): Freshness {
    return droneFreshness(this.samplesById.get(droneId), {
      now: this.now(),
      simulatorConnected: this.simulatorConnected,
      known: this.devicesList.some((d) => d.id === droneId),
      config: this.opts.freshness,
    });
  }

  setSimulator(connected: boolean): void {
    if (this.simulatorConnected === connected) return;
    this.simulatorConnected = connected;
    for (const l of this.listeners) l.onSimulator(connected);
    this.checkLinks();
  }

  /** Called for every message that reached the cockpit fan-out, after any injected drop or delay. */
  ingest(topic: string, payload: unknown, receivedAt: number, seq: number): void {
    if (topic === DEVICES_TOPIC) {
      if (Array.isArray(payload)) this.setDevices(payload as DeviceInfo[]);
      return;
    }
    const t = parseTopic(topic);
    if (!t) return;

    if (t.attribute === 'alerts') {
      const raw = payload as Partial<AlertPayload> | null | undefined;
      if (typeof raw?.message !== 'string' || typeof raw.timestamp !== 'number') return;
      const alert: DroneAlert = { ...(payload as AlertPayload), deviceId: t.deviceId };
      this.alerts = [...this.alerts, alert].slice(-MAX_ALERTS);
      for (const l of this.listeners) l.onAlert(alert);
      return;
    }

    const samples = this.samplesById.get(t.deviceId) ?? {};
    const previous = samples[t.attribute];
    // Jittered delays can reorder messages; an older one must not overwrite a newer one.
    if (previous && previous.seq > seq) return;
    const sample: TelemetrySample = { payload, receivedAt, seq };
    this.samplesById.set(t.deviceId, { ...samples, [t.attribute]: sample });
    for (const l of this.listeners) l.onTelemetry(t.deviceId, t.attribute, sample);

    if (t.attribute === 'flight_status' && previous) {
      const from = (previous.payload as FlightStatusPayload | null)?.flight_status;
      const to = (payload as FlightStatusPayload | null)?.flight_status;
      if (from && to && from !== to) for (const l of this.listeners) l.onFlightStatus(t.deviceId, from, to);
    }
    if (t.attribute === 'video' && (payload as VideoPayload | null)?.enabled === false) this.setVideo(t.deviceId, false);
  }

  private setDevices(devices: DeviceInfo[]): void {
    this.devicesList = devices;
    const ids = new Set(devices.map((d) => d.id));
    for (const id of [...this.samplesById.keys()]) if (!ids.has(id)) this.samplesById.delete(id);
    for (const l of this.listeners) l.onDevices();
  }

  /** Records usable/unusable transitions of each drone's link. */
  checkLinks(): void {
    const ids = new Set([...this.links.keys(), ...this.drones().map((d) => d.id)]);
    for (const id of ids) {
      const to = this.freshness(id);
      const from = this.links.get(id);
      if (from === undefined) {
        // Wait for the first real data before tracking, so a cold start is not logged as a loss.
        if (isUsable(to)) this.links.set(id, to);
        continue;
      }
      if (from === to) continue;
      if (isUsable(from) === isUsable(to) && !(from === 'stale' && to === 'disconnected')) {
        if (isUsable(to)) this.links.set(id, to);
        continue;
      }
      this.links.set(id, to);
      for (const l of this.listeners) l.onLink(id, from, to);
    }
  }

  private async checkVideo(): Promise<void> {
    const ready = await this.opts.videoReady?.();
    if (!ready) return;
    for (const d of this.drones()) {
      const value = ready.has(d.id);
      const s = this.videoStreak.get(d.id);
      const count = s?.value === value ? s.count + 1 : 1;
      this.videoStreak.set(d.id, { value, count });
      if (count >= VIDEO_STABLE_POLLS) this.setVideo(d.id, value);
    }
  }

  private setVideo(droneId: string, available: boolean): void {
    const was = this.videoState.get(droneId);
    if (was === available) return;
    this.videoState.set(droneId, available);
    if (was === undefined) return;
    for (const l of this.listeners) l.onVideo(droneId, available);
  }
}
