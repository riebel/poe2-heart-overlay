/** What a Heart is worth with each option: expected value for reveals 1 to 3, best combination for reveal 4. */
import { excluded, sideOf, type PoolMod } from './heart-pool.js';
import type { PairTable } from './heart-table.js';

/** A Heart without a wanted pair is still reforging material. */
export const MATERIAL_CHAOS = 10;
const OFFERED = 3;

/** Expected best of three different modifiers drawn at random, when the best one is always taken. */
export function expectedBest(values: number[]): number { return bestOf(values.map(v => [v]))[0] ?? 0; }
/** The same for several numbers of each modifier: the first one decides which is taken. */
function bestOf(rows: number[][]): number[] {
  const sorted = [...rows].sort((a, b) => a[0]! - b[0]!), n = sorted.length;
  if (n <= OFFERED) return sorted.at(-1) ?? [];
  const draws = n * (n - 1) * (n - 2) / 6, sum = sorted[0]!.map(() => 0);
  for (const [i, row] of sorted.entries()) for (const [k, value] of row.entries()) sum[k]! += value * (i * (i - 1) / 2) / draws;
  return sum;
}

type Pairs = Pick<PairTable, 'get' | 'pool'>;
const pairValue = (table: Pairs, a: PoolMod, b: PoolMod) => table.get(a, b)?.chaos ?? 0;

/**
 * Expected value of a Heart that has these modifiers and still gets the reveals from nextSlot on.
 * Every modifier counts as equally likely, and a Heart is worth its best pair or, where prices are known, its best three modifiers.
 * worth: live price of exactly these modifiers, if known. It counts instead of the table's prices for some of them.
 */
export function expectedValue(table: Pairs, taken: PoolMod[], nextSlot: number, triples: { mods: PoolMod[]; chaos: number }[] = [], worth = 0): number {
  return prospects(table, taken, nextSlot, triples, worth).chaos;
}
/** The expected value, and how likely the Heart ends up at each of these prices or above, and with all of the wanted modifiers, when the option with the highest one is always taken. */
export function prospects(table: Pairs, taken: PoolMod[], nextSlot: number, triples: { mods: PoolMod[]; chaos: number }[] = [], worth = 0, goals: number[] = [], wanted: PoolMod[] = []): { chaos: number; chances: number[]; hit: number } {
  const withMod = new Map<PoolMod, { others: PoolMod[]; chaos: number }[]>();
  for (const { mods, chaos } of triples) for (const mod of mods) withMod.set(mod, [...withMod.get(mod) ?? [], { others: mods.filter(m => m !== mod), chaos }]);
  const together = (mod: PoolMod, mods: PoolMod[]) => {
    let top = 0;
    if (mods.length > 1) for (const { others, chaos } of withMod.get(mod) ?? []) if (chaos > top && mods.includes(others[0]!) && mods.includes(others[1]!)) top = chaos;
    return top;
  };
  const known = new Map<string, number[]>();
  const visit = (mods: PoolMod[], best: number, slot: number): number[] => {
    if (slot > 4) return [best, ...goals.map(goal => best >= goal ? 1 : 0), wanted.every(m => mods.includes(m)) ? 1 : 0];
    const key = `${slot}|${mods.map(m => m.key).sort().join('|')}`, cached = known.get(key);
    if (cached !== undefined) return cached;
    const values = [];
    for (const mod of table.pool) {
      if (mod.side !== sideOf(slot) || excluded(mod, mods)) continue;
      let value = Math.max(best, together(mod, mods));
      for (const other of mods) value = Math.max(value, pairValue(table, mod, other));
      values.push(visit([...mods, mod], value, slot + 1));
    }
    const result = values.length ? bestOf(values) : [0, ...goals.map(() => 0), 0];
    known.set(key, result);
    return result;
  };
  let best = Math.max(MATERIAL_CHAOS, worth);
  if (!worth) for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) best = Math.max(best, pairValue(table, a, b), together(a, taken));
  const [chaos, ...chances] = visit(taken, best, nextSlot);
  return { chaos: chaos!, hit: chances.pop()!, chances };
}

/**
 * The most a Heart with these modifiers can still become, by known prices, and what it needs for that (empty: it is there already).
 * now: what the modifiers fetch as they are, null while no price says so. worth: as for the expected value.
 */
export function bestCase(table: Pairs & Pick<PairTable, 'getTriple' | 'allTriples'>, known: PoolMod[], nextSlot: number, chaosPerDivine: number, worth = 0): { chaos: number; missing: PoolMod[]; now: number | null } | null {
  const suffixes = Math.max(0, 4 - nextSlot);
  let best: { chaos: number; missing: PoolMod[] } | null = worth ? { chaos: worth, missing: [] } : null, now: number | null = worth || null;
  const look = (mods: PoolMod[], chaos: number | null | undefined) => {
    const missing = mods.filter(m => !known.includes(m)), prefixes = missing.filter(m => m.side === 'prefix').length;
    if (chaos == null || (worth && !missing.length) || missing.length === mods.length || missing.some(m => excluded(m, known)) || prefixes > 1 || missing.length - prefixes > suffixes) return;
    if (!missing.length) now = Math.max(now ?? 0, chaos);
    if (!best || chaos > best.chaos || (chaos === best.chaos && missing.length < best.missing.length)) best = { chaos, missing };
  };
  for (const mod of known) for (const other of table.pool) if (other !== mod) look([mod, other], table.get(mod, other)?.chaos);
  for (const mods of table.allTriples(chaosPerDivine)) look(mods, table.getTriple(mods)?.chaos);
  return best && { ...(best as { chaos: number; missing: PoolMod[] }), now };
}

