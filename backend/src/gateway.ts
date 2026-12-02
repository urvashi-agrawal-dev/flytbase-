import { createServer, request, type ClientRequest, type IncomingMessage, type Server as HttpServer } from 'node:http';
import express, { type Response, type Router } from 'express';
import type { Server as IoServer } from 'socket.io';
import { bugsReadRouter } from './bugs.js';
import { apiErrorHandler } from './incidents/errors.js';

export interface GatewayOptions {
  guestApi: Router;
  io: IoServer;
  /** Where the web app's files are served from. */
  frontendUrl: string;
}

const START_PAGE =
  '<!doctype html><meta name="viewport" content="width=device-width"><title>Live Incident Response</title>' +
  '<body style="background:#111113;color:#eee;font:16px system-ui;padding:2rem">Open the invitation link you were sent to join an incident.';

/** Pages with a token or an incident id in their address. */
const GUEST_PAGE = /^\/(join\/[^/]+|incidents\/[^/]+(\/history)?)\/?$/;
/** Files, and the dev server's virtual modules. Any other path would load the app on a page guests do not have. */
const FILE = /^\/(@.+|.*\.[^/]+)$/;

/**
 * The only web port guests need. It carries the join and incident API, the
 * incident socket and the web app. Flight control, faults, the operator API, the
 * cockpit socket, the simulator socket and the video server do not exist here.
 */
export function createGateway(opts: GatewayOptions): HttpServer {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    // Origin only: never the path with the token, but map tile servers refuse requests with no referrer at all.
    res.set({ 'referrer-policy': 'strict-origin', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    next();
  });
  app.use(express.json());
  app.use(bugsReadRouter());
  app.use(opts.guestApi);
  app.use('/api', (_req, res) => void res.status(404).json({ error: 'not found', code: 'not_found' }));

  app.use((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.status(405).end();
    if (!GUEST_PAGE.test(req.path) && !FILE.test(req.path)) return void res.type('html').send(START_PAGE);
    if (req.path === '/config.js') return sendConfig(opts.frontendUrl, res);
    if (GUEST_PAGE.test(req.path)) res.set('cache-control', 'no-store');
    // The web server never needs to see an invitation token.
    proxyFile(opts.frontendUrl, GUEST_PAGE.test(req.path) ? '/index.html' : req.url, req.method, res);
  });
  app.use(apiErrorHandler);

  const server = createServer(app);
  opts.io.attach(server);
  return server;
}

/**
 * Asks the web app's file server. Only the path comes from the client, so the
 * request cannot be pointed at another host. The dev server answers only for
 * hosts it knows, hence the fixed Host header.
 */
function ask(frontendUrl: string, path: string, method: string, onResponse: (r: IncomingMessage) => void, onError: () => void): ClientRequest {
  const target = new URL(frontendUrl);
  const req = request({ hostname: target.hostname, port: target.port || 80, path, method, headers: { host: 'localhost' }, timeout: 15_000 }, onResponse);
  req.on('timeout', () => req.destroy());
  req.on('error', onError);
  req.end();
  return req;
}

/** The app's own settings, with every address replaced by this origin. */
function sendConfig(frontendUrl: string, res: Response): void {
  const fail = () => {
    if (!res.headersSent) res.status(502).end();
  };
  ask(
    frontendUrl,
    '/config.js',
    'GET',
    (r) => {
      if (r.statusCode !== 200) {
        r.resume();
        return fail();
      }
      let body = '';
      r.setEncoding('utf8');
      r.on('data', (chunk: string) => (body += chunk));
      r.on('error', fail);
      r.on('end', () =>
        res.type('application/javascript').set('cache-control', 'no-store').send(`${body}\nObject.assign(window.__config, { apiUrl: '', whepUrl: '' });\n`),
      );
    },
    fail,
  );
}

function proxyFile(frontendUrl: string, path: string, method: string, res: Response): void {
  const upstream = ask(
    frontendUrl,
    path,
    method,
    (r) => {
      res.status(r.statusCode ?? 502);
      for (const name of ['content-type', 'content-length', 'cache-control', 'etag']) {
        const v = r.headers[name];
        if (v && !res.getHeader(name)) res.setHeader(name, v);
      }
      r.pipe(res);
    },
    () => {
      if (!res.headersSent) res.status(502).type('text').send('The web app is not available yet.');
      else res.destroy();
    },
  );
  res.on('close', () => upstream.destroy());
}
