/** Prices for the Heart overlay: answers reveals. */
import { z } from 'zod';
import { TradeError } from './errors.js';
import type { SearchResult, TradeService } from './trade.js';
import { agreedPrice, asGoodAs, bestPartner, lastReveal, listingPrice, livePairs, MATERIAL_CHAOS, OMEN_MARGIN, omenValue, priceAmongEquals, priceForRolls, prospects, reforgeLimit, steps, thirdOmenValue, worthNow, worthOmen, type Listing, type Rival, type Step } from './heart-advice.js';
import { choose, fit, type Choice, type Meta } from './heart-fit.js';
import { marketPrice, MIN_OFFERS, toChaos } from './heart.js';
import { modKey, sideOf, type PoolMod, type StatFilter, plainName } from './heart-pool.js';
import { EXPENSIVE_DIVINES, OFFERS_FOR_CLOSER, STRONG_DIVINES, VALUABLE_DIVINES, type PairTable } from './heart-table.js';
import { decodeRolls, forecast, fourOffers, narrow, quality, sampleUpside, validHeart, type SeenOffer } from './rolls.js';
import { resolveMod, type StatEntry } from './mods.js';
import type { Rates, RateSource } from './rates.js';

export const requestSchema = z.discriminatedUnion('type', [
  /** The user clicked Reveal: the last one no longer counts. */
  z.object({ type: z.literal('busy') }),
  z.object({ type: z.literal('options'), id: z.number().int(), slot: z.number().int().min(1).max(4), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).max(3), options: z.array(z.string()).length(3),
    /** The omen's button is on the screen: only then can the player reroll. */
    reroll: z.boolean().optional() }),
  /** Confirm was clicked with a choice: everything taken so far, this one last. */
  z.object({ type: z.literal('taken'), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).min(1).max(4) }),
  /** The Heart is finished or was reset. */
  z.object({ type: z.literal('done') }),
  /** After two or three choices, is the omen worth it for the next reveal? */
  z.object({ type: z.literal('omen'), id: z.number().int(), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).min(2).max(3) }),
]);
export type OverlayRequest = z.infer<typeof requestSchema>;
/** Colours of the bar and of what belongs to it: 0 below the lower of two amounts, 1 between them, 2 above. */
export type Zone = 0 | 1 | 2;
/** title: what the Heart is worth with this option. chip: on the frame, the average and why the option won. warn: it works against a modifier taken and is not the one to take. source: with which modifiers it fetches that, for the log only.
 * Before reveal 4: most: what it can still become. bar: how likely it ends up in each zone. needs: what is missing for that, one of mods or, with all, every one of them; more: others do it too.
 * At reveal 4: rivals: the offers that lower the price to ask, or the cheapest one above it with rolls as good. note: what to do with the Heart. reforge: it is not worth listing. */
export type Tag = { title: string; detail: string; best: boolean; note?: string; warn?: boolean; chip?: string; source?: string;
  most?: { text: string; zone: Zone }; bar?: { zone: Zone; share: number; text: string }[]; needs?: { zone: Zone; amount: string; mods: string[]; all?: boolean; more?: boolean }[]; rivals?: string; reforge?: boolean };
export type OverlayMessage = { type: 'prices'; id: number; header: string; tags: Tag[]; final: boolean; omen?: boolean;
  /** The omen's button is the best choice, not one of the options. */
  reroll?: boolean;
  /** With reroll: so far only by the table, live prices may still say otherwise. */
  likely?: boolean;
  /** At reveal 4 while the omen's button is on the screen. best: the modifier that would make the Heart worth most. Unless too many prices are missing: what another try brings on average,
   * and how likely it ends as Reforge, above that but no better than the best option on the screen, or better. */
  retry?: { best: { zone: Zone; amount: string; mods: string[] }; average?: string; bar?: Tag['bar'] };
  /** Until when GGG refuses searches, and whether this reveal is priced again by itself afterwards. */
  lockedUntil?: number; rest?: boolean; resumes?: boolean } | { type: 'status'; text: string }
  /** Shown at the Well before a reveal while live searches are paused; without lockedUntil it goes away. */
  /** away: the Well was left, not just a warning that is over. */
  | { type: 'notice'; lockedUntil?: number; rest?: boolean; away?: boolean };

const OMEN = 'Omen of Abyssal Echoes';
const MAX_LIVE_PAIRS = 3;
/** More looks at reveal 4 when the live prices leave one from the table in front. */
const MAX_RECHECKS = 3;
/**
 * The player never waits for a break: reveal 4 searches only while enough searches are left before one, and the more it has used the more must be left.
 * So a slow player gets every search that helps, a fast one the most important one per Heart, and below LEAST_LEFT the table has to do.
 */
const LEAST_LEFT = 5, MORE_LEFT = 1.5;
/** With at least this many offers for every two of three modifiers there are usually enough for the three: 2 to 20 % of them (162 prices of 25 Dec 2026), fewer with good rolls. */
const OFFERS_FOR_THREE = 700;
/** From this value on a price that the table lacks is worth a search of the server. Not the user's own limit: that is nobody's business. */
const MISSED_DIVINES = 1;
/** Ends the searches of a reveal that has used up its share. */
class EnoughSearches extends Error {}
/** Left for reveal 4 when reveal 3 searches live. */
const KEEP_FOR_LAST = LEAST_LEFT;
/** Searches a whole Heart may need: one per option at reveal 3, then reveal 4. */
const HEART_SEARCHES = 3 + KEEP_FOR_LAST;
/** An option without prices is looked up unless another one is worth more than twice as much. */
const GAP_SHARE = 0.5;
/** The server looks up cheap pairs every two days. Older prices do not spare a search. */
const CHEAP_AGE_MS = 4 * 24 * 60 * 60000;
/**
 * One search is enough when the table stays clearly below the limit for reforging, or below what the omen's reroll brings on average.
 * A third modifier can triple a price the table knows for two only: Lightning + Armour 1 divine, with Movement Speed 3 (25 Dec 2026, limit 1 divine).
 */
const CLEAR = { material: 0.8, reroll: 0.5, afterSearch: 0.8 };
/** A sure price is given up only for clearly more: up to a tenth the average is no better, and most tries end below it. */
const REROLL_BELOW = 0.9;
/** Up to this share of the limit the table alone may spare every search. */
const CLEARLY_CHEAP = 0.6;
/** A sample of the table counts for rolls this long. */
const FRESH_MS = 12 * 60 * 60000;
/**
 * Fewer than MIN_OFFERS set no price, but for three wanted modifiers they can speak against a reforge or a low price: at least this many sellers, none of them within the limit and the second one from this many divines on.
 * Energy Shield 58, Evasion 56 and Crit Damage 9: 6 offers from 18 divines, the second 90, while the pair alone was 1 divine (26 Dec 2026).
 * Above the limit they have to ask this many times what the Heart would be listed for: below that the market price is near enough.
 * The cheapest of them is the price, unless two with rolls at least as good agree on more: Lightning 15, Evasion 54 and Rage on Hit was listed for 5 divines, but everything below 13 had lower rolls (27 Dec 2026).
 */
const RARE_SELLERS = 3, RARE_DIVINES = 5, RARE_LEAD = 2;
/** A shorter wait only spaces the searches. */
const LOCK_MS = 30000;
/** How often a reveal is priced again after a pause. */
const MAX_RESUMES = 3;
const ANSWER_MS = 10 * 60000;
/** Below this share of known pairs an option's value says more about the table than about the option. */
const ENOUGH_COVERAGE = 0.5;

/** Facts from poe.ninja, both optional: the price of an Omen of Abyssal Echoes in chaos and what is played. reforgeUpTo: the user's own limit in divines. tableMissing: why there is no price table yet. missed: told of three modifiers the table should have a price for. */
export type Market = { observe?: (slot: number, taken: PoolMod[], options: PoolMod[]) => void; tableMissing?: () => string | null; omen?: () => Promise<number | null>; meta?: Meta | null; reforgeUpTo?: () => number | undefined; missed?: (mods: PoolMod[]) => void };
/** From this share of the best option on, the Heart without the fourth modifier counts as just as good: table and live prices differ by the rate of their time. */
const AS_GOOD = 0.9;
/** Above this share of missing prices the advice on the omen says so, unless the result is clear. Above the second one no result is. */
const OMEN_GAPS = 0.3, OMEN_MANY_GAPS = 0.5;
/** Clear: the gain is this many times the cost, or the cost this many times the gain. */
const OMEN_CLEAR = 2;

/** live: what the search behind the price showed, for the price to ask. */
type Live = { chaos: number; mods: PoolMod[]; offers: number; detail: string; source: string; partner: PoolMod; own: (number | null)[]; rivals: Rival[] };
/** What the modifiers already taken are worth without the fourth one. */
type Base = { mods: PoolMod[]; chaos: number; detail: string; live?: Live };
const WITHOUT = 'even without this mod', LEFT_OUT = 'without this mod';
type Found = { mod: PoolMod; filter: StatFilter; value: number | null };
/** Two amounts in chaos that divide the bars. */
type Limits = [lower: number, upper: number];
/** average: chaos is no price but the mean over what the next reveals can bring. chance: how likely it reaches this many chaos.
 * asPriced: the same mean with Hearts within the limit for reforging at their price. goals: see goalsOf. now: what the Heart fetches as it is, at least that if open. steps: what is missing to get more below the lower limit, from there to the upper one, and above. */
type Average = { goals: number[]; chance: (chaos: number) => number; now: { chaos: number; open: boolean }; steps: (limits: Limits) => (Step | null)[]; asPriced: () => number; lastOmen?: boolean };
/** priced: the modifiers a table price belongs to. rare: what to ask because similar Hearts start far above the estimate. four: the two lowest independent asks for all four mods, for the header only: wishes are no estimate. */
type Value = { mod: PoolMod | null; chaos: number; detail: string; reliable: boolean; source?: string; live?: Live; priced?: PoolMod[]; average?: Average; rare?: Rare; four?: string };
type Rare = { chaos: number; detail: string };
/** In divines, after the user's limit for reforging. */
const GOALS = [5, 20, 50];
const NOTHING_BETTER = 'nothing better known';
/** From this average on the second goal decides between equal options. Between 1.5 and 2 divines the first one often speaks against the option with the highest average (21% of such reveals, measured
 * with the prices of 25 Dec 2026), the second one never. */
const GOOD_DIVINES = 1.5;
/** The least amount that reads as this many divines, so that a chance never speaks against the other numbers. */
const readsAs = (goal: number) => goal - (goal > 10 ? 0.5 : 0.05);
/** The least amount in chaos that reads as more than this one. A hair less, or 1.15 divines at 100 chaos would miss 115. */
function readsAbove(chaos: number, divine: number): number {
  const amount = chaos / divine;
  if (amount < readsAs(1)) return Math.min(Math.round(chaos) + 0.5, readsAs(1) * divine);
  return (amount >= 9.95 ? Math.round(amount) + 0.5 : Math.round(amount * 10) / 10 + 0.05) * divine * (1 - 1e-12);
}

/**
 * In chaos. Two neighbours divide the bars, the same ones for all three options, or they could not be compared. The first one is just above the limit for reforging:
 * white from 0.95 divines on counted Hearts for exactly 1 divine as good, a quarter of all Hearts and more, and in the end they said "Reforge" (27 Dec 2026).
 * A limit that no Heart stays below divides nothing: then it is one divine.
 */
function goalsOf(divine: number, reforgeUpTo = 1): number[] {
  const limit = reforgeLimit(reforgeUpTo, divine);
  return [limit < MATERIAL_CHAOS ? readsAs(1) * divine : limit * (1 + 1e-9), ...GOALS.map(goal => readsAs(goal) * divine)];
}

