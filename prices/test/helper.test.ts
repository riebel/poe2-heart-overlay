import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TradeError } from '../src/errors.js';
import { loggedSets, refreshJobs, RemoteWork, shownOld, webPost } from '../src/helper-link.js';
import { buildPool } from '../src/heart-pool.js';
import { PairTable } from '../src/heart-table.js';
import { readSearches } from '../src/other-searches.js';
import { RateLimiter } from '../src/rate-limit.js';
import { StateStore } from '../src/state.js';
import { TableFiller } from '../src/table-filler.js';
import { HelperDesk, isHelper, MAX_HELPER_BYTES, MOST_AGE_MS, MOST_SETS } from '../src/table-helper.js';
import { TableRequests } from '../src/table-requests.js';
import { RESERVED_MS, TableWork, type Work } from '../src/table-work.js';

const entries = JSON.parse(await readFile(new URL('../../app/data/desecrated-mods.json', import.meta.url), 'utf8')) as { id: string; text: string }[];
const { pool } = buildPool(entries), MINUTE = 60000, DIVINE = 25;
const key = (short: string) => pool.find(m => m.short === short)!.key;
const rates = async () => ({ chaosPerDivine: DIVINE, chaosPer: { chaos: 1, divine: DIVINE } });

async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'helper-')), clock = { now: 1_000_000_000_000 }, now = () => clock.now;
  const table = new PairTable(join(directory, 'server.json'), 'Season', pool, now), requests = new TableRequests(table, now), work = new TableWork(table, requests);
  const desk = new HelperDesk(work, table, requests, 'Season', rates, now);
  let up = true;
  const remote = new RemoteWork(async body => { if (!up) throw new Error('offline'); const { status, body: answer } = await desk.answer(body); return { status, text: JSON.stringify(answer) }; }, 'Season', now);
  /** One seller each, all for the same price. */
  const trade = (searched: string[], fail?: () => Error | undefined) => ({ status: async () => ({ requestsLeft: { search: 20, fetch: 20 }, policies: {}, groups: {}, refused: false }),
    search: async (_: string, filters: { id: string; min?: number; max?: number }[]) => {
      const error = fail?.();
      if (error) throw error;
      searched.push(filters.map(f => JSON.stringify(f)).sort().join('+'));
      return { totalMatches: 100, listings: Array.from({ length: 10 }, (_, i) => ({ price: { amount: 10, currency: 'chaos' }, seller: `s${i}`, item: {} })) };
    } }) as any;
  return { clock, now, table, requests, work, desk, remote, trade, server: (is: boolean) => { up = is; }, done: () => rm(directory, { recursive: true }) };
}

test('server and helper never search the same, and all prices end up in the server\'s table', async () => {
  const { table, work, remote, trade, now, clock, desk, done } = await setup(), searched: string[] = [];
  const filler = (own: Work) => new TableFiller(trade(searched), rates, own, 'Season', now, () => 1000), server = filler(work), helper = filler(remote);
  for (let i = 0; i < 40; i++) { await Promise.all([server.step(), helper.step()]); clock.now += 1000; }
  assert.deepEqual([searched.length, new Set(searched).size, table.size, desk.taken, remote.handedIn], [80, 80, 80, 40, 40]);
  await done();
});

test('a combination is reserved while it is searched, and free again when the helper stops or vanishes', async () => {
  const { work, remote, clock, done } = await setup();
  const first = (await remote.next())!, second = (await work.next(DIVINE))!;
  assert.notDeepEqual(first.keys, second.keys);
  await remote.failed(first, true);
  assert.deepEqual((await work.next(DIVINE))!.keys, first.keys);
  // Nobody says anything about this one any more.
  clock.now += RESERVED_MS;
  assert.deepEqual((await work.next(DIVINE))!.keys, first.keys);
  await done();
});

