import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';

export type Db = Database.Database;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS incidents (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL, severity TEXT NOT NULL,
  description TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL, status TEXT NOT NULL,
  created_at INTEGER NOT NULL, created_by TEXT NOT NULL, closed_at INTEGER, closed_by TEXT,
  last_activity_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS incident_drones (
  incident_id TEXT NOT NULL REFERENCES incidents(id), drone_id TEXT NOT NULL,
  PRIMARY KEY (incident_id, drone_id)
);
CREATE TABLE IF NOT EXISTS participants (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), name TEXT NOT NULL,
  role TEXT NOT NULL, joined_at INTEGER NOT NULL, left_at INTEGER, last_seen_at INTEGER,
  location_status TEXT NOT NULL DEFAULT 'off', lat REAL, lng REAL, accuracy REAL, location_at INTEGER
);
CREATE INDEX IF NOT EXISTS participants_incident ON participants(incident_id);
CREATE TABLE IF NOT EXISTS invitations (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), token_hash TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
  revoked_at INTEGER, uses INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id),
  participant_id TEXT NOT NULL REFERENCES participants(id), invitation_id TEXT,
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_participant ON sessions(participant_id);
CREATE TABLE IF NOT EXISTS chat_groups (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), name TEXT NOT NULL,
  member_ids TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  incident_id TEXT NOT NULL REFERENCES incidents(id), client_id TEXT NOT NULL, sender_id TEXT NOT NULL,
  kind TEXT NOT NULL, target_id TEXT, body TEXT NOT NULL, context TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_incident ON messages(incident_id, seq);
CREATE TABLE IF NOT EXISTS markers (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), category TEXT NOT NULL,
  subtype TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL, severity TEXT,
  lat REAL NOT NULL, lng REAL NOT NULL, radius_m REAL, points TEXT,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, removed_at INTEGER
);
CREATE INDEX IF NOT EXISTS markers_incident ON markers(incident_id);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), participant_id TEXT NOT NULL,
  mime TEXT NOT NULL, size INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS observations (
  id TEXT PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id), text TEXT NOT NULL, media_id TEXT,
  lat REAL, lng REAL, drone_id TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS observations_incident ON observations(incident_id);
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, incident_id TEXT NOT NULL REFERENCES incidents(id),
  at INTEGER NOT NULL, type TEXT NOT NULL, actor_id TEXT, actor_name TEXT, summary TEXT NOT NULL,
  important INTEGER NOT NULL, data TEXT NOT NULL, audience TEXT
);
CREATE INDEX IF NOT EXISTS events_incident ON events(incident_id, seq);
CREATE TABLE IF NOT EXISTS actions (
  participant_id TEXT NOT NULL, client_id TEXT NOT NULL, result_id TEXT NOT NULL,
  PRIMARY KEY (participant_id, client_id)
);
`;

/** Opens the SQLite file under `dataDir`, or an in-memory database when it is ':memory:'. */
export function openDb(dataDir: string): Db {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true });
    file = join(dataDir, 'incidents.db');
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  return db;
}
