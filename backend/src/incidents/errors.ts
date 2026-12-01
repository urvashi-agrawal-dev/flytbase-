import type { NextFunction, Request, Response } from 'express';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (message: string) => new ApiError(400, 'invalid', message);
export const notFound = (what: string) => new ApiError(404, 'not_found', `${what} not found`);

export function apiErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(err);
  if (err instanceof ApiError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  // body-parser errors (malformed JSON, body too large) carry their own status.
  const status = (err as { status?: number }).status;
  if (status && status >= 400 && status < 500) {
    res.status(status).json({ error: status === 413 ? 'file is too large' : 'invalid request', code: 'invalid' });
    return;
  }
  console.error('[incidents]', err);
  res.status(500).json({ error: 'internal error', code: 'internal' });
}
