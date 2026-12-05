import { MARKET, RELICS, RUNES } from "../tuning.js";
import type { WordCheck } from "../words/source.js";
import { DungeonRng } from "./rng.js";
import { containsWindow, rollRuneOrFallback, runeAccepts, runeFits, type Rune, type RuneSource } from "./runes.js";
import {
  DG_BUFF,
  DG_POTION,
  DG_POTION_COUNT,
  DG_RELIC,
  DG_RELIC_COUNT,
  DG_RELIC_MAX,
  DG_RELIC_RARITY,
  DG_RUNE,
  DG_SEP,
  DG_SHELF_POTIONS,
  DG_SHELF_RELICS,
  dgOfferText,
  dgRelicCode,
  type DgOffer,
} from "./shared.js";
import type { DungeonState } from "./state.js";

export interface StrikeContext {
  sid: string;
  foe: number;
  rune: number;
  letters: number;
  locale: string;
  special: boolean;
  now: number;
}

export interface Purchase {
  index: number;
  potion: boolean;
  id: number;
  price: number;
}

interface Offer extends DgOffer {
  runes: Map<string, Rune>;
}

interface Combo {
  at: number;
  n: number;
}

export function lootGold(kind: number, depth: number, party: number): number {
  const base = MARKET.LOOT_GOLD[kind] ?? MARKET.LOOT_GOLD[0] ?? 0;
  return base * (1 + MARKET.LOOT_PER_DEPTH * Math.max(0, depth)) * Math.pow(Math.max(1, party), MARKET.GOLD_PARTY_EXPONENT) * MARKET.GOLD_SCALE;
}

export function killGold(rounds: number, depth: number, party: number): number {
  const pot = MARKET.GOLD_PER_ROUND * rounds * (1 + MARKET.GOLD_PER_DEPTH * Math.max(0, depth)) * Math.pow(Math.max(1, party), MARKET.GOLD_PARTY_EXPONENT);
  return (pot + MARKET.KILL_GOLD) * MARKET.GOLD_SCALE;
}

export function puzzleGold(): number {
  return MARKET.PUZZLE_WORD_GOLD * MARKET.GOLD_SCALE;
}

export function relicPrice(id: number, depth: number, haggler: number): number {
  const base = MARKET.RELIC_PRICE[DG_RELIC_RARITY[id] ?? 0] ?? MARKET.RELIC_PRICE[0] ?? 0;
  return scaledPrice(base, depth, haggler);
}

export function potionPrice(id: number, depth: number, haggler: number, bought: number): number {
  const base = MARKET.POTION_PRICE[id] ?? MARKET.POTION_PRICE[0] ?? 0;
  return scaledPrice(base * (1 + MARKET.POTION_RISE * bought), depth, haggler);
}

function scaledPrice(base: number, depth: number, haggler: number): number {
  const discount = Math.max(RELICS.HAGGLER_FLOOR, 1 - RELICS.HAGGLER * haggler);
  return Math.max(1, Math.round(base * (1 + MARKET.PRICE_PER_DEPTH * Math.max(0, depth)) * discount));
}

function overlaps(a: string, b: string): boolean {
  return a.includes(b) || b.includes(a);
}

function shelfRunes(src: RuneSource, slots: number): Rune[] {
  const count = containsWindow(0, src.words, src.locale);
  const set = src.words.syllableSet(src.locale, { kind: "contains", count, n: slots, disjoint: true, real: RUNES.REAL_WORDS }, src.rng);
  if (set && set.length >= slots) {
    const picked = set.slice(0, slots);
    const distinct = picked.every((s, i) => !!s && picked.every((o, j) => i === j || !overlaps(s, o)));
    if (distinct) return picked.map((a) => ({ kind: DG_RUNE.CONTAINS, a, b: "", n: 0 }));
  }
  const runes: Rune[] = [];
  for (let i = 0; i < MARKET.SYLLABLE_TRIES && runes.length < slots; i++) {
    const rune = rollRuneOrFallback(DG_RUNE.CONTAINS, 0, src);
    if (rune.a && !runes.some((r) => overlaps(r.a, rune.a))) runes.push(rune);
  }
  while (runes.length < slots) runes.push(rollRuneOrFallback(DG_RUNE.CONTAINS, 0, src));
  return runes;
}

export class DungeonMarket {
  private readonly stacks = new Array<number>(DG_RELIC_COUNT).fill(0);
  private readonly pool = new Set<number>();
  private offers: Offer[] = [];
  private readonly exit = new Map<string, Rune>();
  private readonly bought = new Array<number>(DG_POTION_COUNT).fill(0);
  private bigs = 0;
  private pending = 0;
  private active = 0;
  private depth = 0;
  private readonly struck = new Set<number>();
  private readonly tongues = new Map<number, string>();
  private readonly combos = new Map<string, Combo>();
  private longest = 0;
  private carry = 0;

