import { useSyncExternalStore } from 'react';

/**
 * Estimates the server's clock. A phone with a wrong clock must not make old
 * data look fresh, so ages are always measured in server time. Network delay
 * only ever makes a sample smaller, so the largest sample is the best one.
 */
export class ServerClock {
  private offset: number | null = null;

  constructor(private local: () => number = () => Date.now()) {}

  reset(): void {
    this.offset = null;
  }

  observe(serverNow: number): void {
    const sample = serverNow - this.local();
    if (this.offset === null || sample > this.offset) this.offset = sample;
  }

  now(): number {
    return this.local() + (this.offset ?? 0);
  }
}

export const serverClock = new ServerClock();

const TICK_MS = 500;
const listeners = new Set<() => void>();
let current = serverClock.now();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribe(cb: () => void): () => void {
  if (listeners.size === 0) current = serverClock.now();
  listeners.add(cb);
  timer ??= setInterval(() => {
    current = serverClock.now();
    for (const l of listeners) l();
  }, TICK_MS);
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

/** Server time, refreshed twice a second so freshness changes even when no data arrives. */
export function useNow(): number {
  return useSyncExternalStore(subscribe, () => current);
}
