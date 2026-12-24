/** Prices for the Heart overlay: answers reveals, and fills the pair table while no Heart is being revealed. */
import { z } from 'zod';
import { TradeError } from './errors.js';
import type { TradeService } from './trade.js';
import { bestCase, bestPartner, expectedValue, listingPrice, livePairs, MATERIAL_CHAOS, omenValue, type Listing, type Rival } from './heart-advice.js';
import { choose, fit, type Choice, type Meta } from './heart-fit.js';
import { marketPrice, toChaos } from './heart.js';
import { excluded, modKey, sideOf, type PoolMod, type StatFilter } from './heart-pool.js';
import { STRONG_DIVINES, VALUABLE_DIVINES, type PairTable } from './heart-table.js';
import { cleanMarkup, resolveMod, type StatEntry } from './mods.js';
import type { Rates, RateSource } from './rates.js';

export const requestSchema = z.discriminatedUnion('type', [
  /** The user clicked Reveal: stop background searches. */
  z.object({ type: z.literal('busy') }),
  z.object({ type: z.literal('options'), id: z.number().int(), slot: z.number().int().min(1).max(4), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).max(3), options: z.array(z.string()).length(3) }),
  /** Confirm was clicked with a choice: everything taken so far, this one last. */
  z.object({ type: z.literal('taken'), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).min(1).max(4) }),
  /** The Heart is finished or was reset. */
  z.object({ type: z.literal('done') }),
  /** Three modifiers are taken: is the omen worth it for reveal 4? */
  z.object({ type: z.literal('omen'), id: z.number().int(), taken: z.array(z.object({ slot: z.number().int().min(1).max(4), text: z.string() })).max(3) }),
]);
export type OverlayRequest = z.infer<typeof requestSchema>;
/** note: how the option fits the modifiers taken, or why it won. warn: it works against one of them. */
export type Tag = { title: string; detail: string; best: boolean; note?: string; warn?: boolean; side?: string };
export type OverlayMessage = { type: 'prices'; id: number; header: string; tags: Tag[]; final: boolean; omen?: boolean;
  /** The omen's button is the best choice, not one of the options. */
  reroll?: boolean;
  /** Until when GGG refuses searches, and whether this reveal is priced again by itself afterwards. */
  lockedUntil?: number; rest?: boolean; resumes?: boolean } | { type: 'status'; text: string }
  /** Shown at the Well before a reveal while live searches are missing; without both fields it goes away. */
  | { type: 'notice'; lockedUntil?: number; rest?: boolean; text?: string };

const OMEN = 'Omen of Abyssal Echoes';
const MAX_LIVE_PAIRS = 3;
/** Left for reveal 4 when reveal 3 searches live. */
const KEEP_FOR_LAST = 4;
/** Searches a whole Heart may need: one per option at reveal 3, then reveal 4. */
const HEART_SEARCHES = 3 + KEEP_FOR_LAST;
/** An option without prices is looked up unless another one is worth more than twice as much. */
const GAP_SHARE = 0.5;
/** A shorter wait only spaces the searches. */
const LOCK_MS = 30000;
/** How often a reveal is priced again after a pause. */
const MAX_RESUMES = 3;
const ANSWER_MS = 10 * 60000;
/** A Heart left lying mid-way must not stop the table forever. */
const BUSY_MS = 3 * 60000;
/** A lock doubles the pause between two table searches, up to this. */
const MAX_PACE_MS = 5 * 60000;
/** After a server or network error. */
const OUTAGE_MS = 5 * 60000;
/** Of all searches in the long quota window. Its count is only known from the last answer, so one search now and then finds out when there is room again. */
const LONG_WINDOW_SHARE = 0.85, LONG_WINDOW_MS = 3600000;
const PROBE_MS = 20 * 60000;
/** Below this share of known pairs an option's value says more about the table than about the option. */
const ENOUGH_COVERAGE = 0.5;

