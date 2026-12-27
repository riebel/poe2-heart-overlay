/** The helper's side of the server's web API: fetches one combination after the other and hands in what it found. */
import { z } from 'zod';
import { TradeError } from './errors.js';
import { modKey, sideOf } from './heart-pool.js';
import { resolveMod, type StatEntry } from './mods.js';
import { MOST_AGE_MS, MOST_SETS, type HelperMessage } from './table-helper.js';
import type { Found, Job, Work } from './table-work.js';
import { USER_AGENT } from './user-agent.js';

const jobSchema = z.object({ job: z.object({ keys: z.array(z.string()).min(2).max(3),
  filters: z.array(z.object({ id: z.string().regex(/^desecrated\.stat_\d+$/), min: z.number().optional(), max: z.number().optional() })).min(2).max(3) }).nullable() });
/** Short, so that stopping the helper never takes long. */
const ANSWER_MS = 4000;

type Message = HelperMessage extends infer M ? M extends HelperMessage ? Omit<M, 'league'> : never : never;
export type Post = (body: string) => Promise<{ status: number; text: string }>;
export function webPost(server: string, key: string, fetcher: typeof fetch = fetch): Post {
  return async body => {
    const response = await fetcher(`${server}/helper`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT, Authorization: `Bearer ${key}` }, body, redirect: 'error', signal: AbortSignal.timeout(ANSWER_MS) });
    return { status: response.status, text: await response.text() };
  };
}

export class RemoteWork implements Work {
  /** Prices the server has taken since the start. */
  handedIn = 0;
  /** The server has moved on to another league. */
  over = false;
  /** Found while the server did not answer. */
  private kept: { job: Job; found: Found } | null = null;
  constructor(private readonly post: Post, private readonly league: string, private readonly now = Date.now) {}

  async next(): Promise<Job | null> {
    if (this.kept) await this.handIn();
    return jobSchema.parse(await this.send({ do: 'next' })).job;
  }
  async done(job: Job, found: Found): Promise<void> {
    this.kept = { job, found };
    // Kept for the next try: the search itself went well.
    await this.handIn().catch(error => console.error(`Not handed in yet: ${error instanceof Error ? error.message : error}`));
  }
  async failed({ keys }: Job, again: boolean): Promise<void> {
    // Without an answer the reservation simply runs out.
    await this.send({ do: 'failed', keys, again }).catch(() => {});
  }
  /**
   * Names the first of these combinations of three from the operator's own Hearts and takes them off the list. Returns how many the table did not know.
   * One message per call: the web server refuses a dozen in a row (limit_req in server/heart.vazzi.de.conf), and then the question for work as well.
   */
  async want(sets: string[][]): Promise<number> {
    const { taken } = z.object({ taken: z.number() }).parse(await this.send({ do: 'wanted', sets: sets.slice(0, MOST_SETS) }));
    sets.splice(0, MOST_SETS);
    return taken;
  }

  private async handIn(): Promise<void> {
    const { job: { keys }, found: { at, offers, chaos, sample } } = this.kept!, ageMs = Math.max(0, this.now() - at);
    if (ageMs > MOST_AGE_MS) { this.kept = null; return; }
    const { taken } = z.object({ taken: z.boolean() }).parse(await this.send({ do: 'done', keys, ageMs, offers, sample, ...(chaos === undefined ? {} : { chaos }) }));
    this.kept = null;
    if (taken && chaos !== undefined) this.handedIn++;
  }
  private async send(message: Message): Promise<unknown> {
    let answer;
    try { answer = await this.post(JSON.stringify({ ...message, league: this.league })); }
    catch (error) { throw new TradeError('NETWORK_ERROR', `The table server does not answer (${error instanceof Error ? error.message : error}).`); }
    if (answer.status === 409) this.over = true;
    if (answer.status !== 200) throw new TradeError('NETWORK_ERROR', answer.status === 404 ? 'The table server does not know this key.' : `The table server answers HTTP ${answer.status}.`);
    return JSON.parse(answer.text);
  }
}

/** Every three modifiers of each finished Heart in an overlay-log.jsonl. Only their names: the prices in there count for the rolls of that Heart. */
export function loggedSets(log: string, entries: StatEntry[]): string[][] {
  const sets = new Map<string, string[]>();
  let heart: string[] = [];
  for (const line of log.split('\n')) {
    let entry: { type?: unknown; slot?: unknown; mod?: unknown };
    try { entry = JSON.parse(line).entry ?? {}; } catch { continue; }
    if (entry.type === 'pick' && typeof entry.slot === 'number' && typeof entry.mod === 'string') {
      if (entry.slot === 1) heart = [];
      heart[entry.slot] = entry.mod;
    }
    if (entry.type !== 'confirm' || entry.slot !== 4) continue;
    const keys = [1, 2, 3, 4].flatMap(slot => { try { return [modKey(sideOf(slot), resolveMod(heart[slot]!, entries).statId)]; } catch { return []; } });
    heart = [];
    if (keys.length === 4) for (const out of keys) { const set = keys.filter(key => key !== out).sort(); if (set.length === 3) sets.set(set.join('+'), set); }
  }
  return [...sets.values()];
}
