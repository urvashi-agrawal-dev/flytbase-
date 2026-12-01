import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { INCIDENT_TYPES, SEVERITIES } from '@cockpit/protocol';
import type { IncidentListItem, IncidentType, Severity } from '@cockpit/protocol';
import { RequestError, operatorApi, type FleetDrone } from '../api';
import { ErrorText, SeverityBadge, useRequest } from '../components/ui';
import { loadSession, operator, saveSession } from '../session';
import { ago, dateTime, duration, titleCase } from '../status';
import '../incident.css';

const REFRESH_MS = 10_000;

function OperatorSignIn({ onDone }: { onDone: () => void }) {
  const [name, setName] = useState(operator.name());
  const [key, setKey] = useState('');
  const { busy, error, run } = useRequest();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      operator.setKey(key);
      try {
        await operatorApi.verify();
      } catch (err) {
        operator.setKey(null);
        throw err;
      }
      operator.setName(name.trim());
      onDone();
    });
  };
  return (
    <main className="ir-center">
      <form className="ir-card ir-form" onSubmit={submit}>
        <h1>Live Incident Response</h1>
        <p className="muted">Operators create and review incidents. Joining one? Open the invitation link you were sent instead.</p>
        <label>
          Your name
          <input value={name} maxLength={60} autoComplete="name" required onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Operator key
          <input type="password" value={key} autoComplete="off" required onChange={(e) => setKey(e.target.value)} />
        </label>
        <ErrorText>{error}</ErrorText>
        <button className="btn btn-primary" disabled={busy || !name.trim() || !key}>
          Continue
        </button>
        <Link to="/">Back to Cockpit</Link>
      </form>
    </main>
  );
}

