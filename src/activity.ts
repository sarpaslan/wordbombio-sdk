import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP } from "node:net";
import { invalid, WordBombError } from "./errors.js";
import type { Http } from "./http.js";
import { sizeOf, type AppLimits } from "./link.js";
import { attempt, type DirectRooms, type GameLink, type HostedGames } from "./modes.js";
import { AppBudget, Window } from "./pace.js";
import { byteParts, byteRecord, cleanData, cleanText, outcomeOf, UNSENDABLE } from "./roomside.js";
import { PageSocket } from "./socket.js";
import { list, REAL_CLOCK, record, remember, str, wholeNumber } from "./util.js";

export interface ActivityOptions {
  id: string;
  secret: string;
  port: number;
  host?: string;
}

interface Account {
  id: string;
  name: string;
  avatar: string;
  look: string;
  language: string;
}

interface Pass {
  key: string;
  login: string;
  accounts: readonly Account[];
  until: number;
  hellos: Window;
  says: Window;
  asks: Window;
}

interface Judged {
  rw: string;
  ok: boolean;
  fo: boolean;
  cat: string[];
}

interface Seat {
  sid: string;
  pass: Pass;
  account: Account;
  socket: PageSocket | null;
  spectating: boolean;
  behind: boolean;
  view: Log;
  at: number;
  resynced: number;
  heard: Window;
  inputs: Window;
  submits: Window;
  bytes: Window;
  words: Promise<void>;
  leaving: ReturnType<typeof setTimeout> | null;
}

interface Log {
  full: string | null;
  patches: string[];
}

interface Hello {
  pass: Pass;
  account: Account;
  room: string;
  sid: string;
}

interface Entered {
  status: number;
  answer: Record<string, unknown>;
}

export interface ActivityContext {
  games: HostedGames;
  http: Http;
  me(): { id: string; name: string };
  failed(e: unknown): void;
  discord?: string;
}

export const ACTIVITY_LIMITS: AppLimits = {
  details: 4,
  byteParts: 64,
  frames: 120,
  events: 240,
  bytes: 4_194_304,
  seatBytes: 524_288,
  seatFrames: 240,
  appFrames: 100_000,
  appBytes: 104_857_600,
  appEgress: 104_857_600,
  appSends: 200_000,
  rooms: 500,
  stateMax: 1_048_576,
  viewMax: 1_048_576,
  eventMax: 262_144,
  frameMax: 4_194_304,
  controlMax: 262_144,
  controlBytes: 4_194_304,
  checkMs: 2_000,
  logPatches: 64,
  logBytes: 16_384,
  targets: 255,
  byteFrames: 120,
  byteMax: 4_096,
  inFrames: 60,
  inMax: 255,
  keepMax: 1_048_576,
};

const DISCORD = "https://discord.com/api";
const SNOWFLAKE = /^\d{16,20}$/;
const INSTANCE = /^[A-Za-z0-9_-]{1,120}$/;
const SID = /^d[a-f0-9]{16}$/;
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const GRANT = /^[A-Za-z0-9._-]{1,2048}$/;
const CALLER = "x-activity-caller";
const BODY_MAX = 4_096;
const HELLO_MAX = 4_096;
const HEARD_MAX = 16_384;
const WORD_MAX = 64;
const LINE_MAX = 200;
const PASSES_MAX = 20_000;
const PASS_MS = 6 * 3_600_000;
const ENTERS = 200;
const SHARED_ENTERS = 150;
const OWN_ENTERS = 20;
const ENTER_WINDOW_MS = 10_000;
const CALLERS_MAX = 5_000;
const STRANGERS_MAX = 2_000;
const HELLOS = 12;
const HELLO_WINDOW_MS = 10_000;
const HELLO_MS = 10_000;
const READ_MS = 15_000;
const QUIET_MS = 100_000;
const SWEEP_MS = 10_000;
const BANS_MS = 60_000;
const BANS_BATCH = 100;
const TROUBLE_MS = 5_000;
const LEAVE_MS = 15_000;
const TIMEOUT_MS = 10_000;
const REST_MIN_MS = 1_000;
const REST_MAX_MS = 60_000;
const RESYNC_MS = 5_000;
const SEATS_MAX = 3;
const MESSAGES = 200;
const INPUTS = 60;
const SUBMITS = 10;
const SAYS = 5;
const SAYS_MS = 6_000;
const ASKS = 240;
const ASKS_MS = 60_000;
const WORDS_MAX = 20_000;
const WORDS_MS = 600_000;
const PLAYED_MAX = 5_000;
const LAG_BYTES = 262_144;
const LAG_FRAMES = 1_048_576;
const LF = 10;
const WHY: Readonly<Record<number, string>> = { 400: "login", 403: "banned", 429: "busy" };
const ELSEWHERE = 4001;
const REFUSED = 4401;
const RESTARTS = 1012;

