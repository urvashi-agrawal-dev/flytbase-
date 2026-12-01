import { Router } from 'express';
import { ApiError } from '../errors.js';
import type { IncidentService } from '../service.js';
import type { RateLimit } from './rate-limit.js';

/** Public: the only routes usable without a session. The token travels in the body so it never reaches request logs. */
export function joinRouter(svc: IncidentService, limit: RateLimit): Router {
  const r = Router();

  r.use((req, _res, next) => {
    const ip = req.ip ?? '';
    if (limit.blocked(ip)) throw new ApiError(429, 'rate_limited', 'too many attempts, try again in a minute');
    limit.hit(ip);
    next();
  });
  r.post('/preview', (req, res) => void res.json(svc.previewInvitation(req.body?.token)));
  r.post('/', (req, res) => void res.status(201).json(svc.join(req.body?.token, req.body?.displayName)));
  return r;
}
