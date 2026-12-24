/** What a search says about the market price of a Heart of the Well. */
import type { SearchResult } from './trade.js';

/**
 * Offers and distinct sellers needed before a combination has a market price. A rare but unwanted modifier in the
 * search only shows wishful asks: "ES + Skill Speed" started at 2-3 divine (301 offers), with Spell Crit at 5 (36),
 * with a high Flask Charges roll at 7-10 (8 offers; 22 Dec 2026).
 */
const MIN_OFFERS = 20;
const MIN_SELLERS = 6;
const REFERENCE_RANK = 3;

export type Price = { amount: number; currency: string };
/** chaosPer: chaos value of one unit by currency ID. null: no rate known for this currency. Not rounded. */
export function toChaos(price: Price, chaosPer: Record<string, number>): number | null {
  if (price.currency === 'chaos') return price.amount;
  const value = Object.hasOwn(chaosPer, price.currency) ? chaosPer[price.currency]! : 0;
  return value > 0 ? price.amount * value : null;
}

/**
 * The third-cheapest offer in chaos, one per seller: a single mispriced or bait offer must not set the price.
 * Offers without a seller's name cannot be told apart and do not count, nor do those in a currency without a rate. null: too few offers or sellers.
 */
export function marketPrice({ totalMatches, listings }: SearchResult, chaosPer: Record<string, number>): number | null {
  if (totalMatches < MIN_OFFERS) return null;
  const sellers = new Set<string>();
  const prices = listings.flatMap(({ seller, price }) => {
    const chaos = toChaos(price, chaosPer);
    if (!seller || sellers.has(seller) || chaos === null) return [];
    sellers.add(seller);
    return [chaos];
  });
  return prices.length < MIN_SELLERS ? null : prices[REFERENCE_RANK - 1]!;
}
