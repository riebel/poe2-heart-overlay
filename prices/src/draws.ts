/** Local observations only. Count each confirmed reveal once, including all its options.
 * For a reroll only the first draw is unbiased. A modifier already taken was never eligible. */
import { readFile, rename, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { excluded, type PoolMod, sideOf } from './heart-pool.js';

const schema = z.object({ league: z.string(), counts: z.record(z.string(), z.object({
  seen: z.number().int().nonnegative(), eligible: z.number().int().nonnegative(),
})) });

export class Draws {
  private counts: z.infer<typeof schema>['counts'] = {};
  private saving = Promise.resolve();
  constructor(private readonly pool: PoolMod[], private readonly league: string, private readonly path: string) {}
  async load() {
    try {
      const file = schema.parse(JSON.parse(await readFile(this.path, 'utf8')));
      if (file.league === this.league) this.counts = file.counts;
    } catch { /* No compatible observations yet. */ }
    this.apply();
  }
  observe(slot: number, taken: PoolMod[], options: PoolMod[]) {
    const eligible = this.pool.filter(m => m.side === sideOf(slot) && !excluded(m, taken));
    if (taken.length !== slot - 1 || new Set(options).size !== 3 || options.some(m => !eligible.includes(m))) return;
    for (const m of eligible) {
      const count = this.counts[m.key] ??= { seen: 0, eligible: 0 };
      count.eligible++;
      if (options.includes(m)) count.seen++;
    }
    this.apply();
    this.saving = this.saving.then(async () => {
      await writeFile(this.path + '.tmp', JSON.stringify({ league: this.league, counts: this.counts }));
      await rename(this.path + '.tmp', this.path);
    }).catch(() => { /* Keep learning in memory. */ });
    return this.saving;
  }
  /** Start conservatively after 200 draws per side. Shrink noisy frequencies toward uniform. */
  private apply() {
    for (const side of ['prefix', 'suffix']) {
      const mods = this.pool.filter(m => m.side === side);
      const total = mods.reduce((n, m) => n + (this.counts[m.key]?.seen ?? 0), 0);
      if (total < 600) continue;
      for (const mod of mods) {
        const c = this.counts[mod.key];
        if (!c) continue;
        const expected = c.eligible * 3 / mods.length;
        mod.weight = Math.min(1.5, Math.max(0.5, (c.seen + 30) / (expected + 30)));
      }
    }
  }
}
