/** Three modifiers that players miss a price for. They name only the modifiers: the price always comes from a search of the server itself. */
import { z } from 'zod';
import { MIN_OFFERS } from './heart.js';
import type { PoolMod } from './heart-pool.js';
import type { PairTable } from './heart-table.js';

/** What a player's overlay sends: keys of modifiers, nothing about the player or the Heart's rolls. */
export const reportSchema = z.object({ league: z.string().max(100), sets: z.array(z.array(z.string().max(80)).length(3)).min(1).max(10) });
export const MAX_REPORT_BYTES = 4096;
/** From one address in a day, and waiting altogether. The operator's own lists do not count: they must not keep players out. */
const PER_DAY = 40, MOST_WAITING = 200;
/** Addresses remembered in a day. More would be somebody with many of them, who must not fill the memory. */
const MOST_SENDERS = 5000;
const DAY_MS = 24 * 3600000;
/** Every fifth search at most while prices of the table are due. */
export const REQUEST_SHARE = 5;

export class TableRequests {
  private readonly waiting = new Map<string, { mods: PoolMod[]; asked: number }>();
  /** Only in memory and only for a day. */
  private senders = new Map<string, number>();
  private day = 0;
  constructor(private readonly table: PairTable, private readonly now = Date.now) {}
  get size(): number { return this.waiting.size; }

  /** How many of them a player asked for. */
  private get fromPlayers(): number { return [...this.waiting.values()].filter(one => one.asked > 0).length; }

  /** sender: a player's address. Without one it comes from the operator's own lists: no limits, but players go first. Returns how many were taken. Whatever cannot be a Heart, has a recent price or too few offers already is left out. */
  add(sets: string[][], chaosPerDivine: number, sender?: string): number {
    if (this.now() - this.day >= DAY_MS) { this.day = this.now(); this.senders.clear(); }
    let taken = 0;
    for (const set of sets) {
      const sent = sender === undefined ? 0 : this.senders.get(sender) ?? 0;
      if (sent >= PER_DAY || (sender !== undefined && !sent && this.senders.size >= MOST_SENDERS)) break;
      const mods = [...new Set(set)].flatMap(key => this.table.pool.find(m => m.key === key) ?? []);
      if (!isPartOfHeart(mods) || !this.table.needs(mods, chaosPerDivine) || this.rare(mods)) continue;
      const key = mods.map(m => m.key).sort().join('+'), known = this.waiting.get(key);
      if (known) known.asked += sender === undefined ? 0 : 1;
      else if (sender === undefined || this.fromPlayers < MOST_WAITING) this.waiting.set(key, { mods, asked: sender === undefined ? 0 : 1 });
      else continue;
      if (sender !== undefined) this.senders.set(sender, sent + 1);
      taken++;
    }
    return taken;
  }
  /** Two of them with too few offers: then the three have no market either. */
  private rare(mods: PoolMod[]): boolean {
    return mods.some((a, i) => mods.slice(i + 1).some(b => (this.table.get(a, b)?.offers ?? MIN_OFFERS) < MIN_OFFERS));
  }
  /** The one asked for most often, the oldest first. */
  next(chaosPerDivine: number): PoolMod[] | null {
    for (const [key, { mods }] of this.waiting) if (!this.table.needs(mods, chaosPerDivine)) this.waiting.delete(key);
    return [...this.waiting.values()].filter(one => !this.table.isReserved(one.mods)).reduce<{ mods: PoolMod[]; asked: number } | null>((top, one) => one.asked > (top?.asked ?? -1) ? one : top, null)?.mods ?? null;
  }
  done(mods: PoolMod[]): void { this.waiting.delete(mods.map(m => m.key).sort().join('+')); }
}

/** A Heart has two prefixes and two suffixes, each stat once. */
function isPartOfHeart(mods: PoolMod[]): boolean {
  const prefixes = mods.filter(m => m.side === 'prefix').length;
  return mods.length === 3 && (prefixes === 1 || prefixes === 2) && new Set(mods.map(m => m.statId)).size === 3;
}