/** Facts from poe.ninja, both optional: the price of an Omen of Abyssal Echoes in chaos and what is played. */
export type Market = { omen?: () => Promise<number | null>; meta?: Meta | null };
/** Three modifiers looked up before the advice on the omen: a missing one hides what the best fourth modifier brings. */
const MAX_OMEN_SEARCHES = 3;
/** Above this share of missing prices the advice on the omen says so, unless the result is clear. Above the second one no result is. */
const OMEN_GAPS = 0.3, OMEN_MANY_GAPS = 0.5;
/** Clear: the gain is this many times the cost, or the cost this many times the gain. */
const OMEN_CLEAR = 2;
/** The gain comes from asking prices and rare hits, the cost is certain: a yes needs this much more, and the same below counts as close. */
const OMEN_MARGIN = 0.2;

/** live: what the search behind the price showed, for the price to ask. */
type Live = { chaos: number; detail: string; partner: PoolMod; own: (number | null)[]; rivals: Rival[] };
/** What the modifiers already taken are worth without the fourth one. */
type Base = { mods: PoolMod[]; chaos: number; detail: string; live?: Live };
type Found = { mod: PoolMod; filter: StatFilter; value: number | null };
/** average: chaos is no price but the mean over what the next reveals can bring. now: what the Heart fetches as it is, at least that if open. */
type Value = { mod: PoolMod | null; chaos: number; detail: string; reliable: boolean; live?: Live; average?: boolean; now?: { chaos: number; open: boolean } };

export class OverlayService {
  private busyUntil = 0;
  private request = 0;
  private background = new AbortController();
  private lastSearch = 0;
  private pace: number;
  private lockedUntil = 0;
  /** The reveal on the screen whose live search was refused. */
  private pending: { message: Extract<OverlayRequest, { type: 'options' | 'omen' }>; request: number } | null = null;
  /** Live answers of the last minutes: searching again after a pause starts where it stopped. */
  private readonly answers = new Map<string, { at: number; found: { offers: number; chaos: number | null; rivals: Rival[] } }>();
  private resumes = 0;
  private noticed = '';
  /** The pause is our own short break, not a refusal. */
  private resting = false;
  /** Last known rate, for the progress shown in the tray. */
  private divine = 0;
  /** Set while an omen was advised for the Heart in progress: average value of reveal 4 and the first options seen there. */
  private omen: { average: number; first?: string } | null = null;
  /** Live prices of three modifiers from reveal 3, by their texts. */
  private readonly triples = new Map<string, { mods: PoolMod[]; offers: number; live: Live }>();
  constructor(private readonly service: TradeService, private readonly rates: RateSource, private readonly table: PairTable, private readonly league: string,
    private readonly entries: StatEntry[], private readonly send: (message: OverlayMessage) => void, private readonly now = Date.now,
    private readonly market: Market = {}, /** Only on the server (table-server.ts): fills the table at this pace, start to start, and is never done. The overlay itself never does. */
    private readonly tablePace?: number) { this.pace = tablePace ?? 0; }

  /** Searches again for the reveal still on the screen once the pause is over. Reads nothing from the screen. */
  async resume(): Promise<void> {
    const { pending } = this;
    if (!pending || this.now() < this.lockedUntil) return;
    this.pending = null;
    if (pending.request !== this.request) return;
    this.resumes++;
    this.busyUntil = this.now() + BUSY_MS;
    this.background.abort();
    if (pending.message.type === 'omen') await this.adviseOmen(pending.message); else await this.advise(pending.message);
  }
  /** Warns before the first reveal, called every few seconds. Knows the area from the game's log, not from the screen. */
  async notice(atWell: boolean): Promise<void> {
    let lockedUntil: number | undefined, text: string | undefined, rest = false;
    if (atWell) {
      const { retryAfterSecondsByEndpoint: wait, requestsLeft, blockedUntil } = await this.service.status(), seconds = Math.max(wait?.search ?? 0, wait?.fetch ?? 0);
      if (seconds * 1000 >= LOCK_MS || (seconds > 0 && this.noticed.startsWith('lock'))) [lockedUntil, rest] = [this.now() + seconds * 1000, !blockedUntil];
      else if (requestsLeft.search < HEART_SEARCHES) text = `Only ${requestsLeft.search} live ${requestsLeft.search === 1 ? 'search' : 'searches'} left`;
    }
    // The end is rounded to seconds and wobbles: only a real change is a new message.
    const key = lockedUntil ? `lock ${rest} ${Math.round(lockedUntil / 5000)}` : text ?? '';
    if (key === this.noticed) return;
    this.noticed = key;
    this.send({ type: 'notice', ...(lockedUntil ? { lockedUntil } : {}), ...(rest ? { rest } : {}), ...(text ? { text } : {}) });
  }
  /** Live searches and the user's own price checks in the game can both have caused the pause. */
  private async checkLock(): Promise<void> {
    const { retryAfterSecondsByEndpoint: wait, blockedUntil } = await this.service.status();
    this.resting = !blockedUntil;
    this.lock(Math.max(wait?.search ?? 0, wait?.fetch ?? 0));
  }
  private lock(seconds: number, least = LOCK_MS): void { this.lockedUntil = seconds * 1000 >= least ? this.now() + seconds * 1000 : 0; }
  /** Holds the reveal for after the pause and tells the overlay how long it lasts. */
  private pause(message?: Extract<OverlayRequest, { type: 'options' | 'omen' }>): { lockedUntil?: number; rest?: boolean; resumes?: boolean } {
    if (this.lockedUntil <= this.now()) return {};
    const resumes = message !== undefined && this.resumes < MAX_RESUMES;
    if (resumes) this.pending = { message, request: this.request };
    return { lockedUntil: this.lockedUntil, ...(this.resting ? { rest: true } : {}), resumes };
  }

