/** Fills the Heart price table on a server around the clock with a quota of its own, hands it out, and takes the names of modifiers that players miss a price for. Listens on this machine only: nginx makes it public (server/). */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { TradeError } from './errors.js';
import { TradeHttp } from './http.js';
import { CLOUDFLARE_SERVER, RateLimiter } from './rate-limit.js';
import { StateStore } from './state.js';
import { TradeService } from './trade.js';
import { USER_AGENT } from './user-agent.js';
import { buildPool } from './heart-pool.js';
import { PairTable } from './heart-table.js';
import { NinjaRates } from './rates.js';
import { serverPace, TableFiller } from './table-filler.js';
import { HelperDesk, isHelper, MAX_HELPER_BYTES } from './table-helper.js';
import { MAX_REPORT_BYTES, reportSchema, TableRequests } from './table-requests.js';
import { TableWork } from './table-work.js';

const stateDir = resolve(process.env.HEART_DATA_DIR ?? join(homedir(), '.heart-table'));
const port = Number(process.env.HEART_TABLE_PORT ?? 8377);
/** Overlays in a new league take nothing from the old one's table, so it must not last long. */
const LEAGUE_CHECK_MS = 3600000;
/** No answer, or an unclear one: most likely right when the league changes. */
const LEAGUE_RETRY_MS = 5 * 60000;
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop.abort());

const store = new StateStore(stateDir);
const http = new TradeHttp(new RateLimiter(await store.read(), value => store.save(value), 0, undefined, CLOUDFLARE_SERVER), USER_AGENT);
const trade = new TradeService(http, process.env.POE2_LEAGUE);

async function patiently<T>(work: () => Promise<T>): Promise<T> {
  while (true) {
    try { return await work(); }
    catch (error) {
      if (stop.signal.aborted || !(error instanceof TradeError)) throw error;
      const wait = Math.max(60, error.retryAfterSeconds ?? 0);
      console.error(`Start: ${error.code}, next try in ${wait} s`);
      await delay(wait * 1000, undefined, { signal: stop.signal });
    }
  }
}

/** null: too long. */
async function bodyOf(request: IncomingMessage, most: number): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) { if ((size += part.length) > most) return null; parts.push(part); }
  return Buffer.concat(parts).toString('utf8');
}

try {
  const { league, entries } = await patiently(async () => ({ league: await trade.currentLeague(stop.signal), entries: await trade.desecratedMods(stop.signal) }));
  const table = new PairTable(join(stateDir, 'poe2-heart-prices.json'), league, buildPool(entries).pool);
  await table.load();
  const ninja = new NinjaRates(), rates = () => ninja.get(league), requests = new TableRequests(table), work = new TableWork(table, requests), filler = new TableFiller(trade, rates, work, league, undefined, undefined, entries);
  // Without this file nobody but the server fills the table.
  const helperKey = (await readFile(join(stateDir, 'helper-key'), 'utf8').catch(() => '')).trim(), desk = new HelperDesk(work, table, requests, league, rates);
  // Combinations to check once, put there by hand: a list of three keys each.
  const sample = await readFile(join(stateDir, 'sample.json'), 'utf8').then(text => JSON.parse(text) as string[][], () => []);
  const isNew = (set: string[]) => !table.getTriple(set.flatMap(key => table.pool.find(m => m.key === key) ?? []));
  if (sample.length) console.log(`Sample: ${requests.add(sample.filter(isNew), (await ninja.get(league))?.chaosPerDivine ?? 1)} of ${sample.length} to check`);

  /** What players miss. Answers the same whether anything was taken: nobody learns the queue from it. */
  const take = async (request: IncomingMessage): Promise<number> => {
    const body = await bodyOf(request, MAX_REPORT_BYTES);
    if (body === null) return 413;
    let report;
    try { report = reportSchema.parse(JSON.parse(body)); } catch { return 400; }
    const rates = report.league === league ? await ninja.get(league) : null;
    if (rates) requests.add(report.sets, rates.chaosPerDivine, String(request.headers['x-real-ip'] ?? ''));
    return 202;
  };

  const help = async (request: IncomingMessage): Promise<{ status: number; body: unknown }> => {
    const body = await bodyOf(request, MAX_HELPER_BYTES);
    return body === null ? { status: 413, body: {} } : desk.answer(body);
  };

  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    const url = new URL(request.url ?? '/', 'http://localhost'), since = Number(url.searchParams.get('since') ?? 0);
    if (request.method === 'POST' && url.pathname === '/wanted') { take(request).then(status => reply(status, {}), () => reply(400, {})); return; }
    if (request.method === 'POST' && url.pathname === '/helper' && isHelper(request.headers.authorization, helperKey)) { help(request).then(({ status, body }) => reply(status, body), () => reply(400, {})); return; }
    request.resume();
    if (request.method !== 'GET' || url.pathname !== '/table') return reply(404, { error: 'not found' });
    reply(200, { league, entries: table.since(Number.isFinite(since) ? since : 0) });
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  const pace = () => `one search every ${Math.round(serverPace(http.limiter.status()) / 1000)} s`;
  let checked = Date.now(), shown = '', paced = pace();
  console.log(`Table for ${league}, ${paced}, port ${port}`);

  while (!stop.signal.aborted) {
    const wait = await filler.step(stop.signal);
    if (stop.signal.aborted) break;
    const progress = work.progress((await rates())?.chaosPerDivine) + (desk.taken ? ` · ${desk.taken} from the helper` : '');
    if (progress !== shown) console.log(shown = progress);
    // The trade site has changed its limit.
    if (pace() !== paced) console.log(`From now on ${paced = pace()}`);
    await delay(Math.max(1000, wait), undefined, { signal: stop.signal }).catch(() => {});
    if (Date.now() - checked < LEAGUE_CHECK_MS || stop.signal.aborted) continue;
    checked = Date.now();
    // A new league needs a new table: systemd starts the program again.
    const current = await trade.currentLeague(stop.signal).catch(() => null);
    if (current === null) checked -= LEAGUE_CHECK_MS - LEAGUE_RETRY_MS;
    else if (current !== league) { console.log('New league, starting over'); break; }
  }
  server.close();
  server.closeAllConnections();
} catch (error) {
  if (!stop.signal.aborted) { console.error(error); process.exitCode = 1; }
}
await http.close();
