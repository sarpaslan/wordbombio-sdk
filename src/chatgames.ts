import { Emitter } from "./emitter.js";
import { BOT_OFF_TEXT, invalid, WordBombError } from "./errors.js";
import type { Http } from "./http.js";
import { reasonOf, requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { CHAT_GAME_KINDS, type ChatGameKind, type UserLike, type Users } from "./social.js";
import type { UserRef } from "./types.js";
import { chatIdWith, list, num, record, sleep, str } from "./util.js";

export type Seat = 0 | 1;
export type Hand = "rock" | "paper" | "scissors";
export type GameWinner = Seat | "draw" | null;

export interface XoxState {
  kind: "xox";
  board: string;
  turn: Seat;
  winner: GameWinner;
  line: number[] | null;
}

export interface FourState {
  kind: "four";
  board: string;
  turn: Seat;
  winner: GameWinner;
  line: number[] | null;
}

export interface RpsState {
  kind: "rps";
  round: number;
  score: [number, number];
  picked: [boolean, boolean];
  last: [Hand, Hand] | null;
  winner: Seat | null;
}

export interface CheckersState {
  kind: "checkers";
  board: string;
  turn: Seat;
  winner: GameWinner;
  chain: number;
  last: [number, number, number] | null;
  plies: number;
  moves: Array<[number, number]>;
}

export type ChessStatus = "check" | "checkmate" | "stalemate" | "repetition" | "fiftyMoves" | "material" | "agreed" | "resigned" | "timeout" | "other";

export interface ChessState {
  kind: "chess";
  moves: string[];
  white: Seat;
  outcome: { status: ChessStatus; winner: "white" | "black" | null } | null;
}

export interface BombState {
  kind: "bomb";
  phase: "live" | "over" | "paused";
  prompt: string;
  promptLanguage: string;
  turn: Seat;
  turnNumber: number;
  hearts: [number, number];
  languages: [string, string];
  typed: [string, string];
  deadline: number;
  turnMs: number;
  winner: Seat | null;
  misses: number;
  explosions: number;
}

export interface PongState {
  kind: "pong";
  score: [number, number];
  phase: "serving" | "live" | "over" | "paused";
}

export type ChatGameState = XoxState | FourState | RpsState | CheckersState | ChessState | BombState | PongState;

export interface PongFrame {
  ball: { x: number; y: number; vx: number; vy: number };
  paddles: [number, number];
  score: [number, number];
  phase: PongState["phase"];
}

export type ChatGameAction =
  | { cell: number }
  | { column: number }
  | { hand: Hand }
  | { move: [number, number] | string }
  | { resign: true }
  | { type: string }
  | { submit: string }
  | { paddle: number };

export interface ChatGamePlayer extends UserRef {
  avatar: string;
  language: string;
}

export interface ChatGameRef {
  id: string;
  chatId: string;
  game: ChatGameKind | null;
}

export interface ChatGameEvents {
  state: { game: ChatGame };
  frame: { game: ChatGame; frame: PongFrame };
  closed: { game: ChatGame; reason: "left" | "gone" };
}

const SESSION_ID = /^[0-9a-f]{24}$/;
const JOIN_MAX = 5;
const JOIN_WINDOW = 5000;
const FINISHED_MAX = 20;
const HANDS: readonly Hand[] = ["rock", "paper", "scissors"];
const BOMB_PHASES: Record<number, BombState["phase"]> = { 1: "live", 2: "over", 3: "paused" };
const PONG_PHASES: Record<number, PongState["phase"]> = { 0: "serving", 1: "live", 2: "over", 3: "paused" };
const CHESS_STATUSES: Record<number, ChessStatus> = { 1: "check", 2: "checkmate", 3: "stalemate", 4: "repetition", 5: "fiftyMoves", 6: "material", 7: "agreed", 8: "resigned", 9: "timeout" };

const seatOf = (value: unknown): Seat => (value === 1 ? 1 : 0);
const seatOrNull = (value: unknown): Seat | null => (value === 0 || value === 1 ? value : null);
const winnerOf = (value: unknown): GameWinner => (value === -1 ? "draw" : seatOrNull(value));

function pair<T>(value: unknown, map: (v: unknown) => T): [T, T] {
  const a = list(value);
  return [map(a[0]), map(a[1])];
}

function line(value: unknown): number[] | null {
  return Array.isArray(value) ? value.map((v) => num(v)) : null;
}

function stateOf(kind: ChatGameKind, value: unknown): ChatGameState {
  const s = record(value);
  const grid = { board: str(s.b), turn: seatOf(s.t), winner: winnerOf(s.w), line: line(s.line) };
  switch (kind) {
    case "xox":
      return { kind, ...grid };
    case "four":
      return { kind, ...grid };
    case "rps": {
      const last = Array.isArray(s.last) ? pair(s.last, (h) => HANDS[num(h)] ?? "rock") : null;
      return { kind, round: num(s.n), score: pair(s.sc, (v) => num(v)), picked: pair(s.pk, (v) => v === true), last, winner: seatOrNull(s.w) };
    }
    case "checkers": {
      const flat = list(s.m).map((v) => num(v));
      const moves: Array<[number, number]> = [];
      for (let i = 0; i + 1 < flat.length; i += 2) moves.push([flat[i] ?? 0, flat[i + 1] ?? 0]);
      const last = Array.isArray(s.last) ? ([num(s.last[0]), num(s.last[1]), num(s.last[2], -1)] as [number, number, number]) : null;
      return { kind, board: str(s.b), turn: seatOf(s.t), winner: winnerOf(s.w), chain: num(s.j, -1), last, plies: num(s.n), moves };
    }
    case "chess": {
      const o = s.o && typeof s.o === "object" ? record(s.o) : null;
      const winner = o?.winner === 0 ? "white" : o?.winner === 1 ? "black" : null;
      return { kind, moves: list(s.moves).map((m) => str(m)), white: seatOf(s.w), outcome: o ? { status: CHESS_STATUSES[num(o.status)] ?? "other", winner } : null };
    }
    case "bomb": {
      const phase = BOMB_PHASES[num(s.ph)] ?? "paused";
      return {
        kind,
        phase,
        prompt: str(s.p),
        promptLanguage: str(s.pl),
        turn: seatOf(s.t),
        turnNumber: num(s.n),
        hearts: pair(s.hp, (v) => num(v)),
        languages: pair(s.lc, (v) => str(v)),
        typed: pair(s.tx, (v) => str(v)),
        deadline: phase === "live" ? Date.now() + num(s.left) : 0,
        turnMs: num(s.tt),
        winner: seatOrNull(s.w),
        misses: num(s.x),
        explosions: num(s.bx),
      };
    }
    case "pong":
      return { kind, score: pair(s.sc, (v) => num(v)), phase: PONG_PHASES[num(s.ph)] ?? "paused" };
  }
}

function kindOfView(value: unknown): ChatGameKind | null {
  const s = record(value);
  if (Array.isArray(s.moves)) return "chess";
  if (Array.isArray(s.pk)) return "rps";
  if (Array.isArray(s.m) && "j" in s) return "checkers";
  if (Array.isArray(s.hp) || "pl" in s) return "bomb";
  if (typeof s.b === "string") return s.b.length === 9 ? "xox" : s.b.length === 42 ? "four" : null;
  if (Array.isArray(s.sc) && "ph" in s) return "pong";
  return null;
}

function frameOf(value: unknown): PongFrame {
  const f = list(value).map((v) => num(v));
  return {
    ball: { x: f[0] ?? 0, y: f[1] ?? 0, vx: f[2] ?? 0, vy: f[3] ?? 0 },
    paddles: [f[4] ?? 0, f[5] ?? 0],
    score: [f[6] ?? 0, f[7] ?? 0],
    phase: PONG_PHASES[f[8] ?? 3] ?? "paused",
  };
}

function playersOf(value: unknown): ChatGamePlayer[] {
  const out: ChatGamePlayer[] = [];
  for (const entry of list(value)) {
    if (!entry || typeof entry !== "object") continue;
    const p = record(entry);
    out.push({ id: str(p.id), name: str(p.n), avatar: str(p.a), language: str(p.l) });
  }
  return out;
}

function wireAction(kind: ChatGameKind, action: ChatGameAction): Record<string, unknown> {
  const a = record(action);
  const resign = a.resign === true;
  switch (kind) {
    case "xox":
    case "four": {
      const cell = kind === "xox" ? a.cell : a.column;
      if (typeof cell === "number" && Number.isInteger(cell)) return { c: cell };
      throw invalid("action", kind === "xox" ? "is { cell: 0-8 } in xox" : "is { column: 0-6 } in four");
    }
    case "rps": {
      const hand = HANDS.findIndex((h) => h === a.hand);
      if (hand >= 0) return { h: hand };
      throw invalid("action", 'is { hand: "rock" | "paper" | "scissors" } in rps');
    }
    case "checkers":
      if (resign) return { r: 1 };
      if (Array.isArray(a.move) && a.move.length === 2 && a.move.every((v) => typeof v === "number")) return { m: a.move };
      throw invalid("action", "is { move: [from, to] } or { resign: true } in checkers");
    case "chess":
      if (resign) return { r: 1 };
      if (typeof a.move === "string" && a.move) return { m: a.move };
      throw invalid("action", 'is { move: "e2e4" } or { resign: true } in chess');
    case "bomb":
      if (typeof a.submit === "string") return { w: a.submit };
      if (typeof a.type === "string") return { t: a.type };
      throw invalid("action", "is { type: text } or { submit: word } in bomb");
    case "pong":
      if (typeof a.paddle === "number" && Number.isFinite(a.paddle)) return { x: a.paddle };
      throw invalid("action", "is { paddle: x } in pong");
  }
}

interface ChatGameContext {
  realtime: Realtime | null;
  myId(): string;
  hub(event: PropertyKey, payload: unknown): void;
}

export interface ChatGameHandle {
  game: ChatGame;
  update(seat: unknown, players: unknown, state: unknown, rematch: unknown): void;
  tick(frame: unknown): void;
  close(reason: "left" | "gone"): void;
}

export class ChatGame extends Emitter<ChatGameEvents> {
  private seatNow: Seat | -1 = -1;
  private playerList: ChatGamePlayer[] = [];
  private current: ChatGameState;
  private votes: [boolean, boolean] = [false, false];
  private open = true;

  static open(ref: { id: string; chatId: string; kind: ChatGameKind }, ctx: ChatGameContext): ChatGameHandle {
    const game = new ChatGame(ref.id, ref.chatId, ref.kind, ctx);
    return {
      game,
      update: (seat, players, state, rematch) => game.update(seat, players, state, rematch),
      tick: (frame) => game.emit("frame", { game, frame: frameOf(frame) }),
      close: (reason) => game.close(reason),
    };
  }

  private constructor(
    readonly id: string,
    readonly chatId: string,
    readonly kind: ChatGameKind,
    private readonly ctx: ChatGameContext,
  ) {
    super();
    this.current = stateOf(kind, {});
  }

  get isOpen(): boolean {
    return this.open;
  }

  get seat(): Seat | -1 {
    return this.seatNow;
  }

  get players(): ChatGamePlayer[] {
    return this.playerList;
  }

  get opponent(): ChatGamePlayer | null {
    return this.playerList.find((p) => p.id && p.id !== this.ctx.myId()) ?? null;
  }

  get state(): ChatGameState {
    return this.current;
  }

  get rematchVotes(): [boolean, boolean] {
    return [this.votes[0], this.votes[1]];
  }

  get over(): boolean {
    const s = this.current;
    switch (s.kind) {
      case "chess":
        return s.outcome !== null;
      case "pong":
        return s.phase === "over";
      default:
        return s.winner !== null;
    }
  }

  get myTurn(): boolean {
    const s = this.current;
    const seat = this.seatNow;
    if (seat === -1 || this.over || this.playerList.length < 2) return false;
    switch (s.kind) {
      case "rps":
        return !s.picked[seat];
      case "chess":
        return (s.moves.length % 2 === 0 ? s.white : 1 - s.white) === seat;
      case "pong":
        return s.phase === "live" || s.phase === "serving";
      case "bomb":
        return s.phase === "live" && !!s.prompt && s.turn === seat;
      default:
        return s.turn === seat;
    }
  }

  async act(action: ChatGameAction): Promise<boolean> {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `chat game ${this.id} is closed`);
    const a = wireAction(this.kind, action);
    return (await requireRealtime(this.ctx.realtime).request("cg:act", { id: this.id, a })) === true;
  }

  rematch(): void {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `chat game ${this.id} is closed`);
    if (!this.over) throw new WordBombError("INVALID", "a rematch can only be asked for once the game is over");
    this.ctx.realtime?.send("cg:rematch", { id: this.id });
  }

  leave(): void {
    if (!this.open) return;
    this.ctx.realtime?.send("cg:leave", { id: this.id });
    this.close("left");
  }

  protected override relay(event: keyof ChatGameEvents, payload: unknown): void {
    this.ctx.hub(`chatgame.${event}`, payload);
  }

  private update(seat: unknown, players: unknown, state: unknown, rematch: unknown): void {
    if (!this.open) return;
    if (seat === 0 || seat === 1 || seat === -1) this.seatNow = seat;
    this.playerList = playersOf(players);
    const me = this.ctx.myId();
    const mine = list(players).findIndex((p) => str(record(p).id) === me);
    if (seat === undefined && (mine === 0 || mine === 1)) this.seatNow = mine;
    this.current = stateOf(this.kind, state);
    if (Array.isArray(rematch)) this.votes = pair(rematch, (v) => v === true);
    this.emit("state", { game: this });
  }

  private close(reason: "left" | "gone"): void {
    if (!this.open) return;
    this.open = false;
    this.emit("closed", { game: this, reason });
  }
}

