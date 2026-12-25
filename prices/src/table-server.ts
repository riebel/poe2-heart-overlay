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
import { paceFor, TableFiller } from './table-filler.js';
import { MAX_REPORT_BYTES, reportSchema, TableRequests } from './table-requests.js';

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
async function bodyOf(request: IncomingMessage): Promise<string | null> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) { if ((size += part.length) > MAX_REPORT_BYTES) return null; parts.push(part); }
  return Buffer.concat(parts).toString('utf8');
}

try {
  const { league, entries } = await patiently(async () => ({ league: await trade.currentLeague(stop.signal), entries: await trade.desecratedMods(stop.signal) }));
  const table = new PairTable(join(stateDir, 'poe2-heart-prices.json'), league, buildPool(entries).pool);
  await table.load();
  const ninja = new NinjaRates(), requests = new TableRequests(table), filler = new TableFiller(trade, () => ninja.get(league), table, league, undefined, requests);
  // Combinations to check once, put there by hand: a list of three keys each.
  const sample = await readFile(join(stateDir, 'sample.json'), 'utf8').then(text => JSON.parse(text) as string[][], () => []);
  const isNew = (set: string[]) => !table.getTriple(set.flatMap(key => table.pool.find(m => m.key === key) ?? []));
  if (sample.length) console.log(`Sample: ${requests.add(sample.filter(isNew), (await ninja.get(league))?.chaosPerDivine ?? 1)} of ${sample.length} to check`);

  /** What players miss. Answers the same whether anything was taken: nobody learns the queue from it. */
  const take = async (request: IncomingMessage): Promise<number> => {
    const body = await bodyOf(request);
    if (body === null) return 413;
    let report;
    try { report = reportSchema.parse(JSON.parse(body)); } catch { return 400; }
    const rates = report.league === league ? await ninja.get(league) : null;
    if (rates) requests.add(report.sets, rates.chaosPerDivine, String(request.headers['x-real-ip'] ?? ''));
    return 202;
  };

  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    const url = new URL(request.url ?? '/', 'http://localhost'), since = Number(url.searchParams.get('since') ?? 0);
    if (request.method === 'POST' && url.pathname === '/wanted') { take(request).then(status => reply(status, {}), () => reply(400, {})); return; }
    request.resume();
    if (request.method !== 'GET' || url.pathname !== '/table') return reply(404, { error: 'not found' });
    reply(200, { league, entries: table.since(Number.isFinite(since) ? since : 0) });
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  console.log(`Table for ${league}, one search every ${paceFor(http.limiter.status().refused) / 1000} s, port ${port}`);

  let checked = Date.now(), shown = '';
  while (!stop.signal.aborted) {
    const wait = await filler.step(stop.signal);
    if (stop.signal.aborted) break;
    const progress = await filler.progress();
    if (progress !== shown) console.log(shown = progress);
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
