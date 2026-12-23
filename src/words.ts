import { readFile } from "node:fs/promises";
import { invalid, MODE_OFF_TEXT, refusal, WordBombError } from "./errors.js";
import { upperFor } from "./feed.js";
import type { FeedMatch } from "./prompts.js";
import { reasonOf, requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { list, num, oncePerText, plain, REAL_CLOCK, record, sleep, str, wholeNumber, type GameClock } from "./util.js";

export type PromptMatch = "contains" | "startsWith" | "endsWith";

export interface CandidateOptions {
  match?: PromptMatch;
  used?: ReadonlySet<string>;
  minLength?: number;
}

export interface PromptFit {
  needle: string;
  test(word: string): boolean;
}

const VIRAMA = 0x94d;
const MARKS = new Set([0x901, 0x902, 0x903, 0x93c, 0x93e, 0x93f, 0x940, 0x941, 0x942, 0x943, 0x947, 0x948, 0x949, 0x94b, 0x94c]);

function aksharas(word: string): number {
  let n = 0;
  for (let i = 1; i <= word.length; i++) {
    const c = word.charCodeAt(i);
    const prev = word.charCodeAt(i - 1);
    if (i < word.length && (MARKS.has(c) || c === VIRAMA || ((c & 0xfc00) === 0xdc00 && (prev & 0xfc00) === 0xd800) || (i > 1 && prev === VIRAMA))) continue;
    n++;
  }
  return n;
}

function letterCount(word: string, language: string): number {
  if (language === "hi") return aksharas(word);
  let n = 0;
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    if ((c & 0xfc00) !== 0xdc00 && (c !== 32 || language !== "vi")) n++;
  }
  return n;
}

function spacelessLength(word: string, language: string): number {
  if (language !== "vi") return word.length;
  let n = word.length;
  for (let i = 0; i < word.length; i++) if (word.charCodeAt(i) === 32) n--;
  return n;
}

const HANGUL = /[\u1100-\u11ff\uac00-\ud7a3]/;
const HANGUL_FILLERS = /[\u115f\u1160]/g;
const promptText = (text: string): string => (HANGUL.test(text) ? text.normalize("NFD").replace(HANGUL_FILLERS, "") : text);

export function promptFit(prompt: string, match: PromptMatch = "contains", minLength = 0, language = ""): PromptFit {
  const hangul = HANGUL.test(prompt);
  if (match !== "contains") {
    const starts = match === "startsWith";
    const part = promptText(prompt);
    const fits = (w: string) => (starts ? w.startsWith(part) : w.endsWith(part));
    return { needle: "", test: (w) => fits(hangul ? promptText(w) : w) && spacelessLength(w, language) >= minLength };
  }
  let body = prompt;
  let length = 0;
  let ban = "";
  const lengthAt = body.lastIndexOf("=");
  if (lengthAt > 0) {
    const value = Number(body.slice(lengthAt + 1));
    if (Number.isInteger(value) && value > 0) {
      length = value;
      body = body.slice(0, lengthAt);
    }
  }
  const banAt = body.lastIndexOf("!");
  if (banAt > 0 && banAt < body.length - 1) {
    ban = body.slice(banAt + 1);
    body = body.slice(0, banAt);
  }
  const parts = body.includes("+") ? body.split("+").filter((part) => part.length > 0) : [body];
  const banned = [...ban];
  let needle = "";
  if (!hangul) for (const part of parts) if (part.length > needle.length) needle = part;
  const written = hangul ? parts.map(promptText) : parts;
  return {
    needle,
    test: (w) => {
      const text = hangul ? promptText(w) : w;
      for (const part of written) if (!text.includes(part)) return false;
      for (const letter of banned) if (w.includes(letter)) return false;
      return spacelessLength(w, language) >= minLength && (!length || letterCount(w, language) === length);
    },
  };
}

export function solves(word: string, prompt: string, match: FeedMatch = "contains"): boolean {
  if (typeof word !== "string") throw invalid("word", "is a string");
  if (typeof prompt !== "string") throw invalid("prompt", "is a string");
  const text = promptText(word);
  const part = promptText(prompt);
  switch (match) {
    case "contains":
      return text.includes(part);
    case "starts":
      return text.startsWith(part);
    case "ends":
      return text.endsWith(part);
  }
  throw invalid("match", 'is "contains", "starts" or "ends"');
}

export class WordList {
  private readonly words = new Set<string>();
  private corpus: string | null = null;

  constructor(
    words: Iterable<string> = [],
    readonly language = "en-US",
  ) {
    for (const w of words) this.add(w);
  }

