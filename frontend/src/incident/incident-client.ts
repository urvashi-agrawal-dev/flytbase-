import { io, type Socket } from 'socket.io-client';
import { FATAL_AUTH_ERRORS, INCIDENT_CLIENT_EVENTS, INCIDENT_EVENTS, INCIDENT_NAMESPACE, INCIDENT_SOCKET_PATH } from '@cockpit/protocol';
import type {
  ActionAck,
  ActionRequest,
  ChatGroup,
  ChatMessage,
  DeviceInfo,
  DroneAlert,
  Incident,
  IncidentAction,
  IncidentSnapshot,
  LocationStatus,
  LocationUpdate,
  MapMarker,
  Observation,
  Participant,
  TelemetryUpdate,
  TimelineEvent,
} from '@cockpit/protocol';
import { keepConnected } from '../socket/reconnect';
import { serverClock } from './clock';
import { useIncidentStore } from './incident.store';
import { feedMap, feedMapDevices, feedMapSnapshot } from './map-feed';
import { Outbox } from './outbox';
import type { StoredSession } from './session';

const ACK_TIMEOUT_MS = 8000;

/** Live connection to one incident. Every (re)connect is answered with a full snapshot. */
export class IncidentClient {
  private socket: Socket | null = null;
  readonly outbox: Outbox;

  constructor(
    private url: string,
    private session: StoredSession,
  ) {
    this.outbox = new Outbox({
      send: (req) => this.emitAction(req),
      isConnected: () => this.socket?.connected ?? false,
      onChange: (outbox) => useIncidentStore.setState({ outbox }),
      storageKey: `incident-outbox:${session.participantId}`,
    });
  }

  connect(): void {
    const store = useIncidentStore;
    const socket = io(`${this.url}${INCIDENT_NAMESPACE}`, {
      path: INCIDENT_SOCKET_PATH,
      auth: { token: this.session.token },
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      forceNew: true,
    });
    this.socket = socket;
    store.setState({ socket: 'connecting', ended: null });

    keepConnected(socket, {
      setStatus: (s) => store.setState({ socket: s }),
      isCurrent: () => this.socket === socket,
      onRejected: (err) => {
        const fatal = (FATAL_AUTH_ERRORS as readonly string[]).includes(err.message);
        if (fatal) this.end(err.message);
        return fatal;
      },
    });

    // The browser knows at once; waiting for a missed ping would leave old data looking current.
    window.addEventListener('offline', this.onOffline);

    const on = <T>(event: string, fn: (data: T) => void) => socket.on(event, fn);

    on<IncidentSnapshot>(INCIDENT_EVENTS.SNAPSHOT, (s) => {
      serverClock.reset();
      serverClock.observe(s.serverNow);
      store.getState().applySnapshot(s);
      feedMapSnapshot(s);
      // "Connected" means synchronised, not merely that a socket opened.
      store.setState({ socket: 'connected' });
      void this.outbox.flush();
    });
    on<TelemetryUpdate>(INCIDENT_EVENTS.TELEMETRY, (u) => {
      serverClock.observe(u.serverNow);
      store.getState().applyTelemetry(u);
      feedMap(u.deviceId, u.attribute, u.sample.payload);
    });
    on<Incident>(INCIDENT_EVENTS.INCIDENT, (incident) => store.setState({ incident }));
    on<DeviceInfo[]>(INCIDENT_EVENTS.DEVICES, (devices) => {
      store.setState({ devices });
      feedMapDevices(devices);
    });
    on<{ connected: boolean; serverNow: number }>(INCIDENT_EVENTS.SIMULATOR, (s) => {
      serverClock.observe(s.serverNow);
      store.setState({ simulatorConnected: s.connected });
    });
    on<Participant>(INCIDENT_EVENTS.PARTICIPANT, (p) => store.getState().upsertParticipant(p));
    on<ChatMessage>(INCIDENT_EVENTS.MESSAGE, (m) => store.getState().addMessages([m]));
    on<ChatGroup>(INCIDENT_EVENTS.GROUP, (g) => store.getState().addGroup(g));
    on<MapMarker>(INCIDENT_EVENTS.MARKER, (m) => store.getState().upsertMarker(m));
    on<Observation>(INCIDENT_EVENTS.OBSERVATION, (o) => store.getState().addObservation(o));
    on<TimelineEvent>(INCIDENT_EVENTS.TIMELINE, (e) => store.getState().addEvents([e]));
    on<DroneAlert>(INCIDENT_EVENTS.DRONE_ALERT, (a) => store.getState().addDroneAlert(a));
    on<{ reason: string }>(INCIDENT_EVENTS.SESSION_ENDED, (e) => this.end(e.reason));
  }

  act(action: IncidentAction): string {
    return this.outbox.add(action);
  }

  sendLocation(u: LocationUpdate): void {
    // Not queued: an old position is worth nothing later, the next fix replaces it.
    if (this.socket?.connected) this.socket.emit(INCIDENT_CLIENT_EVENTS.LOCATION, u, () => undefined);
  }

  sendLocationStatus(status: LocationStatus): void {
    if (this.socket?.connected) this.socket.emit(INCIDENT_CLIENT_EVENTS.LOCATION_STATUS, status, () => undefined);
  }

  async leave(): Promise<void> {
    const socket = this.socket;
    if (!socket?.connected) throw new Error('You are offline. Reconnect before leaving so the team is told.');
    const ack = (await socket.timeout(ACK_TIMEOUT_MS).emitWithAck(INCIDENT_CLIENT_EVENTS.LEAVE)) as ActionAck;
    if (!ack.ok) throw new Error(ack.error);
    this.end('left');
  }

  private onOffline = (): void => {
    this.socket?.io.engine?.close();
  };

  close(): void {
    window.removeEventListener('offline', this.onOffline);
    this.outbox.stop();
    const socket = this.socket;
    this.socket = null;
    socket?.removeAllListeners();
    socket?.disconnect();
  }

  private end(reason: string): void {
    this.close();
    useIncidentStore.setState({ ended: reason, socket: 'disconnected' });
  }

  private async emitAction(req: ActionRequest): Promise<ActionAck> {
    if (!this.socket) throw new Error('not connected');
    return (await this.socket.timeout(ACK_TIMEOUT_MS).emitWithAck(INCIDENT_CLIENT_EVENTS.ACTION, req)) as ActionAck;
  }
}
