import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { holds } from "./bundle.js";
import { DEFAULT_LANGUAGE } from "./env.js";
import { Emitter } from "./emitter.js";
import { invalid, refusal, WordBombError } from "./errors.js";
import type { ActivityOptions } from "./activity.js";
import { byteFrame, type AppLimits, type AppLink, type LinkBytes } from "./link.js";
import type { AppBudget } from "./pace.js";
import { detailsOf, type MatchDetail, ModeOptions, type OptionDefs, type OptionValues } from "./options.js";
import { LOW_FRAMES, Window, WINDOW_MS } from "./pace.js";
import { applyPatch, Differ, isObject, type Patch } from "./patch.js";
import { reasonOf } from "./realtime.js";
import { list, oncePerText, REAL_CLOCK, record, str, wholeNumber, type GameClock } from "./util.js";
import { HEAD, isWire, ownFrame, UP_NAME } from "./wire/core.js";
import type { Fit } from "./world/types.js";
import { HostWire, type WireSend } from "./wire/host.js";
import { bytePart } from "./roomside.js";
import { hostWorld, type HostPort, type HostWorld, type WorldDef } from "./world/index.js";

const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const SYNC_MS = 100;
const SYNC_MIN = 50;
const SYNC_MAX = 1000;
const RANKING_MAX = 64;
const SCORE_MAX = 1_000_000_000;
const SID = /^[A-Za-z0-9_-]{1,32}$/;
const DROP_STREAK_MS = 2000;
const DROP_BACKOFF_MS = 250;
const DROP_BACKOFF_MAX = 5000;
const BUSY_MS = 1000;
const QUOTA_REPEAT_MS = 60000;
const RECHECK_MS = 45000;
const GRACE_MS = 60000;
const PUBLISH_RETRY_MS = 1000;
const PUBLISH_RETRY_MAX = 60000;
const MODE_OFF_MS = 60000;
const HEAD_BYTES = 64;
const KEEP_GAP_MS = 2200;
const KEPT_WAIT_MS = 500;
const KEPT_LATE_MS = 100;
const DETAILS_MS = 1000;
const LATE_RETRY_MS = 2000;
const END_RETRY_MS = 3000;
const PASSING: ReadonlySet<string> = new Set(["GAME_SERVER_DOWN", "RATE_LIMITED", "TIMEOUT"]);
const HOLD_MAX = 10_000;
const WIRE_SHARE = 0.7;
const UNHEARD_MAX = 8;
const OLD_SERVER = "the game server is too old for byte frames, so byte frames, kept bytes and worlds wait until it's updated";

type Shape = Record<string, unknown>;
type Timer = ReturnType<typeof setTimeout>;
type Step = "idle" | "sent" | "room" | "app";

export interface ModeDef<O extends OptionDefs = {}, D = unknown> {
  client: string | URL;
  watch?: boolean;
  syncMs?: number;
  options?: O;
  world?: WorldDef<D>;
  avatars?: boolean;
  lateJoin?: boolean;
  shared?: boolean;
  files?: Readonly<Record<string, string | URL>>;
  activity?: ActivityOptions;
}

export type ModeHandler<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> = (game: HostedGame<S, V, O, D>) => unknown;

export interface HostedPlayer {
  readonly sid: string;
  readonly userId: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
  readonly guest: boolean;
  readonly look: string;
  readonly room: string;
}

export interface HostedRoom<O extends OptionDefs = {}> {
  readonly key: string;
  readonly language: string;
  readonly languages: readonly string[];
  readonly started: boolean;
  readonly match: number;
  readonly options: OptionValues<O>;
  readonly players: ReadonlyMap<string, HostedPlayer>;
  readonly seated: HostedPlayer[];
  lateJoin: boolean;
  details: readonly MatchDetail[];
  end(result: MatchResult): Promise<void>;
  abort(): Promise<void>;
}

export interface HostedMatchEvent<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  room: HostedRoom<O>;
}

export interface HostedPlayerEvent<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  player: HostedPlayer;
}

export interface HostedPlayerLeave<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> extends HostedPlayerEvent<S, V, O, D> {
  lost?: true;
}

export interface HostedPlayerChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> extends HostedPlayerEvent<S, V, O, D> {
  previous: HostedPlayer;
}

export interface HostedInput<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  player: HostedPlayer;
  name: string;
  data: unknown;
}

export interface HostedSubmit<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  player: HostedPlayer;
  word: string;
  typed: string;
  valid: boolean;
  folded: boolean;
  categories: string[];
  data: unknown;
}

export interface HostedBytes<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  player: HostedPlayer;
  data: Uint8Array;
}

export interface HostedWire<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> extends HostedPlayerEvent<S, V, O, D> {
  again: boolean;
}

export interface WireMessage<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> extends HostedPlayerEvent<S, V, O, D> {
  data: any;
}

export interface GameWire<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  send(name: string, data?: unknown, options?: WireSend): number;
  on(name: string, fn: (message: WireMessage<S, V, O, D>) => unknown): () => void;
  waiting(sid?: string): number;
  isOpen(sid: string): boolean;
}

export interface HostedGameClosed<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  reason: "closed" | "lost";
}

export interface HostedOptionsChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  room: HostedRoom<O>;
  options: OptionValues<O>;
  previous: OptionValues<O>;
}

export interface HostedLanguagesChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  game: HostedGame<S, V, O, D>;
  languages: readonly string[];
  previous: readonly string[];
}

export interface HostedGameEvents<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  join: HostedPlayerEvent<S, V, O, D>;
  leave: HostedPlayerLeave<S, V, O, D>;
  change: HostedPlayerChange<S, V, O, D>;
  start: HostedMatchEvent<S, V, O, D>;
  stop: HostedMatchEvent<S, V, O, D>;
  close: HostedGameClosed<S, V, O, D>;
  input: HostedInput<S, V, O, D>;
  submit: HostedSubmit<S, V, O, D>;
  bytes: HostedBytes<S, V, O, D>;
  wire: HostedWire<S, V, O, D>;
  options: HostedOptionsChange<S, V, O, D>;
  languages: HostedLanguagesChange<S, V, O, D>;
}

export interface EmitOptions {
  to?: string | Iterable<string>;
}

export interface MatchResult {
  ranking: Iterable<string>;
  outcome?: "win" | "loss";
  scores?: Readonly<Record<string, number>> | ReadonlyMap<string, number>;
  holdMs?: number;
}

interface SeatBudget {
  frames: Window;
  bytes: Window;
}

interface RoomBudget {
  limits: AppLimits;
  frames: Window;
  events: Window;
  byteFrames: Window;
  bytes: Window;
  seats: Map<string, SeatBudget>;
}

interface Charge {
  window: Window | null;
  seatFrames: boolean;
  room: number;
  seats: ReadonlyArray<readonly [string, number]>;
  bytes: number;
  out: number;
  sends: number;
  low?: boolean;
}

class GameEvents<S extends object, V extends object, O extends OptionDefs, D> extends Emitter<HostedGameEvents<S, V, O, D>> {
  constructor(private readonly failed: (e: unknown) => void) {
    super();
  }

  fire<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, payload: HostedGameEvents<S, V, O, D>[K]): void {
    this.emit(event, payload);
  }

  protected override fault(_event: keyof HostedGameEvents<S, V, O, D>, e: unknown): void {
    this.failed(e);
  }
}

interface Doc {
  sent: unknown;
  full: boolean;
  hold: number;
  drops: number;
  droppedAt: number;
  fullBytes: number;
  patchBytes: number;
  patches: number;
}

interface ViewSlot extends Doc {
  sid: string;
  value: object;
  at: number;
  asked: boolean;
  touched: boolean;
}

interface Queued {
  name: string;
  json: string | undefined;
  to: string[] | null;
  at: number;
}

