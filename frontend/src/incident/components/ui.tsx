import { useState, type ReactNode } from 'react';
import type { Freshness, LatLng, Severity } from '@cockpit/protocol';
import { useNow } from '../clock';
import { useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { ago, coords } from '../status';

const FRESHNESS_LABEL: Record<Freshness, string> = {
  live: 'Live',
  delayed: 'Delayed',
  stale: 'Stale',
  disconnected: 'Disconnected',
  unavailable: 'Unavailable',
};

export function FreshnessBadge({ state, at }: { state: Freshness; at?: number | null }) {
  const now = useNow();
  return (
    <span className={`fresh fresh-${state}`} data-testid="freshness" data-state={state}>
      <i aria-hidden />
      {FRESHNESS_LABEL[state]}
      {at != null && state !== 'live' && <em>{ago(now - at)}</em>}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`sev sev-${severity}`}>{severity}</span>;
}

export function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="ir-panel">
      <header>
        <h2>{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? (
    <p className="ir-error" role="alert">
      {children}
    </p>
  ) : null;
}

/** Runs an async request with busy and error state. */
export function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

/** Jumps the shared map to a position. */
export function MapLink({ at, children }: { at: LatLng; children?: ReactNode }) {
  const focusOn = useIncidentStore((s) => s.focusOn);
  return (
    <button type="button" className="link" onClick={() => focusOn(at)}>
      {children ?? coords(at)}
    </button>
  );
}

/** Position picker: the map point, this device, or a drone's last known position. */
export function LocationField({ value, onChange }: { value: LatLng | null; onChange: (p: LatLng | null) => void }) {
  const { location } = useIncident();
  const readOnly = useIncidentStore(selectReadOnly);
  if (readOnly) return null;
  return (
    <div className="ir-location">
      <span className={value ? '' : 'muted'}>{value ? coords(value) : 'Tap the map to set a position'}</span>
      {location?.position && (
        <button type="button" className="link" onClick={() => onChange(location.position)}>
          Use my location
        </button>
      )}
      {value && (
        <button type="button" className="link" onClick={() => onChange(null)}>
          Clear
        </button>
      )}
    </div>
  );
}
