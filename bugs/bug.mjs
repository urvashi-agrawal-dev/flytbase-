// Switches product bugs on and off. The tester never sees this folder.
//   node bugs/bug.mjs list | on <id> [id...] | off | status | seal | reveal
// "seal" turns on a random bug without saying which; "reveal" says it afterwards.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { BUGS } from './catalog.mjs';

const API = process.env.API || 'http://localhost:4000';
const SEALED = new URL('./.sealed', import.meta.url);
const [cmd = 'status', ...ids] = process.argv.slice(2);

export async function setBugs(active) {
  const res = await fetch(`${API}/api/bugs`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ active }) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body.active;
}

if (process.argv[1]?.endsWith('bug.mjs')) {
  try {
    if (cmd === 'list') for (const b of BUGS) console.log(`${b.id.padEnd(16)} L${b.level} ${b.category.padEnd(26)} ${b.what}`);
    else if (cmd === 'on') console.log('on:', (await setBugs(ids)).join(', '));
    else if (cmd === 'off') console.log('on:', (await setBugs([])).join(', ') || 'none');
    else if (cmd === 'seal') {
      const pick = BUGS[Math.floor(Math.random() * BUGS.length)].id;
      await setBugs([pick]);
      writeFileSync(SEALED, pick);
      console.log('One bug is on. It was not shown to anyone. Run the tester now.');
    } else if (cmd === 'reveal') {
      const b = BUGS.find((x) => x.id === readFileSync(SEALED, 'utf8'));
      rmSync(SEALED);
      console.log(`It was "${b.id}": ${b.what}`);
    } else console.log('on:', (await (await fetch(`${API}/api/bugs`)).json()).active.join(', ') || 'none');
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
