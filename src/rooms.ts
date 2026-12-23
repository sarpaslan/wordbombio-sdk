import type { Client, Room as ColyseusRoom } from "@colyseus/sdk";
import { Unpackr } from "msgpackr";
import { BOT_OFF_TEXT, joinError, WordBombError, type ErrorCode } from "./errors.js";
import { GameRoom, type GameRoomContext, type RawState, type RestartInfo, type SeatHandle } from "./room.js";
import type { Room, RoomListing } from "./types.js";
import { list, num, record, sleep, str, wholeNumber } from "./util.js";
import type { WatchedRoom, WatchedRooms } from "./watched.js";

const LOBBY_TIMEOUT = 5000;
const LOBBY_SEND_DELAY = 800;
const PROFILE_SEND_WAIT = 1500;
const SETTLE_TIMEOUT = 3000;
const REJOIN_DELAY = 2000;
const RESTART_FIRST_DELAY = 3000;
const RESTART_MAX_DELAY = 30000;
const RESTART_ATTEMPTS = 10;
const RESTART_FATAL = new Set<ErrorCode>(["BANNED", "KICKED", "BOTS_NOT_ALLOWED", "AUTH_FAILED", "BOT_OFF", "BOT_ROOM_LIMIT"]);
const REJOIN_PASSING = new Set<ErrorCode>(["JOIN_FAILED", "TIMEOUT", "JOIN_TOO_FAST", "ALREADY_IN_ROOM"]);

export interface JoinOptions {
  spectate?: boolean;
  language?: string;
}

export interface CreateRoomOptions {
  mode?: number;
  language?: string;
  multiLanguage?: boolean;
  private?: boolean;
  hearts?: number;
  timer?: number;
  maxPlayers?: number;
  config?: Record<string, unknown>;
}

export interface RoomsContext extends Omit<GameRoomContext, "restarting"> {
  language: string;
  rejoin: boolean;
  watched: WatchedRooms;
  canSeat(): Promise<boolean>;
  failed(e: unknown): void;
}

const ROOM_CODE = /^[A-Z]{4}$/;

function normalizeId(roomId: string): string {
  const id = roomId.trim();
  return id.length === 4 ? id.toUpperCase() : id;
}

const notRoomCode = (roomId: unknown) => new WordBombError("INVALID", `${JSON.stringify(String(roomId).slice(0, 32))} is not a room code, codes are 4 letters like ABCD`);

const unpackr = new Unpackr({ useRecords: true, structuredClone: false });

export class Lobby {
  constructor(
    private readonly client: Client,
    private readonly language: string,
  ) {}

  async rooms(): Promise<RoomListing[]> {
    return this.with(async (lobby) => {
      const snapshot = await new Promise<unknown>((resolve, reject) => {
        const timer = setTimeout(() => reject(new WordBombError("TIMEOUT", "the lobby sent no room list")), LOBBY_TIMEOUT);
        lobby.onMessage("rooms", (m: unknown) => {
          clearTimeout(timer);
          resolve(m);
        });
      });
      const packed = record(snapshot).b;
      const rows: unknown = packed instanceof Uint8Array ? unpackr.unpack(packed) : Array.isArray(packed) ? unpackr.unpack(Uint8Array.from(packed)) : [];
      const out: RoomListing[] = [];
      for (const entry of list(rows)) {
        const row = record(entry);
        const md = record(row.metadata);
        if (md.ranked || md.tournament || md.player1) continue;
        out.push({
          id: str(row.roomId),
          name: str(md.name),
          players: num(row.clients),
          mode: num(md.mode),
          eventRoom: !!md.eventType,
          multiLanguage: md.mlang === true,
          language: str(md.language),
          started: md.started === true,
          guestsAllowed: md.g !== false,
        });
      }
      return out;
    });
  }

  async send(type: string, payload: unknown): Promise<void> {
    await this.with(async (lobby) => {
      await sleep(LOBBY_SEND_DELAY);
      lobby.send(type, payload);
      await sleep(PROFILE_SEND_WAIT);
    });
  }

  private async with<T>(fn: (lobby: ColyseusRoom) => Promise<T>): Promise<T> {
    const lobby = await this.client.joinOrCreate("lobby", { locale: this.language }).catch((e: unknown) => {
      throw joinError(e);
    });
    lobby.onMessage("*", () => {});
    try {
      return await fn(lobby);
    } finally {
      lobby.leave().catch(() => {});
    }
  }
}

