import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { Cache } from './cache.js';
import { TradeError } from './errors.js';
import { TradeHttp } from './http.js';
import { mercenaryCandidateQuery, matchesMercenaryQuery } from './mercenary.js';
import { searchSchema, snapshotSchema, leaguesSchema, filterCatalogSchema, itemsSchema, statsSchema, searchResponseSchema, fetchResponseSchema, listingSchema, type SearchCriteria } from './schema.js';
import { itemIdentity, queryFingerprint, type Observation, type SearchSnapshot, type SnapshotListing } from './shared/snapshot.js';

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (!result.success) throw new TradeError('UPSTREAM_SCHEMA_CHANGED', 'The trade response format changed. No prices were inferred.');
  return result.data;
}
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  return JSON.stringify(value);
}
/** What differs between the two games' trade sites; query format, response format and quotas are the same. */
export type GameProfile = { game: 'poe1' | 'poe2'; realm: 'pc' | 'poe2'; label: string; api: string; realmPath: string; site: string };
export const POE1: GameProfile = { game: 'poe1', realm: 'pc', label: 'PoE 1 PC', api: '/api/trade', realmPath: '', site: '/trade/search' };
export const POE2: GameProfile = { game: 'poe2', realm: 'poe2', label: 'PoE 2', api: '/api/trade2', realmPath: '/poe2', site: '/trade2/search/poe2' };

export function selectLeague(leagues: z.infer<typeof leaguesSchema>['result'], explicit?: string, profile = POE1) {
  const pc = leagues.filter(l => (l.realm ?? profile.realm) === profile.realm);
  if (explicit) {
    const found = pc.find(l => l.id === explicit);
    if (!found) throw new TradeError('INVALID_LEAGUE', `League is not in the current ${profile.label} trade catalog. Call ${profile.game === 'poe1' ? 'poe' : 'poe2'}_leagues.`);
    return found.id;
  }
  const candidates = pc.filter(l => !/\b(standard|hardcore|ruthless|ssf|hc|void)\b/i.test(l.id));
  if (candidates.length !== 1) throw new TradeError('LEAGUE_AMBIGUOUS', 'Cannot select one current softcore league reliably. List the leagues and specify a league explicitly.');
  return candidates[0]!.id;
}
export function tradeUrl(league: string, queryId: string, profile = POE1) {
  return `https://www.pathofexile.com${profile.site}/${encodeURIComponent(league)}/${encodeURIComponent(queryId)}`;
}
export function buildQuery(input: SearchCriteria) {
  const statFilter = ({ id, ...value }: SearchCriteria['stats'][number]) => ({ id, ...(Object.keys(value).length ? { value } : {}) });
  // A required skill/support group already implies the plain skill-presence filter.
  // Avoid charging anonymous query complexity for those duplicate AND constraints.
  const requiredSkills = new Set(input.statGroups
    .filter(group => group.type === 'mercenary' && (!group.value || (group.value.min ?? 0) > 0))
    .map(group => group.filters[0]!.id));
  const redundantPresence = (stat: SearchCriteria['stats'][number]) => requiredSkills.has(stat.id)
    && stat.min === undefined && stat.max === undefined && stat.option === undefined;
  const globalStats = input.stats.filter(stat => !redundantPresence(stat));
  const statGroups = input.statGroups.map(group => group.type === 'and'
    ? { ...group, filters: group.filters.filter(stat => !redundantPresence(stat)) } : group)
    .filter(group => group.filters.length > 0);
  const filters: Record<string, { filters: Record<string, unknown> }> = Object.create(null);
  for (const [group, values] of Object.entries(input.filters ?? {})) filters[group] = { filters: structuredClone(values) };
  if (input.category) {
    filters.type_filters ??= { filters: {} };
    if (filters.type_filters.filters.category) throw new TradeError('DUPLICATE_FILTER', 'Specify category once.');
    filters.type_filters.filters.category = { option: input.category };
  }
  if (input.price) {
    filters.trade_filters ??= { filters: {} };
    if (filters.trade_filters.filters.price) throw new TradeError('DUPLICATE_FILTER', 'Specify price once.');
    filters.trade_filters.filters.price = { ...(input.price.currency ? { option: input.price.currency } : {}),
      ...(input.price.min === undefined ? {} : { min: input.price.min }), ...(input.price.max === undefined ? {} : { max: input.price.max }) };
  }
  return { query: { status: { option: 'securable' }, ...(input.name ? { name: input.name } : {}), ...(input.type ? { type: input.type } : {}),
    stats: [
      ...(globalStats.length || !statGroups.length ? [{ type: 'and', filters: globalStats.map(statFilter) }] : []),
      ...statGroups.map(group => ({ type: group.type, filters: group.filters.map(statFilter), ...(group.value ? { value: { ...group.value } } : {}) })),
    ], filters }, sort: { price: 'asc' } };
}

