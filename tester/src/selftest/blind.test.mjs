// The tester must not be able to know which bug is on.
import { strictEqual } from 'node:assert';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { BUGS } from '../../../bugs/catalog.mjs';

const root = new URL('../', import.meta.url);
const files = readdirSync(root, { recursive: true })
  .map((f) => String(f).replaceAll('\\', '/'))
  .filter((f) => f.endsWith('.mjs') && !f.includes('selftest'));

test('nothing in the tester refers to the bug switch or a bug id', () => {
  strictEqual(files.length > 5, true);
  for (const f of files) {
    const src = readFileSync(new URL(f, root), 'utf8');
    strictEqual(/api\/bugs|bugs\/|ENABLE_BUGS/.test(src), false, `${f} refers to the bug switch`);
    for (const b of BUGS) strictEqual(src.includes(b.id), false, `${f} names ${b.id}`);
  }
});
