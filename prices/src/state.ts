import { mkdir, readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { TradeError } from './errors.js';
import { rateStateSchema, type RateState } from './rate-limit.js';

/** Connections coexist; an OS-backed SQLite write lock serializes whole HTTP requests. */
export class StateStore {
  private database?: DatabaseSync;
  private queue: Promise<unknown> = Promise.resolve();
  private exclusive = false;
  constructor(private readonly directory: string, private readonly lockWaitMs = 20000) {}
  async open(): Promise<RateState | undefined> {
    if (this.database) throw new Error('State store is already open.');
    await mkdir(this.directory, { recursive: true });
    this.database = new DatabaseSync(join(this.directory, 'request-lock.sqlite'));
    this.database.exec('PRAGMA busy_timeout = 0');
    try {
      await this.checkLegacyLock();
      return await this.read();
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  private async checkLegacyLock(): Promise<void> {
    const lock = join(this.directory, 'server.lock');
    let owner: string;
    try {
      owner = await readFile(join(lock, 'pid'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      try { await stat(lock); }
      catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw e;
      }
      throw new TradeError('STATE_LOCKED', 'Incomplete legacy server.lock. Stop the old server and inspect this lock before reconnecting.');
    }
    const pid = Number(owner);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new TradeError('STATE_LOCKED', 'Invalid legacy server.lock PID. Inspect the lock before reconnecting.');
    try { process.kill(pid, 0); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw new TradeError('STATE_LOCKED', 'Cannot verify the owner of the legacy rate-limit lock.');
      // Serialize recovery between upgraded processes and recheck the exact owner.
      await this.runExclusive(async () => {
        let current: string;
        try { current = await readFile(join(lock, 'pid'), 'utf8'); }
        catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
        if (current !== owner) throw new TradeError('STATE_LOCKED', 'Legacy lock owner changed; reconnect after the old server stops.');
        try { process.kill(pid, 0); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ESRCH') {
            await rm(lock, { recursive: true, force: true });
            return;
          }
          throw e;
        }
        throw new TradeError('STATE_LOCKED', 'Legacy lock owner is running; stop the old server before reconnecting.');
      });
      return;
    }
    throw new TradeError('STATE_LOCKED', 'An older server version still owns server.lock. Restart that MCP connection once to load multi-chat support; retain rate-state.json.');
  }
  private async read(): Promise<RateState | undefined> {
    try {
      return rateStateSchema.parse(JSON.parse(await readFile(join(this.directory, 'rate-state.json'), 'utf8')));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new TradeError('STATE_INVALID', 'Cannot read rate-limit state. Inspect rate-state.json before restarting.');
    }
  }
  runExclusive<T>(work: (state: RateState | undefined) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const task = this.queue.then(async () => {
      const database = this.database;
      if (!database) throw new Error('State store is closed.');
      const deadline = Date.now() + this.lockWaitMs;
      while (true) {
        signal?.throwIfAborted();
        try { database.exec('BEGIN IMMEDIATE'); break; }
        catch (error) {
          const code = (error as { errcode?: number }).errcode;
          if (code !== 5 && code !== 6) throw error;
          if (Date.now() >= deadline) throw new TradeError('SERVER_BUSY', 'Another chat is using the shared trade request queue. Retry after the indicated delay.', 2);
          await delay(50, undefined, { signal });
        }
      }
      this.exclusive = true;
      try { return await work(await this.read()); }
      finally {
        this.exclusive = false;
        database.exec('ROLLBACK'); // Mutex only; reservations live in the atomic JSON file.
      }
    });
    this.queue = task.catch(() => {});
    return task;
  }
  async save(state: RateState): Promise<void> {
    if (!this.exclusive) throw new Error('Quota state must be saved inside runExclusive.');
    const temporary = join(this.directory, 'rate-state.tmp');
    await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
    await rename(temporary, join(this.directory, 'rate-state.json'));
  }
  async close(): Promise<void> {
    await this.queue;
    this.database?.close();
    this.database = undefined;
  }
}
