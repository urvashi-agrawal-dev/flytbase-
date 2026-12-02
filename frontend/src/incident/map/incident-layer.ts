import * as Cesium from 'cesium';
import type { LatLng } from '@cockpit/protocol';
import type { GroundPoint, MapExtension } from '../../components/CesiumMap';
import { serverClock } from '../clock';
import { selectReadOnly, useIncidentStore, type IncidentState, type Selection } from '../incident.store';
import { ago, droneLink, lastUpdate, locationFreshness, titleCase } from '../status';
import { MAP_COLORS, icons } from './icons';

const PREFIX = 'inc|';
const START_HEIGHT_M = 1400;
const REFRESH_MS = 1000;

interface Item {
  id: string;
  /** Redrawn only when this changes, so ground shapes do not flicker. */
  version: string;
  make: () => Cesium.Entity.ConstructorOptions;
}

const cart = (p: LatLng) => Cesium.Cartesian3.fromDegrees(p.lng, p.lat);
const color = (c: string, alpha = 1) => Cesium.Color.fromCssColorString(c).withAlpha(alpha);

function pin(at: LatLng, image: string, text: string, size = 34, labelAbove = false): Cesium.Entity.ConstructorOptions {
  return {
    position: cart(at),
    billboard: {
      image,
      width: size,
      height: size,
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    },
    label: {
      text,
      font: '12px Inter, sans-serif',
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 3,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      verticalOrigin: labelAbove ? Cesium.VerticalOrigin.BOTTOM : Cesium.VerticalOrigin.TOP,
      pixelOffset: new Cesium.Cartesian2(0, (size / 2 + 3) * (labelAbove ? -1 : 1)),
      heightReference: Cesium.HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      show: text.length > 0,
    },
  };
}

function circlePoints(c: LatLng, radiusM: number): LatLng[] {
  const out: LatLng[] = [];
  const dLat = radiusM / 111_320;
  const dLng = dLat / Math.max(0.01, Math.cos((c.lat * Math.PI) / 180));
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    out.push({ lat: c.lat + dLat * Math.sin(a), lng: c.lng + dLng * Math.cos(a) });
  }
  return out;
}

function area(points: LatLng[], c: string): Cesium.Entity.ConstructorOptions {
  const ring = points.map(cart);
  return {
    polygon: { hierarchy: new Cesium.PolygonHierarchy(ring), material: color(c, 0.22) },
    polyline: { positions: [...ring, ring[0]], clampToGround: true, width: 2.5, material: color(c) },
  };
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0] ?? '')
    .join('')
    .toUpperCase();

function items(s: IncidentState, now: number): Item[] {
  const out: Item[] = [];
  const add = (id: string, version: unknown, make: Item['make']) => out.push({ id: PREFIX + id, version: JSON.stringify(version), make });

  if (s.incident) {
    const { location, title } = s.incident;
    add('incident|', [location, title], () => pin(location, icons.incident, title, 38, true));
  }
  for (const p of Object.values(s.participants)) {
    if (!p.location || p.leftAt !== null) continue;
    const at = p.location;
    const fresh = locationFreshness(p, now, s);
    const over = s.incident?.status === 'closed';
    const current = fresh === 'live' && !over;
    const text = over ? `${p.name} · last known` : `${p.name}${current ? '' : ` · ${fresh === 'disconnected' ? 'offline' : fresh}, ${ago(Math.floor((now - at.at) / 10_000) * 10_000)}`}`;
    add(`participant|${p.id}`, [at.lat, at.lng, text], () => pin(at, icons.responder(initials(p.name), current), text, 32));
  }
  for (const m of Object.values(s.markers)) {
    if (m.removedAt !== null) continue;
    const text = m.title || (m.category === 'note' ? m.description.slice(0, 30) : titleCase(m.subtype));
    if (m.category === 'zone') {
      const c = MAP_COLORS.zone[m.subtype as keyof typeof MAP_COLORS.zone] ?? MAP_COLORS.note;
      const ring = m.points ?? circlePoints(m.location, m.radiusM ?? 50);
      const centre = m.points ? { lat: avg(m.points.map((p) => p.lat)), lng: avg(m.points.map((p) => p.lng)) } : m.location;
      add(`marker|${m.id}`, m.id, () => area(ring, c));
      add(`marker|${m.id}|label`, m.id, () => ({ ...pin(centre, icons.note, m.title || `${titleCase(m.subtype)} zone`), billboard: undefined }));
    } else if (m.category === 'hazard') {
      add(`marker|${m.id}`, m.id, () => pin(m.location, icons.hazard(MAP_COLORS.hazard[m.severity ?? 'medium']), text));
    } else {
      add(`marker|${m.id}`, m.id, () => pin(m.location, m.category === 'staging' ? icons.staging : icons.note, text, 30));
    }
  }
  for (const o of s.observations) {
    const at = o.location;
    if (at) add(`observation|${o.id}`, o.id, () => pin(at, icons.observation, '', 26));
  }
  if (s.points.length) {
    const pts = s.points;
    pts.forEach((p, i) => add(`draft|${i}`, p, () => pin(p, icons.draft, '', 28)));
    if (pts.length >= 3) add('draft|area', pts, () => area(pts, MAP_COLORS.draft));
  }
  return out;
}

