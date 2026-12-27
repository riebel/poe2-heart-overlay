import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildPool, type PoolMod } from '../src/heart-pool.js';
import { PairTable } from '../src/heart-table.js';
import { TableRequests } from '../src/table-requests.js';
import { TableScout } from '../src/table-scout.js';
import { TableWork } from '../src/table-work.js';

const entries = JSON.parse(await readFile(new URL('../../app/data/desecrated-mods.json', import.meta.url), 'utf8')) as { id: string; text: string }[];
const { pool } = buildPool(entries), DIVINE = 25, HOUR = 3600000;
const by = (short: string) => pool.find(m => m.short === short)!, keyOf = (mods: PoolMod[]) => mods.map(m => m.key).sort().join('+');
const has = (mods: PoolMod[], ...shorts: string[]) => shorts.every(s => mods.includes(by(s)));

/** Every pair is cheap, only Extra Lightning is expensive: with Extra Chaos. */
function setup(random = () => 0.99) {
  const clock = { now: 1_000_000_000_000 }, table = new PairTable('', 'Season', pool, () => clock.now), pairs = (table as any).pairs as Map<string, any>;
  (table as any).save = async () => {};
  const set = (mods: PoolMod[], chaos: number | null, offers = 500) => { pairs.set(keyOf(mods), { at: clock.now, offers, chaos }); };
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (a.statId !== b.statId) set([a, b], 15);
  set([by('Extra Lightning'), by('Extra Chaos')], 8 * DIVINE);
  /** Looks up everything the table wants. */
  const settle = async () => { for (let mods = table.next(DIVINE); mods; mods = table.next(DIVINE)) set(mods, 15, 100); };
  return { clock, table, set, settle, scout: new TableScout(table, random) };
}