  constructor(
    private readonly state: DungeonState,
    unlocked: Iterable<number>,
  ) {
    this.unlock(unlocked);
  }

  unlock(ids: Iterable<number>): void {
    for (const id of ids) if (Number.isInteger(id) && id >= 0 && id < DG_RELIC_COUNT) this.pool.add(id);
  }

  reset(): void {
    this.stacks.fill(0);
    this.bigs = 0;
    this.pending = 0;
    this.active = 0;
    this.carry = 0;
    this.state.gd = 0;
    this.state.rl = "";
    this.state.wd = 0;
    this.state.pb = 0;
    this.close();
    this.room();
  }

  relic(id: number): number {
    return this.stacks[id] ?? 0;
  }

  earn(amount: number): number {
    if (!(amount > 0)) return 0;
    const scale = 1 + RELICS.LUCKY_COIN * this.relic(DG_RELIC.LUCKY_COIN) + RELICS.GREED_GOLD * this.relic(DG_RELIC.GREED) + (this.active & DG_BUFF.GOLD ? MARKET.GOLD_BUFF : 0);
    const total = this.carry + amount * scale;
    const gain = Math.floor(total + 1e-9);
    this.carry = Math.max(0, total - gain);
    if (gain <= 0) return 0;
    const next = Math.min(MARKET.MAX_GOLD, this.state.gd + gain);
    const added = next - this.state.gd;
    if (added > 0) this.state.gd = next;
    return added;
  }

  room(): void {
    this.struck.clear();
    this.tongues.clear();
    this.combos.clear();
    this.longest = 0;
    this.active = this.pending;
    this.pending = 0;
    this.publishBuffs();
  }

  forget(foe: number): void {
    this.struck.delete(foe);
    this.tongues.delete(foe);
  }

  strikeScale(ctx: StrikeContext): number {
    const has = (id: number) => this.relic(id);
    let bonus = 0;
    if (ctx.rune === DG_RUNE.HYPO) bonus += RELICS.HYPO_HONE * has(DG_RELIC.HYPO_HONE);
    if (ctx.letters >= RELICS.LONG_LETTERS) bonus += RELICS.LONG_BLADE * has(DG_RELIC.LONG_BLADE);
    if (ctx.letters <= RELICS.SHORT_LETTERS) bonus += RELICS.SHORT_FUSE * has(DG_RELIC.SHORT_FUSE);
    if (ctx.rune === DG_RUNE.CHAIN) bonus += RELICS.CHAIN_SMITH * has(DG_RELIC.CHAIN_SMITH);
    if (ctx.rune === DG_RUNE.REVERSE || ctx.rune === DG_RUNE.ECHO) bonus += RELICS.MIRROR_POLISH * has(DG_RELIC.MIRROR_POLISH);
    if (ctx.rune === DG_RUNE.STARTS) bonus += RELICS.STARTER * has(DG_RELIC.STARTER);
    if (ctx.rune === DG_RUNE.ENDS) bonus += RELICS.TAIL_SPIN * has(DG_RELIC.TAIL_SPIN);
    if (ctx.special) bonus += RELICS.CURIO_HOOK * has(DG_RELIC.CURIO_HOOK);
    const tongue = this.tongues.get(ctx.foe);
    if (tongue !== undefined && tongue !== ctx.locale) bonus += RELICS.POLYGLOT_PIN * has(DG_RELIC.POLYGLOT_PIN);
    this.tongues.set(ctx.foe, ctx.locale);
    if (!this.struck.has(ctx.foe)) {
      this.struck.add(ctx.foe);
      bonus += RELICS.OPENING_LINE * has(DG_RELIC.OPENING_LINE);
    }
    let combo = this.combos.get(ctx.sid);
    if (!combo) {
      combo = { at: -Infinity, n: 0 };
      this.combos.set(ctx.sid, combo);
    }
    combo.n = ctx.now - combo.at <= RELICS.COMBO_MS ? combo.n + 1 : 0;
    combo.at = ctx.now;
    const candles = has(DG_RELIC.COMBO_CANDLE);
    if (candles > 0) bonus += Math.min(RELICS.COMBO_CAP * candles, RELICS.COMBO_STEP * candles * combo.n);
    let scale = 1 + bonus;
    if (ctx.letters > this.longest) {
      const scholars = has(DG_RELIC.SCHOLAR);
      if (scholars > 0 && ctx.letters >= RELICS.SCHOLAR_MIN) scale *= 1 + RELICS.SCHOLAR + RELICS.SCHOLAR_EXTRA * (scholars - 1);
      this.longest = ctx.letters;
    }
    return scale;
  }

