import type { Express } from 'express';
import type { Server } from 'socket.io';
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

export interface IncidentOptions {
  dataDir: string;
  operatorKey: string;
  freshness: FreshnessConfig;
  presenceGraceMs: number;
}

export interface IncidentDeps {
  app: Express;
  io: Server;
  /** Injected fault: refuse new connections. */
  refused: () => boolean;
  videoReady: () => Promise<Set<string> | null>;
}

/** Wires the incident platform onto the existing app and socket server. */
export function attachIncidents(opts: IncidentOptions, deps: IncidentDeps) {
  const db = openDb(opts.dataDir);
  const bridge = new TelemetryBridge({ freshness: opts.freshness, videoReady: deps.videoReady });
  const service = new IncidentService({ db, bridge, freshness: opts.freshness, presenceGraceMs: opts.presenceGraceMs });
  const socket = attachIncidentSocket(deps.io, service, deps.refused);
  const media = new MediaStore(opts.dataDir);

  deps.app.use('/api/operator', operatorRouter(service, opts.operatorKey, new RateLimit(10, 60_000)));
  deps.app.use('/api/join', joinRouter(service, new RateLimit(60, 60_000)));
  deps.app.use('/api/incidents/:id', incidentRouter(service, media));
  deps.app.use(['/api/operator', '/api/join', '/api/incidents'], apiErrorHandler);
  bridge.start();

  return {
    service,
    bridge,
    kick: socket.kick,
    close: () => {
      bridge.stop();
      service.stop();
      db.close();
    },
  };
}
