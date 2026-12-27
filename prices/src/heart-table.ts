/** Market prices of modifier pairs, and of three modifiers around the valuable ones, filled slowly in the background so that a reveal costs no search. */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { MIN_OFFERS } from './heart.js';
import { fit } from './heart-fit.js';
import { excluded, type PoolMod } from './heart-pool.js';
import { MOST_OFFERS } from './trade.js';

const HOUR = 3600000;
/** Anonymous cheapest offer per seller. Rolls follow the sorted modifier keys. */
export const sampleSchema = z.array(z.object({ chaos: z.number().positive(), rolls: z.array(z.number().nullable()).min(2).max(3),
  extra: z.array(z.tuple([z.string().regex(/^desecrated\.stat_\d{1,12}$/), z.number()])).max(2).optional() })).max(10);
const snapshot = z.object({ at: z.number(), offers: z.number(), chaos: z.number().nullable() });
export const entrySchema = snapshot.extend({ sample: sampleSchema.optional(), history: z.array(snapshot).max(3).optional() });
/** chaos null: too few offers or sellers, so no market price. */
type Entry = z.infer<typeof entrySchema>;
/** Before 25 Dec 2026 null also meant that one seller had the ten cheapest of many offers. That says nothing about the price. */
const isAnswer = ({ chaos, offers }: Entry) => chaos !== null || offers <= MOST_OFFERS;
const fileSchema = z.object({ version: z.literal(1), league: z.string(), pairs: z.record(z.string(), entrySchema) });

const keyOf = (mods: PoolMod[]) => mods.map(m => m.key).sort().join('+');
/** A price from later than this counts as a wrong clock. */
export const CLOCK_SLACK_MS = 60000;
/** From this value on a third modifier matters: "Chaos + Rage" 9 divine, with Lightning 45 (24 Dec 2026). */
export const VALUABLE_DIVINES = 2;
/** From this value on two prefixes are searched with every wanted suffix: "Chaos + Lightning" 6 divine, with Attack Speed 14 (24 Dec 2026). */
export const STRONG_DIVINES = 4;
/**
 * A modifier that brings this much with some other one is expensive: a Heart that is worth less than VALUABLE_DIVINES by its pairs is searched with three modifiers first then.
 * Extra Lightning + Skill Duration was 15 chaos, with Mana on Kill 2 divine (26 Dec 2026).
 */
export const EXPENSIVE_DIVINES = 5;
/** Below this many offers for two of them hardly anybody sells the three: 1 of 32 such sets had a price, 105 of 246 above (26 Dec 2026). */
export const OFFERS_FOR_CLOSER = 200;
/**
 * The third modifier that lifts a price most, also on cheap pairs: 2.7 times in the middle on pairs from VALUABLE_DIVINES on, the other suffixes 1.1 to 2 times.
 * "Energy Shield + Extra Lightning" 0.6 divine, with it 4 (26 Dec 2026).
 */
const LIFTING = 'Mana on Kill';
/** Before every missing pair (1.4 to 1.6), after a valuable price that is long overdue. */
const MISSING_TRIPLE = 1.8;
const MISSING_SUFFIX = 1.7;
/** After those and every missing pair, but before prices that are only a little overdue. */
const MISSING_AROUND = 1.3;
const FORGOTTEN_MS = 7 * 24 * HOUR;
/** Pairs below 1 divine but from here on are looked up daily: within two days a cheap one changes by a third in the middle, one in ten doubles or halves (27 Dec 2026). */
const NEAR_DIVINES = 0.5;
/** Valuable pairs move the advice most and are looked up again first. */
function maxAge(entry: Entry, chaosPerDivine: number, mods: number): number {
  const divines = (entry.chaos ?? 0) / chaosPerDivine;
  // More than a hundred, nearly all valuable: every four hours they would take most of the searches.
  if (mods === 3) return (divines >= 2 ? 12 : 48) * HOUR;
  return (divines >= 2 ? 4 : divines >= 1 ? 12 : divines >= NEAR_DIVINES ? 24 : 48) * HOUR;
}

