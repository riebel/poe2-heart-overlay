/**
 * Looks for combinations of three modifiers that are worth more than their pairs tell. All of them would take the server weeks, so it learns from what it has found:
 * modifiers and pairs that lifted a price before are tried with others first. Replayed on 143 known ones it found 80 % of the dear ones after 84 searches, in any order it took 115 (26 Dec 2026).
 * It remembers nothing itself: everything it knows is in the table, so it goes on after a restart and unlearns what the market has forgotten.
 */
import { excluded, type PoolMod } from './heart-pool.js';
import { EXPENSIVE_DIVINES, OFFERS_FOR_CLOSER, type PairTable } from './heart-table.js';

/** From here on a combination is dear, and below it its pairs are cheap. Prices are mostly whole divines: between 1 and 2. */
const DEAR_DIVINES = 1.5;
/** Every fifth goes to any combination: what lifts a price without being known for it is found in no other way, also when the market changes. */
const CURIOUS = 0.2;
/** So many searches without a hit weigh as much as knowing nothing, for a pair and for a modifier. */
const PAIR_DOUBT = 2, MOD_DOUBT = 4;
/** Prices of the table come in waves. The server does about 150 searches in this time: with more than this many due soon it gets ahead of the wave instead, otherwise prices came up to two hours late. */
const SOON_MS = 2 * 3600000, MOST_SOON = 100;
const PAIRS = [[0, 1], [0, 2], [1, 2]] as const;

type Tried = { dear: number; all: number };
export class TableScout {
  constructor(private readonly table: PairTable, private readonly random = Math.random) {}

  /** The most promising combination that nobody has looked up, or null when there is none left or the table needs the searches. */
  next(chaosPerDivine: number): PoolMod[] | null {
    if (this.table.dueWithin(SOON_MS, chaosPerDivine) >= MOST_SOON) return null;
    const open = this.open(chaosPerDivine);
    if (!open.length) return null;
    if (this.random() < CURIOUS) return open[Math.floor(this.random() * open.length)]!;
    const score = this.learn(chaosPerDivine);
    return open.map(mods => ({ mods, score: score(mods) })).reduce((top, one) => one.score > top.score ? one : top).mods;
  }

  /** Every combination that is possible on a Heart, has an expensive modifier, only cheap pairs with enough for sale, and no recent answer. */
  open(chaosPerDivine: number): PoolMod[][] {
    const { pool } = this.table, found: PoolMod[][] = [], expensive = new Set(pool.filter(m => this.table.reach(m) >= EXPENSIVE_DIVINES * chaosPerDivine));
    const fits = pool.map(a => pool.map(b => {
      const pair = a === b || excluded(a, [b]) ? undefined : this.table.get(a, b);
      return !!pair && pair.offers >= OFFERS_FOR_CLOSER && (pair.chaos ?? Infinity) < DEAR_DIVINES * chaosPerDivine;
    }));
    for (let a = 0; a < pool.length; a++) for (let b = a + 1; b < pool.length; b++) if (fits[a]![b]) for (let c = b + 1; c < pool.length; c++) {
      if (!fits[a]![c] || !fits[b]![c]) continue;
      const mods = [pool[a]!, pool[b]!, pool[c]!];
      if (mods.some(m => expensive.has(m)) && !mods.every(m => m.side === mods[0]!.side) && this.table.isOpen(mods)) found.push(mods);
    }
    return found;
  }

  /** How promising a combination is by those looked up before. One without a price was no hit either. */
  learn(chaosPerDivine: number): (mods: PoolMod[]) => number {
    const tried = new Map<string, Tried>(), total: Tried = { dear: 0, all: 0 };
    for (const { mods, chaos } of this.table.answers()) {
      if (PAIRS.some(([a, b]) => (this.table.get(mods[a]!, mods[b]!)?.chaos ?? 0) >= DEAR_DIVINES * chaosPerDivine)) continue;
      const dear = (chaos ?? 0) >= DEAR_DIVINES * chaosPerDivine ? 1 : 0;
      for (const one of [total, ...[...mods.map(m => m.key), ...pairKeys(mods)].map(key => tried.get(key) ?? tried.set(key, { dear: 0, all: 0 }).get(key)!)]) { one.dear += dear; one.all++; }
    }
    const usual = (total.dear + 1) / (total.all + 5);
    const share = (key: string, doubt: number) => { const { dear, all } = tried.get(key) ?? { dear: 0, all: 0 }; return (dear + doubt * usual) / (all + doubt); };
    return mods => Math.max(...pairKeys(mods).map(key => share(key, PAIR_DOUBT))) + Math.max(...mods.map(m => share(m.key, MOD_DOUBT))) / 2;
  }
}
const pairKeys = (mods: PoolMod[]) => PAIRS.map(([a, b]) => [mods[a]!.key, mods[b]!.key].sort().join('+'));
