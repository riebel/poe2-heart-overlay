import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TradeService } from '../src/trade.js';
import { Draws } from '../src/draws.js';
import { TradeError } from '../src/errors.js';
import { expectedBest, expectedValue, lastReveal, listingPrice, livePairs, omenValue, priceAmongEquals, priceForRolls, prospects, steps, thirdOmenValue, worthNow } from '../src/heart-advice.js';
import { choose, fit, namesInRules, parseMeta } from '../src/heart-fit.js';
import { buildPool, type PoolMod } from '../src/heart-pool.js';
import { PairTable } from '../src/heart-table.js';
import { money, OverlayService, shares, toTags, type Market, type OverlayMessage, type Tag } from '../src/overlay-service.js';
import { parseRates } from '../src/rates.js';
import { CAREFUL_PACE_MS, helperPace, PACE_MS, sellerSample, serverPace, TableFiller } from '../src/table-filler.js';
import { reportSchema, TableRequests } from '../src/table-requests.js';
import { TableWork } from '../src/table-work.js';
import { CLOUDFLARE, CLOUDFLARE_SERVER, RateLimiter } from '../src/rate-limit.js';

const entries = JSON.parse(await readFile(new URL('../../app/data/desecrated-mods.json', import.meta.url), 'utf8')) as { id: string; text: string }[];
const { pool, missing } = buildPool(entries);
const by = (short: string) => pool.find(m => m.short === short)!;
const rates = parseRates({ core: { primary: 'divine', rates: { exalted: 300, chaos: 25 } }, lines: [] });
const HOUR = 3600000;

async function setup(search: (shorts: string[], stats: any[]) => { total: number; divine: number; mods?: string[]; asks?: number[] } | TradeError, searchesLeft = 20, longCount = 0, market: Market = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'heart-'));
  const clock = { now: 1_000 * HOUR }, sent: OverlayMessage[] = [], searches: string[][] = [];
  const table = new PairTable(join(directory, 'prices.json'), 'Season', pool, () => clock.now);
  const trade = {
    status: async () => ({ requestsLeft: { search: searchesLeft, fetch: 40 }, groups: { search: 'p' }, policies: { p: [{ limit: 600, count: longCount, periodMs: 6 * HOUR, resetAt: clock.now + HOUR }] } }),
    search: async (_league: string, stats: any[], signal?: AbortSignal, _enough?: unknown, minToFetch = 1) => {
      signal?.throwIfAborted();
      // Options of reveal 4 are prefixes; for a shared stat the test never relies on the side.
      const shorts = stats.map((s: any) => pool.find(m => m.statId === s.id)!.short);
      searches.push(shorts);
      const found = search(shorts, stats);
      if (found instanceof TradeError) throw found;
      const asks = found.asks ?? Array.from({ length: 10 }, () => found.divine);
      return { totalMatches: found.total, listings: (found.total < minToFetch ? [] : asks).map((amount, i) => ({ price: { amount, currency: 'divine' }, seller: `s${i}`, indexedAt: null, item: { explicitMods: found.mods } })) };
    },
  };
  const service = new OverlayService(trade as any, async () => rates, table, 'Season', entries, message => sent.push(message), () => clock.now, market);
  const fill = async (a: string, b: string, divine: number | null, at = clock.now) => table.set(by(a), by(b), { at, offers: 100, chaos: divine === null ? null : divine * 25 });
  return { table, service, sent, searches, clock, fill, path: join(directory, 'prices.json'), done: () => rm(directory, { recursive: true }) };
}
const heart17 = [{ slot: 1, text: '25% increased Exposure Effect' }, { slot: 2, text: '6% increased Stun Threshold' }, { slot: 3, text: 'Gain 1 Rage on Melee Hit' }];
const fourth = ['Gain 12% of Damage as Extra Chaos Damage', '15% increased Mana Cost Efficiency', 'Minions Revive 10% faster'];
const last = (sent: OverlayMessage[]) => { const m = sent.at(-1)!; assert.equal(m.type, 'prices'); return m as Extract<OverlayMessage, { type: 'prices' }>; };

test('all 70 Heart modifiers exist in the trade catalog, shared stats differ by their roll', () => {
  assert.deepEqual(missing, []);
  assert.deepEqual([pool.filter(m => m.side === 'prefix').length, pool.filter(m => m.side === 'suffix').length, new Set(pool.map(m => m.key)).size], [34, 36, 70]);
  assert.equal(by('Attack Speed').statId, 'desecrated.stat_681332047');
  assert.equal(by('Cooldown (Prefix)').filter.min, 10);
  assert.equal(by('Cooldown (Suffix)').filter.max, 9);
  assert.deepEqual(by('Extra Fire').filter, { id: by('Extra Fire').statId });
});
test('expected best of three draws', () => {
  assert.equal(expectedBest([5, 1, 3]), 5);
  // Four values, three drawn: the largest is missing in one of four draws.
  assert.equal(expectedBest([0, 0, 0, 100]), 75);
  assert.equal(expectedBest([10, 10, 10, 10, 10]), 10);
});
test('the value before the last reveal counts what the taken modifiers can still become', async () => {
  const { table, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
  await fill('Extra Chaos', 'Rage on Hit', 10);
  const material = expectedValue(table, [by('Exposure'), by('Stun Threshold')], 4), rage = expectedValue(table, [by('Exposure'), by('Rage on Hit')], 4);
  assert.ok(Math.abs(material - 10) < 1e-6);
  // Exposure is taken: 33 prefixes left, so Chaos is among three with probability 3/33.
  assert.ok(Math.abs(rage - (10 + (250 - 10) * 3 / 33)) < 1e-6);
  await fill('Exposure', 'Extra Chaos', 1);
  assert.equal(expectedValue(table, [by('Exposure'), by('Extra Chaos')], 5), 25);
  await done();
});
test('the chances of a Heart are those of the options that are taken', async () => {
  const { table, fill, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 5 + (a.tier * 7 + b.tier * 11 + a.short.length * b.short.length) % 60 });
  await fill('Extra Chaos', 'Rage on Hit', 10); await fill('Rage on Hit', 'Extra Lightning', 12);
  // Two reveals to come, played many times by the same rule.
  const start = [by('Extra Chaos'), by('Max Cold Res')], goals = [30, 60, 250], worth = (mods: PoolMod[]) => expectedValue(table, mods, mods.length + 1);
  const exact = prospects(table, start, 3, [], 0, goals), reached = [0, 0, 0], games = 20000;
  let seed = 7, sum = 0;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647, values = new Map<string, number>();
  const value = (mods: PoolMod[]) => { const key = mods.map(m => m.key).join('|'); return values.get(key) ?? (values.set(key, worth(mods)), values.get(key)!); };
  for (let game = 0; game < games; game++) {
    let mods = start;
    for (const side of ['suffix', 'prefix']) {
      const from = pool.filter(m => m.side === side && mods.every(o => o.statId !== m.statId)), offered = new Set<PoolMod>();
      while (offered.size < 3) offered.add(from[Math.floor(random() * from.length)]!);
      mods = [...mods, [...offered].reduce((a, b) => value([...mods, b]) > value([...mods, a]) ? b : a)];
    }
    sum += value(mods);
    for (const [i, goal] of goals.entries()) if (value(mods) >= goal) reached[i]!++;
  }
  assert.ok(Math.abs(sum / games / exact.chaos - 1) < 0.03, `${sum / games} ${exact.chaos}`);
  for (const [i, chance] of exact.chances.entries()) assert.ok(Math.abs(reached[i]! / games - chance) < 0.015, `${goals[i]}: ${reached[i]! / games} ${chance}`);
  assert.equal(exact.chaos, expectedValue(table, start, 3));
  await done();
});
/** A tag as the player reads it: "10c → 6 div | Ø 21c | 63% 35% 2% | 1 div A/B · 6–25 div C + D …". */
const read = (t: Tag) => [`${t.title}${t.most ? ` → ${t.most.text}` : ''}`, t.chip, t.bar?.map(b => `${'bsg'[b.zone]}${b.text}`).join(' '),
  t.needs?.map(n => `${'bsg'[n.zone]} ${n.amount} ${n.mods.join(n.all ? ' + ' : '/')}${n.more ? ' …' : ''}`).join(' · ') || t.detail].join(' | ');