export class OverlayService {
  private request = 0;
  private lockedUntil = 0;
  /** The reveal on the screen whose live search was refused. */
  private pending: { message: Extract<OverlayRequest, { type: 'options' }>; request: number } | null = null;
  /** Live answers of the last minutes: searching again after a pause starts where it stopped. */
  private readonly answers = new Map<string, { at: number; stats: StatFilter[]; found: { offers: number; chaos: number | null | undefined; rivals: SeenOffer[] } }>();
  private resumes = 0;
  /** The reveal, or the omen, answered without the price table. */
  private untold: { message: Extract<OverlayRequest, { type: 'options' | 'omen' }>; request: number } | null = null;
  private noticed = '';
  private atWell = false;
  /** Leaving was told, coming back not yet. */
  private toldAway = false;
  /** The pause is our own short break, not a refusal. */
  private resting = false;
  /** A fresh draw is worth the average for this reveal, net of any later omen. */
  private omen: { slot: number; taken: string; average: number; cost: number | null; first?: string[] } | null = null;
  /** Live prices of three modifiers from reveal 3, by their texts. */
  private readonly triples = new Map<string, { mods: PoolMod[]; offers: number; live: Live }>();
  private draw?: Extract<OverlayRequest, { type: 'options' }>;
  private extended = false;
  /** Live searches spent on this set of options, including rereads. */
  private spent = { options: '', searches: 0 };
  constructor(private readonly service: TradeService, private readonly rates: RateSource, private readonly table: PairTable, private readonly league: string,
    private readonly entries: StatEntry[], private readonly send: (message: OverlayMessage) => void, private readonly now = Date.now,
    private readonly market: Market = {}) {}

  /** A reveal on the screen was promised another search. */
  get waiting(): boolean { return this.pending?.request === this.request; }
  /** Searches again for the reveal still on the screen once the pause is over. Reads nothing from the screen. */
  async resume(): Promise<void> {
    const { pending } = this;
    if (!pending || this.now() < this.lockedUntil) return;
    this.pending = null;
    if (pending.request !== this.request) return;
    this.resumes++;
    await this.advise(pending.message);
  }
  /** The price table has arrived, or cannot be reached: whatever is still on the screen without it is answered anew. */
  async tableChanged(): Promise<void> {
    const { untold } = this;
    this.untold = null;
    if (untold?.request !== this.request) return;
    if (untold.message.type === 'omen') await this.adviseOmen(untold.message); else await this.advise(untold.message);
  }
  /** Tells of a pause before the first reveal, called every few seconds. It also asks for a short break while reveal 4 would have to do without a live search:
   * otherwise the player only learns that from the finished Heart, and the next one fares the same (26 Dec 2026). How many searches are left is not shown: that only puts pressure on the player. Knows the area from the game's log, not from the screen. */
  async notice(atWell: boolean): Promise<void> {
    let lockedUntil: number | undefined, rest = false;
    if (atWell) {
      const { retryAfterSecondsByEndpoint: wait, blockedUntil, searchesToBreak = Infinity, searchesFreeAt = [] } = await this.service.status();
      const enough = searchesToBreak < LEAST_LEFT ? searchesFreeAt[LEAST_LEFT - searchesToBreak - 1] ?? 0 : 0;
      const seconds = Math.max(wait?.search ?? 0, wait?.fetch ?? 0, Math.ceil((enough - this.now()) / 1000));
      if (seconds * 1000 >= LOCK_MS || (seconds > 0 && this.noticed.startsWith('lock'))) [lockedUntil, rest] = [this.now() + seconds * 1000, !blockedUntil];
    }
    // The end is rounded to seconds and wobbles: only a real change is a new message.
    const key = lockedUntil ? `lock ${rest} ${Math.round(lockedUntil / 5000)}` : '';
    const away = this.atWell && !atWell;
    this.atWell = atWell;
    if (key === this.noticed && !away && !(atWell && this.toldAway)) return;
    [this.noticed, this.toldAway] = [key, away];
    this.send({ type: 'notice', ...(lockedUntil ? { lockedUntil } : {}), ...(rest ? { rest } : {}), ...(away ? { away } : {}) });
  }
  /** Live searches and the user's own price checks in the game can both have caused the pause. */
  private async checkLock(): Promise<void> {
    const { retryAfterSecondsByEndpoint: wait, blockedUntil } = await this.service.status();
    this.resting = !blockedUntil;
    this.lock(Math.max(wait?.search ?? 0, wait?.fetch ?? 0));
  }
  /** Searches left before a pause of any kind. paused: it is there already. */
  private async budget(): Promise<{ left: number; paused: boolean }> {
    const { retryAfterSecondsByEndpoint: wait, requestsLeft, searchesToBreak = Infinity } = await this.service.status();
    const paused = Math.max(wait?.search ?? 0, wait?.fetch ?? 0) * 1000 >= LOCK_MS;
    return { left: paused ? 0 : Math.min(requestsLeft.search, requestsLeft.fetch ?? Infinity, searchesToBreak), paused };
  }
  private lock(seconds: number, least = LOCK_MS): void { this.lockedUntil = seconds * 1000 >= least ? this.now() + seconds * 1000 : 0; }
  /** Holds the reveal for after the pause and tells the overlay how long it lasts. */
  private pause(message?: Extract<OverlayRequest, { type: 'options' }>): { lockedUntil?: number; rest?: boolean; resumes?: boolean } {
    if (this.lockedUntil <= this.now()) return {};
    const resumes = message !== undefined && this.resumes < MAX_RESUMES;
    if (resumes) this.pending = { message, request: this.request };
    return { lockedUntil: this.lockedUntil, ...(this.resting ? { rest: true } : {}), resumes };
  }

  async handle(message: OverlayRequest): Promise<void> {
    this.pending = null;
    this.resumes = 0;
    // Keep the first draw when the same reveal is read again or rerolled.
    if (message.type === 'options' && this.draw?.slot !== message.slot) this.draw = message;
    if (message.type === 'taken' && this.draw && this.market.observe) {
      const { slot, taken, options } = this.draw;
      if (message.taken.at(-1)?.slot === slot) this.market.observe(slot,
        taken.flatMap(t => this.find(t.text, t.slot)?.mod ?? []), options.flatMap(t => this.find(t, slot)?.mod ?? []));
    }
    if (message.type === 'done' || message.type === 'taken') this.draw = undefined;
    // Whatever is still searched for the last reveal is no longer needed.
    if (message.type === 'busy' || message.type === 'taken' || message.type === 'done') this.request++;
    if (message.type === 'options') await this.advise(message);
    if (message.type === 'omen') await this.adviseOmen(message);
  }

  private async adviseOmen(message: Extract<OverlayRequest, { type: 'omen' }>): Promise<void> {
    const { id, taken } = message;
    const slot = taken.length + 1, header = `${OMEN} · ${slot}/4`;
    const request = ++this.request;
    this.omen = null;
    const missingTable = this.market.tableMissing?.() ?? null;
    if (missingTable) {
      this.untold = { message, request };
      this.send({ type: 'prices', id, final: true, omen: true, header, tags: [{ best: false, title: 'Worth it?', detail: missingTable }] });
      return;
    }
    const [rates, price] = await Promise.all([this.rates(), this.market.omen?.() ?? null, this.checkLock()]);
    if (request !== this.request) return;
    const rolled = taken.flatMap(t => this.find(t.text, t.slot) ?? []);
    const mods = rolled.map(o => o.mod), unread = mods.length < taken.length;
    // Without the rate the prices of three modifiers do not count, so the gain would look too small. A modifier nobody read may be the best one.
    const cost = rates && !unread ? price : null;
    const divine = rates?.chaosPerDivine ?? Infinity, table = forecast(this.table, rolled, divine, this.now());
    const { plain, withOmen, missing, missingTriples } = this.tries(table, taken, mods, divine, cost);
    const gain = withOmen - plain, show = (chaos: number) => rates ? money(chaos, rates.chaosPerDivine) : `${Math.round(chaos)}c`;
    const yes = worthOmen(gain, cost), close = cost !== null && !yes && gain >= cost * (1 - OMEN_MARGIN);
    const clear = cost !== null && (gain > cost * OMEN_CLEAR || gain * OMEN_CLEAR < cost);
    const gaps = missing > (clear ? OMEN_MANY_GAPS : OMEN_GAPS) || !rates
      // What a fourth modifier adds to an already valuable Heart shows only in prices for three together: a single one can turn a clear result.
      || (rates !== null && plain >= VALUABLE_DIVINES * rates.chaosPerDivine && missingTriples > OMEN_GAPS)
      // Two of the modifiers taken may already be worth more together than any try brings.
      || (!this.triples.has(textKey(taken)) && mods.some((a, i) => mods.slice(i + 1).some(b => this.table.belong(a, b) && !this.table.get(a, b))));
    // Whoever uses it against the advice can reroll as well. Whether it was used shows the button.
    if (rates && !unread) this.omen = { slot, taken: textKey(taken), average: plain, cost };
    this.send({ type: 'prices', id, final: true, omen: true, ...this.pause(), header, tags: [{ best: yes, title: cost === null ? 'Worth it?' : yes ? 'Worth it' : 'Not worth it',
      detail: unread ? 'one of your mods was not read' : `adds about ${show(gain)}, costs ${cost === null ? '?' : show(cost)}`, note: unread ? '' : [...(close ? ['close'] : []), ...(gaps ? ['some prices missing'] : [])].join(' · ') }] });
  }

  /** What the next reveal brings on average, with and without the omen. */
  private tries(table: ReturnType<typeof forecast>, taken: { text: string }[], mods: PoolMod[], divine: number, cost: number | null) {
    return mods.length === 2 ? thirdOmenValue(table, mods, divine, cost, undefined, this.reforge(divine))
      : omenValue(table, mods, divine, this.triples.get(textKey(taken))?.live.chaos ?? 0, this.reforge(divine));
  }

  private find(text: string, slot: number): Found | null {
    try {
      const resolved = resolveMod(text, this.entries), mod = this.table.pool.find(m => m.key === modKey(sideOf(slot), resolved.statId));
      if (!mod) return null;
      // Where a prefix and a suffix share the stat, a search without the limit would also find Hearts with the other one.
      const { min, max } = mod.filter, { value } = resolved, filter = { ...resolved.filter };
      if (value !== null && min !== undefined && value >= min) filter.min = Math.max(min, filter.min ?? min);
      if (value !== null && max !== undefined && value <= max) filter.max = max;
      return { mod, filter, value };
    } catch { return null; }
  }