export class PairTable {
  /** By the keys of two or three modifiers. */
  private pairs = new Map<string, Entry>();
  /** Lookups that could not tell the price, and until when they rest. */
  private readonly unclear = new Map<string, number>();
  /** Being searched right now by this program or the helper, and until when nobody else takes them. */
  private readonly reserved = new Map<string, number>();
  private saving: Promise<void> = Promise.resolve();
  /** Pairs worth a search: a tier 3 modifier with anything, tier 2 with tier 2, and any two that strengthen each other. */
  private readonly wanted: [PoolMod, PoolMod][] = [];
  private readonly byKey: Map<string, PoolMod>;
  constructor(private readonly path: string, private readonly league: string, readonly pool: PoolMod[], private readonly now = Date.now) {
    this.byKey = new Map(pool.map(m => [m.key, m]));
    for (const [i, a] of pool.entries()) for (const b of pool.slice(i + 1)) if (this.isWanted(a, b)) this.wanted.push([a, b]);
  }
  /** Two suffixes alone do not make a Heart valuable; one stat as prefix and suffix cannot be told apart in a search. */
  private possible(a: PoolMod, b: PoolMod) { return a.statId !== b.statId && (a.side === 'prefix' || b.side === 'prefix'); }
  /** Without a price for one of these nobody may call a Heart cheap: Thorns Armour + Thorns Crit, both tier 1, counted as 10 chaos and got "reroll now", while they start at 3 divines, with Movement Speed at 9 (27 Dec 2026). */
  belong(a: PoolMod, b: PoolMod): boolean { return this.possible(a, b) && fit(a, [b]).good !== undefined; }
  isWanted(a: PoolMod, b: PoolMod): boolean { return this.possible(a, b) && (a.tier + b.tier >= 4 || this.belong(a, b)); }