  heavyChance(): number {
    return Math.min(1, RELICS.HEAVY_INK * this.relic(DG_RELIC.HEAVY_INK));
  }

  guardScale(): number {
    return 0.5 + RELICS.CROWBAR * this.relic(DG_RELIC.CROWBAR);
  }

  staggerMs(): number {
    return RELICS.QUICK_QUILL_MS * this.relic(DG_RELIC.QUICK_QUILL);
  }

  staggerCapMs(): number {
    return RELICS.QUICK_QUILL_CAP_MS * this.relic(DG_RELIC.QUICK_QUILL);
  }

  foeHit(dmg: number): number {
    let scaled = dmg * (1 + RELICS.GREED_HIT * this.relic(DG_RELIC.GREED));
    if (this.state.wd > 0) {
      this.state.wd--;
      scaled *= MARKET.WARD_SCALE;
    }
    return Math.max(1, Math.round(scaled));
  }

  actScale(): number {
    return this.active & DG_BUFF.HASTE ? MARKET.HASTE_SCALE : 1;
  }

  poolScale(): number {
    return 1 + RELICS.THICK_GLASS * this.relic(DG_RELIC.THICK_GLASS) + MARKET.BIG_POOL * this.bigs;
  }

  determinations(): number {
    return 1 + this.relic(DG_RELIC.SECOND_WIND);
  }

  revealScale(): number {
    return 1 / (1 + RELICS.LANTERN_OIL * this.relic(DG_RELIC.LANTERN_OIL));
  }

  linkMs(): number {
    return RELICS.TWIN_LOCKET_MS * this.relic(DG_RELIC.TWIN_LOCKET);
  }

  killHeal(): number {
    return RELICS.VAMPIRE_INK * this.relic(DG_RELIC.VAMPIRE_INK);
  }

  killBonus(): number {
    return RELICS.BOUNTY_BOARD * this.relic(DG_RELIC.BOUNTY_BOARD);
  }

  spareGold(): number {
    return 1 + this.relic(DG_RELIC.MERCY_BELL);
  }

  spareHeal(): number {
    return RELICS.MERCY_BELL_HEAL * this.relic(DG_RELIC.MERCY_BELL);
  }

  clearHeal(): number {
    return RELICS.FIELD_KIT * this.relic(DG_RELIC.FIELD_KIT);
  }

  splashBonus(): number {
    return RELICS.CLEAVER * this.relic(DG_RELIC.CLEAVER);
  }

  get open(): boolean {
    return this.offers.length > 0;
  }

  get leave(): number {
    return this.offers.length;
  }

  offerRune(index: number, locale: string): Rune | null {
    const runes = index === this.offers.length ? this.exit : this.offers[index]?.runes;
    if (!runes) return null;
    return runes.get(locale) ?? runes.values().next().value ?? null;
  }

  stock(seed: number, depth: number, locales: readonly string[], source: (locale: string, rng: DungeonRng) => RuneSource): void {
    const rng = new DungeonRng((seed ^ 0x5bd1e995) >>> 0);
    this.depth = depth;
    this.bought.fill(0);
    this.state.sv = {};
    const haggler = this.relic(DG_RELIC.HAGGLER);
    const offers: Offer[] = [];
    const potions: number[] = [DG_POTION.HEALTH];
    const others = rng.shuffle<number>([DG_POTION.BIG, DG_POTION.WARD, DG_POTION.HASTE, DG_POTION.GOLD]);
    while (potions.length < DG_SHELF_POTIONS && others.length > 0) potions.push(others.shift() ?? DG_POTION.BIG);
    for (const id of potions) offers.push({ potion: true, id, price: potionPrice(id, depth, haggler, 0), sold: false, runes: new Map() });
    const candidates = Array.from(this.pool)
      .filter((id) => this.relic(id) < DG_RELIC_MAX)
      .sort((a, b) => a - b);
    for (let i = 0; i < DG_SHELF_RELICS && candidates.length > 0; i++) {
      const pick = rng.weighted(candidates, (id) => MARKET.RARITY_WEIGHT[DG_RELIC_RARITY[id] ?? 0] ?? 1);
      if (pick === null) break;
      candidates.splice(candidates.indexOf(pick), 1);
      offers.push({ potion: false, id: pick, price: relicPrice(pick, depth, haggler), sold: false, runes: new Map() });
    }
    this.state.sp = {};
    this.exit.clear();
    const slots = offers.length + 1;
    for (const locale of locales) {
      const runes = shelfRunes(source(locale, rng), slots);
      offers.forEach((offer, i) => {
        const rune = runes[i];
        if (rune) offer.runes.set(locale, rune);
      });
      const leave = runes[offers.length];
      if (leave) this.exit.set(locale, leave);
      this.state.sp[locale] = runes.map((r) => r.a).join(DG_SEP);
    }
    this.offers = offers;
    this.publishShelf();
  }

