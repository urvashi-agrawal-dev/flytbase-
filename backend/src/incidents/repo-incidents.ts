import type { CreateIncidentRequest, Incident } from '@cockpit/protocol';
import type { Db } from './db.js';
import { newId } from './tokens.js';

interface IncidentRow {
  id: string;
  title: string;
  type: Incident['type'];
  severity: Incident['severity'];
  description: string;
  lat: number;
  lng: number;
  status: Incident['status'];
  created_at: number;
  created_by: string;
  closed_at: number | null;
  closed_by: string | null;
  last_activity_at: number;
}

export class IncidentRepo {
  constructor(private db: Db) {}

  private toIncident(r: IncidentRow): Incident {
    return {
      id: r.id,
      title: r.title,
      type: r.type,
      severity: r.severity,
      description: r.description,
      location: { lat: r.lat, lng: r.lng },
      status: r.status,
      createdAt: r.created_at,
      createdBy: r.created_by,
      closedAt: r.closed_at,
      closedBy: r.closed_by,
      lastActivityAt: r.last_activity_at,
      droneIds: this.droneIds(r.id),
    };
  }

  create(req: Required<CreateIncidentRequest>, now: number): Incident {
    const id = newId();
    this.db
      .prepare(
        `INSERT INTO incidents (id,title,type,severity,description,lat,lng,status,created_at,created_by,last_activity_at)
         VALUES (?,?,?,?,?,?,?,'active',?,?,?)`,
      )
      .run(id, req.title, req.type, req.severity, req.description, req.location.lat, req.location.lng, now, req.createdBy, now);
    this.setDrones(id, req.droneIds);
    return this.get(id)!;
  }

  get(id: string): Incident | null {
    const row = this.db.prepare('SELECT * FROM incidents WHERE id = ?').get(id) as IncidentRow | undefined;
    return row ? this.toIncident(row) : null;
  }

  list(limit = 200): Incident[] {
    const rows = this.db.prepare('SELECT * FROM incidents ORDER BY created_at DESC LIMIT ?').all(limit) as IncidentRow[];
    return rows.map((r) => this.toIncident(r));
  }

  listActive(): Incident[] {
    const rows = this.db.prepare(`SELECT * FROM incidents WHERE status = 'active'`).all() as IncidentRow[];
    return rows.map((r) => this.toIncident(r));
  }

  isActive(id: string): boolean {
    return this.db.prepare(`SELECT 1 FROM incidents WHERE id = ? AND status = 'active'`).get(id) !== undefined;
  }

  close(id: string, by: string, now: number): boolean {
    return (
      this.db
        .prepare(`UPDATE incidents SET status='closed', closed_at=?, closed_by=?, last_activity_at=? WHERE id=? AND status='active'`)
        .run(now, by, now, id).changes === 1
    );
  }

  touch(id: string, now: number): void {
    this.db.prepare('UPDATE incidents SET last_activity_at = ? WHERE id = ?').run(now, id);
  }

  droneIds(id: string): string[] {
    const rows = this.db.prepare('SELECT drone_id FROM incident_drones WHERE incident_id = ? ORDER BY drone_id').all(id);
    return (rows as Array<{ drone_id: string }>).map((r) => r.drone_id);
  }

  setDrones(id: string, droneIds: string[]): void {
    this.db.prepare('DELETE FROM incident_drones WHERE incident_id = ?').run(id);
    const ins = this.db.prepare('INSERT INTO incident_drones (incident_id, drone_id) VALUES (?, ?)');
    for (const d of droneIds) ins.run(id, d);
  }
}
