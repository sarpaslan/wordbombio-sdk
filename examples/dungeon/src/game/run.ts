import { ACTS, DOOR_WEIGHTS, MARKET, PUZZLES, RUN, RUNES } from "../tuning.js";
import type { WordCheck, WordSource } from "../words/source.js";
import { actOrder, biomeFeatured, biomeTwist, biomeWeight } from "./acts.js";
import { actBoss, commonFoes, eliteFoes, foeSpecies, specialFoes, type FoeSpecies } from "./foes.js";
import { letterCount, shortScript } from "./letters.js";
import { DungeonMarket, killGold, lootGold, puzzleGold, type Purchase } from "./market.js";
import { STARTER_RELICS } from "./meta.js";
import { makeMini, puzzleReady, SealedLock, wordleReady, type MiniPuzzle, type PuzzleHost } from "./puzzles.js";
import { DungeonRng } from "./rng.js";
import {
  chainLetter,
  hypoSupported,
  maskReveal,
  rollRuneOrFallback,
  runeAccepts,
  runeExhausted,
  runeFits,
  runeShared,
  runeText,
  runeUsesDictionary,
  type Rune,
  type RuneSource,
} from "./runes.js";
import {
  DG_CHEST,
  DG_FOE,
  DG_FOE_FLAG,
  DG_GIMMICK,
  DG_INTENT,
  DG_LEVELS,
  DG_LOOT,
  DG_MAX_FOES,
  DG_NO_PICK,
  DG_PHASE,
  DG_POTION,
  DG_PUZZLE,
  DG_ROOM,
  DG_RUNE,
  DG_RUNE_SEP,
  DG_SEP,
  DG_TWIST,
  SUBMIT,
  dgAct,
  dgDoorCount,
  dgFixedRoom,
  dgGimmick,
  dgPickTarget,
  dgRuneRank,
  dgSplash,
  type DgTargetRules,
  type SubmitResult,
} from "./shared.js";
import { newDungeonState, newFoeState, type DungeonState, type FoeState } from "./state.js";
import { DungeonTally } from "./tally.js";
import { UsedWords } from "./used.js";

export interface DungeonHost {
  locales(): string[];
  localeOf(sid: string): string;
  alive(): string[];
  humans(): string[];
  setClock(seconds: number, max: number): void;
  emit(type: string, data: Record<string, unknown>): void;
  finished(): void;
}

type Judgement = "wrong" | "free" | "dict";

interface FoeRuntime {
  state: FoeState;
  species: FoeSpecies;
  kind: number;
  runes: Map<string, Rune>;
  shared: Map<string, Rune>;
  stale: Map<string, number>;
  phase: number;
  charged: boolean;
  actMs: number;
  stagger: number;
  gimmick: number;
  tongue: string;
  ladder: Map<string, number>;
  twin: FoeRuntime | null;
  linkAt: number;
  linkDmg: number;
  linkSid: string;
  crowd: number;
  struck: number;
  timid: boolean;
}

interface Pending {
  at: number;
  run: () => void;
}

interface Target {
  foe: FoeRuntime;
  rune: Rune;
}

function runeValue(rune: Rune): string {
  return `${rune.kind}${DG_RUNE_SEP}${runeText(rune)}`;
}

function sameParty(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((sid, i) => sid === b[i]);
}

export class DungeonRun {
  readonly state: DungeonState = newDungeonState();
  readonly tally = new DungeonTally();
  readonly market: DungeonMarket;
  readonly used = new UsedWords();
  readonly scores = new Map<string, number>();
  private readonly typing = new Map<string, string>();
  private readonly rng: DungeonRng;
  private foes: FoeRuntime[] = [];
  private phaseMs = 0;
  private phaseLen = 0;
  private elapsed = 0;
  private pending: Pending[] = [];
  private clockShown = -1;
  private shopEnd = 0;
  private leaveEnd = Infinity;
  private doorTruth: number[] = [];
  private readonly doorRunes = new Map<string, Rune[]>();
  private readonly lock: SealedLock;
  private locales: string[] = [];
  private chestAt = 0;
  private waveMs = 0;
  private nextFoeId = 1;
  private summons = 0;
  private runeParty: readonly string[] = [];
  private snapshot: string[] | null = null;
  private lastShrine = false;
  private readonly acted = new Map<string, number>();
  private determined = 0;
  private ended = false;
  private victorious = false;
  private acts: number[] = [];
  private specialWon = false;
  private mini: MiniPuzzle | null = null;
  private miniHost: PuzzleHost | null = null;

  constructor(
    private readonly host: DungeonHost,
    private readonly words: WordSource,
    seed: number,
    private readonly fixedShrineChance: number | null = null,
  ) {
    this.rng = new DungeonRng(seed);
    this.market = new DungeonMarket(this.state, STARTER_RELICS);
    this.lock = new SealedLock(this.state, this.rng, () => this.market.revealScale());
  }

  get phase(): number {
    return this.state.ph;
  }

  get depth(): number {
    return (Math.max(1, this.state.lv) - 1) / RUN.LEVELS_PER_DEPTH;
  }

  get level(): number {
    return this.state.lv;
  }

  get finished(): boolean {
    return this.ended;
  }

  get won(): boolean {
    return this.victorious;
  }

  get runMs(): number {
    return this.elapsed;
  }

  private get twist(): number {
    return biomeTwist(this.state.ac);
  }

  private readonly speciesWeight = (species: FoeSpecies): number => biomeWeight(species, this.state.ac);

  chestWord(locale: string): string | null {
    return this.lock.word(locale);
  }

  typed(sid: string): string {
    return this.typing.get(sid) ?? "";
  }

  type(sid: string, word: string): void {
    if (this.ended || !this.alive().includes(sid)) return;
    if (word) this.typing.set(sid, word);
    else this.typing.delete(sid);
  }

  private alive(): string[] {
    return this.snapshot ?? this.host.alive();
  }

  private aliveLocales(alive: readonly string[]): string[] {
    return [...new Set(alive.map((sid) => this.host.localeOf(sid)))];
  }

  private doorsFor(locale: string): Rune[] {
    return this.doorRunes.get(locale) ?? this.doorRunes.get(this.locales[0] ?? "") ?? [];
  }

  private refreshLocales(): void {
    const next = [...new Set(this.host.locales())];
    if (next.length > 0) this.locales = next;
  }

  private remaining(locale: string, syllable: string): number {
    return this.words.containing(locale, syllable) - this.used.containing(syllable);
  }

  private source(locale: string): RuneSource {
    return {
      locale,
      rng: this.rng,
      words: this.words,
      remaining: (syllable) => this.remaining(locale, syllable),
      used: (word) => this.used.has(word),
    };
  }

  private score(sid: string, points: number): void {
    if (points <= 0) return;
    this.tally.scored(points);
    this.scores.set(sid, (this.scores.get(sid) ?? 0) + points);
  }

  start(level = 1): void {
    this.refreshLocales();
    this.acts = actOrder(this.rng.seed32());
    this.setLevel(level);
    this.state.mhp = 0;
    this.determined = 0;
    this.market.reset();
    const fixed = dgFixedRoom(this.state.lv);
    this.enterRoom(fixed >= 0 ? fixed : DG_ROOM.COMBAT);
  }

  private setLevel(level: number): void {
    const lv = Math.max(1, Math.min(DG_LEVELS, level));
    this.state.lv = lv;
    this.state.ac = this.acts[dgAct(lv) - 1] ?? 0;
  }

  tick(dt: number): void {
    if (this.ended) return;
    this.snapshot = this.host.alive();
    try {
      this.step(dt, this.snapshot);
    } finally {
      this.snapshot = null;
    }
  }

  private step(dt: number, alive: string[]): void {
    this.elapsed += dt;
    this.phaseMs -= dt;
    if (this.pending.length > 0) {
      const due = this.pending.filter((p) => p.at <= this.elapsed);
      if (due.length > 0) {
        this.pending = this.pending.filter((p) => p.at > this.elapsed);
        for (const p of due) p.run();
        if (this.ended) return;
      }
    }
    this.tickPhase(dt);
    if (this.ended) return;
    this.sweep(alive);
    if (this.phaseMs <= 0) this.advance();
    if (this.ended) return;
    this.syncClock();
  }

