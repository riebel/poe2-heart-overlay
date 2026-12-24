import { z } from 'zod';

const text = z.string().trim().min(1).max(200);
const filterKey = text.regex(/^[a-z][a-z0-9_]*$/);
const finite = z.number().finite();
export const rangeSchema = z.object({ min: finite.optional(), max: finite.optional() }).strict()
  .refine(v => v.min !== undefined || v.max !== undefined, 'Specify min or max')
  .refine(v => v.min === undefined || v.max === undefined || v.min <= v.max, 'min must not exceed max');
const identifier = z.union([text, z.object({ option: text, discriminator: text }).strict()]);
const filterValue = z.object({ min: finite.optional(), max: finite.optional(), option: text.optional(), input: text.optional(),
  r: z.number().int().nonnegative().max(6).optional(), g: z.number().int().nonnegative().max(6).optional(),
  b: z.number().int().nonnegative().max(6).optional(), w: z.number().int().nonnegative().max(6).optional(),
}).strict().refine(v => Object.values(v).some(x => x !== undefined), 'Empty filter')
  .refine(v => v.min === undefined || v.max === undefined || v.min <= v.max, 'min must not exceed max');
const statFilterSchema = z.object({ id: text, min: finite.optional(), max: finite.optional(), option: z.union([text, finite]).optional() }).strict()
  .refine(v => v.min === undefined || v.max === undefined || v.min <= v.max, 'min must not exceed max');
const statGroupSchema = z.object({
  type: z.enum(['and', 'not', 'count', 'mercenary']),
  filters: z.array(statFilterSchema).min(1).max(30),
  value: z.object({ min: z.number().int().nonnegative().optional(), max: z.number().int().nonnegative().optional() }).strict()
    .refine(v => v.min !== undefined || v.max !== undefined, 'Specify a group minimum or maximum')
    .refine(v => v.min === undefined || v.max === undefined || v.min <= v.max, 'min must not exceed max').optional(),
}).strict().superRefine((group, ctx) => {
  if ((group.type === 'and' || group.type === 'not') && group.value) {
    ctx.addIssue({ code: 'custom', message: 'Group bounds apply only to count and mercenary groups', path: ['value'] });
  }
  if (group.type === 'count' && !group.value) {
    ctx.addIssue({ code: 'custom', message: 'A count group requires min or max', path: ['value'] });
  }
  if (group.type === 'mercenary' && (group.filters.length < 2
    || !group.filters[0]!.id.startsWith('mercenary.skill_')
    || group.filters.slice(1).some(stat => !stat.id.startsWith('mercenary.support_')))) {
    ctx.addIssue({ code: 'custom', message: 'A mercenary group requires one mercenary.skill_ first, followed by mercenary.support_ filters', path: ['filters'] });
  }
});
/** Item, price and stat criteria shared by every search tool. */
export const searchCriteria = {
  league: text.optional().describe('Exact PoE 1 PC league ID. Omit for the current softcore challenge league.'),
  name: identifier.optional().describe('Exact unique name, e.g. Tabula Rasa. Use poe_find_catalog to resolve names.'),
  type: identifier.optional().describe('Exact base type, gem or currency name from poe_find_catalog.'),
  category: text.optional().describe('Official category ID, e.g. armour.boots or accessory.ring.'),
  price: z.object({ currency: text.optional(), min: finite.nonnegative().optional(), max: finite.nonnegative().optional() }).strict()
    .refine(v => v.min === undefined || v.max === undefined || v.min <= v.max, 'min must not exceed max').optional()
    .describe('Currency is an exact payment currency ID. Without currency, bounds use GGG chaos-equivalent semantics.'),
  stats: z.array(statFilterSchema).max(30).default([]).describe('Global stat filters combined with AND. Use statGroups to associate Mercenary supports with a specific skill.'),
  statGroups: z.array(statGroupSchema).max(12).default([])
    .describe('Additional official stat groups, combined with the global stats. Types: and, not, count, mercenary. A mercenary group starts with one skill ID and then its support IDs; optional value.min/max preserves the trade UI group threshold. Resolve every ID with poe_find_catalog.'),
  filters: z.record(filterKey, z.record(filterKey, filterValue)).optional()
    .describe('Official filter groups and IDs, e.g. {misc_filters:{corrupted:{option:"false"}},socket_filters:{links:{min:6}}}. Discover with poe_find_catalog(kind="filters").'),
};
export const atMost100Stats = (v: { stats: unknown[]; statGroups: { filters: unknown[] }[] }) => v.stats.length + v.statGroups.reduce((sum, group) => sum + group.filters.length, 0) <= 100;
export const hasCriterion = (v: z.infer<z.ZodObject<typeof searchCriteria>>) => Boolean(v.name || v.type || v.category || v.stats.length || v.statGroups.length || Object.values(v.filters ?? {}).some(g => Object.keys(g).length));
export const searchSchema = z.object({
  ...searchCriteria,
  splitStatGroups: z.boolean().default(false)
    .describe('For complex anonymous searches, split whole stat groups into small queries and intersect their complete result ID lists before fetching offers. Criteria are unchanged. Stops if a partial result is truncated or approximate. tradeUrl then opens the first partial query; searchParts contains every verified partial search URL.'),
  verifyMercenaryCandidates: z.boolean().default(false)
    .describe('For Mercenary-only skill/support searches, fetch price-ordered candidates from a necessary subset and verify every original stat group against fetched mercenarySkills. Returns at most limit matching offers; totalMatches is the confirmed sample, not the market total. tradeUrl opens the broader candidate query. Cannot combine with splitStatGroups.'),
  candidateLimit: z.number().int().min(10).max(500).default(100)
    .describe('Maximum fetched candidates for verifyMercenaryCandidates, in batches of ten. Default 100, max 500. Larger scans require additional rate-limited requests and may take several minutes.'),
  limit: z.number().int().min(1).max(20).default(10),
  includeGoldFee: z.boolean().default(false).describe('Include gold fees only when the user explicitly asks about gold or fees. Omit otherwise.'),
}).strict().refine(atMost100Stats, 'At most 100 stat filters across all groups')
  .refine(v => !(v.splitStatGroups && v.verifyMercenaryCandidates), 'Choose one search strategy')
  .refine(hasCriterion, 'Provide an item name, type, category, stat, stat group or item filter');
