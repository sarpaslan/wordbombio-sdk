import { PUZZLES } from "../tuning.js";
import type { PickAsk, WordCheck, WordSource } from "../words/source.js";
import { COMBINING_MARK, LETTERS_ONLY, letterCount, plainWord, shortScript, uniqueLetters } from "./letters.js";
import type { DungeonRng } from "./rng.js";
import { chainLetter, chainStart, maskReveal, prefixAsk, rollRuneOrFallback, sealedRune, type Rune, type RuneSource } from "./runes.js";
import { DG_LEN_SEP, DG_PUZZLE, DG_RUNE, DG_RUNE_SEP, DG_SEP, DG_WORDLE_LETTERS, DG_WORDLE_TRIES, dgTorchLength, dgTorchStart } from "./shared.js";
import { size, type DungeonState } from "./state.js";

export type PuzzleVerdict = "wrong" | "free" | "dict";

export const WORDLE_ASK: PickAsk = { wordle: true };

export interface PuzzleHost {
  readonly state: DungeonState;
  readonly rng: DungeonRng;
  readonly lock: SealedLock;
  readonly words: WordSource;
  depth(): number;
  locales(): string[];
  roomLocales(): string[];
  source(locale: string): RuneSource;
  alive(): string[];
  localeOf(sid: string): string;
  wordPoints(sid: string): void;
  lockPoints(sid: string): void;
  hold(ms: number): void;
  holdAtLeast(ms: number): void;
  hurry(ms: number): void;
  later(ms: number, run: () => void): void;
  solved(): void;
  doom(): void;
}

export interface MiniPuzzle {
  begin(): boolean;
  tick(dt: number): void;
  verdict(sid: string, check: WordCheck, locale: string): PuzzleVerdict;
  word(sid: string, check: WordCheck, locale: string): void;
  solution?(locale: string): string | null;
  expire(): void;
}

export class SealedLock {
  private readonly runes = new Map<string, Rune>();
  private revealMs = 0;
  private everyMs = 0;

  constructor(
    private readonly state: DungeonState,
    private readonly rng: DungeonRng,
    private readonly scale: () => number,
  ) {}

  seal(locales: readonly string[], source: (locale: string) => RuneSource, difficulty: number, everyMs: number): boolean {
    this.runes.clear();
    for (const locale of locales) {
      const rune = sealedRune(source(locale), difficulty);
      if (!rune) continue;
      this.runes.set(locale, rune);
      this.state.lk[locale] = rune.b;
    }
    this.revealMs = everyMs;
    this.everyMs = everyMs;
    return this.runes.size > 0;
  }

  word(locale: string): string | null {
    return this.runes.get(locale)?.a ?? null;
  }

  open(): void {
    for (const [locale, rune] of this.runes) this.state.lk[locale] = rune.a;
  }

  clear(): void {
    this.runes.clear();
  }

  tick(dt: number): boolean {
    if (this.runes.size === 0) return false;
    this.revealMs -= dt;
    if (this.revealMs > 0) return false;
    this.revealMs = this.everyMs * this.scale();
    let more = false;
    for (const [locale, rune] of this.runes) {
      if (!maskReveal(rune, this.rng, 1)) continue;
      this.state.lk[locale] = rune.b;
      more = true;
    }
    return !more;
  }
}

class PuzzleClock {
  private shown = -1;

  constructor(private readonly state: DungeonState) {}

  set(left: number, len: number): void {
    const max = len > 0 ? Math.max(1, Math.min(65000, Math.round(len / 100))) : 0;
    if (max !== this.state.zm) {
      this.state.zm = max;
      this.shown = -2;
    }
    const second = max > 0 ? Math.max(0, Math.ceil(left / 1000)) : -1;
    if (second === this.shown) return;
    this.shown = second;
    this.state.zt = max > 0 ? Math.max(0, Math.min(65000, Math.round(left / 100))) : 0;
  }

  off(): void {
    this.set(0, 0);
  }
}

export function torchCount(depth: number): number {
  return Math.max(PUZZLES.TORCH_MIN, Math.min(PUZZLES.TORCH_MAX, PUZZLES.TORCH_MIN + Math.floor(Math.max(0, depth) * PUZZLES.TORCH_PER_DEPTH)));
}

