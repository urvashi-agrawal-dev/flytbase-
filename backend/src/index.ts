import { DEFAULT_OPERATOR_KEY, config } from './config.js';
import { createApp } from './app.js';

const { httpServer, gateway, sim, video } = createApp({
  simSharedSecret: config.simSharedSecret,
  simUrl: config.simUrl,
  corsOrigin: config.corsOrigin,
  orgId: config.orgId,
  videoApiUrl: config.videoApiUrl,
  videoRtspInternal: config.videoRtspInternal,
  videoWhepPublicUrl: config.videoWhepPublicUrl,
  videoSampleFiles: config.videoSampleFiles,
  incidents: config.incidents,
  frontendUrl: config.frontendUrl,
  bugsEnabled: config.bugsEnabled,
});

if (config.incidents.operatorKey === DEFAULT_OPERATOR_KEY) {
  console.warn('[backend] OPERATOR_KEY is the public default; set your own before exposing this server');
}

if (config.bugsEnabled) console.warn('[backend] bug injection is available (ENABLE_BUGS=true); never use this outside testing');

httpServer.listen(config.port, config.operatorBind, () => {
  console.log(`[backend] listening on :${config.port}  (dashboard: http://localhost:${config.port}/dashboard)`);
});

gateway.listen(config.guestPort, config.guestBind, () => {
  console.log(`[backend] guest gateway on :${config.guestPort}  (invitations: ${config.incidents.guestUrl || 'same origin'})`);
});

if (config.videoAutostart) {
  const autostart = async (attempt = 1): Promise<void> => {
    if (!(await video.isUp()) || !(await sim.reachable())) {
      if (attempt > 30) return console.warn('[backend] video autostart gave up (video or simulator unreachable)');
      return void setTimeout(() => autostart(attempt + 1), 2000);
    }
    const drones = (await sim.devices()).filter((d) => d.type === 'drone');
    for (const d of drones) {
      try {
        await video.start(d.id);
        console.log(`[backend] video started for ${d.id}`);
      } catch (e) {
        console.warn(`[backend] video start failed for ${d.id}: ${(e as Error).message}`);
      }
    }
  };
  void autostart();
}
