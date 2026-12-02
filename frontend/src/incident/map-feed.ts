import type { DeviceInfo, DockPayload, GlobalPositionPayload, IncidentSnapshot, TelemetryAttribute } from '@cockpit/protocol';
import { bug } from '../bugs';
import { useTelemetryStore } from '../store/telemetry.store';

const finite = (...xs: unknown[]) => xs.every((x) => typeof x === 'number' && Number.isFinite(x));

/** The cockpit map assumes complete positions; anything partial is kept off it instead of crashing it. */
export function isMappable(attribute: string, payload: unknown): boolean {
  if (payload === null || typeof payload !== 'object') return false;
  if (attribute === 'global_position') {
    const p = payload as Partial<GlobalPositionPayload>;
    if (!finite(p.position?.latitude, p.position?.longitude, p.position?.height, p.position?.elevation)) return false;
    return p.home_position === undefined || finite(p.home_position?.latitude, p.home_position?.longitude);
  }
  if (attribute === 'dock') {
    const d = (payload as Partial<DockPayload>).dock_location;
    return finite(d?.latitude, d?.longitude, d?.altitude);
  }
  if (attribute === 'attitude') return finite((payload as { yaw?: unknown }).yaw);
  return true;
}

/** Injected bug: the map reads the take-off point where it should read the position. */
function atHome(p: GlobalPositionPayload): GlobalPositionPayload {
  return p.home_position ? { ...p, position: { ...p.position, latitude: p.home_position.latitude, longitude: p.home_position.longitude } } : p;
}

/** Forwards incident telemetry into the store the existing Cesium map draws from. */
export function feedMap(deviceId: string, attribute: string, payload: unknown): void {
  if (attribute === 'alerts' || !isMappable(attribute, payload)) return;
  useTelemetryStore.getState().applyPayload(deviceId, attribute as TelemetryAttribute, bug('map-home') && attribute === 'global_position' ? atHome(payload as GlobalPositionPayload) : payload);
}

export function feedMapDevices(devices: DeviceInfo[]): void {
  useTelemetryStore.getState().setDevices(devices);
}

export function feedMapSnapshot(s: IncidentSnapshot): void {
  feedMapDevices(s.devices);
  for (const [deviceId, samples] of Object.entries(s.telemetry)) {
    for (const [attribute, sample] of Object.entries(samples)) if (sample) feedMap(deviceId, attribute, sample.payload);
  }
}
