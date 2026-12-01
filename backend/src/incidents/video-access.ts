import { ApiError } from './errors.js';

interface Viewer {
  incidentId: string;
  participantId: string;
  droneId: string;
  /** MediaMTX resource of this playback; deleting it stops the stream. */
  resource: string;
}

const TIMEOUT_MS = 8000;
const MAX_PER_DRONE = 6;

/**
 * Starts drone video for people who may see that drone. MediaMTX has no login
 * and its paths are guessable, so guests never get its address: the WHEP
 * handshake goes through here and the backend can end any playback.
 */
export class VideoAccess {
  private viewers: Viewer[] = [];

  constructor(private whepUrl: string) {}

  async open(who: Omit<Viewer, 'resource'>, sdp: string, stillAllowed: () => void): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${this.whepUrl}/${encodeURIComponent(who.droneId)}/whep`, {
        method: 'POST',
        headers: { 'content-type': 'application/sdp' },
        body: sdp,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new ApiError(502, 'video_unavailable', 'the video server cannot be reached');
    }
    if (!res.ok) throw new ApiError(res.status === 404 ? 404 : 502, 'video_unavailable', 'this drone has no video right now');
    const answer = await res.text();
    const location = res.headers.get('location');
    // Without a resource the playback could not be ended later.
    if (!location) throw new ApiError(502, 'video_unavailable', 'the video server gave an incomplete answer');
    const viewer: Viewer = { ...who, resource: new URL(location, `${this.whepUrl}/${encodeURIComponent(who.droneId)}/whep`).toString() };
    try {
      // Access may have ended while the video server was answering.
      stillAllowed();
    } catch (e) {
      void this.stop(viewer);
      throw e;
    }
    this.viewers.push(viewer);
    const same = this.viewers.filter((v) => v.participantId === who.participantId && v.droneId === who.droneId);
    if (same.length > MAX_PER_DRONE) this.end((v) => v === same[0]);
    return answer;
  }

  end(match: (v: Viewer) => boolean): void {
    const ending = this.viewers.filter(match);
    this.viewers = this.viewers.filter((v) => !match(v));
    for (const v of ending) void this.stop(v);
  }

  private async stop(v: Viewer): Promise<void> {
    try {
      await fetch(v.resource, { method: 'DELETE', signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      console.warn(`[incidents] could not end video playback of ${v.droneId}`);
    }
  }
}
