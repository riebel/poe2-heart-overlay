import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TradeError } from '../src/errors.js';
import { marketPrice, toChaos } from '../src/heart.js';
import { TradeHttp } from '../src/http.js';
import { CLOUDFLARE, CLOUDFLARE_SERVER, RateLimiter } from '../src/rate-limit.js';
import { StateStore } from '../src/state.js';
import { CAREFUL_PACE_MS, PACE_MS } from '../src/table-filler.js';
import { heartQuery, selectLeague, TradeService, type SearchResult } from '../src/trade.js';

const HOUR = 3600000;
const clockAt = (now: number) => { const clock = { at: now, now: () => clock.at, sleep: async (ms: number) => { clock.at += ms; } }; return clock; };
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const code = (expected: string) => (error: unknown) => error instanceof TradeError && error.code === expected;

test('the current league is the softcore challenge league of PoE 2', () => {
  const leagues = [{ id: 'Standard', realm: 'poe2' }, { id: 'HC Season', realm: 'poe2' }, { id: 'Season', realm: 'poe2' }, { id: 'Other', realm: 'pc' }];
  assert.equal(selectLeague(leagues), 'Season');
  assert.equal(selectLeague(leagues, 'Standard'), 'Standard');
  assert.throws(() => selectLeague(leagues, 'Other'), code('LEAGUE_UNKNOWN'));
  assert.throws(() => selectLeague([...leagues, { id: 'Event' }]), code('LEAGUE_UNKNOWN'));
});

test('a search asks for instant buyout only and keeps only offers that prove it', async () => {
  const offer = (id: string, more: object = {}, listing: object = {}) => ({ id, listing: { fee: 1, price: { amount: 2, currency: 'divine' }, account: { name: `s-${id}` }, ...listing }, item: { id, league: 'Season', explicitMods: ['a', { description: 'b' }], ...more } });
  const calls: { url: string; body?: string }[] = [], clock = clockAt(1000 * HOUR);
  const fetcher = async (url: any, init: any) => {
    calls.push({ url, body: init.body });
    return url.includes('/search/') ? json({ id: 'Q', result: ['1', '2', '3', '4', '5'], total: 80 })
      : json({ result: [offer('2'), null, offer('1'), offer('3', { league: 'Standard' }), offer('4', {}, { fee: undefined }), offer('9')] });
  };
  const trade = new TradeService(new TradeHttp(new RateLimiter(undefined, undefined, 0, clock), 'test', fetcher as typeof fetch), undefined, clock.now);
  const [first, again] = await Promise.all([1, 2].map(() => trade.search('Season', [{ id: 'x', min: 3 }, { id: 'y' }])));
  assert.deepEqual([first!.totalMatches, first!.listings.map(l => l.seller), first!.listings[0]!.item.explicitMods], [80, ['s-1', 's-2'], ['a', 'b']]);
  assert.deepEqual([again, calls.length], [first, 2]);
  assert.equal(calls[0]!.body, JSON.stringify(heartQuery([{ id: 'x', min: 3 }, { id: 'y' }])));
  assert.match(calls[0]!.body!, /"status":\{"option":"securable"\}.*"filters":\[\{"id":"x","value":\{"min":3\}\},\{"id":"y"\}\]/);
  assert.equal(calls[1]!.url, 'https://www.pathofexile.com/api/trade2/fetch/1,2,3,4,5?query=Q&realm=poe2');
});