const newLog = (): Log => ({ full: null, patches: [] });

export function activityOf(value: unknown): ActivityOptions | null {
  if (value === undefined || value === null) return null;
  const { id, secret, port, host } = record(value);
  if (typeof id !== "string" || !SNOWFLAKE.test(id)) throw invalid("activity.id", "is the client id of your Discord application");
  if (typeof secret !== "string" || !secret.trim()) throw invalid("activity.secret", "is the client secret of your Discord application");
  const at = wholeNumber(port as number, "activity.port", 0, 65_535);
  if (at === undefined) throw invalid("activity.port", "is the port your process listens on for activity players");
  if (host !== undefined && (typeof host !== "string" || !host)) throw invalid("activity.host", "is the address to listen on, 127.0.0.1 when left out");
  return { id, secret: secret.trim(), port: at, ...(host ? { host } : {}) };
}

function accountOf(value: unknown): Account | null {
  const a = record(value);
  const id = str(a.id);
  if (!id) return null;
  return { id, name: str(a.name) || "Guest", avatar: str(a.avatar), look: str(a.look), language: str(a.language) || "en-US" };
}

function allowed(window: Window, now: number): boolean {
  if (!window.fits(1, now)) return false;
  window.take(1, now);
  return true;
}

function callerOf(req: IncomingMessage): string {
  const ip = str(req.headers[CALLER]).trim();
  if (isIP(ip) !== 6) return isIP(ip) ? ip : "";
  return (ip.split("::")[0] ?? "").split(":").slice(0, 4).join(":");
}

function take(log: Log, full: boolean, json: string): void {
  if (full) {
    log.full = json;
    log.patches = [];
  } else log.patches.push(json);
}

function parsed(text: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(text));
  } catch {
    return null;
  }
}

class ActivityRoom {
  readonly seats = new Map<string, Seat>();
  private state = newLog();
  private started = false;
  private match = 0;
  private lateJoin: boolean;
  private played = new Map<string, string>();
  private details: { label: unknown; value: unknown }[] = [];
  private result: Record<string, unknown> | null = null;
  private opened = false;
  private ending = false;
  private closed = false;

  constructor(
    readonly key: string,
    private readonly host: Activity,
  ) {
    this.lateJoin = host.usual.lateJoin;
  }

  enter(hello: Hello, socket: PageSocket): Seat {
    const known = [...this.seats.values()].find((seat) => seat.account.id === hello.account.id);
    const seat = known ?? this.sit(hello);
    if (seat.leaving) clearTimeout(seat.leaving);
    seat.leaving = null;
    seat.pass = hello.pass;
    const old = seat.socket;
    seat.socket = socket;
    seat.behind = false;
    old?.close(ELSEWHERE);
    if (known) this.rename(seat, hello.account);
    this.begin(seat, !known);
    this.greet(seat);
    this.tellPlayers(seat);
    return seat;
  }

  private sit(hello: Hello): Seat {
    const seat: Seat = {
      sid: hello.sid,
      pass: hello.pass,
      account: hello.account,
      socket: null,
      spectating: this.started && !this.lateJoin,
      behind: false,
      view: newLog(),
      at: REAL_CLOCK.now(),
      resynced: 0,
      heard: new Window(MESSAGES, 1_000),
      inputs: new Window(INPUTS, 1_000),
      submits: new Window(SUBMITS, 1_000),
      bytes: new Window(ACTIVITY_LIMITS.inFrames * 1.5, 1_000),
      words: Promise.resolve(),
      leaving: null,
    };
    this.seats.set(seat.sid, seat);
    if (this.started && !seat.spectating) remember(this.played, seat.sid, seat.account.name, PLAYED_MAX);
    return seat;
  }

  private rename(seat: Seat, account: Account): void {
    const { name, look, language } = seat.account;
    seat.account = account;
    if (this.opened && (name !== account.name || look !== account.look || language !== account.language)) this.toGame({ t: "join", p: this.wire(seat) });
  }