interface ChatGamesContext {
  http: Http;
  users: Users;
  session: Session;
  realtime: Realtime | null;
  language(): string;
  hub(event: PropertyKey, payload: unknown): void;
}

export class ChatGames {
  private readonly games = new Map<string, ChatGameHandle>();
  private readonly finished = new Map<string, ChatGameHandle>();
  private readonly joining = new Map<string, Promise<ChatGame>>();
  private readonly joinTimes: number[] = [];
  private gate: Promise<unknown> = Promise.resolve();
  private pass = 0;

  constructor(private readonly ctx: ChatGamesContext) {}

  get all(): ChatGame[] {
    return [...this.games.values()].map((handle) => handle.game);
  }

  get(id: string): ChatGame | null {
    return (this.games.get(id) ?? this.finished.get(id))?.game ?? null;
  }

  async start(user: UserLike, kind: ChatGameKind): Promise<ChatGame> {
    if (!CHAT_GAME_KINDS.includes(kind)) throw invalid("kind", `must be one of ${CHAT_GAME_KINDS.join(", ")}`);
    await this.requireSeat();
    const chatId = chatIdWith(this.ctx.session.me.id, await this.ctx.users.resolve(user));
    const r = record(await this.ctx.http.post("social", `/inbox/${encodeURIComponent(chatId)}/game`, { g: kind }));
    return this.join({ id: str(r.i), chatId, game: kind });
  }

