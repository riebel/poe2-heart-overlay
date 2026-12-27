/** Which Heart modifiers belong together, and which kinds of build are played: decides between options of about equal value. */
import { USER_AGENT } from './user-agent.js';
import { z } from 'zod';
import { excluded, type PoolMod } from './heart-pool.js';
import type { PairTable } from './heart-table.js';

type Build = 'attack' | 'spell' | 'minion';
/** Builds a modifier does something for. Not listed: useful to every build. "Your" damage and crit never help minions. */
const own: Build[] = ['attack', 'spell'];
const BUILDS: Record<string, Build[]> = {
  'Extra Fire': own, 'Extra Lightning': own, 'Extra Cold': own, 'Extra Chaos': own, 'Skill Speed': own, 'Lucky Lightning': own,
  'Culling': own, 'Pierce': own, 'Companion': own, 'Ice Crystal': own, 'Trigger Energy': own, 'Crit Damage': own,
  'Ailment Chance': own, 'Bleed Chance': own, 'Poison Chance': own, 'Faster Ailments': own, 'Stun Buildup': own, 'Life on Poison Kill': own,
  'Attack Speed (Rare)': ['attack'], 'Aggravate Bleeding': ['attack'], 'Attack Speed': ['attack'], 'Rage on Hit': ['attack'], 'Rage when Hit': ['attack'],
  'Cast Speed': ['spell'], 'Spell Crit': ['spell'],
  'Minion ES': ['minion'], 'Minion Regen': ['minion'], 'Minion Revive': ['minion'], 'Minion Speed': ['minion'], 'Minion Crit': ['minion'], 'Minion Res': ['minion'], 'Minion Phys Reduction': ['minion'],
};
/** Modifiers in one line strengthen each other. */
const THEMES: string[][] = [
  ['Crit Damage', 'Spell Crit'],
  ['Cast Speed', 'Spell Crit'],
  ['Rage on Hit', 'Rage when Hit', 'Attack Speed', 'Attack Speed (Rare)', 'Aggravate Bleeding'],
  ['Minion ES', 'Minion Regen', 'Minion Revive', 'Minion Speed', 'Minion Crit', 'Minion Res', 'Minion Phys Reduction'],
  ['Extra Fire', 'Extra Lightning', 'Extra Cold', 'Exposure'],
  ['Extra Lightning', 'Lucky Lightning'], ['Extra Cold', 'Ice Crystal'],
  ['Extra Chaos', 'Poison Chance', 'Life on Poison Kill'],
  ['Poison Chance', 'Life on Poison Kill', 'Faster Ailments', 'Ailment Chance'], ['Bleed Chance', 'Aggravate Bleeding', 'Faster Ailments', 'Ailment Chance'],
  ['Energy Shield', 'ES to Ailment', 'ES to Stun'], ['Armour', 'Thorns Armour', 'Thorns Crit'],
  ['Phys Recoup', 'Recoup Speed', 'Life Recoup'], ['Free Charm', 'Charm Effect', 'Mana on Charm'], ['Flask Duration', 'Flask Charges', 'Life Flask Regen'],
  ['Mana Cost', 'Damage from Mana', 'Mana Regen', 'Mana Regen (Moving)', 'Mana on Kill'],
  ['Max Resistances', 'Max Fire Res', 'Max Cold Res', 'Max Lightning Res'],
];
export const namesInRules = [...Object.keys(BUILDS), ...THEMES.flat()];

type Fit = { score: number; good?: PoolMod; bad?: PoolMod };
export function fit(mod: PoolMod, taken: PoolMod[]): Fit {
  const result: Fit = { score: 0 }, builds = BUILDS[mod.short];
  for (const other of taken) {
    const theirs = BUILDS[other.short];
    if (builds && theirs && !builds.some(b => theirs.includes(b))) { result.score -= 2; result.bad ??= other; }
    else if (THEMES.some(t => t.includes(mod.short) && t.includes(other.short))) { result.score += 1; result.good ??= other; }
  }
  return result;
}

