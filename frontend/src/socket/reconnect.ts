import type { Socket } from 'socket.io-client';

export type SocketStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

const SERVER_KICK_RETRY_MS = 1000;
const REJECTED_RETRY_MS = 2000;

export interface ReconnectOptions {
  setStatus: (s: SocketStatus) => void;
  /** False once the owner has moved on to another socket. */
  isCurrent: () => boolean;
  /** A rejection that retrying cannot fix, such as a revoked session. Returning true stops the retries. */
  onRejected?: (err: Error) => boolean;
}

/** Connection handling shared by the cockpit socket and the incident socket. */
export function keepConnected(socket: Socket, opts: ReconnectOptions): void {
  socket.on('connect_error', (err: Error) => {
    if (err && opts.onRejected?.(err)) return opts.setStatus('disconnected');
    opts.setStatus('reconnecting');
    // A middleware rejection (server refusing connections) leaves the socket inactive:
    // socket.io will not retry by itself, so we re-kick it after a pause.
    if (!socket.active) {
      setTimeout(() => {
        if (opts.isCurrent() && !socket.connected) socket.connect();
      }, REJECTED_RETRY_MS);
    }
  });

  socket.on('disconnect', (reason: string) => {
    if (reason === 'io client disconnect') {
      opts.setStatus('disconnected');
      return;
    }
    opts.setStatus('reconnecting');
    // socket.io does not auto-reconnect after a server-side disconnect; we do.
    if (reason === 'io server disconnect') {
      setTimeout(() => {
        if (opts.isCurrent()) socket.connect();
      }, SERVER_KICK_RETRY_MS);
    }
  });

  socket.io.on('reconnect_failed', () => opts.setStatus('disconnected'));
}