export interface GameLink {
  readonly limits: AppLimits | null;
  readonly budget: AppBudget;
  readonly holds?: boolean;
  now(): number;
  send(frame: string | Uint8Array, bytes?: number, out?: number, sends?: number): boolean;
  request(t: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface Gathered {
  body: Uint8Array[];
  size: number;
  out: number;
  sends: number;
}

interface Waiting {
  frames: number;
  size: number;
  out: number;
  sends: number;
}

export interface HostedContext {
  link: GameLink;
  clock: GameClock;
  differ: Differ;
  options: ModeOptions;
  world: WorldDef | null;
  settled?: boolean;
  waiting?: Waiting;
  failed(e: unknown): void;
  lost(): void;
  eventWait(): number;
  ticked(): number;
}

export interface HostedHandle {
  mount(): void;
  begin(): void;
  sync(now: number): Step;
  reopen(frame: Record<string, unknown>): void;
  offline(): void;
  receive(t: string, frame: Record<string, unknown>): void;
  bytes(body: Uint8Array): void;
  kept(body: Uint8Array): void;
  push(body: Uint8Array, to: readonly string[] | null): boolean;
  fits(bytes: number, frames: number, to: readonly string[] | null, reserve: boolean): Fit;
  gather(body: Uint8Array, to: readonly string[]): boolean;
  release(): void;
  close(reason: HostedGameClosed["reason"]): void;
  options(): Readonly<Record<string, unknown>>;
}

const SHARED_KEY = "shared";
const SAME_ROOM = 2;
const FITS: readonly Fit[] = ["now", "later", "busy", "never"];

const flag = (value: unknown) => value === 1 || value === true;
const LOOK = /^[a-z0-9]{1,8}(?:\.[a-z0-9]{1,8}){1,7}$/i;
const GUEST_ID = 10;
const counter = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

function playerOf(value: unknown, language: string, room: string): HostedPlayer | null {
  const p = record(value);
  const sid = str(p.s);
  if (!sid) return null;
  const userId = str(p.u);
  const look = str(p.lk);
  return Object.freeze({
    sid,
    userId,
    name: str(p.n) || "Guest",
    language: str(p.l) || language,
    spectating: flag(p.sp),
    guest: p.g === undefined ? userId.length < GUEST_ID : flag(p.g),
    look: LOOK.test(look) ? look : "",
    room,
  });
}

function samePlayer(a: HostedPlayer, b: HostedPlayer): boolean {
  return a.userId === b.userId && a.name === b.name && a.language === b.language && a.spectating === b.spectating && a.guest === b.guest && a.look === b.look;
}

function doc(): Doc {
  return { sent: undefined, full: true, hold: 0, drops: 0, droppedAt: 0, fullBytes: 0, patchBytes: 0, patches: 0 };
}

function viewSlot(sid: string, value: object): ViewSlot {
  return { sid, value, at: 0, asked: false, touched: true, ...doc() };
}

function rebuild(log: unknown): Shape | null {
  const l = record(log);
  if (!isObject(l.f)) return null;
  let value: unknown = l.f;
  for (const ops of list(l.ps)) {
    try {
      value = applyPatch(value, list(ops) as Patch[]);
    } catch {
      break;
    }
  }
  return isObject(value) ? value : null;
}

export function attempt(fn: () => unknown, failed: (e: unknown) => void): void {
  try {
    const result = fn();
    if (result instanceof Promise) result.catch(failed);
  } catch (e) {
    failed(e);
  }
}

function rankingOf(ranking: unknown): string[] {
  const rule = `is a list of up to ${RANKING_MAX} distinct session ids, best first`;
  if (typeof ranking !== "object" || ranking === null || !(Symbol.iterator in ranking)) throw invalid("ranking", rule);
  const r = [...(ranking as Iterable<unknown>)];
  if (r.length > RANKING_MAX || new Set(r).size !== r.length) throw invalid("ranking", rule);
  r.forEach((sid, i) => {
    if (typeof sid !== "string" || !SID.test(sid)) throw invalid(`ranking.${i}`, `is ${typeof sid === "string" ? JSON.stringify(sid) : String(sid)}, not a session id: rank players by their sid from game.players`);
  });
  return r as string[];
}

function scoresOf(scores: unknown, ranked: readonly string[]): Record<string, number> | undefined {
  if (scores === undefined) return undefined;
  const entries: Array<[unknown, unknown]> | null = scores instanceof Map ? [...scores] : isObject(scores) ? Object.entries(scores) : null;
  if (!entries) throw invalid("scores", "is an object or a Map from session id to score");
  const all = new Map(entries);
  const out: Record<string, number> = {};
  let n = 0;
  for (const sid of ranked) {
    const score = all.get(sid);
    if (score === undefined) continue;
    if (typeof score !== "number" || !Number.isInteger(score) || Math.abs(score) > SCORE_MAX) throw invalid(`scores.${sid}`, `is a whole number from ${-SCORE_MAX} to ${SCORE_MAX}`);
    out[sid] = score;
    n++;
  }
  return n ? out : undefined;
}

function checkMs(ms: number, min: number): void {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < min) throw invalid("ms", `is a number of milliseconds, at least ${min}`);
}

function bytesArg(data: unknown, max: number): Uint8Array {
  const body = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : null;
  if (!body) throw invalid("data", "is a Uint8Array or an ArrayBuffer");
  if (!body.length) throw invalid("data", "is at least 1 byte");
  if (max && body.length > max) throw invalid("data", `is ${body.length} bytes, the limit is ${max}`);
  return body;
}

function targetsOf(to: EmitOptions["to"], limits: AppLimits | null): string[] | null {
  if (to === undefined) return null;
  const sids = typeof to === "string" ? [to] : [...to];
  if (sids.some((sid) => typeof sid !== "string" || !sid)) throw invalid("to", "is a session id or a list of them");
  if (limits && new Set(sids).size > limits.targets) throw invalid("to", `lists at most ${limits.targets} players; leave it out to send to everyone`);
  return sids;
}

export class HostedGame<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> {
  readonly key: string;
  readonly resumed: boolean;
  readonly used = new Set<string>();
  private lang: string;
  private langs: readonly string[];
  private values: OptionValues<O>;
  private running: boolean;
  private ending: { signal: AbortSignal; sent: Promise<void> } | null = null;
  private matchNo: number;
  protected current: object;
  private readonly stateDoc = doc();
  protected open = true;
  protected live = true;
  private readonly roster = new Map<string, HostedPlayer>();
  private readonly views = new Map<string, ViewSlot>();
  protected readonly events = new GameEvents<S, V, O, D>((e) => this.ctx.failed(e));
  private readonly queue: Queued[] = [];
  private readonly firstTime = oncePerText();
  private budget: RoomBudget | null = null;
  private scope = new AbortController();
  private quotas = 0;
  private quotaAt = 0;
  private readonly timers = new Set<() => void>();
  protected lane: HostWorld<D> | null = null;
  private post: HostWire | null = null;
  protected lines: GameWire<S, V, O, D> | null = null;
  private readonly unheard = new Set<string>();
  private readonly wired = new Map<string, Set<(message: WireMessage<S, V, O, D>) => unknown>>();
  private keptBytes: Uint8Array | null = null;
  private keeping: Uint8Array | null = null;
  private lastKept: Uint8Array | null = null;
  private keepAt = Number.NEGATIVE_INFINITY;
  private lateOpen: boolean;
  private lateAsks = 0;
  private noted: readonly MatchDetail[] = [];
  private notedAt = Number.NEGATIVE_INFINITY;
  private noting: (() => void) | null = null;
  private holding: (() => void) | null = null;
  private readonly parts: Gathered = { body: [], size: 0, out: 0, sends: 0 };
  private readonly alone: ReadonlyMap<string, HostedRoom<O>>;

  static open<S extends object, V extends object, O extends OptionDefs, D>(key: string, frame: Record<string, unknown>, ctx: HostedContext): { game: HostedGame<S, V, O, D>; handle: HostedHandle } {
    const game = new HostedGame<S, V, O, D>(key, frame, ctx);
    const handle: HostedHandle = {
      mount: () => game.mount(),
      begin: () => game.begin(),
      sync: (now) => game.sync(now),
      reopen: (next) => game.reopen(next),
      offline: () => game.offline(),
      receive: (t, next) => game.receive(t, next),
      bytes: (body) => game.received(body),
      kept: (body) => {
        game.keptBytes = new Uint8Array(body);
      },
      push: (body, to) => game.pushBytes(body, to),
      fits: (bytes, frames, to, reserve) => game.fitsWhole(bytes, frames, to, reserve),
      gather: (body, to) => game.gather(body, to),
      release: () => game.release(),
      close: (reason) => game.close(reason),
      options: () => game.options,
    };
    return { game, handle };
  }

