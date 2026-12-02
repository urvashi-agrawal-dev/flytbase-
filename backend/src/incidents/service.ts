import { INCIDENT_EVENTS, INCIDENT_TYPES, SEVERITIES } from '@cockpit/protocol';
import type {
  ConnectionState,
  CreateIncidentRequest,
  DeviceSamples,
  Freshness,
  Incident,
  IncidentListItem,
  IncidentSnapshot,
  Invitation,
  LocationStatus,
  LocationUpdate,
  Participant,
  SessionGrant,
  FreshnessConfig,
  TelemetrySample,
} from '@cockpit/protocol';
import type { Db } from './db.js';
import { ApiError, badRequest, notFound } from './errors.js';
import { EventLog, type NewEvent } from './event-log.js';
import { Presence } from './presence.js';
import { ContentRepo } from './repo-content.js';
import { IncidentRepo } from './repo-incidents.js';
import { PeopleRepo, toParticipant, type InvitationRecord, type ParticipantRow } from './repo-people.js';
import type { TelemetryBridge } from './telemetry-bridge.js';
import { bug } from '../bugs.js';
import type { VideoAccess } from './video-access.js';
import { idList, latLng, number, oneOf, text } from './validate.js';

const SESSION_TTL_MS = 7 * 24 * 3600_000;
const MIN_INVITE_MINUTES = 1;
const MAX_INVITE_MINUTES = 7 * 24 * 60;
const MAX_PARTICIPANTS = 200;
/** A location is worth a timeline entry when it moved this far from the last recorded one... */
const LOCATION_EVENT_METRES = 50;
/** ...and not more often than this. */
const LOCATION_EVENT_MIN_MS = 30_000;
const DRONE_ALERT_WINDOW_MS = 10 * 60_000;

/** How the service reaches live clients. Implemented by the socket layer. */
export interface Broadcaster {
  toIncident(incidentId: string, event: string, data: unknown): void;
  toParticipants(ids: string[], event: string, data: unknown): void;
  endSession(participantId: string, reason: string): void;
}

export interface Actor {
  incidentId: string;
  participant: ParticipantRow;
}

export interface ServiceOptions {
  db: Db;
  bridge: TelemetryBridge;
  freshness: FreshnessConfig;
  presenceGraceMs: number;
  video?: VideoAccess;
  now?: () => number;
}

/** Incident clients get video through VideoAccess; the stream's own address stays on the server. */
function shared(attribute: string, sample: TelemetrySample): TelemetrySample {
  if (attribute !== 'video' || typeof sample.payload !== 'object' || sample.payload === null) return sample;
  return { ...sample, payload: { ...sample.payload, url: null } };
}

function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const k = 111_320;
  const dx = (b.lng - a.lng) * k * Math.cos((a.lat * Math.PI) / 180);
  const dy = (b.lat - a.lat) * k;
  return Math.hypot(dx, dy);
}

/** Incident lifecycle, people and access. Content actions live in actions.ts. */
export class IncidentService {
  readonly incidents: IncidentRepo;
  readonly people: PeopleRepo;
  readonly content: ContentRepo;
  readonly events: EventLog;
  readonly presence: Presence;
  readonly bridge: TelemetryBridge;
  private out: Broadcaster = { toIncident: () => undefined, toParticipants: () => undefined, endSession: () => undefined };
  private lastLocationEvent = new Map<string, { lat: number; lng: number; at: number }>();
  private queue: Array<() => void> | null = null;
  /** Device ids each active incident may see. Rebuilt when drones or devices change. */
  private scopes = new Map<string, Set<string>>();
  readonly now: () => number;

