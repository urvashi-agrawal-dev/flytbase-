import type { Server as HttpServer } from 'node:http';
import { Router, type Express } from 'express';
import type { FreshnessConfig } from '@cockpit/protocol';
import { openDb } from './db.js';
import { apiErrorHandler } from './errors.js';
import { MediaStore } from './media-store.js';
import { incidentRouter } from './routes/incident.js';
import { joinRouter } from './routes/join.js';
import { operatorRouter } from './routes/operator.js';
import { RateLimit } from './routes/rate-limit.js';
import { IncidentService } from './service.js';
import { attachIncidentSocket } from './socket.js';
import { TelemetryBridge } from './telemetry-bridge.js';
import { VideoAccess } from './video-access.js';

export interface IncidentOptions {
  dataDir: string;
  operatorKey: string;
  freshness: FreshnessConfig;
  presenceGraceMs: number;
  /** Where guests open invitations. Empty = the page the commander is on. */
  guestUrl: string;
  /** MediaMTX WHEP as seen from the backend. */
  whepInternalUrl: string;
}

export interface IncidentDeps {
  app: Express;
  httpServer: HttpServer;
  corsOrigin: string[];
  /** Injected fault: refuse new connections. */
  refused: () => boolean;
  videoReady: () => Promise<Set<string> | null>;
}

/** Wires the incident platform onto the existing app. */
export function attachIncidents(opts: IncidentOptions, deps: IncidentDeps) {
  const db = openDb(opts.dataDir);
  const bridge = new TelemetryBridge({ freshness: opts.freshness, videoReady: deps.videoReady });
  const video = new VideoAccess(opts.whepInternalUrl);
  const service = new IncidentService({ db, bridge, video, freshness: opts.freshness, presenceGraceMs: opts.presenceGraceMs });
  const socket = attachIncidentSocket(deps.corsOrigin, service, deps.refused);
  const media = new MediaStore(opts.dataDir);

  /** Everything a guest needs, and nothing else. Also served on the guest gateway. */
  const guestApi = Router();
  guestApi.use('/api/join', joinRouter(service, new RateLimit(60, 60_000)));
  guestApi.use('/api/incidents/:id', incidentRouter(service, media, opts.guestUrl));
  guestApi.use(['/api/join', '/api/incidents'], apiErrorHandler);

  deps.app.use('/api/operator', operatorRouter(service, opts.operatorKey, new RateLimit(10, 60_000)));
  deps.app.use('/api/operator', apiErrorHandler);
  deps.app.use(guestApi);
  socket.io.attach(deps.httpServer);
  bridge.start();

  return {
    service,
    bridge,
    guestApi,
    io: socket.io,
    kick: socket.kick,
    close: () => {
      bridge.stop();
      service.stop();
      db.close();
    },
  };
}