  protected constructor(
    key: string,
    frame: Record<string, unknown>,
    protected readonly ctx: HostedContext,
  ) {
    this.key = key;
    this.alone = new Map([[key, this]]);
    this.lang = str(frame.locale) || "en-US";
    this.running = flag(frame.started);
    this.matchNo = counter(frame.match) ?? 0;
    this.values = ctx.options.read(frame.o) as OptionValues<O>;
    this.lateOpen = frame.lj !== 0;
    this.resumed = flag(frame.resume) && isObject(record(frame.state).f);
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang, this.key);
      if (player) this.roster.set(player.sid, player);
    }
    this.langs = this.seatedLanguages();
    this.current = (this.resumed && rebuild(frame.state)) || {};
    if (!this.resumed) return;
    for (const [sid, log] of Object.entries(record(frame.views))) {
      const value = this.roster.has(sid) ? rebuild(log) : null;
      if (value) this.views.set(sid, viewSlot(sid, value));
    }
  }

  get language(): string {
    return this.lang;
  }

  get started(): boolean {
    return this.running;
  }

  get match(): number {
    return this.matchNo;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get players(): ReadonlyMap<string, HostedPlayer> {
    return this.roster;
  }

  get rooms(): ReadonlyMap<string, HostedRoom<O>> {
    return this.alone;
  }

  get seated(): HostedPlayer[] {
    return [...this.roster.values()].filter((player) => !player.spectating);
  }

  get options(): OptionValues<O> {
    return this.values;
  }

  get languages(): readonly string[] {
    return this.langs;
  }

  get lateJoin(): boolean {
    return this.lateOpen;
  }

  set lateJoin(on: boolean) {
    if (typeof on !== "boolean") throw invalid("lateJoin", "is true or false");
    if (on === this.lateOpen) return;
    this.lateOpen = on;
    this.tellLateJoin();
  }

  get details(): readonly MatchDetail[] {
    return this.noted;
  }

  set details(next: readonly MatchDetail[]) {
    const details = detailsOf(next);
    if (!this.running) throw new WordBombError("INVALID", `game ${this.key}: details belong to a match, and none is running`);
    this.noted = details;
    this.tellDetails();
  }

  get state(): S {
    return this.current as S;
  }

  set state(next: S) {
    if (!isObject(next)) throw invalid("state", "must be an object");
    this.current = next;
  }

  get signal(): AbortSignal {
    return this.scope.signal;
  }

  get world(): HostWorld<D> {
    if (!this.lane) throw new WordBombError("INVALID", `game ${this.key} has no world: pass world to bot.mode (a world that failed to start fired error)`);
    return this.lane;
  }

  get wire(): GameWire<S, V, O, D> {
    this.mail();
    this.lines ??= {
      send: (name, data, options = {}) => {
        const to = options.to === undefined ? null : typeof options.to === "string" ? [options.to] : [...options.to];
        if (to?.some((sid) => typeof sid !== "string" || !sid)) throw invalid("to", "is a session id or a list of them");
        try {
          return this.mail().send(name, data, to, options.bulk === true, options.done);
        } catch (e) {
          throw invalid("wire message", `can't be sent: ${e instanceof Error ? e.message : String(e)}`);
        }
      },
      on: (name, fn) => {
        if (typeof name !== "string" || !name || typeof fn !== "function") throw invalid("wire.on", "takes a message name and a function");
        this.mail();
        const fns = this.wired.get(name) ?? new Set();
        this.wired.set(name, fns.add(fn));
        return () => {
          fns.delete(fn);
        };
      },
      waiting: (sid) => this.mail().waiting(sid),
      isOpen: (sid) => this.mail().isOpen(sid),
    };
    return this.lines;
  }

  get kept(): Uint8Array | null {
    return this.keptBytes;
  }

  on<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, fn: (payload: HostedGameEvents<S, V, O, D>[K]) => unknown): () => void {
    if (event === "wire") this.mail();
    return this.events.on(event, fn);
  }

  once<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, fn: (payload: HostedGameEvents<S, V, O, D>[K]) => unknown): () => void {
    if (event === "wire") this.mail();
    return this.events.once(event, fn);
  }

  off<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, fn: (payload: HostedGameEvents<S, V, O, D>[K]) => unknown): void {
    this.events.off(event, fn);
  }

  view(sid: string, next?: V): V {
    if (!this.roster.has(sid)) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in game ${this.key}`);
    if (next !== undefined && !isObject(next)) throw invalid("view", "must be an object");
    let slot = this.views.get(sid);
    if (!slot) {
      slot = viewSlot(sid, next ?? {});
      this.views.set(sid, slot);
    } else if (next !== undefined) {
      slot.value = next;
      slot.touched = true;
    }
    return slot.value as V;
  }

  touch(sid: string): void {
    this.view(sid);
    const slot = this.views.get(sid);
    if (slot) slot.asked = slot.touched = true;
  }

  after(ms: number, fn: () => unknown): () => void {
    checkMs(ms, 0);
    if (typeof fn !== "function") throw invalid("fn", "must be a function");
    if (!this.open) return () => {};
    const cancel = this.ctx.clock.after(ms, () => {
      this.timers.delete(cancel);
      attempt(fn, (e) => this.ctx.failed(e));
    });
    return this.owned(cancel);
  }

  every(ms: number, fn: () => unknown): () => void {
    checkMs(ms, 1);
    if (typeof fn !== "function") throw invalid("fn", "must be a function");
    if (!this.open) return () => {};
    return this.owned(this.ctx.clock.every(ms, () => attempt(fn, (e) => this.ctx.failed(e))));
  }

  flush(): void {
    this.sync(this.ctx.clock.now());
  }

  now(): number {
    return this.ctx.link.now();
  }

  emit(name: string, data?: unknown, options: EmitOptions = {}): boolean {
    if (typeof name !== "string" || !NAME.test(name)) throw invalid("event name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
    const limits = this.ctx.link.limits;
    const to = targetsOf(options.to, limits);
    let json: string | undefined;
    if (data !== undefined) {
      try {
        json = JSON.stringify(data);
      } catch (e) {
        throw invalid("event data", `must be JSON (${e instanceof Error ? e.message : String(e)})`);
      }
      if (json === undefined) throw invalid("event data", "must be JSON");
      const bytes = Buffer.byteLength(json);
      if (limits && bytes > limits.eventMax) throw invalid("event data", `is ${bytes} bytes as JSON, the limit is ${limits.eventMax}`);
    }
    if (!this.open || !this.live || !limits) return false;
    const targets = to ? this.present(to) : null;
    if (targets && !targets.length) return false;
    this.prune();
    if (this.queue.length >= limits.events) {
      const crowd = this.crowd(name);
      this.report("RATE_LIMITED", `more than ${limits.events} events were waiting for the rate limits, so the newest ${crowd} events were dropped`);
      if (crowd === name) return false;
      this.queue.splice(this.queue.map((e) => e.name).lastIndexOf(crowd), 1);
    }
    this.queue.push({ name, json, to: targets, at: this.ctx.ticked() });
    return true;
  }

  sendBytes(data: Uint8Array | ArrayBuffer, options: EmitOptions = {}): boolean {
    if (this.ctx.world) throw new WordBombError("INVALID", "this game's world owns its byte frames: send your own with world.send");
    const limits = this.ctx.link.limits;
    const max = limits?.byteMax ?? 0;
    const body = bytesArg(data, this.post && max ? max - HEAD : max);
    return this.pushBytes(this.post && isWire(body) ? ownFrame(body) : body, targetsOf(options.to, limits));
  }

  keep(data: Uint8Array | ArrayBuffer): void {
    if (this.ctx.world) throw new WordBombError("INVALID", "this game's world keeps its own bytes");
    this.stash(bytesArg(data, this.ctx.link.limits?.keepMax ?? 0));
  }

  private pushBytes(body: Uint8Array, to: readonly string[] | null, low = false): boolean {
    const limits = this.ctx.link.limits;
    if (!this.open || !this.live || !limits) return false;
    if (!limits.byteMax) {
      this.report("INVALID", OLD_SERVER);
      return false;
    }
    if (body.length < 1 || body.length > limits.byteMax) return false;
    const targets = to ? this.present(to) : null;
    if (targets && (!targets.length || targets.length > limits.targets)) return false;
    const now = this.ctx.clock.now();
    const room = this.roomBudget(limits);
    const frame = byteFrame(targets ? `b ${this.key} ${targets.join(",")}` : `b ${this.key}`, body);
    const size = body.length;
    const sends = targets ? targets.length : this.roster.size;
    const charge: Charge = targets
      ? { window: null, seatFrames: true, room: 0, seats: targets.map((sid) => [sid, size] as const), bytes: frame.length, out: size * sends, sends, low }
      : { window: room.byteFrames, seatFrames: false, room: size, seats: [], bytes: frame.length, out: size * sends, sends };
    return this.deliver(room, frame, charge, now) === "sent";
  }

  private gather(body: Uint8Array, to: readonly string[]): boolean {
    const { limits, budget } = this.ctx.link;
    if (!limits?.byteParts) return this.pushBytes(body, to);
    if (!this.open || !this.live || body.length < 1 || body.length > limits.byteMax) return false;
    const targets = this.present(to);
    if (!targets.length || targets.length > limits.targets) return false;
    const now = this.ctx.clock.now();
    const room = this.roomBudget(limits);
    const { parts } = this;
    const size = body.length;
    const part = bytePart(targets, body);
    if (parts.body.length >= limits.byteParts || parts.size + part.length + HEAD_BYTES > limits.frameMax) this.release();
    for (const sid of targets) {
      const seat = this.seat(room, sid);
      if (!seat.bytes.fits(size, now) || !seat.frames.fits(1, now)) return false;
    }
    const { waiting } = this.ctx;
    const first = parts.body.length === 0;
    const cost = part.length + (first ? HEAD_BYTES : 0);
    if (waiting && !budget.fits(waiting.size + cost, now, waiting.out + size * targets.length, waiting.sends + targets.length, waiting.frames + (first ? 1 : 0))) return false;
    for (const sid of targets) {
      const seat = this.seat(room, sid);
      seat.bytes.take(size, now);
      seat.frames.take(1, now);
    }
    parts.body.push(part);
    parts.size += part.length;
    parts.out += size * targets.length;
    parts.sends += targets.length;
    if (!waiting) return true;
    waiting.size += cost;
    waiting.out += size * targets.length;
    waiting.sends += targets.length;
    if (first) waiting.frames++;
    return true;
  }

  private release(): void {
    const { parts } = this;
    if (!parts.body.length) return;
    const frame = byteFrame(`bb ${this.key}`, Buffer.concat(parts.body, parts.size));
    this.ctx.link.send(frame, frame.length, parts.out, parts.sends);
    Object.assign(parts, { body: [], size: 0, out: 0, sends: 0 });
  }

  private fitsWhole(bytes: number, frames: number, to: readonly string[] | null, reserve: boolean): Fit {
    const { limits, budget } = this.ctx.link;
    if (!limits) return "busy";
    const now = this.ctx.clock.now();
    const room = this.roomBudget(limits);
    const seats = to?.map((sid) => this.seat(room, sid));
    const windows: [Window, number][] = seats
      ? seats.flatMap((seat): [Window, number][] => [[seat.bytes, bytes], [seat.frames, frames]])
      : [[room.bytes, bytes], [room.byteFrames, frames]];
    if (!windows.every(([w, cost]) => w.holds(cost))) return "never";
    const open = windows.map(([w, cost]) => w.fitsWhole(cost, now)).every(Boolean);
    if (reserve) for (const [w, cost] of windows) w.reserve(open ? 0 : cost, now);
    const free = budget.fitsWhole(bytes + frames * HEAD_BYTES, frames, now, seats ? seats.length : this.roster.size, reserve);
    return !open ? "later" : free ? "now" : "busy";
  }

  private stash(body: Uint8Array): void {
    if (!this.open) return;
    this.keeping = new Uint8Array(body);
    this.flushKept(this.ctx.clock.now());
  }

  private flushKept(now: number): void {
    const body = this.keeping;
    const limits = this.ctx.link.limits;
    if (!body || !this.live || !limits || now - this.keepAt < KEEP_GAP_MS) return;
    if (!limits.keepMax || body.length > limits.keepMax) {
      this.keeping = null;
      this.report("INVALID", limits.keepMax ? `kept bytes are ${body.length} bytes, the limit is ${limits.keepMax}, so they weren't kept` : OLD_SERVER);
      return;
    }
    const frame = byteFrame(`k ${this.key}`, body);
    if (!this.ctx.link.budget.fits(frame.length, now) || !this.ctx.link.send(frame)) return;
    this.keeping = null;
    this.lastKept = body;
    this.keepAt = now;
  }

  protected mount(): void {
    const def = this.ctx.world;
    if (!def || this.lane) return;
    const port: HostPort = {
      settled: this.ctx.settled,
      now: () => this.ctx.clock.now(),
      send: (data, to) => this.pushBytes(data, to ?? null),
      fits: (bytes, frames, to, reserve) => this.fitsWhole(bytes, frames, to ?? null, reserve === true),
      keep: (data) => this.stash(data),
      kept: () => this.keptBytes,
      limits: () => {
        const limits = this.ctx.link.limits;
        return { frames: limits?.byteFrames ?? 0, bytes: limits?.byteMax ?? 0 };
      },
      wait: (ms, run) => this.ctx.clock.after(ms, run),
    };
    const world = hostWorld<D>(def, port);
    world.on("error", (e) => this.ctx.failed(e));
    this.lane = world;
  }

  protected toWorld(fn: (world: HostWorld<D>) => void): void {
    const lane = this.lane;
    if (lane) attempt(() => fn(lane), (e) => this.ctx.failed(e));
  }

  private received(body: Uint8Array): void {
    if (!this.open) return;
    for (let at = 0; at < body.length; ) {
      const sidEnd = at + 1 + (body[at] ?? 0);
      const size = body[sidEnd];
      if (size === undefined || sidEnd + 1 + size > body.length) return;
      const sid = Buffer.from(body.buffer, body.byteOffset + at + 1, sidEnd - at - 1).toString("latin1");
      const data = new Uint8Array(body.subarray(sidEnd + 1, sidEnd + 1 + size));
      at = sidEnd + 1 + size;
      const player = this.roster.get(sid);
      if (!player || !size) continue;
      if (this.ctx.world) this.toWorld((world) => world.receive(sid, data));
      else this.events.fire("bytes", { game: this, player, data });
    }
  }

  async end(result: MatchResult): Promise<void> {
    if (!this.open) throw this.gone();
    if (!isObject(result)) throw invalid("end", "takes { ranking, outcome, scores }, and abort() ends a match with no results");
    const { outcome } = result;
    if (outcome !== undefined && outcome !== "win" && outcome !== "loss") throw invalid("outcome", 'is "win", "loss" or left out');
    const r = rankingOf(result.ranking);
    if (!r.length && outcome !== "loss") throw invalid("ranking", 'is empty, which only an outcome of "loss" may be. abort() ends a match with no results');
    const sc = scoresOf(result.scores, r);
    const hold = result.holdMs;
    if (hold !== undefined && (typeof hold !== "number" || !Number.isFinite(hold) || hold < 0 || hold > HOLD_MAX)) throw invalid("holdMs", `is how long the match goes on before its results show, 0 to ${HOLD_MAX} milliseconds`);
    this.assertMatch("end");
    const body = { k: this.key, r, ...(outcome ? { out: outcome } : {}), ...(sc ? { sc } : {}) };
    const { ending } = this;
    if (hold && !(await this.hold(hold, body))) return;
    await (this.ending && this.ending !== ending ? this.ending.sent : this.finish(body));
  }

  private hold(ms: number, body: Record<string, unknown>): Promise<boolean> {
    let kept = false;
    if (this.live && this.ctx.link.holds) {
      this.ctx.link.request("hold", body).then(
        (reply) => {
          kept = reply.ok === true;
        },
        () => {},
      );
    }
    return new Promise((done, fail) => {
      let fired = false;
      const over = (): void => {
        fired = true;
        cancel();
        this.timers.delete(stop);
        if (this.holding === over) this.holding = null;
        done(true);
      };
      const cancel = this.ctx.clock.after(ms, over);
      if (this.seated.length > 1) this.holding = over;
      const stop = (): void => {
        cancel();
        if (this.holding === over) this.holding = null;
        if (fired) return;
        if (kept) done(false);
        else fail(new WordBombError("INVALID", `game ${this.key}: the match stopped during end's holdMs, so these results weren't sent`));
      };
      this.timers.add(stop);
    });
  }

  private assertMatch(what: string): void {
    if (this.live && !this.running) throw refusal(what, "stopped");
  }

  private hurry(): void {
    if (this.holding && this.seated.length < 2) this.holding();
  }

  async abort(): Promise<void> {
    if (!this.open) throw this.gone();
    this.assertMatch("end");
    await this.finish({ k: this.key, r: [] });
  }

  settleLate(on: boolean, usual: boolean): void {
    this.lateOpen = on;
    if (on !== usual) this.tellLateJoin();
  }

  private tellLateJoin(again = false): void {
    if (!this.open || !this.live) return;
    const ask = ++this.lateAsks;
    this.ctx.link.request("late", { k: this.key, on: this.lateOpen }).then(
      (reply) => {
        if (reply.ok !== true && this.open) this.ctx.failed(refusal("lateJoin", reasonOf(reply)));
      },
      (e: unknown) => {
        if (!this.open || ask !== this.lateAsks || (e instanceof WordBombError && e.code === "GAME_SERVER_DOWN")) return;
        if (!again) this.ctx.failed(e);
        this.ctx.clock.after(LATE_RETRY_MS, () => {
          if (ask === this.lateAsks) this.tellLateJoin(true);
        });
      },
    );
  }

  private tellDetails(): void {
    if (this.noting) return;
    const wait = Math.min(DETAILS_MS, this.notedAt + DETAILS_MS - this.ctx.clock.now());
    if (wait > 0) this.noting = this.ctx.clock.after(wait, () => this.sendDetails());
    else this.sendDetails();
  }

  private forgetDetails(): void {
    this.noting?.();
    this.noting = null;
  }

  private sendDetails(): void {
    this.forgetDetails();
    if (!this.open || !this.live || !this.ctx.link.limits?.details) return;
    this.notedAt = this.ctx.clock.now();
    this.ctx.link.request("details", { k: this.key, d: this.noted.map(({ label, value }) => ({ l: label, v: value })) }).then(
      (reply) => {
        const reason = reasonOf(reply);
        if (reply.ok !== true && reason !== "stopped" && this.open) this.ctx.failed(refusal("details", reason));
      },
      (e: unknown) => {
        if (this.open && !(e instanceof WordBombError && e.code === "GAME_SERVER_DOWN")) this.ctx.failed(e);
      },
    );
  }

  private gone(): WordBombError {
    return new WordBombError("NOT_IN_ROOM", `game ${this.key} is closed`);
  }

  private finish(body: Record<string, unknown>): Promise<void> {
    const { signal } = this.scope;
    const sent: Promise<void> = this.deliverEnd(body, signal, () => (this.ending?.signal === signal && this.ending.sent !== sent ? this.ending.sent : null));
    this.ending = { signal, sent };
    return sent;
  }

  private async deliverEnd(body: Record<string, unknown>, signal: AbortSignal, newer: () => Promise<void> | null): Promise<void> {
    const { running } = this;
    if (this.noting) this.sendDetails();
    for (let lost = false; ; ) {
      this.flush();
      let refused = "";
      try {
        if (this.live || !running) {
          const reply = await this.ctx.link.request("end", body);
          if (reply.ok === true) return;
          refused = reasonOf(reply);
          throw refused === "room" && !this.open ? this.gone() : refusal("end", refused);
        }
      } catch (e) {
        const code = e instanceof WordBombError ? e.code : "";
        lost ||= code === "TIMEOUT" || code === "GAME_SERVER_DOWN";
        if (lost && refused === "stopped") return;
        if (!running || !PASSING.has(code)) throw e;
      }
      if (!signal.aborted) await this.within(END_RETRY_MS);
      const next = newer();
      if (next) return next;
      if (!this.open) throw this.gone();
      if (!signal.aborted) continue;
      if (lost) return;
      throw refusal("end", "stopped");
    }
  }

  private within(ms: number): Promise<void> {
    return new Promise((done) => {
      const stop = this.owned(() => {
        cancel();
        done();
      });
      const cancel = this.ctx.clock.after(ms, stop);
    });
  }

  private begin(): void {
    if (!this.open) return;
    for (const player of this.roster.values()) {
      this.toWorld((world) => world.join(player.sid));
      this.events.fire("join", { game: this, player });
    }
    if (this.running) this.events.fire("start", { game: this, room: this });
  }

  private present(to: readonly string[]): string[] {
    const out: string[] = [];
    for (const sid of to) if (this.roster.has(sid) && !out.includes(sid)) out.push(sid);
    return out;
  }

  private owned(cancel: () => void): () => void {
    this.timers.add(cancel);
    return () => {
      if (this.timers.delete(cancel)) cancel();
    };
  }

  private endScope(again: boolean): void {
    for (const cancel of this.timers) cancel();
    this.timers.clear();
    this.scope.abort();
    if (again) this.scope = new AbortController();
  }

  private report(code: "INVALID" | "RATE_LIMITED", text: string): void {
    if (this.firstTime(text)) this.ctx.failed(new WordBombError(code, `game ${this.key}: ${text}`));
  }

  private problem(text: string): void {
    this.report("INVALID", `${text}, so it wasn't sent`);
  }

  private roomBudget(limits: AppLimits): RoomBudget {
    if (!this.budget || this.budget.limits !== limits) this.budget = { limits, frames: Window.of(limits.frames), events: Window.of(limits.events), byteFrames: Window.of(limits.byteFrames), bytes: Window.of(limits.bytes), seats: new Map() };
    return this.budget;
  }

  private seat(room: RoomBudget, sid: string): SeatBudget {
    let meter = room.seats.get(sid);
    if (!meter) {
      meter = { frames: Window.of(room.limits.seatFrames), bytes: Window.of(room.limits.seatBytes) };
      room.seats.set(sid, meter);
    }
    return meter;
  }

  private admit(room: RoomBudget, charge: Charge, now: number): Step | null {
    if ((charge.window && !charge.window.fits(1, now)) || !room.bytes.fits(charge.room, now)) return "room";
    for (const [sid, bytes] of charge.seats) {
      const seat = this.seat(room, sid);
      if (charge.low) {
        if (!this.seatFitsLow(seat, bytes, now)) return "room";
      } else if (!seat.bytes.fits(bytes, now) || (charge.seatFrames && !seat.frames.fits(1, now))) return "room";
    }
    const { budget } = this.ctx.link;
    const fits = charge.low ? budget.fitsLow(charge.bytes, now, charge.out, charge.sends) : budget.fits(charge.bytes, now, charge.out, charge.sends);
    return fits ? null : "app";
  }

  private seatFitsLow(seat: SeatBudget, bytes: number, now: number): boolean {
    return seat.frames.fitsLow(1, now, LOW_FRAMES) && seat.bytes.fitsLow(bytes, now);
  }

  private deliver(room: RoomBudget, frame: string | Uint8Array, charge: Charge, now: number): Step {
    const over = this.admit(room, charge, now);
    if (over) return over;
    if (!this.ctx.link.send(frame, charge.bytes, charge.out, charge.sends)) return "room";
    charge.window?.take(1, now);
    if (charge.room) room.bytes.take(charge.room, now);
    for (const [sid, bytes] of charge.seats) {
      const seat = this.seat(room, sid);
      seat.bytes.take(bytes, now);
      if (charge.seatFrames) seat.frames.take(1, now);
      if (!charge.low) continue;
      seat.bytes.countLow(bytes, now);
      seat.frames.countLow(1, now);
    }
    if (charge.low) this.ctx.link.budget.countLow(charge.bytes, now, charge.out, charge.sends);
    return "sent";
  }

  private sync(now: number): Step {
    if (!this.open || !this.live) return "idle";
    const limits = this.ctx.link.limits;
    if (!limits) return "idle";
    const room = this.roomBudget(limits);
    this.prune();
    this.flushKept(now);
    let step = this.syncState(now, limits, room);
    if (step === "room" || step === "app") return step;
    step = this.syncViews(now, limits, room);
    if (step === "room" || step === "app") return step;
    return this.syncEvents(now, room);
  }

  private ready(room: RoomBudget | null, now: number): Step | null {
    if (room && !room.frames.fits(1, now)) return "room";
    if (!this.ctx.link.budget.fits(0, now)) return "app";
    return null;
  }

  private changed(d: Differ, slot: Doc, value: object, what: string, max: number): boolean {
    if (!d.run(slot.sent, value, what, max)) {
      this.problem(d.problem);
      return false;
    }
    if (d.next === slot.sent && !slot.full) return false;
    if (d.size > max) {
      this.problem(`${what} is ${d.size} bytes as JSON, the limit is ${max}`);
      return false;
    }
    return true;
  }

  private payload(d: Differ, slot: Doc, limits: AppLimits): { kind: "f" | "p"; json: string } {
    if (slot.full || slot.sent === undefined || d.overflow || d.patchBytes >= d.size || slot.patches >= limits.logPatches || slot.patchBytes + d.patchBytes > Math.max(slot.fullBytes, limits.logBytes)) {
      return { kind: "f", json: JSON.stringify(d.next) };
    }
    return { kind: "p", json: `[${d.ops.join(",")}]` };
  }

  private logged(slot: Doc, next: unknown, kind: "f" | "p", bytes: number): void {
    slot.sent = next;
    slot.full = false;
    if (kind === "f") {
      slot.fullBytes = bytes;
      slot.patchBytes = 0;
      slot.patches = 0;
      return;
    }
    slot.patchBytes += bytes;
    slot.patches++;
  }

  private syncState(now: number, limits: AppLimits, room: RoomBudget): Step {
    const slot = this.stateDoc;
    if (now < slot.hold) return "idle";
    const blocked = this.ready(room, now);
    if (blocked) return blocked;
    const d = this.ctx.differ;
    if (!this.changed(d, slot, this.current, "state", limits.stateMax)) return "idle";
    const { kind, json } = this.payload(d, slot, limits);
    const frame = `${kind} ${this.key}\n${json}`;
    const bytes = Buffer.byteLength(frame);
    if (bytes > limits.frameMax) {
      this.problem(`state would be a frame of ${bytes} bytes, the limit is ${limits.frameMax}`);
      return "idle";
    }
    const size = Buffer.byteLength(json);
    const step = this.deliver(room, frame, { window: room.frames, seatFrames: false, room: size, seats: [], bytes, out: size * this.roster.size, sends: this.roster.size }, now);
    if (step !== "sent") return step;
    this.logged(slot, d.next, kind, size);
    return "sent";
  }

  private syncViews(now: number, limits: AppLimits, room: RoomBudget): Step {
    if (!this.views.size) return "idle";
    const blocked = this.ready(null, now);
    if (blocked) return blocked;
    const d = this.ctx.differ;
    const app = this.ctx.link.budget;
    const head = `v ${this.key}\n`;
    const slots: ViewSlot[] = [];
    for (const slot of this.views.values()) if (slot.touched || slot.full || !slot.asked) slots.push(slot);
    if (!slots.length) return "idle";
    slots.sort((a, b) => a.at - b.at);
    const taken: Array<{ slot: ViewSlot; next: unknown; kind: "f" | "p"; cost: number }> = [];
    const seats: Array<readonly [string, number]> = [];
    let body = "";
    let bytes = Buffer.byteLength(head);
    let out = 0;
    for (const slot of slots) {
      if (now < slot.hold) continue;
      const seat = this.seat(room, slot.sid);
      if (!seat.frames.fits(1, now)) continue;
      if (!this.changed(d, slot, slot.value, `view of ${slot.sid}`, limits.viewMax)) {
        slot.touched = false;
        continue;
      }
      const { kind, json } = this.payload(d, slot, limits);
      const cost = Buffer.byteLength(json);
      const part = `${slot.sid} ${kind} ${cost}\n${json}`;
      const size = Buffer.byteLength(part);
      if (!seat.bytes.fits(cost, now)) continue;
      if (bytes + size > limits.frameMax) break;
      if (taken.length && !app.fits(bytes + size, now, out + cost, taken.length + 1)) break;
      body += part;
      bytes += size;
      out += cost;
      taken.push({ slot, next: d.next, kind, cost });
      seats.push([slot.sid, cost]);
    }
    if (!taken.length) return "idle";
    const step = this.deliver(room, head + body, { window: null, seatFrames: true, room: 0, seats, bytes, out, sends: taken.length }, now);
    if (step !== "sent") return step;
    for (const { slot, next, kind, cost } of taken) {
      this.logged(slot, next, kind, cost);
      slot.touched = false;
      slot.at = now;
    }
    return "sent";
  }

  private syncEvents(now: number, room: RoomBudget): Step {
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      const to = next.to ? this.present(next.to) : null;
      if (to && !to.length) {
        this.queue.shift();
        continue;
      }
      const frame = `e ${this.key} ${next.name}${to ? ` ${to.join(",")}` : ""}\n${next.json ?? ""}`;
      const data = next.json ? Buffer.byteLength(next.json) : 0;
      const sends = to ? to.length : this.roster.size;
      const step = this.deliver(room, frame, { window: room.events, seatFrames: false, room: to ? 0 : data, seats: to ? to.map((sid) => [sid, data] as const) : [], bytes: Buffer.byteLength(frame), out: data * sends, sends }, now);
      if (step !== "sent") return step;
      this.queue.shift();
    }
    return "idle";
  }

  private waitingByName(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const { name } of this.queue) counts.set(name, (counts.get(name) ?? 0) + 1);
    return counts;
  }

  private crowd(name: string): string {
    const counts = this.waitingByName();
    let crowd = name;
    let most = (counts.get(name) ?? 0) + 1;
    for (const [other, n] of counts) {
      if (n <= most) continue;
      crowd = other;
      most = n;
    }
    return crowd;
  }

  private prune(): void {
    const now = this.ctx.ticked();
    const wait = this.ctx.eventWait();
    let n = 0;
    while (n < this.queue.length && now - (this.queue[n]?.at ?? now) > wait) n++;
    if (!n) return;
    const counts = this.waitingByName();
    const most = Math.max(...counts.values());
    const names = new Set<string>();
    const kept: Queued[] = [];
    for (const e of this.queue.splice(0, n)) {
      if (counts.get(e.name) !== most && now - e.at <= 2 * wait) kept.push(e);
      else names.add(e.name);
    }
    this.queue.unshift(...kept);
    for (const name of names) this.report("RATE_LIMITED", `${name} events waited over ${wait} ms for the rate limits and were dropped`);
  }

  private resend(slot: Doc, reason: string, now: number): void {
    slot.full = true;
    if (reason === "resync") return;
    slot.drops = now - slot.droppedAt < DROP_STREAK_MS ? slot.drops + 1 : 0;
    slot.droppedAt = now;
    const wait = slot.drops ? Math.min(DROP_BACKOFF_MS * 2 ** (slot.drops - 1), DROP_BACKOFF_MAX) : 0;
    slot.hold = now + (reason === "busy" || reason === "full" ? Math.max(BUSY_MS, wait) : wait);
  }

  private overQuota(now: number): void {
    this.quotas = now - this.quotaAt < QUOTA_REPEAT_MS ? this.quotas + 1 : 1;
    this.quotaAt = now;
    if (this.quotas > 1) this.report("INVALID", "the server keeps refusing this game's updates over its storage quota: the state or views are too big, or change too much between whole sends. Keep them smaller or change less at once");
  }

  private dropped(frame: Record<string, unknown>): void {
    const kind = str(frame.kind);
    if (kind === "prompts") return;
    const reason = str(frame.reason) || "unknown";
    if (reason === "room") {
      this.ctx.lost();
      return;
    }
    if (reason === "seat") return;
    const code = reason === "limited" || reason === "busy" || reason === "full" ? "RATE_LIMITED" : "INVALID";
    if (kind === "keep" && code === "RATE_LIMITED") {
      this.keeping ??= this.lastKept;
      this.keepAt = this.ctx.clock.now();
      if (reason !== "full") return;
    }
    if (kind === "bytes" || kind === "keep") {
      this.report(code, `the server dropped ${kind === "bytes" ? "a byte frame" : "kept bytes"} (${reason})`);
      return;
    }
    if (kind === "event") {
      this.report(code, `the server dropped event ${str(frame.n) || "with a bad name"} (${reason})`);
      return;
    }
    const now = this.ctx.clock.now();
    if (kind === "view") {
      const s = frame.s;
      const sids = typeof s === "string" ? [s] : [...this.views.keys()];
      for (const sid of sids) {
        const slot = this.views.get(sid);
        if (slot) this.resend(slot, reason, now);
      }
    } else {
      this.resend(this.stateDoc, reason, now);
    }
    if (reason === "resync" || reason === "busy") return;
    if (reason === "quota") this.overQuota(now);
    else if (reason === "full") this.report("RATE_LIMITED", "Word Bomb's store for game state is full right now, so updates wait a moment and go out whole");
    else this.report(code, `the server dropped a ${kind === "view" ? "view" : "state"} update (${reason}), so it goes out whole again`);
  }

  private offline(): void {
    this.live = false;
    this.queue.length = 0;
    this.post?.offline();
  }

  private reopen(frame: Record<string, unknown>): void {
    if (!this.open) return;
    this.live = true;
    this.keeping ??= this.lastKept;
    for (const slot of [this.stateDoc, ...this.views.values()]) {
      slot.full = true;
      slot.hold = 0;
      slot.drops = 0;
    }
    const started = flag(frame.started);
    const match = counter(frame.match);
    if (!started || (match !== null && match !== this.matchNo)) this.setStarted(false);
    this.lang = str(frame.locale) || this.lang;
    const next = new Map<string, HostedPlayer>();
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang, this.key);
      if (player) next.set(player.sid, player);
    }
    for (const sid of [...this.roster.keys()]) if (!next.has(sid)) this.leave(sid);
    for (const player of next.values()) this.join(player);
    this.relanguage();
    this.setOptions(frame.o);
    if ((frame.lj !== 0) !== this.lateOpen) this.tellLateJoin();
    this.track(started, match);
    if (this.running && this.noted.length) this.tellDetails();
    this.post?.online();
  }

  private track(started: boolean, match: number | null): void {
    if (match !== null && match !== this.matchNo) {
      if (this.running) this.setStarted(false);
      this.matchNo = match;
    }
    this.setStarted(started);
  }

  private setStarted(started: boolean): void {
    if (started === this.running) return;
    this.running = started;
    this.forgetDetails();
    if (started) {
      this.used.clear();
      this.noted = [];
      this.events.fire("start", { game: this, room: this });
      return;
    }
    this.endScope(true);
    this.events.fire("stop", { game: this, room: this });
  }

  private setOptions(raw: unknown): void {
    const options = this.ctx.options.read(raw) as OptionValues<O>;
    const previous = this.values;
    if (this.ctx.options.same(options, previous)) return;
    this.values = options;
    this.events.fire("options", { game: this, room: this, options, previous });
  }

  private join(player: HostedPlayer): void {
    const previous = this.roster.get(player.sid);
    if (previous && samePlayer(previous, player)) return;
    this.roster.set(player.sid, player);
    if (previous) {
      this.events.fire("change", { game: this, player, previous });
    } else {
      this.toWorld((world) => world.join(player.sid));
      this.post?.join(player.sid, false);
      this.events.fire("join", { game: this, player });
    }
    this.relanguage();
    this.hurry();
  }

  private leave(sid: string, lost = false): void {
    const player = this.roster.get(sid);
    if (!player) return;
    this.roster.delete(sid);
    this.views.delete(sid);
    this.budget?.seats.delete(sid);
    this.post?.leave(sid);
    this.events.fire("leave", { game: this, player, ...(lost ? { lost } : {}) });
    this.toWorld((world) => world.leave(sid));
    this.relanguage();
    this.hurry();
  }

  private seatedLanguages(): readonly string[] {
    const seated = new Set<string>();
    for (const player of this.roster.values()) if (!player.spectating) seated.add(player.language);
    return Object.freeze(seated.size ? [...seated].sort() : [this.lang]);
  }

  private relanguage(): void {
    const languages = this.seatedLanguages();
    const previous = this.langs;
    if (languages.length === previous.length && languages.every((language, i) => language === previous[i])) return;
    this.langs = languages;
    this.events.fire("languages", { game: this, languages, previous });
  }

  private receive(t: string, frame: Record<string, unknown>): void {
    if (!this.open) return;
    switch (t) {
      case "join": {
        const player = playerOf(frame.p, this.lang, this.key);
        if (player) this.join(player);
        return;
      }
      case "leave":
        this.leave(str(frame.s), frame.lost === true);
        return;
      case "start":
        this.track(true, counter(frame.match));
        return;
      case "stop": {
        const match = counter(frame.match);
        if (match !== null) this.matchNo = match;
        this.setStarted(false);
        return;
      }
      case "in":
        this.input(frame);
        return;
      case "submit":
        this.submit(frame);
        return;
      case "drop":
        this.dropped(frame);
        return;
      case "options":
        this.setOptions(frame.o);
        return;
    }
  }

  private input(frame: Record<string, unknown>): void {
    const player = this.roster.get(str(frame.s));
    const name = str(frame.n);
    if (!player || !name) return;
    if (name === UP_NAME && this.post) this.post.receive(player.sid, frame.d);
    else this.events.fire("input", { game: this, player, name, data: frame.d });
  }

  private submit(frame: Record<string, unknown>): void {
    const player = this.roster.get(str(frame.s));
    const typed = str(frame.w);
    if (!player || !typed) return;
    const word = str(frame.rw);
    const categories = list(frame.cat).filter((c): c is string => typeof c === "string");
    this.events.fire("submit", { game: this, player, word, typed, valid: flag(frame.ok), folded: flag(frame.fo), categories, data: frame.d });
  }

  protected close(reason: HostedGameClosed["reason"]): void {
    if (!this.open) return;
    this.open = false;
    this.live = false;
    this.views.clear();
    this.queue.length = 0;
    this.keeping = null;
    this.lastKept = null;
    this.forgetDetails();
    this.endScope(false);
    this.events.fire("close", { game: this, reason });
    this.toWorld((world) => world.dispose());
    this.post?.close();
  }

  private mail(): HostWire {
    if (this.post) return this.post;
    const { clock, link } = this.ctx;
    const seatOf = (sid: string, now: number): [SeatBudget, number] | null => (link.limits ? [this.seat(this.roomBudget(link.limits), sid), now] : null);
    const post = new HostWire({
      now: () => clock.now(),
      max: () => link.limits?.byteMax ?? 0,
      rate: () => (link.limits?.seatBytes ?? 0) * WIRE_SHARE,
      fits: (sid, size) => {
        const at = seatOf(sid, clock.now());
        return at !== null && this.seatFitsLow(at[0], size, at[1]);
      },
      push: (frame, to) => this.pushBytes(frame, to, true),
      after: (ms, fn) => clock.after(ms, () => attempt(fn, (e) => this.ctx.failed(e))),
      opened: (sid, again) => {
        const player = this.roster.get(sid);
        if (player) this.events.fire("wire", { game: this, player, again });
      },
      heard: (sid, name, data) => {
        const player = this.roster.get(sid);
        const fns = this.wired.get(name);
        if (!player) return;
        if (!fns?.size) {
          if (this.unheard.size < UNHEARD_MAX) this.unheard.add(name);
          if (this.unheard.has(name)) this.report("INVALID", `a page sent "${name}" over the wire and nothing listens: game.wire.on("${name}", ...)`);
        } else for (const fn of [...fns]) attempt(() => fn({ game: this, player, data }), (e) => this.ctx.failed(e));
      },
      failed: (e) => this.ctx.failed(e),
      broken: (sid) => this.report("INVALID", `the page of ${sid} sent a broken wire frame, so its wire stays quiet until the page loads again`),
    });
    this.post = post;
    if (!this.live) post.offline();
    if (!this.open) post.close();
    for (const sid of this.roster.keys()) post.join(sid, true);
    return post;
  }
}