test('all three bars are divided at the same amounts, high enough to tell good options apart', async () => {
  const bar = async (own: number, best: number) => {
    const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: own * 25 });
    await fill('Rage on Hit', 'Extra Lightning', best);
    await service.handle({ type: 'options', id: 1, slot: 2, taken: heart17.slice(0, 1), options: ['Minions have 3% to all Elemental Resistances', 'Gain 1 Rage on Melee Hit', '10% reduced Slowing Potency of Debuffs on You'] });
    await done();
    const { tags } = last(sent);
    assert.equal(tags[1]!.best, true);
    return tags.slice(0, 2).map(read);
  };
  const [low, rage] = await bar(0.4, 3);
  assert.equal(low, '10c → 3 div | Ø 11c | b99% s<1% | s 3 div Extra Lightning + Rage on Hit');
  assert.match(rage!, /^10c → 3 div \| Ø \d+c \| b91% s9% \| s 3 div Extra Lightning$/);
  assert.match((await bar(0.4, 40))[1]!, /^10c → 40 div \| Ø 4 div \| b91% g9% \| g 40 div Extra Lightning$/);
  // Everything is worth more than 5 div anyway: the bar would be all gold.
  assert.match((await bar(6, 40))[1]!, /^6 div → 40 div \| Ø [\d.]+ div \| b91% g9% \| g 40 div Extra Lightning$/);
  // Dearer than every fixed limit: still only what brings more is gold.
  assert.match((await bar(60, 90))[1]!, /^60 div → 90 div \| Ø [\d.]+ div \| b91% g9% \| g 90 div Extra Lightning$/);
});
test('every colour of a bar says what is missing for it, unless the Heart is there already', async () => {
  // Heart of 25 Dec 2026: no single modifier lifted Charm Effect to a divine, but pairs did in 21 % of all cases.
  const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Extra Fire', 'Life on Kill', 1.6); await fill('Extra Cold', 'Life on Kill', 1.2); await fill('Extra Chaos', 'Rage on Hit', 6); await fill('Thorns Crit', 'Extra Fire', 1.2); await fill('Thorns Crit', 'Extra Cold', 1.2);
  await service.handle({ type: 'options', id: 1, slot: 1, taken: [], options: ['+2.55% to Thorns Critical Hit Chance', 'Charms applied to you have 24% increased Effect', '7% increased Attack Speed while a Rare or Unique Enemy is in your Presence'] });
  const { tags } = last(sent);
  await done();
  assert.deepEqual(tags.map(t => t.needs!.map(n => `${n.zone} ${n.amount} ${[...n.mods].sort().join(n.all ? ' + ' : '/')}${n.more ? ' …' : ''}`)), [
    ['1 1.2–1.6 div Extra Cold/Extra Fire', '2 6 div Extra Chaos + Rage on Hit'], ...Array(2).fill(['1 1.2–1.6 div Extra Fire + Life on Kill …', '2 6 div Extra Chaos + Rage on Hit'])]);
  for (const { bar, needs, most } of tags) { assert.deepEqual(bar!.map(b => b.zone).filter(z => z > 0), needs!.map(n => n.zone)); assert.deepEqual(most, { text: '6 div', zone: 2 }); }
});
test('what stays at the present value is no good outcome, and one limit holds for all three options', async () => {
  // Heart of 26 Dec 2026: "1 div, 82% good, 2.1–3.1 div" read as if two divines were certain. Half of these Hearts stay at 1 div, and so did this one.
  const { service, table, fill, sent, clock, done } = await setup(() => ({ total: 100, divine: 1 }), 0);
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Extra Chaos', 'Damage from Mana', 0.98); await fill('Extra Chaos', 'Extra Lightning', 10);
  for (const prefix of ['Extra Fire', 'Evasion', 'Skill Speed']) await fill('Extra Chaos', prefix, 2.1);
  // Reads as 1 div like the present value, so it is no gain.
  await fill('Extra Chaos', 'Armour', 1.03);
  const chaos = { slot: 1, text: 'Gain 7% of Damage as Extra Chaos Damage' }, mana = '3% of Damage is taken from Mana before Life';
  await service.handle({ type: 'options', id: 1, slot: 3, taken: [chaos, { slot: 2, text: mana }], options: third21 });
  // 33 prefixes are left: 29 of them bring nothing (29·28·27 of 33·32·31), 1 brings ten divines (3 of 33).
  for (const tag of last(sent).tags) assert.match(read(tag), /^1 div → 10 div \| Ø .* \| b67% s24% g9% \| s 2.1 div [^|]* · g 10 div Extra Lightning$/);
  // Only the first option is worth a divine already. The others are measured by the same limit, or they would look better.
  await service.handle({ type: 'options', id: 2, slot: 2, taken: [chaos], options: [mana, 'Minions have 7% additional Physical Damage Reduction', '+1% to Maximum Cold Resistance'] });
  const { tags } = last(sent), below = tags.map(t => t.bar![0]!);
  assert.deepEqual(tags.map(t => t.title), ['1 div', '10c', '10c']);
  assert.ok(below.every(b => b.zone === 0 && Math.abs(b.share - below[0]!.share) < 0.02), JSON.stringify(below));
  // One option at six divines: for the others only more than that counts, and their bars say so.
  await fill('Extra Chaos', 'Damage from Mana', 6);
  await service.handle({ type: 'options', id: 3, slot: 3, taken: [chaos, { slot: 2, text: third21[0]! }], options: [mana, 'Minions have 7% additional Physical Damage Reduction', '+1% to Maximum Cold Resistance'] });
  assert.deepEqual(last(sent).tags.map(t => `${t.title} ${t.bar!.map(b => `${'bsg'[b.zone]}${b.text}`).join(' ')}`), ['6 div b91% s9%', '10c b91% s9%', '10c b91% s9%']);
  await done();
});
test('white starts above the limit for reforging, whatever the user chose', async () => {
  // Heart of 27 Dec 2026: "31% white, 1–4.9 div", but nearly all of that was exactly 1 divine, which ends up as Reforge.
  const bar = async (reforgeUpTo: number | undefined) => {
    const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0, 0, { reforgeUpTo: () => reforgeUpTo });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
    for (const [prefix, divine] of [['Evasion', 0.6], ['Skill Speed', 1], ['Extra Fire', 3], ['Extra Lightning', 10]] as const) await fill('Rage on Hit', prefix, divine);
    await service.handle({ type: 'options', id: 1, slot: 3, taken: heart17.slice(0, 2), options: ['Minions have 3% to all Elemental Resistances', 'Gain 1 Rage on Melee Hit', '10% reduced Slowing Potency of Debuffs on You'] });
    await done();
    return read(last(sent).tags[1]!).split(' | ').slice(2).join(' | ');
  };
  const standard = 'b82% s9% g9% | s 3 div Extra Fire · g 10 div Extra Lightning';
  assert.equal(await bar(undefined), standard);
  assert.equal(await bar(1), standard);
  // In chaos below one divine.
  assert.equal(await bar(0.7), 'b74% s17% g9% | s 1–3 div Extra Fire/Skill Speed · g 10 div Extra Lightning');
  assert.equal(await bar(0.5), 'b67% s24% g9% | s 15c–3 div Extra Fire/Skill Speed/Evasion · g 10 div Extra Lightning');
  assert.equal(await bar(3), 'b91% g9% | g 10 div Extra Lightning');
  // Above the usual second limit the next one takes its place: ten divines are no longer gold.
  assert.equal(await bar(6), 'b91% s9% | s 10 div Extra Lightning');
  assert.match(await bar(200), /^b100% \| b 15c–10 div /);
  // No Heart is below this limit. The bar would have no brown at all, so one divine divides it.
  assert.equal(await bar(0), 'b74% s17% g9% | s 1–3 div Extra Fire/Skill Speed · g 10 div Extra Lightning');
});
test('the same average: the option with the higher chance gets the frame', async () => {
  // Heart of 25 Dec 2026: Thorns Crit got above the limit for reforging more often, and Attack Speed got the frame for its demand.
  const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  for (const prefix of ['Extra Fire', 'Extra Cold', 'Extra Chaos', 'Skill Speed']) await fill('Thorns Crit', prefix, 1.08);
  for (const prefix of ['Extra Fire', 'Extra Cold']) await fill('Attack Speed (Rare)', prefix, 1.67);
  await service.handle({ type: 'options', id: 1, slot: 1, taken: [], options: ['+2.55% to Thorns Critical Hit Chance', 'Charms applied to you have 24% increased Effect', '7% increased Attack Speed while a Rare or Unique Enemy is in your Presence'] });
  await done();
  const { tags } = last(sent);
  assert.equal(tags[0]!.chip, `${tags[2]!.chip} · best chance`);
  assert.deepEqual(tags.map(t => t.best), [true, false, false]);
});
test('Hearts that end up as Reforge count as material in the average', async () => {
  // Heart of 27 Dec 2026: Flask Charges got the frame with 2 to 1.9 divines, only because the table knew more prices of 0.7 to 1 divine for it. Above the limit both could become the same.
  const ask = async (reforgeUpTo?: number) => {
    const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0, 0, { reforgeUpTo: () => reforgeUpTo });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
    for (const suffix of ['Mana to Life Cost', 'Flask Charges']) await fill(suffix, 'Extra Chaos', 7);
    for (const prefix of ['Extra Fire', 'Extra Lightning', 'Extra Cold', 'Skill Speed']) await fill('Flask Charges', prefix, 1);
    await service.handle({ type: 'options', id: 1, slot: 2, taken: [{ slot: 1, text: '58% increased Energy Shield from Equipped Body Armour' }],
      options: ['12% increased Life Regeneration rate', '3% of Skill Mana Costs Converted to Life Costs', '5% increased Flask Charges gained'] });
    await done();
    return last(sent).tags.map(t => t.chip!.split(' · ')[0]);
  };
  const chaos = (chip: string) => parseFloat(chip.slice(2)) * (chip.endsWith('div') ? 25 : 1);
  const [none, mana, flask] = await ask();
  assert.equal(mana, flask);
  assert.ok(chaos(mana!) > chaos(none!), `${mana} over ${none}`);
  // With a lower limit the same Hearts are sold, and count with their price.
  const [, low, sold] = await ask(0.5);
  assert.equal(low, mana);
  assert.ok(chaos(sold!) > chaos(low!), `${sold} over ${low}`);
});
test('without an exchange rate the omen still counts every price', async () => {
  const { table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0);
  const service = new OverlayService({ status: async () => ({ requestsLeft: { search: 0, fetch: 0 }, policies: {} }) } as any, async () => null, table, 'Season', entries, message => sent.push(message), () => clock.now, { omen: async () => 1 });
  await fill('Extra Chaos', 'Rage on Hit', 40);
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  await done();
  assert.match(last(sent).tags[0]!.detail, /^adds about [1-9]\d*c, costs \?$/);
});
test('a price without the option says so, also beside the offers with equal rolls', () => {
  const value = (mod: string, detail: string) => ({ mod: by(mod), chaos: 325, detail, reliable: true });
  const tags = (advice?: { note: string; rivals: string }) => toTags([value('Extra Chaos', '297 offers without this mod'), value('Extra Fire', '40 offers')], 25, { index: 0, reason: 'fit' }, [], advice).map(t => t.detail);
  assert.deepEqual(tags(), ['297 offers without this mod', '40 offers']);
  // One line has no room for all of it.
  assert.deepEqual(tags({ note: 'List for 13 div', rivals: '10 equal from 13 div' }), ['without this mod', '40 offers']);
});
test('with nothing but Reforge ahead the dearest Heart still gets the frame', async () => {
  const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0);
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Exposure', 'Life Regen', 1);
  // Rage on Hit is wanted more, but such a Heart is worth 10 chaos.
  await service.handle({ type: 'options', id: 1, slot: 3, taken: heart17.slice(0, 2), options: ['Gain 1 Rage on Melee Hit', '12% increased Life Regeneration rate', '5% increased Flask Charges gained'] });
  await done();
  assert.deepEqual(last(sent).tags.map(t => [t.title, t.chip, t.best]), [['10c', 'Ø 10c', false], ['1 div', 'Ø 10c · close call', true], ['10c', 'Ø 10c', false]]);
});
test('the omen gains nothing from Hearts that end up as Reforge, and a sure Reforge loses against any chance', async () => {
  const taken = [by('Exposure'), by('Stun Threshold'), by('Rage on Hit')], limit = 1.049 * 25;
  const { service, table, sent, fill, clock, done } = await setup(() => ({ total: 100, divine: 1 }), 20, 0, { omen: async () => 1 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  for (const prefix of ['Extra Fire', 'Extra Cold', 'Culling', 'Minion Revive', 'Mana Cost']) await fill(prefix, 'Rage on Hit', 1);
  const gain = (reforge: number) => { const { plain, withOmen } = omenValue(table, taken, 25, 0, reforge); return withOmen - plain; };
  assert.equal(gain(limit), 0);
  assert.ok(gain(0) > 1);
  // The live price of a taken modifier within the limit is no floor either, one above it is.
  assert.deepEqual([omenValue(table, taken, 25, 25, limit).plain, omenValue(table, taken, 25, 50, limit).plain].map(Math.round), [10, 50]);
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  assert.equal(last(sent).tags[0]!.best, false);
  // Used all the same: three options at 1 divine are reforged, one in many tries brings 3 divines. The average is below 1 divine, but nothing is lost.
  await fill('Extra Chaos', 'Rage on Hit', 3);
  await service.handle({ type: 'omen', id: 2, taken: heart17 });
  await service.handle({ type: 'options', id: 3, slot: 4, taken: heart17, options: ['Minions Revive 10% faster', '12% increased Mana Cost Efficiency', '20% increased Culling Strike Threshold'], reroll: true });
  assert.deepEqual([last(sent).header, last(sent).reroll], ['Final price 1 div · reroll now', true]);
  await done();
});
test('reveals 1 to 3: average, now, chance and best case do not contradict each other', async () => {
  const names = ['Extra Fire', 'Extra Cold', 'Extra Lightning'];
  const ask = async (own: number, pairs: [string, string, number][], floor = own) => {
    const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0);
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: floor });
    await fill('Exposure', 'Stun Threshold', own / 25);
    for (const [a, b, divine] of pairs) await fill(a, b, divine);
    await service.handle({ type: 'options', id: 1, slot: 3, taken: heart17.slice(0, 2), options: ['Minions have 3% to all Elemental Resistances', 'Gain 1 Rage on Melee Hit', '10% reduced Slowing Potency of Debuffs on You'] });
    await done();
    return last(sent).tags;
  };
  assert.deepEqual((await ask(32, [])).map(t => read(t).replace(/ · .*? \|/, ' |')), Array(3).fill('1.3 div | Ø 1.3 div | b100% | nothing better known'));
  // 4.8 divines are not five.
  assert.deepEqual((await ask(40, [['Exposure', 'Extra Fire', 4.8]])).map(t => read(t).replace(/ · .*? \|/, ' |')), Array(3).fill('1.6 div → 4.8 div | Ø 1.9 div | b91% s9% | s 4.8 div Extra Fire'));
  // Three modifiers do the same: all are named.
  const three = await ask(10, names.map(n => ['Exposure', n, 2] as [string, string, number]));
  assert.match(read(three[0]!), /^10c → 2 div \| .* \| b7\d% s2\d% \| s 2 div Extra (Fire|Cold|Lightning)\/Extra (Fire|Cold|Lightning)\/Extra (Fire|Cold|Lightning)$/);
  // No Heart is worth less than material.
  assert.deepEqual((await ask(0, [['Exposure', 'Extra Fire', 0.2]], 1)).map(t => [t.title, t.detail]), Array(3).fill(['10c', 'nothing better known']));
});
test('reveal 3: a good live price does not hide what the last reveal can still bring', async () => {
  const { service, fill, sent, done } = await setup(() => ({ total: 60, divine: 6 }));
  await fill('Extra Chaos', 'Rage on Hit', 4); await fill('Extra Chaos', 'Extra Lightning', 20);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: rich4.slice(0, 2), options: third21 });
  for (const tag of last(sent).tags) assert.match(read(tag), /^6 div → 20 div \| Ø .* \| b91% g9% \| g 20 div Extra Lightning$/);
  await done();
});
test('reveal 4: when the Heart itself turns out cheaper, the option that leads then is searched as well', async () => {
  const live: Record<string, number> = { 'Extra Fire+Extra Chaos': 20, 'Extra Cold+Extra Chaos': 18, 'Extra Lightning+Extra Chaos': 16, 'Extra Fire+Crit Damage': 12, 'Extra Cold+Crit Damage': 14, 'Extra Chaos+Crit Damage': 15 };
  const { service, table, fill, sent, searches, clock, done } = await setup((shorts, stats) => stats.length > 2 ? { total: 3, divine: 0 } : { total: 100, divine: (live[shorts.join('+')] ?? live[[...shorts].reverse().join('+')] ?? 10) / 25 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  for (const [a, b, chaos] of [['Extra Chaos', 'Crit Damage', 45], ['Extra Fire', 'Extra Chaos', 80], ['Extra Cold', 'Extra Chaos', 75], ['Extra Lightning', 'Extra Chaos', 70], ['Extra Fire', 'Crit Damage', 50], ['Extra Cold', 'Crit Damage', 40]] as const) await fill(a, b, chaos / 25);
  await service.handle({ type: 'options', id: 1, slot: 4, taken: [{ slot: 1, text: 'Gain 7% of Damage as Extra Chaos Damage' }, { slot: 2, text: '10% increased Critical Damage Bonus' }, { slot: 3, text: '6% increased Stun Threshold' }],
    options: ['Fire', 'Cold', 'Lightning'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.ok(searches.some(s => s.length === 2 && s.includes('Extra Cold') && s.includes('Crit Damage')), JSON.stringify(searches));
  const framed = last(sent).tags.find(t => t.best)!;
  assert.deepEqual([framed.title, framed.note], ['20c', 'Reforge']);
  await done();
});
test('reveal 4: a table price in front that was never searched is one to list for as well', async () => {
  const run = async (taken: string[], pairs: [string, string, number, number][], triple: number | null) => {
    const live = new Map(pairs.map(([a, b, , now]) => [[a, b].sort().join('+'), now]));
    const all = await setup((shorts, stats) => stats.length > 2 ? shorts.some(s => /Extra (Fire|Cold|Lightning)/.test(s)) || triple === null ? { total: 3, divine: 0 } : { total: 100, divine: triple / 25 } : { total: 100, divine: (live.get([...shorts].sort().join('+')) ?? 10) / 25 });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (all.table as any).pairs.set([a.key, b.key].sort().join('+'), { at: all.clock.now, offers: 100, chaos: 10 });
    for (const [a, b, table] of pairs) await all.fill(a, b, table / 25);
    await all.service.handle({ type: 'options', id: 1, slot: 4, taken: taken.map((text, i) => ({ slot: i + 1, text })), options: ['Fire', 'Cold', 'Lightning'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
    await all.done();
    const framed = last(all.sent).tags.find(t => t.best)!;
    return [framed.title, framed.note!.split(' ·')[0], all.searches.length <= 8];
  };
  const taken = ['Gain 7% of Damage as Extra Chaos Damage', '10% increased Critical Damage Bonus', '6% increased Stun Threshold'];
  // More than one optimistic table price after another: the searches found nothing above the limit.
  assert.deepEqual(await run(taken, [['Extra Fire', 'Extra Chaos', 80, 20], ['Extra Cold', 'Extra Chaos', 75, 18], ['Extra Lightning', 'Extra Chaos', 70, 16], ['Extra Fire', 'Crit Damage', 60, 15], ['Extra Cold', 'Crit Damage', 50, 12]], null), ['20c', 'Reforge', true]);
  // The Heart seemed to be worth more than any option makes it, but is not.
  assert.deepEqual(await run(taken, [['Extra Chaos', 'Crit Damage', 500, 25], ['Extra Fire', 'Extra Chaos', 200, 50], ['Extra Cold', 'Extra Chaos', 150, 40], ['Extra Lightning', 'Extra Chaos', 100, 30]], 25), ['2 div', 'List for 2 div', true]);
});
test('reveals 1 to 3 answer from the table without a single search', async () => {
  const { service, table, sent, searches, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: a.short === 'Rage on Hit' || b.short === 'Rage on Hit' ? 45 : 20 });
  await service.handle({ type: 'options', id: 7, slot: 3, taken: heart17.slice(0, 2), options: ['Minions have 3% to all Elemental Resistances', 'Gain 1 Rage on Melee Hit', '10% reduced Slowing Potency of Debuffs on You'] });
  const answer = last(sent);
  assert.deepEqual([answer.id, answer.final, answer.header, searches.length], [7, true, 'Reveal 3/4', 0]);
  assert.deepEqual(answer.tags.map(t => t.best), [false, true, false]);
  assert.deepEqual(answer.tags.map(read), ['20c | Ø 10c | b100% | nothing better known', '1.8 div | Ø 1.8 div | b100% | nothing better known', '20c | Ø 10c | b100% | nothing better known']);
  await done();
});
test('without the price table there is neither a guess nor a search, and the answer follows once it is there', async () => {
  let missing: string | null = 'loading the price table';
  const { service, sent, searches, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 30, 0, { tableMissing: () => missing });
  const options = ['9% increased Mana Cost Efficiency', '11% increased Skill Effect Duration', '25% increased Exposure Effect'];
  await service.handle({ type: 'options', id: 1, slot: 1, taken: [], options });
  assert.deepEqual([last(sent).final, last(sent).tags.map(t => `${t.title} ${t.detail} ${t.best}`), searches.length], [false, Array(3).fill('– loading the price table false'), 0]);
  missing = 'price table unreachable';
  await service.tableChanged();
  assert.equal(last(sent).tags[0]!.detail, missing);
  await fill('Extra Fire', 'Exposure', 2);
  missing = null;
  await service.tableChanged();
  assert.deepEqual([last(sent).id, last(sent).final, last(sent).tags[2]!.best], [1, true, true]);
  // Answered or closed: nothing appears again.
  const before = sent.length;
  await service.tableChanged();
  missing = 'loading the price table';
  await service.handle({ type: 'options', id: 2, slot: 1, taken: [], options });
  await service.handle({ type: 'done' });
  missing = null;
  await service.tableChanged();
  assert.equal(sent.length, before + 1);
  // The omen waits as well.
  missing = 'loading the price table';
  await service.handle({ type: 'omen', id: 3, taken: heart17 });
  assert.deepEqual([last(sent).omen, last(sent).tags[0]!.detail], [true, missing]);
  await done();
});
test('an incomplete table gives minimum prices and only a tendency', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 7);
  await fill('Extra Fire', 'Exposure', 2);
  await service.handle({ type: 'options', id: 1, slot: 1, taken: [], options: ['9% increased Mana Cost Efficiency', '11% increased Skill Effect Duration', '25% increased Exposure Effect'] });
  const { header, tags } = last(sent);
  assert.equal(header, 'Reveal 1/4');
  assert.ok(tags.every(t => /^Ø .*\+/.test(t.chip!) && t.title.startsWith('10c')));
  assert.deepEqual(tags.map(t => t.best), [false, false, true]);
  // The first two can still bring the pair itself.
  assert.match(tags[2]!.chip!, / · likely best$/);
  assert.deepEqual(tags.map(t => t.needs!.map(n => `${n.amount} ${[...n.mods].sort().join(' + ')}`)), [[], [], ['2 div Extra Fire']]);
  await done();
});
test('reveal 4 of Heart 17: live search finds Rage + Extra Chaos within five searches', async () => {
  const { service, sent, searches, done } = await setup((shorts, stats) => {
    if (stats.length === 3) return { total: 0, divine: 0 };
    return { total: 467, divine: shorts.includes('Rage on Hit') && shorts.includes('Extra Chaos') ? 10 : 1 };
  });
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: fourth });
  const { header, tags, final } = last(sent);
  assert.ok(searches.length <= 5);
  assert.deepEqual([header, final], ['Reveal 4/4 · final price 10 div', true]);
  assert.deepEqual(tags[0], { title: '10 div', detail: '467 offers', best: true, warn: false, source: 'with Rage on Hit', note: 'List for 10 div' });
  // Mana Cost was never priced: only a tendency, no claim that all were compared. Minion Revive fits none of the three, that needs no search.
  assert.deepEqual(tags.slice(1).map(t => `${t.title} ${t.detail}`), ['10c+ not checked yet', '10c nothing valuable']);
  await done();
});
test('reveal 4 with a known table: one search per clear favourite, then both others with it', async () => {
  const { service, fill, sent, searches, done } = await setup((_, stats) => stats.length === 3 ? { total: 40, divine: 18 } : { total: 467, divine: 10 });
  for (const own of ['Exposure', 'Stun Threshold', 'Rage on Hit']) for (const option of ['Extra Chaos', 'Mana Cost', 'Minion Revive']) await fill(option, own, option === 'Extra Chaos' && own === 'Rage on Hit' ? 9 : 1);
  await service.handle({ type: 'options', id: 3, slot: 4, taken: heart17, options: fourth });
  const { header, tags } = last(sent);
  assert.equal(searches.length, 3);
  assert.equal(header, 'Reveal 4/4 · final price 18 div');
  assert.deepEqual(tags.map(t => t.best), [true, false, false]);
  assert.match(`${tags[0]!.source} · ${tags[0]!.detail}`, /^with Rage on Hit \+ (Exposure|Stun Threshold) · 40 offers$/);
  assert.equal(tags[1]!.detail, 'price 1 min old');
  await done();
});
test('three modifiers together are checked even after three pairs (Heart 18)', async () => {
  const { service, fill, sent, searches, done } = await setup((_, stats) => stats.length === 3 ? { total: 39, divine: 1 } : { total: 500, divine: 0.6 });
  await fill('Lucky Lightning', 'Energy Shield', 0.6);
  await service.handle({ type: 'options', id: 3, slot: 4,
    taken: [{ slot: 1, text: '52% increased Energy Shield from Equipped Body Armour' }, { slot: 2, text: '9% increased Critical Damage Bonus' }, { slot: 3, text: '3% increased Cooldown Recovery Rate' }],
    options: ['12% increased speed of Recoup Effects', '20% increased Culling Strike Threshold', '15% chance for Lightning Damage with Hits to be Lucky'] });
  const { header, tags } = last(sent);
  assert.deepEqual(searches.map(s => s.length), [2, 2, 2, 3]);
  assert.equal(header, 'Reveal 4/4 · final price 1 div');
  assert.ok(tags[2]!.best);
  await done();
});
test('the price to ask: undercut rolls that are as good, keep the value for better ones', () => {
  const own = [10, 1, 10], offer = (div: number, ...rolls: number[]) => ({ chaos: div * 23.57, rolls });
  const ask = (div: number, ...offers: ReturnType<typeof offer>[]) => { const l = listingPrice(div * 23.57, 23.57, own, offers); return l.reforge ? 'reforge' : `${l.amount} ${l.currency} ${l.rivals}`; };
  // Heart 19, 24 Dec 2026: four offers at 8 divine with rolls at least as good.
  assert.equal(ask(8, offer(8, 10, 1, 11), offer(8, 12, 2, 10), offer(8, 12, 1, 12), offer(8, 10, 1, 12), offer(9, 12, 1, 12)), '7 div 4');
  assert.equal(ask(8, offer(8, 9, 1, 15), offer(9, 12, 1, 12)), '8 div 0');
  assert.deepEqual([18, 10, 6].map(d => ask(d, offer(d, 10, 1, 10))), ['16 div 1', '9 div 1', '5 div 1']);
  assert.deepEqual([5, 3, 1.4].map(d => ask(d, offer(d, 10, 1, 10))), ['105 c 1', '65 c 1', '30 c 1']);
  assert.deepEqual([3, 1.5, 0.8].map(d => ask(d)), ['3 div 0', '35 c 0', 'reforge']);
  // A discounted price alone cannot make an item material.
  assert.deepEqual([ask(1), ask(1.04), ask(1.2), ask(1.13, offer(1.13, 10, 1, 10))], ['reforge', 'reforge', '30 c 0', '26 c 1']);
  assert.deepEqual(listingPrice(28, 24.7, [5], [{ chaos: 28, rolls: [5] }]), { reforge: false, amount: 28, currency: 'c', rivals: 1, from: 28, next: 0 });
  // Better rolls than all cheaper offers: the next one as good, whatever the order of the offers.
  const next = (...offers: ReturnType<typeof offer>[]) => { const l = listingPrice(5 * 23.57, 23.57, own, offers); return l.reforge ? null : [l.amount, Math.round(l.next / 23.57)]; };
  assert.deepEqual([next(offer(5, 9, 1, 15), offer(17, 10, 1, 10), offer(14, 12, 1, 12)), next(offer(5, 9, 1, 15)), next(offer(4, 10, 1, 10), offer(14, 12, 1, 12))], [[5, 14], [5, 0], [105, 0]]);
  // Rounding up must not lead past it: 5.6 divine with an equal one for 5.8 is not listed for 6.
  assert.deepEqual([ask(5.6), ask(5.6, offer(5.8, 10, 1, 10)), ask(5.6, offer(6, 10, 1, 10))], ['6 div 0', '5 div 0', '6 div 0']);
  // Below 5 divine it is a step in chaos, not a whole divine less.
  assert.deepEqual([ask(2.98), ask(2.98, offer(2.99, 10, 1, 10))], ['3 div 0', '70 c 0']);
});
test('rolls that beat every cheaper offer count in the price, or the answer names the next one as good', async () => {
  // The Heart of 26 Dec 2026 with 59, 13 and 1: three for 5 divine are a little worse, the first as good costs 14.
  const offers = [[5, 54, 13], [5, 54, 14], [5, 56, 12], [6, 54, 11], [10, 53, 14], [13, 54, 15], [14, 60, 15], [17, 59, 13]] as const;
  const run = async (shown: readonly (readonly [number, number, number])[]) => {
    const { service, fill, sent, done } = await setup(() => ({ total: 40, divine: 5 }));
    await fill('Extra Lightning', 'Extra Chaos', 18);
    (service as any).service.search = async () => ({ totalMatches: 40, listings: shown.map(([amount, shield, lightning], i) => ({ price: { amount, currency: 'divine' }, seller: `s${i}`,
      item: { explicitMods: [`${shield}% increased [EnergyShield|Energy Shield] from Equipped Body Armour`, `Gain ${lightning}% of Damage as Extra [Lightning] Damage`, 'Recover 1% of maximum Mana on Kill', '5% increased Flask Charges gained'] } })) });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['59% increased Energy Shield from Equipped Body Armour', 'Recover 1% of maximum Mana on Kill', '5% increased Flask Charges gained'].map((text, i) => ({ slot: i + 1, text })),
      options: ['6% chance for Trigger skills to refund half of Energy Spent', 'Gain 13% of Damage as Extra Lightning Damage', 'Minions Revive 5% faster'] });
    const tag = last(sent).tags.find(t => t.best)!;
    await done();
    return [tag.title, tag.detail, tag.rivals, tag.note];
  };
  // Two sellers ask about the same for rolls as good: that is the price. One alone may be dreaming, he is only named.
  assert.deepEqual(await run(offers), ['14 div', '40 offers', '1 equal from 14 div', 'List for 14 div · quick 13 div']);
  assert.deepEqual(await run(offers.slice(0, 7)), ['5 div', '40 offers', 'equal from 14 div', 'List for 5 div']);
  assert.deepEqual(await run(offers.slice(0, 6)), ['5 div', '40 offers · best rolls', undefined, 'List for 5 div']);
});
test('an expensive Heart whose price comes from lower rolls is searched once more with its own', async () => {
  // Heart of 30 Dec 2026: listed for 12 divines, but all of those had lower rolls. With rolls like these they started at 19.
  type Ask = readonly [divine: number, cold: number, lightning: number, speed: number];
  const low: Ask[] = Array.from({ length: 10 }, () => [12, 11, 13, 2]), high: Ask[] = [[19, 12, 14, 2], [25, 13, 15, 2], [40, 12, 14, 2]];
  const run = async ({ lower = low, equal = high, total = 366, left = 20, rolls = [12, 2, 14], twice = false }: { lower?: Ask[]; equal?: Ask[]; total?: number; left?: number; rolls?: number[]; twice?: boolean } = {}) => {
    const { service, fill, sent, done } = await setup(() => { throw Error('unreachable'); }, left);
    await fill('Extra Cold', 'Extra Lightning', 10);
    const [cold, speed, lightning] = rolls, exact: any[][] = [], own = new Map([['Extra Cold', cold], ['Movement Speed', speed], ['Extra Lightning', lightning]].map(([short, roll]) => [by(short as string).statId, roll]));
    let searches = 0;
    (service as any).service.search = async (_: string, stats: any[]) => {
      searches++;
      const asked = stats.every(s => own.has(s.id) && s.min === own.get(s.id));
      if (asked) exact.push(stats);
      const offers = asked ? equal : lower;
      return { totalMatches: asked ? equal.length : total, listings: offers.map(([amount, c, l, m], i) => ({ price: { amount, currency: 'divine' }, seller: `${asked ? 'e' : 's'}${i}`,
        item: { explicitMods: [`Gain ${c}% of Damage as Extra [Cold] Damage`, `Gain ${l}% of Damage as Extra [Lightning] Damage`, `${m}% increased Movement Speed`] } })) };
    };
    const ask = () => service.handle({ type: 'options', id: 1, slot: 4, taken: [`Gain ${cold}% of Damage as Extra Cold Damage`, '+1% to Maximum Lightning Resistance', `${speed}% increased Movement Speed`].map((text, i) => ({ slot: i + 1, text })),
      options: ['6% chance for Trigger skills to refund half of Energy Spent', `Gain ${lightning}% of Damage as Extra Lightning Damage`, 'Minions Revive 5% faster'] });
    await ask();
    const first = searches;
    if (twice) await ask();
    await done();
    const tag = last(sent).tags.find(t => t.best)!;
    return { shown: [tag.title, tag.detail, tag.rivals, tag.note], exact: exact.length, again: searches - first };
  };
  const found = ['19 div', '3 offers · your rolls', '1 equal from 19 div', 'List for 19 div · quick 17 div'];
  assert.deepEqual(await run(), { shown: found, exact: 1, again: 0 });
  // The same options read again keep the price and cost nothing.
  assert.deepEqual(await run({ twice: true }), { shown: found, exact: 1, again: 0 });
  // Two who do not agree set no price, but the next one is named. Nobody at all: these really are the best rolls.
  assert.deepEqual((await run({ equal: [high[0]!, high[2]!] })).shown, ['12 div', '366 offers', 'equal from 19 div', 'List for 12 div']);
  assert.deepEqual((await run({ equal: [] })).shown, ['12 div', '366 offers · best rolls', undefined, 'List for 12 div']);
  // No search where it can bring nothing: such rolls among the cheapest, every offer loaded, the lowest rolls, a cheap Heart. None either when too few are left.
  assert.equal((await run({ lower: low.map(([d]) => [d, 12, 14, 2] as const) })).exact, 0);
  assert.equal((await run({ lower: [...low, ...low], total: 20 })).exact, 0);
  assert.equal((await run({ rolls: [9, 1, 9], lower: low.map(([d]) => [d, 9, 9, 1] as const) })).exact, 0);
  assert.equal((await run({ lower: low.map(([, ...r]) => [3, ...r] as const) })).exact, 0);
  assert.equal((await run({ left: 5 })).exact, 0);
});
test('2 of 1 to 2 is asked for as it is, not as half of it', async () => {
  // Heart of 30 Dec 2026: 3 divines by offers with 1% Mana on Kill, 6 with 2%, and from 10 on with Extra Fire 15 as well.
  const run = async ({ known = 319, kill = 2, divine = [3, 6, 10], left = 20, many = 100 }: { known?: number; kill?: number; divine?: number[]; left?: number; many?: number } = {}) => {
    const { service, table, fill, clock, sent, done } = await setup(() => { throw Error('unreachable'); }, left), three = ['Extra Fire', 'Max Fire Res', 'Mana on Kill'].map(by), asked: (number | undefined)[][] = [];
    await fill('Extra Fire', 'Mana on Kill', 1); await fill('Extra Fire', 'Max Fire Res', 1);
    await table.store(three, { at: clock.now, offers: known, chaos: 60 });
    (service as any).service.search = async (_: string, stats: any[]) => {
      const min = (m: typeof three[number]) => stats.find(s => s.id === m.statId)?.min;
      if (stats.length !== 3 || !three.every(m => stats.some(s => s.id === m.statId))) return { totalMatches: 0, listings: [] };
      const fire = min(three[0]!)!, mana = min(three[2]!)!; asked.push([fire, mana]);
      const [low, high, best] = divine as [number, number, number], exact = fire === 15 && mana === 2, amount = exact ? best : mana === 2 ? high : low;
      return { totalMatches: exact ? 26 : mana === 2 ? many : 172, listings: Array.from({ length: 10 }, (_, i) => ({ price: { amount, currency: 'divine' }, seller: `${fire}-${mana}-${i}`,
        item: { explicitMods: [`Gain ${exact ? 15 : 13}% of Damage as Extra [Fire] Damage`, '+1% to Maximum [Fire] [Resistance]', `Recover ${mana === 2 ? 2 : 1}% of maximum Mana on Kill`] } })) };
    };
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['Gain 15% of Damage as Extra Fire Damage', '+1% to Maximum Fire Resistance', `Recover ${kill}% of maximum Mana on Kill`].map((text, i) => ({ slot: i + 1, text })),
      options: ['6% chance for Trigger skills to refund half of Energy Spent', '15% increased Mana Cost Efficiency', 'Minions Revive 10% faster'] });
    await done();
    return { price: last(sent).tags.find(t => t.best)?.title, asked };
  };
  // The first search asks for the 2 at once, which costs nothing more. From 5 divines on the exact rolls follow.
  assert.deepEqual(await run(), { price: '10 div', asked: [[13, 2], [15, 2]] });
  assert.deepEqual(await run({ divine: [2, 4, 4] }), { price: '4 div', asked: [[13, 2]] });
  // Few offers in the table: first as wide as before, and then once with the own rolls, for a cheaper Heart as well.
  assert.deepEqual(await run({ known: 60, divine: [2, 4, 4] }), { price: '4 div', asked: [[13, 1], [15, 2]] });
  assert.deepEqual(await run({ known: 60, divine: [2, 4, 4], left: 5 }), { price: '2 div', asked: [[13, 1]] });
  // The lower roll is no reason for either.
  assert.deepEqual(await run({ kill: 1, divine: [3, 6, 10] }), { price: '3 div', asked: [[13, 0]] });
});
test('a search for the own rolls sets the price with three sellers, but not far above the market', () => {
  const offers = (...asks: number[]) => asks.map((chaos, i) => ({ chaos, rolls: [10], seller: `s${i}` })), price = (...asks: number[]) => priceAmongEquals(100, offers(...asks), false);
  assert.deepEqual([price(), price(150), price(150, 200), price(150, 180), price(150, 200, 300), price(300, 200, 150)], [100, 100, 100, 150, 150, 150]);
  // Never below the market, and more than three times as much stays a wish.
  assert.deepEqual([price(80, 90, 95), price(301, 400, 600)], [100, 100]);
  // One seller with three Hearts is one opinion.
  assert.equal(priceAmongEquals(100, offers(150, 200, 300).map(o => ({ ...o, seller: 'one' })), false), 100);
});
test('the price for good rolls needs two sellers who agree, not far above the market', () => {
  const offer = (chaos: number, roll: number, seller = `s${chaos}`) => ({ chaos, rolls: [roll], seller });
  const price = (...offers: ReturnType<typeof offer>[]) => priceForRolls(100, [10], offers);
  assert.equal(price(offer(100, 9), offer(250, 12), offer(200, 10)), 200);
  // Further apart than a quarter, the same seller twice, more than three times the market, or cheaper than it.
  assert.deepEqual([price(offer(200, 10), offer(251, 10)), price(offer(200, 10, 'a'), offer(210, 10, 'a')), price(offer(310, 10), offer(320, 10)), price(offer(90, 10), offer(95, 10))], [100, 100, 100, 100]);
  // An offer without a seller's name neither counts nor hides the next one.
  assert.equal(priceForRolls(100, [10], [offer(200, 10), { chaos: 205, rolls: [10] }, offer(210, 10)]), 200);
  // Lower is better for a reduced effect; a roll that could not be read is not as good.
  assert.equal(priceForRolls(100, [-8], [offer(200, -8), offer(210, -10), offer(120, -7)]), 200);
  assert.equal(priceForRolls(100, [10], [{ chaos: 200, rolls: [null], seller: 'a' }, offer(210, 10)]), 100);
});
test('the server prices Mana on Kill on top of cheap pairs with an expensive modifier, and those prices count in the averages', async () => {
  const { table, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (a.statId !== b.statId) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 500, chaos: 15 });
  assert.equal(table.next(25), null);
  // Extra Lightning is expensive with Extra Chaos. That pair asks for every third one as usual.
  await fill('Extra Lightning', 'Extra Chaos', 8);
  (table as any).pairs.set([by('Extra Lightning').key, by('Thorns Crit').key].sort().join('+'), { at: clock.now, offers: 150, chaos: 15 });
  const asked = new Set<string>();
  for (let mods = table.next(25); mods; mods = table.next(25)) { asked.add(mods.map(m => m.short).sort().join(' + ')); await table.store(mods, { at: clock.now, offers: 100, chaos: mods.includes(by('Energy Shield')) && mods.includes(by('Extra Lightning')) && mods.includes(by('Mana on Kill')) ? 100 : 15 }); }
  assert.ok(asked.has('Energy Shield + Extra Lightning + Mana on Kill'));
  // Nothing expensive in it, or too few offers.
  assert.ok(!asked.has('Energy Shield + Life Recoup + Mana on Kill') && !asked.has('Extra Lightning + Mana on Kill + Thorns Crit'));
  const triples = table.settledTriples(25), found = triples.find(t => t.chaos === 100)!;
  assert.deepEqual(found.mods.map(m => m.short).sort(), ['Energy Shield', 'Extra Lightning', 'Mana on Kill']);
  assert.ok(expectedValue(table, [by('Energy Shield'), by('Mana on Kill')], 3, triples) > expectedValue(table, [by('Energy Shield'), by('Mana on Kill')], 3));
  assert.equal(new Set(triples.map(t => t.mods.map(m => m.key).sort().join())).size, triples.length);
  // Forgotten after a week: no price any more, but the server looks it up again.
  clock.now += 8 * 24 * HOUR;
  assert.ok(!table.settledTriples(25).some(t => t.chaos === 100) && (table as any).valuableTriples(25).some((mods: PoolMod[]) => mods.includes(by('Energy Shield'))));
  clock.now -= 8 * 24 * HOUR;
  // A price that belongs to a valuable pair still waits until all of its third modifiers are known.
  (table as any).pairs.delete([by('Extra Lightning'), by('Extra Chaos'), by('Stun Buildup')].map(m => m.key).sort().join('+'));
  assert.ok(!table.settledTriples(25).some(t => t.mods.includes(by('Extra Lightning')) && t.mods.includes(by('Extra Chaos')) && t.mods.includes(by('Life Regen'))));
  await done();
});
test('three taken modifiers: too few offers leave the search for two, a high price reaches the server', async () => {
  const run = async (sellers: number, left: number, forTwo = 300) => {
    const missed: string[][] = [];
    const { service, table, sent, searches, clock, fill, done } = await setup(shorts => shorts.length === 3 ? { total: sellers, divine: 3 } : { total: forTwo, divine: 1.8 }, left, 0, { missed: mods => missed.push(mods.map(m => m.short).sort()) });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (a.statId !== b.statId) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 500, chaos: 12 });
    // Two of the taken ones are expensive, none of the options.
    await fill('Extra Fire', 'Extra Cold', 9); await fill('Rage on Hit', 'Extra Cold', 9);
    const trade = (service as any).service, status = trade.status;
    trade.status = async () => ({ ...await status(), searchesToBreak: left - searches.length });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['Gain 12% of Damage as Extra Fire Damage', 'Gain 1 Rage on Melee Hit', '2% of Damage taken Recouped as Life'].map((text, i) => ({ slot: i + 1, text })), options: junk });
    await done();
    return { sizes: searches.map(s => s.length), header: last(sent).header, missed };
  };
  const thin = await run(8, 5);
  assert.deepEqual([thin.sizes, thin.header], [[3, 2], 'Reveal 4/4 · final price 1.8 div']);
  // Nobody sells the two either: that was the look, a second pair would lead into the break.
  assert.deepEqual((await run(8, 5, 6)).sizes, [3, 2]);
  const dear = await run(60, 5);
  assert.deepEqual([dear.header, dear.missed], ['Reveal 4/4 · final price 3 div', [['Extra Fire', 'Life Recoup', 'Rage on Hit']]]);
});
test('the limit for reforging is the one the user chose', async () => {
  const ask = (value: number, limit: number, divine = 100) => { const l = listingPrice(value, divine, [], [], limit); return l.reforge ? 'reforge' : `${l.amount} ${l.currency}`; };
  // In divines, so it moves with the rate: 26 Dec 2026, 1 div was 25.7c, above the 25c of that time, and got "List for 1 div".
  assert.deepEqual([ask(25.7, 1, 25.7), ask(26.9, 1, 25.7), ask(28, 1, 25.7), ask(100, 1), ask(110, 1), ask(25.7, 0.8, 25.7), ask(20.5, 0.8, 25.7)], ['reforge', 'reforge', '30 c', 'reforge', '110 c', '1 div', 'reforge']);
  assert.deepEqual([ask(10, 0), ask(20, 0.1), ask(40, 0.4), ask(45, 0.4), ask(300, 3), ask(300, 2.9)], ['10 c', '20 c', 'reforge', '45 c', 'reforge', '3 div']);
  let limit: number | undefined;
  const { service, sent, done } = await setup(() => ({ total: 84, divine: 8, mods: ['Gain 12% of Damage as Extra [Cold] Damage', '11% increased [Cooldown] Recovery Rate', 'Gain 1 [Rage] on [Melee] Hit'] }), 20, 0, { reforgeUpTo: () => limit });
  const note = async (id: number) => { await service.handle({ type: 'options', id, slot: 4, taken: heart17, options: fourth }); return last(sent).tags.find(t => t.best)?.note ?? ''; };
  assert.match(await note(1), /^List for \d+ div$/);
  // Up to the limit, not only well below it.
  limit = 8;
  assert.match(await note(2), /^Reforge/);
  limit = 12;
  assert.match(await note(3), /^Reforge/);
  await done();
});
test('Heart 19, fourth reveal: shows the value and what to ask', async () => {
  const { service, fill, sent, done } = await setup((_, stats) => ({ total: 84, divine: stats.length === 3 ? 8 : 5, mods: ['Gain 12% of Damage as Extra [Cold] Damage', '11% increased [Cooldown] Recovery Rate', 'Gain 1 [Rage] on [Melee] Hit'] }));
  await fill('Extra Cold', 'Cooldown (Prefix)', 5);
  await service.handle({ type: 'options', id: 3, slot: 4, taken: [{ slot: 1, text: '10% increased Cooldown Recovery Rate' }, { slot: 2, text: 'Gain 1 Rage on Melee Hit' }, { slot: 3, text: 'Gain 1 Rage when Hit by an Enemy' }],
    options: ['42% Surpassing chance to Pierce a target', 'Gain 10% of Damage as Extra Cold Damage', 'Recover 2% of maximum Life on Killing a Poisoned Enemy'] });
  const { header, tags } = last(sent);
  assert.equal(header, 'Reveal 4/4 · final price 8 div');
  assert.deepEqual([tags[1]!.title, tags[1]!.detail, tags[1]!.rivals, tags[1]!.note, tags[1]!.best], ['8 div', '84 offers', '10 equal from 8 div', 'List for 8 div · quick 7 div', true]);
  await done();
});
const heart21 = [{ slot: 1, text: 'Gain 9% of Damage as Extra Chaos Damage' }, { slot: 2, text: 'Gain 1 Rage on Melee Hit' }, { slot: 3, text: 'Recover 1% of maximum Life on Kill' }];
const third21 = ['Recover 1% of maximum Life on Kill', '7% increased Stun Buildup', '2% increased Cast Speed'], junk = ['13% increased speed of Recoup Effects', '16% increased Culling Strike Threshold', 'Minions Revive 5% faster'];
const market21 = (shorts: string[]) => shorts.some(s => /Stun Buildup|Cast Speed|Recoup|Culling|Revive/.test(s)) ? { total: 8, divine: 14 } : { total: 47, divine: shorts.length === 3 ? 13 : 9 };
test('Heart 21: reveal 3 checks three modifiers together, reveal 4 keeps their value', async () => {
  const { service, fill, sent, searches, done } = await setup(market21);
  await fill('Extra Chaos', 'Rage on Hit', 9);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: heart21.slice(0, 2), options: third21 });
  const three = last(sent);
  assert.equal(searches.length, 3);
  assert.deepEqual(three.tags.map(t => [t.title.replace('+', ''), t.best]), [['13 div', true], ['9 div', false], ['9 div', false]]);
  assert.deepEqual([three.tags[0]!.source, three.tags[0]!.detail], ['with Extra Chaos + Rage on Hit', '47 offers']);
  assert.equal(three.tags[1]!.detail, 'three mods: only 8 offers');
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart21, options: junk });
  const four = last(sent), best = four.tags.find(t => t.best)!;
  assert.deepEqual([four.final, four.header, searches.length], [true, 'Reveal 4/4 · final price 13 div', 6]);
  assert.deepEqual([best.title, best.source, best.detail], ['13 div', 'even without this mod', '47 offers without this mod']);
  assert.match(best.note!, /^List for 13 div$/);
  await done();
});
test('Heart 21 after a restart: the taken modifiers are searched again, never reforged', async () => {
  const { service, fill, sent, searches, done } = await setup(market21);
  await fill('Extra Chaos', 'Rage on Hit', 9);
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart21, options: junk });
  assert.deepEqual([last(sent).header, searches.length], ['Reveal 4/4 · final price 13 div', 4]);
  await done();
});
test('without room in the quota reveal 3 stays with the table', async () => {
  const { service, fill, sent, searches, done } = await setup(market21, 6);
  await fill('Extra Chaos', 'Rage on Hit', 9);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: heart21.slice(0, 2), options: third21 });
  assert.deepEqual([last(sent).final, searches.length], [true, 0]);
  await done();
});
test('Heart 21, omen: prices for three modifiers show what the pairs hide', async () => {
  let cost = 62;
  const { service, table, fill, sent, clock, searches, done } = await setup(market21, 20, 0, { omen: async () => cost });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Chaos', 'Extra Lightning', 6);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: heart21.slice(0, 2), options: third21 });
  const ask = async () => { await service.handle({ type: 'omen', id: 2, taken: heart21 }); return last(sent).tags[0]!; };
  let answer = await ask();
  assert.deepEqual([answer.title, answer.detail], ['Not worth it', 'adds about 0c, costs 2.5 div']);
  assert.match(answer.note!, /^some prices missing/);
  const best = new Set(table.triples(25).map(mods => mods.map(m => m.key).sort().join()));
  for (const mods of table.allTriples(25)) {
    if (!best.has(mods.map(m => m.key).sort().join())) { await table.store(mods, { at: clock.now, offers: 5, chaos: null }); continue; }
    const other = mods.find(m => m.side === 'prefix' && m.short !== 'Extra Chaos')!.short;
    await table.store(mods, { at: clock.now, offers: 100, chaos: 25 * (other === 'Extra Lightning' ? 45 : other === 'Skill Speed' ? 16 : 10) });
  }
  answer = await ask();
  // 13 + 32 * 3/33 + 3 * 0.085 = 16.2 divine on average, 18.8 with a second try.
  assert.deepEqual([answer.title, answer.detail, answer.note], ['Not worth it', 'adds about 2.6 div, costs 2.5 div', 'close']);
  cost = 50;
  answer = await ask();
  assert.deepEqual([answer.title, answer.note, searches.length], ['Worth it', '', 3]);
  await done();
});
const heart25 = [{ slot: 1, text: 'Gain 15% of Damage as Extra Lightning Damage' }, { slot: 2, text: 'Recover 1% of maximum Mana on Kill' }, { slot: 3, text: 'Gain 1 Rage on Melee Hit' }];
const market25 = (shorts: string[]) => ({ total: 28, divine: shorts.includes('Extra Chaos') ? 65 : 18 });
async function table25(left = 20) {
  const all = await setup(market25, left, 0, { omen: async () => 60 }), { table, fill, clock } = all;
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 20 });
  await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Chaos', 'Extra Lightning', 6); await fill('Extra Lightning', 'Extra Cold', 12);
  return all;
}
test('Heart 25: the omen costs no search, prices for three modifiers turn the advice', async () => {
  const { service, table, sent, searches, clock, done } = await table25();
  const ask = async () => { await service.handle({ type: 'omen', id: 1, taken: heart25 }); return last(sent).tags[0]!; };
  let answer = await ask();
  assert.equal(answer.title, 'Not worth it');
  assert.match(answer.note!, /some prices missing/);
  for (const [other, divine] of [['Extra Cold', 18], ['Extra Chaos', 65]] as const) await table.store([other, 'Extra Lightning', 'Rage on Hit'].map(by), { at: clock.now, offers: 28, chaos: divine * 25 });
  answer = await ask();
  assert.deepEqual([answer.title, last(sent).final, searches.length], ['Worth it', true, 0]);
  await done();
});
test('Heart 21, fourth reveal: on a tie the widely used modifier beats a slightly dearer niche one', async () => {
  const { table, fill, done } = await setup(() => ({ total: 0, divine: 0 }));
  for (const [other, ice, cost, regen] of [['Extra Fire', 0.98, 0.99, 0.98], ['Extra Lightning', 0.98, 0.8, 0.8], ['Extra Cold', 1, 0.8, 0.98], ['Extra Chaos', 0.98, 0.99, 0.88], ['Skill Speed', 0.76, 0.6, 0.8]] as const) {
    await fill('Ice Crystal', other, ice); await fill('Mana Cost', other, cost); await fill('Mana Regen (Moving)', other, regen);
  }
  const options = ['Ice Crystal', 'Mana Cost', 'Mana Regen (Moving)'].map(s => ({ mod: by(s), chaos: 306, shown: '' })), taken = ['Extra Chaos', 'Rage on Hit', 'Life on Kill'].map(by);
  assert.equal(choose(table, options, taken, 4, null).index, 1);
  await fill('Ice Crystal', 'Extra Cold', 10);
  assert.equal(choose(table, options, taken, 4, null).index, 0);
  await done();
});
test('third reveal: on a tie the suffix fits the prefix the Heart hopes for', async () => {
  const { table, fill, done } = await setup(() => ({ total: 0, divine: 0 }));
  await fill('Skill Duration (Prefix)', 'Recoup Speed', 10);
  for (const other of ['Extra Fire', 'Extra Cold']) { await fill('Slowing Potency', other, 1.1); await fill('Life Recoup', other, 0.9); await fill('Debuff Expiry', other, 0.9); }
  const options = ['Debuff Expiry', 'Life Recoup', 'Slowing Potency'].map(s => ({ mod: by(s), chaos: 40, shown: '40c' })), taken = ['Skill Duration (Prefix)', 'Movement Speed'].map(by);
  assert.deepEqual(choose(table, options, taken, 3, null), { index: 1, reason: 'hope', hope: by('Recoup Speed') });
  // Without that chance the dearer modifier wins as before.
  await fill('Skill Duration (Prefix)', 'Recoup Speed', 1);
  assert.equal(choose(table, options, taken, 3, null).index, 2);
  await done();
});
const heart24 = { type: 'options' as const, id: 1, slot: 2, taken: [{ slot: 1, text: '52% increased Ice Crystal Life' }],
  options: ['6% increased chance to inflict Ailments', '9% increased Life Regeneration rate', 'Recover 1% of maximum Life on Kill'] };