  private sweep(alive: string[]): void {
    for (const sid of alive) this.state.seats[sid] ??= {};
    for (const sid of Object.keys(this.state.vt)) if (!alive.includes(sid)) delete this.state.vt[sid];
    if (this.foes.length > 0 && !sameParty(this.runeParty, alive)) {
      this.runeParty = alive;
      for (const foe of this.foes) {
        this.fillRunes(foe, alive);
        this.publishGimmick(foe);
      }
    }
    if (this.state.ph === DG_PHASE.SHOP && this.market.open) {
      const bought = this.market.sweep(alive);
      if (bought) this.bought(bought);
      if (this.host.humans().length === 0 || this.market.leaving(this.present(alive))) this.leaveShop();
      else this.shopClock(alive);
    }
    if (this.state.ph === DG_PHASE.VOTE && this.phaseMs > RUN.ALL_VOTED_MS && (this.allVoted() || this.host.humans().length === 0)) {
      this.phaseMs = RUN.ALL_VOTED_MS;
    }
  }

  private syncClock(): void {
    const timed = this.state.ph === DG_PHASE.VOTE || (this.state.ph === DG_PHASE.SHOP && this.market.open);
    const seconds = timed ? Math.max(0, Math.ceil(this.phaseMs / 1000)) : 0;
    if (seconds === this.clockShown) return;
    this.clockShown = seconds;
    this.host.setClock(seconds, timed ? Math.ceil(this.phaseLen / 1000) : 0);
  }

  private setPhase(phase: number, ms: number): void {
    this.state.ph = phase;
    this.phaseMs = ms;
    this.phaseLen = ms;
    this.clockShown = -1;
    this.syncClock();
  }

  private later(ms: number, run: () => void): void {
    this.pending.push({ at: this.elapsed + ms, run });
  }

  private tickPhase(dt: number): void {
    const ph = this.state.ph;
    if (ph === DG_PHASE.STRIKE) return this.tickFight(dt);
    if (ph === DG_PHASE.PUZZLE) return this.mini?.tick(dt);
    if (ph === DG_PHASE.CHEST && this.state.ch === DG_CHEST.LOCKED && this.lock.tick(dt)) this.hurry(PUZZLES.REVEALED_GRACE_MS);
  }

  private hurry(ms: number): void {
    this.phaseMs = Math.min(this.phaseMs, ms);
  }

  private advance(): void {
    switch (this.state.ph) {
      case DG_PHASE.ENTER:
        return this.beginRoom();
      case DG_PHASE.CLEAR:
        return this.afterClear();
      case DG_PHASE.CHEST:
        return this.chestExpired();
      case DG_PHASE.PUZZLE:
        return this.puzzleExpired();
      case DG_PHASE.LOOT:
        return this.afterLoot();
      case DG_PHASE.SHRINE:
        return this.openVote();
      case DG_PHASE.SHOP:
        return this.market.open ? this.leaveShop() : this.openVote();
      case DG_PHASE.VOTE:
        return this.closeVote();
      case DG_PHASE.WALK:
        return this.walkThrough();
      case DG_PHASE.DESCEND:
        return this.descend();
      case DG_PHASE.WIPE:
        return this.finishWipe();
      case DG_PHASE.VICTORY:
        return this.finishVictory();
    }
  }

  private poolSize(): number {
    const pool = RUN.POOL_BASE * Math.pow(this.partySize(), RUN.POOL_PARTY_EXPONENT) * this.market.poolScale();
    return Math.max(1, Math.min(65000, Math.round(pool)));
  }

  private resizePool(): void {
    const st = this.state;
    const max = this.poolSize();
    if (st.mhp === max) return;
    st.hp = st.mhp > 0 ? Math.max(st.hp > 0 ? 1 : 0, Math.min(max, Math.round((st.hp * max) / st.mhp))) : max;
    st.mhp = max;
  }

  private heal(fraction: number): void {
    const st = this.state;
    if (st.hp <= 0) return;
    st.hp = Math.min(st.mhp, st.hp + Math.ceil(st.mhp * fraction));
  }

  private hurtParty(dmg: number, by: number, fatal = false): void {
    const st = this.state;
    if (!fatal && st.hp > dmg) {
      st.hp -= dmg;
      return;
    }
    if (!fatal && this.determined < this.market.determinations()) {
      this.determined++;
      st.hp = 1;
      this.host.emit("dg-det", {});
      return;
    }
    st.hp = 0;
    this.tally.wipe(by);
    this.pending = [];
    this.setPhase(DG_PHASE.WIPE, RUN.WIPE_MS);
  }

  private enterRoom(type: number): void {
    const st = this.state;
    st.rt = type;
    st.sd = this.rng.seed32();
    st.dr = "";
    st.pk = DG_NO_PICK;
    st.ch = DG_CHEST.NONE;
    st.lk = {};
    st.pg = 0;
    st.pn = 0;
    st.pz = 0;
    st.vt = {};
    st.dp = {};
    this.doorRunes.clear();
    st.foes = [];
    this.foes = [];
    this.summons = 0;
    this.lock.clear();
    this.typing.clear();
    st.wv = 0;
    st.wn = 0;
    this.clearMini();
    this.specialWon = false;
    this.market.close();
    this.market.room();
    this.resizePool();
    this.setPhase(DG_PHASE.ENTER, type === DG_ROOM.BOSS ? RUN.BOSS_ENTER_MS : RUN.ENTER_MS);
  }

  private beginRoom(): void {
    const type = this.state.rt;
    this.lastShrine = type === DG_ROOM.SHRINE;
    if (type === DG_ROOM.TREASURE) return this.beginChest();
    if (type === DG_ROOM.SHRINE) return this.beginShrine();
    if (type === DG_ROOM.PUZZLE) return this.beginPuzzle();
    if (type === DG_ROOM.VAULT) return this.beginVault();
    if (type === DG_ROOM.MERCHANT) return this.beginMerchant();
    this.spawnEncounter(type);
    this.startFight();
  }

  private beginMerchant(): void {
    this.refreshLocales();
    this.market.stock(this.state.sd, this.depth, this.locales, (locale, rng) => ({ ...this.source(locale), rng }));
    this.shopEnd = this.elapsed + RUN.SHOP_MS;
    this.leaveEnd = Infinity;
    this.setPhase(DG_PHASE.SHOP, RUN.SHOP_MS);
  }

  private shopClock(alive: readonly string[]): void {
    if (this.market.leaveVotes(alive) === 0) this.leaveEnd = Infinity;
    else if (this.leaveEnd === Infinity) this.leaveEnd = this.elapsed + RUN.SHOP_LEAVE_MS;
    const len = this.leaveEnd < this.shopEnd ? RUN.SHOP_LEAVE_MS : RUN.SHOP_MS;
    if (len !== this.phaseLen) {
      this.phaseLen = len;
      this.clockShown = -1;
    }
    this.phaseMs = Math.min(this.shopEnd, this.leaveEnd) - this.elapsed;
  }

  private shopVote(sid: string, index: number): void {
    const alive = this.alive();
    const bought = this.market.vote(sid, index, alive);
    if (bought) this.bought(bought);
    if (this.market.leaving(this.present(alive))) this.leaveShop();
  }

  private leaveShop(): void {
    this.market.close();
    this.phaseMs = MARKET.BYE_MS;
    this.phaseLen = MARKET.BYE_MS;
  }

  private bought(purchase: Purchase): void {
    if (purchase.potion && purchase.id === DG_POTION.HEALTH) this.heal(MARKET.HEALTH_HEAL);
    this.resizePool();
    this.host.emit("dg-buy", { o: purchase.index });
  }

  private partySize(): number {
    return Math.max(1, this.alive().length);
  }

  private hpScale(): number {
    return 1 + RUN.HP_PER_DEPTH * this.depth;
  }

  private hitScale(): number {
    const depth = this.depth;
    return (1 + RUN.HIT_PER_DEPTH * depth) * (1 + RUN.LATE_PER_DEPTH * Math.max(0, depth - RUN.LATE_DEPTH));
  }