  async join(ref: ChatGameRef): Promise<ChatGame> {
    const kind = CHAT_GAME_KINDS.find((k) => k === ref.game);
    if (!kind) throw invalid("game", `must be one of ${CHAT_GAME_KINDS.join(", ")}`);
    if (!SESSION_ID.test(ref.id)) throw invalid("id", "must be the 24 character id of a chat game message");
    if (ref.chatId.split("_").length !== 2) throw invalid("chatId", "must be a direct chat, applications only play chat games in DMs");
    const known = this.get(ref.id);
    let game: ChatGame;
    if (known?.isOpen) {
      game = known;
    } else {
      let pending = this.joining.get(ref.id);
      if (!pending) {
        pending = this.open(ref.id, ref.chatId, kind).finally(() => this.joining.delete(ref.id));
        this.joining.set(ref.id, pending);
      }
      game = await pending;
    }
    if (game.kind !== kind) throw new WordBombError("INVALID", `chat game ${ref.id} is a ${game.kind} game, not ${kind}`);
    return game;
  }

  receive(e: string, d: unknown): void {
    const frame = record(d);
    const id = str(frame.id);
    const handle = this.games.get(id) ?? this.finished.get(id);
    if (!handle) return;
    if (e === "cg:tick") {
      handle.tick(frame.f);
      return;
    }
    if (e !== "cg:state") return;
    handle.update(undefined, frame.players, frame.s, frame.rm);
    this.place(id, handle);
  }

