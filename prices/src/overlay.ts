/** Started by the Heart overlay (app/): JSON lines on stdin and stdout. */
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { TradeError } from './errors.js';
import { TradeHttp } from './http.js';
import { RateLimiter } from './rate-limit.js';
import { StateStore } from './state.js';
import { TradeService } from './trade.js';
import { USER_AGENT } from './user-agent.js';
import { Draws } from './draws.js';
import { AreaLog, WELL_AREA } from './area-log.js';
import { fetchMeta } from './heart-fit.js';
import { buildPool } from './heart-pool.js';
import { PairTable } from './heart-table.js';
import { OverlayService, requestSchema, type OverlayMessage } from './overlay-service.js';
import { NinjaRates } from './rates.js';
import { TABLE_URL, TableDownload, webCall, webTell } from './table-sync.js';

const stateDir = resolve(process.env.HEART_DATA_DIR ?? join(homedir(), '.heart-overlay'));
/** Answers only, for tests: no table download. */
const background = !process.argv.includes('--no-table');
const send = (message: OverlayMessage) => { process.stdout.write(`${JSON.stringify(message)}\n`); };

const store = new StateStore(stateDir);
const stop = new AbortController();
// Listen first: a closed pipe during the start must end the process too.
const lines = createInterface({ input: process.stdin });
/** The overlay finds the game's log and names it here, also later when the user chose another one. */
const gameLogSchema = z.object({ type: z.literal('gamelog'), path: z.string().min(1) });
let areas: AreaLog | null = null;
/** Sent at the start and whenever the user saves the settings. */
/** reforgeUpTo in divines. */
const settingsSchema = z.object({ type: z.literal('settings'), reforgeUpTo: z.number().nonnegative(), tellMissing: z.boolean().optional() });
let reforgeUpTo: number | undefined;
/** Off until the settings say otherwise. */
let tellMissing = false;
const parse = (line: string) => {
  try {
    const message: unknown = JSON.parse(line), log = gameLogSchema.safeParse(message);
    if (log.success) { areas = new AreaLog(log.data.path); return undefined; }
    const settings = settingsSchema.safeParse(message);
    if (settings.success) { ({ reforgeUpTo, tellMissing = false } = settings.data); return undefined; }
    return requestSchema.parse(message);
  }
  catch { console.error('Unreadable request:', line.slice(0, 200)); return undefined; }
};
let waiting = 'prices are starting';
/** The reveal on the screen while the start still takes: answered as soon as prices are there. */
let held: string | undefined;
/** When the overlay last had something to say. */
let heard = 0;
const receiveEarly = (line: string) => {
  heard = Date.now();
  const request = parse(line);
  if (request) held = request.type === 'options' || request.type === 'omen' ? line : undefined;
  if (request?.type === 'options') send({ type: 'prices', id: request.id, final: false, header: `Reveal ${request.slot}/4`, tags: request.options.map(() => ({ title: '–', detail: waiting, best: false })) });
};
let receive = receiveEarly;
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
/** The league is asked for again now and then: the overlay may run on into the next one. Sooner while the last answer was none. */
const LEAGUE_CHECK_MS = 3600000, LEAGUE_RETRY_MS = 5 * 60000;
/** No change of the league while a Heart is being revealed. */
const QUIET_MS = 2 * 60000;
/** With fewer prices than this the table was never downloaded: single searches alone. The server has more than 700. */
const FEW_PRICES = 100;
/** league: the one just begun, so that a failed request cannot bring the old one back. sure: it comes from the trade site, not from the last start. */
async function startData(trade: TradeService, league?: string) {
  const live = async () => ({ league: league ??= await trade.currentLeague(stop.signal), entries: await trade.desecratedMods(stop.signal) });
  const keep = async (data: Awaited<ReturnType<typeof live>>, at = Date.now()) => {
    await writeFile(startPath, JSON.stringify({ ...data, at })).catch(error => console.error(`Start data not saved: ${error}`));
    return { ...data, sure: league !== undefined };
  };
  try { return await keep(await live()); }
  catch (error) {
    if (stop.signal.aborted || !(error instanceof TradeError)) throw error;
    const saved = await readFile(startPath, 'utf8').then(text => startSchema.parse(JSON.parse(text)), () => null).catch(() => null);
    if (saved && Date.now() - saved.at < START_MAX_AGE_MS) { console.error(`Start: ${error.code}, using the data of the last start`); return keep({ entries: saved.entries, league: league ?? saved.league }, saved.at); }
    return keep(await patiently(live));
  }
}
lines.on('line', line => receive(line));
lines.on('close', () => stop.abort());