  static async fromFile(path: string, language = "en-US"): Promise<WordList> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (e) {
      throw new WordBombError("INVALID", `could not read ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return new WordList(text.split(/\r?\n/), language);
  }

  static fromSpec(spec: string, defaultLanguage = "en-US"): Promise<WordList[]> {
    const parts = spec
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    return Promise.all(
      parts.map((part) => {
        const eq = part.indexOf("=");
        return eq > 0 ? WordList.fromFile(part.slice(eq + 1).trim(), part.slice(0, eq).trim()) : WordList.fromFile(part, defaultLanguage);
      }),
    );
  }

  get size(): number {
    return this.words.size;
  }

  normalize(word: string): string {
    return upperFor(word.trim(), this.language);
  }

  add(word: string): boolean {
    const w = this.normalize(word);
    if (w.length < 2 || w.includes("\n") || this.words.has(w)) return false;
    this.words.add(w);
    if (this.corpus !== null) this.corpus += `${w}\n`;
    return true;
  }

  remove(word: string): boolean {
    if (!this.words.delete(this.normalize(word))) return false;
    this.corpus = null;
    return true;
  }

  has(word: string): boolean {
    return this.words.has(this.normalize(word));
  }

  candidates(prompt: string, opts: CandidateOptions = {}): string[] {
    const fit = promptFit(this.normalize(prompt), opts.match, opts.minLength ?? 3, this.language);
    const used = opts.used;
    const out: string[] = [];
    const needle = fit.needle;
    if (!needle || needle.includes("\n")) {
      for (const w of this.words) if (fit.test(w) && !used?.has(w)) out.push(w);
      return out;
    }
    const corpus = (this.corpus ??= `\n${[...this.words].join("\n")}\n`);
    for (let at = corpus.indexOf(needle); at >= 0; ) {
      const end = corpus.indexOf("\n", at + needle.length);
      const w = corpus.slice(corpus.lastIndexOf("\n", at) + 1, end);
      if (fit.test(w) && !used?.has(w)) out.push(w);
      at = corpus.indexOf(needle, end);
    }
    return out;
  }
}

export type WordRange = [min: number, max: number];

export type SyllableKind = "contains" | "starts" | "ends" | "hypo";

export interface SyllableQuery {
  language?: string;
  kind: SyllableKind;
  count?: WordRange;
  difficulty?: WordRange;
  n: number;
  length?: WordRange;
  real?: number;
  disjoint?: boolean;
  common?: boolean;
  exclude?: Iterable<string>;
}

export interface SyllableRoll {
  syllable: string;
  count: number;
}

export type AnchorKind = "ban" | "pair" | "exact";

export interface AnchorQuery<K extends AnchorKind = AnchorKind> {
  language?: string;
  kind: K;
  count: WordRange;
  n: number;
  need?: number;
}

export interface BanAnchor {
  kind: "ban";
  anchor: string;
  count: number;
  table: Record<string, number>;
}

export interface PairAnchor {
  kind: "pair";
  anchor: string;
  count: number;
  table: Array<[syllable: string, shared: number]>;
}

export interface ExactAnchor {
  kind: "exact";
  anchor: string;
  count: number;
  table: Array<[length: number, words: number]>;
}

export type AnchorRoll = BanAnchor | PairAnchor | ExactAnchor;

export interface PickQuery {
  language?: string;
  length?: WordRange;
  common?: boolean;
  plain?: boolean;
  uniqueLetters?: number;
  category?: string;
  wordle?: boolean;
  exclude?: Iterable<string>;
}

export interface CountQuery {
  language?: string;
  edge?: "starts" | "ends";
}

export interface WordsInfo {
  words: number;
  letters: string[];
  hypo: boolean;
  categories: Array<{ id: string; size: number }>;
}

export interface PoolQuery {
  kind?: SyllableKind;
  difficulty?: WordRange;
  count?: WordRange;
  length?: WordRange;
  real?: number;
  common?: boolean;
  size?: number;
}

export interface SyllablePool {
  take(language: string, avoid?: Iterable<string>): SyllableRoll | null;
  ready(language: string): Promise<void>;
  size(language: string): number;
  clear(language?: string): void;
}

export interface Words {
  syllables(query: SyllableQuery): Promise<SyllableRoll[]>;
  anchors<K extends AnchorKind>(query: AnchorQuery<K>): Promise<Array<Extract<AnchorRoll, { kind: K }>>>;
  pick(query?: PickQuery): Promise<string | null>;
  count(pattern: string, query?: CountQuery): Promise<number>;
  info(language?: string): Promise<WordsInfo>;
  pool(query: PoolQuery): SyllablePool;
}

const SYLLABLE_KINDS: readonly SyllableKind[] = ["contains", "starts", "ends", "hypo"];
const ANCHOR_KINDS: readonly AnchorKind[] = ["ban", "pair", "exact"];
const EDGES = ["starts", "ends"] as const;
const PATTERN_MAX = 30;
const FRAGMENT_MAX = 4;
const EXACT_GAP = 2;
const BAN_MAX = 3;
const PATTERN_RULE = `is one part of 1 to ${FRAGMENT_MAX} letters, then optionally ! and 1 to ${BAN_MAX} banned letters, then optionally =N with N from 1 to 99`;
const COUNT_PATTERN = new RegExp(`^([\\p{L}\\p{M}]{1,${FRAGMENT_MAX}})(?:![\\p{L}\\p{M}]{1,${BAN_MAX}})?(?:=([1-9]\\d?))?$`, "u");
const SYLLABLES_EXCLUDE = 200;
const SYLLABLE_TEXT = 16;
const SYLLABLE_LENGTH = 8;
const WORDS_EXCLUDE = 400;
const WORD_MAX = 64;
const LETTERS = 45;
const COUNT_MAX = 10_000_000;
const REAL_MAX = 1000;
const NEED_MAX = 100_000;
const CATEGORY_MAX = 40;
const POOL_SIZE = 32;
const POOL_MIN = 8;
const POOL_MAX = 128;
const POOL_CALL = 32;
const POOL_LEAVE_OUT = POOL_CALL - 1;
const POOL_KNOWN = 400;
const POOL_RECENT = SYLLABLES_EXCLUDE;
const POOL_SHORT_TAKES = POOL_CALL / 2;
const POOL_SPREAD = 8;
const POOL_RECHECK_MS = 90 * 60_000;
const POOL_FORGET_MS = 120 * 60_000;
const POOL_BACKOFF_MS = 1000;
const POOL_BACKOFF_MAX = 30_000;
const DAY_MS = 86_400_000;

const nextDay = (now: number) => (Math.floor(now / DAY_MS) + 1) * DAY_MS;
const waitOf = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.min(value, DAY_MS) : null);
const INFLIGHT_MAX = 2;
const CALLS_SLACK_MS = 100;
const RETRIES = 3;
const RETRY_MS = 500;

function isWhole(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function pair(value: WordRange | undefined): unknown[] {
  return Array.isArray(value) && value.length === 2 ? value : [];
}

function counts(value: WordRange | undefined, what: string): WordRange {
  if (value === undefined) throw invalid(what, "is required");
  const [min, max] = pair(value);
  if (!isWhole(min, 1, COUNT_MAX) || !isWhole(max, 0, COUNT_MAX) || (max !== 0 && max < min)) {
    throw invalid(what, `is [min, max]: min from 1, max at least min, or 0 for no upper bound (at most ${COUNT_MAX})`);
  }
  return [min, max];
}

function lengths(value: WordRange | undefined, what: string, top: number): WordRange | undefined {
  if (value === undefined) return undefined;
  const [min, max] = pair(value);
  if (!isWhole(min, 1, top) || !isWhole(max, 1, top) || min > max) throw invalid(what, `is [min, max], whole numbers from 1 to ${top} with min <= max`);
  return [min, max];
}

function difficulty(value: WordRange | undefined): WordRange | undefined {
  if (value === undefined) return undefined;
  const [min, max] = pair(value);
  if (typeof min !== "number" || typeof max !== "number" || !(min >= 0 && min <= max && max <= 1)) throw invalid("difficulty", "is [min, max], numbers from 0 (the most common syllables) to 1 (the rarest) with min <= max");
  return [min, max];
}

function checkPattern(p: string): void {
  const m = COUNT_PATTERN.exec(p);
  if (!m) throw invalid("pattern", PATTERN_RULE);
  const size = [...(m[1] ?? "")].length;
  if (m[2] !== undefined && Number(m[2]) < size + EXACT_GAP) throw invalid("pattern", `=${m[2]} is too short: N is at least the part's length plus ${EXACT_GAP} (${size + EXACT_GAP})`);
}

function needed<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw invalid(what, "is required");
  return value;
}

function text(value: string | undefined, what: string, language: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw invalid(what, "must be a string");
  const out = upperFor(value.trim(), language);
  if (!out || out.length > PATTERN_MAX) throw invalid(what, `is 1 to ${PATTERN_MAX} characters`);
  return out;
}

function skip(values: Iterable<string> | undefined, max: number, longest: number, language: string): string[] | undefined {
  if (values === undefined) return undefined;
  const out: string[] = [];
  for (const value of values) {
    const entry = typeof value === "string" ? upperFor(value.trim(), language) : "";
    if (entry && entry.length <= longest) out.push(entry);
  }
  return out.length ? out.slice(-max) : undefined;
}

const yes = (value: boolean | undefined) => (value === true ? true : undefined);

export function pickLanguage(language: string | undefined, fallback: string): string {
  if (language === undefined) return fallback;
  if (typeof language !== "string" || !language.trim()) throw invalid("language", "must be a language like en-US");
  return language.trim();
}

export function syllableArgs(query: SyllableQuery, fallback: string): Record<string, unknown> {
  if (!SYLLABLE_KINDS.includes(query.kind)) throw invalid("kind", `is one of ${SYLLABLE_KINDS.join(", ")}`);
  const l = pickLanguage(query.language, fallback);
  const count = query.count === undefined ? undefined : counts(query.count, "count");
  const diff = difficulty(query.difficulty);
  if (!count && !diff) throw invalid("count", "or difficulty is required, or both");
  return {
    l,
    kind: query.kind,
    count,
    diff,
    n: wholeNumber(needed(query.n, "n"), "n", 1, 32),
    len: lengths(query.length, "length", SYLLABLE_LENGTH),
    real: wholeNumber(query.real, "real", 1, REAL_MAX),
    disjoint: yes(query.disjoint),
    common: yes(query.common),
    x: skip(query.exclude, SYLLABLES_EXCLUDE, SYLLABLE_TEXT, l),
  };
}

export function anchorArgs(query: AnchorQuery, fallback: string): Record<string, unknown> {
  if (!ANCHOR_KINDS.includes(query.kind)) throw invalid("kind", `is one of ${ANCHOR_KINDS.join(", ")}`);
  return {
    l: pickLanguage(query.language, fallback),
    kind: query.kind,
    count: counts(query.count, "count"),
    n: wholeNumber(needed(query.n, "n"), "n", 1, 16),
    need: wholeNumber(query.need, "need", 1, NEED_MAX),
  };
}

export function pickArgs(query: PickQuery, fallback: string): Record<string, unknown> {
  const l = pickLanguage(query.language, fallback);
  return {
    l,
    len: lengths(query.length, "length", LETTERS),
    common: yes(query.common),
    plain: yes(query.plain),
    uniq: wholeNumber(query.uniqueLetters, "uniqueLetters", 1, LETTERS),
    cat: query.category === undefined ? undefined : plain(query.category, "category", CATEGORY_MAX),
    wordle: yes(query.wordle),
    x: skip(query.exclude, WORDS_EXCLUDE, WORD_MAX, l),
  };
}

export function countArgs(pattern: string, query: CountQuery, fallback: string): { l: string; p: string; edge: CountQuery["edge"] } {
  const l = pickLanguage(query.language, fallback);
  const p = text(pattern ?? "", "pattern", l) ?? "";
  if (query.edge !== undefined && !EDGES.includes(query.edge)) throw invalid("edge", `is one of ${EDGES.join(", ")}`);
  checkPattern(p);
  return { l, p, edge: query.edge };
}

export function rollsOf(value: unknown): SyllableRoll[] {
  const out: SyllableRoll[] = [];
  for (const entry of list(value)) {
    const e = record(entry);
    const syllable = str(e.s);
    if (syllable) out.push({ syllable, count: num(e.c) });
  }
  return out;
}

export interface SyllableBatch {
  rolls: SyllableRoll[];
  all: boolean;
}

export type PoolWords = Pick<Words, "syllables"> & { syllableBatch?(query: SyllableQuery): Promise<SyllableBatch> };

type LaneMode = "rolling" | "short" | "whole" | "empty";

interface Known {
  roll: SyllableRoll;
  at: number;
}

interface Waiting {
  promise: Promise<void>;
  resolve(): void;
  reject(e: unknown): void;
}

interface PoolCall {
  epoch: number;
  check: boolean;
  exclude: string[];
}

interface PoolLane {
  language: string;
  mode: LaneMode;
  lone: boolean;
  known: Map<string, Known>;
  queue: string[];
  recent: string[];
  handedAt: Map<string, number>;
  handed: number;
  takes: number;
  checkAt: number;
  epoch: number;
  calling: boolean;
  backoff: number;
  retryAt: number;
  timer: (() => void) | null;
  waiting: Waiting | null;
}

const blankLane = () => ({
  mode: "rolling" as LaneMode,
  lone: false,
  known: new Map<string, Known>(),
  queue: [] as string[],
  recent: [] as string[],
  handedAt: new Map<string, number>(),
  handed: 0,
  takes: 0,
  checkAt: 0,
  backoff: 0,
  retryAt: 0,
  timer: null,
});

export class RollPool implements SyllablePool {
  private readonly lanes = new Map<string, PoolLane>();
  private readonly firstTime = oncePerText();
  private stopUntil = 0;
  private stopError: WordBombError | null = null;
  private latest = Number.NEGATIVE_INFINITY;
  private skew = 0;