test('Heart 24, second reveal: missing prices are looked up once and can turn the advice', async () => {
  const { service, table, fill, sent, searches, done } = await setup(shorts => ({ total: 100, divine: shorts.includes('Life Regen') ? 12 : 1 }));
  await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Fire', 'Extra Lightning', 2);
  for (const other of ['Extra Chaos', 'Extra Fire', 'Extra Cold']) await fill('Life on Kill', other, 1);
  await service.handle(heart24);
  // The prefix with the most valuable known pair first; Life on Kill has enough prices.
  assert.deepEqual(searches, [['Ailment Chance', 'Extra Chaos'], ['Life Regen', 'Extra Chaos']]);
  assert.deepEqual([last(sent).final, last(sent).tags.map(t => t.best)], [true, [false, true, false]]);
  assert.equal(table.get(by('Life Regen'), by('Extra Chaos'))!.chaos, 300);
  await done();
});
test('Heart 25, second reveal: a price below 1 divine that was just found is shown', async () => {
  const { service, fill, sent, searches, done } = await setup(shorts => ({ total: 100, divine: shorts.includes('Mana on Kill') ? 1 : 0.6 }));
  await fill('Extra Lightning', 'Extra Fire', 19);
  await service.handle({ type: 'options', id: 1, slot: 2, taken: [{ slot: 1, text: 'Gain 15% of Damage as Extra Lightning Damage' }],
    options: ['8% increased Mana Regeneration Rate', '4% increased Skill Effect Duration', 'Recover 1% of maximum Mana on Kill'] });
  assert.equal(searches.length, 3);
  // One divine is what the third option is worth already: no gain, so no line for the others.
  assert.deepEqual(last(sent).tags.map(t => `${t.title.replace('+', '')} | ${t.needs!.map(n => `${n.amount} ${n.mods}`)}`), ['15c | 19 div Extra Fire', '15c | 19 div Extra Fire', '1 div | 19 div Extra Fire']);
  await done();
});
test('the steps name the fewest modifiers for each range of prices and leave out what no longer fits', async () => {
  const { table, fill, clock, done } = await setup(() => ({ total: 0, divine: 0 }));
  await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Chaos', 'Extra Lightning', 6); await fill('Extra Chaos', 'Cooldown (Suffix)', 1);
  const three = ['Extra Chaos', 'Extra Lightning', 'Rage on Hit'].map(by), triples = [{ mods: three, chaos: 65 * 25 }];
  await table.store(three, { at: clock.now, offers: 28, chaos: 65 * 25 });
  const show = (known: string[], next: number) => {
    const now = worthNow(table, known.map(by));
    return [now && now / 25, ...steps(table, known.map(by), next, triples, now ?? 10, [25, 125]).map(s => s && `${s.from / 25}-${s.to / 25} ${s.sets.map(set => set.map(m => m.short).sort().join(' + ')).join('/')}${s.more ? ' …' : ''}`)];
  };
  // One modifier is enough for the first steps, both together bring the most.
  assert.deepEqual(show(['Extra Chaos'], 2), [null, '1-1 Cooldown (Suffix)', '6-65 Rage on Hit/Extra Lightning']);
  // After reveal 3 no suffix comes any more, only one prefix.
  assert.deepEqual(show(['Extra Chaos', 'Cooldown (Suffix)', 'Attack Speed'], 4), [1, null, '6-6 Extra Lightning']);
  assert.deepEqual(show(['Extra Chaos', 'Cooldown (Suffix)', 'Rage on Hit'], 4), [9, null, '65-65 Extra Lightning']);
  // Two prefixes cannot come together.
  assert.deepEqual(show(['Mana Regen', 'Rage on Hit'], 3), [null, null, '9-9 Extra Chaos']);
  assert.deepEqual(show(['Mana Regen'], 3), [null, '1-1 Cooldown (Suffix) + Extra Chaos', '9-9 Extra Chaos + Rage on Hit']);
  // Heart of 27 Dec 2026: "4.9 div" where the colour began at 1.2 and mostly ended below 2. The range is that of the colour, also where something cheaper is not named.
  await fill('Extra Fire', 'Life on Kill', 2);
  assert.deepEqual(show(['Mana Regen'], 3), [null, '1-2 Extra Fire + Life on Kill …', '9-9 Extra Chaos + Rage on Hit']);
  assert.deepEqual(show(['Extra Fire'], 2), [null, '1-2 Life on Kill …', '9-9 Extra Chaos + Rage on Hit']);
  assert.equal(worthNow(table, three), 65 * 25);
  // Whoever gets Extra Cold here always has four divines, so no Heart ends at 1.2.
  await fill('Mana Regen', 'Extra Cold', 1.2); await fill('Stun Threshold', 'Extra Cold', 4);
  assert.deepEqual(show(['Exposure', 'Mana Regen', 'Stun Threshold'], 4).slice(1), ['4-4 Extra Cold', null]);
  await done();
});
test('the numbers in a bar add up to 100', () => {
  const texts = (white: number, gold: number) => shares(white + gold, gold).map(p => p.text).join(' ');
  // Heart of 27 Dec 2026: 93 + 5 + 3, 76 + 13 + 12 and 74 + 13 + 12.
  assert.deepEqual([texts(0.0476, 0.0267), texts(0.1274, 0.1164), texts(0.1348, 0.1208)], ['93% 4% 3%', '76% 12% 12%', '74% 14% 12%']);
  assert.deepEqual([texts(0, 0), texts(0.005, 0), texts(0.003, 0.004), texts(1, 0), texts(0.003, 0.083), texts(0.01, 0.495)], ['100%', '99% <1%', '99% <1% <1%', '100%', '92% <1% 8%', '49% 1% 50%']);
  for (let above = 0; above <= 1000; above++) for (let top = 0; top <= above; top += 3) {
    const parts = shares(above / 1000, top / 1000), numbers = parts.filter(p => p.text !== '<1%'), sum = numbers.reduce((n, p) => n + parseInt(p.text), 0), label = `${above} ${top}: ${parts.map(p => p.text)}`;
    assert.equal(sum, numbers.length === 1 && parts.length > 1 ? 99 : 100, label);
    for (const p of numbers) assert.ok(Math.abs(parseInt(p.text) - p.share * 100) < 1.51 && parseInt(p.text) > 0, label);
    for (const p of parts) assert.equal(p.text === '<1%', p.share < 0.01, label);
  }
});
test('bar and lines go by the same prices', async () => {
  const ask = async (prices: [string, string, number][], omen?: number) => {
    const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 0, 0, omen ? { omen: async () => omen } : {});
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
    for (const [a, b, divine] of prices) await fill(a, b, divine);
    // One of the many around a valuable pair: the others have no price yet.
    if (omen) await table.store(['Extra Chaos', 'Extra Lightning', 'Rage on Hit'].map(by), { at: clock.now, offers: 60, chaos: 200 });
    const taken = [{ slot: 1, text: 'Gain 7% of Damage as Extra Chaos Damage' }, { slot: 2, text: omen ? 'Gain 1 Rage on Melee Hit' : heart17[1]!.text }];
    if (omen) await service.handle({ type: 'omen', id: 1, taken });
    await service.handle({ type: 'options', id: 2, slot: 3, taken, options: third21 });
    await done();
    return last(sent).tags.map(t => [t.bar!.map(b => b.zone).filter(z => z), t.needs!.map(n => `${n.zone} ${n.amount}`)]);
  };
  // With an omen possible the bar counts every known price of three, and so do the lines.
  assert.deepEqual(await ask([['Extra Chaos', 'Extra Lightning', 4.5]], 5000), Array(3).fill([[2], ['2 8 div']]));
  // Exactly the least that reads as more than the present divine.
  assert.deepEqual(await ask([['Extra Chaos', 'Stun Threshold', 1], ['Extra Chaos', 'Extra Lightning', 1.05]]), Array(3).fill([[1], ['1 1.1 div']]));
  // 1.1 + 0.05 is a hair more than 1.15 for the computer: the line was there, the white part was not.
  for (const [bar, lines] of await ask([['Extra Chaos', 'Stun Threshold', 1.1], ['Extra Chaos', 'Extra Lightning', 1.15]])) assert.deepEqual([bar, lines!.length], [[1], 1]);
});
test('missing prices are not looked up at the cost of reveals 3 and 4, and a confirm stops the search', async () => {
  const low = await setup(() => ({ total: 100, divine: 1 }), 9);
  await low.service.handle(heart24);
  assert.equal(low.searches.length, 1);
  await low.done();
  let confirm = async () => {};
  const { service, searches, done } = await setup(() => { void confirm(); return { total: 100, divine: 1 }; });
  confirm = () => service.handle({ type: 'busy' });
  await service.handle(heart24);
  assert.equal(searches.length, 1);
  await done();
});
test('a refused live search keeps the table prices and says so', async () => {
  const { service, fill, sent, done } = await setup(() => new TradeError('UPSTREAM_RATE_LIMIT', 'limit', 600));
  await fill('Extra Chaos', 'Rage on Hit', 10);
  await service.handle({ type: 'options', id: 4, slot: 4, taken: heart17, options: fourth });
  const { header, tags, final } = last(sent);
  assert.deepEqual([header, final], ['Reveal 4/4 · search paused', true]);
  assert.match(tags[0]!.detail, /^price \d+ min old$/);
  await done();
});
test('after a pause the reveal still on the screen is priced again by itself, a left one is not', async () => {
  let refused = true;
  const { service, fill, sent, searches, clock, done } = await setup(() => refused ? new TradeError('UPSTREAM_RATE_LIMIT', 'limit', 600) : { total: 100, divine: 12 });
  await fill('Extra Chaos', 'Rage on Hit', 10);
  const reveal = () => service.handle({ type: 'options', id: 4, slot: 4, taken: heart17, options: fourth });
  await reveal();
  assert.deepEqual([last(sent).lockedUntil, last(sent).resumes, searches.length], [clock.now + 600000, true, 1]);
  clock.now += 9 * 60000;
  await service.resume();
  assert.equal(searches.length, 1);
  refused = false;
  clock.now += 60000;
  await service.resume();
  const { id, header, lockedUntil, final } = last(sent);
  assert.deepEqual([id, header, lockedUntil, final], [4, 'Reveal 4/4 · final price 12 div', undefined, true]);
  const count = searches.length;
  await service.resume();
  assert.equal(searches.length, count);
  // Closed or confirmed meanwhile: nothing is searched any more.
  refused = true;
  await reveal(); await service.handle({ type: 'done' });
  clock.now += 11 * 60000;
  const before = searches.length;
  await service.resume();
  assert.equal(searches.length, before);
  // Refused again and again: three more tries, then the user decides.
  await reveal();
  for (let i = 0; i < 5; i++) { clock.now += 11 * 60000; await service.resume(); }
  assert.deepEqual([searches.length, last(sent).resumes], [before + 4, false]);
  await done();
});
test('at the Well a pause is announced before the first reveal, but not how many searches are left', async () => {
  const { service, sent, clock, searches, done } = await setup(() => ({ total: 100, divine: 1 }));
  const state = { requestsLeft: { search: 20, fetch: 40 }, retryAfterSecondsByEndpoint: { search: 0, fetch: 0 }, blockedUntil: null as string | null };
  (service as any).service.status = async () => state;
  const notices = () => sent.filter(m => m.type === 'notice').map(({ type: _, ...rest }: any) => rest);
  await service.notice(false); await service.notice(true);
  assert.deepEqual(notices(), []);
  state.retryAfterSecondsByEndpoint.search = 200; state.requestsLeft.search = 0;
  state.blockedUntil = '2026-12-24T16:37:35Z';
  // Leaving is told once, also without a warning before.
  await service.notice(false); await service.notice(false);
  assert.deepEqual(notices(), [{ away: true }]);
  sent.length = 0;
  // So is coming back.
  const { search } = state.retryAfterSecondsByEndpoint; Object.assign(state.retryAfterSecondsByEndpoint, { search: 0 }); state.requestsLeft.search = 20;
  await service.notice(true); await service.notice(true);
  assert.deepEqual(notices(), [{}]);
  state.retryAfterSecondsByEndpoint.search = search; state.requestsLeft.search = 0; sent.length = 0;
  await service.notice(true); await service.notice(true);
  assert.deepEqual(notices(), [{ lockedUntil: clock.now + 200000 }]);
  // The own short break is no lock.
  state.blockedUntil = null; state.retryAfterSecondsByEndpoint.search = 90;
  await service.notice(true);
  assert.deepEqual(notices().pop(), { lockedUntil: clock.now + 90000, rest: true });
  state.retryAfterSecondsByEndpoint.search = 0; state.requestsLeft.search = 3;
  await service.notice(true);
  state.requestsLeft.search = 20;
  await service.notice(true);
  assert.deepEqual([notices().slice(2), searches.length], [[{}], 0]);
  await done();
});
test('a Heart that would get no live search is announced as a short break before the first reveal', async () => {
  const { service, sent, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  const limiter = new RateLimiter(undefined, undefined, 0, { now: () => clock.now, sleep: async () => {} });
  (service as any).service.status = async () => limiter.status();
  const notices = () => sent.filter(m => m.type === 'notice').map(({ type: _, ...rest }: any) => rest), start = clock.now;
  // 26 Dec 2026, 04:48: ten searches in eight and a half minutes, three were left and reveal 4 did without.
  limiter.state.searches = [0, 8, 82, 90, 98, 218, 226, 300, 373, 377].map(s => start + s * 1000);
  clock.now = start + 509000;
  await service.notice(true);
  // Two have to go for five.
  assert.deepEqual(notices(), [{ lockedUntil: start + 608000, rest: true }]);
  // It counts down to the end, then it goes away.
  clock.now = start + 600000; await service.notice(true);
  assert.equal(notices().length, 1);
  clock.now = start + 608000; await service.notice(true);
  assert.deepEqual([notices().at(-1), limiter.status().searchesToBreak], [{}, 5]);
  // Enough for the next Heart: no word.
  sent.length = 0; clock.now += 30000; await service.notice(true);
  assert.deepEqual(notices(), []);
  await done();
});
test('an older answer never overwrites a newer reveal', async () => {
  const { service, sent, done } = await setup(() => ({ total: 100, divine: 1 }));
  const first = service.handle({ type: 'options', id: 5, slot: 4, taken: heart17, options: fourth });
  await service.handle({ type: 'done' });
  await first;
  assert.equal(sent.filter(m => m.type === 'prices' && m.final).length, 0);
  await done();
});
/** Filling the table, which only the server does. */
const onServer = ({ service, table, clock }: Awaited<ReturnType<typeof setup>>) => new TableFiller((service as any).service, async () => rates, new TableWork(table), 'Season', () => clock.now);
test('the server fills the most promising pairs first', async () => {
  const all = await setup(() => ({ total: 100, divine: 3 })), { table, searches, clock, path, done } = all, server = onServer(all);
  assert.match(new TableWork(table).progress(25), /^Price table 0\/\d+$/);
  assert.equal(await server.step(), PACE_MS);
  const known = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(Object.values(known.pairs), [{ at: clock.now, offers: 100, chaos: 75 }]);
  await server.step();
  assert.equal(searches.length, 2);
  assert.match(new TableWork(table).progress(25), /^Price table 2\/\d+/);
  // Another process sees the same file; a new league starts empty.
  const same = new PairTable(path, 'Season', pool, () => clock.now), next = new PairTable(path, 'Next', pool, () => clock.now);
  await same.load(); await next.load();
  assert.deepEqual([same.progress().known, next.progress().known, table.progress().known], [2, 0, 2]);
  await done();
});
test('the server slows down near the six-hour limit and only probes beyond that', async () => {
  const all = await setup(() => ({ total: 100, divine: 3 }), 20, 570), server = onServer(all);
  await server.step();
  assert.equal(await server.step(), 60000);
  assert.equal(all.searches.length, 1);
  all.clock.now += 21 * 60000;
  await server.step();
  assert.equal(all.searches.length, 2);
  await all.done();
});
test('a small price difference decides between equal options, but is not called the best price', async () => {
  // 26 Dec 2026, 05:19: Stun Buildup 19 chaos with the top prefixes, ES to Ailment 16, Minion Resistances does not fit Skill Speed.
  const run = async (stun: number) => {
    const { table, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
    for (const m of pool.filter(m => m.tier === 3 && m.short !== 'Skill Speed')) for (const [short, chaos] of [['ES to Ailment', 16], ['Minion Res', 17], ['Stun Buildup', stun]] as const) await table.set(by(short), m, { at: clock.now, offers: 100, chaos });
    const options = [by('ES to Ailment'), by('Minion Res'), by('Stun Buildup')].map(mod => ({ mod, chaos: 23, shown: '23c', chance: 33 }));
    const choice = choose(table, options, [by('Skill Speed'), by('Rage when Hit')], 3, null);
    await done();
    return choice;
  };
  assert.deepEqual(await run(19), { index: 2, reason: 'none' });
  assert.deepEqual(await run(60), { index: 2, reason: 'price' });
});
test('with prices missing, the modifier in most demand is marked as a tendency', async () => {
  const { service, fill, sent, done } = await setup(() => ({ total: 0, divine: 0 }));
  await fill('Energy Shield', 'Extra Chaos', 5);
  const ask = async (options: string[]) => {
    await service.handle({ type: 'options', id: 1, slot: 2, taken: [{ slot: 1, text: '52% increased Energy Shield from Equipped Body Armour' }], options });
    return last(sent).tags;
  };
  const tags = await ask(['6% increased Flask Effect Duration', '9% increased Critical Damage Bonus', '4% increased Flask Charges gained']);
  assert.deepEqual(tags.map(t => t.best), [false, true, false]);
  assert.match(tags[1]!.chip!, /^Ø .*\+.* · best price$/);
  await done();
});
test('modifiers fit or clash by build and theme', () => {
  assert.deepEqual(namesInRules.filter(name => !pool.some(m => m.short === name)), []);
  const score = (a: string, ...taken: string[]) => fit(by(a), taken.map(by)).score;
  assert.deepEqual([score('Minion Speed', 'Crit Damage'), score('Cast Speed', 'Rage on Hit'), score('Spell Crit', 'Crit Damage'), score('Cooldown (Suffix)', 'Crit Damage'), score('ES to Stun', 'Energy Shield')], [-2, -2, 1, 0, 1]);
  const meta = parseMeta({ leagueBuilds: [{ leagueName: 'Season', statistics: [{ class: 'Titan', percentage: 60 }, { class: 'Infernalist', percentage: 20 }, { class: 'Infiltrator', percentage: 9 }] }] }, 'Season')!;
  assert.deepEqual(meta, { attack: 0.75, spell: 0, minion: 0.25 });
  assert.equal(parseMeta({ leagueBuilds: [] }, 'Season'), null);
  const table = { pool, get: () => undefined }, pick = (names: string[], values: number[], taken: string[], slot = 2) => choose(table, names.map((n, i) => ({ mod: by(n), chaos: values[i]!, shown: money(values[i]!, 25) })), taken.map(by), slot, meta);
  assert.deepEqual(pick(['Minion Speed', 'Attack Speed', 'Cast Speed'], [30, 30, 30], []), { index: 1, reason: 'meta' });
  assert.deepEqual(pick(['Minion Speed', 'Flask Duration', 'Spell Crit'], [30, 30, 30], ['Crit Damage']), { index: 2, reason: 'fit' });
  assert.deepEqual(pick(['Flask Duration', 'Crit Damage', 'Flask Charges'], [30, 30, 30], []), { index: 1, reason: 'price' });
  // Heart of 24 Dec 2026: the own prices are close, the modifier in more demand wins. Only without any difference it is a matter of taste.
  const close = { pool, get: (a: { short: string }) => ({ at: 0, offers: 100, chaos: a.short === 'Life on Kill' ? 23 : 20 }) };
  const tied = (names: string[]) => choose(close, names.map(n => ({ mod: by(n), chaos: 94, shown: '3.8 div' })), [by('Extra Chaos')], 2, null);
  assert.deepEqual(tied(['Max Cold Res', 'Mana Regen', 'Life on Kill']), { index: 0, reason: 'tier' });
  assert.deepEqual(tied(['Mana Regen', 'Life Regen']), { index: 0, reason: 'none' });
  // The same average: the higher chance on the screen comes before demand and own price, but not before what fits.
  const chances = (names: string[], percents: number[], taken: string[] = []) => choose(close, names.map((n, i) => ({ mod: by(n), chaos: 21, shown: '21c', chance: percents[i]! })), taken.map(by), 1 + taken.length, null);
  assert.deepEqual(chances(['Thorns Crit', 'Attack Speed (Rare)'], [42, 31]), { index: 0, reason: 'chance' });
  assert.deepEqual(chances(['Thorns Crit', 'Attack Speed (Rare)'], [31, 31]), { index: 1, reason: 'tier' });
  assert.deepEqual(chances(['Flask Duration', 'Spell Crit'], [42, 31], ['Crit Damage']), { index: 1, reason: 'fit' });
  // "best chance" promises the best of all three. Heart of 26 Dec 2026: 32% against 31%, and 32% on an option that only its average had ruled out.
  const claim = (percents: number[], shown = ['1 div', '1.1 div', '1.1 div']) => choose(close, ['Mana on Charm', 'Thorns Armour', 'Life on Poison Kill'].map((n, i) => ({ mod: by(n), chaos: [26, 27, 28][i]!, shown: shown[i]!, chance: percents[i]! })), [], 1, null);
  assert.deepEqual(claim([32, 32, 31]), { index: 1, reason: 'none' });
  assert.deepEqual(claim([48, 40, 31]), { index: 1, reason: 'none' });
  assert.deepEqual(claim([20, 33, 31]), { index: 1, reason: 'none' });
  assert.deepEqual(claim([30, 33, 30]), { index: 1, reason: 'chance' });
  // The higher number on the screen always gets the frame, even when it is close, unless the modifier clashes. Extra Chaos 4.9 and Extra Cold 4.4 divine, 25 Dec 2026.
  assert.deepEqual(pick(['Extra Chaos', 'Extra Cold', 'Culling'], [122, 110, 20], [], 1), { index: 0, reason: '' });
  assert.deepEqual(pick(['Minion Speed', 'Cooldown (Suffix)', 'Flask Charges'], [21, 20, 10], ['Crit Damage']), { index: 1, reason: 'fit' });
  assert.deepEqual(pick(['Minion Speed', 'Cooldown (Suffix)', 'Flask Charges'], [24, 20, 10], ['Crit Damage']), { index: 0, reason: '' });
  // Differences nobody can see do not count: 1.12 and 1.08 divine both read 1.1.
  assert.deepEqual(pick(['Minion Speed', 'Cooldown (Suffix)', 'Flask Charges'], [28, 27, 10], ['Crit Damage']), { index: 1, reason: 'fit' });
  assert.deepEqual(pick(['Minion Revive', 'Culling', 'Recoup Speed'], [30, 25, 10], ['Crit Damage'], 4), { index: 0, reason: '' });
});
test('Heart 18, third reveal: Cooldown wins, Minion Speed clashes with Crit Damage', async () => {
  const { service, fill, sent, done } = await setup(() => ({ total: 0, divine: 0 }));
  await fill('Energy Shield', 'Extra Chaos', 5);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: [{ slot: 1, text: '52% increased Energy Shield from Equipped Body Armour' }, { slot: 2, text: '9% increased Critical Damage Bonus' }],
    options: ['3% increased Cooldown Recovery Rate', '8% increased Flask Effect Duration', 'Minions have 3% increased Attack and Cast Speed'] });
  const { tags } = last(sent);
  assert.deepEqual(tags.map(t => t.best), [true, false, false]);
  assert.deepEqual([tags[0]!.chip!.split(' · ')[1], tags[2]!.chip!.split(' · ')[1], tags[2]!.warn], ['likely best', 'bad fit', true]);
  await done();
});
test('reveal 3 pays for a later omen only on suffixes where it is worth buying', async () => {
  const { table, fill, done } = await setup(() => { throw Error('no trade search'); });
  await fill('Extra Chaos', 'Rage on Hit', 120);
  const taken = [by('Exposure'), by('Stun Threshold')], cost = 25;
  // Only Rage can win, then only Chaos. Each success keeps the first set.
  const p = 3 / 33, q = 3 / 35, twice = (chance: number) => 1 - (1 - chance) ** 2;
  const premium = (3000 - 10) * twice(p) - cost;
  const last = lastReveal(table, [...taken, by('Rage on Hit')], 25, cost);
  assert.ok(last.use && Math.abs(last.chance(3000) - twice(p)) < 1e-10);
  assert.equal(last.chance(10), 1);
  assert.ok(Math.abs(lastReveal(table, [...taken, by('Life Regen')], 25, cost).net - 10) < 1e-8);
  const third = thirdOmenValue(table, taken, 25, cost);
  assert.ok(Math.abs(third.plain - (10 + q * premium)) < 1e-8);
  assert.ok(Math.abs(third.withOmen - (10 + twice(q) * premium)) < 1e-8);
  const alone = thirdOmenValue(table, taken, 25, null);
  assert.ok(alone.withOmen - alone.plain < cost && third.withOmen - third.plain > cost * 1.2);
  await done();
});

