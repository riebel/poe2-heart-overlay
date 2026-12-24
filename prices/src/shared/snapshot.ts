/**
 * Fingerprints of a search and its result:
 * the poe_search_snapshot result and the optional observation log line.
 * This module must stay a leaf: it imports nothing from src/*.ts.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

/** Deterministic JSON: object keys sorted, undefined dropped. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Same league + same upstream query body => same fingerprint. Only such snapshots are comparable. */
export function queryFingerprint(league: string, query: unknown): string {
  return createHash('sha256').update(`${league}\n${stableJson(query)}`).digest('hex').slice(0, 32);
}

export type ItemIdentity = NonNullable<SnapshotListing['item']>;
/**
 * Base type, gem level, quality and corruption of a fetched trade item. Gems: baseType names the gem (typeLine can
 * name a granted skill); level "20 (Max)" or "21", quality "+21%" or absent (0). Unreadable values stay null.
 */
export function itemIdentity(item: { typeLine: string; baseType?: string; corrupted?: boolean; properties?: unknown[] }): ItemIdentity {
  const value = (name: string): string | null | undefined => {
    const p = item.properties?.find(x => (x as { name?: unknown })?.name === name) as { values?: unknown } | undefined;
    if (!p) return undefined;
    const first = Array.isArray(p.values) ? (p.values as unknown[])[0] : undefined;
    return Array.isArray(first) && typeof first[0] === 'string' ? first[0] : null;
  };
  const levelText = value('Level'), qualityText = value('Quality');
  const level = levelText ? Number.parseInt(levelText, 10) : NaN;
  const quality = qualityText === undefined ? 0 : qualityText && /^\+?\d+%?$/.test(qualityText.trim()) ? Number.parseInt(qualityText.replace(/[^0-9]/g, ''), 10) : NaN;
  return { type: (item.baseType || item.typeLine).trim(), level: Number.isFinite(level) ? level : null, quality: Number.isFinite(quality) ? quality : null, corrupted: item.corrupted === true };
}

export const priceSchema = z.object({ amount: z.number(), currency: z.string() });

export const snapshotListingSchema = z.object({
  listingId: z.string(),
  /** 0-based position in ids[] (price order of the search). */
  position: z.number().int().nonnegative(),
  seller: z.string().nullable(),
  price: priceSchema,
  indexedAt: z.string().nullable(),
  /** Opt-in only; absent means unknown or not requested, never zero. */
  goldFee: z.number().finite().nonnegative().optional(),
  /** Opt-in (includeItem): what the offer is, e.g. for a search by seller account over many gems. */
  item: z.object({ type: z.string(), level: z.number().int().nullable(), quality: z.number().int().nullable(), corrupted: z.boolean() }).optional(),
});
export type SnapshotListing = z.infer<typeof snapshotListingSchema>;

export const fetchErrorSchema = z.object({ code: z.string(), message: z.string(), retryAfterSeconds: z.number().optional() });

/** Result of poe_search_snapshot. */
export const searchSnapshotSchema = z.object({
  game: z.literal('poe1'),
  realm: z.literal('pc'),
  league: z.string(),
  status: z.literal('securable'),
  queryId: z.string(),
  tradeUrl: z.string(),
  queryFingerprint: z.string(),
  /** Time of the search request (the moment the ids[] order was captured). */
  fetchedAt: z.string(),
  /** Time the last listing batch was fetched; null when nothing was fetched. */
  listingsFetchedAt: z.string().nullable(),
  total: z.number().int().nonnegative(),
  totalIsApproximate: z.boolean(),
  /** Up to 100 listing IDs in upstream price order. */
  ids: z.array(z.string()),
  fetchCount: z.number().int().min(0).max(100),
  listings: z.array(snapshotListingSchema),
  /** IDs requested in fetches that came back empty (sold in between) or malformed. */
  omittedCount: z.number().int().nonnegative(),
  /** false when a fetch failed; ids[] are still valid, listings are partial. */
  complete: z.boolean(),
  fetchError: fetchErrorSchema.optional(),
  query: z.unknown(),
});
export type SearchSnapshot = z.infer<typeof searchSnapshotSchema>;

/** One line of observations.jsonl in POE_STATE_DIR (written only when POE_OBSERVATION_LOG is on). */
export const observationSchema = z.object({
  v: z.literal(1),
  tool: z.enum(['poe_search_instant', 'poe_search_snapshot']),
  loggedAt: z.string(),
  league: z.string(),
  queryId: z.string(),
  queryFingerprint: z.string(),
  /** single-query results are price-ordered and comparable; other strategies are kept but not used for turnover. */
  strategy: z.string(),
  fetchedAt: z.string(),
  total: z.number().int().nonnegative(),
  totalIsApproximate: z.boolean(),
  /** Search IDs in price order that the tool considered (snapshot: up to 100; instant: up to its limit). */
  ids: z.array(z.string()),
  /** How many IDs the upstream search returned (normally min(total, 100)). */
  idsAvailable: z.number().int().nonnegative(),
  // Observation logs retain their existing policy: no gold fees, even for opt-in searches.
  listings: z.array(snapshotListingSchema.omit({ goldFee: true, item: true })),
  complete: z.boolean(),
  fetchError: fetchErrorSchema.optional(),
  query: z.unknown(),
});
export type Observation = z.infer<typeof observationSchema>;

export const OBSERVATION_LOG_FILE = 'observations.jsonl';