  async handle(message: OverlayRequest): Promise<void> {
    this.pending = null;
    this.resumes = 0;
    // Whatever is still searched for the last reveal is no longer needed.
    if (message.type === 'busy' || message.type === 'taken') this.request++;
    if (message.type === 'done') { this.request++; this.busyUntil = 0; return; }
    if (message.type === 'taken') return;
    this.busyUntil = this.now() + BUSY_MS;
    this.background.abort();
    if (message.type === 'options') await this.advise(message);
    if (message.type === 'omen') await this.adviseOmen(message);
  }

  private async adviseOmen(message: Extract<OverlayRequest, { type: 'omen' }>): Promise<void> {
    const { id, taken } = message;
    const request = ++this.request;
    this.omen = null;
    const [rates, cost] = await Promise.all([this.rates(), this.market.omen?.() ?? null, this.checkLock()]);
    if (request !== this.request) return;
    const mods = taken.flatMap(t => this.find(t.text, t.slot)?.mod ?? []), worth = this.triples.get(textKey(taken))?.live.chaos ?? 0;
    let problem = '';
    if (rates) {
      const { search: left } = (await this.service.status()).requestsLeft;
      const open = this.missingTriples(mods, rates.chaosPerDivine).slice(0, Math.max(0, Math.min(MAX_OMEN_SEARCHES, left - HEART_SEARCHES)));
      try {
        for (const [n, triple] of open.entries()) {
          if (request !== this.request) return;
          this.send({ type: 'prices', id, final: false, omen: true, header: `${OMEN} · price ${n + 1}/${open.length}`, tags: [] });
          const { offers, chaos } = await this.lookUp(triple.map(m => m.filter), rates);
          await this.table.store(triple, { at: this.now(), offers, chaos });
        }
      } catch (error) { problem = this.problem(error); }
      if (request !== this.request) return;
    }
    const { plain, withOmen, missing, missingTriples } = omenValue(this.table, mods, rates?.chaosPerDivine ?? Infinity, worth);
    const gain = withOmen - plain, show = (chaos: number) => rates ? money(chaos, rates.chaosPerDivine) : `${Math.round(chaos)}c`;
    const yes = cost !== null && gain > cost * (1 + OMEN_MARGIN), close = cost !== null && !yes && gain >= cost * (1 - OMEN_MARGIN);
    const clear = cost !== null && (gain > cost * OMEN_CLEAR || gain * OMEN_CLEAR < cost);
    const gaps = missing > (clear ? OMEN_MANY_GAPS : OMEN_GAPS) || mods.length < taken.length
      // What a fourth modifier adds to an already valuable Heart shows only in prices for three together: a single one can turn a clear result.
      || (rates !== null && plain >= VALUABLE_DIVINES * rates.chaosPerDivine && missingTriples > OMEN_GAPS);
    if (yes) this.omen = { average: plain };
    this.send({ type: 'prices', id, final: true, omen: true, ...this.pause(problem ? message : undefined), header: problem ? `${OMEN} · ${problem}` : OMEN, tags: [{ best: yes, title: cost === null ? 'Worth it?' : yes ? 'Worth it' : 'Not worth it',
      detail: `adds about ${show(gain)}, costs ${cost === null ? '?' : show(cost)}`, note: `${gaps ? 'some prices missing · ' : close ? 'close · ' : ''}Heart average ${show(plain)}` }] });
  }