  rejoin(): void {
    const pass = ++this.pass;
    for (const handle of [...this.finished.values()]) handle.close("gone");
    void this.rejoinAll(pass);
  }

  closeAll(): void {
    this.pass++;
    for (const handle of [...this.games.values(), ...this.finished.values()]) handle.close("gone");
  }

  private async open(id: string, chatId: string, kind: ChatGameKind): Promise<ChatGame> {
    await this.requireSeat();
    const r = await this.enter(id);
    const real = kindOfView(r.s);
    if (real && real !== kind) {
      this.ctx.realtime?.send("cg:leave", { id });
      throw new WordBombError("INVALID", `chat game ${id} is a ${real} game, not ${kind}`);
    }
    const handle = ChatGame.open({ id, chatId, kind }, { realtime: this.ctx.realtime, myId: () => this.ctx.session.me.id, hub: this.ctx.hub });
    handle.game.once("closed", () => {
      if (this.games.get(id) === handle) this.games.delete(id);
      if (this.finished.get(id) === handle) this.finished.delete(id);
    });
    this.games.set(id, handle);
    handle.update(r.seat, r.players, r.s, undefined);
    this.place(id, handle);
    return handle.game;
  }

  private async rejoinAll(pass: number): Promise<void> {
    for (const handle of [...this.games.values()]) {
      if (pass !== this.pass) return;
      if (!handle.game.isOpen) continue;
      try {
        const r = await this.enter(handle.game.id);
        if (pass !== this.pass || !handle.game.isOpen) continue;
        handle.update(r.seat, r.players, r.s, undefined);
        this.place(handle.game.id, handle);
      } catch (e) {
        if (e instanceof WordBombError && (e.code === "NOT_FOUND" || e.code === "FORBIDDEN")) handle.close("gone");
      }
    }
  }