  private foeHp(species: FoeSpecies, crowd: number, wave: boolean): number {
    const size = this.partySize();
    const share = dgGimmick(species.id) === DG_GIMMICK.HYPO ? Math.max(1, this.hypoPlayers(this.alive())) / size : 1;
    const party = RUN.HP_PARTY * (1 + RUN.HP_PER_EXTRA_PLAYER * Math.max(0, size - RUN.HP_PARTY_FREE)) * share;
    const hp = RUN.ROUND_HP * species.rounds * party * this.hpScale() * Math.pow(crowd, -RUN.CROWD_HP_EXPONENT) * (wave ? RUN.HYPO_HP_SCALE : 1);
    return Math.max(4, Math.min(65000, Math.round(hp)));
  }

  private addFoe(species: FoeSpecies, hypo = false, twin: FoeRuntime | null = null, size = this.foes.length + 1): FoeRuntime | null {
    if (this.foes.length >= DG_MAX_FOES) return null;
    const crowd = species.elite || species.boss || species.special ? 1 : Math.max(1, size);
    const state = newFoeState();
    state.k = species.sprite ?? species.id;
    state.id = this.nextFoeId;
    this.nextFoeId = (this.nextFoeId % 250) + 1;
    state.mhp = this.foeHp(species, crowd, hypo);
    state.hp = state.mhp;
    state.f = species.boss ? DG_FOE_FLAG.BOSS : 0;
    const kind = hypo ? DG_RUNE.HYPO : this.rng.pick(species.phases?.[0] ?? species.runes);
    const foe: FoeRuntime = {
      state,
      species,
      kind,
      runes: new Map(),
      shared: new Map(),
      stale: new Map(),
      phase: 0,
      charged: false,
      actMs: 0,
      stagger: 0,
      gimmick: dgGimmick(species.id),
      tongue: "",
      ladder: new Map(),
      twin,
      linkAt: -1,
      linkDmg: 0,
      linkSid: "",
      crowd,
      struck: 0,
      timid: !species.elite && !species.boss && !species.special && !hypo && this.rng.chance(RUN.SPARE_CHANCE),
    };
    if (twin) twin.twin = foe;
    this.foes.push(foe);
    this.state.foes.push(state);
    this.tally.met(state.k, kind);
    this.fillRunes(foe, this.alive());
    this.publishGimmick(foe);
    this.runeParty = [];
    this.plan(foe, Math.round(this.cadence(foe) * (0.6 + this.rng.next() * 0.3)));
    return foe;
  }

  private moreWaves(): boolean {
    return this.state.rt === DG_ROOM.HYPO && this.state.wv < this.state.wn;
  }

  private spawnWave(): void {
    this.waveMs = RUN.WAVE_MS;
    this.state.wv = Math.min(this.state.wn, this.state.wv + 1);
    const pool = commonFoes(this.depth, biomeFeatured(this.state.ac));
    const size = this.partySize() >= 3 ? 3 : 2;
    for (let i = 0; i < size; i++) {
      const species = this.rng.weighted(pool, this.speciesWeight);
      if (!species) return;
      this.addFoe(species, true, null, size);
    }
  }

  private spawnEncounter(type: number): void {
    const depth = this.depth;
    if (type === DG_ROOM.HYPO) {
      this.state.wn = Math.min(RUN.HYPO_MAX_WAVES, 3 + Math.floor(depth / RUN.HYPO_WAVE_DEPTH));
      this.state.wv = 0;
      this.spawnWave();
      return;
    }
    if (type === DG_ROOM.BOSS) {
      this.addFoe(foeSpecies(actBoss(dgAct(this.state.lv))));
      return;
    }
    const twist = this.twist;
    if (type === DG_ROOM.ELITE) {
      const elite = this.rng.weighted(eliteFoes(depth + 1, biomeFeatured(this.state.ac)), this.speciesWeight);
      if (elite) this.addFoe(elite);
      if ((depth >= 2 || twist === DG_TWIST.ELITE) && this.partySize() >= 2) this.addCommon(depth, 1);
      if (this.foes.length === 0) this.addCommon(depth, 1);
      return;
    }
    const party = this.partySize();
    let count = 1;
    if (depth >= RUN.SECOND_FOE_DEPTH) count++;
    if (depth >= RUN.THIRD_FOE_DEPTH && party >= 3) count++;
    if (party === 1) count = Math.min(count, 2);
    if (twist === DG_TWIST.SWARM) count += ACTS.SWARM_EXTRA;
    const special = this.rollSpecial(depth);
    if (special) count -= this.addSpecial(special);
    this.addCommon(depth, Math.max(0, count));
  }

  private hypoPlayers(alive: readonly string[]): number {
    let n = 0;
    for (const sid of alive) {
      const locale = this.host.localeOf(sid);
      if (hypoSupported(this.words, locale, (s) => this.remaining(locale, s))) n++;
    }
    return n;
  }

  private specialReady(species: FoeSpecies, alive: readonly string[]): boolean {
    switch (dgGimmick(species.id)) {
      case DG_GIMMICK.HYPO:
        return this.hypoPlayers(alive) > 0;
      case DG_GIMMICK.TONGUE:
        return this.aliveLocales(alive).length >= 2;
      case DG_GIMMICK.TWIN:
        return alive.length >= 2;
      default:
        return true;
    }
  }

  private rollSpecial(depth: number): FoeSpecies | null {
    if (depth < RUN.SPECIAL_MIN_DEPTH) return null;
    const alive = this.alive();
    const pool = specialFoes(depth, biomeFeatured(this.state.ac)).filter((f) => this.specialReady(f, alive));
    if (pool.length === 0 || !this.rng.chance(RUN.SPECIAL_CHANCE)) return null;
    return this.rng.weighted(pool, this.speciesWeight);
  }

  private addSpecial(species: FoeSpecies): number {
    const first = this.addFoe(species);
    if (!first) return 0;
    if (first.gimmick !== DG_GIMMICK.TWIN) return 1;
    return this.addFoe(foeSpecies(DG_FOE.TWIN_MOON), false, first) ? 2 : 1;
  }

  private addCommon(depth: number, count: number): void {
    const pool = commonFoes(depth, biomeFeatured(this.state.ac));
    const taken = new Set<number>();
    const size = this.foes.length + count;
    for (let i = 0; i < count; i++) {
      const fresh = pool.filter((f) => !taken.has(f.id));
      const species = this.rng.weighted(fresh.length > 0 ? fresh : pool, this.speciesWeight);
      if (!species) return;
      taken.add(species.id);
      this.addFoe(species, false, null, size);
    }
  }

  private runeDifficulty(foe: FoeRuntime): number {
    let d = this.depth;
    if (foe.species.elite) d += RUNES.ELITE_DIFFICULTY;
    if (foe.species.boss) d += RUNES.BOSS_DIFFICULTY + foe.phase * RUNES.BOSS_PHASE_DIFFICULTY;
    if (foe.gimmick === DG_GIMMICK.LADDER) d -= RUNES.LADDER_EASE;
    return Math.max(0, d);
  }

  private publishRune(foe: FoeRuntime, sid: string, rune: Rune): void {
    foe.runes.set(sid, rune);
    foe.stale.delete(sid);
    foe.state.r[sid] = runeValue(rune);
  }

  private fillRunes(foe: FoeRuntime, party: readonly string[]): void {
    for (const sid of party) if (!foe.runes.has(sid)) this.rollFor(foe, sid, "");
    for (const sid of Array.from(foe.runes.keys())) {
      if (party.includes(sid)) continue;
      foe.runes.delete(sid);
      foe.stale.delete(sid);
      delete foe.state.r[sid];
    }
  }

  private takenRunes(foe: FoeRuntime, sid: string, locale: string): Set<string> {
    const taken = new Set<string>();
    for (const holder of [foe, foe.twin]) {
      if (!holder) continue;
      for (const [other, rune] of holder.runes) {
        if (other === sid || this.host.localeOf(other) === locale) taken.add(runeValue(rune));
      }
    }
    return taken;
  }

