import type { AlertPayload, DeviceInfo, TelemetryAttribute } from './index.js';

/** Incident domain types shared by the backend and the frontend. */

export const INCIDENT_TYPES = [
  'fire',
  'medical',
  'search_rescue',
  'security',
  'natural_disaster',
  'industrial',
  'other',
] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Severity = (typeof SEVERITIES)[number];

export type IncidentStatus = 'active' | 'closed';

/** commander: runs the incident. responder: joined by invitation. reviewer: read-only look at a closed incident. */
export type ParticipantRole = 'commander' | 'responder' | 'reviewer';

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';

/** What the participant's browser last told us about location sharing. */
export const LOCATION_STATUSES = ['off', 'sharing', 'denied', 'unavailable'] as const;
export type LocationStatus = (typeof LOCATION_STATUSES)[number];

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Incident {
  id: string;
  title: string;
  type: IncidentType;
  severity: Severity;
  description: string;
  location: LatLng;
  status: IncidentStatus;
  createdAt: number;
  createdBy: string;
  closedAt: number | null;
  closedBy: string | null;
  lastActivityAt: number;
  droneIds: string[];
}

export interface IncidentListItem extends Incident {
  participantCount: number;
  connectedCount: number;
}

export interface Participant {
  id: string;
  name: string;
  role: ParticipantRole;
  joinedAt: number;
  leftAt: number | null;
  connection: ConnectionState;
  lastSeenAt: number | null;
  locationStatus: LocationStatus;
  /** Last known position. Always read together with `at`: it may be old. */
  location: (LatLng & { accuracy: number | null; at: number }) | null;
}

export interface Invitation {
  id: string;
  label: string;
  createdAt: number;
  createdBy: string;
  expiresAt: number;
  revokedAt: number | null;
  uses: number;
}

export type MessageChannel =
  | { kind: 'broadcast' }
  | { kind: 'direct'; participantId: string }
  | { kind: 'group'; groupId: string };

export interface MessageContext {
  location?: LatLng;
  droneId?: string;
  markerId?: string;
}

export interface ChatMessage {
  id: string;
  seq: number;
  incidentId: string;
  clientId: string;
  senderId: string;
  senderName: string;
  channel: MessageChannel;
  body: string;
  context: MessageContext;
  createdAt: number;
}

export interface ChatGroup {
  id: string;
  name: string;
  memberIds: string[];
  createdBy: string;
}

export const MARKER_CATEGORIES = ['hazard', 'note', 'zone', 'staging'] as const;
export type MarkerCategory = (typeof MARKER_CATEGORIES)[number];

export const HAZARD_TYPES = ['fire', 'smoke', 'obstruction', 'injured_person', 'unsafe_structure', 'restricted_area', 'other'] as const;
export const ZONE_TYPES = ['restricted', 'danger', 'search', 'safe'] as const;

export interface MapMarker {
  id: string;
  category: MarkerCategory;
  /** Hazard or zone type; empty for notes and staging points. */
  subtype: string;
  title: string;
  description: string;
  severity: Severity | null;
  location: LatLng;
  /** Circular zones. */
  radiusM: number | null;
  /** Polygon zones, three or more points. */
  points: LatLng[] | null;
  createdBy: string;
  createdByName: string;
  createdAt: number;
  removedAt: number | null;
}

export interface MediaRef {
  id: string;
  mime: string;
  size: number;
}

export interface Observation {
  id: string;
  text: string;
  media: MediaRef | null;
  location: LatLng | null;
  droneId: string | null;
  createdBy: string;
  createdByName: string;
  createdAt: number;
}

export type TimelineEventType =
  | 'incident.created'
  | 'incident.closed'
  | 'incident.drones'
  | 'invitation.created'
  | 'invitation.revoked'
  | 'participant.joined'
  | 'participant.left'
  | 'participant.removed'
  | 'participant.disconnected'
  | 'participant.reconnected'
  | 'participant.location'
  | 'drone.link'
  | 'drone.status'
  | 'drone.alert'
  | 'drone.video'
  | 'message'
  | 'observation'
  | 'marker.created'
  | 'marker.removed'
  | 'group.created';

export interface TimelineEvent {
  seq: number;
  at: number;
  type: TimelineEventType;
  actorId: string | null;
  actorName: string | null;
  summary: string;
  important: boolean;
  data: Record<string, unknown>;
}

export interface CatchUp {
  startedAt: number;
  totalEvents: number;
  messages: number;
  observations: number;
  openHazards: number;
  zones: number;
  stagingPoints: number;
  participantsJoined: number;
  recentImportant: TimelineEvent[];
}

/* ---------- Freshness ---------- */

export type Freshness = 'live' | 'delayed' | 'stale' | 'disconnected' | 'unavailable';

export interface FreshnessThreshold {
  /** Age up to which data counts as live. */
  liveMs: number;
  /** Age up to which data counts as delayed; anything older is stale. */
  delayedMs: number;
}

export type FreshnessSource = 'fast' | 'slow' | 'location' | 'video';
export type FreshnessConfig = Record<FreshnessSource, FreshnessThreshold>;

/**
 * Derived from the simulator's 500 ms tick: position and attitude arrive every
 * 500 ms ("fast"), heartbeat, battery, flight status and dock every 1000 ms ("slow").
 */
export const DEFAULT_FRESHNESS: FreshnessConfig = {
  fast: { liveMs: 1500, delayedMs: 5000 },
  slow: { liveMs: 2500, delayedMs: 6000 },
  location: { liveMs: 20_000, delayedMs: 60_000 },
  video: { liveMs: 1500, delayedMs: 4000 },
};