  close(): void {
    this.offers = [];
    this.exit.clear();
    this.state.sh = "";
    this.state.sp = {};
    this.state.sv = {};
  }

  affordable(index: number): boolean {
    const offer = this.offers[index];
    return !!offer && !offer.sold && offer.price <= this.state.gd && (offer.potion || this.relic(offer.id) < DG_RELIC_MAX);
  }

  anyAffordable(): boolean {
    for (let i = 0; i < this.offers.length; i++) if (this.affordable(i)) return true;
    return false;
  }

  private votable(index: number): boolean {
    return this.affordable(index) || (this.open && index === this.leave);
  }

  offerFor(check: WordCheck, locale: string, dictionary: boolean): number {
    for (let i = 0; i <= this.offers.length; i++) {
      if (!this.votable(i)) continue;
      const rune = this.offerRune(i, locale);
      if (rune && (dictionary ? runeAccepts(rune, check, locale) : runeFits(rune, check.word, locale))) return i;
    }
    return -1;
  }

  leaveVotes(among: readonly string[]): number {
    let votes = 0;
    for (const sid of among) if (this.state.sv[sid] === this.leave) votes++;
    return votes;
  }

  leaving(alive: readonly string[]): boolean {
    return this.open && this.leaveVotes(alive) * 2 > alive.length;
  }

  vote(sid: string, index: number, alive: readonly string[]): Purchase | null {
    if (!this.votable(index) || !alive.includes(sid)) return null;
    this.state.sv[sid] = index;
    return index === this.leave ? null : this.settle(index, alive);
  }

  sweep(alive: readonly string[]): Purchase | null {
    for (const sid of Object.keys(this.state.sv)) if (!alive.includes(sid)) delete this.state.sv[sid];
    for (let i = 0; i < this.offers.length; i++) {
      const bought = this.settle(i, alive);
      if (bought) return bought;
    }
    return null;
  }

  private settle(index: number, alive: readonly string[]): Purchase | null {
    let votes = 0;
    for (const voted of Object.values(this.state.sv)) if (voted === index) votes++;
    if (votes === 0 || votes * 2 <= alive.length || !this.affordable(index)) return null;
    return this.buy(index);
  }

  private buy(index: number): Purchase | null {
    const offer = this.offers[index];
    if (!offer) return null;
    const purchase: Purchase = { index, potion: offer.potion, id: offer.id, price: offer.price };
    this.state.gd = Math.max(0, this.state.gd - offer.price);
    for (const [sid, voted] of Object.entries(this.state.sv)) if (voted === index) delete this.state.sv[sid];
    if (offer.potion) {
      this.bought[offer.id] = (this.bought[offer.id] ?? 0) + 1;
      offer.price = potionPrice(offer.id, this.depth, this.relic(DG_RELIC.HAGGLER), this.bought[offer.id] ?? 0);
      this.drink(offer.id);
    } else {
      offer.sold = true;
      this.gain(offer.id);
    }
    this.publishShelf();
    return purchase;
  }

  gain(id: number): void {
    if (id < 0 || id >= DG_RELIC_COUNT || this.relic(id) >= DG_RELIC_MAX) return;
    this.stacks[id] = this.relic(id) + 1;
    this.state.rl += dgRelicCode(id);
  }

  private drink(id: number): void {
    switch (id) {
      case DG_POTION.BIG:
        this.bigs = Math.min(MARKET.BIG_CAP, this.bigs + 1);
        break;
      case DG_POTION.WARD:
        this.state.wd = Math.min(255, this.state.wd + MARKET.WARD_HITS);
        break;
      case DG_POTION.HASTE:
        this.pending |= DG_BUFF.HASTE;
        this.publishBuffs();
        break;
      case DG_POTION.GOLD:
        this.pending |= DG_BUFF.GOLD;
        this.publishBuffs();
        break;
    }
  }

  private publishBuffs(): void {
    this.state.pb = this.pending | this.active;
  }

  private publishShelf(): void {
    this.state.sh = this.offers.map((o) => dgOfferText(o)).join(DG_SEP);
  }
}
