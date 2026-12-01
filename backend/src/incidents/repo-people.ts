import type { Invitation, LatLng, LocationStatus, Participant, ParticipantRole } from '@cockpit/protocol';
import type { Db } from './db.js';
import { hashToken, newId, newToken } from './tokens.js';

export interface ParticipantRow {
  id: string;
  incident_id: string;
  name: string;
  role: ParticipantRole;
  joined_at: number;
  left_at: number | null;
  last_seen_at: number | null;
  location_status: LocationStatus;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  location_at: number | null;
}

interface InvitationRow {
  id: string;
  incident_id: string;
  label: string;
  created_by: string;
  created_at: number;
  expires_at: number;
  revoked_at: number | null;
  uses: number;
}

export interface InvitationRecord extends Invitation {
  incidentId: string;
}

export type SessionCheck =
  | { ok: true; incidentId: string; participant: ParticipantRow }
  | { ok: false; code: 'unauthorized' | 'session_revoked' | 'session_expired' };

/** Connection state is live data owned by Presence, so it is passed in. */
export function toParticipant(r: ParticipantRow, connection: Participant['connection']): Participant {
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    joinedAt: r.joined_at,
    leftAt: r.left_at,
    connection,
    lastSeenAt: r.last_seen_at,
    locationStatus: r.location_status,
    location: r.lat !== null && r.lng !== null && r.location_at !== null ? { lat: r.lat, lng: r.lng, accuracy: r.accuracy, at: r.location_at } : null,
  };
}

function toInvitation(r: InvitationRow): InvitationRecord {
  return {
    id: r.id,
    incidentId: r.incident_id,
    label: r.label,
    createdAt: r.created_at,
    createdBy: r.created_by,
    expiresAt: r.expires_at,
    revokedAt: r.revoked_at,
    uses: r.uses,
  };
}

export class PeopleRepo {
  constructor(private db: Db) {}

  /* ----- participants ----- */

  addParticipant(incidentId: string, name: string, role: ParticipantRole, now: number): ParticipantRow {
    const id = newId();
    this.db
      .prepare('INSERT INTO participants (id, incident_id, name, role, joined_at) VALUES (?,?,?,?,?)')
      .run(id, incidentId, name, role, now);
    return this.participant(id)!;
  }

  participant(id: string): ParticipantRow | null {
    return (this.db.prepare('SELECT * FROM participants WHERE id = ?').get(id) as ParticipantRow | undefined) ?? null;
  }

  /** Reviewers only look at closed incidents, so they are not part of the record. */
  participants(incidentId: string): ParticipantRow[] {
    return this.db
      .prepare(`SELECT * FROM participants WHERE incident_id = ? AND role <> 'reviewer' ORDER BY joined_at`)
      .all(incidentId) as ParticipantRow[];
  }

  nameTaken(incidentId: string, name: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 FROM participants WHERE incident_id = ? AND lower(name) = lower(?) AND left_at IS NULL AND role <> 'reviewer'`)
        .get(incidentId, name) !== undefined
    );
  }

  markSeen(id: string, now: number): void {
    this.db.prepare('UPDATE participants SET last_seen_at = ? WHERE id = ?').run(now, id);
  }

  markLeft(id: string, now: number): void {
    this.db.prepare(`UPDATE participants SET left_at = ?, last_seen_at = ?, location_status = 'off' WHERE id = ?`).run(now, now, id);
  }

  setLocation(id: string, pos: LatLng, accuracy: number | null, at: number): void {
    this.db
      .prepare(`UPDATE participants SET lat=?, lng=?, accuracy=?, location_at=?, location_status='sharing' WHERE id=?`)
      .run(pos.lat, pos.lng, accuracy, at, id);
  }

  setLocationStatus(id: string, status: LocationStatus): void {
    this.db.prepare('UPDATE participants SET location_status = ? WHERE id = ?').run(status, id);
  }

  /* ----- sessions ----- */

  createSession(participant: ParticipantRow, invitationId: string | null, now: number, ttlMs: number): string {
    const token = newToken();
    this.db
      .prepare('INSERT INTO sessions (token_hash, incident_id, participant_id, invitation_id, created_at, expires_at) VALUES (?,?,?,?,?,?)')
      .run(hashToken(token), participant.incident_id, participant.id, invitationId, now, now + ttlMs);
    return token;
  }

  checkSession(token: string, now: number): SessionCheck {
    const s = this.db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hashToken(token)) as
      | { incident_id: string; participant_id: string; expires_at: number; revoked_at: number | null }
      | undefined;
    if (!s) return { ok: false, code: 'unauthorized' };
    if (s.revoked_at !== null) return { ok: false, code: 'session_revoked' };
    if (s.expires_at <= now) return { ok: false, code: 'session_expired' };
    const participant = this.participant(s.participant_id);
    if (!participant) return { ok: false, code: 'unauthorized' };
    return { ok: true, incidentId: s.incident_id, participant };
  }

  revokeParticipantSessions(participantId: string, now: number): void {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE participant_id = ? AND revoked_at IS NULL').run(now, participantId);
  }

  participantsOfInvitation(invitationId: string): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT participant_id FROM sessions WHERE invitation_id = ? AND revoked_at IS NULL')
      .all(invitationId) as Array<{ participant_id: string }>;
    return rows.map((r) => r.participant_id);
  }

  /* ----- invitations ----- */

  createInvitation(incidentId: string, label: string, createdBy: string, now: number, expiresAt: number): { invitation: InvitationRecord; token: string } {
    const id = newId();
    const token = newToken();
    this.db
      .prepare('INSERT INTO invitations (id, incident_id, token_hash, label, created_by, created_at, expires_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, incidentId, hashToken(token), label, createdBy, now, expiresAt);
    return { invitation: this.invitation(id)!, token };
  }

  invitation(id: string): InvitationRecord | null {
    const r = this.db.prepare('SELECT * FROM invitations WHERE id = ?').get(id) as InvitationRow | undefined;
    return r ? toInvitation(r) : null;
  }

  invitationByToken(token: string): InvitationRecord | null {
    const r = this.db.prepare('SELECT * FROM invitations WHERE token_hash = ?').get(hashToken(token)) as InvitationRow | undefined;
    return r ? toInvitation(r) : null;
  }

  invitations(incidentId: string): InvitationRecord[] {
    const rows = this.db.prepare('SELECT * FROM invitations WHERE incident_id = ? ORDER BY created_at DESC').all(incidentId);
    return (rows as InvitationRow[]).map(toInvitation);
  }

  countUse(id: string): void {
    this.db.prepare('UPDATE invitations SET uses = uses + 1 WHERE id = ?').run(id);
  }

  revokeInvitation(id: string, now: number): boolean {
    return this.db.prepare('UPDATE invitations SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, id).changes === 1;
  }

  revokeAllInvitations(incidentId: string, now: number): void {
    this.db.prepare('UPDATE invitations SET revoked_at = ? WHERE incident_id = ? AND revoked_at IS NULL').run(now, incidentId);
  }
}
