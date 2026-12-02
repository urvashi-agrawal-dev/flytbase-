import { readFileSync } from 'node:fs';

/**
 * Recognises whose footage is on screen. Each drone streams its own clip (the
 * starter README says so); the references are tiny grey thumbnails of those clips.
 */
const ref = JSON.parse(readFileSync(new URL('../../reference/clips.json', import.meta.url), 'utf8'));
const clips = ref.clips.map((c) => {
  const raw = Buffer.from(c.frames, 'base64');
  const size = ref.width * ref.height;
  return Array.from({ length: raw.length / size }, (_, i) => normal([...raw.subarray(i * size, (i + 1) * size)]));
});

function normal(v) {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length) || 1;
  return v.map((x) => (x - m) / sd);
}

/** Best matching clip (1-based), or null when the picture is nobody's footage or too close to call. */
export function whoseFootage(pixels) {
  if (!pixels) return null;
  const p = normal(pixels);
  const best = clips.map((frames) => Math.min(...frames.map((f) => f.reduce((s, x, i) => s + Math.abs(x - p[i]), 0) / f.length)));
  const order = best.map((d, i) => [d, i + 1]).sort((a, b) => a[0] - b[0]);
  return order[0][0] < 0.35 && order[1][0] - order[0][0] > 0.08 ? order[0][1] : null;
}

export const footageScores = (pixels) => {
  const p = normal(pixels);
  return clips.map((frames) => Number(Math.min(...frames.map((f) => f.reduce((s, x, i) => s + Math.abs(x - p[i]), 0) / f.length)).toFixed(2)));
};

/** Mean change between two pictures, in grey levels. */
export const change = (a, b) => (a && b ? a.reduce((s, x, i) => s + Math.abs(x - b[i]), 0) / a.length : 0);