const limiter = new RateLimiter(await store.read(), value => store.save(value), 10);
const http = new TradeHttp(limiter, USER_AGENT);
/** Prices for one league. Ends with the program or when the next league has begun, and names that one. */
async function serve(begun?: string): Promise<string | undefined> {
  const trade = new TradeService(http, process.env.POE2_LEAGUE);
  const { league, entries, sure } = await startData(trade, begun);
  const { pool, missing } = buildPool(entries);
  if (missing.length) console.error('Not in the trade catalog, never priced:', missing.join('; '));
  const table = new PairTable(join(stateDir, 'poe2-heart-prices.json'), league, pool);
  const draws = new Draws(pool, league, join(stateDir, 'draws.json'));
  await Promise.all([table.load(), draws.load()]);
  const ninja = new NinjaRates();
  const rates = () => ninja.get(league);
  let unreadable = '';
  const lookAround = async () => {
    try { await areas?.poll(); unreadable = ''; }
    // Every two seconds, so the same trouble is told once.
    catch (error) { if (`${error}` !== unreadable) console.error(`Game log: ${unreadable = `${error}`}`); }
  };
  await lookAround();
  // HEART_TABLE_URL: another server, or empty for none.
  const tableUrl = process.env.HEART_TABLE_URL ?? TABLE_URL;
  const tell = tableUrl ? webTell(tableUrl) : undefined;
  // Asked again at the last moment: the setting may have changed while the prices were downloaded.
  const server = background && tableUrl ? new TableDownload(webCall(tableUrl), league, table, undefined, tell && (async (season, sets) => { if (tellMissing) await tell(season, sets); })) : null;
  let failed = '', loading: Promise<void> = Promise.resolve();
  const service = new OverlayService(trade, rates, table, league, entries, send, undefined,
    { observe: (slot, taken, options) => { void draws.observe(slot, taken, options); }, reforgeUpTo: () => reforgeUpTo, missed: mods => { if (tellMissing) server?.miss(mods); }, tableMissing: () => server && !server.loaded && table.size < FEW_PRICES ? failed ? 'price table unreachable' : 'loading the price table' : null, meta: await fetchMeta(league), omen: async () => (await ninja.get(league, 'Ritual'))?.chaosPer['omen-of-abyssal-echoes'] ?? null });
  receive = line => {
    heard = Date.now();
    const request = parse(line);
    if (request) service.handle(request).catch(error => console.error(error));
  };
  send({ type: 'status', text: 'ready' });
  if (held) receive(held);
  held = undefined;
  const resume = () => Promise.all([service.resume(), service.notice(areas?.area === WELL_AREA)]).catch(error => console.error(error));
  /** Whoever does something else in the game needs neither prices nor the league. Without a readable log of the game the place is unknown, and whoever reveals is at the Well. */
  const elsewhere = () => !unreadable && areas?.area && areas.area !== WELL_AREA && Date.now() - heard >= QUIET_MS;
  /** Not awaited: a slow connection must not hold up a reveal. */
  const download = async () => {
    // Once at the start wherever the player is: the first reveal needs it.
    if (!tellMissing) server?.forget();
    if (!server?.due || (server.loaded && elsewhere())) return;
    try {
      const taken = await server.load();
      if (failed) console.error('Table server is back');
      failed = '';
      if (taken) console.error(`Table server: ${taken} prices`);
      await service.tableChanged().catch(error => console.error(error));
    } catch (error) {
      const text = `Table server: ${error instanceof Error ? error.message : error}`;
      if (text === failed) return;
      console.error(failed = text);
      await service.tableChanged().catch(error => console.error(error));
    }
  };
  let next = Date.now() + (sure ? LEAGUE_CHECK_MS : LEAGUE_RETRY_MS), newer: string | undefined;
  const checkLeague = async () => {
    if (newer || Date.now() < next || elsewhere()) return;
    next = Date.now() + LEAGUE_RETRY_MS;
    const current = await trade.currentLeague(stop.signal).catch(() => null);
    if (current === league) next = Date.now() + LEAGUE_CHECK_MS;
    else if (current) newer = current;
  };
  while (!stop.signal.aborted && !(newer && !service.waiting && Date.now() - heard >= QUIET_MS)) {
    await lookAround();
    await resume();
    if (server?.due) loading = download();
    void checkLeague();
    await delay(2000, undefined, { signal: stop.signal }).catch(() => {});
  }
  if (stop.signal.aborted) return undefined;
  console.error(`${league} is over, starting with the new league`);
  [receive, waiting] = [receiveEarly, 'prices are starting'];
  send({ type: 'status', text: waiting });
  // The old table must not be written over the new one.
  await loading;
  // A warning goes with its service; the Well may still be open.
  send({ type: 'notice' });
  return newer;
}
try { for (let league: string | undefined; !stop.signal.aborted;) league = await serve(league); }
catch (error) {
  if (!stop.signal.aborted) {
    console.error(error);
    send({ type: 'status', text: `prices unavailable: ${error instanceof Error ? error.message : error}` });
    process.exitCode = 1;
  }
} finally {
  lines.close();
  await http.close();
  }