const NO_END = "a shared game goes on: end the match of one room with game.rooms.get(player.room)";
const NO_KEEP = "a shared game keeps nothing over a restart of your process: save what must last in a file or database of your own";

export class SharedGame<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown> extends HostedGame<S, V, O, D> {
  private readonly all = new Map<string, HostedGame<S, V, O, D>>();
  private readonly sides = new Map<string, HostedHandle>();
  private readonly playing = new Set<HostedGame<S, V, O, D>>();
  private readonly people = new Map<string, HostedPlayer>();
  private readonly links = new Map<HostedGame<S, V, O, D>, GameLink>();
  private readonly away = new Set<HostedGame<S, V, O, D>>();
  private readonly waiting = new Map<GameLink, Waiting>();
  private readonly heard = new Map<string, Set<(message: WireMessage<S, V, O, D>) => unknown>>();
  private mailed = false;
  private later = true;
  private usual = true;
  private together = false;
  private shown: readonly MatchDetail[] = [];
  private tongues: readonly string[] = Object.freeze([DEFAULT_LANGUAGE]);

  static found<S extends object, V extends object, O extends OptionDefs, D>(ctx: HostedContext, lateJoin = true): SharedGame<S, V, O, D> {
    const game = new SharedGame<S, V, O, D>(SHARED_KEY, {}, ctx);
    game.later = game.usual = lateJoin;
    return game;
  }