export function prefixSize(level: number, locale: string): number {
  const tier = PUZZLES.PREFIX_TIERS.findIndex((last) => level <= last);
  const size = tier < 0 ? PUZZLES.PREFIX_TIERS.length + 1 : tier + 1;
  return shortScript(locale) ? Math.min(PUZZLES.SCRIPT_PREFIX_MAX, size) : size;
}

function prefixMinLetters(prefix: string, locale: string, min: number): number {
  return Math.max(min, letterCount(prefix, locale) + 1);
}

function plainTorchRow(words: WordSource, locale: string, count: number, size: number, rng: DungeonRng): string[] | null {
  const starts = words
    .syllables(locale, prefixAsk(size))
    .filter((e) => e.count >= PUZZLES.TORCH_WORDS && LETTERS_ONLY.test(e.syllable))
    .map((e) => e.syllable);
  return starts.length >= count ? rng.shuffle(starts).slice(0, count) : null;
}

function exactTorchRow(words: WordSource, locale: string, count: number, size: number, rng: DungeonRng): string[] | null {
  const length: [number, number] = [Math.max(PUZZLES.TORCH_MIN_LETTERS, size + 1), PUZZLES.TORCH_EXACT_MAX];
  const seen = new Set<string>();
  const entries: string[] = [];
  for (const entry of words.exactStarts(locale, { size, length, need: PUZZLES.TORCH_EXACT_WORDS })) {
    const start = dgTorchStart(entry);
    const n = dgTorchLength(entry);
    if (seen.has(start) || n < prefixMinLetters(start, locale, PUZZLES.TORCH_MIN_LETTERS) || n > PUZZLES.TORCH_EXACT_MAX) continue;
    seen.add(start);
    entries.push(`${start}${DG_LEN_SEP}${n}`);
  }
  return entries.length >= count ? rng.shuffle(entries).slice(0, count) : null;
}

export function torchRow(words: WordSource, locale: string, count: number, rng: DungeonRng, size = 1, exact = false): string[] | null {
  for (const strict of exact ? [true, false] : [false]) {
    for (let n = size; n >= 1; n--) {
      const row = strict ? exactTorchRow(words, locale, count, n, rng) : plainTorchRow(words, locale, count, n, rng);
      if (row) return row;
    }
  }
  return null;
}

export function statueCategories(words: WordSource, locales: readonly string[]): string[] {
  if (locales.length === 0) return [];
  const sized = locales.map((locale) => new Map((words.info(locale)?.categories ?? []).map((c) => [c.id, c.size])));
  const [first = new Map<string, number>()] = sized;
  return [...first.keys()].filter((id) => sized.every((sizes) => (sizes.get(id) ?? 0) >= PUZZLES.STATUE_WORDS));
}

export function wordleScore(guess: string, answer: string): string {
  const g = Array.from(guess);
  const a = Array.from(answer);
  const out = new Array<string>(g.length).fill("0");
  const used = new Array<boolean>(a.length).fill(false);
  for (let i = 0; i < g.length; i++) {
    if (g[i] !== a[i]) continue;
    out[i] = "2";
    used[i] = true;
  }
  for (let i = 0; i < g.length; i++) {
    if (out[i] === "2") continue;
    for (let j = 0; j < a.length; j++) {
      if (used[j] || g[i] !== a[j]) continue;
      out[i] = "1";
      used[j] = true;
      break;
    }
  }
  return out.join("");
}

function wordleFits(word: string, locale: string): boolean {
  return plainWord(word) && Array.from(word).length === DG_WORDLE_LETTERS && letterCount(word, locale) === DG_WORDLE_LETTERS;
}

export function wordleReady(words: WordSource, locales: readonly string[]): boolean {
  const [locale] = locales;
  return locales.length === 1 && !!locale && words.stocked(locale, WORDLE_ASK);
}

export function puzzleReady(kind: number, locales: readonly string[], words: WordSource): boolean {
  switch (kind) {
    case DG_PUZZLE.STATUE:
      return statueCategories(words, locales).length >= PUZZLES.STATUES;
    case DG_PUZZLE.WORDLE:
      return wordleReady(words, locales);
    default:
      return locales.length > 0;
  }
}