  private rollFor(foe: FoeRuntime, sid: string, word: string): void {
    const locale = this.host.localeOf(sid);
    const shared = foe.shared.get(locale);
    if (shared) return this.publishRune(foe, sid, shared);
    if (foe.kind === DG_RUNE.CHAIN && word) {
      const letter = chainLetter(this.words, locale, word);
      if (letter) return this.publishRune(foe, sid, { kind: DG_RUNE.CHAIN, a: letter, b: "", n: 0 });
    }
    const taken = runeShared(foe.kind) ? null : this.takenRunes(foe, sid, locale);
    const difficulty = this.runeDifficulty(foe);
    const src = this.source(locale);
    let rune = rollRuneOrFallback(foe.kind, difficulty, src);
    for (let i = 1; taken && i < RUN.RUNE_TRIES && taken.has(runeValue(rune)); i++) rune = rollRuneOrFallback(foe.kind, difficulty, src);
    if (runeShared(rune.kind)) foe.shared.set(locale, rune);
    this.publishRune(foe, sid, rune);
  }

  private revealSealed(foe: FoeRuntime): void {
    for (const rune of foe.shared.values()) {
      if (rune.kind !== DG_RUNE.SEALED || !maskReveal(rune, this.rng, 1)) continue;
      for (const [sid, own] of foe.runes) if (own === rune) this.publishRune(foe, sid, rune);
    }
  }

  private pickIntent(foe: FoeRuntime): number {
    if (foe.state.f & DG_FOE_FLAG.SPARE) {
      foe.charged = false;
      return DG_INTENT.IDLE;
    }
    if (foe.charged) {
      foe.charged = false;
      return DG_INTENT.SMASH;
    }
    const weights = foe.species.intents;
    const options = Object.keys(weights)
      .map(Number)
      .filter((i) => {
        if (i === DG_INTENT.IDLE) return !foe.species.boss;
        if (i === DG_INTENT.SUMMON) return this.canSummon();
        if (i === DG_INTENT.MEND) return this.foes.some((f) => f !== foe && f.state.hp < f.state.mhp);
        return true;
      });
    const pick = this.rng.weighted(options, (i) => (weights[i] ?? 0) * (i === DG_INTENT.IDLE ? RUN.IDLE_SCALE : 1));
    return pick ?? DG_INTENT.ATTACK;
  }

  private canSummon(): boolean {
    return this.foes.length < DG_MAX_FOES && this.summons < RUN.MAX_SUMMONS;
  }

  private summon(id: number): FoeRuntime | null {
    if (!this.canSummon()) return null;
    const minion = this.addFoe(foeSpecies(id), false, null, DG_MAX_FOES);
    if (minion) this.summons++;
    return minion;
  }

  private cadence(foe: FoeRuntime): number {
    const ms = Math.max(RUN.ACT_MIN_MS, RUN.ACT_BASE_MS - this.depth * RUN.ACT_PER_DEPTH_MS);
    const fast = this.twist === DG_TWIST.FAST ? ACTS.FAST_PACE : 1;
    return Math.round(ms * (foe.species.boss ? RUN.BOSS_ACT_SCALE : 1) * (foe.species.pace ?? 1) * fast * this.market.actScale());
  }

  private plan(foe: FoeRuntime, ms: number): void {
    const intent = this.pickIntent(foe);
    foe.state.it = intent;
    if (intent === DG_INTENT.CHARGE) foe.charged = true;
    foe.state.f =
      (foe.state.f & ~(DG_FOE_FLAG.GUARDED | DG_FOE_FLAG.ENRAGED | DG_FOE_FLAG.WINDUP)) |
      (intent === DG_INTENT.GUARD ? DG_FOE_FLAG.GUARDED : 0) |
      (intent === DG_INTENT.SMASH ? DG_FOE_FLAG.ENRAGED : 0);
    foe.actMs = ms;
    foe.stagger = 0;
  }

  private startFight(): void {
    this.setPhase(DG_PHASE.STRIKE, Infinity);
  }

  private tickFight(dt: number): void {
    if (this.foes.length === 0) {
      if (!this.moreWaves()) return this.combatWon();
      this.waveMs -= dt;
      if (this.waveMs <= 0) this.spawnWave();
      return;
    }
    for (const foe of this.foes.slice()) {
      if (this.state.ph !== DG_PHASE.STRIKE) return;
      if (foe.state.hp <= 0 || !this.foes.includes(foe)) continue;
      if (foe.linkAt >= 0 && this.elapsed - foe.linkAt > this.linkWindow()) this.unlink(foe);
      foe.actMs -= dt;
      const windup = foe.actMs <= RUN.TELEGRAPH_MS && foe.state.it !== DG_INTENT.IDLE;
      if (windup !== ((foe.state.f & DG_FOE_FLAG.WINDUP) !== 0)) foe.state.f ^= DG_FOE_FLAG.WINDUP;
      if (foe.actMs <= 0) this.act(foe);
    }
  }

  canAct(sid: string): boolean {
    const ph = this.state.ph;
    if (this.ended || !this.alive().includes(sid)) return false;
    if ((ph === DG_PHASE.CHEST || ph === DG_PHASE.PUZZLE) && this.elapsed < this.chestAt) return false;
    if (ph === DG_PHASE.CHEST) return this.state.ch === DG_CHEST.LOCKED;
    if (ph === DG_PHASE.SHOP) return this.market.open;
    return ph === DG_PHASE.STRIKE || ph === DG_PHASE.PUZZLE || ph === DG_PHASE.VOTE;
  }

  isActive(sid: string): boolean {
    const at = this.acted.get(sid);
    const window = RUN.ACTIVE_MS;
    return at !== undefined && (!Number.isFinite(window) || window <= 0 || this.elapsed - at <= window);
  }

  private present(alive: readonly string[]): string[] {
    const recent = alive.filter((sid) => this.isActive(sid));
    return recent.length > 0 ? recent : alive.slice();
  }

  private readonly aim: { sid: string; check: WordCheck; locale: string } = { sid: "", check: { word: "", valid: false, folded: false, categories: [] }, locale: "" };

  private readonly targetRules: DgTargetRules<FoeRuntime> = {
    fits: (f) => {
      const rune = f.state.hp > 0 ? f.runes.get(this.aim.sid) : undefined;
      return !!rune && runeAccepts(rune, this.aim.check, this.aim.locale);
    },
    blocked: (f) => {
      const rune = f.runes.get(this.aim.sid);
      return !!rune && this.blocks(f, this.aim.check.word, this.aim.locale, rune);
    },
    spare: (f) => (f.state.f & DG_FOE_FLAG.SPARE) !== 0,
    rank: (f) => {
      const rune = f.runes.get(this.aim.sid);
      return rune ? dgRuneRank(rune, this.aim.check.word) : Infinity;
    },
  };

  private targetFor(check: WordCheck, sid: string, locale: string): Target | null {
    this.aim.sid = sid;
    this.aim.check = check;
    this.aim.locale = locale;
    const foe = dgPickTarget(this.foes, this.targetRules);
    const rune = foe?.runes.get(sid);
    return foe && rune ? { foe, rune } : null;
  }

  private blocks(foe: FoeRuntime, word: string, locale: string, rune: Rune): boolean {
    switch (foe.gimmick) {
      case DG_GIMMICK.HYPO:
        return rune.kind !== DG_RUNE.HYPO && this.armored(foe);
      case DG_GIMMICK.TONGUE:
        return foe.state.g !== "" && foe.state.g === locale;
      case DG_GIMMICK.LADDER:
        return letterCount(word, locale) < this.ladderNeed(foe, locale);
      default:
        return false;
    }
  }

  private armored(foe: FoeRuntime): boolean {
    for (const rune of foe.runes.values()) if (rune.kind === DG_RUNE.HYPO) return true;
    return false;
  }

  private ladderNeed(foe: FoeRuntime, locale: string): number {
    const script = shortScript(locale);
    const floor = script ? RUN.LADDER_SCRIPT_MIN : RUN.LADDER_MIN;
    const cap = script ? RUN.LADDER_SCRIPT_CAP : RUN.LADDER_CAP;
    return Math.min(cap, Math.max(floor, (foe.ladder.get(locale) ?? 0) + 1));
  }