  constructor(
    private readonly words: PoolWords,
    private readonly query: Omit<SyllableQuery, "language" | "n" | "exclude">,
    private readonly low: number,
    private readonly failed: (e: unknown) => void,
    private readonly clock: PoolClock,
    private readonly random: () => number,
  ) {}

  take(language: string, avoid?: Iterable<string>): SyllableRoll | null {
    const lane = this.lane(language);
    const skipped: ReadonlySet<string> = avoid === undefined ? new Set() : avoid instanceof Set ? avoid : new Set(avoid);
    const last = lane.recent.at(-1);
    const usable = (syllable: string) => syllable !== last && !skipped.has(syllable);
    const alone = lane.lone && last !== undefined && lane.known.has(last) && !skipped.has(last) ? last : undefined;
    const syllable = lane.queue.find((queued) => usable(queued) && this.spaced(lane, queued, 0)) ?? this.reuse(lane, usable) ?? alone;
    const entry = syllable === undefined ? undefined : lane.known.get(syllable);
    if (entry) this.handOut(lane, entry.roll.syllable);
    lane.takes++;
    this.fill(lane);
    return entry?.roll ?? null;
  }

  async ready(language: string): Promise<void> {
    const lane = this.lane(language);
    if (lane.known.size) return;
    if (!lane.waiting) {
      let resolve = () => {};
      let reject: (e: unknown) => void = () => {};
      const promise = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      lane.waiting = { promise, resolve, reject };
    }
    const { promise } = lane.waiting;
    this.fill(lane);
    return promise;
  }

