/** Bounded TTL cache; concurrent identical work shares one promise. Failures are never cached. */
export class Cache {
  private values = new Map<string, { value: unknown; expires: number }>();
  private pending = new Map<string, Promise<unknown>>();
  constructor(private readonly now = Date.now, private readonly capacity = 200) {}

  async get<T>(key: string, ttlMs: number, work: () => Promise<T>): Promise<T> {
    const entry = this.values.get(key);
    if (entry && entry.expires > this.now()) return structuredClone(entry.value) as T;
    this.values.delete(key);
    const existing = this.pending.get(key);
    if (existing) return structuredClone(await existing) as T;
    const promise = (async () => {
      const value = await work();
      this.values.set(key, { value, expires: this.now() + ttlMs });
      while (this.values.size > this.capacity) this.values.delete(this.values.keys().next().value!);
      return value;
    })();
    this.pending.set(key, promise);
    try { return structuredClone(await promise); }
    finally { this.pending.delete(key); }
  }
}
