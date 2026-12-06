import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Emitter } from "./emitter.js";
import { invalid, MODE_OFF_TEXT, refusal, WordBombError } from "./errors.js";
import { AppBudget, PACE, Window } from "./pace.js";
import { applyPatch, Differ, isObject, type Patch } from "./patch.js";
import { reasonOf, requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { list, record, str, wholeNumber } from "./util.js";

const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const SYNC_MS = 100;
const SYNC_MIN = 50;
const SYNC_MAX = 1000;
const FRAME_MAX = 65536;
const RANKING_MAX = 64;
const EVENT_WAIT_MS = 1000;
const DROP_STREAK_MS = 2000;
const DROP_BACKOFF_MS = 250;
const DROP_BACKOFF_MAX = 5000;
const BUSY_MS = 1000;
const QUOTA_REPEAT_MS = 60000;
const REANNOUNCE_WAIT = 45000;
const GRACE_MS = 60000;
const READY_RETRY_MS = 2000;
const READY_RETRY_MAX = 15000;
const PUBLISH_RETRY_MS = 1000;
const PUBLISH_RETRY_MAX = 60000;
const PROBLEMS_MAX = 32;

type Shape = Record<string, unknown>;
type Timer = ReturnType<typeof setTimeout>;
type Step = "idle" | "sent" | "room" | "app";

export interface ModeDef {
  client: string | URL;
  watch?: boolean;
  syncMs?: number;
}

export type ModeHandler<S extends object = Shape, V extends object = Shape> = (game: HostedGame<S, V>) => unknown;

export interface HostedPlayer {
  readonly sid: string;
  readonly userId: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
}

export interface HostedPlayerEvent<S extends object = Shape, V extends object = Shape> {
  game: HostedGame<S, V>;
  player: HostedPlayer;
}

export interface HostedPlayerChange<S extends object = Shape, V extends object = Shape> extends HostedPlayerEvent<S, V> {
  previous: HostedPlayer;
}

export interface HostedInput<S extends object = Shape, V extends object = Shape> {
  game: HostedGame<S, V>;
  player: HostedPlayer;
  name: string;
  data: unknown;
}

export interface HostedSubmit<S extends object = Shape, V extends object = Shape> {
  game: HostedGame<S, V>;
  player: HostedPlayer;
  word: string;
  typed: string;
  valid: boolean;
  folded: boolean;
  categories: string[];
}

export interface HostedGameClosed<S extends object = Shape, V extends object = Shape> {
  game: HostedGame<S, V>;
  reason: "closed" | "lost";
}

export interface HostedGameEvents<S extends object = Shape, V extends object = Shape> {
  join: HostedPlayerEvent<S, V>;
  leave: HostedPlayerEvent<S, V>;
  change: HostedPlayerChange<S, V>;
  start: { game: HostedGame<S, V> };
  stop: { game: HostedGame<S, V> };
  close: HostedGameClosed<S, V>;
  input: HostedInput<S, V>;
  submit: HostedSubmit<S, V>;
}

export interface EmitOptions {
  to?: string | Iterable<string>;
}

interface ModeLimits {
  frames: number;
  events: number;
  bytes: number;
  appFrames: number;
  appBytes: number;
  rooms: number;
  stateMax: number;
  viewMax: number;
  eventMax: number;
  ops: number;
  targets: number;
}

const LIMIT_KEYS = ["frames", "events", "bytes", "appFrames", "appBytes", "rooms", "stateMax", "viewMax", "eventMax", "ops", "targets"] as const;

function limitsOf(value: unknown): ModeLimits | null {
  const r = record(value);
  const at = (key: keyof ModeLimits) => {
    const n = r[key];
    return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : 0;
  };
  const limits: ModeLimits = {
    frames: at("frames"),
    events: at("events"),
    bytes: at("bytes"),
    appFrames: at("appFrames"),
    appBytes: at("appBytes"),
    rooms: at("rooms"),
    stateMax: at("stateMax"),
    viewMax: at("viewMax"),
    eventMax: at("eventMax"),
    ops: at("ops"),
    targets: at("targets"),
  };
  return LIMIT_KEYS.every((key) => limits[key] > 0) ? limits : null;
}

function sameLimits(a: ModeLimits | null, b: ModeLimits): boolean {
  return !!a && LIMIT_KEYS.every((key) => a[key] === b[key]);
}

interface RoomBudget {
  frames: Window;
  events: Window;
  bytes: Window;
}

class GameEvents<S extends object, V extends object> extends Emitter<HostedGameEvents<S, V>> {
  constructor(private readonly failed: (e: unknown) => void) {
    super();
  }

  fire<K extends keyof HostedGameEvents<S, V>>(event: K, payload: HostedGameEvents<S, V>[K]): void {
    this.emit(event, payload);
  }

  protected override fault(_event: keyof HostedGameEvents<S, V>, e: unknown): void {
    this.failed(e);
  }
}

interface Doc {
  sent: unknown;
  full: boolean;
  at: number;
  hold: number;
  drops: number;
  droppedAt: number;
}

interface ViewSlot extends Doc {
  sid: string;
  value: object;
}

interface Queued {
  name: string;
  json: string | undefined;
  to: string[] | null;
  at: number;
}

interface HostedContext {
  differ: Differ;
  send(json: string): boolean;
  request(e: string, d: unknown): Promise<unknown>;
  failed(e: unknown): void;
  lost(): void;
  now(): number;
  limits(): ModeLimits | null;
  app: AppBudget;
  eventWait(): number;
}

interface HostedHandle {
  begin(): void;
  sync(now: number): Step;
  reopen(frame: Record<string, unknown>): void;
  offline(): void;
  receive(e: string, frame: Record<string, unknown>): void;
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
  return { sent: undefined, full: true, at: 0, hold: 0, drops: 0, droppedAt: 0 };
}

function rebuild(log: unknown): Shape | null {
  const l = record(log);
  const base = isObject(l.f) ? l.f : {};
  const ops: Patch[] = [];
  for (const p of list(l.ps)) for (const op of list(p)) if (Array.isArray(op) && Array.isArray(op[0])) ops.push(op.length > 1 ? [op[0], op[1]] : [op[0]]);
  try {
    const value = applyPatch(base, ops);
    return isObject(value) ? value : null;
  } catch {
    return isObject(l.f) ? l.f : null;
  }
}

function checkMs(ms: number, min: number): void {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < min) throw invalid("ms", `is a number of milliseconds, at least ${min}`);
}