  constructor(private opts: ServiceOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.incidents = new IncidentRepo(opts.db);
    this.people = new PeopleRepo(opts.db);
    this.content = new ContentRepo(opts.db);
    this.events = new EventLog(opts.db);
    this.bridge = opts.bridge;
    this.presence = new Presence({ graceMs: opts.presenceGraceMs, onChange: (id, to, from) => this.onPresence(id, to, from) });
    this.rebuildScopes();
    this.bridge.listen({
      onTelemetry: (deviceId, attribute, sample) => {
        for (const id of this.incidentsSeeing(deviceId)) {
          this.out.toIncident(id, INCIDENT_EVENTS.TELEMETRY, { deviceId, attribute, sample: shared(attribute, sample), serverNow: this.now() });
        }
      },
      onAlert: (alert) => {
        for (const id of this.incidentsSeeing(alert.deviceId)) {
          this.out.toIncident(id, INCIDENT_EVENTS.DRONE_ALERT, alert);
          this.record(id, { type: 'drone.alert', summary: alert.message, important: alert.level !== 'info', data: { droneId: alert.deviceId, level: alert.level, code: alert.code } });
        }
      },
      onDevices: () => {
        this.rebuildScopes();
        for (const id of this.scopes.keys()) this.out.toIncident(id, INCIDENT_EVENTS.DEVICES, this.devicesFor(id));
      },
      onSimulator: (connected) => {
        for (const id of this.scopes.keys()) this.out.toIncident(id, INCIDENT_EVENTS.SIMULATOR, { connected, serverNow: this.now() });
      },
      onFlightStatus: (droneId, from, to) => {
        // Taking off and landed already arrive as drone alerts.
        if (to === 'taking_off' || to === 'standby') return;
        this.recordForDrone(droneId, { type: 'drone.status', summary: `${this.bridge.droneName(droneId)}: ${to.replace(/_/g, ' ')}`, data: { droneId, from, to } });
      },
      onLink: (droneId, from, to) => this.recordForDrone(droneId, this.linkEvent(droneId, from, to)),
      onVideo: (droneId, available) =>
        this.recordForDrone(droneId, {
          type: 'drone.video',
          summary: `${this.bridge.droneName(droneId)} video ${available ? 'available' : 'unavailable'}`,
          data: { droneId, available },
        }),
    });
  }

  /** Wraps the socket layer so nothing is announced before the transaction that caused it has committed. */
  setBroadcaster(b: Broadcaster): void {
    const emit = (fn: () => void) => void (this.queue ? this.queue.push(fn) : fn());
    this.out = {
      toIncident: (id, event, data) => emit(() => b.toIncident(id, event, data)),
      toParticipants: (ids, event, data) => emit(() => b.toParticipants(ids, event, data)),
      endSession: (id, reason) => emit(() => b.endSession(id, reason)),
    };
  }

  broadcast(incidentId: string, event: string, data: unknown): void {
    this.out.toIncident(incidentId, event, data);
  }

  sendTo(participantIds: string[], event: string, data: unknown): void {
    this.out.toParticipants(participantIds, event, data);
  }

  transaction<T>(fn: () => T): T {
    if (this.queue) return this.opts.db.transaction(fn)();
    const queue: Array<() => void> = [];
    this.queue = queue;
    let result: T;
    try {
      result = this.opts.db.transaction(fn)();
    } finally {
      this.queue = null;
    }
    for (const emit of queue) emit();
    return result;
  }

  /* ----- events ----- */

  /** Persists an event and pushes it to whoever may see it. */
  record(incidentId: string, e: NewEvent): void {
    const now = this.now();
    const event = this.events.append(incidentId, e, now);
    this.incidents.touch(incidentId, now);
    if (e.audience) this.out.toParticipants(e.audience, INCIDENT_EVENTS.TIMELINE, event);
    else this.out.toIncident(incidentId, INCIDENT_EVENTS.TIMELINE, event);
  }

  private recordForDrone(droneId: string, e: NewEvent): void {
    for (const id of this.incidentsSeeing(droneId)) this.record(id, e);
  }

  private linkEvent(droneId: string, from: Freshness, to: Freshness): NewEvent {
    const name = this.bridge.droneName(droneId);
    const ok = to === 'live' || to === 'delayed';
    return { type: 'drone.link', summary: ok ? `${name} telemetry restored` : `${name} telemetry ${to}`, important: true, data: { droneId, from, to } };
  }

  /* ----- scope ----- */

  private rebuildScopes(): void {
    this.scopes = new Map(this.incidents.listActive().map((i) => [i.id, this.bridge.deviceScope(i.droneIds)]));
  }

  private incidentsSeeing(deviceId: string): string[] {
    return [...this.scopes].filter(([, scope]) => scope.has(deviceId)).map(([id]) => id);
  }

  devicesFor(incidentId: string) {
    const scope = this.scopes.get(incidentId) ?? this.bridge.deviceScope(this.incidents.droneIds(incidentId));
    return this.bridge.devices().filter((d) => scope.has(d.id));
  }

  private samplesFor(deviceId: string): DeviceSamples {
    return Object.fromEntries(Object.entries(this.bridge.samples(deviceId)).map(([a, s]) => [a, s && shared(a, s)]));
  }

