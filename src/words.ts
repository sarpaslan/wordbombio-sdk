import { readFile } from "node:fs/promises";
import { invalid, MODE_OFF_TEXT, refusal, WordBombError } from "./errors.js";
import { upperFor } from "./feed.js";
import type { FeedMatch } from "./prompts.js";
import { reasonOf, requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { list, num, plain, record, sleep, str, wholeNumber } from "./util.js";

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
  count: WordRange;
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

export class Words {
  private inflight = 0;
  private readonly waiting: Array<{ lane: Lane; go: () => void }> = [];
  private readonly api: Lane = { max: 20, windowMs: 2000, started: [] };
  private readonly counts: Lane = { max: 30, windowMs: 10_000, started: [] };
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly realtime: Realtime | null,
    private readonly session: Session,
    private readonly language: string,
  ) {}

  async syllables(query: SyllableQuery): Promise<SyllableRoll[]> {
    if (!SYLLABLE_KINDS.includes(query.kind)) throw invalid("kind", `is one of ${SYLLABLE_KINDS.join(", ")}`);
    const l = this.pickLanguage(query.language);
    const r = await this.ask("syllables", {
      l,
      kind: query.kind,
      count: counts(query.count, "count"),
      n: wholeNumber(needed(query.n, "n"), "n", 1, 32),
      len: lengths(query.length, "length", SYLLABLE_LENGTH),
      real: wholeNumber(query.real, "real", 1, REAL_MAX),
      disjoint: yes(query.disjoint),
      common: yes(query.common),
      x: skip(query.exclude, SYLLABLES_EXCLUDE, SYLLABLE_TEXT, l),
    });
    if (!Array.isArray(r.r)) throw refusal("am:words", reasonOf(r));
    const out: SyllableRoll[] = [];
    for (const entry of r.r) {
      const e = record(entry);
      const syllable = str(e.s);
      if (syllable) out.push({ syllable, count: num(e.c) });
    }
    return out;
  }

  async anchors<K extends AnchorKind>(query: AnchorQuery<K>): Promise<Array<Extract<AnchorRoll, { kind: K }>>> {
    const kind = query.kind;
    if (!ANCHOR_KINDS.includes(kind)) throw invalid("kind", `is one of ${ANCHOR_KINDS.join(", ")}`);
    const r = await this.ask("anchors", {
      l: this.pickLanguage(query.language),
      kind,
      count: counts(query.count, "count"),
      n: wholeNumber(needed(query.n, "n"), "n", 1, 16),
      need: wholeNumber(query.need, "need", 1, NEED_MAX),
    });
    if (!Array.isArray(r.r)) throw refusal("am:words", reasonOf(r));
    const out: Array<Extract<AnchorRoll, { kind: K }>> = [];
    for (const entry of r.r) {
      const anchor = anchorOf(kind, entry);
      if (anchor && isKind(anchor, kind)) out.push(anchor);
    }
    return out;
  }

  async pick(query: PickQuery = {}): Promise<string | null> {
    const l = this.pickLanguage(query.language);
    const r = await this.ask("pick", {
      l,
      len: lengths(query.length, "length", LETTERS),
      common: yes(query.common),
      plain: yes(query.plain),
      uniq: wholeNumber(query.uniqueLetters, "uniqueLetters", 1, LETTERS),
      cat: query.category === undefined ? undefined : plain(query.category, "category", CATEGORY_MAX),
      wordle: yes(query.wordle),
      x: skip(query.exclude, WORDS_EXCLUDE, WORD_MAX, l),
    });
    if (!("w" in r)) throw refusal("am:words", reasonOf(r));
    return typeof r.w === "string" && r.w ? r.w : null;
  }

  async count(pattern: string, query: CountQuery = {}): Promise<number> {
    const l = this.pickLanguage(query.language);
    const p = text(pattern ?? "", "pattern", l) ?? "";
    if (query.edge !== undefined && !EDGES.includes(query.edge)) throw invalid("edge", `is one of ${EDGES.join(", ")}`);
    checkPattern(p);
    if (!this.session.capabilities.mode) {
      const realtime = requireRealtime(this.realtime);
      return this.paced(this.counts, "count", "it's busy", () => realtime.count({ p, l, e: query.edge }), () => false);
    }
    const r = await this.ask("count", { l, p, edge: query.edge });
    if (typeof r.c === "number" && Number.isFinite(r.c)) return r.c;
    throw refusal("am:words", reasonOf(r));
  }

  async info(language?: string): Promise<WordsInfo> {
    const r = await this.ask("info", { l: this.pickLanguage(language) });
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

  private pickLanguage(language: string | undefined): string {
    if (language === undefined) return this.language;
    if (typeof language !== "string" || !language.trim()) throw invalid("language", "must be a language like en-US");
    return language.trim();
  }

  private async ask(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const realtime = requireRealtime(this.realtime);
    if (!(await this.session.allows("mode"))) throw new WordBombError("MODE_OFF", `bot.words.${op} needs Game mode. ${MODE_OFF_TEXT}`);
    const body: Record<string, unknown> = { op };
    for (const [key, value] of Object.entries(args)) if (value !== undefined) body[key] = value;
    const r = await this.paced(
      this.api,
      op,
      `it's busy, or the application used today's quota for ${op} (UTC)`,
      async () => record(await realtime.request("am:words", body)),
      (reply) => reply.ok === false && reasonOf(reply) === "limited",
    );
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
