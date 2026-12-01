import type { LatLng } from '@cockpit/protocol';
import { badRequest } from './errors.js';

export function text(v: unknown, name: string, opts: { min?: number; max: number }): string {
  if (v !== undefined && v !== null && typeof v !== 'string') throw badRequest(`${name} must be text`);
  const s = (v ?? '').trim();
  if (s.length < (opts.min ?? 0)) throw badRequest(`${name} is required`);
  if (s.length > opts.max) throw badRequest(`${name} must be at most ${opts.max} characters`);
  return s;
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], name: string): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw badRequest(`${name} must be one of ${allowed.join(', ')}`);
  return v as T;
}

export function number(v: unknown, name: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw badRequest(`${name} must be a number from ${min} to ${max}`);
  }
  return v;
}

export function latLng(v: unknown, name = 'location'): LatLng {
  const o = (v ?? {}) as Partial<LatLng>;
  return { lat: number(o.lat, `${name}.lat`, -90, 90), lng: number(o.lng, `${name}.lng`, -180, 180) };
}

export function optionalLatLng(v: unknown, name = 'location'): LatLng | null {
  return v === undefined || v === null ? null : latLng(v, name);
}

export function idList(v: unknown, name: string, max: number): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || x.length > 100)) throw badRequest(`${name} must be a list of ids`);
  const out = [...new Set(v as string[])];
  if (out.length > max) throw badRequest(`${name} has too many entries`);
  return out;
}