  /** Starts playback of one assigned drone. The token is checked again once the video server has answered. */
  async openVideo(token: string, droneId: string, sdp: string): Promise<string> {
    if (!this.opts.video) throw new ApiError(502, 'video_unavailable', 'video is not configured');
    const check = () => {
      const actor = this.authenticate(token);
      this.assertActive(actor.incidentId);
      if (!this.incidents.droneIds(actor.incidentId).includes(droneId)) throw notFound('drone');
      return actor;
    };
    const { incidentId, participant } = check();
    return this.opts.video.open({ incidentId, participantId: participant.id, droneId }, sdp, check);
  }

  /* ----- lifecycle ----- */

  getIncident(id: string): Incident {
    const i = this.incidents.get(id);
    if (!i) throw notFound('incident');
    return i;
  }

  assertActive(id: string): void {
    if (!this.incidents.isActive(id)) throw new ApiError(409, 'incident_closed', 'this incident is closed and read-only');
  }

  private assertCommander(actor: Actor): void {
    if (actor.participant.role !== 'commander') throw new ApiError(403, 'forbidden', 'only the incident commander can do this');
  }

  listIncidents(): IncidentListItem[] {
    return this.incidents.list().map((i) => {
      const people = this.people.participants(i.id).filter((p) => p.left_at === null);
      return { ...i, participantCount: people.length, connectedCount: people.filter((p) => this.presence.state(p.id) === 'connected').length };
    });
  }

  private parseDrones(v: unknown): string[] {
    const ids = idList(v, 'droneIds', 100);
    const known = new Set(this.bridge.drones().map((d) => d.id));
    const unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw badRequest(`unknown drone: ${unknown.join(', ')}`);
    return ids;
  }

  create(body: Partial<CreateIncidentRequest>): { incident: Incident; session: SessionGrant } {
    const req = {
      title: text(body.title, 'title', { min: 1, max: 120 }),
      type: oneOf(body.type, INCIDENT_TYPES, 'type'),
      severity: oneOf(body.severity, SEVERITIES, 'severity'),
      description: text(body.description, 'description', { max: 2000 }),
      location: latLng(body.location),
      createdBy: text(body.createdBy, 'your name', { min: 1, max: 60 }),
      droneIds: this.parseDrones(body.droneIds ?? []),
    };
    const now = this.now();
    const result = this.transaction(() => {
      const incident = this.incidents.create(req, now);
      const p = this.people.addParticipant(incident.id, req.createdBy, 'commander', now);
      const token = this.people.createSession(p, null, now, SESSION_TTL_MS);
      this.record(incident.id, {
        type: 'incident.created',
        actor: p,
        summary: `${p.name} opened the incident`,
        important: true,
        data: { title: req.title, type: req.type, severity: req.severity, droneIds: req.droneIds },
      });
      return { incident: this.getIncident(incident.id), session: this.grant(p, token) };
    });
    this.rebuildScopes();
    return result;
  }

  /** Operator entry: commander on an active incident, read-only reviewer on a closed one. */
  operatorSession(incidentId: string, nameInput: unknown): SessionGrant {
    const incident = this.getIncident(incidentId);
    const name = text(nameInput, 'your name', { min: 1, max: 60 });
    const now = this.now();
    if (incident.status === 'closed') {
      const p = this.people.addParticipant(incidentId, name, 'reviewer', now);
      return this.grant(p, this.people.createSession(p, null, now, SESSION_TTL_MS));
    }
    // The same commander on a new browser keeps their identity; the operator key has already proved the right to it.
    const same = this.people.participants(incidentId).find((p) => p.role === 'commander' && p.left_at === null && p.name.toLowerCase() === name.toLowerCase());
    if (same) return this.grant(same, this.people.createSession(same, null, now, SESSION_TTL_MS));
    return this.admit(incidentId, name, 'commander', null);
  }

  private admit(incidentId: string, name: string, role: 'commander' | 'responder', invitationId: string | null): SessionGrant {
    if (!bug('double-join') && this.people.nameTaken(incidentId, name)) throw new ApiError(409, 'name_taken', 'someone in this incident already uses that name');
    if (this.people.participants(incidentId).filter((p) => p.left_at === null).length >= MAX_PARTICIPANTS) {
      throw new ApiError(409, 'full', 'this incident has reached its participant limit');
    }
    const now = this.now();
    return this.transaction(() => {
      const p = this.people.addParticipant(incidentId, name, role, now);
      const token = this.people.createSession(p, invitationId, now, SESSION_TTL_MS);
      this.record(incidentId, { type: 'participant.joined', actor: p, summary: `${p.name} joined as ${role}`, important: true, data: { role } });
      this.out.toIncident(incidentId, INCIDENT_EVENTS.PARTICIPANT, this.view(p));
      return this.grant(p, token);
    });
  }

