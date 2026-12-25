import { invalid, WordBombError } from "./errors.js";
import { upperFor } from "./feed.js";
import { fitsText, rulesOf, shapeText, type LanguageDef, type Rules } from "./language.js";
import { attempt, HostedGame, type GameLink, type HostedHandle, type HostedPlayer, type ModeHandler } from "./modes.js";
import { ModeOptions, type OptionDefs, type OptionValues } from "./options.js";
import { AppBudget, Window, WINDOW_MS } from "./pace.js";
import { Differ } from "./patch.js";
import { MATCHES, type FedPrompt, type FeedMatch, type PromptFeeder } from "./prompts.js";
import { byteRecord, inputData, outcomeOf, RoomLog, SERVER_LIMITS, UNSENDABLE, type MatchOutcome } from "./roomside.js";
import { strictWorld } from "./strict.js";
import { list, REAL_CLOCK, str, wholeNumber, type GameClock } from "./util.js";
import { UP_NAME } from "./wire/core.js";
import { PageWire, type Wire, type WireOptions } from "./wire/page.js";
import { joinWorld, type ClientPort, type ClientWorld, type WorldDef } from "./world/index.js";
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
const START = 1_000_000;
const SETTLE_TURNS = 3;
const nextTurn = globalThis.setImmediate;
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const WORD_MAX = 64;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const RANKS = 100;
const RANK_WORDS = 100;
const POOL_SEED = 1;
const FRAME_MS = 16;
const SECOND_MS = 1000;
const INPUTS = 60;

export interface TestPlayer {
  name: string;
  userId?: string;
  language?: string;
  spectating?: boolean;
  guest?: boolean;
  look?: string;
}

export interface TestGameOptions<O extends OptionDefs = {}, D = unknown> {
  language?: string;
  players?: readonly TestPlayer[];
  options?: { defs?: O; values?: Partial<OptionValues<O>> };
  started?: boolean;
  lateJoin?: boolean;
  words?: TestWords;
  world?: WorldDef<D>;
}

export interface TestWorldClient<D = unknown> {
  readonly sid: string;
  readonly world: ClientWorld<D>;
  lag(ms: number, jitter?: number): void;
}

export interface TestPage {
  readonly sid: string;
  readonly wire: Wire;
  lag(ms: number, jitter?: number): void;
  lose(share: number): void;
  reload(options?: WireOptions): Wire;
}

export interface TestEvent {
  name: string;
  data: unknown;
  to: string[] | null;
}

export type TestResult = MatchOutcome;

export interface TestSubmit {
  word?: string;
  valid?: boolean;
  folded?: boolean;
  categories?: string[];
  data?: unknown;
}

export interface TestGame<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  readonly game: HostedGame<S, V, O, D>;
  readonly events: readonly TestEvent[];
  readonly result: TestResult | "aborted" | null;
  readonly errors: readonly Error[];
  now(): number;
  advance(ms: number): void;
  settle(): Promise<void>;
  join(player: TestPlayer): HostedPlayer;
  leave(sid: string): void;
  change(sid: string, next: { spectating?: boolean; language?: string; look?: string }): HostedPlayer;
  start(): void;
  stop(): void;
  setOptions(values: Partial<OptionValues<O>>): void;
  input(sid: string, name: string, data?: unknown): void;
  submit(sid: string, typed: string, verdict?: TestSubmit): void;
  view(sid: string): V | null;
  client(sid: string): TestWorldClient<D>;
  page(sid: string, options?: WireOptions): TestPage;
  restart(handler?: ModeHandler<S, V, O, D>): TestGame<S, V, O, D>;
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

interface Trip {
  ms: number;
  jitter: number;
  loss: number;
  up: number;
  down: number;
  random: () => number;
}

interface Page extends TestPage {
  host: PageHost | null;
  trip: Trip;
  hear(data: Uint8Array): void;
  link(on: boolean): void;
}

interface PageHost {
  post(page: Page, text: string): void;
}

const isSpan = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

function setLag(trip: Trip | undefined, ms: number, jitter: number): void {
  if (!isSpan(ms)) throw invalid("ms", "is a trip in milliseconds, at least 0");
  if (!isSpan(jitter)) throw invalid("jitter", "is milliseconds, at least 0");
  if (trip) Object.assign(trip, { ms, jitter });
}

