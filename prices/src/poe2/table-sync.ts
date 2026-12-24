/** The price table is filled on the user's own server, on its own. The overlay only downloads it: the server learns nothing about its users. */
import { z } from 'zod';
import { USER_AGENT } from '../user-agent.js';
import { entrySchema, type PairTable } from './heart-table.js';

/** From one search of the server to the next: just under the 13 in ten minutes after which Cloudflare may refuse (CLOUDFLARE in rate-limit.ts). */
export const SERVER_PACE_MS = 47000;
const DOWNLOAD_MS = 5 * 60000;
/** Entries are asked for again for a while, in case the clocks differ. */
const OVERLAP_MS = 30 * 60000;

export const tableSchema = z.object({ league: z.string(), entries: z.record(z.string(), entrySchema) });

export class TableDownload {
  private last = 0;
  private next = 0;
  constructor(private readonly call: (since: number) => Promise<string>, private readonly league: string, private readonly table: PairTable, private readonly now = Date.now) {}
  get due(): boolean { return this.now() >= this.next; }
  /** Returns how many prices were new. Without the server the last table stays in use. */
  async load(): Promise<number> {
    const start = this.now();
    this.next = start + DOWNLOAD_MS;
    const { league, entries } = tableSchema.parse(JSON.parse(await this.call(Math.max(0, this.last - OVERLAP_MS))));
    if (league !== this.league) throw new Error(`The server fills the table for ${league}`);
    const taken = await this.table.merge(entries);
    this.last = start;
    return taken;
  }
}

/** The server's read-only web API (overlay/server/). */
export const TABLE_URL = 'https://heart.vazzi.de/v1/table';
export function webCall(url: string, fetcher: typeof fetch = fetch): (since: number) => Promise<string> {
  return async since => {
    const response = await fetcher(`${url}?since=${since}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    return response.text();
  };
}