  size(language: string): number {
    return this.lanes.get(laneKey(language))?.queue.length ?? 0;
  }

  clear(language?: string): void {
    const only = language === undefined ? null : laneKey(language);
    for (const lane of this.lanes.values()) {
      if (only !== null && lane.language !== only) continue;
      lane.timer?.();
      Object.assign(lane, blankLane(), { epoch: lane.epoch + 1 });
      if (lane.waiting) this.fill(lane);
    }
  }

  rearm(): void {
    this.stopUntil = 0;
    this.stopError = null;
    for (const lane of this.lanes.values()) {
      lane.timer?.();
      lane.timer = null;
      lane.backoff = 0;
      lane.retryAt = 0;
      if (lane.mode === "empty") lane.checkAt = 0;
      if (lane.waiting) this.fill(lane);
    }
  }

  private lane(language: string): PoolLane {
    const key = laneKey(language);
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { language: key, epoch: 0, calling: false, waiting: null, ...blankLane() };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  private now(): number {
    const time = this.clock.now() + this.skew;
    if (time < this.latest) this.skew += this.latest - time;
    else this.latest = time;
    return this.latest;
  }

  private handedOut(lane: PoolLane): string[] {
    const first = lane.handed - lane.recent.length;
    return lane.recent.filter((syllable, i) => lane.handedAt.get(syllable) === first + i);
  }

  private handOut(lane: PoolLane, syllable: string): void {
    lane.queue = lane.queue.filter((queued) => queued !== syllable);
    lane.recent.push(syllable);
    lane.handedAt.set(syllable, lane.handed++);
    if (lane.recent.length <= POOL_RECENT) return;
    const out = lane.recent.shift();
    if (out !== undefined && lane.handedAt.get(out) === lane.handed - POOL_RECENT - 1) lane.handedAt.delete(out);
  }

  private spaced(lane: PoolLane, syllable: string, ahead: number): boolean {
    const at = lane.handedAt.get(syllable);
    return at === undefined || lane.handed - at + ahead > POOL_RECENT;
  }

  private reuse(lane: PoolLane, usable: (syllable: string) => boolean): string | undefined {
    let pick: string | undefined;
    let fresh = 0;
    for (const syllable of lane.known.keys()) {
      if (!usable(syllable) || lane.handedAt.has(syllable)) continue;
      fresh++;
      if (this.random() * fresh < 1) pick = syllable;
    }
    if (pick !== undefined) return pick;
    const oldest = this.handedOut(lane).filter((syllable) => lane.known.has(syllable) && usable(syllable));
    return oldest[Math.floor(this.random() * Math.ceil(oldest.length / POOL_SPREAD))];
  }

  private due(lane: PoolLane, now: number): boolean {
    if (!lane.known.size) return lane.waiting !== null || lane.takes > 0;
    if (now >= lane.checkAt) return true;
    if (lane.mode === "whole") return lane.known.size === 1 && lane.takes >= POOL_CALL;
    return lane.queue.length <= this.low && (lane.mode === "rolling" || lane.takes >= (lane.queue.length ? POOL_CALL : POOL_SHORT_TAKES));
  }

  private fill(lane: PoolLane): void {
    const now = this.now();
    if (lane.calling) return;
    if (lane.mode === "empty" && now < lane.checkAt) {
      this.answer(lane, this.nothingFits(lane));
      return;
    }
    if (!this.due(lane, now)) return;
    if (now < this.stopUntil) {
      this.answer(lane, new WordBombError("QUOTA_SPENT", this.stopError?.message ?? "bot.words.pool: the daily syllables quota is spent", this.stopError?.status, this.stopUntil - now));
      return;
    }
    if (now < lane.retryAt) {
      if (lane.waiting && !lane.timer) {
        lane.timer = this.clock.after(lane.retryAt - now, () => {
          lane.timer = null;
          this.fill(lane);
        });
      }
      return;
    }
    const call = lane.known.size && (lane.mode === "whole" || now >= lane.checkAt || (lane.mode === "short" && !lane.queue.length)) ? this.check(lane, now) : this.refill(lane);
    lane.calling = true;
    Promise.resolve()
      .then(() => this.roll({ ...this.query, language: lane.language, n: POOL_CALL, exclude: call.exclude }))
      .then((batch) => this.received(lane, batch, call))
      .catch((e: unknown) => this.missed(lane, e, call));
  }

  private refill(lane: PoolLane): PoolCall {
    const handed = lane.known.size ? this.handedOut(lane) : [];
    const exclude = [...handed.slice(Math.max(0, handed.length - SYLLABLES_EXCLUDE + lane.queue.length)), ...lane.queue];
    return { epoch: lane.epoch, check: false, exclude };
  }

  private check(lane: PoolLane, now: number): PoolCall {
    const known = [...lane.known].sort((a, b) => b[1].at - a[1].at);
    const forgotten = this.handedOut(lane).filter((syllable) => !lane.known.has(syllable));
    const sure = lane.mode === "whole" ? [...known.map(([syllable]) => syllable), ...forgotten] : known.filter(([, entry]) => now - entry.at < POOL_RECHECK_MS).map(([syllable]) => syllable);
    const exclude = sure.slice(0, Math.max(0, Math.min(SYLLABLES_EXCLUDE, known.length + forgotten.length - POOL_LEAVE_OUT)));
    return { epoch: lane.epoch, check: true, exclude };
  }

  private async roll(query: SyllableQuery): Promise<SyllableBatch> {
    if (this.words.syllableBatch) return this.words.syllableBatch(query);
    return { rolls: await this.words.syllables(query), all: false };
  }

  private received(lane: PoolLane, { rolls, all }: SyllableBatch, call: PoolCall): void {
    if (!this.current(lane, call)) return;
    const now = this.now();
    const whole = all && rolls.length < POOL_CALL;
    let added = 0;
    for (const roll of rolls) {
      lane.known.set(roll.syllable, { roll, at: now });
      if (lane.queue.includes(roll.syllable) || !this.spaced(lane, roll.syllable, lane.queue.length)) continue;
      added++;
      lane.queue.push(roll.syllable);
    }
    this.forget(lane, call, rolls, whole, now);
    lane.queue = lane.queue.filter((syllable) => lane.known.has(syllable));
    const short = (call.check ? rolls.length : added) < POOL_CALL;
    const told = whole && !call.exclude.length;
    if (told && !rolls.length) lane.mode = "empty";
    else if (whole) lane.mode = "whole";
    else lane.mode = short ? "short" : "rolling";
    lane.lone = told && rolls.length === 1;
    lane.takes = 0;
    if (!lane.known.size && !call.exclude.length && !told) {
      this.missed(lane, this.nothingFits(lane));
      return;
    }
    lane.backoff = 0;
    lane.retryAt = 0;
    if (lane.mode === "empty") {
      lane.checkAt = now + POOL_RECHECK_MS;
      this.report(lane, this.nothingFits(lane));
      return;
    }
    if (lane.known.size) {
      this.answer(lane, null);
      this.schedule(lane, call.check, whole, now);
    }
    this.fill(lane);
  }

  private forget(lane: PoolLane, call: PoolCall, rolls: readonly SyllableRoll[], whole: boolean, now: number): void {
    const spared = new Set([...call.exclude, ...rolls.map((roll) => roll.syllable)]);
    for (const [syllable, entry] of lane.known) if (!spared.has(syllable) && (whole || now - entry.at >= POOL_FORGET_MS)) lane.known.delete(syllable);
    if (whole) for (const syllable of this.handedOut(lane)) if (!spared.has(syllable)) lane.handedAt.delete(syllable);
    const over = lane.known.size - POOL_KNOWN;
    if (over <= 0) return;
    for (const [syllable] of [...lane.known].sort((a, b) => a[1].at - b[1].at).slice(0, over)) lane.known.delete(syllable);
  }

  private schedule(lane: PoolLane, check: boolean, whole: boolean, now: number): void {
    let oldest = now;
    for (const { at } of lane.known.values()) oldest = Math.min(oldest, at);
    const next = oldest + POOL_RECHECK_MS;
    if (whole && (next <= now || this.handedOut(lane).some((syllable) => !lane.known.has(syllable)))) {
      lane.checkAt = now;
      return;
    }
    if (!check) {
      lane.checkAt = Math.max(lane.checkAt, next);
      return;
    }
    const after = next > now ? next : now + POOL_FORGET_MS - POOL_RECHECK_MS;
    lane.checkAt = now < lane.checkAt ? Math.min(lane.checkAt, after) : after;
  }

  private current(lane: PoolLane, call: PoolCall): boolean {
    lane.calling = false;
    if (call.epoch === lane.epoch) return true;
    this.fill(lane);
    return false;
  }

  private missed(lane: PoolLane, error: unknown, call?: PoolCall): void {
    if (call && !this.current(lane, call)) return;
    let e = error;
    if (error instanceof WordBombError && error.code === "QUOTA_SPENT") {
      const now = this.now();
      const wait = waitOf(error.retryAfterMs) ?? nextDay(now) - now;
      const spent = wait === error.retryAfterMs ? error : new WordBombError("QUOTA_SPENT", error.message, error.status, wait);
      this.stopUntil = now + wait;
      this.stopError = spent;
      e = spent;
    } else {
      lane.backoff = Math.min(lane.backoff ? lane.backoff * 2 : POOL_BACKOFF_MS, POOL_BACKOFF_MAX);
      lane.retryAt = this.now() + lane.backoff;
    }
    this.report(lane, e);
  }

  private nothingFits(lane: PoolLane): WordBombError {
    return new WordBombError("NOT_FOUND", `bot.words.pool: no syllable in ${lane.language} fits the pool's query right now`);
  }

  private report(lane: PoolLane, error: unknown): void {
    if (this.firstTime(error instanceof Error ? error.message : String(error))) this.failed(error);
    this.answer(lane, error);
  }

  private answer(lane: PoolLane, error: unknown): void {
    const waiting = lane.waiting;
    if (!waiting) return;
    lane.waiting = null;
    if (error === null) waiting.resolve();
    else waiting.reject(error);
  }
}

export type PoolClock = Pick<GameClock, "now" | "after">;

function laneKey(language: string): string {
  if (typeof language !== "string" || !language.trim()) throw invalid("language", "must be a language like en-US");
  return language.trim();
}

export function syllablePool(words: PoolWords, query: PoolQuery, failed: (e: unknown) => void, clock: PoolClock = REAL_CLOCK, random: () => number = Math.random): RollPool {
  if (!isPlainQuery(query)) throw invalid("pool", "takes { kind, difficulty, count, length, real, common, size }");
  const size = wholeNumber(query.size, "size", POOL_MIN, POOL_MAX) ?? POOL_SIZE;
  const rolls = { kind: query.kind ?? "contains", count: query.count, difficulty: query.difficulty, length: query.length, real: query.real, common: query.common };
  syllableArgs({ ...rolls, n: 1 }, "en-US");
  return new RollPool(words, rolls, size / 2, failed, clock, random);
}

function isPlainQuery(value: unknown): value is PoolQuery {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function anchorOf(kind: AnchorKind, value: unknown): AnchorRoll | null {
  const a = record(value);
  const anchor = str(a.a);
  if (!anchor) return null;
  const count = num(a.c);
  switch (kind) {
    case "ban":
      return { kind, anchor, count, table: Object.fromEntries(Object.entries(record(a.t)).map(([letter, left]) => [letter, num(left)])) };
    case "pair":
      return { kind, anchor, count, table: list(a.t).map((row) => [str(list(row)[0]), num(list(row)[1])]) };
    case "exact":
      return { kind, anchor, count, table: list(a.t).map((row) => [num(list(row)[0]), num(list(row)[1])]) };
  }
}

interface Lane {
  max: number;
  windowMs: number;
  started: number[];
}

export class WordsClient implements Words {
  private inflight = 0;
  private readonly waiting: Array<{ lane: Lane; go: () => void }> = [];
  private readonly api: Lane = { max: 20, windowMs: 2000, started: [] };
  private readonly counts: Lane = { max: 30, windowMs: 10_000, started: [] };
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly realtime: Realtime | null,
    private readonly session: Session,
    private readonly language: string,
    private readonly failed: (e: unknown) => void,
  ) {}

  async syllables(query: SyllableQuery): Promise<SyllableRoll[]> {
    return (await this.syllableBatch(query)).rolls;
  }

  async syllableBatch(query: SyllableQuery): Promise<SyllableBatch> {
    const r = await this.ask("syllables", syllableArgs(query, this.language));
    if (!Array.isArray(r.r)) throw refusal("am:words", reasonOf(r));
    return { rolls: rollsOf(r.r), all: r.all === true };
  }

  pool(query: PoolQuery): SyllablePool {
    return syllablePool(this, query, this.failed);
  }

  async anchors<K extends AnchorKind>(query: AnchorQuery<K>): Promise<Array<Extract<AnchorRoll, { kind: K }>>> {
    const kind = query.kind;
    const r = await this.ask("anchors", anchorArgs(query, this.language));
    if (!Array.isArray(r.r)) throw refusal("am:words", reasonOf(r));
    const out: Array<Extract<AnchorRoll, { kind: K }>> = [];
    for (const entry of r.r) {
      const anchor = anchorOf(kind, entry);
      if (anchor && isKind(anchor, kind)) out.push(anchor);
    }
    return out;
  }

  async pick(query: PickQuery = {}): Promise<string | null> {
    const r = await this.ask("pick", pickArgs(query, this.language));
    if (!("w" in r)) throw refusal("am:words", reasonOf(r));
    return typeof r.w === "string" && r.w ? r.w : null;
  }

  async count(pattern: string, query: CountQuery = {}): Promise<number> {
    const { l, p, edge } = countArgs(pattern, query, this.language);
    if (!this.session.capabilities.mode) {
      const realtime = requireRealtime(this.realtime);
      return this.paced(this.counts, "count", "it's busy", () => realtime.count({ p, l, e: edge }), () => false);
    }
    const r = await this.ask("count", { l, p, edge });
    if (typeof r.c === "number" && Number.isFinite(r.c)) return r.c;
    throw refusal("am:words", reasonOf(r));
  }

  async info(language?: string): Promise<WordsInfo> {
    const r = await this.ask("info", { l: pickLanguage(language, this.language) });
    if (typeof r.words !== "number") throw refusal("am:words", reasonOf(r));
    const letters = Array.isArray(r.letters) ? r.letters.map((letter) => str(letter)).filter(Boolean) : [...str(r.letters)];
    const categories: WordsInfo["categories"] = [];
    for (const entry of list(r.cats)) {
      const c = record(entry);
      const id = typeof c.id === "number" ? String(c.id) : str(c.id);
      if (id) categories.push({ id, size: num(c.n) });
    }
    return { words: r.words, letters, hypo: r.hypo === true || r.hypo === 1, categories };
  }

  private async ask(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const realtime = requireRealtime(this.realtime);
    if (!(await this.session.allows("mode"))) throw new WordBombError("MODE_OFF", `bot.words.${op} needs Game mode. ${MODE_OFF_TEXT}`);
    const body: Record<string, unknown> = { op };
    for (const [key, value] of Object.entries(args)) if (value !== undefined) body[key] = value;
    const r = await this.paced(
      this.api,
      op,
      "it's busy",
      async () => record(await realtime.request("am:words", body)),
      (reply) => reply.ok === false && reasonOf(reply) === "limited",
    );
    if (r.ok === false && reasonOf(r) === "quota") {
      const now = Date.now();
      throw new WordBombError("QUOTA_SPENT", `bot.words.${op}: the application used today's ${op} quota, it resets at 00:00 UTC`, undefined, waitOf(r.ms) ?? nextDay(now) - now);
    }
    if (r.ok === false) throw refusal("am:words", reasonOf(r));
    return r;
  }

  private async paced<T>(lane: Lane, op: string, why: string, call: () => Promise<T>, refused: (reply: T) => boolean): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await this.slot(lane);
      let reply: { value: T } | null = null;
      try {
        const value = await call();
        if (!refused(value)) reply = { value };
      } catch (e) {
        if (!(e instanceof WordBombError && e.code === "RATE_LIMITED")) throw e;
      } finally {
        this.release();
      }
      if (reply) return reply.value;
      if (attempt >= RETRIES) throw new WordBombError("RATE_LIMITED", `bot.words.${op}: the server kept refusing it: ${why}`);
      await sleep(RETRY_MS * 2 ** attempt);
    }
  }

  private slot(lane: Lane): Promise<void> {
    return new Promise((go) => {
      this.waiting.push({ lane, go });
      this.pump();
    });
  }

  private release(): void {
    this.inflight--;
    this.pump();
  }

  private pump(): void {
    while (this.waiting.length && this.inflight < INFLIGHT_MAX && !this.timer) {
      const next = this.waiting[0];
      if (!next) return;
      const { lane } = next;
      const now = Date.now();
      const span = lane.windowMs + CALLS_SLACK_MS;
      while (lane.started.length && now - (lane.started[0] ?? now) >= span) lane.started.shift();
      if (lane.started.length >= lane.max) {
        this.timer = setTimeout(
          () => {
            this.timer = null;
            this.pump();
          },
          span - (now - (lane.started[0] ?? now)),
        );
        return;
      }
      lane.started.push(now);
      this.inflight++;
      this.waiting.shift();
      next.go();
    }
  }
}

function isKind<K extends AnchorKind>(anchor: AnchorRoll, kind: K): anchor is Extract<AnchorRoll, { kind: K }> {
  return anchor.kind === kind;
}