function partySize(host: PuzzleHost): number {
  return Math.max(1, host.alive().length);
}

export function wheelWords(level: number, party: number): number {
  const base = Math.min(PUZZLES.WHEEL_WORDS_MAX, PUZZLES.WHEEL_WORDS + Math.floor(Math.max(0, level) / PUZZLES.WHEEL_LEVEL_STEP));
  return Math.min(255, base + PUZZLES.WHEEL_PER_PLAYER * Math.max(1, party));
}

export function chainWords(level: number, party: number): number {
  return Math.min(255, PUZZLES.CHAIN_WORDS + Math.floor(Math.max(0, level) / PUZZLES.CHAIN_LEVEL_STEP) + PUZZLES.CHAIN_PER_PLAYER * Math.max(1, party));
}

abstract class LockPuzzle implements MiniPuzzle {
  constructor(protected readonly host: PuzzleHost) {}

  abstract begin(): boolean;
  abstract verdict(sid: string, check: WordCheck, locale: string): PuzzleVerdict;

  protected goal(): number {
    return 0;
  }

  tick(_dt: number): void {
    const goal = this.goal();
    if (goal <= 0) return;
    const st = this.host.state;
    st.pn = goal;
    if (st.pg >= st.pn) this.host.solved();
  }

  word(sid: string, check: WordCheck, locale: string): void {
    const st = this.host.state;
    this.host.wordPoints(sid);
    st.pg = Math.min(255, st.pg + 1);
    this.opened(check.word, locale);
    if (st.pg >= st.pn) return this.host.solved();
    this.host.hold(PUZZLES.PUZZLE_IDLE_MS);
  }

  protected opened(_word: string, _locale: string): void {}

  expire(): void {}
}

class WheelPuzzle extends LockPuzzle {
  begin(): boolean {
    const st = this.host.state;
    st.lk = {};
    const ask: PickAsk = { uniqueLetters: PUZZLES.WHEEL_LETTERS, common: true, plain: true };
    const fits = (word: string) => !COMBINING_MARK.test(word) && uniqueLetters(word).length === PUZZLES.WHEEL_LETTERS;
    for (const locale of this.host.roomLocales()) {
      const word = this.host.words.pick(locale, ask, this.host.rng, fits);
      if (!word) return false;
      st.lk[locale] = this.host.rng.shuffle(uniqueLetters(word)).join("");
    }
    if (size(st.lk) === 0) return false;
    st.pn = this.goal();
    return true;
  }

  protected override goal(): number {
    return wheelWords(this.host.state.lv, partySize(this.host));
  }

  verdict(_sid: string, check: WordCheck, locale: string): PuzzleVerdict {
    const letters = this.host.state.lk[locale];
    if (!letters || letterCount(check.word, locale) < PUZZLES.WHEEL_MIN_LETTERS) return "wrong";
    for (const ch of check.word) if (!letters.includes(ch)) return "wrong";
    return "dict";
  }
}

class ChainPuzzle extends LockPuzzle {
  begin(): boolean {
    const st = this.host.state;
    st.lk = {};
    for (const locale of this.host.roomLocales()) {
      const source = this.host.source(locale);
      st.lk[locale] = chainStart(source, this.size(locale)) ?? rollRuneOrFallback(DG_RUNE.CHAIN, this.host.depth(), source).a;
    }
    st.pn = this.goal();
    return true;
  }

  protected override goal(): number {
    return chainWords(this.host.state.lv, partySize(this.host));
  }

  private size(locale: string): number {
    return prefixSize(this.host.state.lv, locale);
  }

  private start(locale: string): string {
    return this.host.state.lk[locale] ?? "";
  }

  verdict(_sid: string, check: WordCheck, locale: string): PuzzleVerdict {
    const start = this.start(locale);
    if (!start || !check.word.startsWith(start)) return "wrong";
    return letterCount(check.word, locale) >= prefixMinLetters(start, locale, PUZZLES.CHAIN_MIN_LETTERS) ? "dict" : "wrong";
  }

  protected override opened(word: string, locale: string): void {
    const next = chainLetter(this.host.words, locale, word, this.size(locale));
    if (next) this.host.state.lk[locale] = next;
  }
}