test('reveal 3 and 4 have separate omen decisions, button checks and first draws', async () => {
  const { service, sent, fill, searches, done } = await setup(() => ({ total: 100, divine: 0.4 }), 20, 0, { omen: async () => 25 });
  await fill('Extra Chaos', 'Rage on Hit', 120);
  const taken = heart17.slice(0, 2), poor = ['10% increased Life Regeneration rate', '6% increased Flask Charges gained', '5% chance to Poison on Hit'];
  const third = async (options: string[], reroll = true) => {
    await service.handle({ type: 'options', slot: 3, id: 2, taken, options, reroll });
    return last(sent);
  };
  await service.handle({ type: 'omen', id: 1, taken });
  assert.match(last(sent).header, /3\/4/);
  assert.equal(last(sent).tags[0]!.best, true);
  assert.equal(searches.length, 0);
  assert.equal((await third(poor, false)).reroll, undefined);
  assert.equal((await third([poor[0]!, poor[1]!, ''])).reroll, undefined);
  const again = await third(poor);
  assert.equal(again.reroll, true);
  assert.ok(again.tags.every(t => !t.best));
  assert.equal((await third(['2% increased Attack Speed', '2% increased Cast Speed', '1% increased Movement Speed'])).reroll, undefined);
  const good = await third([heart17[2]!.text, ...poor.slice(1)], false);
  assert.equal(good.tags[0]!.best, true);
  assert.match(good.tags[0]!.chip!, /net with omen/);
  await service.handle({ type: 'taken', taken: heart17 });
  await service.handle({ type: 'omen', id: 3, taken: heart17 });
  assert.match(last(sent).header, /4\/4/);
  assert.equal(last(sent).tags[0]!.best, true);
  await service.handle({ type: 'options', slot: 4, id: 4, taken: heart17, options: ['12% increased speed of Recoup Effects', '20% increased Culling Strike Threshold', 'Minions Revive 10% faster'], reroll: true });
  assert.equal(last(sent).reroll, true);
  await done();
});

test('reveal 3 compares live prices with the reroll, even when the omen was too expensive', async () => {
  let live = 3;
  const { service, sent, fill, clock, done } = await setup(() => ({ total: 100, divine: live }), 20, 0, { omen: async () => 500 });
  await fill('Exposure', 'Stun Threshold', 3);
  await fill('Exposure', 'Rage on Hit', 30);
  const taken = heart17.slice(0, 2), options = ['10% increased Life Regeneration rate', '6% increased Flask Charges gained', '5% chance to Poison on Hit'];
  const read = async () => {
    await service.handle({ type: 'omen', id: 1, taken });
    assert.equal(last(sent).tags[0]!.best, false);
    await service.handle({ type: 'options', slot: 3, id: 2, taken, options, reroll: true });
    return last(sent);
  };
  assert.equal((await read()).reroll, true);
  live = 20;
  clock.now += HOUR;
  await service.handle({ type: 'done' });
  const rich = await read();
  assert.equal(rich.reroll, undefined);
  assert.equal(rich.tags.filter(t => t.best).length, 1);
  await done();
});

