/** What a Heart is worth with each option: expected value for reveals 1 to 3, best combination for reveal 4. */
import { fit } from './heart-fit.js';
import { excluded, sideOf, type PoolMod } from './heart-pool.js';
import type { PairTable } from './heart-table.js';

/** A Heart without a wanted pair is still reforging material. */
export const MATERIAL_CHAOS = 10;
/**
 * What a finished Heart brings in an average. reforge: up to this many chaos it is reforged, so it counts as material and not as its price. Flask Charges beat Mana to Life Cost by 2 to 1.9 divines
 * only through Hearts for 0.7 to 1 divine, which all end up as Reforge (27 Dec 2026).
 */
export const kept = (chaos: number, reforge: number) => chaos <= reforge ? Math.min(chaos, MATERIAL_CHAOS) : chaos;
const OFFERED = 3;

/** Expected best of three different modifiers drawn at random, when the best one is always taken. */
export function expectedBest(values: number[], weights?: number[]): number { return bestOf(values.map(v => [v]), weights)[0] ?? 0; }
/** The same for several numbers of each modifier: the first one decides which is taken. */
function bestOf(rows: number[][], weights?: number[]): number[] {
  // For independent weights, each unordered triple has mass w1*w2*w3. In ascending
  // order the winner contributes its weight times the total mass of earlier pairs.
  if (rows.length > OFFERED && weights?.some(w => w !== 1)) {
    const order = rows.map((row, i) => ({ row, w: weights[i] ?? 1 })).sort((a, b) => a.row[0]! - b.row[0]!);
    let singles = 0, pairs = 0, total = 0;
    const sum = rows[0]!.map(() => 0);
    for (const { row, w } of order) {
      for (let i = 0; i < row.length; i++) sum[i]! += row[i]! * w * pairs;
      total += w * pairs;
      pairs += w * singles;
      singles += w;
    }
    return sum.map(n => n / total);
  }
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
 * Before enough draws are known each modifier is equally likely. A Heart is worth its best pair or, where prices are known, its best three modifiers.
 * worth: live price of exactly these modifiers, if known. It counts instead of the table's prices for some of them.
 */
export function expectedValue(table: Pairs, taken: PoolMod[], nextSlot: number, triples: { mods: PoolMod[]; chaos: number }[] = [], worth = 0): number {
  return prospects(table, taken, nextSlot, triples, worth).chaos;
}
/** The expected value, and how likely the Heart ends up at each of these prices or above (goals, none of them within the limit for reforging), when the option with the highest one is always taken. reforge: see kept. */
export function prospects(table: Pairs, taken: PoolMod[], nextSlot: number, triples: { mods: PoolMod[]; chaos: number }[] = [], worth = 0, goals: number[] = [], reforge = 0): { chaos: number; chances: number[] } {
  const withMod = new Map<PoolMod, { others: PoolMod[]; chaos: number }[]>();
  for (const { mods, chaos } of triples) for (const mod of mods) withMod.set(mod, [...withMod.get(mod) ?? [], { others: mods.filter(m => m !== mod), chaos }]);
  const together = (mod: PoolMod, mods: PoolMod[]) => {
    let top = 0;
    if (mods.length > 1) for (const { others, chaos } of withMod.get(mod) ?? []) if (chaos > top && mods.includes(others[0]!) && mods.includes(others[1]!)) top = chaos;
    return top;
  };
  const known = new Map<string, number[]>();
  const visit = (mods: PoolMod[], best: number, slot: number): number[] => {
    if (slot > 4) return [kept(best, reforge), ...goals.map(goal => best >= goal ? 1 : 0)];
    const key = `${slot}|${mods.map(m => m.key).sort().join('|')}`, cached = known.get(key);
    if (cached !== undefined) return cached;
    const values = [], weights: number[] = [];
    for (const mod of table.pool) {
      if (mod.side !== sideOf(slot) || excluded(mod, mods)) continue;
      let value = Math.max(best, together(mod, mods));
      for (const other of mods) value = Math.max(value, pairValue(table, mod, other));
      weights.push(mod.weight ?? 1);
      values.push(visit([...mods, mod], value, slot + 1));
    }
    const result = values.length ? bestOf(values, weights) : [0, ...goals.map(() => 0)];
    known.set(key, result);
    return result;
  };
  let best = Math.max(MATERIAL_CHAOS, worth);
  if (!worth) for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) best = Math.max(best, pairValue(table, a, b), together(a, taken));
  const [chaos, ...chances] = visit(taken, best, nextSlot);
  return { chaos: chaos!, chances };
}

