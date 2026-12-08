import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Emitter } from "./emitter.js";
import { invalid, refusal, WordBombError } from "./errors.js";
import type { AppLimits, AppLink } from "./link.js";
import type { AppBudget } from "./pace.js";
import { ModeOptions, type OptionDefs, type OptionValues } from "./options.js";
import { Window } from "./pace.js";
import { applyPatch, Differ, isObject, type Patch } from "./patch.js";
import { reasonOf } from "./realtime.js";
import { list, oncePerText, record, str, wholeNumber } from "./util.js";

const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const SYNC_MS = 100;
const SYNC_MIN = 50;
const SYNC_MAX = 1000;
const RANKING_MAX = 64;
const SCORE_MAX = 1_000_000_000;
const SID = /^[A-Za-z0-9_-]{1,32}$/;
const EVENT_WAIT_MS = 1000;
const DROP_STREAK_MS = 2000;
const DROP_BACKOFF_MS = 250;
const DROP_BACKOFF_MAX = 5000;
const BUSY_MS = 1000;
const QUOTA_REPEAT_MS = 60000;
const RECHECK_MS = 45000;
const GRACE_MS = 60000;
const PUBLISH_RETRY_MS = 1000;
const PUBLISH_RETRY_MAX = 60000;

type Shape = Record<string, unknown>;
type Timer = ReturnType<typeof setTimeout>;
type Step = "idle" | "sent" | "room" | "app";

export interface ModeDef<O extends OptionDefs = {}> {
  client: string | URL;
  watch?: boolean;
  syncMs?: number;
  options?: O;
}

export type ModeHandler<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> = (game: HostedGame<S, V, O>) => unknown;

export interface HostedPlayer {
  readonly sid: string;
  readonly userId: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
}

export interface HostedPlayerEvent<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  player: HostedPlayer;
}

export interface HostedPlayerChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> extends HostedPlayerEvent<S, V, O> {
  previous: HostedPlayer;
}

export interface HostedInput<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  player: HostedPlayer;
  name: string;
  data: unknown;
}

export interface HostedSubmit<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  player: HostedPlayer;
  word: string;
  typed: string;
  valid: boolean;
  folded: boolean;
  categories: string[];
  data: unknown;
}

export interface HostedGameClosed<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  reason: "closed" | "lost";
}

export interface HostedOptionsChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  options: OptionValues<O>;
  previous: OptionValues<O>;
}

export interface HostedLanguagesChange<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  game: HostedGame<S, V, O>;
  languages: readonly string[];
  previous: readonly string[];
}

export interface HostedGameEvents<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  join: HostedPlayerEvent<S, V, O>;
  leave: HostedPlayerEvent<S, V, O>;
  change: HostedPlayerChange<S, V, O>;
  start: { game: HostedGame<S, V, O> };
  stop: { game: HostedGame<S, V, O> };
  close: HostedGameClosed<S, V, O>;
  input: HostedInput<S, V, O>;
  submit: HostedSubmit<S, V, O>;
  options: HostedOptionsChange<S, V, O>;
  languages: HostedLanguagesChange<S, V, O>;
}

export interface EmitOptions {
  to?: string | Iterable<string>;
}

export interface MatchResult {
  ranking: Iterable<string>;
  outcome?: "win" | "loss";
  scores?: Readonly<Record<string, number>> | ReadonlyMap<string, number>;
}

interface SeatBudget {
  frames: Window;
  bytes: Window;
}

interface RoomBudget {
  limits: AppLimits;
  frames: Window;
  events: Window;
  bytes: Window;
  seats: Map<string, SeatBudget>;
}

interface Charge {
  count: "frames" | "events" | "views";
  room: number;
  seats: ReadonlyArray<readonly [string, number]>;
  bytes: number;
  out: number;
  sends: number;
}

class GameEvents<S extends object, V extends object, O extends OptionDefs> extends Emitter<HostedGameEvents<S, V, O>> {
  constructor(private readonly failed: (e: unknown) => void) {
    super();
  }