  private async advise(message: Extract<OverlayRequest, { type: 'options' }>): Promise<void> {
    const { id, slot, taken, options } = message;
    const request = ++this.request, current = () => request === this.request;
    if (this.omen && (this.omen.slot !== slot || this.omen.taken !== textKey(taken))) this.omen = null;
    if (slot === 1) { this.triples.clear(); this.extended = false; }
    // At once: the player may reroll before the answer is complete, and the omen works only once.
    if (this.omen) this.omen.first ??= options;
    // Neither a guess nor searches for single prices: the last reveals need them. Reveal 4 is searched live.
    const missingTable = slot < 4 ? this.market.tableMissing?.() : null;
    if (missingTable) {
      this.untold = { message, request };
      this.send({ type: 'prices', id, final: false, header: `Reveal ${slot}/4`, tags: options.map(() => ({ title: '–', detail: missingTable, best: false })) });
      return;
    }
    // The button is there, but nobody asked about the omen before: the overlay was started again in the middle of the Heart.
    const forgotten = message.reroll === true && !this.omen && (slot === 3 || slot === 4) && taken.length === slot - 1;
    const [rates, omenCost] = await Promise.all([this.rates(), forgotten ? this.market.omen?.() ?? null : null, this.checkLock()]);
    if (!current()) return;
    if (!rates) { this.send({ type: 'prices', id, final: true, header: `Reveal ${slot}/4 · no exchange rate`, tags: options.map(() => ({ title: '–', detail: 'poe.ninja unreachable', best: false })) }); return; }
    const divine = rates.chaosPerDivine;
    const own = taken.flatMap(t => this.find(t.text, t.slot) ?? []), found = options.map(text => this.find(text, slot));
    const mods = own.map(o => o.mod), unread = own.length < taken.length;
    // With the button still there these are the first options.
    if (forgotten && !unread) this.omen = { slot, taken: textKey(taken), average: this.tries(forecast(this.table, own, divine, this.now()), taken, mods, divine, omenCost).plain, cost: omenCost, first: options };
    const omen = message.reroll ? this.omen : null;
    const lastCost = slot === 3 ? this.omen?.cost ?? null : null;

    /** What the omen could bring at reveal 4 beside these options, while its button is there. chances: how likely another try ends above each of them. */
    let another = (_: Value[]): { retry: NonNullable<Extract<OverlayMessage, { type: 'prices' }>['retry']>; chances?: (number | undefined)[] } | null => null;
    const reveal = (header: string, values: Value[], final: boolean, advice?: Advice, refused = false, reroll: boolean | 'likely' = false) => {
      if (!current()) return;
      const more = another(values);
      this.send({ type: 'prices', id, header, final, ...(more ? { retry: more.retry } : {}), ...this.pause(refused ? message : undefined), ...(reroll ? { reroll: true } : {}), ...(reroll === 'likely' ? { likely: true } : {}), tags: toTags(values, divine, reroll ? null : this.pick(values, mods, slot, divine), mods, advice, more?.chances) });
    };
    // Rereading one option differently still counts as the first draw. Never discard an unread option.
    const rerolls = (now: Value[], share = 1) => {
      const { first = [] } = omen ?? {};
      if (!omen || unread || !found.every(o => o) || options.filter((o, i) => o === first[i]).length < 2) return false;
      const best = Math.max(...now.map(v => v.chaos)), material = slot === 4 && this.isMaterial(best, divine);
      // What would be reforged anyway has nothing to lose, and counts as little as in the average of another try. Whether to leave out searches is still asked by its price: it can be too low.
      return (material && share === 1 ? Math.min(best, MATERIAL_CHAOS) : best) + 1e-8 < freshDraw() * Math.min(share, material ? 1 : REROLL_BELOW);
    };
    /**
     * What another try brings on average. Live prices of this Heart count there as well as for the options:
     * the table still had 5.9 divines for the three mods taken, live they were 4, and a sure 14 lost to an average of 14.5 instead of 13.7 (26 Dec 2026).
     */
    let freshDraw = () => omen?.average ?? 0;
    const forecasts = () => forecast(this.table, own, divine, this.now());
    if (slot < 4) {
      const outlooks = () => found.map(option => option ? this.outlook(option, own, slot, divine, 0, lastCost) : unknown);
      let values = outlooks();
      const header = `Reveal ${slot}/4`;
      /** An option that may be worth far more with what is taken is not given away. */
      const givenAway = () => found.flatMap(o => o && !worths.has(o.mod) ? mods.filter(m => this.table.belong(o.mod, m) && !this.table.get(o.mod, m)).map((m): [PoolMod, PoolMod] => [o.mod, m]) : []);
      const finish = (problem: string, short: boolean) => {
        const better = slot === 3 && !problem && rerolls(values), unknown = better && givenAway().length > 0, again = better && !short && !unknown;
        reveal(problem ? `${header} · ${problem}` : again ? `${header} · reroll now` : short && unknown ? `${header} · search limit reached` : header, values, true, undefined, !!problem || short, again);
      };
      const worth = mods.length === 2 ? bestPartner(this.table, mods[0]!, [mods[1]!])?.chaos ?? 0 : 0;
      const open = slot === 3 && mods.length === 2 ? found.flatMap((option, i) => option && mods.every(m => m.statId !== option.mod.statId)
        && Math.max(worth, bestPartner(this.table, option.mod, mods)?.chaos ?? 0) >= VALUABLE_DIVINES * divine ? [{ option, i }] : []) : [];
      const worths = new Map<PoolMod, number>();
      if (omen && slot === 3) freshDraw = () => worths.size ? thirdOmenValue(forecasts(), mods, divine, omen.cost, worths, this.reforge(divine)).plain : omen.average;
      const { left } = await this.budget();
      let problem = '';
      if (!open.length) {
        // A missing price may hide an expensive modifier: look it up now, it stays in the table.
        const first = slot === 3 && rerolls(values) ? givenAway() : [], gaps = [...first, ...this.gaps(values, mods).filter(([a, b]) => !first.some(p => p.includes(a) && p.includes(b)))], searches = gaps.slice(0, Math.max(0, left - HEART_SEARCHES));
        try {
          for (const [n, pair] of searches.entries()) {
            reveal(`Reveal ${slot}/4 · looking up price ${n + 1}/${searches.length}`, values, false);
            if (!current()) return;
            const { offers, chaos } = await this.lookUp(pair.map(m => m.filter), rates);
            await this.table.store(pair, { at: this.now(), offers, chaos });
            if (!current()) return;
            values = outlooks();
          }
        } catch (error) { if (!current()) return; problem = this.problem(error); }
        finish(problem, searches.length < gaps.length);
        return;
      }
      // After a pause what was already searched costs nothing.
      const known = ({ option }: { option: Found }) => this.known(this.filters([option, ...own])) !== null, enough = left >= open.filter(o => !known(o)).length + KEEP_FOR_LAST;
      const affordable = enough ? open : open.filter(known);
      try {
        for (const [n, { option, i }] of affordable.entries()) {
          reveal(`Reveal 3/4 · checking three mods ${n + 1}/${affordable.length}`, values, false);
          if (!current()) return;
          const live = await this.together([option, ...own], rates);
          // What a later look finds replaces the price from before, also when too few offers are left for one.
          if (live.chaos === null) this.triples.delete(textKey([...taken, { text: options[i]! }]));
          if (live.chaos != null) this.triples.set(textKey([...taken, { text: options[i]! }]), { mods: [option.mod, ...mods], offers: live.offers, live: { ...live, chaos: live.chaos } });
          if (live.chaos != null) worths.set(option.mod, live.chaos);
          // Too few offers are no price: the pairs still count.
          values[i] = live.chaos == null ? { ...values[i]!, detail: live.chaos === null ? `three mods: only ${live.offers} offers` : 'three mods: no clear price' }
            // What the fourth reveal can add comes on top of the live price, so the average is worked out anew.
            : { ...this.outlook(option, own, slot, divine, live.chaos, lastCost), detail: live.detail, source: live.source, reliable: true };
        }
      } catch (error) { if (!current()) return; problem = this.problem(error); }
      finish(problem, !enough);
      return;
    }

    // Reveal 4: the table answers at once, live searches with the real rolls replace it step by step.
    const live = new Map<PoolMod, Live>(), checked = new Set<PoolMod>();
    /** With which taken modifiers, alone or two together, each option has a live price. */
    const priced = new Map<PoolMod, PoolMod[][]>();
    const values = () => found.map(option => option ? this.finished(option.mod, mods, live.get(option.mod), checked.has(option.mod), base, priced.get(option.mod), isSettled) : unknown)
      // A taken modifier that was not read may be worth more than all the others.
      .map(value => unread ? { ...value, reliable: false } : value);
    let base = this.base(taken, mods);
    if (omen) freshDraw = () => {
      if (!base?.live && !live.size) return omen.average;
      const now = values(), finals = new Map(found.flatMap((o, i) => o && live.has(o.mod) ? [[o.mod, now[i]!.chaos] as const] : []));
      return omenValue(forecasts(), mods, divine, base?.live ? base.chaos : 0, this.reforge(divine), undefined, finals).plain;
    };
    if (message.reroll && !unread) another = now => {
      const reforge = this.reforge(divine), shown = new Map(now.flatMap(v => v.mod && v.reliable ? [[v.mod, v.chaos] as const] : []));
      const { top, chance, missing } = omenValue(forecasts(), mods, divine, base?.live ? base.chaos : 0, reforge, undefined, shown);
      if (!top) return null;
      // From one Heart to reforge to the next is no improvement, and neither is what reads the same.
      const better = (chaos: number) => Math.max(readsAbove(chaos, divine), reforge * (1 + 1e-9)), first = Math.max(...now.map(v => v.chaos));
      // Below the limit nothing is worth listing. If that is all there is on the screen, everything above it is better: then the next goal divides the rest, as at reveals 1 to 3.
      const goals = goalsOf(divine, this.market.reforgeUpTo?.()), lower = goals[0]!, upper = this.isMaterial(first, divine) ? goals.find(goal => goal > lower) ?? lower : better(first);
      const best = { zone: (top.chaos >= upper ? 2 : top.chaos >= lower ? 1 : 0) as Zone, amount: money(top.chaos, divine), mods: [plainName(top.mod)] };
      if (missing > OMEN_MANY_GAPS) return { retry: { best } };
      // The same average that decides on the advice.
      return { retry: { best, average: money(freshDraw(), divine), bar: shares(chance(lower, false), chance(upper, false)) }, chances: now.map(v => v.mod ? chance(better(v.chaos), false) : undefined) };
    };
    const optionPairs = livePairs(this.table, mods, found.flatMap(o => o?.mod ?? []), MAX_LIVE_PAIRS);
    // Is the Heart already worth more than any option makes it? Then the question is what each one adds to that.
    const settled = base !== null && base.chaos >= VALUABLE_DIVINES * divine && optionPairs.every(p => (this.table.get(p.option, p.partner)?.chaos ?? 0) < base!.chaos * 0.9);
    // Three modifiers whose table price beats every pair and the Heart as it is are looked up first.
    const dearest = Math.max(base?.chaos ?? 0, ...optionPairs.map(p => this.table.get(p.option, p.partner)?.chaos ?? 0));
    const lead = found.flatMap(o => { const set = o && this.tableBest(o.mod, mods); return set && set.set.length > 1 && set.chaos > dearest ? [{ option: o.mod, ...set }] : []; }).sort((a, b) => b.chaos - a.chaos)[0];
    /** unasked: a table price that was never searched is still clearly in front, so it is no base for a price to ask. */
    let problem = '', lookedAtBase = false, unasked = false, short = false, ownThin = false;
    const pairsHere = mods.flatMap((a, i) => [...mods.slice(i + 1), ...found.flatMap(o => o?.mod ?? [])].map(b => [a, b] as const));
    const complete = pairsHere.every(([a, b]) => !this.table.isWanted(a, b) || this.table.get(a, b));
    const fresh = pairsHere.every(([a, b]) => !this.table.isWanted(a, b) || this.now() - (this.table.get(a, b)?.at ?? 0) < CHEAP_AGE_MS);
    /** Sets a live search of this reveal answered: with a price, or two alone with too few offers for one. */
    const settledSets: PoolMod[][] = [];
    const isSettled = (a: PoolMod, b: PoolMod) => settledSets.some(set => set.includes(a) && set.includes(b));
    /** Two that strengthen each other and have no price from anywhere: they may be worth many times the rest, so the Heart is not called cheap before they are searched. */
    const unknownPairs = () => pairsHere.filter(([a, b]) => this.table.belong(a, b) && !this.table.get(a, b)
      && !(base?.live && base.mods.includes(a) && base.mods.includes(b)) && !isSettled(a, b));
    // The table answers that at once, unless it lacks a price that could turn it.
    const likely = (now: Value[]) => complete && now.every(v => v.reliable) && rerolls(now);
    // Clear by every known price: when the first search agrees, more of them would only bring the next break closer.
    const table = values(), known = fresh && complete && !unread && found.every(o => o) && table.every(v => v.reliable);
    const poor = known && table.every(v => this.isMaterial(v.chaos / CLEAR.material, divine)), hopeless = known && rerolls(table, CLEAR.reroll);
    const key = [...taken.map(t => t.text), ...options].join('|');
    if (this.spent.options !== key) this.spent = { options: key, searches: 0 };
    /** Too few offers for the three are no answer: then two of them are searched as well. */
    const answered = () => !!(lookedAtBase && base?.live) || live.size > 0 || (checked.size > 0 && asked.length > 1);
    const thin = () => !answered() && (ownThin || (checked.size > 0 && asked[0]!.set.length > 1));
    /** What is known already costs nothing. The two after a thin answer for the three belong to the same look, so no more has to be left for them. */
    const affords = async (stats: StatFilter[]) => {
      if (this.known(stats)) return { ok: true, costs: false };
      const { left, paused } = await this.budget(), { searches } = this.spent;
      // In a pause the search itself says how long: the player sees the countdown, and the search follows afterwards.
      return { ok: paused || left >= (thin() && stats.length === 2 ? LEAST_LEFT - searches : LEAST_LEFT + searches * MORE_LEFT), costs: !paused };
    };
    /** Every search of this reveal goes through here. */
    const allow = async (stats: StatFilter[], optional = false) => {
      const { ok, costs } = await affords(stats);
      if (optional && (!ok || !costs)) return false;
      if (!current() || !ok) throw new EnoughSearches();
      if (costs) this.spent.searches++;
      // Only the first two after the three belong to the same look.
      if (stats.length === 2) ownThin = false;
      return true;
    };
    const material = () => poor && answered() && values().every(v => this.isMaterial(v.chaos, divine));
    /** Three modifiers were searched for this option and hardly anybody sells them: its price is still the old one from the table. */
    const unanswered = (option: PoolMod) => hopeless && !live.has(option) && checked.has(option) && !priced.has(option);
    const enough = () => sure || material() || (hopeless && answered() && !asked.some(a => unanswered(a.option)) && rerolls(values(), CLEAR.afterSearch));
    // Once we investigate a possible four-mod premium, wait for the full comparison
    // before inviting the player to discard this draw.
    let checkingFour = false;
    const searching = (step: string) => {
      const now = values(), hint = !checkingFour && likely(now);
      reveal(`${hint ? 'Reroll likely' : 'Reveal 4/4'} · ${step}`, now, false, undefined, false, hint && 'likely');
    };
    const shown = (mod: PoolMod) => [...own, ...found].find(o => o?.mod === mod)!;
    /**
     * Whichever option is taken, the table alone says Reforge: a search would only cost time and bring the next break closer. Each option has to be cheap by itself, not only the framed one:
     * two Hearts that promised 1 divine at most became 2 and 5 with Extra Fire at reveal 4 (26 Dec 2026). With the omen the reroll is still looked at.
     */
    const sure = known && !omen && table.every(v => this.clearlyCheap([...mods, v.mod!], v.chaos, (this.market.reforgeUpTo?.() ?? 1) * divine, divine, shown)) && isReforge(this.ask(table, mods, divine, {}, shown));
    const asked: { option: PoolMod; set: PoolMod[] }[] = [];
    /** Every live price of three modifiers, for the server. */
    const threes: { mods: PoolMod[]; chaos: number }[] = base?.live && base.mods.length === 3 ? [{ mods: base.mods, chaos: base.live.chaos }] : [];
    const price = async (option: PoolMod, partners: PoolMod[]) => {
      // The same question again is no second answer.
      if (asked.some(a => a.option === option && a.set.length === partners.length && partners.every(m => a.set.includes(m)))) return;
      await allow(this.filters([option, ...partners].map(shown)));
      asked.push({ option, set: partners });
      const result = await this.together([option, ...partners].map(shown), rates);
      // Offers without an exchange rate say nothing, not even that there is no price.
      if (result.chaos === undefined) return;
      checked.add(option);
      if (result.chaos !== null || partners.length === 1) settledSets.push([option, ...partners]);
      if (result.chaos === null) return;
      priced.set(option, [...priced.get(option) ?? [], partners]);
      if (partners.length === 2) threes.push({ mods: [option, ...partners], chaos: result.chaos });
      if (result.chaos > (live.get(option)?.chaos ?? 0)) live.set(option, { ...result, chaos: result.chaos });
    };
    /** The modifiers taken, with their own rolls. All three first: together they fetch no less than any two, sometimes more (25 Dec 2026: Extra Chaos + Crit Damage 1 div, with Spell Crit 2 div).
     * Too few offers for them: the best two, if asked for. */
    const ownMods = async (pair?: PoolMod[]) => {
      for (const searched of [...(own.length > 2 ? [own] : []), ...(pair ? [own.filter(o => pair.includes(o.mod))] : [])]) {
        searching('checking your mods');
        await allow(this.filters(searched));
        const { chaos, offers, ...rest } = await this.together(searched, rates);
        if (!current()) return;
        if (chaos == null) { ownThin ||= chaos === null && searched.length > 2; continue; }
        if (searched.length > 2) threes.push({ mods: searched.map(s => s.mod), chaos });
        lookedAtBase = true;
        base = { mods: searched.map(s => s.mod), chaos, detail: offersText(offers), live: { ...rest, chaos, offers } };
        return;
      }
    };
    /** Only when the Heart would be given away otherwise: any price above that is enough to keep it. */
    const tried = new Set<PoolMod>();
    const searchUnknown = async () => {
      for (const [a, b] of unknownPairs()) {
        // Asked without an answer: the same question again brings none either.
        if (mods.includes(b) && tried.has(b)) continue;
        const now = values();
        if (!now.every(v => this.isMaterial(v.chaos, divine)) && !rerolls(now)) return;
        if (!mods.includes(b)) {
          searching('checking mods that fit');
          await price(b, [a]);
        } else {
          searching('checking your mods');
          tried.add(b);
          const both = own.filter(o => o.mod === a || o.mod === b);
          await allow(this.filters(both));
          const { chaos, offers, ...rest } = await this.together(both, rates);
          if (!current()) return;
          if (chaos !== undefined) settledSets.push([a, b]);
          if (chaos != null && chaos > (base?.chaos ?? 0)) {
            lookedAtBase = true;
            base = { mods: [a, b], chaos, detail: offersText(offers), live: { ...rest, chaos, offers } };
          }
        }
        if (!current()) return;
      }
    };
    /** The most promising three with an expensive modifier that nobody priced yet; without an option: those taken. */
    const closer = () => {
      const pairsOf = (set: PoolMod[]) => set.flatMap((a, i) => set.slice(i + 1).map(b => [a, b] as const));
      const sets = [...(base?.live ? [] : [{ option: null, set: mods }]), ...found.flatMap(o => o ? mods.flatMap((a, i) => mods.slice(i + 1).map(b => ({ option: o.mod, set: [a, b] }))) : [])];
      return sets.flatMap(({ option, set }) => {
        const all = option ? [option, ...set] : set, expensive = all.filter(m => this.table.reach(m) >= EXPENSIVE_DIVINES * divine).length;
        if (all.length < 3 || !expensive || new Set(all.map(m => m.statId)).size < 3 || this.table.getTriple(all) || pairsOf(all).some(([a, b]) => (this.table.get(a, b)?.offers ?? Infinity) < OFFERS_FOR_CLOSER)) return [];
        // With gaps, require two valuable mods and two well supplied pairs in this set.
        if (!complete && (expensive < 2 || pairsOf(all).filter(([a, b]) => (this.table.get(a, b)?.offers ?? 0) >= OFFERS_FOR_CLOSER).length < 2)) return [];
        const synergy = all.reduce((n, m, i) => n + fit(m, all.slice(i + 1)).score, 0);
        const prices = pairsOf(all).map(([a, b]) => this.table.get(a, b)?.chaos ?? 0);
        return [{ option, set, expensive, synergy, top: Math.max(...prices), sum: prices.reduce((a, b) => a + b, 0) }];
      }).sort((a, b) => b.expensive - a.expensive || b.synergy - a.synergy || b.top - a.top || b.sum - a.sum)[0];
    };
    try {
      if (settled && !sure) {
        const best = base!.mods, extra = found.flatMap(o => o && best.every(m => m.statId !== o.mod.statId) ? [o.mod] : []);
        const pair = this.bestPair(mods)?.mods ?? best.slice(0, 2);
        // What leads in the table comes first: it may be the only search.
        if (lead) {
          searching('checking three mods');
          await price(lead.option, lead.set);
          if (!current()) return;
        }
        // Reveal 3 searched them already, unless the overlay was restarted since.
        if (!base!.live) await ownMods(pair);
        if (!current()) return;
        const checks = extra.map(option => ({ option, set: option === lead?.option ? pair : this.likeliest(option, mods, pair) }))
          .filter(c => c.option !== lead?.option || !c.set.every(m => lead.set.includes(m)));
        for (const [i, { option, set }] of checks.entries()) {
          searching(`checking three mods ${i + 1}/${checks.length}`);
          await price(option, set);
          if (!current()) return;
        }
      }
      if (lead && !settled && !sure) {
        searching('checking three mods');
        await price(lead.option, lead.set);
        if (!current()) return;
      }
      const [first] = optionPairs;
      // Hardly anybody sells three modifiers of material (none of six Hearts on 25 Dec 2026), so there the pair comes at once. With an expensive one in it the three come first:
      // after two pairs no search may be left for them (26 Dec 2026).
      const look = !sure && !unread && !lead && !settled && dearest < VALUABLE_DIVINES * divine ? closer() : undefined;
      if (look?.option) {
        searching('checking three mods');
        await price(look.option, look.set);
      } else if (look) await ownMods();
      if (!current()) return;
      // Before a reroll three modifiers say most.
      if (hopeless && !poor && first && !lead && !settled && !look) {
        const [third] = this.thirds(first.option, first.partner, mods);
        if (third) {
          searching('checking three mods');
          await price(first.option, [first.partner, third]);
          if (!current()) return;
        }
      }
      if (!unread) await searchUnknown();
      if (!current()) return;
      // A pair fetches no more than the same two with a third one.
      // An option left without an answer comes first: with a third modifier not asked for yet it was 5 divines, and the reroll was advised beside an old price of 1.1 (30 Dec 2026).
      const pairs = settled ? [] : optionPairs.filter(p => !priced.get(p.option)?.some(set => set.includes(p.partner))).sort((a, b) => Number(unanswered(b.option)) - Number(unanswered(a.option)));
      for (const [i, { option, partner }] of pairs.entries()) {
        if (enough()) break;
        // Once the first two comparisons agree on a cheap Heart, save the third
        // pair check for a plausible upgrade or an incomplete table.
        if (i >= 2 && known && live.size && !lead && !settled && !omen && table.every(v => this.isMaterial(v.chaos, divine))
          && values().every(v => this.isMaterial(v.chaos, divine)) && fit(option, mods).score <= 0
          && this.table.reach(option) < EXPENSIVE_DIVINES * divine) break;
        // A live triple is stronger evidence than a second weak pair for the same option.
        const triple = priced.get(option)?.some(set => set.length === 2);
        if (triple && (this.table.get(option, partner)?.chaos ?? Infinity) * 2 < live.get(option)!.chaos) continue;
        searching(`searching live ${i + 1}/${pairs.length}`);
        const again = unanswered(option);
        const plenty = (m: PoolMod) => [[option, partner], [option, m], [partner, m]].every(([a, b]) => (this.table.get(a!, b!)?.offers ?? 0) >= OFFERS_FOR_THREE);
        const next = (m: PoolMod) => !asked.some(a => a.option === option && a.set.includes(partner) && a.set.includes(m)) && (plenty(m) || (this.table.getTriple([option, partner, m])?.offers ?? 0) >= MIN_OFFERS);
        let third = this.thirds(option, partner, mods).find(again ? next : plenty);
        // Another three only while there is room for more than the two.
        if (third && thin() && !(await affords(this.filters([option, partner, third].map(shown)))).ok) third = undefined;
        await price(option, third ? [partner, third] : [partner]);
        if (!current()) return;
        // Hardly anybody sells the three with rolls like these: then the two.
        if (third && !priced.has(option)) await price(option, [partner]);
        if (!current()) return;
      }
      // Live prices below the table can leave one in front that was not looked up.
      let rechecks = 0, ownAsked = settled;
      while (!enough()) {
        const first = Math.max(base?.chaos ?? 0, ...[...live.values()].map(l => l.chaos));
        const top = found.flatMap(o => { const set = o && this.tableBest(o.mod, mods, priced.get(o.mod), asked.filter(a => a.option === o.mod).map(a => a.set)); return set && set.chaos * (rechecks ? AS_GOOD : 1) > first ? [{ option: o.mod, ...set }] : []; }).sort((a, b) => b.chaos - a.chaos)[0];
        if (top && rechecks >= MAX_RECHECKS) { unasked = true; break; }
        if (!top) {
          // The Heart as it is stays in front: what to ask for it needs offers with its own rolls.
          if (ownAsked || !base || base.live || base.chaos < first * AS_GOOD || base.chaos <= MATERIAL_CHAOS) break;
          ownAsked = true;
          await ownMods(base.mods);
          if (!current()) return;
          continue;
        }
        rechecks++;
        searching('checking the best one');
        await price(top.option, top.set);
        if (!current()) return;
      }
      // The live prices may have made it cheap only now.
      if (!unread) await searchUnknown();
      if (!current()) return;
      // Check the leading Heart before optional third-mod searches use up the budget.
      // The winner can still be a table quote when a live triple had too few offers.
      const currentValues = values(), choice = this.pick(currentValues, mods, 4, divine);
      if (choice && !unread && !sure && !material()) {
        const candidate = currentValues[choice.index]!, heart = [...own, found[choice.index]!];
        const stats = heart.map(o => o.filter);
        if (candidate.chaos >= VALUABLE_DIVINES * divine && this.worthFourSearch(heart, divine)) {
          if (await allow(stats, true)) {
            checkingFour = true;
            searching('checking all four mods');
            await this.lookUp(stats, rates, heart.map(o => o.value));
          }
        }
        if (!current()) return;
      }
      // Buyers sometimes pay for a third modifier: always one more look at the winner, and at both others when it is valuable.
      const [winner, offer] = [...live].sort((a, b) => b[1].chaos - a[1].chaos)[0] ?? [];
      const others = settled || !winner || enough() || (base?.chaos ?? 0) >= offer!.chaos * AS_GOOD ? [] : this.thirds(winner, offer!.partner, mods).filter(m => !asked.some(a => a.option === winner && a.set.includes(m) && a.set.includes(offer!.partner)));
      for (const [i, third] of others.slice(0, 2).entries()) {
        if (i && live.get(winner!)!.chaos < STRONG_DIVINES * divine) break;
        // A narrower search is unlikely to find twenty matches if the unfiltered set just had fewer.
        const recent = this.table.getTriple([winner!, offer!.partner, third]);
        // Once a triple is priced, a low-demand fourth mod without synergy or
        // evidence of a premium is less useful than saving the next search.
        if (offer!.own.length === 3 && !recent?.chaos && third.tier === 1 && fit(third, [winner!, offer!.partner]).score <= 0
          && (this.table.get(winner!, third)?.chaos ?? 0) < offer!.chaos * 0.4) continue;
        // Unless those few are far dearer: then the search shows whether they are with rolls like these.
        const dear = (recent?.sample?.length ?? 0) >= RARE_SELLERS && recent!.sample!.every(o => o.chaos >= RARE_LEAD * offer!.chaos);
        if (recent && recent.offers < MIN_OFFERS && !dear && this.now() - recent.at < 12 * 3600000) continue;
        searching(`checking third mod${i ? ' 2/2' : ''}`);
        await price(winner!, [offer!.partner, third]);
        if (!current()) return;
      }
      // The price in front may be that of lower rolls: then one more search asks for those of this Heart.
      const now = values(), index = unread || enough() ? undefined : this.pick(now, mods, 4, divine)?.index, front = index === undefined ? undefined : now[index]!.live;
      if (front && this.hidesEquals(front, divine)) {
        const searched = front.mods.map(shown), stats = searched.map(exactly);
        // Known already when the same options are read again.
        if (this.known(stats) || await allow(stats, true)) {
          searching('checking your rolls');
          const { offers, rivals } = await this.lookUp(stats, rates, undefined, 1), equals = asGoodAs(front.own, rivals), chaos = priceAmongEquals(front.chaos, equals, highRoll(searched));
          if (!current()) return;
          // Without a price from them they still say how far up the next one is.
          const better: Live = { ...front, chaos, rivals: [...front.rivals.filter(o => !asGoodAs(front.own, [o]).length), ...equals], ...(chaos > front.chaos ? { offers, detail: `${offersText(offers)} · your rolls` } : {}) };
          if (base?.live === front) base = { ...base, chaos, detail: better.detail, live: better };
          else live.set(found[index!]!.mod, better);
        }
        if (!current()) return;
      }
    } catch (error) {
      if (!current()) return;
      short = true;
      // Without searches left the table gives the price.
      if (!(error instanceof EnoughSearches)) problem = this.problem(error);
    }
    this.tellMissed(found.flatMap(o => o?.mod ?? []), mods, threes, short || problem !== '', divine);
    // Every option benefits from all recent searches, including those for other Hearts.
    const pages = [...this.answers.values()].filter(a => this.now() - a.at < ANSWER_MS).map(a => a.found.rivals);
    const comparisons = found.map(o => {
      const heart = o && [...own, o];
      return heart && !unread ? fourOffers(heart, pages, heart.map(r => r.filter)) : [];
    });
    const result = values().map((v, i) => {
      const o = found[i];
      if (!o || !comparisons[i]!.length) return v;
      const heart = [...own, o], rolls = heart.map(r => r.value), exact = fourOffers(heart, pages);
      const nearby = comparisons[i]!;
      // Both comparisons start at the same baseline. Never stack two premiums.
      const strict = agreedPrice(v.chaos, exact, true), similar = agreedPrice(v.chaos, nearby, true);
      const chaos = Math.max(strict, similar), rivals = strict >= similar ? exact : nearby;
      if (chaos <= v.chaos) return v;
      const detail = `${rivals.length} sellers · 4 mods`, source = 'all four mods';
      return { ...v, chaos, detail, source, reliable: true, live: { chaos, mods: heart.map(r => r.mod), offers: rivals.length, detail, source, partner: mods[0]!, own: rolls, rivals } };
    });
    if (!unread && found.every(o => o)) {
      const least = result.every(v => this.isMaterial(v.chaos, divine)) ? 0 : RARE_LEAD * Math.max(...result.map(v => v.chaos));
      for (const [i, o] of found.entries()) {
        const heart = [...own, o!], rare = this.rare(heart, divine), [first, second] = comparisons[i]!;
        // Wide spreads are useful evidence against a low listing or a reroll, not a firm price.
        const four = first && second && !this.isMaterial(first.chaos, divine) && second.chaos >= RARE_DIVINES * divine ? agreedPrice(first.chaos, fourOffers(heart, pages), true) : 0;
        // Offers for three of the modifiers can only ask more where their rolls are as good as these: then this Heart is worth that as well.
        if (four && four >= least && four >= (rare?.chaos ?? 0)) result[i] = { ...result[i]!, rare: { chaos: four, detail: '4-mod offers' }, four: range(first!.chaos, second!.chaos, divine) };
        else if (rare && rare.chaos >= least) result[i] = { ...result[i]!, rare };
      }
    }
    const index = this.pick(result, mods, 4, divine)?.index ?? -1, chosen = result[index], waiting = problem !== '' && this.lockedUntil > this.now() && this.resumes < MAX_RESUMES;
    const blind = unknownPairs().length > 0;
    // An option that was not read leaves nothing framed. A modifier taken that was not read may be worth more than all the others.
    const told = unread ? undefined : this.ask(result, mods, divine, { waiting, partly: short || unasked, blind, limited: short }, shown);
    const recommendation = typeof told === 'string' ? undefined : told;
    // One price in the box, the one to list it for.
    if (chosen && recommendation?.from) result[index] = { ...chosen, chaos: recommendation.from.chaos, detail: recommendation.from.detail };
    const best = Math.max(...result.map(v => v.chaos)), framed = result[index]?.chaos ?? best;
    // A reroll would lose it as well (not the modifiers taken), and whatever is behind a missing price there was no search left for.
    const rare = chosen?.rare !== undefined, again = !rare && !unknownPairs().some(([, b]) => !mods.includes(b)) && (!short || result.every(v => v.reliable)) && rerolls(result), hint = !rare && problem !== '' && likely(result);
    // A price to list for that no live search confirmed must not look like one that was (50c instead of 5 divines and more, 27 Dec 2026). Reforge stays as it is.
    const unchecked = short && chosen !== undefined && !chosen.live && !chosen.rare && recommendation !== undefined && !recommendation.reforge;
    const finalPrice = unchecked ? 'search limit reached' : chosen?.four ? `4-mod offers ${chosen.four}` : `final price ${money(framed, divine)}`;
    reveal(problem ? `${hint ? 'Reroll likely' : 'Reveal 4/4'} · ${problem}` : again ? `Final price ${money(best, divine)} · reroll now` : unread || !found.every(o => o) ? 'Reveal 4/4 · not all read' : typeof told === 'string' ? `Reveal 4/4 · ${told}` : `Reveal 4/4 · ${finalPrice}`, result, true, again ? undefined : recommendation, problem !== '', hint ? 'likely' : again && !problem);
  }