  /** What a fourth modifier could make of the taken ones, not looked up yet: the most valuable known pair in it first. Other suffixes wait for the table. */
  private missingTriples(taken: PoolMod[], chaosPerDivine: number): PoolMod[][] {
    const best = ([a, b, c]: PoolMod[]) => Math.max(...[[a!, b!], [a!, c!], [b!, c!]].map(([x, y]) => this.table.get(x!, y!)?.chaos ?? 0));
    // When the taken ones are the best pair already: what the fourth is worth with each of them.
    const added = (mods: PoolMod[]) => bestPartner(this.table, mods.find(m => !taken.includes(m))!, taken)?.chaos ?? 0;
    return this.table.carried(chaosPerDivine).filter(mods => {
      const open = mods.filter(m => !taken.includes(m));
      return open.length === 1 && open[0]!.side === 'prefix' && !excluded(open[0]!, taken) && !this.table.getTriple(mods);
    }).sort((a, b) => best(b) - best(a) || added(b) - added(a));
  }

  private find(text: string, slot: number): Found | null {
    try {
      const resolved = resolveMod(text, this.entries), mod = this.table.pool.find(m => m.key === modKey(sideOf(slot), resolved.statId));
      return mod ? { mod, filter: resolved.filter, value: resolved.value } : null;
    } catch { return null; }
  }

