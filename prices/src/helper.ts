/**
 * Helps the table server from a second computer of its operator, with that computer's own quota. Started by helper/ while the game is closed, ends when its input is closed.
 * The server hands out the combinations, so both never search the same.
 */
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import catalog from '../../app/data/desecrated-mods.json' with { type: 'json' };
import { loggedSets, refreshJobs, RemoteWork, shownOld, webPost } from './helper-link.js';
import { TradeHttp } from './http.js';
import { readSearches } from './other-searches.js';
import { CLOUDFLARE, RateLimiter } from './rate-limit.js';
import { NinjaRates } from './rates.js';
import { StateStore } from './state.js';
import { TableFiller } from './table-filler.js';
import { TradeService } from './trade.js';
import { USER_AGENT } from './user-agent.js';

/** Eight searches in ten minutes: five of the thirteen (CLOUDFLARE) stay free for a game started all of a sudden. The overlay does not know about the helper. */
const PACE_MS = 75000;
const RETRY_MS = 60000;

const folder = resolve(process.env.HEART_DATA_DIR ?? '.');
/** overlay: its data folder. others: files like rate-state.json of further programs that search from this computer. */
const settingsSchema = z.object({ key: z.string().min(1), server: z.url().default('https://heart.vazzi.de/v1'), overlay: z.string().optional(), others: z.array(z.string()).default([]) });

const stop = new AbortController();
process.stdin.on('error', () => stop.abort()).on('end', () => stop.abort()).resume();
const pause = (ms: number) => delay(ms, undefined, { signal: stop.signal }).catch(() => {});
const say = (text: string) => { process.stdout.write(`${text}\n`); };
const clock = (at: number) => new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

async function run(): Promise<void> {
  const settings = settingsSchema.parse(JSON.parse(await readFile(join(folder, 'helper.json'), 'utf8')));
  const store = new StateStore(folder), limiter = new RateLimiter(await store.read(), state => store.save(state));
  const http = new TradeHttp(limiter, USER_AGENT);
  try {
    const log = settings.overlay ? await readFile(join(settings.overlay, 'log', 'overlay-log.jsonl'), 'utf8').catch(() => '') : '', old = shownOld(log, catalog);
    const table = await readTable(settings.server, Math.min(Date.now(), ...old.map(o => o.at)));
    if (!table) return;
    const { league } = table;
    const ninja = new NinjaRates(), work = new RemoteWork(webPost(settings.server, settings.key), league);
    const filler = new TableFiller(new TradeService(http, league), () => ninja.get(league), work, league, undefined, () => PACE_MS, catalog);
    work.first.push(...refreshJobs(old, table.entries, catalog));
    if (work.first.length) console.error(`Old prices shown for the own Hearts: ${work.first.length} to look up again`);
    const watched = [...settings.others, ...(settings.overlay ? [join(settings.overlay, 'rate-state.json')] : [])];
    /** Until when the address is left to other programs: ten minutes from their last search on. */
    const busyUntil = async () => {
      const found = await Promise.all(watched.map(readSearches)), now = Date.now();
      return Math.max(0, ...found.flatMap(({ searches, blockedUntil }) => [blockedUntil, ...searches.filter(at => at <= now).map(at => at + CLOUDFLARE.periodMs)]));
    };
    /** Combinations of the own Hearts that the server has not been told yet: some in every round. */
    const own = loggedSets(log, catalog), all = own.length;
    let unknown = 0;
    // Paused and resumed again and again it still keeps its pace.
    await pause(Math.max(0, ...(limiter.state.searches ?? []).map(at => at + PACE_MS - Date.now())));
    while (!stop.signal.aborted && !work.over) {
      if (own.length) {
        try {
          unknown += await work.want(own);
          if (!own.length) console.error(`Own Hearts: ${unknown} of ${all} combinations are new to the table`);
        } catch (error) { console.error(`${error instanceof Error ? error.message : error}`); }
      }
      const busy = await busyUntil();
      if (busy > Date.now()) { say(`Waiting until ${clock(busy)}: another program is searching`); await pause(Math.min(RETRY_MS, busy - Date.now())); continue; }
      const wait = await filler.step(stop.signal), handedIn = `${work.handedIn} price${work.handedIn === 1 ? '' : 's'} handed in`;
      // Longer than its pace: a refusal or no connection.
      say(wait > PACE_MS ? `Waiting until ${clock(Date.now() + wait)} · ${handedIn}` : `Helping · ${handedIn}`);
      await pause(Math.max(1000, wait));
    }
  } finally { await http.close(); }
}
/** The league is the server's own word, because only prices for that one are of use. entries: what it has looked up since then. */
async function readTable(server: string, since: number) {
  while (!stop.signal.aborted) {
    try {
      const response = await fetch(`${server}/table?since=${since}`, { headers: { 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.any([stop.signal, AbortSignal.timeout(15000)]) });
      if (response.ok) return z.object({ league: z.string(), entries: z.record(z.string(), z.object({ at: z.number() })) }).parse(await response.json());
      await response.body?.cancel();
    } catch { /* tried again */ }
    if (stop.signal.aborted) break;
    say('Table server not reachable');
    await pause(RETRY_MS);
  }
  return undefined;
}

say('Starting');
try { await run(); }
catch (error) {
  if (!stop.signal.aborted) { console.error(error); say('Stopped by an error, see the log'); process.exitCode = 1; }
}
process.stdin.destroy();
