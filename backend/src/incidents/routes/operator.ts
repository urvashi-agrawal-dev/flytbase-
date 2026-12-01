import { Router, type NextFunction, type Request, type Response } from 'express';
import type { GlobalPositionPayload } from '@cockpit/protocol';
import { ApiError } from '../errors.js';
import type { IncidentService } from '../service.js';
import { secretsEqual } from '../tokens.js';
import type { RateLimit } from './rate-limit.js';

/** Creating, listing and entering incidents as an operator. Needs the shared operator key. */
export function operatorRouter(svc: IncidentService, operatorKey: string, limit: RateLimit): Router {
  const r = Router();

  const requireKey = (req: Request, _res: Response, next: NextFunction) => {
    const ip = req.ip ?? '';
    if (limit.blocked(ip)) throw new ApiError(429, 'rate_limited', 'too many attempts, try again in a minute');
    const key = req.get('x-operator-key');
    if (!key || !secretsEqual(key, operatorKey)) {
      limit.hit(ip);
      throw new ApiError(401, 'operator_key', 'the operator key is missing or wrong');
    }
    next();
  };

  r.use(requireKey);
  r.get('/verify', (_req, res) => void res.json({ ok: true }));
  r.get('/drones', (_req, res) => {
    const drones = svc.bridge.drones().map((d) => {
      const p = (svc.bridge.samples(d.id).global_position?.payload as Partial<GlobalPositionPayload> | undefined)?.position;
      return { ...d, position: p ? { lat: p.latitude, lng: p.longitude } : null };
    });
    res.json({ drones });
  });
  r.get('/incidents', (_req, res) => void res.json({ incidents: svc.listIncidents() }));
  r.post('/incidents', (req, res) => void res.status(201).json(svc.create(req.body ?? {})));
  r.post('/incidents/:id/session', (req, res) => void res.status(201).json(svc.operatorSession(req.params.id, req.body?.name)));
  return r;
}
