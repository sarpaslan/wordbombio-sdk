import type { Room as ColyseusRoom } from "@colyseus/sdk";
import { Autoplayer, type AutoplayOptions } from "./autoplay.js";
import type { MessageInput } from "./embeds.js";
import { Emitter } from "./emitter.js";
import { CLOSE, WordBombError } from "./errors.js";
import { feed, GAME_MESSAGES, pickPlayer, upperFor, type FeedHost, type FeedSink, type LeaveReason, type MissReason, type PlayerEvent, type SharedRoomEvents } from "./feed.js";
import type { Interactions } from "./interactions.js";
import { requireRealtime, type Realtime, type WordEdge, type WordRules } from "./realtime.js";
import type { Player, RoomConfig } from "./types.js";
import { KEY_GAP_MIN, planTyping, resolveTyping, TYPING_MARGIN, type KeyEdit, type Typing } from "./typing.js";
import { epochMs, num, pause, plain, record, sleep, str } from "./util.js";
import { promptFit, type PromptFit, type PromptMatch } from "./words.js";

interface SchemaMap<T> {
  get(key: string): T | undefined;
  forEach(fn: (value: T, key: string) => void): void;
}

interface RawPlayer {
  auth_id?: string;
  username?: string;
  avatar?: string;
  heart?: number;
  eliminated?: boolean;
  spectating?: boolean;
  type?: number;
  bot?: boolean;
  lang?: string;
}

export interface RawState {
  players?: SchemaMap<RawPlayer>;
  host?: string;
  started?: boolean;
  currentPlayerSessionId?: string;
  letter?: string;
  turn?: number;
  time?: number;
  t?: number;
  regen?: number;
  mode?: number;
  locale?: string;
  mlang?: boolean;
  locked?: boolean;
  title?: string;
  cs?: number;
  heart?: number;
  maxp?: number;
  guests?: boolean;
  ba?: boolean;
  sc?: number;
  cat?: string;
  pr?: { cp?: { match?: number } | null } | boolean | null;
  cp?: { match?: number } | null;
  teamMode?: boolean;
  bk?: string;
}

const ORIGINAL_MODE = 0;
const CHAIN_MODE = 1;
const CUSTOM_SCENARIO = 0;
const STARTS_WITH_CHAIN_STYLES = new Set([2, 3]);
const EDGE_SCENARIOS: Record<number, PromptMatch> = { 27: "startsWith", 46: "startsWith", 47: "endsWith", 49: "endsWith" };
const CUSTOM_PROMPT_MATCHES: Record<number, PromptMatch> = { 1: "startsWith", 2: "endsWith" };
const MIN_LENGTH_SCENARIOS: Record<number, number> = { 4: 8 };
const WIRE_EDGES: Partial<Record<PromptMatch, WordEdge>> = { startsWith: "starts", endsWith: "ends" };
const ANSWER_RETRY_GAP = 250;
const ANSWER_RETRY_FOR = 2500;
const SEEN_MAX = 500;
const SUBMIT_TIMEOUT = 2500;
const SETTINGS_GAP = 300;
const SETTINGS_ACK_TIMEOUT = 2000;
const LANGUAGE_TIMEOUT = 3000;
const CHAT_MAX = 255;
const BOT_ROLE = -1;
const MIN_LENGTH_MAX = 30;

export type SubmitOutcome = { ok: true; word: string } | { ok: false; word: string; reason: MissReason };

export interface PlayOptions {
  typing?: Typing;
  signal?: AbortSignal;
}

export interface FindOptions {
  minLength?: number;
  signal?: AbortSignal;
}

export interface AnswerOptions extends PlayOptions {
  minLength?: number;
}

export interface Regen {
  letters: ReadonlyMap<string, number>;
  missing: string[];
  alphabet: { next: string | null; index: number; completed: number };
  heartGains: number;
  heartGainsMax: number;
}

export interface Turn {
  room: GameRoom;
  prompt: string;
  language: string;
  masked: boolean;
  mode: number;
  match: PromptMatch;
  minLength: number;
  deadline: number;
  used: ReadonlySet<string>;
  timeLeftMs(): number;
  active(): boolean;
  matches(word: string): boolean;
  submit(word: string): Promise<SubmitOutcome>;
  play(word: string, opts?: PlayOptions): Promise<SubmitOutcome>;
  answer(opts?: AnswerOptions): Promise<SubmitOutcome>;
  find(opts?: FindOptions): Promise<string | null>;
}

