import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { serverClock, useNow } from '../clock';
import { useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { ago, duration, titleCase } from '../status';
import { SeverityBadge } from './ui';

export function IncidentHeader({ actions }: { actions?: ReactNode }) {
  const incident = useIncidentStore((s) => s.incident);
  const guest = useIncidentStore((s) => s.me?.role === 'responder');
  const now = useNow();
  if (!incident) return null;
  return (
    <header className="ir-header">
      {guest ? null : (
        <Link to="/incidents" className="ir-back" aria-label="All incidents">
          ‹
        </Link>
      )}
      <div className="ir-title">
        <h1>{incident.title}</h1>
        <div className="ir-sub">
          <span className={`status status-${incident.status}`} data-testid="incident-status">
            {incident.status}
          </span>
          <SeverityBadge severity={incident.severity} />
          <span className="hide-s">{titleCase(incident.type)}</span>
          <span className="mono">{duration((incident.closedAt ?? now) - incident.createdAt)}</span>
        </div>
      </div>
      <div className="ir-actions">{actions}</div>
    </header>
  );
}

/** Says plainly when the page is not in sync, and what is still waiting to be sent. */
export function ConnectionBar() {
  const socket = useIncidentStore((s) => s.socket);
  const outbox = useIncidentStore((s) => s.outbox);
  const simulator = useIncidentStore((s) => s.simulatorConnected);
  const incident = useIncidentStore((s) => s.incident);
  const readOnly = useIncidentStore(selectReadOnly);
  const { client } = useIncident();
  const now = useNow();
  const [lostAt, setLostAt] = useState<number | null>(null);
  const online = socket === 'connected';

  useEffect(() => {
    setLostAt(online ? null : serverClock.now());
  }, [online]);

  const other = outbox.filter((i) => i.action.kind !== 'message');
  const failed = other.filter((i) => i.status === 'failed');
  const waiting = other.length - failed.length;
  return (
    <>
      {!online && (
        <div className="ir-bar bar-warn" role="status" data-testid="connection-bar">
          {socket === 'connecting' ? 'Connecting…' : 'Connection lost. Reconnecting…'}
          {incident && lostAt !== null && socket !== 'connecting' && ` Everything shown was last in sync ${ago(now - lostAt)}.`}
        </div>
      )}
      {online && !readOnly && !simulator && (
        <div className="ir-bar bar-error" role="status">
          The drone system is disconnected. Drone data below is the last received.
        </div>
      )}
      {waiting > 0 && (
        <div className="ir-bar bar-warn" role="status">
          {waiting} update{waiting === 1 ? '' : 's'} not delivered yet{online ? ', sending…' : ', will be sent when the connection returns.'}
        </div>
      )}
      {failed.map((i) => (
        <div key={i.clientId} className="ir-bar bar-error" role="alert">
          An update was not saved: {i.error}
          <button type="button" className="link" onClick={() => client?.outbox.retry(i.clientId)}>
            Try again
          </button>
          <button type="button" className="link" onClick={() => client?.outbox.discard(i.clientId)}>
            Discard
          </button>
        </div>
      ))}
    </>
  );
}
