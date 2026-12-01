import { useCallback, useEffect, useRef, useState } from 'react';
import type { LatLng, LocationStatus } from '@cockpit/protocol';
import type { IncidentClient } from './incident-client';
import { useIncidentStore } from './incident.store';

/** watchPosition is silent while a device stands still, so a fix is also requested on this interval. */
const REFRESH_MS = 10_000;
const TIMEOUT_MS = 15_000;

export interface LocationSharing {
  status: LocationStatus;
  error: string | null;
  /** Newest fix from this device, for "use my location" buttons. */
  position: LatLng | null;
  start: () => void;
  stop: () => void;
}

/** Shares this device's position only after the user asks for it and the browser allows it. */
export function useLocationSharing(client: IncidentClient | null): LocationSharing {
  const [wanted, setWanted] = useState(false);
  const [status, setStatus] = useState<LocationStatus>('off');
  const [error, setError] = useState<string | null>(null);
  const [position, setPosition] = useState<LatLng | null>(null);
  const socket = useIncidentStore((s) => s.socket);
  const last = useRef<GeolocationPosition | null>(null);

  const send = useCallback(
    (pos: GeolocationPosition) => {
      client?.sendLocation({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        ageMs: Math.max(0, Date.now() - pos.timestamp),
      });
    },
    [client],
  );

  useEffect(() => {
    if (!wanted || !client) return;
    if (!('geolocation' in navigator) || !window.isSecureContext) {
      setStatus('unavailable');
      setError(window.isSecureContext ? 'This browser has no location service.' : 'Location needs HTTPS or localhost.');
      return;
    }
    const geo = navigator.geolocation;
    let stopped = false;
    const ok = (pos: GeolocationPosition) => {
      if (stopped) return;
      last.current = pos;
      setPosition({ lat: pos.coords.latitude, lng: pos.coords.longitude });
      setStatus('sharing');
      setError(null);
      send(pos);
    };
    const fail = (e: GeolocationPositionError) => {
      if (stopped) return;
      // A single timeout is normal indoors; the position then simply ages.
      if (e.code === e.TIMEOUT && last.current) return;
      setStatus(e.code === e.PERMISSION_DENIED ? 'denied' : 'unavailable');
      setError(e.code === e.PERMISSION_DENIED ? 'Location permission was denied. Allow it in the browser settings to share.' : 'Your position cannot be determined right now.');
    };
    const options: PositionOptions = { enableHighAccuracy: true, timeout: TIMEOUT_MS, maximumAge: 5000 };
    const watch = geo.watchPosition(ok, fail, options);
    const timer = setInterval(() => geo.getCurrentPosition(ok, fail, options), REFRESH_MS);
    return () => {
      stopped = true;
      geo.clearWatch(watch);
      clearInterval(timer);
    };
  }, [wanted, client, send]);

  // Reported on change and again after every reconnect.
  const touched = useRef(false);
  useEffect(() => {
    if (!client || socket !== 'connected') return;
    if (status === 'sharing') {
      if (last.current) send(last.current);
    } else if (touched.current) client.sendLocationStatus(status);
  }, [client, socket, status, send]);

  const start = useCallback(() => {
    touched.current = true;
    setError(null);
    setWanted(true);
  }, []);

  const stop = useCallback(() => {
    setWanted(false);
    setStatus('off');
    setError(null);
    last.current = null;
  }, []);

  return { status, error, position, start, stop };
}
