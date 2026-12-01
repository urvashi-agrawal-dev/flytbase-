import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiError, badRequest, notFound } from '../errors.js';
import { MAX_INCIDENT_MEDIA_BYTES, MAX_UPLOAD_BYTES, sniffMime, type MediaStore } from '../media-store.js';
import { buildReport } from '../report.js';
import type { Actor, IncidentService } from '../service.js';

const actorOf = (res: Response) => res.locals.actor as Actor;

function pageParams(req: Request): { before?: number; limit: number } {
  const before = Number(req.query.before);
  const limit = Number(req.query.limit ?? 50);
  return {
    before: Number.isSafeInteger(before) && before > 0 ? before : undefined,
    limit: Number.isSafeInteger(limit) ? Math.min(200, Math.max(1, limit)) : 50,
  };
}

/** Everything here needs a session token for exactly this incident. */
export function incidentRouter(svc: IncidentService, media: MediaStore, guestUrl: string): Router {
  const r = Router({ mergeParams: true });

  const authorize = (req: Request, res: Response, next: NextFunction) => {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    const actor = svc.authenticate(token);
    // Same answer whether or not the other incident exists.
    if (actor.incidentId !== req.params.id) throw new ApiError(403, 'forbidden', 'you do not have access to this incident');
    res.locals.actor = actor;
    res.locals.token = token;
    next();
  };
  r.use(authorize);

  r.get('/snapshot', (_req, res) => void res.json(svc.snapshot(actorOf(res))));

  r.get('/events', (req, res) => {
    const { incidentId, participant } = actorOf(res);
    const importantOnly = req.query.important === '1';
    res.json({ events: svc.events.page(incidentId, participant.id, { ...pageParams(req), importantOnly }) });
  });

  r.get('/messages', (req, res) => {
    const { incidentId, participant } = actorOf(res);
    res.json({ messages: svc.content.messagesFor(incidentId, participant.id, pageParams(req)) });
  });

  r.get('/report', (_req, res) => {
    const actor = actorOf(res);
    res.type('text/markdown').set('content-disposition', 'attachment; filename="incident-report.md"').send(buildReport(svc, actor));
  });

  r.post('/close', (_req, res) => void res.json({ incident: svc.close(actorOf(res)) }));
  r.put('/drones', (req, res) => void res.json({ incident: svc.setDrones(actorOf(res), req.body) }));
  r.get('/fleet', (_req, res) => {
    if (actorOf(res).participant.role !== 'commander') throw new ApiError(403, 'forbidden', 'only the incident commander can do this');
    res.json({ drones: svc.bridge.drones() });
  });
  r.delete('/participants/:pid', (req, res) => {
    svc.removeParticipant(actorOf(res), req.params.pid);
    res.json({ ok: true });
  });

  r.get('/invitations', (_req, res) => void res.json({ invitations: svc.listInvitations(actorOf(res)) }));
  r.post('/invitations', (req, res) => void res.status(201).json({ ...svc.createInvitation(actorOf(res), req.body ?? {}), guestUrl }));
  r.delete('/invitations/:iid', (req, res) => {
    svc.revokeInvitation(actorOf(res), req.params.iid, req.query.removeParticipants === '1');
    res.json({ ok: true });
  });

  r.post('/drones/:did/whep', express.text({ type: 'application/sdp', limit: '64kb' }), (req, res, next) => {
    void (async () => {
      if (typeof req.body !== 'string' || !req.body) throw badRequest('an SDP offer is required');
      const answer = await svc.openVideo(res.locals.token as string, req.params.did, req.body);
      res.status(201).type('application/sdp').send(answer);
    })().catch(next);
  });

  r.post('/media', express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES }), (req, res, next) => {
    const { incidentId, participant } = actorOf(res);
    void (async () => {
      svc.assertActive(incidentId);
      const data = req.body as unknown;
      if (!Buffer.isBuffer(data) || data.length === 0) throw badRequest('the file is empty');
      const mime = sniffMime(data);
      if (!mime) throw new ApiError(415, 'unsupported_media', 'use a JPEG, PNG or WebP photo, or an MP4 or WebM video');
      if (svc.content.mediaTotal(incidentId) + data.length > MAX_INCIDENT_MEDIA_BYTES) {
        throw new ApiError(413, 'quota', 'this incident has used all of its file storage');
      }
      const id = await media.save(data);
      svc.assertActive(incidentId);
      res.status(201).json({ media: svc.content.addMedia(id, incidentId, participant.id, mime, data.length, svc.now()) });
    })().catch(next);
  });

  r.get('/media/:mid', (req, res, next) => {
    void (async () => {
      const m = svc.content.media(actorOf(res).incidentId, req.params.mid);
      if (!m) throw notFound('file');
      const data = await media.read(m.id);
      res.set({ 'content-type': m.mime, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'", 'cache-control': 'private, max-age=3600' }).send(data);
    })().catch(next);
  });

  return r;
}