  override get started(): boolean {
    return this.playing.size > 0;
  }

  override get players(): ReadonlyMap<string, HostedPlayer> {
    return this.people;
  }

  override get rooms(): ReadonlyMap<string, HostedRoom<O>> {
    return this.all;
  }

  override get seated(): HostedPlayer[] {
    return [...this.people.values()].filter((player) => !player.spectating);
  }

  override get languages(): readonly string[] {
    return this.tongues;
  }

  override get lateJoin(): boolean {
    return this.later;
  }

  override set lateJoin(on: boolean) {
    if (typeof on !== "boolean") throw invalid("lateJoin", "is true or false");
    this.later = on;
    for (const room of this.all.values()) room.lateJoin = on;
  }

  override get details(): readonly MatchDetail[] {
    return this.shown;
  }

  override set details(next: readonly MatchDetail[]) {
    this.shown = detailsOf(next);
    for (const room of this.playing) if (room.started) room.details = this.shown;
  }

  override get state(): S {
    return super.state;
  }

  override set state(next: S) {
    super.state = next;
    for (const room of this.all.values()) room.state = next;
  }

  override get kept(): Uint8Array | null {
    return null;
  }

  override get wire(): GameWire<S, V, O, D> {
    this.openMail();
    this.lines ??= {
      send: (name, data, options = {}) => {
        const to = options.to === undefined ? [...this.people.keys()] : typeof options.to === "string" ? [options.to] : [...options.to];
        let sent = 0;
        const { done } = options;
        if (done) for (const sid of to) if (!this.home(sid)) attempt(() => done(sid, false), (e) => this.ctx.failed(e));
        for (const [room, sids] of this.split(to)) sent += room.wire.send(name, data, { ...options, to: sids });
        return sent;
      },
      on: (name, fn) => {
        if (typeof name !== "string" || !name || typeof fn !== "function") throw invalid("wire.on", "takes a message name and a function");
        const known = this.heard.get(name);
        const fns = known ?? new Set();
        this.heard.set(name, fns.add(fn));
        if (!known) for (const room of this.all.values()) this.listen(room, name);
        return () => {
          fns.delete(fn);
        };
      },
      waiting: (sid) => {
        if (sid !== undefined) return this.home(sid)?.wire.waiting(sid) ?? 0;
        let most = 0;
        for (const room of this.all.values()) most = Math.max(most, room.wire.waiting());
        return most;
      },
      isOpen: (sid) => this.home(sid)?.wire.isOpen(sid) ?? false,
    };
    return this.lines;
  }

