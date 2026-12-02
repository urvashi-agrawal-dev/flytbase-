import { Router } from 'express';
import { BUG_IDS, type BugId } from '@cockpit/protocol';

const active = new Set<BugId>();

/** True while an injected bug is switched on. Always false unless ENABLE_BUGS=true. */
export const bug = (id: BugId): boolean => active.has(id);

/** Read by the web app when a page loads. */
export function bugsReadRouter(): Router {
  const r = Router();
  r.get('/api/bugs', (_req, res) => void res.set('cache-control', 'no-store').json({ active: [...active] }));
  return r;
}

/** Operator port only. */
export function bugsWriteRouter(enabled: boolean, allowed: (req: import('express').Request) => boolean): Router {
  const r = Router();
  r.put('/api/bugs', (req, res) => {
    if (!enabled) return void res.status(404).json({ error: 'bug injection is off; start with ENABLE_BUGS=true' });
    if (!allowed(req)) return void res.status(403).json({ error: 'not allowed from this page' });
    const ids: unknown = req.body?.active;
    if (!Array.isArray(ids) || ids.some((x) => !BUG_IDS.includes(x as BugId))) return void res.status(400).json({ error: `use ${BUG_IDS.join(', ')}` });
    active.clear();
    for (const id of ids as BugId[]) active.add(id);
    res.json({ active: [...active] });
  });
  return r;
}