function pageOf(sid: string, clock: ManualClock, trip: Trip, options: WireOptions | undefined): Page {
  const load = (opts: WireOptions | undefined): PageWire =>
    new PageWire(
      {
        now: () => clock.now(),
        send: (text) => page.host?.post(page, text),
        after: (ms, fn) => clock.after(ms, fn),
        ready: (run) => run(),
        online: () => page.host !== null,
        listen: (hear, online) => {
          page.hear = hear;
          page.link = online;
          return () => {
            page.hear = page.link = () => {};
          };
        },
      },
      opts,
    );
  let last = options;
  let wire: Wire;
  const page: Page = {
    sid,
    trip,
    host: null,
    hear() {},
    link() {},
    get wire() {
      return wire;
    },
    lag: (ms, jitter = 0) => setLag(trip, ms, jitter),
    lose(share) {
      if (!isSpan(share) || share > 1) throw invalid("share", "is how much gets lost, 0 to 1");
      trip.loss = share;
    },
    reload(next = last) {
      wire.close();
      last = next;
      return (wire = load(last));
    },
  };
  wire = load(last);
  return page;
}

class TestHost<S extends object, V extends object, O extends OptionDefs, D> implements TestGame<S, V, O, D> {
  readonly game: HostedGame<S, V, O, D>;
  private readonly clock: ManualClock;
  private readonly options: ModeOptions;
  private readonly handle: HostedHandle;
  private readonly sent: TestEvent[] = [];
  private readonly failures: Error[] = [];
  private readonly language: string;
  private readonly stopTicking: () => void;
  private readonly replies: Reply[] = [];
  private ended: TestResult | "aborted" | null = null;
  private players = 0;
  private match: number;
  private readonly def: WorldDef<D> | null;
  private readonly inputsAt = new Map<string, number[]>();
  private readonly overTold = new Set<string>();
  private readonly clients = new Map<string, TestWorldClient<D>>();
  private readonly trips = new Map<string, Trip>();
  private readonly inbound = new Map<string, Window>();
  private readonly pages = new Map<string, Page>();
  private readonly inputs = new Map<string, Window>();
  private readonly played: Set<string>;
  private lateJoin: boolean;
  private readonly log: RoomLog;

