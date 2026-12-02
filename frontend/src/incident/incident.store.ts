import { create } from 'zustand';
import { DEFAULT_FRESHNESS } from '@cockpit/protocol';
import type {
  CatchUp,
  ChatGroup,
  ChatMessage,
  DeviceInfo,
  DeviceSamples,
  DroneAlert,
  FreshnessConfig,
  Incident,
  IncidentSnapshot,
  LatLng,
  MapMarker,
  Observation,
  Participant,
  TelemetryUpdate,
  TimelineEvent,
} from '@cockpit/protocol';
import type { SocketStatus } from '../socket/reconnect';
import type { OutboxItem } from './outbox';

export type MapTool = 'hazard' | 'note' | 'zone' | 'staging' | 'observation' | 'message';

export type Selection =
  | { kind: 'incident' }
  | { kind: 'participant'; id: string }
  | { kind: 'drone'; id: string }
  | { kind: 'marker'; id: string }
  | { kind: 'observation'; id: string };

export interface IncidentState {
  incident: Incident | null;
  me: IncidentSnapshot['me'] | null;
  participants: Record<string, Participant>;
  devices: DeviceInfo[];
  telemetry: Record<string, DeviceSamples>;
  droneAlerts: DroneAlert[];
  simulatorConnected: boolean;
  messages: ChatMessage[];
  groups: ChatGroup[];
  markers: Record<string, MapMarker>;
  observations: Observation[];
  /** Newest first. */
  events: TimelineEvent[];
  catchUp: CatchUp | null;
  freshness: FreshnessConfig;

  socket: SocketStatus;
  /** Why access ended; null while it has not. */
  ended: string | null;
  outbox: OutboxItem[];
  /** Highest message seq the user has looked at. */
  readSeq: number;

  tool: MapTool | null;
  /** Points picked on the map for the current tool. */
  points: LatLng[];
  selection: Selection | null;
  focus: { at: LatLng; seq: number } | null;

  applySnapshot: (s: IncidentSnapshot) => void;
  applyTelemetry: (u: TelemetryUpdate) => void;
  upsertParticipant: (p: Participant) => void;
  upsertMarker: (m: MapMarker) => void;
  addMessages: (m: ChatMessage[]) => void;
  addGroup: (g: ChatGroup) => void;
  addObservation: (o: Observation) => void;
  addEvents: (e: TimelineEvent[]) => void;
  addDroneAlert: (a: DroneAlert) => void;
  markRead: () => void;
  setTool: (t: MapTool | null) => void;
  addPoint: (p: LatLng) => void;
  setPoints: (p: LatLng[]) => void;
  select: (s: Selection | null) => void;
  focusOn: (at: LatLng) => void;
  reset: () => void;
}

const MAX_EVENTS = 1000;
const MAX_DRONE_ALERTS = 50;

const initial = {
  incident: null,
  me: null,
  participants: {},
  devices: [],
  telemetry: {},
  droneAlerts: [],
  simulatorConnected: false,
  messages: [],
  groups: [],
  markers: {},
  observations: [],
  events: [],
  catchUp: null,
  freshness: DEFAULT_FRESHNESS,
  socket: 'disconnected' as SocketStatus,
  ended: null,
  outbox: [],
  readSeq: 0,
  tool: null,
  points: [],
  selection: null,
  focus: null,
};

const byId = <T extends { id: string }>(list: T[]): Record<string, T> => Object.fromEntries(list.map((x) => [x.id, x]));

/** Adds items not already present, so a repeated event or a resync changes nothing. */
function mergeBy<T, K>(current: T[], incoming: T[], key: (x: T) => K, order: (a: T, b: T) => number): T[] {
  const seen = new Set(current.map(key));
  const fresh = incoming.filter((x) => !seen.has(key(x)));
  return fresh.length ? [...current, ...fresh].sort(order) : current;
}

export const useIncidentStore = create<IncidentState>((set) => ({
  ...initial,

  applySnapshot: (s) =>
    set((state) => {
      const same = state.incident?.id === s.incident.id;
      const base = same ? state : initial;
      const messages = mergeBy<ChatMessage, string>(base.messages, s.messages, (m) => m.id, (a, b) => a.seq - b.seq);
      return {
        incident: s.incident,
        me: s.me,
        participants: byId(s.participants),
        devices: s.devices,
        telemetry: s.telemetry,
        droneAlerts: s.droneAlerts,
        simulatorConnected: s.simulatorConnected,
        messages,
        groups: s.groups,
        markers: byId(s.markers),
        observations: s.observations,
        events: mergeBy<TimelineEvent, number>(base.events, s.events, (e) => e.seq, (a, b) => b.seq - a.seq).slice(0, MAX_EVENTS),
        catchUp: s.catchUp,
        freshness: s.freshness,
        // What was said before joining is history, not unread. After a reconnect the read mark stays.
        readSeq: same ? state.readSeq : (messages.at(-1)?.seq ?? 0),
      };
    }),

  applyTelemetry: (u) =>
    set((s) => {
      const device = s.telemetry[u.deviceId] ?? {};
      const prev = device[u.attribute];
      if (prev && prev.seq > u.sample.seq) return s;
      return { telemetry: { ...s.telemetry, [u.deviceId]: { ...device, [u.attribute]: u.sample } } };
    }),

  upsertParticipant: (p) => set((s) => ({ participants: { ...s.participants, [p.id]: p } })),
  upsertMarker: (m) => set((s) => ({ markers: { ...s.markers, [m.id]: m } })),
  addMessages: (m) => set((s) => ({ messages: mergeBy(s.messages, m, (x) => x.id, (a, b) => a.seq - b.seq) })),
  addGroup: (g) => set((s) => ({ groups: mergeBy(s.groups, [g], (x) => x.id, () => 0) })),
  addObservation: (o) => set((s) => ({ observations: mergeBy(s.observations, [o], (x) => x.id, (a, b) => b.createdAt - a.createdAt) })),
  addEvents: (e) => set((s) => ({ events: mergeBy(s.events, e, (x) => x.seq, (a, b) => b.seq - a.seq).slice(0, MAX_EVENTS) })),
  addDroneAlert: (a) => set((s) => ({ droneAlerts: [...s.droneAlerts, a].slice(-MAX_DRONE_ALERTS) })),
  markRead: () =>
    set((s) => {
      const last = s.messages.at(-1)?.seq ?? 0;
      return last > s.readSeq ? { readSeq: last } : s;
    }),

  // Starting to add something closes the details card, which would cover the map on a phone.
  setTool: (tool) => set((s) => ({ tool, points: [], selection: tool ? null : s.selection })),
  addPoint: (p) => set((s) => ({ points: s.tool === 'zone' ? [...s.points, p] : [p] })),
  setPoints: (points) => set({ points }),
  select: (selection) => set({ selection }),
  focusOn: (at) => set((s) => ({ focus: { at, seq: (s.focus?.seq ?? 0) + 1 } })),
  reset: () => set(initial),
}));

export const selectReadOnly = (s: IncidentState): boolean => s.incident?.status !== 'active' || s.me?.role === 'reviewer';
export const selectUnread = (s: IncidentState): number => s.messages.filter((m) => m.seq > s.readSeq && m.senderId !== s.me?.id).length;