  /** Names what the table should know: three modifiers that turned out valuable in a search, and those of the dearest pair when there was no search left for them. */
  private tellMissed(options: PoolMod[], taken: PoolMod[], threes: { mods: PoolMod[]; chaos: number }[], short: boolean, divine: number): void {
    const { missed } = this.market;
    if (!missed) return;
    const sets = threes.filter(t => t.chaos >= MISSED_DIVINES * divine).map(t => t.mods);
    if (short) {
      const [top] = options.flatMap(option => { const pair = bestPartner(this.table, option, taken); return pair && pair.chaos >= MISSED_DIVINES * divine ? [{ option, ...pair }] : []; }).sort((a, b) => b.chaos - a.chaos);
      if (top) sets.push(...this.thirds(top.option, top.partner, taken).map(third => [top.option, top.partner, third]));
    }
    for (const mods of sets) if (this.table.needs(mods, divine)) missed(mods);
  }

  /**
   * What to do with the finished Heart is always a price to ask or "Reforge", never a mere "Keep". Up to the user's limit it is Reforge, unless somebody asks more for something like it:
   * then that is the price to list it for. That no search was left, or that a price comes from the table, is no reason to hold back.
   * waiting: the searches go on by themselves after a pause, so nothing is said yet. partly: some searches were left out. A text: why there is no advice, for the header.
   */
  private ask(values: Value[], taken: PoolMod[], divine: number, { waiting, partly, blind, limited }: { waiting?: boolean; partly?: boolean; blind?: boolean; limited?: boolean }, shown: (m: PoolMod) => Found): Advice | string | undefined {
    const choice = this.pick(values, taken, 4, divine), value = choice && values[choice.index]!;
    if (!value) return undefined;
    const { live, chaos } = value, threshold = this.market.reforgeUpTo?.() ?? 1, limit = reforgeLimit(threshold, divine);
    // Just below the cheapest of them, so that the Heart is seen first.
    const listFrom = (from: number, detail: string): Advice => {
      const listing = listingPrice(from, divine, [], [{ chaos: from * 1.002, rolls: [] }], threshold, false);
      return { note: listing.reforge ? 'Reforge' : `List for ${listing.amount} ${listing.currency}`, from: { chaos: from, detail }, rivals: `from ${money(from, divine)}` };
    };
    if (value.rare !== undefined) return listFrom(value.rare.chaos, value.rare.detail);
    if (!live && waiting) return undefined;
    const own = live?.own ?? [], offers = live?.rivals ?? [];
    const listing = listingPrice(chaos, divine, own, offers, threshold, false);
    if (listing.reforge) {
      const mods = [...taken, value.mod!], heart = mods.map(shown);
      // The price behind a missing one may be any. An option that was left out and lacks prices may be the dearest one.
      // "prices missing" read as if nobody sold such Hearts, although only no search was left (27 Dec 2026).
      if (!value.reliable || blind || (partly && values.some(v => !v.reliable))) return waiting ? undefined : limited ? 'search limit reached' : 'prices missing';
      if (heart.some(({ mod, value }) => value == null || (mod.range && (Math.abs(value) < mod.range[0] || Math.abs(value) > mod.range[1])))) return 'not all read';
      // The market quote can include slightly worse rolls. Two independent comparable
      // asks above the limit count even if too far apart to set a price.
      const matches = asGoodAs(own, offers).filter(o => o.seller);
      if (matches[0] && matches[0].chaos > limit && matches.some(o => o.seller !== matches[0]!.seller)) return listFrom(matches[0].chaos, 'equal rolls');
      // The price in front hides what the other searches showed: two sellers of rolls as good above the limit count wherever they were found.
      const dearer = this.dearerLive(heart, limit);
      if (dearer !== undefined) return listFrom(dearer, 'equal rolls');
      const upside = this.upside(mods, limit, shown);
      if (upside) return listFrom(upside.chaos, upside.detail);
      return waiting ? undefined : { note: 'Reforge', reforge: true };
    }
    const result = advice(listing, divine, !!live && offers.length > 0 && offers.every(o => o.rolls.every(r => r !== null)));
    const quick = listingPrice(chaos, divine, own, offers, threshold);
    if (!quick.reforge && quick.amount * (quick.currency === 'div' ? divine : 1) < listing.amount * (listing.currency === 'div' ? divine : 1)) {
      result.note += ' · quick ' + quick.amount + ' ' + quick.currency;
    }
    return result;
  }

