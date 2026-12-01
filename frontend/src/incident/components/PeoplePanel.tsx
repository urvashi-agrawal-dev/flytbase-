import { useEffect, useState } from 'react';
import type { Invitation, Participant } from '@cockpit/protocol';
import { useNow } from '../clock';
import { useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { ago, clockTime, dateTime, locationFreshness, titleCase } from '../status';
import { ErrorText, FreshnessBadge, MapLink, Panel, useRequest } from './ui';

const LOCATION_TEXT: Record<Participant['locationStatus'], string> = {
  off: 'Not sharing location',
  sharing: 'Sharing location',
  denied: 'Location permission denied',
  unavailable: 'Location unavailable',
};

function PersonRow({ p }: { p: Participant }) {
  const now = useNow();
  const { api } = useIncident();
  const me = useIncidentStore((s) => s.me);
  const readOnly = useIncidentStore(selectReadOnly);
  const fresh = useIncidentStore((s) => locationFreshness(p, now, s));
  const { error, run, busy } = useRequest();
  const canRemove = !readOnly && me?.role === 'commander' && p.role === 'responder' && p.leftAt === null;
  // While this page is offline it cannot know who else is connected.
  const synced = useIncidentStore((s) => s.socket === 'connected');
  const state = p.leftAt !== null ? 'left' : !synced && !readOnly ? 'unknown' : p.connection;
  return (
    <li className="ir-person" data-testid={`person-${p.name}`} data-state={state}>
      <header>
        <b>
          {p.name}
          {p.id === me?.id ? ' (you)' : ''}
        </b>
        {readOnly ? null : <span className={`conn conn-${state}`}>{titleCase(state)}</span>}
      </header>
      <div className="muted">
        {titleCase(p.role)} · joined {clockTime(p.joinedAt)}
        {readOnly && p.leftAt !== null && ` · left ${clockTime(p.leftAt)}`}
        {!readOnly && state !== 'connected' && p.lastSeenAt !== null && ` · last seen ${ago(now - p.lastSeenAt)}`}
      </div>
      <div className="ir-row">
        {p.location ? (
          <>
            {readOnly ? null : <FreshnessBadge state={fresh} at={p.location.at} />}
            <MapLink at={p.location}>{fresh === 'live' && !readOnly ? 'Show on map' : 'Show last known'}</MapLink>
            <span className="muted">updated {clockTime(p.location.at)}</span>
          </>
        ) : (
          <span className="muted">{readOnly ? 'No location was shared' : LOCATION_TEXT[p.locationStatus]}</span>
        )}
        {!readOnly && p.location && p.locationStatus !== 'sharing' && <span className="muted">{LOCATION_TEXT[p.locationStatus]}</span>}
        {canRemove && (
          <button
            type="button"
            className="link danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remove ${p.name} from this incident?`)) void run(async () => void (await api.removeParticipant(p.id)));
            }}
          >
            Remove
          </button>
        )}
      </div>
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

function ShareLocation() {
  const { location } = useIncident();
  if (!location) return null;
  const on = location.status === 'sharing';
  return (
    <div className="ir-share">
      <div className="ir-row">
        <span>{LOCATION_TEXT[location.status]}</span>
        <button type="button" className={`btn btn-small ${on ? '' : 'btn-primary'}`} onClick={on ? location.stop : location.start}>
          {on ? 'Stop sharing' : 'Share my location'}
        </button>
      </div>
      <ErrorText>{location.error}</ErrorText>
    </div>
  );
}

const EXPIRY = [
  { minutes: 60, text: '1 hour' },
  { minutes: 8 * 60, text: '8 hours' },
  { minutes: 24 * 60, text: '24 hours' },
  { minutes: 7 * 24 * 60, text: '7 days' },
];

function Invitations() {
  const { api } = useIncident();
  const now = useNow();
  const [list, setList] = useState<Invitation[]>([]);
  const [label, setLabel] = useState('');
  const [minutes, setMinutes] = useState(8 * 60);
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const { busy, error, run } = useRequest();

  const reload = async () => setList((await api.invitations()).invitations);
  // Someone joining changes the use counts.
  const people = useIncidentStore((s) => Object.keys(s.participants).length);
  useEffect(() => {
    void run(reload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, people]);

  const create = () =>
    run(async () => {
      const r = await api.invite(label, minutes);
      setLink(`${r.guestUrl || window.location.origin}/join/${r.token}`);
      setCopied(false);
      setLabel('');
      await reload();
    });

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      document.querySelector<HTMLInputElement>('#invite-link')?.select();
    }
  };

  const revoke = (i: Invitation) => {
    if (!window.confirm(`Revoke "${i.label}"? Nobody new can join with it.`)) return;
    const remove = i.uses > 0 && window.confirm(`Also remove the people who joined with it (${i.uses})?\n\nOK removes them. Cancel lets them stay.`);
    void run(async () => {
      await api.revoke(i.id, remove);
      await reload();
    });
  };

  return (
    <Panel title="Invitations">
      <div className="ir-form">
        <input value={label} maxLength={60} placeholder="Who is it for? (optional)" aria-label="Invitation label" onChange={(e) => setLabel(e.target.value)} />
        <div className="ir-row">
          <select aria-label="Invitation expires after" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {EXPIRY.map((x) => (
              <option key={x.minutes} value={x.minutes}>
                Expires in {x.text}
              </option>
            ))}
          </select>
          <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={() => void create()}>
            Create link
          </button>
        </div>
        {link && (
          <>
            <div className="ir-row">
              <input id="invite-link" data-testid="invite-link" readOnly value={link} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
              <button type="button" className="btn btn-small" onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            <p className="muted">Copy it now. Only a hash is stored, so it cannot be shown again.</p>
          </>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
      <ul className="ir-list">
        {list.map((i) => {
          const state = i.revokedAt !== null ? 'Revoked' : i.expiresAt <= now ? 'Expired' : 'Active';
          return (
            <li key={i.id} className="ir-row">
              <span className="grow">
                <b>{i.label}</b>
                <span className="muted">
                  {' '}
                  {state} · used {i.uses}× · {state === 'Active' ? `until ${dateTime(i.expiresAt)}` : `created ${dateTime(i.createdAt)}`}
                </span>
              </span>
              {state === 'Active' && (
                <button type="button" className="link danger" onClick={() => revoke(i)}>
                  Revoke
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

export function PeoplePanel() {
  const participants = useIncidentStore((s) => s.participants);
  const role = useIncidentStore((s) => s.me?.role);
  const readOnly = useIncidentStore(selectReadOnly);
  const order = { connected: 0, reconnecting: 1, disconnected: 2 };
  const people = Object.values(participants).sort((a, b) => Number(a.leftAt !== null) - Number(b.leftAt !== null) || order[a.connection] - order[b.connection] || a.joinedAt - b.joinedAt);
  const here = people.filter((p) => p.connection === 'connected' && p.leftAt === null).length;
  return (
    <>
      <Panel title={readOnly ? `Participants (${people.length})` : `Participants (${here} connected of ${people.length})`}>
        {!readOnly && <ShareLocation />}
        <ul className="ir-list">
          {people.map((p) => (
            <PersonRow key={p.id} p={p} />
          ))}
        </ul>
      </Panel>
      {role === 'commander' && !readOnly && <Invitations />}
    </>
  );
}
