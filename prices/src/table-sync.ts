/** The price table is filled on the user's own server, on its own. The overlay downloads it and, if the user allows that, names the modifiers it missed a price for. Nothing else is sent. */
import { z } from 'zod';
import type { PoolMod } from './heart-pool.js';
import { USER_AGENT } from './user-agent.js';
import { CLOCK_SLACK_MS, entrySchema, type PairTable } from './heart-table.js';

const DOWNLOAD_MS = 5 * 60000;
/** After a failure, twice as long after each further one. */
const RETRY_MS = 15000;
/** The newest entries are asked for again: some may have been saved out of order. */
const OVERLAP_MS = 30 * 60000;

/** The server takes no more at once. */
const MOST_MISSED = 10;
const keysOf = (mods: PoolMod[]) => mods.map(m => m.key).sort();

const tableSchema = z.object({ league: z.string(), entries: z.record(z.string(), entrySchema) });

/** now: the server's clock at the time of the answer. */
export type TableAnswer = { text: string; now?: number };

export class TableDownload {
  /** Time of the newest price taken over, by the server's clock: this computer's own may be wrong by hours. */
  private last = 0;
  private next = 0;
  private failures = 0;
  /** Whether the server has answered since the start. */
  loaded = false;
  /** Keys of three modifiers without a price, sent along with the next download. */
  private missed = new Map<string, { mods: PoolMod[]; before: number }>();
  constructor(private readonly call: (since: number) => Promise<TableAnswer>, private readonly league: string, private readonly table: PairTable, private readonly now = Date.now,
    private readonly tell?: (league: string, sets: string[][]) => Promise<void>) {}
  miss(mods: PoolMod[]): void { if (this.missed.size < MOST_MISSED) this.missed.set(keysOf(mods).join('+'), { mods, before: this.table.getTriple(mods)?.at ?? 0 }); }
  forget(): void { this.missed.clear(); }
  get due(): boolean { return this.now() >= this.next; }
  /** Returns how many prices were new. Without the server the last table stays in use. */
  async load(): Promise<number> {
    this.next = this.now() + Math.min(DOWNLOAD_MS, RETRY_MS * 2 ** this.failures++);
    const { text, now: there } = await this.call(Math.max(0, this.last - OVERLAP_MS)), { league, entries } = tableSchema.parse(JSON.parse(text));
    if (league !== this.league) throw new Error(`The server fills the table for ${league}`);
    // A clock that is wrong here would make half the table look like prices from the future. Whole minutes: the same price keeps its time.
    const wrong = there === undefined || Math.abs(there - this.now()) <= CLOCK_SLACK_MS ? 0 : Math.round((there - this.now()) / 60000) * 60000;
    const taken = await this.table.merge(wrong ? Object.fromEntries(Object.entries(entries).map(([key, entry]) => [key, { ...entry, at: entry.at - wrong }])) : entries);
    for (const { at } of Object.values(entries)) if (at - wrong <= this.now() + CLOCK_SLACK_MS) this.last = Math.max(this.last, at);
    [this.loaded, this.failures, this.next] = [true, 0, this.now() + DOWNLOAD_MS];
    // Not those that came with this very download.
    const sets = [...this.missed.values()].filter(({ mods, before }) => (this.table.getTriple(mods)?.at ?? 0) <= before).map(({ mods }) => keysOf(mods));
    this.missed.clear();
    // Lost when it fails: whoever reveals them again says so again.
    if (sets.length) await this.tell?.(league, sets).catch(() => {});
    return taken;
  }
}

/** The server's web API (server/). */
export const TABLE_URL = 'https://heart.vazzi.de/v1/table';
export function webCall(url: string, fetcher: typeof fetch = fetch): (since: number) => Promise<TableAnswer> {
  return async since => {
    const response = await fetcher(`${url}?since=${since}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    const now = Date.parse(response.headers.get('date') ?? '');
    return { text: await response.text(), ...(Number.isNaN(now) ? {} : { now }) };
  };
}
/** Beside the table. undefined: a server of another kind. */
export function webTell(url: string, fetcher: typeof fetch = fetch): ((league: string, sets: string[][]) => Promise<void>) | undefined {
  if (!url.endsWith('/table')) return undefined;
  return async (league, sets) => {
    const response = await fetcher(url.replace(/table$/, 'wanted'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT }, body: JSON.stringify({ league, sets }), redirect: 'error', signal: AbortSignal.timeout(15000) });
    await response.body?.cancel();
  };
}
