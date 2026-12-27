import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildPool } from '../src/heart-pool.js';
import { PairTable, entrySchema } from '../src/heart-table.js';
import { priceForRolls } from '../src/heart-advice.js';
import { quality, decodeRolls, forecast, fourOffers, narrow, sampleUpside } from '../src/rolls.js';
import { sellerSample } from '../src/table-filler.js';
import { resolveMod } from '../src/mods.js';
import { OverlayService, type OverlayMessage } from '../src/overlay-service.js';

const entries = JSON.parse(await readFile(new URL('../../app/data/desecrated-mods.json', import.meta.url), 'utf8'));
const { pool } = buildPool(entries);
const by = (name: string) => pool.find(m => m.short === name)!;
const texts = ['59% increased Energy Shield from Equipped Body Armour', 'Recover 1% of maximum Mana on Kill',
  '5% increased Flask Charges gained', 'Gain 13% of Damage as Extra Lightning Damage'];
const heart = texts.map(text => {
  const { statId, value } = resolveMod(text, entries);
  return { mod: pool.find(m => m.statId === statId)!, value };
});
const now = 60 * 3600000;
const rates = { chaosPerDivine: 25, chaosPer: { chaos: 1, divine: 25 } };
const table = () => new PairTable('', 'season', pool, () => now);
const listing = (amount: number, seller: string, explicitMods = texts) => ({ seller, price: { amount, currency: 'divine' }, item: { explicitMods } });

test('roll quality uses the actual ranges including shared stats, fixed, fractional and reduced mods', () => {
  const q = (name: string, value: number) => quality({ mod: by(name), value });
  assert.equal(quality(heart[0]!), .95);
  assert.equal(q('Cooldown (Prefix)', 18), 1);
  assert.equal(q('Cooldown (Suffix)', 3), 1);
  assert.equal(q('Cooldown (Suffix)', 18), undefined);
  assert.equal(q('Slowing Potency', -9), .8);
  assert.equal(q('Life Flask Regen', 1.25), .5);
  assert.equal(q('Rage on Hit', 1), undefined);
  assert.ok(pool.every(m => m.range && m.range[0] <= m.range[1]));
});

test('premium above 3x needs three agreeing independent sellers and premium eligibility', () => {
  const offers = [400, 420, 440].map((chaos, i) => ({ chaos, rolls: [60], seller: String(i) }));
  assert.equal(priceForRolls(100, [59], offers, true), 400);
  assert.equal(priceForRolls(100, [59], offers), 100);
  assert.equal(priceForRolls(100, [59], offers.slice(0, 2), true), 100);
  assert.equal(priceForRolls(100, [59], [...offers.slice(0, 2), offers[0]!], true), 100);
  assert.equal(priceForRolls(100, [59], [...offers, { chaos: 90, rolls: [59], seller: 'cheap' }], true), 100);
});

test('all four rolls can be reused across pages but not partial, unknown or duplicate offers', () => {
  const page = (seller: string | undefined, chaos: number, lines = texts) => ({ seller, chaos, rolls: decodeRolls(lines, entries) });
  const a = page('a', 150);
  const hits = fourOffers(heart, [[a, page('b', 190), page(undefined, 20)], [a, page('a', 140), page('c', 50, texts.slice(0, 3)),
    page('d', 75, texts.map(t => t.replace('59%', '58%'))), page('e', 90, [...texts, texts[0]!])]]);
  assert.deepEqual(hits.map(h => h.chaos), [140, 190]);
  assert.deepEqual(fourOffers(heart.slice(1), [[a]]), []);
});

test('narrower roll filters reuse complete answers only, with signed bounds and reordered filters', () => {
  const from = [{ id: 'a', min: 40 }, { id: 'b', max: -5 }];
  const to = [{ id: 'b', max: -9 }, { id: 'a', min: 58 }];
  const rows = [59, 52].map((n, i) => ({ seller: String(i), chaos: 50, rolls: new Map([['a', n], ['b', -9]]) }));
  assert.deepEqual(narrow(from, to, 2, rows), [rows[0]]);
  assert.equal(narrow(from, to, 3, rows), undefined);
  assert.equal(narrow(to, from, 2, rows), undefined);
  rows[0]!.rolls.delete('a');
  assert.equal(narrow(from, to, 2, rows), undefined);
});

