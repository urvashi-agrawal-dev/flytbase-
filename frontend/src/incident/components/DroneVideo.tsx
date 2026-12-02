import { useEffect, useRef, useState } from 'react';
import { bug } from '../../bugs';
import type { VideoPayload } from '@cockpit/protocol';
import { playWhep, type WhepState } from '../../components/whep';
import { useIncident } from '../context';
import { useIncidentStore } from '../incident.store';
import { useVideoFreshness } from '../use-video-freshness';
import { FreshnessBadge } from './ui';

/** Only used by the injected bug `video-stuck`. */
let firstShown: string | null = null;

/** One drone's feed. Called live only while frames are really being decoded. */
export function DroneVideo({ droneId, name }: { droneId: string; name: string }) {
  const payload = useIncidentStore((s) => s.telemetry[droneId]?.video?.payload) as VideoPayload | null | undefined;
  const limits = useIncidentStore((s) => s.freshness.video);
  const ref = useRef<HTMLVideoElement>(null);
  const [whep, setWhep] = useState<WhepState>('connecting');
  const { api } = useIncident();
  const enabled = payload?.enabled === true;

  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    firstShown ??= droneId;
    const { url, headers } = api.whep(bug('video-stuck') ? firstShown : droneId);
    return playWhep(url, el, setWhep, headers);
  }, [enabled, api, droneId]);

  const { state, frameAgeMs } = useVideoFreshness(ref, enabled, whep === 'playing', limits);
  // Frames have stopped and the player is trying again: the source is known to be gone.
  const everPlayed = frameAgeMs !== null;
  const shown = bug('frozen-live') && everPlayed ? 'live' : enabled && whep === 'reconnecting' ? 'disconnected' : state;
  const text = !enabled
    ? 'No video stream from this drone'
    : shown === 'live' || shown === 'delayed'
      ? null
      : frameAgeMs === null
        ? whep === 'reconnecting'
          ? 'Cannot reach the video stream. Retrying…'
          : 'Connecting to video…'
        : `Picture frozen ${Math.round(frameAgeMs / 1000)} s ago. Reconnecting…`;

  return (
    <figure className="ir-video" data-testid={`video-${droneId}`} data-state={shown}>
      <div className="ir-video-frame">
        {enabled && <video ref={ref} autoPlay muted playsInline className={text ? 'is-old' : ''} />}
        {text && <div className="ir-video-note">{text}</div>}
      </div>
      <figcaption>
        <span>{name}</span>
        <FreshnessBadge state={shown} />
      </figcaption>
    </figure>
  );
}