export class RoomRegistry {
  private readonly seats = new Map<string, SeatHandle>();
  private readonly rejoins = new Map<string, ReturnType<typeof setTimeout>>();
  private queue: Promise<unknown> = Promise.resolve();
  private epoch = 0;

  constructor(
    private readonly client: Client,
    private readonly lobby: Lobby,
    private readonly ctx: RoomsContext,
  ) {}

  get all(): Room[] {
    return [...this.seated, ...this.watched];
  }

  get seated(): GameRoom[] {
    return [...this.seats.values()].map((seat) => seat.room);
  }

  get watched(): WatchedRoom[] {
    return this.ctx.watched.visible;
  }

  get(roomId: string): Room | null {
    return this.seats.get(normalizeId(roomId))?.room ?? this.ctx.watched.get(roomId.trim());
  }

  list(): Promise<RoomListing[]> {
    return this.lobby.rooms();
  }

  async join(roomId: string, opts: JoinOptions = {}): Promise<GameRoom> {
    const id = typeof roomId === "string" ? normalizeId(roomId) : "";
    if (!ROOM_CODE.test(id)) throw notRoomCode(roomId);
    if (!(await this.ctx.canSeat())) throw new WordBombError("BOT_OFF", BOT_OFF_TEXT);
    return this.serial(async () => this.seats.get(id)?.room ?? this.adopt(await this.connectById(id, opts), opts));
  }

  async create(opts: CreateRoomOptions = {}): Promise<GameRoom> {
    const config: Record<string, unknown> = { ...opts.config };
    const hearts = wholeNumber(opts.hearts, "hearts", 1, 3);
    const maxPlayers = wholeNumber(opts.maxPlayers, "maxPlayers", 1, 32);
    const timer = wholeNumber(opts.timer, "timer", 0, 600);
    if (hearts !== undefined) config.heart = hearts;
    if (timer !== undefined) config.timer = timer;
    if (maxPlayers !== undefined) config.maxPlayer = maxPlayers;
    if (!(await this.ctx.canSeat())) throw new WordBombError("BOT_OFF", BOT_OFF_TEXT);
    return this.serial(async () => {
      const room = await this.adopt(await this.connectNew(opts, config), {});
      if (opts.multiLanguage && opts.language) await room.settings({ language: opts.language });
      return room;
    });
  }

  async leave(roomId: string): Promise<void> {
    const id = normalizeId(roomId);
    clearTimeout(this.rejoins.get(id));
    this.rejoins.delete(id);
    await this.seats.get(id)?.room.leave();
  }

  async leaveAll(): Promise<void> {
    this.epoch++;
    for (const timer of this.rejoins.values()) clearTimeout(timer);
    this.rejoins.clear();
    await Promise.all(this.seated.map((room) => room.leave()));
  }

