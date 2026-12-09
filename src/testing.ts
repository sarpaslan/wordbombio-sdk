import { invalid, WordBombError } from "./errors.js";
import { upperFor } from "./feed.js";
import { fitsText, rulesOf, shapeText, type LanguageDef, type Rules } from "./language.js";
import type { AppLimits } from "./link.js";
import { attempt, HostedGame, type GameLink, type HostedHandle, type HostedPlayer, type ModeHandler } from "./modes.js";
import { ModeOptions, type OptionDefs, type OptionValues } from "./options.js";
import { AppBudget } from "./pace.js";
import { applyPatch, Differ, type Patch } from "./patch.js";
import { MATCHES, type FedPrompt, type FeedMatch, type PromptFeeder } from "./prompts.js";
import { list, REAL_CLOCK, record, str, wholeNumber, type GameClock } from "./util.js";
import {
  anchorArgs,
  countArgs,
  pickArgs,
  pickLanguage,
  syllableArgs,
  syllablePool,
  type AnchorKind,
  type AnchorQuery,
  type AnchorRoll,
  type CountQuery,
  type PickQuery,
  type PoolClock,
  type PoolQuery,
  type RollPool,
  type SyllableBatch,
  type SyllablePool,
  type SyllableQuery,
  solves,
  type SyllableRoll,
  type Words,
  type WordsInfo,
} from "./words.js";

type Shape = Record<string, unknown>;

const KEY = "TEST";
const ASK_COUNT = 24;
const ASK_MAX = 32;
const SYNC_MS = 100;
const EVENT_WAIT_MS = 1000;
const START = 1_000_000;
const SETTLE_TURNS = 3;
const nextTurn = globalThis.setImmediate;
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const RANKS = 100;
const RANK_WORDS = 100;
const POOL_SEED = 1;
const LIMITS: AppLimits = { frames: 60, events: 60, bytes: 196_608, seatBytes: 65_536, seatFrames: 60, appFrames: 1_000, appBytes: 1_048_576, appEgress: 8_388_608, appSends: 6_000, rooms: 16, stateMax: 131_072, viewMax: 32_768, eventMax: 32_768, frameMax: 163_840, controlMax: 32_768, controlBytes: 262_144, checkMs: 2_000, logPatches: 64, logBytes: 16_384, targets: 64 };

export interface TestPlayer {
  name: string;
  language?: string;
  spectating?: boolean;
}

export interface TestGameOptions<O extends OptionDefs = {}> {
  language?: string;
  players?: readonly TestPlayer[];
  options?: { defs?: O; values?: Partial<OptionValues<O>> };
  started?: boolean;
  words?: TestWords;
}

export interface TestEvent {
  name: string;
  data: unknown;
  to: string[] | null;
}

export interface TestResult {
  ranking: string[];
  outcome?: "win" | "loss";
  scores?: Record<string, number>;
}

export interface TestSubmit {
  word?: string;
  valid?: boolean;
  folded?: boolean;
  categories?: string[];
  data?: unknown;
}

export interface TestGame<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  readonly game: HostedGame<S, V, O>;
  readonly events: readonly TestEvent[];
  readonly result: TestResult | "aborted" | null;
  readonly errors: readonly Error[];
  now(): number;
  advance(ms: number): void;
  settle(): Promise<void>;
  join(player: TestPlayer): HostedPlayer;
  leave(sid: string): void;
  change(sid: string, next: { spectating?: boolean; language?: string }): HostedPlayer;
  start(): void;
  stop(): void;
  setOptions(values: Partial<OptionValues<O>>): void;
  input(sid: string, name: string, data?: unknown): void;
  submit(sid: string, typed: string, verdict?: TestSubmit): void;
  view(sid: string): V | null;
  close(): void;
}

interface Reply {
  at: number;
  send(): void;
}

interface Timer {
  due: number;
  order: number;
  every: number;
  fn(): void;
}

class ManualClock implements GameClock {
  private at = START;
  private order = 0;
  private readonly timers = new Set<Timer>();

  now(): number {
    return this.at;
  }

  after(ms: number, fn: () => void): () => void {
    return this.add(ms, 0, fn);
  }

  every(ms: number, fn: () => void): () => void {
    return this.add(ms, ms, fn);
  }

