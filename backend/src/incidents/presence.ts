import { bug } from '../bugs.js';
import type { ConnectionState } from '@cockpit/protocol';

interface Entry {
  sockets: Set<string>;
  state: ConnectionState;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface PresenceOptions {
  graceMs: number;
  /** Called on every state change. `from` is the state it left. */
  onChange: (participantId: string, to: ConnectionState, from: ConnectionState) => void;
}

/**
 * Connection state per participant. Several tabs count as one participant; when
 * the last socket drops the participant is `reconnecting` for a grace period and
 * then `disconnected`. Nothing is persisted: after a restart nobody is connected.
 */
export class Presence {
  private entries = new Map<string, Entry>();

  constructor(private opts: PresenceOptions) {}

  state(participantId: string): ConnectionState {
    return this.entries.get(participantId)?.state ?? 'disconnected';
  }

  connect(participantId: string, socketId: string): void {
    let e = this.entries.get(participantId);
    if (!e) {
      e = { sockets: new Set(), state: 'disconnected', timer: null };
      this.entries.set(participantId, e);
    }
    e.sockets.add(socketId);
    if (e.timer) clearTimeout(e.timer);
    e.timer = null;
    this.set(participantId, e, 'connected');
  }

  disconnect(participantId: string, socketId: string): void {
    const e = this.entries.get(participantId);
    if (!e || !e.sockets.delete(socketId) || e.sockets.size > 0) return;
    if (bug('ghost-presence')) return;
    this.set(participantId, e, 'reconnecting');
    e.timer = setTimeout(() => {
      e.timer = null;
      this.set(participantId, e, 'disconnected');
      this.entries.delete(participantId);
    }, this.opts.graceMs);
  }

  /** The participant is gone for good (left or removed): skip the grace period, silently. */
  drop(participantId: string): void {
    const e = this.entries.get(participantId);
    if (e?.timer) clearTimeout(e.timer);
    this.entries.delete(participantId);
  }

  close(): void {
    for (const e of this.entries.values()) if (e.timer) clearTimeout(e.timer);
    this.entries.clear();
  }

  private set(participantId: string, e: Entry, to: ConnectionState): void {
    const from = e.state;
    if (from === to) return;
    e.state = to;
    this.opts.onChange(participantId, to, from);
  }
}