test('one seller with all of the cheapest offers: more are loaded until there is a price, at most fifty', async () => {
  const run = async (sellers: number, deep = true) => {
    const fetched: number[] = [], ids = Array.from({ length: 100 }, (_, i) => `o${i}`), price = (r: SearchResult) => marketPrice(r, { divine: 25 });
    const http = { request: async (group: string, path: string) => {
      if (group === 'search') return { id: 'q', result: ids, total: 3227 };
      const page = path.split('/fetch/')[1]!.split('?')[0]!.split(',');
      fetched.push(page.length);
      return { result: page.map(id => ({ id, listing: { fee: 1, price: { amount: 1 + Number(id.slice(1)), currency: 'divine' }, account: { name: Number(id.slice(1)) < 18 ? 'bulk' : `s${Number(id.slice(1)) % sellers}` } }, item: { league: 'Season' } })) };
    } };
    const result = await new TradeService(http as any).search('Season', [{ id: 'x' }], undefined, ...(deep ? [(r: SearchResult) => price(r) !== undefined] : []));
    return [fetched.length, price(result)];
  };
  // Bulk from 1, two others from 19 and 20 divine.
  assert.deepEqual(await run(30), [3, 20 * 25]);
  assert.deepEqual(await run(2), [5, undefined]);
  // A player's own search stays at one request.
  assert.deepEqual(await run(30, false), [1, undefined]);
});
test('the market price is the third-cheapest offer of different sellers', () => {
  const listings = ['a', 'a', 'b', null, 'c', 'd', 'e', 'f'].map((seller, i) => ({ seller, price: { amount: i + 1, currency: 'divine' }, item: {} }));
  assert.equal(marketPrice({ totalMatches: 50, listings }, { divine: 25 }), 125);
  assert.equal(marketPrice({ totalMatches: 19, listings }, { divine: 25 }), null);
  assert.equal(marketPrice({ totalMatches: 50, listings: listings.slice(0, 7) }, { divine: 25 }), null);
  // The site sorts by its own rates: here one divine costs less than its place in the list says, and seller a has a cheaper offer further down.
  const mixed = [[90, 'chaos', 'b'], [130, 'chaos', 'a'], [1, 'divine', 'c'], [100, 'chaos', 'd'], [110, 'chaos', 'e'], [120, 'chaos', 'f'], [95, 'chaos', 'a']].map(([amount, currency, seller]) => ({ seller, price: { amount, currency }, item: {} })) as any[];
  assert.equal(marketPrice({ totalMatches: 20, listings: mixed }, { divine: 130 }), 100);
  assert.equal(marketPrice({ totalMatches: 20, listings: mixed }, {}), undefined);
  // An offer in a currency nobody knows the rate of is left out instead of spoiling the price.
  const odd = [...listings, { seller: 'g', price: { amount: 9, currency: 'divine' }, item: {} }].map((l, i) => i === 4 ? { ...l, price: { amount: 1, currency: 'odd' } } : l);
  assert.equal(marketPrice({ totalMatches: 50, listings: odd }, { divine: 25 }), 150);
  assert.deepEqual([toChaos({ amount: 2, currency: 'divine' }, { divine: 25 }), toChaos({ amount: 2, currency: 'chaos' }, {}), toChaos({ amount: 2, currency: 'mirror' }, {})], [50, 2, null]);
});

test('searches rest before Cloudflare locks them, and go on when enough are free again', async () => {
  const clock = clockAt(1000 * HOUR), limiter = new RateLimiter(undefined, undefined, 0, clock);
  // Wide official limits, so that only the own break counts.
  Object.assign(limiter.state, { groups: { search: 'p' }, policies: { p: [{ limit: 1000, count: 0, periodMs: HOUR, resetAt: 0 }] } });
  for (let i = 0; i < CLOUDFLARE.most; i++) { await limiter.acquire('search'); clock.at += 40000; }
  await assert.rejects(limiter.acquire('search'), code('RATE_LIMIT_WAIT'));
  const { retryAfterSecondsByEndpoint: wait, blockedUntil } = limiter.status();
  assert.ok(wait.search! > 60 && wait.search! <= 600 && wait.fetch === 0 && blockedUntil === null);
  clock.at += wait.search! * 1000;
  for (let i = 0; i < CLOUDFLARE.free; i++) await limiter.acquire('search');
  await assert.rejects(limiter.acquire('search'), code('RATE_LIMIT_WAIT'));
});

