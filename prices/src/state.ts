/** Keeps the used-up searches over a restart, so that the trade site's limits are respected then too. */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { rateStateSchema, type RateState } from './rate-limit.js';

/** After an unreadable file nobody knows what was used up: wait as long as a usual lock. */
const UNKNOWN_MS = 10 * 60000;

export class StateStore {
  private readonly path: string;
  constructor(private readonly directory: string) { this.path = join(directory, 'rate-state.json'); }

  async read(): Promise<RateState | undefined> {
    await mkdir(this.directory, { recursive: true });
    try { return rateStateSchema.parse(JSON.parse(await readFile(this.path, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      console.error(`${this.path} is unreadable, searches start again in ${UNKNOWN_MS / 60000} minutes`);
      return { version: 1, nextRequestAt: 0, blockedUntil: Date.now() + UNKNOWN_MS, groups: {}, policies: {} };
    }
  }

  async save(state: RateState): Promise<void> {
    const temporary = `${this.path}.tmp`;
    await writeFile(temporary, JSON.stringify(state));
    await rename(temporary, this.path);
  }
}