test('a search that did not take place frees its combination, one that went wrong is not asked for again', async () => {
  const { requests, table, trade, now, work, done } = await setup(), quiet = console.error, stop = new AbortController(), told: boolean[] = [];
  console.error = () => {};
  const own: Work = { next: async () => ({ keys: [], filters: [] }), done: async () => {}, failed: async (_, again) => { told.push(again); } };
  const step = (error: Error, signal?: AbortSignal) => new TableFiller(trade([], () => error), rates, own, 'Season', now).step(signal);
  await step(new TradeError('RATE_LIMIT_WAIT', 'full', 60));
  await step(new TradeError('UPSTREAM_HTTP_ERROR', 'bad query', undefined, 400));
  stop.abort();
  await step(new Error('stopped'), stop.signal);
  assert.deepEqual(told, [true, false, true]);
  console.error = quiet;
  const keys = ['Extra Chaos', 'Extra Fire', 'Attack Speed'].map(key), mods = work.modsOf(keys)!;
  requests.add([keys], DIVINE);
  table.reserve(mods, RESERVED_MS);
  assert.deepEqual([requests.next(DIVINE), requests.size], [null, 1]);
  await work.failed({ keys }, true);
  assert.deepEqual([requests.next(DIVINE), requests.size], [mods, 1]);
  await work.failed({ keys }, false);
  assert.equal(requests.size, 0);
  await done();
});

test('without the server a price is kept and handed in later with its real age', async () => {
  const { remote, server, table, clock, done } = await setup(), quiet = console.error;
  console.error = () => {};
  const job = (await remote.next())!, at = clock.now;
  server(false);
  await remote.done(job, { at, offers: 50, chaos: 70 });
  await assert.rejects(remote.next(), (error: unknown) => error instanceof TradeError && error.code === 'NETWORK_ERROR');
  clock.now += 6 * MINUTE;
  server(true);
  await remote.next();
  assert.deepEqual([Object.values(table.since(0)), remote.handedIn], [[{ at, offers: 50, chaos: 70 }], 1]);
  // Too old: the overlays would miss it.
  const late = (await remote.next())!;
  server(false);
  await remote.done(late, { at: clock.now, offers: 50, chaos: 70 });
  clock.now += MOST_AGE_MS + 1;
  server(true);
  await remote.next();
  assert.deepEqual([table.size, remote.handedIn], [1, 1]);
  console.error = quiet;
  await done();
});

test('a newer price is not replaced by one handed in late, an unclear search changes nothing', async () => {
  const { remote, table, clock, work, done } = await setup(), job = (await remote.next())!, mods = work.modsOf(job.keys)!;
  await table.store(mods, { at: clock.now, offers: 90, chaos: 60 });
  await remote.done(job, { at: clock.now - MINUTE, offers: 50, chaos: 70 });
  await remote.done(job, { at: clock.now + 1, offers: 3000, chaos: undefined });
  assert.deepEqual([table.getTriple(mods)!.chaos, remote.handedIn], [60, 0]);
  await done();
});

test('many own Hearts are named one message at a time, and one that was refused is sent again', async () => {
  const sizes: number[] = [];
  let refuse = false;
  const remote = new RemoteWork(async body => { if (refuse) return { status: 429, text: '' }; const { length } = JSON.parse(body).sets; sizes.push(length); return { status: 200, text: JSON.stringify({ taken: length }) }; }, 'Season');
  const sets = Array.from({ length: 2 * MOST_SETS + 30 }, (_, i) => [`a${i}`, 'b', 'c']);
  assert.deepEqual([await remote.want(sets), sizes, sets.length, sets[0]![0]], [MOST_SETS, [MOST_SETS], MOST_SETS + 30, `a${MOST_SETS}`]);
  refuse = true;
  await assert.rejects(remote.want(sets));
  assert.equal(sets.length, MOST_SETS + 30);
  refuse = false;
  await remote.want(sets); await remote.want(sets);
  assert.deepEqual([sizes, sets], [[MOST_SETS, MOST_SETS, 30], []]);
});

