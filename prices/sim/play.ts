/**
 * The measuring stand: plays made-up Hearts through the real price logic against a made-up market and counts searches, breaks and lost value.
 * With --base the code of an older commit plays the same Hearts, and both are compared. How to use it: docs/DEVELOPMENT.md.
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { build } from 'esbuild';
import type { PoolMod, Side } from '../src/heart-pool.js';

const { values: args } = parseArgs({ options: {
  hearts: { type: 'string', default: '300' }, seed: { type: 'string', default: '1' },
  /** A commit to compare with. */
  base: { type: 'string' },
  /** A saved answer of the table server; without it the live one is downloaded once. */
  table: { type: 'string' },
  /** How long the server goes on filling the table before the Hearts are played, each version by its own rules. */
  'server-hours': { type: 'string', default: '0' },
  /** From one finished Heart to the next. */
  minutes: { type: 'string', default: '1.6' },
  /** An overlay-log.jsonl: its reveals are played instead of made-up ones. */
  log: { type: 'string' },
  /** Set by the program itself: the first Heart of this process, and the file for its results. */
  first: { type: 'string', default: '0' }, out: { type: 'string' },
} });
const prices = join(dirname(fileURLToPath(import.meta.url)), '..'), DIVINE = 24.26, LIMIT = 25, PACE_MS = 47000, MINUTE = 60000;
type Entry = { at: number; offers: number; chaos: number | null };
type Code = typeof import('../src/heart-pool.js') & typeof import('../src/heart-table.js') & typeof import('../src/overlay-service.js') & typeof import('../src/rate-limit.js') & typeof import('../src/mods.js');

