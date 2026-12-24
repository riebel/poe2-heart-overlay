/** Price check for a Heart of the Well by its (revealed) modifiers. */
import { z } from 'zod';
import { TradeError } from '../errors.js';
import type { TradeService } from '../trade.js';
import { cleanMarkup, resolveMod } from './mods.js';
import { roundRate, type RateSource } from './rates.js';

export const HEART = { name: 'Heart of the Well', type: 'Diamond' } as const;
/**
 * Offers and distinct sellers needed before a combination has a market price. A rare but unwanted modifier in the
 * search only shows wishful asks: "ES + Skill Speed" started at 2-3 divine (301 offers), with Spell Crit at 5 (36),
 * with a high Flask Charges roll at 7-10 (8 offers; 22 Dec 2026).
 */
const MIN_OFFERS = 20;
const MIN_SELLERS = 6;
const REFERENCE_RANK = 3;
const MAX_COMBOS = 6;

const modText = z.string().trim().min(3).max(200);
export const heartCheckSchema = z.object({
  mods: z.array(modText).min(1).max(4).describe('Exact English modifier texts with their rolls, in reveal order (1st and 4th are prefixes, 2nd and 3rd suffixes).'),
  combos: z.array(z.array(z.number().int().min(1).max(4)).min(1).max(4)).min(1).max(MAX_COMBOS).optional()
    .describe('Which modifiers to search together, as 1-based positions in mods, e.g. [[1,4],[1,2]]. Omit for the default. Each combination costs one search and one fetch (about 8 s).'),
  chaosPerDivine: z.number().positive().max(100000).optional().describe('Only to override the automatic poe.ninja rate with one the user names.'),
  reforgeBelowChaos: z.number().nonnegative().max(100000).default(25).describe('Below this value the Heart is only reforging material.'),
  league: z.string().trim().min(1).max(200).optional(),
}).strict().superRefine((v, ctx) => {
  for (const [i, combo] of (v.combos ?? []).entries()) {
    if (combo.some(n => n > v.mods.length) || new Set(combo).size !== combo.length) ctx.addIssue({ code: 'custom', path: ['combos', i], message: 'Positions must be distinct and exist in mods' });
  }
});

/** Default: a complete Heart by its prefix pair, alone and with either suffix; otherwise everything known plus its pairs. */
export function defaultCombos(count: number): number[][] {
  if (count === 4) return [[1, 4], [1, 2, 4], [1, 3, 4]];
  if (count === 3) return [[1, 2], [1, 3], [1, 2, 3]];
  return count === 2 ? [[1, 2]] : [[1]];
}

export type Price = { amount: number; currency: string };
/** chaosPer: chaos value of one unit by currency ID. null = no rate known for this currency. Not rounded: callers multiply and add first. */
export function toChaos(price: Price, chaosPer: Record<string, number>): number | null {
  if (price.currency === 'chaos') return price.amount;
  const value = Object.hasOwn(chaosPer, price.currency) ? chaosPer[price.currency]! : 0;
  return value > 0 ? price.amount * value : null;
}
const shown = (chaos: number | null) => chaos === null ? null : Math.round(chaos * 10) / 10;
type Offer = { price: Price; seller: string | null; indexedAt: string | null };
/**
 * Third-cheapest offer in upstream price order, one per seller: a single mispriced or bait offer must not set the value.
 * Offers without a seller name cannot be told apart and do not count. Fewer than MIN_SELLERS sellers give no reference.
 */
export function referenceOffer<T extends Offer>(offers: T[]): T | null {
  const sellers = new Set<string>();
  const distinct = offers.filter(o => { if (!o.seller || sellers.has(o.seller)) return false; sellers.add(o.seller); return true; });
  return distinct.length < MIN_SELLERS ? null : distinct[REFERENCE_RANK - 1]!;
}

/** Market price of one search: the reference offer, or null when too few offers or sellers make one. */
export function marketPrice(result: { totalMatches: number; listings: Offer[] }, chaosPer: Record<string, number>): { price: Price; chaos: number | null } | null {
  const offer = result.totalMatches < MIN_OFFERS ? null : referenceOffer(result.listings);
  return offer && { price: { amount: offer.price.amount, currency: offer.price.currency }, chaos: toChaos(offer.price, chaosPer) };
}

