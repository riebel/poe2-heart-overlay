/**
 * Every modifier a Heart of the Well can reveal (poe2db.tw, 24 Dec 2026). The game does not publish how often each appears.
 * Left out although listed there: "increased Critical Hit Chance", "increased Critical Spell Damage Bonus" and "of Leech is
 * Instant" were on none of more than 10,000 Hearts for sale.
 */
import { resolveMod, type StatEntry } from './mods.js';
import type { StatFilter } from './trade.js';

export type Side = 'prefix' | 'suffix';
/** Prefix, suffix, suffix, prefix. */
export const sideOf = (slot: number): Side => slot === 1 || slot === 4 ? 'prefix' : 'suffix';

/** Name shown in the overlay and modifier text with its lowest roll. */
// Roll endpoints from https://poe2db.tw/us/Heart_of_the_Well (26 Dec 2026).
type Row = [short: string, text: string, highest: number];
/**
 * How early a pair is priced: 3 = damage and speed prefixes that carry most valuable Hearts, 2 = often wanted, 1 = rest.
 * A guess for the order of searches only; prices always come from offers.
 */
const PREFIXES: Record<1 | 2 | 3, Row[]> = {
  3: [
    ['Extra Fire', 'Gain 9% of Damage as Extra Fire Damage', 15],
    ['Extra Lightning', 'Gain 9% of Damage as Extra Lightning Damage', 15],
    ['Extra Cold', 'Gain 9% of Damage as Extra Cold Damage', 15],
    ['Extra Chaos', 'Gain 7% of Damage as Extra Chaos Damage', 13],
    ['Skill Speed', '4% increased Skill Speed', 8],
  ],
  2: [
    ['Energy Shield', '40% increased Energy Shield from Equipped Body Armour', 60],
    ['Armour', '40% increased Armour from Equipped Body Armour', 60],
    ['Evasion', '40% increased Evasion Rating from Equipped Body Armour', 60],
    ['Exposure', '15% increased Exposure Effect', 25],
    ['Cooldown (Prefix)', '10% increased Cooldown Recovery Rate', 18],
    ['Max Resistances', '+1% to all Maximum Elemental Resistances', 1],
    ['Skill Duration (Prefix)', '10% increased Skill Effect Duration', 15],
    ['Attack Speed (Rare)', '5% increased Attack Speed while a Rare or Unique Enemy is in your Presence', 8],
    ['Mana Cost', '8% increased Mana Cost Efficiency', 16],
    ['Lucky Lightning', '15% chance for Lightning Damage with Hits to be Lucky', 25],
  ],
  1: [
    ['Aggravate Bleeding', '5% chance to Aggravate Bleeding on targets you Hit with Attacks', 10],
    ['Pierce', '+30% Surpassing chance to Pierce a target', 50],
    ['Free Charm', '10% chance when a Charm is used to use another Charm without consuming Charges', 15],
    ['Charm Effect', 'Charms applied to you have 15% increased Effect', 25],
    ['Mana on Charm', 'Recover 5% of maximum Mana when a Charm is used', 10],
    ['Culling', '15% increased Culling Strike Threshold', 25],
    ['Companion', '15% increased Damage while your Companion is in your Presence', 25],
    ['Life Flask Regen', "Regenerate 1% of maximum Life per Second if you've used a Life Flask in the past 10 seconds", 1.5],
    ['Ice Crystal', '40% increased Ice Crystal Life', 60],
    ['Mana Regen (Moving)', '20% increased Mana Regeneration Rate while moving', 30],
    ['Minion ES', 'Minions gain 10% of their maximum Life as Extra maximum Energy Shield', 15],
    ['Minion Regen', 'Minions Regenerate 1% of maximum Life per second', 3],
    ['Minion Revive', 'Minions Revive 5% faster', 10],
    ['Phys Recoup', '5% of Physical Damage prevented Recouped as Life', 10],
    ['Recoup Speed', '8% increased speed of Recoup Effects', 14],
    ['Life on Poison Kill', 'Recover 2% of maximum Life on Killing a Poisoned Enemy', 4],
    ['Thorns Crit', '+2% to Thorns Critical Hit Chance', 4],
    ['Thorns Armour', 'Gain Physical Thorns damage equal to 4% of Item Armour on Equipped Body Armour', 6],
    ['Trigger Energy', '6% chance for Trigger skills to refund half of Energy Spent', 12],
  ],
};
const SUFFIXES: Record<1 | 2, Row[]> = {
  2: [
    ['Rage on Hit', 'Gain 1 Rage on Melee Hit', 1],
    ['Crit Damage', '6% increased Critical Damage Bonus', 12],
    ['Spell Crit', '4% increased Critical Hit Chance for Spells', 8],
    ['Attack Speed', '2% increased Attack Speed', 3],
    ['Cast Speed', '2% increased Cast Speed', 3],
    ['Movement Speed', '1% increased Movement Speed', 2],
    ['Slowing Potency', '5% reduced Slowing Potency of Debuffs on You', 10],
    ['Max Fire Res', '+1% to Maximum Fire Resistance', 1],
    ['Max Cold Res', '+1% to Maximum Cold Resistance', 1],
    ['Max Lightning Res', '+1% to Maximum Lightning Resistance', 1],
    ['Cooldown (Suffix)', '2% increased Cooldown Recovery Rate', 3],
    ['Damage from Mana', '2% of Damage is taken from Mana before Life', 3],
    ['Mana on Kill', 'Recover 1% of maximum Mana on Kill', 2],
    ['Life Recoup', '2% of Damage taken Recouped as Life', 3],
    ['Stun Threshold', '5% increased Stun Threshold', 10],
    ['Minion Speed', 'Minions have 2% increased Attack and Cast Speed', 3],
  ],
  1: [
    ['Ailment Chance', '4% increased chance to inflict Ailments', 8],
    ['ES to Ailment', 'Add 4% of maximum Energy Shield to your Ailment Threshold', 10],
    ['ES to Stun', 'Add 4% of maximum Energy Shield to your Stun Threshold', 10],
    ['Bleed Chance', '5% chance to inflict Bleeding', 10],
    ['Poison Chance', '5% chance to Poison on Hit', 10],
    ['Debuff Expiry', 'Debuffs on you expire 4% faster', 8],
    ['Faster Ailments', 'Damaging Ailments deal damage 2% faster', 4],
    ['Flask Duration', '4% increased Flask Effect Duration', 8],
    ['Flask Charges', '4% increased Flask Charges gained', 8],
    ['Rage when Hit', 'Gain 1 Rage when Hit by an Enemy', 2],
    ['Ailment Threshold', '6% increased Elemental Ailment Threshold', 12],
    ['Mana to Life Cost', '2% of Skill Mana Costs Converted to Life Costs', 3],
    ['Life Regen', '6% increased Life Regeneration rate', 12],
    ['Mana Regen', '4% increased Mana Regeneration Rate', 8],
    ['Life on Kill', 'Recover 1% of maximum Life on Kill', 2],
    ['Minion Crit', 'Minions have 6% increased Critical Hit Chance', 12],
    ['Minion Res', 'Minions have +3% to all Elemental Resistances', 4],
    ['Minion Phys Reduction', 'Minions have 3% additional Physical Damage Reduction', 12],
    ['Skill Duration (Suffix)', '3% increased Skill Effect Duration', 8],
    ['Stun Buildup', '6% increased Stun Buildup', 12],
  ],
};

