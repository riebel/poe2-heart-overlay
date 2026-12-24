/** Currency values from poe.ninja (PoE 2 economy). Not a GGG request, so it costs no trade quota. */
import { z } from 'zod';
import { USER_AGENT } from '../user-agent.js';

const BASE = 'https://poe.ninja/poe2/api/economy/exchange/current/overview';
/**
 * Only bundles the calls of one check: poe.ninja itself updates about every 10 minutes, a longer cache here would add
 * to that age. A failed refresh yields null, never an old rate.
 */
const TTL_MS = 60000;

const rate = z.number().finite().positive();
const overviewSchema = z.object({
  core: z.object({ primary: z.string(), rates: z.record(z.string(), rate) }),
  lines: z.array(z.object({ id: z.string(), primaryValue: z.number().finite().nonnegative() })),
});
export type Rates = {
  source: 'poe.ninja'; league: string; fetchedAt: string; chaosPerDivine: number; exaltedPerDivine: number; exaltedPerChaos: number;
  /** Chaos value of one unit in full precision, keyed by trade currency ID. */
  chaosPer: Record<string, number>;
};
/**
 * null = poe.ninja has no current rate; callers must then not compare across currencies.
 * Without a league the current one is looked up at GGG; a failure there is thrown with its own cause and retry time.
 */
export type RateSource = (league?: string) => Promise<Rates | null>;

export const roundRate = (n: number, digits = 4) => Number(n.toPrecision(digits));
export function parseRates(raw: unknown, league: string, fetchedAt: string): Rates {
  const { core, lines } = overviewSchema.parse(raw);
  /** Units per primary currency. */
  const units = (id: string) => id === core.primary ? 1 : core.rates[id];
  const chaos = units('chaos'), divine = units('divine'), exalted = units('exalted');
  if (!chaos || !divine || !exalted) throw new Error('poe.ninja lists no chaos, divine or exalted rate.');
  const chaosPer: Record<string, number> = {};
  for (const line of lines) if (line.primaryValue > 0) chaosPer[line.id] = line.primaryValue * chaos;
  Object.assign(chaosPer, { chaos: 1, divine: chaos / divine, exalted: chaos / exalted });
  return { source: 'poe.ninja', league, fetchedAt, chaosPerDivine: roundRate(chaos / divine), exaltedPerDivine: roundRate(exalted / divine), exaltedPerChaos: roundRate(exalted / chaos), chaosPer };
}

export class NinjaRates {
  private cache = new Map<string, { at: number; value: Rates }>();
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly now = Date.now) {}
  /** Every overview brings the rates; chaosPer then holds the things of that type, for example omens under "Ritual". */
  async get(league: string, type = 'Currency'): Promise<Rates | null> {
    const key = `${type}|${league}`, cached = this.cache.get(key);
    if (cached && this.now() - cached.at < TTL_MS) return cached.value;
    try {
      const response = await this.fetcher(`${BASE}?league=${encodeURIComponent(league)}&type=${type}`, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
      const value = parseRates(await response.json(), league, new Date(this.now()).toISOString());
      this.cache.set(key, { at: this.now(), value });
      return value;
    } catch (error) {
      console.error('poe.ninja rates failed:', error instanceof Error ? error.message : error);
      return null;
    }
  }
}

export function createRateSource(ninja: Pick<NinjaRates, 'get'>, currentLeague: () => Promise<string>): RateSource {
  return async league => ninja.get(league ?? await currentLeague());
}