  private grant(p: ParticipantRow, token: string): SessionGrant {
    return { token, incidentId: p.incident_id, participantId: p.id, role: p.role };
  }

  close(actor: Actor): Incident {
    this.assertCommander(actor);
    this.assertActive(actor.incidentId);
    const { incidentId, participant } = actor;
    const finalDrones = this.incidents.droneIds(incidentId).map((id) => {
      const s = this.bridge.samples(id);
      return { id, name: this.bridge.droneName(id), freshness: this.bridge.freshness(id), position: s.global_position ?? null, battery: s.battery ?? null };
    });
    const people = this.people.participants(incidentId).filter((p) => p.left_at === null);
    this.transaction(() => {
      const now = this.now();
      this.incidents.close(incidentId, participant.name, now);
      this.record(incidentId, { type: 'incident.closed', actor: participant, summary: `${participant.name} closed the incident`, important: true, data: { drones: finalDrones } });
      this.people.revokeAllInvitations(incidentId, now);
      if (!bug('close-leak')) for (const p of people) if (p.role === 'responder') this.people.revokeParticipantSessions(p.id, now);
    });
    if (!bug('close-leak')) {
      this.scopes.delete(incidentId);
      this.opts.video?.end((v) => v.incidentId === incidentId);
    }
    const incident = this.getIncident(incidentId);
    if (bug('close-leak')) {
      this.out.toParticipants(people.filter((p) => p.role === 'commander').map((p) => p.id), INCIDENT_EVENTS.INCIDENT, incident);
      return incident;
    }
    this.out.toIncident(incidentId, INCIDENT_EVENTS.INCIDENT, incident);
    for (const p of people) {
      if (p.role === 'responder') this.out.endSession(p.id, 'incident_closed');
      if (p.location_status === 'sharing') this.people.setLocationStatus(p.id, 'off');
    }
    return incident;
  }

  setDrones(actor: Actor, body: unknown): Incident {
    this.assertCommander(actor);
    this.assertActive(actor.incidentId);
    const ids = this.parseDrones((body as { droneIds?: unknown })?.droneIds);
    this.transaction(() => {
      this.incidents.setDrones(actor.incidentId, ids);
      this.record(actor.incidentId, {
        type: 'incident.drones',
        actor: actor.participant,
        summary: `${actor.participant.name} assigned ${ids.length} drone${ids.length === 1 ? '' : 's'}`,
        data: { droneIds: ids },
      });
    });
    this.rebuildScopes();
    this.opts.video?.end((v) => v.incidentId === actor.incidentId && !ids.includes(v.droneId));
    const incident = this.getIncident(actor.incidentId);
    this.out.toIncident(actor.incidentId, INCIDENT_EVENTS.INCIDENT, incident);
    this.out.toIncident(actor.incidentId, INCIDENT_EVENTS.DEVICES, this.devicesFor(actor.incidentId));
    // Last known values of newly assigned devices, with their real receive times.
    for (const d of this.devicesFor(actor.incidentId)) {
      for (const [attribute, sample] of Object.entries(this.bridge.samples(d.id))) {
        if (!sample) continue;
        this.out.toIncident(actor.incidentId, INCIDENT_EVENTS.TELEMETRY, { deviceId: d.id, attribute, sample: shared(attribute, sample), serverNow: this.now() });
      }
    }
    return incident;
  }

  /* ----- invitations ----- */

  createInvitation(actor: Actor, body: { label?: unknown; expiresInMinutes?: unknown }): { invitation: Invitation; token: string } {
    this.assertCommander(actor);
    this.assertActive(actor.incidentId);
    const minutes = number(body.expiresInMinutes ?? 24 * 60, 'expiresInMinutes', MIN_INVITE_MINUTES, MAX_INVITE_MINUTES);
    const label = text(body.label, 'label', { max: 60 }) || 'Responders';
    const now = this.now();
    return this.transaction(() => {
      const r = this.people.createInvitation(actor.incidentId, label, actor.participant.name, now, now + minutes * 60_000);
      this.record(actor.incidentId, {
        type: 'invitation.created',
        actor: actor.participant,
        summary: `${actor.participant.name} created the invitation "${label}"`,
        data: { invitationId: r.invitation.id, expiresAt: r.invitation.expiresAt },
      });
      return r;
    });
  }