/** The same text always gives the same number from 0 to 1, so that both versions meet the same market. */
function chance(text: string): number {
  let h = 2166136261;
  for (const c of `${args.seed}|${text}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h = Math.imul(h ^ h >>> 15, 2246822519) >>> 0;
  h = Math.imul(h ^ h >>> 13, 3266489917) >>> 0;
  return ((h ^ h >>> 16) >>> 0) / 2 ** 32;
}
const directory = mkdtempSync(join(tmpdir(), 'hearts-'));

/** The price logic of a commit, or of the working copy, as one module. */
async function load(ref?: string): Promise<Code> {
  let source = join(prices, 'src');
  if (ref) {
    source = join(directory, 'base');
    mkdirSync(source);
    const git = (...rest: string[]) => execFileSync('git', rest, { cwd: prices, encoding: 'utf8' });
    for (const file of git('ls-tree', '--name-only', ref, 'src/').split('\n').filter(Boolean)) writeFileSync(join(source, file.slice(4)), git('show', `${ref}:./${file}`));
  }
  const outfile = join(directory, `${ref ? 'base' : 'now'}.mjs`);
  await build({ stdin: { contents: ['heart-pool', 'heart-table', 'overlay-service', 'rate-limit', 'mods'].map(f => `export * from './${f}.ts';`).join(''), resolveDir: source, loader: 'ts' },
    outfile, bundle: true, platform: 'node', format: 'esm', target: 'node22', logLevel: 'error', nodePaths: [join(prices, 'node_modules')] });
  return await import(pathToFileURL(outfile).href) as Code;
}

/** What the made-up market asks. Where the real table knows a price, that one; otherwise in proportion to the real ones. */
class Market {
  private readonly factors: number[];
  constructor(private readonly known: Record<string, Entry>) {
    // By how much a third modifier raised the best pair, for all three known by the table.
    this.factors = Object.entries(known).flatMap(([key, entry]) => {
      const keys = key.split('+'), base = keys.length === 3 ? Math.max(...pairsOf(keys).map(p => known[p]?.chaos ?? 0)) : 0;
      return base >= 2 * DIVINE && entry.chaos ? [Math.max(1, entry.chaos / base)] : [];
    }).sort((a, b) => a - b);
  }
  /** For any roll. Three modifiers have 2 to 20 % of the offers of the rarest two of them (162 prices of 25 Dec 2026). */
  price(keys: string[]): { chaos: number; offers: number } {
    const key = [...keys].sort().join('+'), entry = this.known[key], roll = chance(key);
    if (keys.length === 2) {
      // Known offers without a price: one seller had them all, so there is one.
      const unknown = entry && entry.offers < 20 ? 8 : entry ? 2 * DIVINE : chance(`${key}?`) < 0.03 ? DIVINE * (1 + 2 * roll) : 8 + 6 * roll;
      return { chaos: entry?.chaos ?? unknown, offers: entry?.offers ?? Math.round(20 + 400 * chance(`${key}#`)) };
    }
    const pairs = pairsOf(keys).map(p => this.price(p.split('+'))), base = Math.max(...pairs.map(p => p.chaos));
    return { chaos: entry?.chaos ? Math.max(base, entry.chaos) : base * (this.factors[Math.floor(roll * this.factors.length)] ?? 1),
      offers: entry?.offers ?? Math.round(Math.min(...pairs.map(p => p.offers)) * 0.02 * 10 ** chance(`${key}#`)) };
  }
  /** With rolls at least as good as these, from 0 (lowest) to 1. */
  rolled(mods: { key: string; roll: number }[]) {
    const { chaos, offers } = this.price(mods.map(m => m.key));
    return { chaos: mods.reduce((c, m) => c * (1 + 0.25 * m.roll ** 2), chaos), offers: Math.round(mods.reduce((n, m) => n * (1 - 0.5 * m.roll), offers)) };
  }
  /** What a finished Heart is worth: its dearest two or three modifiers that have a market. Good rolls never make it cheaper than any roll, also when few others have them. */
  heart(mods: { key: string; roll: number }[]): number {
    const sets = mods.flatMap((a, i) => mods.slice(i + 1).flatMap((b, j) => [[a, b], ...mods.slice(i + j + 2).map(c => [a, b, c])]));
    return Math.max(10, ...sets.flatMap(set => [this.rolled(set), this.price(set.map(m => m.key))]).filter(p => p.offers >= 20).map(p => p.chaos));
  }
}
const pairsOf = (keys: string[]) => keys.flatMap((a, i) => keys.slice(i + 1).map(b => [a, b].sort().join('+')));

type Played = { searches: number; paused: boolean; kind: string; worth: number; value: number; shown: number | null; reforge: boolean; list: boolean; mods: string };

/** The trade site: real limiter, made-up answers. */
function tradeSite(code: Code, pool: PoolMod[], market: Market, clock: { now: number }, rollOf: (mod: PoolMod) => number, onHeart: () => PoolMod[]) {
  const limits = { search: [[5, 10], [15, 60], [30, 300], [600, 21600]], fetch: [[12, 4], [16, 12], [50, 300], [1000, 21600]] } as const;
  const done: Record<'search' | 'fetch', number[]> = { search: [], fetch: [] };
  const limiter = new code.RateLimiter(undefined, async () => {}, 10, { now: () => clock.now, sleep: async ms => { clock.now += ms; } });
  const request = async (group: 'search' | 'fetch') => {
    await limiter.acquire(group);
    clock.now += 300;
    done[group].push(clock.now);
    const state = limits[group].map(([, s]) => `${done[group].filter(at => at > clock.now - s * 1000).length}:${s}:0`).join(',');
    await limiter.observe(group, new Headers({ 'x-rate-limit-policy': group, 'x-rate-limit-rules': 'ip', 'x-rate-limit-ip': limits[group].map(([n, s]) => `${n}:${s}:60`).join(','), 'x-rate-limit-ip-state': state }), 200);
  };
  return { searches: done.search, status: async () => limiter.status(), search: async (_league: string, stats: { id: string }[]) => {
    await request('search');
    // A search of the table for any roll hands over the pool's own filters.
    const mods = stats.map(s => { const own = pool.find(m => m.filter === s), mod = own ?? onHeart().find(m => m.statId === s.id)!; return { key: mod.key, roll: own ? 0 : rollOf(mod) }; });
    const { chaos, offers } = market.rolled(mods);
    if (offers) await request('fetch');
    return { totalMatches: offers, listings: Array.from({ length: Math.min(10, offers) }, (_, i) => ({ price: { amount: chaos * (0.92 + 0.04 * i), currency: 'chaos' }, seller: `s${i}`, item: { explicitMods: [] } })) };
  } };
}

