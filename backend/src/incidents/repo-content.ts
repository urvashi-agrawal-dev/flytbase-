import type { ChatGroup, ChatMessage, CreateMarkerInput, LatLng, MapMarker, MediaRef, MessageChannel, MessageContext, Observation } from '@cockpit/protocol';
import type { Db } from './db.js';
import { newId } from './tokens.js';

interface MessageRow {
  seq: number;
  id: string;
  incident_id: string;
  client_id: string;
  sender_id: string;
  sender_name: string;
  kind: MessageChannel['kind'];
  target_id: string | null;
  body: string;
  context: string;
  created_at: number;
}

interface MarkerRow {
  id: string;
  category: MapMarker['category'];
  subtype: string;
  title: string;
  description: string;
  severity: MapMarker['severity'];
  lat: number;
  lng: number;
  radius_m: number | null;
  points: string | null;
  created_by: string;
  created_by_name: string;
  created_at: number;
  removed_at: number | null;
}

interface ObservationRow {
  id: string;
  text: string;
  media_id: string | null;
  mime: string | null;
  size: number | null;
  lat: number | null;
  lng: number | null;
  drone_id: string | null;
  created_by: string;
  created_by_name: string;
  created_at: number;
}

const MESSAGE_SELECT = 'SELECT m.*, p.name AS sender_name FROM messages m JOIN participants p ON p.id = m.sender_id';
const MARKER_SELECT = 'SELECT k.*, p.name AS created_by_name FROM markers k JOIN participants p ON p.id = k.created_by';
const OBSERVATION_SELECT = `SELECT o.*, p.name AS created_by_name, d.mime, d.size FROM observations o
  JOIN participants p ON p.id = o.created_by LEFT JOIN media d ON d.id = o.media_id`;

function toChannel(kind: MessageChannel['kind'], target: string | null): MessageChannel {
  if (kind === 'direct') return { kind, participantId: target! };
  if (kind === 'group') return { kind, groupId: target! };
  return { kind: 'broadcast' };
}

function toMessage(r: MessageRow): ChatMessage {
  return {
    id: r.id,
    seq: r.seq,
    incidentId: r.incident_id,
    clientId: r.client_id,
    senderId: r.sender_id,
    senderName: r.sender_name,
    channel: toChannel(r.kind, r.target_id),
    body: r.body,
    context: JSON.parse(r.context) as MessageContext,
    createdAt: r.created_at,
  };
}

function toMarker(r: MarkerRow): MapMarker {
  return {
    id: r.id,
    category: r.category,
    subtype: r.subtype,
    title: r.title,
    description: r.description,
    severity: r.severity,
    location: { lat: r.lat, lng: r.lng },
    radiusM: r.radius_m,
    points: r.points ? (JSON.parse(r.points) as LatLng[]) : null,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    removedAt: r.removed_at,
  };
}

function toObservation(r: ObservationRow): Observation {
  return {
    id: r.id,
    text: r.text,
    media: r.media_id && r.mime ? { id: r.media_id, mime: r.mime, size: r.size ?? 0 } : null,
    location: r.lat !== null && r.lng !== null ? { lat: r.lat, lng: r.lng } : null,
    droneId: r.drone_id,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    createdAt: r.created_at,
  };
}

export class ContentRepo {
  constructor(private db: Db) {}

  /* ----- action de-duplication ----- */

  actionResult(participantId: string, clientId: string): string | null {
    const r = this.db.prepare('SELECT result_id FROM actions WHERE participant_id = ? AND client_id = ?').get(participantId, clientId);
    return (r as { result_id: string } | undefined)?.result_id ?? null;
  }

  saveAction(participantId: string, clientId: string, resultId: string): void {
    this.db.prepare('INSERT INTO actions (participant_id, client_id, result_id) VALUES (?,?,?)').run(participantId, clientId, resultId);
  }

  /* ----- messages ----- */

  addMessage(m: { incidentId: string; clientId: string; senderId: string; channel: MessageChannel; body: string; context: MessageContext; now: number }): ChatMessage {
    const id = newId();
    const target = m.channel.kind === 'direct' ? m.channel.participantId : m.channel.kind === 'group' ? m.channel.groupId : null;
    this.db
      .prepare('INSERT INTO messages (id, incident_id, client_id, sender_id, kind, target_id, body, context, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, m.incidentId, m.clientId, m.senderId, m.channel.kind, target, m.body, JSON.stringify(m.context), m.now);
    return toMessage(this.db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id) as MessageRow);
  }

