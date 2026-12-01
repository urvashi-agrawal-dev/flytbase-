import { mkdirSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newId } from './tokens.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_INCIDENT_MEDIA_BYTES = 500 * 1024 * 1024;

const ascii = (b: Buffer, start: number, end: number) => b.subarray(start, end).toString('latin1');

/** The real type from the file's first bytes. The client's content type and file name are never trusted. */
export function sniffMime(b: Buffer): string | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'image/webp';
  if (ascii(b, 4, 8) === 'ftyp') {
    const brand = ascii(b, 8, 12);
    if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash|qt {2}|3gp.)$/.test(brand)) return 'video/mp4';
    return null;
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
  return null;
}

/** Files are named by a server-generated id, so no client input ever reaches a path. */
export class MediaStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = join(dataDir === ':memory:' ? join(tmpdir(), `cockpit-media-${process.pid}`) : dataDir, 'media');
    mkdirSync(this.dir, { recursive: true });
  }

  async save(data: Buffer): Promise<string> {
    const id = newId();
    await writeFile(join(this.dir, id), data, { flag: 'wx' });
    return id;
  }

  read(id: string): Promise<Buffer> {
    return readFile(join(this.dir, id));
  }
}
