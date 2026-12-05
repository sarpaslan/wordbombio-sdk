import type { MessageInput } from "./embeds.js";
import { Emitter } from "./emitter.js";
import { WordBombError } from "./errors.js";
import { dispatch, pickPlayer, upperFor, type FeedEvent, type FeedHost, type FeedSink, type PodiumEntry, type SharedRoomEvents } from "./feed.js";
import type { Interactions } from "./interactions.js";
import { requireRealtime, type Realtime } from "./realtime.js";
import type { Player } from "./types.js";
import { list, num, record, str } from "./util.js";

export type WatchedRoomEvents = SharedRoomEvents<WatchedRoom>;

interface Seat {
  sid: string;
  id: string;
  name: string;
  bot: boolean;
  spectating: boolean;
  hearts: number;
  eliminated: boolean;
  language: string;
}

interface WatchedContext {
  realtime: Realtime | null;
  interactions: Interactions;
  hub(event: PropertyKey, payload: unknown): void;
}

export interface WatchedFeed {
  room: WatchedRoom;
  readonly shown: boolean;
  apply(lines: string[]): void;
  close(): void;
  reveal(on: boolean): void;
}

const GONE_MAX = 64;
const TAGS = new Set("SjlCgGtcxhHef");

function fields(line: string, count: number): string[] {
  const out: string[] = [];
  let from = 2;
  for (let i = 1; i < count; i++) {
    const at = line.indexOf(":", from);
    if (at < 0) break;
    out.push(line.slice(from, at));
    from = at + 1;
  }
  out.push(from <= line.length ? line.slice(from) : "");
  return out;
}

export class WatchedRoom extends Emitter<WatchedRoomEvents> {
  readonly watched: true = true;
  readonly used = new Set<string>();
  private readonly seats = new Map<string, Seat>();
  private readonly gone = new Map<string, Player>();
  private readonly feedHost: FeedHost;
  private readonly sink: FeedSink;
  private modeId = 0;
  private lang = "en-US";
  private running = false;
  private turnSession = "";
  private letters = "";
  private snapshotted = false;
  private ready = false;
  private open = true;
  private shown = false;

  static open(id: string, ctx: WatchedContext): WatchedFeed {
    const room = new WatchedRoom(id, ctx);
    return {
      room,
      get shown() {
        return room.shown;
      },
      apply: (lines) => room.apply(lines),
      close: () => room.close(),
      reveal: (on) => room.reveal(on),
    };
  }

  private constructor(
    readonly id: string,
    private readonly ctx: WatchedContext,
  ) {
    super();
    this.feedHost = {
      used: this.used,
      me: () => "",
      mode: () => this.modeId,
      prompt: () => this.letters,
      playing: () => {
        let playing = 0;
        for (const seat of this.seats.values()) if (seat.hearts > 0) playing++;
        return playing;
      },
      meIn: () => false,
      lookup: (sid) => this.lookup(str(sid)),
      upper: (word) => upperFor(word, this.lang),
    };
    this.sink = {
      countdown: (e) => this.emit("game.countdown", { room: this, ...e }),
      start: (e) => this.emit("game.start", { room: this, ...e }),
      stop: () => {
        this.running = false;
        this.turnSession = "";
        this.emit("game.stop", { room: this });
      },
      solve: (e) => this.emit("game.solve", { room: this, ...e }),
      miss: (e) => this.emit("game.miss", { room: this, ...e }),
      hurt: (e) => this.emit("game.hurt", { room: this, ...e }),
      heal: (e) => this.emit("game.heal", { room: this, ...e }),
      eliminated: (e) => this.emit("game.eliminated", { room: this, ...e }),
      finished: (e) => this.emit("game.finished", { room: this, ...e }),
      end: (e) => this.emit("game.end", { room: this, ...e }),
    };
  }

  get isOpen(): boolean {
    return this.open;
  }

  get mode(): number {
    return this.modeId;
  }

  get language(): string {
    return this.lang;
  }

  get started(): boolean {
    return this.running;
  }

  get prompt(): string {
    return this.letters;
  }

  get players(): Player[] {
    return [...this.seats.values()].map((seat) => this.toPlayer(seat));
  }

  get currentPlayer(): Player | null {
    return this.running && this.turnSession ? this.lookup(this.turnSession) : null;
  }

  player(ref: string): Player {
    const hit = pickPlayer(this.players, ref);
    if (!hit) throw new WordBombError("NOT_FOUND", `nobody called "${ref}" in watched room ${this.id}`);
    return hit;
  }

  async post(message: MessageInput): Promise<string> {
    this.assertOpen();
    return this.ctx.interactions.post(this, this.id, message);
  }