/** Preserve groups intact, with at most one expensive Mercenary group per request. */
export function splitStatQueries(query: ReturnType<typeof buildQuery>) {
  const mercenary = query.query.stats.filter(group => group.type === 'mercenary');
  const ordered = [
    ...mercenary,
    ...query.query.stats.filter(group => group.type !== 'mercenary'),
  ];
  const bins: { groups: typeof query.query.stats; size: number; mercenary: boolean }[] = [];
  for (const group of ordered) {
    const size = group.filters.length;
    if (size > 10) throw new TradeError('QUERY_GROUP_TOO_COMPLEX', 'A stat group has more than 10 filters and cannot be split without changing its meaning. Reduce that group explicitly.');
    const isMercenary = group.type === 'mercenary';
    let bin = bins.find(b => b.size + size <= 10 && !(isMercenary && b.mercenary));
    if (!bin) { bin = { groups: [], size: 0, mercenary: false }; bins.push(bin); }
    bin.groups.push(group);
    bin.size += size;
    bin.mercenary ||= isMercenary;
  }
  // A required skill + single support implies global presence of that support.
  // Reuse one such necessary condition to narrow broad partial result lists.
  const requiredSingleSupport = (group: typeof query.query.stats[number]) => group.type === 'mercenary'
    && group.filters.length === 2
    && (!('value' in group) || !group.value || (group.value.min ?? 0) >= 2);
  const support = mercenary.find(requiredSingleSupport)?.filters[1];
  if (bins.length > 1 && support) {
    for (const bin of bins) {
      const alreadyRequired = bin.groups.some(group =>
        (group.type === 'and' || requiredSingleSupport(group))
        && group.filters.some(filter => filter.id === support.id));
      if (!alreadyRequired && bin.size < 10) {
        bin.groups.push({ type: 'and', filters: [{ id: support.id }] });
        bin.size++;
      }
    }
  }
  return bins.map(bin => ({ ...query, query: { ...query.query, stats: bin.groups } }));
}

export function normalizeListing(raw: unknown, league: string, allowedIds: Set<string>) {
  const parsed = listingSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { id, item, listing } = parsed.data;
  if (!allowedIds.has(id) || item.league !== league || (item.id && item.id !== id)) return null;
  return { listingId: id, item: { ...item, stackSize: item.stackSize ?? 1 }, price: listing.price,
    goldFee: listing.fee, indexedAt: listing.indexed ?? null, seller: listing.account?.name ?? null,
    instantBuyoutEvidence: 'securable query and numeric listing.fee' };
}
type Listing = NonNullable<ReturnType<typeof normalizeListing>>;
export function summarizePrices(listings: Listing[]) {
  const currencies = new Map<string, number[]>();
  for (const { price } of listings) {
    const amounts = currencies.get(price.currency) ?? [];
    amounts.push(price.amount);
    currencies.set(price.currency, amounts);
  }
  return [...currencies].map(([currency, amounts]) => {
    amounts.sort((a,b) => a-b);
    const middle = Math.floor(amounts.length / 2);
    return { currency, sampleCount: amounts.length, minimum: amounts[0]!, maximum: amounts.at(-1)!,
      median: amounts.length % 2 ? amounts[middle]! : (amounts[middle-1]! + amounts[middle]!) / 2 };
  });
}

/** Receives every search result, e.g. to append it to observations.jsonl. Failures never affect the search. */
export type Observer = (observation: Observation) => void | Promise<void>;