export interface ChatMessage {
  room: GameRoom;
  from: Player | null;
  text: string;
  whisper: boolean;
  team: boolean;
  mentionsMe: boolean;
  reply(text: string): void;
  whisperBack(text: string): void;
}

export interface RestartInfo {
  roomId: string;
  language: string;
  mode: number;
  multiLanguage: boolean;
  locked: boolean;
  guests: boolean;
  botAccounts: boolean;
  chainStyle: number;
  scenario: number;
}

export interface SeatedEvents {
  "room.host": PlayerEvent<GameRoom>;
  "room.language": PlayerEvent<GameRoom>;
  "room.server": { room: GameRoom; text: string; args: Array<string | number> };
  "room.system": { room: GameRoom; text: string };
  "room.popup": { room: GameRoom; title: string; text: string };
  "room.afk": { room: GameRoom; seconds: number; extended: boolean };
  "chat.message": ChatMessage;
  "love.received": { room: GameRoom; from: Player | null };
  "game.turn": Turn;
  "game.regen": { room: GameRoom; regen: Regen };
  "game.alphabet": { room: GameRoom; completed: number };
}

export interface GameRoomEvents extends SharedRoomEvents<GameRoom>, SeatedEvents {}

export interface RoomSettings {
  mode?: number;
  language?: string;
  multiLanguage?: boolean;
  locked?: boolean;
  hearts?: number;
  timer?: number;
  maxPlayers?: number;
  guests?: boolean;
  botAccounts?: boolean;
  [key: string]: unknown;
}

const SETTING_KEYS: Record<string, string> = { hearts: "heart", maxPlayers: "maxPlayer", multiLanguage: "multi_lang", botAccounts: "ba" };

interface ChatPayload { message?: unknown; id?: unknown; type?: unknown; priv?: unknown; team?: unknown }
interface ServerPayload { msg?: unknown; args?: unknown }
interface PopupPayload { title?: unknown; message?: unknown }
interface LovePayload { from?: unknown }
interface AfkPayload { active?: unknown; seconds?: unknown; canExtend?: unknown }
interface RestartPayload { roomId?: unknown; locale?: unknown; mode?: unknown; mlang?: unknown; locked?: unknown; guests?: unknown; ba?: unknown; cs?: unknown; sc?: unknown }

interface Pending {
  word: string;
  key: string;
  resolve: (outcome: SubmitOutcome) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface GameRoomContext {
  keepAlive: boolean;
  typing: Readonly<Required<Typing>>;
  realtime: Realtime | null;
  interactions: Interactions;
  myName(): string;
  hub(event: PropertyKey, payload: unknown): void;
  restarting(info: RestartInfo): void;
  restart(at: number, was: number): void;
}

export interface SeatHandle {
  room: GameRoom;
  send(type: string, payload: unknown): void;
  settled(timeoutMs: number): Promise<void>;
  announce(): void;
}

function minLengthOption(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MIN_LENGTH_MAX) {
    throw new WordBombError("INVALID", `minLength must be a whole number from 1 to ${MIN_LENGTH_MAX}`);
  }
  return value;
}

function sameConfig(a: RoomConfig, b: RoomConfig | null): boolean {
  if (!b) return false;
  let key: keyof RoomConfig;
  for (key in a) if (a[key] !== b[key]) return false;
  return true;
}

export class GameRoom extends Emitter<GameRoomEvents> {
  readonly watched: false = false;
  readonly used = new Set<string>();
  private readonly feedHost: FeedHost;
  private key = "";
  private known = new Map<string, Player>();
  private hostSession = "";
  private lastConfig: RoomConfig | null = null;
  private turnKey = "";
  private turnSerial = 0;
  private turnDeadline = 0;
  private keys: AbortController | null = null;
  private lastKeyAt = 0;
  private typed: { serial: number; key: string } | null = null;
  private settingsQueue: Promise<void> = Promise.resolve();
  private settingsAt = 0;
  private readonly settingAcks = new Set<(changed: boolean) => void>();
  private pending: Pending | null = null;
  private current: Autoplayer | null = null;
  private ready = false;
  private open = true;
  private closing = false;
  private leaving = false;
  private restartPending = false;
  private regenLetters: Map<string, number> | null = null;
  private alpha: { index: number; completed: number; hg: number; hgMax: number } | null = null;
  private regenQueued = false;

  static open(raw: ColyseusRoom<RawState>, ctx: GameRoomContext): SeatHandle {
    const room = new GameRoom(raw, ctx);
    return {
      room,
      send: (type, payload) => room.send(type, payload),
      settled: (timeoutMs) => room.settled(timeoutMs),
      announce: () => room.emit("room.joined", { room }),
    };
  }

