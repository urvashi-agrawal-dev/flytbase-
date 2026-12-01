import { useEffect, useRef, useState, type RefObject } from 'react';
import { classifyAge } from '@cockpit/protocol';
import type { Freshness, FreshnessThreshold } from '@cockpit/protocol';

const CHECK_MS = 250;

/**
 * Turns a running frame count into "when was the last real frame". Only growth
 * on a connected stream counts: tearing a stream down and replacing it also
 * moves the counter, and that must not pass for a new picture.
 */
export class FrameCounter {
  lastFrameAt: number | null = null;
  private frames: number | null = null;

  observe(total: number, connected: boolean, now: number): void {
    const grew = this.frames !== null && total > this.frames;
    this.frames = total;
    if (grew && connected) this.lastFrameAt = now;
  }
}

export interface VideoFreshness {
  state: Freshness;
  /** Time since the last decoded frame; null before the first. */
  frameAgeMs: number | null;
}

/**
 * Judges a stream by decoded frames. A connected peer, or an element that is
 * "playing", can still be showing one frozen picture.
 */
export function useVideoFreshness(ref: RefObject<HTMLVideoElement>, active: boolean, connected: boolean, limits: FreshnessThreshold): VideoFreshness {
  const connectedRef = useRef(connected);
  connectedRef.current = connected;
  const [value, setValue] = useState<VideoFreshness>({ state: 'unavailable', frameAgeMs: null });

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) {
      setValue({ state: 'unavailable', frameAgeMs: null });
      return;
    }
    const counter = new FrameCounter();
    const check = () => {
      // Frames decoded rather than painted: painting stops in background tabs.
      const n = el.getVideoPlaybackQuality?.().totalVideoFrames ?? Math.round(el.currentTime * 1000);
      counter.observe(n, connectedRef.current, performance.now());
      const lastFrameAt = counter.lastFrameAt;
      const frameAgeMs = lastFrameAt === null ? null : performance.now() - lastFrameAt;
      const state = classifyAge(frameAgeMs, limits);
      setValue((v) => (v.state === state && state === 'live' ? v : { state, frameAgeMs }));
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => clearInterval(timer);
  }, [ref, active, limits]);

  return value;
}
