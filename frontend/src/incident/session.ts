import type { SessionGrant } from '@cockpit/protocol';

/** This browser's access to one incident. Kept so a refresh does not lose the session. */
export interface StoredSession extends SessionGrant {
  name: string;
}

const key = (incidentId: string) => `incident-session:${incidentId}`;
const OPERATOR_KEY = 'incident-operator-key';
const OPERATOR_NAME = 'incident-operator-name';

function read(store: Storage, k: string): string | null {
  try {
    return store.getItem(k);
  } catch {
    return null;
  }
}

function write(store: Storage, k: string, v: string | null): void {
  try {
    if (v === null) store.removeItem(k);
    else store.setItem(k, v);
  } catch {
    // Storage can be blocked; the session then lasts until the page is closed.
  }
}

export function loadSession(incidentId: string): StoredSession | null {
  const raw = read(localStorage, key(incidentId));
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as StoredSession;
    return s.token && s.incidentId === incidentId ? s : null;
  } catch {
    return null;
  }
}

export const saveSession = (s: StoredSession): void => write(localStorage, key(s.incidentId), JSON.stringify(s));
export const clearSession = (incidentId: string): void => write(localStorage, key(incidentId), null);

export const operator = {
  key: () => read(sessionStorage, OPERATOR_KEY),
  setKey: (v: string | null) => write(sessionStorage, OPERATOR_KEY, v),
  name: () => read(localStorage, OPERATOR_NAME) ?? '',
  setName: (v: string) => write(localStorage, OPERATOR_NAME, v),
};
