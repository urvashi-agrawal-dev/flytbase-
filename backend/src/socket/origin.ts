import type { IncomingMessage } from 'node:http';

/**
 * True when a browser request comes from an allowed page. Requests without an
 * Origin are not from a page (scripts, the simulator) and are let through: this
 * stops other websites from using an operator's browser, it is not a login.
 */
export function originAllowed(req: Pick<IncomingMessage, 'headers'>, allowed: string[]): boolean {
  const origin = req.headers.origin;
  if (!origin || allowed.includes('*') || allowed.includes(origin)) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
