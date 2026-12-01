import type {
  ChatMessage,
  CreateIncidentRequest,
  DeviceInfo,
  Incident,
  IncidentListItem,
  IncidentSnapshot,
  Invitation,
  LatLng,
  MediaRef,
  SessionGrant,
  TimelineEvent,
} from '@cockpit/protocol';
import { config } from '../config';
import { operator } from './session';

export class RequestError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type Headers = Record<string, string>;

async function send(path: string, method: string, headers: Headers, body?: BodyInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${config.apiUrl}${path}`, { method, headers, body });
  } catch {
    throw new RequestError('The server cannot be reached. Check your connection and try again.', 'network', 0);
  }
  if (res.ok) return res;
  const json = (await res.json().catch(() => null)) as { error?: string; code?: string } | null;
  throw new RequestError(json?.error ?? `The request failed (${res.status}).`, json?.code ?? 'unknown', res.status);
}

async function json<T>(path: string, method: string, headers: Headers, body?: unknown): Promise<T> {
  const h = body === undefined ? headers : { ...headers, 'content-type': 'application/json' };
  const res = await send(path, method, h, body === undefined ? undefined : JSON.stringify(body));
  return (await res.json()) as T;
}

const op = (): Headers => ({ 'x-operator-key': operator.key() ?? '' });

export interface FleetDrone extends DeviceInfo {
  position: LatLng | null;
}

export const operatorApi = {
  verify: () => json<{ ok: true }>('/api/operator/verify', 'GET', op()),
  drones: () => json<{ drones: FleetDrone[] }>('/api/operator/drones', 'GET', op()),
  list: () => json<{ incidents: IncidentListItem[] }>('/api/operator/incidents', 'GET', op()),
  create: (body: CreateIncidentRequest) => json<{ incident: Incident; session: SessionGrant }>('/api/operator/incidents', 'POST', op(), body),
  open: (id: string, name: string) => json<SessionGrant>(`/api/operator/incidents/${id}/session`, 'POST', op(), { name }),
};

export interface InvitationPreview {
  incidentId: string;
  title: string;
  type: Incident['type'];
  severity: Incident['severity'];
  createdBy: string;
}

export const joinApi = {
  preview: (token: string) => json<InvitationPreview>('/api/join/preview', 'POST', {}, { token }),
  join: (token: string, displayName: string) => json<SessionGrant>('/api/join', 'POST', {}, { token, displayName }),
};

export function incidentApi(incidentId: string, token: string) {
  const base = `/api/incidents/${incidentId}`;
  const auth: Headers = { authorization: `Bearer ${token}` };
  const page = (before: number | undefined, limit: number) => `limit=${limit}${before ? `&before=${before}` : ''}`;
  return {
    snapshot: () => json<IncidentSnapshot>(`${base}/snapshot`, 'GET', auth),
    events: (before?: number, limit = 50) => json<{ events: TimelineEvent[] }>(`${base}/events?${page(before, limit)}`, 'GET', auth),
    messages: (before?: number, limit = 50) => json<{ messages: ChatMessage[] }>(`${base}/messages?${page(before, limit)}`, 'GET', auth),
    close: () => json<{ incident: Incident }>(`${base}/close`, 'POST', auth, {}),
    fleet: () => json<{ drones: DeviceInfo[] }>(`${base}/fleet`, 'GET', auth),
    setDrones: (droneIds: string[]) => json<{ incident: Incident }>(`${base}/drones`, 'PUT', auth, { droneIds }),
    invitations: () => json<{ invitations: Invitation[] }>(`${base}/invitations`, 'GET', auth),
    invite: (label: string, expiresInMinutes: number) =>
      json<{ invitation: Invitation; token: string; guestUrl: string }>(`${base}/invitations`, 'POST', auth, { label, expiresInMinutes }),
    revoke: (id: string, removeParticipants: boolean) =>
      json<{ ok: true }>(`${base}/invitations/${id}?removeParticipants=${removeParticipants ? 1 : 0}`, 'DELETE', auth),
    removeParticipant: (id: string) => json<{ ok: true }>(`${base}/participants/${id}`, 'DELETE', auth),
    upload: async (file: File): Promise<MediaRef> => {
      const res = await send(`${base}/media`, 'POST', { ...auth, 'content-type': file.type || 'application/octet-stream' }, file);
      return ((await res.json()) as { media: MediaRef }).media;
    },
    /** Video handshake through the backend, which checks that this person may see this drone. */
    whep: (droneId: string) => ({ url: `${config.apiUrl}${base}/drones/${encodeURIComponent(droneId)}/whep`, headers: auth }),
    /** Files need the session header, so they are fetched rather than linked. */
    mediaBlob: async (id: string): Promise<Blob> => (await send(`${base}/media/${id}`, 'GET', auth)).blob(),
    report: async (): Promise<Blob> => (await send(`${base}/report`, 'GET', auth)).blob(),
  };
}

export type IncidentApi = ReturnType<typeof incidentApi>;