const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

function toSelection(entityId: string): Selection | null {
  if (!entityId.startsWith(PREFIX)) return { kind: 'drone', id: entityId };
  const [kind, id] = entityId.slice(PREFIX.length).split('|');
  if (kind === 'incident') return { kind };
  if (kind === 'participant' || kind === 'marker' || kind === 'observation') return { kind, id };
  return null;
}

function flyTo(viewer: Cesium.Viewer, at: LatLng, height: number, duration: number): void {
  // Coarse tiles cut below the Earth's curve and report large negative heights until detail loads,
  // which would put the camera underground.
  const ground = Math.max(0, viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(at.lng, at.lat)) ?? 0);
  viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(at.lng, at.lat, ground + height), orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 }, duration });
}

/** Draws incident state on the cockpit map. Uses its own data source: the cockpit removes entities it does not know. */
function attach(viewer: Cesium.Viewer): () => void {
  const source = new Cesium.CustomDataSource('incident');
  void viewer.dataSources.add(source);
  const versions = new Map<string, string>();
  let framed: string | null = null;
  let focusSeq = useIncidentStore.getState().focus?.seq ?? 0;

  const draw = () => {
    if (viewer.isDestroyed()) return;
    const s = useIncidentStore.getState();
    const wanted = items(s, serverClock.now());
    const ids = new Set(wanted.map((w) => w.id));
    for (const id of [...versions.keys()]) {
      if (ids.has(id)) continue;
      source.entities.removeById(id);
      versions.delete(id);
    }
    for (const w of wanted) {
      if (versions.get(w.id) === w.version) continue;
      source.entities.removeById(w.id);
      source.entities.add({ id: w.id, ...w.make() });
      versions.set(w.id, w.version);
    }
    // A hidden or not yet laid out canvas has no aspect ratio to frame with.
    if (s.incident && framed !== s.incident.id && viewer.canvas.clientHeight > 0) {
      framed = s.incident.id;
      flyTo(viewer, s.incident.location, START_HEIGHT_M, 0);
    }
    if (s.focus && s.focus.seq !== focusSeq) {
      focusSeq = s.focus.seq;
      flyTo(viewer, s.focus.at, 600, 0.8);
    }
    viewer.scene.requestRender();
  };

  draw();
  const unsubscribe = useIncidentStore.subscribe((s, prev) => {
    // Telemetry changes many times a second and is drawn by the cockpit map itself.
    if (s.participants !== prev.participants || s.markers !== prev.markers || s.observations !== prev.observations || s.points !== prev.points || s.incident !== prev.incident || s.socket !== prev.socket || s.focus !== prev.focus) draw();
  });
  const timer = setInterval(draw, REFRESH_MS);
  return () => {
    unsubscribe();
    clearInterval(timer);
  };
}

function onClick(entityId: string | null, ground: GroundPoint | null): boolean {
  const s = useIncidentStore.getState();
  if (s.tool && !selectReadOnly(s)) {
    if (ground) s.addPoint(ground);
    return true;
  }
  const selection = entityId ? toSelection(entityId) : null;
  s.select(selection);
  return selection?.kind !== 'drone';
}

function deviceLink(deviceId: string): { current: boolean; note: string } {
  const s = useIncidentStore.getState();
  const now = serverClock.now();
  const device = s.devices.find((d) => d.id === deviceId);
  if (device?.type === 'dock') {
    const at = s.telemetry[deviceId]?.heartbeat?.receivedAt;
    const current = s.socket === 'connected' && s.simulatorConnected && at !== undefined && now - at <= s.freshness.slow.delayedMs;
    return { current, note: '' };
  }
  const link = droneLink(s, deviceId, now);
  const at = lastUpdate(s, deviceId);
  return { current: link === 'live', note: `· ${link}${at === null ? '' : `, ${ago(now - at)}`}` };
}

export const incidentMapExtension: MapExtension = { attach, onClick, deviceLink };
