/** What the overlay needs from the official PoE 2 trade site: the league, the modifiers and one kind of search. No login. */
import { z } from 'zod';
import { Cache } from './cache.js';
import { TradeError } from './errors.js';
import type { TradeHttp } from './http.js';

const API = '/api/trade2';
/** Shared answers of the same search, for a reveal that is read twice. */
const SEARCH_TTL_MS = 20000;
const LEAGUES_TTL_MS = 30 * 60000, STATS_TTL_MS = 24 * 3600000;
/** As many offers as one request returns. */
const OFFERS = 10;
/** So many requests at most for the offers of one search. */
const MOST_PAGES = 5;
export const MOST_OFFERS = OFFERS * MOST_PAGES;

const text = z.string().trim().min(1).max(200);
const leaguesSchema = z.object({ result: z.array(z.object({ id: text, realm: z.string().optional() })) });
const statsSchema = z.object({ result: z.array(z.object({ id: text, entries: z.array(z.object({ id: text, text: z.string().min(1) })) })) });
const searchSchema = z.object({ id: z.string().min(1).max(8192), result: z.array(z.string().min(1)), total: z.number().int().nonnegative() });
// An offer that was sold between search and fetch comes back as null.
const fetchSchema = z.object({ result: z.array(z.unknown()) });
/** Modifiers come as plain text or as records with a description. */
const modSchema = z.union([z.string(), z.object({ description: z.string() }).transform(mod => mod.description)]);
/** Only instant buyout offers have a fee. */
const offerSchema = z.object({
  id: z.string().min(1),
  listing: z.object({ fee: z.number().finite().nonnegative(), price: z.object({ amount: z.number().finite().positive(), currency: text }), account: z.object({ name: z.string() }).optional() }),
  item: z.object({ id: z.string().optional(), league: text, explicitMods: z.array(modSchema).optional() }),
});

export type StatFilter = { id: string; min?: number; max?: number };
type Offer = { price: { amount: number; currency: string }; seller: string | null; item: { explicitMods?: string[] } };
/** more: there are further offers that were not loaded. */
export type SearchResult = { totalMatches: number; listings: Offer[]; more?: boolean };

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new TradeError('UPSTREAM_SCHEMA_CHANGED', 'The trade site answers in a new format. No prices were guessed.');
  return result.data;
}

/** The one softcore challenge league. */
export function selectLeague(leagues: { id: string; realm?: string }[], wanted?: string): string {
  const all = leagues.filter(l => (l.realm ?? 'poe2') === 'poe2').map(l => l.id);
  const found = wanted ? all.filter(id => id === wanted) : all.filter(id => !/\b(standard|hardcore|ruthless|ssf|hc|void)\b/i.test(id));
  if (found.length !== 1) throw new TradeError('LEAGUE_UNKNOWN', `Cannot tell the current league, the trade site lists: ${all.join(', ')}.`, 300);
  return found[0]!;
}

/** The cheapest Hearts with all these modifiers, instant buyout only. */
export function heartQuery(stats: StatFilter[]) {
  return { query: { status: { option: 'securable' }, name: 'Heart of the Well', type: 'Diamond',
    stats: [{ type: 'and', filters: stats.map(({ id, ...value }) => ({ id, ...(Object.keys(value).length ? { value } : {}) })) }], filters: {} }, sort: { price: 'asc' } };
}

export class TradeService {
  private readonly cache: Cache;
  /** league: a certain one instead of the current challenge league. */
  constructor(private readonly http: TradeHttp, private readonly league?: string, now = Date.now) { this.cache = new Cache(now); }

  async currentLeague(signal?: AbortSignal): Promise<string> {
    // Chosen before it is kept: a list without a clear answer, as between two leagues, is asked for again.
    return this.cache.get('leagues', LEAGUES_TTL_MS, async () => selectLeague(parse(leaguesSchema, await this.http.request('data', `${API}/data/leagues`, undefined, signal)).result, this.league));
  }

  /** All modifiers the Well can reveal, with the IDs a search needs. */
  async desecratedMods(signal?: AbortSignal): Promise<{ id: string; text: string }[]> {
    const stats = await this.cache.get('stats', STATS_TTL_MS, async () => parse(statsSchema, await this.http.request('data', `${API}/data/stats`, undefined, signal)));
    return stats.result.find(group => group.id === 'desecrated')?.entries ?? [];
  }

  /** One search. Below minToFetch the count alone suffices, otherwise load pages until enough returns true. */
  search(league: string, stats: StatFilter[], signal?: AbortSignal, enough: (result: SearchResult) => boolean = () => true, minToFetch = 1): Promise<SearchResult> {
    return this.cache.get(`search:${league}:${minToFetch}:${JSON.stringify(stats)}`, SEARCH_TTL_MS, async () => {
      const found = parse(searchSchema, await this.http.request('search', `${API}/search/poe2/${encodeURIComponent(league)}`, heartQuery(stats), signal));
      const all = [...new Set(found.result)], answer: SearchResult = { totalMatches: found.total, listings: [], more: all.length > 0 };
      for (let from = 0; found.total >= minToFetch && answer.more && from < MOST_OFFERS && (!from || !enough(answer)); from += OFFERS) {
        answer.listings.push(...await this.offers(league, found.id, all.slice(from, from + OFFERS), signal));
        answer.more = found.total > from + OFFERS && all.length > from + OFFERS;
      }
      return answer;
    });
  }
  /** Up to ten offers, in the order of the search: the cheapest first. */
  private async offers(league: string, query: string, ids: string[], signal?: AbortSignal): Promise<Offer[]> {
    const { result } = parse(fetchSchema, await this.http.request('fetch', `${API}/fetch/${ids.map(encodeURIComponent).join(',')}?query=${encodeURIComponent(query)}&realm=poe2`, undefined, signal));
    const offers = new Map<string, Offer>();
    for (const raw of result) {
      const offer = offerSchema.safeParse(raw).data;
      if (!offer || !ids.includes(offer.id) || offers.has(offer.id) || offer.item.league !== league || (offer.item.id && offer.item.id !== offer.id)) continue;
      offers.set(offer.id, { price: offer.listing.price, seller: offer.listing.account?.name ?? null, item: { explicitMods: offer.item.explicitMods } });
    }
    return ids.flatMap(id => offers.get(id) ?? []);
  }

  status() { return this.http.status(); }
}