test('the server takes nothing without the key, nothing unreadable and nothing for another league', async () => {
  assert.deepEqual([isHelper('Bearer secret', 'secret'), isHelper('Bearer other', 'secret'), isHelper(undefined, 'secret'), isHelper('Bearer ', ''), isHelper(undefined, '')], [true, false, false, false, false]);
  const { desk, table, done } = await setup(), pair = [key('Extra Chaos'), key('Extra Fire')], price = { do: 'done', league: 'Season', keys: pair, ageMs: 0, offers: 100, chaos: 5 };
  const status = async (message: unknown) => (await desk.answer(typeof message === 'string' ? message : JSON.stringify(message))).status;
  for (const wrong of ['{', {}, { ...price, chaos: -1 }, { ...price, chaos: 'x' }, { ...price, offers: 1.5 }, { ...price, ageMs: -1 }, { ...price, keys: ['a', 'b'] }, { ...price, keys: [pair[0], pair[0]] }, { ...price, keys: pair.slice(1) }]) assert.equal(await status(wrong), 400);
  assert.equal(await status({ ...price, league: 'Next' }), 409);
  assert.equal(table.size, 0);
  assert.deepEqual([await status(price), table.size], [200, 1]);
  await done();
});

test('the helper sends its key and notices a new league', async () => {
  const sent: { url: string; authorization: string }[] = [];
  const post = webPost('https://server/v1', 'secret', (async (url: string, { headers }: any) => { sent.push({ url, authorization: headers.Authorization }); return new Response('{"league":"Next"}', { status: 409 }); }) as any);
  const remote = new RemoteWork(post, 'Season');
  await assert.rejects(remote.next());
  assert.deepEqual([remote.over, sent], [true, [{ url: 'https://server/v1/helper', authorization: 'Bearer secret' }]]);
});

test('the own Hearts in the log become combinations of three, players go first', async () => {
  const line = (entry: object) => JSON.stringify({ at: 'x', entry }), text = (statId: string) => entries.find(e => e.id === statId)!.text.replace('#', '5');
  const prefixes = pool.filter(m => m.side === 'prefix'), suffixes = pool.filter(m => m.side === 'suffix' && prefixes.every(p => p.statId !== m.statId));
  const heart = [prefixes[0]!, suffixes[0]!, suffixes[1]!, prefixes[1]!], picks = (mods = heart) => mods.map((m, i) => line({ type: 'pick', slot: i + 1, row: 1, mod: text(m.statId) }));
  const end = line({ type: 'confirm', slot: 4 });
  const sets = loggedSets(['damaged', ...picks(), end, ...picks(), end, ...picks(heart.slice(0, 3)), end, picks()[0]!, end].join('\n'), entries);
  assert.equal(sets.length, 4);
  assert.deepEqual(new Set(sets.flat()), new Set(heart.map(m => m.key)));
  assert.deepEqual(loggedSets('', entries), []);

  const { remote, requests, table, work, clock, done } = await setup();
  assert.deepEqual([await remote.want([...sets]), requests.size], [4, 4]);
  await table.store(work.modsOf(sets[0]!)!, { at: clock.now - 3 * 24 * 60 * MINUTE, offers: 100, chaos: 5 });
  // Known already, although old: once is enough.
  requests.done(work.modsOf(sets[0]!)!);
  await remote.want([...sets]);
  assert.equal(requests.size, 3);
  requests.add([sets[3]!], DIVINE, 'player');
  assert.deepEqual(requests.next(DIVINE)!.map(m => m.key).sort(), sets[3]);
  await done();
});