  private publishGimmick(foe: FoeRuntime): void {
    let g = "";
    if (foe.gimmick === DG_GIMMICK.TONGUE) {
      if (foe.tongue && this.aliveLocales(this.alive()).length >= 2) g = foe.tongue;
    } else if (foe.gimmick === DG_GIMMICK.LADDER) {
      g = this.aliveLocales(this.alive())
        .map((locale) => `${locale}${DG_RUNE_SEP}${this.ladderNeed(foe, locale)}`)
        .join(DG_SEP);
    }
    foe.state.g = g;
  }

  private linked(foe: FoeRuntime): boolean {
    const twin = foe.twin;
    return foe.gimmick === DG_GIMMICK.TWIN && !!twin && twin.state.hp > 0 && this.foes.includes(twin);
  }

  private linkWindow(): number {
    return (this.partySize() >= 2 ? RUN.LINK_MS : RUN.SOLO_LINK_MS) + this.market.linkMs();
  }

  private unlink(foe: FoeRuntime): void {
    foe.linkAt = -1;
    foe.linkDmg = 0;
    foe.linkSid = "";
    foe.state.f &= ~DG_FOE_FLAG.LINKED;
  }

  private doorFor(check: WordCheck, locale: string, dictionary = true): number {
    const runes = this.doorsFor(locale);
    const n = Math.min(runes.length, this.doorTruth.length);
    let door = -1;
    let best = Infinity;
    for (let i = 0; i < n; i++) {
      const rune = runes[i];
      if (!rune || !(dictionary ? runeAccepts(rune, check, locale) : runeFits(rune, check.word, locale))) continue;
      const rank = dgRuneRank(rune, check.word);
      if (rank < best) {
        door = i;
        best = rank;
      }
    }
    return door;
  }

  private tracksWords(): boolean {
    return this.state.ph !== DG_PHASE.SHOP && this.state.ph !== DG_PHASE.VOTE;
  }

  submit(sid: string, check: WordCheck): SubmitResult {
    if (!this.canAct(sid)) return SUBMIT.WRONG;
    const locale = this.host.localeOf(sid);
    const verdict = this.judge(sid, check, locale);
    if (verdict === "wrong") return SUBMIT.WRONG;
    const tracked = this.tracksWords();
    if (verdict === "dict") {
      if (!check.valid) return SUBMIT.NOT_IN_DICTIONARY;
      if (tracked && this.used.has(check.word)) return SUBMIT.TYPED_BEFORE;
    }
    this.commit(sid, check, locale);
    if (tracked) this.used.add(check.word);
    return SUBMIT.CORRECT;
  }

  private judge(sid: string, check: WordCheck, locale: string): Judgement {
    switch (this.state.ph) {
      case DG_PHASE.STRIKE: {
        const target = this.targetFor(check, sid, locale);
        if (target) return runeUsesDictionary(target.rune.kind) ? "dict" : "free";
        for (const foe of this.foes) {
          const rune = foe.state.hp > 0 ? foe.runes.get(sid) : undefined;
          if (rune && runeUsesDictionary(rune.kind) && runeFits(rune, check.word, locale)) return "dict";
        }
        return "wrong";
      }
      case DG_PHASE.CHEST:
        return check.word === this.chestWord(locale) ? "free" : "wrong";
      case DG_PHASE.SHOP:
        return this.market.offerFor(check, locale, false) >= 0 ? "dict" : "wrong";
      case DG_PHASE.VOTE:
        return this.doorFor(check, locale, false) >= 0 ? "dict" : "wrong";
      default:
        return this.mini?.verdict(sid, check, locale) ?? "wrong";
    }
  }

  private commit(sid: string, check: WordCheck, locale: string): void {
    const ph = this.state.ph;
    this.tally.word();
    this.acted.set(sid, this.elapsed);
    if (ph === DG_PHASE.STRIKE) {
      this.strike(sid, check, locale);
      this.retireSpent(check.word);
    } else if (ph === DG_PHASE.CHEST) this.openChest(sid);
    else if (ph === DG_PHASE.SHOP) this.shopVote(sid, this.market.offerFor(check, locale, true));
    else if (ph === DG_PHASE.VOTE) this.vote(sid, this.doorFor(check, locale));
    else this.mini?.word(sid, check, locale);
  }

  private retireSpent(word: string): void {
    for (const foe of this.foes) {
      if (foe.state.hp <= 0) continue;
      for (const [sid, rune] of Array.from(foe.runes)) {
        const locale = this.host.localeOf(sid);
        if (runeFits(rune, word, locale) && runeExhausted(rune, this.source(locale), word)) this.rollFor(foe, sid, "");
      }
    }
  }

  private wordDamage(word: string, foe: FoeRuntime, rune: Rune, locale: string, sid: string): number {
    const letters = letterCount(word, locale);
    let dmg = rune.kind === DG_RUNE.REVERSE || rune.kind === DG_RUNE.ECHO ? letters * RUN.GIVEN_WORD_DAMAGE : letters + Math.max(0, letters - 6);
    dmg = Math.min(RUN.MAX_DAMAGE, Math.max(2, dmg));
    dmg *= this.market.strikeScale({ sid, foe: foe.state.id, rune: rune.kind, letters, locale, special: !!foe.species.special, now: this.elapsed });
    const heavy = this.market.heavyChance();
    if (heavy > 0 && this.rng.chance(heavy)) dmg *= 2;
    return dmg;
  }

  private finalDamage(foe: FoeRuntime, rune: Rune, raw: number): number {
    if (foe.species.oneShot && rune.kind === DG_RUNE.SEALED) return foe.state.hp;
    return this.guarded(foe, raw);
  }

  private guarded(foe: FoeRuntime, dmg: number): number {
    if (foe.state.f & DG_FOE_FLAG.GUARDED) return Math.max(1, Math.floor(Math.round(dmg) * this.market.guardScale()));
    return Math.max(1, Math.round(dmg));
  }

  private strike(sid: string, check: WordCheck, locale: string): void {
    const word = check.word;
    const target = this.targetFor(check, sid, locale);
    if (!target) return;
    const { foe, rune } = target;
    if (this.blocks(foe, word, locale, rune)) return this.block(foe, sid, word, locale);
    const twin = this.linked(foe);
    const struck: Target[] = twin ? [] : [target];
    for (const f of dgSplash(this.foes, this.targetRules, foe)) {
      const r = f.runes.get(sid);
      if (f !== foe && r && !this.linked(f)) struck.push({ foe: f, rune: r });
    }
    const oneShot = foe.species.oneShot && rune.kind === DG_RUNE.SEALED;
    const raw = oneShot && struck.length <= 1 ? 0 : this.wordDamage(word, foe, rune, locale, sid);
    const splash = RUN.SPLASH_SCALE + this.market.splashBonus();
    const ids: number[] = [];
    const dealt: number[] = [];
    const killed: number[] = [];
    let total = 0;
    for (const hit of struck) {
      const full = hit.foe === foe ? this.finalDamage(foe, rune, raw) : this.guarded(hit.foe, raw * splash);
      const dmg = Math.min(hit.foe.state.hp, full);
      total += dmg;
      this.climb(hit.foe, word, locale);
      ids.push(hit.foe.state.id);
      dealt.push(dmg);
      if (this.wound(hit.foe, sid, word, locale, hit.rune, dmg)) killed.push(hit.foe.state.id);
    }
    if (ids.length > 0) {
      this.tally.hit(sid, total);
      this.credit(sid, total, killed);
      this.landed({ s: sid, f: ids, d: dealt, k: killed }, killed);
    }
    if (twin && foe.state.hp > 0 && this.linked(foe)) this.strikeTwin(foe, sid, word, locale, rune, this.finalDamage(foe, rune, raw));
  }

  private credit(sid: string, dmg: number, killed: readonly number[]): void {
    this.clearSeat(sid);
    this.score(sid, dmg + killed.length * RUN.KILL_SCORE);
  }

