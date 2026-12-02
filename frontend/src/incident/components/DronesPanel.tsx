import { useEffect, useState } from 'react';
import { bug } from '../../bugs';
import { ON_CHANGE_ATTRIBUTES, classifyAge, freshnessSource } from '@cockpit/protocol';
import type { BatteryPayload, DeviceInfo, DeviceSamples, FlightStatusPayload, GlobalPositionPayload, AttitudePayload } from '@cockpit/protocol';
import { useTelemetryStore } from '../../store/telemetry.store';
import { useNow } from '../clock';
import { useIncident } from '../context';
import { selectReadOnly, useIncidentStore } from '../incident.store';
import { DRONE_ALERT_WINDOW_MS, ago, coords, droneLink, label, lastUpdate, titleCase } from '../status';
import { DroneVideo } from './DroneVideo';
import { ErrorText, FreshnessBadge, Panel, useRequest } from './ui';

const num = (v: unknown, unit: string, digits = 0) => (typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(digits)} ${unit}` : '—');

/** Flattens any payload to label/value pairs, so a new telemetry field shows up without a code change. */
export function flatten(value: unknown, prefix = ''): Array<[string, string]> {
  if (value === null || value === undefined) return prefix ? [[prefix, '—']] : [];
  if (typeof value !== 'object') {
    const text = typeof value === 'number' && !Number.isInteger(value) ? String(Math.round(value * 1e6) / 1e6) : String(value);
    return [[prefix || 'value', text]];
  }
  return Object.entries(value).flatMap(([k, v]) => flatten(v, prefix ? `${prefix} ${label(k)}` : label(k)));
}

function Attributes({ samples, linked }: { samples: DeviceSamples; linked: boolean }) {
  const now = useNow();
  const freshness = useIncidentStore((s) => s.freshness);
  const names = Object.keys(samples).sort();
  if (names.length === 0) return <p className="muted">No telemetry received yet.</p>;
  return (
    <div className="ir-attrs">
      {names.map((name) => {
        const sample = samples[name];
        if (!sample) return null;
        const age = now - sample.receivedAt;
        return (
          <details key={name}>
            <summary>
              <span>{titleCase(name)}</span>
              {ON_CHANGE_ATTRIBUTES.has(name) ? (
                <span className="muted">sent on change</span>
              ) : (
                <FreshnessBadge state={linked ? classifyAge(age, freshness[freshnessSource(name)]) : 'disconnected'} at={sample.receivedAt} />
              )}
            </summary>
            <dl>
              {flatten(sample.payload).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            </dl>
          </details>
        );
      })}
    </div>
  );
}

export function DroneCard({ drone, open, onToggle }: { drone: DeviceInfo; open: boolean; onToggle: () => void }) {
  const now = useNow();
  const samples = useIncidentStore((s) => s.telemetry[drone.id]);
  const firstDroneId = useIncidentStore((s) => s.incident?.droneIds[0] ?? drone.id);
  const batterySamples = useIncidentStore((s) => s.telemetry[bug('battery-crossed') ? firstDroneId : drone.id]);
  const link = useIncidentStore((s) => droneLink(s, drone.id, now));
  const at = useIncidentStore((s) => lastUpdate(s, drone.id));
  const linked = useIncidentStore((s) => s.simulatorConnected && s.socket === 'connected');
  const allAlerts = useIncidentStore((s) => s.droneAlerts);
  const warnings = allAlerts.filter((a) => a.deviceId === drone.id && a.level !== 'info' && now - a.timestamp < DRONE_ALERT_WINDOW_MS);
  const focusOn = useIncidentStore((s) => s.focusOn);
  const pos = samples?.global_position?.payload as Partial<GlobalPositionPayload> | null | undefined;
  const battery = batterySamples?.battery?.payload as Partial<BatteryPayload> | null | undefined;
  const flight = samples?.flight_status?.payload as Partial<FlightStatusPayload> | null | undefined;
  const attitude = samples?.attitude?.payload as Partial<AttitudePayload> | null | undefined;
  const p = pos?.position;
  const current = link === 'live';

  return (
    <article className={`ir-drone ${current ? '' : 'is-old'}`} data-testid={`drone-${drone.id}`} data-state={link}>
      <button type="button" className="ir-drone-head" aria-expanded={open} onClick={onToggle}>
        <strong>{drone.name}</strong>
        <FreshnessBadge state={link} at={at} />
      </button>
      <div className="ir-metrics">
        <div>
          <span>Status</span>
          <b>{flight?.flight_status ? label(flight.flight_status) : '—'}</b>
        </div>
        <div>
          <span>Battery</span>
          <b>{num(battery?.percent, '%')}</b>
        </div>
        <div>
          <span>Altitude</span>
          <b>{num(p?.height, 'm')}</b>
        </div>
        <div>
          <span>Speed</span>
          <b>{num(pos?.speed?.horizontal, 'm/s')}</b>
        </div>
        <div>
          <span>Heading</span>
          <b>{num(attitude?.yaw, '°')}</b>
        </div>
        <div>
          <span>GPS</span>
          <b>{num(p?.gps_satellites, 'sats')}</b>
        </div>
      </div>
      <div className="ir-warnings">
        <span>Warnings</span>
        {warnings.length === 0 ? (
          <b>None</b>
        ) : (
          warnings.map((a, i) => (
            <b key={`${a.timestamp}-${i}`} className={`lvl-${a.level}`}>
              {a.message} ({ago(now - a.timestamp)})
            </b>
          ))
        )}
      </div>
      {!current && samples?.global_position && <p className="ir-old-note">Last known values, not current.</p>}
      {open && (
        <div className="ir-drone-body">
          <DroneVideo droneId={drone.id} name={drone.name} />
          {typeof p?.latitude === 'number' && typeof p.longitude === 'number' && (
            <button type="button" className="btn btn-small" onClick={() => focusOn({ lat: p.latitude, lng: p.longitude })}>
              Show on map
            </button>
          )}
          {typeof p?.latitude === 'number' && typeof p.longitude === 'number' && <p className="muted">Position {coords({ lat: p.latitude, lng: p.longitude })}</p>}
          <h3>All telemetry</h3>
          <Attributes samples={samples ?? {}} linked={linked} />
        </div>
      )}
    </article>
  );
}

function AssignDrones({ onDone }: { onDone: () => void }) {
  const { api } = useIncident();
  const assigned = useIncidentStore((s) => s.incident?.droneIds ?? []);
  const [fleet, setFleet] = useState<DeviceInfo[] | null>(null);
  const [picked, setPicked] = useState(() => new Set(assigned));
  const { busy, error, run } = useRequest();

  useEffect(() => {
    void run(async () => setFleet((await api.fleet()).drones));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const save = () =>
    run(async () => {
      const known = new Set(fleet?.map((d) => d.id));
      const { incident } = await api.setDrones([...picked].filter((id) => known.has(id)));
      useIncidentStore.setState({ incident });
      onDone();
    });

  return (
    <div className="ir-form">
      {fleet?.map((d) => (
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
      {fleet?.length === 0 && <p className="muted">The fleet is empty.</p>}
      <ErrorText>{error}</ErrorText>
      <div className="ir-row">
        <button type="button" className="btn btn-primary btn-small" disabled={busy || !fleet} onClick={() => void save()}>
          Save drones
        </button>
        <button type="button" className="btn btn-small" onClick={onDone}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function DronesPanel() {
  const incident = useIncidentStore((s) => s.incident);
  const devices = useIncidentStore((s) => s.devices);
  const readOnly = useIncidentStore(selectReadOnly);
  const commander = useIncidentStore((s) => s.me?.role === 'commander');
  const selection = useIncidentStore((s) => s.selection);
  const select = useIncidentStore((s) => s.select);
  const [assigning, setAssigning] = useState(false);
  const selected = selection?.kind === 'drone' ? selection.id : null;

  // The map highlights the drone chosen here.
  useEffect(() => {
    if (selected) useTelemetryStore.getState().select(selected);
  }, [selected]);

  const drones: DeviceInfo[] = (incident?.droneIds ?? []).map((id) => devices.find((d) => d.id === id) ?? { id, type: 'drone', name: id });
  return (
    <Panel
      title={`Drones (${drones.length})`}
      action={
        commander && !readOnly ? (
          <button type="button" className="link" onClick={() => setAssigning(!assigning)}>
            Assign
          </button>
        ) : null
      }
    >
      {assigning && <AssignDrones onDone={() => setAssigning(false)} />}
      {drones.length === 0 && !assigning && <p className="muted">No drones are assigned to this incident.</p>}
      {drones.map((d) => (
        <DroneCard key={d.id} drone={d} open={selected === d.id} onToggle={() => select(selected === d.id ? null : { kind: 'drone', id: d.id })} />
      ))}
    </Panel>
  );
}

export function VideoPanel() {
  const devices = useIncidentStore((s) => s.devices);
  const drones = devices.filter((d) => d.type === 'drone');
  return (
    <Panel title="Live video">
      {drones.length === 0 && <p className="muted">No drones are assigned to this incident.</p>}
      {drones.map((d) => (
        <DroneVideo key={d.id} droneId={d.id} name={d.name} />
      ))}
    </Panel>
  );
}