class SealedPuzzle extends LockPuzzle {
  begin(): boolean {
    const host = this.host;
    const sealed = host.lock.seal(host.roomLocales(), (locale) => host.source(locale), host.depth() + 1, PUZZLES.SEALED_REVEAL_MS);
    host.state.pn = 1;
    host.hold(sealed ? Infinity : 1000);
    return true;
  }

  override tick(dt: number): void {
    if (this.host.lock.tick(dt)) this.host.hurry(PUZZLES.REVEALED_GRACE_MS);
  }

  verdict(_sid: string, check: WordCheck, locale: string): PuzzleVerdict {
    return check.word === this.host.lock.word(locale) ? "free" : "wrong";
  }

  solution(locale: string): string | null {
    return this.host.lock.word(locale);
  }

  protected override opened(): void {
    this.host.lock.open();
  }

  override expire(): void {
    this.host.lock.open();
  }
}

class TorchPuzzle implements MiniPuzzle {
  private readonly rows = new Map<string, string[]>();
  private readonly tried = new Set<string>();
  private readonly clock: PuzzleClock;
  private count = 0;
  private exact = false;
  private burn = 0;
  private burnLen = 0;
  private burnt = false;

  constructor(private readonly host: PuzzleHost) {
    this.clock = new PuzzleClock(host.state);
  }

  begin(): boolean {
    const st = this.host.state;
    this.count = torchCount(this.host.depth());
    this.exact = st.lv >= PUZZLES.TORCH_EXACT_FROM && this.host.rng.chance(PUZZLES.TORCH_EXACT_CHANCE);
    this.rows.clear();
    this.tried.clear();
    st.lk = {};
    for (const locale of this.host.locales()) if (!this.addRow(locale)) return false;
    if (this.rows.size === 0) return false;
    st.pn = this.count;
    st.pg = 0;
    this.burnLen = 0;
    this.burnt = false;
    this.clock.off();
    this.host.hold(PUZZLES.TORCH_IDLE_MS);
    return true;
  }

  private addRow(locale: string): boolean {
    this.tried.add(locale);
    const size = Math.min(PUZZLES.TORCH_PREFIX_MAX, prefixSize(this.host.state.lv, locale));
    const row = torchRow(this.host.words, locale, this.count, this.host.rng, size, this.exact);
    if (!row) return false;
    this.rows.set(locale, row);
    this.host.state.lk[locale] = row.join(DG_SEP);
    return true;
  }

  private next(locale: string): string {
    return this.rows.get(locale)?.[this.host.state.pg] ?? "";
  }

  private burnMs(): number {
    const ms = Math.max(PUZZLES.BURN_MIN_MS, PUZZLES.BURN_MS - this.host.depth() * PUZZLES.BURN_PER_DEPTH_MS);
    return Math.round(ms * (this.host.alive().length <= 1 ? PUZZLES.BURN_SOLO_SCALE : 1));
  }

  tick(dt: number): void {
    const st = this.host.state;
    for (const sid of this.host.alive()) {
      const locale = this.host.localeOf(sid);
      if (!this.tried.has(locale)) this.addRow(locale);
    }
    if (st.pg <= 0 || st.pg >= st.pn || this.burnLen <= 0) return;
    this.burn -= dt;
    if (this.burn > 0) {
      this.clock.set(this.burn, this.burnLen);
      return;
    }
    st.pg = 0;
    this.burnLen = 0;
    this.burnt = true;
    this.clock.off();
  }

  verdict(_sid: string, check: WordCheck, locale: string): PuzzleVerdict {
    const entry = this.next(locale);
    const start = dgTorchStart(entry);
    if (!start || !check.word.startsWith(start)) return "wrong";
    const letters = letterCount(check.word, locale);
    const exact = dgTorchLength(entry);
    if (exact > 0) return letters === exact ? "dict" : "wrong";
    return letters >= prefixMinLetters(start, locale, PUZZLES.TORCH_MIN_LETTERS) ? "dict" : "wrong";
  }

