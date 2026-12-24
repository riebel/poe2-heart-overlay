import { z } from 'zod';
import { TradeError } from './errors.js';
import { setTimeout as delay } from 'node:timers/promises';

const windowSchema = z.object({ limit: z.number().int().positive(), count: z.number().int().nonnegative(), periodMs: z.number().positive(), resetAt: z.number().nonnegative() });
export const rateStateSchema = z.object({
  version: z.literal(1), nextRequestAt: z.number().nonnegative(), blockedUntil: z.number().nonnegative(),
  groups: z.record(z.string(), z.string()), policies: z.record(z.string(), z.array(windowSchema)),
  /** Per request group: the last time upstream counted more requests than the local servers sent (at least that many). */
  foreign: z.record(z.string(), z.object({ requests: z.number().int().positive(), seenAt: z.number().nonnegative() })).optional(),
  /** Times of the last searches of all local servers, and the end of the break they made necessary. */
  searches: z.array(z.number().nonnegative()).optional(), restUntil: z.number().nonnegative().optional(),
});
export type RateState = z.infer<typeof rateStateSchema>;
export type RequestGroup = 'search' | 'fetch' | 'data';
type Clock = { now: () => number; sleep: (ms: number, signal?: AbortSignal) => Promise<void> };
const defaultClock: Clock = { now: Date.now, sleep: (ms, signal) => delay(ms,undefined,{signal}) };
// Bootstrap only. Response policies replace these; no fixed quota is assumed permanent.
const bootstrap: Record<RequestGroup, [number, number][]> = {
  search: [[5, 10], [15, 60], [30, 300], [600, 21600]],
  fetch: [[12, 4], [16, 12], [50, 300], [1000, 21600]],
  data: [[5, 10], [15, 60]],
};

/**
 * Cloudflare in front of the trade site refuses searches for ten minutes while the official counters still show room, and names no limit.
 * On 24 Dec 2026 that came after about 14 and 16 searches in ten minutes, once 15 went through. At `most` the searches rest until `free` fit in again.
 */
export type Burst = { most: number; free: number; periodMs: number };
export const CLOUDFLARE: Burst = { most: 13, free: 5, periodMs: 600000 };