  private landed(hit: Record<string, unknown>, killed: readonly number[]): void {
    this.host.emit("dg-hit", hit);
    if (killed.length > 0) this.removeDead();
    if (this.foes.length === 0 && !this.moreWaves()) this.combatWon();
  }

  private wound(foe: FoeRuntime, sid: string, word: string, locale: string, rune: Rune | null, dmg: number): boolean {
    foe.state.hp -= dmg;
    if (dmg > 0) foe.struck++;
    if (foe.state.hp <= 0) {
      this.tally.slay(foe.state.k, foe.kind, !!foe.species.boss);
      if (foe.species.bounty) {
        this.specialWon = true;
        for (const member of this.alive()) this.score(member, foe.species.bounty);
      }
      this.payKill(foe, 1);
      const leech = this.market.killHeal();
      if (leech > 0) this.heal(leech);
      return true;
    }
    const add = Math.min(RUN.STAGGER_MS + this.market.staggerMs(), RUN.STAGGER_CAP_MS + this.market.staggerCapMs() - foe.stagger);
    if (add > 0) {
      foe.stagger += add;
      foe.actMs += add;
    }
    this.checkBossPhase(foe);
    this.markSpare(foe);
    if (foe.state.f & DG_FOE_FLAG.SPARE) foe.actMs = RUN.SPARE_LEAVE_MS;
    if (rune && (!runeShared(rune.kind) || foe.shared.get(locale) !== rune)) this.rollFor(foe, sid, word);
    return false;
  }

  private clearSeat(sid: string): void {
    this.typing.delete(sid);
  }

  private climb(foe: FoeRuntime, word: string, locale: string): void {
    if (foe.gimmick === DG_GIMMICK.LADDER) foe.ladder.set(locale, letterCount(word, locale));
    else if (foe.gimmick === DG_GIMMICK.TONGUE) foe.tongue = locale;
    else return;
    this.publishGimmick(foe);
  }

  private block(foe: FoeRuntime, sid: string, word: string, locale: string): void {
    if (foe.gimmick === DG_GIMMICK.LADDER) {
      foe.ladder.set(locale, letterCount(word, locale));
      this.publishGimmick(foe);
    }
    this.clearSeat(sid);
    this.host.emit("dg-hit", { s: sid, f: [foe.state.id], d: [0], k: [], b: 1 });
  }

  private strikeTwin(foe: FoeRuntime, sid: string, word: string, locale: string, rune: Rune, dmg: number): void {
    const twin = foe.twin;
    if (!twin) return;
    if (twin.linkAt < 0 || this.elapsed - twin.linkAt > this.linkWindow()) {
      this.unlink(twin);
      this.unlink(foe);
      foe.linkAt = this.elapsed;
      foe.linkDmg = dmg;
      foe.linkSid = sid;
      foe.state.f |= DG_FOE_FLAG.LINKED;
      this.wound(foe, sid, word, locale, rune, 0);
      this.clearSeat(sid);
      this.host.emit("dg-hit", { s: sid, f: [foe.state.id], d: [0], k: [], c: 1 });
      return;
    }
    const stored = twin.linkDmg;
    const charger = twin.linkSid;
    this.unlink(twin);
    this.unlink(foe);
    const ids: number[] = [];
    const dealt: number[] = [];
    const killed: number[] = [];
    let total = 0;
    for (const struck of [foe, twin]) {
      const hurt = Math.min(struck.state.hp, dmg + stored);
      total += hurt;
      ids.push(struck.state.id);
      dealt.push(hurt);
      if (this.wound(struck, sid, word, locale, struck === foe ? rune : null, hurt)) killed.push(struck.state.id);
    }
    const mine = Math.round((total * dmg) / Math.max(1, dmg + stored));
    const theirs = total - mine;
    this.tally.hit(sid, mine);
    this.credit(sid, mine, killed);
    if (charger && this.alive().includes(charger)) {
      this.tally.hit(charger, theirs);
      this.score(charger, theirs);
    }
    this.landed({ s: sid, f: ids, d: dealt, k: killed, c: 2 }, killed);
  }

  private payKill(foe: FoeRuntime, scale: number): void {
    this.market.forget(foe.state.id);
    this.market.earn(killGold(foe.species.rounds, this.depth, this.partySize()) * scale + this.market.killBonus());
  }

  private spareable(foe: FoeRuntime): boolean {
    return foe.timid && this.state.rt !== DG_ROOM.HYPO;
  }

  private markSpare(foe: FoeRuntime): void {
    if (foe.state.f & DG_FOE_FLAG.SPARE) return;
    if (!this.spareable(foe) || foe.struck < RUN.SPARE_HITS || foe.state.hp > foe.state.mhp * RUN.SPARE_HP) return;
    foe.state.f = (foe.state.f & ~(DG_FOE_FLAG.GUARDED | DG_FOE_FLAG.ENRAGED | DG_FOE_FLAG.WINDUP)) | DG_FOE_FLAG.SPARE;
    foe.state.it = DG_INTENT.IDLE;
    foe.charged = false;
  }

  private release(foe: FoeRuntime): void {
    this.host.emit("dg-spare", { f: foe.state.id });
    this.tally.spare(foe.state.k, foe.kind);
    this.payKill(foe, this.market.spareGold());
    const bell = this.market.spareHeal();
    if (bell > 0) this.heal(bell);
    for (const sid of this.alive()) this.score(sid, RUN.SPARE_SCORE);
    this.foes = this.foes.filter((f) => f !== foe);
    this.state.foes = this.state.foes.filter((f) => f !== foe.state);
  }

  private removeDead(): void {
    this.foes = this.foes.filter((f) => f.state.hp > 0);
    this.state.foes = this.state.foes.filter((f) => f.hp > 0);
  }

  private checkBossPhase(foe: FoeRuntime): void {
    const phases = foe.species.phases;
    if (!phases) return;
    const ratio = foe.state.hp / foe.state.mhp;
    const phase = ratio > 2 / 3 ? 0 : ratio > 1 / 3 ? 1 : 2;
    if (phase <= foe.phase) return;
    foe.phase = Math.min(phase, phases.length - 1);
    foe.kind = this.rng.pick(phases[foe.phase] ?? foe.species.runes);
    foe.shared.clear();
    this.host.emit("dg-roar", {});
    if (foe.species.minion !== undefined) this.summon(foe.species.minion);
  }

  private hitFor(foe: FoeRuntime, intent: number): number {
    let dmg = RUN.HIT_BASE * this.hitScale() * Math.pow(this.partySize(), RUN.HIT_PARTY_EXPONENT) * Math.pow(foe.crowd, -RUN.CROWD_HIT_EXPONENT);
    if (intent === DG_INTENT.REND) dmg *= RUN.REND_SCALE;
    else if (intent === DG_INTENT.SMASH) dmg *= RUN.SMASH_SCALE;
    if (foe.species.boss) dmg *= RUN.BOSS_HIT_SCALE;
    else if (foe.species.elite) dmg *= RUN.ELITE_HIT_SCALE;
    if (this.state.rt === DG_ROOM.HYPO && foe.kind === DG_RUNE.HYPO) dmg *= RUN.HYPO_HIT_SCALE;
    if (foe.species.hitScale) dmg *= foe.species.hitScale;
    return Math.max(1, Math.round(dmg));
  }