  private begin(seat: Seat, fresh: boolean): void {
    if (this.opened) {
      if (fresh) this.toGame({ t: "join", p: this.wire(seat) });
      return;
    }
    this.opened = true;
    this.host.rooms.open(this.key, { t: "open", k: this.key, locale: seat.account.language, started: false, match: 0, players: [...this.seats.values()].map((one) => this.wire(one)), o: this.host.usual.options, ...(this.lateJoin ? {} : { lj: 0 }) });
    this.start();
  }

  private start(): void {
    if (this.started || this.ending || this.closed || !this.seats.size) return;
    this.started = true;
    this.match++;
    this.result = null;
    this.details = [];
    for (const seat of this.seats.values()) {
      if (!seat.spectating) continue;
      seat.spectating = false;
      this.toGame({ t: "join", p: this.wire(seat) });
    }
    this.played = new Map([...this.seats.values()].map(({ sid, account }) => [sid, account.name]));
    this.toGame({ t: "start", match: this.match });
    this.tell({ t: "started", started: true });
    this.tellPlayers();
  }

  private finish(result: Record<string, unknown> | null): void {
    if (!this.started) return;
    this.started = false;
    this.ending = true;
    this.result = result;
    const { match } = this;
    setImmediate(() => {
      this.ending = false;
      this.toGame({ t: "stop", match });
      this.tell({ t: "started", started: false, result: this.result });
    });
  }

  asked(what: string, body: Record<string, unknown>): Record<string, unknown> {
    if (what === "late") {
      this.lateJoin = body.on === true;
      return { ok: true };
    }
    if (what !== "end" && what !== "details") return { ok: false, reason: "invalid" };
    if (!this.started) return { ok: false, reason: "stopped" };
    if (what === "details") {
      this.details = list(body.d).map((d) => ({ label: record(d).l, value: record(d).v }));
      return { ok: true };
    }
    const outcome = outcomeOf(body, new Set(this.played.keys()));
    this.finish(outcome === "aborted" ? null : { ...outcome, ranking: outcome.ranking.map((sid) => ({ sid, name: this.seats.get(sid)?.account.name ?? this.played.get(sid) ?? "", score: outcome.scores?.[sid] ?? null })), details: this.details });
    return { ok: true };
  }

  text(kind: string, rest: readonly string[], body: string): void {
    if (kind === "f" || kind === "p") {
      take(this.state, kind === "f", body);
      this.all(`${kind === "f" ? "S" : "s"}${body}`);
    } else if (kind === "v") this.views(Buffer.from(body));
    else if (kind === "e") for (const seat of this.targets(rest[1])) this.say(seat, `E${rest[0]}\n${body}`);
  }

  binary(kind: string, rest: readonly string[], body: Uint8Array): void {
    if (kind === "b") for (const seat of this.targets(rest[0])) this.push(seat, body);
    if (kind === "bb") for (const part of byteParts(body)) for (const seat of this.targets(part.to.join(","))) this.push(seat, part.body);
  }

  private views(body: Buffer): void {
    for (let at = 0; at < body.length; ) {
      const end = body.indexOf(LF, at);
      const [sid = "", kind = "", size = "0"] = body.toString("utf8", at, end).split(" ");
      const from = end + 1;
      at = from + Number(size);
      const seat = this.seats.get(sid);
      if (!seat) continue;
      const json = body.toString("utf8", from, at);
      take(seat.view, kind === "f", json);
      this.say(seat, `${kind === "f" ? "V" : "v"}${json}`);
    }
  }

  private targets(sids: string | undefined): Iterable<Seat> {
    return sids ? sids.split(",").flatMap((sid) => this.seats.get(sid) ?? []) : this.seats.values();
  }

  private all(text: string): void {
    for (const seat of this.seats.values()) this.say(seat, text);
  }

  private say(seat: Seat, text: string): void {
    const { socket } = seat;
    if (!socket || seat.behind) return;
    if (socket.buffered > LAG_FRAMES) seat.behind = true;
    else socket.send(text);
  }

  private push(seat: Seat, body: Uint8Array): void {
    const { socket } = seat;
    if (socket && !seat.behind && socket.buffered <= LAG_BYTES) socket.send(body);
  }

  caughtUp(seat: Seat): void {
    if (!seat.behind || !seat.socket) return;
    seat.behind = false;
    this.say(seat, JSON.stringify({ t: "players", players: this.players() }));
    this.say(seat, JSON.stringify({ t: "started", started: this.started, result: this.result }));
    this.replay(seat, "S", this.state);
    this.replay(seat, "V", seat.view);
  }