export class RateLimiter {
  readonly state: RateState;
  constructor(
    state?: RateState,
    private readonly save: (state: RateState) => Promise<void> = async () => {},
    private readonly clock = defaultClock,
    private readonly minIntervalMs = 4000,
    private readonly maxWaitMs = 20000,
    /** Requests out of 30 left to other clients on the same quota (e.g. an in-game price checker); 0 = only the small default reserve. */
    private readonly keepFree = 0,
    /** Undefined: searches are counted for the other servers, but this one never rests for them. */
    private readonly burst?: Burst,
  ) {
    this.state = state ?? { version: 1, nextRequestAt: 0, blockedUntil: 0, groups: {}, policies: {} };
  }
  restore(state?: RateState): void {
    // A server of an older version saves the state without the times: keep the own ones.
    const searches = [...new Set([...this.state.searches ?? [], ...state?.searches ?? []])].sort((a, b) => a - b), restUntil = Math.max(this.state.restUntil ?? 0, state?.restUntil ?? 0);
    Object.assign(this.state, state ?? { version: 1, nextRequestAt: 0, blockedUntil: 0, groups: {}, policies: {} });
    if (searches.length) this.state.searches = searches;
    if (restUntil) this.state.restUntil = restUntil;
  }
  private windows(group: RequestGroup) {
    const policy = this.state.groups[group] ?? group;
    this.state.groups[group] = policy;
    return this.state.policies[policy] ??= bootstrap[group].map(([limit, period]) => ({ limit, periodMs: period * 1000, count: 0, resetAt: 0 }));
  }
  /** Requests this server may use in a window. keepFree scales down with short windows but never grows beyond itself in long ones. */
  private usable(group: RequestGroup, limit: number): number {
    // Other clients on the same upstream policy can consume quota after our last response.
    // Leave 10% headroom (one to three requests), preserving usable tiny quotas.
    const reserve = Math.min(3, Math.max(1, Math.ceil(limit / 10)));
    const shared = group === 'data' ? 0 : Math.min(this.keepFree, Math.ceil(limit * this.keepFree / 30));
    return Math.max(1, limit - Math.max(reserve, shared));
  }
  /** End of the break after many searches, 0 without one. */
  private rest(now: number): number {
    if (!this.burst) return 0;
    const { most, free, periodMs } = this.burst, recent = (this.state.searches ?? []).filter(at => at > now - periodMs);
    if (recent.length >= most) this.state.restUntil = Math.max(this.state.restUntil ?? 0, recent[recent.length - 1 - (most - free)]! + periodMs);
    return (this.state.restUntil ?? 0) > now ? this.state.restUntil! : 0;
  }
  private nextAllowed(group: RequestGroup): number {
    const now = this.clock.now();
    let next = Math.max(now, this.state.nextRequestAt, this.state.blockedUntil, group === 'search' ? this.rest(now) : 0);
    for (const window of this.windows(group)) {
      if (window.resetAt <= now) { window.count = 0; window.resetAt = 0; }
      if (window.count >= this.usable(group, window.limit)) next = Math.max(next, window.resetAt);
    }
    return next;
  }
  async acquire(group: RequestGroup, signal?: AbortSignal): Promise<void> {
    const deadline = this.clock.now() + this.maxWaitMs;
    while (true) {
      signal?.throwIfAborted();
      const next = this.nextAllowed(group);
      if (next > deadline) throw new TradeError('RATE_LIMIT_WAIT', 'Request deferred to respect the upstream quota. Retry after the indicated delay.', Math.ceil((next - this.clock.now()) / 1000));
      if (next > this.clock.now()) { await this.clock.sleep(next - this.clock.now(), signal); continue; }
      const now = this.clock.now();
      for (const window of this.windows(group)) {
        window.count++;
        // A whole period from the last observation is deliberately conservative.
        window.resetAt = Math.max(window.resetAt, now + window.periodMs + 1000);
      }
      this.state.nextRequestAt = now + this.minIntervalMs;
      if (group === 'search') this.state.searches = [...(this.state.searches ?? []).filter(at => at > now - CLOUDFLARE.periodMs), now];
      await this.save(this.state); // reserve before sending, including across process crashes
      return;
    }
  }
  async observe(group: RequestGroup, headers: Headers, status: number): Promise<void> {
    const now = this.clock.now();
    const policy = headers.get('x-rate-limit-policy');
    const rules = headers.get('x-rate-limit-rules')?.split(',').map(r => r.trim().toLowerCase()) ?? [];
    const windows: RateState['policies'][string] = [];
    let malformed = false;
    for (const rule of rules) {
      const limits = headers.get(`x-rate-limit-${rule}`)?.split(',') ?? [];
      const states = headers.get(`x-rate-limit-${rule}-state`)?.split(',') ?? [];
      if (!limits.length || limits.length !== states.length) malformed = true;
      for (const [i, raw] of limits.entries()) {
        const [limit, period] = raw.trim().split(':').map(Number);
        const [count, statePeriod, penalty] = (states[i] ?? '').trim().split(':').map(Number);
        if (!limit || limit < 1 || !period || period < 1 || !Number.isSafeInteger(limit) || !Number.isSafeInteger(period) || count === undefined || !Number.isSafeInteger(count) || count < 0 || statePeriod !== period || penalty === undefined || !Number.isFinite(penalty) || penalty < 0) { malformed = true; continue; }
        windows.push({ limit, periodMs: period * 1000, count, resetAt: now + period * 1000 + 1000 });
        if (penalty > 0) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + penalty * 1000 + 1000);
      }
    }
    if ((policy && !rules.length) || (rules.length && (!policy || !windows.length))) malformed = true;
    if (policy && windows.length && !malformed) {
      const previous = this.state.groups[group];
      // Local windows are held at least as long as upstream ones, so a higher upstream count means other clients.
      const known = this.state.policies[policy];
      const excess = previous === policy && known ? Math.max(0, ...windows.map((w, i) => {
        const local = known[i];
        return local?.periodMs === w.periodMs && local.limit === w.limit ? w.count - (local.resetAt > now ? local.count : 0) : 0;
      })) : 0;
      if (excess > 0) this.state.foreign = { ...this.state.foreign, [group]: { requests: excess, seenAt: now } };
      this.state.groups[group] = policy;
      this.state.policies[policy] = windows;
      if (previous && previous !== policy && !Object.values(this.state.groups).includes(previous)) delete this.state.policies[previous];
    }
    const retry = headers.get('retry-after');
    const retryMs = retry === null ? 0 : /^\d+(\.\d+)?$/.test(retry.trim()) ? Number(retry) * 1000 : Math.max(0, Date.parse(retry) - now);
    if (Number.isFinite(retryMs) && retryMs > 0) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + retryMs + 1000);
    if (status === 429) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + (retryMs > 0 ? retryMs : 60000) + 1000);
    if (status === 401 || status === 403) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + 15 * 60 * 1000);
    if (status >= 500) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + 15000);
    if (malformed) this.state.blockedUntil = Math.max(this.state.blockedUntil, now + 15 * 60 * 1000);
    await this.save(this.state);
    if (malformed) throw new TradeError('INVALID_RATE_HEADERS', 'Incomplete upstream quota headers. Previous limits are retained and requests are paused for 15 minutes.',900);
  }
  status() {
    const now = this.clock.now();
    const retryAfterSecondsByEndpoint = Object.fromEntries((['data','search','fetch'] as const).map(group => [group, Math.max(0,Math.ceil((this.nextAllowed(group)-now)/1000))]));
    // Windows up to a minute only space requests; the longer ones decide how many are left.
    const left = (group: RequestGroup) => {
      if (this.state.blockedUntil > now) return 0;
      const windows = this.windows(group), long = windows.filter(w => w.periodMs > 60000);
      return Math.min(...(long.length ? long : windows).map(w => Math.max(0, this.usable(group, w.limit) - (w.resetAt > now ? w.count : 0))));
    };
    const requestsLeft = { search: left('search'), fetch: left('fetch') };
    const otherClients = Object.fromEntries(Object.entries(this.state.foreign ?? {}).map(([group, f]) => [group, { requests: f.requests, seenAt: new Date(f.seenAt).toISOString() }]));
    return { minIntervalMs: this.minIntervalMs, blockedUntil: this.state.blockedUntil > now ? new Date(this.state.blockedUntil).toISOString() : null,
      retryAfterSeconds: Math.max(0, Math.ceil((this.state.blockedUntil - now) / 1000)), retryAfterSecondsByEndpoint, requestsLeft, keptFree: this.keepFree, otherClients, policies: structuredClone(this.state.policies),
      /** Which policy each request group used last (keys of policies); missing before the first response. */
      groups: { ...this.state.groups } };
  }
}