  override on<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, fn: (payload: HostedGameEvents<S, V, O, D>[K]) => unknown): () => void {
    if (event === "wire") this.openMail();
    return this.events.on(event, fn);
  }

  override once<K extends keyof HostedGameEvents<S, V, O, D>>(event: K, fn: (payload: HostedGameEvents<S, V, O, D>[K]) => unknown): () => void {
    if (event === "wire") this.openMail();
    return this.events.once(event, fn);
  }

  override view(sid: string, next?: V): V {
    const room = this.home(sid);
    if (!room) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in the shared game`);
    return room.view(sid, next);
  }

  override touch(sid: string): void {
    const room = this.home(sid);
    if (!room) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in the shared game`);
    room.touch(sid);
  }

  override flush(): void {
    for (const side of this.sides.values()) side.sync(this.ctx.clock.now());
  }

  override emit(name: string, data?: unknown, options: EmitOptions = {}): boolean {
    let sent = false;
    if (options.to === undefined) {
      for (const room of this.playing) sent = room.emit(name, data) || sent;
      return sent;
    }
    for (const [room, sids] of this.split(targetsOf(options.to, null) ?? [])) sent = room.emit(name, data, { to: sids }) || sent;
    return sent;
  }

  override sendBytes(data: Uint8Array | ArrayBuffer, options: EmitOptions = {}): boolean {
    if (this.ctx.world) throw new WordBombError("INVALID", "this game's world owns its byte frames: send your own with world.send");
    let sent = false;
    if (options.to === undefined) {
      for (const room of this.playing) sent = room.sendBytes(data) || sent;
      return sent;
    }
    for (const [room, sids] of this.split(targetsOf(options.to, null) ?? [])) sent = room.sendBytes(data, { to: sids }) || sent;
    return sent;
  }

  override keep(): void {
    throw new WordBombError("INVALID", NO_KEEP);
  }

  override async end(): Promise<void> {
    throw new WordBombError("INVALID", NO_END);
  }

  override async abort(): Promise<void> {
    throw new WordBombError("INVALID", NO_END);
  }

  enter(key: string, frame: Record<string, unknown>, ctx: HostedContext): HostedHandle {
    const { game: room, handle } = HostedGame.open<S, V, O, D>(key, { ...frame, resume: 0 }, { ...ctx, world: null, waiting: this.gathered(ctx.link) });
    this.links.set(room, ctx.link);
    this.all.set(key, room);
    this.sides.set(key, handle);
    room.state = this.current as S;
    room.on("join", ({ player }) => {
      if (this.playing.has(room)) this.come(player);
    });
    room.on("leave", ({ player, lost }) => this.go(player, lost));
    room.on("change", ({ player, previous }) => {
      if (!this.people.has(player.sid)) return;
      this.people.set(player.sid, player);
      this.toWorld((world) => world.join(player.sid, player));
      this.events.fire("change", { game: this, player, previous });
      this.tell();
    });
    room.on("start", () => this.begun(room));
    room.on("stop", () => this.over(room));
    room.on("close", () => {
      this.over(room);
      this.all.delete(key);
      this.sides.delete(key);
      this.links.delete(room);
      this.away.delete(room);
    });
    room.on("options", ({ options, previous }) => this.events.fire("options", { game: this, room, options, previous }));
    room.on("input", (e) => {
      if (this.people.has(e.player.sid)) this.events.fire("input", { ...e, game: this });
    });
    room.on("submit", (e) => {
      if (this.people.has(e.player.sid)) this.events.fire("submit", { ...e, game: this });
    });
    room.on("bytes", (e) => {
      if (!this.people.has(e.player.sid)) return;
      if (this.ctx.world) this.toWorld((world) => world.receive(e.player.sid, e.data));
      else this.events.fire("bytes", { ...e, game: this });
    });
    if (this.mailed) this.connect(room);
    return {
      ...handle,
      mount: () => {},
      kept: () => {},
      offline: () => {
        this.away.add(room);
        handle.offline();
      },
      reopen: (next) => {
        this.away.delete(room);
        handle.reopen(next);
      },
      begin: () => {
        room.settleLate(this.later, this.usual);
        if (room.started) this.begun(room);
      },
    };
  }

  shut(reason: HostedGameClosed["reason"]): void {
    for (const side of [...this.sides.values()]) side.close(reason);
    this.close(reason);
  }

  settle(): void {
    this.mount();
  }

  protected override mount(): void {
    const def = this.ctx.world;
    if (!def || this.lane) return;
    const port: HostPort = {
      settled: this.ctx.settled,
      now: () => this.ctx.clock.now(),
      send: (data, to) => this.route(data, to),
      fits: (bytes, frames, to, reserve) => this.fitsAll(bytes, frames, to, reserve === true),
      keeps: false,
      strict: true,
      keep: () => {},
      kept: () => null,
      gather: (on) => {
        this.together = on;
        if (on) return;
        for (const side of this.sides.values()) side.release();
        this.waiting.forEach((waiting) => Object.assign(waiting, { frames: 0, size: 0, out: 0, sends: 0 }));
      },
      limits: () => this.tightest(),
      away: (sid) => this.away.size > 0 && this.cut(this.home(sid)),
      prefer: (e, sid) => (e.owner !== null && this.people.get(e.owner)?.room === this.people.get(sid)?.room ? SAME_ROOM : 1),
      wait: (ms, run) => this.ctx.clock.after(ms, run),
    };
    const world = hostWorld<D>(def, port);
    world.on("error", (e) => this.ctx.failed(e));
    this.lane = world;
  }

  private gathered(link: GameLink): Waiting {
    const known = this.waiting.get(link);
    if (known) return known;
    const waiting = { frames: 0, size: 0, out: 0, sends: 0 };
    this.waiting.set(link, waiting);
    return waiting;
  }

  private tightest(): ReturnType<HostPort["limits"]> {
    const crowds = new Map<GameLink, { rooms: number; people: number }>();
    for (const room of this.playing) {
      const link = this.links.get(room);
      if (!link?.limits) continue;
      const crowd = crowds.get(link) ?? { rooms: 0, people: 0 };
      crowd.rooms++;
      for (const sid of room.players.keys()) if (this.people.get(sid)?.room === room.key) crowd.people++;
      crowds.set(link, crowd);
    }
    if (!crowds.size) return { frames: this.ctx.link.limits?.byteFrames ?? 0, bytes: this.ctx.link.limits?.byteMax ?? 0 };
    const least = { frames: Infinity, bytes: Infinity, rate: Infinity, each: Infinity };
    for (const [{ limits, budget }, { rooms, people }] of crowds) {
      if (!limits) continue;
      least.frames = Math.min(least.frames, limits.byteFrames);
      least.bytes = Math.min(least.bytes, limits.byteMax);
      const most = budget.most(limits.byteParts ? rooms : people, people);
      if (!most) continue;
      least.rate = Math.min(least.rate, most.rate);
      least.each = Math.min(least.each, most.each);
    }
    return { frames: least.frames, bytes: least.bytes, ...(least.rate < Infinity ? { rate: least.rate, each: least.each } : {}) };
  }

  private home(sid: string): HostedGame<S, V, O, D> | null {
    const player = this.people.get(sid);
    return player ? (this.all.get(player.room) ?? null) : null;
  }

  private split(to: Iterable<string>): Map<HostedGame<S, V, O, D>, string[]> {
    const out = new Map<HostedGame<S, V, O, D>, string[]>();
    for (const sid of to) {
      const room = this.home(sid);
      if (!room) continue;
      const sids = out.get(room);
      if (sids) sids.push(sid);
      else out.set(room, [sid]);
    }
    return out;
  }

  private reached(to: Iterable<string>): Map<HostedGame<S, V, O, D>, string[]> {
    const rooms = this.split(to);
    if (this.away.size) for (const room of [...rooms.keys()]) if (this.cut(room)) rooms.delete(room);
    return rooms;
  }

  private cut(room: HostedGame<S, V, O, D> | null): boolean {
    if (!room || !this.away.has(room)) return false;
    const own = this.links.get(room);
    let others = false;
    for (const [other, link] of this.links) {
      if (this.away.has(other)) continue;
      if (link === own) return false;
      others = true;
    }
    return others;
  }

  private route(data: Uint8Array, to: readonly string[] | undefined): boolean {
    const how = this.together ? "gather" : "push";
    const only = to?.length === 1 ? this.people.get(to[0] ?? "") : undefined;
    if (to && only) return this.sides.get(only.room)?.[how](data, to) ?? false;
    let sent = true;
    let any = false;
    for (const [room, sids] of this.reached(to ?? this.people.keys())) {
      any = true;
      sent = (this.sides.get(room.key)?.[how](data, sids) ?? false) && sent;
    }
    return any && sent;
  }

  private fitsAll(bytes: number, frames: number, to: readonly string[] | undefined, reserve: boolean): Fit {
    const rooms = this.reached(to ?? this.people.keys());
    if (!rooms.size && this.away.size) return "busy";
    let worst: Fit = "now";
    for (const [room, sids] of rooms) {
      const fit = this.sides.get(room.key)?.fits(bytes, frames, sids, reserve) ?? "busy";
      if (FITS.indexOf(fit) > FITS.indexOf(worst)) worst = fit;
    }
    return worst;
  }

  private begun(room: HostedGame<S, V, O, D>): void {
    if (this.playing.has(room)) return;
    this.playing.add(room);
    if (this.shown.length) room.details = this.shown;
    this.events.fire("start", { game: this, room });
    for (const player of [...room.players.values()]) this.come(player);
  }

  private over(room: HostedGame<S, V, O, D>): void {
    if (!this.playing.has(room)) return;
    for (const player of [...this.people.values()]) if (player.room === room.key) this.go(player);
    this.playing.delete(room);
    this.events.fire("stop", { game: this, room });
  }

  private come(player: HostedPlayer): void {
    const { sid } = player;
    if (this.people.has(sid)) {
      if (this.people.get(sid)?.room !== player.room) this.ctx.failed(new WordBombError("INVALID", `two rooms of the shared game have a player with session ${sid}, so the second one stays out`));
      return;
    }
    this.people.set(sid, player);
    this.all.get(player.room)?.view(sid, {} as V);
    this.toWorld((world) => world.join(sid, player));
    this.events.fire("join", { game: this, player });
    this.tell();
  }

  private go(player: HostedPlayer, lost = false): void {
    if (this.people.get(player.sid)?.room !== player.room) return;
    this.people.delete(player.sid);
    const room = this.all.get(player.room);
    if (room?.players.has(player.sid)) room.view(player.sid, {} as V);
    this.events.fire("leave", { game: this, player, ...(lost ? { lost } : {}) });
    this.toWorld((world) => world.leave(player.sid));
    this.tell();
  }

  private tell(): void {
    const spoken = new Set<string>();
    for (const player of this.people.values()) if (!player.spectating) spoken.add(player.language);
    const previous = this.tongues;
    if (spoken.size === previous.length && previous.every((language) => spoken.has(language))) return;
    if (!spoken.size) return;
    this.tongues = Object.freeze([...spoken].sort());
    this.events.fire("languages", { game: this, languages: this.tongues, previous });
  }

  private openMail(): void {
    if (this.mailed) return;
    this.mailed = true;
    for (const room of this.all.values()) this.connect(room);
  }

  private connect(room: HostedGame<S, V, O, D>): void {
    room.on("wire", ({ player, again }) => {
      if (this.people.has(player.sid)) this.events.fire("wire", { game: this, player, again });
    });
    for (const name of this.heard.keys()) this.listen(room, name);
  }

  private listen(room: HostedGame<S, V, O, D>, name: string): void {
    room.wire.on(name, ({ player, data }) => {
      if (!this.people.has(player.sid)) return;
      for (const fn of [...(this.heard.get(name) ?? [])]) attempt(() => fn({ game: this, player, data }), (e) => this.ctx.failed(e));
    });
  }
}