  /** Cheap enough that no search is needed: far below the limit by the table, every pair that matters has a recent price, no modifier is expensive, at most two rolls are high and nothing hints at more. */
  private clearlyCheap(mods: PoolMod[], chaos: number, limit: number, divine: number, shown: (m: PoolMod) => Found): boolean {
    const floor = limit * CLEARLY_CHEAP, recent = (a: PoolMod, b: PoolMod) => this.now() - (this.table.get(a, b)?.at ?? 0) < CHEAP_AGE_MS;
    const strong = mods.filter(m => strongRoll(shown(m)));
    return chaos < floor && !(strong.length >= 3 && strong.some(m => m.tier >= 2)) && mods.every((a, i) => this.table.reach(a) < EXPENSIVE_DIVINES * divine && mods.slice(i + 1).every(b => !this.table.isWanted(a, b) || recent(a, b)))
      && !setsOf(mods).some(set => this.table.hasUpside(set, floor)) && !this.upside(mods, floor, shown);
  }
  /** The cheapest offer with rolls at least as good for two or three of these modifiers in the live searches of the last minutes, if two sellers are known and even that one asks more than the limit. Also of searches with too few offers for a price. */
  private dearerLive(heart: Found[], limit: number): number | undefined {
    const pairs = heart.flatMap((a, i) => heart.slice(i + 1).map(b => [a, b])), threes = heart.map((_, i) => heart.filter((_, j) => j !== i));
    const found = [...pairs, ...threes].flatMap(set => {
      const matches = asGoodAs(set.map(o => o.value), this.known(this.filters(set))?.rivals ?? []).filter(o => o.seller), first = matches[0];
      return first && first.chaos > limit && matches.some(o => o.seller !== first.seller) ? [first.chaos] : [];
    });
    return found.length ? Math.min(...found) : undefined;
  }
  /** What to ask by the few sellers of three of these modifiers, from the searches of the last minutes with the rolls of this Heart. Undefined: nobody, too few, or too little. */
  private rare(heart: Found[], divine: number): Rare | undefined {
    const found = heart.flatMap((_, i) => {
      const three = heart.filter((_, j) => j !== i), answer = three.length === 3 && this.known(this.filters(three));
      if (!answer || answer.offers >= MIN_OFFERS) return [];
      const least = this.dear(answer.rivals, divine);
      if (least === undefined) return [];
      const chaos = priceForRolls(least, three.map(o => o.value), answer.rivals, highRoll(three));
      return [{ chaos, detail: chaos > least ? 'equal rolls' : 'few alike' }];
    });
    return found.sort((a, b) => b.chaos - a.chaos)[0];
  }
  /** The cheapest of a few offers, if there are enough sellers and all of them ask for more than reforging material. */
  private dear(offers: Rival[], divine: number): number | undefined {
    const sellers = new Map<string, number>();
    for (const { seller, chaos } of offers) if (seller) sellers.set(seller, Math.min(sellers.get(seller) ?? Infinity, chaos));
    const [first, second] = [...sellers.values()].sort((a, b) => a - b);
    return sellers.size >= RARE_SELLERS && first! > this.reforge(divine) && second! >= RARE_DIVINES * divine ? first : undefined;
  }
  /** Spend a search only when each mod has demand, a high roll on a wanted stat or a fit. A wanted stat with one possible roll has no low one:
   * +1% Max Fire Res kept a Heart at 2 divines whose equals asked 5 to 10 (27 Dec 2026).
   * A broader search with fewer than two results already rules out two sellers. */
  private worthFourSearch(heart: Found[], divine: number): boolean {
    if (!validHeart(heart)) return false;
    return heart.every((o, i) => {
      const others = heart.filter((_, j) => i !== j);
      if ((this.known(this.filters(others))?.offers ?? Infinity) < 2) return false;
      return o.mod.tier === 3 || (o.mod.tier >= 2 && (oneRoll(o.mod) || (quality(o) ?? 0) >= 0.75)) || this.table.reach(o.mod) >= EXPENSIVE_DIVINES * divine
        || !!fit(o.mod, others.map(r => r.mod)).good;
    });
  }
  /**
   * Whether the price of an expensive Heart, or of any with 2 of 1 to 2 beside offers with 1, comes from lower rolls, while offers with rolls as good may be among those not loaded. The search accepts rolls a tenth lower and loads twenty offers at most:
   * Lightning 14, Cold 12, Movement Speed 2 was listed for 12 divines, those with such rolls started at 19 (30 Dec 2026).
   */
  private hidesEquals({ chaos, mods, offers, own, rivals }: Live, divine: number): boolean {
    const worth = chaos >= EXPENSIVE_DIVINES * divine || (chaos > this.reforge(divine) && mods.some((mod, i) => doubled({ mod, value: own[i]! }) && rivals.some(o => Math.abs(o.rolls[i] ?? 2) < 2)));
    return worth && offers > rivals.length && own.every(roll => roll !== null) && rivals.some(o => o.rolls.every(roll => roll !== null))
      && mods.some(({ range }, i) => range && Math.abs(own[i]!) > range[0]) && !asGoodAs(own, rivals).some(o => o.chaos <= chaos * 1.001);
  }
  /** Three modifiers that somebody looks for: with any other one a few high prices are only wishes. */
  private allWanted(stats: StatFilter[], divine: number): boolean {
    return stats.length === 3 && stats.every(s => this.table.pool.some(m => m.statId === s.id && (m.tier >= 2 || this.table.reach(m) >= EXPENSIVE_DIVINES * divine)));
  }
  /** What somebody asks above the limit for something like this Heart, by the samples of the table and the pages loaded. */
  private upside(mods: PoolMod[], limit: number, shown: (m: PoolMod) => Found): { chaos: number; detail: string } | undefined {
    const heart = mods.map(mod => ({ mod, value: shown(mod).value }));
    const sampled = sampleUpside(heart, this.table, this.now(), limit);
    if (sampled !== undefined) return { chaos: sampled, detail: '4-mod offers' };
    const pages = [...this.answers.values()].filter(a => this.now() - a.at < ANSWER_MS).map(a => a.found.rivals);
    const four = fourOffers(heart, pages).find(r => r.chaos > limit);
    if (four) return { chaos: four.chaos, detail: '4-mod offer' };
    let equal = Infinity, thin = Infinity;
    for (const set of setsOf(mods)) {
      const entry = this.table.getTriple(set);
      if (!entry?.sample || this.now() - entry.at > FRESH_MS) continue;
      const own = [...set].sort((a, b) => a.key < b.key ? -1 : 1).map(m => shown(m).value);
      const comparable = asGoodAs(own, entry.sample);
      if (comparable.length >= 2 && comparable[0]!.chaos > limit) equal = Math.min(equal, comparable[0]!.chaos);
      // Hardly anybody sells these, and nobody within the limit. A live search of this reveal knows better.
      const asks = entry.sample.map(o => o.chaos), least = Math.min(...asks);
      if (entry.chaos === null && asks.length >= 2 && least > limit && !this.known(this.filters(set.map(shown)))) thin = Math.min(thin, least);
    }
    if (equal < Infinity) return { chaos: equal, detail: 'equal rolls' };
    if (thin < Infinity) return { chaos: thin, detail: 'few alike' };
  }
  /** Taken modifiers to search together with an option and its partner, the most promising first. */
  private thirds(option: PoolMod, partner: PoolMod, taken: PoolMod[]): PoolMod[] {
    return taken.filter(m => m.statId !== option.statId && m !== partner)
      .sort((a, b) => (this.table.get(option, b)?.chaos ?? 0) - (this.table.get(option, a)?.chaos ?? 0) || b.tier - a.tier);
  }
  /** The user's limit in chaos. Without an exchange rate nobody knows it, and every price counts. */
  private reforge(divine: number): number { return divine === Infinity ? 0 : reforgeLimit(this.market.reforgeUpTo?.() ?? 1, divine); }
  /** Too little to be worth listing, by the user's own limit. */
  private isMaterial(chaos: number, divine: number): boolean { return listingPrice(chaos, divine, [], [], this.market.reforgeUpTo?.()).reforge; }
  /** The most valuable combination among the modifiers taken: live from reveal 3, otherwise all three or the best pair by the table. */
  private base(taken: { text: string }[], mods: PoolMod[]): Base | null {
    const triple = this.triples.get(textKey(taken));
    if (triple) return { mods: triple.mods, chaos: triple.live.chaos, detail: offersText(triple.offers), live: triple.live };
    const pair = this.bestPair(mods), three = mods.length === 3 ? this.table.getTriple(mods) : undefined;
    return three?.chaos && three.chaos >= (pair?.chaos ?? 0) ? { mods, chaos: three.chaos, detail: this.priceAge(three.at) } : pair;
  }
  private priceAge(at: number): string { return `price ${age(this.now() - at)}`; }
  private bestPair(mods: PoolMod[]): Base | null {
    let best: Base | null = null;
    for (const [i, mod] of mods.entries()) {
      const pair = bestPartner(this.table, mod, mods.slice(i + 1));
      if (pair && pair.chaos > (best?.chaos ?? 0)) best = { mods: [mod, pair.partner], chaos: pair.chaos, detail: this.priceAge(pair.at) };
    }
    return best;
  }
  /** With which two of the taken modifiers a new one is searched: the best pair, unless the table knows a higher price for it with two others. */
  private likeliest(option: PoolMod, taken: PoolMod[], pair: PoolMod[]): PoolMod[] {
    const price = ([a, b]: PoolMod[]) => Math.max(...[[option, a!, b!], [option, a!], [option, b!], [a!, b!]].map(set => this.table.getTriple(set)?.chaos ?? 0));
    const sets = taken.flatMap((a, i) => taken.slice(i + 1).map(b => [a, b])).filter(set => set.every(m => m.statId !== option.statId));
    return sets.reduce((best, set) => price(set) > price(best) ? set : best, pair);
  }
  private problem(error: unknown): string {
    if (!(error instanceof TradeError)) console.error(error);
    if (!(error instanceof TradeError) || !error.retryAfterSeconds) return 'live search failed';
    if (error.code !== 'RATE_LIMIT_WAIT') this.resting = false;
    this.lock(error.retryAfterSeconds, 0);
    return 'search paused';
  }
  /**
   * What to ask for modifiers of this Heart. A tenth lower than 2 of 1 to 2 would be 1, half the roll: Extra Fire 15, Max Fire Res, Mana on Kill 2 was 3 divines that way, those with 2 started at 10 (30 Dec 2026).
   * Such a roll is asked for as it is where the table knows so many offers that enough of them should have it.
   */
  private filters(set: Found[]): StatFilter[] {
    const twice = set.filter(doubled), offers = twice.length ? this.table.getTriple(set.map(o => o.mod))?.offers ?? 0 : 0;
    return offers >= MIN_OFFERS * SHARE_DOUBLED ** twice.length ? set.map(o => doubled(o) ? exactly(o) : o.filter) : set.map(o => o.filter);
  }
  /** One live search for modifiers of this Heart with their real rolls. The first one is named only by the others. */
  private async together(searched: Found[], rates: Rates): Promise<Omit<Live, 'chaos'> & { chaos: number | null | undefined }> {
    const { offers, chaos, rivals } = await this.lookUp(this.filters(searched), rates, searched.map(s => s.value)), partners = searched.slice(1).map(s => s.mod), own = searched.map(s => s.value);
    return { chaos: chaos == null ? chaos : priceForRolls(chaos, own, rivals, highRoll(searched)), offers, rivals, mods: searched.map(s => s.mod), partner: partners[0]!, own, detail: offersText(offers), source: `with ${partners.map(plainName).join(' + ')}` };
  }
  private pick(values: Value[], taken: PoolMod[], slot: number, divine: number): Choice | null {
    // Set only where it is far above what every option is worth by its price.
    const rare = Math.max(0, ...values.map(v => v.rare?.chaos ?? 0));
    if (rare) return { index: values.findIndex(v => v.rare?.chaos === rare), reason: '' };
    const goal = sharedGoal(values, divine);
    const options = values.flatMap(({ mod, chaos, average }) => mod ? { mod, chaos, shown: money(chaos, divine), ...(average ? { chance: wholePercent(average.chance(goal)), asPriced: average.asPriced } : {}) } : []);
    return options.length === values.length ? choose(this.table, options, taken, slot, this.market.meta ?? null) : null;
  }
  /** One pair to look up for each option that lacks prices and could still be the best one. */
  private gaps(values: Value[], taken: PoolMod[]): [PoolMod, PoolMod][] {
    const top = Math.max(...values.map(v => v.chaos));
    return values.flatMap(({ mod, reliable, chaos }): [PoolMod, PoolMod][] => {
      const partner = mod && !reliable && chaos >= top * GAP_SHARE ? this.table.missingPartner(mod, taken) : null;
      return mod && partner ? [[mod, partner]] : [];
    });
  }
  private outlook(option: Found, own: Found[], slot: number, divine: number, worth = 0, lastCost: number | null = null): Value {
    const mod = option.mod, taken = own.map(o => o.mod), table = forecast(this.table, [...own, option], divine, this.now());
    const known = [...taken, mod], triples = table.triples(), price = worth || worthNow(table, known), now = Math.max(MATERIAL_CHAOS, price ?? 0);
    const open = known.some((a, i) => known.slice(i + 1).some(b => this.table.isWanted(a, b) && !this.table.get(a, b)));
    const goals = goalsOf(divine, this.market.reforgeUpTo?.()), reforge = this.reforge(divine);
    // What would read the same as now is no step, unless it is above the limit for reforging and now is not. A price on the limit itself counts, as it does in the bar.
    const least = now < readsAs(1) * divine ? now : Math.min(readsAbove(now, divine), now < goals[0]! ? goals[0]! : Infinity) * (1 - 1e-9);
    // By the same prices as the bar: with an omen possible that is every known price of three.
    const priced = lastCost === null ? triples : table.allTriples(divine).flatMap(mods => { const chaos = table.getTriple(mods)?.chaos; return chaos ? [{ mods, chaos }] : []; });
    const next = (limits: Limits) => steps(table, known, slot + 1, priced, least, [0, ...limits]);
    const base = { mod, reliable: this.table.coverage(mod) >= ENOUGH_COVERAGE, detail: '' };
    const average = { goals, now: { chaos: now, open: !worth && open }, steps: next };
    // Compare the actual suffixes on the same basis as a fresh draw, including live prices and rolls.
    if (lastCost !== null) {
      const last = lastReveal(table, known, divine, lastCost, worth, reforge);
      return { ...base, chaos: last.net, average: { ...average, chance: last.chance, lastOmen: last.use, asPriced: () => lastReveal(table, known, divine, lastCost, worth).net } };
    }
    const { chaos, chances } = prospects(table, known, slot + 1, triples, worth, goals, reforge);
    const asked = new Map(goals.map((goal, i) => [goal, chances[i]!]));
    // Other limits depend on all three options, so they are worked out when they are asked for.
    const chance = (limit: number) => {
      if (!asked.has(limit)) asked.set(limit, prospects(table, known, slot + 1, triples, worth, [limit], reforge).chances[0]!);
      return asked.get(limit)!;
    };
    return { ...base, chaos, average: { ...average, chance, asPriced: () => prospects(table, known, slot + 1, triples, worth).chaos } };
  }
  /** "297 offers" beside all three options looked as if each of them had been searched, but it was the same pair of modifiers taken (27 Dec 2026). */
  private finished(mod: PoolMod, taken: PoolMod[], live: Live | undefined, checked: boolean, base: Base | null, priced: PoolMod[][] = [], settled: (a: PoolMod, b: PoolMod) => boolean = () => false): Value {
    const value = this.withPartner(mod, taken, live, checked, priced, settled);
    return base && base.chaos > value.chaos ? { mod, chaos: base.chaos, detail: `${base.detail}${base.live ? '' : ','} ${LEFT_OUT}`, source: WITHOUT, reliable: true, ...(base.live ? { live: base.live } : { priced: base.mods }) } : value;
  }
  /** The dearest table price of a modifier with one or two of the taken ones. A live price replaces the table for the modifiers it was asked with and for each of them alone, not for others. asked: sets to leave out, whatever the answer was. */
  private tableBest(mod: PoolMod, taken: PoolMod[], priced: PoolMod[][] = [], asked: PoolMod[][] = []): { set: PoolMod[]; chaos: number; at: number } | null {
    const sets = [...taken.map(t => [t]), ...taken.flatMap((a, i) => taken.slice(i + 1).map(b => [a, b]))].filter(set => !priced.some(p => set.every(t => p.includes(t))) && !asked.some(a => a.length === set.length && set.every(t => a.includes(t))));
    return sets.flatMap(set => { const entry = this.table.getTriple([mod, ...set]); return entry?.chaos ? [{ set, chaos: entry.chaos, at: entry.at }] : []; })
      .reduce<{ set: PoolMod[]; chaos: number; at: number } | null>((top, one) => one.chaos > (top?.chaos ?? 0) ? one : top, null);
  }
  private withPartner(mod: PoolMod, taken: PoolMod[], live: Live | undefined, checked: boolean, priced: PoolMod[][], settled: (a: PoolMod, b: PoolMod) => boolean): Value {
    const best = this.tableBest(mod, taken, priced);
    if (live && live.chaos >= (best?.chaos ?? 0)) return { mod, chaos: Math.max(MATERIAL_CHAOS, live.chaos), detail: live.detail, source: live.source, reliable: true, live };
    const complete = taken.every(t => !this.table.isWanted(mod, t) || this.table.get(mod, t) || settled(mod, t));
    // The table counts any roll: its price stays the least one, even when too few Hearts with rolls like these are for sale.
    if (checked && !best) return { mod, chaos: MATERIAL_CHAOS, detail: 'no live market price', reliable: true };
    return { mod, chaos: Math.max(MATERIAL_CHAOS, best?.chaos ?? 0), reliable: complete,
      ...(best ? { detail: this.priceAge(best.at), source: `with ${best.set.map(plainName).join(' + ')}`, priced: [mod, ...best.set] } : { detail: complete ? 'nothing valuable' : 'not checked yet' }) };
  }