  fire<K extends keyof HostedGameEvents<S, V, O>>(event: K, payload: HostedGameEvents<S, V, O>[K]): void {
    this.emit(event, payload);
  }

  protected override fault(_event: keyof HostedGameEvents<S, V, O>, e: unknown): void {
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
}

interface Queued {
  name: string;
  json: string | undefined;
  to: string[] | null;
  at: number;
}

export interface GameClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
}

export interface GameLink {
  readonly limits: AppLimits | null;
  readonly budget: AppBudget;
  now(): number;
  send(frame: string, bytes?: number, out?: number, sends?: number): boolean;
  request(t: string, body: Record<string, unknown>): Promise<Record<string, unknown>>;
}

const REAL_CLOCK: GameClock = {
  now: () => Date.now(),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  every: (ms, fn) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

export interface HostedContext {
  link: GameLink;
  clock: GameClock;
  differ: Differ;
  options: ModeOptions;
  failed(e: unknown): void;
  lost(): void;
  eventWait(): number;
}

export interface HostedHandle {
  begin(): void;
  sync(now: number): Step;
  reopen(frame: Record<string, unknown>): void;
  offline(): void;
  receive(t: string, frame: Record<string, unknown>): void;
  close(reason: HostedGameClosed["reason"]): void;
}

const flag = (value: unknown) => value === 1 || value === true;
const counter = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null);

function playerOf(value: unknown, language: string): HostedPlayer | null {
  const p = record(value);
  const sid = str(p.s);
  if (!sid) return null;
  return Object.freeze({ sid, userId: str(p.u), name: str(p.n) || "Guest", language: str(p.l) || language, spectating: flag(p.sp) });
}

function samePlayer(a: HostedPlayer, b: HostedPlayer): boolean {
  return a.userId === b.userId && a.name === b.name && a.language === b.language && a.spectating === b.spectating;
}

function doc(): Doc {
  return { sent: undefined, full: true, hold: 0, drops: 0, droppedAt: 0, fullBytes: 0, patchBytes: 0, patches: 0 };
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

export class HostedGame<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}> {
  readonly key: string;
  readonly resumed: boolean;
  readonly used = new Set<string>();
  private lang: string;
  private langs: readonly string[];
  private values: OptionValues<O>;
  private running: boolean;
  private matchNo: number;
  private current: object;
  private readonly stateDoc = doc();
  private open = true;
  private live = true;
  private readonly roster = new Map<string, HostedPlayer>();
  private readonly views = new Map<string, ViewSlot>();
  private readonly events = new GameEvents<S, V, O>((e) => this.ctx.failed(e));
  private readonly queue: Queued[] = [];
  private readonly firstTime = oncePerText();
  private budget: RoomBudget | null = null;
  private scope = new AbortController();
  private quotas = 0;
  private quotaAt = 0;
  private readonly timers = new Set<() => void>();

  static open<S extends object, V extends object, O extends OptionDefs>(key: string, frame: Record<string, unknown>, ctx: HostedContext): { game: HostedGame<S, V, O>; handle: HostedHandle } {
    const game = new HostedGame<S, V, O>(key, frame, ctx);
    const handle: HostedHandle = {
      begin: () => game.begin(),
      sync: (now) => game.sync(now),
      reopen: (next) => game.reopen(next),
      offline: () => game.offline(),
      receive: (t, next) => game.receive(t, next),
      close: (reason) => game.close(reason),
    };
    return { game, handle };
  }