/** Attributes sent only when they change; their age says nothing about freshness. */
export const ON_CHANGE_ATTRIBUTES: ReadonlySet<string> = new Set(['video', 'alerts']);

export function freshnessSource(attribute: string): FreshnessSource {
  return attribute === 'global_position' || attribute === 'attitude' ? 'fast' : 'slow';
}

export function classifyAge(ageMs: number | null | undefined, t: FreshnessThreshold): Freshness {
  if (ageMs === null || ageMs === undefined || Number.isNaN(ageMs)) return 'unavailable';
  if (ageMs <= t.liveMs) return 'live';
  return ageMs <= t.delayedMs ? 'delayed' : 'stale';
}

const RANK: Record<Freshness, number> = { live: 0, delayed: 1, stale: 2, unavailable: 3, disconnected: 4 };

export function worstFreshness(...states: Freshness[]): Freshness {
  return states.reduce<Freshness>((a, b) => (RANK[b] > RANK[a] ? b : a), 'live');
}

/** One telemetry attribute with the time the backend received it. */
export interface TelemetrySample {
  payload: unknown;
  receivedAt: number;
  seq: number;
}

export type DeviceSamples = Record<string, TelemetrySample | undefined>;

/**
 * Overall state of a drone's data link. A heartbeat alone is not enough to call
 * a drone live: its position must be current too.
 */
export function droneFreshness(
  samples: DeviceSamples | undefined,
  opts: { now: number; simulatorConnected: boolean; known: boolean; config?: FreshnessConfig },
): Freshness {
  const cfg = opts.config ?? DEFAULT_FRESHNESS;
  if (!opts.known) return 'unavailable';
  if (!opts.simulatorConnected) return 'disconnected';
  const heartbeat = samples?.heartbeat;
  const position = samples?.global_position;
  if ((heartbeat?.payload as { connected?: boolean } | null | undefined)?.connected === false) return 'disconnected';
  const age = (s: TelemetrySample | undefined) => (s ? opts.now - s.receivedAt : null);
  return worstFreshness(classifyAge(age(heartbeat), cfg.slow), classifyAge(age(position), cfg.fast));
}

/* ---------- API and socket contracts ---------- */

export const INCIDENT_NAMESPACE = '/incident';
/** Separate from the cockpit's /socket.io, so a proxy can expose one without the other. */
export const INCIDENT_SOCKET_PATH = '/incident-io';

/** Handshake rejections that retrying cannot fix. */
export const FATAL_AUTH_ERRORS = ['unauthorized', 'session_revoked', 'session_expired', 'incident_closed'] as const;
export type FatalAuthError = (typeof FATAL_AUTH_ERRORS)[number];

export interface DroneAlert extends AlertPayload {
  deviceId: string;
}

export interface IncidentSnapshot {
  serverNow: number;
  incident: Incident;
  me: { id: string; name: string; role: ParticipantRole };
  participants: Participant[];
  devices: DeviceInfo[];
  telemetry: Record<string, DeviceSamples>;
  droneAlerts: DroneAlert[];
  simulatorConnected: boolean;
  messages: ChatMessage[];
  groups: ChatGroup[];
  markers: MapMarker[];
  observations: Observation[];
  events: TimelineEvent[];
  catchUp: CatchUp;
  freshness: FreshnessConfig;
}

export interface SessionGrant {
  token: string;
  incidentId: string;
  participantId: string;
  role: ParticipantRole;
}

export interface CreateIncidentRequest {
  title: string;
  type: IncidentType;
  severity: Severity;
  description?: string;
  location: LatLng;
  createdBy: string;
  droneIds?: string[];
}

export interface CreateMarkerInput {
  category: MarkerCategory;
  subtype?: string;
  title?: string;
  description?: string;
  severity?: Severity | null;
  location: LatLng;
  radiusM?: number | null;
  points?: LatLng[] | null;
}

/** Acknowledged actions. Repeating one with the same clientId returns the first result. */
export type IncidentAction =
  | { kind: 'message'; channel: MessageChannel; body: string; context?: MessageContext }
  | { kind: 'group'; name: string; memberIds: string[] }
  | { kind: 'marker'; marker: CreateMarkerInput }
  | { kind: 'marker.remove'; markerId: string }
  | { kind: 'observation'; text: string; mediaId?: string | null; location?: LatLng | null; droneId?: string | null };

export interface ActionRequest {
  clientId: string;
  action: IncidentAction;
}

export type ActionAck = { ok: true; result: { id: string } } | { ok: false; code: string; error: string };

export interface LocationUpdate {
  lat: number;
  lng: number;
  accuracy?: number | null;
  /** How old the fix already was when sent. */
  ageMs?: number;
}

export interface TelemetryUpdate {
  deviceId: string;
  attribute: TelemetryAttribute;
  sample: TelemetrySample;
  serverNow: number;
}

/** Client -> server */
export const INCIDENT_CLIENT_EVENTS = {
  ACTION: 'action',
  LOCATION: 'location',
  LOCATION_STATUS: 'location:status',
  LEAVE: 'leave',
} as const;

/** Server -> client */
export const INCIDENT_EVENTS = {
  SNAPSHOT: 'snapshot',
  INCIDENT: 'incident',
  PARTICIPANT: 'participant',
  DEVICES: 'devices',
  TELEMETRY: 'telemetry',
  DRONE_ALERT: 'drone:alert',
  SIMULATOR: 'simulator',
  MESSAGE: 'message',
  GROUP: 'group',
  MARKER: 'marker',
  OBSERVATION: 'observation',
  TIMELINE: 'timeline',
  SESSION_ENDED: 'session:ended',
} as const;
