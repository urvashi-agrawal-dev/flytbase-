import { useState } from 'react';
import type { LatLng, TimelineEvent } from '@cockpit/protocol';
import { useIncident } from '../context';
import { useIncidentStore } from '../incident.store';
import { clockTime, dateTime, titleCase } from '../status';
import { ErrorText, MapLink, Panel, SeverityBadge, useRequest } from './ui';

const PAGE = 50;

const GROUPS = {
  all: 'All activity',
  important: 'Important only',
  message: 'Messages',
  drone: 'Drones',
  participant: 'People',
  marker: 'Map and hazards',
  observation: 'Observations',
} as const;
type Group = keyof typeof GROUPS;

const inGroup = (e: TimelineEvent, g: Group) => g === 'all' || (g === 'important' ? e.important : e.type.split('.')[0] === g);

export function EventRow({ event, showDate }: { event: TimelineEvent; showDate?: boolean }) {
  const location = event.data.location as LatLng | null | undefined;
  return (
    <li className={`ir-event ev-${event.type.split('.')[0]} ${event.important ? 'important' : ''}`}>
      <time title={dateTime(event.at)}>{showDate ? dateTime(event.at) : clockTime(event.at)}</time>
      <span>
        {event.summary}
        {location && (
          <>
            {' '}
            <MapLink at={location}>map</MapLink>
          </>
        )}
      </span>
    </li>
  );
}

export function TimelinePanel({ showDate }: { showDate?: boolean }) {
  const { api } = useIncident();
  const events = useIncidentStore((s) => s.events);
  const total = useIncidentStore((s) => s.catchUp?.totalEvents ?? 0);
  const addEvents = useIncidentStore((s) => s.addEvents);
  const [group, setGroup] = useState<Group>('all');
  const [done, setDone] = useState(false);
  const { busy, error, run } = useRequest();
  const shown = events.filter((e) => inGroup(e, group));
  const more = !done && events.length < total;

  const older = () =>
    run(async () => {
      const r = await api.events(events.at(-1)?.seq, PAGE);
      addEvents(r.events);
      if (r.events.length < PAGE) setDone(true);
    });

  return (
    <Panel
      title="Timeline"
      action={
        <select aria-label="Filter timeline" value={group} onChange={(e) => setGroup(e.target.value as Group)}>
          {Object.entries(GROUPS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      }
    >
      <ul className="ir-timeline" data-testid="timeline">
        {shown.map((e) => (
          <EventRow key={e.seq} event={e} showDate={showDate} />
        ))}
        {shown.length === 0 && <li className="muted">Nothing here yet.</li>}
      </ul>
      <ErrorText>{error}</ErrorText>
      {more && (
        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void older()}>
          Load earlier activity
        </button>
      )}
    </Panel>
  );
}

/** What a late joiner needs, counted from stored events. */
export function CatchUpPanel({ onClose }: { onClose: () => void }) {
  const c = useIncidentStore((s) => s.catchUp);
  const markers = useIncidentStore((s) => s.markers);
  if (!c) return null;
  // Listed in full: a busy drone link can push a hazard out of the recent events.
  const hazards = Object.values(markers).filter((m) => m.category === 'hazard' && m.removedAt === null);
  const facts: Array<[number, string]> = [
    [c.participantsJoined, 'people'],
    [c.openHazards, 'open hazards'],
    [c.zones, 'zones'],
    [c.stagingPoints, 'staging points'],
    [c.messages, 'messages to all'],
    [c.observations, 'observations'],
  ];
  return (
    <section className="ir-catchup" data-testid="catch-up">
      <header>
        <h2>What has happened so far</h2>
        <button type="button" className="btn btn-small" onClick={onClose}>
          Close
        </button>
      </header>
      <p className="muted">
        Started {dateTime(c.startedAt)}, {c.totalEvents} recorded events.
      </p>
      <ul className="ir-facts">
        {facts.map(([n, text]) => (
          <li key={text}>
            <b>{n}</b> {text}
          </li>
        ))}
      </ul>
      {hazards.length > 0 && (
        <>
          <h3>Open hazards</h3>
          <ul className="ir-list" data-testid="catch-up-hazards">
            {hazards.map((m) => (
              <li key={m.id} className="ir-row">
                {m.severity && <SeverityBadge severity={m.severity} />}
                <span className="grow">
                  {titleCase(m.subtype)}
                  {m.description && `: ${m.description}`}
                </span>
                <MapLink at={m.location}>map</MapLink>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>Recent events</h3>
      <ul className="ir-timeline">
        {c.recentImportant.map((e) => (
          <EventRow key={e.seq} event={e} />
        ))}
      </ul>
    </section>
  );
}