  private place(id: string, handle: ChatGameHandle): void {
    if (!handle.game.isOpen) return;
    if (!handle.game.over) {
      this.finished.delete(id);
      this.games.set(id, handle);
      return;
    }
    this.games.delete(id);
    this.finished.delete(id);
    this.finished.set(id, handle);
    if (this.finished.size <= FINISHED_MAX) return;
    const oldest = this.finished.values().next();
    if (!oldest.done) oldest.value.game.leave();
  }

  private async requireSeat(): Promise<void> {
    if (!(await this.ctx.session.allows("seat"))) throw new WordBombError("BOT_OFF", `chat games need Bot. ${BOT_OFF_TEXT}`);
  }

  private slot(): Promise<void> {
    const next = this.gate.then(async () => {
      for (;;) {
        const now = Date.now();
        while (this.joinTimes.length && now - (this.joinTimes[0] ?? 0) >= JOIN_WINDOW) this.joinTimes.shift();
        if (this.joinTimes.length < JOIN_MAX) {
          this.joinTimes.push(now);
          return;
        }
        await sleep((this.joinTimes[0] ?? now) + JOIN_WINDOW - now);
      }
    });
    this.gate = next.catch(() => {});
    return next;
  }

  private async enter(id: string): Promise<Record<string, unknown>> {
    const realtime = requireRealtime(this.ctx.realtime);
    await this.slot();
    const r = record(await realtime.request("cg:join", { id, l: this.ctx.language() }));
    if (r.ok === true) return r;
    const reason = reasonOf(r);
    if (reason === "gone") throw new WordBombError("NOT_FOUND", "that chat game is gone");
    throw new WordBombError("FORBIDDEN", `you may not join this chat game${reason ? ` (${reason})` : ""}: its message was deleted, it isn't in a direct chat with you, or applications don't play it`);
  }
}
