import { deepStrictEqual, ok, strictEqual } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { change, whoseFootage } from '../lib/footage.mjs';
import { rng } from '../lib/harness.mjs';

const ref = JSON.parse(readFileSync(new URL('../../reference/clips.json', import.meta.url), 'utf8'));

test('a reference frame is recognised as its own clip or left undecided, never as another', () => {
  for (const c of ref.clips) {
    const raw = Buffer.from(c.frames, 'base64');
    for (let i = 0; i < 60; i += 7) {
      const px = [...raw.subarray(i * 144, (i + 1) * 144)].map((v) => Math.max(0, Math.min(255, v + ((v * 7) % 5) - 2)));
      const who = whoseFootage(px);
      ok(who === c.clip || who === null, `clip ${c.clip} frame ${i} was taken for ${who}`);
    }
  }
});

test('a blank picture is nobody\'s footage', () => strictEqual(whoseFootage(Array(144).fill(20)), null));

test('a still picture has no change', () => strictEqual(change([1, 2, 3], [1, 2, 3]), 0));

test('exploration repeats from its seed', () => {
  const seq = (n) => {
    const r = rng(n);
    return [r(), r(), r()];
  };
  deepStrictEqual(seq(5), seq(5));
});
