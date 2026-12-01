import { Server, type Socket } from 'socket.io';
import { INCIDENT_CLIENT_EVENTS, INCIDENT_EVENTS, INCIDENT_NAMESPACE, INCIDENT_SOCKET_PATH, LOCATION_STATUSES } from '@cockpit/protocol';
import type { ActionAck, ActionRequest, LocationUpdate } from '@cockpit/protocol';
import { runAction } from './actions.js';
import { ApiError } from './errors.js';
import type { IncidentService } from './service.js';
import { oneOf } from './validate.js';

const incidentRoom = (id: string) => `incident:${id}`;
const participantRoom = (id: string) => `participant:${id}`;

/** Actions per participant connection: a burst of 30, refilled at 5 per second. */
const BURST = 30;
const REFILL_PER_SEC = 5;

function rateLimiter() {
  let tokens = BURST;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(BURST, tokens + ((now - last) / 1000) * REFILL_PER_SEC);
    last = now;
    if (tokens < 1) throw new ApiError(429, 'rate_limited', 'too many updates, please slow down');
    tokens -= 1;
  };
}

/**
 * Guest-facing socket. It has its own server and path, so the cockpit's open
 * default namespace cannot be reached through it. The rooms a socket joins are derived from its session
 * token alone; there is no event that lets a client name an incident or a topic.
 */
export function attachIncidentSocket(corsOrigin: string[], svc: IncidentService, refused: () => boolean): { io: Server; kick: () => void } {
  const io = new Server({
    path: INCIDENT_SOCKET_PATH,
    cors: { origin: corsOrigin.includes('*') ? '*' : corsOrigin },
    // Short ping so a dead connection is noticed within about 16 s, not 45 s.
    pingInterval: 8000,
    pingTimeout: 8000,
    maxHttpBufferSize: 100_000,
    destroyUpgrade: false,
    serveClient: false,
  });
  // Only the incident namespace exists here.
  io.of('/').use((_socket, next) => next(new Error('unauthorized')));
  const nsp = io.of(INCIDENT_NAMESPACE);

  svc.setBroadcaster({
    toIncident: (id, event, data) => void nsp.to(incidentRoom(id)).emit(event, data),
    toParticipants: (ids, event, data) => {
      if (ids.length) nsp.to(ids.map(participantRoom)).emit(event, data);
    },
    endSession: (id, reason) => {
      const room = nsp.in(participantRoom(id));
      room.emit(INCIDENT_EVENTS.SESSION_ENDED, { reason });
      // Cuts off live data at once; the event above is flushed before the disconnect packet.
      room.disconnectSockets(false);
    },
  });

  nsp.use((socket, next) => {
    if (refused()) return next(new Error('unavailable'));
    try {
      const actor = svc.authenticate(socket.handshake.auth?.token);
      socket.data.participantId = actor.participant.id;
      next();
    } catch (e) {
      next(new Error(e instanceof ApiError ? e.code : 'unauthorized'));
    }
  });

  nsp.on('connection', (socket: Socket) => {
    const token: unknown = socket.handshake.auth.token;
    const limit = rateLimiter();
    /** Re-checked on every event, so a revoked session loses access mid-connection. */
    const actor = () => svc.authenticate(token);

    const handle = (fn: () => { id: string }, ack: unknown) => {
      const reply = typeof ack === 'function' ? (ack as (a: ActionAck) => void) : () => undefined;
      try {
        limit();
        reply({ ok: true, result: fn() });
      } catch (e) {
        if (e instanceof ApiError) return reply({ ok: false, code: e.code, error: e.message });
        console.error('[incidents] socket', e);
        reply({ ok: false, code: 'internal', error: 'internal error' });
      }
    };

    try {
      const me = actor();
      void socket.join([incidentRoom(me.incidentId), participantRoom(me.participant.id)]);
      svc.presence.connect(me.participant.id, socket.id);
      socket.emit(INCIDENT_EVENTS.SNAPSHOT, svc.snapshot(actor()));
    } catch (e) {
      socket.emit(INCIDENT_EVENTS.SESSION_ENDED, { reason: e instanceof ApiError ? e.code : 'unauthorized' });
      socket.disconnect();
      return;
    }

    socket.on(INCIDENT_CLIENT_EVENTS.ACTION, (req: ActionRequest, ack: unknown) => handle(() => runAction(svc, actor(), req), ack));

    socket.on(INCIDENT_CLIENT_EVENTS.LOCATION, (body: LocationUpdate, ack: unknown) =>
      handle(() => {
        const me = actor();
        svc.updateLocation(me, body);
        return { id: me.participant.id };
      }, ack),
    );

    socket.on(INCIDENT_CLIENT_EVENTS.LOCATION_STATUS, (status: unknown, ack: unknown) =>
      handle(() => {
        const me = actor();
        svc.updateLocationStatus(me, oneOf(status, LOCATION_STATUSES, 'location status'));
        return { id: me.participant.id };
      }, ack),
    );

    socket.on(INCIDENT_CLIENT_EVENTS.LEAVE, (ack: unknown) =>
      handle(() => {
        const me = actor();
        svc.leave(me);
        return { id: me.participant.id };
      }, ack),
    );

    socket.on('disconnect', () => svc.presence.disconnect(socket.data.participantId as string, socket.id));
  });

  return { io, kick: () => void nsp.disconnectSockets(true) };
}
