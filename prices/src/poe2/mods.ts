/** Resolves modifier text as shown in game ("5% reduced Slowing Potency ...") to stat IDs of the PoE 2 trade catalog. */
import { TradeError } from '../errors.js';

export type StatEntry = { id: string; text: string };
export type ResolvedMod = { text: string; statId: string; template: string; value: number | null; filter: { id: string; min?: number; max?: number } };

/** "[SkillSpeed|Skill Speed]" => "Skill Speed", "[Ailments]" => "Ailments". */
export function cleanMarkup(text: string): string {
  return text.replace(/\[(?:[^\][|]*\|)?([^\][|]*)\]/g, '$1');
}
const NUMBER = /[+-]?\d+(?:\.\d+)?/g;
/** The catalog marks some entries "(Jewel)" or "(Local)"; the game never shows that. */
const normalize = (text: string) => cleanMarkup(text).replace(/\s+/g, ' ').replace(/ \((?:jewel|local)\)$/i, '').trim().toLowerCase();
/** Text with every number replaced, so the same modifier counts as one regardless of its roll. */
export function modTemplate(text: string): string {
  return normalize(text).replace(NUMBER, '#');
}
/** A roll slightly below the own one is what a buyer would also accept; never looser than one step for small integers. */
export function searchMinimum(value: number): number {
  return Math.min(value, Math.floor(value * 0.9));
}

function match(text: string, entries: StatEntry[]): { entry: StatEntry; value: number | null } | null {
  let local: { entry: StatEntry; value: number | null } | null = null;
  for (const entry of entries) {
    // Catalog texts can contain literal numbers; only "#" stands for a roll.
    const pattern = normalize(entry.text).split('#').map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('([+-]?\\d+(?:\\.\\d+)?)');
    const found = new RegExp(`^${pattern}$`).exec(text);
    if (!found) continue;
    const result = { entry, value: found[1] === undefined ? null : Number(found[1]) };
    // Weapons and armour have their own "(Local)" twin of some stats; a jewel never does.
    if (!/ \(local\)$/i.test(entry.text)) return result;
    local ??= result;
  }
  return local;
}

export function resolveMod(raw: string, entries: StatEntry[]): ResolvedMod {
  const text = normalize(raw);
  const direct = match(text, entries);
  if (direct) {
    const { entry, value } = direct;
    return { text: cleanMarkup(raw).trim(), statId: entry.id, template: entry.text, value, filter: { id: entry.id, ...(value === null ? {} : { min: searchMinimum(value) }) } };
  }
  // The catalog knows one direction only: "5% reduced X" is listed as "#% increased X" with the value -5.
  for (const [shown, listed] of [['reduced', 'increased'], ['increased', 'reduced'], ['less', 'more'], ['more', 'less']] as const) {
    if (!new RegExp(`\\b${shown}\\b`).test(text)) continue;
    const flipped = match(text.replace(new RegExp(`\\b${shown}\\b`), listed), entries);
    if (flipped?.value != null) {
      return { text: cleanMarkup(raw).trim(), statId: flipped.entry.id, template: flipped.entry.text, value: -flipped.value,
        filter: { id: flipped.entry.id, max: -searchMinimum(flipped.value) } };
    }
  }
  const words = new Set(modTemplate(raw).split(/[^a-z]+/).filter(w => w.length > 3));
  const similar = entries.map(e => ({ text: e.text, hits: modTemplate(e.text).split(/[^a-z]+/).filter(w => words.has(w)).length }))
    .filter(e => e.hits > 0).sort((a, b) => b.hits - a.hits || a.text.length - b.text.length).slice(0, 5).map(e => `"${e.text}"`);
  throw new TradeError('UNKNOWN_MOD', `No desecrated modifier matches "${raw}". Use the exact English text.${similar.length ? ` Similar: ${similar.join(', ')}.` : ''}`);
}
