import { useEffect, useRef, useState } from 'react';
import type { VideoPayload } from '@cockpit/protocol';
import { playWhep, type WhepState } from '../../components/whep';
import { useIncidentStore } from '../incident.store';
import { useVideoFreshness } from '../use-video-freshness';
import { FreshnessBadge } from './ui';

/** One drone's feed. Called live only while frames are really being decoded. */
export function DroneVideo({ droneId, name }: { droneId: string; name: string }) {
  const payload = useIncidentStore((s) => s.telemetry[droneId]?.video?.payload) as VideoPayload | null | undefined;
  const limits = useIncidentStore((s) => s.freshness.video);
  const ref = useRef<HTMLVideoElement>(null);
  const [whep, setWhep] = useState<WhepState>('connecting');
  const url = payload?.enabled === true ? payload.url : null;

  useEffect(() => {
    const el = ref.current;
    if (!url || !el) return;
    return playWhep(url, el, setWhep);
  }, [url]);

  const { state, frameAgeMs } = useVideoFreshness(ref, !!url, whep === 'playing', limits);
  // Frames have stopped and the player is trying again: the source is known to be gone.
  const shown = url && whep === 'reconnecting' ? 'disconnected' : state;
  const text = !url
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
        {url && <video ref={ref} autoPlay muted playsInline className={text ? 'is-old' : ''} />}
        {text && <div className="ir-video-note">{text}</div>}
      </div>
      <figcaption>
        <span>{name}</span>
        <FreshnessBadge state={shown} />
      </figcaption>
    </figure>
  );
}