export interface ModeLink extends GameLink, Pick<AppLink, "on" | "greet" | "use" | "hello" | "recheck" | "allowed"> {}

interface HostedGamesContext {
  link: ModeLink;
  failed(e: unknown): void;
  publish(dir: string, world: boolean, files: Readonly<Record<string, string | URL>> | null): Promise<string>;
  watch(dir: string, changed: () => void, failed: (e: unknown) => void): () => void;
}

interface Held {
  key: string;
  frame: Record<string, unknown>;
  timer: Timer;
}

interface Common {
  enter(key: string, frame: Record<string, unknown>, ctx: HostedContext): HostedHandle;
  shut(): void;
}

interface Side {
  readonly link: GameLink;
  readonly games: Map<string, HostedHandle>;
  turn: number;
}

export interface DirectRooms {
  open(key: string, frame: Record<string, unknown>): void;
  receive(key: string, frame: Record<string, unknown>): void;
  bytes(key: string, body: Uint8Array): void;
  close(key: string): void;
}

type Opener = (key: string, frame: Record<string, unknown>, ctx: HostedContext) => { handle: HostedHandle; start(): unknown };

function codeOf(def: WorldDef): string[] {
  return Object.values(def.kinds ?? {}).flatMap((kind) => [kind.step, kind.tick, kind.at, kind.limit].filter((fn) => typeof fn === "function").map(String));
}

function clientDir(client: unknown): string {
  if (client instanceof URL) return client.protocol === "file:" ? fileURLToPath(client) : "";
  return typeof client === "string" && client.trim() ? resolve(client) : "";
}

export class HostedGames {
  private dir = "";
  private client = "";
  private publishing = false;
  private again = false;
  private publishTries = 0;
  private publishError = "";
  private publishTimer: Timer | null = null;
  private unwatch: (() => void) | null = null;
  private watching = false;
  private bare: Promise<void> | null = null;
  private asIs = false;
  private syncMs = SYNC_MS;
  private opener: Opener | null = null;
  private founder: ((ctx: HostedContext) => Common) | null = null;
  private common: Common | null = null;
  private options = ModeOptions.of(undefined);
  private refusedOptions = false;
  private world: WorldDef | null = null;
  private avatars = false;
  private lateJoin = true;
  private files: Readonly<Record<string, string | URL>> | null = null;
  private held: Held | null = null;
  private resuming = false;
  private byteless = false;
  private tickAt = 0;
  private ticked = 0;
  private stopped = false;
  private readonly differ = new Differ();
  private readonly own: Side;
  private readonly sides: Side[];
  private readonly games = new Map<string, HostedHandle>();
  private readonly unconfirmed = new Set<string>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private recheckTimer: Timer | null = null;
  private graceTimer: Timer | null = null;

  constructor(private readonly ctx: HostedGamesContext) {
    this.own = { link: ctx.link, games: this.games, turn: 0 };
    this.sides = [this.own];
    ctx.link.on("frame", (frame) => this.receive(frame));
    ctx.link.on("bytes", (bytes) => this.bytes(bytes));
    ctx.link.on("down", () => this.down());
    ctx.link.on("ready", () => this.ready());
    ctx.link.on("closed", () => this.stop());
    ctx.link.on("allowed", () => {
      if (!this.client) this.publish();
    });
  }

  get size(): number {
    return this.games.size;
  }

  get bundle(): string {
    return this.client;
  }

  get open(): boolean {
    return this.opener !== null && !this.stopped;
  }

  now(): number {
    return this.ctx.link.now();
  }

  get usual(): { options: Readonly<Record<string, unknown>>; lateJoin: boolean } {
    return { options: this.options.defaults, lateJoin: this.lateJoin };
  }