/** What the modifiers fetch as they are, null while no price says so. */
export function worthNow(table: Pairs & Pick<PairTable, 'getTriple'>, known: PoolMod[]): number | null {
  const prices = [...known.flatMap((a, i) => known.slice(i + 1).map(b => table.get(a, b)?.chaos)), known.length === 3 ? table.getTriple(known)?.chaos : null].flatMap(p => p ?? []);
  return prices.length ? Math.max(...prices) : null;
}

/**
 * What a Heart still needs to be worth more, by known prices. sets: each one alone is enough, all of its modifiers are needed; the dearest first.
 * from, to: the least and the most the Heart can become in this range, whether named or not. It used to start at the price of the named ones: "4.9 div" for a colour that begins at 1.2
 * and mostly ends below 2 (27 Dec 2026). more: there are others, too many or too rare to name.
 */
export type Step = { sets: PoolMod[][]; from: number; to: number; more: boolean };
const setKey = (mods: PoolMod[]) => mods.map(m => m.key).sort().join('|');
/** One step for each range of prices between two limits, the last one open: the fewest modifiers that lead there. Null: nothing better than now does. */
export function steps(table: Pairs, known: PoolMod[], nextSlot: number, triples: { mods: PoolMod[]; chaos: number }[], now: number, limits: number[]): (Step | null)[] {
  const suffixes = Math.max(0, 4 - nextSlot), all: { missing: PoolMod[]; chaos: number }[] = [], together = new Map(triples.map(t => [setKey(t.mods), t.chaos]));
  // What the Heart is worth with them: one of them can bring more with something else in it, and then no Heart ends at the price of the set (30 % of the lines, 27 Dec 2026).
  // What the modifiers taken fetch among themselves is the present value, which a live price may have replaced.
  const worth = (missing: PoolMod[], chaos: number) => {
    const mods = [...missing, ...known];
    for (const [i, a] of missing.entries()) for (const [j, b] of mods.slice(i + 1).entries()) {
      chaos = Math.max(chaos, pairValue(table, a, b));
      for (const c of mods.slice(i + j + 2)) chaos = Math.max(chaos, together.get(setKey([a, b, c])) ?? 0);
    }
    return chaos;
  };
  const look = (mods: PoolMod[], chaos: number | null | undefined) => {
    const missing = mods.filter(m => !known.includes(m)), prefixes = missing.filter(m => m.side === 'prefix').length;
    if (chaos == null || chaos <= now || !missing.length || prefixes > 1 || missing.length - prefixes > suffixes || missing.some((m, i) => excluded(m, [...known, ...missing.slice(0, i)]))) return;
    all.push({ missing, chaos: worth(missing, chaos) });
  };
  for (const [i, a] of table.pool.entries()) for (const b of table.pool.slice(i + 1)) look([a, b], table.get(a, b)?.chaos);
  for (const { mods, chaos } of triples) look(mods, chaos);
  all.sort((a, b) => a.missing.length - b.missing.length || b.chaos - a.chaos);
  const dearer = new Set<PoolMod>(), result: (Step | null)[] = [];
  for (let zone = limits.length - 1; zone >= 0; zone--) {
    const here = all.filter(s => s.chaos >= limits[zone]! && s.chaos < (limits[zone + 1] ?? Infinity));
    // Whatever includes a modifier that leads further up by itself ends up there.
    const left = here.filter(s => !s.missing.some(m => dearer.has(m))), fewest = left[0]?.missing.length;
    if (!fewest) { result.unshift(null); continue; }
    const sets = new Map(left.filter(s => s.missing.length === fewest).reverse().map(s => [s.missing.map(m => m.key).sort().join('|'), s]));
    const same = [...sets.values()].reverse(), named = fewest === 1 ? same : same.slice(0, 1);
    if (fewest === 1) for (const { missing } of named) dearer.add(missing[0]!);
    const prices = left.map(s => s.chaos), least = Math.min(...prices), most = Math.max(...prices);
    // Reached with one of the named sets, perhaps together with something else.
    const leads = (chaos: number) => left.some(s => s.chaos === chaos && named.some(n => n.missing.every(m => s.missing.includes(m))));
    result.unshift({ sets: named.map(s => s.missing), from: least, to: most, more: same.length > named.length || !leads(least) || !leads(most) });
  }
  return result;
}

