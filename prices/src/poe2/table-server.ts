/** Fills the Heart price table on a server around the clock with a quota of its own, and hands it out read-only. Listens on this machine only: nginx makes it public (overlay/server/). */
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';
import { TradeError } from '../errors.js';
import { TradeHttp } from '../http.js';
import { CLOUDFLARE, RateLimiter } from '../rate-limit.js';
import { StateStore } from '../state.js';
import { POE2, TradeService } from '../trade.js';
import { USER_AGENT } from '../user-agent.js';
import { buildPool } from './heart-pool.js';
import { PairTable } from './heart-table.js';
import { OverlayService } from './overlay-service.js';
import { createRateSource, NinjaRates } from './rates.js';
import { SERVER_PACE_MS } from './table-sync.js';

const stateDir = resolve(process.env.HEART_DATA_DIR ?? join(homedir(), '.heart-table'));
const port = Number(process.env.HEART_TABLE_PORT ?? 8377);
const LEAGUE_CHECK_MS = 12 * 3600000;
const stop = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => stop.abort());

await mkdir(stateDir, { recursive: true });
const store = new StateStore(stateDir);
const http = new TradeHttp(new RateLimiter(await store.open(), value => store.save(value), undefined, 4000, undefined, 0, CLOUDFLARE), USER_AGENT, undefined, store);
const trade = new TradeService(http, undefined, process.env.POE2_LEAGUE, undefined, POE2);
trade.leaguesTtlMs = LEAGUE_CHECK_MS;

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

try {
  const { league, entries } = await patiently(async () => ({ league: await trade.currentLeague(stop.signal), entries: await trade.statEntries('desecrated', stop.signal) }));
  const table = new PairTable(join(stateDir, 'poe2-heart-prices.json'), league, buildPool(entries).pool);
  await table.load();
  let shown = '';
  const service = new OverlayService(trade, createRateSource(new NinjaRates(), async () => league), table, league, entries,
    message => { if (message.type === 'status' && message.text !== shown) console.log(shown = message.text); }, undefined, {}, SERVER_PACE_MS);

  const server = createServer((request, response) => {
    const reply = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
    request.resume();
    const url = new URL(request.url ?? '/', 'http://localhost'), since = Number(url.searchParams.get('since') ?? 0);
    if (request.method !== 'GET' || url.pathname !== '/table') return reply(404, { error: 'not found' });
    reply(200, { league, entries: table.since(Number.isFinite(since) ? since : 0) });
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  console.log(`Table for ${league}, one search every ${SERVER_PACE_MS / 1000} s, port ${port}`);

  let checked = Date.now();
  while (!stop.signal.aborted) {
    const wait = await service.step();
    await delay(Math.max(1000, wait), undefined, { signal: stop.signal }).catch(() => {});
    if (Date.now() - checked < LEAGUE_CHECK_MS || stop.signal.aborted) continue;
    checked = Date.now();
    // A new league needs a new table: systemd starts the program again.
    if (await trade.currentLeague(stop.signal).catch(() => league) !== league) { console.log('New league, starting over'); break; }
  }
  server.close();
  server.closeAllConnections();
} catch (error) {
  if (!stop.signal.aborted) { console.error(error); process.exitCode = 1; }
}
await http.close();
await store.close();