  listInvitations(actor: Actor): Invitation[] {
    this.assertCommander(actor);
    return this.people.invitations(actor.incidentId);
  }

  revokeInvitation(actor: Actor, id: string, removeParticipants: boolean): void {
    this.assertCommander(actor);
    this.assertActive(actor.incidentId);
    const inv = this.people.invitation(id);
    if (!inv || inv.incidentId !== actor.incidentId) throw notFound('invitation');
    this.transaction(() => {
      if (!this.people.revokeInvitation(id, this.now())) return;
      this.record(actor.incidentId, {
        type: 'invitation.revoked',
        actor: actor.participant,
        summary: `${actor.participant.name} revoked the invitation "${inv.label}"`,
        data: { invitationId: id, removeParticipants },
      });
    });
    if (removeParticipants) for (const pid of this.people.participantsOfInvitation(id)) this.endParticipant(pid, actor.participant, 'participant.removed');
  }

  private usableInvitation(token: unknown): InvitationRecord {
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new ApiError(404, 'invitation_invalid', 'this invitation link is not valid');
    const inv = this.people.invitationByToken(token);
    if (!inv) throw new ApiError(404, 'invitation_invalid', 'this invitation link is not valid');
    if (!this.incidents.isActive(inv.incidentId)) throw new ApiError(410, 'incident_closed', 'this incident has been closed');
    if (inv.revokedAt !== null) throw new ApiError(410, 'invitation_revoked', 'this invitation has been revoked');
    if (inv.expiresAt <= this.now()) throw new ApiError(410, 'invitation_expired', 'this invitation has expired');
    return inv;
  }

  /** The little a person sees before joining: enough to know the link is the right one. */
  previewInvitation(token: unknown) {
    const i = this.getIncident(this.usableInvitation(token).incidentId);
    return { incidentId: i.id, title: i.title, type: i.type, severity: i.severity, createdBy: i.createdBy };
  }

  join(token: unknown, displayName: unknown): SessionGrant {
    const inv = this.usableInvitation(token);
    const name = text(displayName, 'display name', { min: 1, max: 60 });
    return this.transaction(() => {
      const session = this.admit(inv.incidentId, name, 'responder', inv.id);
      this.people.countUse(inv.id);
      return session;
    });
  }

  /* ----- people ----- */

  /** Throws unless the token is a usable session. The incident always comes from the session, never from the client. */
  authenticate(token: unknown): Actor {
    if (typeof token !== 'string' || !token) throw new ApiError(401, 'unauthorized', 'a session is required');
    const s = this.people.checkSession(token, this.now());
    if (!s.ok) {
      throw new ApiError(401, s.code, s.code === 'session_expired' ? 'your session has expired' : 'your access to this incident has ended');
    }
    if (!bug('close-leak') && s.participant.role === 'responder' && !this.incidents.isActive(s.incidentId)) {
      throw new ApiError(401, 'incident_closed', 'this incident has been closed');
    }
    return { incidentId: s.incidentId, participant: s.participant };
  }

  view(p: ParticipantRow): Participant {
    return toParticipant(p, p.left_at !== null ? 'disconnected' : this.presence.state(p.id));
  }

  private pushParticipant(id: string): void {
    const p = this.people.participant(id);
    if (p && p.role !== 'reviewer') this.out.toIncident(p.incident_id, INCIDENT_EVENTS.PARTICIPANT, this.view(p));
  }

  private onPresence(id: string, to: ConnectionState, from: ConnectionState): void {
    const p = this.people.participant(id);
    if (!p || p.role === 'reviewer') return;
    this.people.markSeen(id, this.now());
    if (this.incidents.isActive(p.incident_id) && p.left_at === null) {
      if (to === 'disconnected') {
        this.record(p.incident_id, { type: 'participant.disconnected', actor: p, summary: `${p.name} lost connection` });
      } else if (to === 'connected' && from === 'disconnected' && p.last_seen_at !== null) {
        this.record(p.incident_id, { type: 'participant.reconnected', actor: p, summary: `${p.name} reconnected` });
      }
    }
    this.pushParticipant(id);
  }

  leave(actor: Actor): void {
    if (actor.participant.role === 'reviewer' || !this.incidents.isActive(actor.incidentId)) return;
    this.endParticipant(actor.participant.id, actor.participant, 'participant.left');
  }