export type { StatFilter };
export type PoolMod = { key: string; weight?: number; range?: readonly [number, number]; side: Side; tier: 1 | 2 | 3; short: string; statId: string;
  /** Any roll. Limited only where a prefix and a suffix share one stat and differ just by the roll. */
  filter: StatFilter };

/** As the overlay shows it: the side is clear from the reveal. */
export const plainName = (mod: PoolMod) => mod.short.replace(/ \((?:Prefix|Suffix)\)$/, '');

/**
 * One stat never comes as prefix and suffix on the same Heart. No source states it, the offers of 24 Dec 2026 show it: about 440
 * had 18 % Cooldown, the most a prefix rolls, and the only four with more were corrupted; not one uncorrupted Heart had more than
 * the 15 % Skill Effect Duration of a prefix. Taking the suffix therefore gives up the prefix.
 */
export const excluded = (mod: PoolMod, taken: PoolMod[]) => taken.some(t => t.statId === mod.statId);
/** key of a modifier: side and stat, because "increased Cooldown Recovery Rate" exists as both. */
export const modKey = (side: Side, statId: string) => `${side}:${statId}`;

export function buildPool(entries: StatEntry[]): { pool: PoolMod[]; missing: string[] } {
  const pool: PoolMod[] = [], missing: string[] = [], lowest = new Map<string, number>();
  for (const [side, tiers] of [['prefix', PREFIXES], ['suffix', SUFFIXES]] as const) {
    for (const [tier, rows] of Object.entries(tiers)) for (const [short, text, highest] of rows) {
      try {
        const mod = resolveMod(text, entries), key = modKey(side, mod.statId);
        pool.push({ key, side, ...(mod.value === null ? {} : { range: [Math.abs(mod.value), highest] as const }), tier: Number(tier) as 1 | 2 | 3, short, statId: mod.statId, filter: { id: mod.statId } });
        if (mod.value !== null) lowest.set(key, mod.value);
      } catch { missing.push(text); }
    }
  }
  for (const prefix of pool.filter(m => m.side === 'prefix')) {
    const suffix = pool.find(m => m.side === 'suffix' && m.statId === prefix.statId), from = lowest.get(prefix.key);
    if (!suffix || from === undefined) continue;
    prefix.filter.min = from;
    suffix.filter.max = from - 1;
  }
  return { pool, missing };
}
