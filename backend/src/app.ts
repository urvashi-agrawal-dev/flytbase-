import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import type { Command, CommandAck } from '@cockpit/protocol';
import { controlRouter } from './control/router.js';
import { FaultController } from './control/faults.js';
import { SimClient } from './control/sim-client.js';
import { VideoController } from './control/video.js';
import { bugsReadRouter, bugsWriteRouter } from './bugs.js';
import { createGateway } from './gateway.js';
import { originAllowed } from './socket/origin.js';
import { RetainedStore } from './socket/retained.js';
import { attachSocket } from './socket/server.js';
import { attachIncidents, type IncidentOptions } from './incidents/index.js';

export interface AppOptions {
  simSharedSecret: string;
  simUrl: string;
  corsOrigin: string[];
  orgId: string;
  videoApiUrl: string;
  videoRtspInternal: string;
  videoWhepPublicUrl: string;
  videoSampleFiles: string[];
  incidents: IncidentOptions;
  frontendUrl: string;
  bugsEnabled: boolean;
}

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp(opts: AppOptions) {
  const app = express();
  const httpServer = createServer(app);
  const retained = new RetainedStore();
  const sim = new SimClient(opts.simUrl);
  const startedAt = Date.now();
  let simConnected = false;
  let faults: FaultController | undefined;
  let incidents: ReturnType<typeof attachIncidents> | undefined;

  const hub = attachSocket(httpServer, {
    simSharedSecret: opts.simSharedSecret,
    corsOrigin: opts.corsOrigin,
    retained,
    onCommand: async (cmd: Command): Promise<CommandAck> => {
      try {
        return await sim.command(cmd);
      } catch (e) {
        return { ok: false, error: (e as Error).message };
      }
    },
    onSimStatus: (connected) => {
      simConnected = connected;
      incidents?.bridge.setSimulator(connected);
    },
    faults: () => faults,
    onDelivered: (msg, receivedAt, seq) => incidents?.bridge.ingest(msg.topic, msg.payload, receivedAt, seq),
  });

  const video = new VideoController({
    apiUrl: opts.videoApiUrl,
    rtspInternal: opts.videoRtspInternal,
    whepPublicUrl: opts.videoWhepPublicUrl,
    sampleFiles: opts.videoSampleFiles,
    orgId: opts.orgId,
    publish: hub.publish,
  });

  faults = new FaultController({
    kickClients: () => {
      hub.kickClients();
      incidents?.kick();
    },
    kickSimulator: hub.kickSimulator,
    video,
    droneIds: async () => (await sim.devices()).filter((d) => d.type === 'drone').map((d) => d.id),
  });

  app.use(cors({ origin: opts.corsOrigin.includes('*') ? '*' : opts.corsOrigin }));
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.method !== 'GET') console.log(`[backend] ${req.method} ${req.path} from ${req.ip} ua=${(req.get('user-agent') ?? '').slice(0, 40)} ref=${req.get('referer') ?? '-'}`);
    next();
  });

  app.get('/api/health', async (_req, res) => {
    res.json({
      status: 'ok',
      simulator: simConnected ? 'connected' : 'disconnected',
      video: (await video.isUp()) ? 'up' : 'down',
      uptime: Math.round((Date.now() - startedAt) / 1000),
    });
  });

  app.get('/api/devices', async (_req, res) => {
    try {
      const devices = await sim.devices();
      res.json({ devices, orgId: opts.orgId });
    } catch (e) {
      res.status(502).json({ error: (e as Error).message });
    }
  });

  // CORS alone still lets another site send simple requests; those must not reach flight control.
  app.use('/api/control', (req, res, next) => {
    if (!originAllowed(req, opts.corsOrigin)) return void res.status(403).json({ error: 'this page may not control drones' });
    next();
  });
  app.use(bugsReadRouter());
  app.use(bugsWriteRouter(opts.bugsEnabled, (req) => originAllowed(req, opts.corsOrigin)));
  app.use('/api/control', controlRouter(sim, video, faults));

  incidents = attachIncidents(opts.incidents, {
    app,
    httpServer,
    corsOrigin: opts.corsOrigin,
    refused: () => faults?.socketRefused() ?? false,
    videoReady: () => video.readyPaths(),
  });

  app.get('/dashboard', (_req, res) => res.sendFile(join(publicDir, 'dashboard.html')));
  app.use('/dashboard', express.static(publicDir));
  app.get('/', (_req, res) => res.redirect('/dashboard'));

  const gateway = createGateway({ guestApi: incidents.guestApi, io: incidents.io, frontendUrl: opts.frontendUrl });

  return { app, httpServer, gateway, io: hub.io, publish: hub.publish, sim, video, retained, faults, incidents };
}
