import { useState, type FormEvent } from 'react';
import { HAZARD_TYPES, SEVERITIES, ZONE_TYPES } from '@cockpit/protocol';
import type { CreateMarkerInput, Severity } from '@cockpit/protocol';
import { useAct } from '../context';
import { selectReadOnly, useIncidentStore, type MapTool } from '../incident.store';
import { titleCase } from '../status';
import { LocationField } from './ui';

type MarkerTool = Extract<MapTool, 'hazard' | 'note' | 'zone' | 'staging'>;
const TOOLS: Array<{ tool: MarkerTool; text: string }> = [
  { tool: 'hazard', text: 'Hazard' },
  { tool: 'note', text: 'Note' },
  { tool: 'zone', text: 'Zone' },
  { tool: 'staging', text: 'Staging' },
];

function MarkerForm({ tool }: { tool: MarkerTool }) {
  const act = useAct();
  const points = useIncidentStore((s) => s.points);
  const setPoints = useIncidentStore((s) => s.setPoints);
  const setTool = useIncidentStore((s) => s.setTool);
  const [subtype, setSubtype] = useState<string>(tool === 'zone' ? 'danger' : 'fire');
  const [severity, setSeverity] = useState<Severity>('high');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [radius, setRadius] = useState(100);

  const polygon = tool === 'zone' && points.length >= 3;
  const needsText = (tool === 'note' || tool === 'staging') && !title.trim() && !description.trim();
  const ready = points.length > 0 && !needsText && (tool !== 'zone' || polygon || (points.length === 1 && radius >= 5 && radius <= 20_000));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const marker: CreateMarkerInput = { category: tool, title: title.trim(), description: description.trim(), location: points[0] };
    if (tool === 'hazard') Object.assign(marker, { subtype, severity });
    if (tool === 'zone') Object.assign(marker, { subtype }, polygon ? { points } : { radiusM: radius });
    act({ kind: 'marker', marker });
    setTool(null);
  };

  return (
    <form className="ir-toolform ir-form" onSubmit={submit}>
      {tool === 'hazard' && (
        <div className="ir-row">
          <select aria-label="Hazard type" value={subtype} onChange={(e) => setSubtype(e.target.value)}>
            {HAZARD_TYPES.map((t) => (
              <option key={t} value={t}>
                {titleCase(t)}
              </option>
            ))}
          </select>
          <select aria-label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value as Severity)}>
            {SEVERITIES.map((t) => (
              <option key={t} value={t}>
                {titleCase(t)}
              </option>
            ))}
          </select>
        </div>
      )}
      {tool === 'zone' && (
        <select aria-label="Zone type" value={subtype} onChange={(e) => setSubtype(e.target.value)}>
          {ZONE_TYPES.map((t) => (
            <option key={t} value={t}>
              {titleCase(t)} zone
            </option>
          ))}
        </select>
      )}
      {tool !== 'hazard' && <input value={title} maxLength={80} placeholder={tool === 'staging' ? 'Name of the staging point' : tool === 'note' ? 'Title' : 'Name (optional)'} aria-label="Title" onChange={(e) => setTitle(e.target.value)} />}
      <input value={description} maxLength={1000} placeholder="Description (optional)" aria-label="Description" onChange={(e) => setDescription(e.target.value)} />
      {tool === 'zone' ? (
        <>
          <p className="muted">
            {points.length === 0 && 'Tap once for a circle, or three or more times to draw an outline.'}
            {points.length === 1 && 'Circle. Tap more points to draw an outline instead.'}
            {points.length === 2 && 'Tap at least one more point.'}
            {polygon && `Outline with ${points.length} points.`}
          </p>
          <div className="ir-row">
            {points.length === 1 && (
              <label className="ir-inline">
                Radius (m)
                <input type="number" min={5} max={20000} value={radius} onChange={(e) => setRadius(Number(e.target.value))} />
              </label>
            )}
            {points.length > 0 && (
              <button type="button" className="link" onClick={() => setPoints(points.slice(0, -1))}>
                Undo point
              </button>
            )}
          </div>
        </>
      ) : (
        <LocationField value={points[0] ?? null} onChange={(p) => setPoints(p ? [p] : [])} />
      )}
      <div className="ir-row">
        <button className="btn btn-primary btn-small" disabled={!ready}>
          Add {tool}
        </button>
        <button type="button" className="btn btn-small" onClick={() => setTool(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function MapTools() {
  const tool = useIncidentStore((s) => s.tool);
  const setTool = useIncidentStore((s) => s.setTool);
  const readOnly = useIncidentStore(selectReadOnly);
  if (readOnly) return null;
  const current = TOOLS.find((t) => t.tool === tool);
  return (
    <div className="ir-tools">
      <div className="ir-toolbar" role="toolbar" aria-label="Add to map">
        {TOOLS.map((t) => (
          <button key={t.tool} type="button" className={t.tool === tool ? 'active' : ''} aria-pressed={t.tool === tool} onClick={() => setTool(t.tool === tool ? null : t.tool)}>
            {t.text}
          </button>
        ))}
      </div>
      {current && <MarkerForm key={current.tool} tool={current.tool} />}
      {(tool === 'observation' || tool === 'message') && <div className="ir-toolform">Tap the map to choose a position.</div>}
    </div>
  );
}