export class TradeService {
  private cache: Cache;
  /** Pause before the one retry of a transient upstream failure (tests set 0). */
  retryDelayMs = 2000;
  /** How long the league list is reused; a program that searches for hours raises it. */
  leaguesTtlMs = 300000;
  constructor(readonly http: TradeHttp, private readonly now = Date.now, private readonly defaultLeague?: string, private readonly observer?: Observer, readonly profile = POE1) { this.cache = new Cache(now); }
  private async observe(observation: Observation) {
    if (!this.observer) return;
    try { await this.observer(observation); }
    catch (error) { console.error('Observation log write failed:', error); }
  }
  private catalog<K>(kind: string, schema: z.ZodType<K>, ttlMs = 86400000, signal?: AbortSignal) {
    return this.cache.get(`catalog:${kind}`, ttlMs, async () => parse(schema, await this.http.request('data', `${this.profile.api}/data/${kind}`, undefined, signal)));
  }
  /** The league a search without an explicit league uses. */
  async currentLeague(signal?: AbortSignal): Promise<string> {
    return selectLeague((await this.catalog('leagues', leaguesSchema, this.leaguesTtlMs, signal)).result, this.defaultLeague, this.profile);
  }
  async leagues(signal?: AbortSignal) {
    const data = await this.catalog('leagues', leaguesSchema, this.leaguesTtlMs, signal);
    let currentLeague: string | null = null;
    try { currentLeague = selectLeague(data.result, undefined, this.profile); } catch { /* explicit selection remains possible */ }
    return { game: this.profile.game, realm: this.profile.realm, currentLeague, leagues: data.result.filter(l => (l.realm ?? this.profile.realm) === this.profile.realm), selection: 'Unique non-permanent softcore trade league; ambiguous results require an explicit league.' };
  }
  /** All stats of one catalog group, e.g. "desecrated". */
  async statEntries(group: string, signal?: AbortSignal) {
    const data = await this.catalog('stats', statsSchema, undefined, signal);
    return data.result.find(g => g.id === group)?.entries ?? [];
  }
  async findCatalog(kind: 'items' | 'stats' | 'filters', query: string, limit: number, signal?: AbortSignal) {
    const needle = query.trim().toLowerCase();
    if (kind === 'items') {
      const data = await this.catalog('items', itemsSchema, undefined, signal);
      const matches = data.result.flatMap(g => g.entries.map(e => ({ group: g.id, ...e })))
        .filter(e => [e.name, e.type, e.text].some(v => v?.toLowerCase().includes(needle)))
        .sort((a,b) => Number([b.name,b.type].some(v=>v?.toLowerCase()===needle))-Number([a.name,a.type].some(v=>v?.toLowerCase()===needle)));
      return { kind, matches: matches.slice(0, limit), total: matches.length, note: 'Use exact English name/type. Preserve discriminator for variants.' };
    }
    if (kind === 'stats') {
      const data = await this.catalog('stats', statsSchema, undefined, signal);
      const matches = data.result.flatMap(g => g.entries.map(e => ({ group: g.id, ...e }))).filter(e => `${e.id} ${e.text}`.toLowerCase().includes(needle));
      return { kind, matches: matches.slice(0, limit), total: matches.length };
    }
    const data = await this.catalog('filters', filterCatalogSchema, undefined, signal);
    const matches = data.result.flatMap(g => g.filters.map(f => ({ group: g.id, ...f }))).filter(f => JSON.stringify(f).toLowerCase().includes(needle));
    return { kind, matches: matches.slice(0, limit), total: matches.length };
  }
  private async validate(input: SearchCriteria, signal?: AbortSignal) {
    const catalog = await this.catalog('filters', filterCatalogSchema, undefined, signal);
    const status = catalog.result.find(g => g.id === 'status_filters')?.filters.find(f => f.id === 'status');
    if (!status?.option?.options?.some(o => o.id === 'securable')) throw new TradeError('INSTANT_FILTER_UNAVAILABLE', 'The live catalog does not advertise Instant Buyout. Search stopped.');
    const body = buildQuery(input);
    for (const [group, { filters }] of Object.entries(body.query.filters)) {
      const knownGroup = catalog.result.find(g => g.id === group && g.id !== 'status_filters');
      for (const [id, value] of Object.entries(filters)) {
        const known = knownGroup?.filters.find(f => f.id === id);
        if (!known) throw new TradeError('INVALID_FILTER', `Unknown filter ${group}.${id}. Use poe_find_catalog.`);
        const v = value as { min?: number; max?: number; option?: string; input?: string; r?: number; g?: number; b?: number; w?: number };
        if (v.input !== undefined && known.input === undefined) throw new TradeError('INVALID_FILTER', `Filter ${id} does not take free text.`);
        if ((v.min !== undefined || v.max !== undefined) && !known.minMax) throw new TradeError('INVALID_FILTER', `Filter ${id} does not support numeric bounds.`);
        if (v.option !== undefined && !known.option?.options?.some(o => String(o.id) === v.option && o.id !== null)) throw new TradeError('INVALID_FILTER', `Unknown option for ${id}. Use poe_find_catalog.`);
        if ([v.r,v.g,v.b,v.w].some(n => n !== undefined) && !known.sockets) throw new TradeError('INVALID_FILTER', `Filter ${id} does not support socket colors.`);
      }
    }
    if (input.name || input.type) {
      const items = (await this.catalog('items', itemsSchema, undefined, signal)).result.flatMap(g => g.entries);
      const matches = (value: NonNullable<SearchCriteria['name']>, candidate: string | undefined, discriminator?: string) => typeof value === 'string' ? value === candidate : value.option === candidate && value.discriminator === discriminator;
      if (!items.some(e => (!input.name || matches(input.name,e.name,e.discriminator)) && (!input.type || matches(input.type,e.type,e.discriminator)))) {
        throw new TradeError('UNKNOWN_ITEM', 'Exact name/type combination was not found in the current English catalog. Resolve it with poe_find_catalog(kind="items").');
      }
    }
    const allStats = [...input.stats, ...input.statGroups.flatMap(group => group.filters)];
    if (allStats.length) {
      const stats = (await this.catalog('stats', statsSchema, undefined, signal)).result.flatMap(g => g.entries);
      for (const stat of allStats) {
        const known = stats.find(s => s.id === stat.id);
        if (!known) throw new TradeError('INVALID_STAT', `Unknown stat ${stat.id}. Use poe_find_catalog(kind="stats").`);
        if (stat.option !== undefined && !known.option?.options.some(o=>String(o.id)===String(stat.option))) throw new TradeError('INVALID_STAT', `Unknown option for ${stat.id}.`);
      }
    }
    return body;
  }
  async search(raw: unknown, signal?: AbortSignal) {
    const input = searchSchema.parse(raw);
    const { includeGoldFee, ...searchInput } = input;
    const leagues = await this.catalog('leagues', leaguesSchema, this.leaguesTtlMs, signal);
    const league = selectLeague(leagues.result, input.league ?? this.defaultLeague, this.profile);
    const result = await this.cache.get(`search:${league}:${stable(searchInput)}`, 20000, async () => {
      const requestedQuery = await this.validate(input, signal);
      const candidateQuery = input.verifyMercenaryCandidates ? mercenaryCandidateQuery(requestedQuery) : undefined;
      const queries = candidateQuery ? [candidateQuery] : input.splitStatGroups ? splitStatQueries(requestedQuery) : [requestedQuery];
      const parts = [];
      for (const query of queries) {
        const search = parse(searchResponseSchema, await this.http.request('search', `${this.profile.api}/search${this.profile.realmPath}/${encodeURIComponent(league)}`, query, signal));
        if (queries.length > 1 && (search.inexact || search.total !== new Set(search.result).size)) {
          throw new TradeError('INCOMPLETE_SEARCH_INTERSECTION', 'A partial search returned approximate or truncated IDs. No complete intersection or cheapest matching offers can be established. Add explicit price/item constraints; no prices were inferred.');
        }
        parts.push({ query, search, searchAt: new Date(this.now()).toISOString() });
      }
      const first = parts[0]!;
      let matchingIds = [...new Set(first.search.result)];
      for (const part of parts.slice(1)) {
        const matches = new Set(part.search.result);
        matchingIds = matchingIds.filter(id => matches.has(id));
      }
      const searchAt = new Date(this.now()).toISOString();
      const ids = matchingIds.slice(0, candidateQuery ? input.candidateLimit : input.limit);
      const listings: (Listing & { fetchedAt: string })[] = [];
      let omitted = 0;
      let inspectedCount = 0;
      let rejectedCandidateCount = 0;
      for (let offset = 0; offset < ids.length; offset += 10) {
        const batch = ids.slice(offset, offset + 10);
        const response = parse(fetchResponseSchema, await this.http.request('fetch', `${this.profile.api}/fetch/${batch.map(encodeURIComponent).join(',')}?query=${encodeURIComponent(first.search.id)}${this.profile.game === 'poe2' ? '&realm=poe2' : ''}`, undefined, signal));
        const seen = new Set<string>();
        inspectedCount += batch.length;
        const fetchedAt = new Date(this.now()).toISOString();
        for (const rawListing of response.result) {
          const listing = normalizeListing(rawListing, league, new Set(batch));
          if (listing && !seen.has(listing.listingId)) {
            seen.add(listing.listingId);
            if (!candidateQuery || matchesMercenaryQuery(requestedQuery, listing.item.mercenarySkills)) listings.push({ ...listing, fetchedAt });
            else rejectedCandidateCount++;
          }
        }
        omitted += batch.length - seen.size;
        if (candidateQuery && listings.length >= input.limit) break;
      }
      const order = new Map(ids.map((id,i) => [id,i]));
      listings.sort((a,b) => order.get(a.listingId)! - order.get(b.listingId)!);
      return { game: this.profile.game, realm: this.profile.realm, league, status: 'securable' as const, queryId: first.search.id,
        tradeUrl: tradeUrl(league,first.search.id, this.profile), searchAt, totalMatches: candidateQuery ? listings.length : parts.length > 1 ? matchingIds.length : first.search.total,
        totalIsApproximate: candidateQuery ? true : parts.length > 1 ? false : first.search.inexact ?? false,
        inspectedCount, omittedCount: omitted, listings: listings.slice(0, input.limit), pricesByCurrency: summarizePrices(listings.slice(0, input.limit)),
        query: first.query, observedIds: ids, idsAvailable: first.search.result.length,
        searchStrategy: candidateQuery ? 'mercenary-candidate-verification' : parts.length > 1 ? 'complete-id-intersection' : 'single-query',
        ...(candidateQuery ? { requestedQuery, candidateLimit: input.candidateLimit, rejectedCandidateCount,
          candidateTotal: first.search.total, candidateIdsAvailable: first.search.result.length } : {}),
        ...(parts.length > 1 ? { requestedQuery, searchParts: parts.map(part => ({
          queryId: part.search.id, tradeUrl: tradeUrl(league, part.search.id, this.profile), searchAt: part.searchAt,
          totalMatches: part.search.total, query: part.query,
        })) } : {}),
        notes: [ 'Snapshot of the cheapest fetched search results; availability can change before purchase.',
          'Prices and currencies are copied from listing.price; never divide again by stackSize.',
          'Currencies are not converted or compared numerically with one another. Sample median is not a market valuation.',
          'tradeUrl is the upstream search page; listingId identifies an offer. No unverified per-item deep link is generated.',
          'Identical searches are cached for 20 seconds; use each listing fetchedAt to judge freshness.',
          ...(parts.length > 1 ? ['Offers satisfy every requested stat group: complete partial-search ID lists were intersected before selecting the cheapest fetched sample. tradeUrl opens only the first partial query; searchParts contains all verified partial URLs and their criteria. No full-query ID was fabricated.'] : []),
          ...(candidateQuery ? [`Every returned offer passed every original stat group against fetched mercenarySkills. tradeUrl opens a broader necessary candidate query; its other offers are not verified matches. Up to ${input.candidateLimit} candidates are inspected in GGG price order. totalMatches counts confirmed candidates only and is not the market total. An empty sample does not prove no matching offers exist.`] : []),
          ...(omitted ? ['Sold, malformed, wrong-league or unconfirmed instant offers were omitted; no speculative replacements were fetched.'] : []) ],
      };
    });
    const { observedIds, idsAvailable, ...visible } = result;
    const position = new Map(observedIds.map((id, i) => [id, i]));
    await this.observe({ v: 1, tool: 'poe_search_instant', loggedAt: new Date(this.now()).toISOString(), league: result.league,
      queryId: result.queryId, queryFingerprint: queryFingerprint(result.league, result.query), strategy: result.searchStrategy,
      fetchedAt: result.searchAt, total: result.totalMatches, totalIsApproximate: result.totalIsApproximate,
      ids: observedIds, idsAvailable, complete: true, query: result.query,
      listings: result.listings.map(l => ({ listingId: l.listingId, position: position.get(l.listingId)!, seller: l.seller, price: { amount: l.price.amount, currency: l.price.currency }, indexedAt: l.indexedAt })) });
    return { ...visible,
      listings: result.listings.map(({ goldFee, ...listing }) => includeGoldFee ? { ...listing, goldFee } : listing),
      ...(includeGoldFee ? { notes: [...result.notes, 'Gold fees are separate from the listed item price.'] } : {}),
    };
  }
  /**
   * One search: all returned IDs (up to 100, price order) plus the cheapest fetchCount offers.
   * Not cached, so every call is a fresh measurement. A failed fetch keeps the IDs and the offers
   * fetched so far (complete=false) instead of discarding the search that was already paid for.
   */
  /**
   * One request with a single retry after a transient upstream failure (HTTP 5xx or a network error/timeout):
   * GGG's trade servers fail single requests now and then (11 Dec 2026: nine snapshots in one hour, the same
   * search complete a minute later). The retry goes through the rate limiter like any request.
   */
  private async requestOnceMore(group: 'search' | 'fetch', path: string, body: unknown, signal?: AbortSignal) {
    try { return await this.http.request(group, path, body, signal); }
    catch (error) {
      const transient = error instanceof TradeError && (error.code === 'NETWORK_ERROR' || (error.code === 'UPSTREAM_HTTP_ERROR' && (error.status ?? 0) >= 500));
      if (!transient || signal?.aborted) throw error;
      await delay(this.retryDelayMs, undefined, { signal });
      return this.http.request(group, path, body, signal);
    }
  }
  async snapshot(raw: unknown, signal?: AbortSignal): Promise<SearchSnapshot> {
    // Snapshots feed the PoE 1 flip journal; their format has no other game.
    if (this.profile.game !== 'poe1') throw new TradeError('UNSUPPORTED', 'Snapshots exist for PoE 1 only.');
    const { fetchCount, includeGoldFee, includeItem, league: requestedLeague, ...criteria } = snapshotSchema.parse(raw);
    const leagues = await this.catalog('leagues', leaguesSchema, this.leaguesTtlMs, signal);
    const league = selectLeague(leagues.result, requestedLeague ?? this.defaultLeague, this.profile);
    const query = await this.validate(criteria, signal);
    const search = parse(searchResponseSchema, await this.requestOnceMore('search', `${this.profile.api}/search${this.profile.realmPath}/${encodeURIComponent(league)}`, query, signal));
    const fetchedAt = new Date(this.now()).toISOString();
    const ids = [...new Set(search.result)].slice(0, 100);
    const position = new Map(ids.map((id, i) => [id, i]));
    const wanted = ids.slice(0, fetchCount);
    const listings: SnapshotListing[] = [];
    let omittedCount = 0;
    let listingsFetchedAt: string | null = null;
    let fetchError: SearchSnapshot['fetchError'];
    for (let offset = 0; offset < wanted.length; offset += 10) {
      const batch = wanted.slice(offset, offset + 10);
      let response;
      try {
        response = parse(fetchResponseSchema, await this.requestOnceMore('fetch', `${this.profile.api}/fetch/${batch.map(encodeURIComponent).join(',')}?query=${encodeURIComponent(search.id)}`, undefined, signal));
      } catch (error) {
        if (!(error instanceof TradeError) || signal?.aborted) throw error;
        fetchError = { code: error.code, message: error.message, ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) };
        break;
      }
      listingsFetchedAt = new Date(this.now()).toISOString();
      const seen = new Set<string>();
      for (const rawListing of response.result) {
        const listing = normalizeListing(rawListing, league, new Set(batch));
        if (!listing || seen.has(listing.listingId)) continue;
        seen.add(listing.listingId);
        listings.push({ listingId: listing.listingId, position: position.get(listing.listingId)!, seller: listing.seller,
          price: { amount: listing.price.amount, currency: listing.price.currency }, indexedAt: listing.indexedAt,
          ...(includeGoldFee ? { goldFee: listing.goldFee } : {}), ...(includeItem ? { item: itemIdentity(listing.item) } : {}) });
      }
      omittedCount += batch.length - seen.size;
    }
    listings.sort((a, b) => a.position - b.position);
    const fingerprint = queryFingerprint(league, query);
    const result: SearchSnapshot = { game: 'poe1', realm: 'pc', league, status: 'securable', queryId: search.id, tradeUrl: tradeUrl(league, search.id, this.profile),
      queryFingerprint: fingerprint, fetchedAt, listingsFetchedAt, total: search.total, totalIsApproximate: search.inexact ?? false,
      ids, fetchCount, listings, omittedCount, complete: !fetchError, ...(fetchError ? { fetchError } : {}), query };
    await this.observe({ v: 1, tool: 'poe_search_snapshot', loggedAt: new Date(this.now()).toISOString(), league, queryId: search.id,
      queryFingerprint: fingerprint, strategy: 'single-query', fetchedAt, total: result.total, totalIsApproximate: result.totalIsApproximate,
      ids, idsAvailable: search.result.length, listings: listings.map(({ goldFee, item, ...l }) => l),
      complete: result.complete, ...(fetchError ? { fetchError } : {}), query });
    return result;
  }
  async status() { return { game: this.profile.game, realm: this.profile.realm, authentication: 'anonymous; no API key or session cookie', ...await this.http.status(),
    note: 'Chat connections share a process-safe request queue and quota state. Quotas are also shared with other apps on the same public IP. No guarantee against external traffic or changing upstream limits.' }; }
}