  private act(foe: FoeRuntime): void {
    if (foe.state.f & DG_FOE_FLAG.SPARE) return this.release(foe);
    const intent = foe.state.it;
    switch (intent) {
      case DG_INTENT.ATTACK:
      case DG_INTENT.REND:
      case DG_INTENT.SMASH: {
        const dmg = this.market.foeHit(this.hitFor(foe, intent));
        this.host.emit("dg-act", { f: foe.state.id, i: intent, d: dmg });
        this.hurtParty(dmg, foe.state.k);
        if (this.state.ph !== DG_PHASE.STRIKE) return;
        this.ageRunes(foe);
        break;
      }
      case DG_INTENT.MEND: {
        const hurt = this.foes
          .filter((f) => f.state.hp > 0 && f.state.hp < f.state.mhp)
          .sort((a, b) => a.state.hp / a.state.mhp - b.state.hp / b.state.mhp)[0];
        if (hurt) {
          const mend = Math.ceil(Math.min(hurt.state.mhp, foe.state.mhp) * RUN.MEND_HEAL);
          hurt.state.hp = Math.min(hurt.state.mhp, hurt.state.hp + mend);
          this.host.emit("dg-act", { f: foe.state.id, i: intent, o: hurt.state.id });
        }
        break;
      }
      case DG_INTENT.SUMMON: {
        const minion = this.summon(foe.species.minion ?? DG_FOE.SLIME);
        if (minion) this.host.emit("dg-act", { f: foe.state.id, i: intent, o: minion.state.id });
        break;
      }
      default:
        this.host.emit("dg-act", { f: foe.state.id, i: intent });
    }
    this.revealSealed(foe);
    this.plan(foe, this.cadence(foe));
  }

  private ageRunes(foe: FoeRuntime): void {
    for (const [sid, rune] of Array.from(foe.runes)) {
      if (runeShared(rune.kind)) continue;
      const hits = (foe.stale.get(sid) ?? 0) + 1;
      if (hits < RUN.STALE_HITS) foe.stale.set(sid, hits);
      else this.rollFor(foe, sid, "");
    }
  }

  private finishWipe(): void {
    this.ended = true;
    this.host.finished();
  }

  private finishVictory(): void {
    this.ended = true;
    this.victorious = true;
    this.tally.victory();
    this.host.finished();
  }

  private combatWon(): void {
    this.pending = [];
    this.state.foes = [];
    this.foes = [];
    const kit = this.market.clearHeal();
    if (kit > 0) this.heal(kit);
    this.setPhase(DG_PHASE.CLEAR, RUN.CLEAR_MS);
  }

  private afterClear(): void {
    const type = this.state.rt;
    if (type === DG_ROOM.BOSS) return this.grantLoot(DG_LOOT.BOSS);
    if (type === DG_ROOM.ELITE) return this.grantLoot(DG_LOOT.ELITE);
    if (type === DG_ROOM.TREASURE) return this.grantLoot(DG_LOOT.MIMIC);
    if (type === DG_ROOM.HYPO) {
      for (const sid of this.alive()) this.score(sid, RUN.HYPO_CLEAR_SCORE);
      return this.grantLoot(DG_LOOT.HYPO, RUN.ROOM_HEAL);
    }
    if (this.specialWon) return this.grantLoot(DG_LOOT.ELITE);
    this.openVote();
  }

  private grantLoot(kind: number, heal: number = RUN.LOOT_HEAL[kind] ?? 0, goldScale = 1): void {
    this.state.ch = DG_CHEST.OPEN;
    const healed = heal > 0 && this.state.hp > 0 && this.state.hp < this.state.mhp;
    if (healed) this.heal(heal);
    this.market.earn(lootGold(kind, this.depth, this.partySize()) * goldScale);
    this.tally.looted(kind);
    this.host.emit("dg-loot", { c: 0, h: healed ? 1 : 0 });
    this.setPhase(DG_PHASE.LOOT, RUN.LOOT_MS);
  }

  private afterLoot(): void {
    if (this.state.rt === DG_ROOM.BOSS && this.state.ch === DG_CHEST.OPEN) {
      this.state.ch = DG_CHEST.NONE;
      if (this.state.lv >= DG_LEVELS) return this.setPhase(DG_PHASE.VICTORY, RUN.VICTORY_MS);
      return this.setPhase(DG_PHASE.DESCEND, RUN.DESCEND_MS);
    }
    this.openVote();
  }

  private beginChest(): void {
    const mimic = this.depth >= DOOR_WEIGHTS.MIMIC_DEPTH && this.rng.chance(RUN.MIMIC_CHANCE);
    this.state.ch = DG_CHEST.LOCKED;
    const sealed = this.lock.seal(this.locales, (locale) => this.source(locale), this.depth, RUN.CHEST_REVEAL_MS);
    this.chestAt = this.elapsed + RUN.CHEST_RISE_MS;
    this.setPhase(DG_PHASE.CHEST, sealed ? Infinity : 1000);
    if (mimic) this.later(RUN.MIMIC_MS, () => this.springMimic());
  }

  private springMimic(): void {
    if (this.state.ph !== DG_PHASE.CHEST || this.state.ch !== DG_CHEST.LOCKED) return;
    this.state.ch = DG_CHEST.MIMIC;
    this.state.lk = {};
    this.lock.clear();
    this.addFoe(foeSpecies(DG_FOE.MIMIC));
    this.host.emit("dg-mimic", {});
    this.startFight();
  }

  private openChest(sid: string): void {
    this.score(sid, RUN.LOCK_SCORE);
    this.lock.open();
    this.grantLoot(DG_LOOT.CHEST);
  }

  private chestExpired(): void {
    this.state.ch = DG_CHEST.EMPTY;
    this.lock.open();
    this.setPhase(DG_PHASE.LOOT, RUN.CLEAR_MS);
  }

  private beginShrine(): void {
    this.heal(RUN.ROOM_HEAL);
    this.setPhase(DG_PHASE.SHRINE, RUN.SHRINE_MS);
  }

  private puzzleLocales(): string[] {
    const locales = this.aliveLocales(this.alive());
    return locales.length > 0 ? locales : this.locales.slice();
  }

  private puzzleHost(): PuzzleHost {
    if (this.miniHost) return this.miniHost;
    this.miniHost = {
      state: this.state,
      rng: this.rng,
      lock: this.lock,
      words: this.words,
      depth: () => this.depth,
      locales: () => this.puzzleLocales(),
      roomLocales: () => this.locales,
      source: (locale) => this.source(locale),
      alive: () => this.alive(),
      localeOf: (sid) => this.host.localeOf(sid),
      wordPoints: (sid) => this.puzzlePoints(sid),
      lockPoints: (sid) => this.score(sid, RUN.LOCK_SCORE),
      hold: (ms) => {
        this.phaseMs = ms;
      },
      holdAtLeast: (ms) => {
        this.phaseMs = Math.max(this.phaseMs, ms);
      },
      hurry: (ms) => this.hurry(ms),
      later: (ms, fn) => {
        const mini = this.mini;
        this.later(ms, () => {
          if (this.mini === mini && this.state.ph === DG_PHASE.PUZZLE) fn();
        });
      },
      solved: () => this.puzzleSolved(),
      doom: () => {
        this.hurtParty(Math.max(1, this.state.hp), -1, true);
        if (this.state.ph === DG_PHASE.PUZZLE) this.puzzleExpired();
      },
    };
    return this.miniHost;
  }

  private puzzleSolved(): void {
    const pz = this.state.pz;
    const heal = pz === DG_PUZZLE.STATUE || pz === DG_PUZZLE.WORDLE ? RUN.ROOM_HEAL : 0;
    const gold = pz === DG_PUZZLE.WORDLE ? 1 + RUN.WORDLE_GOLD_SCALE : 1;
    if (this.state.rt !== DG_ROOM.VAULT) return this.grantLoot(DG_LOOT.PUZZLE, heal, gold);
    for (const sid of this.alive()) this.score(sid, RUN.VAULT_SCORE);
    this.grantLoot(DG_LOOT.VAULT, heal, gold);
  }

  private clearMini(): void {
    this.mini = null;
    const st = this.state;
    st.zt = 0;
    st.zm = 0;
    st.zd = "";
    st.zp = {};
  }

  private startMini(kind: number): boolean {
    const mini = makeMini(kind, this.puzzleHost());
    if (!mini) return false;
    this.clearMini();
    this.state.pz = kind;
    this.state.pg = 0;
    this.mini = mini;
    this.setPhase(DG_PHASE.PUZZLE, PUZZLES.PUZZLE_IDLE_MS);
    if (mini.begin()) return true;
    this.clearMini();
    return false;
  }

