import { createContext, useContext } from 'react';
import type { IncidentAction } from '@cockpit/protocol';
import type { IncidentApi } from './api';
import type { IncidentClient } from './incident-client';
import type { LocationSharing } from './use-location';

export interface IncidentContextValue {
  api: IncidentApi;
  /** Absent in history, where nothing is live. */
  client: IncidentClient | null;
  location: LocationSharing | null;
}

export const IncidentContext = createContext<IncidentContextValue | null>(null);

export function useIncident(): IncidentContextValue {
  const v = useContext(IncidentContext);
  if (!v) throw new Error('IncidentContext is missing');
  return v;
}

export function useAct(): (action: IncidentAction) => void {
  const { client } = useIncident();
  return (action) => void client?.act(action);
}