test('the omen is advised only when it brings more than it costs, and rerolls once', async () => {
  let cost: number | null = 58;
  const { service, sent, fill, searches, done } = await setup(() => ({ total: 100, divine: 0.4 }), 20, 0, { omen: async () => cost });
  const ask = async () => { await service.handle({ type: 'omen', id: 1, taken: heart17 }); return last(sent); };
  await fill('Extra Chaos', 'Rage on Hit', 10);
  let answer = await ask();
  // 3 of 33 draws show Chaos (250c): 31.8c on average, 50.5c with a second try.
  assert.deepEqual([answer.omen, answer.tags.length, answer.tags[0]!.title, answer.tags[0]!.detail], [true, 1, 'Not worth it', 'adds about 20c, costs 2.3 div']);
  assert.equal(answer.tags[0]!.note, 'some prices missing');
  cost = 10;
  answer = await ask();
  assert.deepEqual([answer.tags[0]!.title, answer.tags[0]!.best, searches.length], ['Worth it', true, 0]);
  await service.handle({ type: 'done' });
  const reveal = async (options: string[]) => { await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options, reroll: true }); return last(sent).header; };
  const poor = ['12% increased speed of Recoup Effects', '20% increased Culling Strike Threshold', 'Minions Revive 10% faster'];
  assert.equal(await reveal(poor), 'Final price 10c · reroll now');
  assert.equal(await reveal(poor), 'Final price 10c · reroll now');
  // The button gets the frame, no option does; the second set has no such button left.
  assert.deepEqual([last(sent).reroll, last(sent).tags.some(t => t.best)], [true, false]);
  assert.equal(await reveal([...poor].reverse()), 'Reveal 4/4 · final price 10c');
  assert.deepEqual([last(sent).reroll, last(sent).tags.filter(t => t.best).length], [undefined, 1]);
  cost = null;
  assert.equal((await ask()).tags[0]!.title, 'Worth it?');
  await done();
});
test('with the omen at reveal 4 each option says how likely another try is better, and nothing of it stays once it is used', async () => {
  const { service, table, clock, sent, fill, done } = await setup(() => ({ total: 100, divine: 2 }), 0, 0, { omen: async () => 25 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Extra Chaos', 'Rage on Hit', 10); await fill('Extra Fire', 'Rage on Hit', 4); await fill('Minion Revive', 'Rage on Hit', 2);
  const read = async (options: string[], reroll: boolean, slot = 4) => { await service.handle({ type: 'options', id: 2, slot, taken: heart17.slice(0, slot - 1), options, reroll }); return last(sent); };
  const poor = ['Minions Revive 10% faster', '12% increased Mana Cost Efficiency', '20% increased Culling Strike Threshold'], good = ['Gain 12% of Damage as Extra Chaos Damage', '12% increased Mana Cost Efficiency', '20% increased Culling Strike Threshold'];
  const chances = (tags: Tag[]) => tags.map(t => / chance to improve|nothing better/.test(t.chip ?? '') ? t.chip!.split(' \u00b7 ')[0] : undefined);
  // No omen, no word on it.
  assert.deepEqual([(await read(poor, false)).retry, chances(last(sent).tags)], [undefined, [undefined, undefined, undefined]]);
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  // 33 prefixes: one of two better ones is among three with 1 - 31*30*29/(33*32*31) = 17.6 %, one of three with 25.6 %. Extra Chaos alone 9.1 %.
  const { retry } = await read(poor, true);
  assert.deepEqual(chances(last(sent).tags), ['18% chance to improve', '26% chance to improve', '26% chance to improve']);
  assert.deepEqual(retry!.best, { zone: 2, amount: '10 div', mods: ['Extra Chaos'] });
  // Reforge, no better than the 2 divines on the screen, better. 250c * 9.1 % + 100c * 8.5 % + 50c * 8 % + 10c * 74.4 % = 42.7c.
  assert.deepEqual([retry!.average, retry!.bar!.map(p => [p.zone, p.text])], ['1.7 div', [[0, '74%'], [1, '8%'], [2, '18%']]]);
  // Nothing but Reforge on the screen: from there to 5 divines, and above.
  for (const divines of [0.4, 1]) {
    await fill('Culling', 'Rage on Hit', divines);
    assert.deepEqual((await read(['Gain 12% of Damage as Extra Cold Damage', ...poor.slice(1)], true)).retry!.bar!.map(p => [p.zone, p.text]), [[0, '74%'], [1, '17%'], [2, '9%']]);
  }
  // The omen is used up, and the button gone.
  assert.deepEqual([(await read([...poor].reverse(), false)).retry, chances(last(sent).tags)], [undefined, [undefined, undefined, undefined]]);
  assert.equal(chances((await read(good, true)).tags)[0], 'nothing better');
  // An option nobody could read hides neither the others nor the best one.
  assert.deepEqual(chances((await read(['Gxin 12 of Dmg as Extr Chxos', ...good.slice(1)], true)).tags).map(c => c !== undefined), [false, true, true]);
  // The next Heart starts without it.
  await read(poor, false, 1);
  assert.equal((await read(poor, false)).retry, undefined);
  await done();
});
test('a reroll is advised also when the overlay was started again after the word on the omen', async () => {
  for (const slot of [3, 4]) {
    const answers = [];
    for (const asked of [true, false]) {
      const { service, table, clock, sent, fill, done } = await setup(() => ({ total: 100, divine: 0.4 }), 0, 0, { omen: async () => 25 });
      for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
      if (slot === 4) await fill('Extra Chaos', 'Rage on Hit', 60); else for (const m of pool.filter(m => m.side === 'prefix')) await fill('Rage on Hit', m.short, 40);
      const taken = heart17.slice(0, slot - 1), poor = slot === 4 ? ['Minions Revive 10% faster', '12% increased Mana Cost Efficiency', '20% increased Culling Strike Threshold'] : ['3% of Damage taken Recouped as Life', '8% increased Life Regeneration rate', 'Recover 2% of maximum Life on Kill'];
      const read = async (options: string[], reroll: boolean) => { await service.handle({ type: 'options', id: 2, slot, taken, options, reroll }); return last(sent); };
      if (asked) await service.handle({ type: 'omen', id: 1, taken });
      const first = await read(poor, true), again = await read(poor, true);
      answers.push({ header: first.header, reroll: first.reroll, chips: first.tags.map(t => t.chip), again: again.header });
      // The button is gone, and with it the advice.
      assert.equal((await read(poor, false)).reroll, undefined);
      await done();
    }
    assert.equal(answers[0]!.reroll, true, `reveal ${slot}`);
    assert.match(answers[0]!.header, /reroll now$/);
    assert.deepEqual(answers[1], answers[0], `reveal ${slot}`);
  }
});
test('before a reroll is advised, an option whose three modifiers hardly anybody sells is searched with another third one', async () => {
  // Energy Shield, 30 Dec 2026: with Life Recoup too few offers, with Life on Kill 5 divines. The overlay stopped before that and showed an old price of 1.1.
  const { service, table, sent, searches, fill, clock, done } = await setup(shorts => {
    const has = (name: string) => shorts.includes(name);
    return has('Energy Shield') && has('Life Recoup') ? { total: 3, divine: 5 } : has('Energy Shield') && has('Life on Kill') ? { total: 26, divine: 5 } : { total: 51, divine: 0.4 };
  }, 20, 0, { omen: async () => 25 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b)) await table.set(a, b, { at: clock.now, offers: 100, chaos: 5 });
  await fill('Extra Fire', 'Cooldown (Prefix)', 400);
  const three = (name: string) => [by('Energy Shield'), by('Cooldown (Prefix)'), by(name)];
  await table.store(three('Life Recoup'), { at: clock.now - 91 * HOUR, offers: 38, chaos: 28 });
  await table.store(three('Life on Kill'), { at: clock.now, offers: 79, chaos: 26 });
  const taken = ['16% increased Cooldown Recovery Rate', 'Recover 2% of maximum Life on Kill', '3% of Damage taken Recouped as Life'].map((text, i) => ({ slot: i + 1, text }));
  await service.handle({ type: 'omen', id: 1, taken });
  const before = searches.length;
  await service.handle({ type: 'options', id: 2, slot: 4, taken, options: ['Minions Revive 7% faster', '52% increased Energy Shield from Equipped Body Armour', '20% increased Culling Strike Threshold'], reroll: true });
  const answer = last(sent);
  assert.deepEqual([answer.reroll, answer.tags[1]!.title, answer.tags[1]!.detail], [true, '5 div', '26 offers']);
  assert.equal(searches.length - before, 2, 'the search that says something replaces the one for another option');
  await done();
});
test('a reroll is advised only while its button is on the screen', async () => {
  const run = async (cost: number, reroll?: boolean) => {
    const { service, sent, fill, done } = await setup(() => ({ total: 100, divine: 0.4 }), 20, 0, { omen: async () => cost });
    await fill('Extra Chaos', 'Rage on Hit', 10);
    await service.handle({ type: 'omen', id: 1, taken: heart17 });
    const advice = last(sent).tags[0]!.title;
    await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: ['12% increased speed of Recoup Effects', '20% increased Culling Strike Threshold', 'Minions Revive 10% faster'], ...(reroll === undefined ? {} : { reroll }) });
    const { header, tags, reroll: again } = last(sent);
    assert.ok(sent.every(m => m.type !== 'prices' || m.reroll === again || again), 'no reroll on the way either');
    await done();
    return [advice, header, again, tags.some(t => t.best), tags.some(t => /^Reforge/.test(t.note ?? ''))];
  };
  // Worth it, but not used (26 Dec 2026): the usual answer instead of a frame around nothing.
  for (const none of [false, undefined]) assert.deepEqual(await run(10, none), ['Worth it', 'Reveal 4/4 · final price 10c', undefined, true, true]);
  assert.deepEqual(await run(10, true), ['Worth it', 'Final price 10c · reroll now', true, false, false]);
  // Used against the advice: it is paid for, so the reroll is right all the same.
  assert.deepEqual(await run(58, true), ['Not worth it', 'Final price 10c · reroll now', true, false, false]);
});
test('the omen advice names missing prices only when they can matter', async () => {
  let cost = 58;
  const { service, table, sent, fill, clock, done } = await setup(() => ({ total: 100, divine: 0.4 }), 20, 0, { omen: async () => cost });
  const note = async (taken: { slot: number; text: string }[]) => { await service.handle({ type: 'omen', id: 1, taken }); return last(sent).tags[0]!.note; };
  await fill('Extra Chaos', 'Rage on Hit', 10);
  const mods = ['Exposure', 'Stun Threshold', 'Rage on Hit'].map(by);
  const open = pool.filter(m => m.side === 'prefix' && m !== mods[0]).flatMap(m => mods.filter(o => table.isWanted(m, o) && !table.get(m, o)).map(o => [m, o] as const));
  // Four of ten are missing: 20c for 58c is clear all the same, 20c for 25c is not.
  for (const [a, b] of open.slice(Math.ceil((open.length + 1) * 0.4))) await table.set(a, b, { at: clock.now, offers: 100, chaos: 10 });
  assert.equal(await note(heart17), '');
  cost = 25;
  assert.equal(await note(heart17), 'some prices missing');
  cost = 20;
  assert.equal(await note(heart17), 'close · some prices missing');
  await done();
});
test('a valuable Heart is called incomplete only while prices for three modifiers are missing', async () => {
  const { service, table, sent, fill, clock, done } = await setup(() => ({ total: 100, divine: 1 }), 20, 0, { omen: async () => 58 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Stun Threshold', 'Rage on Hit', 10);
  assert.equal(table.triples(25).length, 0);
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  assert.equal(last(sent).tags[0]!.note, 'some prices missing');
  for (const mods of table.allTriples(25)) await table.store(mods, { at: clock.now, offers: 5, chaos: null });
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  assert.equal(last(sent).tags[0]!.note, '');
  await done();
});
test('an option that was not read does not hold back the others', async () => {
  const { service, fill, sent, done } = await setup(() => ({ total: 0, divine: 0 }));
  await fill('Extra Fire', 'Extra Chaos', 3);
  await service.handle({ type: 'options', id: 1, slot: 1, taken: [], options: ['Gain 12% of Damage as Extra Fire Damage', 'increased Energy Shield from Equipped Body', 'Gain 12% of Damage as Extra Chaos Damage'] });
  const { tags } = last(sent);
  assert.equal(tags[1]!.title, '?');
  assert.match(tags[0]!.title, /c|div/);
  assert.ok(tags.every(t => !t.best));
  await done();
});
test('a server or network error does not slow the table down', async () => {
  for (const error of [new TradeError('UPSTREAM_HTTP_ERROR', 'HTTP 502', undefined, 502), new TradeError('NETWORK_ERROR', 'offline')]) {
    const all = await setup(() => error), server = onServer(all);
    assert.equal(await server.step(), 300000);
    assert.equal((server as any).slowed, 1);
    await all.done();
  }
});
test('valuable pairs are refreshed after hours, cheap ones after days', async () => {
  const { table, fill, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Extra Chaos', 'Rage on Hit', 10);
  // A valuable pair with a suffix is searched with every strong prefix first, then with every other modifier a Heart can have besides.
  let three = 0;
  for (let mods = table.next(25); mods; mods = table.next(25)) {
    assert.ok(mods.length === 3 && mods.includes(by('Extra Chaos')) && mods.includes(by('Rage on Hit')));
    if (three < 14) assert.ok(mods.every(m => m.tier >= 2) && mods.filter(m => m.side === 'prefix').length === 2);
    await table.store(mods, { at: clock.now, offers: 100, chaos: 10 });
    three++;
  }
  assert.deepEqual([three, table.tripleProgress(25)], [68, { known: 68, wanted: 68 }]);
  clock.now += 5 * HOUR;
  assert.deepEqual(table.next(25)!.map(m => m.short).sort(), ['Extra Chaos', 'Rage on Hit']);
  await done();
});
test('every third modifier around a valuable pair is searched, except where two of the three have no market', async () => {
  const { table, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  const entry = { at: clock.now, offers: 100, chaos: 10 as number | null };
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), entry);
  const [fire, cold, thorns] = [by('Extra Fire'), by('Extra Cold'), by('Thorns Crit')];
  await table.set(fire, cold, { ...entry, chaos: 60 });
  await table.set(fire, by('Flask Charges'), { ...entry, offers: 19, chaos: null });
  const found: PoolMod[][] = [];
  for (let mods = table.next(25); mods; mods = table.next(25)) { found.push(mods); await table.store(mods, entry); }
  // Two prefixes with 36 suffixes less one, never with a third prefix.
  assert.equal(found.length, 35);
  assert.ok(found.every(mods => mods.includes(fire) && mods.includes(cold) && !mods.includes(by('Flask Charges')) && !mods.includes(thorns)));
  await done();
});
test('many offers without a price are no answer: the price before stays, a saved one is searched again', async () => {
  const { table, clock, path, done } = await setup(() => ({ total: 100, divine: 1 })), pair = [by('Extra Cold'), by('Extra Chaos')] as const, key = pair.map(m => m.key).sort().join('+');
  await table.set(...pair, { at: clock.now, offers: 3227, chaos: null });
  const again = new PairTable(path, 'Season', pool, () => clock.now);
  await again.load();
  assert.equal(again.get(...pair), undefined);
  assert.equal(await again.merge({ [key]: { at: clock.now, offers: 3227, chaos: null } }), 0);
  assert.equal(await again.merge({ [key]: { at: clock.now, offers: 12, chaos: null } }), 1);
  await done();
});
test('three valuable modifiers stay fresh when their pair loses value, cheap ones are dropped', async () => {
  const { table, fill, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  const rich = [by('Extra Chaos'), by('Evasion'), by('Crit Damage')], poor = [by('Extra Chaos'), by('Evasion'), by('Stun Threshold')];
  await fill('Extra Chaos', 'Evasion', 3);
  await table.store(rich, { at: clock.now, offers: 100, chaos: 250 });
  await table.store(poor, { at: clock.now, offers: 100, chaos: 30 });
  assert.equal(table.triples(25).length, 0);
  clock.now += 13 * HOUR;
  await fill('Extra Chaos', 'Evasion', 1.9);
  assert.deepEqual(table.next(25)!.map(m => m.short).sort(), ['Crit Damage', 'Evasion', 'Extra Chaos']);
  // Looked up and cheap now: not searched again, not even when nothing else is due.
  await table.store(rich, { at: clock.now, offers: 100, chaos: 30 });
  assert.equal(table.next(25), null);
  clock.now += 100 * HOUR;
  assert.equal(table.next(25, true)!.length, 2);
  await done();
});
test('a damaged price file starts over instead of blocking the overlay', async () => {
  const { path, done } = await setup(() => ({ total: 100, divine: 1 }));
  await writeFile(path, '{"version":1,');
  const table = new PairTable(path, 'Season', pool);
  await table.load();
  assert.equal(table.progress().known, 0);
  await done();
});
test('a clear favourite needs one live pair, equal chances use the limit', () => {
  const options = [by('Extra Chaos'), by('Mana Cost')], taken = [by('Exposure'), by('Rage on Hit')];
  const table = (value: (a: PoolMod, b: PoolMod) => number) => ({ pool, get: (a: PoolMod, b: PoolMod) => ({ at: 0, offers: 100, chaos: value(a, b) }) });
  assert.equal(livePairs(table((a, b) => a.short === 'Extra Chaos' && b.short === 'Rage on Hit' ? 250 : 25), taken, options, 3).length, 1);
  assert.equal(livePairs(table(() => 25), taken, options, 3).length, 3);
});
test('amounts read like prices', () => {
  assert.deepEqual([money(15, 25), money(24, 25), money(62, 25), money(75, 25), money(251, 25)], ['15c', '1 div', '2.5 div', '3 div', '10 div']);
});
test('Heart 27: strong prefixes are searched with every wanted suffix and then decide between suffixes', async () => {
  const { service, table, fill, sent, searches, clock, done } = await setup(() => ({ total: 100, divine: 1 }), 20, 0, { omen: async () => 60 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 20 });
  await fill('Extra Chaos', 'Extra Lightning', 6); await fill('Extra Lightning', 'Extra Cold', 12); await fill('Extra Chaos', 'Extra Cold', 3);
  const suffixes = pool.filter(m => m.side === 'suffix' && m.tier >= 2).length, value = (slot3: string) => expectedValue(table, [by('Extra Chaos'), by('Cooldown (Suffix)'), by(slot3)], 4, table.settledTriples(25));
  // Those come first, the others around the three valuable pairs after them.
  assert.deepEqual(table.tripleProgress(25), { known: 0, wanted: 3 * 36 });
  // The more valuable prefixes are completed first.
  const order: string[][] = [];
  for (let mods = table.next(25); mods; mods = table.next(25)) {
    order.push(mods.map(m => m.short));
    const speed = mods.includes(by('Attack Speed'));
    // One suffix alone known must not win over the others.
    if (order.length > suffixes && order.length <= 2 * suffixes) assert.equal(value('Attack Speed'), value('Max Cold Res'));
    await table.store(mods, { at: clock.now, offers: 100, chaos: 25 * (speed ? 14 : 6) });
  }
  assert.equal(order.length, 3 * 36);
  assert.ok(order.slice(0, suffixes).every(o => o.includes('Extra Cold')) && order.slice(suffixes, 2 * suffixes).every(o => o.includes('Extra Chaos')));
  // The Cooldown suffix rules out its prefix. Extra Lightning or Extra Cold is among three of the other 32 with this probability: 8 divine more with Attack Speed.
  assert.ok(Math.abs(value('Attack Speed') - value('Max Cold Res') - 8 * 25 * (1 - (30 * 29 * 28) / (32 * 31 * 30))) < 1e-6);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: [{ slot: 1, text: 'Gain 8% of Damage as Extra Chaos Damage' }, { slot: 2, text: '3% increased Cooldown Recovery Rate' }],
    options: ['+1% to Maximum Cold Resistance', '3% increased Attack Speed', '6% increased Stun Threshold'] });
  const tags = last(sent).tags;
  assert.deepEqual([tags.map(t => t.best), tags[1]!.most!.text, tags[1]!.needs!.at(-1)!.mods.includes('Extra Lightning'), searches.length], [[false, true, false], '14 div', true, 0]);
  // Valuable prices for three stay for twelve hours, those of pairs for four.
  clock.now += 5 * HOUR;
  assert.equal(table.next(25)!.length, 2);
  await done();
});
const heart28 = [{ slot: 1, text: 'Gain 11% of Damage as Extra Cold Damage' }, { slot: 2, text: '2% of Damage taken Recouped as Life' }, { slot: 3, text: '+1% to Maximum Lightning Resistance' }];
const fourth28 = ['Minions Revive 8% faster', '6% increased Skill Speed', 'Gain 12% of Damage as Extra Lightning Damage'];
test('Heart 28: both suffixes of a valuable Heart are checked, the better one sets the price', async () => {
  const run = async (pair: number, left = 20) => {
    const all = await setup(shorts => ({ total: 100, divine: !shorts.includes('Extra Lightning') ? 1 : shorts.includes('Life Recoup') ? pair + 3 : pair }), left);
    await all.fill('Extra Cold', 'Extra Lightning', pair); await all.fill('Extra Lightning', 'Max Lightning Res', 1.1); await all.fill('Extra Lightning', 'Life Recoup', 1);
    await all.service.handle({ type: 'options', id: 1, slot: 4, taken: heart28, options: fourth28 });
    await all.done();
    return { tag: last(all.sent).tags[2]!, header: last(all.sent).header, three: all.searches.filter(s => s.length === 3).map(s => s.at(-1)) };
  };
  const rich = await run(13);
  assert.deepEqual([rich.three, rich.header, rich.tag.best], [['Max Lightning Res', 'Life Recoup'], 'Reveal 4/4 · final price 16 div', true]);
  assert.equal(rich.tag.source, 'with Extra Cold + Life Recoup');
  // A cheap Heart: one look is enough. No search left: the table has to do.
  assert.deepEqual((await run(3)).three, ['Max Lightning Res']);
  assert.deepEqual([(await run(13, 0)).three, (await run(13, 0)).header], [[], 'Reveal 4/4 · search limit reached']);
});
test('a Heart that is worth most as it is gets advice from offers like it', async () => {
  const run = async (own: number | null, base = 1, three: number | null = null) => {
    const all = await setup((shorts, stats) => ['Extra Chaos', 'Crit Damage', 'Spell Crit'].every(s => shorts.includes(s)) ? { total: three === null ? 7 : 180, divine: three ?? 1.2 }
      : shorts.includes('Extra Chaos') && shorts.includes('Crit Damage') && stats.length === 2 ? { total: own === null ? 3 : 300, divine: own ?? 0 } : { total: 200, divine: 0.7 });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (all.table as any).pairs.set([a.key, b.key].sort().join('+'), { at: all.clock.now, offers: 100, chaos: 10 });
    await all.fill('Extra Chaos', 'Crit Damage', base); await all.fill('Extra Chaos', 'Spell Crit', 0.98);
    for (const option of ['Phys Recoup', 'Minion Revive', 'Mana Regen (Moving)']) await all.fill('Extra Chaos', option, 0.98);
    // 25 Dec 2026, 04:23: this Heart got neither "List at" nor "Reforge".
    await all.service.handle({ type: 'options', id: 1, slot: 4, taken: [{ slot: 1, text: 'Gain 7% of Damage as Extra Chaos Damage' }, { slot: 2, text: '10% increased Critical Damage Bonus' }, { slot: 3, text: '5% increased Critical Hit Chance for Spells' }],
      options: ['9% of Physical Damage prevented Recouped as Life', 'Minions Revive 10% faster', '27% increased Mana Regeneration Rate while moving'] });
    await all.done();
    const { tags, final } = last(all.sent), framed = tags.find(t => t.best)!;
    assert.equal(final, true);
    return { note: framed.note, title: framed.title, detail: framed.detail, source: framed.source, searches: all.searches };
  };
  // 26 Dec 2026, 04:41: 1 div with a limit of 1 div is a reforge.
  const cheap = await run(1);
  assert.deepEqual([cheap.note, cheap.title, cheap.source, cheap.detail], ['Reforge', '1 div', 'even without this mod', '300 offers without this mod']);
  // All three of its own modifiers first, the best two only when there are too few offers. No second look at an option that stays behind.
  assert.deepEqual([cheap.searches.length, cheap.searches.slice(-2)], [4, [['Extra Chaos', 'Crit Damage', 'Spell Crit'], ['Extra Chaos', 'Crit Damage']]]);
  // 04:43: the three together are worth 2 divines with 180 offers.
  const crit = await run(1, 1, 2);
  assert.deepEqual([crit.title, crit.detail, crit.searches.length], ['2 div', '180 offers without this mod', 3]);
  assert.match(crit.note!, /^List for/);
  assert.match((await run(2, 1.6)).note!, /^List for 50 c|^List for 2 div/);
  // Too few offers like it: the price table has to do.
  assert.match((await run(null, 1.6)).note!, /^List for 40 c$/);
  assert.equal((await run(null)).note, 'Reforge');
});
test('Heart 29: the Cooldown suffix gives up the Cooldown prefix', async () => {
  const { service, table, fill, sent, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  await fill('Skill Duration (Prefix)', 'Cooldown (Prefix)', 10);
  const taken = [{ slot: 1, text: '15% increased Skill Effect Duration' }, { slot: 2, text: '+1% to Maximum Lightning Resistance' }];
  await service.handle({ type: 'options', id: 1, slot: 3, taken, options: ['Minions have 3% increased Attack and Cast Speed', '3% increased Cooldown Recovery Rate', '1% increased Movement Speed'] });
  const { tags } = last(sent);
  assert.deepEqual(tags.map(t => t.most?.text === '10 div' && t.needs!.at(-1)!.mods.includes('Cooldown')), [true, false, true]);
  assert.deepEqual([tags[1]!.best, tags[1]!.chip], [false, 'Ø 10c']);
  const omen = (suffix: string) => omenValue(table, ['Skill Duration (Prefix)', 'Max Lightning Res', suffix].map(by), 25);
  assert.equal(omen('Cooldown (Suffix)').plain, 10);
  assert.ok(omen('Movement Speed').plain > 25);
  await done();
});
test('a short break before reveal 4 is announced, afterwards only the missing searches are made', async () => {
  let room = 2;
  const { service, fill, sent, searches, clock, done } = await setup((_, stats) => room-- > 0 ? { total: 100, divine: stats.length === 3 ? 14 : 12 } : new TradeError('RATE_LIMIT_WAIT', 'break', 90));
  await fill('Extra Chaos', 'Rage on Hit', 10);
  await service.handle({ type: 'options', id: 4, slot: 4, taken: heart17, options: fourth });
  const waiting = last(sent), made = searches.length;
  assert.deepEqual([waiting.lockedUntil, waiting.rest, waiting.resumes, waiting.tags[0]!.best], [clock.now + 90000, true, true, true]);
  room = 9; clock.now += 90000;
  await service.resume();
  const { header, lockedUntil, final } = last(sent);
  assert.deepEqual([header, lockedUntil, final], ['Reveal 4/4 · final price 14 div', undefined, true]);
  const key = (s: string[]) => [...s].sort().join('+'), before = searches.slice(0, made - 1).map(key);
  assert.ok(searches.length > made && searches.slice(made).every(s => !before.includes(key(s))));
  await done();
});
test('the server never stops: nothing due means the oldest price again, a lock only lasts as long as it is', async () => {
  let refused = false;
  const all = await setup(() => refused ? new TradeError('UPSTREAM_RATE_LIMIT', 'limit', 600) : { total: 100, divine: 1 });
  const server = onServer(all), { table, clock, searches, done } = all;
  let steps = 0;
  while (table.next(25) && steps++ < 2000) { assert.equal(await server.step(), PACE_MS); clock.now += PACE_MS; }
  const count = searches.length;
  assert.equal(await server.step(), PACE_MS);
  assert.equal(searches.length, count + 1);
  // Neither pace reaches the break of its own limit.
  assert.ok(Math.floor(CLOUDFLARE_SERVER.periodMs / PACE_MS) < CLOUDFLARE_SERVER.most && Math.floor(CLOUDFLARE.periodMs / CAREFUL_PACE_MS) < CLOUDFLARE.most);
  refused = true;
  assert.equal(await server.step(), 600000);
  refused = false;
  const trade = (all.service as any).service, { status } = trade;
  trade.status = async () => ({ ...await status(), refused: true });
  assert.equal(await server.step(), 2 * CAREFUL_PACE_MS * 0.98);
  // The pause shrinks again, but the first pace never comes back.
  for (let i = 0; i < 100; i++) { clock.now += PACE_MS; await server.step(); }
  assert.equal(await server.step(), CAREFUL_PACE_MS);
  assert.equal(await onServer(all).step(), CAREFUL_PACE_MS);
  await done();
});
test('a suffix that shares its stat with a prefix is searched without the prefix rolls', async () => {
  const asked: any[] = [];
  const { service, done } = await setup((_, stats) => { asked.push(...stats); return { total: 100, divine: 1 }; });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: [{ slot: 1, text: '25% increased Exposure Effect' }, { slot: 2, text: '6% increased Cooldown Recovery Rate' }, { slot: 3, text: 'Gain 1 Rage on Melee Hit' }], options: fourth });
  const cooldown = asked.filter(s => s.id === by('Cooldown (Suffix)').statId);
  assert.ok(cooldown.length > 0);
  for (const { min, max } of cooldown) assert.deepEqual([min, max], [5, 9]);
  asked.length = 0;
  await service.handle({ type: 'options', id: 2, slot: 4, taken: [{ slot: 1, text: '10% increased Cooldown Recovery Rate' }, ...heart17.slice(1)], options: fourth });
  for (const { min, max } of asked.filter(s => s.id === by('Cooldown (Prefix)').statId)) assert.deepEqual([min, max], [10, undefined]);
  await done();
});
test('reveal 4: a low live price does not hide a higher known one with another modifier', async () => {
  // A pause before the higher one is looked up: no final price and no advice from the table, but the countdown.
  const { service, fill, sent, done } = await setup((shorts, stats) => shorts.includes('Exposure') && shorts.includes('Extra Chaos') ? new TradeError('RATE_LIMIT_WAIT', 'wait', 60) : stats.length === 3 ? { total: 5, divine: 0 } : { total: 400, divine: 1 }, 0);
  (service as any).service.status = async () => ({ requestsLeft: { search: 0, fetch: 40 }, retryAfterSecondsByEndpoint: { search: 60 }, groups: {}, policies: {} });
  await fill('Extra Chaos', 'Rage on Hit', 20); await fill('Extra Chaos', 'Exposure', 6);
  for (const own of ['Exposure', 'Rage on Hit']) await fill('Mana Cost', own, 0.5);
  await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
  const { tags, header } = last(sent);
  assert.doesNotMatch(header, /final price/);
  assert.doesNotMatch(tags[0]!.note ?? '', /List|Reforge/);
  assert.deepEqual([tags[0]!.title, tags[0]!.source!.startsWith('with Exposure')], ['6+ div', true]);
  await done();
});
test('reveal 4: the header names the price of the framed option', async () => {
  const { service, fill, sent, done } = await setup(() => ({ total: 5, divine: 0 }), 20);
  // Both count as equal; Attack Speed (Rare) is dearer, but clashes with Spell Crit.
  await fill('Attack Speed (Rare)', 'Spell Crit', 4); await fill('Exposure', 'Spell Crit', 3.8);
  await service.handle({ type: 'options', id: 1, slot: 4, taken: [{ slot: 1, text: '12% increased Mana Cost Efficiency' }, { slot: 2, text: '8% increased Critical Hit Chance for Spells' }, { slot: 3, text: '6% increased Stun Threshold' }],
    options: ['8% increased Attack Speed while a Rare or Unique Enemy is in your Presence', '25% increased Exposure Effect', 'Minions Revive 10% faster'] });
  const { header, tags } = last(sent), framed = tags.find(t => t.best)!;
  assert.deepEqual([tags[1]!.best, header], [true, `Reveal 4/4 · final price ${framed.title.replace('+', '')}`]);
  await done();
});
test('a reveal that is left while the quota is asked for costs no further search', async () => {
  const { service, fill, searches, done } = await setup((_, stats) => ({ total: 100, divine: stats.length === 3 ? 18 : 10 }));
  for (const own of ['Exposure', 'Stun Threshold', 'Rage on Hit']) for (const option of ['Extra Chaos', 'Mana Cost', 'Minion Revive']) await fill(option, own, option === 'Extra Chaos' && own === 'Rage on Hit' ? 9 : 1);
  const trade = (service as any).service, status = trade.status;
  // The question before the second look at three modifiers.
  trade.status = async () => { if (searches.length === 2) await service.handle({ type: 'done' }); return status(); };
  await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
  assert.equal(searches.length, 2);
  await done();
});
test('without an exchange rate there is no verdict on the omen', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 20, 0, { omen: async () => 5000 });
  await fill('Extra Chaos', 'Rage on Hit', 10);
  (service as any).rates = async () => null;
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  const { tags: [tag] } = last(sent);
  assert.deepEqual([tag!.title, tag!.best, tag!.note], ['Worth it?', false, 'some prices missing']);
  assert.match(tag!.detail, /costs \?$/);
  await done();
});
test('server and helper follow the limit for six hours that the trade site names, down and up again', async () => {
  const { table, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  let limit = 600, next = 600;
  const status = () => ({ requestsLeft: { search: 20, fetch: 40 }, refused: true, groups: { search: 'p' }, policies: { p: [{ limit: 30, count: 1, periodMs: 300000, resetAt: 0 }, { limit, count: 1, periodMs: 6 * HOUR, resetAt: clock.now + HOUR }] } });
  // The answer to a search names the new limit.
  const trade = { status: async () => status(), search: async () => { limit = next; return { totalMatches: 0, listings: [] }; } } as any;
  const filler = (pace?: typeof helperPace) => new TableFiller(trade, async () => rates, new TableWork(table), 'Season', () => clock.now, pace), server = filler(), helper = filler(helperPace);
  const steps = async () => [await server.step(), await helper.step()];
  assert.deepEqual(await steps(), [CAREFUL_PACE_MS, 75000]);
  next = 300;
  const [slow, half] = await steps();
  // All day long the server stays below the share at which it would stop, the helper takes less than half.
  assert.ok(6 * HOUR / slow! < 0.95 * 300 && 6 * HOUR / slow! > 0.9 * 300 && half === 150000);
  next = 600;
  assert.deepEqual(await steps(), [CAREFUL_PACE_MS, 75000]);
  // More room never makes them faster than the short limits allow, and without a known limit they keep to those.
  next = 6000;
  assert.deepEqual(await steps(), [CAREFUL_PACE_MS, 75000]);
  assert.deepEqual([serverPace, helperPace].map(pace => pace({ groups: {}, policies: {}, refused: true })), [CAREFUL_PACE_MS, 75000]);
  await done();
});
test('with one search left in the six hours the server still probes', async () => {
  const { table, clock, searches, done } = await setup(() => ({ total: 100, divine: 1 }));
  const crowded = { requestsLeft: { search: 1, fetch: 40 }, groups: { search: 'p' }, policies: { p: [{ limit: 600, count: 596, periodMs: 6 * HOUR, resetAt: clock.now + HOUR }] } };
  let status: any = crowded;
  const filler = new TableFiller({ status: async () => status, search: async () => { searches.push([]); return { totalMatches: 0, listings: [] }; } } as any, async () => rates, new TableWork(table), 'Season', () => clock.now);
  await filler.step(); await filler.step();
  assert.equal(searches.length, 1);
  clock.now += 21 * 60000;
  await filler.step();
  assert.equal(searches.length, 2);
  // One left in a short window is kept, and nothing is searched at zero.
  clock.now += 21 * 60000;
  status = { ...crowded, policies: { p: [{ limit: 30, count: 26, periodMs: 300000, resetAt: clock.now + 60000 }] } };
  assert.equal(await filler.step(), 20000);
  status = { ...crowded, requestsLeft: { search: 0, fetch: 40 } };
  assert.equal(await filler.step(), 20000);
  assert.equal(searches.length, 2);
  await done();
});
test('a reroll while the prices are still loading uses the omen up', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 100, divine: 1 }), 20, 0, { omen: async () => 25 });
  for (const [option, divines] of [['Extra Chaos', 60], ['Extra Lightning', 60], ['Extra Fire', 40]] as const) await fill(option, 'Rage on Hit', divines);
  const set = (roll: number) => ['Minions Revive 10% faster', `${roll}% increased Mana Cost Efficiency`, `${roll + 13}% increased Exposure Effect`];
  const advise = async () => { await service.handle({ type: 'omen', id: 1, taken: heart17 }); assert.equal(last(sent).tags[0]!.title, 'Worth it'); };
  // The button is still taken for seen: the options alone have to tell.
  const read = (options: string[]) => service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options, reroll: true });
  await advise();
  const first = read(set(12));
  await service.handle({ type: 'busy' }); await first;
  await read(set(11));
  assert.deepEqual([last(sent).reroll, last(sent).tags.filter(t => t.best).length], [undefined, 1]);
  // The same set, with one option read differently: the reroll is still there.
  await advise();
  await read(['Minions Rev', ...set(12).slice(1)]);
  await read(set(12));
  assert.equal(last(sent).reroll, true);
  await done();
});
test('a price nobody can convert keeps the old one and rests for an hour', async () => {
  const { table, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 }));
  await fill('Extra Chaos', 'Rage on Hit', 9);
  clock.now += 5 * HOUR;
  const mods = [by('Extra Chaos'), by('Rage on Hit')], names = () => table.next(25)!.map(m => m.short).sort().join();
  await table.store(mods, { at: clock.now, offers: 50, chaos: undefined });
  assert.equal(table.get(mods[0]!, mods[1]!)?.chaos, 225);
  const missing = table.next(25)!, before = names();
  await table.store(missing, { at: clock.now, offers: 50, chaos: undefined });
  assert.equal(table.get(missing[0]!, missing[1]!), undefined);
  assert.notEqual(names(), before);
  clock.now += HOUR + 1;
  assert.equal(names(), before);
  await done();
});
test('reveal 3 goes on after a pause without paying twice', async () => {
  let locked = false;
  const { service, sent, fill, searches, clock, done } = await setup(() => locked ? new TradeError('RATE_LIMIT_WAIT', 'wait', 30) : { total: 47, divine: 13 });
  let left = 9;
  (service as any).service.status = async () => ({ requestsLeft: { search: left, fetch: 40 }, groups: {}, policies: {} });
  await fill('Extra Chaos', 'Rage on Hit', 9);
  const ask = () => service.handle({ type: 'options', id: 1, slot: 3, taken: heart21.slice(0, 2), options: third21 });
  const search = (service as any).service.search;
  (service as any).service.search = async (...args: unknown[]) => { locked = searches.length === 1; if (!locked) left--; return search(...args); };
  await ask();
  assert.deepEqual([searches.length, last(sent).resumes, left], [2, true, 8]);
  // Two are missing and five stay for the last reveal; asking for all three again would need one more.
  left = 7; clock.now += 31000;
  await service.resume();
  assert.deepEqual([searches.length, last(sent).header, last(sent).tags.every(t => t.title === '13 div')], [4, 'Reveal 3/4', true]);
  assert.ok(last(sent).tags.every(t => /47 offers$/.test(t.detail)));
  await done();
});
test('no reroll while an option could not be read', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 100, divine: 0.4 }), 20, 0, { omen: async () => 25 });
  for (const [option, divines] of [['Extra Chaos', 60], ['Extra Lightning', 60], ['Extra Fire', 40]] as const) await fill(option, 'Rage on Hit', divines);
  await service.handle({ type: 'omen', id: 1, taken: heart17 });
  const read = (third: string) => service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: ['Minions Revive 10% faster', '12% increased Mana Cost Efficiency', third], reroll: true });
  await read('Gxin 12 of Dmg as Extr Chxos');
  assert.equal(last(sent).reroll, undefined);
  // Read again and worth little after all: now the reroll is right.
  await read('20% increased Culling Strike Threshold');
  assert.equal(last(sent).reroll, true);
  await done();
});
test('reveal 4 knows prices for three modifiers from the table', async () => {
  const taken = [{ slot: 1, text: 'Gain 9% of Damage as Extra Chaos Damage' }, { slot: 2, text: 'Gain 1 Rage on Melee Hit' }, { slot: 3, text: '6% increased Stun Threshold' }];
  const options = ['Gain 9% of Damage as Extra Lightning Damage', '12% increased Mana Cost Efficiency', 'Minions Revive 10% faster'];
  for (const [total, title, detail] of [[8, '12 div', /^with Extra Chaos \+ Rage on Hit · price 1 min old/], [60, '4 div', /^with Extra Chaos \+ Rage on Hit · 60 offers/]] as const) {
    const { service, sent, table, clock, fill, done } = await setup((_, stats) => stats.length === 3 ? { total, divine: 4 } : { total: 60, divine: 3 });
    await fill('Extra Chaos', 'Rage on Hit', 3); await fill('Extra Lightning', 'Rage on Hit', 1); await fill('Extra Chaos', 'Extra Lightning', 2);
    await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 300 });
    await service.handle({ type: 'options', id: 2, slot: 4, taken, options });
    const [tag] = last(sent).tags;
    // Too few offers with these rolls leave the price of any roll; a live price replaces it.
    assert.deepEqual([tag!.title.replace('+', ''), tag!.best], [title, true]);
    assert.match(`${tag!.source} · ${tag!.detail}`, detail);
    await done();
  }
});
test('offers nobody can convert are no reason to reforge', async () => {
  const { service, sent, done } = await setup(() => ({ total: 30, divine: 5 }));
  const trade = (service as any).service, search = trade.search;
  trade.search = async (...args: unknown[]) => { const found = await search(...args); for (const l of found.listings.slice(5)) l.price = { amount: 1, currency: 'odd' }; return found; };
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: fourth });
  assert.ok(last(sent).tags.every(t => !/Reforge/.test(t.note ?? '') && t.detail !== 'no live market price'));
  await done();
});
test('a cheap Heart is offered below an equal one as well', () => {
  const ask = (value: number, rivals: number[]) => (listingPrice(value, 100, [], rivals.map(chaos => ({ chaos, rolls: [] })), 0.25) as { amount: number }).amount;
  assert.deepEqual([ask(30, []), ask(30, [30]), ask(35, [35]), ask(60, [60])], [30, 30, 30, 55]);
});
test('the option to take is never called a bad fit, nor a best fit when it clashes', () => {
  // 26 Dec 2026: Crit Damage had the highest average in spite of a minion modifier and showed "bad fit" on the green frame.
  const average = { now: { chaos: 10, open: false }, chance: () => 0.3, steps: () => [null, null, null] };
  const values = ['Spell Crit', 'Life Regen', 'Crit Damage'].map((n, i) => ({ mod: by(n), chaos: [19, 19, 21][i]!, detail: '', reliable: true, average })) as unknown as Parameters<typeof toTags>[0];
  const shown = (reason: 'fit' | 'chance' | 'hope' | '') => toTags(values, 25, { index: 2, reason }, [by('Minion Speed')]).map(t => [t.chip, t.warn]);
  assert.deepEqual(shown(''), [['Ø 19c · bad fit', true], ['Ø 19c', false], ['Ø 21c', false]]);
  assert.deepEqual([shown('fit')[2], shown('hope')[2], shown('chance')[2]], [['Ø 21c', false], ['Ø 21c', false], ['Ø 21c · best chance', false]]);
});
test('a bad fit loses to an option that is nearly as good, in every reveal', () => {
  // 26 Dec 2026, 01:13: Armour and Spell Crit taken, the minions had 20c on average, the others 19c, all three the same chance.
  const pick = (values: number[], percents = [18, 18, 18], names = ['ES to Ailment', 'Life Recoup', 'Minion Speed'], slot = 3) =>
    choose({ pool, get: () => undefined }, names.map((n, i) => ({ mod: by(n), chaos: values[i]!, shown: money(values[i]!, 25), chance: percents[i]! })), ['Armour', 'Spell Crit'].map(by), slot, null);
  const won = pick([19, 19, 20]);
  assert.ok(won.index < 2);
  assert.equal(won.reason, 'fit');
  // The higher one of the others, only within a tenth and only with the same chance.
  assert.deepEqual([pick([18.4, 19.4, 20]).index, pick([19.4, 18.4, 20]).index], [1, 0]);
  assert.deepEqual(pick([17, 17, 20]), { index: 2, reason: '' });
  assert.deepEqual(pick([19, 19, 20], [17, 17, 18]), { index: 2, reason: '' });
  assert.equal(pick([19, 19, 20], [17, 18, 18]).index, 1);
  // Nothing better to take, or the best one is no bad fit: the highest number wins as before.
  assert.deepEqual(pick([19, 19, 20], undefined, ['Minion Res', 'Minion Revive', 'Minion Speed']), { index: 2, reason: '' });
  assert.deepEqual(pick([20, 19, 19]), { index: 0, reason: '' });
  // Final prices have no chance beside them.
  const final = (values: number[]) => pick(values, [], undefined, 4);
  assert.deepEqual([final([18.4, 19.4, 20]), final([17, 17, 20])], [{ index: 1, reason: 'fit' }, { index: 2, reason: '' }]);
});
test('reveal 4: the highest price on the screen gets the frame, even when it is close', () => {
  // 2 Jan 2027: Extra Lightning for 39 divines had the frame as a "close call", Extra Fire stood below it with 40.
  const table = { pool, get: (a: { short: string }) => ({ at: 0, offers: 100, chaos: a.short === 'Extra Lightning' ? 400 : 200 }) };
  const pick = (divines: number[]) => choose(table, ['Extra Lightning', 'Extra Fire', 'Minion Regen'].map((n, i) => ({ mod: by(n), chaos: divines[i]! * 18, shown: money(divines[i]! * 18, 18) })), [by('Extra Cold')], 4, null);
  assert.deepEqual(pick([39, 40, 1]), { index: 1, reason: '' });
  // The same number: the other rules decide, here the dearer modifier.
  assert.equal(pick([39.8, 40.1, 1]).index, 0);
});
const rich4 = [{ slot: 1, text: 'Gain 9% of Damage as Extra Chaos Damage' }, { slot: 2, text: 'Gain 1 Rage on Melee Hit' }, { slot: 3, text: '6% increased Stun Threshold' }];
test('reveal 4 looks first at three modifiers whose table price leads', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((_, stats) => ({ total: 60, divine: stats.length === 3 ? 11 : 3 }));
  await fill('Extra Chaos', 'Extra Lightning', 1.5); await fill('Rage on Hit', 'Extra Lightning', 1.5);
  for (const option of ['Extra Fire', 'Extra Cold']) for (const partner of ['Extra Chaos', 'Rage on Hit']) await fill(option, partner, 3);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 300 });
  await service.handle({ type: 'options', id: 2, slot: 4, taken: rich4, options: ['Lightning', 'Fire', 'Cold'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  const [tag] = last(sent).tags;
  assert.deepEqual([tag!.title, tag!.best], ['11 div', true]);
  assert.match(tag!.note!, /^List for 11 div/);
  assert.equal(searches[0]!.length, 3);
  assert.ok(searches.length <= 5);
  await done();
});
test('reveal 4 does not repeat a search of reveal 3 that found no price', async () => {
  const { service, fill, searches, done } = await setup((_, stats) => stats.length === 3 ? { total: 8, divine: 14 } : { total: 60, divine: 9 });
  await fill('Extra Chaos', 'Rage on Hit', 9);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: heart21.slice(0, 2), options: third21 });
  assert.equal(searches.length, 3);
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart21, options: junk });
  assert.equal(searches.length, 7);
  await done();
});
test('no final price while an option of reveal 4 could not be read', async () => {
  const { service, sent, done } = await setup(() => ({ total: 60, divine: 1 }));
  await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: [fourth[0]!, fourth[1]!, 'Gxin 12 of Dmg'] });
  assert.equal(last(sent).header, 'Reveal 4/4 · not all read');
  await done();
});
test('a valuable Heart is checked with the three modifiers the table prices highest', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => ({ total: 60, divine: stats.length < 3 ? 3 : shorts.includes('Stun Threshold') && shorts.includes('Extra Lightning') ? 6 : 3.2 }));
  await fill('Extra Chaos', 'Rage on Hit', 3); await fill('Extra Chaos', 'Extra Lightning', 2.5); await fill('Rage on Hit', 'Extra Lightning', 1);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Stun Threshold')], { at: clock.now, offers: 60, chaos: 150 });
  await service.handle({ type: 'options', id: 2, slot: 4, taken: rich4, options: ['Gain 9% of Damage as Extra Lightning Damage', '12% increased Mana Cost Efficiency', 'Minions Revive 10% faster'] });
  const [tag] = last(sent).tags;
  assert.deepEqual([tag!.title, tag!.best], ['6 div', true]);
  assert.match(tag!.note!, /^List for 6 div/);
  assert.equal(searches.length, 5);
  await done();
});
test('no advice while a modifier already taken is unknown', async () => {
  const { service, sent, searches, fill, done } = await setup(() => ({ total: 60, divine: 0.4 }), 20, 0, { omen: async () => 5 });
  for (const [option, divines] of [['Extra Lightning', 30], ['Extra Fire', 20]] as const) await fill(option, 'Rage on Hit', divines);
  // Confirmed before it was read: its text is empty.
  const taken = [{ slot: 1, text: '' }, ...rich4.slice(1)], options = ['12% increased Mana Cost Efficiency', 'Minions Revive 10% faster', '20% increased Culling Strike Threshold'];
  await service.handle({ type: 'omen', id: 1, taken });
  assert.deepEqual([last(sent).tags[0]!.title, last(sent).tags[0]!.detail, last(sent).tags[0]!.best, searches.length], ['Worth it?', 'one of your mods was not read', false, 0]);
  await service.handle({ type: 'options', id: 2, slot: 4, taken, options });
  const { header, tags, reroll } = last(sent);
  assert.deepEqual([header, reroll], ['Reveal 4/4 · not all read', undefined]);
  assert.ok(tags.every(t => t.title.endsWith('+') && !/Reforge|List/.test(t.note ?? '')));
  await done();
});
test('a valuable Heart: the best pair and the leading three are both checked, one of them when few searches are left', async () => {
  const run = async (budget: number, again = budget) => {
    const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => ({ total: 60, divine: stats.length < 3 ? 9 : shorts.includes('Extra Lightning') ? shorts.includes('Stun Threshold') ? 10 : 45 : shorts.includes('Extra Cold') ? 14 : 9 }), budget);
    await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Chaos', 'Extra Lightning', 5); await fill('Extra Chaos', 'Extra Cold', 5);
    await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Stun Threshold')], { at: clock.now, offers: 60, chaos: 300 });
    await service.handle({ type: 'options', id: 2, slot: 4, taken: rich4, options: ['Gain 9% of Damage as Extra Lightning Damage', 'Gain 9% of Damage as Extra Cold Damage', '12% increased Mana Cost Efficiency'] });
    if (again !== budget) {
      // Read again with nothing left: what is known costs nothing.
      (service as any).service.status = async () => ({ requestsLeft: { search: again, fetch: 40 }, groups: {}, policies: {} });
      await service.handle({ type: 'options', id: 3, slot: 4, taken: rich4, options: ['Gain 9% of Damage as Extra Lightning Damage', 'Gain 9% of Damage as Extra Cold Damage', '12% increased Mana Cost Efficiency'] });
    }
    await done();
    return [last(sent).tags.find(t => t.best)!.title, searches.length];
  };
  assert.deepEqual(await run(20), ['45 div', 5]);
  assert.deepEqual(await run(20, 0), ['45 div', 5]);
  // Few left: what leads in the table goes first, and with too few the table alone has to do.
  assert.deepEqual(await run(5), ['10 div', 1]);
  assert.deepEqual(await run(4), ['12+ div', 0]);
});
test('reveal 3: what the last reveal can add comes on top of a high live price', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 60, divine: 6 }));
  await fill('Extra Chaos', 'Rage on Hit', 3); await fill('Extra Chaos', 'Extra Lightning', 20);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: rich4.slice(0, 2), options: third21 });
  for (const { title, chip } of last(sent).tags) {
    assert.equal(title, '6 div');
    assert.ok(Number(/^Ø ([\d.]+)/.exec(chip!)![1]) > 6, chip);
  }
  await done();
});
test('reveal 3: the average is worked out anew from a live price below it', async () => {
  const { service, sent, fill, done } = await setup(() => ({ total: 60, divine: 7 }));
  await fill('Extra Chaos', 'Rage on Hit', 3); await fill('Extra Chaos', 'Extra Lightning', 60);
  await service.handle({ type: 'options', id: 1, slot: 3, taken: rich4.slice(0, 2), options: third21 });
  // Before the search 8.2 div: at least 3, and 60 with one of the 33 prefixes left.
  for (const { title, chip } of last(sent).tags) assert.deepEqual([title, chip!.split(' · ')[0]], ['7 div', 'Ø 12 div']);
  await done();
});
test('reveal 4: three leading modifiers cost no other option its search', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => ({ total: 60, divine: stats.length > 2 ? 3.5 : shorts.includes('Extra Fire') ? 6 : 3 }));
  await fill('Extra Chaos', 'Extra Lightning', 3); await fill('Rage on Hit', 'Extra Lightning', 0.5); await fill('Extra Chaos', 'Extra Cold', 2.8); await fill('Extra Chaos', 'Extra Fire', 2.6);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 125 });
  await service.handle({ type: 'options', id: 2, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.deepEqual(last(sent).tags.map(t => [t.title, t.best]), [['3.5 div', false], ['3 div', false], ['6 div', true]]);
  assert.equal(new Set(searches.map(s => [...s].sort().join())).size, searches.length);
  await done();
});
test('reveal 4 read again without searches left: a known answer for three modifiers still counts', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => ({ total: 60, divine: shorts.includes('Extra Cold') ? stats.length > 2 ? 12 : 5 : 3 }));
  await fill('Extra Chaos', 'Extra Lightning', 3); await fill('Extra Chaos', 'Extra Cold', 2.8);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 125 });
  const ask = (id: number) => service.handle({ type: 'options', id, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  await ask(1);
  const before = searches.length, trade = (service as any).service, status = trade.status;
  assert.equal(last(sent).tags[1]!.title, '12 div');
  trade.status = async () => ({ ...await status(), requestsLeft: { search: 0, fetch: 40 } });
  await ask(2);
  assert.deepEqual([last(sent).tags[1]!.title, searches.length], ['12 div', before]);
  await done();
});
test('a warning that is over does not mean that the Well was left, and a promised search is known', async () => {
  let refuse = true;
  const { service, sent, clock, fill, done } = await setup(() => refuse ? new TradeError('UPSTREAM_RATE_LIMIT', 'paused', 300) : { total: 60, divine: 3 }, 3);
  const notices = () => sent.filter(m => m.type === 'notice') as any[], trade = (service as any).service, status = trade.status;
  const paused = async () => ({ ...await status(), retryAfterSecondsByEndpoint: { search: 60 } });
  trade.status = paused; await service.notice(true);
  assert.ok(notices().at(-1).lockedUntil);
  trade.status = async () => ({ ...await status(), requestsLeft: { search: 20, fetch: 40 } });
  await service.notice(true);
  assert.equal(notices().pop().away, undefined);
  trade.status = paused; await service.notice(true); await service.notice(false);
  assert.equal(notices().pop().away, true);
  await fill('Extra Chaos', 'Extra Cold', 2.8);
  trade.status = async () => ({ ...await status(), requestsLeft: { search: 20, fetch: 40 } });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.equal(service.waiting, true);
  refuse = false; clock.now += 301000; await service.resume();
  assert.equal(service.waiting, false);
  await done();
});
test('reveal 4: a table price left in front by lower live prices is looked up too', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => ({ total: 60, divine: shorts.includes('Extra Cold') ? stats.length > 2 ? 12.8 : 12 : 16 }));
  await fill('Extra Chaos', 'Extra Cold', 20); await fill('Extra Chaos', 'Extra Lightning', 18);
  await table.store([by('Extra Chaos'), by('Extra Cold'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 490 });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.deepEqual(last(sent).tags.slice(0, 2).map(t => [t.title, t.best]), [['16 div', true], ['13 div', false]]);
  assert.equal(new Set(searches.map(s => [...s].sort().join())).size, searches.length);
  await done();
});
test('a live price of three modifiers below the table price of two of them counts at reveal 3 and for the omen', async () => {
  const { service, sent, table, clock, fill, done } = await setup(shorts => ({ total: 60, divine: shorts.includes('Extra Lightning') ? 8.5 : 3 }), 20, 0, { omen: async () => 5 });
  for (const own of ['Extra Chaos', 'Rage on Hit', 'Stun Threshold']) for (const mod of pool) if (mod.side === 'prefix' && mod.statId !== by(own).statId) await table.set(mod, by(own), { at: clock.now, offers: 100, chaos: 20 });
  for (const mods of table.triples(25)) await table.store(mods, { at: clock.now, offers: 60, chaos: 20 });
  await fill('Extra Chaos', 'Rage on Hit', 9); await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 212 });
  await service.handle({ type: 'options', id: 1, slot: 3, taken: rich4.slice(0, 2), options: third21 });
  // One of 33 prefixes is worth 8.5 div: 3 + 5.5 × 3/33.
  for (const tag of last(sent).tags) assert.match(read(tag), /^3 div → 8.5 div \| Ø 3.5 div( · .*)? \| b91% g9% \| g 8.5 div Extra Lightning$/);
  await service.handle({ type: 'omen', id: 2, taken: [...rich4.slice(0, 2), { slot: 3, text: third21[0]! }] });
  assert.equal(last(sent).tags[0]!.title, 'Worth it');
  await done();
});
test('reveal 4: too few offers for the leading set do not end the look at the next one', async () => {
  const { service, sent, table, clock, fill, done } = await setup((shorts, stats) => shorts.includes('Extra Lightning') && stats.length > 2 ? { total: 12, divine: 1 }
    : { total: 60, divine: shorts.includes('Extra Cold') && shorts.includes('Rage on Hit') && stats.length > 2 ? 28 : 5 });
  await fill('Extra Chaos', 'Extra Lightning', 12); await fill('Extra Chaos', 'Extra Cold', 11); await fill('Extra Chaos', 'Extra Fire', 10);
  for (const [mod, chaos] of [['Extra Lightning', 500], ['Extra Cold', 450]] as const) await table.store([by('Extra Chaos'), by(mod), by('Rage on Hit')], { at: clock.now, offers: 60, chaos });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.deepEqual([last(sent).tags[1]!.title, last(sent).tags[1]!.best], ['28 div', true]);
  await done();
});
test('reveal 4: too few offers for one third modifier leave the search to the other one', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup((shorts, stats) => stats.length < 3 ? { total: 60, divine: 4 } : shorts.includes('Rage on Hit') ? { total: 12, divine: 1 } : { total: 60, divine: 8 });
  await fill('Extra Chaos', 'Extra Lightning', 4); await fill('Rage on Hit', 'Extra Lightning', 3);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Rage on Hit')], { at: clock.now, offers: 60, chaos: 300 });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: rich4, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.ok(searches.some(s => s.length === 3 && s.includes('Extra Lightning') && s.includes('Stun Threshold')));
  await done();
});
test('reveal 3 read again: too few offers now drop the live price from before', async () => {
  let few = false;
  const fire = (shorts: string[]) => shorts.some(s => /Extra (Fire|Cold|Lightning)/.test(s));
  const { service, sent, clock, fill, done } = await setup((shorts, stats) => fire(shorts) || stats.length < 3 ? { total: 60, divine: 2 } : { total: few ? 19 : 60, divine: 8 });
  await fill('Extra Chaos', 'Rage on Hit', 3);
  const third = { type: 'options' as const, slot: 3, taken: rich4.slice(0, 2), options: third21 };
  await service.handle({ ...third, id: 1 });
  assert.equal(last(sent).tags[0]!.title, '8 div');
  clock.now += 11 * 60000; few = true;
  await service.handle({ ...third, id: 2 });
  await service.handle({ type: 'options', id: 3, slot: 4, taken: [...rich4.slice(0, 2), { slot: 3, text: third21[0]! }], options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.ok(last(sent).tags.every(t => t.title !== '8 div'), JSON.stringify(last(sent).tags));
  await done();
});
test('a valuable Heart: an option is searched with the two modifiers the table prices highest with it', async () => {
  const { service, sent, table, clock, searches, fill, done } = await setup(shorts => ({ total: 60, divine: shorts.length < 3 ? 5 : shorts.includes('Extra Lightning') && shorts.includes('Attack Speed') ? 20 : 12 }));
  await fill('Extra Chaos', 'Rage on Hit', 9); await fill('Extra Chaos', 'Attack Speed', 6); await fill('Extra Lightning', 'Extra Chaos', 5);
  await table.store([by('Extra Chaos'), by('Extra Lightning'), by('Attack Speed')], { at: clock.now, offers: 60, chaos: 275 });
  const speed = '4% increased Attack Speed', taken = [...rich4.slice(0, 2), { slot: 3, text: speed }];
  await service.handle({ type: 'options', id: 1, slot: 3, taken: rich4.slice(0, 2), options: [speed, third21[0]!, third21[1]!] });
  searches.length = 0;
  await service.handle({ type: 'options', id: 2, slot: 4, taken, options: ['Lightning', 'Cold', 'Fire'].map(e => `Gain 9% of Damage as Extra ${e} Damage`) });
  assert.deepEqual([last(sent).tags[0]!.title, last(sent).tags[0]!.best, searches.length], ['20 div', true, 3]);
  await done();
});
test('high rolls alone are no reason against a Reforge, dearer offers with such rolls are', async () => {
  const run = async ({ total = 841, chaos = 10, limit = 1, synergy = false, sample = false, room = 20, evasion = 56, third = '10% increased Slowing Potency of Debuffs on You' } = {}) => {
    const { service, table, sent, clock, done, searches } = await setup(() => ({ total, divine: chaos / 25 }), room, 0, { reforgeUpTo: () => limit });
    try {
      const pair = [by('Evasion'), by('Cooldown (Suffix)')];
      const rolls = pair.slice().sort((a, b) => a.key < b.key ? -1 : 1).map(m => m === pair[0] ? evasion : 3);
      await table.store(pair, { at: clock.now, offers: 806, chaos: 11.8,
        ...(sample ? { sample: [{ chaos: 32, rolls }, { chaos: 34, rolls }] } : {}) });
      await table.set(by('Evasion'), by('Slowing Potency'), { at: clock.now, offers: 155, chaos: 10 });
      const taken = [synergy ? 'Minions Revive 10% faster' : '15% chance when a Charm is used to use another Charm without consuming Charges',
        '3% increased Cooldown Recovery Rate', synergy ? 'Minions have 12% increased Critical Hit Chance' : third].map((text, i) => ({ slot: i + 1, text }));
      const options = [`${evasion}% increased Evasion Rating from Equipped Body Armour`, '2.25% to Thorns Critical Hit Chance', '6% chance to Aggravate Bleeding on targets you Hit with Attacks'];
      await service.handle({ type: 'options', slot: 4, id: 1, taken, options });
      const winner = last(sent).tags.find(tag => tag.best)!;
      return { note: winner.note, title: winner.title, detail: winner.detail, reforge: !!winner.reforge, searches: searches.length };
    } finally { await done(); }
  };
  assert.deepEqual(await run(), { note: 'Reforge', title: '10c', detail: '841 offers', reforge: true, searches: 1 });
  for (const doubt of [{ total: 30 }, { synergy: true }, { chaos: 15 }, { chaos: 20 }, { limit: 0.5 }]) assert.equal((await run(doubt)).note, 'Reforge', JSON.stringify(doubt));
  const dear = await run({ sample: true });
  assert.deepEqual([dear.title, dear.detail, dear.note], ['1.3 div', 'equal rolls', 'List for 30 c']);
  const limited = await run({ room: 0 });
  assert.equal(limited.searches, 0);
  assert.equal(limited.reforge, true);
});

test('high rolls that the live price was asked with need no second look', async () => {
  // Three of the four in the comparison: 30 offers say enough. One pair leaves two high rolls out.
  const run = async (three: boolean) => {
    const { service, table, sent, clock, searches, done } = await setup((_, stats) => stats.length === 3 ? { total: three ? 30 : 3, divine: 1 } : { total: 100, divine: 1 });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 1000, chaos: 12 });
    await table.store(['Skill Speed', 'Slowing Potency', 'Spell Crit'].map(by), { at: clock.now, offers: 30, chaos: 20 });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['8% increased Skill Speed', '10% increased Slowing Potency of Debuffs on You', '8% increased Critical Hit Chance for Spells'].map((text, i) => ({ slot: i + 1, text })),
      options: ['15% increased Skill Effect Duration', '19% increased Damage while your Companion is in your Presence', '8% increased speed of Recoup Effects'] });
    await done();
    return [last(sent).tags.find(t => t.best)!.note, Math.max(...searches.map(s => s.length))];
  };
  assert.deepEqual(await run(true), ['Reforge', 3]);
  assert.equal((await run(false))[0], 'Reforge');
});
test('one search is enough for a Heart that is reforging material by every price', async () => {
  // divines: what the live search brings. table: what the table knows of all pairs with the taken modifiers.
  const run = async ({ divines = 0.6, table: known = 0.6, missing = false, days = 0, limit = 1, unread = false, three = divines, offers = 84 } = {}) => {
    const { service, table, sent, searches, clock, done } = await setup(shorts => shorts.length === 3 ? { total: offers, divine: three } : { total: 84, divine: divines }, 20, 0, { reforgeUpTo: () => limit });
    const taken = [by('Exposure'), by('Stun Threshold'), by('Rage on Hit')], options = [by('Extra Chaos'), by('Mana Cost'), by('Minion Revive')];
    const pairs = taken.flatMap((a, i) => [...taken.slice(i + 1), ...options].map(b => [a, b] as const)).filter(([a, b]) => table.isWanted(a, b));
    assert.ok(pairs.length >= 3);
    for (const [i, [a, b]] of pairs.entries()) if (!missing || i) await table.set(a, b, { at: clock.now - days * 24 * HOUR, offers: 100, chaos: known * 25 });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: unread ? [fourth[0]!, fourth[1]!, '???'] : fourth });
    const { header, tags } = last(sent);
    await done();
    return { searches: searches.length, first: searches[0]!.length, header, note: tags.find(t => t.best)?.note };
  };
  const cheap = await run();
  assert.deepEqual([cheap.searches, cheap.first, cheap.header], [1, 2, 'Reveal 4/4 · final price 15c']);
  assert.match(cheap.note!, /^Reforge/);
  // The market pays more for these rolls, the table lacks a price or has an old one, or the player lists everything.
  assert.ok((await run({ divines: 3 })).searches > 1);
  assert.ok((await run({ missing: true })).searches > 1);
  assert.ok((await run({ days: 5 })).searches > 1);
  assert.ok((await run({ limit: 0.2 })).searches > 1);
  assert.ok((await run({ unread: true })).searches > 1);
  // Another limit counts in both directions.
  assert.equal((await run({ table: 2, divines: 2, limit: 2.8 })).searches, 1);
  // Close to the limit a third modifier decides: Lightning + Armour was 1 divine, with Movement Speed 3.
  const close = await run({ divines: 1, table: 1, three: 3 });
  assert.ok(close.searches > 1);
  assert.match(close.header, /final price 3 div/);
  // Hardly anybody sells three such modifiers together: that costs no search.
  assert.equal((await run({ offers: 4 })).searches, 1);
  // The live price is even lower than the table's, and that one is little too: two witnesses for a cheap Heart.
  const alone = await run({ table: 0.6, divines: 0.2 });
  assert.deepEqual([alone.searches, alone.note], [1, 'Reforge']);
});
test('no search when the table alone makes every option a Reforge', async () => {
  // Heart of 26 Dec 2026, 06:17: a search and ten seconds of waiting for a price of 12c that the table knew.
  const lucky = ['17% chance for Lightning Damage with Hits to be Lucky', 'Damaging Ailments deal damage 4% faster', '2% increased Movement Speed'].map((text, i) => ({ slot: i + 1, text }));
  const cheap = ['8% chance to Aggravate Bleeding on targets you Hit with Attacks', 'Charms applied to you have 20% increased Effect', 'Recover 2% of maximum Life on Killing a Poisoned Enemy'];
  const run = async ({ options = cheap, price = 0.48, days = 0, limit = 1, reroll = false, missing = false, history = 0 } = {}) => {
    const all = await setup(() => ({ total: 100, divine: 0.5 }), 20, 0, { reforgeUpTo: () => limit, omen: async () => 0.1 }), { service, table, sent, searches, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - days * 24 * HOUR, offers: 1000, chaos: price * 25,
      ...(history ? { history: [{ at: clock.now - HOUR, offers: 100, chaos: history * 25 }] } : {}) });
    await all.fill('Extra Fire', 'Extra Chaos', 9);
    if (missing) (table as any).pairs.delete([by('Lucky Lightning').key, by('Movement Speed').key].sort().join('+'));
    if (reroll) await service.handle({ type: 'omen', id: 1, taken: lucky });
    const before = searches.length;
    await service.handle({ type: 'options', id: 2, slot: 4, taken: lucky, options, reroll });
    await done();
    const { header, final, tags } = last(sent);
    return { searches: searches.length - before, header, final, note: tags.find(t => t.best)?.note };
  };
  assert.deepEqual(await run(), { searches: 0, header: 'Reveal 4/4 · final price 12c', final: true, note: 'Reforge' });
  // An expensive modifier among the options, even if it is not the framed one: 1 divine at most became 2 and 5 with it.
  assert.ok((await run({ options: [cheap[0]!, cheap[1]!, 'Gain 13% of Damage as Extra Fire Damage'] })).searches > 0);
  // Near the limit, old or missing prices, a dearer quote not long ago, an option that was not read, or a limit of the player below the price.
  for (const doubt of [{ price: 0.7 }, { days: 5 }, { missing: true }, { history: 0.8 }, { options: [cheap[0]!, cheap[1]!, '???'] }, { limit: 0.5 }]) assert.ok((await run(doubt)).searches > 0, JSON.stringify(doubt));
  // While the omen's button is there, the reroll is decided as before.
  assert.ok((await run({ reroll: true })).searches > 0);
});
test('a cheap Heart with an expensive modifier is searched with three modifiers as well', async () => {
  const taken = ['12% increased Skill Effect Duration', 'Recover 2% of maximum Mana on Kill', '2% of Damage taken Recouped as Life'].map((text, i) => ({ slot: i + 1, text }));
  const options = ['8% chance to Aggravate Bleeding on targets you Hit with Attacks', 'Gain 11% of Damage as Extra Lightning Damage', "Regenerate 1.1% of maximum Life per Second if you've used a Life Flask in the past 10 seconds"];
  // expensive: what Extra Lightning brings with Extra Chaos. offers: for every pair. three: what the live search brings for three modifiers.
  const run = async ({ expensive = 18, offers = 589, three = 2, sellers = 86, left = 20, priced = false, mana = 15 } = {}) => {
    const { service, table, sent, searches, clock, done } = await setup(shorts => shorts.length === 3 ? { total: sellers, divine: three } : { total: offers, divine: 0.6 }, left);
    const all = [by('Skill Duration (Prefix)'), by('Mana on Kill'), by('Life Recoup'), by('Aggravate Bleeding'), by('Extra Lightning'), by('Life Flask Regen')];
    for (const [i, a] of all.entries()) for (const b of all.slice(i + 1)) if (table.isWanted(a, b)) await table.set(a, b, { at: clock.now, offers, chaos: 13 });
    await table.set(by('Extra Lightning'), by('Mana on Kill'), { at: clock.now, offers: 2114, chaos: mana });
    await table.set(by('Extra Lightning'), by('Extra Chaos'), { at: clock.now, offers: 1263, chaos: expensive * 25 });
    if (priced) for (const set of [['Skill Duration (Prefix)', 'Mana on Kill'], ['Skill Duration (Prefix)', 'Life Recoup'], ['Mana on Kill', 'Life Recoup']]) await table.store([by('Extra Lightning'), ...set.map(by)], { at: clock.now, offers: 4, chaos: null });
    await service.handle({ type: 'options', id: 1, slot: 4, taken, options });
    const { header, tags } = last(sent), index = tags.findIndex(t => t.best);
    await done();
    return { sets: searches.filter(s => s.length === 3).map(s => s.join(' + ')), count: searches.length, header, index, note: tags[index]!.note };
  };
  // The Heart of 26 Dec 2026: Reforge by the pair, 2 divine with Mana on Kill.
  const found = await run();
  assert.match(found.sets[0]!, /Extra Lightning/);
  assert.deepEqual([found.header, found.index, /^List for/.test(found.note!)], ['Reveal 4/4 · final price 2 div', 1, true]);
  // That day its pair with Mana on Kill stood at 23 chaos, too close to the limit to be material: two searches went to pairs, and none was left for the three.
  for (const left of [20, 5]) assert.equal((await run({ mana: 23, left })).header, 'Reveal 4/4 · final price 2 div');
  // The last search before the break goes to the three as well.
  assert.deepEqual([(await run({ left: 5 })).header, (await run({ left: 5 })).count], ['Reveal 4/4 · final price 2 div', 1]);
  // Cheap with three as well: that is the answer. Hardly anybody sells them: the two are searched after them.
  const cheap = await run({ three: 0.6 }), thin = await run({ sellers: 4 });
  assert.deepEqual([cheap, thin].map(r => [r.count, r.sets.length, /^Reforge/.test(r.note!)]), [[1, 1, true], [2, 1, true]]);
  // Nothing expensive in it, too few offers for two of them, or the table knows already: the two alone.
  for (const plain of [await run({ expensive: 4 }), await run({ offers: 150 }), await run({ priced: true })]) assert.deepEqual([plain.count, plain.sets.length, /^Reforge/.test(plain.note!)], [1, 0, true]);
});
test('few but dear offers for three wanted modifiers forbid a reforge and a low price', async () => {
  // The Heart of 26 Dec 2026: 6 offers with rolls like these from 18 divine, "Reforge" because its best pair was 1 divine.
  const run = async ({ asks = [18, 90, 95, 150, 150, 200], crit = '9% increased Critical Damage Bonus', limit = 1, omen = false, pair = 1, sample = undefined as number[] | undefined } = {}) => {
    const taken = ['56% increased Evasion Rating from Equipped Body Armour', crit, 'Recover 1% of maximum Life on Kill'].map((text, i) => ({ slot: i + 1, text }));
    const options = ['47% increased Ice Crystal Life', '58% increased Energy Shield from Equipped Body Armour', '7% of Physical Damage prevented Recouped as Life'];
    const { service, table, sent, searches, clock, done } = await setup(shorts => shorts.length === 3 ? { total: asks.length, divine: 0, asks } : { total: 132, divine: pair }, 20, 0, { reforgeUpTo: () => limit, omen: async () => 1 });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 600, chaos: pair > 1 && a === by('Energy Shield') && b === by('Evasion') ? pair * 25 : 12 });
    if (sample) await table.store([by('Energy Shield'), by('Evasion'), by('Crit Damage')], { at: clock.now, offers: asks.length, chaos: null, sample: sample.map(divine => ({ chaos: divine * 25, rolls: [50, 50, 8] })) });
    for (const prefix of ['Energy Shield', 'Extra Lightning', 'Extra Fire']) await table.set(by(prefix), by('Extra Chaos'), { at: clock.now, offers: 519, chaos: 150 });
    if (omen) for (const prefix of pool.filter(m => m.tier === 3 && m.side === 'prefix')) await table.set(prefix, by('Evasion'), { at: clock.now, offers: 600, chaos: 5000 });
    if (omen) await service.handle({ type: 'omen', id: 1, taken });
    await service.handle({ type: 'options', id: 2, slot: 4, taken, options, reroll: omen });
    await done();
    const { header, reroll, tags } = last(sent), index = tags.findIndex(t => t.best);
    return { header, reroll, index, title: tags[index]?.title, note: tags[index]?.note, detail: tags[index]?.detail, rivals: tags[index]?.rivals, first: searches[0]!.length };
  };
  assert.deepEqual(await run(), { header: 'Reveal 4/4 · final price 18 div', reroll: undefined, index: 1, title: '18 div', note: 'List for 18 div', detail: 'few alike', rivals: 'from 18 div', first: 3 });
  // One seller far below does not count as many, two sellers are too few, and prices near the limit are no reason to keep it.
  for (const asks of [[0.8, 90, 95], [90, 95], [3, 4, 5, 6], [18, 90].slice(0, 1), []]) assert.equal((await run({ asks })).note, 'Reforge', asks.join());
  // Nobody looks for the third one: high prices are only wishes.
  assert.equal((await run({ crit: '8% increased Flask Charges gained' })).note, 'Reforge');
  // The player's own limit counts.
  assert.equal((await run({ limit: 20 })).note, 'Reforge');
  // Above the limit the same: 2 divine by the pair, those like it from 18. Also when the table knew already that few are for sale, but dear ones.
  for (const known of [undefined, [18, 90, 95]]) {
    const sold = await run({ pair: 2, sample: known });
    assert.deepEqual([sold.header, sold.index, sold.title, sold.note], ['Reveal 4/4 · final price 18 div', 1, '18 div', 'List for 18 div']);
  }
  // Less than twice as much, two sellers, or none: the price stays.
  for (const [pair, asks] of [[2, [3.8, 9, 9]], [10, [18, 90, 95]], [2, [18, 90]], [2, []]] as const) assert.match((await run({ pair, asks: [...asks] })).note!, /^List for/, `${pair}: ${asks.join()}`);
  // The omen's reroll would lose the Heart as well.
  const kept = await run({ omen: true });
  assert.deepEqual([kept.reroll, kept.index, kept.note], [undefined, 1, 'List for 18 div']);
  assert.equal((await run({ omen: true, asks: [] })).reroll, true);
});
test('few alike: what counts is the price of rolls at least as good, also on the second page', async () => {
  // The Heart of 27 Dec 2026 and its 19 offers: listed for 5 divine, but the ten cheapest all had lower rolls. Those as good asked 13 and 15.
  const LAST = { duration: '% increased Skill Effect Duration', life: '% of maximum Life on Kill' };
  const market: [divine: number, lightning: number, evasion: number, other: string][] = [[5, 14, 48, 8 + LAST.duration], [5, 13, 50, '7% increased Mana Regeneration Rate'], [5, 15, 48, '1% increased Movement Speed'], [5, 13, 49, 3 + LAST.duration],
    [7, 14, 52, 3 + LAST.duration], [8, 15, 52, 'Damaging Ailments deal damage 4% faster'], [9, 14, 56, '1% increased Movement Speed'], [10, 13, 53, 'Recover 1% of maximum Mana on Kill'], [10, 14, 49, 'Gain 1 Rage when Hit by an Enemy'], [10, 13, 57, 6 + LAST.duration],
    [13, 15, 55, 8 + LAST.duration], [15, 15, 55, 'Recover 2' + LAST.life], [15, 13, 58, 'Recover 2% of maximum Mana on Kill'], [20, 14, 54, '2% increased Movement Speed'], [23, 13, 59, '2% increased Attack Speed'], [30, 13, 69, 'Recover 2' + LAST.life],
    [30, 15, 49, '12% increased Critical Damage Bonus'], [60, 14, 63, 'Recover 2' + LAST.life], [95, 14, 58, 'Recover 2' + LAST.life]];
  const run = async ({ lightning = 15, evasion = 54, fetch = 25, offers = market } = {}) => {
    const { service, table, sent, clock, done } = await setup(() => { throw Error('unreachable'); });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 600, chaos: 12 });
    await table.store(['Extra Lightning', 'Rage on Hit', 'Evasion'].map(by), { at: clock.now, offers: 56, chaos: 1.95 * 25 });
    let pages = 0;
    (service as any).service = new TradeService({
      status: async () => ({ groups: { search: 's', fetch: 'f' }, requestsLeft: { search: 12, fetch } }),
      request: async (group: string, path: string, body: any) => {
        if (group === 'search') {
          const ids = body.query.stats[0].filters.map((f: any) => f.id), three = ids.length === 3 && ['Extra Lightning', 'Rage on Hit', 'Evasion'].every(m => ids.includes(by(m).statId));
          return three ? { id: 'three', total: offers.length, result: offers.map((_, i) => String(i)) } : { id: 'two', total: 100, result: Array.from({ length: 100 }, (_, i) => String(i)) };
        }
        const three = path.includes('query=three');
        if (three) pages++;
        return { result: path.split('/fetch/')[1]!.split('?')[0]!.split(',').map(id => {
          const [amount, light, eva, other] = three ? offers[+id]! : [0.8, 9, 40, '1% increased Movement Speed'] as const;
          return { id, listing: { fee: 1, account: { name: 'seller' + id }, price: { currency: 'divine', amount } },
            item: { league: 'Season', explicitMods: [`Gain ${light}% of Damage as Extra Lightning Damage`, 'Gain 1 Rage on Melee Hit', `${eva}% increased Evasion Rating from Equipped Body Armour`, other] } };
        }) };
      },
    } as any);
    await service.handle({ type: 'options', id: 1, slot: 4, taken: [`Gain ${lightning}% of Damage as Extra Lightning Damage`, 'Gain 1 Rage on Melee Hit', '8% increased Skill Effect Duration'].map((text, i) => ({ slot: i + 1, text })),
      options: [`${evasion}% increased Evasion Rating from Equipped Body Armour`, 'Recover 10% of maximum Mana when a Charm is used', '33% Surpassing chance to Pierce a target'] });
    await done();
    const { header, tags } = last(sent), best = tags.find(t => t.best)!;
    return [header.split(' · ')[1], best.note, best.detail, pages];
  };
  assert.deepEqual(await run(), ['final price 13 div', 'List for 13 div', 'equal rolls', 2]);
  // Rolls like those of the cheapest ones are worth no more, and need no second page.
  assert.deepEqual(await run({ lightning: 13, evasion: 48 }), ['final price 5 div', 'List for 5 div', 'few alike', 1]);
  // One seller alone with rolls as good, or two far apart, set no price.
  assert.equal((await run({ offers: market.filter(o => o[0] !== 15) }))[1], 'List for 5 div');
  assert.equal((await run({ offers: market.map(o => o[0] === 15 ? [40, o[1], o[2], o[3]] : o) }))[1], 'List for 5 div');
  // Without room for another request the ten cheapest have to do.
  assert.deepEqual(await run({ fetch: 13 }), ['final price 5 div', 'List for 5 div', 'few alike', 1]);
});
test('a reroll has to beat the best option clearly, by an average that knows the live prices', async () => {
  // The Heart of 26 Dec 2026: 14 divine live, "reroll now" for an average of 14.5 from the table. The mods taken stood there at 5.9, live they were 4.
  const taken = ['Gain 7% of Damage as Extra Chaos Damage', '2% increased Attack Speed', 'Recover 1% of maximum Mana on Kill'].map((text, i) => ({ slot: i + 1, text }));
  const options = ['Gain 12% of Damage as Extra Cold Damage', 'Gain 13% of Damage as Extra Fire Damage', '7% chance to Aggravate Bleeding on targets you Hit with Attacks'];
  const run = async ({ own = 4, cold = 14, fire = 13, limit = 1, scale = 1 } = {}) => {
    const { service, table, sent, clock, done } = await setup(shorts => {
      const has = (short: string) => shorts.includes(short);
      return { total: 200, divine: scale * (shorts.length < 3 ? 0.4 : has('Extra Cold') ? cold : has('Extra Fire') ? fire : own) };
    }, 20, 0, { omen: async () => 1, reforgeUpTo: () => limit });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 600, chaos: 10 });
    const three = (mods: string[], divine: number) => table.store(mods.map(by), { at: clock.now, offers: 200, chaos: scale * divine * 25 });
    await three(['Extra Chaos', 'Attack Speed', 'Mana on Kill'], 5.9);
    await three(['Skill Speed', 'Extra Chaos', 'Attack Speed'], 35.5);
    for (const [prefix, divine] of [['Energy Shield', 29.8], ['Extra Lightning', 28], ['Extra Cold', 14.8], ['Extra Fire', 13.9], ['Evasion', 12.9], ['Life on Poison Kill', 10.9], ['Armour', 7.9]] as const) await three([prefix, 'Extra Chaos', 'Mana on Kill'], divine);
    await service.handle({ type: 'omen', id: 1, taken });
    await service.handle({ type: 'options', id: 2, slot: 4, taken, options, reroll: true });
    await done();
    const { header, reroll, tags } = last(sent);
    return [header, reroll, tags.findIndex(t => t.best)];
  };
  assert.deepEqual(await run(), ['Reveal 4/4 · final price 14 div', undefined, 0]);
  // 12.5 divine: a clear reroll while the mods taken are worth 5.9, no longer when they are worth 4.
  assert.deepEqual(await run({ own: 5.9, cold: 12.5, fire: 12 }), ['Final price 13 div · reroll now', true, -1]);
  assert.deepEqual(await run({ cold: 12.5, fire: 12 }), ['Reveal 4/4 · final price 13 div', undefined, 0]);
  // Clearly below the average, and what would be reforged anyway needs no lead.
  assert.equal((await run({ cold: 8, fire: 8 }))[1], true);
  assert.equal((await run({ own: 5, cold: 13, fire: 12, scale: 0.08 }))[1], true);
  assert.equal((await run({ own: 5, cold: 13, fire: 12, scale: 0.08, limit: 0.5 }))[1], undefined);
});
test('the reroll is advised from the table while the search still runs', async () => {
  const run = async ({ live = 0.4, gap = false, omen = true } = {}) => {
    let locked = false;
    const { service, table, sent, searches, fill, clock, done } = await setup(() => locked ? new TradeError('RATE_LIMIT_WAIT', 'wait', 60) : { total: 100, divine: live }, 20, 0, { omen: async () => 25, reforgeUpTo: () => 0.2 });
    const poor = ['Minions Revive 10% faster', '12% increased Mana Cost Efficiency', '20% increased Culling Strike Threshold'];
    const all = [by('Exposure'), by('Stun Threshold'), by('Rage on Hit')], options = [by('Minion Revive'), by('Mana Cost'), by('Culling')];
    // gap: the first price for one of the options is missing.
    let skip = gap;
    for (const [i, a] of all.entries()) for (const b of [...all.slice(i + 1), ...options]) if (table.isWanted(a, b) && !(skip && options.includes(b) && !(skip = false))) await table.set(a, b, { at: clock.now, offers: 100, chaos: 15 });
    for (const option of ['Extra Chaos', 'Extra Lightning', 'Extra Fire']) await fill(option, 'Rage on Hit', 60);
    if (omen) { await service.handle({ type: 'omen', id: 1, taken: heart17 }); assert.equal(last(sent).tags[0]!.title, 'Worth it'); }
    const read = async () => { const before = sent.length; await service.handle({ type: 'options', id: 2, slot: 4, taken: heart17, options: poor, reroll: omen }); return sent.slice(before) as Extract<OverlayMessage, { type: 'prices' }>[]; };
    const paid = searches.length, answers = await read(), cost = searches.length - paid;
    // The same again with every search refused.
    locked = true; clock.now += HOUR;
    const refused = (await read()).at(-1)!;
    await done();
    return { answers, first: answers[0]!, end: answers.at(-1)!, refused, cost };
  };
  const poor = await run();
  assert.match(poor.first.header, /^Reroll likely · /);
  assert.ok(poor.answers.slice(0, -1).every(a => !a.final && a.reroll && a.likely && a.tags.every(t => !t.best)), 'no option is framed on the way');
  assert.deepEqual([poor.end.header, poor.end.reroll, poor.end.likely], ['Final price 15c · reroll now', true, undefined]);
  // One search that agrees is enough. Without the omen the same options need more, as they are worth more than the limit for reforging here.
  assert.equal(poor.cost, 1);
  // Refused: still only likely.
  assert.deepEqual([poor.refused.header, poor.refused.reroll, poor.refused.likely, poor.refused.resumes], ['Reroll likely · search paused', true, true, true]);
  // A live price above what the omen brings on average takes it back.
  const rich = await run({ live: 80 });
  assert.deepEqual([rich.first.likely, rich.end.reroll, rich.end.tags.filter(t => t.best).length], [true, undefined, 1]);
  // Without the omen, or with a price missing, nothing is said before the search is through.
  const without = await run({ omen: false });
  assert.ok(without.answers.every(a => !a.reroll) && without.cost > 1);
  const gap = await run({ gap: true });
  assert.equal(gap.first.reroll, undefined);
});
test('reveal 4 searches less the fewer searches are left, and never into the break', async () => {
  const run = async (toBreak: number) => {
    const { service, table, clock, fill, sent, searches, done } = await setup(() => ({ total: 100, divine: 12 }));
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
    for (const own of ['Exposure', 'Rage on Hit']) for (const [option, divine] of [['Extra Chaos', 10], ['Mana Cost', 9]] as const) await fill(option, own, divine);
    const trade = (service as any).service, status = trade.status;
    trade.status = async () => ({ ...await status(), searchesToBreak: toBreak - searches.length });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
    await done();
    return { count: searches.length, header: last(sent).header, best: last(sent).tags.find(t => t.best)! };
  };
  const [full, some, one, none] = [await run(13), await run(7), await run(5), await run(4)];
  assert.ok(full.count > some.count && some.count >= one.count, [full, some, one].map(r => r.count).join());
  assert.deepEqual([one.count, none.count, none.header, none.best.title, none.best.note], [1, 0, 'Reveal 4/4 · search limit reached', '10 div', 'List for 10 div']);
  assert.match(none.best.detail, /old$/);
});
test('without a live search the table price says Reforge up to the limit, and a price above it', async () => {
  const run = async (divine: number, suffix = 'Life Recoup', { days = 0, expensive = 0, history = 0 } = {}) => {
    const all = await setup(() => ({ total: 100, divine: 1 }), 0), { service, table, sent, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - days * 24 * HOUR, offers: 100, chaos: divine * 25,
      ...(history ? { history: [{ at: clock.now - HOUR, offers: 100, chaos: history * 25 }] } : {}) });
    // With a modifier this Heart does not have.
    if (expensive) await all.fill('Stun Threshold', 'Extra Fire', expensive);
    await service.handle({ type: 'options', id: 1, slot: 4, taken: [heart17[0]!, heart17[1]!, { slot: 3, text: suffix === 'Life Recoup' ? '2% of Damage taken Recouped as Life' : heart17[2]!.text }], options: fourth });
    await done();
    return last(sent).tags.find(t => t.best)!.note ?? '';
  };
  assert.equal(await run(0.5), 'Reforge');
  for (const divine of [0.6, 0.8, 1]) assert.equal(await run(divine), 'Reforge');
  // Old prices, an expensive modifier or a higher price not long ago name no price to ask.
  for (const doubt of [{ days: 5 }, { expensive: 5 }, { history: 0.7 }, { history: 3 }]) assert.equal(await run(0.5, undefined, doubt), 'Reforge');
  assert.equal(await run(0.8, 'Rage on Hit'), 'Reforge');
  assert.match(await run(1.2), /^List for/);
});
test('a finished Heart gets a price or Reforge, also when a search was left out', async () => {
  // Heart of 26 Dec 2026, "Keep · not all checked": the third search, for Recoup Speed at 0.8 divine in the table, was one too many.
  const run = async ({ left = 7, live = 1, gap = false, third = undefined as TradeError | undefined, asks = undefined as number[] | undefined } = {}) => {
    const taken = ['Gain 9% of Damage as Extra Lightning Damage', '6% increased Skill Effect Duration', '10% increased Life Regeneration rate'].map((text, i) => ({ slot: i + 1, text }));
    const options = ['49% increased Armour from Equipped Body Armour', '1% to all Maximum Elemental Resistances', '14% increased speed of Recoup Effects'];
    const all = await setup(shorts => shorts.length > 2 ? { total: 8, divine: 1, asks } : shorts.includes('Armour') ? { total: 583, divine: live } : third ?? { total: 254, divine: 0.7 }, left);
    const { service, table, sent, searches, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (!(gap && [a, b].includes(by('Recoup Speed')) && [a, b].includes(by('Extra Lightning'))))
      (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 30 * HOUR, offers: 500, chaos: 11 });
    for (const [short, divine] of [['Armour', 0.96], ...(gap ? [] : [['Recoup Speed', 0.78]])] as [string, number][]) await table.set(by('Extra Lightning'), by(short), { at: clock.now - 30 * HOUR, offers: 500, chaos: divine * 25 });
    await all.fill('Extra Lightning', 'Extra Cold', 10);
    await service.handle({ type: 'options', id: 1, slot: 4, taken, options });
    await done();
    const { header, tags } = last(sent), tag = tags.find(t => t.best);
    return { header, title: tag?.title, note: tag?.note, armour: searches.filter(s => s.includes('Armour')).length, others: searches.filter(s => !s.includes('Armour')).length };
  };
  assert.deepEqual(await run(), { header: 'Reveal 4/4 · final price 1 div', title: '1 div', note: 'Reforge', armour: 2, others: 0 });
  const full = await run({ left: 20 });
  assert.deepEqual([full.note, full.others > 0], ['Reforge', true]);
  assert.deepEqual([(await run({ asks: [18, 90, 95] })).note, (await run({ live: 2 })).note], ['List for 18 div', 'List for 2 div']);
  // A missing price is looked up first. Left out, the header says so instead of a guess.
  assert.equal((await run({ gap: true })).note, 'Reforge');
  assert.deepEqual(await run({ gap: true, left: 4 }).then(r => [r.header, r.note]), ['Reveal 4/4 · search limit reached', undefined]);
  // During a pause the search goes on by itself, so there is no verdict yet. A search that failed is not repeated.
  const wait = await run({ left: 20, third: new TradeError('RATE_LIMIT_WAIT', 'wait', 60) });
  assert.deepEqual([wait.header, wait.note], ['Reveal 4/4 · search paused', undefined]);
  assert.equal((await run({ left: 20, third: new TradeError('UPSTREAM', 'broken') })).note, 'Reforge');
});
test('an expensive modifier alone does not prevent a Reforge', async () => {
  // Heart of 26 Dec 2026: 15c for Energy Shield + Spell Crit in the table, 15c live for Energy Shield + Attack Speed (Rare), and the frame on another option without a live price.
  const run = async ({ live = 0.6, table = 0.6, left = 20, other = '' } = {}) => {
    const all = await setup(() => ({ total: 149, divine: live }), left), { service, sent, searches, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (all.table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 28 * HOUR, offers: 100, chaos: 10 });
    await all.fill('Energy Shield', 'Extra Chaos', 6);
    for (const mod of ['Spell Crit', 'Attack Speed (Rare)']) await all.fill('Energy Shield', mod, table);
    // Expensive as well, and never searched here.
    if (other) await all.fill(other, 'Extra Chaos', 6);
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['58% increased Energy Shield from Equipped Body Armour', '6% increased Critical Hit Chance for Spells', 'Add 6% of maximum Energy Shield to your Stun Threshold'].map((text, i) => ({ slot: i + 1, text })),
      options: ['7% increased Attack Speed while a Rare or Unique Enemy is in your Presence', 'Charms applied to you have 25% increased Effect', '9% chance for Trigger skills to refund half of Energy Spent'] });
    await done();
    const tag = last(sent).tags.find(t => t.best)!;
    return { note: tag.note, detail: tag.detail, searches: searches.map(s => s.join('+')) };
  };
  const seen = await run();
  assert.match(seen.detail, /old, without this mod$/, JSON.stringify(seen));
  assert.deepEqual([seen.note, seen.searches.some(s => s.includes('Energy Shield'))], ['Reforge', true]);
  for (const doubt of [{ left: 0 }, { other: 'ES to Stun' }]) assert.equal((await run(doubt)).note, 'Reforge');
});
test('a table price in front says Reforge up to the limit unless live sellers of such rolls ask more', async () => {
  // Heart of 26 Dec 2026, 13:46: 1 div for these three in the table, too few offers for them with its rolls, pairs below 1 div.
  const rolled = ['25% chance for Lightning Damage with Hits to be Lucky', 'Gain 9% of Damage as Extra Cold Damage', 'Gain 1 Rage on Melee Hit'];
  const run = async ({ hours = 3, sellers = 3, pair = 0.8, left = 20, asks = 25, live = [] as number[], pairs = 100, known = true } = {}) => {
    const all = await setup((shorts, stats) => stats.length === 3 ? { total: 15, divine: 1, ...(live.length && shorts.includes('Lucky Lightning') && shorts.includes('Rage on Hit') ? { asks: live, mods: rolled } : {}) }
      : { total: pairs, divine: pair }, left), { service, table, sent, searches, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 28 * HOUR, offers: 1000, chaos: 12 });
    await all.fill('Extra Cold', 'Extra Chaos', 11);
    if (known) for (const [mod, divine] of [['Rage on Hit', 0.78], ['Stun Threshold', 0.78], ['Lucky Lightning', 0.58]] as const) await all.fill('Extra Cold', mod, divine);
    const three = ['Extra Cold', 'Lucky Lightning', 'Rage on Hit'].map(by);
    // The search accepts 8% and 22% for 9% and 25%. The order is the one the server wrote on 26 Dec 2026.
    const row = (lucky: number, chaos: number) => ({ chaos, rolls: [lucky, 9, 1] });
    await table.store(three, { at: clock.now - hours * HOUR, offers: 51, chaos: 25, sample: Array.from({ length: 10 }, (_, i) => row(i < sellers ? 24 : 18, i < sellers ? asks : 25)) });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['25% chance for Lightning Damage with Hits to be Lucky', '8% increased Stun Threshold', 'Gain 1 Rage on Melee Hit'].map((text, i) => ({ slot: i + 1, text })),
      options: ['11% increased Mana Cost Efficiency', 'Gain 9% of Damage as Extra Cold Damage', 'Recover 5% of maximum Mana when a Charm is used'] });
    await done();
    const tag = last(sent).tags.find(t => t.best)!;
    return { note: tag.note, title: tag.title, detail: tag.detail, searches: searches.length };
  };
  const cheap = await run();
  assert.deepEqual([cheap.note, cheap.title, cheap.detail], ['Reforge', '1 div', 'price 3 h old']);
  assert.ok(cheap.searches > 0);
  for (const doubt of [{ hours: 13 }, { sellers: 2 }, { left: 0 }, { pairs: 5 }, { known: false }]) assert.equal((await run(doubt)).note, 'Reforge', JSON.stringify(doubt));
  // Slightly worse rolls for a little more are no price for this one, a dearer market is.
  assert.equal((await run({ asks: 30 })).note, 'Reforge');
  assert.match((await run({ pair: 1.5 })).note!, /^List for/);
  // Live sellers of rolls as good above the limit, also where they set no price: too few offers for the three, or a pair whose market price stays behind the table's.
  assert.equal((await run({ live: [3, 3.2, 4] })).note, 'List for 3 div');
  assert.equal((await run({ live: [1, 3, 4] })).note, 'Reforge');
});
test('a cheap pair with dearer equal rolls prevents a Reforge by the table price in front', async () => {
  const { service, table, sent, clock, fill, done } = await setup(() => ({ total: 15, divine: 1 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 28 * HOUR, offers: 1000, chaos: 12 });
  await fill('Extra Cold', 'Extra Chaos', 11);
  for (const [mod, divine] of [['Rage on Hit', 0.78], ['Stun Threshold', 0.78], ['Lucky Lightning', 0.58]] as const) await fill('Extra Cold', mod, divine);
  await table.store(['Extra Cold', 'Lucky Lightning', 'Rage on Hit'].map(by), { at: clock.now - 3 * HOUR, offers: 51, chaos: 25, sample: Array.from({ length: 10 }, () => ({ chaos: 25, rolls: [25, 9, 1] })) });
  const trade = (service as any).service, few = trade.search, asks = [[0.8, 8], [0.8, 8], [0.8, 8], [0.9, 8], [0.9, 8], [3, 9], [5, 12]] as const;
  trade.search = async (league: string, stats: any[], ...rest: any[]) => stats.length !== 2 || !stats.some(x => x.id === by('Extra Cold').statId) ? few(league, stats, ...rest)
    : { totalMatches: 27, listings: asks.map(([amount, cold], i) => ({ price: { amount, currency: 'divine' }, seller: `s${i}`, item: { explicitMods: [`Gain ${cold}% of Damage as Extra Cold Damage`, 'Gain 1 Rage on Melee Hit', '25% chance for Lightning Damage with Hits to be Lucky'] } })) };
  await service.handle({ type: 'options', id: 1, slot: 4, taken: ['25% chance for Lightning Damage with Hits to be Lucky', '8% increased Stun Threshold', 'Gain 1 Rage on Melee Hit'].map((text, i) => ({ slot: i + 1, text })),
    options: ['11% increased Mana Cost Efficiency', 'Gain 9% of Damage as Extra Cold Damage', 'Recover 5% of maximum Mana when a Charm is used'] });
  await done();
  const tag = last(sent).tags[1]!;
  assert.deepEqual([tag.title, tag.detail, tag.note], ['3 div', 'equal rolls', 'List for 3 div']);
});
test('a cheap live price in front does not hide dearer equal rolls of another search', async () => {
  const run = async (dear: number[]) => {
    const { service, table, sent, clock, fill, done } = await setup((shorts, stats) => stats.length === 3 && ['Extra Cold', 'Stun Threshold', 'Rage on Hit'].every(s => shorts.includes(s))
      ? { total: 15, divine: 1, asks: dear, mods: ['Gain 9% of Damage as Extra Cold Damage', 'Gain 1 Rage on Melee Hit', '8% increased Stun Threshold'] } : { total: stats.length === 2 ? 100 : 4, divine: 0.9 });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 28 * HOUR, offers: 1000, chaos: 12 });
    await fill('Extra Cold', 'Extra Chaos', 11);
    for (const [mod, divine] of [['Rage on Hit', 0.78], ['Stun Threshold', 0.8], ['Lucky Lightning', 0.58]] as const) await table.set(by('Extra Cold'), by(mod), { at: clock.now, offers: 400, chaos: divine * 25 });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['25% chance for Lightning Damage with Hits to be Lucky', '8% increased Stun Threshold', 'Gain 1 Rage on Melee Hit'].map((text, i) => ({ slot: i + 1, text })),
      options: ['11% increased Mana Cost Efficiency', 'Gain 9% of Damage as Extra Cold Damage', 'Recover 5% of maximum Mana when a Charm is used'] });
    await done();
    const tag = last(sent).tags[1]!;
    return [tag.title, tag.detail, tag.note];
  };
  assert.deepEqual(await run([1.5, 2, 2.5]), ['1.5 div', 'equal rolls', 'List for 35 c']);
  assert.deepEqual(await run([0.9, 2, 2.5]), ['23c', '100 offers', 'Reforge']);
});
test('the cheapest offer with equal rolls is the price even when two sellers do not agree', async () => {
  // Heart of 26 Dec 2026, 13:49: 1 div by the market, equal ones from 3 and 5 div.
  const { service, sent, clock, table, fill, done } = await setup(() => ({ total: 4, divine: 1 }));
  const trade = (service as any).service, few = trade.search, asks = [[1, 15, 8], [1, 16, 8], [1, 15, 9], [2, 15, 10], [2, 16, 8], [3, 17, 9], [5, 18, 9], [20, 17, 9]] as const;
  trade.search = async (league: string, stats: any[], ...rest: any[]) => !['Cooldown (Prefix)', 'Phys Recoup'].every(s => stats.length === 2 && stats.some(x => x.id === by(s).statId)) ? few(league, stats, ...rest) : ({ totalMatches: 27, listings: asks.map(([amount, cooldown, recoup], i) => ({ price: { amount, currency: 'divine' }, seller: `s${i}`, item: { explicitMods: [`${cooldown}% increased Cooldown Recovery Rate`, `${recoup}% of Physical Damage prevented Recouped as Life`] } })) });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  // Expensive, so the table alone is not enough.
  await fill('Cooldown (Prefix)', 'Extra Chaos', 8);
  await service.handle({ type: 'options', id: 1, slot: 4, taken: ['17% increased Cooldown Recovery Rate', '6% increased Stun Threshold', 'Debuffs on you expire 4% faster'].map((text, i) => ({ slot: i + 1, text })),
    options: ['9% of Physical Damage prevented Recouped as Life', '21% increased Culling Strike Threshold', '41% increased Ice Crystal Life'] });
  await done();
  const tag = last(sent).tags[0]!;
  assert.deepEqual([tag.title, tag.note, tag.rivals, tag.reforge], ['3 div', 'List for 3 div', 'from 3 div', undefined]);
});
test('what players miss: only three modifiers of a Heart without a recent price, limited per address and altogether', async () => {
  const { table, clock, done } = await setup(() => ({ total: 100, divine: 1 }));
  const requests = new TableRequests(table, () => clock.now), keys = (...shorts: string[]) => shorts.map(s => by(s).key);
  const good = keys('Extra Chaos', 'Extra Cold', 'Life Recoup');
  assert.equal(requests.add([['a', 'b', 'c'], keys('Extra Chaos', 'Extra Cold', 'Extra Fire'), keys('Extra Chaos', 'Extra Chaos', 'Life Recoup'), keys('Cooldown (Prefix)', 'Cooldown (Suffix)', 'Extra Chaos')], 25, 'x'), 0);
  assert.equal(requests.add([good, [...good].reverse()], 25, 'x'), 2);
  assert.equal(requests.size, 1);
  requests.add([keys('Extra Fire', 'Extra Cold', 'Life Recoup')], 25, 'y');
  // Asked for twice comes first. Once it has a price nobody asks for it until that is old.
  const first = requests.next(25)!;
  assert.deepEqual(first.map(m => m.key).sort(), [...good].sort());
  await table.store(first, { at: clock.now, offers: 100, chaos: 50 });
  assert.notDeepEqual(requests.next(25)!.map(m => m.key).sort(), [...good].sort());
  assert.equal(requests.add([good], 25, 'y'), 0);
  clock.now += 13 * HOUR;
  assert.equal(requests.add([good], 25, 'y'), 1);
  // Two that hardly anybody sells have no price with a third one either.
  await table.set(by('Extra Fire'), by('Extra Chaos'), { at: clock.now, offers: 3, chaos: null });
  assert.equal(requests.add([keys('Extra Fire', 'Extra Chaos', 'Life Recoup')], 25, 'y'), 0);
  const many = pool.filter(m => m.side === 'prefix' && m.statId !== by('Cooldown (Prefix)').statId).flatMap((a, i, all) => all.slice(i + 1).map(b => [a.key, b.key, by('Life Recoup').key]));
  assert.ok(requests.add(many, 25, 'z') <= 40);
  assert.equal(requests.add(many.slice(100), 25, 'z'), 0);
  for (let i = 0; i < 30; i++) requests.add(many.slice(i * 10, i * 10 + 40), 25, `sender ${i}`);
  assert.equal(requests.size, 200);
  // The operator's own long lists keep no player out, and players still go first.
  const both = new TableRequests(table, () => clock.now), asked = keys('Extra Chaos', 'Extra Cold', 'Crit Damage');
  assert.ok(both.add(many, 25) > 200);
  assert.equal(both.add([asked], 25, 'x'), 1);
  assert.deepEqual(both.next(25)!.map(m => m.key).sort(), [...asked].sort());
  for (const wrong of [{ league: 'S', sets: [] }, { league: 'S', sets: [['a', 'b']] }, { league: 'S', sets: Array(11).fill(good) }]) assert.equal(reportSchema.safeParse(wrong).success, false);
  await done();
});
test('the server searches what players miss in between, and more of it only when nothing is due', async () => {
  const all = await setup(() => ({ total: 100, divine: 0.4 })), { table, clock, searches, done } = all;
  const requests = new TableRequests(table, () => clock.now), filler = new TableFiller((all.service as any).service, async () => rates, new TableWork(table, requests), 'Season', () => clock.now);
  const sets = ['Extra Fire', 'Extra Cold', 'Extra Chaos'].flatMap(a => ['Life Recoup', 'Stun Threshold'].map(b => [by('Exposure').key, by(a).key, by(b).key]));
  requests.add(sets, 25);
  for (let i = 0; i < 15; i++) { await filler.step(); clock.now += PACE_MS; }
  assert.deepEqual(searches.map((s, i) => s.length === 3 ? i : -1).filter(i => i >= 0), [4, 9, 14]);
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
  for (let i = 0; i < 3; i++) { await filler.step(); clock.now += PACE_MS; }
  assert.deepEqual([searches.slice(15).map(s => s.length), requests.size], [[3, 3, 3], 0]);
  await done();
});
test('the overlay names valuable combinations without a price, and what it had no search left for', async () => {
  const run = async (left: number, divine: number, known = false) => {
    const missed: string[][] = [];
    const { service, table, clock, fill, done } = await setup(() => ({ total: 100, divine }), left, 0, { missed: mods => missed.push(mods.map(m => m.short).sort()) });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 1000, chaos: 10 });
    await fill('Extra Chaos', 'Rage on Hit', divine);
    if (known) for (const third of ['Exposure', 'Stun Threshold']) await table.store(['Extra Chaos', 'Rage on Hit', third].map(by), { at: clock.now, offers: 100, chaos: 50 });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
    await done();
    return missed;
  };
  const searched = await run(20, 1.5);
  assert.ok(searched.length > 0 && searched.every(set => set.length === 3 && set.includes('Extra Chaos')));
  assert.deepEqual((await run(0, 1.5)).sort(), [['Exposure', 'Extra Chaos', 'Rage on Hit'], ['Extra Chaos', 'Rage on Hit', 'Stun Threshold']]);
  assert.deepEqual([await run(0, 0.5), await run(20, 0.5), await run(0, 1.5, true)], [[], [], []]);
});
test('a price of three that nobody looked up for a week counts as none', async () => {
  const { table, clock, fill, done } = await setup(() => ({ total: 100, divine: 1 })), set = ['Extra Chaos', 'Rage on Hit', 'Exposure'].map(by);
  await fill('Extra Chaos', 'Rage on Hit', 1);
  await table.store(set, { at: clock.now, offers: 100, chaos: 50 });
  clock.now += 6 * 24 * HOUR;
  assert.equal(table.getTriple(set)!.chaos, 50);
  clock.now += 2 * 24 * HOUR;
  assert.deepEqual([table.getTriple(set), table.get(by('Extra Chaos'), by('Rage on Hit'))!.chaos], [undefined, 25]);
  await done();
});
test('three taken modifiers whose table price is high are never reforged for want of searches', async () => {
  const { service, table, sent, clock, done } = await setup(() => ({ total: 100, divine: 1 }), 0, 0, { reforgeUpTo: () => 4, omen: async () => 60 });
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now - 14 * HOUR, offers: 100, chaos: 30 });
  const taken = [heart17[0]!, heart17[1]!, { slot: 3, text: '2% of Damage taken Recouped as Life' }], ask = async () => { await service.handle({ type: 'options', id: 1, slot: 4, taken, options: fourth }); return last(sent).tags.find(t => t.best)!; };
  assert.equal((await ask()).note, 'Reforge');
  await table.store(['Exposure', 'Stun Threshold', 'Life Recoup'].map(by), { at: clock.now - 14 * HOUR, offers: 100, chaos: 200 });
  const best = await ask();
  assert.deepEqual([best.title, best.source, best.detail], ['8 div', 'even without this mod', 'price 14 h old, without this mod']);
  assert.match(best.note!, /^List for /);
  // The omen builds on it as well: nothing it brings is worth more.
  await service.handle({ type: 'omen', id: 2, taken });
  assert.match(last(sent).tags[0]!.detail, /^adds about 0c/);
  await done();
});
test('a refusal costs no share of the searches, and too few offers for three always leave a search for two', async () => {
  let paused = true;
  const { service, fill, searches, clock, done } = await setup(() => paused ? new TradeError('RATE_LIMIT_WAIT', 'wait', 60) : { total: 100, divine: 12 });
  await fill('Extra Chaos', 'Rage on Hit', 10);
  (service as any).service.status = async () => ({ requestsLeft: { search: 5, fetch: 40 }, ...(paused ? { retryAfterSecondsByEndpoint: { search: 60 } } : {}), groups: {}, policies: {} });
  await service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
  assert.equal(service.waiting, true);
  const before = searches.length;
  paused = false; clock.now += 61000; await service.resume();
  assert.equal(searches.length, before + 1);
  await done();
  // Five searches left are enough for the three only. The two follow all the same, and nothing after them.
  const thin = async (toBreak: number, two: number) => {
    const { service, table, clock, sent, searches, done } = await setup((_, stats) => stats.length === 3 ? { total: 3, divine: 0.8 } : { total: 100, divine: two });
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 1000, chaos: 12 });
    // 26 Dec 2026, 00:59: 20c for these three in the table, and the Heart got no word what to do with it.
    await table.store(['Skill Speed', 'Evasion', 'Cooldown (Suffix)'].map(by), { at: clock.now - 4 * HOUR, offers: 30, chaos: 20 });
    const trade = (service as any).service, status = trade.status;
    trade.status = async () => ({ ...await status(), searchesToBreak: toBreak - searches.length });
    await service.handle({ type: 'options', id: 1, slot: 4, taken: ['56% increased Evasion Rating from Equipped Body Armour', '2% increased Movement Speed', '2% increased Cooldown Recovery Rate'].map((text, i) => ({ slot: i + 1, text })),
      options: ['41% increased Ice Crystal Life', '6% chance for Trigger skills to refund half of Energy Spent', '8% increased Skill Speed'] });
    await done();
    const { title, note } = last(sent).tags.find(t => t.best)!;
    return [searches.map(x => x.length).join(), title, note];
  };
  assert.deepEqual(await thin(5, 0.8), ['3,2', '20c', 'Reforge']);
  assert.deepEqual(await thin(5, 3), ['3,2', '3 div', 'List for 3 div']);
  assert.deepEqual(await thin(4, 0.8), ['', '20c', 'Reforge']);
  // With searches left the two are asked for after the three.
  const two = await setup((_, stats) => ({ total: stats.length === 3 ? 3 : 100, divine: 1.5 }));
  for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) (two.table as any).pairs.set([a.key, b.key].sort().join('+'), { at: two.clock.now, offers: 1000, chaos: 30 });
  await two.service.handle({ type: 'options', id: 1, slot: 4, taken: heart17, options: fourth });
  assert.deepEqual(two.searches.slice(0, 2).map(x => x.length), [3, 2]);
  await two.done();
});
test('a request that fails every time neither comes back at once nor holds up the table', async () => {
  let fail = false;
  const all = await setup(shorts => fail && shorts.length === 3 ? new TradeError('BAD_REQUEST', 'no') : { total: 100, divine: 0.4 }), { table, clock, searches, done } = all;
  const requests = new TableRequests(table, () => clock.now), filler = new TableFiller((all.service as any).service, async () => rates, new TableWork(table, requests), 'Season', () => clock.now), quiet = console.error;
  requests.add([[by('Exposure').key, by('Extra Fire').key, by('Life Recoup').key]], 25);
  fail = true; console.error = () => {};
  try { for (let i = 0; i < 12; i++) { await filler.step(); clock.now += PACE_MS; } } finally { console.error = quiet; }
  assert.deepEqual([searches.filter(s => s.length === 3).length, searches.length, requests.size], [1, 12, 0]);
  // Nonsense costs nobody anything and is not remembered.
  for (let i = 0; i < 50; i++) requests.add([['a', 'b', 'c']], 25, `${i}`);
  assert.equal((requests as any).senders.size, 0);
  await done();
});