test('one complete live page answers a stricter query and expires after ten minutes', async () => {
  let searches = 0, time = now;
  const site = {
    status: async () => ({ requestsLeft: { search: 12, fetch: 40 } }),
    search: async () => {
      searches++;
      return { totalMatches: 20, listings: Array.from({ length: 20 }, (_, i) =>
        listing(5, 'seller' + i, texts.map(t => t.replace('59%', i === 0 ? '45%' : '59%')))) };
    },
  };
  const service = new OverlayService(site as never, async () => rates, table(), 'season', entries, () => {}, () => time);
  const look = (min: number) => (service as any).lookUp([{ id: heart[0]!.mod.statId, min }, { id: heart[1]!.mod.statId }], rates);
  assert.equal((await look(40)).chaos, 125);
  assert.equal((await look(50)).offers, 19);
  assert.equal((await look(50)).chaos, null);
  assert.equal(searches, 1);
  time += 600000;
  await look(50);
  assert.equal(searches, 2);
});

test('server shares extra rolls without seller data, confirms premium forecast and protects a niche Heart', async () => {
  const pair = [heart[0]!.mod, heart[3]!.mod], key = pair.map(m => m.key).sort().join('+');
  const sellers = [1, 1, 1, 3, 3.2].map((price, i) => listing(price, 'seller' + i,
    i < 3 ? texts.map(t => t.replace('59%', '48%')) : texts));
  const sample = sellerSample({ keys: pair.map(m => m.key), filters: pair.map(m => m.filter) },
    { totalMatches: 30, listings: [...sellers, sellers[3]!] }, rates, entries);
  assert.equal(sample.length, 5);
  assert.equal(sample[0]?.extra?.length, 2);
  assert.ok(!JSON.stringify(sample).includes('seller'));
  const t = table();
  (t as any).save = async () => {};
  await t.merge({ [key]: entrySchema.parse({ at: now, offers: 30, chaos: 25, sample }) });
  const quote = (value: number, at: number) => forecast(t, [{ mod: pair[0]!, value }], 25, at).get(pair[1]!, pair[0]!)?.chaos;
  assert.equal(quote(59, now), 37.5);
  assert.equal(quote(42, now), 25);
  assert.equal(quote(59, now + 13 * 3600000), 25);
  assert.equal(t.get(pair[0]!, pair[1]!)?.chaos, 25);
  assert.ok(sampleUpside(heart, t, now, 50));
  assert.ok(!sampleUpside(heart, t, now + 13 * 3600000, 50));
  assert.ok(!sampleUpside(heart, t, now, 76));
});

test('exact four-mod competition increases the final ask without spending any additional searches', async () => {
  const run = async (include: boolean) => {
    const t = table(), sent: OverlayMessage[] = [];
    let searches = 0;
    const site = {
      status: async () => ({ requestsLeft: { search: 20, fetch: 40 } }),
      search: async (_league: string, stats: { id: string }[]) => {
        searches++;
        const searched = heart.flatMap(({ mod }, i) => stats.some(s => s.id === mod.statId) ? [texts[i]!] : []);
        if (searched.length !== stats.length) return { totalMatches: 0, listings: [] };
        return { totalMatches: 45, listings: Array.from({ length: 10 }, (_, i) =>
          listing(i < 7 ? 5 : 12, 'seller' + i, include && i >= 7 ? texts : searched)) };
      },
    };
    const service = new OverlayService(site as never, async () => rates, t, 'season', entries, m => sent.push(m), () => now);
    await service.handle({ type: 'options', slot: 4, id: 1, taken: texts.slice(0, 3).map((text, i) => ({ slot: i + 1, text })),
      options: [texts[3]!, '6% chance for Trigger skills to refund half of Energy Spent', 'Minions Revive 5% faster'] });
    const answer = sent.at(-1)!;
    assert.equal(answer.type, 'prices');
    return { searches, tag: answer.tags.find(t => t.best) };
  };
  const full = await run(true), partial = await run(false);
  assert.equal(full.searches, partial.searches);
  assert.equal(full.tag?.source, 'all four mods');
  assert.match(full.tag?.note ?? '', /^List for 12 div/);
  assert.notEqual(partial.tag?.source, 'all four mods');
});