  constructor(
    private readonly handler: ModeHandler<S, V, O, D>,
    private readonly opts: TestGameOptions<O, D>,
    from: TestHost<S, V, O, D> | null = null,
  ) {
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    if (opts.lateJoin !== undefined && typeof opts.lateJoin !== "boolean") throw invalid("lateJoin", "is true or false");
    this.clock = from?.clock ?? new ManualClock();
    this.lateJoin = from ? from.lateJoin : opts.lateJoin !== false;
    if (opts.words !== undefined && !(opts.words instanceof FakeWords)) throw invalid("words", "is what createTestWords returned");
    if (opts.world !== undefined && (typeof opts.world !== "object" || opts.world === null)) throw invalid("world", "is the world definition your client's world.js exports");
    this.def = opts.world ? strictWorld(opts.world, (e) => this.fail(e)) : null;
    this.language = opts.language?.trim() || "en-US";
    this.options = ModeOptions.of(opts.options?.defs);
    const values = from ? from.game.options : this.options.merge(this.options.defaults, opts.options?.values ?? {});
    this.match = from ? from.match : opts.started === true ? 1 : 0;
    const started = from ? from.game.started : this.match > 0;
    this.players = from?.players ?? 0;
    this.played = new Set(from?.played);
    this.log = from ? RoomLog.after(from.log) : new RoomLog();
    const again = from ? from.log.resume() : {};
    const link: GameLink = {
      limits: SERVER_LIMITS,
      budget: new AppBudget(),
      now: () => this.clock.now(),
      send: (frame) => this.capture(frame),
      request: (t, body) => {
        if (t === "end") return this.end(body);
        if (t === "late" && typeof body.on === "boolean") this.lateJoin = body.on;
        return Promise.resolve({ ok: true });
      },
    };
    const players = from ? [...from.game.players.values()].map((p) => ({ s: p.sid, u: p.userId, n: p.name, l: p.language, sp: p.spectating ? 1 : 0, g: p.guest ? 1 : 0, lk: p.look })) : (opts.players ?? []).map((player) => this.seat(player));
    const opened = HostedGame.open<S, V, O, D>(KEY, { k: KEY, locale: this.language, started, match: this.match, players, o: values, ...(this.lateJoin ? {} : { lj: 0 }), ...again }, {
      link,
      clock: this.clock,
      differ: new Differ(),
      options: this.options,
      world: this.def,
      failed: (e) => this.failures.push(e instanceof Error ? e : new Error(String(e))),
      lost: () => this.handle.close("lost"),
      eventWait: () => WINDOW_MS + 2 * SYNC_MS, ticked: () => this.clock.now(),
    });
    this.game = opened.game;
    this.handle = opened.handle;
    if (started) this.seated();
    if (from?.kept) this.handle.kept(from.kept);
    if (opts.words instanceof FakeWords) opts.words.follow(this.clock);
    attempt(
      () => {
        this.handle.mount();
        return handler(this.game);
      },
      (e) => this.fail(e),
    );
    this.handle.begin();
    for (const [sid, page] of from?.pages ?? []) this.trips.set(sid, page.trip);
    for (const sid of this.game.players.keys()) this.connect(sid);
    for (const page of from?.pages.values() ?? []) this.attach(page);
    const ticking = this.clock.every(SYNC_MS, () => this.handle.sync(this.clock.now()));
    const framing = this.def ? this.clock.every(FRAME_MS, () => this.frame()) : () => {};
    this.stopTicking = () => {
      ticking();
      framing();
    };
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

  private get kept(): Uint8Array | null {
    return this.log.kept;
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
    if (player.userId !== undefined && [...this.game.players.values()].some((p) => p.userId === player.userId)) throw invalid("player userId", `is ${player.userId}, who is in the room already`);
    const raw = this.seat(player);
    this.handle.receive("join", { k: KEY, p: raw });
    this.connect(raw.s);
    if (this.game.started) this.seated();
    return this.player(raw.s);
  }

  leave(sid: string): void {
    this.answer();
    this.player(sid);
    this.handle.receive("leave", { k: KEY, s: sid });
    this.log.views.delete(sid);
    this.disconnect(sid);
    this.stopEmpty();
  }

  change(sid: string, next: { spectating?: boolean; language?: string; look?: string }): HostedPlayer {
    this.answer();
    const player = this.player(sid);
    const language = next.language ?? player.language;
    const spectating = next.spectating ?? player.spectating;
    if (player.spectating && !spectating && this.game.started && !this.lateJoin) throw new WordBombError("INVALID", "late join is off, so a spectator takes a seat only between matches");
    this.handle.receive("join", { k: KEY, p: { s: sid, u: player.userId, n: player.name, l: language, sp: spectating ? 1 : 0, g: player.guest ? 1 : 0, lk: next.look ?? player.look } });
    if (this.game.started) this.seated();
    if (spectating && !player.spectating) this.stopEmpty();
    return this.player(sid);
  }

  start(): void {
    this.answer();
    if (this.game.started) throw new WordBombError("INVALID", "a match is already running");
    this.match++;
    this.played.clear();
    this.seated();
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

  private count(sid: string, what: string): void {
    const now = this.now();
    const at = (this.inputsAt.get(sid) ?? []).filter((t) => now - t < 1000);
    at.push(now);
    this.inputsAt.set(sid, at);
    if (at.length <= INPUTS || this.overTold.has(what)) return;
    this.overTold.add(what);
    console.warn(`${what} went over ${INPUTS} messages from ${sid} in a second. The test room takes them all, but a real one drops what's over, and only a burst waits its turn, up to ${INPUTS} messages`);
  }

  input(sid: string, name: string, data?: unknown): void {
    this.answer();
    this.player(sid);
    if (typeof name !== "string" || !NAME.test(name)) throw invalid("input name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
    this.count(sid, `wb.send("${name}")`);
    this.handle.receive("in", { k: KEY, s: sid, n: name, d: inputData(data) });
  }

  submit(sid: string, typed: string, verdict: TestSubmit = {}): void {
    this.answer();
    const player = this.player(sid);
    if (typeof typed !== "string" || !typed.trim()) throw invalid("typed", "is a word, and the runtime sends nothing for an empty one");
    if (typed.trim().length > WORD_MAX || UNSENDABLE.test(typed.trim())) throw invalid("typed", `is at most ${WORD_MAX} characters with no control characters, as wb.submit takes`);
    const word = verdict.word ?? upperFor(typed.trim(), player.language);
    this.count(sid, "wb.submit");
    this.handle.receive("submit", { k: KEY, s: sid, w: typed.trim(), rw: word, ok: verdict.valid ?? true, fo: verdict.folded ?? false, cat: verdict.categories ?? [], d: inputData(verdict.data) });
  }

  view(sid: string): V | null {
    this.game.flush();
    const view = this.log.views.get(sid);
    return view === undefined ? null : (view as V);
  }

  client(sid: string): TestWorldClient<D> {
    if (!this.def) throw new WordBombError("INVALID", "the test game has no world: pass world to createTestGame");
    const client = this.clients.get(sid);
    if (!client) throw new WordBombError("NOT_FOUND", `no world client for session ${sid} in the test game`);
    return client;
  }

  page(sid: string, options?: WireOptions): TestPage {
    this.player(sid);
    const trip = this.trips.get(sid);
    const page = this.pages.get(sid) ?? (trip && pageOf(sid, this.clock, trip, options));
    if (!page) throw new WordBombError("NOT_FOUND", `no page for session ${sid} in the test game`);
    if (!page.host) this.attach(page);
    return page;
  }

  post(page: Page, text: string): void {
    const { sid } = page;
    const now = this.clock.now();
    const window = this.inputs.get(sid) ?? new Window(INPUTS, SECOND_MS);
    this.inputs.set(sid, window);
    if (!window.fits(1, now) || this.lost(sid)) return;
    window.take(1, now);
    const data = inputData(text);
    this.clock.after(this.delay(sid, "up"), () => {
      if (page.host === this) this.handle.receive("in", { k: KEY, s: sid, n: UP_NAME, d: data });
    });
  }

  private attach(page: Page): void {
    this.pages.set(page.sid, page);
    page.host = this;
    page.link(true);
  }

  private lost(sid: string): boolean {
    const trip = this.trips.get(sid);
    return trip !== undefined && trip.loss > 0 && trip.random() < trip.loss;
  }

  restart(handler: ModeHandler<S, V, O, D> = this.handler): TestGame<S, V, O, D> {
    this.answer();
    if (!this.game.isOpen) throw new WordBombError("INVALID", "the test game is closed");
    this.game.flush();
    this.stopTicking();
    this.handle.close("lost");
    for (const page of this.pages.values()) {
      page.host = null;
      page.link(false);
    }
    for (const sid of [...this.clients.keys()]) this.disconnect(sid);
    return new TestHost<S, V, O, D>(handler, this.opts, this);
  }

  close(): void {
    this.stopTicking();
    this.handle.close("closed");
    for (const page of this.pages.values()) page.wire.close();
    for (const sid of [...this.clients.keys()]) this.disconnect(sid);
  }

  private seated(): void {
    for (const p of this.game.players.values()) if (!p.spectating) this.played.add(p.sid);
  }

  private stopEmpty(): void {
    if (!this.game.started || [...this.game.players.values()].some((p) => !p.spectating)) return;
    this.ended = "aborted";
    this.handle.receive("stop", { k: KEY, match: this.match });
  }

  private fail(e: unknown): void {
    this.failures.push(e instanceof Error ? e : new Error(String(e)));
  }

  private connect(sid: string): void {
    const def = this.def;
    if (!this.trips.has(sid)) this.trips.set(sid, { ms: 0, jitter: 0, loss: 0, up: 0, down: 0, random: seeded(this.trips.size + 1) });
    if (!def || this.clients.has(sid)) return;
    this.inbound.set(sid, new Window(SERVER_LIMITS.inFrames, SECOND_MS));
    const port: ClientPort = {
      now: () => this.clock.now(),
      send: (data) => this.up(sid, data),
      me: () => sid,
      limits: () => ({ frames: SERVER_LIMITS.inFrames, bytes: SERVER_LIMITS.inMax }),
    };
    const trips = this.trips;
    const world = joinWorld(def, port);
    this.clients.set(sid, {
      sid,
      world,
      lag(ms: number, jitter = 0) {
        setLag(trips.get(sid), ms, jitter);
      },
    });
  }

  private disconnect(sid: string): void {
    const client = this.clients.get(sid);
    this.clients.delete(sid);
    this.trips.delete(sid);
    this.inbound.delete(sid);
    this.inputs.delete(sid);
    const page = this.pages.get(sid);
    if (page?.host === this) {
      this.pages.delete(sid);
      page.wire.close();
    }
    if (client) attempt(() => client.world.dispose(), (e) => this.fail(e));
  }

  private frame(): void {
    const now = this.clock.now();
    for (const client of this.clients.values()) attempt(() => client.world.update(now), (e) => this.fail(e));
  }

  private up(sid: string, data: Uint8Array): boolean {
    if (data.length < 1 || data.length > SERVER_LIMITS.inMax) throw new RangeError(`a byte frame is 1 to ${SERVER_LIMITS.inMax} bytes, this one is ${data.length}`);
    const window = this.inbound.get(sid);
    const now = this.clock.now();
    if (!window || !window.fits(1, now)) return false;
    window.take(1, now);
    const record = byteRecord(sid, data);
    this.clock.after(this.delay(sid, "up"), () => {
      if (this.inbound.get(sid) === window) this.handle.bytes(record);
    });
    return true;
  }

  private delay(sid: string, way: "up" | "down"): number {
    const trip = this.trips.get(sid);
    if (!trip) return 0;
    const now = this.clock.now();
    const at = Math.max(trip[way], now + trip.ms / 2 + trip.random() * trip.jitter);
    trip[way] = at;
    return at - now;
  }

  private down(body: Uint8Array, to: readonly string[] | null): void {
    for (const sid of to ?? [...this.trips.keys()]) {
      const client = this.clients.get(sid);
      const page = this.pages.get(sid);
      if ((!client && !page) || this.lost(sid)) continue;
      const data = new Uint8Array(body);
      const wire = page?.wire;
      this.clock.after(this.delay(sid, "down"), () => {
        if (client && this.clients.get(sid) === client) attempt(() => client.world.receive(data), (e) => this.fail(e));
        if (page && page.host === this && page.wire === wire) page.hear(data.slice());
      });
    }
  }

  private seat(player: TestPlayer): { s: string; u: string; n: string; l: string; sp: number; g: number; lk: string } {
    if (typeof player?.name !== "string" || !player.name.trim()) throw invalid("player name", "is a name");
    if (player.look !== undefined && typeof player.look !== "string") throw invalid("player look", "is a look code like 5.2.0.1");
    if (player.userId !== undefined && (typeof player.userId !== "string" || !player.userId)) throw invalid("player userId", "is a user id, like u7");
    this.players++;
    return { s: `s${this.players}`, u: player.userId ?? `u${this.players}`, n: player.name, l: player.language ?? this.language, sp: player.spectating === true ? 1 : 0, g: player.guest === true ? 1 : 0, lk: player.look ?? "" };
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
    this.ended = outcomeOf(body, this.played);
    this.handle.receive("stop", { k: KEY, match: this.match });
    return { ok: true };
  }

  private capture(frame: string | Uint8Array): boolean {
    const took = this.log.take(frame);
    if (took?.kind === "event") this.sent.push({ name: took.name, data: took.data, to: took.to });
    if (took?.kind === "bytes") this.down(took.body, took.to);
    return true;
  }
}

export function createTestGame<S extends object = Shape, V extends object = Shape, const O extends OptionDefs = {}, D = unknown>(handler: ModeHandler<S, V, O, D>, options: TestGameOptions<O, D> = {}): TestGame<S, V, O, D> {
  return new TestHost<S, V, O, D>(handler, options);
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