test('two actual budget-constrained combinations get their triple on the first search', async () => {
  for (const lightning of [true, false]) {
    const target = lightning ? ['Extra Lightning', 'Mana on Kill', 'Skill Duration (Prefix)'] : ['Extra Chaos', 'Spell Crit', 'Crit Damage'];
    const all = await setup(names => ({ total: 60, divine: target.every(m => names.includes(m)) ? 2 : 0.6 }), 5);
    try {
      const { service, sent, table, searches, clock } = all;
      const put = (a: string, b: string, offers: number, chaos: number) => table.set(by(a), by(b), { at: clock.now, offers, chaos });
      await put('Extra Lightning', 'Extra Chaos', 1200, 460);
      if (lightning) {
        await put('Skill Duration (Prefix)', 'Cooldown (Prefix)', 188, 257);
        await put('Extra Lightning', 'Skill Duration (Prefix)', 511, 15);
        await put('Extra Lightning', 'Mana on Kill', 2114, 23);
        await put('Extra Lightning', 'Life Recoup', 852, 15);
        // Skill Duration + Mana on Kill is absent in the player's table.
      } else {
        for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b) && !table.get(a, b))
          (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 250, chaos: 10 });
        await put('Extra Chaos', 'Spell Crit', 1657, 20);
        await put('Extra Chaos', 'Crit Damage', 1864, 20);
        await put('Extra Chaos', 'Phys Recoup', 216, 24.49);
      }
      const taken = (lightning ? ['12% increased Skill Effect Duration', 'Recover 2% of maximum Mana on Kill', '2% of Damage taken Recouped as Life'] :
        ['Gain 7% of Damage as Extra Chaos Damage', '10% increased Critical Damage Bonus', '5% increased Critical Hit Chance for Spells']).map((text, i) => ({ slot: i + 1, text }));
      const options = lightning ? ['8% chance to Aggravate Bleeding on targets you Hit with Attacks', 'Gain 11% of Damage as Extra Lightning Damage', "Regenerate 1.1% of maximum Life per Second if you've used a Life Flask in the past 10 seconds"]
        : ['9% of Physical Damage prevented Recouped as Life', 'Minions Revive 10% faster', '27% increased Mana Regeneration Rate while moving'];
      await service.handle({ type: 'options', slot: 4, id: 1, taken, options });
      assert.deepEqual(searches.map(s => s.sort()), [target.sort()]);
      assert.equal(last(sent).tags.find(t => t.best)?.note, 'List for 2 div');
    } finally { await all.done(); }
  }
});