  private constructor(
    private readonly raw: ColyseusRoom<RawState>,
    private readonly ctx: GameRoomContext,
  ) {
    super();
    this.feedHost = {
      used: this.used,
      me: () => this.raw.sessionId,
      mode: () => this.mode,
      prompt: () => this.prompt,
      playing: () => {
        let playing = 0;
        this.state?.players?.forEach((p) => {
          if (num(p.heart) > 0) playing++;
        });
        return playing;
      },
      meIn: () => (this.me?.hearts ?? 0) > 0,
      lookup: (sid) => this.lookup(sid),
      upper: (word) => this.upper(word),
    };
    this.bind();
  }

  get id(): string {
    return this.raw.roomId;
  }

  get isOpen(): boolean {
    return this.open;
  }

  get title(): string {
    return str(this.state?.title);
  }

  get mode(): number {
    return num(this.state?.mode);
  }

  get language(): string {
    return str(this.state?.locale, "en-US");
  }

  get multiLanguage(): boolean {
    return this.state?.mlang === true;
  }

  get myLanguage(): string {
    return this.me?.language ?? this.language;
  }

  get config(): RoomConfig {
    const s = this.state;
    return {
      mode: num(s?.mode),
      language: this.language,
      multiLanguage: s?.mlang === true,
      locked: s?.locked === true,
      hearts: num(s?.heart, 2),
      maxPlayers: num(s?.maxp, 16),
      guests: s?.guests !== false,
      botAccounts: s?.ba === true,
      scenario: num(s?.sc),
      teamMode: s?.teamMode === true,
      chainStyle: num(s?.mode) === CHAIN_MODE ? num(s?.cs) : 0,
      timer: num(s?.t),
      regen: num(s?.regen, 1),
      title: str(s?.title),
    };
  }

  get locked(): boolean {
    return this.state?.locked === true;
  }

  get started(): boolean {
    return this.state?.started === true;
  }

  get prompt(): string {
    return str(this.state?.letter);
  }

  get players(): Player[] {
    const out: Player[] = [];
    this.state?.players?.forEach((p, sid) => out.push(this.toPlayer(p, sid)));
    return out;
  }

  get me(): Player | null {
    return this.lookup(this.raw.sessionId);
  }

  get host(): Player | null {
    const host = this.state?.host;
    return host ? this.lookup(host) : null;
  }

  get isHost(): boolean {
    return !!this.raw.sessionId && this.state?.host === this.raw.sessionId;
  }

  get currentPlayer(): Player | null {
    const sid = this.state?.currentPlayerSessionId;
    return this.started && sid ? this.lookup(sid) : null;
  }

  get autoplayer(): Autoplayer | null {
    return this.current?.isRunning ? this.current : null;
  }

  get regen(): Regen | null {
    const letters = this.regenLetters;
    if (!letters) return null;
    const missing: string[] = [];
    for (const [letter, left] of letters) if (left > 0) missing.push(letter);
    const a = this.alpha ?? { index: 0, completed: 0, hg: 0, hgMax: 0 };
    return {
      letters: new Map(letters),
      missing,
      alphabet: { next: [...letters.keys()][a.index] ?? null, index: a.index, completed: a.completed },
      heartGains: a.hg,
      heartGainsMax: a.hgMax,
    };
  }

  player(ref: string): Player {
    const hit = pickPlayer(this.players, ref);
    if (!hit) throw new WordBombError("NOT_FOUND", `nobody called "${ref}" in room ${this.id}`);
    return hit;
  }

  async post(message: MessageInput): Promise<string> {
    this.assertOpen();
    return this.ctx.interactions.post(this, this.key, message);
  }

  say(text: string): void {
    this.send("chat", { message: plain(text, "chat text", CHAT_MAX) });
  }

  whisper(ref: string | Player, text: string): void {
    const message = plain(text, "whisper text", CHAT_MAX);
    this.send("command", { command: "whisper", args: { to: this.resolve(ref).sessionId, message } });
  }

  love(ref: string | Player): void {
    this.send("love", { id: this.resolve(ref).id });
  }

  spectate(on: boolean): void {
    const me = this.me;
    if (!me) throw new WordBombError("NOT_IN_ROOM", `room ${this.id} has no state yet, wait for room.ready`);
    if (me.spectating !== on) this.send("spectate", {});
  }

  start(): void {
    this.send("start", {});
  }

  end(): void {
    this.send("end", {});
  }