  async wordsLeft(syllable: string): Promise<number> {
    this.assertOpen();
    return requireRealtime(this.ctx.realtime).count({ p: upperFor(syllable, this.lang), k: this.id });
  }

  protected override relay(event: keyof WatchedRoomEvents, payload: unknown): void {
    if (this.shown) this.ctx.hub(event, payload);
  }

  private reveal(on: boolean): void {
    if (on === this.shown || (on && !this.open)) return;
    if (on) {
      this.shown = true;
      this.emit("room.joined", { room: this });
      if (this.ready) this.ctx.hub("room.ready", { room: this });
      return;
    }
    this.emit("room.closed", { room: this, reason: "seated", code: 0 });
    this.shown = false;
  }

  private assertOpen(): void {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `watched room ${this.id} is closed`);
  }

  private toPlayer(seat: Seat): Player {
    return {
      sessionId: seat.sid,
      id: seat.id,
      name: seat.name,
      avatar: "",
      hearts: seat.hearts,
      eliminated: seat.eliminated,
      spectating: seat.spectating,
      isHost: false,
      isMe: false,
      isTurn: this.running && this.turnSession === seat.sid,
      isGuest: seat.id.length < 10,
      isBot: seat.bot,
      language: seat.language || this.lang,
    };
  }

  private lookup(sid: string): Player | null {
    const seat = this.seats.get(sid);
    return seat ? this.toPlayer(seat) : this.gone.get(sid) ?? null;
  }

  private feed(event: FeedEvent): void {
    dispatch(event, this.feedHost, this.sink);
  }

  private close(): void {
    if (!this.open) return;
    this.open = false;
    this.emit("room.closed", { room: this, reason: "unwatched", code: 0 });
    this.shown = false;
  }

  private leave(sid: string, seat: Seat): void {
    const player = this.toPlayer(seat);
    this.seats.delete(sid);
    this.gone.set(sid, player);
    if (this.gone.size > GONE_MAX) {
      const oldest = this.gone.keys().next();
      if (!oldest.done) this.gone.delete(oldest.value);
    }
    this.emit("room.player.left", { room: this, player });
  }

  private endSnapshot(before: Map<string, Seat> | null): void {
    if (!before) return;
    for (const [sid, seat] of before) if (!this.seats.has(sid)) this.leave(sid, seat);
  }

  private apply(lines: string[]): void {
    if (!this.open) return;
    let snapshot = false;
    let before: Map<string, Seat> | null = null;
    let settings = false;
    let changed = false;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i] ?? "";
      const tag = line[0];
      if (!tag || !TAGS.has(tag) || (line.length > 1 && line[1] !== ":")) continue;
      if (snapshot && tag !== "j") {
        this.endSnapshot(before);
        snapshot = false;
        before = null;
      }
      switch (tag) {
        case "S": {
          const [mode = "", language = "", started = ""] = fields(line, 3);
          const nextMode = num(mode);
          const nextLanguage = language || this.lang;
          if (this.snapshotted && (nextMode !== this.modeId || nextLanguage !== this.lang)) settings = true;
          before = this.snapshotted ? new Map(this.seats) : null;
          this.modeId = nextMode;
          this.lang = nextLanguage;
          this.running = started === "1";
          this.seats.clear();
          this.turnSession = "";
          this.snapshotted = true;
          snapshot = true;
          break;
        }
        case "j": {
          const [sid = "", id = "", bot = "", spec = "", life = "", language = "", name = ""] = fields(line, 7);
          if (!sid) break;
          const known = this.seats.get(sid);
          const spectating = spec === "1";
          const hearts = num(life);
          const out = !spectating && (hearts <= 0 || (!!known?.eliminated && !snapshot));
          const seat: Seat = { sid, id, name: name || "Guest", bot: bot === "1", spectating, hearts, eliminated: this.running && out, language };
          this.seats.set(sid, seat);
          this.gone.delete(sid);
          const fresh = snapshot ? !!before && !before.has(sid) : !known;
          if (fresh) this.emit("room.player.joined", { room: this, player: this.toPlayer(seat) });
          break;
        }
        case "l": {
          const [sid = ""] = fields(line, 1);
          const seat = this.seats.get(sid);
          if (seat) this.leave(sid, seat);
          break;
        }
        case "C": {
          const [seconds = ""] = fields(line, 1);
          this.feed({ t: "countdown", seconds: num(seconds) });
          break;
        }
        case "g":
          this.running = true;
          for (const seat of this.seats.values()) seat.eliminated = false;
          this.feed({ t: "start" });
          break;
        case "G": {
          const [winners = ""] = fields(line, 1);
          const rows: PodiumEntry[] = [];
          for (const sid of winners.split(",")) {
            if (sid) rows.push({ place: 1, name: this.lookup(sid)?.name ?? "", sessionId: sid });
          }
          const next = lines[i + 1] ?? "";
          const matchId = next.startsWith("M:") ? next.slice(2) || null : null;
          if (next.startsWith("M:")) i++;
          this.feed({ t: "end", rows, matchId });
          this.feed({ t: "stop" });
          break;
        }
        case "t": {
          const [sid = "", prompt = ""] = fields(line, 2);
          this.running = true;
          this.turnSession = sid;
          this.letters = prompt;
          break;
        }
        case "c": {
          const [sid = "", word = ""] = fields(line, 2);
          this.feed({ t: "solve", s: sid, word });
          break;
        }
        case "x": {
          const [sid = "", result = "", word = ""] = fields(line, 3);
          this.feed({ t: "miss", s: sid, result, word });
          break;
        }
        case "h": {
          const [sid = "", value = ""] = fields(line, 2);
          const hearts = num(value);
          const seat = this.seats.get(sid);
          if (seat) seat.hearts = hearts;
          this.feed({ t: "hurt", s: sid, hearts, prompt: null });
          break;
        }
        case "H": {
          const [sid = "", value = ""] = fields(line, 2);
          const hearts = num(value);
          const seat = this.seats.get(sid);
          if (seat) {
            seat.hearts = hearts;
            if (hearts > 0) seat.eliminated = false;
          }
          this.feed({ t: "heal", s: sid, hearts });
          break;
        }
        case "e": {
          const [sid = ""] = fields(line, 1);
          const seat = this.seats.get(sid);
          if (seat) {
            seat.eliminated = true;
            seat.hearts = 0;
          }
          this.feed({ t: "eliminated", s: sid });
          break;
        }
        case "f": {
          const [sid = "", place = ""] = fields(line, 2);
          this.feed({ t: "finished", s: sid, place: num(place) });
          break;
        }
        default:
          continue;
      }
      changed = true;
    }
    if (snapshot) this.endSnapshot(before);
    if (!this.ready && (this.snapshotted || this.seats.size)) {
      this.ready = true;
      this.emit("room.ready", { room: this });
    } else if (settings && this.ready) {
      this.emit("room.settings", { room: this });
    }
    if (changed && this.ready) this.emit("room.state", { room: this });
  }
}

