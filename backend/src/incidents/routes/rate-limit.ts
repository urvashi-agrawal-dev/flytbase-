/** Counts failures (or calls) per address in a sliding window. In memory: one backend process. */
export class RateLimit {
  private hits = new Map<string, number[]>();

  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  private recent(key: string): number[] {
    const since = Date.now() - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list;
  }

  blocked(key: string): boolean {
    return this.recent(key).length >= this.max;
  }

  hit(key: string): void {
    this.hits.set(key, [...this.recent(key), Date.now()]);
  }
}
