import { Emitter } from "./emitter.js";
import { invalid, MODE_OFF_TEXT, refusal, WordBombError } from "./errors.js";
import { diff, isObject, shapeProblem, type Patch } from "./patch.js";
import { reasonOf, requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { list, record, str, wholeNumber } from "./util.js";

const KIT = /^[a-z0-9-]{1,24}$/;
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const SYNC_MS = 50;
const SYNC_MIN = 33;
const SYNC_MAX = 1000;
const STATE_BYTES = 64 * 1024;
const VIEW_BYTES = 8 * 1024;
const EVENT_BYTES = 8 * 1024;
const ROOM_FRAMES = 30;
const ROOM_BYTES = 96 * 1024;
const ROOM_EVENTS = 40;
const APP_FRAMES = 400;
const FRAME_MAX = 64 * 1024;
const OPS_MAX = 512;
const TARGETS_MAX = 32;
const RANKING_MAX = 64;
const WINDOW_MS = 1000;
const DROP_STREAK_MS = 2000;
const DROP_BACKOFF_MS = 250;
const DROP_BACKOFF_MAX = 5000;
const REANNOUNCE_WAIT = 10000;
const GRACE_MS = 60000;
const PROBLEMS_MAX = 32;

export interface ModeDef {
  kit: string;
  syncMs?: number;
}

export type ModeHandler = (game: HostedGame) => unknown;

export interface HostedPlayer {
  readonly sid: string;
  readonly userId: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
  readonly bot: boolean;
}

export interface HostedPlayerEvent {
  game: HostedGame;
  player: HostedPlayer;
}

export interface HostedPlayerChange extends HostedPlayerEvent {
  previous: HostedPlayer;
}

export interface HostedInput {
  game: HostedGame;
  player: HostedPlayer;
  name: string;
  data: unknown;
}

export interface HostedSubmit {
  game: HostedGame;
  player: HostedPlayer;
  word: string;
  typed: string;
  valid: boolean;
  folded: boolean;
  categories: string[];
}

export interface HostedGameClosed {
  game: HostedGame;
  reason: "closed" | "lost";
}

export interface HostedGameEvents {
  join: HostedPlayerEvent;
  leave: HostedPlayerEvent;
  change: HostedPlayerChange;
  start: { game: HostedGame };
  stop: { game: HostedGame };
  close: HostedGameClosed;
  input: HostedInput;
  submit: HostedSubmit;
}

export interface EmitOptions {
  to?: string | Iterable<string>;
}

class Budget {
  private readonly sent: Array<{ at: number; bytes: number }> = [];
  private bytes = 0;

  constructor(
    private readonly frames: number,
    private readonly maxBytes: number,
  ) {}

  fits(bytes: number, now: number): boolean {
    while (this.sent.length && now - (this.sent[0]?.at ?? now) >= WINDOW_MS) this.bytes -= this.sent.shift()?.bytes ?? 0;
    return this.sent.length < this.frames && this.bytes + bytes <= this.maxBytes;
  }

  take(bytes: number, now: number): void {
    this.sent.push({ at: now, bytes });
    this.bytes += bytes;
  }
}

class GameEvents extends Emitter<HostedGameEvents> {
  fire<K extends keyof HostedGameEvents>(event: K, payload: HostedGameEvents[K]): void {
    this.emit(event, payload);
  }
}

interface Track {
  sent: { data: unknown } | null;
  json: string;
  at: number;
  hold: number;
  drops: number;
  droppedAt: number;
}

interface ViewSlot extends Track {
  value: Record<string, unknown>;
}

interface Encoded {
  data: unknown;
  bytes: number;
}

type Payload = { f: unknown } | { p: Patch[] };

interface HostedContext {
  send(e: string, d: unknown): boolean;
  request(e: string, d: unknown): Promise<unknown>;
  failed(e: unknown): void;
  budget: Budget;
}

export interface HostedHandle {
  game: HostedGame;
  sync(): void;
  reopen(frame: Record<string, unknown>): void;
  offline(): void;
  receive(e: string, frame: Record<string, unknown>): void;
  close(reason: HostedGameClosed["reason"]): void;
}

const flag = (value: unknown) => value === 1 || value === true;

function playerOf(value: unknown, language: string): HostedPlayer | null {
  const p = record(value);
  const sid = str(p.s);
  if (!sid) return null;
  return Object.freeze({ sid, userId: str(p.u), name: str(p.n) || "Guest", language: str(p.l) || language, spectating: flag(p.sp), bot: flag(p.b) });
}

function samePlayer(a: HostedPlayer, b: HostedPlayer): boolean {
  return a.userId === b.userId && a.name === b.name && a.language === b.language && a.spectating === b.spectating && a.bot === b.bot;
}

function track(): Track {
  return { sent: null, json: "", at: 0, hold: 0, drops: 0, droppedAt: 0 };
}

function slotOf(value: Record<string, unknown>): ViewSlot {
  return { value, ...track() };
}

function restart(t: Track): void {
  t.sent = null;
  t.hold = 0;
  t.drops = 0;
}

function resend(t: Track, now: number): void {
  t.drops = now - t.droppedAt < DROP_STREAK_MS ? t.drops + 1 : 0;
  t.droppedAt = now;
  t.hold = t.drops ? now + Math.min(DROP_BACKOFF_MS * 2 ** (t.drops - 1), DROP_BACKOFF_MAX) : 0;
  t.sent = null;
}

function payloadOf(t: Track, next: Encoded): Payload | null {
  if (!t.sent) return { f: next.data };
  const p = diff(t.sent.data, next.data);
  if (!p.length) return null;
  if (p.length > OPS_MAX || Buffer.byteLength(JSON.stringify(p)) > next.bytes) return { f: next.data };
  return { p };
}

export class HostedGame {
  readonly key: string;
  readonly resumed: boolean;
  private lang: string;
  private running: boolean;
  private current: Record<string, unknown>;
  private readonly stateTrack = track();
  private open = true;
  private live = true;
  private readonly roster = new Map<string, HostedPlayer>();
  private readonly views = new Map<string, ViewSlot>();
  private readonly events = new GameEvents();
  private readonly frames = new Budget(ROOM_FRAMES, Number.POSITIVE_INFINITY);
  private readonly oneShots = new Budget(ROOM_EVENTS, Number.POSITIVE_INFINITY);
  private readonly roomBytes = new Budget(Number.POSITIVE_INFINITY, ROOM_BYTES);
  private readonly problems = new Set<string>();

  static open(key: string, frame: Record<string, unknown>, ctx: HostedContext): HostedHandle {
    const game = new HostedGame(key, frame, ctx);
    return {
      game,
      sync: () => game.sync(),
      reopen: (next) => game.reopen(next),
      offline: () => {
        game.live = false;
      },
      receive: (e, next) => game.receive(e, next),
      close: (reason) => game.close(reason),
    };
  }

  private constructor(
    key: string,
    frame: Record<string, unknown>,
    private readonly ctx: HostedContext,
  ) {
    this.key = key;
    this.lang = str(frame.locale) || "en-US";
    this.running = flag(frame.started);
    this.resumed = flag(frame.resume);
    for (const raw of list(frame.players)) {
      const player = playerOf(raw, this.lang);
      if (player) this.roster.set(player.sid, player);
    }
    this.current = this.resumed && isObject(frame.state) ? frame.state : {};
    if (!this.resumed) return;
    for (const [sid, value] of Object.entries(record(frame.views))) if (this.roster.has(sid) && isObject(value)) this.views.set(sid, slotOf(value));
  }

  get language(): string {
    return this.lang;
  }

  get started(): boolean {
    return this.running;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get players(): ReadonlyMap<string, HostedPlayer> {
    return this.roster;
  }

  get state(): Record<string, unknown> {
    return this.current;
  }

  set state(next: Record<string, unknown>) {
    if (!isObject(next)) throw invalid("state", "must be an object");
    this.current = next;
  }

  on<K extends keyof HostedGameEvents>(event: K, fn: (payload: HostedGameEvents[K]) => unknown): () => void {
    return this.events.on(event, fn);
  }

  once<K extends keyof HostedGameEvents>(event: K, fn: (payload: HostedGameEvents[K]) => unknown): () => void {
    return this.events.once(event, fn);
  }

  off<K extends keyof HostedGameEvents>(event: K, fn: (payload: HostedGameEvents[K]) => unknown): void {
    this.events.off(event, fn);
  }

  view(sid: string, next?: Record<string, unknown>): Record<string, unknown> {
    if (!this.roster.has(sid)) throw new WordBombError("NOT_FOUND", `no player with session ${sid} in game ${this.key}`);
    if (next !== undefined && !isObject(next)) throw invalid("view", "must be an object");
    let slot = this.views.get(sid);
    if (!slot) {
      slot = slotOf(next ?? {});
      this.views.set(sid, slot);
    } else if (next !== undefined) {
      slot.value = next;
    }
    return slot.value;
  }

  flush(): void {
    this.sync();
  }

  emit(name: string, data?: unknown, options: EmitOptions = {}): boolean {
    if (typeof name !== "string" || !NAME.test(name)) throw invalid("event name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
    const frame: Record<string, unknown> = { k: this.key, n: name };
    if (data !== undefined) frame.d = this.eventData(data);
    if (options.to !== undefined) {
      const to = typeof options.to === "string" ? [options.to] : [...options.to];
      if (to.some((sid) => typeof sid !== "string" || !sid)) throw invalid("to", "is a session id or a list of them");
      if (!to.length) return false;
      if (to.length > TARGETS_MAX) throw invalid("to", `is at most ${TARGETS_MAX} session ids`);
      frame.to = to.length === 1 ? to[0] : to;
    }
    if (!this.open || !this.live) return false;
    return this.deliver("am:event", frame, this.oneShots, `event ${name}`);
  }

  async end(ranking: Iterable<string>): Promise<void> {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `game ${this.key} is closed`);
    const r = [...ranking];
    if (r.length > RANKING_MAX || r.some((sid) => typeof sid !== "string" || !sid) || new Set(r).size !== r.length) {
      throw invalid("ranking", `is a list of up to ${RANKING_MAX} distinct session ids, best first`);
    }
    this.sync();
    const reply = record(await this.ctx.request("am:end", { k: this.key, r }));
    if (reply.ok !== true) throw refusal("am:end", reasonOf(reply));
  }

  private eventData(data: unknown): unknown {
    let json: string | undefined;
    try {
      json = JSON.stringify(data);
    } catch {
      json = undefined;
    }
    if (json === undefined) throw invalid("event data", "must be JSON");
    const bytes = Buffer.byteLength(json);
    if (bytes > EVENT_BYTES) throw invalid("event data", `is ${bytes} bytes as JSON, the limit is ${EVENT_BYTES}`);
    const value: unknown = JSON.parse(json);
    const found = shapeProblem(value, "event data");
    if (found) throw new WordBombError("INVALID", found);
    return value;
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

  private encode(value: unknown, what: string): string | null {
    try {
      return JSON.stringify(value) ?? "null";
    } catch (e) {
      this.problem(`${what} isn't JSON (${e instanceof Error ? e.message : String(e)})`);
      return null;
    }
  }

  private decode(json: string, what: string, max: number): Encoded | null {
    const bytes = Buffer.byteLength(json);
    if (bytes > max) {
      this.problem(`${what} is ${bytes} bytes as JSON, the limit is ${max}`);
      return null;
    }
    const data: unknown = JSON.parse(json);
    const found = shapeProblem(data, what);
    if (found) {
      this.problem(found);
      return null;
    }
    return { data, bytes };
  }

  private deliver(e: string, frame: Record<string, unknown>, count: Budget, what: string): boolean {
    const bytes = Buffer.byteLength(JSON.stringify({ e, d: frame }));
    if (bytes > FRAME_MAX) {
      this.problem(`${what} would be a frame of ${bytes} bytes, the limit is ${FRAME_MAX}`);
      return false;
    }
    const now = Date.now();
    const budgets = [count, this.roomBytes, this.ctx.budget];
    if (!budgets.every((budget) => budget.fits(bytes, now))) return false;
    if (!this.ctx.send(e, frame)) return false;
    for (const budget of budgets) budget.take(bytes, now);
    return true;
  }

  private sync(): void {
    if (!this.open || !this.live) return;
    this.syncState();
    this.syncViews();
  }

  private syncState(): void {
    const t = this.stateTrack;
    const now = Date.now();
    if (!t.sent && now < t.hold) return;
    const json = this.encode(this.current, "state");
    if (json === null) return;
    if (t.sent && json === t.json) return;
    const next = this.decode(json, "state", STATE_BYTES);
    if (!next) return;
    const payload = payloadOf(t, next);
    if (!payload) {
      t.json = json;
      return;
    }
    if (!this.deliver("am:state", { k: this.key, ...payload }, this.frames, "state")) return;
    t.sent = { data: next.data };
    t.json = json;
    t.at = now;
  }

  private syncViews(): void {
    const now = Date.now();
    const groups = new Map<string, { sids: string[]; payload: Payload; done: Array<() => void> }>();
    const order = [...this.views].sort((a, b) => a[1].at - b[1].at);
    for (const [sid, slot] of order) {
      if (!slot.sent && now < slot.hold) continue;
      const what = `view of ${sid}`;
      const json = this.encode(slot.value, what);
      if (json === null) continue;
      if (slot.sent && json === slot.json) continue;
      const next = this.decode(json, what, VIEW_BYTES);
      if (!next) continue;
      const payload = payloadOf(slot, next);
      if (!payload) {
        slot.json = json;
        continue;
      }
      const id = JSON.stringify(payload);
      let group = groups.get(id);
      if (!group) {
        group = { sids: [], payload, done: [] };
        groups.set(id, group);
      }
      group.sids.push(sid);
      group.done.push(() => {
        slot.sent = { data: next.data };
        slot.json = json;
        slot.at = now;
      });
    }
    for (const group of groups.values()) {
      for (let i = 0; i < group.sids.length; i += TARGETS_MAX) {
        const sids = group.sids.slice(i, i + TARGETS_MAX);
        const s = sids.length === 1 ? sids[0] : sids;
        if (!this.deliver("am:view", { k: this.key, s, ...group.payload }, this.frames, `view of ${sids[0]}`)) return;
        for (const done of group.done.slice(i, i + TARGETS_MAX)) done();
      }
    }
  }

  private dropped(frame: Record<string, unknown>): void {
    const now = Date.now();
    const reason = str(frame.reason) || "unknown";
    const s = frame.s;
    const ofState = s === undefined || s === null;
    if (ofState) resend(this.stateTrack, now);
    for (const sid of ofState ? [] : typeof s === "string" ? [s] : list(s)) {
      const slot = typeof sid === "string" ? this.views.get(sid) : undefined;
      if (slot) resend(slot, now);
    }
    const code = reason === "rate" || reason === "limited" ? "RATE_LIMITED" : "INVALID";
    this.report(code, `the server dropped a ${ofState ? "state" : "view"} update (${reason}), so it goes out whole again`);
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
    restart(this.stateTrack);
    for (const slot of this.views.values()) restart(slot);
    const started = flag(frame.started);
    if (started === this.running) return;
    this.running = started;
    if (started) this.events.fire("start", { game: this });
    else this.events.fire("stop", { game: this });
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
      case "am:start":
        this.running = true;
        this.events.fire("start", { game: this });
        return;
      case "am:stop":
        this.running = false;
        this.events.fire("stop", { game: this });
        return;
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
    this.events.fire("close", { game: this, reason });
  }
}

interface HostedGamesContext {
  realtime: Realtime | null;
  session: Session;
  failed(e: unknown): void;
}

export class HostedGames {
  private kit = "";
  private syncMs = SYNC_MS;
  private handler: ModeHandler | null = null;
  private readonly games = new Map<string, HostedHandle>();
  private readonly unconfirmed = new Set<string>();
  private readonly budget = new Budget(APP_FRAMES, Number.POSITIVE_INFINITY);
  private ticker: ReturnType<typeof setInterval> | null = null;
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ctx: HostedGamesContext) {}

  get all(): HostedGame[] {
    return [...this.games.values()].map((handle) => handle.game);
  }

  define(def: ModeDef, handler: ModeHandler): void {
    const realtime = requireRealtime(this.ctx.realtime);
    if (this.handler) throw new WordBombError("INVALID", "bot.mode was already called: an application hosts one kit");
    const kit = typeof def?.kit === "string" ? def.kit : "";
    if (!KIT.test(kit)) throw invalid("kit", "is 1 to 24 characters of a-z, 0-9 and -");
    if (typeof handler !== "function") throw invalid("handler", "must be a function");
    this.syncMs = wholeNumber(def.syncMs, "syncMs", SYNC_MIN, SYNC_MAX) ?? SYNC_MS;
    this.kit = kit;
    this.handler = handler;
    if (!this.ctx.session.capabilities.mode) this.ctx.failed(new WordBombError("MODE_OFF", `bot.mode hosts games once Game mode is on. ${MODE_OFF_TEXT}`));
    if (realtime.isOpen) this.ready();
  }

  receive(e: string, d: unknown): void {
    if (!this.handler) return;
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
    if (this.games.size) {
      this.stopRecheck();
      for (const [key, handle] of this.games) {
        this.unconfirmed.add(key);
        handle.offline();
      }
      this.recheckTimer = setTimeout(() => {
        this.recheckTimer = null;
        for (const key of [...this.unconfirmed]) this.drop(key, "lost");
      }, REANNOUNCE_WAIT);
    }
    this.ready();
  }

  down(): void {
    for (const handle of this.games.values()) handle.offline();
    if (!this.games.size || this.graceTimer) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.closeAll();
    }, GRACE_MS);
  }

  closeAll(): void {
    this.stopGrace();
    this.stopRecheck();
    for (const key of [...this.games.keys()]) this.drop(key, "lost");
  }

  private ready(): void {
    const realtime = this.ctx.realtime;
    if (!this.handler || !realtime || !this.ctx.session.capabilities.mode) return;
    realtime.request("am:ready", { kit: this.kit, v: 1 }).then(
      (reply) => {
        const r = record(reply);
        if (r.ok === false) this.ctx.failed(refusal("am:ready", reasonOf(r)));
      },
      (e: unknown) => {
        if (!(e instanceof WordBombError && e.code === "REALTIME_DOWN")) this.ctx.failed(e);
      },
    );
  }

  private open(key: string, frame: Record<string, unknown>): void {
    const handler = this.handler;
    const realtime = this.ctx.realtime;
    if (!handler || !realtime) return;
    this.unconfirmed.delete(key);
    const existing = this.games.get(key);
    if (existing && flag(frame.resume)) {
      existing.reopen(frame);
      return;
    }
    if (existing) this.drop(key, "closed");
    const handle = HostedGame.open(key, frame, {
      send: (e, d) => realtime.send(e, d),
      request: (e, d) => realtime.request(e, d),
      failed: (e) => this.ctx.failed(e),
      budget: this.budget,
    });
    this.games.set(key, handle);
    this.ticker ??= setInterval(() => this.tick(), this.syncMs);
    try {
      const result = handler(handle.game);
      if (result instanceof Promise) result.catch((e: unknown) => this.ctx.failed(e));
    } catch (e) {
      this.ctx.failed(e);
    }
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
    for (const handle of [...this.games.values()]) handle.sync();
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
