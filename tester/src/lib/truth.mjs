/**
 * Sources the product under test does not control: the simulator's own state and
 * the faults this tester causes. Only the starter kit's control API is used.
 */
export class Truth {
  constructor(api) {
    this.api = api;
  }

  async #call(path, method = 'GET', body) {
    const res = await fetch(this.api + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}`);
    return res.json();
  }

  health = () => this.#call('/api/health');
  devices = async () => (await this.#call('/api/devices')).devices;
  drones = async () => (await this.#call('/api/control/state')).drones;
  drone = async (id) => (await this.drones())[id];
  fly = (id) => this.#call('/api/control/command', 'POST', { deviceId: id, type: 'takeoff' });
  sim = (action, speed) => this.#call('/api/control/sim', 'POST', { action, speed });
  fault = (f) => this.#call('/api/control/fault', 'POST', f);
  clearFaults = () => this.#call('/api/control/fault', 'DELETE');
  video = (action, deviceId) => this.#call('/api/control/video', 'POST', { action, deviceId });

  /** A known starting point, so a run does not depend on the one before. */
  async reset() {
    await this.clearFaults();
    await this.sim('reset');
    await this.sim('start', 1);
    for (const d of await this.devices()) if (d.type === 'drone') await this.video('start', d.id).catch(() => undefined);
  }
}

export function metres(a, b) {
  const k = 111_320;
  return Math.hypot((a.lat - b.lat) * k, (a.lng - b.lng) * k * Math.cos((a.lat * Math.PI) / 180));
}
