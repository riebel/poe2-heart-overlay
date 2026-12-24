/** The price table is filled on the user's own server, on its own. The overlay only downloads it: the server learns nothing about its users. */
import { z } from 'zod';
import { USER_AGENT } from './user-agent.js';
import { CLOCK_SLACK_MS, entrySchema, type PairTable } from './heart-table.js';

const DOWNLOAD_MS = 5 * 60000;
/** The newest entries are asked for again: some may have been saved out of order. */
const OVERLAP_MS = 30 * 60000;

const tableSchema = z.object({ league: z.string(), entries: z.record(z.string(), entrySchema) });

export class TableDownload {
  /** Time of the newest price taken over, by the server's clock: this computer's own may be wrong by hours. */
  private last = 0;
  private next = 0;
  constructor(private readonly call: (since: number) => Promise<string>, private readonly league: string, private readonly table: PairTable, private readonly now = Date.now) {}
  get due(): boolean { return this.now() >= this.next; }
  /** Returns how many prices were new. Without the server the last table stays in use. */
  async load(): Promise<number> {
    this.next = this.now() + DOWNLOAD_MS;
    const { league, entries } = tableSchema.parse(JSON.parse(await this.call(Math.max(0, this.last - OVERLAP_MS))));
    if (league !== this.league) throw new Error(`The server fills the table for ${league}`);
    const taken = await this.table.merge(entries);
    for (const { at } of Object.values(entries)) if (at <= this.now() + CLOCK_SLACK_MS) this.last = Math.max(this.last, at);
    return taken;
  }
}

/** The server's read-only web API (server/). */
export const TABLE_URL = 'https://heart.vazzi.de/v1/table';
export function webCall(url: string, fetcher: typeof fetch = fetch): (since: number) => Promise<string> {
  return async since => {
    const response = await fetcher(`${url}?since=${since}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok) { await response.body?.cancel(); throw new Error(`HTTP ${response.status}`); }
    return response.text();
  };
}