  private known(stats: StatFilter[]) {
    const mapped = (rows: SeenOffer[]) => rows.map(({ chaos, rolls, seller }) => ({ chaos, rolls: stats.map(s => rolls.get(s.id) ?? null), seller }));
    const answer = this.answers.get(answerKey(stats));
    if (answer && this.now() - answer.at < ANSWER_MS) return { ...answer.found, rivals: mapped(answer.found.rivals) };
    for (const old of [...this.answers.values()].reverse()) {
      if (this.now() - old.at >= ANSWER_MS) continue;
      const rows = narrow(old.stats, stats, old.found.offers, old.found.rivals);
      if (!rows) continue;
      const listings = rows.map(o => ({ price: { amount: o.chaos, currency: 'chaos' }, seller: o.seller ?? null, item: {} }));
      return { offers: rows.length, chaos: marketPrice({ totalMatches: rows.length, listings }, {}), rivals: mapped(rows) };
    }
    return null;
  }
  /** least: so many offers are worth loading. */
  private async lookUp(stats: StatFilter[], rates: Rates, own?: (number | null)[], least = stats.length === 4 ? 2 : own && this.allWanted(stats, rates.chaosPerDivine) ? RARE_SELLERS : MIN_OFFERS): Promise<{ offers: number; chaos: number | null | undefined; rivals: Rival[] }> {
    const known = this.known(stats);
    if (known) return known;
    const entries = this.entries.filter(e => this.table.pool.some(m => m.statId === e.id));
    const parse = (result: SearchResult) => result.listings.flatMap(({ price: asked, item, seller }) => {
      const chaos = toChaos(asked, rates.chaosPer), rolls = decodeRolls(item?.explicitMods ?? [], entries);
      return chaos === null ? [] : { chaos, rolls, seller: seller || undefined };
    });
    // Spend at most one optional fetch per Heart. Reserve one fetch for each remaining
    // search and never page when the two requests share a policy.
    const extra = async () => {
      if (!own || this.extended) return false;
      const { requestsLeft, groups } = await this.service.status();
      return requestsLeft.fetch > Math.max(8, requestsLeft.search + 1) && (!groups?.search || groups.search !== groups.fetch);
    };
    const request = this.request, canPage = await extra();
    if (request !== this.request) throw new EnoughSearches();
    const result = await this.service.search(this.league, stats, undefined, page => {
      if (request !== this.request || !canPage || this.extended || !own) return true;
      if (page.totalMatches < MIN_OFFERS) {
        // The cheapest ten can all have lower rolls: what rolls like these fetch is on the next page then.
        const rivals = parse(page).map(o => ({ ...o, rolls: stats.map(s => o.rolls.get(s.id) ?? null) }));
        if (stats.length !== 3 || this.dear(rivals, rates.chaosPerDivine) === undefined || new Set(asGoodAs(own, rivals).flatMap(o => o.seller ?? [])).size >= 2) return true;
        this.extended = true;
        return false;
      }
      const market = marketPrice(page, rates.chaosPer);
      if (market === null) return true;
      if (market !== undefined) {
        const rivals = parse(page).map(o => ({ ...o, rolls: stats.map(s => o.rolls.get(s.id) ?? null) }));
        const matches = asGoodAs(own, rivals).filter(o => o.seller);
        if (!rivals.some(o => o.rolls.every(r => r != null)) || matches.some(o => o.chaos <= market)
          || new Set(matches.map(o => o.seller)).size >= 2 || market < 0.8 * rates.chaosPerDivine && stats.length < 3) return true;
      }
      this.extended = true;
      return false;
      // Too few for a price are loaded only where they can speak against a reforge or a low price.
    }, least);
    const rivals = parse(result);
    const found = { offers: result.totalMatches, chaos: marketPrice(result, rates.chaosPer), rivals };
    for (const [old, { at }] of this.answers) if (this.now() - at >= ANSWER_MS) this.answers.delete(old);
    this.answers.set(answerKey(stats), { at: this.now(), stats, found });
    return this.known(stats)!;
  }
}