/**
 * What the classes mainly play in 1.0 (poe.ninja shows shares of classes only; kinds of build from guides of December 2026).
 * Classes without a clear answer are left out: Infiltrator (traps), Gemling Legionnaire, Assassin, Ritualist.
 */
const CLASS_BUILD: Record<string, Build> = {
  'Master at Arms': 'attack', 'Acolyte of Chayula': 'attack', 'Knight': 'attack', 'Deadeye': 'attack', 'Titan': 'attack', 'Smith of Kitava': 'attack',
  'Infernalist': 'minion', 'Lich': 'minion', 'Blood Mage': 'spell', 'Stormweaver': 'spell',
};
export type Meta = Record<Build, number>;
const indexSchema = z.object({ leagueBuilds: z.array(z.object({ leagueName: z.string(), statistics: z.array(z.object({ class: z.string(), percentage: z.number().nonnegative() })) })) });
export function parseMeta(raw: unknown, league: string): Meta | null {
  const statistics = indexSchema.parse(raw).leagueBuilds.find(l => l.leagueName === league)?.statistics ?? [];
  const meta: Meta = { attack: 0, spell: 0, minion: 0 };
  for (const { class: name, percentage } of statistics) { const build = CLASS_BUILD[name]; if (build) meta[build] += percentage; }
  const total = meta.attack + meta.spell + meta.minion;
  return total > 0 ? { attack: meta.attack / total, spell: meta.spell / total, minion: meta.minion / total } : null;
}
export async function fetchMeta(league: string, fetcher: typeof fetch = fetch): Promise<Meta | null> {
  try {
    const response = await fetcher('https://poe.ninja/poe2/api/data/build-index-state', { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    return parseMeta(await response.json(), league);
  } catch (error) {
    console.error('poe.ninja builds failed:', error instanceof Error ? error.message : error);
    return null;
  }
}
/** Share of the characters with a known kind of build that can use the modifier. */
const played = (mod: PoolMod, meta: Meta) => (BUILDS[mod.short] ?? (['attack', 'spell', 'minion'] as Build[])).reduce((sum, b) => sum + meta[b], 0);

/** The prefix still to come that makes the most of a modifier already taken, if it is worth at least this much. */
function hopedFor(table: Pick<PairTable, 'get' | 'pool'>, taken: PoolMod[], least: number): PoolMod | null {
  let best: PoolMod | null = null, top = least;
  for (const mod of taken) for (const prefix of table.pool) {
    if (prefix.side !== 'prefix' || excluded(prefix, taken)) continue;
    const chaos = table.get(mod, prefix)?.chaos ?? 0;
    if (chaos >= top) { best = prefix; top = chaos; }
  }
  return best;
}

/** What the modifier fetches with the top damage and speed prefixes; estimated while fewer than two of those pairs have a price. */
function ownPrice(table: Pick<PairTable, 'get' | 'pool'>, mod: PoolMod): number {
  const prices = table.pool.flatMap(p => p.tier === 3 && p !== mod ? table.get(mod, p)?.chaos ?? [] : []);
  return prices.length >= 2 ? prices.reduce((a, b) => a + b, 0) / prices.length : { 1: 10, 2: 20, 3: 40 }[mod.tier];
}

/** Values are rough: within this share of the highest they count as equal. */
const NEAR = 0.9;
/** Almost every pair costs about a divine, so small differences are noise: only below this share does the price beat how widely a modifier is used. */
const CLEARLY_CHEAPER = 0.6;
/** "best chance" is read as the best of all three options: so many percentage points ahead of each of them, or it reads "close call". */
const CLEARLY_LIKELIER = 3;
export type Choice = { index: number; reason: '' | 'fit' | 'chance' | 'hope' | 'price' | 'tier' | 'meta' | 'none'; hope?: PoolMod };
/** shown: the value as the player reads it. chance: the percentage beside it, before reveal 4. asPriced: the average with Hearts within the limit for reforging at their price. */
export type Candidate = { mod: PoolMod; chaos: number; shown: string; chance?: number; asPriced?: () => number };
/** How far one prefix must lift the Heart above its average value to be what the Heart hopes for at reveal 4. */
const HOPE = 2;
/** The option to take: value first. Before reveal 4 only the same number on the screen counts as equal, or the frame would contradict it,
 * except that a bad fit loses to an option that is no bad fit, nearly as high and has no lower chance;
 * final prices are equal when they are near each other. Then, unless the chances differ, an average that is clearly higher with the prices of Hearts to reforge, what fits the taken modifiers, then the higher chance on the screen, then a clearly higher price of the modifier itself, then how widely it is used,
 * then what fits the prefix hoped for at reveal 4, then small price differences and what is played. A small price difference still decides, but reads "close call" (not "all equal": a bad fit may be out already):
 * "best price" for 19 against 16 chaos looked like a dearer Heart (26 Dec 2026). So does a small lead in the chance, also over an option that is out by its average:
 * "best chance" stood on 32.1% next to 32.2% (26 Dec 2026). */
export function choose(table: Pick<PairTable, 'get' | 'pool'>, options: Candidate[], taken: PoolMod[], slot: number, meta: Meta | null): Choice {
  const rows = options.map((o, index) => ({ ...o, index, fit: fit(o.mod, taken).score })), top = rows.reduce((a, b) => b.chaos > a.chaos ? b : a);
  let left = rows.filter(r => slot < 4 ? r.shown === top.shown : r.chaos >= top.chaos * NEAR);
  const clashes = (r: typeof rows[number]) => fit(r.mod, taken).bad !== undefined;
  if (slot < 4 && left.every(clashes)) {
    const least = Math.max(...left.map(r => r.chance ?? 0)), others = rows.filter(r => !clashes(r) && r.chaos >= top.chaos * NEAR && (r.chance ?? 0) >= least);
    // The chip says why the highest number did not win.
    if (others.length) return { index: others[choose(table, others, taken, slot, meta).index]!.index, reason: 'fit' };
  }
  if (left.length === 1) return { index: left[0]!.index, reason: '' };
  const hope = slot < 4 ? hopedFor(table, taken, top.chaos * HOPE) : null;
  const stages: [Choice['reason'], (r: typeof rows[number]) => number, number][] = [['fit', r => r.fit, 1], ['chance', r => r.chance ?? 0, 1], ['price', r => ownPrice(table, r.mod), CLEARLY_CHEAPER],
    ['tier', r => r.mod.tier, 1], ['hope', r => hope ? fit(r.mod, [hope]).score : 0, 1], ['none', r => ownPrice(table, r.mod), NEAR]];
  // Hearts within the limit for reforging are no value in the average, but one for 1 divine is still nearer to a sale than one for 10 chaos. Never against the chance on the screen.
  const asPriced: typeof stages[number] = ['none', r => r.asPriced?.() ?? 0, NEAR];
  stages.splice(2, 0, asPriced);
  if (left.every(r => r.chance === left[0]!.chance)) stages.unshift(asPriced);
  if (meta) stages.push(['meta', r => played(r.mod, meta), NEAR]);
  for (const [reason, score, near] of stages) {
    const scores = left.map(score), best = Math.max(...scores);
    left = left.filter((_, i) => scores[i]! >= (best > 0 ? best * near : best));
    if (left.length !== 1) continue;
    const { index, chance = 0 } = left[0]!;
    if (reason === 'chance' && rows.some(r => r.index !== index && chance - (r.chance ?? 0) < CLEARLY_LIKELIER)) return { index, reason: 'none' };
    return { index, reason, ...(reason === 'hope' ? { hope: hope! } : {}) };
  }
  return { index: left.reduce((a, b) => b.chaos > a.chaos ? b : a).index, reason: 'none' };
}