  /** Newest `limit` messages this participant may read, oldest first. */
  messagesFor(incidentId: string, participantId: string, opts: { before?: number; limit: number }): ChatMessage[] {
    const rows = this.db
      .prepare(
        `${MESSAGE_SELECT} WHERE m.incident_id = @incidentId AND m.seq < @before AND (
           m.kind = 'broadcast' OR m.sender_id = @me OR (m.kind = 'direct' AND m.target_id = @me)
           OR (m.kind = 'group' AND EXISTS (
             SELECT 1 FROM chat_groups g, json_each(g.member_ids) j WHERE g.id = m.target_id AND j.value = @me))
         ) ORDER BY m.seq DESC LIMIT @limit`,
      )
      .all({ incidentId, me: participantId, before: opts.before ?? Number.MAX_SAFE_INTEGER, limit: opts.limit }) as MessageRow[];
    return rows.reverse().map(toMessage);
  }

  countBroadcasts(incidentId: string): number {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM messages WHERE incident_id = ? AND kind = 'broadcast'`).get(incidentId);
    return (r as { n: number }).n;
  }

  /* ----- groups ----- */

  addGroup(incidentId: string, name: string, memberIds: string[], createdBy: string, now: number): ChatGroup {
    const id = newId();
    this.db
      .prepare('INSERT INTO chat_groups (id, incident_id, name, member_ids, created_by, created_at) VALUES (?,?,?,?,?,?)')
      .run(id, incidentId, name, JSON.stringify(memberIds), createdBy, now);
    return { id, name, memberIds, createdBy };
  }

  groups(incidentId: string): ChatGroup[] {
    const rows = this.db.prepare('SELECT * FROM chat_groups WHERE incident_id = ? ORDER BY created_at').all(incidentId) as Array<{
      id: string;
      name: string;
      member_ids: string;
      created_by: string;
    }>;
    return rows.map((r) => ({ id: r.id, name: r.name, memberIds: JSON.parse(r.member_ids) as string[], createdBy: r.created_by }));
  }

  /* ----- markers ----- */

  addMarker(incidentId: string, createdBy: string, m: Required<CreateMarkerInput>, now: number): MapMarker {
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO markers (id, incident_id, category, subtype, title, description, severity, lat, lng, radius_m, points, created_by, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, incidentId, m.category, m.subtype, m.title, m.description, m.severity, m.location.lat, m.location.lng, m.radiusM, m.points ? JSON.stringify(m.points) : null, createdBy, now);
    return this.marker(incidentId, id)!;
  }

  marker(incidentId: string, id: string): MapMarker | null {
    const r = this.db.prepare(`${MARKER_SELECT} WHERE k.incident_id = ? AND k.id = ?`).get(incidentId, id) as MarkerRow | undefined;
    return r ? toMarker(r) : null;
  }

  removeMarker(id: string, now: number): void {
    this.db.prepare('UPDATE markers SET removed_at = ? WHERE id = ? AND removed_at IS NULL').run(now, id);
  }

  markers(incidentId: string): MapMarker[] {
    return (this.db.prepare(`${MARKER_SELECT} WHERE k.incident_id = ? ORDER BY k.created_at LIMIT 1000`).all(incidentId) as MarkerRow[]).map(toMarker);
  }

  /* ----- media and observations ----- */

  addMedia(id: string, incidentId: string, participantId: string, mime: string, size: number, now: number): MediaRef {
    this.db.prepare('INSERT INTO media (id, incident_id, participant_id, mime, size, created_at) VALUES (?,?,?,?,?,?)').run(id, incidentId, participantId, mime, size, now);
    return { id, mime, size };
  }

  media(incidentId: string, id: string): (MediaRef & { participantId: string }) | null {
    const r = this.db.prepare('SELECT * FROM media WHERE incident_id = ? AND id = ?').get(incidentId, id) as
      | { id: string; mime: string; size: number; participant_id: string }
      | undefined;
    return r ? { id: r.id, mime: r.mime, size: r.size, participantId: r.participant_id } : null;
  }

  mediaTotal(incidentId: string): number {
    const r = this.db.prepare('SELECT COALESCE(SUM(size),0) AS n FROM media WHERE incident_id = ?').get(incidentId);
    return (r as { n: number }).n;
  }

  addObservation(o: { incidentId: string; text: string; mediaId: string | null; location: LatLng | null; droneId: string | null; createdBy: string; now: number }): Observation {
    const id = newId();
    this.db
      .prepare('INSERT INTO observations (id, incident_id, text, media_id, lat, lng, drone_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(id, o.incidentId, o.text, o.mediaId, o.location?.lat ?? null, o.location?.lng ?? null, o.droneId, o.createdBy, o.now);
    return toObservation(this.db.prepare(`${OBSERVATION_SELECT} WHERE o.id = ?`).get(id) as ObservationRow);
  }

  observations(incidentId: string): Observation[] {
    const rows = this.db.prepare(`${OBSERVATION_SELECT} WHERE o.incident_id = ? ORDER BY o.created_at DESC LIMIT 500`).all(incidentId);
    return (rows as ObservationRow[]).map(toObservation);
  }
}