// 26 Dec 2026: the leading triple was worth 10 div. The two Hearts with Rage
// as well had either 2% attack speed or 13% charm, so neither beat every roll.
const fire = 'Gain 9% of Damage as Extra Fire Damage', rage = 'Gain 1 Rage on Melee Hit';
const speed = '3% increased Attack Speed', charm = '15% chance when a Charm is used to use another Charm without consuming Charges';
const taken = [fire, rage, speed].map((text, i) => ({ slot: i + 1, text }));
const options = ['Gain Physical Thorns damage equal to 4.18% of Item Armour on Equipped Body Armour', charm,
  '23% increased Damage while your Companion is in your Presence'];
const lowerSpeed = [fire.replace('9%', '13%'), rage, speed.replace('3%', '2%'), charm];
const lowerCharm = [charm.replace('15%', '13%'), speed, fire, rage];

async function checkCharm(offers: ReturnType<typeof listing>[], left = 20, omen = false) {
  const t = table(), sent: OverlayMessage[] = [], searches: { id: string; min?: number }[][] = [];
  (t as any).save = async () => {};
  await t.set(by('Extra Fire'), by('Free Charm'), { chaos: 175, offers: 203, at: now });
  await t.store([by('Extra Fire'), by('Free Charm'), by('Attack Speed')], { chaos: 250, offers: 29, at: now });
  if (omen) await t.set(by('Extra Fire'), by('Extra Lightning'), { chaos: 4000, offers: 500, at: now });
  const site = {
    status: async () => ({ requestsLeft: { search: left, fetch: 40 } }),
    search: async (_league: string, stats: { id: string }[], _signal: unknown, _enough: unknown, minimum: number) => {
      searches.push(stats);
      if (stats.length === 4) return { totalMatches: offers.length, listings: offers.length >= minimum ? offers : [] };
      if (stats.length === 3) return { totalMatches: 16, listings: [] };
      return { totalMatches: 111, listings: Array.from({ length: 10 }, (_, i) => listing(8, 'pair' + i, [fire, charm])) };
    },
  };
  const service = new OverlayService(site as never, async () => rates, t, 'season', entries, m => sent.push(m), () => now);
  if (omen) await service.handle({ type: 'omen', id: 0, taken });
  for (const id of [1, 2]) await service.handle({ type: 'options', slot: 4, id, taken, options, reroll: omen });
  const answer = sent.at(-1)!;
  assert.equal(answer.type, 'prices');
  return { answer, tag: answer.tags[1]!, checks: searches.filter(s => s.length === 4) };
}

test('a thin four-mod market protects the Charm Heart and a reread uses the cached answer', async () => {
  const { answer, tag, checks } = await checkCharm([listing(65, 'b', lowerCharm), listing(35, 'a', lowerSpeed)]);
  assert.deepEqual(checks, [[fire, rage, speed, charm].map(text => resolveMod(text, entries).filter)]);
  assert.equal(answer.header, 'Reveal 4/4 · 4-mod offers 35–65 div');
  assert.deepEqual([tag.title, tag.detail, tag.rivals], ['35 div', '4-mod offers', 'from 35 div']);
  assert.deepEqual([tag.best, tag.note, answer.reroll], [true, 'List for 35 div', undefined]);
  assert.equal((await checkCharm([], 20, true)).answer.reroll, true);
  const saved = await checkCharm([listing(65, 'b', lowerCharm), listing(35, 'a', lowerSpeed)], 20, true);
  assert.equal(saved.answer.reroll, undefined);
  assert.equal(saved.tag.note, 'List for 35 div');
});