function CreateIncident({ onCancel }: { onCancel: () => void }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [type, setType] = useState<IncidentType>('fire');
  const [severity, setSeverity] = useState<Severity>('high');
  const [description, setDescription] = useState('');
  const [lat, setLat] = useState('');
  const [lng, setLng] = useState('');
  const [drones, setDrones] = useState<FleetDrone[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const { busy, error, run, setError } = useRequest();

  useEffect(() => {
    void run(async () => {
      const r = await operatorApi.drones();
      setDrones(r.drones);
      setPicked(new Set(r.drones.map((d) => d.id)));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setPlace = (a: number, b: number) => {
    setLat(a.toFixed(6));
    setLng(b.toFixed(6));
  };

  const myLocation = () => {
    if (!('geolocation' in navigator)) return setError('This browser has no location service.');
    navigator.geolocation.getCurrentPosition(
      (p) => setPlace(p.coords.latitude, p.coords.longitude),
      () => setError('Your location is not available. Type the coordinates instead.'),
      { timeout: 10_000 },
    );
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const name = operator.name();
      const { incident, session } = await operatorApi.create({
        title,
        type,
        severity,
        description,
        location: { lat: Number(lat), lng: Number(lng) },
        createdBy: name,
        droneIds: [...picked],
      });
      saveSession({ ...session, name });
      navigate(`/incidents/${incident.id}`);
    });
  };

  const located = drones.filter((d) => d.position);
  return (
    <form className="ir-card ir-form" onSubmit={submit}>
      <h2>New incident</h2>
      <label>
        Title
        <input value={title} maxLength={120} required autoFocus onChange={(e) => setTitle(e.target.value)} />
      </label>
      <div className="ir-two">
        <label>
          Type
          <select value={type} onChange={(e) => setType(e.target.value as IncidentType)}>
            {INCIDENT_TYPES.map((t) => (
              <option key={t} value={t}>
                {titleCase(t)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Severity
          <select value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {SEVERITIES.map((t) => (
              <option key={t} value={t}>
                {titleCase(t)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Description
        <textarea value={description} maxLength={2000} rows={2} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="ir-two">
        <label>
          Latitude
          <input value={lat} type="number" step="any" min={-90} max={90} required onChange={(e) => setLat(e.target.value)} />
        </label>
        <label>
          Longitude
          <input value={lng} type="number" step="any" min={-180} max={180} required onChange={(e) => setLng(e.target.value)} />
        </label>
      </div>
      <div className="ir-row wrap">
        <button type="button" className="link" onClick={myLocation}>
          Use my location
        </button>
        {located.map((d) => (
          <button key={d.id} type="button" className="link" onClick={() => setPlace(d.position!.lat, d.position!.lng)}>
            At {d.name}
          </button>
        ))}
      </div>
      <fieldset>
        <legend>Drones shown to this incident</legend>
        {drones.length === 0 && <p className="muted">No drones are online. You can assign them later.</p>}
        <div className="ir-row wrap">
          {drones.map((d) => (
            <label key={d.id} className="ir-check">
              <input
                type="checkbox"
                checked={picked.has(d.id)}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(d.id);
                  else next.delete(d.id);
                  setPicked(next);
                }}
              />
              {d.name}
            </label>
          ))}
        </div>
      </fieldset>
      <ErrorText>{error}</ErrorText>
      <div className="ir-row">
        <button className="btn btn-primary" disabled={busy}>
          Open incident
        </button>
        <button type="button" className="btn" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function IncidentCard({ i }: { i: IncidentListItem }) {
  const navigate = useNavigate();
  const { busy, error, run } = useRequest();
  const closed = i.status === 'closed';

  const open = () =>
    run(async () => {
      const name = operator.name();
      // A session from this browser keeps the same identity; otherwise the operator key grants one.
      const stored = loadSession(i.id);
      if (!stored || stored.role === 'responder') saveSession({ ...(await operatorApi.open(i.id, name)), name });
      navigate(closed ? `/incidents/${i.id}/history` : `/incidents/${i.id}`);
    });

  return (
    <li className={`ir-card ir-incident edge-${i.severity}`}>
      <div className="grow">
        <div className="ir-row">
          <h3>{i.title}</h3>
          <SeverityBadge severity={i.severity} />
        </div>
        <p className="muted">
          {titleCase(i.type)} · opened {dateTime(i.createdAt)} by {i.createdBy}
          {closed ? ` · closed ${dateTime(i.closedAt!)} after ${duration(i.closedAt! - i.createdAt)}` : ` · ${i.connectedCount} of ${i.participantCount} connected · ${i.droneIds.length} drones · active ${ago(Date.now() - i.lastActivityAt)}`}
        </p>
        <ErrorText>{error}</ErrorText>
      </div>
      <button type="button" className={`btn btn-small ${closed ? '' : 'btn-primary'}`} disabled={busy} onClick={() => void open()}>
        {closed ? 'Review' : 'Open'}
      </button>
    </li>
  );
}

export function IncidentsPage() {
  const [signedIn, setSignedIn] = useState(() => !!operator.key() && !!operator.name());
  const [list, setList] = useState<IncidentListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [tab, setTab] = useState<'active' | 'closed'>('active');

  const load = useCallback(async () => {
    try {
      setList((await operatorApi.list()).incidents);
      setError(null);
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) {
        operator.setKey(null);
        setSignedIn(false);
      } else setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    void load();
    const t = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(t);
  }, [signedIn, load]);

  if (!signedIn) return <OperatorSignIn onDone={() => setSignedIn(true)} />;
  const shown = list?.filter((i) => i.status === tab) ?? [];
  const count = (s: string) => list?.filter((i) => i.status === s).length ?? 0;

  return (
    <div className="ir-page">
      <nav className="ir-nav" aria-label="Sections">
        <div className="brand">Live Incident Response</div>
        <button type="button" className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>
          Active ({count('active')})
        </button>
        <button type="button" className={tab === 'closed' ? 'active' : ''} onClick={() => setTab('closed')}>
          History ({count('closed')})
        </button>
        <Link to="/">Cockpit</Link>
        <button
          type="button"
          onClick={() => {
            operator.setKey(null);
            setSignedIn(false);
          }}
        >
          Sign out
        </button>
      </nav>
      <main className="ir-page-main">
        <div className="ir-row spread">
          <h1>{tab === 'active' ? 'Active incidents' : 'Incident history'}</h1>
          {tab === 'active' && !creating && (
            <button type="button" className="btn btn-primary" onClick={() => setCreating(true)}>
              New incident
            </button>
          )}
        </div>
        {creating && <CreateIncident onCancel={() => setCreating(false)} />}
        <ErrorText>{error}</ErrorText>
        {list === null && !error && <p className="muted">Loading incidents…</p>}
        {list !== null && shown.length === 0 && !creating && <p className="muted">{tab === 'active' ? 'No active incidents.' : 'No incidents have been closed yet.'}</p>}
        <ul className="ir-list">
          {shown.map((i) => (
            <IncidentCard key={i.id} i={i} />
          ))}
        </ul>
      </main>
    </div>
  );
}