  /** A missing, damaged or foreign-league file only means starting over: everything in it can be searched again. */
  async load(): Promise<void> {
    try {
      const file = fileSchema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      if (file.league === this.league) this.pairs = new Map(Object.entries(file.pairs).filter(([, entry]) => isAnswer(entry)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Price table is unreadable and starts empty:', error instanceof Error ? error.message : error);
    }
  }
  set(a: PoolMod, b: PoolMod, entry: Entry): Promise<void> { return this.store([a, b], entry); }
  /** chaos undefined: the lookup could not tell. What was known stays, and the next try waits for an hour. */
  async store(mods: PoolMod[], { chaos, ...entry }: Omit<Entry, 'chaos'> & { chaos: number | null | undefined }): Promise<void> {
    const key = keyOf(mods);
    this.reserved.delete(key);
    if (chaos === undefined) { this.unclear.set(key, this.now() + HOUR); return; }
    const previous = this.pairs.get(key);
    const history = previous && previous.at < entry.at
      ? [{ at: previous.at, offers: previous.offers, chaos: previous.chaos }, ...previous.history ?? []].slice(0, 3) : [];
    this.pairs.set(key, { ...entry, chaos, ...(history.length ? { history } : {}) });
    await this.save();
  }
  reserve(mods: PoolMod[], ms: number): void { this.reserved.set(keyOf(mods), this.now() + ms); }
  free(mods: PoolMod[]): void { this.reserved.delete(keyOf(mods)); }
  isReserved(mods: PoolMod[]): boolean { return (this.reserved.get(keyOf(mods)) ?? 0) > this.now(); }
  private save(): Promise<void> {
    const task = this.saving.then(async () => {
      await writeFile(`${this.path}.tmp`, JSON.stringify({ version: 1, league: this.league, pairs: Object.fromEntries(this.pairs) }));
      await rename(`${this.path}.tmp`, this.path);
    });
    this.saving = task.catch(() => {});
    return task;
  }
  /** How many prices are known. */
  get size(): number { return this.pairs.size; }
  /** Prices looked up after a time. */
  since(at: number): Record<string, Entry> { return Object.fromEntries([...this.pairs].filter(([, entry]) => entry.at > at)); }
  /** The newer price wins. Returns how many were taken over. */
  async merge(entries: Record<string, Entry>): Promise<number> {
    const newer = Object.entries(entries).filter(([key, entry]) => this.isKey(key) && isAnswer(entry) && entry.at <= this.now() + CLOCK_SLACK_MS && entry.at > (this.pairs.get(key)?.at ?? 0));
    for (const [key, entry] of newer) this.pairs.set(key, entry);
    if (newer.length) await this.save();
    return newer.length;
  }
  private isKey(key: string): boolean {
    const parts = key.split('+');
    return parts.length >= 2 && parts.length <= 3 && parts.every(part => this.pool.some(m => m.key === part));
  }
  get(a: PoolMod, b: PoolMod): Entry | undefined { return this.pairs.get(keyOf([a, b])); }
  /** Takes two modifiers as well. Three that nobody asks for any more are not looked up again, so an old price of them counts as none. */
  getTriple(mods: PoolMod[]): Entry | undefined {
    const entry = this.pairs.get(keyOf(mods));
    return entry && mods.length === 3 && this.now() - entry.at > FORGOTTEN_MS ? undefined : entry;
  }
  /** Three modifiers without an answer that counts, which nobody is searching right now. */
  isOpen(mods: PoolMod[]): boolean { return !this.getTriple(mods) && !this.isReserved(mods) && (this.unclear.get(keyOf(mods)) ?? 0) <= this.now(); }
  /** Every three that were looked up and still count, also without a price. */
  answers(): { mods: PoolMod[]; chaos: number | null }[] {
    return [...this.pairs].flatMap(([key, { chaos }]) => {
      const mods = key.split('+').flatMap(part => this.byKey.get(part) ?? []);
      return mods.length === 3 && this.getTriple(mods) ? [{ mods, chaos }] : [];
    });
  }
  /** A thin market or a recent fall deserves another look, never an invented sale price. */
  hasUpside(mods: PoolMod[], limit: number): boolean {
    const entry = this.getTriple(mods);
    if (!entry || this.now() - entry.at > 48 * HOUR) return false;
    return (entry.chaos ?? 0) > limit || (entry.history ?? []).some(h => this.now() - h.at < 24 * HOUR && (h.chaos ?? 0) > limit)
      || (entry.chaos === null && (entry.sample ?? []).filter(o => o.chaos > limit).length >= 2 && (entry.sample ?? []).every(o => o.chaos > limit));
  }
  /** Whether the price is missing or older than it should be. */
  needs(mods: PoolMod[], chaosPerDivine: number): boolean {
    const entry = this.getTriple(mods);
    return (!entry || this.now() - entry.at > maxAge(entry, chaosPerDivine, mods.length)) && (this.unclear.get(keyOf(mods)) ?? 0) <= this.now();
  }
  /** The most a modifier is known to bring together with one other. */
  reach(mod: PoolMod): number { return Math.max(0, ...this.pool.map(m => m === mod ? 0 : this.get(m, mod)?.chaos ?? 0)); }
  /**
   * The partner whose missing price says most about a modifier: a prefix already taken, then the prefixes that carry the
   * most valuable known pairs. null: all of those are known.
   */
  missingPartner(mod: PoolMod, taken: PoolMod[]): PoolMod | null {
    return this.pool.filter(p => p.side === 'prefix' && p !== mod && (p.tier === 3 || (taken.includes(p) && (p.tier === 2 || this.belong(mod, p)))) && this.possible(mod, p) && !excluded(p, taken.filter(t => t !== p)) && !this.get(mod, p))
      .map(prefix => ({ prefix, rank: taken.includes(prefix) ? Infinity : this.reach(prefix) })).sort((a, b) => b.rank === a.rank ? 0 : b.rank - a.rank)[0]?.prefix ?? null;
  }

  /**
   * Two prefixes and a suffix worth a search together. A suffix that carries value itself, in a valuable pair with some prefix,
   * counts with that prefix and any other one, and on top of every valuable pair of prefixes. Any other wanted suffix counts
   * on top of a strong pair of prefixes: alone it is worth little there too, but buyers of the pair pay for it.
   */
  triples(chaosPerDivine: number): PoolMod[][] {
    const strong = this.pool.filter(m => m.tier >= 2), prefixes = strong.filter(m => m.side === 'prefix'), carried = this.carried(chaosPerDivine);
    const known = new Set(carried.map(keyOf));
    const pairs = prefixes.flatMap((a, i) => prefixes.slice(i + 1).filter(b => (this.get(a, b)?.chaos ?? 0) >= STRONG_DIVINES * chaosPerDivine).map(b => [a, b] as const));
    return [...carried, ...pairs.flatMap(([a, b]) => strong.filter(m => m.side === 'suffix' && m.statId !== a.statId && m.statId !== b.statId)
      .map(suffix => [a, b, suffix])).filter(mods => !known.has(keyOf(mods)))];
  }
  /** Every three worth a price: those, any third modifier around a valuable pair, the lifted ones, and whatever else has a price. */
  allTriples(chaosPerDivine: number): PoolMod[][] {
    const all = [...this.triples(chaosPerDivine), ...this.around(chaosPerDivine).map(t => t.mods), ...this.lifted(chaosPerDivine), ...this.pricedTriples().filter(t => this.getTriple(t.mods)).map(t => t.mods)];
    return [...new Map(all.map(mods => [keyOf(mods), mods])).values()];
  }
  /**
   * Prices of three modifiers together, only for pairs whose third modifiers have all been looked up:
   * otherwise one would win just because its price is the one already known.
   * Three that belong to no such pair count as soon as they have a price: next to nothing of what is unknown there is worth anything (6 of 388, 26 Dec 2026).
   */
  settledTriples(chaosPerDivine: number): { mods: PoolMod[]; chaos: number }[] {
    const settled = new Map<string, { mods: PoolMod[]; chaos: number }>(), grouped = new Set<string>();
    // Each kind by itself: while the many around a valuable pair are being filled, the prefixes with all wanted suffixes count already.
    for (const kind of [this.triples(chaosPerDivine).map(mods => ({ mods, pair: keyOf(mods.slice(0, 2)) })), this.around(chaosPerDivine)]) {
      const all = kind.map(t => ({ ...t, entry: this.getTriple(t.mods) })), open = new Set(all.filter(t => !t.entry).map(t => t.pair));
      for (const { mods } of all) grouped.add(keyOf(mods));
      for (const { mods, pair, entry } of all) if (entry?.chaos != null && !open.has(pair)) settled.set(keyOf(mods), { mods, chaos: entry.chaos });
    }
    return [...settled.values(), ...this.pricedTriples().filter(({ mods }) => !grouped.has(keyOf(mods)) && this.getTriple(mods))];
  }
  /** Every three with a price, also a forgotten one: it is worth looking up again. */
  private pricedTriples(): { mods: PoolMod[]; chaos: number }[] {
    return [...this.pairs].flatMap(([key, { chaos }]) => {
      const parts = key.split('+');
      if (chaos === null || parts.length !== 3) return [];
      const mods = parts.flatMap(part => this.byKey.get(part) ?? []);
      return mods.length === 3 ? [{ mods, chaos }] : [];
    });
  }
  /** LIFTING on top of every pair with an expensive modifier, valuable or not, where enough is for sale. */
  private lifted(chaosPerDivine: number): PoolMod[][] {
    const lifting = this.pool.find(m => m.short === LIFTING), few = (a: PoolMod, b: PoolMod) => (this.get(a, b)?.offers ?? Infinity) < OFFERS_FOR_CLOSER;
    if (!lifting) return [];
    const expensive = new Set(this.pool.filter(m => this.reach(m) >= EXPENSIVE_DIVINES * chaosPerDivine));
    return this.pool.flatMap((a, i) => this.pool.slice(i + 1).flatMap(b => (expensive.has(a) || expensive.has(b)) && this.possible(a, b) && this.get(a, b)
      && !excluded(lifting, [a, b]) && !few(a, b) && !few(a, lifting) && !few(b, lifting) ? [[a, b, lifting]] : []));
  }
  /** Those whose suffix carries value itself. */
  carried(chaosPerDivine: number): PoolMod[][] {
    const valuable = (a: PoolMod, b: PoolMod) => (this.get(a, b)?.chaos ?? 0) >= VALUABLE_DIVINES * chaosPerDivine;
    const strong = this.pool.filter(m => m.tier >= 2), prefixes = strong.filter(m => m.side === 'prefix');
    return strong.filter(m => m.side === 'suffix').flatMap(suffix => {
      const partners = new Set(prefixes.filter(p => p.statId !== suffix.statId && valuable(p, suffix)));
      if (!partners.size) return [];
      return prefixes.flatMap((a, i) => prefixes.slice(i + 1).flatMap(b => a.statId !== suffix.statId && b.statId !== suffix.statId
        && (partners.has(a) || partners.has(b) || valuable(a, b)) ? [[a, b, suffix]] : []));
    });
  }

  /**
   * Every third modifier on top of every valuable pair: the best option of reveal 4 often depends on one that triples() leaves out.
   * Not where two of the three have too few offers already: then the three have no market either. The same three come once for each valuable pair in them.
   */
  private around(chaosPerDivine: number): { mods: PoolMod[]; pair: string }[] {
    const found: { mods: PoolMod[]; pair: string }[] = [];
    for (const [i, a] of this.pool.entries()) for (const b of this.pool.slice(i + 1)) {
      if ((this.get(a, b)?.chaos ?? 0) < VALUABLE_DIVINES * chaosPerDivine) continue;
      for (const third of this.pool) {
        const mods = [a, b, third];
        if (excluded(third, [a, b]) || (a.side === b.side && b.side === third.side) || [a, b].some(m => (this.get(m, third)?.offers ?? MIN_OFFERS) < MIN_OFFERS)) continue;
        found.push({ mods, pair: keyOf([a, b]) });
      }
    }
    return found;
  }
  /** Known pairs that are not wanted any more, since the tier of a modifier has changed: every average still reads them, so they must not grow old. */
  private leftPairs(): PoolMod[][] {
    return [...this.pairs.keys()].flatMap(key => {
      const [a, b, ...more] = key.split('+').map(part => this.byKey.get(part));
      return a && b && !more.length && this.possible(a, b) && !this.isWanted(a, b) ? [[a, b]] : [];
    });
  }
  /** Known prices of three that are valuable themselves. They stay fresh when their pairs lose value and triples() drops them: reveal 4 still reads them. */
  private valuableTriples(chaosPerDivine: number): PoolMod[][] {
    return this.pricedTriples().filter(t => t.chaos >= VALUABLE_DIVINES * chaosPerDivine).map(t => t.mods);
  }
  /** Everything that is looked up again and again. The same three may come more than once. */
  private kept(chaosPerDivine: number, triples = this.triples(chaosPerDivine)): PoolMod[][] {
    return [...this.wanted, ...this.leftPairs(), ...triples, ...this.around(chaosPerDivine).map(t => t.mods), ...this.lifted(chaosPerDivine), ...this.valuableTriples(chaosPerDivine)];
  }
  /** How many of those are missing or reach their age limit within this time. */
  dueWithin(ms: number, chaosPerDivine: number): number {
    return [...new Map(this.kept(chaosPerDivine).map(mods => [keyOf(mods), mods]))].filter(([key, mods]) => {
      const entry = this.pairs.get(key);
      return !entry || this.now() + ms - entry.at >= maxAge(entry, chaosPerDivine, mods.length);
    }).length;
  }
  /** The next pair or three modifiers to look up, or null while everything is recent. always: then the one closest to its age limit. */
  next(chaosPerDivine: number, always = false): PoolMod[] | null {
    let best: PoolMod[] | null = null, top = 0;
    const carried = new Set(this.carried(chaosPerDivine).map(keyOf)), triples = this.triples(chaosPerDivine), first = new Set(triples.map(keyOf));
    for (const mods of this.kept(chaosPerDivine, triples)) {
      const key = keyOf(mods), entry = this.pairs.get(key);
      if ((this.unclear.get(key) ?? 0) > this.now() || (this.reserved.get(key) ?? 0) > this.now()) continue;
      // Missing: by expected value. Known: 1 is due, 2 is twice as old as it should be.
      const urgency = entry ? (this.now() - entry.at) / maxAge(entry, chaosPerDivine, mods.length)
        : mods.length === 3 ? carried.has(key) ? MISSING_TRIPLE : first.has(key) ? this.rankSuffix(mods, chaosPerDivine) : MISSING_AROUND : 1 + Math.max(4, mods[0]!.tier + mods[1]!.tier) / 10;
      if ((always || urgency >= 1) && urgency > top) { best = mods; top = urgency; }
    }
    return best;
  }
  /** The most valuable prefixes first, so that one pair after the other is complete. Stays below MISSING_TRIPLE. */
  private rankSuffix([a, b]: PoolMod[], chaosPerDivine: number): number {
    return MISSING_SUFFIX + Math.min(0.09, (this.get(a!, b!)?.chaos ?? 0) / chaosPerDivine / 1000);
  }
  tripleProgress(chaosPerDivine: number) { const all = this.allTriples(chaosPerDivine); return { known: all.filter(mods => this.getTriple(mods)).length, wanted: all.length }; }
  progress() { return { known: this.wanted.filter(([a, b]) => this.get(a, b)).length, wanted: this.wanted.length }; }
  /** Share of the wanted pairs with this modifier that have been looked up. */
  coverage(mod: PoolMod): number {
    const own = this.wanted.filter(([a, b]) => a === mod || b === mod);
    return own.length ? own.filter(([a, b]) => this.get(a, b)).length / own.length : 0;
  }
}