  kick(ref: string | Player): void {
    this.send("kick", { id: this.resolve(ref).id, ban: false });
  }

  ban(ref: string | Player): void {
    this.send("kick", { id: this.resolve(ref).id, ban: true });
  }

  giveHost(ref: string | Player): void {
    this.send("host", { id: this.resolve(ref).id });
  }

  setTitle(title: string): void {
    this.send("command", { command: "title", args: { title } });
  }

  settings(patch: RoomSettings): Promise<void> {
    const run = this.settingsQueue.then(async () => {
      for (const message of this.settingMessages(patch)) await this.setting(message);
    });
    this.settingsQueue = run.catch(() => {});
    return run;
  }

  setLanguage(language: string): Promise<boolean> {
    this.assertOpen();
    if (!this.multiLanguage) {
      return Promise.reject(new WordBombError("INVALID", "players only pick their own language in multi-language rooms; the host sets the room language with settings({ language })"));
    }
    if (this.myLanguage === language) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => finish(false), LANGUAGE_TIMEOUT);
      const offLanguage = this.on("room.language", ({ player }) => {
        if (player.isMe) finish(player.language === language);
      });
      const offPopup = this.on("room.popup", ({ text }) => {
        if (text === "invalid_language") finish(false);
      });
      const offClosed = this.on("room.closed", () => finish(false));
      this.raw.send("lang-set", language);
      function finish(ok: boolean): void {
        clearTimeout(timer);
        offLanguage();
        offPopup();
        offClosed();
        resolve(ok);
      }
    });
  }

  clearInput(): Promise<boolean> {
    return this.typeFor(this.turnSerial, "", {});
  }

  type(word: string, typing?: Typing): Promise<boolean> {
    return this.typeFor(this.turnSerial, word, { typing });
  }

  submit(word: string): Promise<SubmitOutcome> {
    return this.submitFor(this.turnSerial, word);
  }

  play(word: string, opts: PlayOptions = {}): Promise<SubmitOutcome> {
    return this.playFor(this.turnSerial, word, opts);
  }

  answer(opts: AnswerOptions = {}): Promise<SubmitOutcome> {
    return this.answerFor(this.turnSerial, opts);
  }

  find(opts: FindOptions = {}): Promise<string | null> {
    return this.findFor(this.turnSerial, opts);
  }

  async wordsLeft(syllable: string): Promise<number> {
    this.assertOpen();
    if (!this.key) throw new WordBombError("NOT_IN_ROOM", `room ${this.id} has no key yet, wait for room.ready`);
    return requireRealtime(this.ctx.realtime).count({ p: this.upper(syllable), k: this.key, ...this.rules() });
  }

  autoplay(opts: AutoplayOptions = {}): Autoplayer {
    const next = new Autoplayer(this, opts, this.ctx.typing);
    this.current?.stop();
    this.current = next;
    return next;
  }

  async leave(): Promise<void> {
    if (!this.open) return;
    this.leaving = true;
    await this.raw.leave().catch(() => {});
  }

  protected override relay(event: keyof GameRoomEvents, payload: unknown): void {
    this.ctx.hub(event, payload);
  }

  private settled(timeoutMs: number): Promise<void> {
    if (this.ready || !this.open) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, timeoutMs);
      const offReady = this.once("room.ready", done);
      const offClosed = this.once("room.closed", done);
      function done(): void {
        clearTimeout(timer);
        offReady();
        offClosed();
        resolve();
      }
    });
  }

  private settingMessages(patch: RoomSettings): Array<Record<string, unknown>> {
    const { mode, language, locked, ...rest } = patch;
    const keys = Object.entries(rest).flatMap(([name, value]) => (value === undefined ? [] : [{ key: SETTING_KEYS[name] ?? name, value }]));
    const head: Record<string, unknown> = this.started ? {} : { ...keys.shift() };
    if (mode !== undefined) head.mode = mode;
    if (language !== undefined) head.language = language;
    const out: Array<Record<string, unknown>> = locked === undefined || locked === this.locked ? [] : [{ locked }];
    if (Object.keys(head).length) out.push(head);
    return [...out, ...keys];
  }

  private async setting(message: Record<string, unknown>): Promise<void> {
    await sleep(Math.max(0, this.settingsAt - Date.now()));
    this.assertOpen();
    const locked = message.locked;
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.settingAcks.delete(check);
        offPopup();
        offServer();
        offClosed();
        resolve();
      };
      const check = (changed: boolean) => {
        if (locked === undefined ? changed : this.locked === locked) finish();
      };
      const timer = setTimeout(finish, SETTINGS_ACK_TIMEOUT);
      const offPopup = this.on("room.popup", ({ text }) => {
        if (text === "only_host_can_change") finish();
      });
      const offServer = this.on("room.server", ({ text }) => {
        if (text === "sn_language_inactive") finish();
      });
      const offClosed = this.on("room.closed", finish);
      this.settingAcks.add(check);
      this.raw.send("settings", message);
    });
    this.settingsAt = Date.now() + SETTINGS_GAP;
  }

  private async typeFor(serial: number, text: string, opts: PlayOptions): Promise<boolean> {
    const typing = resolveTyping(this.ctx.typing, opts.typing);
    if (!this.live(serial, opts.signal)) return false;
    this.keys?.abort();
    const keys = new AbortController();
    this.keys = keys;
    this.typed = null;
    const stop = () => keys.abort();
    opts.signal?.addEventListener("abort", stop);
    try {
      if (!(await this.press(serial, { t: "r", w: "" }, Date.now(), keys.signal))) return false;
      const budget = this.turnKey ? this.turnDeadline - Date.now() - TYPING_MARGIN : Infinity;
      let at = Date.now();
      for (const { gap, edit } of planTyping(text, typing, this.myLanguage, budget)) {
        at += gap;
        if (!(await this.press(serial, edit, at, keys.signal))) return false;
      }
      if (text) this.typed = { serial, key: this.upper(text) };
      return true;
    } finally {
      opts.signal?.removeEventListener("abort", stop);
      if (this.keys === keys) this.keys = null;
    }
  }

  private async press(serial: number, edit: KeyEdit, at: number, signal: AbortSignal): Promise<boolean> {
    const due = Math.max(at, this.lastKeyAt + KEY_GAP_MIN);
    while (!signal.aborted && Date.now() < due) await pause(due - Date.now(), signal);
    if (signal.aborted || !this.live(serial)) return false;
    this.lastKeyAt = Date.now();
    this.raw.send("word", edit);
    return true;
  }

  private live(serial: number, signal?: AbortSignal): boolean {
    return this.open && serial === this.turnSerial && !signal?.aborted;
  }

  private holds(serial: number, word: string): boolean {
    return this.typed?.serial === serial && this.typed.key === this.upper(word);
  }

  private submitFor(serial: number, word: string): Promise<SubmitOutcome> {
    this.assertOpen();
    if (serial !== this.turnSerial) return Promise.resolve({ ok: false, word, reason: "turnOver" });
    if (!this.holds(serial, word)) return Promise.reject(new WordBombError("INVALID", "submit only sends the word room.type just typed this turn, once: type it first, or use play(word)"));
    if (this.pending) return Promise.resolve({ ok: false, word, reason: "busy" });
    this.typed = null;
    return new Promise<SubmitOutcome>((resolve) => {
      const timer = setTimeout(() => this.settle({ ok: false, word, reason: "timeout" }), SUBMIT_TIMEOUT);
      this.pending = { word, key: this.upper(word), resolve, timer };
      this.raw.send("submit", { word });
    });
  }

  private async playFor(serial: number, word: string, opts: PlayOptions): Promise<SubmitOutcome> {
    if ((await this.typeFor(serial, word, opts)) && this.holds(serial, word)) return this.submitFor(serial, word);
    return { ok: false, word, reason: !this.open ? "left" : this.live(serial, opts.signal) ? "busy" : "turnOver" };
  }

  private async answerFor(serial: number, opts: AnswerOptions): Promise<SubmitOutcome> {
    const typing = resolveTyping(this.ctx.typing, opts.typing);
    const word = await this.findFor(serial, opts);
    if (word === null) return { ok: false, word: "", reason: this.open ? "turnOver" : "left" };
    return this.playFor(serial, word, { typing, signal: opts.signal });
  }

  private async findFor(serial: number, opts: FindOptions): Promise<string | null> {
    const minLength = minLengthOption(opts.minLength);
    if (!this.live(serial, opts.signal) || !this.turnKey) return null;
    if (this.prompt.startsWith("#")) throw new WordBombError("NOT_FOUND", "masked prompts have no answer");
    if (!this.key) throw new WordBombError("NOT_IN_ROOM", `room ${this.id} has no key yet`);
    const realtime = requireRealtime(this.ctx.realtime);
    const rules = this.rules();
    const n = Math.max(rules.n ?? 0, minLength) || undefined;
    const request = { k: this.key, ...rules, n, x: this.used.size ? [...this.used].slice(-SEEN_MAX) : undefined };
    const giveUpAt = Date.now() + ANSWER_RETRY_FOR;
    let word = "";
    while (!word) {
      try {
        word = await realtime.answer(request);
      } catch (e) {
        if (!(e instanceof WordBombError) || e.code !== "NOT_YOUR_TURN" || Date.now() + ANSWER_RETRY_GAP > giveUpAt) throw e;
        await sleep(ANSWER_RETRY_GAP);
        if (!this.live(serial, opts.signal)) return null;
      }
    }
    return this.live(serial, opts.signal) ? word : null;
  }

  private get promptMatch(): PromptMatch {
    const s = this.state;
    const mode = num(s?.mode);
    if (mode === CHAIN_MODE) return STARTS_WITH_CHAIN_STYLES.has(num(s?.cs)) ? "startsWith" : "contains";
    if (mode !== ORIGINAL_MODE) return "contains";
    const scenario = num(s?.sc);
    const custom = (typeof s?.pr === "object" ? s.pr?.cp : undefined) ?? s?.cp;
    return EDGE_SCENARIOS[scenario] ?? (scenario === CUSTOM_SCENARIO && custom ? CUSTOM_PROMPT_MATCHES[num(custom.match)] : undefined) ?? "contains";
  }

  private get minLength(): number {
    const s = this.state;
    return (num(s?.mode) === ORIGINAL_MODE && MIN_LENGTH_SCENARIOS[num(s?.sc)]) || 0;
  }

  private rules(): WordRules {
    return { l: this.myLanguage, e: WIRE_EDGES[this.promptMatch], c: str(this.state?.cat) || undefined, n: this.minLength || undefined };
  }

  private get state(): RawState | undefined {
    return this.raw.state;
  }

  private send(type: string, payload: unknown): void {
    this.assertOpen();
    this.raw.send(type, payload);
  }

  private assertOpen(): void {
    if (!this.open) throw new WordBombError("NOT_IN_ROOM", `room ${this.id} is closed`);
  }

  private resolve(ref: string | Player): Player {
    return typeof ref === "string" ? this.player(ref) : ref;
  }

  private upper(word: string): string {
    return upperFor(word, this.myLanguage);
  }

  private toPlayer(p: RawPlayer, sid: string): Player {
    const s = this.state;
    const id = str(p.auth_id);
    return {
      sessionId: sid,
      id,
      name: str(p.username, "Guest"),
      avatar: str(p.avatar),
      hearts: num(p.heart),
      eliminated: p.eliminated === true,
      spectating: p.spectating === true,
      isHost: s?.host === sid,
      isMe: sid === this.raw.sessionId,
      isTurn: s?.started === true && s.currentPlayerSessionId === sid,
      isGuest: id.length < 10,
      isBot: p.bot === true || p.type === BOT_ROLE,
      language: s?.mlang === true ? str(p.lang, this.language) : this.language,
    };
  }

  private lookup(sid: unknown): Player | null {
    const key = str(sid);
    if (!key) return null;
    const p = this.state?.players?.get(key);
    return p ? this.toPlayer(p, key) : this.known.get(key) ?? null;
  }

  private snapshot(): Map<string, Player> {
    const out = new Map<string, Player>();
    this.state?.players?.forEach((p, sid) => out.set(sid, this.toPlayer(p, sid)));
    return out;
  }

  private bind(): void {
    const r = this.raw;
    r.onStateChange(() => this.onState());
    r.onMessage("chat", (m: ChatPayload) => this.onChat(m));
    const sink = this.sink();
    for (const type of GAME_MESSAGES) r.onMessage(type, (m: unknown) => feed(type, m, this.feedHost, sink));
    r.onMessage("server-message", (m: ServerPayload) => {
      const text = str(m.msg);
      if (!text || text.startsWith("/")) return;
      if (text === "sn_room_empty_closing" || /No active players remain/i.test(text)) this.closing = true;
      const args = Array.isArray(m.args) ? m.args.filter((arg): arg is string | number => typeof arg === "string" || typeof arg === "number") : [];
      this.emit("room.server", { room: this, text, args });
    });
    r.onMessage("user-letter-healths", (m: unknown) => this.onRegenLetters(m));
    r.onMessage("alpha", (m: unknown) => this.onAlpha(m));
    r.onMessage("st-change", () => this.acked(true));
    r.onMessage("popup", (m: PopupPayload) => this.emit("room.popup", { room: this, title: str(m.title), text: str(m.message) }));
    r.onMessage("love", (m: LovePayload) => this.emit("love.received", { room: this, from: this.lookup(m.from) }));
    r.onMessage("afk-warning", (m: AfkPayload) => {
      if (m.active === false) return;
      const extended = this.ctx.keepAlive && m.canExtend === true;
      if (extended) r.send("afk-keepalive", {});
      this.emit("room.afk", { room: this, seconds: num(m.seconds), extended });
    });
    r.onMessage("reconnect-data", (m: RestartPayload) => {
      const multiLanguage = m.mlang === true;
      this.restartPending = true;
      this.ctx.restarting({
        roomId: str(m.roomId, this.id),
        language: multiLanguage ? this.myLanguage : str(m.locale, this.language),
        mode: num(m.mode, this.mode),
        multiLanguage,
        locked: m.locked === true,
        guests: m.guests !== false,
        botAccounts: m.ba === true,
        chainStyle: num(m.cs),
        scenario: num(m.sc),
      });
    });
    r.onMessage("restart-countdown", (m: unknown) => {
      const message = record(m);
      const at = epochMs(message.time);
      if (at !== null) this.ctx.restart(at, epochMs(message.was) ?? 0);
    });
    r.onMessage("*", () => {});
    r.reconnection.enabled = false;
    r.onLeave((code: number) => this.onLeave(code));
  }

  private sink(): FeedSink {
    return {
      countdown: (e) => this.emit("game.countdown", { room: this, ...e }),
      start: (e) => this.emit("game.start", { room: this, ...e }),
      stop: () => {
        this.endTurn();
        this.regenLetters = null;
        this.alpha = null;
        this.emit("game.stop", { room: this });
      },
      solve: (e) => {
        if (e.mine) this.settle({ ok: true, word: this.pending?.word ?? e.word }, e.word);
        this.emit("game.solve", { room: this, ...e });
      },
      miss: (e) => {
        if (e.mine) this.settle({ ok: false, word: this.pending?.word ?? e.word, reason: e.reason }, e.word);
        this.emit("game.miss", { room: this, ...e });
      },
      hurt: (e) => this.emit("game.hurt", { room: this, ...e }),
      heal: (e) => {
        const player = e.player && { ...e.player, hearts: e.hearts, eliminated: e.hearts > 0 ? false : e.player.eliminated };
        this.emit("game.heal", { room: this, ...e, player });
      },
      eliminated: (e) => {
        if (e.mine) this.endTurn();
        this.emit("game.eliminated", { room: this, ...e });
      },
      finished: (e) => this.emit("game.finished", { room: this, ...e }),
      end: (e) => this.emit("game.end", { room: this, ...e }),
    };
  }

  private onRegenLetters(m: unknown): void {
    const entries: Array<[string, number]> = Object.entries(record(m)).map(([letter, left]) => [letter, num(left)]);
    const current = this.regenLetters;
    if (!current || entries.length === 0 || entries.length >= current.size || entries.some(([letter]) => !current.has(letter))) {
      this.regenLetters = new Map(entries);
    } else {
      for (const [letter, left] of entries) current.set(letter, left);
    }
    this.queueRegen();
  }

  private onAlpha(m: unknown): void {
    const a = record(m);
    const before = this.alpha;
    const completed = num(a.completed);
    this.alpha = { index: num(a.index), completed, hg: num(a.hg), hgMax: num(a.hgMax) };
    this.regenLetters ??= new Map();
    this.queueRegen();
    if (before && before.hgMax > 0 && completed > before.completed) this.emit("game.alphabet", { room: this, completed });
  }

  private queueRegen(): void {
    if (this.regenQueued) return;
    this.regenQueued = true;
    setImmediate(() => {
      this.regenQueued = false;
      const regen = this.open ? this.regen : null;
      if (regen) this.emit("game.regen", { room: this, regen });
    });
  }

  private onState(): void {
    const s = this.state;
    if (!s?.players) return;
    if (!this.ready && !s.players.get(this.raw.sessionId)) return;
    const key = str(s.bk);
    if (key !== this.key) {
      this.key = key;
      this.ctx.interactions.seat(this, key);
    }
    if (!this.ready) {
      this.ready = true;
      this.known = this.snapshot();
      this.hostSession = str(s.host);
      this.lastConfig = this.config;
      this.emit("room.ready", { room: this });
    } else {
      this.diff();
    }
    this.emit("room.state", { room: this });
    this.checkTurn();
    this.acked(false);
  }

  private acked(changed: boolean): void {
    for (const check of [...this.settingAcks]) check(changed);
  }

  private diff(): void {
    const next = this.snapshot();
    const before = this.known;
    this.known = next;
    const config = this.config;
    if (!sameConfig(config, this.lastConfig)) {
      this.lastConfig = config;
      this.emit("room.settings", { room: this });
    }
    for (const [sid, player] of next) {
      const was = before.get(sid);
      if (!was) {
        if (!player.isMe) this.emit("room.player.joined", { room: this, player });
      } else if (was.language !== player.language) {
        this.emit("room.language", { room: this, player });
      }
    }
    for (const [sid, player] of before) {
      if (!next.has(sid) && !player.isMe) this.emit("room.player.left", { room: this, player });
    }
    const host = str(this.state?.host);
    if (host && host !== this.hostSession) {
      this.hostSession = host;
      const player = next.get(host);
      if (player) this.emit("room.host", { room: this, player });
    }
  }

  private checkTurn(): void {
    const s = this.state;
    if (!s?.started || s.currentPlayerSessionId !== this.raw.sessionId) {
      if (this.turnKey) this.endTurn();
      return;
    }
    const key = `${num(s.turn)}:${str(s.letter)}`;
    if (key === this.turnKey) return;
    this.endTurn();
    this.turnKey = key;
    const serial = this.turnSerial;
    const prompt = str(s.letter);
    const match = this.promptMatch;
    const minLength = this.minLength;
    const deadline = Date.now() + Math.max(0, num(s.time)) * 1000;
    this.turnDeadline = deadline;
    const language = this.myLanguage;
    let fit: PromptFit | null = null;
    this.emit("game.turn", {
      room: this,
      prompt,
      language,
      masked: prompt.startsWith("#"),
      mode: num(s.mode),
      match,
      minLength,
      deadline,
      used: this.used,
      timeLeftMs: () => Math.max(0, deadline - Date.now()),
      active: () => this.open && serial === this.turnSerial,
      matches: (word) => {
        const w = upperFor(word, language);
        fit ??= promptFit(upperFor(prompt, language), match, minLength, language);
        return !this.used.has(w) && fit.test(w);
      },
      submit: (word) => this.submitFor(serial, word),
      play: (word, opts) => this.playFor(serial, word, opts ?? {}),
      answer: (opts) => this.answerFor(serial, opts ?? {}),
      find: (opts) => this.findFor(serial, opts ?? {}),
    });
  }

  private endTurn(): void {
    this.turnKey = "";
    this.turnSerial++;
    this.keys?.abort();
    this.typed = null;
    this.settle({ ok: false, word: this.pending?.word ?? "", reason: this.open ? "turnOver" : "left" });
  }

  private settle(outcome: SubmitOutcome, serverWord?: string): void {
    const p = this.pending;
    if (!p) return;
    if (serverWord !== undefined && this.upper(serverWord) !== p.key) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.resolve(outcome);
  }

  private onChat(m: ChatPayload): void {
    const text = m.message;
    if (typeof text !== "string") return;
    if (m.type === "system") {
      this.emit("room.system", { room: this, text });
      return;
    }
    if (m.type) return;
    const from = this.lookup(m.id);
    if (from?.isMe) return;
    const name = this.ctx.myName().toLowerCase();
    const whisper = m.priv === true;
    this.emit("chat.message", {
      room: this,
      from,
      text,
      whisper,
      team: m.team === true,
      mentionsMe: whisper || (!!name && text.toLowerCase().includes(name)),
      reply: (reply) => this.say(reply),
      whisperBack: (reply) => {
        if (from) this.whisper(from, reply);
      },
    });
  }

  private onLeave(code: number): void {
    this.open = false;
    this.key = "";
    this.ctx.interactions.unseat(this);
    this.endTurn();
    let reason: LeaveReason = "disconnected";
    if (this.leaving) reason = "left";
    else if (code === CLOSE.KICKED) reason = this.closing ? "closed" : "kicked";
    else if (code === CLOSE.BANNED) reason = "banned";
    else if (code === CLOSE.JOIN_TOO_FAST) reason = "joinTooFast";
    else if (code === CLOSE.BOTS_NOT_ALLOWED) reason = "botsNotAllowed";
    else if (code === CLOSE.BOT_OFF) reason = "botOff";
    else if (this.restartPending) reason = "restart";
    else if (code === CLOSE.NORMAL || code === 1000) reason = "closed";
    this.emit("room.closed", { room: this, reason, code });
    this.current?.stop();
    this.current = null;
  }
}
