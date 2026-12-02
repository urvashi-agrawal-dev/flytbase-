import { DEFAULT_FRESHNESS, ORG_ID, type FreshnessConfig, type FreshnessSource } from '@cockpit/protocol';

const env = process.env;

/** FRESHNESS_FAST_MS="1500,5000" overrides the live and delayed limits of one source. */
function freshness(): FreshnessConfig {
  const out = { ...DEFAULT_FRESHNESS };
  for (const source of Object.keys(out) as FreshnessSource[]) {
    const [liveMs, delayedMs] = (env[`FRESHNESS_${source.toUpperCase()}_MS`] ?? '').split(',').map(Number);
    if (liveMs > 0 && delayedMs > liveMs) out[source] = { liveMs, delayedMs };
  }
  return out;
}

export const DEFAULT_OPERATOR_KEY = 'flytbase-operator';

export const config = {
  port: Number(env.PORT ?? 4000),
  /** Flight control has no login, so it listens on this machine only. Inside a container Compose decides what is published. */
  operatorBind: env.OPERATOR_BIND || '127.0.0.1',
  guestPort: Number(env.GUEST_PORT || 4020),
  guestBind: env.GUEST_BIND || '0.0.0.0',
  frontendUrl: env.FRONTEND_URL || 'http://localhost:5173',
  simSharedSecret: env.SIM_SHARED_SECRET ?? 'sim-secret',
  simUrl: env.SIM_URL ?? 'http://localhost:4100',
  corsOrigin: (env.CORS_ORIGIN || 'http://localhost:4010,http://127.0.0.1:4010,http://localhost:5173').split(',').map((s) => s.trim()),
  orgId: env.ORG_ID ?? ORG_ID,
  videoApiUrl: env.VIDEO_API_URL ?? 'http://localhost:9997',
  videoRtspInternal: env.VIDEO_RTSP_INTERNAL ?? 'rtsp://localhost:8554',
  videoWhepPublicUrl: env.VIDEO_WHEP_PUBLIC_URL ?? 'http://localhost:8889',
  videoSampleFiles: (env.VIDEO_SAMPLE_FILES ?? '/samples/sample-1.mp4,/samples/sample-2.mp4,/samples/sample-3.mp4,/samples/sample-4.mp4')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  incidents: {
    dataDir: env.DATA_DIR || './data',
    operatorKey: env.OPERATOR_KEY || DEFAULT_OPERATOR_KEY,
    freshness: freshness(),
    presenceGraceMs: Number(env.PRESENCE_GRACE_MS || 20_000),
    guestUrl: (env.GUEST_URL ?? 'http://localhost:4020').replace(/\/$/, ''),
    whepInternalUrl: env.VIDEO_WHEP_INTERNAL_URL || 'http://localhost:8889',
  },
  bugsEnabled: env.ENABLE_BUGS === 'true',
  videoAutostart: (env.VIDEO_AUTOSTART ?? 'true') === 'true',
};