async function play(code: Code, entries: { id: string; text: string }[], saved: { league: string; entries: Record<string, Entry> }, logged: string[][][] | null): Promise<{ hearts: Played[]; peak: number }> {
  const { pool } = code.buildPool(entries), market = new Market(saved.entries), clock = { now: Math.max(...Object.values(saved.entries).map(e => e.at)) };
  const file = join(directory, `table-${Math.random()}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, league: saved.league, pairs: saved.entries }));
  const table = new code.PairTable(file, saved.league, pool, () => clock.now);
  await table.load();
  // Not worth thousands of writes.
  (table as unknown as { save: () => Promise<void> }).save = async () => {};
  for (const end = clock.now + Number(args['server-hours']) * 60 * MINUTE; clock.now < end; clock.now += PACE_MS) {
    const mods = table.next(DIVINE, true);
    if (!mods) continue;
    const { chaos, offers } = market.price(mods.map(m => m.key));
    await table.store(mods, { at: clock.now, offers, chaos: offers < 20 ? null : chaos });
  }
  const text = (mod: PoolMod) => entries.find(e => e.id === mod.statId)!.text.replace(/#/g, String(mod.filter.min ?? mod.filter.max ?? 6));
  let heart = Number(args.first), own: PoolMod[] = [], options: PoolMod[] = [], paused = false, last: Extract<import('../src/overlay-service.js').OverlayMessage, { type: 'prices' }> | null = null;
  const rollOf = (mod: PoolMod) => chance(`${heart}|${mod.key}|roll`), rolled = (mods: PoolMod[]) => mods.map(m => ({ key: m.key, roll: rollOf(m) }));
  const site = tradeSite(code, pool, market, clock, rollOf, () => [...options, ...own]);
  const rates = { chaosPerDivine: DIVINE, chaosPer: { chaos: 1, divine: DIVINE } }, omen = 2.3 * DIVINE;
  const service = new code.OverlayService(site as never, async () => rates, table, saved.league, entries, message => {
    if (message.type !== 'prices') return;
    last = message;
    if (message.lockedUntil) paused = true;
  }, () => clock.now, { omen: async () => omen });
  const taken = () => own.map((m, i) => ({ slot: i + 1, text: text(m) }));
  /** The same three for both versions, as far as the modifiers taken allow it. round 1: after the reroll. */
  const draw = (slot: number, round = 0) => {
    const from = logged?.[heart]?.[slot - 1]?.flatMap(t => { try { const id = code.resolveMod(t, entries).statId; return pool.find(m => m.statId === id && m.side === code.sideOf(slot)) ?? []; } catch { return []; } }) ?? [];
    const side: Side = code.sideOf(slot), rest = pool.filter(m => m.side === side && !from.includes(m)).sort((a, b) => chance(`${heart}|${slot}|${a.key}`) - chance(`${heart}|${slot}|${b.key}`));
    return [...(round ? [] : from), ...rest].filter(m => !code.excluded(m, own)).slice(round * 3, round * 3 + 3);
  };
  const ask = async (slot: number) => {
    await service.handle({ type: 'options', id: heart * 10 + slot, slot, taken: taken(), options: options.map(text) });
    return last!;
  };
  const hearts: Played[] = [], first = heart, end = first + Number(args.hearts), start = clock.now;
  for (; heart < end; heart++) {
    const begin = start + (heart - first) * Number(args.minutes) * MINUTE, before = site.searches.length;
    [own, paused] = [[], false];
    let cost = 0, message = last!;
    for (let slot = 1; slot <= 4; slot++) {
      clock.now = Math.max(clock.now, begin + (slot - 1) * Number(args.minutes) * MINUTE / 4);
      options = draw(slot);
      message = await ask(slot);
      if (slot === 4 && message.reroll) { options = draw(4, 1); message = await ask(4); }
      if (slot === 4) break;
      own.push(options[Math.max(0, message.tags.findIndex(t => t.best))]!);
      await service.handle({ type: 'taken', taken: taken() });
      if (slot < 3) continue;
      await service.handle({ type: 'omen', id: heart * 10 + 9, taken: taken() });
      if (last!.tags[0]!.best) cost = omen;
    }
    const top = Math.max(0, ...options.flatMap(o => [...own, o].flatMap((a, i, all) => all.slice(i + 1).flatMap((b, j) => [saved.entries[[a.key, b.key].sort().join('+')], ...all.slice(i + j + 2).map(c => saved.entries[[a.key, b.key, c.key].sort().join('+')])]))).map(e => e?.chaos ?? 0));
    const index = message.tags.findIndex(t => t.best), tag = message.tags[index], amount = tag?.title.match(/([\d.]+)\s*(div|c)/), advice = tag?.note ?? '';
    own.push(options[Math.max(0, index)]!);
    hearts.push({ searches: site.searches.length - before, paused, kind: top <= 0.6 * LIMIT ? 'dud' : top < 1.5 * DIVINE ? 'middle' : 'valuable', worth: market.heart(rolled(own)), value: market.heart(rolled(own)) - cost,
      shown: amount ? Number(amount[1]) * (amount[2] === 'div' ? DIVINE : 1) : null, reforge: /Reforge/.test(advice), list: /List/.test(advice), mods: own.map(m => m.short).join(', ') });
    await service.handle({ type: 'done' });
  }
  const peak = Math.max(0, ...site.searches.map((at, i) => site.searches.slice(i).filter(b => b < at + 10 * MINUTE).length));
  return { hearts, peak };
}

/** The reveals of the finished Hearts in a log: the options of reveals 1 to 4. */
function readLog(path: string): string[][][] {
  const hearts: string[][][] = [];
  let slots: string[][] = [], options: string[] = [];
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
    const { entry } = JSON.parse(line) as { entry: { type: string; slot?: number; options?: { Text: string }[] } };
    if (entry.type === 'read' && entry.options) options = entry.options.map(o => o.Text);
    if (entry.type !== 'confirm' || !entry.slot) continue;
    if (entry.slot === 1) slots = [];
    slots[entry.slot - 1] = options;
    if (entry.slot === 4 && slots.filter(Boolean).length === 4) hearts.push(slots);
  }
  return hearts;
}

/** What the player gets: a Heart that is reforged brings only the material. Without advice the price shown decides. */
const REFORGED = 10;
const gets = (h: Played) => h.reforge || (!h.list && (h.shown ?? 0) <= LIMIT) ? h.value - Math.max(0, h.worth - REFORGED) : h.value;
const mean = (numbers: number[]) => numbers.length ? numbers.reduce((a, b) => a + b, 0) / numbers.length : 0;
const quantile = (numbers: number[], q: number) => [...numbers].sort((a, b) => a - b)[Math.floor(q * (numbers.length - 1))] ?? 0;
function report(name: string, { hearts, peak }: { hearts: Played[]; peak: number }): void {
  const share = (list: unknown[]) => `${(100 * list.length / hearts.length).toFixed(1)}%`, wrong = hearts.filter(h => h.reforge && h.worth > LIMIT);
  const off = (list: Played[], q: number) => `${(100 * quantile(list.filter(h => h.shown !== null && h.value > LIMIT).map(h => Math.abs(h.shown! - h.value) / h.value), q)).toFixed(0)}%`;
  console.log(`${name}: ${mean(hearts.map(h => h.searches)).toFixed(2)} searches per Heart, most in ten minutes ${peak}, Hearts with a break ${share(hearts.filter(h => h.paused))}`);
  for (const kind of ['dud', 'middle', 'valuable']) { const own = hearts.filter(h => h.kind === kind); console.log(`  ${kind.padEnd(8)} ${share(own).padStart(6)}  ${mean(own.map(h => h.searches)).toFixed(2)} searches, price off by ${off(own, 0.5)} (median), ${off(own, 0.9)} (nine of ten) where worth more than the limit`); }
  console.log(`  worth ${(mean(hearts.map(h => h.value)) / DIVINE).toFixed(3)} div on average, the player gets ${(mean(hearts.map(gets)) / DIVINE).toFixed(3)}; no advice ${share(hearts.filter(h => !h.reforge && !h.list))}; "Reforge" although worth more than the limit ${share(wrong)}, the dearest ${(Math.max(0, ...wrong.map(h => h.worth)) / DIVINE).toFixed(1)} div`);
}

type Result = { hearts: Played[]; peak: number };
/** Hearts one after the other in one process share the limits; the processes run side by side like different players. */
const PER_PROCESS = 25;
try {
  const file = args.table ?? join(directory, 'live.json');
  if (!args.table) writeFileSync(file, await (await fetch('https://heart.vazzi.de/v1/table')).text());
  const logged = args.log ? readLog(args.log) : null;
  if (args.out) {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { league: string; entries: Record<string, Entry> };
    const entries = JSON.parse(readFileSync(join(prices, '../app/data/desecrated-mods.json'), 'utf8')) as { id: string; text: string }[];
    const now = await play(await load(), entries, saved, logged), base = args.base ? await play(await load(args.base), entries, saved, logged) : null;
    writeFileSync(args.out, JSON.stringify({ now, base }));
  } else {
    const count = logged?.length ?? Number(args.hearts), parts = Array.from({ length: Math.ceil(count / PER_PROCESS) }, (_, i) => i), results: { now: Result; base: Result | null }[] = [];
    const run = async () => {
      for (let part = parts.shift(); part !== undefined; part = parts.shift()) {
        const out = join(directory, `part${part}.json`), first = part * PER_PROCESS;
        await promisify(execFile)(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), ...process.argv.slice(2), '--table', file, '--first', String(first), '--hearts', String(Math.min(PER_PROCESS, count - first)), '--out', out]);
        results[part] = JSON.parse(readFileSync(out, 'utf8'));
      }
    };
    // Half of the processor stays free.
    await Promise.all(Array.from({ length: Math.max(1, Math.floor(availableParallelism() / 2)) }, run));
    const merged = (list: Result[]): Result => ({ hearts: list.flatMap(r => r.hearts), peak: Math.max(...list.map(r => r.peak)) });
    const now = merged(results.map(r => r.now)), base = args.base ? merged(results.map(r => r.base!)) : null;
    if (base) report(args.base!, base);
    report('working copy', now);
    if (base) {
      const change = now.hearts.map((h, i) => (gets(h) - gets(base.hearts[i]!)) / DIVINE), other = now.hearts.filter((h, i) => h.mods !== base.hearts[i]!.mods).length, spread = Math.sqrt(mean(change.map(c => (c - mean(change)) ** 2)) / change.length);
      console.log(`difference: ${mean(change) >= 0 ? '+' : ''}${mean(change).toFixed(3)} div per Heart (± ${(2 * spread).toFixed(3)}), another Heart in ${other} of ${change.length}`);
    }
  }
} finally { rmSync(directory, { recursive: true, force: true }); }
