import type { TimelineEvent } from '@cockpit/protocol';
import type { Actor, IncidentService } from './service.js';

const time = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
/** One line of plain text: user content must not become Markdown structure. */
const plain = (s: string) => s.replace(/\s+/g, ' ').replace(/([\\`*_[\]<>|#])/g, '\\$1');

function allEvents(svc: IncidentService, actor: Actor): TimelineEvent[] {
  const out: TimelineEvent[] = [];
  let before: number | undefined;
  for (;;) {
    const page = svc.events.page(actor.incidentId, actor.participant.id, { before, limit: 500 });
    out.push(...page);
    if (page.length < 500) return out.reverse();
    before = page[page.length - 1].seq;
  }
}

/** Markdown report of what this participant is allowed to see. */
export function buildReport(svc: IncidentService, actor: Actor): string {
  const i = svc.getIncident(actor.incidentId);
  const people = svc.people.participants(i.id);
  const lines = [
    `# Incident report: ${plain(i.title)}`,
    '',
    `- Type: ${i.type.replace(/_/g, ' ')}`,
    `- Severity: ${i.severity}`,
    `- Status: ${i.status}`,
    `- Location: ${i.location.lat.toFixed(6)}, ${i.location.lng.toFixed(6)}`,
    `- Opened: ${time(i.createdAt)} by ${plain(i.createdBy)}`,
    `- Closed: ${i.closedAt ? `${time(i.closedAt)} by ${plain(i.closedBy ?? '')}` : 'still active'}`,
    `- Duration: ${Math.round(((i.closedAt ?? svc.now()) - i.createdAt) / 60_000)} minutes`,
    `- Drones: ${i.droneIds.join(', ') || 'none'}`,
    '',
    plain(i.description),
    '',
    '## Participants',
    '',
    ...people.map((p) => `- ${plain(p.name)} (${p.role}), joined ${time(p.joined_at)}${p.left_at ? `, left ${time(p.left_at)}` : ''}`),
    '',
    '## Timeline',
    '',
    ...allEvents(svc, actor).map((e) => `- ${time(e.at)}: ${plain(e.summary)}`),
    '',
  ];
  return lines.join('\n');
}