  private replay(seat: Seat, kind: string, log: Log): void {
    if (log.full === null) return;
    this.say(seat, `${kind}${log.full}`);
    for (const patch of log.patches) this.say(seat, `${kind.toLowerCase()}${patch}`);
  }

  private resync(seat: Seat, now: number): void {
    if (now - seat.resynced < RESYNC_MS) return;
    seat.resynced = now;
    this.replay(seat, "S", this.state);
    this.replay(seat, "V", seat.view);
  }

  private greet(seat: Seat): void {
    const logOf = ({ full, patches }: Log) => ({ f: full, ps: patches });
    this.say(
      seat,
      JSON.stringify({
        t: "init",
        ...this.host.info(),
        sid: seat.sid,
        players: this.players(),
        started: this.started,
        result: this.result,
        now: this.host.now(),
        options: this.host.usual.options,
        bytes: { frames: ACTIVITY_LIMITS.inFrames, bytes: ACTIVITY_LIMITS.inMax },
        state: logOf(this.state),
        view: logOf(seat.view),
      }),
    );
  }

  hear(seat: Seat, data: string | Uint8Array): void {
    const now = REAL_CLOCK.now();
    if (typeof data !== "string") {
      if (data.length < 1 || data.length > ACTIVITY_LIMITS.inMax || !allowed(seat.bytes, now)) return;
      this.host.rooms.bytes(this.key, byteRecord(seat.sid, data));
      return;
    }
    const m = allowed(seat.heard, now) ? parsed(data) : null;
    if (!m) return;
    switch (m.t) {
      case "ping":
        this.say(seat, JSON.stringify({ t: "pong", ...(typeof m.c === "number" ? { c: m.c } : {}), now: this.host.now() }));
        return;
      case "in":
        if (allowed(seat.inputs, now)) this.input(seat, m);
        return;
      case "submit":
        if (allowed(seat.inputs, now) && allowed(seat.submits, now)) this.submit(seat, m);
        return;
      case "say":
        void this.chat(seat, m, allowed(seat.pass.says, now));
        return;
      case "again":
        this.start();
        return;
      case "resync":
        this.resync(seat, now);
        return;
      case "bye":
        this.leave(seat);
    }
  }

  private dataOf(value: unknown): { d?: unknown } | null {
    try {
      return { d: cleanData(value) };
    } catch {
      return null;
    }
  }

  private input(seat: Seat, m: Record<string, unknown>): void {
    if (typeof m.n !== "string" || !NAME.test(m.n)) return;
    const data = this.dataOf(m.d);
    if (data) this.toGame({ t: "in", s: seat.sid, n: m.n, ...data });
  }

  private submit(seat: Seat, m: Record<string, unknown>): void {
    const typed = str(m.w).trim();
    if (!typed || str(m.w).length > WORD_MAX || UNSENDABLE.test(typed)) return;
    const data = this.dataOf(m.d);
    if (!data) return;
    const judging = this.host.judge(seat.account.language, typed, seat.pass.asks);
    const earlier = seat.words;
    seat.words = (async () => {
      await earlier;
      const judged = await judging;
      if (!judged || this.seats.get(seat.sid) !== seat) return;
      const { rw, ok, fo, cat } = judged;
      this.say(seat, JSON.stringify({ t: "verdict", w: typed, rw, ok, cat }));
      this.toGame({ t: "submit", s: seat.sid, w: cleanText(typed), rw, ok, fo, cat, ...data });
    })().catch((e: unknown) => this.host.failed(e));
  }

  private async chat(seat: Seat, m: Record<string, unknown>, inTime: boolean): Promise<void> {
    const text = str(m.m).trim().slice(0, LINE_MAX);
    const said = inTime && text ? await this.host.clean(seat.account.id, text) : "";
    this.say(seat, JSON.stringify({ t: "said", id: typeof m.id === "number" ? m.id : 0, r: said ? "sent" : inTime ? "refused" : "slow" }));
    if (said && this.seats.get(seat.sid) === seat) this.tell({ t: "chat", s: seat.sid, m: said });
  }

  dropped(seat: Seat, socket: PageSocket): void {
    if (seat.socket !== socket) return;
    seat.socket = null;
    if (this.seats.get(seat.sid) !== seat) return;
    seat.leaving = setTimeout(() => this.leave(seat, 0, true), LEAVE_MS);
  }

