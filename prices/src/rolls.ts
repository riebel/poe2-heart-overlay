import type { PoolMod, StatFilter } from './heart-pool.js';
import { resolveMod, type StatEntry } from './mods.js';
import type { PairTable } from './heart-table.js';
import type { Rival } from './heart-advice.js';

export type Rolled = { mod: PoolMod; value: number | null };
export type SeenOffer = { chaos: number; rolls: Map<string, number | null>; seller: string | undefined };
/** Static and implausible rolls provide no evidence for a premium. */
export function quality({ mod: { range }, value }: Rolled): number | undefined {
  if (!range || value == null) return;
  const [low, high] = range, n = Math.abs(value);
  return high > low && n >= low && n <= high ? (n - low) / (high - low) : undefined;
}

/** Forecast only. The table sample contains one ask per seller. Require at least two
 * similarly priced comparisons and shrink any premium toward the ordinary quote.
 * Compare only revealed rolls, without projecting max rolls onto future reveals. */
export function forecast(table: PairTable, known: Rolled[], divine: number, now: number) {
  const high = new Map(known.filter(o => (quality(o) ?? 0) >= 0.75).map(o => [o.mod, o]));
  const entry = (mods: PoolMod[]) => {
    const found = table.getTriple(mods);
    if (!found?.chaos || !found.sample || now - found.at > 12 * 3600000 || !mods.some(m => high.has(m))) return found;
    const keys = mods.map(m => m.key).sort();
    const seen = known.filter(o => mods.includes(o.mod) && o.value !== null);
    const [a, b] = found.sample.filter(s => seen.every(o => {
      const n = s.rolls[keys.indexOf(o.mod.key)];
      return n != null && (o.value! < 0 ? n <= o.value! : n >= o.value!);
    })).map(s => s.chaos).sort((x, y) => x - y);
    if (!a || !b || a <= found.chaos || b > a * 1.25) return found;
    const chaos = found.chaos + Math.min(found.chaos * 0.5, (a - found.chaos) / 2);
    return { ...found, chaos };
  };
  // Memoize by identity for the recursive outlook.
  const pairs = new Map<PoolMod, Map<PoolMod, ReturnType<typeof entry>>>();
  return {
    pool: table.pool, getTriple: entry, isWanted: table.isWanted.bind(table), allTriples: table.allTriples.bind(table),
    get(a: PoolMod, b: PoolMod) {
      if (!high.has(a) && !high.has(b)) return table.get(a, b);
      let row = pairs.get(a);
      if (!row) pairs.set(a, row = new Map());
      if (!row.has(b)) row.set(b, entry([a, b]));
      return row.get(b);
    },
    triples: () => table.settledTriples(divine).map(({ mods, chaos }) => ({ mods, chaos: entry(mods)?.chaos ?? chaos })),
  };
}

/** Decode every mod once. Never send seller names or raw item text to the table. */
export function decodeRolls(lines: string[], entries: StatEntry[]) {
  const rolls = new Map<string, number | null>();
  for (const line of lines) {
    try {
      const { statId, value } = resolveMod(line, entries);
      rolls.set(statId, rolls.has(statId) ? null : value);
    } catch { /* unknown modifier */ }
  }
  return rolls;
}

function complete(heart: Rolled[], rolls: Map<string, number | null>) {
  return heart.every(({ mod, value }) => {
    const n = rolls.get(mod.statId);
    return value !== null && n != null && (!mod.range || (Math.abs(n) >= mod.range[0] && Math.abs(n) <= mod.range[1]));
  });
}

/** Reuse a complete broader search for stricter rolls on the same mods. A partial page
 * cannot tell us how many other matches there were. Unknown rolls are never filtered out. */
export function narrow(from: StatFilter[], to: StatFilter[], offers: number, rows: SeenOffer[]) {
  if (!offers || offers !== rows.length || from.length !== to.length) return;
  if (!from.every(a => to.some(b => a.id === b.id && (a.min ?? -Infinity) <= (b.min ?? -Infinity)
    && (a.max ?? Infinity) >= (b.max ?? Infinity)))) return;
  if (rows.some(row => to.some(s => row.rolls.get(s.id) == null))) return;
  return rows.filter(row => to.every(s => {
    const n = row.rolls.get(s.id)!;
    return n >= (s.min ?? -Infinity) && n <= (s.max ?? Infinity);
  }));
}

export function validHeart(heart: Rolled[]) {
  return heart.length === 4 && new Set(heart.map(o => o.mod.statId)).size === 4 && heart.every(({ mod, value }) =>
    value != null && (!mod.range || (Math.abs(value) >= mod.range[0] && Math.abs(value) <= mod.range[1])));
}

/** Match all four stats, either at least our rolls or within the same bounds as a live
 * search. Deduplicate after filtering so a seller's weaker item cannot hide their better one. */
export function fourOffers(heart: Rolled[], pages: Iterable<SeenOffer[]>, filters?: StatFilter[]): Rival[] {
  if (!validHeart(heart)) return [];
  const sellers = new Map<string, Rival>();
  for (const page of pages) for (const { seller, chaos, rolls } of page) {
    if (!seller || !complete(heart, rolls)) continue;
    const values = heart.map(o => rolls.get(o.mod.statId)!);
    if (!values.every((v, i) => {
      const { value, mod } = heart[i]!, bound = filters?.[i];
      if (Math.sign(v) !== Math.sign(value!)) return false;
      return bound ? bound.id === mod.statId && v >= (bound.min ?? -Infinity) && v <= (bound.max ?? Infinity)
        : value! < 0 ? v <= value! : v >= value!;
    })) continue;
    if ((sellers.get(seller)?.chaos ?? Infinity) > chaos) sellers.set(seller, { seller, chaos, rolls: values });
  }
  return [...sellers.values()].sort((a, b) => a.chaos - b.chaos);
}

/** The cheapest of at least two offers above the limit with all four modifiers and rolls in range. */
export function sampleUpside(heart: Rolled[], table: PairTable, now: number, limit: number): number | undefined {
  if (heart.length !== 4) return;
  const mods = heart.map(o => o.mod).sort((a, b) => a.key < b.key ? -1 : 1);
  // Never count the same anonymous seller twice across samples.
  for (let mask = 1; mask < 15; mask++) {
    const set = mods.filter((_, i) => mask & (1 << i));
    if (set.length < 2) continue;
    const entry = table.getTriple(set);
    if (!entry?.sample || now - entry.at > 12 * 3600000) continue;
    const hits = entry.sample.filter(s => {
      if (!s.extra || s.chaos <= limit) return false;
      const rolls = new Map<string, number | null>(s.extra);
      set.forEach((m, i) => rolls.set(m.statId, s.rolls[i] ?? null));
      return complete(heart, rolls);
    });
    if (hits.length >= 2) return Math.min(...hits.map(s => s.chaos));
  }
}