  private constructor(
    key: string,
    frame: Record<string, unknown>,
    private readonly ctx: HostedContext,
  ) {
    this.key = key;
    this.lang = str(frame.locale) || "en-US";
    this.running = flag(frame.started);
    this.matchNo = counter(frame.match) ?? 0;
    this.values = ctx.options.read(frame.o) as OptionValues<O>;
    this.resumed = flag(frame.resume) && isObject(record(frame.state).f);
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang);
      if (player) this.roster.set(player.sid, player);
    }
    this.langs = this.seatedLanguages();
    this.current = (this.resumed && rebuild(frame.state)) || {};
    if (!this.resumed) return;
    for (const [sid, log] of Object.entries(record(frame.views))) {
      const value = this.roster.has(sid) ? rebuild(log) : null;
      if (value) this.views.set(sid, { sid, value, at: 0, ...doc() });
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

  get options(): OptionValues<O> {
    return this.values;
  }

  get languages(): readonly string[] {
    return this.langs;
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

  on<K extends keyof HostedGameEvents<S, V, O>>(event: K, fn: (payload: HostedGameEvents<S, V, O>[K]) => unknown): () => void {
    return this.events.on(event, fn);
  }

  once<K extends keyof HostedGameEvents<S, V, O>>(event: K, fn: (payload: HostedGameEvents<S, V, O>[K]) => unknown): () => void {
    return this.events.once(event, fn);
  }

  off<K extends keyof HostedGameEvents<S, V, O>>(event: K, fn: (payload: HostedGameEvents<S, V, O>[K]) => unknown): void {
    this.events.off(event, fn);
  }

  view(sid: string, next?: V): V {
    if (!this.roster.has(sid)) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in game ${this.key}`);
    if (next !== undefined && !isObject(next)) throw invalid("view", "must be an object");
    let slot = this.views.get(sid);
    if (!slot) {
      slot = { sid, value: next ?? {}, at: 0, ...doc() };
      this.views.set(sid, slot);
    } else if (next !== undefined) {
      slot.value = next;
    }
    return slot.value as V;
  }

  after(ms: number, fn: () => unknown): () => void {
    checkMs(ms, 0);
    if (typeof fn !== "function") throw invalid("fn", "must be a function");
    if (!this.open) return () => {};
    const cancel = this.ctx.clock.after(ms, () => {
      this.timers.delete(cancel);
      attempt(fn, (e) => this.ctx.failed(e));
    });
    return this.keep(cancel);
  }

  every(ms: number, fn: () => unknown): () => void {
    checkMs(ms, 1);
    if (typeof fn !== "function") throw invalid("fn", "must be a function");
    if (!this.open) return () => {};
    return this.keep(this.ctx.clock.every(ms, () => attempt(fn, (e) => this.ctx.failed(e))));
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
    let to: string[] | null = null;
    if (options.to !== undefined) {
      to = typeof options.to === "string" ? [options.to] : [...options.to];
      if (to.some((sid) => typeof sid !== "string" || !sid)) throw invalid("to", "is a session id or a list of them");
      if (limits && new Set(to).size > limits.targets) throw invalid("to", `lists at most ${limits.targets} players; leave it out to send to everyone`);
    }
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
    const targets = to ? this.seated(to) : null;
    if (targets && !targets.length) return false;
    const now = this.ctx.clock.now();
    this.prune(now);
    if (this.queue.length >= limits.events) {
      this.report("RATE_LIMITED", `more than ${limits.events} events were waiting for the rate limits, so the newest were dropped`);
      return false;
    }
    this.queue.push({ name, json, to: targets, at: now });
    return true;
  }

  async end(result: MatchResult): Promise<void> {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `game ${this.key} is closed`);
    if (!isObject(result)) throw invalid("end", "takes { ranking, outcome, scores }, and abort() ends a match with no results");
    const { outcome } = result;
    if (outcome !== undefined && outcome !== "win" && outcome !== "loss") throw invalid("outcome", 'is "win", "loss" or left out');
    const r = rankingOf(result.ranking);
    if (!r.length && outcome !== "loss") throw invalid("ranking", 'is empty, which only an outcome of "loss" may be. abort() ends a match with no results');
    const sc = scoresOf(result.scores, r);
    await this.finish({ k: this.key, r, ...(outcome ? { out: outcome } : {}), ...(sc ? { sc } : {}) });
  }

  async abort(): Promise<void> {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `game ${this.key} is closed`);
    await this.finish({ k: this.key, r: [] });
  }

  private async finish(body: Record<string, unknown>): Promise<void> {
    this.flush();
    const reply = await this.ctx.link.request("end", body);
    if (reply.ok !== true) throw refusal("end", reasonOf(reply));
  }

  private begin(): void {
    if (!this.open) return;
    for (const player of this.roster.values()) this.events.fire("join", { game: this, player });
    if (this.running) this.events.fire("start", { game: this });
  }

  private seated(to: readonly string[]): string[] {
    const out: string[] = [];
    for (const sid of to) if (this.roster.has(sid) && !out.includes(sid)) out.push(sid);
    return out;
  }

  private keep(cancel: () => void): () => void {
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
    if (!this.budget || this.budget.limits !== limits) this.budget = { limits, frames: Window.of(limits.frames), events: Window.of(limits.events), bytes: Window.of(limits.bytes), seats: new Map() };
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
    if ((charge.count !== "views" && !room[charge.count].fits(1, now)) || !room.bytes.fits(charge.room, now)) return "room";
    for (const [sid, bytes] of charge.seats) {
      const seat = this.seat(room, sid);
      if (!seat.bytes.fits(bytes, now) || (charge.count === "views" && !seat.frames.fits(1, now))) return "room";
    }
    if (!this.ctx.link.budget.fits(charge.bytes, now, charge.out, charge.sends)) return "app";
    return null;
  }

  private deliver(room: RoomBudget, frame: string, charge: Charge, now: number): Step {
    const over = this.admit(room, charge, now);
    if (over) return over;
    if (!this.ctx.link.send(frame, charge.bytes, charge.out, charge.sends)) return "room";
    if (charge.count !== "views") room[charge.count].take(1, now);
    if (charge.room) room.bytes.take(charge.room, now);
    for (const [sid, bytes] of charge.seats) {
      const seat = this.seat(room, sid);
      seat.bytes.take(bytes, now);
      if (charge.count === "views") seat.frames.take(1, now);
    }
    return "sent";
  }

  private sync(now: number): Step {
    if (!this.open || !this.live) return "idle";
    const limits = this.ctx.link.limits;
    if (!limits) return "idle";
    const room = this.roomBudget(limits);
    this.prune(now);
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
    const step = this.deliver(room, frame, { count: "frames", room: size, seats: [], bytes, out: size * this.roster.size, sends: this.roster.size }, now);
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
    const slots = [...this.views.values()].sort((a, b) => a.at - b.at);
    const taken: Array<{ slot: ViewSlot; next: unknown; kind: "f" | "p"; cost: number }> = [];
    const seats: Array<readonly [string, number]> = [];
    let body = "";
    let bytes = Buffer.byteLength(head);
    let out = 0;
    for (const slot of slots) {
      if (now < slot.hold) continue;
      const seat = this.seat(room, slot.sid);
      if (!seat.frames.fits(1, now)) continue;
      if (!this.changed(d, slot, slot.value, `view of ${slot.sid}`, limits.viewMax)) continue;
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
    const step = this.deliver(room, head + body, { count: "views", room: 0, seats, bytes, out, sends: taken.length }, now);
    if (step !== "sent") return step;
    for (const { slot, next, kind, cost } of taken) {
      this.logged(slot, next, kind, cost);
      slot.at = now;
    }
    return "sent";
  }

  private syncEvents(now: number, room: RoomBudget): Step {
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      const to = next.to ? this.seated(next.to) : null;
      if (to && !to.length) {
        this.queue.shift();
        continue;
      }
      const frame = `e ${this.key} ${next.name}${to ? ` ${to.join(",")}` : ""}\n${next.json ?? ""}`;
      const data = next.json ? Buffer.byteLength(next.json) : 0;
      const sends = to ? to.length : this.roster.size;
      const step = this.deliver(room, frame, { count: "events", room: to ? 0 : data, seats: to ? to.map((sid) => [sid, data] as const) : [], bytes: Buffer.byteLength(frame), out: data * sends, sends }, now);
      if (step !== "sent") return step;
      this.queue.shift();
    }
    return "idle";
  }

  private prune(now: number): void {
    const wait = this.ctx.eventWait();
    let n = 0;
    while (n < this.queue.length && now - (this.queue[n]?.at ?? now) > wait) n++;
    if (!n) return;
    this.queue.splice(0, n);
    this.report("RATE_LIMITED", `events waited over ${wait} ms for the rate limits and were dropped`);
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
  }

  private reopen(frame: Record<string, unknown>): void {
    if (!this.open) return;
    this.lang = str(frame.locale) || this.lang;
    const next = new Map<string, HostedPlayer>();
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang);
      if (player) next.set(player.sid, player);
    }
    for (const sid of [...this.roster.keys()]) if (!next.has(sid)) this.leave(sid);
    for (const player of next.values()) this.join(player);
    this.relanguage();
    this.live = true;
    for (const slot of [this.stateDoc, ...this.views.values()]) {
      slot.full = true;
      slot.hold = 0;
      slot.drops = 0;
    }
    const started = flag(frame.started);
    const match = counter(frame.match);
    if (!started || (match !== null && match !== this.matchNo)) this.setStarted(false);
    this.setOptions(frame.o);
    this.track(started, match);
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
    if (started) {
      this.used.clear();
      this.events.fire("start", { game: this });
      return;
    }
    this.endScope(true);
    this.events.fire("stop", { game: this });
  }

  private setOptions(raw: unknown): void {
    const options = this.ctx.options.read(raw) as OptionValues<O>;
    const previous = this.values;
    if (this.ctx.options.same(options, previous)) return;
    this.values = options;
    this.events.fire("options", { game: this, options, previous });
  }

  private join(player: HostedPlayer): void {
    const previous = this.roster.get(player.sid);
    if (previous && samePlayer(previous, player)) return;
    this.roster.set(player.sid, player);
    if (previous) this.events.fire("change", { game: this, player, previous });
    else this.events.fire("join", { game: this, player });
    this.relanguage();
  }

  private leave(sid: string): void {
    const player = this.roster.get(sid);
    if (!player) return;
    this.roster.delete(sid);
    this.views.delete(sid);
    this.budget?.seats.delete(sid);
    this.events.fire("leave", { game: this, player });
    this.relanguage();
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
        const player = playerOf(frame.p, this.lang);
        if (player) this.join(player);
        return;
      }
      case "leave":
        this.leave(str(frame.s));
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
    if (player && name) this.events.fire("input", { game: this, player, name, data: frame.d });
  }

  private submit(frame: Record<string, unknown>): void {
    const player = this.roster.get(str(frame.s));
    const typed = str(frame.w);
    if (!player || !typed) return;
    const word = str(frame.rw);
    const categories = list(frame.cat).filter((c): c is string => typeof c === "string");
    this.events.fire("submit", { game: this, player, word, typed, valid: flag(frame.ok), folded: flag(frame.fo), categories, data: frame.d });
  }

  private close(reason: HostedGameClosed["reason"]): void {
    if (!this.open) return;
    this.open = false;
    this.live = false;
    this.views.clear();
    this.queue.length = 0;
    this.endScope(false);
    this.events.fire("close", { game: this, reason });
  }
}

interface HostedGamesContext {
  link: AppLink;
  failed(e: unknown): void;
  publish(dir: string): Promise<string>;
  watch(dir: string, changed: () => void, failed: (e: unknown) => void): () => void;
}

type Opener = (key: string, frame: Record<string, unknown>, ctx: HostedContext) => { handle: HostedHandle; start(): unknown };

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
  private syncMs = SYNC_MS;
  private opener: Opener | null = null;
  private options = ModeOptions.of(undefined);
  private refusedOptions = false;
  private turn = 0;
  private stopped = false;
  private readonly differ = new Differ();
  private readonly games = new Map<string, HostedHandle>();
  private readonly unconfirmed = new Set<string>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private recheckTimer: Timer | null = null;
  private graceTimer: Timer | null = null;

  constructor(private readonly ctx: HostedGamesContext) {
    ctx.link.on("frame", (frame) => this.receive(frame));
    ctx.link.on("down", () => this.down());
    ctx.link.on("ready", () => this.ready());
    ctx.link.on("closed", () => this.stop());
  }

  get size(): number {
    return this.games.size;
  }

  define<S extends object = Shape, V extends object = Shape, O extends OptionDefs = {}>(def: ModeDef<O>, handler: ModeHandler<S, V, O>): void {
    if (this.opener) throw new WordBombError("INVALID", "bot.mode was already called: an application hosts one game mode");
    const dir = clientDir(def?.client);
    if (!dir) throw invalid("client", "is the folder with your mode's index.html, as a path or a file URL");
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    this.syncMs = wholeNumber(def.syncMs, "syncMs", SYNC_MIN, SYNC_MAX) ?? SYNC_MS;
    const options = ModeOptions.of(def.options);
    this.options = options;
    this.dir = dir;
    this.opener = (key, frame, ctx) => {
      const { game, handle } = HostedGame.open<S, V, O>(key, frame, ctx);
      return { handle, start: () => handler(game) };
    };
    this.ctx.link.greet(
      () => (this.client && !this.refusedOptions ? { client: this.client, ...(options.wire ? { options: options.wire } : {}), ...(this.games.size ? {} : { resume: true as const }) } : null),
      (reply) => {
        if (reasonOf(reply) !== "options") return null;
        this.refusedOptions = true;
        return options.refused(str(reply.at));
      },
    );
    this.ctx.link.use("bot.mode hosts games");
    this.publish();
    if (def.watch === true) this.unwatch = this.ctx.watch(dir, () => this.publish(), (e) => this.ctx.failed(e));
  }

  private stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.unwatch = null;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.closeAll();
  }

  closeAll(): void {
    this.stopGrace();
    this.stopRecheck();
    this.unconfirmed.clear();
    for (const key of [...this.games.keys()]) this.drop(key, "lost");
  }

  private receive(frame: Record<string, unknown>): void {
    const t = str(frame.t);
    const key = str(frame.k);
    if (!key) return;
    if (t === "open") {
      this.open(key, frame);
      return;
    }
    const handle = this.games.get(key);
    if (!handle) return;
    if (t === "close") this.drop(key, "closed");
    else handle.receive(t, frame);
  }

  private down(): void {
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
    this.publishing = true;
    this.again = false;
    this.ctx.publish(this.dir).then(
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
        this.publishTimer = setTimeout(() => {
          this.publishTimer = null;
          this.publish();
        }, wait);
      },
    );
  }

  private open(key: string, frame: Record<string, unknown>): void {
    const opener = this.opener;
    if (!opener) return;
    this.unconfirmed.delete(key);
    const existing = this.games.get(key);
    if (existing) {
      existing.reopen(frame);
      return;
    }
    const { handle, start } = opener(key, frame, {
      link: this.ctx.link,
      clock: REAL_CLOCK,
      differ: this.differ,
      options: this.options,
      failed: (e) => this.ctx.failed(e),
      lost: () => this.drop(key, "lost"),
      eventWait: () => Math.max(EVENT_WAIT_MS, 2 * this.syncMs),
    });
    this.games.set(key, handle);
    this.ticker ??= setInterval(() => this.tick(), this.syncMs);
    attempt(start, (e) => this.ctx.failed(e));
    handle.begin();
  }

  private drop(key: string, reason: HostedGameClosed["reason"]): void {
    const handle = this.games.get(key);
    if (!handle) return;
    this.games.delete(key);
    this.unconfirmed.delete(key);
    if (!this.games.size && this.ticker) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
    handle.close(reason);
  }

  private tick(): void {
    const handles = [...this.games.values()];
    const n = handles.length;
    if (!n || !this.ctx.link.limits) return;
    const now = Date.now();
    const first = this.turn % n;
    for (let i = 0; i < n; i++) {
      const at = (first + i) % n;
      if (handles[at]?.sync(now) === "app") {
        this.turn = at;
        return;
      }
    }
    this.turn = first + 1;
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
