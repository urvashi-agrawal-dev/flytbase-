import { bug } from '../bugs';
import type { ActionAck, ActionRequest, IncidentAction } from '@cockpit/protocol';

export interface OutboxItem extends ActionRequest {
  createdAt: number;
  status: 'queued' | 'sending' | 'failed';
  error?: string;
}

export interface OutboxDeps {
  /** Resolves with the server's acknowledgement, or rejects when none arrived in time. */
  send: (req: ActionRequest) => Promise<ActionAck>;
  isConnected: () => boolean;
  onChange: (items: OutboxItem[]) => void;
  storageKey: string;
  storage?: Storage;
  retryMs?: number;
}

/** Not crypto.randomUUID: that needs HTTPS, and this must also run on plain http in a lab. */
export function newClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Holds every action until the server confirms it. Survives dropped connections
 * and page refreshes. Retries reuse the clientId, which the server runs once, so
 * a lost acknowledgement cannot create a duplicate.
 */
export class Outbox {
  private items: OutboxItem[] = [];
  private busy = false;
  private stopped = false;
  private heldOffline = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private deps: OutboxDeps) {
    try {
      const saved = JSON.parse(this.storage?.getItem(deps.storageKey) ?? '[]') as OutboxItem[];
      this.items = saved.map((i) => (i.status === 'sending' ? { ...i, status: 'queued' } : i));
    } catch {
      this.items = [];
    }
    if (this.items.length) deps.onChange(this.items);
  }

  private get storage(): Storage | undefined {
    if (this.deps.storage) return this.deps.storage;
    try {
      return sessionStorage;
    } catch {
      return undefined;
    }
  }

  add(action: IncidentAction): string {
    const item: OutboxItem = { clientId: newClientId(), action, createdAt: Date.now(), status: 'queued' };
    this.set([...this.items, item]);
    void this.flush();
    return item.clientId;
  }

  retry(clientId: string): void {
    this.patch(clientId, { status: 'queued', error: undefined });
    void this.flush();
  }

  discard(clientId: string): void {
    this.set(this.items.filter((i) => i.clientId !== clientId));
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  /** Sends queued items in order, one at a time. Called again on every reconnect. */
  async flush(): Promise<void> {
    // Injected bug: what was written while offline is thrown away on reconnect.
    if (bug('outbox-drop') && this.deps.isConnected() && this.heldOffline) {
      this.heldOffline = false;
      this.set([]);
      return;
    }
    if (!this.deps.isConnected()) this.heldOffline = this.items.length > 0;
    if (this.busy) return;
    this.busy = true;
    try {
      for (;;) {
        const next = this.items.find((i) => i.status === 'queued');
        if (!next || this.stopped || !this.deps.isConnected()) return;
        this.patch(next.clientId, { status: 'sending' });
        let ack: ActionAck;
        try {
          ack = await this.deps.send({ clientId: next.clientId, action: next.action });
        } catch {
          // No answer. It may or may not have arrived: keep it and ask again.
          this.patch(next.clientId, { status: 'queued' });
          this.later();
          return;
        }
        if (ack.ok) this.discard(next.clientId);
        else if (ack.code === 'rate_limited') {
          this.patch(next.clientId, { status: 'queued' });
          this.later();
          return;
        } else this.patch(next.clientId, { status: 'failed', error: ack.error });
      }
    } finally {
      this.busy = false;
    }
  }

  private later(): void {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.deps.retryMs ?? 2000);
  }

  private patch(clientId: string, p: Partial<OutboxItem>): void {
    this.set(this.items.map((i) => (i.clientId === clientId ? { ...i, ...p } : i)));
  }

  private set(items: OutboxItem[]): void {
    this.items = items;
    try {
      this.storage?.setItem(this.deps.storageKey, JSON.stringify(items));
    } catch {
      // Storage full or blocked: the queue still works until the page closes.
    }
    this.deps.onChange(items);
  }
}
