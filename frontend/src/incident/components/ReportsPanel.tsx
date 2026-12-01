import { useEffect, useState, type FormEvent } from 'react';
import type { MapMarker, MediaRef, Observation } from '@cockpit/protocol';
import { useAct, useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { clockTime, titleCase } from '../status';
import { ErrorText, LocationField, MapLink, Panel, SeverityBadge, useRequest } from './ui';

const MAX_MB = 25;
const ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/webm';

export function Media({ media }: { media: MediaRef }) {
  const { api } = useIncident();
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let objectUrl: string | null = null;
    let gone = false;
    api
      .mediaBlob(media.id)
      .then((blob) => {
        if (gone) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [api, media.id]);

  if (error) return <ErrorText>File could not be loaded: {error}</ErrorText>;
  if (!url) return <p className="muted">Loading file…</p>;
  return media.mime.startsWith('video/') ? (
    <video className="ir-media" src={url} controls playsInline />
  ) : (
    <a href={url} target="_blank" rel="noreferrer">
      <img className="ir-media" src={url} alt="Shared from the field" />
    </a>
  );
}

export function ObservationItem({ o }: { o: Observation }) {
  const devices = useIncidentStore((s) => s.devices);
  return (
    <li className="ir-obs">
      <header>
        <b>{o.createdByName}</b>
        <time>{clockTime(o.createdAt)}</time>
      </header>
      {o.text && <p>{o.text}</p>}
      {o.media && <Media media={o.media} />}
      <div className="ir-context">
        {o.location && <MapLink at={o.location} />}
        {o.droneId && <span className="muted">{devices.find((d) => d.id === o.droneId)?.name ?? o.droneId}</span>}
      </div>
    </li>
  );
}

function ObservationForm() {
  const act = useAct();
  const { api } = useIncident();
  const devices = useIncidentStore((s) => s.devices);
  const tool = useIncidentStore((s) => s.tool);
  const points = useIncidentStore((s) => s.points);
  const setPoints = useIncidentStore((s) => s.setPoints);
  const setTool = useIncidentStore((s) => s.setTool);
  const [text, setText] = useState('');
  const [droneId, setDroneId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const { busy, error, run, setError } = useRequest();
  const picking = tool === 'observation';
  const at = picking ? (points[0] ?? null) : null;

  const pick = (f: File | null) => {
    if (f && f.size > MAX_MB * 1024 * 1024) {
      setError(`Files can be at most ${MAX_MB} MB.`);
      return;
    }
    setError(null);
    setFile(f);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const form = e.currentTarget as HTMLFormElement;
    void run(async () => {
      const media = file ? await api.upload(file) : null;
      act({ kind: 'observation', text: text.trim(), mediaId: media?.id ?? null, location: at, droneId: droneId || null });
      setText('');
      setFile(null);
      setDroneId('');
      form.reset();
      if (picking) setTool(null);
    });
  };

  return (
    <form className="ir-form" onSubmit={submit}>
      <textarea value={text} maxLength={2000} rows={2} placeholder="What do you see?" aria-label="Observation" onChange={(e) => setText(e.target.value)} />
      <input type="file" accept={ACCEPT} aria-label="Photo or video" onChange={(e) => pick(e.target.files?.[0] ?? null)} />
      <select aria-label="Seen by drone" value={droneId} onChange={(e) => setDroneId(e.target.value)}>
        <option value="">Not from a drone</option>
        {devices
          .filter((d) => d.type === 'drone')
          .map((d) => (
            <option key={d.id} value={d.id}>
              Seen by {d.name}
            </option>
          ))}
      </select>
      <button type="button" className={`btn btn-small ${picking ? 'active' : ''}`} onClick={() => setTool(picking ? null : 'observation')}>
        {picking ? 'Do not add a position' : 'Add a position'}
      </button>
      {picking && <LocationField value={at} onChange={(p) => setPoints(p ? [p] : [])} />}
      <ErrorText>{error && `${error.replace(/\.$/, '')}. Nothing was shared.`}</ErrorText>
      <button className="btn btn-primary btn-small" disabled={busy || (!text.trim() && !file)}>
        {busy ? 'Uploading…' : 'Share observation'}
      </button>
    </form>
  );
}

export function MarkerItem({ m }: { m: MapMarker }) {
  const select = useIncidentStore((s) => s.select);
  const focusOn = useIncidentStore((s) => s.focusOn);
  return (
    <li>
      <button
        type="button"
        className={`ir-marker cat-${m.category} ${m.removedAt !== null ? 'is-old' : ''}`}
        onClick={() => {
          select({ kind: 'marker', id: m.id });
          focusOn(m.location);
        }}
      >
        <span className="grow">
          <b>{m.title || titleCase(m.subtype) || titleCase(m.category)}</b>
          <span className="muted">
            {titleCase(m.category)}
            {m.title && m.subtype ? ` · ${titleCase(m.subtype)}` : ''} · {m.createdByName} · {clockTime(m.createdAt)}
            {m.removedAt !== null && ` · cleared ${clockTime(m.removedAt)}`}
          </span>
        </span>
        {m.severity && <SeverityBadge severity={m.severity} />}
      </button>
    </li>
  );
}

export function ReportsPanel() {
  const readOnly = useIncidentStore(selectReadOnly);
  const markers = useIncidentStore((s) => s.markers);
  const observations = useIncidentStore((s) => s.observations);
  const list = Object.values(markers)
    .filter((m) => readOnly || m.removedAt === null)
    .sort((a, b) => b.createdAt - a.createdAt);
  return (
    <>
      <Panel title={`Map items (${list.length})`}>
        {list.length === 0 && <p className="muted">{readOnly ? 'None were added.' : 'Use the tools on the map to add hazards, notes, zones and staging points.'}</p>}
        <ul className="ir-list">
          {list.map((m) => (
            <MarkerItem key={m.id} m={m} />
          ))}
        </ul>
      </Panel>
      <Panel title={`Observations (${observations.length})`}>
        {!readOnly && <ObservationForm />}
        <ul className="ir-list">
          {observations.map((o) => (
            <ObservationItem key={o.id} o={o} />
          ))}
        </ul>
      </Panel>
    </>
  );
}