  broadcast(type: string, payload: unknown): number {
    let sent = 0;
    for (const seat of this.seats.values()) {
      if (!seat.room.isOpen) continue;
      seat.send(type, payload);
      sent++;
    }
    return sent;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private connectById(id: string, opts: JoinOptions): Promise<ColyseusRoom<RawState>> {
    return this.client.joinById<RawState>(id, { locale: opts.language ?? this.ctx.language, spectate: !!opts.spectate }).catch((e: unknown) => {
      throw joinError(e);
    });
  }

  private connectNew(opts: CreateRoomOptions, config: Record<string, unknown>): Promise<ColyseusRoom<RawState>> {
    return this.client
      .create<RawState>("my_room", {
        locale: opts.multiLanguage ? "mlang" : opts.language ?? this.ctx.language,
        open: !opts.private,
        mode: opts.mode ?? 0,
        config,
      })
      .catch((e: unknown) => {
        throw joinError(e);
      });
  }

  private later(id: string, ms: number, fn: () => void): void {
    clearTimeout(this.rejoins.get(id));
    const timer = setTimeout(() => {
      this.rejoins.delete(id);
      fn();
    }, ms);
    this.rejoins.set(id, timer);
  }

  private recover(info: RestartInfo, opts: JoinOptions, attempt: number, epoch = this.epoch): void {
    this.later(info.roomId, Math.min(RESTART_FIRST_DELAY * 2 ** attempt, RESTART_MAX_DELAY), () => {
      if (this.seats.has(info.roomId)) return;
      this.serial(async () => this.seats.get(info.roomId)?.room ?? this.back(epoch, () => this.reconnect(info, opts), opts)).catch((e: unknown) => {
        if (epoch !== this.epoch || this.rejoins.has(info.roomId)) return;
        const code = e instanceof WordBombError ? e.code : null;
        if (attempt + 1 >= RESTART_ATTEMPTS || (code && RESTART_FATAL.has(code))) this.ctx.failed(e);
        else this.recover(info, opts, attempt + 1, epoch);
      });
    });
  }

  private rejoin(id: string, opts: JoinOptions, attempt: number, epoch = this.epoch): void {
    this.later(id, Math.min(REJOIN_DELAY * 2 ** attempt, RESTART_MAX_DELAY), () => {
      if (this.seats.has(id)) return;
      this.ctx
        .canSeat()
        .then((can) => {
          if (!can) throw new WordBombError("BOT_OFF", BOT_OFF_TEXT);
          return this.serial(async () => this.seats.get(id)?.room ?? this.back(epoch, () => this.connectById(id, opts), opts));
        })
        .catch((e: unknown) => {
          if (epoch !== this.epoch || this.rejoins.has(id)) return;
          const code = e instanceof WordBombError ? e.code : null;
          if (attempt + 1 < RESTART_ATTEMPTS && code && REJOIN_PASSING.has(code)) this.rejoin(id, opts, attempt + 1, epoch);
          else this.ctx.failed(e);
        });
    });
  }

  private async back(epoch: number, connect: () => Promise<ColyseusRoom<RawState>>, opts: JoinOptions): Promise<GameRoom> {
    if (epoch !== this.epoch) throw new WordBombError("JOIN_FAILED", "the bot left its rooms before this one came back");
    const raw = await connect();
    if (epoch === this.epoch) return this.adopt(raw, opts, true);
    raw.leave().catch(() => {});
    throw new WordBombError("JOIN_FAILED", "the bot left its rooms before this one came back");
  }

  private async reconnect(info: RestartInfo, opts: JoinOptions): Promise<ColyseusRoom<RawState>> {
    try {
      return await this.connectById(info.roomId, { ...opts, language: info.language });
    } catch (e) {
      if (!(e instanceof WordBombError) || (e.code !== "ROOM_NOT_FOUND" && e.code !== "JOIN_FAILED")) throw e;
    }
    const config: Record<string, unknown> = { multiLang: info.multiLanguage, chain: info.chainStyle };
    if (info.scenario) config.scenario = info.scenario;
    const created = await this.client
      .create<RawState>("my_room", {
        reconnectRoomId: info.roomId,
        locale: info.language,
        mode: info.mode,
        open: !info.locked,
        guests: info.guests,
        ba: info.botAccounts,
        config,
      })
      .catch((e: unknown) => {
        throw joinError(e);
      });
    if (created.roomId === info.roomId) return created;
    created.leave().catch(() => {});
    throw new WordBombError("JOIN_FAILED", `room ${info.roomId} is coming back under another id, trying again`);
  }

  private async adopt(raw: ColyseusRoom<RawState>, rejoinWith: JoinOptions, returning = false): Promise<GameRoom> {
    let settled = false;
    let restart: RestartInfo | null = null;
    const seat = GameRoom.open(raw, {
      ...this.ctx,
      restarting: (info) => {
        restart = info;
      },
    });
    const room = seat.room;
    this.seats.set(room.id, seat);
    room.once("room.closed", ({ reason }) => {
      if (this.seats.get(room.id) === seat) this.seats.delete(room.id);
      if (!this.ctx.rejoin) return;
      if (reason === "restart" && restart) this.recover(restart, rejoinWith, 0);
      else if (reason === "disconnected" && (settled || !returning)) this.rejoin(room.id, rejoinWith, 0);
    });
    seat.announce();
    await seat.settled(SETTLE_TIMEOUT);
    settled = room.isOpen;
    if (!settled) throw new WordBombError("JOIN_FAILED", `room ${room.id} closed right after joining`);
    return room;
  }
}

export type Rooms = Omit<RoomRegistry, "broadcast">;
