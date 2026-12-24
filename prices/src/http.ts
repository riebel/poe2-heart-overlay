import { TradeError } from './errors.js';
import { RateLimiter, type RequestGroup } from './rate-limit.js';
import type { StateStore } from './state.js';

const ORIGIN = 'https://www.pathofexile.com';
export class TradeHttp {
  private queue: Promise<unknown> = Promise.resolve();
  private stopping = new AbortController();
  private pending = 0;
  constructor(readonly limiter: RateLimiter, private readonly userAgent: string, private readonly fetcher: typeof fetch = fetch, private readonly store?: StateStore) {}
  request(group: RequestGroup, path: string, body?: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.pending >= 16) return Promise.reject(new TradeError('SERVER_BUSY', 'Request queue is full. Wait before submitting more searches.',20));
    this.pending++;
    signal = signal ? AbortSignal.any([signal, this.stopping.signal]) : this.stopping.signal;
    // Local queue bounds work; the store serializes requests across chat processes.
    const work = async () => {
      signal?.throwIfAborted();
      await this.limiter.acquire(group, signal);
      signal?.throwIfAborted();
      let response: Response;
      try {
        response = await this.fetcher(ORIGIN + path, {
          method: body === undefined ? 'GET' : 'POST', redirect: 'error',
          headers: { 'User-Agent': this.userAgent, Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
        });
      } catch {
        throw new TradeError('NETWORK_ERROR', 'Trade request failed or timed out. No automatic retry was sent.');
      }
      // The counters alone do not explain every refusal: keep what the server says about it.
      if (response.status === 429) console.error(`429 on ${group}: ${[...response.headers].filter(([name]) => /^(x-rate-limit|retry-after|server$)/.test(name)).map(([name, value]) => `${name}=${value}`).join(' ')}`);
      try { await this.limiter.observe(group, response.headers, response.status); }
      catch (error) { await response.body?.cancel(); throw error; }
      if (!response.ok) {
        let detail = '';
        if ((response.status === 400 || response.status === 422) && response.headers.get('content-type')?.includes('application/json')) {
          try {
            const data = await response.json() as { error?: { message?: unknown } };
            if (typeof data.error?.message === 'string') detail = `: ${data.error.message.slice(0, 1000)}`;
          } catch { /* Status code remains useful if the error body is malformed. */ }
        } else await response.body?.cancel();
        const retry = this.limiter.status().retryAfterSeconds;
        if (response.status === 429) throw new TradeError('UPSTREAM_RATE_LIMIT', 'GGG rate limit reached. Requests are paused; no automatic retry.', retry);
        if (response.status === 401 || response.status === 403) throw new TradeError('ACCESS_DENIED', 'Anonymous access was denied or challenged. Requests are paused for 15 minutes. No login or challenge bypass is attempted.', retry);
        throw new TradeError('UPSTREAM_HTTP_ERROR', `Trade endpoint returned HTTP ${response.status}${detail}. No automatic retry.`, retry || undefined, response.status);
      }
      const type = response.headers.get('content-type') ?? '';
      if (!type.toLowerCase().includes('application/json')) {
        await response.body?.cancel();
        await this.limiter.observe(group, new Headers(), 403);
        throw new TradeError('UNEXPECTED_RESPONSE', 'Expected JSON; received a webpage or challenge. Requests are paused for 15 minutes.');
      }
      try { return await response.json(); }
      catch { throw new TradeError('INVALID_JSON', 'Trade endpoint returned invalid JSON.'); }
    };
    const task = this.queue.then(() => this.store
      ? this.store.runExclusive(async state => { this.limiter.restore(state); return work(); }, signal)
      : work()).finally(() => { this.pending--; });
    this.queue = task.catch(() => {});
    return task;
  }
  async status() {
    if (!this.store) return this.limiter.status();
    const task = this.queue.then(() => this.store!.runExclusive(async state => {
      this.limiter.restore(state);
      return this.limiter.status();
    }, this.stopping.signal));
    this.queue = task.catch(() => {});
    return task;
  }
  async close(): Promise<void> {
    this.stopping.abort();
    await this.queue;
  }
}