test('one optional page per Heart finds matching rolls and respects fetch headroom and shared policies', async () => {
  for (const mode of ['room', 'shared', 'low', 'bulk']) {
    const { service, done } = await setup(() => { throw Error('unreachable'); });
    const direct = service as any;
    const calls: string[] = [];
    const trade = new TradeService({
      status: async () => ({ groups: { search: 's', fetch: mode === 'shared' ? 's' : 'f' }, requestsLeft: { search: 12, fetch: mode === 'low' ? 13 : 25 } }),
      request: async (group: string, path: string) => {
        calls.push(group);
        if (group === 'search') return { id: 'Q', total: 40, result: Array.from({ length: 40 }, (_, i) => String(i)) };
        return { result: path.split('/fetch/')[1]!.split('?')[0]!.split(',').map(id => ({
          id, listing: { fee: 1, account: { name: mode === 'bulk' && +id < 10 ? 'one' : 'seller' + id }, price: { currency: 'divine', amount: +id < 10 ? 5 : +id === 10 ? 14 : 17 } },
          item: { league: 'Season', explicitMods: [(+id < 10 ? '54' : '59') + '% increased Energy Shield from Equipped Body Armour'] }
        })) };
      }
    } as any);
    try {
      direct.service = trade;
      const stat = by('Energy Shield').statId;
      const answer = await direct.lookUp([{ id: stat, min: 53 }], rates, [59]);
      const more = mode === 'room' || mode === 'bulk';
      assert.deepEqual(calls, more ? ['search', 'fetch', 'fetch'] : ['search', 'fetch']);
      assert.equal(priceForRolls(answer.chaos, [59], answer.rivals) / 25, mode === 'bulk' ? 17 : more ? 14 : 5);
      await direct.lookUp([{ id: stat, min: 53 }], rates, [59]);
      await direct.lookUp([{ id: stat, min: 52 }], rates, [58]);
      assert.equal(calls.length, more ? 5 : 4);
    } finally { await done(); }
  }
});