test('old prices of three modifiers that the overlay had to show are looked up again, once for each time', async () => {
  const { remote, requests, table, trade, clock, now, done } = await setup(), HOUR = 60 * MINUTE, DAY = 24 * HOUR, start = clock.now;
  const line = (at: number, entry: object) => JSON.stringify({ at: new Date(at).toISOString().slice(0, -1) + 'Z', entry });
  // The Heart of 30 Dec 2026.
  const taken = ['16% increased Cooldown Recovery Rate', 'Recover 2% of maximum Life on Kill', '3% of Damage taken Recouped as Life'], shield = '52% increased Energy Shield from Equipped Body Armour';
  const heart = (at: number, ...tags: [string, string | null][]) => [...taken.map((mod, i) => line(at, { type: 'pick', slot: i + 1, row: 1, mod })),
    line(at, { type: 'read', options: ['Minions Revive 7% faster', shield, '20% increased Culling Strike Threshold'].map(Text => ({ Text, ok: true })) }),
    line(at, { type: 'prices', Header: 'Reveal 4/4', Tags: tags.map(([Detail, Source]) => ({ Title: '1 div', Detail, Source })) })].join('\n');
  const set = (...names: string[]) => names.map(key).sort(), three = set('Energy Shield', 'Cooldown (Prefix)', 'Life Recoup'), own = set('Cooldown (Prefix)', 'Life on Kill', 'Life Recoup');
  const shown = (...tags: [string, string | null][]) => shownOld(heart(start - HOUR, ...tags), entries, start).map(s => s.keys);
  assert.deepEqual(shown(['51 offers', 'with Cooldown'], ['price 91 h old', 'with Cooldown + Life Recoup'], ['nothing valuable', null]), [three]);
  // The price of the three taken stands beside every option.
  assert.deepEqual(shown(['price 70 h old, without this mod', 'even without this mod'], ['price 70 h old, without this mod', 'even without this mod']), [own]);
  // Not old enough, a pair, and an option that is not beside its price.
  assert.deepEqual(shown(['price 47 h old', 'with Cooldown + Life Recoup'], ['price 50 min old', 'with Cooldown + Life Recoup'], ['price 90 h old', 'with Cooldown']), []);
  assert.deepEqual(shownOld(heart(start - 8 * DAY, ['price 91 h old', 'with Cooldown + Life Recoup']), entries, start), []);
  assert.deepEqual(shownOld(['damaged', line(start, { type: 'prices', Tags: [{ Detail: 'price 91 h old', Source: 'with Cooldown + Life Recoup' }] }), line(start, { type: 'prices' })].join('\n'), entries, start), []);

  // Shown twice counts once, with the last time.
  const old = shownOld([heart(start - 2 * DAY, ['a', null], ['price 60 h old', 'with Cooldown + Life Recoup']), heart(start - HOUR, ['a', null], ['price 91 h old', 'with Cooldown + Life Recoup'])].join('\n'), entries, start);
  assert.deepEqual(old, [{ keys: three, at: start - HOUR }]);
  const jobs = refreshJobs(old, { [three.join('+')]: { at: start - 92 * HOUR } }, entries);
  assert.deepEqual(jobs, [{ keys: three, filters: three.map(k => pool.find(m => m.key === k)!.filter) }]);
  assert.deepEqual(refreshJobs(old, { [three.join('+')]: { at: start - HOUR / 2 } }, entries), []);

  // Before anything from the server. A search that did not take place is made up for, and the server's own queue is left alone.
  let fail: Error | undefined = new TradeError('RATE_LIMIT_WAIT', 'full', 60);
  const searched: string[] = [], quiet = console.error, helper = new TableFiller(trade(searched, () => fail), rates, remote, 'Season', now, () => 1000);
  console.error = () => {};
  remote.first.push(...jobs);
  await helper.step();
  assert.equal(remote.first.length, 1);
  fail = undefined;
  await helper.step();
  assert.deepEqual([remote.first.length, table.getTriple(pool.filter(m => three.includes(m.key)))?.chaos, remote.handedIn, requests.size], [0, 10, 1, 0]);
  await helper.step();
  assert.notEqual(searched[1], searched[0]);
  console.error = quiet;
  await done();
});

test('the longest message fits into what the server reads', () => {
  const longest = pool.map(m => m.key).sort((a, b) => b.length - a.length)[0]!;
  assert.ok(JSON.stringify({ do: 'wanted', league: 'x'.repeat(100), sets: Array(MOST_SETS).fill(Array(3).fill(longest)) }).length < MAX_HELPER_BYTES);
});

test('the helper reads when the overlay searched, a missing or damaged file means never', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'others-')), store = new StateStore(directory), path = join(directory, 'rate-state.json'), none = { searches: [], blockedUntil: 0 };
  assert.deepEqual(await readSearches(path), none);
  const limiter = new RateLimiter(await store.read(), state => store.save(state));
  await limiter.acquire('search');
  assert.deepEqual(await readSearches(path), { searches: limiter.state.searches, blockedUntil: 0 });
  await writeFile(path, '{');
  assert.deepEqual(await readSearches(path), none);
  await rm(directory, { recursive: true });
});