/**
 * The omen shows the options of reveal 4 a second time if wanted, so it pays when the first three are worse than average.
 * worth: live price of the three modifiers together, if known. It counts instead of the table's prices for two of them.
 * missing: share of the pairs that matter for reveal 4 and have no price yet.
 * missingTriples: the same for three modifiers together, 0 if none of them is worth a search.
 */
export function omenValue(table: Pairs & Pick<PairTable, 'isWanted' | 'getTriple' | 'allTriples'>, taken: PoolMod[], chaosPerDivine: number, worth = 0): { plain: number; withOmen: number; missing: number; missingTriples: number } {
  const triples = table.allTriples(chaosPerDivine).flatMap(mods => {
    const open = mods.filter(m => !taken.includes(m));
    return open.length === 1 && open[0]!.side === 'prefix' && !excluded(open[0]!, taken) ? [{ mod: open[0]!, entry: table.getTriple(mods) }] : [];
  });
  let floor = Math.max(MATERIAL_CHAOS, worth), wanted = 0, unknown = 0;
  if (!worth) for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) floor = Math.max(floor, pairValue(table, a, b), table.getTriple(taken)?.chaos ?? 0);
  const values = table.pool.filter(m => m.side === 'prefix' && !excluded(m, taken)).map(mod => {
    for (const other of taken) if (table.isWanted(mod, other)) { wanted++; if (!table.get(mod, other)) unknown++; }
    return Math.max(floor, ...taken.map(other => pairValue(table, mod, other)), ...triples.map(t => t.mod === mod ? t.entry?.chaos ?? 0 : 0));
  });
  const plain = expectedBest(values);
  return { plain, withOmen: expectedBest(values.map(v => Math.max(v, plain))), missing: wanted ? unknown / wanted : 0,
    missingTriples: triples.length ? triples.filter(t => !t.entry).length / triples.length : 0 };
}

/** The most valuable known partner of a modifier among the given ones. */
export function bestPartner(table: Pairs, mod: PoolMod, among: PoolMod[]): { partner: PoolMod; chaos: number; at: number } | null {
  let best: { partner: PoolMod; chaos: number; at: number } | null = null;
  for (const partner of among) {
    const entry = partner === mod ? undefined : table.get(mod, partner);
    if (entry?.chaos != null && entry.chaos > (best?.chaos ?? 0)) best = { partner, chaos: entry.chaos, at: entry.at };
  }
  return best;
}

/** Only for the order of searches while a pair has no price yet. */
const guess = (a: PoolMod, b: PoolMod) => [0, 0, 5, 10, 25, 40, 60][a.tier + b.tier]!;
/** Pairs of the fourth options worth a live search, most promising first. A clear favourite needs just one. */
export function livePairs(table: Pairs, taken: PoolMod[], options: PoolMod[], max: number): { option: PoolMod; partner: PoolMod }[] {
  const all = options.flatMap(option => taken.filter(t => t.statId !== option.statId)
    .map(partner => { const entry = table.get(option, partner); return { option, partner, value: entry ? entry.chaos ?? 0 : guess(option, partner) }; }))
    .sort((a, b) => b.value - a.value);
  return all.filter(p => p.value > 0 && p.value >= all[0]!.value * 0.4).slice(0, max).map(({ option, partner }) => ({ option, partner }));
}

/** Up to this price, in chaos or as a divine worth no more, a Heart is only reforging material. The user can choose another limit. */
const REFORGE_UP_TO_CHAOS = 25;
/** From here on one divine more or less is a small step; cheaper Hearts are listed in chaos. */
const WHOLE_DIVINES_FROM = 5;
export type Rival = { chaos: number; rolls: (number | null)[] };
/** Rivals with reforge: the value was enough, but equal offers leave too little to ask. */
export type Listing = { reforge: true; rivals: number; from: number } | { reforge: false; amount: number; currency: 'div' | 'c'; rivals: number; from: number };

/**
 * What to ask for a finished Heart. Buyers take the cheapest of equal offers: where rolls at least as good are for sale
 * up to the market value, ask about a tenth less, otherwise the value itself. Trade prices are whole numbers.
 */
export function listingPrice(value: number, divine: number, own: (number | null)[], offers: Rival[], reforgeUpTo = REFORGE_UP_TO_CHAOS): Listing {
  if (value <= reforgeUpTo) return { reforge: true, rivals: 0, from: 0 };
  const asGood = offers.filter(o => o.chaos <= value * 1.001 && own.every((roll, i) => {
    const theirs = o.rolls[i];
    return roll === null || (theirs != null && (roll < 0 ? theirs <= roll : theirs >= roll));
  }));
  const rivals = asGood.length, from = rivals ? Math.min(...asGood.map(o => o.chaos)) : 0, target = rivals ? value * 0.9 : value;
  const whole = Math.round(target / divine), isWhole = Math.abs(target / divine - whole) < 0.03;
  const inDivines = whole >= 1 && (target >= WHOLE_DIVINES_FROM * divine || isWhole);
  const step = inDivines ? divine : 5, steps = Math.round(target / step), price = rivals && steps * step >= value * 0.99 ? steps - 1 : steps;
  if (price * step <= reforgeUpTo) return { reforge: true, rivals, from };
  return { reforge: false, amount: inDivines ? price : price * step, currency: inDivines ? 'div' : 'c', rivals, from };
}
