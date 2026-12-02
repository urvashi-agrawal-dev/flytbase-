import type { BugId } from '@cockpit/protocol';
import { config } from './config';

let active: readonly string[] = [];

/** True while an injected bug is switched on. See /bugs. */
export const bug = (id: BugId): boolean => active.includes(id);

/** Asked once per page load. Any problem means no bugs. */
export async function loadBugs(): Promise<void> {
  try {
    const res = await fetch(`${config.apiUrl}/api/bugs`, { signal: AbortSignal.timeout(2000) });
    active = ((await res.json()) as { active?: string[] }).active ?? [];
  } catch {
    active = [];
  }
  if (bug('phone-overflow')) document.documentElement.classList.add('bug-phone-overflow');
}
