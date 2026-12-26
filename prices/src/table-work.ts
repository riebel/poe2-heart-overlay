/** Who searches which combination next. The server hands them out one by one, to itself and to the helper, so that both never search the same. */
import type { PoolMod } from './heart-pool.js';
import type { PairTable } from './heart-table.js';
import { TableScout } from './table-scout.js';
import { REQUEST_SHARE, type TableRequests } from './table-requests.js';
import type { StatFilter } from './trade.js';

/** One search. keys: of two or three modifiers. */
export type Job = { keys: string[]; filters: StatFilter[] };
/** chaos null: no market price. undefined: the search could not tell. */
export type Found = { at: number; offers: number; chaos: number | null | undefined; sample?: { chaos: number; rolls: (number | null)[]; extra?: [string, number][] | undefined }[] };
export interface Work {
  next(chaosPerDivine: number): Promise<Job | null>;
  done(job: Job, found: Found): Promise<void>;
  /** again: the search did not take place, so the combination is free for anybody at once. */
  failed(job: Job, again: boolean): Promise<void>;
}

/** Longer than a search with five pages of offers takes. After that the combination is free again, also when the helper has vanished. */
export const RESERVED_MS = 5 * 60000;

export class TableWork implements Work {
  /** Searches since the last one that was asked for. */
  private own = 0;
  constructor(private readonly table: PairTable, private readonly requests?: TableRequests, private readonly scout = new TableScout(table)) {}

  async next(chaosPerDivine: number): Promise<Job | null> {
    // What players miss goes in between, and first while nothing of the table is due.
    const due = this.table.next(chaosPerDivine), asked = !due || this.own >= REQUEST_SHARE - 1 ? this.requests?.next(chaosPerDivine) : null;
    // Nothing due and nobody asks: rather find something new than look up again what is recent.
    const mods = asked ?? due ?? this.scout.next(chaosPerDivine) ?? this.table.next(chaosPerDivine, true);
    if (!mods) return null;
    this.own = asked ? 0 : this.own + 1;
    this.table.reserve(mods, RESERVED_MS);
    return { keys: mods.map(m => m.key), filters: mods.map(m => m.filter) };
  }
  async done({ keys }: Pick<Job, 'keys'>, found: Found): Promise<void> {
    const mods = this.modsOf(keys);
    if (!mods) return;
    this.requests?.done(mods);
    await this.table.store(mods, found);
  }
  async failed({ keys }: Pick<Job, 'keys'>, again: boolean): Promise<void> {
    const mods = this.modsOf(keys);
    if (!mods) return;
    this.table.free(mods);
    // One that fails every time must not come back at once and hold up the table.
    if (!again) this.requests?.done(mods);
  }
  /** null: not two or three modifiers of the pool. */
  modsOf(keys: string[]): PoolMod[] | null {
    const mods = [...new Set(keys)].flatMap(key => this.table.pool.find(m => m.key === key) ?? []);
    return mods.length === keys.length && mods.length >= 2 && mods.length <= 3 ? mods : null;
  }

  /** For the server's log. */
  progress(chaosPerDivine?: number): string {
    const { known, wanted } = this.table.progress(), three = chaosPerDivine === undefined ? null : this.table.tripleProgress(chaosPerDivine), open = chaosPerDivine === undefined ? 0 : this.scout.open(chaosPerDivine).length;
    return `Price table ${known}/${wanted}${three?.wanted ? ` · three mods ${three.known}/${three.wanted}` : ''}${open ? ` · to explore ${open}` : ''}${this.requests?.size ? ` · asked for ${this.requests.size}` : ''}`;
  }
}