test('independent similar rolls raise the listing only with enough price agreement', async () => {
  const { tag } = await checkCharm([listing(23, 'b', lowerCharm), listing(20, 'a', lowerSpeed)]);
  assert.deepEqual([tag.title, tag.source, tag.note], ['20 div', 'all four mods', 'List for 20 div']);
  const high = await checkCharm([listing(35, 'a', lowerSpeed), listing(37, 'b', lowerCharm)]);
  assert.equal(high.tag.note, 'List for 35 div');
  const supported = await checkCharm([listing(35, 'a', lowerSpeed), listing(37, 'b', lowerCharm), listing(38, 'c', lowerCharm)]);
  assert.equal(supported.tag.title, '35 div');
});

test('missing, duplicate, poorly rolled or unaffordable comparisons leave the 10 div fallback intact', async () => {
  const a = listing(35, 'a', lowerSpeed);
  for (const b of [listing(65, 'a', lowerCharm), listing(65, 'b', lowerCharm.slice(1)),
    listing(65, 'b', [fire, speed, rage, charm.replace('15%', '12%')]), listing(65, 'b', [...lowerCharm, rage])]) {
    const { tag } = await checkCharm([a, b]);
    assert.equal(tag.note, 'List for 10 div');
  }
  const limited = await checkCharm([a, listing(65, 'b', lowerCharm)], 5);
  assert.equal(limited.checks.length, 0);
  assert.equal(limited.tag.title, '10 div');
});

test('a maximum resistance has no low roll and does not keep the four mods from being searched', async () => {
  // 27 Dec 2026: "List for 50 c" by a table price for three mods, while Hearts with all four asked 5 divines and more.
  const speeds = '6% increased Attack Speed while a Rare or Unique Enemy is in your Presence', others = ['21% increased Mana Regeneration Rate while moving', options[0]!];
  const run = async (suffix: string, left = 20) => {
    const t = table(), sent: OverlayMessage[] = [], four: number[] = [];
    (t as any).save = async () => {};
    await t.store([by('Extra Fire'), by('Attack Speed'), by('Attack Speed (Rare)')], { chaos: 50, offers: 69, at: now });
    const site = {
      status: async () => ({ requestsLeft: { search: left, fetch: 40 } }),
      search: async (_league: string, stats: { id: string }[]) => {
        const all = stats.length === 4, three = ['Extra Fire', 'Attack Speed', 'Attack Speed (Rare)'].every(s => stats.some(f => f.id === by(s).statId));
        if (all) four.push(stats.length);
        if (all) return { totalMatches: 2, listings: [listing(5, 'a', [fire.replace('9%', '11%'), suffix, speed, speeds.replace('6%', '5%')]), listing(10, 'b', [fire, suffix, speed, speeds])] };
        return three ? { totalMatches: 67, listings: Array.from({ length: 10 }, (_, i) => listing(2, 'three' + i, [fire, speed, speeds])) } : { totalMatches: 0, listings: [] };
      },
    };
    const service = new OverlayService(site as never, async () => rates, t, 'season', entries, m => sent.push(m), () => now);
    await service.handle({ type: 'options', slot: 4, id: 1, taken: [fire, suffix, speed].map((text, i) => ({ slot: i + 1, text })), options: [...others, speeds] });
    const answer = sent.at(-1)!;
    assert.equal(answer.type, 'prices');
    return [four.length, answer.header, answer.tags[2]!.title, answer.tags[2]!.note];
  };
  for (const element of ['Fire', 'Cold', 'Lightning'])
    assert.deepEqual(await run(`+1% to Maximum ${element} Resistance`), [1, 'Reveal 4/4 · 4-mod offers 5–10 div', '5 div', 'List for 5 div']);
  // A low roll of a wanted modifier that fits nothing still spares the search.
  assert.equal((await run('5% increased Stun Threshold'))[0], 0);
  // Without a search left the header says that nobody checked the price. The plus: this table has no prices for the other pairs.
  assert.deepEqual(await run('+1% to Maximum Fire Resistance', 0), [0, 'Reveal 4/4 · search limit reached', '2+ div', 'List for 2 div']);
});