/** Reveal 3 names the same modifiers in another order than reveal 4. */
const answerKey = (stats: StatFilter[]) => JSON.stringify([...stats].sort((a, b) => a.id < b.id ? -1 : 1));
/** The own roll or better, not a tenth lower. A reduction counts as a negative roll. */
const exactly = ({ filter, value }: Found): StatFilter => value === null ? filter : { ...filter, ...(value < 0 ? { max: value } : { min: value }) };
/** The higher one of a range of 1 to 2. */
const doubled = ({ mod, value }: Pick<Found, 'mod' | 'value'>) => value !== null && mod.range?.[0] === 1 && mod.range[1] === 2 && Math.abs(value) === 2;
/** So many offers for each one with such a roll and the other rolls as well, on the safe side: it was one in three, 100 of 319 and 71 of 218 (30 Dec 2026). */
const SHARE_DOUBLED = 8;
/** A wanted modifier near its highest roll: then a price far above the market needs only three sellers who agree. */
const highRoll = (searched: Found[]) => searched.some(o => o.mod.tier >= 2 && (quality(o) ?? 0) >= 0.9);
/** In the top quarter of a range with more than two values. */
const strongRoll = (o: Found) => o.mod.range !== undefined && o.mod.range[1] - o.mod.range[0] > 1 && (quality(o) ?? 0) >= 0.75;
/** Every two and every three of a finished Heart. */
const setsOf = (mods: PoolMod[]) => [...mods.map((_, i) => mods.filter((_, j) => i !== j)), ...mods.flatMap((a, i) => mods.slice(i + 1).map(b => [a, b]))];
const oneRoll = ({ range }: PoolMod) => range !== undefined && range[0] === range[1];
const offersText = (offers: number) => `${offers} ${offers === 1 ? 'offer' : 'offers'}`;
const textKey = (mods: { text: string }[]) => mods.map(m => m.text).join('|');
const unknown: Value = { mod: null, chaos: 0, detail: 'not recognized', reliable: false };
export function money(chaos: number, divine: number): string {
  if (chaos < divine * 0.95) return `${Math.round(chaos)}c`;
  const amount = chaos / divine;
  return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1).replace(/\.0$/, '')} div`;
}
/** As the player reads it; below one percent there is nothing to compare. */
const wholePercent = (share: number) => share < 0.01 ? 0 : share < 1 ? Math.min(99, Math.round(share * 100)) : 100;
const age = (ms: number) => ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))} min old` : `${Math.round(ms / 3600000)} h old`;