export class HostedGame<S extends object = Shape, V extends object = Shape> {
  readonly key: string;
  readonly resumed: boolean;
  private readonly quoted: string;
  private lang: string;
  private running: boolean;
  private matchNo: number | null;
  private current: object;
  private readonly stateDoc = doc();
  private open = true;
  private live = true;
  private readonly roster = new Map<string, HostedPlayer>();
  private readonly views = new Map<string, ViewSlot>();
  private readonly events = new GameEvents<S, V>((e) => this.ctx.failed(e));
  private readonly queue: Queued[] = [];
  private readonly problems = new Set<string>();
  private budget: RoomBudget | null = null;
  private budgetFor: ModeLimits | null = null;
  private scope = new AbortController();
  private quotas = 0;
  private quotaAt = 0;
  private readonly timeouts = new Set<Timer>();
  private readonly intervals = new Set<ReturnType<typeof setInterval>>();

  static open<S extends object, V extends object>(key: string, frame: Record<string, unknown>, ctx: HostedContext): { game: HostedGame<S, V>; handle: HostedHandle } {
    const game = new HostedGame<S, V>(key, frame, ctx);
    const handle: HostedHandle = {
      begin: () => game.begin(),
      sync: (now) => game.sync(now),
      reopen: (next) => game.reopen(next),
      offline: () => game.offline(),
      receive: (e, next) => game.receive(e, next),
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
    this.quoted = JSON.stringify(key);
    this.lang = str(frame.locale) || "en-US";
    this.running = flag(frame.started);
    this.matchNo = counter(frame.match);
    this.resumed = flag(frame.resume) && isObject(record(frame.state).f);
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang);
      if (player) this.roster.set(player.sid, player);
    }
    this.current = (this.resumed && rebuild(frame.state)) || {};
    if (!this.resumed) return;
    for (const [sid, log] of Object.entries(record(frame.views))) {
      const value = this.roster.has(sid) ? rebuild(log) : null;
      if (value) this.views.set(sid, { sid, value, ...doc() });
    }
  }

  get language(): string {
    return this.lang;
  }

  get started(): boolean {
    return this.running;
  }

  get match(): number {
    return this.matchNo ?? 0;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get players(): ReadonlyMap<string, HostedPlayer> {
    return this.roster;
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

  on<K extends keyof HostedGameEvents<S, V>>(event: K, fn: (payload: HostedGameEvents<S, V>[K]) => unknown): () => void {
    return this.events.on(event, fn);
  }

  once<K extends keyof HostedGameEvents<S, V>>(event: K, fn: (payload: HostedGameEvents<S, V>[K]) => unknown): () => void {
    return this.events.once(event, fn);
  }

  off<K extends keyof HostedGameEvents<S, V>>(event: K, fn: (payload: HostedGameEvents<S, V>[K]) => unknown): void {
    this.events.off(event, fn);
  }

  view(sid: string, next?: V): V {
    if (!this.roster.has(sid)) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in game ${this.key}`);
    if (next !== undefined && !isObject(next)) throw invalid("view", "must be an object");
    let slot = this.views.get(sid);
    if (!slot) {
      slot = { sid, value: next ?? {}, ...doc() };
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
    const timer = setTimeout(() => {
      this.timeouts.delete(timer);
      this.run(fn);
    }, ms);
    this.timeouts.add(timer);
    return () => {
      if (this.timeouts.delete(timer)) clearTimeout(timer);
    };
  }

  every(ms: number, fn: () => unknown): () => void {
    checkMs(ms, 1);
    if (typeof fn !== "function") throw invalid("fn", "must be a function");
    if (!this.open) return () => {};
    const timer = setInterval(() => this.run(fn), ms);
    this.intervals.add(timer);
    return () => {
      if (this.intervals.delete(timer)) clearInterval(timer);
    };
  }

  flush(): void {
    this.sync(Date.now());
  }

  now(): number {
    return this.ctx.now();
  }

  emit(name: string, data?: unknown, options: EmitOptions = {}): boolean {
    if (typeof name !== "string" || !NAME.test(name)) throw invalid("event name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
    const limits = this.ctx.limits();
    let to: string[] | null = null;
    if (options.to !== undefined) {
      to = typeof options.to === "string" ? [options.to] : [...options.to];
      if (to.some((sid) => typeof sid !== "string" || !sid)) throw invalid("to", "is a session id or a list of them");
      if (limits && to.length > limits.targets) throw invalid("to", `is at most ${limits.targets} session ids`);
      if (!to.length) return false;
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
    const { cost } = this.eventFrame(name, json, targets);
    const most = Math.floor(limits.bytes * PACE);
    if (cost > most) throw invalid("event", `costs ${cost} bytes (its frame times its ${targets?.length ?? 1} targets), more than a game sends in a second (${most})`);
    const now = Date.now();
    this.prune(now);
    if (this.queue.length >= limits.events) {
      this.report("RATE_LIMITED", `more than ${limits.events} events were waiting for the rate limits, so the newest were dropped`);
      return false;
    }
    this.queue.push({ name, json, to: targets, at: now });
    return true;
  }

  async end(ranking: Iterable<string>): Promise<void> {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `game ${this.key} is closed`);
    const r = [...ranking];
    if (r.length > RANKING_MAX || r.some((sid) => typeof sid !== "string" || !sid) || new Set(r).size !== r.length) {
      throw invalid("ranking", `is a list of up to ${RANKING_MAX} distinct session ids, best first`);
    }
    this.flush();
    const reply = record(await this.ctx.request("am:end", { k: this.key, r }));
    if (reply.ok === true) return;
    const reason = reasonOf(reply);
    if (reason === "down") throw new WordBombError("GAME_SERVER_DOWN", `game ${this.key}: Word Bomb's link to the game server is down, so the match didn't end. Try again in a moment`);
    throw refusal("am:end", reason);
  }

  private begin(): void {
    if (!this.open) return;
    for (const player of [...this.roster.values()]) if (this.roster.get(player.sid) === player) this.events.fire("join", { game: this, player });
    if (this.open && this.running) this.events.fire("start", { game: this });
  }

  private seated(to: readonly string[]): string[] {
    const out: string[] = [];
    for (const sid of to) if (this.roster.has(sid) && !out.includes(sid)) out.push(sid);
    return out;
  }

  private eventFrame(name: string, json: string | undefined, to: readonly string[] | null): { frame: string; cost: number } {
    const target = to ? `,"to":${JSON.stringify(to.length === 1 ? to[0] : to)}` : "";
    const frame = `{"e":"am:event","d":{"k":${this.quoted},"n":"${name}"${json === undefined ? "" : `,"d":${json}`}${target}}}`;
    return { frame, cost: Buffer.byteLength(frame) * (to && to.length > 1 ? to.length : 1) };
  }

  private run(fn: () => unknown): void {
    try {
      const result = fn();
      if (result instanceof Promise) result.catch((e: unknown) => this.ctx.failed(e));
    } catch (e) {
      this.ctx.failed(e);
    }
  }

  private endScope(again: boolean): void {
    for (const timer of this.timeouts) clearTimeout(timer);
    for (const timer of this.intervals) clearInterval(timer);
    this.timeouts.clear();
    this.intervals.clear();
    this.scope.abort();
    if (again) this.scope = new AbortController();
  }

  private report(code: "INVALID" | "RATE_LIMITED", text: string): void {
    if (this.problems.has(text)) return;
    if (this.problems.size >= PROBLEMS_MAX) this.problems.clear();
    this.problems.add(text);
    this.ctx.failed(new WordBombError(code, `game ${this.key}: ${text}`));
  }

  private problem(text: string): void {
    this.report("INVALID", `${text}, so it wasn't sent`);
  }

  private roomBudget(limits: ModeLimits): RoomBudget {
    if (!this.budget || this.budgetFor !== limits) {
      this.budget = { frames: Window.of(limits.frames), events: Window.of(limits.events), bytes: Window.of(limits.bytes) };
      this.budgetFor = limits;
    }
    return this.budget;
  }

  private admit(room: RoomBudget, app: AppBudget, cost: number, event: boolean, now: number): Step | null {
    if (!(event ? room.events : room.frames).fits(1, now) || !room.bytes.fits(cost, now)) return "room";
    if (!app.fits(cost, now)) return "app";
    return null;
  }

  private charge(room: RoomBudget, app: AppBudget, cost: number, event: boolean, now: number): void {
    (event ? room.events : room.frames).take(1, now);
    room.bytes.take(cost, now);
    app.take(cost, now);
  }

  private sync(now: number): Step {
    if (!this.open || !this.live) return "idle";
    const limits = this.ctx.limits();
    const app = this.ctx.app;
    if (!limits) return "idle";
    const room = this.roomBudget(limits);
    this.prune(now);
    let step = this.syncState(now, limits, room, app);
    if (step === "room" || step === "app") return step;
    step = this.syncViews(now, limits, room, app);
    if (step === "room" || step === "app") return step;
    return this.syncEvents(now, room, app);
  }

  private ready(room: RoomBudget, app: AppBudget, now: number): Step | null {
    if (!room.frames.fits(1, now)) return "room";
    if (!app.fits(0, now)) return "app";
    return null;
  }

  private changed(d: Differ, slot: Doc, value: object, what: string, ops: number, max: number): boolean {
    if (!d.run(slot.sent, value, what, ops, max)) {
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

  private payload(d: Differ, slot: Doc): string {
    if (slot.full || slot.sent === undefined || d.overflow || d.patchBytes > d.size) return `"f":${JSON.stringify(d.next)}`;
    return `"p":[${d.ops.join(",")}]`;
  }

  private syncState(now: number, limits: ModeLimits, room: RoomBudget, app: AppBudget): Step {
    const slot = this.stateDoc;
    if (now < slot.hold) return "idle";
    const blocked = this.ready(room, app, now);
    if (blocked) return blocked;
    const d = this.ctx.differ;
    if (!this.changed(d, slot, this.current, "state", limits.ops, limits.stateMax)) return "idle";
    const frame = `{"e":"am:state","d":{"k":${this.quoted},${this.payload(d, slot)}}}`;
    const bytes = Buffer.byteLength(frame);
    if (bytes > FRAME_MAX) {
      this.problem(`state would be a frame of ${bytes} bytes, the limit is ${FRAME_MAX}`);
      return "idle";
    }
    const over = this.admit(room, app, bytes, false, now);
    if (over) return over;
    if (!this.ctx.send(frame)) return "room";
    this.charge(room, app, bytes, false, now);
    slot.sent = d.next;
    slot.full = false;
    slot.at = now;
    return "sent";
  }

  private syncViews(now: number, limits: ModeLimits, room: RoomBudget, app: AppBudget): Step {
    if (!this.views.size) return "idle";
    const blocked = this.ready(room, app, now);
    if (blocked) return blocked;
    const d = this.ctx.differ;
    const head = `{"e":"am:view","d":{"k":${this.quoted},"v":{`;
    const tail = "}}}";
    const slots = [...this.views.values()].sort((a, b) => a.at - b.at);
    const taken: Array<{ slot: ViewSlot; next: unknown }> = [];
    let body = "";
    let bytes = head.length + tail.length;
    for (const slot of slots) {
      if (taken.length >= limits.targets) break;
      if (now < slot.hold) continue;
      if (!this.changed(d, slot, slot.value, `view of ${slot.sid}`, limits.ops, limits.viewMax)) continue;
      const part = `${JSON.stringify(slot.sid)}:{${this.payload(d, slot)}}`;
      const size = Buffer.byteLength(part) + (taken.length ? 1 : 0);
      if (bytes + size > FRAME_MAX) break;
      if (taken.length && !(room.bytes.fits(bytes + size, now) && app.fits(bytes + size, now))) break;
      body += taken.length ? `,${part}` : part;
      bytes += size;
      taken.push({ slot, next: d.next });
    }
    if (!taken.length) return "idle";
    const over = this.admit(room, app, bytes, false, now);
    if (over) return over;
    if (!this.ctx.send(head + body + tail)) return "room";
    this.charge(room, app, bytes, false, now);
    for (const { slot, next } of taken) {
      slot.sent = next;
      slot.full = false;
      slot.at = now;
    }
    return "sent";
  }

  private syncEvents(now: number, room: RoomBudget, app: AppBudget): Step {
    for (let next = this.queue[0]; next; next = this.queue[0]) {
      const to = next.to ? this.seated(next.to) : null;
      if (to && !to.length) {
        this.queue.shift();
        continue;
      }
      const { frame, cost } = this.eventFrame(next.name, next.json, to);
      const over = this.admit(room, app, cost, true, now);
      if (over) return over;
      if (!this.ctx.send(frame)) return "room";
      this.charge(room, app, cost, true, now);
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
    const reason = str(frame.reason) || "unknown";
    if (reason === "room") {
      this.ctx.lost();
      return;
    }
    if (reason === "seat") return;
    const code = reason === "limited" ? "RATE_LIMITED" : "INVALID";
    const kind = str(frame.kind);
    if (kind === "event") {
      this.report(code, `the server dropped event ${str(frame.n) || "with a bad name"} (${reason})`);
      return;
    }
    const now = Date.now();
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
    this.live = true;
    for (const slot of [this.stateDoc, ...this.views.values()]) {
      slot.full = true;
      slot.hold = 0;
      slot.drops = 0;
    }
    const started = flag(frame.started);
    const match = counter(frame.match);
    const missed = match !== null && this.matchNo !== null && match !== this.matchNo;
    if (missed && this.running) this.setStarted(false);
    if (match !== null) this.matchNo = match;
    this.setStarted(started);
  }

  private setStarted(started: boolean): void {
    if (started === this.running) return;
    this.running = started;
    if (started) {
      this.events.fire("start", { game: this });
      return;
    }
    this.endScope(true);
    this.events.fire("stop", { game: this });
  }

  private join(player: HostedPlayer): void {
    const previous = this.roster.get(player.sid);
    if (previous && samePlayer(previous, player)) return;
    this.roster.set(player.sid, player);
    if (previous) this.events.fire("change", { game: this, player, previous });
    else this.events.fire("join", { game: this, player });
  }

  private leave(sid: string): void {
    const player = this.roster.get(sid);
    if (!player) return;
    this.roster.delete(sid);
    this.views.delete(sid);
    this.events.fire("leave", { game: this, player });
  }

  private receive(e: string, frame: Record<string, unknown>): void {
    if (!this.open) return;
    switch (e) {
      case "am:join": {
        const player = playerOf(frame.p, this.lang);
        if (player) this.join(player);
        return;
      }
      case "am:leave":
        this.leave(str(frame.s));
        return;
      case "am:start": {
        const match = counter(frame.match);
        if (match !== null && this.running && this.matchNo !== null && match !== this.matchNo) this.setStarted(false);
        if (match !== null) this.matchNo = match;
        else if (this.matchNo !== null && !this.running) this.matchNo++;
        this.setStarted(true);
        return;
      }
      case "am:stop": {
        const match = counter(frame.match);
        if (match !== null) this.matchNo = match;
        this.setStarted(false);
        return;
      }
      case "am:in":
        this.input(frame);
        return;
      case "am:drop":
        this.dropped(frame);
        return;
    }
  }

  private input(frame: Record<string, unknown>): void {
    const player = this.roster.get(str(frame.s));
    const name = str(frame.n);
    if (!player || !name) return;
    this.events.fire("input", { game: this, player, name, data: frame.d });
    if (name !== "submit") return;
    const d = record(frame.d);
    const typed = str(d.w);
    const word = str(d.rw) || typed;
    if (!word) return;
    const categories = list(d.cat)
      .filter((c) => typeof c === "string" || typeof c === "number")
      .map((c) => String(c));
    this.events.fire("submit", { game: this, player, word, typed, valid: flag(d.ok), folded: flag(d.fo), categories });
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
  realtime: Realtime | null;
  session: Session;
  budget: AppBudget;
  failed(e: unknown): void;
  publish(dir: string): Promise<string>;
  watch(dir: string, changed: () => void, failed: (e: unknown) => void): () => void;
}

type Opener = (key: string, frame: Record<string, unknown>, ctx: HostedContext) => { handle: HostedHandle; start(): unknown };

function clientDir(client: unknown): string {
  if (client instanceof URL) return client.protocol === "file:" ? fileURLToPath(client) : "";
  return typeof client === "string" && client.trim() ? resolve(client) : "";
}

const isCode = (e: unknown, ...codes: string[]) => e instanceof WordBombError && codes.includes(e.code);

export class HostedGames {
  private dir = "";
  private client = "";
  private publishing = false;
  private again = false;
  private publishTries = 0;
  private publishError = "";
  private publishTimer: Timer | null = null;
  private unwatch: (() => void) | null = null;
  private offset = 0;
  private syncMs = SYNC_MS;
  private opener: Opener | null = null;
  private limits: ModeLimits | null = null;
  private turn = 0;
  private readyTries = 0;
  private reannounce = false;
  private stopped = false;
  private readonly differ = new Differ();
  private readonly games = new Map<string, HostedHandle>();
  private readonly unconfirmed = new Set<string>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readyTimer: Timer | null = null;
  private recheckTimer: Timer | null = null;
  private graceTimer: Timer | null = null;

  constructor(private readonly ctx: HostedGamesContext) {}

  get size(): number {
    return this.games.size;
  }

  define<S extends object = Shape, V extends object = Shape>(def: ModeDef, handler: ModeHandler<S, V>): void {
    requireRealtime(this.ctx.realtime);
    if (this.opener) throw new WordBombError("INVALID", "bot.mode was already called: an application hosts one game mode");
    const dir = clientDir(def?.client);
    if (!dir) throw invalid("client", "is the folder with your mode's index.html, as a path or a file URL");
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    this.syncMs = wholeNumber(def.syncMs, "syncMs", SYNC_MIN, SYNC_MAX) ?? SYNC_MS;
    this.dir = dir;
    this.opener = (key, frame, ctx) => {
      const { game, handle } = HostedGame.open<S, V>(key, frame, ctx);
      return { handle, start: () => handler(game) };
    };
    if (!this.ctx.session.capabilities.mode) this.ctx.failed(new WordBombError("MODE_OFF", `bot.mode hosts games once Game mode is on. ${MODE_OFF_TEXT}`));
    this.publish();
    if (def.watch === true) this.unwatch = this.ctx.watch(dir, () => this.publish(), (e) => this.ctx.failed(e));
  }

  receive(e: string, d: unknown): void {
    if (!this.opener) return;
    const frame = record(d);
    const key = str(frame.k);
    if (!key) return;
    if (e === "am:open") {
      this.open(key, frame);
      return;
    }
    const handle = this.games.get(key);
    if (!handle) return;
    if (e === "am:close") this.drop(key, "closed");
    else handle.receive(e, frame);
  }

  up(): void {
    this.stopGrace();
    this.stopRecheck();
    if (this.games.size) {
      for (const [key, handle] of this.games) {
        this.unconfirmed.add(key);
        handle.offline();
      }
      this.armRecheck();
    }
    this.stopReady();
    if (!this.client) return;
    this.reannounce = true;
    this.publish();
  }

  down(): void {
    for (const handle of this.games.values()) handle.offline();
    this.stopReady();
    if (!this.games.size || this.graceTimer) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.closeAll();
    }, GRACE_MS);
  }

  stop(): void {
    this.stopped = true;
    this.unwatch?.();
    this.unwatch = null;
    if (this.publishTimer) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.stopReady();
    this.closeAll();
  }

  closeAll(): void {
    this.stopGrace();
    this.stopRecheck();
    for (const key of [...this.games.keys()]) this.drop(key, "lost");
  }

  now(): number {
    return Date.now() + this.offset;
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
        if (hash !== this.client || this.reannounce) {
          this.client = hash;
          this.reannounce = false;
          this.announce();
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
        if (this.reannounce) {
          this.reannounce = false;
          this.announce();
        }
        if (this.again) {
          this.publish();
          return;
        }
        if (isCode(e, "INVALID") || this.stopped) return;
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

  private announce(): void {
    const realtime = this.ctx.realtime;
    if (this.readyTimer || this.stopped || !this.opener || !this.client || !realtime?.isOpen || !this.ctx.session.capabilities.mode) return;
    const sent = Date.now();
    realtime.request("am:ready", this.games.size ? { client: this.client, v: 2 } : { client: this.client, v: 2, resume: true }).then(
      (reply) => {
        const r = record(reply);
        if (r.ok === false) {
          this.ctx.failed(refusal("am:ready", reasonOf(r)));
          return;
        }
        this.readyTries = 0;
        if (typeof r.now === "number" && Number.isFinite(r.now)) this.offset = r.now - (sent + Date.now()) / 2;
        const limits = limitsOf(r.limits);
        if (limits) this.setLimits(limits);
        else if (!this.limits) this.ctx.failed(new WordBombError("INVALID", "the server's am:ready reply had no limits, so hosted games can't send until it does"));
        if (this.unconfirmed.size) this.armRecheck();
      },
      (e: unknown) => {
        if (isCode(e, "REALTIME_DOWN")) return;
        if (!isCode(e, "RATE_LIMITED", "TIMEOUT")) {
          this.ctx.failed(e);
          return;
        }
        if (!this.readyTries) this.ctx.failed(isCode(e, "RATE_LIMITED") ? new WordBombError("RATE_LIMITED", "the server rate limited am:ready, the package announces the client again once it's allowed") : e);
        const wait = Math.min(READY_RETRY_MS * 2 ** this.readyTries, READY_RETRY_MAX);
        this.readyTries++;
        this.readyTimer = setTimeout(() => {
          this.readyTimer = null;
          this.announce();
        }, wait);
      },
    );
  }

  private setLimits(limits: ModeLimits): void {
    if (sameLimits(this.limits, limits)) return;
    this.limits = limits;
    this.ctx.budget.limit(limits.appFrames, limits.appBytes);
  }

  private open(key: string, frame: Record<string, unknown>): void {
    const opener = this.opener;
    const realtime = this.ctx.realtime;
    if (!opener || !realtime) return;
    this.unconfirmed.delete(key);
    const existing = this.games.get(key);
    if (existing) {
      existing.reopen(frame);
      return;
    }
    const { handle, start } = opener(key, frame, {
      differ: this.differ,
      send: (json) => realtime.sendRaw(json),
      request: (e, d) => realtime.request(e, d),
      failed: (e) => this.ctx.failed(e),
      lost: () => this.drop(key, "lost"),
      now: () => this.now(),
      limits: () => this.limits,
      app: this.ctx.budget,
      eventWait: () => Math.max(EVENT_WAIT_MS, 2 * this.syncMs),
    });
    this.games.set(key, handle);
    this.ticker ??= setInterval(() => this.tick(), this.syncMs);
    try {
      const result = start();
      if (result instanceof Promise) result.catch((e: unknown) => this.ctx.failed(e));
    } catch (e) {
      this.ctx.failed(e);
    }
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
    if (!n || !this.limits) return;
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

  private armRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      for (const key of [...this.unconfirmed]) this.drop(key, "lost");
    }, REANNOUNCE_WAIT);
  }

  private stopReady(): void {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.readyTries = 0;
  }

  private stopRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    this.unconfirmed.clear();
  }

  private stopGrace(): void {
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}