const REANNOUNCE_WAIT = 10000;

interface WatchedRoomsContext extends WatchedContext {
  events(): boolean;
}

export class WatchedRooms {
  private readonly feeds = new Map<string, WatchedFeed>();
  private readonly unconfirmed = new Set<string>();
  private recheckTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly ctx: WatchedRoomsContext) {}

  get visible(): WatchedRoom[] {
    const out: WatchedRoom[] = [];
    for (const feed of this.feeds.values()) if (feed.shown) out.push(feed.room);
    return out;
  }

  get(id: string): WatchedRoom | null {
    const feed = this.feeds.get(id);
    return feed?.shown ? feed.room : null;
  }

  receive(e: string, d: unknown): void {
    if (!this.ctx.events()) return;
    if (e === "app:room") this.onRoom(d);
    else if (e === "app:ev") for (const entry of list(d)) this.onEvents(entry);
  }

  recheck(): void {
    this.stopRecheck();
    for (const key of this.feeds.keys()) this.unconfirmed.add(key);
    if (!this.unconfirmed.size) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      for (const key of [...this.unconfirmed]) this.drop(key);
      this.unconfirmed.clear();
    }, REANNOUNCE_WAIT);
  }

  closeAll(): void {
    this.stopRecheck();
    for (const key of [...this.feeds.keys()]) this.drop(key);
  }

  private stopRecheck(): void {
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
    this.unconfirmed.clear();
  }

  private drop(key: string): void {
    const feed = this.feeds.get(key);
    if (!feed) return;
    this.feeds.delete(key);
    this.ctx.interactions.unwatch(key, feed);
    feed.close();
  }

  private onRoom(d: unknown): void {
    const frame = record(d);
    const key = str(frame.k);
    if (!key) return;
    this.unconfirmed.delete(key);
    if (frame.open === false || frame.open === 0) this.drop(key);
    else this.ensure(key);
  }

  private onEvents(entry: unknown): void {
    const frame = record(entry);
    const key = str(frame.k);
    const ev = frame.ev;
    const lines = typeof ev === "string" ? ev.split("\n") : list(ev).map((line) => str(line));
    if (!key || !lines.length) return;
    this.unconfirmed.delete(key);
    this.ensure(key).apply(lines);
  }

  private ensure(key: string): WatchedFeed {
    const existing = this.feeds.get(key);
    if (existing) return existing;
    const feed = WatchedRoom.open(key, this.ctx);
    this.feeds.set(key, feed);
    this.ctx.interactions.watch(key, feed);
    return feed;
  }
}