  word(sid: string): void {
    const st = this.host.state;
    st.pg = Math.min(255, st.pg + 1);
    this.host.wordPoints(sid);
    if (st.pg >= st.pn) {
      this.burnLen = 0;
      this.clock.off();
      this.host.solved();
      return;
    }
    this.burnLen = this.burnMs();
    this.burn = this.burnLen;
    if (!this.burnt) this.host.hold(PUZZLES.TORCH_IDLE_MS);
    this.host.holdAtLeast(this.burnLen);
    this.clock.set(this.burn, this.burnLen);
  }

  expire(): void {
    this.burnLen = 0;
    this.clock.off();
  }
}

class StatuePuzzle implements MiniPuzzle {
  private names: string[] = [];
  private by: string[] = [];

  constructor(private readonly host: PuzzleHost) {}

  begin(): boolean {
    const st = this.host.state;
    const pool = statueCategories(this.host.words, this.host.locales());
    if (pool.length < PUZZLES.STATUES) return false;
    this.names = this.host.rng.shuffle(pool.slice()).slice(0, PUZZLES.STATUES);
    this.by = this.names.map(() => "");
    st.lk = {};
    st.pn = this.names.length;
    st.pg = 0;
    this.publish();
    this.host.hold(PUZZLES.STATUE_IDLE_MS);
    return true;
  }

  private publish(): void {
    this.host.state.zd = this.names.map((name, i) => `${name}${DG_RUNE_SEP}${this.by[i] ?? ""}`).join(DG_SEP);
  }

  private match(check: WordCheck): number {
    return this.names.findIndex((name, i) => !this.by[i] && check.categories.includes(name));
  }

  tick(): void {}

  verdict(_sid: string, check: WordCheck): PuzzleVerdict {
    return this.match(check) >= 0 ? "dict" : "wrong";
  }

  word(sid: string, check: WordCheck): void {
    const at = this.match(check);
    if (at < 0) return;
    const st = this.host.state;
    this.by[at] = sid;
    st.pg = Math.min(255, st.pg + 1);
    this.publish();
    this.host.wordPoints(sid);
    this.host.hold(PUZZLES.STATUE_IDLE_MS);
    if (st.pg >= st.pn) this.host.solved();
  }

  expire(): void {}
}

class WordlePuzzle implements MiniPuzzle {
  private readonly clock: PuzzleClock;
  private locale = "";
  private answer = "";
  private rows: string[] = [];
  private readonly played = new Set<string>();
  private readonly order = new Map<string, number>();
  private seq = 0;
  private window = 0;
  private idle = 0;
  private closing = false;

  constructor(private readonly host: PuzzleHost) {
    this.clock = new PuzzleClock(host.state);
  }

  solution(locale: string): string | null {
    return locale === this.locale && this.answer ? this.answer : null;
  }

  begin(): boolean {
    const locales = this.host.locales();
    const [locale] = locales;
    if (!locale || !wordleReady(this.host.words, locales)) return false;
    const answer = this.host.words.pick(locale, WORDLE_ASK, this.host.rng, (w) => wordleFits(w, locale));
    if (!answer) return false;
    const st = this.host.state;
    this.locale = locale;
    this.answer = answer;
    this.rows = [];
    this.played.clear();
    this.order.clear();
    this.seq = 0;
    this.window = 0;
    this.idle = 0;
    this.closing = false;
    st.lk = {};
    st.zp = {};
    st.zd = "";
    st.pn = DG_WORDLE_TRIES;
    st.pg = 0;
    this.clock.off();
    this.host.hold(PUZZLES.WORDLE_IDLE_MS);
    return true;
  }

  private voters(): string[] {
    return this.host.alive().filter((sid) => this.host.localeOf(sid) === this.locale);
  }

  private prune(voters: readonly string[]): void {
    const zp = this.host.state.zp;
    for (const sid of Object.keys(zp)) if (!voters.includes(sid)) delete zp[sid];
  }

  private lead(voters: readonly string[]): { word: string; count: number; proposed: number } {
    const zp = this.host.state.zp;
    const counts = new Map<string, number>();
    let proposed = 0;
    for (const sid of voters) {
      const word = zp[sid];
      if (!word) continue;
      proposed++;
      counts.set(word, (counts.get(word) ?? 0) + 1);
    }
    let word = "";
    let count = 0;
    for (const [w, n] of counts) {
      if (n > count || (n === count && (this.order.get(w) ?? 0) < (this.order.get(word) ?? 0))) {
        word = w;
        count = n;
      }
    }
    return { word, count, proposed };
  }

