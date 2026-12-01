import { useNow } from '../clock';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { activeAlerts, ago, dateTime, duration, titleCase } from '../status';
import { MapLink, Panel, SeverityBadge } from './ui';

export function SummaryPanel() {
  const now = useNow();
  const s = useIncidentStore();
  const readOnly = useIncidentStore(selectReadOnly);
  const i = s.incident;
  if (!i) return null;
  const people = Object.values(s.participants).filter((p) => p.leftAt === null);
  const connected = people.filter((p) => p.connection === 'connected').length;
  const alerts = readOnly ? [] : activeAlerts(s, now);
  const lastActivity = Math.max(i.lastActivityAt, s.events[0]?.at ?? 0);
  return (
    <>
      <Panel title="Incident">
        {i.description && <p>{i.description}</p>}
        <dl className="ir-kv">
          <dt>Type</dt>
          <dd>{titleCase(i.type)}</dd>
          <dt>Severity</dt>
          <dd>
            <SeverityBadge severity={i.severity} />
          </dd>
          <dt>Location</dt>
          <dd>
            <MapLink at={i.location} />
          </dd>
          <dt>Opened</dt>
          <dd>
            {dateTime(i.createdAt)} by {i.createdBy}
          </dd>
          {i.closedAt !== null && (
            <>
              <dt>Closed</dt>
              <dd>
                {dateTime(i.closedAt)} by {i.closedBy}
              </dd>
            </>
          )}
          <dt>Duration</dt>
          <dd>{duration((i.closedAt ?? now) - i.createdAt)}</dd>
          <dt>People</dt>
          <dd>{readOnly ? Object.keys(s.participants).length : `${connected} connected of ${people.length}`}</dd>
          <dt>Drones</dt>
          <dd>{i.droneIds.length}</dd>
          <dt>Last activity</dt>
          <dd>{ago(now - lastActivity)}</dd>
        </dl>
      </Panel>
      {!readOnly && (
        <Panel title={`Active alerts (${alerts.length})`}>
          {alerts.length === 0 && <p className="muted">No active alerts.</p>}
          <ul className="ir-list" data-testid="alerts">
            {alerts.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className={`ir-alert alert-${a.level}`}
                  onClick={() => {
                    s.select(a.target);
                    const m = a.target.kind === 'marker' ? s.markers[a.target.id] : null;
                    if (m) s.focusOn(m.location);
                  }}
                >
                  <span>{a.text}</span>
                  {a.at !== null && <em>{ago(now - a.at)}</em>}
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </>
  );
}