test('only unknown combinations with an expensive modifier, cheap pairs and enough offers are explored', async () => {
  const { table, set, scout, clock } = setup();
  const lightning = by('Extra Lightning'), known = [lightning, by('Skill Speed'), by('Crit Damage')], thin = [lightning, by('Thorns Crit')];
  set(thin, 15, 199); set(known, null, 5);
  const open = scout.open(DIVINE), names = new Set(open.map(keyOf));
  assert.ok(open.length > 100);
  assert.equal(names.size, open.length);
  for (const mods of open) {
    assert.ok(has(mods, 'Extra Lightning') || has(mods, 'Extra Chaos'));
    assert.ok(!has(mods, 'Extra Lightning', 'Extra Chaos') && !thin.every(m => mods.includes(m)), 'a dear pair is looked at anyway, a thin one has no market');
    assert.ok([1, 2].includes(mods.filter(m => m.side === 'prefix').length) && new Set(mods.map(m => m.statId)).size === 3);
  }
  // An answer without a price is an answer too, until it is forgotten. Somebody else's search is not repeated.
  assert.ok(!names.has(keyOf(known)));
  table.reserve(open[0]!, HOUR);
  assert.equal(scout.open(DIVINE).length, open.length - 1);
  clock.now += 8 * 24 * HOUR;
  assert.ok(scout.open(DIVINE).some(mods => keyOf(mods) === keyOf(known)));
});
test('it goes on where it found something dear and leaves what was cheap', async () => {
  const { table, set, settle, scout, clock } = setup(), dear = (mods: PoolMod[]) => has(mods, 'Extra Lightning', 'Skill Speed');
  await settle();
  const all = scout.open(DIVINE), hidden = all.filter(dear).length;
  set(all.find(dear)!, 4 * DIVINE);
  for (const mods of all.filter(mods => !dear(mods)).slice(0, 5)) set(mods, 15);
  let hits = 0;
  for (let n = 1; n < hidden; n++) { const mods = scout.next(DIVINE)!; if (dear(mods)) hits++; await table.store(mods, { at: clock.now, offers: 100, chaos: dear(mods) ? 4 * DIVINE : 15 }); }
  // One or two misses at the start: a single hit does not tell yet which of its modifiers it was. By chance it would be about one hit.
  assert.ok(hits >= hidden - 3, `${hits} of ${hidden - 1}`);
  assert.ok(all.length > 15 * hidden);
});
test('it leaves the searches to the table when many of its prices are due soon', async () => {
  const { table, settle, scout, clock } = setup();
  await settle();
  assert.ok(scout.next(DIVINE));
  // All of the same age, limit 24 hours for pairs from half a divine on.
  clock.now += 21 * HOUR;
  assert.equal(table.dueWithin(2 * HOUR, DIVINE), 1);
  await table.store([by('Extra Lightning'), by('Extra Chaos')], { at: clock.now, offers: 500, chaos: 8 * DIVINE });
  assert.deepEqual([table.next(DIVINE), table.dueWithin(2 * HOUR, DIVINE), !!scout.next(DIVINE)], [null, 0, true]);
  clock.now += 1.5 * HOUR;
  assert.ok(table.dueWithin(2 * HOUR, DIVINE) >= 100);
  assert.deepEqual([table.next(DIVINE), scout.next(DIVINE)], [null, null]);
});
test('pairs from half a divine on are looked up daily, cheaper ones every two days', async () => {
  const { table, set, settle, clock } = setup(), near = [by('Extra Fire'), by('Extra Cold')], cheap = [by('Extra Fire'), by('Armour')];
  await settle();
  clock.now += 23 * HOUR;
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.get(a, b)) set([a, b], 15);
  await settle();
  const due = (mods: PoolMod[], chaos: number, hours: number) => {
    clock.now -= hours * HOUR; set(mods, chaos); clock.now += hours * HOUR;
    const next = table.next(DIVINE), found = !!next && keyOf(next) === keyOf(mods);
    set(mods, 15);
    return found;
  };
  assert.deepEqual([due(near, 12.5, 23), due(near, 12.5, 25), due(cheap, 12, 25), due(cheap, 12, 47), due(cheap, 12, 49)], [false, true, false, false, true]);
});
test('a known pair that is no longer wanted is still looked up again', async () => {
  const { table, set, settle, clock } = setup();
  const left = pool.flatMap((a, i) => pool.slice(i + 1).map(b => [a, b])).find(([a, b]) => a!.statId !== b!.statId && (a!.side === 'prefix' || b!.side === 'prefix') && !table.isWanted(a!, b!))!;
  await settle();
  clock.now -= 60 * HOUR; set(left, 10); clock.now += 60 * HOUR;
  assert.equal(keyOf(table.next(DIVINE)!), keyOf(left));
  // One that was never looked up stays out: nobody asks for it.
  (table as any).pairs.delete(keyOf(left));
  assert.equal(table.next(DIVINE), null);
});
test('now and then it takes any combination, and it ends when all are known', async () => {
  const values = [0.1, 0.5], { table, settle, scout, clock } = setup(() => values.shift() ?? 0.99);
  await settle();
  const open = scout.open(DIVINE);
  assert.equal(keyOf(scout.next(DIVINE)!), keyOf(open[Math.floor(open.length / 2)]!));
  for (const mods of open) await table.store(mods, { at: clock.now, offers: 100, chaos: 15 });
  assert.equal(scout.next(DIVINE), null);
});
test('the server explores only while nothing is due and no player asks', async () => {
  const { table, clock, scout, set, settle } = setup(), requests = new TableRequests(table, () => clock.now), work = new TableWork(table, requests, scout);
  const step = async () => { const job = (await work.next(DIVINE))!; await work.done(job, { at: clock.now, offers: 100, chaos: 15 }); return keyOf(work.modsOf(job.keys)!); };
  const isOpen = () => new Set(scout.open(DIVINE).map(keyOf));
  await settle();
  assert.match(work.progress(DIVINE), / · to explore \d+$/);
  let open = isOpen();
  assert.ok(open.has(await step()));
  const wish = scout.open(DIVINE).at(-1)!;
  requests.add([wish.map(m => m.key)], DIVINE, 'player');
  assert.equal(await step(), keyOf(wish));
  // A price of the table is due: that one first.
  const old = [by('Extra Fire'), by('Extra Cold')];
  clock.now -= 60 * HOUR; set(old, 15); clock.now += 60 * HOUR;
  open = isOpen();
  assert.deepEqual([await step(), open.has(await step())], [keyOf(old), true]);
  // Everything known: what is closest to its age limit is looked up again, as before.
  for (const mods of scout.open(DIVINE)) set(mods, 15);
  clock.now += HOUR;
  const again = work.modsOf((await work.next(DIVINE))!.keys)!;
  assert.ok(table.get(again[0]!, again[1]!) || table.getTriple(again));
  assert.ok(!work.progress(DIVINE).includes('explore'));
});