test('anonymous seller samples and price history flag thin markets without making up prices', async () => {
  const { table, clock, done, path } = await setup(() => ({ total: 20, divine: 1 }));
  const set = ['Extra Chaos', 'Crit Damage', 'Spell Crit'].map(by);
  const keys = set.map(m => m.key);
  const sample = sellerSample({ keys, filters: set.map(m => m.filter) }, { totalMatches: 3, listings: [7, 2, 3].map((amount, i) => ({
    price: { currency: 'divine', amount }, seller: i < 2 ? 'name1' : 'name2',
    item: { explicitMods: ['Gain 7% of Damage as Extra Chaos Damage', '10% increased Critical Damage Bonus', '5% increased Critical Hit Chance for Spells'] }
  })) }, rates, entries);
  try {
    assert.deepEqual(sample.map(o => o.chaos), [50, 75]);
    assert.deepEqual(sample[0]!.rolls, [...keys].sort().map(k => [7, 10, 5][keys.indexOf(k)]));
    await table.store(set, { at: clock.now, offers: 3, chaos: null, sample });
    assert.ok(table.hasUpside(set, 25));
    assert.equal((await readFile(path, 'utf8')).includes('name1'), false);
    for (const chaos of [70, 60, 50, 12]) await table.store(set, { at: ++clock.now, offers: 60, chaos });
    await table.load();
    assert.deepEqual(table.getTriple(set)?.history?.map(h => h.chaos), [50, 60, 70]);
    assert.ok(table.hasUpside(set, 25));
    clock.now += 25 * HOUR;
    assert.equal(table.hasUpside(set, 25), false);
  } finally { await done(); }
});

test('observed draw weights count combinations without replacement and stay local to the league', async () => {
  assert.equal(expectedBest([1, 2, 3, 10], [1, 1, 1, 2]), (3 + 6 * 10) / 7);
  const { path, done } = await setup(() => ({ total: 100, divine: 1 }));
  try {
    const mods = buildPool(entries).pool.filter(m => m.side === 'prefix'), draws = new Draws(mods, 'Season', path);
    await draws.observe(1, [], [mods[0]!, mods[0]!, mods[1]!]);
    for (let i = 0; i < 199; i++) await draws.observe(1, [], mods.slice(0, 3));
    assert.equal(mods[0]!.weight, undefined);
    await draws.observe(1, [], mods.slice(0, 3));
    assert.equal(mods[0]!.weight, 1.5);
    const fresh = buildPool(entries).pool;
    await new Draws(fresh, 'Next', path).load();
    assert.equal(fresh[0]!.weight, undefined);
    await new Draws(fresh, 'Season', path).load();
    assert.equal(fresh[0]!.weight, 1.5);
  } finally { await done(); }
});

test('near-threshold offers remain sellable even with competition and a discount', () => {
  const patient = listingPrice(30, 25, [5], [{ seller: 'one', rolls: [5], chaos: 30 }], 1, false);
  assert.ok(!patient.reforge && patient.amount === 30 && patient.currency === 'c');
  assert.equal(listingPrice(30, 25, [5], [{ seller: 'one', rolls: [5], chaos: 30 }], 1, true).reforge, false);
});

test('premium roll samples can block a destructive recommendation without a trade query', async () => {
  const { table, service, clock, done, searches } = await setup(() => { throw Error('unexpected search'); });
  const mods = ['Extra Chaos', 'Spell Crit', 'Crit Damage', 'Phys Recoup'].map(by);
  const pair = mods.slice(0, 2);
  try {
    await table.store(pair, { at: clock.now, offers: 200, chaos: 12, sample: [
      { chaos: 10, rolls: [4, 4] }, { chaos: 50, rolls: [10, 10] }, { chaos: 55, rolls: [11, 11] }
    ] });
    const check = (value: number) => (service as any).upside(mods, 25, () => ({ value, filter: { id: 'none' } }));
    assert.equal(check(4), undefined);
    assert.deepEqual(check(9), { chaos: 50, detail: 'equal rolls' });
    clock.now += 13 * HOUR;
    assert.equal(check(9), undefined);
    assert.equal(searches.length, 0);
  } finally { await done(); }
});
test('two weak modifiers that strengthen each other are searched before anybody calls the Heart cheap', async () => {
  const armour = 'Gain Physical Thorns damage equal to 4.15% of Item Armour on Equipped Body Armour', crit = '+3.52% to Thorns Critical Hit Chance';
  const both = (shorts: string[]) => shorts.includes('Thorns Armour') && shorts.includes('Thorns Crit');
  for (const omen of [true, false]) for (const [first, option] of [[armour, crit], [crit, armour]]) for (const { pair, left, header, note } of [
    { pair: 10, left: 20, header: 'Reveal 4/4 · final price 10 div', note: 'List for 10 div' },
    { pair: 0.4, left: 20, header: omen ? 'Final price 10c · reroll now' : 'Reveal 4/4 · final price 10c', note: omen ? undefined : 'Reforge' },
    // Without a search left the price stays unknown: neither a reroll nor a reforge.
    { pair: 10, left: 0, header: 'Reveal 4/4 · search limit reached', note: undefined },
  ]) {
    const { table, service, sent, searches, clock, done } = await setup(shorts => ({ total: 100, divine: both(shorts) ? pair : 0.4 }), left, 0, { omen: async () => 5 });
    // The table as it was: everything has a price except the two together.
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b) && !both([a.short, b.short]))
      (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: a.short === 'Extra Chaos' || b.short === 'Extra Chaos' ? 100 : 10 });
    const taken = [first!, '2% increased Cast Speed', '2% increased Movement Speed'].map((text, i) => ({ slot: i + 1, text }));
    if (omen) await service.handle({ type: 'omen', id: 1, taken });
    await service.handle({ type: 'options', id: 2, slot: 4, taken, options: [option!, '20% increased Culling Strike Threshold', '+40% Surpassing chance to Pierce a target'], reroll: omen });
    const answer = last(sent), told = `${omen} ${option} ${pair} ${left}`;
    assert.equal(answer.header, header, told);
    assert.equal(answer.tags[0]!.note, note, told);
    if (left) assert.ok(both(searches[0]!) && searches.length <= 3, told);
    await done();
  }
});
test('an unknown price of two that belong together is never covered up by another price', async () => {
  const text: Record<string, string> = { 'Minion ES': 'Minions gain 12% of their maximum Life as Extra maximum Energy Shield', 'Minion Crit': 'Minions have 8% increased Critical Hit Chance', 'Movement Speed': '1% increased Movement Speed',
    'Cast Speed': '2% increased Cast Speed', 'Culling': '18% increased Culling Strike Threshold', 'Pierce': '+35% Surpassing chance to Pierce a target', 'Companion': '18% increased Damage while your Companion is in your Presence',
    'Armour': '45% increased Armour from Equipped Body Armour', 'Thorns Crit': '+2.5% to Thorns Critical Hit Chance', 'Thorns Armour': 'Gain Physical Thorns damage equal to 4.2% of Item Armour on Equipped Body Armour',
    'Extra Fire': 'Gain 10% of Damage as Extra Fire Damage', 'Stun Threshold': '6% increased Stun Threshold', 'Debuff Expiry': 'Debuffs on you expire 5% faster' };
  type Case = { taken: string[]; options: string[]; missing: string[]; table?: [string, string, number][]; left?: number; offers?: number; worth?: number; expected: string; searched: boolean | 'omen' };
  const minions = ['Minion Speed', 'Minion Res', 'Minion Phys Reduction', 'Movement Speed', 'Spell Crit', 'Mana on Kill', 'Life Recoup'].map(m => ['Minion ES', m, 6] as [string, string, number]);
  const cases: Case[] = [
    // Both already taken: no option leads to them.
    { taken: ['Minion ES', 'Minion Crit', 'Movement Speed'], options: ['Culling', 'Pierce', 'Companion'], missing: ['Minion ES', 'Minion Crit'], expected: 'final price 3 div', searched: true },
    // What the Heart is worth without the option is a little more than nothing.
    { taken: ['Armour', 'Cast Speed', 'Movement Speed'], options: ['Thorns Crit', 'Culling', 'Pierce'], missing: ['Armour', 'Thorns Crit'], table: [['Armour', 'Cast Speed', 0.6]], left: 0, expected: 'search limit reached', searched: false },
    // A favourite of the table, live worth nothing, had pushed the pair off the list.
    { taken: ['Thorns Armour', 'Cast Speed', 'Movement Speed'], options: ['Thorns Crit', 'Extra Fire', 'Pierce'], missing: ['Thorns Armour', 'Thorns Crit'], table: [['Extra Fire', 'Movement Speed', 4]], expected: 'final price 3 div', searched: true },
    // A live price of the same option with something else says nothing about the pair.
    { taken: ['Armour', 'Cast Speed', 'Movement Speed'], options: ['Thorns Crit', 'Culling', 'Pierce'], missing: ['Armour', 'Thorns Crit'], table: [['Movement Speed', 'Thorns Crit', 1.4]], left: 5, expected: 'search limit reached', searched: false },
    // Reveal 3: the options of the omen are better on average, but one of these may be worth more.
    { taken: ['Minion ES', 'Cast Speed'], options: ['Minion Crit', 'Stun Threshold', 'Debuff Expiry'], missing: ['Minion ES', 'Minion Crit'], table: minions, left: 0, expected: 'Reveal 3/4', searched: false },
    { taken: ['Minion ES', 'Cast Speed'], options: ['Minion Crit', 'Stun Threshold', 'Debuff Expiry'], missing: ['Minion ES', 'Minion Crit'], table: minions, worth: 9, expected: 'Reveal 3/4', searched: 'omen' },
    // Hardly anybody sells the two: an answer as well, although another pair has a price.
    { taken: ['Thorns Armour', 'Cast Speed', 'Movement Speed'], options: ['Thorns Crit', 'Culling', 'Pierce'], missing: ['Thorns Armour', 'Thorns Crit'], offers: 1, expected: '', searched: true },
  ];
  for (const { taken, options, missing, table: quotes = [], left = 20, offers = 100, worth = 3, expected, searched } of cases) for (const omen of [false, true]) {
    const all = await setup(shorts => missing.every(m => shorts.includes(m)) ? { total: offers, divine: worth } : { total: 100, divine: 0.4 }, left, 0, { omen: async () => 5 }), { table, service, sent, searches, clock, done } = all;
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (table.isWanted(a, b) && !(missing.includes(a.short) && missing.includes(b.short)))
      (table as any).pairs.set([a.key, b.key].sort().join('+'), { at: clock.now, offers: 100, chaos: 10 });
    for (const [a, b, divine] of [['Extra Chaos', 'Extra Cold', 4], ...quotes] as [string, string, number][]) await all.fill(a, b, divine);
    // Worth more on average than these options, less than the pair.
    for (const m of ['Extra Lightning', 'Extra Cold', 'Extra Chaos', 'Skill Speed', 'Mana Cost', 'Exposure']) for (const t of taken) if (table.isWanted(by(m), by(t))) await all.fill(m, t, 2);
    const own = taken.map((t, i) => ({ slot: i + 1, text: text[t]! }));
    if (omen) await service.handle({ type: 'omen', id: 1, taken: own });
    await service.handle({ type: 'options', id: 2, slot: taken.length + 1, taken: own, options: options.map(o => text[o]!), reroll: omen });
    const answer = last(sent), told = `${taken} | ${options} | ${omen}`;
    assert.ok(answer.header.includes(expected), `${told}: ${answer.header}`);
    const thin = offers < 20;
    assert.deepEqual([answer.reroll, answer.tags.some(t => t.note === 'Reforge'), searches.some(s => missing.every(m => s.includes(m)))], [thin && omen ? true : undefined, thin && !omen, searched === 'omen' ? omen : searched], told);
    if (taken.length === 2 && omen) assert.equal(answer.header.includes('search limit reached'), !searched, told);
    // Nothing is asked twice.
    assert.equal(new Set(searches.map(s => [...s].sort().join())).size, searches.length, told);
    await done();
  }
});
