import type { TimelineEvent, TimelineEventType } from '@cockpit/protocol';
import type { Db } from './db.js';

interface EventRow {
  seq: number;
  at: number;
  type: TimelineEventType;
  actor_id: string | null;
  actor_name: string | null;
  summary: string;
  important: number;
  data: string;
}

export interface NewEvent {
  type: TimelineEventType;
  summary: string;
  actor?: { id: string; name: string } | null;
  important?: boolean;
  data?: Record<string, unknown>;
  /** Only these participants may see the event. Omitted = everyone in the incident. */
  audience?: string[];
}

const VISIBLE = '(audience IS NULL OR EXISTS (SELECT 1 FROM json_each(audience) j WHERE j.value = @me))';

function toEvent(r: EventRow): TimelineEvent {
  return {
    seq: r.seq,
    at: r.at,
    type: r.type,
    actorId: r.actor_id,
    actorName: r.actor_name,
    summary: r.summary,
    important: r.important === 1,
    data: JSON.parse(r.data) as Record<string, unknown>,
  };
}

/** Append-only incident history. Times always come from the server clock. */
export class EventLog {
  constructor(private db: Db) {}

  append(incidentId: string, e: NewEvent, now: number): TimelineEvent {
    const r = this.db
      .prepare('INSERT INTO events (incident_id, at, type, actor_id, actor_name, summary, important, data, audience) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(
        incidentId,
        now,
        e.type,
        e.actor?.id ?? null,
        e.actor?.name ?? null,
        e.summary,
        e.important ? 1 : 0,
        JSON.stringify(e.data ?? {}),
        e.audience ? JSON.stringify(e.audience) : null,
      );
    return {
      seq: Number(r.lastInsertRowid),
      at: now,
      type: e.type,
      actorId: e.actor?.id ?? null,
      actorName: e.actor?.name ?? null,
      summary: e.summary,
      important: e.important ?? false,
      data: e.data ?? {},
    };
  }

  /** Newest first. */
  page(incidentId: string, me: string, opts: { before?: number; limit: number; importantOnly?: boolean }): TimelineEvent[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM events WHERE incident_id = @incidentId AND seq < @before AND ${VISIBLE}
         ${opts.importantOnly ? 'AND important = 1' : ''} ORDER BY seq DESC LIMIT @limit`,
      )
      .all({ incidentId, me, before: opts.before ?? Number.MAX_SAFE_INTEGER, limit: opts.limit }) as EventRow[];
    return rows.map(toEvent);
  }

  count(incidentId: string, me: string): number {
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM events WHERE incident_id = @incidentId AND ${VISIBLE}`).get({ incidentId, me });
    return (r as { n: number }).n;
  }
}