  private resolve(voters: readonly string[], timeUp: boolean): void {
    const { word, count, proposed } = this.lead(voters);
    if (!word) return;
    if (count * 2 > voters.length || proposed >= voters.length || timeUp) {
      const zp = this.host.state.zp;
      this.play(
        word,
        voters.filter((sid) => zp[sid] === word),
      );
    }
  }

  private rest(): void {
    this.window = 0;
    if (this.rows.length === 0) {
      this.clock.off();
      this.host.hold(PUZZLES.WORDLE_IDLE_MS);
      return;
    }
    this.idle = PUZZLES.WORDLE_TRY_MS;
    this.clock.set(this.idle, this.idle);
  }

  tick(dt: number): void {
    if (this.closing) return;
    const voters = this.voters();
    this.prune(voters);
    if (this.window > 0) {
      if (size(this.host.state.zp) === 0) return this.rest();
      this.window -= dt;
      if (this.window <= 0) {
        this.window = 0;
        return this.resolve(voters, true);
      }
      this.clock.set(this.window, PUZZLES.WORDLE_VOTE_MS);
      return this.resolve(voters, false);
    }
    if (this.rows.length === 0) return;
    this.idle -= dt;
    if (this.idle <= 0) return this.play("", []);
    this.clock.set(this.idle, PUZZLES.WORDLE_TRY_MS);
  }

  verdict(sid: string, check: WordCheck, locale: string): PuzzleVerdict {
    if (this.closing || locale !== this.locale) return "wrong";
    const key = check.word;
    if (!wordleFits(key, locale)) return "wrong";
    if (this.played.has(key) || this.host.state.zp[sid] === key) return "wrong";
    return check.folded ? "free" : "wrong";
  }

  word(sid: string, check: WordCheck): void {
    if (this.closing) return;
    const key = check.word;
    if (!this.order.has(key)) this.order.set(key, this.seq++);
    this.host.state.zp[sid] = key;
    if (this.window <= 0) {
      this.window = PUZZLES.WORDLE_VOTE_MS;
      this.clock.set(this.window, this.window);
    }
    this.host.hold(Infinity);
    this.resolve(this.voters(), false);
  }

  private play(word: string, backers: readonly string[]): void {
    const st = this.host.state;
    const result = word ? wordleScore(word, this.answer) : "";
    this.rows.push(`${word}${DG_RUNE_SEP}${result}`);
    if (word) this.played.add(word);
    st.zd = this.rows.join(DG_SEP);
    st.pg = Math.min(255, this.rows.length);
    st.zp = {};
    this.order.clear();
    this.seq = 0;
    this.window = 0;
    for (const sid of backers) this.host.wordPoints(sid);
    const solved = !!word && word === this.answer;
    this.host.hold(Infinity);
    if (!solved && this.rows.length < DG_WORDLE_TRIES) {
      this.idle = PUZZLES.WORDLE_TRY_MS;
      this.clock.set(this.idle, this.idle);
      return;
    }
    this.closing = true;
    this.clock.off();
    this.host.later(PUZZLES.WORDLE_REVEAL_MS, () => {
      this.reveal();
      if (!solved) return this.host.doom();
      for (const sid of backers) this.host.lockPoints(sid);
      this.host.solved();
    });
  }

  private reveal(): void {
    if (this.locale) this.host.state.lk[this.locale] = this.answer;
  }

  expire(): void {
    this.closing = true;
    this.clock.off();
    this.reveal();
  }
}

export function makeMini(kind: number, host: PuzzleHost): MiniPuzzle | null {
  switch (kind) {
    case DG_PUZZLE.WHEEL:
      return new WheelPuzzle(host);
    case DG_PUZZLE.CHAIN:
      return new ChainPuzzle(host);
    case DG_PUZZLE.SEALED:
      return new SealedPuzzle(host);
    case DG_PUZZLE.TORCH:
      return new TorchPuzzle(host);
    case DG_PUZZLE.STATUE:
      return new StatuePuzzle(host);
    case DG_PUZZLE.WORDLE:
      return new WordlePuzzle(host);
    default:
      return null;
  }
}