export type SearchInput = z.infer<typeof searchSchema>;
export const snapshotSchema = z.object({
  ...searchCriteria,
  includeGoldFee: z.boolean().default(false).describe('Include gold fees only when the user explicitly asks about gold or fees. Omit otherwise.'),
  fetchCount: z.number().int().min(0).max(100).default(20)
    .describe('How many of the cheapest offers to fetch (0-100). Costs 1 search plus ceil(fetchCount/10) fetches.'),
  includeItem: z.boolean().default(false).describe('Add each fetched listing item identity (base type, gem level, quality, corrupted).'),
}).strict().refine(atMost100Stats, 'At most 100 stat filters across all groups')
  .refine(hasCriterion, 'Provide an item name, type, category, stat, stat group or item filter');
export type SnapshotInput = z.infer<typeof snapshotSchema>;
/** The criteria buildQuery and validation consume; both tools share them. */
export type SearchCriteria = Pick<SearchInput, 'name' | 'type' | 'category' | 'price' | 'stats' | 'statGroups' | 'filters'>;

export const leaguesSchema = z.object({ result: z.array(z.object({ id: text, realm: z.string().optional(), text: z.string().optional() })) });
export const filterCatalogSchema = z.object({ result: z.array(z.object({ id: text, title: z.string().optional(), filters: z.array(z.object({
  id: text, text: z.string().optional(), minMax: z.boolean().optional(), sockets: z.boolean().optional(), input: z.unknown().optional(),
  option: z.object({ options: z.array(z.object({ id: z.union([z.string(), z.number(), z.null()]), text: z.string() })).optional() }).optional(),
})) })) });
export const itemsSchema = z.object({ result: z.array(z.object({ id: text, label: text, entries: z.array(z.object({
  name: z.string().optional(), type: text, text: z.string().optional(), disc: z.string().optional(), flags: z.record(z.string(), z.unknown()).optional(),
  // The live catalog names variants (transfigured gems, blighted maps, legacy uniques, warrants) with `disc`;
  // queries must send it back as `discriminator`, so expose it under that name.
}).transform(({ disc, ...entry }): typeof entry & { discriminator?: string } => (disc ? { ...entry, discriminator: disc } : entry))) })) });
export const statsSchema = z.object({ result: z.array(z.object({ id: text, label: text, entries: z.array(z.object({
  id: text, text: z.string().min(1), type: text.optional(), option: z.object({ options: z.array(z.object({ id: z.union([z.number(), z.string()]), text: z.string() })) }).optional(),
})) })) });
export const searchResponseSchema = z.object({ id: z.string().min(1).max(8192), result: z.array(z.string().min(1)), total: z.number().int().nonnegative(), inexact: z.boolean().optional() });
// Null fetch entries occur when an item was sold between search and fetch.
export const fetchResponseSchema = z.object({ result: z.array(z.unknown()) });
// Trade responses can expose either legacy text or structured modifier records.
const modTextSchema = z.union([z.string(), z.object({ description: z.string() }).transform(mod => mod.description)]);
export const listingSchema = z.object({
  id: z.string().min(1),
  listing: z.object({ indexed: z.string().optional(), fee: z.number().finite().nonnegative(),
    price: z.object({ amount: z.number().finite().positive(), currency: text, type: z.string().optional() }),
    account: z.object({ name: z.string(), lastCharacterName: z.string().optional() }).optional(),
  }),
  item: z.object({ id: z.string().optional(), league: text, name: z.string(), typeLine: z.string(), baseType: z.string().optional(),
    ilvl: z.number().optional(), corrupted: z.boolean().optional(), stackSize: z.number().int().positive().optional(),
    explicitMods: z.array(modTextSchema).optional(), implicitMods: z.array(modTextSchema).optional(),
    fracturedMods: z.array(modTextSchema).optional(), craftedMods: z.array(modTextSchema).optional(),
    properties: z.array(z.unknown()).optional(), sockets: z.array(z.unknown()).optional(),
    mercenarySkills: z.array(z.object({ hash: z.number().int(), name: text,
      supports: z.array(z.object({ hash: z.number().int(), name: text, tier: z.number().int().optional() })).optional(),
    })).optional(),
  }),
});
