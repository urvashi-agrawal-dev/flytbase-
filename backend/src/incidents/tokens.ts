import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

/** 256 random bits, URL safe. Only its hash is ever stored. */
export const newToken = (): string => randomBytes(32).toString('base64url');
export const newId = (): string => randomUUID();
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export function secretsEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}
