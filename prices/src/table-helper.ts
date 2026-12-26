/** The server's side of the helper (helper.ts): a second computer of the operator that searches part of the table. Unlike players it may send prices, so it needs the key. */
import { createHash, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { sampleSchema, type PairTable } from './heart-table.js';
import type { RateSource } from './rates.js';
import type { TableRequests } from './table-requests.js';
import type { TableWork } from './table-work.js';

const league = z.string().max(100), key = z.string().max(80), keys = z.array(key).min(2).max(3);
/** A result the helper could not hand in at once. Shorter than the overlap of the overlays' downloads (table-sync.ts), so that none misses it. */
export const MOST_AGE_MS = 20 * 60000;
export const MOST_SETS = 50;
export const MAX_HELPER_BYTES = 32768;
/** ageMs instead of a time: the helper's clock may be wrong. chaos missing: the search could not tell. */
export const helperSchema = z.discriminatedUnion('do', [
  z.object({ do: z.literal('next'), league }),
  z.object({ do: z.literal('done'), league, keys, ageMs: z.number().min(0).max(MOST_AGE_MS), offers: z.number().int().nonnegative(), chaos: z.number().positive().nullable().optional(), sample: sampleSchema.optional() }),
  z.object({ do: z.literal('failed'), league, keys, again: z.boolean() }),
  z.object({ do: z.literal('wanted'), league, sets: z.array(z.array(key).length(3)).max(MOST_SETS) }),
]);
export type HelperMessage = z.infer<typeof helperSchema>;

const hash = (text: string) => createHash('sha256').update(text).digest();
/** Never without a key on the server. */
export const isHelper = (authorization: string | undefined, secret: string): boolean => secret !== '' && timingSafeEqual(hash(authorization ?? ''), hash(`Bearer ${secret}`));

export class HelperDesk {
  /** Prices taken over since the start. */
  taken = 0;
  constructor(private readonly work: TableWork, private readonly table: PairTable, private readonly requests: TableRequests, private readonly league: string, private readonly rates: RateSource, private readonly now = Date.now) {}

  async answer(text: string): Promise<{ status: number; body: unknown }> {
    let message: HelperMessage;
    try { message = helperSchema.parse(JSON.parse(text)); } catch { return { status: 400, body: {} }; }
    // The helper starts again with the new league.
    if (message.league !== this.league) return { status: 409, body: { league: this.league } };
    if (message.do === 'done') {
      const mods = this.work.modsOf(message.keys), at = this.now() - message.ageMs;
      if (!mods) return { status: 400, body: {} };
      // Handed in late, after its reservation had run out and somebody else had searched it.
      if ((this.table.getTriple(mods)?.at ?? 0) >= at) return { status: 200, body: { taken: false } };
      await this.work.done(message, { at, offers: message.offers, chaos: message.chaos, ...(message.sample && { sample: message.sample }) });
      if (message.chaos !== undefined) this.taken++;
      return { status: 200, body: { taken: true } };
    }
    if (message.do === 'failed') { await this.work.failed(message, message.again); return { status: 200, body: {} }; }
    const rates = await this.rates();
    if (message.do === 'next') return { status: 200, body: { job: rates && await this.work.next(rates.chaosPerDivine) } };
    // Each once: what the table knows already is not asked for again.
    const unknown = message.sets.filter(set => { const mods = this.work.modsOf(set); return mods && !this.table.getTriple(mods); });
    return { status: 200, body: { taken: rates ? this.requests.add(unknown, rates.chaosPerDivine) : 0 } };
  }
}