  removeParticipant(actor: Actor, id: string): void {
    this.assertCommander(actor);
    this.assertActive(actor.incidentId);
    const p = this.people.participant(id);
    if (!p || p.incident_id !== actor.incidentId) throw notFound('participant');
    if (p.role === 'commander') throw badRequest('a commander cannot be removed');
    this.endParticipant(id, actor.participant, 'participant.removed');
  }

  private endParticipant(id: string, by: ParticipantRow, type: 'participant.left' | 'participant.removed'): void {
    const p = this.people.participant(id);
    if (!p || p.left_at !== null) return;
    this.transaction(() => {
      this.people.markLeft(id, this.now());
      this.people.revokeParticipantSessions(id, this.now());
      const removed = type === 'participant.removed';
      this.record(p.incident_id, { type, actor: by, summary: removed ? `${by.name} removed ${p.name}` : `${p.name} left`, important: true, data: { participantId: id } });
    });
    this.presence.drop(id);
    this.opts.video?.end((v) => v.participantId === id);
    this.out.endSession(id, type === 'participant.left' ? 'left' : 'removed');
    this.pushParticipant(id);
  }

  updateLocation(actor: Actor, body: LocationUpdate): void {
    this.assertActive(actor.incidentId);
    const pos = latLng(body);
    const accuracy = typeof body.accuracy === 'number' && Number.isFinite(body.accuracy) ? Math.max(0, body.accuracy) : null;
    const age = typeof body.ageMs === 'number' && Number.isFinite(body.ageMs) ? Math.min(Math.max(0, body.ageMs), 24 * 3600_000) : 0;
    const at = this.now() - age;
    const p = actor.participant;
    this.people.setLocation(p.id, pos, accuracy, at);
    const last = this.lastLocationEvent.get(p.id);
    if (!last || (metresBetween(last, pos) >= LOCATION_EVENT_METRES && this.now() - last.at >= LOCATION_EVENT_MIN_MS)) {
      this.lastLocationEvent.set(p.id, { ...pos, at: this.now() });
      this.record(actor.incidentId, {
        type: 'participant.location',
        actor: p,
        summary: last ? `${p.name} moved` : `${p.name} is sharing location`,
        data: { location: pos, accuracy },
      });
    }
    this.pushParticipant(p.id);
  }

  updateLocationStatus(actor: Actor, status: LocationStatus): void {
    this.assertActive(actor.incidentId);
    this.people.setLocationStatus(actor.participant.id, status);
    this.pushParticipant(actor.participant.id);
  }

  /* ----- snapshot ----- */

  snapshot(actor: Actor): IncidentSnapshot {
    const { incidentId, participant: me } = actor;
    const incident = this.getIncident(incidentId);
    const active = incident.status === 'active';
    const devices = active ? this.devicesFor(incidentId) : [];
    const markers = this.content.markers(incidentId);
    const observations = this.content.observations(incidentId);
    const participants = this.people.participants(incidentId).map((p) => this.view(p));
    const open = markers.filter((m) => m.removedAt === null);
    const since = this.now() - DRONE_ALERT_WINDOW_MS;
    return {
      serverNow: this.now(),
      incident,
      me: { id: me.id, name: me.name, role: me.role },
      participants,
      devices,
      telemetry: Object.fromEntries(devices.map((d) => [d.id, this.samplesFor(d.id)])),
      droneAlerts: active ? this.bridge.recentAlerts(new Set(incident.droneIds)).filter((a) => a.timestamp >= Math.max(since, incident.createdAt)) : [],
      simulatorConnected: this.bridge.simulatorConnected,
      messages: this.content.messagesFor(incidentId, me.id, { limit: 100 }),
      groups: this.content.groups(incidentId).filter((g) => g.memberIds.includes(me.id)),
      markers,
      observations,
      events: this.events.page(incidentId, me.id, { limit: 100 }),
      catchUp: {
        startedAt: incident.createdAt,
        totalEvents: this.events.count(incidentId, me.id),
        messages: this.content.countBroadcasts(incidentId),
        observations: observations.length,
        openHazards: open.filter((m) => m.category === 'hazard').length,
        zones: open.filter((m) => m.category === 'zone').length,
        stagingPoints: open.filter((m) => m.category === 'staging').length,
        participantsJoined: participants.length,
        recentImportant: this.events.page(incidentId, me.id, { limit: 12, importantOnly: true }),
      },
      freshness: this.opts.freshness,
    };
  }

  stop(): void {
    this.presence.close();
  }
}