export async function checkHeart(service: TradeService, raw: unknown, rateSource: RateSource, signal?: AbortSignal) {
  const input = heartCheckSchema.parse(raw);
  const entries = await service.statEntries('desecrated', signal);
  const mods = input.mods.map(text => resolveMod(text, entries));
  if (new Set(mods.map(m => m.statId)).size !== mods.length) throw new TradeError('INVALID_INPUT', 'The same modifier was given twice.');
  const combos = [];
  let chaosPer: Record<string, number> | undefined;
  let rates: { source: string; chaosPerDivine: number | null; exaltedPerDivine: number | null; fetchedAt: string | null } | undefined;
  let stopped: { code: string; message: string; retryAfterSeconds?: number } | undefined;
  const wanted = input.combos ?? defaultCombos(mods.length);
  for (const positions of wanted) {
    const chosen = positions.map(p => mods[p - 1]!);
    let result;
    try { result = await service.search({ ...HEART, league: input.league, stats: chosen.map(m => m.filter), limit: 10 }, signal); }
    catch (error) {
      // Keep the combinations already paid for.
      if (!(error instanceof TradeError) || signal?.aborted || !combos.length) throw error;
      stopped = { code: error.code, message: error.message, ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) };
      break;
    }
    if (!chaosPer) {
      const ninja = await rateSource(result.league);
      const divine = input.chaosPerDivine ?? ninja?.chaosPerDivine;
      chaosPer = { ...ninja?.chaosPer, ...(divine ? { divine } : {}) };
      rates = { source: input.chaosPerDivine ? 'user' : ninja ? ninja.source : 'none', chaosPerDivine: divine ?? null,
        // Must match the values used below, also when the user overrides the divine rate.
        exaltedPerDivine: divine && ninja?.chaosPer.exalted ? roundRate(divine / ninja.chaosPer.exalted) : null, fetchedAt: ninja?.fetchedAt ?? null };
    }
    const offers = result.listings.map(l => ({ price: { amount: l.price.amount, currency: l.price.currency }, chaos: toChaos(l.price, chaosPer!),
      seller: l.seller, indexedAt: l.indexedAt, mods: (l.item.explicitMods ?? []).map(cleanMarkup) }));
    combos.push({ positions, searched: chosen.map(m => ({ mod: m.template, ...m.filter })), totalOffers: result.totalMatches,
      reference: marketPrice(result, chaosPer), offers, tradeUrl: result.tradeUrl, fetchedAt: result.searchAt, league: result.league });
  }
  const valued = combos.filter(c => c.reference?.chaos != null).sort((a, b) => b.reference!.chaos! - a.reference!.chaos!);
  const best = valued[0];
  const thin = combos.filter(c => !c.reference).map(c => c.positions);
  // A price without a known rate can be the valuable one: it never supports REFORGE.
  const unconverted = combos.filter(c => c.reference && c.reference.chaos === null).map(c => c.positions);
  const verdict = !best ? 'UNKNOWN' : best.reference!.chaos! >= input.reforgeBelowChaos ? 'SELL' : thin.length || unconverted.length || stopped ? 'UNKNOWN' : 'REFORGE';
  const { requestsLeft } = await service.status();
  const display = (r: { price: Price; chaos: number | null }) => ({ price: r.price, chaos: shown(r.chaos) });
  return { league: combos[0]!.league, rates: rates!, mods: mods.map(({ text, template, value }) => ({ text, template, value })), verdict,
    basis: best ? { positions: best.positions, reference: display(best.reference!), totalOffers: best.totalOffers } : null, thinCombos: thin, unconvertedCombos: unconverted,
    combos: combos.map(c => ({ ...c, reference: c.reference && display(c.reference), offers: c.offers.map(o => ({ ...o, chaos: shown(o.chaos) })) })), ...(stopped ? { stopped } : {}),
    searchesLeft: requestsLeft.search,
    notes: ['Asking prices, not sales. reference = third-cheapest offer from distinct sellers; verdict compares the best reference with reforgeBelowChaos.',
      'Filters allow rolls about 10 % below the own ones. An extra modifier raises the value only if buyers search for it.',
      ...(stopped ? [`Stopped after ${combos.length} of ${wanted.length} combinations (see stopped); the missing ones were not checked.`] : []),
      ...(thin.length ? [`thinCombos have fewer than ${MIN_OFFERS} offers: no market price. High asks there are often just an unwanted modifier in the search.`] : []),
      ...(unconverted.length ? ['unconvertedCombos have a market price in a currency without a known chaos rate: compare those by hand.'] : []),
      ...(rates!.source === 'none' ? ['No current rates from poe.ninja: only chaos prices can be compared. Try again shortly or pass chaosPerDivine from the user.'] : [])] };
}