  advance(ms: number, before: (due: number) => boolean = () => false): void {
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) throw invalid("ms", "is a number of milliseconds, at least 0");
    const until = this.at + ms;
    for (let next = this.due(until); next; next = this.due(until)) {
      if (before(next.due)) continue;
      this.at = next.due;
      if (next.every) {
        next.due += next.every;
        next.order = ++this.order;
      } else {
        this.timers.delete(next);
      }
      next.fn();
    }
    this.at = until;
  }

  private add(ms: number, every: number, fn: () => void): () => void {
    const timer: Timer = { due: this.at + ms, order: ++this.order, every, fn };
    this.timers.add(timer);
    return () => {
      this.timers.delete(timer);
    };
  }

  private due(until: number): Timer | null {
    let first: Timer | null = null;
    for (const timer of this.timers) {
      if (timer.due <= until && (!first || timer.due < first.due || (timer.due === first.due && timer.order < first.order))) first = timer;
    }
    return first;
  }
}

function json(data: unknown): unknown {
  const text = JSON.stringify(data);
  return text === undefined ? undefined : JSON.parse(text);
}

class TestHost<S extends object, V extends object, O extends OptionDefs> implements TestGame<S, V, O> {
  readonly game: HostedGame<S, V, O>;
  private readonly clock = new ManualClock();
  private readonly options: ModeOptions;
  private readonly handle: HostedHandle;
  private readonly sent: TestEvent[] = [];
  private readonly seen = new Map<string, unknown>();
  private readonly failures: Error[] = [];
  private readonly language: string;
  private readonly stopTicking: () => void;
  private readonly replies: Reply[] = [];
  private ended: TestResult | "aborted" | null = null;
  private players = 0;
  private match: number;

  constructor(handler: ModeHandler<S, V, O>, opts: TestGameOptions<O>) {
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    if (opts.words !== undefined && !(opts.words instanceof FakeWords)) throw invalid("words", "is what createTestWords returned");
    this.language = opts.language?.trim() || "en-US";
    this.options = ModeOptions.of(opts.options?.defs);
    const values = this.options.merge(this.options.defaults, opts.options?.values ?? {});
    this.match = opts.started === true ? 1 : 0;
    const link: GameLink = {
      limits: LIMITS,
      budget: new AppBudget(),
      now: () => this.clock.now(),
      send: (frame) => this.capture(frame),
      request: (t, body) => (t === "end" ? this.end(body) : Promise.resolve({ ok: true })),
    };
    const players = (opts.players ?? []).map((player) => this.seat(player));
    const opened = HostedGame.open<S, V, O>(KEY, { k: KEY, locale: this.language, started: this.match > 0, match: this.match, players, o: values }, {
      link,
      clock: this.clock,
      differ: new Differ(),
      options: this.options,
      failed: (e) => this.failures.push(e instanceof Error ? e : new Error(String(e))),
      lost: () => this.handle.close("lost"),
      eventWait: () => EVENT_WAIT_MS,
    });
    this.game = opened.game;
    this.handle = opened.handle;
    if (opts.words instanceof FakeWords) opts.words.follow(this.clock);
    attempt(() => handler(this.game), (e) => this.failures.push(e instanceof Error ? e : new Error(String(e))));
    this.handle.begin();
    this.stopTicking = this.clock.every(SYNC_MS, () => this.handle.sync(this.clock.now()));
  }

  get events(): readonly TestEvent[] {
    this.game.flush();
    return this.sent;
  }

  get result(): TestResult | "aborted" | null {
    return this.ended;
  }

  get errors(): readonly Error[] {
    return this.failures;
  }

  now(): number {
    return this.clock.now();
  }

  advance(ms: number): void {
    this.clock.advance(ms, (due) => this.answer(due));
  }

  async settle(): Promise<void> {
    for (let i = 0; i < SETTLE_TURNS; i++) await new Promise<void>((resolve) => nextTurn(() => resolve()));
  }

  join(player: TestPlayer): HostedPlayer {
    this.answer();
    const raw = this.seat(player);
    this.handle.receive("join", { k: KEY, p: raw });
    return this.player(raw.s);
  }

  leave(sid: string): void {
    this.answer();
    this.player(sid);
    this.handle.receive("leave", { k: KEY, s: sid });
    this.seen.delete(sid);
  }

  change(sid: string, next: { spectating?: boolean; language?: string }): HostedPlayer {
    this.answer();
    const player = this.player(sid);
    const language = next.language ?? player.language;
    const spectating = next.spectating ?? player.spectating;
    this.handle.receive("join", { k: KEY, p: { s: sid, u: player.userId, n: player.name, l: language, sp: spectating ? 1 : 0 } });
    return this.player(sid);
  }