  direct(link: GameLink): DirectRooms {
    const side: Side = { link, games: new Map(), turn: 0 };
    this.sides.push(side);
    return {
      open: (key, frame) => {
        if (this.open && !side.games.has(key)) this.host(side, key, frame, null);
      },
      receive: (key, frame) => side.games.get(key)?.receive(str(frame.t), frame),
      bytes: (key, body) => side.games.get(key)?.bytes(body),
      close: (key) => this.drop(key, "closed", side),
    };
  }

  optionsOf(key: string): Readonly<Record<string, unknown>> | null {
    if (!this.opener) return null;
    return this.games.get(key)?.options() ?? this.options.defaults;
  }

  define<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}, D = unknown>(def: ModeDef<O, D>, handler: ModeHandler<S, V, O, D>): void {
    if (this.opener) throw new WordBombError("INVALID", "bot.mode was already called: an application hosts one game mode");
    const dir = clientDir(def?.client);
    if (!dir) throw invalid("client", "is the folder with your mode's index.html, as a path or a file URL");
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    const syncMs = wholeNumber(def.syncMs, "syncMs", SYNC_MIN, SYNC_MAX) ?? SYNC_MS;
    if (def.world !== undefined && (typeof def.world !== "object" || def.world === null || Array.isArray(def.world))) throw invalid("world", "is the world definition your client's world.js exports");
    if (def.avatars !== undefined && typeof def.avatars !== "boolean") throw invalid("avatars", "is true or false");
    if (def.lateJoin !== undefined && typeof def.lateJoin !== "boolean") throw invalid("lateJoin", "is true or false");
    if (def.shared !== undefined && typeof def.shared !== "boolean") throw invalid("shared", "is true or false");
    if (def.files !== undefined && (typeof def.files !== "object" || def.files === null || Array.isArray(def.files))) throw invalid("files", "maps bundle paths to files or folders on disk, like { \"lib\": new URL(\"./node_modules/x/dist/\", import.meta.url) }");
    const options = ModeOptions.of(def.options);
    const avatars = def.avatars === true;
    const lateJoin = def.lateJoin !== false;
    this.ctx.link.greet(
      () => {
        if (!this.client || this.refusedOptions) return null;
        this.resuming = !this.games.size;
        return { client: this.client, ...(options.wire ? { options: options.wire } : {}), ...(this.resuming ? { resume: true as const } : {}), ...(avatars ? { av: 1 as const } : {}), ...(lateJoin ? {} : { lj: 0 as const }) };
      },
      (reply) => {
        if (reasonOf(reply) !== "options") return null;
        this.refusedOptions = true;
        return options.refused(str(reply.at));
      },
    );
    this.syncMs = syncMs;
    this.options = options;
    this.world = def.world ?? null;
    this.avatars = avatars;
    this.lateJoin = lateJoin;
    this.files = def.files ?? null;
    this.dir = dir;
    this.opener = (key, frame, ctx) => {
      const { game, handle } = HostedGame.open<S, V, O, D>(key, frame, ctx);
      return {
        handle,
        start: () => {
          handle.mount();
          return handler(game);
        },
      };
    };
    if (def.shared === true) this.founder = (ctx) => {
      const game = SharedGame.found<S, V, O, D>(ctx, lateJoin);
      attempt(() => {
        game.settle();
        return handler(game);
      }, (e) => this.ctx.failed(e));
      return { enter: (key, frame, room) => game.enter(key, frame, room), shut: () => game.shut("closed") };
    };
    this.ctx.link.use("bot.mode hosts games");
    this.watching = def.watch === true;
    if (this.watching && def.world) this.bare = holds(dir, codeOf(def.world)).then((yes) => void (this.asIs = yes), () => {});
    this.publish();
    if (this.watching) this.unwatch = this.ctx.watch(dir, () => this.publish(), (e) => this.ctx.failed(e));
  }

  private stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.unwatch = null;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.closeAll();
    for (const side of this.sides) for (const key of [...side.games.keys()]) this.drop(key, "closed", side);
    this.common?.shut();
    this.common = null;
    this.founder = null;
  }

  closeAll(): void {
    this.stopGrace();
    this.stopRecheck();
    this.forget();
    this.unconfirmed.clear();
    for (const key of [...this.games.keys()]) this.drop(key, "lost");
  }

  private hold(key: string, frame: Record<string, unknown>): void {
    this.release();
    this.wait(key, frame);
  }

  private wait(key: string, frame: Record<string, unknown>, again = false): void {
    const until = REAL_CLOCK.now() + KEPT_WAIT_MS;
    const timer = setTimeout(() => {
      if (!again && REAL_CLOCK.now() - until > KEPT_LATE_MS) this.wait(key, frame, true);
      else this.release();
    }, KEPT_WAIT_MS);
    this.held = { key, frame, timer };
  }

  private release(kept: Uint8Array | null = null): void {
    const held = this.held;
    if (!held) return;
    this.forget();
    this.admit(held.key, held.frame, kept, true);
  }

  private forget(): void {
    if (this.held) clearTimeout(this.held.timer);
    this.held = null;
  }

  private bytes({ kind, k, body }: LinkBytes): void {
    if (kind === "k" && this.held?.key === k) {
      this.release(body);
      return;
    }
    this.release();
    const handle = this.games.get(k);
    if (kind === "k") handle?.kept(body);
    else handle?.bytes(body);
  }

  private receive(frame: Record<string, unknown>): void {
    this.release();
    const t = str(frame.t);
    const key = str(frame.k);
    if (!key) return;
    if (t === "open") {
      this.admit(key, frame);
      return;
    }
    const handle = this.games.get(key);
    if (!handle) return;
    if (t === "close") this.drop(key, "closed");
    else handle.receive(t, frame);
  }

  private down(): void {
    this.release();
    this.stopRecheck();
    for (const [key, handle] of this.games) {
      this.unconfirmed.add(key);
      handle.offline();
    }
    if (!this.games.size || this.graceTimer) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.closeAll();
    }, GRACE_MS);
  }

  private ready(): void {
    this.stopGrace();
    const byteless = this.world !== null && !this.ctx.link.limits?.byteMax;
    if (byteless && !this.byteless) this.ctx.failed(new WordBombError("INVALID", OLD_SERVER));
    this.byteless = byteless;
    if (this.client) this.shared();
    if (!this.unconfirmed.size) return;
    this.stopRecheck();
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      for (const key of [...this.unconfirmed]) this.drop(key, "lost");
    }, RECHECK_MS);
  }

  private publish(): void {
    if (!this.opener || this.stopped) return;
    if (this.publishing) {
      this.again = true;
      return;
    }
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    if (!this.ctx.link.allowed) {
      this.publishLater(MODE_OFF_MS);
      return;
    }
    this.publishing = true;
    this.again = false;
    const upload = () => this.ctx.publish(this.dir, this.world !== null, this.files);
    (this.bare ? this.bare.then(upload) : upload()).then(
      (hash) => {
        this.publishing = false;
        this.publishTries = 0;
        this.publishError = "";
        if (hash !== this.client) {
          this.client = hash;
          this.ctx.link.hello();
        }
        if (this.again) this.publish();
      },
      (e: unknown) => {
        this.publishing = false;
        const text = e instanceof Error ? e.message : String(e);
        if (text !== this.publishError) {
          this.publishError = text;
          this.ctx.failed(e);
        }
        if (this.again) {
          this.publish();
          return;
        }
        if ((e instanceof WordBombError && e.code === "INVALID") || this.stopped) return;
        const asked = e instanceof WordBombError ? (e.retryAfterMs ?? 0) : 0;
        const wait = Math.max(asked, Math.min(PUBLISH_RETRY_MS * 2 ** this.publishTries, PUBLISH_RETRY_MAX));
        this.publishTries++;
        this.publishLater(wait);
      },
    );
  }

  private publishLater(wait: number): void {
    this.publishTimer = setTimeout(() => {
      this.publishTimer = null;
      if (this.ctx.link.allowed) {
        this.publish();
        return;
      }
      const next = () => {
        if (!this.publishing) this.publish();
      };
      this.ctx.link.recheck().then(next, next);
    }, wait);
  }

  private admit(key: string, frame: Record<string, unknown>, kept: Uint8Array | null = null, released = false): void {
    if (!this.opener) return;
    this.unconfirmed.delete(key);
    const existing = this.games.get(key);
    if (existing) {
      existing.reopen(frame);
      return;
    }
    if (this.world && !this.founder && this.resuming && !released && flag(frame.resume)) {
      this.hold(key, frame);
      return;
    }
    this.host(this.own, key, frame, kept);
  }

  private host(side: Side, key: string, frame: Record<string, unknown>, kept: Uint8Array | null): void {
    const opener = this.opener;
    if (!opener) return;
    if (!this.ticker) this.tickAt = REAL_CLOCK.now();
    const common = this.shared();
    const ctx = this.context(side.link, () => this.drop(key, "lost", side));
    const { handle, start } = common ? { handle: common.enter(key, frame, ctx), start: () => {} } : opener(key, frame, ctx);
    side.games.set(key, handle);
    this.ticker ??= setInterval(() => this.tick(), this.syncMs);
    if (kept) handle.kept(kept);
    attempt(start, (e) => this.ctx.failed(e));
    handle.begin();
  }

  private context(link: GameLink, lost: () => void): HostedContext {
    return {
      link,
      clock: REAL_CLOCK,
      differ: this.differ,
      options: this.options,
      world: this.world,
      settled: !this.asIs,
      failed: (e) => this.ctx.failed(e),
      lost,
      eventWait: () => WINDOW_MS + 2 * this.syncMs,
      ticked: () => this.aged(),
    };
  }

  private shared(): Common | null {
    if (!this.common && this.founder) this.common = this.founder(this.context(this.ctx.link, () => {}));
    return this.common;
  }

  private drop(key: string, reason: HostedGameClosed["reason"], side = this.own): void {
    const handle = side.games.get(key);
    if (!handle) return;
    side.games.delete(key);
    if (side === this.own) this.unconfirmed.delete(key);
    if (this.ticker && this.sides.every(({ games }) => !games.size)) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    handle.close(reason);
  }

  private aged(): number {
    return this.ticked + Math.min(REAL_CLOCK.now() - this.tickAt, 2 * this.syncMs);
  }

  private tick(): void {
    const now = REAL_CLOCK.now();
    this.ticked = this.aged();
    this.tickAt = now;
    for (const side of this.sides) this.syncSide(side, now);
  }

  private syncSide(side: Side, now: number): void {
    const handles = [...side.games.values()];
    const n = handles.length;
    if (!n || !side.link.limits) return;
    const first = side.turn % n;
    for (let i = 0; i < n; i++) {
      const at = (first + i) % n;
      if (handles[at]?.sync(now) === "app") {
        side.turn = at;
        return;
      }
    }
    side.turn = first + 1;
  }

  private stopRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
  }

  private stopGrace(): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}
