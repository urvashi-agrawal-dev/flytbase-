import type { ReactNode } from 'react';
import { useNow } from '../clock';
import { useAct } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { ago, coords, dateTime, locationFreshness, titleCase } from '../status';
import { DroneCard } from './DronesPanel';
import { ObservationItem } from './ReportsPanel';
import { FreshnessBadge, SeverityBadge } from './ui';

function MarkerDetail({ id }: { id: string }) {
  const m = useIncidentStore((s) => s.markers[id]);
  const me = useIncidentStore((s) => s.me);
  const readOnly = useIncidentStore(selectReadOnly);
  const select = useIncidentStore((s) => s.select);
  const act = useAct();
  if (!m) return null;
  const canRemove = !readOnly && m.removedAt === null && (me?.role === 'commander' || me?.id === m.createdBy);
  return (
    <>
      <div className="ir-row">
        <b>{m.title || titleCase(m.subtype) || titleCase(m.category)}</b>
        {m.severity && <SeverityBadge severity={m.severity} />}
      </div>
      <div className="muted">
        {titleCase(m.category)}
        {m.subtype && ` · ${titleCase(m.subtype)}`}
        {m.radiusM && ` · radius ${m.radiusM} m`}
      </div>
      {m.description && <p>{m.description}</p>}
      <div className="muted">
        Reported by {m.createdByName}, {dateTime(m.createdAt)}
        <br />
        {coords(m.location)}
        {m.removedAt !== null && <> · cleared {dateTime(m.removedAt)}</>}
      </div>
      {canRemove && (
        <button type="button" className="btn btn-small" onClick={() => {
            act({ kind: 'marker.remove', markerId: m.id });
            select(null);
          }}>
          Clear from map
        </button>
      )}
    </>
  );
}

function ParticipantDetail({ id }: { id: string }) {
  const p = useIncidentStore((s) => s.participants[id]);
  const now = useNow();
  const fresh = useIncidentStore((s) => (p ? locationFreshness(p, now, s) : 'unavailable'));
  if (!p) return null;
  return (
    <>
      <b>{p.name}</b>
      <div className="muted">
        {titleCase(p.role)} · {titleCase(p.connection)}
      </div>
      <div className="ir-row">
        <FreshnessBadge state={fresh} at={p.location?.at} />
      </div>
      {p.location && (
        <div className="muted">
          {coords(p.location)}
          {p.location.accuracy !== null && ` · ±${Math.round(p.location.accuracy)} m`}
          <br />
          Position from {ago(now - p.location.at)}
        </div>
      )}
    </>
  );
}

/** Details of whatever was tapped on the map. */
export function SelectionCard() {
  const selection = useIncidentStore((s) => s.selection);
  const select = useIncidentStore((s) => s.select);
  const incident = useIncidentStore((s) => s.incident);
  const devices = useIncidentStore((s) => s.devices);
  const observations = useIncidentStore((s) => s.observations);
  if (!selection || !incident) return null;

  let body: ReactNode = null;
  if (selection.kind === 'incident') {
    body = (
      <>
        <div className="ir-row">
          <b>{incident.title}</b>
          <SeverityBadge severity={incident.severity} />
        </div>
        <div className="muted">
          {titleCase(incident.type)} · {coords(incident.location)}
        </div>
        {incident.description && <p>{incident.description}</p>}
      </>
    );
  } else if (selection.kind === 'marker') body = <MarkerDetail id={selection.id} />;
  else if (selection.kind === 'participant') body = <ParticipantDetail id={selection.id} />;
  else if (selection.kind === 'observation') {
    const o = observations.find((x) => x.id === selection.id);
    body = o ? (
      <ul className="ir-list">
        <ObservationItem o={o} />
      </ul>
    ) : null;
  } else {
    const d = devices.find((x) => x.id === selection.id && x.type === 'drone');
    body = d ? <DroneCard drone={d} open={false} onToggle={() => undefined} /> : null;
  }
  if (!body) return null;
  return (
    <aside className={`ir-selection sel-${selection.kind}`} data-testid="selection">
      <button type="button" className="ir-close" aria-label="Close details" onClick={() => select(null)}>
        ×
      </button>
      {body}
    </aside>
  );
}
