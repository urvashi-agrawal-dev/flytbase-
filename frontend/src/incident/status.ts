import { classifyAge, droneFreshness } from '@cockpit/protocol';
import type { Freshness, Participant } from '@cockpit/protocol';
import { bug } from '../bugs';
import type { IncidentState } from './incident.store';

export const label = (s: string): string => s.replace(/_/g, ' ');
export const titleCase = (s: string): string => label(s).replace(/^./, (c) => c.toUpperCase());

export function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export const clockTime = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const dateTime = (ms: number): string => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
export const coords = (p: { lat: number; lng: number }): string => `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`;

export type LinkState = Pick<IncidentState, 'telemetry' | 'devices' | 'simulatorConnected' | 'freshness' | 'socket'>;

/** Disconnected also when this page has lost its connection: it cannot know what is current. */
export function droneLink(s: LinkState, droneId: string, now: number): Freshness {
  if (s.socket !== 'connected' && s.devices.some((d) => d.id === droneId)) return 'disconnected';
  if (bug('stale-live') && s.telemetry[droneId]?.heartbeat && s.simulatorConnected) return 'live';
  return droneFreshness(s.telemetry[droneId], {
    now,
    simulatorConnected: s.simulatorConnected,
    known: s.devices.some((d) => d.id === droneId),
    config: s.freshness,
  });
}

/** Time of the newest periodic sample from a device, or null when there has been none. */
export function lastUpdate(s: LinkState, deviceId: string): number | null {
  const t = s.telemetry[deviceId];
  const times = [t?.heartbeat?.receivedAt, t?.global_position?.receivedAt].filter((x): x is number => x !== undefined);
  return times.length ? Math.max(...times) : null;
}

/** A position stays visible after sharing stops, but is never called live unless it really is. */
export function locationFreshness(p: Participant, now: number, s: Pick<IncidentState, 'freshness' | 'socket'>): Freshness {
  if (!p.location) return 'unavailable';
  if (s.socket !== 'connected') return 'disconnected';
  const byAge = classifyAge(now - p.location.at, s.freshness.location);
  if (p.leftAt !== null || p.connection === 'disconnected') return 'disconnected';
  if (p.locationStatus !== 'sharing') return 'stale';
  if (p.connection === 'reconnecting' && byAge === 'live') return 'delayed';
  return byAge;
}

export interface ActiveAlert {
  id: string;
  level: 'warning' | 'error';
  text: string;
  at: number | null;
  target: { kind: 'marker' | 'drone'; id: string };
}

export const DRONE_ALERT_WINDOW_MS = 10 * 60_000;

export function activeAlerts(s: IncidentState, now: number): ActiveAlert[] {
  const out: ActiveAlert[] = [];
  for (const id of s.incident?.droneIds ?? []) {
    const link = droneLink(s, id, now);
    if (link === 'live' || link === 'delayed') continue;
    const name = s.devices.find((d) => d.id === id)?.name ?? id;
    out.push({ id: `link:${id}`, level: link === 'stale' ? 'warning' : 'error', text: `${name} telemetry ${link}`, at: lastUpdate(s, id), target: { kind: 'drone', id } });
  }
  for (const m of Object.values(s.markers)) {
    if (m.category !== 'hazard' || m.removedAt !== null || (m.severity !== 'high' && m.severity !== 'critical')) continue;
    out.push({
      id: `hazard:${m.id}`,
      level: m.severity === 'critical' ? 'error' : 'warning',
      text: `${titleCase(m.subtype)} (${m.severity})${m.description ? `: ${m.description}` : ''}`,
      at: m.createdAt,
      target: { kind: 'marker', id: m.id },
    });
  }
  s.droneAlerts.forEach((a, i) => {
    if (a.level === 'info' || now - a.timestamp > DRONE_ALERT_WINDOW_MS) return;
    out.push({ id: `drone:${a.deviceId}:${a.timestamp}:${i}`, level: a.level === 'error' ? 'error' : 'warning', text: a.message, at: a.timestamp, target: { kind: 'drone', id: a.deviceId } });
  });
  return out;
}

export const END_REASONS: Record<string, { title: string; text: string }> = {
  incident_closed: { title: 'Incident closed', text: 'The commander closed this incident. Guest access has ended.' },
  removed: { title: 'Access removed', text: 'A commander removed you from this incident.' },
  left: { title: 'You left the incident', text: 'To come back, open the invitation link again.' },
  session_revoked: { title: 'Access ended', text: 'Your access to this incident was revoked. Ask the commander for a new link.' },
  session_expired: { title: 'Session expired', text: 'Open a current invitation link to join again.' },
  unauthorized: { title: 'No access', text: 'This browser has no access to the incident. Open your invitation link.' },
};