test('the server keeps its pace without a break, after a refusal the careful one for good', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'state-')), store = new StateStore(directory), clock = clockAt(1000 * HOUR);
  const open = async () => new RateLimiter(await store.read(), state => store.save(state), 0, clock, CLOUDFLARE_SERVER);
  const run = async (limiter: RateLimiter, pace: number, searches: number) => {
    for (let i = 0; i < searches; i++) { const start = clock.at; await limiter.acquire('search'); assert.equal(clock.at, start); clock.at += pace; }
  };
  let limiter = await open();
  // Wide official limits, so that only the own break counts.
  Object.assign(limiter.state, { groups: { search: 'p' }, policies: { p: [{ limit: 1000, count: 0, periodMs: HOUR, resetAt: 0 }] } });
  await run(limiter, PACE_MS, 30);
  assert.equal(limiter.status().refused, false);
  await limiter.observe('search', new Headers({ 'retry-after': '600', server: 'cloudflare' }), 429);
  clock.at += 601000;
  limiter = await open();
  assert.equal(limiter.status().refused, true);
  await run(limiter, CAREFUL_PACE_MS, 30);
  await assert.rejects(run(limiter, 30000, 20), code('RATE_LIMIT_WAIT'));
  await rm(directory, { recursive: true });
});

test('a refusal stops all requests for as long as the trade site says', async () => {
  const clock = clockAt(1000 * HOUR), limiter = new RateLimiter(undefined, undefined, 0, clock);
  let calls = 0;
  const http = new TradeHttp(limiter, 'test', (async () => { calls++; return json({}, 429, { 'retry-after': '600' }); }) as typeof fetch);
  await assert.rejects(http.request('search', '/x', {}), code('UPSTREAM_RATE_LIMIT'));
  await assert.rejects(http.request('fetch', '/x'), (error: unknown) => code('RATE_LIMIT_WAIT')(error) && (error as TradeError).retryAfterSeconds! >= 600);
  assert.deepEqual([calls, (await http.status()).requestsLeft.search], [1, 0]);
});

test('the limits stated by the trade site replace the assumed ones, some room is left to the player', async () => {
  const clock = clockAt(1000 * HOUR), left = async (keepFree: number) => {
    const limiter = new RateLimiter(undefined, undefined, keepFree, clock);
    await limiter.observe('search', new Headers({ 'x-rate-limit-policy': 'p', 'x-rate-limit-rules': 'Ip', 'x-rate-limit-ip': '5:10:60,40:300:600', 'x-rate-limit-ip-state': '1:10:0,12:300:0' }), 200);
    return limiter.status().requestsLeft.search;
  };
  assert.deepEqual([await left(0), await left(10)], [25, 18]);
});

test('what was used up survives a restart, and an unreadable file means waiting', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'state-')), store = new StateStore(join(directory, 'data'));
  assert.equal(await store.read(), undefined);
  const limiter = new RateLimiter(await store.read(), state => store.save(state));
  await limiter.acquire('search');
  assert.deepEqual(await store.read(), JSON.parse(await readFile(join(directory, 'data', 'rate-state.json'), 'utf8')));
  assert.equal((await store.read())!.searches!.length, 1);
  await writeFile(join(directory, 'data', 'rate-state.json'), '{"version"');
  assert.ok(new RateLimiter(await store.read()).status().retryAfterSeconds > 500);
  await rm(directory, { recursive: true });
});

test('a list between two leagues is asked for again, a clear one is kept', async () => {
  const clock = clockAt(1e12), lists = [['Old', 'New'], ['New'], ['Never']];
  let calls = 0;
  const http = new TradeHttp(new RateLimiter(undefined, undefined, 0, clock), 'test', (async () => json({ result: lists[calls++]!.map(id => ({ id, realm: 'poe2' })) })) as typeof fetch);
  const trade = new TradeService(http, undefined, clock.now);
  await assert.rejects(trade.currentLeague(), code('LEAGUE_UNKNOWN'));
  assert.equal(await trade.currentLeague(), 'New');
  assert.equal(await trade.currentLeague(), 'New');
  assert.equal(calls, 2);
});
test('small searches cost no fetch in the overlay but still allow server sampling', async () => {
  const calls: string[] = [];
  const service = new TradeService({ request: async (group: string) => {
    calls.push(group);
    return group === 'search' ? { id: 'Q', total: 3, result: ['1','2','3'] } : { result: [] };
  } } as any);
  const sparse = await service.search('Season', [{ id: 'x' }], undefined, () => true, 20);
  assert.deepEqual([calls, sparse.totalMatches, marketPrice(sparse, {})], [['search'], 3, null]);
  await service.search('Season', [{ id: 'x' }]);
  assert.deepEqual(calls, ['search','search','fetch']);
});
