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

export function promptFit(prompt: string, match: PromptMatch = "contains", minLength = 0, language = ""): PromptFit {
  if (match !== "contains") {
    const starts = match === "startsWith";
    return { needle: "", test: (w) => (starts ? w.startsWith(prompt) : w.endsWith(prompt)) && spacelessLength(w, language) >= minLength };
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
  for (const part of parts) if (part.length > needle.length) needle = part;
  return {
    needle,
    test: (w) => {
      for (const part of parts) if (!w.includes(part)) return false;
      for (const letter of banned) if (w.includes(letter)) return false;
      return spacelessLength(w, language) >= minLength && (!length || letterCount(w, language) === length);
    },
  };
}

export function solves(word: string, prompt: string, match: FeedMatch = "contains"): boolean {
  if (typeof word !== "string") throw invalid("word", "is a string");
  if (typeof prompt !== "string") throw invalid("prompt", "is a string");
  switch (match) {
    case "contains":
      return word.includes(prompt);
    case "starts":
      return word.startsWith(prompt);
    case "ends":
      return word.endsWith(prompt);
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
const POOL_CHECK = POOL_CALL - 1;
const POOL_KNOWN = 400;
const POOL_RECHECK = 250;
const POOL_SPREAD = 4;
const POOL_STALE_MS = 25 * 60_000;
const POOL_FRESH_MS = 30 * 60_000;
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

interface Known {
  roll: SyllableRoll;
  at: number;
  dealt: number;
}

interface Waiting {
  promise: Promise<void>;
  resolve(): void;
  reject(e: unknown): void;
}

interface PoolCall {
  n: number;
  epoch: number;
  floor: number;
  checking: boolean;
  excluded: ReadonlySet<string>;
}

interface PoolLane {
  language: string;
  known: Map<string, Known>;
  queue: string[];
  last: string;
  dealt: number;
  whole: boolean;
  short: boolean;
  since: number;
  epoch: number;
  busy: boolean;
  backoff: number;
  retryAt: number;
  cancel: (() => void) | null;
  waiting: Waiting | null;
}

export class RollPool implements SyllablePool {
  private readonly lanes = new Map<string, PoolLane>();
  private readonly firstTime = oncePerText();
  private stopUntil = 0;
  private stopError: WordBombError | null = null;

  constructor(
    private readonly words: PoolWords,
    private readonly query: Omit<SyllableQuery, "language" | "n" | "exclude">,
    private readonly capacity: number,
    private readonly failed: (e: unknown) => void,
    private readonly clock: PoolClock,
    private readonly random: () => number,
  ) {}

  take(language: string, avoid?: Iterable<string>): SyllableRoll | null {
    const lane = this.lane(language);
    const skipped: ReadonlySet<string> = avoid === undefined ? new Set() : avoid instanceof Set ? avoid : new Set(avoid);
    this.expire(lane);
    lane.since++;
    const usable = (syllable: string) => syllable !== lane.last && !skipped.has(syllable);
    const only = lane.whole && lane.known.size === 1 && !skipped.has(lane.last) ? lane.last : undefined;
    const syllable = lane.queue.find(usable) ?? this.deal(lane, usable) ?? only;
    const entry = syllable === undefined ? undefined : lane.known.get(syllable);
    if (entry) {
      lane.queue = lane.queue.filter((queued) => queued !== syllable);
      entry.dealt = ++lane.dealt;
      lane.last = entry.roll.syllable;
    }
    this.fill(lane);
    return entry?.roll ?? null;
  }

  async ready(language: string): Promise<void> {
    const lane = this.lane(language);
    this.expire(lane);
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
    return this.lane(language).queue.length;
  }

  clear(language?: string): void {
    const only = language === undefined ? null : this.lane(language);
    for (const lane of this.lanes.values()) {
      if (only && lane !== only) continue;
      lane.known.clear();
      lane.queue = [];
      lane.last = "";
      lane.whole = false;
      lane.short = false;
      lane.since = 0;
      lane.epoch++;
      lane.backoff = 0;
      lane.retryAt = 0;
      lane.cancel?.();
      lane.cancel = null;
      if (lane.waiting) this.fill(lane);
    }
  }

  rearm(): void {
    this.stopUntil = 0;
    this.stopError = null;
    for (const lane of this.lanes.values()) {
      lane.cancel?.();
      lane.cancel = null;
      lane.backoff = 0;
      lane.retryAt = 0;
      if (lane.waiting) this.fill(lane);
    }
  }

  private lane(language: string): PoolLane {
    if (typeof language !== "string" || !language.trim()) throw invalid("language", "must be a language like en-US");
    const key = language.trim();
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { language: key, known: new Map(), queue: [], last: "", dealt: 0, whole: false, short: false, since: 0, epoch: 0, busy: false, backoff: 0, retryAt: 0, cancel: null, waiting: null };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  private deal(lane: PoolLane, usable: (syllable: string) => boolean): string | undefined {
    const free = [...lane.known].filter(([syllable]) => usable(syllable)).sort((a, b) => a[1].dealt - b[1].dealt);
    return free[Math.floor(this.random() * Math.ceil(free.length / POOL_SPREAD))]?.[0];
  }

  private expire(lane: PoolLane): void {
    const old = this.clock.now() - POOL_FRESH_MS;
    let gone = false;
    for (const [syllable, entry] of lane.known) {
      if (entry.at > old) break;
      lane.known.delete(syllable);
      gone = true;
    }
    if (!gone) return;
    lane.queue = lane.queue.filter((syllable) => lane.known.has(syllable));
    lane.whole = false;
  }

  private due(lane: PoolLane): boolean {
    if (!lane.known.size || lane.since >= Math.max(POOL_RECHECK, lane.known.size)) return true;
    if (lane.whole) return this.clock.now() - (lane.known.values().next().value?.at ?? 0) >= POOL_STALE_MS;
    return lane.queue.length <= this.capacity / 2 && (!lane.short || lane.since >= this.capacity / 2);
  }

  private fill(lane: PoolLane): void {
    if (lane.known.size) this.answer(lane, null);
    if (lane.busy || !this.due(lane)) return;
    const now = this.clock.now();
    if (now < this.stopUntil) {
      if (!lane.known.size) this.answer(lane, new WordBombError("QUOTA_SPENT", this.stopError?.message ?? "bot.words.pool: the daily syllables quota is spent", this.stopError?.status, this.stopUntil - now));
      return;
    }
    if (now < lane.retryAt) {
      if (lane.waiting && !lane.cancel) {
        lane.cancel = this.clock.after(lane.retryAt - now, () => {
          lane.cancel = null;
          this.fill(lane);
        });
      }
      return;
    }
    lane.busy = true;
    const checking = lane.whole;
    const n = checking ? POOL_CALL : Math.max(1, Math.min(POOL_CALL, this.capacity - lane.queue.length));
    const recent = this.recent(lane);
    const floor = recent.at(-1)?.[1].dealt ?? lane.dealt + 1;
    const renew = now - POOL_FRESH_MS / 2;
    const exclude = checking ? this.checked(lane) : [...recent.filter(([, entry]) => entry.at > renew).map(([syllable]) => syllable).reverse(), ...lane.queue];
    const call: PoolCall = { n, epoch: lane.epoch, floor, checking, excluded: new Set(exclude) };
    Promise.resolve()
      .then(() => this.roll({ ...this.query, language: lane.language, n, exclude }))
      .then((batch) => this.filled(lane, batch, call))
      .catch((e: unknown) => this.missed(lane, e, call));
  }

  private recent(lane: PoolLane): Array<[string, Known]> {
    const queued = new Set(lane.queue);
    return [...lane.known]
      .filter(([syllable, entry]) => entry.dealt && !queued.has(syllable))
      .sort((a, b) => b[1].dealt - a[1].dealt)
      .slice(0, SYLLABLES_EXCLUDE - lane.queue.length);
  }

  private checked(lane: PoolLane): string[] {
    const room = Math.min(SYLLABLES_EXCLUDE, lane.known.size - POOL_CHECK);
    return room > 0 ? [...lane.known.keys()].slice(-room) : [];
  }

  private async roll(query: SyllableQuery): Promise<SyllableBatch> {
    if (this.words.syllableBatch) return this.words.syllableBatch(query);
    return { rolls: await this.words.syllables(query), all: false };
  }

  private filled(lane: PoolLane, { rolls, all }: SyllableBatch, call: PoolCall): void {
    if (this.stale(lane, call)) return;
    const now = this.clock.now();
    const short = rolls.length < call.n;
    if (all && short) {
      const fits = new Set(rolls.map((roll) => roll.syllable));
      for (const syllable of [...lane.known.keys()]) if (!fits.has(syllable) && !call.excluded.has(syllable)) lane.known.delete(syllable);
    }
    let pushed = false;
    for (const roll of rolls) {
      const before = lane.known.get(roll.syllable);
      lane.known.delete(roll.syllable);
      lane.known.set(roll.syllable, { roll, at: now, dealt: before?.dealt ?? 0 });
      if (call.checking || (before?.dealt ?? 0) >= call.floor || lane.queue.length >= this.capacity || lane.queue.includes(roll.syllable)) continue;
      lane.queue.push(roll.syllable);
      pushed = true;
    }
    for (const syllable of lane.known.keys()) {
      if (lane.known.size <= POOL_KNOWN) break;
      lane.known.delete(syllable);
    }
    lane.queue = lane.queue.filter((syllable) => lane.known.has(syllable));
    lane.since = 0;
    lane.short = short;
    lane.whole = all && short && lane.known.size > 0;
    if (!lane.known.size) {
      this.missed(lane, new WordBombError("NOT_FOUND", `bot.words.pool: no syllable in ${lane.language} fits the pool's query right now`));
      return;
    }
    lane.backoff = 0;
    lane.retryAt = 0;
    this.answer(lane, null);
    if ((pushed && !short) || lane.whole) this.fill(lane);
  }

  private stale(lane: PoolLane, call: PoolCall): boolean {
    lane.busy = false;
    if (call.epoch === lane.epoch) return false;
    this.fill(lane);
    return true;
  }

  private missed(lane: PoolLane, error: unknown, call?: PoolCall): void {
    if (call && this.stale(lane, call)) return;
    let e = error;
    if (error instanceof WordBombError && error.code === "QUOTA_SPENT") {
      const now = this.clock.now();
      const wait = waitOf(error.retryAfterMs) ?? nextDay(now) - now;
      const spent = wait === error.retryAfterMs ? error : new WordBombError("QUOTA_SPENT", error.message, error.status, wait);
      this.stopUntil = now + wait;
      this.stopError = spent;
      e = spent;
    } else {
      lane.backoff = Math.min(lane.backoff ? lane.backoff * 2 : POOL_BACKOFF_MS, POOL_BACKOFF_MAX);
      lane.retryAt = this.clock.now() + lane.backoff;
    }
    if (this.firstTime(e instanceof Error ? e.message : String(e))) this.failed(e);
    this.answer(lane, lane.known.size ? null : e);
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

export function syllablePool(words: PoolWords, query: PoolQuery, failed: (e: unknown) => void, clock: PoolClock = REAL_CLOCK, random: () => number = Math.random): RollPool {
  if (!isPlainQuery(query)) throw invalid("pool", "takes { kind, difficulty, count, length, real, common, size }");
  const size = wholeNumber(query.size, "size", POOL_MIN, POOL_MAX) ?? POOL_SIZE;
  const rolls = { kind: query.kind ?? "contains", count: query.count, difficulty: query.difficulty, length: query.length, real: query.real, common: query.common };
  syllableArgs({ ...rolls, n: 1 }, "en-US");
  return new RollPool(words, rolls, size, failed, clock, random);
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
