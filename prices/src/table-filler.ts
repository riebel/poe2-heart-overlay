/** Searches the prices of the table one after the other. Only the server (table-server.ts) and its helper (helper.ts) do this, the overlay never. */
import { TradeError } from './errors.js';
import type { StatEntry } from './mods.js';
import { decodeRolls } from './rolls.js';
import { marketPrice, toChaos } from './heart.js';
import type { Rates, RateSource } from './rates.js';
import type { Job, Work } from './table-work.js';
import type { SearchResult, TradeService } from './trade.js';

/** From one search to the next at least: 15 in ten minutes (CLOUDFLARE_SERVER in rate-limit.ts). */
export const PACE_MS = 40000;
/** For good after the first refusal: just under the 13 in ten minutes after which Cloudflare may refuse (CLOUDFLARE). */
export const CAREFUL_PACE_MS = 47000;
export const paceFor = (refused: boolean): number => refused ? CAREFUL_PACE_MS : PACE_MS;
/** A lock doubles the pause between two searches, up to this. */
const MAX_PACE_MS = 5 * 60000;
/** After a server or network error. */
const OUTAGE_MS = 5 * 60000;
/** Of all searches in the long quota window. Its count is only known from the last answer, so one search now and then finds out when there is room again. */
const LONG_WINDOW_SHARE = 0.95, LONG_WINDOW_MS = 3600000;
const PROBE_MS = 20 * 60000;

type Status = Awaited<ReturnType<TradeService['status']>>;
export type Pace = (status: Pick<Status, 'policies' | 'groups' | 'refused'>) => number;
/**
 * The pace that spreads this share of the long quota window evenly over it, 0 while its limit is unknown. The trade site names the limit with every answer
 * and changes it without notice: 600 searches in six hours, since 30 Dec 2026 300. So the pace follows by itself, in both directions.
 */
export const evenPace = ({ policies, groups }: Parameters<Pace>[0], share: number): number =>
  Math.max(0, ...(policies[groups.search ?? ''] ?? []).filter(w => w.periodMs > LONG_WINDOW_MS).map(w => Math.ceil(w.periodMs / (w.limit * share))));
/** Just below LONG_WINDOW_SHARE: at that it would stop and only probe. */
const SERVER_SHARE = 0.94;
export const serverPace: Pace = status => Math.max(paceFor(status.refused), evenPace(status, SERVER_SHARE));
/** Eight searches in ten minutes: five of the thirteen (CLOUDFLARE) stay free for a game started all of a sudden. */
const HELPER_PACE_MS = 75000;
/** The other half of the long window is for the overlay and the player's own price checks. */
const HELPER_SHARE = 0.48;
export const helperPace: Pace = status => Math.max(HELPER_PACE_MS, evenPace(status, HELPER_SHARE));

export class TableFiller {
  /** Doubled by a lock, back to 1 bit by bit. Apart from the pace itself, so that a new limit counts at once. */
  private slowed = 1;
  private lastSearch = 0;
  constructor(private readonly trade: Pick<TradeService, 'search' | 'status'>, private readonly rates: RateSource, private readonly work: Work, private readonly league: string,
    private readonly now = Date.now, private readonly least: Pace = serverPace, private readonly entries: StatEntry[] = []) {}

  /** One search. Returns how long to wait before the next one. */
  async step(signal?: AbortSignal): Promise<number> {
    try { return await this.fill(signal); }
    catch (error) {
      if (signal?.aborted) return 0;
      if (!(error instanceof TradeError)) { console.error(error); return OUTAGE_MS; }
      console.error(`Price table: ${error.code} ${error.message}`);
      // Waiting for our own quota is routine; anything GGG refused deserves a long pause.
      if (error.code === 'RATE_LIMIT_WAIT' || error.code === 'SERVER_BUSY') return (error.retryAfterSeconds ?? 20) * 1000;
      // An outage is no refusal: try again soon, at the same pace.
      if (error.code === 'NETWORK_ERROR' || (error.status ?? 0) >= 500) return Math.max(OUTAGE_MS, (error.retryAfterSeconds ?? 0) * 1000);
      this.slowed = Math.min(MAX_PACE_MS / PACE_MS, this.slowed * 2);
      return Math.max(60000, (error.retryAfterSeconds ?? 600) * 1000);
    }
  }

  private async fill(signal?: AbortSignal): Promise<number> {
    const { requestsLeft, policies, groups } = await this.trade.status();
    const crowded = (policies[groups.search ?? ''] ?? []).some(w => w.periodMs > LONG_WINDOW_MS && w.resetAt > this.now() && w.count >= w.limit * LONG_WINDOW_SHARE);
    // The last one of a short window is kept. In the long one it would wait for hours, so it goes to the search that finds out.
    if (requestsLeft.search < (crowded ? 1 : 2)) return 20000;
    if (crowded && this.now() - this.lastSearch < PROBE_MS) return 60000;
    const rates = await this.rates();
    if (!rates) return 60000;
    const job = await this.work.next(rates.chaosPerDivine);
    if (!job) return 60000;
    try { return await this.search(job, rates, signal); }
    catch (error) {
      // Stopped, or no room for a search: not the fault of this combination.
      await this.work.failed(job, !!signal?.aborted || (error instanceof TradeError && error.code === 'RATE_LIMIT_WAIT'));
      throw error;
    }
  }

  private async search(job: Job, rates: Rates, signal?: AbortSignal): Promise<number> {
    const start = this.lastSearch = this.now();
    // One seller may have all of the cheapest offers: then the next ones too, until there is a price.
    const price = (result: SearchResult) => marketPrice(result, rates.chaosPer), result = await this.trade.search(this.league, job.filters, signal, r => price(r) !== undefined);
    const sample = sellerSample(job, result, rates, this.entries);
    await this.work.done(job, { at: this.now(), offers: result.totalMatches, chaos: price(result), ...(sample.length && this.entries.length ? { sample } : {}) });
    this.slowed = Math.max(1, this.slowed * 0.98);
    // By the limit this very answer named.
    const least = this.least(await this.trade.status());
    return Math.max(1000, start + Math.max(least, Math.min(MAX_PACE_MS, least * this.slowed)) - this.now());
  }
}

/** Keep the lowest ask of each seller with numeric rolls only. Extra stats are optional for older clients. */
export function sellerSample(job: Job, result: SearchResult, rates: Rates, entries: StatEntry[]) {
  const ids = [...job.keys].sort().map(key => key.slice(key.indexOf(':') + 1));
  const cheapest = new Map<string, NonNullable<import('./table-work.js').Found['sample']>[number]>();
  for (const { seller, price, item } of result.listings) {
    const chaos = toChaos(price, rates.chaosPer);
    if (!seller || !chaos || chaos >= (cheapest.get(seller)?.chaos ?? Infinity)) continue;
    const rolls = decodeRolls(item?.explicitMods ?? [], entries);
    const extra = [...rolls].filter((r): r is [string, number] => r[1] !== null && !ids.includes(r[0]) && /^desecrated\.stat_\d{1,12}$/.test(r[0]));
    cheapest.set(seller, { chaos, rolls: ids.map(id => rolls.get(id) ?? null), ...(extra.length && ids.length + extra.length === 4 ? { extra } : {}) });
  }
  return [...cheapest.values()].sort((a, b) => a.chaos - b.chaos).slice(0, 10);
}