type Advice = { note: string; rivals?: string; reforge?: boolean; best?: boolean; from?: { chaos: number; detail: string } };
const isReforge = (told: Advice | string | undefined) => typeof told === 'object' && told.reforge === true;
/** searched: with offers to compare the own rolls to, not only by the table. best: none of the offers loaded has rolls as good. */
function advice(listing: Extract<Listing, { reforge: false }>, divine: number, searched: boolean): Advice {
  const rivals = listing.rivals ? { rivals: `${listing.rivals} equal from ${money(listing.from, divine)}` } : {};
  // Better rolls than all cheaper offers: how far up the next equal one is tells the player how much room there is.
  if (searched && listing.next) return { note: `List for ${listing.amount} ${listing.currency}`, rivals: `equal from ${money(listing.next, divine)}` };
  return { note: `List for ${listing.amount} ${listing.currency}`, ...rivals, ...(searched && !listing.rivals ? { best: true } : {}) };
}

/** Why the option won, on its chip. */
const REASONS: Record<Choice['reason'], string> = { '': '', fit: 'best fit', chance: 'best chance', hope: 'best fit', price: 'best price', tier: 'best demand', meta: 'most played', none: 'close call' };
/**
 * What divides the bars of all three options: two neighbours of goalsOf. When one of the options is worth the lower one already, the limit moves just above the dearest of them:
 * everything below it is no gain over that. "1 div, 82% good" hid that half of these Hearts stay at 1 div (26 Dec 2026).
 */
function limitsOf(values: Value[], divine: number): Limits {
  const averages = values.flatMap(v => v.average ?? []), goals = averages[0]?.goals, now = Math.max(0, ...averages.map(a => a.now.chaos));
  if (!goals) return [0, 0];
  let lower = 0;
  // A bar that is all gold would tell nothing.
  while (lower < goals.length - 2 && (Math.max(now, goals[0]!) >= goals[lower + 1]! || averages.every(a => a.chance(goals[lower + 1]!) > 0.97))) lower++;
  const gain = now >= goals[0]! ? readsAbove(now, divine) : 0;
  return [Math.max(goals[0]!, goals[lower]!, gain), Math.max(goals[0]!, goals[lower + 1]!, gain)];
}
/** Which of these limits decides between options with the same average. */
function sharedGoal(values: Value[], divine: number): number {
  const averages = values.flatMap(v => v.average ? [{ ...v.average, chaos: v.chaos }] : []), [lower, upper] = limitsOf(values, divine);
  // Three times 0% would tell nothing, and neither does what all of them reach.
  return averages.some(a => a.chance(upper) >= 0.01) && (averages.some(a => a.chaos >= GOOD_DIVINES * divine) || averages.every(a => a.chance(lower) > 0.97)) ? upper : lower;
}
/**
 * The numbers add up to 100, "<1%" counting as nothing: 93 + 5 + 3 looked like a mistake (27 Dec 2026). What the player compares, the chances above either limit, is rounded as
 * everywhere else, so the part between them takes the difference. Where that one is below one percent, the part takes it that is furthest from its own number.
 */
export function shares(above: number, top: number): NonNullable<Tag['bar']> {
  const parts = [1 - above, above - top, top].map((share, zone) => ({ zone: zone as Zone, share })).filter(p => p.share >= SEEN), shown = parts.filter(p => p.share >= 0.01);
  const whole = new Map(shown.map(p => [p.zone, p.zone === 0 ? 100 - wholePercent(above) : wholePercent(p.share)]));
  for (let rest = 100 - [...whole.values()].reduce((a, b) => a + b, 0); rest && shown.length > 1; rest -= Math.sign(rest)) {
    const step = Math.sign(rest), off = (p: { zone: Zone; share: number }) => (p.share * 100 - whole.get(p.zone)!) * step, free = shown.filter(p => whole.get(p.zone)! + step > 0);
    const taker = free.find(p => p.zone === 1) ?? free.reduce((a, b) => off(b) > off(a) ? b : a);
    whole.set(taker.zone, whole.get(taker.zone)! + step);
  }
  // One part alone: all of it, or nearly all beside what is below one percent.
  return parts.map(p => ({ ...p, text: p.share < 0.01 ? '<1%' : shown.length > 1 ? `${whole.get(p.zone)}%` : parts.length > 1 ? '99%' : '100%' }));
}
/** Rarer than that is not worth a place in the bar. */
const SEEN = 0.0005;
/** What another try with the omen brings, beside an option. */
const improves = (chance: number) => chance === 0 ? 'nothing better' : `${chance < 0.01 ? '<1' : wholePercent(chance)}% chance to improve`;
/** One option always gets the frame, unless one of them could not be read. chances: see improves. "likely best" while prices are missing and nothing else explains it. */
export function toTags(values: Value[], divine: number, choice: Choice | null, taken: PoolMod[], advice?: Advice, chances?: (number | undefined)[]): Tag[] {
  const comparable = values.every(v => v.reliable), limits = limitsOf(values, divine);
  // "2.3+ div": prices are missing, so it can be more.
  const amount = (chaos: number, sure: boolean) => sure ? money(chaos, divine) : money(chaos, divine).replace(/(?= div$)|(?<=c)$/, '+');
  return values.map((v, i) => {
    const { bad } = v.mod ? fit(v.mod, taken) : {}, best = i === choice?.index, source = v.source ? { source: v.source } : {};
    // The option to take never carries the warning: it won in spite of the clash, and both at once only made players doubt the frame (26 Dec 2026).
    // It is not praised as a "best fit" either.
    const warn = !!bad && !best, reason = best && !(bad && (choice.reason === 'fit' || choice.reason === 'hope')) ? REASONS[choice.reason] : '';
    const why = warn ? 'bad fit' : best ? reason || (comparable || advice ? '' : 'likely best') : '';
    if (!v.average) {
      const told = best && advice ? advice : undefined;
      // Both do not fit in one line beside the offers with equal rolls. The other two boxes still show how many there are.
      const chance = chances?.[i], chip = [...(chance === undefined ? [] : [improves(chance)]), ...(why ? [why] : [])].join(' · ');
      const detail = told?.rivals && v.detail.endsWith(LEFT_OUT) ? LEFT_OUT : v.detail;
      return { title: !v.mod ? '?' : amount(v.chaos, v.reliable), detail: `${detail}${told?.best ? ' · best rolls' : ''}`, best, warn, ...source, ...(chip ? { chip } : {}),
        ...(told ? { note: told.note, ...(told.rivals ? { rivals: told.rivals } : {}), ...(told.reforge ? { reforge: true } : {}) } : {}) };
    }
    const { chance, now } = v.average, bar = shares(chance(limits[0]), chance(limits[1])), all = v.average.steps(limits);
    // The little that is possible below the first amount counts only where nothing else is.
    const next = all.slice(1).some(s => s) ? [null, ...all.slice(1)] : all;
    const needs = next.flatMap((step, n) => step ? [{ zone: n as Zone, amount: range(step.from, step.to, divine), mods: step.sets.length > 1 ? [...new Set(step.sets.map(s => plainName(s[0]!)))] : step.sets[0]!.map(plainName),
      ...(step.sets[0]!.length > 1 ? { all: true } : {}), ...(step.more ? { more: true } : {}) }] : []);
    const top = needs.at(-1), most = top ? { most: { text: money(next[top.zone]!.to, divine), zone: top.zone } } : {};
    return { title: amount(now.chaos, !now.open), detail: needs.length ? '' : v.detail || (v.reliable ? NOTHING_BETTER : 'no prices yet'), best, warn, ...source,
      chip: `Ø ${amount(v.chaos, v.reliable)}${v.average.lastOmen ? ' · net with omen' : ''}${why && ` · ${why}`}`, ...most, bar, needs };
  });
}
/** "6–25 div" */
function range(from: number, to: number, divine: number): string {
  const [low, high] = [money(from, divine), money(to, divine)];
  return low === high ? high : `${low.replace(/ div$/, '')}–${high}`;
}
