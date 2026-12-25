/** When other programs on this computer searched: they share the trade site's limits with the helper. */
import { readFile } from 'node:fs/promises';
import { z } from 'zod';

/** Part of the rate-state.json that the overlay and similar programs keep. */
const schema = z.object({ searches: z.array(z.number().nonnegative()).default([]), blockedUntil: z.number().nonnegative().default(0) });

/** Nothing without a readable file: then there is no such program. */
export async function readSearches(path: string): Promise<z.infer<typeof schema>> {
  try { return schema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch { return { searches: [], blockedUntil: 0 }; }
}