  leave(seat: Seat, code = 0, lost = false): void {
    if (seat.leaving) clearTimeout(seat.leaving);
    seat.leaving = null;
    if (!this.seats.delete(seat.sid)) return;
    this.toGame({ t: "leave", s: seat.sid, ...(lost ? { lost } : {}) });
    seat.socket?.close(code);
    seat.socket = null;
    if (!this.seats.size) return this.close();
    this.tellPlayers();
    if ([...this.seats.values()].every((one) => one.spectating)) this.finish(null);
  }

  close(): void {
    if (this.closed) return;
    if (this.started || this.ending) this.toGame({ t: "stop", match: this.match });
    this.closed = true;
    this.host.empty(this);
    const seats = [...this.seats.values()];
    this.seats.clear();
    for (const seat of seats) {
      if (seat.leaving) clearTimeout(seat.leaving);
      seat.socket?.close(RESTARTS);
    }
    this.host.rooms.close(this.key);
  }

  tell(message: Record<string, unknown>): void {
    this.all(JSON.stringify(message));
  }

  private tellPlayers(but: Seat | null = null): void {
    const text = JSON.stringify({ t: "players", players: this.players() });
    for (const seat of this.seats.values()) if (seat !== but) this.say(seat, text);
  }

  private players(): Record<string, unknown>[] {
    return [...this.seats.values()].map(({ sid, account, spectating }) => ({ sid, id: account.id, name: account.name, language: account.language, spectating, look: account.look, avatar: account.avatar }));
  }

  private wire({ sid, account, spectating }: Seat): Record<string, unknown> {
    return { s: sid, u: account.id, n: account.name, l: account.language, g: 0, sp: spectating ? 1 : 0, lk: account.look };
  }

  private toGame(frame: Record<string, unknown>): void {
    if (this.opened && !this.closed) this.host.rooms.receive(this.key, { ...frame, k: this.key });
  }
}

class DirectLink implements GameLink {
  readonly limits = ACTIVITY_LIMITS;
  readonly budget = new AppBudget();

  constructor(
    private readonly roomOf: (key: string) => ActivityRoom | undefined,
    readonly now: () => number,
  ) {
    this.budget.limit(ACTIVITY_LIMITS);
  }

  send(frame: string | Uint8Array, bytes = sizeOf(frame), out = 0, sends = 0): boolean {
    this.budget.take(bytes, REAL_CLOCK.now(), out, sends);
    const end = typeof frame === "string" ? frame.indexOf("\n") : frame.indexOf(LF);
    const head = typeof frame === "string" ? frame.slice(0, end) : Buffer.from(frame.subarray(0, end)).toString("latin1");
    const [kind = "", key = "", ...rest] = head.split(" ");
    const room = this.roomOf(key);
    if (typeof frame === "string") room?.text(kind, rest, frame.slice(end + 1));
    else room?.binary(kind, rest, frame.subarray(end + 1));
    return true;
  }

  async request(what: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.roomOf(str(body.k))?.asked(what, body) ?? { ok: false, reason: "room" };
  }
}

export class Activity {
  readonly rooms: DirectRooms;
  private readonly boot = randomBytes(8).toString("hex");
  private readonly open = new Map<string, ActivityRoom>();
  private readonly passes = new Map<string, Pass>();
  private readonly logins = new Map<string, Pass>();
  private readonly words = new Map<string, { at: number; judged: Promise<Judged | null> }>();
  private readonly sockets = new Map<PageSocket, number>();
  private readonly enters = new Window(ENTERS, ENTER_WINDOW_MS);
  private readonly shared = new Window(SHARED_ENTERS, ENTER_WINDOW_MS);
  private readonly callers = new Map<string, Window>();
  private rest = 0;
  private readonly server: Server;
  private readonly sweeper: ReturnType<typeof setInterval>;
  private bundle = "";
  private closed = false;
  private strangers = 0;
  private checked = REAL_CLOCK.now();
  private troubled = 0;