  private rollPuzzle(): number {
    const locales = this.puzzleLocales();
    const kinds = Object.keys(PUZZLES.WEIGHTS)
      .map(Number)
      .filter((kind) => {
        if ((PUZZLES.WEIGHTS[kind] ?? 0) <= 0) return false;
        return kind === DG_PUZZLE.WHEEL ? !this.locales.includes("ja") : puzzleReady(kind, locales, this.words);
      });
    return this.rng.weighted(kinds, (kind) => PUZZLES.WEIGHTS[kind] ?? 0) ?? DG_PUZZLE.CHAIN;
  }

  private vaultReady(): boolean {
    return this.depth >= RUN.VAULT_MIN_DEPTH && wordleReady(this.words, this.puzzleLocales());
  }

  private beginVault(): void {
    if (this.startMini(DG_PUZZLE.WORDLE)) return;
    this.state.rt = DG_ROOM.PUZZLE;
    this.beginPuzzle();
  }

  private puzzlePoints(sid: string): void {
    this.score(sid, RUN.PUZZLE_WORD_SCORE);
    this.market.earn(puzzleGold());
  }

  private beginPuzzle(): void {
    const kind = this.rollPuzzle();
    if ((kind === DG_PUZZLE.TORCH || kind === DG_PUZZLE.STATUE) && this.startMini(kind)) return;
    this.chestAt = this.elapsed + RUN.CHEST_RISE_MS;
    if (kind === DG_PUZZLE.WHEEL && this.startMini(kind)) return;
    this.startMini(kind === DG_PUZZLE.SEALED ? DG_PUZZLE.SEALED : DG_PUZZLE.CHAIN);
  }

  private puzzleExpired(): void {
    this.mini?.expire();
    this.state.ch = DG_CHEST.EMPTY;
    this.setPhase(DG_PHASE.LOOT, RUN.CLEAR_MS);
  }

  private hypoReady(): boolean {
    if (this.depth < RUN.HYPO_MIN_DEPTH || this.locales.length === 0) return false;
    return this.locales.every((locale) => hypoSupported(this.words, locale, (s) => this.remaining(locale, s)));
  }

  private shrineChance(): number {
    const chance = this.fixedShrineChance ?? this.partyShrineChance();
    return Number.isFinite(chance) ? Math.max(0, Math.min(1, chance)) : 0;
  }

  private partyShrineChance(): number {
    const party = this.partySize();
    if (party === 1) return RUN.SOLO_SHRINE_CHANCE;
    return RUN.SHRINE_CHANCE + Math.max(0, RUN.SHRINE_CHANCE_PER_PLAYER) * (party - 2);
  }

  private rollDoors(): number[] {
    const fixed = dgFixedRoom(this.state.lv + 1);
    if (fixed >= 0) return [fixed];
    const depth = this.depth;
    const twist = this.twist;
    const weights: Record<number, number> = {
      [DG_ROOM.COMBAT]: DOOR_WEIGHTS.COMBAT,
      [DG_ROOM.ELITE]: depth >= DOOR_WEIGHTS.ELITE_DEPTH ? DOOR_WEIGHTS.ELITE * (twist === DG_TWIST.ELITE ? ACTS.ELITE_DOOR_SCALE : 1) : 0,
      [DG_ROOM.TREASURE]: DOOR_WEIGHTS.TREASURE,
      [DG_ROOM.PUZZLE]: DOOR_WEIGHTS.PUZZLE,
      [DG_ROOM.VAULT]: this.vaultReady() ? RUN.VAULT_DOOR_WEIGHT : 0,
      [DG_ROOM.HYPO]: this.hypoReady() ? RUN.HYPO_DOOR_WEIGHT * (twist === DG_TWIST.HYPO ? ACTS.HYPO_DOOR_SCALE : 1) : 0,
    };
    const count = dgDoorCount(this.state.lv);
    const options = Object.keys(weights).map(Number);
    const doors: number[] = [];
    while (doors.length < count) {
      const fresh = options.filter((o) => (weights[o] ?? 0) > 0 && (o === DG_ROOM.COMBAT || !doors.includes(o)));
      if (fresh.length === 0) break;
      const pick = this.rng.weighted(fresh, (o) => weights[o] ?? 0);
      if (pick === null) break;
      doors.push(pick);
    }
    if (doors.length > 0 && !this.lastShrine && this.rng.chance(this.shrineChance())) doors[this.rng.int(0, doors.length - 1)] = DG_ROOM.SHRINE;
    return this.rng.shuffle(doors);
  }

  private openVote(): void {
    const st = this.state;
    st.ch = st.ch === DG_CHEST.OPEN || st.ch === DG_CHEST.EMPTY ? st.ch : DG_CHEST.NONE;
    const doors = this.rollDoors();
    this.doorTruth = doors;
    st.dr = this.hideDoors(doors).join("");
    st.vt = {};
    st.pk = DG_NO_PICK;
    this.rollDoorRunes(doors.length);
    this.setPhase(DG_PHASE.VOTE, doors.length === 1 ? RUN.SINGLE_DOOR_MS : RUN.VOTE_MS);
  }

  private hideDoors(doors: readonly number[]): number[] {
    if (doors.length <= 1) return doors.slice();
    const weights = this.twist === DG_TWIST.FOG ? ACTS.FOG_SHOWN_WEIGHTS : RUN.DOOR_SHOWN_WEIGHTS;
    const counts = weights.map((_, n) => n).filter((n) => n <= doors.length && (weights[n] ?? 0) > 0);
    const visible = this.rng.weighted(counts, (n) => weights[n] ?? 0) ?? 1;
    const open = doors.map((_, i) => i).filter((i) => doors[i] !== DG_ROOM.TREASURE);
    const keep = new Set(this.rng.shuffle(open).slice(0, visible));
    return doors.map((door, i) => (keep.has(i) ? door : DG_ROOM.HIDDEN));
  }

  private rollDoorRunes(count: number): void {
    this.doorRunes.clear();
    this.state.dp = {};
    for (const locale of this.locales) {
      const src = this.source(locale);
      const runes: Rune[] = [];
      for (let i = 0; i < RUN.DOOR_ROLL_TRIES && runes.length < count; i++) {
        const rune = rollRuneOrFallback(DG_RUNE.CONTAINS, 0, src);
        if (!runes.some((r) => r.a.includes(rune.a) || rune.a.includes(r.a))) runes.push(rune);
      }
      while (runes.length < count) runes.push(rollRuneOrFallback(DG_RUNE.CONTAINS, 0, src));
      this.doorRunes.set(locale, runes);
      this.state.dp[locale] = runes.map((r) => r.a).join(DG_SEP);
    }
  }

  private allVoted(): boolean {
    const alive = this.alive();
    return alive.length > 0 && alive.every((sid) => this.state.vt[sid] !== undefined);
  }

  vote(sid: string, door: number): void {
    if (this.state.ph !== DG_PHASE.VOTE) return;
    if (!Number.isInteger(door) || door < 0 || door >= this.doorTruth.length) return;
    if (!this.alive().includes(sid)) return;
    this.state.vt[sid] = door;
    if (this.allVoted()) this.phaseMs = Math.min(this.phaseMs, RUN.ALL_VOTED_MS);
  }

  private closeVote(): void {
    const tally = new Array<number>(this.doorTruth.length).fill(0);
    for (const door of Object.values(this.state.vt)) if (door < tally.length) tally[door] = (tally[door] ?? 0) + 1;
    const top = Math.max(...tally);
    const leaders = tally.flatMap((n, i) => (n === top ? [i] : []));
    this.state.pk = top === 0 ? this.rng.int(0, this.doorTruth.length - 1) : this.rng.pick(leaders);
    this.setPhase(DG_PHASE.WALK, RUN.WALK_MS);
  }

  private walkThrough(): void {
    const chosen = this.state.pk < this.doorTruth.length ? this.state.pk : 0;
    const type = this.doorTruth[chosen] ?? DG_ROOM.COMBAT;
    this.setLevel(this.state.lv + 1);
    this.enterRoom(type);
  }

  private descend(): void {
    this.refreshLocales();
    this.setLevel(this.state.lv + 1);
    this.enterRoom(DG_ROOM.COMBAT);
    this.heal(ACTS.ACT_HEAL * RUN.BOSS_HEAL_SCALE);
  }
}