  private async advise(message: Extract<OverlayRequest, { type: 'options' }>): Promise<void> {
    const { id, slot, taken, options } = message;
    const request = ++this.request, current = () => request === this.request;
    if (slot < 4) this.omen = null;
    if (slot === 1) this.triples.clear();
    const [rates] = await Promise.all([this.rates(), this.checkLock()]);
    if (!current()) return;
    if (!rates) { this.send({ type: 'prices', id, final: true, header: `Reveal ${slot}/4 · no exchange rate`, tags: options.map(() => ({ title: '–', detail: 'poe.ninja unreachable', best: false })) }); return; }
    const divine = rates.chaosPerDivine;
    const own = taken.flatMap(t => this.find(t.text, t.slot) ?? []), found = options.map(text => this.find(text, slot));
    const mods = own.map(o => o.mod);

    const side = sideOf(slot) === 'prefix' ? 'Prefix' : 'Suffix';
    const reveal = (header: string, values: Value[], final: boolean, advice?: string, refused = false, reroll = false) => {
      if (current()) this.send({ type: 'prices', id, header, final, ...this.pause(refused ? message : undefined), ...(reroll ? { reroll } : {}), tags: toTags(values, divine, reroll ? null : this.pick(values, mods, slot), mods, advice) });
    };
    if (slot < 4) {
      const outlooks = () => found.map(option => option ? this.outlook(option.mod, mods, slot, divine) : unknown);
      let values = outlooks();
      const header = `Reveal ${slot}/4 · ${side}`;
      const worth = mods.length === 2 ? bestPartner(this.table, mods[0]!, [mods[1]!])?.chaos ?? 0 : 0;
      const open = slot === 3 && mods.length === 2 ? found.flatMap((option, i) => option && mods.every(m => m.statId !== option.mod.statId)
        && Math.max(worth, bestPartner(this.table, option.mod, mods)?.chaos ?? 0) >= VALUABLE_DIVINES * divine ? [{ option, i }] : []) : [];
      const { search: left } = (await this.service.status()).requestsLeft;
      let problem = '';
      if (!open.length) {
        // A missing price may hide an expensive modifier: look it up now, it stays in the table.
        const gaps = this.gaps(values, mods), searches = gaps.slice(0, Math.max(0, left - HEART_SEARCHES));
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
        reveal(problem ? `Reveal ${slot}/4 · ${problem}` : header, values, true, undefined, problem !== '' || searches.length < gaps.length);
        return;
      }
      if (left < open.length + KEEP_FOR_LAST) { reveal(header, values, true, undefined, true); return; }
      try {
        for (const [n, { option, i }] of open.entries()) {
          reveal(`Reveal 3/4 · checking three mods ${n + 1}/${open.length}`, values, false);
          if (!current()) return;
          const live = await this.together([option, ...own], rates);
          if (live.chaos !== null) this.triples.set(textKey([...taken, { text: options[i]! }]), { mods: [option.mod, ...mods], offers: live.offers, live: { ...live, chaos: live.chaos } });
          // Too few offers are no price: the pairs still count.
          values[i] = live.chaos === null ? { ...values[i]!, detail: `three mods: only ${live.offers} offers` }
            : live.chaos >= values[i]!.chaos ? { mod: option.mod, chaos: live.chaos, detail: live.detail, reliable: true, now: { chaos: live.chaos, open: false } }
            : { ...values[i]!, reliable: true, now: { chaos: Math.max(values[i]!.now?.chaos ?? 0, live.chaos), open: false } };
        }
      } catch (error) { if (!current()) return; problem = this.problem(error); }
      reveal(problem ? `Reveal 3/4 · ${problem}` : header, values, true, undefined, problem !== '');
      return;
    }

    // Reveal 4: the table answers at once, live searches with the real rolls replace it step by step.
    const live = new Map<PoolMod, Live>(), checked = new Set<PoolMod>();
    const values = () => found.map(option => option ? this.finished(option.mod, mods, live.get(option.mod), checked.has(option.mod), base) : unknown);
    let base = this.base(taken, mods);
    const optionPairs = livePairs(this.table, mods, found.flatMap(o => o?.mod ?? []), MAX_LIVE_PAIRS);
    // Is the Heart already worth more than any option makes it? Then the question is what each one adds to that.
    const settled = base !== null && base.chaos >= VALUABLE_DIVINES * divine && optionPairs.every(p => (this.table.get(p.option, p.partner)?.chaos ?? 0) < base!.chaos * 0.9);
    const pairs = settled ? [] : optionPairs;
    let problem = '';
    const price = async (option: PoolMod, partners: PoolMod[]) => {
      const shown = (mod: PoolMod) => [...own, ...found].find(o => o?.mod === mod)!;
      const result = await this.together([option, ...partners].map(shown), rates);
      checked.add(option);
      if (result.chaos !== null && result.chaos > (live.get(option)?.chaos ?? 0)) live.set(option, { ...result, chaos: result.chaos });
    };
    try {
      if (settled) {
        const best = base!.mods, extra = found.flatMap(o => o && best.every(m => m.statId !== o.mod.statId) ? [o.mod] : []);
        const pair = this.bestPair(mods)?.mods ?? best.slice(0, 2);
        // Reveal 3 searched them already, unless the overlay was restarted since.
        for (const searched of base!.live ? [] : [own.filter(o => pair.includes(o.mod)), ...(own.length > 2 ? [own] : [])]) {
          reveal('Reveal 4/4 · checking your mods', values(), false);
          const { chaos, offers, ...rest } = await this.together(searched, rates);
          if (!current()) return;
          if (chaos !== null && (!base!.live || chaos > base!.chaos)) base = { mods: searched.map(s => s.mod), chaos, detail: without(offers), live: { ...rest, chaos } };
        }
        for (const [i, option] of extra.entries()) {
          reveal(`Reveal 4/4 · checking three mods ${i + 1}/${extra.length}`, values(), false);
          await price(option, pair);
          if (!current()) return;
        }
      }
      for (const [i, { option, partner }] of pairs.entries()) {
        reveal(`Reveal 4/4 · searching live ${i + 1}/${pairs.length}`, values(), false);
        await price(option, [partner]);
        if (!current()) return;
      }
      // Buyers sometimes pay for a third modifier: always one more look at the winner, and at both others when it is valuable.
      const [winner, offer] = [...live].sort((a, b) => b[1].chaos - a[1].chaos)[0] ?? [];
      const others = settled || !winner ? [] : mods.filter(m => m.statId !== winner.statId && m !== offer!.partner)
        .sort((a, b) => (this.table.get(winner, b)?.chaos ?? 0) - (this.table.get(winner, a)?.chaos ?? 0) || b.tier - a.tier);
      for (const [i, third] of others.slice(0, 2).entries()) {
        if (i && (live.get(winner!)!.chaos < STRONG_DIVINES * divine || !(await this.service.status()).requestsLeft.search)) break;
        reveal(`Reveal 4/4 · checking third mod${i ? ' 2/2' : ''}`, values(), false);
        await price(winner!, [offer!.partner, third]);
        if (!current()) return;
      }
    } catch (error) {
      if (!current()) return;
      problem = this.problem(error);
    }
    const result = values(), best = Math.max(...result.map(v => v.chaos)), seen = options.join('|');
    // The omen allows one more set: advise it for the first options only, also when they are read twice.
    const again = this.omen !== null && (this.omen.first ??= seen) === seen && best < this.omen.average;
    reveal(problem ? `Reveal 4/4 · ${problem}` : again ? `Final price ${money(best, divine)} · reroll now` : `Reveal 4/4 · final price ${money(best, divine)}`, result, true, again ? undefined : this.ask(result, mods, divine), problem !== '', again && !problem);
  }

