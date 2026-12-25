import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildPool } from '../src/heart-pool.js';
import { PairTable } from '../src/heart-table.js';
import { TableDownload, webCall, webTell } from '../src/table-sync.js';

const entries = JSON.parse(await readFile(new URL('../../app/data/desecrated-mods.json', import.meta.url), 'utf8')) as { id: string; text: string }[];
const { pool } = buildPool(entries);
const by = (short: string) => pool.find(m => m.short === short)!;
const entry = (at: number, chaos: number) => ({ at, offers: 100, chaos });

test('the overlay downloads the newer prices only and notices a missing server', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sync-')), clock = { now: 1_000_000_000 };
  const table = (name: string) => new PairTable(join(directory, name), 'Season', pool, () => clock.now);
  const pc = table('pc.json'), server = table('server.json'), asked: number[] = [];
  let league = 'Season', up = true;
  const download = new TableDownload(async since => {
    asked.push(since);
    if (!up) throw new Error('offline');
    return { text: JSON.stringify({ league, entries: server.since(since) }) };
  }, 'Season', pc, () => clock.now);
  const [chaos, rage, fire, cold] = ['Extra Chaos', 'Rage on Hit', 'Extra Fire', 'Extra Cold'].map(by) as any[];
  await pc.set(chaos, rage, entry(clock.now - 5000, 100)); await server.set(chaos, rage, entry(clock.now - 9000, 50));
  await server.set(fire, cold, entry(clock.now - 1000, 300)); await server.store([chaos, fire, rage], entry(clock.now - 1000, 900));
  assert.deepEqual([download.due, await download.load(), download.due], [true, 2, false]);
  assert.deepEqual([pc.get(chaos, rage)!.chaos, pc.get(fire, cold)!.chaos, pc.getTriple([chaos, fire, rage])!.chaos, server.get(chaos, rage)!.chaos], [100, 300, 900, 50]);
  // Prices of modifiers this version does not know are left out.
  assert.equal(await pc.merge({ 'prefix:unknown+prefix:other': entry(clock.now, 1) }), 0);
  const first = clock.now;
  clock.now += 3600000;
  assert.equal(download.due, true);
  await server.set(chaos, cold, entry(clock.now, 70));
  assert.deepEqual([await download.load(), await download.load(), asked], [1, 0, [0, first - 1000 - 1800000, clock.now - 1800000]]);
  up = false;
  await assert.rejects(download.load(), /offline/);
  // The last table stays, the next try waits its turn.
  assert.deepEqual([download.due, pc.get(chaos, cold)!.chaos], [false, 70]);
  up = true; league = 'Next';
  await assert.rejects(download.load(), /Next/);
  await rm(directory, { recursive: true });
});
test('a wrong clock on this computer does not cut it off from new prices', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sync-')), clock = { now: 1_000_000_000 }, [chaos, rage, fire] = ['Extra Chaos', 'Rage on Hit', 'Extra Fire'].map(by) as any[];
  for (const wrong of [2, -2]) {
    const server = new PairTable(join(directory, `server${wrong}`), 'Season', pool, () => clock.now), own = () => clock.now + wrong * 3600000, pc = new PairTable(join(directory, `pc${wrong}`), 'Season', pool, own);
    const download = new TableDownload(async since => ({ text: JSON.stringify({ league: 'Season', entries: server.since(since) }) }), 'Season', pc, own);
    await server.set(chaos, rage, entry(clock.now - 3 * 3600000, 100));
    await download.load();
    await server.set(chaos, fire, entry(clock.now, 200));
    // Behind: a price from the future waits until this clock has reached it, but is not lost.
    for (let i = 0; i < 5; i++) { clock.now += 1800000; await download.load(); }
    assert.equal(pc.get(chaos, fire)?.chaos, 200);
  }
  await rm(directory, { recursive: true });
});
test('with a wrong clock the server\'s clock counts, and a failed download is tried again soon', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sync-')), clock = { now: 1_000_000_000 }, [chaos, rage, fire] = ['Extra Chaos', 'Rage on Hit', 'Extra Fire'].map(by) as any[];
  for (const wrong of [6, -6]) {
    const server = new PairTable(join(directory, `server${wrong}`), 'Season', pool, () => clock.now), own = () => clock.now + wrong * 3600000, pc = new PairTable(join(directory, `pc${wrong}`), 'Season', pool, own);
    const download = new TableDownload(async since => ({ text: JSON.stringify({ league: 'Season', entries: server.since(since) }), now: clock.now }), 'Season', pc, own);
    await server.set(chaos, rage, entry(clock.now - 5000, 100)); await server.set(chaos, fire, entry(clock.now - 8 * 3600000, 200));
    assert.deepEqual([await download.load(), pc.get(chaos, rage)!.at - own(), await download.load()], [2, -5000, 0]);
  }
  let up = false;
  const pc = new PairTable(join(directory, 'retry'), 'Season', pool, () => clock.now), waits: number[] = [];
  const download = new TableDownload(async () => { if (!up) throw new Error('offline'); return { text: '{"league":"Season","entries":{}}' }; }, 'Season', pc, () => clock.now);
  for (const down of [true, true, true, true, true, true, false, true]) {
    up = !down;
    await download.load().catch(() => {});
    const from = clock.now;
    while (!download.due) clock.now += 5000;
    waits.push((clock.now - from) / 1000);
  }
  assert.deepEqual([waits, download.loaded], [[15, 30, 60, 120, 240, 300, 300, 15], true]);
  await rm(directory, { recursive: true });
});
test('the web API is asked for what is new, an error answer is no table', async () => {
  const asked: string[] = [];
  const web = (status: number) => webCall('https://example.test/v1/table', (async (url: string) => { asked.push(url); return new Response('{"league":"Season","entries":{}}', { status }); }) as any);
  assert.equal((await web(200)(42)).text, '{"league":"Season","entries":{}}');
  await assert.rejects(web(502)(0), /HTTP 502/);
  assert.deepEqual(asked, ['https://example.test/v1/table?since=42', 'https://example.test/v1/table?since=0']);
});
test('missed combinations go out once with the next download, only their keys, and never hold it up', async () => {
  let up = true;
  const directory = await mkdtemp(join(tmpdir(), 'sync-')), clock = { now: 1_000_000_000 }, pc = new PairTable(join(directory, 'pc.json'), 'Season', pool, () => clock.now), told: unknown[] = [];
  const download = new TableDownload(async () => ({ text: '{"league":"Season","entries":{}}' }), 'Season', pc, () => clock.now, async (league, sets) => { told.push({ league, sets }); if (!up) throw new Error('offline'); });
  const mods = pc.pool.slice(0, 3), keys = mods.map(m => m.key).sort();
  download.miss(mods); download.miss([...mods].reverse());
  await download.load();
  await download.load();
  assert.deepEqual(told, [{ league: 'Season', sets: [keys] }]);
  up = false; download.miss(mods);
  assert.equal(await download.load(), 0);
  assert.equal(download.loaded, true);
  // The price came with this very download: nothing is missing any more.
  const entries = { [keys.join('+')]: entry(clock.now, 40) }, fresh = new TableDownload(async () => ({ text: JSON.stringify({ league: 'Season', entries }) }), 'Season', pc, () => clock.now, async () => { told.push('late'); });
  fresh.miss(mods);
  await fresh.load();
  assert.equal(told.length, 2);
  // Switched off in between: nothing goes out.
  download.miss(mods); download.forget();
  await download.load();
  assert.equal(told.length, 2);
  const sent: [string, RequestInit][] = [], tell = webTell('https://example.test/v1/table', async (url: any, init: any) => { sent.push([url, init]); return new Response('{}', { status: 202 }); })!;
  await tell('Season', [keys]);
  assert.deepEqual([sent[0]![0], sent[0]![1].method, JSON.parse(sent[0]![1].body as string)], ['https://example.test/v1/wanted', 'POST', { league: 'Season', sets: [keys] }]);
  assert.equal(webTell('https://example.test/other'), undefined);
  await rm(directory, { recursive: true });
});
