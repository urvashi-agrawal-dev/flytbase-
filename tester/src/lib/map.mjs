/**
 * Measures the map from the outside. The tester taps a few points, reads the
 * coordinates the product shows for them, and fits screen = f(position). It can
 * then tap where the simulator says something is, and see what is really there.
 * No access to the map's internals.
 */
export async function calibrate(user) {
  const b = await user.canvasBox();
  const pts = [
    [0.4, 0.3],
    [0.8, 0.35],
    [0.55, 0.8],
    [0.35, 0.7],
    [0.75, 0.75],
  ].map(([fx, fy]) => ({ x: b.x + b.width * fx, y: b.y + b.height * fy }));
  await user.tool('Note');
  for (const p of pts) p.at = await user.readPoint(p.x, p.y);
  await user.page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
  if (pts.some((p) => !p.at)) throw new Error('the map showed no coordinates for a tapped point');
  const X = fit(pts, (p) => p.x);
  const Y = fit(pts, (p) => p.y);
  const toScreen = ({ lat, lng }) => ({ x: X(lat, lng), y: Y(lat, lng) });
  const error = Math.max(...pts.map((p) => Math.hypot(toScreen(p.at).x - p.x, toScreen(p.at).y - p.y)));
  const inside = ({ x, y }) => x > b.x + 40 && x < b.x + b.width - 40 && y > b.y + 60 && y < b.y + b.height - 60;
  return { toScreen, inside, error };
}

/** Least squares for v = a + b·lat + c·lng, centred to stay well conditioned. */
function fit(pts, value) {
  const n = pts.length;
  const mLat = pts.reduce((s, p) => s + p.at.lat, 0) / n;
  const mLng = pts.reduce((s, p) => s + p.at.lng, 0) / n;
  const mV = pts.reduce((s, p) => s + value(p), 0) / n;
  let uu = 0, vv = 0, uv = 0, uy = 0, vy = 0;
  for (const p of pts) {
    const u = (p.at.lat - mLat) * 1e5;
    const v = (p.at.lng - mLng) * 1e5;
    const y = value(p) - mV;
    uu += u * u; vv += v * v; uv += u * v; uy += u * y; vy += v * y;
  }
  const det = uu * vv - uv * uv;
  const B = (uy * vv - vy * uv) / det;
  const C = (vy * uu - uy * uv) / det;
  return (lat, lng) => mV + B * (lat - mLat) * 1e5 + C * (lng - mLng) * 1e5;
}
