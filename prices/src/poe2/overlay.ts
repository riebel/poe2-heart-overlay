/** Started by the Heart overlay (app/): JSON lines on stdin and stdout. */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { TradeError } from '../errors.js';
import { TradeHttp } from '../http.js';
import { CLOUDFLARE, RateLimiter } from '../rate-limit.js';
import { StateStore } from '../state.js';
import { POE2, TradeService } from '../trade.js';
import { USER_AGENT } from '../user-agent.js';
import { AreaLog, WELL_AREA } from './area-log.js';
import { fetchMeta } from './heart-fit.js';
import { buildPool } from './heart-pool.js';
import { PairTable } from './heart-table.js';
import { OverlayService, requestSchema, type OverlayMessage } from './overlay-service.js';
import { createRateSource, NinjaRates } from './rates.js';
import { TABLE_URL, TableDownload, webCall } from './table-sync.js';

const stateDir = resolve(process.env.HEART_DATA_DIR ?? join(homedir(), '.heart-overlay'));
/** Answers only, for tests: no table download. */
const background = !process.argv.includes('--no-table');
const send = (message: OverlayMessage) => { process.stdout.write(`${JSON.stringify(message)}\n`); };

await mkdir(stateDir, { recursive: true });
const store = new StateStore(stateDir);
const stop = new AbortController();
// Listen first: a closed pipe during the start must end the process too.
const lines = createInterface({ input: process.stdin });
/** The overlay finds the game's log and names it here, also later when the user chose another one. */
const gameLogSchema = z.object({ type: z.literal('gamelog'), path: z.string().min(1) });
let areas: AreaLog | null = null;
const parse = (line: string) => {
  try {
    const message: unknown = JSON.parse(line), log = gameLogSchema.safeParse(message);
    if (log.success) { areas = new AreaLog(log.data.path); return undefined; }
    return requestSchema.parse(message);
  }
  catch { console.error('Unreadable request:', line.slice(0, 200)); return undefined; }
};
let waiting = 'prices are starting';
/** The reveal on the screen while the start still takes: answered as soon as prices are there. */
let held: string | undefined;
let receive = (line: string) => {
  const request = parse(line);
  if (request) held = request.type === 'options' || request.type === 'omen' ? line : undefined;
  if (request?.type === 'options') send({ type: 'prices', id: request.id, final: false, header: `Reveal ${request.slot}/4`, tags: request.options.map(() => ({ title: '–', detail: waiting, best: false })) });
};
/** A pause imposed by GGG must not end the program: it starts once the pause is over. */
async function patiently<T>(work: () => Promise<T>): Promise<T> {
  while (true) {
    try { return await work(); }
    catch (error) {
      if (stop.signal.aborted || !(error instanceof TradeError)) throw error;
      const wait = Math.max(30, error.retryAfterSeconds ?? 0) * 1000;
      waiting = `paused by GGG until ${new Date(Date.now() + wait).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
      console.error(`Start: ${error.code}, next try in ${wait / 1000} s`);
      send({ type: 'status', text: waiting });
      await delay(wait, undefined, { signal: stop.signal });
    }
  }
}
/** League and modifiers of the last start: with them a pause imposed by GGG costs only the live searches. */
const startPath = join(stateDir, 'poe2-heart-start.json'), START_MAX_AGE_MS = 48 * 3600000;
const startSchema = z.object({ at: z.number(), league: z.string(), entries: z.array(z.looseObject({ id: z.string(), text: z.string() })).min(1) });
async function startData(trade: TradeService) {
  const live = async () => ({ league: await trade.currentLeague(stop.signal), entries: await trade.statEntries('desecrated', stop.signal) });
  const keep = async (data: Awaited<ReturnType<typeof live>>) => {
    await writeFile(startPath, JSON.stringify({ at: Date.now(), ...data })).catch(error => console.error(`Start data not saved: ${error}`));
    return data;
  };
  try { return await keep(await live()); }
  catch (error) {
    if (stop.signal.aborted || !(error instanceof TradeError)) throw error;
    const saved = await readFile(startPath, 'utf8').then(text => startSchema.parse(JSON.parse(text)), () => null).catch(() => null);
    if (saved && Date.now() - saved.at < START_MAX_AGE_MS) { console.error(`Start: ${error.code}, using the data of the last start`); return saved; }
    return keep(await patiently(live));
  }
}
lines.on('line', line => receive(line));
lines.on('close', () => stop.abort());

const limiter = new RateLimiter(await store.open(), value => store.save(value), undefined, 4000, undefined, 10, CLOUDFLARE);
const http = new TradeHttp(limiter, USER_AGENT, undefined, store);
try {
  const trade = new TradeService(http, undefined, process.env.POE2_LEAGUE, undefined, POE2);
  trade.leaguesTtlMs = 12 * 3600000;
  const { league, entries } = await startData(trade);
  const { pool, missing } = buildPool(entries);
  if (missing.length) console.error('Not in the trade catalog, never priced:', missing.join('; '));
  const table = new PairTable(join(stateDir, 'poe2-heart-prices.json'), league, pool);
  await table.load();
  const ninja = new NinjaRates();
  const rates = createRateSource(ninja, async () => league);
  let unreadable = '';
  const lookAround = async () => {
    try { await areas?.poll(); unreadable = ''; }
    // Every two seconds, so the same trouble is told once.
    catch (error) { if (`${error}` !== unreadable) console.error(`Game log: ${unreadable = `${error}`}`); }
  };
  await lookAround();
  const service = new OverlayService(trade, rates, table, league, entries, send, undefined,
    { meta: await fetchMeta(league), omen: async () => (await ninja.get(league, 'Ritual'))?.chaosPer['omen-of-abyssal-echoes'] ?? null });
  receive = line => {
    const request = parse(line);
    if (request) service.handle(request).catch(error => console.error(error));
  };
  send({ type: 'status', text: 'ready' });
  if (held) receive(held);
  const resume = () => Promise.all([service.resume(), service.notice(areas?.area === WELL_AREA)]).catch(error => console.error(error));
  // HEART_TABLE_URL: another server, or empty for none.
  const tableUrl = process.env.HEART_TABLE_URL ?? TABLE_URL;
  const server = background && tableUrl ? new TableDownload(webCall(tableUrl), league, table) : null;
  let failed = '';
  /** Not awaited: a slow connection must not hold up a reveal. */
  const download = async () => {
    // Whoever does something else in the game needs no prices. Without the game's log the place is unknown.
    if (!server?.due || (areas && areas.area !== WELL_AREA)) return;
    try {
      const taken = await server.load();
      if (failed) console.error('Table server is back');
      failed = '';
      if (taken) console.error(`Table server: ${taken} prices`);
    } catch (error) {
      const text = `Table server: ${error instanceof Error ? error.message : error}`;
      if (text !== failed) console.error(failed = text);
    }
  };
  while (!stop.signal.aborted) {
    await lookAround();
    await resume();
    void download();
    await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
  }
} catch (error) {
  if (!stop.signal.aborted) {
    console.error(error);
    send({ type: 'status', text: `prices unavailable: ${error instanceof Error ? error.message : error}` });
    process.exitCode = 1;
  }
} finally {
  lines.close();
  await http.close();
  await store.close();
}