type OmenTable = Pairs & Pick<PairTable, 'isWanted' | 'getTriple' | 'allTriples'>;
/** The gain comes from asking prices and rare hits, the cost is certain. */
export const OMEN_MARGIN = 0.2;
export function worthOmen(gain: number, cost: number | null): boolean {
  return cost !== null && gain > cost * (1 + OMEN_MARGIN);
}

/** Once paid for, reroll when even the best of the three is below the average of a fresh draw. */
function drawValue(mods: PoolMod[], values: number[]) {
  const weights = mods.map(m => m.weight ?? 1);
  const plain = expectedBest(values, weights);
  return { plain, withOmen: expectedBest(values.map(v => Math.max(v, plain)), weights) };
}

/** Both ways of playing reveal 3 can still buy an omen for reveal 4. Decide and pay for it
 * separately for each possible suffix, before comparing the three options of reveal 3.
 * worths: live prices of the taken modifiers together with one of these suffixes. */
export function thirdOmenValue(table: OmenTable, taken: PoolMod[], divine: number, cost: number | null, worths?: ReadonlyMap<PoolMod, number>, reforge = 0) {
  const eligible = table.pool.filter(m => m.side === 'suffix' && !excluded(m, taken));
  const triples = table.allTriples(divine);
  let missing = 0, missingTriples = 0;
  const values = eligible.map(mod => {
    const last = lastReveal(table, [...taken, mod], divine, cost, worths?.get(mod) ?? 0, reforge, triples);
    missing += last.missing;
    missingTriples += last.missingTriples;
    return last.net;
  });
  const count = eligible.length || 1;
  return { ...drawValue(eligible, values), missing: missing / count, missingTriples: missingTriples / count };
}

/** Compare suffixes by net return. The bars still describe prices of the finished Heart. */
export function lastReveal(table: OmenTable, taken: PoolMod[], divine: number, cost: number | null, worth = 0, reforge = 0, triples = table.allTriples(divine)) {
  const last = omenValue(table, taken, divine, worth, reforge, triples);
  const use = cost !== null && worthOmen(last.withOmen - last.plain, cost);
  const net = use ? last.withOmen - cost : last.plain;
  return { net, use, chance: (limit: number) => last.chance(limit, use), missing: last.missing, missingTriples: last.missingTriples };
}

/**
 * The omen shows the options of reveal 4 a second time if wanted, so it pays when the first three are worse than average.
 * worth: live price of the three modifiers together, if known. It counts instead of the table's prices for two of them.
 * finals: what the Heart is worth with one of these prefixes, where a live search told. It counts instead of the table's prices for that prefix.
 * reforge: see kept.
 * missing: share of the pairs that matter for reveal 4 and have no price yet.
 * missingTriples: the same for three modifiers together, 0 if none of them is worth a search.
 * top: the prefix that makes the Heart worth most, of equals one in finals. Null if none adds anything.
 */