  start(): void {
    this.answer();
    if (this.game.started) throw new WordBombError("INVALID", "a match is already running");
    this.match++;
    this.handle.receive("start", { k: KEY, match: this.match });
  }

  stop(): void {
    this.answer();
    if (!this.game.started) throw new WordBombError("INVALID", "no match is running");
    this.handle.receive("stop", { k: KEY, match: this.match });
  }

  setOptions(values: Partial<OptionValues<O>>): void {
    this.answer();
    if (this.game.started) throw new WordBombError("INVALID", "hosts change options only between matches");
    this.handle.receive("options", { k: KEY, o: this.options.merge(this.game.options, values) });
  }

  input(sid: string, name: string, data?: unknown): void {
    this.answer();
    this.player(sid);
    if (typeof name !== "string" || !NAME.test(name)) throw invalid("input name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
    this.handle.receive("in", { k: KEY, s: sid, n: name, d: json(data) });
  }

  submit(sid: string, typed: string, verdict: TestSubmit = {}): void {
    this.answer();
    const player = this.player(sid);
    if (typeof typed !== "string" || !typed.trim()) throw invalid("typed", "is a word, and the runtime sends nothing for an empty one");
    const word = verdict.word ?? upperFor(typed.trim(), player.language);
    this.handle.receive("submit", { k: KEY, s: sid, w: typed.trim(), rw: word, ok: verdict.valid ?? true, fo: verdict.folded ?? false, cat: verdict.categories ?? [], d: json(verdict.data) });
  }

  view(sid: string): V | null {
    this.game.flush();
    const view = this.seen.get(sid);
    return view === undefined ? null : (view as V);
  }

  close(): void {
    this.stopTicking();
    this.handle.close("closed");
  }

  private seat(player: TestPlayer): { s: string; u: string; n: string; l: string; sp: number } {
    if (typeof player?.name !== "string" || !player.name.trim()) throw invalid("player name", "is a name");
    this.players++;
    return { s: `s${this.players}`, u: `u${this.players}`, n: player.name, l: player.language ?? this.language, sp: player.spectating === true ? 1 : 0 };
  }

  private player(sid: string): HostedPlayer {
    const player = this.game.players.get(sid);
    if (!player) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in the test game`);
    return player;
  }

  private end(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const reply: Reply = {
        at: this.clock.now(),
        send: () => {
          const at = this.replies.indexOf(reply);
          if (at < 0) return;
          this.replies.splice(at, 1);
          resolve(this.stopped(body));
        },
      };
      this.replies.push(reply);
      nextTurn(() => reply.send());
    });
  }

  private answer(due = Number.POSITIVE_INFINITY): boolean {
    const ready = this.replies.filter((reply) => reply.at < due);
    for (const reply of ready) reply.send();
    return ready.length > 0;
  }

  private stopped(body: Record<string, unknown>): Record<string, unknown> {
    if (!this.game.isOpen || !this.game.started) return { ok: false, reason: "stopped" };
    const ranking = list(body.r).map((sid) => str(sid));
    const outcome = body.out === "win" || body.out === "loss" ? body.out : undefined;
    const scores = body.sc === undefined ? undefined : (record(body.sc) as Record<string, number>);
    this.ended = !ranking.length && !outcome ? "aborted" : { ranking, ...(outcome ? { outcome } : {}), ...(scores ? { scores } : {}) };
    this.handle.receive("stop", { k: KEY, match: this.match });
    return { ok: true };
  }

  private capture(frame: string): boolean {
    const bytes = Buffer.from(frame);
    const end = bytes.indexOf(10);
    const [kind = "", , name = "", to = ""] = bytes.subarray(0, end).toString().split(" ");
    const body = bytes.subarray(end + 1);
    if (kind === "e") this.sent.push({ name, data: body.length ? JSON.parse(body.toString()) : undefined, to: to ? to.split(",") : null });
    if (kind === "v") this.views(body);
    return true;
  }

  private views(body: Buffer): void {
    for (let at = 0; at < body.length; ) {
      const end = body.indexOf(10, at);
      const [sid = "", kind = "", size = "0"] = body.subarray(at, end).toString().split(" ");
      const from = end + 1;
      const value = JSON.parse(body.subarray(from, from + Number(size)).toString());
      this.seen.set(sid, kind === "f" ? value : applyPatch(this.seen.get(sid), list(value) as Patch[]));
      at = from + Number(size);
    }
  }
}

export function createTestGame<S extends object = Shape, V extends object = Shape, const O extends OptionDefs = {}>(handler: ModeHandler<S, V, O>, options: TestGameOptions<O> = {}): TestGame<S, V, O> {
  return new TestHost<S, V, O>(handler, options);
}

export interface TestFeedOptions<O extends OptionDefs = {}> {
  options?: { defs?: O; values?: Partial<OptionValues<O>> };
  language?: LanguageDef<O>;
}

export interface TestFeed<O extends OptionDefs = {}> {
  readonly options: OptionValues<O>;
  setOptions(values: Partial<OptionValues<O>>): void;
  ask(count?: number, languages?: readonly string[]): Promise<FedPrompt[]>;
  check(word: string, prompt: string, match?: FeedMatch): Promise<boolean>;
}

class TestFeedHost<O extends OptionDefs> implements TestFeed<O> {
  private readonly defs: ModeOptions;
  private readonly rules: Rules | null;
  private values: OptionValues<O>;

  constructor(
    private readonly feeder: PromptFeeder<O>,
    language: LanguageDef<O> | undefined,
    options: TestFeedOptions<O>["options"],
  ) {
    if (typeof feeder !== "function") throw invalid("feeder", "must be a function");
    this.rules = language === undefined ? null : rulesOf(language);
    this.defs = ModeOptions.of(options?.defs);
    this.values = this.defs.merge(this.defs.defaults, options?.values ?? {}) as OptionValues<O>;
  }

  get options(): OptionValues<O> {
    return this.values;
  }

  setOptions(values: Partial<OptionValues<O>>): void {
    this.values = this.defs.merge(this.values, values) as OptionValues<O>;
  }

  async ask(count = ASK_COUNT, languages: readonly string[] = ["en-US"]): Promise<FedPrompt[]> {
    wholeNumber(count, "count", 1, ASK_MAX);
    const asked = list(languages);
    if (!asked.length || asked.some((l) => typeof l !== "string" || !l.trim())) throw invalid("languages", "is a list of one or more languages like en-US");
    const fed = await this.feeder(Object.freeze({ room: KEY, count, languages: Object.freeze(asked.map(String)), options: this.values }));
    const out: FedPrompt[] = [];
    for (const prompt of fed ?? []) {
      if (out.length >= count) break;
      out.push(prompt);
    }
    return out;
  }

  async check(word: string, prompt: string, match: FeedMatch = "contains"): Promise<boolean> {
    const rules = this.rules;
    if (!rules) throw new WordBombError("INVALID", "pass language to createTestFeed to check words");
    if (!MATCHES.includes(match)) throw invalid("match", `is one of ${MATCHES.join(", ")}`);
    const typed = shapeText(rules, word.trim());
    const shown = shapeText(rules, prompt.trim());
    if (!fitsText(rules, typed) || !solves(typed, shown, match)) return false;
    return (await rules.check({ room: KEY, sid: "s1", word: typed, prompt: shown, match }, this.values)) === true;
  }
}

export function createTestFeed<const O extends OptionDefs = {}>(feeder: PromptFeeder<O>, options: TestFeedOptions<O> = {}): TestFeed<O> {
  return new TestFeedHost<O>(feeder, options.language, options.options);
}

type Answer<T> = T | Promise<T>;

export interface TestWordsOptions {
  language?: string;
  syllables?: (query: SyllableQuery & { language: string; exclude: string[] }) => Answer<readonly SyllableRoll[] | { rolls: readonly SyllableRoll[]; all: boolean }>;
  anchors?: (query: AnchorQuery & { language: string }) => Answer<readonly AnchorRoll[]>;
  pick?: (query: PickQuery & { language: string; exclude: string[] }) => Answer<string | null>;
  count?: (pattern: string, query: CountQuery & { language: string }) => Answer<number>;
  info?: (language: string) => Answer<WordsInfo>;
}

export type TestWordsCall =
  | { op: "syllables"; query: SyllableQuery & { language: string; exclude: string[] } }
  | { op: "anchors"; query: AnchorQuery & { language: string } }
  | { op: "pick"; query: PickQuery & { language: string; exclude: string[] } }
  | { op: "count"; query: CountQuery & { language: string; pattern: string } }
  | { op: "info"; query: { language: string } };

export interface TestWords extends Words {
  readonly calls: readonly TestWordsCall[];
  readonly errors: readonly Error[];
}

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function letters(i: number): string {
  return `${ALPHABET[Math.floor(i / ALPHABET.length) % ALPHABET.length]}${ALPHABET[i % ALPHABET.length]}`;
}

function rolled(query: SyllableQuery & { language: string; exclude: string[] }): SyllableBatch {
  const skip = new Set(query.exclude);
  const tag = (query.language.split("-")[0] ?? "").toUpperCase();
  const [easiest, hardest] = query.difficulty ?? [0, 1];
  const [fewest, most] = query.count ?? [1, 0];
  const [shortest, longest] = query.length ?? [1, Number.POSITIVE_INFINITY];
  const window: SyllableRoll[] = [];
  for (let rank = 0; rank < RANKS; rank++) {
    const difficulty = rank / (RANKS - 1);
    const count = RANK_WORDS * (RANKS - rank);
    const syllable = `${letters(rank)}${tag.slice(0, rank % 3)}`;
    if (difficulty < easiest || difficulty > hardest || count < fewest || (most && count > most)) continue;
    if (syllable.length < shortest || syllable.length > longest) continue;
    window.push({ syllable, count });
  }
  const rolls = window.filter((roll) => !skip.has(roll.syllable)).slice(0, query.n);
  return { rolls, all: window.length === 0 || (query.disjoint !== true && rolls.length < query.n) };
}

class FakeWords implements TestWords {
  readonly calls: TestWordsCall[] = [];
  readonly errors: Error[] = [];
  private readonly language: string;
  private readonly pools: RollPool[] = [];
  private clock: PoolClock = REAL_CLOCK;

  constructor(private readonly opts: TestWordsOptions) {
    this.language = opts.language?.trim() || "en-US";
  }

  async syllables(query: SyllableQuery): Promise<SyllableRoll[]> {
    return (await this.syllableBatch(query)).rolls;
  }

  async syllableBatch(query: SyllableQuery): Promise<SyllableBatch> {
    const args = syllableArgs(query, this.language);
    const asked = { ...query, language: String(args.l), exclude: list(args.x).map((x) => str(x)) };
    this.calls.push({ op: "syllables", query: asked });
    const answer = await (this.opts.syllables ?? rolled)(asked);
    const batch = "rolls" in answer ? answer : { rolls: answer, all: false };
    return { rolls: batch.rolls.slice(0, query.n), all: batch.all === true && batch.rolls.length < query.n };
  }

  async anchors<K extends AnchorKind>(query: AnchorQuery<K>): Promise<Array<Extract<AnchorRoll, { kind: K }>>> {
    const asked = { ...query, language: String(anchorArgs(query, this.language).l) };
    this.calls.push({ op: "anchors", query: asked });
    const rolls = this.opts.anchors ? await this.opts.anchors(asked) : [];
    return rolls.filter((roll): roll is Extract<AnchorRoll, { kind: K }> => roll.kind === query.kind).slice(0, query.n);
  }

  async pick(query: PickQuery = {}): Promise<string | null> {
    const args = pickArgs(query, this.language);
    const asked = { ...query, language: String(args.l), exclude: list(args.x).map((x) => str(x)) };
    this.calls.push({ op: "pick", query: asked });
    return this.opts.pick ? await this.opts.pick(asked) : null;
  }

  async count(pattern: string, query: CountQuery = {}): Promise<number> {
    const { l, p } = countArgs(pattern, query, this.language);
    const asked = { ...query, language: l };
    this.calls.push({ op: "count", query: { pattern: p, ...asked } });
    return this.opts.count ? await this.opts.count(p, asked) : 0;
  }

  async info(language?: string): Promise<WordsInfo> {
    const l = pickLanguage(language, this.language);
    this.calls.push({ op: "info", query: { language: l } });
    return this.opts.info ? await this.opts.info(l) : { words: 0, letters: [...ALPHABET], hypo: false, categories: [] };
  }

  pool(query: PoolQuery): SyllablePool {
    const clock: PoolClock = { now: () => this.clock.now(), after: (ms, fn) => this.clock.after(ms, fn) };
    const pool = syllablePool(this, query, (e) => this.errors.push(e instanceof Error ? e : new Error(String(e))), clock, seeded(POOL_SEED));
    this.pools.push(pool);
    return pool;
  }

  follow(clock: PoolClock): void {
    if (clock === this.clock) return;
    this.clock = clock;
    for (const pool of this.pools) pool.rearm();
  }
}

export function createTestWords(options: TestWordsOptions = {}): TestWords {
  return new FakeWords(options);
}