  constructor(
    private readonly options: ActivityOptions,
    private readonly ctx: ActivityContext,
  ) {
    this.rooms = ctx.games.direct(new DirectLink((key) => this.open.get(key), () => this.now()));
    this.server = createServer({ requestTimeout: READ_MS, headersTimeout: READ_MS }, (req, res) => void this.answer(req, res));
    this.server.on("upgrade", (req, stream, head) => {
      stream.on("error", () => {});
      if ((req.url ?? "").split("?")[0] !== "/live" || this.closed || this.strangers >= STRANGERS_MAX) {
        stream.destroy();
        return;
      }
      const socket = PageSocket.accept(req, stream, head);
      if (socket) this.connect(socket, callerOf(req));
    });
    this.server.on("error", (e) => ctx.failed(e));
    this.server.listen(options.port, options.host ?? "127.0.0.1");
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
  }

  get port(): number {
    const at = this.server.address();
    return typeof at === "object" && at ? at.port : this.options.port;
  }

  get usual(): { options: Readonly<Record<string, unknown>>; lateJoin: boolean } {
    return this.ctx.games.usual;
  }

  now(): number {
    return this.ctx.games.now();
  }

  info(): Record<string, unknown> {
    const { id, name } = this.ctx.me();
    return { id: this.options.id, app: id, name, client: this.ctx.games.bundle, boot: this.boot, quick: true };
  }

  empty(room: ActivityRoom): void {
    if (this.open.get(room.key) === room) this.open.delete(room.key);
  }

  failed(e: unknown): void {
    const now = REAL_CLOCK.now();
    if (now - this.troubled < TROUBLE_MS) return;
    this.troubled = now;
    this.ctx.failed(e);
  }

  judge(language: string, word: string, asks: Window): Promise<Judged | null> {
    const key = `${language} ${word}`;
    const now = REAL_CLOCK.now();
    const known = this.words.get(key);
    if (known && now - known.at < WORDS_MS) return known.judged;
    if (!allowed(asks, now)) return Promise.resolve(null);
    const judged = this.ask(language, word).catch((e: unknown) => {
      this.words.delete(key);
      this.failed(e);
      return null;
    });
    remember(this.words, key, { at: now, judged }, WORDS_MAX);
    return judged;
  }

  private async ask(language: string, word: string): Promise<Judged> {
    const { rw, ok, fo, cat } = record(await this.ctx.http.post("player", "/apps/activity/word", { l: language, w: word }));
    if (typeof rw !== "string" || typeof ok !== "boolean") throw new WordBombError("HTTP", "the word check answered something else");
    return { rw, ok, fo: fo === true, cat: list(cat).map((id) => str(id)) };
  }

  async clean(user: string, text: string): Promise<string> {
    try {
      return str(record(await this.ctx.http.post("player", "/apps/activity/chat", { u: user, m: text })).m);
    } catch (e) {
      this.failed(e);
      return "";
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.sweeper);
    for (const room of [...this.open.values()]) room.close();
    for (const socket of [...this.sockets.keys()]) socket.close(RESTARTS);
    this.server.close();
    this.server.closeAllConnections();
  }

  private sweep(): void {
    const now = REAL_CLOCK.now();
    for (const [socket, heard] of this.sockets) if (now - heard > QUIET_MS) socket.close();
    for (const passes of [this.passes, this.logins]) for (const [key, pass] of passes) if (now >= pass.until) passes.delete(key);
    for (const [key, { at }] of this.words) {
      if (now - at < WORDS_MS) break;
      this.words.delete(key);
    }
    if (now - this.checked >= BANS_MS) void this.recheck();
    const { bundle } = this.ctx.games;
    if (bundle === this.bundle) return;
    if (this.bundle) for (const room of this.open.values()) room.tell({ t: "client", client: bundle });
    this.bundle = bundle;
  }

  async recheck(): Promise<void> {
    this.checked = REAL_CLOCK.now();
    const ids = new Set<string>();
    for (const room of this.open.values()) for (const { pass, account } of room.seats.values()) ids.add(pass.login).add(account.id);
    const all = [...ids];
    try {
      for (let at = 0; at < all.length; at += BANS_BATCH) {
        const { banned } = record(await this.ctx.http.post("player", "/apps/activity/players", { ids: all.slice(at, at + BANS_BATCH) }));
        for (const id of list(banned)) this.ban(str(id));
      }
    } catch (e) {
      this.failed(e);
    }
  }

  private ban(id: string): void {
    for (const [key, { accounts }] of this.passes) if (accounts.some((account) => account.id === id)) this.passes.delete(key);
    for (const room of [...this.open.values()]) for (const seat of [...room.seats.values()]) if (seat.pass.login === id || seat.account.id === id) room.leave(seat, REFUSED);
  }

