/** Map symbols: each category has its own shape as well as its own colour. */

const svg = (body: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40">${body}</svg>`)}`;

export const MAP_COLORS = {
  incident: '#f8473a',
  responder: '#6d8ad3',
  responderOld: '#8b8b92',
  hazard: { low: '#fdb022', medium: '#fdb022', high: '#f16722', critical: '#f8473a' },
  note: '#e8e8ea',
  staging: '#1eae6d',
  observation: '#b48cf2',
  zone: { restricted: '#f16722', danger: '#f8473a', search: '#6d8ad3', safe: '#1eae6d' },
  draft: '#ffffff',
} as const;

const glyph = (t: string, y = 25, color = '#111') =>
  `<text x="20" y="${y}" font-family="Inter,Arial,sans-serif" font-size="15" font-weight="700" text-anchor="middle" fill="${color}">${t}</text>`;

export const icons = {
  incident: svg(`<circle cx="20" cy="20" r="17" fill="none" stroke="${MAP_COLORS.incident}" stroke-width="3"/><circle cx="20" cy="20" r="9" fill="${MAP_COLORS.incident}" stroke="#fff" stroke-width="2"/>`),
  responder: (initials: string, current: boolean) =>
    svg(
      `<circle cx="20" cy="20" r="15" fill="${current ? MAP_COLORS.responder : '#2e2e30'}" stroke="${current ? '#fff' : MAP_COLORS.responderOld}" stroke-width="2.5" ${current ? '' : 'stroke-dasharray="4 3"'}/>${glyph(initials.replace(/[^\p{L}\p{N}]/gu, ''), 25, '#fff')}`,
    ),
  hazard: (color: string) => svg(`<path d="M20 4 37 35H3Z" fill="${color}" stroke="#111" stroke-width="2" stroke-linejoin="round"/>${glyph('!', 30)}`),
  note: svg(`<rect x="7" y="6" width="26" height="28" rx="4" fill="${MAP_COLORS.note}" stroke="#111" stroke-width="2"/><path d="M13 15h14M13 21h14M13 27h8" stroke="#111" stroke-width="2"/>`),
  staging: svg(`<rect x="6" y="6" width="28" height="28" rx="3" fill="${MAP_COLORS.staging}" stroke="#fff" stroke-width="2" transform="rotate(45 20 20) scale(.8) translate(5 5)"/>${glyph('S', 25, '#fff')}`),
  observation: svg(`<rect x="5" y="10" width="30" height="22" rx="5" fill="${MAP_COLORS.observation}" stroke="#111" stroke-width="2"/><circle cx="20" cy="21" r="6" fill="none" stroke="#111" stroke-width="2.5"/>`),
  draft: svg(`<circle cx="20" cy="20" r="8" fill="none" stroke="#fff" stroke-width="3"/><path d="M20 4v10M20 26v10M4 20h10M26 20h10" stroke="#fff" stroke-width="2.5"/>`),
};