  /** What to do with the Heart once the framed option is taken. Only from live offers: the table does not know the own rolls. */
  private ask(values: Value[], taken: PoolMod[], divine: number): string | undefined {
    const choice = this.pick(values, taken, 4), value = choice && values[choice.index]!;
    if (!value?.reliable || (!value.live && value.chaos > MATERIAL_CHAOS)) return undefined;
    return advice(listing(value, divine), divine);
  }
  /** The most valuable combination among the modifiers taken: live from reveal 3, otherwise the best pair of the table. */
  private base(taken: { text: string }[], mods: PoolMod[]): Base | null {
    const triple = this.triples.get(textKey(taken));
    if (triple) return { mods: triple.mods, chaos: triple.live.chaos, detail: without(triple.offers), live: triple.live };
    return this.bestPair(mods);
  }
  private bestPair(mods: PoolMod[]): Base | null {
    let best: Base | null = null;
    for (const [i, mod] of mods.entries()) {
      const pair = bestPartner(this.table, mod, mods.slice(i + 1));
      if (pair && pair.chaos > (best?.chaos ?? 0)) best = { mods: [mod, pair.partner], chaos: pair.chaos, detail: 'even without this mod' };
    }
    return best;
  }
  private problem(error: unknown): string {
    if (!(error instanceof TradeError)) console.error(error);
    if (!(error instanceof TradeError) || !error.retryAfterSeconds) return 'live search failed';
    if (error.code !== 'RATE_LIMIT_WAIT') this.resting = false;
    this.lock(error.retryAfterSeconds, 0);
    return 'not all checked live';
  }
  /** One live search for modifiers of this Heart with their real rolls. The first one is named only by the others. */
  private async together(searched: Found[], rates: Rates): Promise<Omit<Live, 'chaos'> & { chaos: number | null; offers: number }> {
    const { offers, chaos, rivals } = await this.lookUp(searched.map(s => s.filter), rates), partners = searched.slice(1).map(s => s.mod);
    const names = `with ${partners.map(plainName).join(' + ')} · ${offers}`;
    return { chaos, offers, rivals, partner: partners[0]!, own: searched.map(s => s.value), detail: `${names} offers` };
  }
  private pick(values: Value[], taken: PoolMod[], slot: number): Choice | null {
    const options = values.flatMap(({ mod, chaos }) => mod ? { mod, chaos } : []);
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
  private outlook(mod: PoolMod, taken: PoolMod[], slot: number, divine: number): Value {
    const chaos = expectedValue(this.table, [...taken, mod], slot + 1, this.table.settledTriples(divine));
    const top = bestCase(this.table, [...taken, mod], slot + 1, divine), names = top?.missing.map(plainName).join(' + ');
    const known = [...taken, mod], open = known.some((a, i) => known.slice(i + 1).some(b => this.table.isWanted(a, b) && !this.table.get(a, b)));
    return { mod, chaos, average: true, now: { chaos: Math.max(MATERIAL_CHAOS, top?.now ?? 0), open }, reliable: this.table.coverage(mod) >= ENOUGH_COVERAGE,
      detail: !top ? 'no prices yet' : !names ? 'nothing better known' : `max ${money(top.chaos, divine)}: ${names}` };
  }
  private finished(mod: PoolMod, taken: PoolMod[], live: Live | undefined, checked: boolean, base: Base | null): Value {
    const value = this.withPartner(mod, taken, live, checked);
    return base && base.chaos > value.chaos ? { mod, chaos: base.chaos, detail: base.detail, reliable: true, ...(base.live ? { live: base.live } : {}) } : value;
  }
  private withPartner(mod: PoolMod, taken: PoolMod[], live: Live | undefined, checked: boolean): Value {
    if (live) return { mod, chaos: Math.max(MATERIAL_CHAOS, live.chaos), detail: live.detail, reliable: true, live };
    const pair = bestPartner(this.table, mod, taken), complete = taken.every(t => !this.table.isWanted(mod, t) || this.table.get(mod, t));
    // A live search without a market price says more than an older table entry.
    if (checked && !pair) return { mod, chaos: MATERIAL_CHAOS, detail: 'no live market price', reliable: true };
    return { mod, chaos: Math.max(MATERIAL_CHAOS, pair?.chaos ?? 0), reliable: complete,
      detail: pair ? `with ${pair.partner.short} · ${age(this.now() - pair.at)}` : complete ? 'nothing valuable' : 'not checked yet' };
  }

  private async lookUp(stats: StatFilter[], rates: Rates, signal?: AbortSignal): Promise<{ offers: number; chaos: number | null; rivals: Rival[] }> {
    const key = JSON.stringify(stats), known = signal ? undefined : this.answers.get(key);
    if (known && this.now() - known.at < ANSWER_MS) return known.found;
    this.lastSearch = this.now();
    const result = await this.service.search(this.league, stats, signal);
    const price = marketPrice(result);
    const searched = this.entries.filter(e => stats.some(s => s.id === e.id));
    const rivals = result.listings.flatMap(({ price: asked, item }) => {
      const chaos = toChaos(asked, rates.chaosPer), rolls = new Map<string, number | null>();
      for (const text of item?.explicitMods ?? []) {
        try { const mod = resolveMod(cleanMarkup(text), searched); rolls.set(mod.statId, mod.value); } catch { /* a modifier that was not searched */ }
      }
      return chaos === null ? [] : { chaos, rolls: stats.map(s => rolls.get(s.id) ?? null) };
    });
    const found = { offers: result.totalMatches, chaos: price && toChaos(price, rates.chaosPer), rivals };
    for (const [old, { at }] of this.answers) if (this.now() - at >= ANSWER_MS) this.answers.delete(old);
    this.answers.set(key, { at: this.now(), found });
    return found;
  }

  /** One table search, only on the server. Returns how long to wait before the next try. */
  async step(): Promise<number> {
    if (this.tablePace === undefined) return 3600000;
    // A reveal waiting for the end of the pause goes first.
    if (this.now() < this.busyUntil || this.pending) return 2000;
    if (this.background.signal.aborted) this.background = new AbortController();
    const { signal } = this.background;
    try {
      return await this.fill(this.tablePace, signal);
    } catch (error) {
      if (signal.aborted) return 2000;
      if (!(error instanceof TradeError)) { console.error(error); return 5 * 60000; }
      console.error(`Price table: ${error.code} ${error.message}`);
      // Waiting for our own quota is routine; anything GGG refused deserves a long pause.
      if (error.code === 'RATE_LIMIT_WAIT' || error.code === 'SERVER_BUSY') return (error.retryAfterSeconds ?? 20) * 1000;
      // An outage is no refusal: try again soon, at the same pace.
      if (error.code === 'NETWORK_ERROR' || (error.status ?? 0) >= 500) return Math.max(OUTAGE_MS, (error.retryAfterSeconds ?? 0) * 1000);
      this.pace = Math.min(MAX_PACE_MS, this.pace * 2);
      return Math.max(60000, (error.retryAfterSeconds ?? 600) * 1000);
    }
  }
  private async fill(tablePace: number, signal: AbortSignal): Promise<number> {
    const { requestsLeft, policies, groups } = await this.service.status();
    if (requestsLeft.search <= 1) return 20000;
    const crowded = (policies[groups.search ?? ''] ?? []).some(w => w.periodMs > LONG_WINDOW_MS && w.resetAt > this.now() && w.count >= w.limit * LONG_WINDOW_SHARE);
    if (crowded && this.now() - this.lastSearch < PROBE_MS) return 60000;
    const rates = await this.rates();
    if (!rates) return 60000;
    this.divine = rates.chaosPerDivine;
    const mods = this.table.next(rates.chaosPerDivine, true);
    if (!mods) return 60000;
    const start = this.now();
    const { offers, chaos } = await this.lookUp(mods.map(m => m.filter), rates, signal);
    await this.table.store(mods, { at: this.now(), offers, chaos });
    this.status();
    this.pace = Math.max(tablePace, this.pace * 0.98);
    return Math.max(1000, start + this.pace - this.now());
  }
  status(): void {
    const { known, wanted } = this.table.progress(), three = this.divine ? this.table.tripleProgress(this.divine) : { known: 0, wanted: 0 };
    this.send({ type: 'status', text: `Price table ${known}/${wanted}${three.wanted ? ` · three mods ${three.known}/${three.wanted}` : ''}` });
  }
}

const plainName = (mod: PoolMod) => mod.short.replace(/ \((?:Prefix|Suffix)\)$/, '');
const without = (offers: number) => `even without this mod · ${offers} offers`;
const textKey = (mods: { text: string }[]) => mods.map(m => m.text).join('|');
const unknown: Value = { mod: null, chaos: 0, detail: 'not recognized', reliable: false };
export function money(chaos: number, divine: number): string {
  if (chaos < divine * 0.95) return `${Math.round(chaos)}c`;
  const amount = chaos / divine;
  return `${amount >= 10 ? amount.toFixed(0) : amount.toFixed(1).replace(/\.0$/, '')} div`;
}
const age = (ms: number) => ms < 3600000 ? `${Math.max(1, Math.round(ms / 60000))} min old` : `${Math.round(ms / 3600000)} h old`;

const listing = (value: Value, divine: number): Listing => listingPrice(value.chaos, divine, value.live?.own ?? [], value.live?.rivals ?? []);
function advice(listing: Listing, divine: number): string {
  if (listing.reforge) return 'Reforge, hardly worth listing';
  const why = listing.rivals ? ` · ${listing.rivals} equal from ${money(listing.from, divine)}` : ' · best rolls at that price';
  return `List at: ${listing.amount} ${listing.currency}${why}`;
}

const REASONS = { '': '', fit: 'fits better together', hope: 'tied · would fit', price: 'tied · mod itself worth more', meta: 'tied · played more often', none: 'tied · matter of taste' };
/** One option always gets the frame, unless one of them could not be read. "likely best" while prices are missing and nothing else explains it. */
export function toTags(values: Value[], divine: number, choice: Choice | null, taken: PoolMod[], advice?: string): Tag[] {
  const comparable = values.every(v => v.reliable);
  // "2.3+ div": prices are missing, so it can be more.
  const amount = (chaos: number, sure: boolean) => sure ? money(chaos, divine) : money(chaos, divine).replace(/(?= div$)|(?<=c)$/, '+');
  return values.map((v, i) => {
    const { good, bad } = v.mod ? fit(v.mod, taken) : {}, best = i === choice?.index;
    const match = bad ? `does not fit ${bad.short}` : good ? `fits ${good.short}` : '';
    if (best && advice) return { title: money(v.chaos, divine), detail: v.detail, best, note: advice, warn: false };
    return { title: !v.mod ? '?' : v.now ? amount(v.now.chaos, !v.now.open) : amount(v.chaos, v.reliable), detail: v.detail, best,
      ...(v.average ? { side: `avg ${amount(v.chaos, v.reliable)}` } : {}),
      note: best && choice.reason && !(choice.reason === 'fit' && good) ? REASONS[choice.reason] + (choice.hope ? `: ${plainName(choice.hope)}` : '') : match || (best && !comparable ? 'likely best' : ''), warn: !!bad };
  });
}