export function omenValue(table: OmenTable, taken: PoolMod[], chaosPerDivine: number, worth = 0, reforge = 0, all = table.allTriples(chaosPerDivine), finals?: ReadonlyMap<PoolMod, number>) {
  const triples = all.flatMap(mods => {
    const open = mods.filter(m => !taken.includes(m));
    return open.length === 1 && open[0]!.side === 'prefix' && !excluded(open[0]!, taken) ? [{ mod: open[0]!, entry: table.getTriple(mods) }] : [];
  });
  let floor = Math.max(MATERIAL_CHAOS, worth), wanted = 0, unknown = 0;
  if (!worth) for (const [i, a] of taken.entries()) for (const b of taken.slice(i + 1)) floor = Math.max(floor, pairValue(table, a, b), table.getTriple(taken)?.chaos ?? 0);
  const eligible = table.pool.filter(m => m.side === 'prefix' && !excluded(m, taken));
  const values = eligible.map(mod => {
    for (const other of taken) if (table.isWanted(mod, other)) { wanted++; if (!table.get(mod, other)) unknown++; }
    const final = finals?.get(mod);
    if (final !== undefined) return kept(Math.max(floor, final), reforge);
    return kept(Math.max(floor, ...taken.map(other => pairValue(table, mod, other)), ...triples.map(t => t.mod === mod ? t.entry?.chaos ?? 0 : 0)), reforge);
  });
  const draw = drawValue(eligible, values);
  const top = eligible.map((mod, i) => ({ mod, chaos: values[i]! })).filter(o => o.chaos > kept(floor, reforge))
    .sort((a, b) => b.chaos - a.chaos || Number(finals?.has(b.mod) ?? false) - Number(finals?.has(a.mod) ?? false))[0] ?? null;
  const above = (limit: number) => expectedBest(values.map(v => Number(v >= limit)), eligible.map(m => m.weight ?? 1));
  // The final price reaches the goal either immediately on a kept draw, or after a reroll.
  const chance = (limit: number, reroll: boolean) => reroll ? above(Math.max(limit, draw.plain)) + (1 - above(draw.plain)) * above(limit) : above(limit);
  return { ...draw, top, chance, missing: wanted ? unknown / wanted : 0,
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

/** More than twice what a pair of a weak modifier counts, so that those are not searched beside it. */
const TOGETHER = 30;
/** Only for the order of searches while a pair has no price yet. Two that strengthen each other are sold together, however few want either of them alone. */
const guess = (a: PoolMod, b: PoolMod) => Math.max([0, 0, 5, 10, 25, 40, 60][a.tier + b.tier]!, fit(a, [b]).good ? TOGETHER : 0);
/** Pairs of the fourth options worth a live search, most promising first. A clear favourite needs just one. */
export function livePairs(table: Pairs, taken: PoolMod[], options: PoolMod[], max: number): { option: PoolMod; partner: PoolMod }[] {
  const all = options.flatMap(option => taken.filter(t => t.statId !== option.statId)
    .map(partner => { const entry = table.get(option, partner); return { option, partner, value: entry ? entry.chaos ?? 0 : guess(option, partner) }; }))
    .sort((a, b) => b.value - a.value);
  return all.filter(p => p.value > 0 && p.value >= all[0]!.value * 0.4).slice(0, max).map(({ option, partner }) => ({ option, partner }));
}

/** Up to this price in divines a Heart is only reforging material. The user can choose another limit. */
const REFORGE_UP_TO = 1;
/** The limit in chaos. From one divine on the player reads one decimal: whatever reads like the limit counts as the limit. Below that prices are shown in chaos. */
export const reforgeLimit = (divines: number, divine: number) => (divines < 0.95 ? divines : divines + 0.049) * divine;
/** From here on one divine more or less is a small step; cheaper Hearts are listed in chaos. */
const WHOLE_DIVINES_FROM = 5;
export type Rival = { chaos: number; rolls: (number | null)[]; seller?: string | undefined };
/** next: without rivals, the cheapest offer above the value with rolls at least as good, 0 if none was loaded. */
export type Listing = { reforge: true; rivals: number; from: number } | { reforge: false; amount: number; currency: 'div' | 'c'; rivals: number; from: number; next: number };

/** Offers with rolls at least as good as these, the cheapest first. */
export function asGoodAs(own: (number | null)[], offers: Rival[]): Rival[] {
  return offers.filter(o => own.every((roll, i) => {
    const theirs = o.rolls[i];
    return roll === null || (theirs != null && (roll < 0 ? theirs <= roll : theirs >= roll));
  })).sort((a, b) => a.chaos - b.chaos);
}
/** Two sellers ask about the same when the second price is at most this much higher. */
const AGREE = 1.25;
/** Beyond that the two are more likely dreaming than right: slightly worse rolls are for sale at the market price. */
const MOST_FOR_ROLLS = 3;
/**
 * The market price counts rolls up to a tenth lower than the own ones, which is a third of the range for Energy Shield. When two sellers ask about the same for rolls
 * at least as good, the cheaper of them says what these rolls fetch: 59 % Energy Shield, 13 % Lightning, 1 % Mana on Kill was 5 divine by the market, 14 and 17 by rolls (26 Dec 2026).
 */
export function priceForRolls(market: number, own: (number | null)[], offers: Rival[], premium = false): number {
  return agreedPrice(market, asGoodAs(own, offers), premium);
}

/** Comparable offers, cheapest first. Offers without a seller's name cannot be told apart. */
export function agreedPrice(market: number, sorted: Rival[], premium: boolean): number {
  const asGood = sorted.filter(o => o.seller), first = asGood[0], second = asGood.find(o => o.seller !== first?.seller);
  if (!first || !second || first.chaos <= market || second.chaos > first.chaos * AGREE) return market;
  if (first.chaos <= market * MOST_FOR_ROLLS) return first.chaos;
  // Above 3x, require a high roll or full Heart and a third independent ask in the same band.
  return premium && asGood.some(o => o.seller !== first.seller && o.seller !== second.seller && o.chaos <= first.chaos * AGREE)
    ? first.chaos : market;
}

/** So many sellers in a search for the own rolls say what those fetch, even if they do not agree. */
const ENOUGH_EQUALS = 3;
/**
 * The price by a search that asked for the own rolls or better: nobody sells such a Heart for less than the cheapest of them. Two sellers alone still have to agree, and far above the market all have to.
 */
export function priceAmongEquals(market: number, equals: Rival[], premium: boolean): number {
  const sorted = equals.filter(o => o.seller).sort((a, b) => a.chaos - b.chaos), first = sorted[0]?.chaos ?? 0, agreed = agreedPrice(market, sorted, premium);
  return agreed === market && first > market && first <= market * MOST_FOR_ROLLS && new Set(sorted.map(o => o.seller)).size >= ENOUGH_EQUALS ? first : agreed;
}

/**
 * Quick sale undercuts comparable offers. A discount or rounding must never turn a sale into a reforge.
 */
export function listingPrice(value: number, divine: number, own: (number | null)[], offers: Rival[], reforgeUpTo = REFORGE_UP_TO, quick = true): Listing {
  const limit = reforgeLimit(reforgeUpTo, divine);
  if (value <= limit) return { reforge: true, rivals: 0, from: 0 };
  const asGood = asGoodAs(own, offers).map(o => o.chaos);
  const rivals = asGood.filter(chaos => chaos <= value * 1.001).length, from = rivals ? asGood[0]! : 0, next = rivals ? 0 : asGood[0] ?? 0, target = quick && rivals ? value * 0.9 : value;
  const whole = Math.round(target / divine), isWhole = Math.abs(target / divine - whole) < 0.03 && !(next && whole * divine > next);
  const inDivines = whole >= 1 && (target >= WHOLE_DIVINES_FROM * divine || isWhole);
  const step = inDivines ? divine : 5, steps = Math.round(target / step), price = (quick && rivals && steps * step >= value * 0.99) || (next && steps * step > next) ? steps - 1 : steps;
  if (price * step <= limit) return { reforge: false, amount: Math.max(1, Math.floor(value), Math.floor(limit) + 1), currency: 'c', rivals, from, next };
  return { reforge: false, amount: inDivines ? price : price * step, currency: inDivines ? 'div' : 'c', rivals, from, next };
}