  private connect(socket: PageSocket, caller: string): void {
    this.sockets.set(socket, REAL_CLOCK.now());
    this.strangers++;
    let strange = true;
    const met = () => {
      if (strange) this.strangers--;
      strange = false;
      clearTimeout(late);
    };
    const late = setTimeout(() => socket.close(REFUSED), HELLO_MS);
    socket.most = HELLO_MAX;
    socket.closed = () => {
      met();
      this.sockets.delete(socket);
    };
    const hear = (data: string | Uint8Array) => {
      const m = typeof data === "string" ? parsed(data) : null;
      if (m?.t === "enter") {
        socket.heard = () => {};
        clearTimeout(late);
        void this.login(m, caller).then(({ status, answer }) => {
          if (!this.sockets.has(socket)) return;
          met();
          socket.send(JSON.stringify({ t: "entered", ...answer }));
          if (status !== 200) return socket.close(REFUSED);
          socket.heard = hear;
          const [only, more] = list(answer.accounts);
          if (!more) hear(JSON.stringify({ t: "hello", key: answer.key, room: m.room, as: record(only).id }));
        });
        return;
      }
      met();
      attempt(() => this.greeted(socket, data), (e) => {
        this.failed(e);
        socket.close(RESTARTS);
      });
    };
    socket.heard = hear;
  }

  private greeted(socket: PageSocket, data: string | Uint8Array): void {
    if (!this.ctx.games.open || !this.ctx.games.bundle) return socket.close(RESTARTS);
    const hello = typeof data === "string" ? this.helloOf(data) : null;
    if (!hello) return socket.close(REFUSED);
    if (!allowed(hello.pass.hellos, REAL_CLOCK.now())) return socket.close(RESTARTS);
    const key = `d${createHash("sha256").update(hello.room).digest("hex").slice(0, 16)}`;
    this.thin(hello, key);
    let room = this.open.get(key);
    if (!room) {
      if (this.open.size >= ACTIVITY_LIMITS.rooms) return socket.close(RESTARTS);
      this.open.set(key, (room = new ActivityRoom(key, this)));
    }
    socket.most = HEARD_MAX;
    this.seat(room, hello, socket);
  }

  private thin({ pass, account }: Hello, key: string): void {
    const held: { room: ActivityRoom; seat: Seat }[] = [];
    for (const room of this.open.values()) for (const seat of room.seats.values()) if (seat.pass.login === pass.login && (room.key !== key || seat.account.id !== account.id)) held.push({ room, seat });
    held.sort((a, b) => Number(a.seat.socket !== null) - Number(b.seat.socket !== null) || a.seat.at - b.seat.at);
    for (const { room, seat } of held.slice(0, Math.max(0, held.length - SEATS_MAX + 1))) room.leave(seat, ELSEWHERE);
  }

  private seat(room: ActivityRoom, hello: Hello, socket: PageSocket): void {
    const seat = room.enter(hello, socket);
    socket.heard = (data) => {
      this.sockets.set(socket, REAL_CLOCK.now());
      if (seat.socket === socket) attempt(() => room.hear(seat, data), (e) => this.failed(e));
    };
    socket.closed = () => {
      this.sockets.delete(socket);
      room.dropped(seat, socket);
    };
    socket.drained = () => {
      if (seat.socket === socket) room.caughtUp(seat);
    };
  }

  private helloOf(data: string): Hello | null {
    const m = parsed(data);
    if (m?.t !== "hello") return null;
    const pass = this.passes.get(str(m.key));
    const account = pass?.accounts.find(({ id }) => id === m.as);
    const room = str(m.room);
    if (!pass || !account || REAL_CLOCK.now() >= pass.until || !INSTANCE.test(room)) return null;
    const asked = str(m.sid);
    const free = SID.test(asked) && ![...this.open.values()].some((one) => one.seats.has(asked));
    return { pass, account, room, sid: free ? asked : `d${randomBytes(8).toString("hex")}` };
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = (status: number, body: Record<string, unknown>) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    const path = (req.url ?? "").split("?")[0];
    try {
      if (req.method === "GET" && path === "/info") return reply(this.ctx.games.bundle ? 200 : 503, this.info());
      if (req.method !== "POST" || path !== "/enter") return reply(404, { error: "not found" });
      const { status, answer } = await this.login(parsed(await this.bodyOf(req)), callerOf(req));
      reply(status, answer);
    } catch (e) {
      if (req.destroyed && !req.complete) return;
      const { status, answer } = this.refusal(e);
      if (!res.headersSent) reply(status, answer);
    }
  }

  private refusal(e: unknown): Entered {
    const status = e instanceof WordBombError ? (e.status ?? 0) : 0;
    const why = WHY[status];
    if (!why) this.failed(e);
    return { status: why ? status : 502, answer: { error: why ?? "busy" } };
  }

  private async login(body: Record<string, unknown> | null, caller: string): Promise<Entered> {
    try {
      const held = str(body?.token);
      const code = str(body?.code);
      if (!GRANT.test(held || code) || (held && !this.sealed(held, str(body?.seal)))) return { status: 400, answer: { error: "login" } };
      const now = REAL_CLOCK.now();
      const own = this.windowOf(caller);
      if (!own.fits(1, now) || !allowed(this.enters, now)) return { status: 429, answer: { error: "busy" } };
      own.take(1, now);
      const token = held || (await this.exchange(code));
      if (!token) return { status: 400, answer: { error: "login" } };
      const accounts = await this.accountsOf(token, str(body?.locale).slice(0, 16));
      return { status: 200, answer: { key: this.passOf(accounts).key, token, seal: this.sealOf(token).toString("hex"), accounts } };
    } catch (e) {
      return this.refusal(e);
    }
  }

  private sealOf(token: string): Buffer {
    return createHmac("sha256", this.options.secret).update(token).digest();
  }

  private sealed(token: string, seal: string): boolean {
    const own = this.sealOf(token);
    const sent = Buffer.from(seal, "hex");
    return sent.length === own.length && timingSafeEqual(sent, own);
  }

  private windowOf(caller: string): Window {
    if (!caller) return this.shared;
    const own = this.callers.get(caller) ?? new Window(OWN_ENTERS, ENTER_WINDOW_MS);
    remember(this.callers, caller, own, CALLERS_MAX);
    return own;
  }

  private passOf(accounts: readonly Account[]): Pass {
    const login = accounts[0]?.id ?? "";
    const now = REAL_CLOCK.now();
    const last = this.logins.get(login);
    const known = last && this.passes.get(last.key) === last && now < last.until ? last : null;
    const pass: Pass = known ?? { key: randomBytes(24).toString("hex"), login, accounts, until: 0, hellos: new Window(HELLOS, HELLO_WINDOW_MS), says: new Window(SAYS, SAYS_MS), asks: new Window(ASKS, ASKS_MS) };
    pass.accounts = accounts;
    pass.until = now + PASS_MS;
    remember(this.passes, pass.key, pass, PASSES_MAX);
    remember(this.logins, login, pass, PASSES_MAX);
    return pass;
  }

  private async bodyOf(req: IncomingMessage): Promise<string> {
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of req) {
      const bytes = Buffer.from(part as Uint8Array);
      size += bytes.length;
      if (size > BODY_MAX) throw new WordBombError("INVALID", "the login is too long", 400);
      parts.push(bytes);
    }
    return Buffer.concat(parts).toString();
  }

  private async exchange(code: string): Promise<string> {
    const { id, secret } = this.options;
    if (REAL_CLOCK.now() < this.rest) throw new WordBombError("RATE_LIMITED", "Discord asked to wait with logins", 429);
    const res = await fetch(`${this.ctx.discord ?? DISCORD}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: id, client_secret: secret, grant_type: "authorization_code", code }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = parsed(await res.text());
    if (res.ok) return str(body?.access_token);
    if (res.status === 429) {
      this.rest = REAL_CLOCK.now() + Math.min(REST_MAX_MS, Math.max(REST_MIN_MS, Number(res.headers.get("Retry-After")) * 1_000 || 0));
      throw new WordBombError("RATE_LIMITED", "Discord asked to wait with logins", 429);
    }
    const why = str(body?.error);
    if (why !== "invalid_grant") throw new WordBombError("HTTP", `Discord refused the activity's login: ${why || res.status}. Check activity.id and activity.secret`, 502);
    return "";
  }

  private async accountsOf(token: string, locale: string): Promise<readonly Account[]> {
    const { accounts } = record(await this.ctx.http.post("player", "/apps/activity/players", { token, client: this.options.id, ...(locale ? { locale } : {}) }));
    const found = list(accounts).flatMap((one) => accountOf(one) ?? []);
    if (!found.length) throw new WordBombError("FORBIDDEN", "this player can't play", 403);
    return found;
  }
}
