import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DEFAULT_LANGUAGE } from "./env.js";
import { invalid } from "./errors.js";
import { watchFolder } from "./folder.js";
import type { Hello } from "./link.js";
import { Window } from "./pace.js";
import type { FromApp, PreviewAppConfig, SdkPages, ToApp } from "./previewapp.js";
import { byteRecord, inputData, keyOf, kindOf, outcomeOf, RoomLog, SERVER_LIMITS, type AppFrame, type MatchOutcome } from "./roomside.js";
import { fnv } from "./world/codec.js";
import type { PageSocket } from "./socket.js";
import { wordReader } from "./spell.js";
import { list, REAL_CLOCK, record, str } from "./util.js";

export const PREVIEW_PLAYERS: readonly { name: string; language: string; look: string }[] = [
  { name: "You", language: "en-US", look: "5.2.0.1" },
  { name: "Ay\u015fe", language: "tr-TR", look: "1.3.0.0" },
  { name: "Jos\u00e9", language: "es-ES", look: "2.0.1.2" },
  { name: "\u0110\u1ee9c", language: "vi", look: "7.5.0.3" },
  { name: "\u3055\u304f\u3089", language: "ja", look: "3.1.2.0" },
  { name: "\u041e\u043b\u044c\u0433\u0430", language: "ru", look: "0.4.0.1" },
  { name: "\u0645\u062d\u0645\u062f", language: "ar", look: "6.0.3.2" },
  { name: "Zo\u00eb", language: "fr-FR", look: "4.6.1.0" },
];

export const PREVIEW_REPLIES: readonly string[] = ["on my way", "wait for me", "nice one", "\u{1f602}", "this way, up the stairs on the left"];

export interface PreviewModeOptions {
  file: string;
  dir: string;
  lag: number;
  players: number;
  rooms: number;
  still: boolean;
  avatars: boolean;
  watch: boolean;
  watched: readonly string[];
  words: Readonly<Record<string, string>>;
  seats: { min: number; max: number };
  built: string | null;
}

export function previewLook(user: number): string {
  const n = PREVIEW_PLAYERS.length;
  const round = Math.floor((user - 1) / n);
  return [0, 1, 2, 3].map((part) => PREVIEW_PLAYERS[(user - 1 + round * part) % n]?.look.split(".")[part] ?? "0").join(".");
}

const FIRST_TAB = "Mia";
const SEATS_MAX = 32;
const KEY = "PREVIEW";
const ROOM = /^[A-Za-z0-9_-]{1,32}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const LOOK_MS = 300;
const REPLY_MS = 900;
const SAVE_POLL_MS = 500;
const SAVE_MS = 120;
const KILL_MS = 1500;
const RELOAD_MS = 10_000;
const REBUILT_MS = 3000;
const GONE_MS = 3000;
const SECOND_MS = 1000;
const WARN_MS = 5000;
const USERS = 999;
const INPUTS = 60;
const SUBMITS = 10;

export function seatRange(text: string | undefined): { min: number; max: number } {
  if (text === undefined) return { min: 1, max: SEATS_MAX };
  const m = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(text);
  const min = Number(m?.[1]);
  const max = Number(m?.[2] ?? m?.[1]);
  if (!m || min < 1 || max < min || max > SEATS_MAX) throw invalid("preview: --seats", `is Minimum to start and Maximum seats, like 2-8, from 1 to ${SEATS_MAX}`);
  return { min, max };
}

type Verdict = { word: string; valid: boolean; categories: string[] };

const { spell } = wordReader();

class WordLists {
  private readonly lists = new Map<string, Map<string, string[]>>();

  constructor(files: Readonly<Record<string, string>>) {
    for (const [language, file] of Object.entries(files)) {
      const path = resolve(file);
      if (!existsSync(path)) throw invalid("preview: --words", `names ${path}, which doesn't exist`);
      const words = new Map<string, string[]>();
      for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
        const [typed = "", categories = ""] = line.split("\t");
        const word = spell(typed, language);
        if (word) words.set(word, categories.split(/[\s,]+/).filter(Boolean));
      }
      this.lists.set(language, words);
    }
  }

  judge(typed: string, language: string): Verdict {
    const word = spell(typed, language);
    const words = this.lists.get(language);
    return { word, valid: word !== "" && (!words || words.has(word)), categories: words?.get(word) ?? [] };
  }
}

interface Seat {
  sid: string;
  user: number;
  name: string;
  readonly language: string;
  readonly guest: boolean;
  readonly tab: Tab | null;
  spectating: boolean;
  watching: boolean;
  look: string;
}

interface Tab {
  socket: PageSocket | null;
  readonly id: string;
  seat: Seat | null;
  greeted: boolean;
  readonly inputs: Window;
  readonly submits: Window;
  warned: number;
  run: number;
  away: ReturnType<typeof setTimeout> | null;
}

interface TabHello {
  user: number;
  players: number;
  language: string;
  guest: boolean;
  watching: boolean;
}

interface Shown {
  ranking: Array<{ sid: string; name: string; score?: number }>;
  outcome?: "win" | "loss";
  scores?: Record<string, number>;
  details: ReadonlyArray<{ label: unknown; value: unknown }>;
}

function nameOf(user: number): string {
  const at = (user - 1) % PREVIEW_PLAYERS.length;
  const round = Math.floor((user - 1) / PREVIEW_PLAYERS.length);
  return `${at ? PREVIEW_PLAYERS[at]?.name ?? "Player" : FIRST_TAB}${round ? ` ${round + 1}` : ""}`;
}

class PreviewRoom {
  readonly tabs = new Map<string, Tab>();
  private readonly seats = new Map<string, Seat>();
  private log = new RoomLog();
  private values: Record<string, unknown> = {};
  private lateJoin = true;
  private details: Shown["details"] = [];
  private played = new Set<string>();
  private last: Shown | "aborted" | null = null;
  private started = false;
  private match = 0;
  private joined = 0;
  private mixed = false;
  private said = 0;
  private open = false;
  private live = false;
  private lived = false;
  private turn = 0;
  private begun = false;

  constructor(
    readonly key: string,
    private readonly search: string,
    private readonly app: PreviewApp,
    private readonly options: PreviewModeOptions,
    private readonly standing = false,
  ) {}

  enter(tab: Tab, hello: TabHello): void {
    const first = !this.tabs.size;
    this.tabs.set(tab.id, tab);
    tab.seat = this.sit(tab, hello.language, hello.guest, hello.watching, hello.user);
    if (first && !this.standing) this.fill((hello.players || this.options.players) - 1);
    if (this.app.up) this.begin();
    this.back();
  }

  fill(players: number): void {
    for (let i = 0; i < players; i++) this.sit(null, "", false, false);
  }

  has(user: number): boolean {
    for (const seat of this.seats.values()) if (seat.user === user) return true;
    return false;
  }

  private mix(): void {
    this.mixed = true;
    const seats = [...this.seats.values()];
    this.seats.clear();
    for (const seat of seats) {
      const user = this.app.free(seat.user, this) ? seat.user : this.app.user();
      Object.assign(seat, { sid: this.app.sid(), user, name: nameOf(user) });
      this.seats.set(seat.sid, seat);
    }
  }

  back(): void {
    if (this.live) this.greet();
    else if (this.app.why) this.tell({ t: "down", why: this.app.why });
  }

  begin(): void {
    if (this.open) return;
    this.open = true;
    if (this.app.shared && !this.lived && !this.mixed) this.mix();
    if (!this.lived) this.lateJoin = this.app.hello?.lj !== 0;
    const players = [...this.seats.values()].map((seat) => this.wire(seat));
    const again = this.lived ? this.log.resume() : {};
    const frame = { t: "open", k: this.key, locale: DEFAULT_LANGUAGE, started: this.started, match: this.match, players, o: this.values, ...(this.lateJoin ? {} : { lj: 0 }), ...again };
    for (const seat of this.seats.values()) this.dress(seat);
    this.begun = false;
    this.turn = this.app.nextTurn();
    this.app.post({ t: "frame", frame, turn: this.turn, query: this.search, crowd: [...this.seats.values()].filter((seat) => !seat.tab).map((seat) => seat.sid) });
    if (this.lived && this.log.kept) this.app.post({ t: "bytes", kind: "k", k: this.key, body: this.log.kept });
  }

  answers(turn: number | null = null): boolean {
    if (turn === this.turn) this.begun = true;
    return this.begun;
  }

  opened(values: Record<string, unknown>): void {
    const same = JSON.stringify(values) === JSON.stringify(this.values);
    this.values = values;
    this.live = true;
    this.lived = true;
    this.tell({ t: "host", online: true });
    if (!same) this.tell({ t: "options", options: values });
    this.greet();
  }

  broke(): void {
    this.lived = false;
  }

  renew(): void {
    this.lived = false;
    this.mixed = false;
  }

  offline(why: string): void {
    this.open = false;
    this.live = false;
    this.tell({ t: "down", why });
  }

  changed(values: Record<string, unknown>): void {
    this.values = values;
    this.tell({ t: "options", options: values });
    this.tellRoom();
  }

  hear(tab: Tab, data: string | Uint8Array): void {
    const seat = tab.seat;
    if (!seat || this.seats.get(seat.sid) !== seat) return;
    if (typeof data !== "string") {
      if (data.length >= 1 && data.length <= SERVER_LIMITS.inMax) this.app.post({ t: "bytes", kind: "m", k: this.key, body: byteRecord(seat.sid, data) });
      return;
    }
    try {
      this.act(tab, seat, record(JSON.parse(data)));
    } catch (e) {
      this.note(tab, e instanceof Error ? e.message : String(e));
    }
  }

  private act(tab: Tab, seat: Seat, m: Record<string, unknown>): void {
    switch (m.t) {
      case "in":
        if (this.allowed(tab, false)) this.toApp({ t: "in", s: seat.sid, n: str(m.n), d: inputData(m.d) });
        return;
      case "submit":
        if (this.allowed(tab, true)) this.submit(tab, seat, str(m.w), inputData(m.d));
        return;
      case "chat":
        this.chat(seat, str(m.m));
        return;
      case "start":
        this.start(tab);
        return;
      case "stop":
        if (this.started) this.finish("aborted");
        return;
      case "watch":
        this.watch(tab, seat, m.on === true);
        return;
      case "options":
        if (this.started) this.note(tab, "hosts change options only between matches");
        else this.app.post({ t: "options", k: this.key, sid: seat.sid, changes: m.o });
        return;
      case "restart":
        this.app.restart();
        return;
      case "stale":
        this.app.stale(tab);
    }
  }

  private took(frame: AppFrame): void {
    if (frame.kind === "state") this.tell({ t: "state", v: this.log.state });
    else if (frame.kind === "views") for (const sid of frame.sids) this.toSeat(sid, { t: "view", v: this.log.views.get(sid) });
    else if (frame.kind === "event") for (const tab of this.reach(frame.to)) this.say(tab, { t: "event", n: frame.name, d: frame.data });
    else if (frame.kind === "bytes") for (const tab of this.reach(frame.to)) this.say(tab, frame.body);
    else if (frame.kind === "parts") for (const { to, body } of frame.parts) for (const tab of this.reach(to)) this.say(tab, body);
  }

  read(frame: string | Uint8Array): void {
    let took: AppFrame | null;
    try {
      took = this.log.take(frame);
    } catch (e) {
      const view = kindOf(frame) === "v";
      console.error(`[preview] an update of ${view ? "a view" : "game.state"} didn't fit what room ${this.key} has, so your process sends all of it again: ${e instanceof Error ? e.message : String(e)}`);
      this.app.post({ t: "frame", frame: { t: "drop", k: this.key, kind: view ? "view" : "state", reason: "resync" } });
      return;
    }
    if (took) this.took(took);
  }

  asked(what: string, body: Record<string, unknown>): Record<string, unknown> {
    if (what === "late") this.lateJoin = body.on === true;
    if (what === "details") {
      if (!this.started) return { ok: false, reason: "stopped" };
      this.details = list(body.d).map((d) => ({ label: record(d).l, value: record(d).v }));
    }
    if (what !== "end") return { ok: true };
    if (!this.started) return { ok: false, reason: "stopped" };
    this.finish(outcomeOf(body, this.played));
    return { ok: true };
  }

  refused(sid: string, why: string): void {
    const tab = this.seats.get(sid)?.tab;
    if (tab) this.note(tab, why);
  }

  fault(text: string): void {
    this.tell({ t: "fault", text });
  }

  leave(tab: Tab): void {
    this.tabs.delete(tab.id);
    const seat = tab.seat;
    tab.seat = null;
    if (!seat) return;
    this.seats.delete(seat.sid);
    this.log.views.delete(seat.sid);
    this.toApp({ t: "leave", s: seat.sid });
    if (!this.tabs.size && !this.standing) {
      for (const sid of this.seats.keys()) this.toApp({ t: "leave", s: sid });
      this.toApp({ t: "close" });
      this.app.empty(this);
      return;
    }
    this.tellPlayers();
    this.emptied();
    this.tellRoom();
  }

  tell(message: Record<string, unknown>): void {
    for (const tab of this.tabs.values()) this.say(tab, message);
  }

  private greet(): void {
    for (const tab of this.tabs.values()) {
      if (tab.greeted || !tab.seat) continue;
      tab.greeted = true;
      const sid = tab.seat.sid;
      this.say(tab, { t: "init", sid, now: REAL_CLOCK.now(), started: this.started, players: this.players(), state: this.log.state ?? null, view: this.log.views.get(sid) ?? null, options: this.values });
    }
    if (!this.match && this.seated() >= this.limits().min) {
      this.start(null);
      return;
    }
    this.tellPlayers();
    this.tellRoom();
  }

  private sit(tab: Tab | null, language: string, guest: boolean, watching: boolean, asked = 0): Seat {
    let user = 1;
    if (asked && !this.has(asked)) user = asked;
    else if (this.app.shared) user = this.app.user();
    else while (this.has(user)) user++;
    const one = PREVIEW_PLAYERS[(user - 1) % PREVIEW_PLAYERS.length];
    this.mixed = this.app.shared;
    const seat: Seat = {
      sid: this.app.shared ? this.app.sid() : `s${++this.joined}`,
      user,
      name: nameOf(user),
      language: language || (tab ? DEFAULT_LANGUAGE : (one?.language ?? DEFAULT_LANGUAGE)),
      guest,
      tab,
      spectating: watching || this.started || this.seated() >= this.limits().max,
      watching,
      look: "",
    };
    this.seats.set(seat.sid, seat);
    this.tellSeat(seat);
    this.seat(seat);
    if (this.open) this.dress(seat);
    return seat;
  }

  private dress(seat: Seat): void {
    if (seat.look || !(this.options.avatars || this.app.hello?.av)) return;
    setTimeout(() => {
      if (this.seats.get(seat.sid) !== seat) return;
      seat.look = previewLook(seat.user);
      this.tellSeat(seat);
      this.tellPlayers();
    }, LOOK_MS);
  }

  private seat(seat: Seat): boolean {
    if (!seat.spectating) return true;
    if (seat.watching || (this.started && !this.lateJoin) || this.seated() >= this.limits().max) return false;
    seat.spectating = false;
    if (this.started) this.played.add(seat.sid);
    this.tellSeat(seat);
    return true;
  }

  private watch(tab: Tab, seat: Seat, on: boolean): void {
    seat.watching = on;
    if (on) {
      if (!seat.spectating) {
        seat.spectating = true;
        this.tellSeat(seat);
        this.emptied();
      }
    } else if (!this.seat(seat)) {
      this.note(tab, this.seated() >= this.limits().max ? `all ${this.limits().max} seats are taken` : "late join is off, so you get a seat when the next match starts");
    }
    this.tellPlayers();
    this.tellRoom();
  }

  private limits(): { min: number; max: number } {
    let { min, max } = this.options.seats;
    for (const option of this.app.hello?.options ?? []) {
      const picked = this.values[str(option.k)] ?? option.def;
      const seats = record(list(option.choices).map(record).find((choice) => choice.v === picked)?.seats);
      if (typeof seats.min === "number") min = seats.min;
      if (typeof seats.max === "number") max = seats.max;
    }
    return { min, max };
  }

  private seated(): number {
    let n = 0;
    for (const seat of this.seats.values()) if (!seat.spectating) n++;
    return n;
  }

  private start(tab: Tab | null): void {
    if (this.started) return;
    const { min, max } = this.limits();
    for (const seat of [...this.seats.values()].filter((seat) => !seat.spectating).slice(max)) {
      seat.spectating = true;
      this.tellSeat(seat);
    }
    for (const seat of this.seats.values()) this.seat(seat);
    if (!this.live || this.seated() < min) {
      if (tab) this.note(tab, this.live ? `a match starts with at least ${min} players seated, and ${this.seated()} ${this.seated() === 1 ? "is" : "are"}` : "your mode isn't running");
      return;
    }
    this.started = true;
    this.match++;
    this.last = null;
    this.details = [];
    this.played = new Set([...this.seats.values()].filter((seat) => !seat.spectating).map((seat) => seat.sid));
    this.toApp({ t: "start", match: this.match });
    this.tellPlayers();
    this.tellRoom();
  }

  private finish(result: MatchOutcome | "aborted"): void {
    this.started = false;
    const name = (sid: string) => this.seats.get(sid)?.name ?? "Someone who left";
    this.last = result === "aborted" ? result : { ...result, ranking: result.ranking.map((sid) => ({ sid, name: name(sid), ...(result.scores ? { score: result.scores[sid] ?? 0 } : {}) })), details: this.details };
    this.toApp({ t: "stop", match: this.match });
    this.tellRoom();
  }

  private emptied(): void {
    if (this.started && !this.seated()) this.finish("aborted");
  }

  private submit(tab: Tab, seat: Seat, typed: string, data: unknown): void {
    const { word, valid, categories } = this.app.words.judge(typed, seat.language);
    this.say(tab, { t: "verdict", typed, word, valid, categories });
    this.toApp({ t: "submit", s: seat.sid, w: typed, rw: word, ok: valid, fo: false, cat: categories, d: data });
  }

  private chat(seat: Seat, text: string): void {
    this.tell({ t: "chat", s: seat.sid, m: text });
    const crowd = [...this.seats.values()].filter((other) => !other.tab);
    const other = crowd[this.said % Math.max(1, crowd.length)];
    if (other) setTimeout(() => this.tell({ t: "chat", s: other.sid, m: PREVIEW_REPLIES[this.said++ % PREVIEW_REPLIES.length] }), REPLY_MS);
  }

  private allowed(tab: Tab, submit: boolean): boolean {
    const now = REAL_CLOCK.now();
    if (!tab.inputs.fits(1, now) || (submit && !tab.submits.fits(1, now))) {
      if (now - tab.warned < WARN_MS) return false;
      tab.warned = now;
      this.note(tab, `a room drops this one: a player sends at most ${INPUTS} inputs a second, ${SUBMITS} of them words`);
      return false;
    }
    tab.inputs.take(1, now);
    if (submit) tab.submits.take(1, now);
    return true;
  }

  private wire(seat: Seat): Record<string, unknown> {
    return { s: seat.sid, u: `u${seat.user}`, n: seat.name, l: seat.language, g: seat.guest ? 1 : 0, sp: seat.spectating ? 1 : 0, lk: seat.look };
  }

  private players(): Array<Record<string, unknown>> {
    return [...this.seats.values()].map((seat) => ({ sid: seat.sid, id: `u${seat.user}`, name: seat.name, language: seat.language, spectating: seat.spectating, look: seat.look }));
  }

  private tellSeat(seat: Seat): void {
    this.toApp({ t: "join", p: this.wire(seat) });
  }

  private tellPlayers(): void {
    this.tell({ t: "players", players: this.players() });
  }

  tellRoom(): void {
    const { min, max } = this.limits();
    this.tell({ t: "room", defs: this.app.hello?.options ?? [], started: this.started, leader: this.tabs.values().next().value?.seat?.sid, result: this.last, seated: this.seated(), min, max, refusal: this.app.refusal });
  }

  private toApp(frame: Record<string, unknown>): void {
    if (this.open) this.app.post({ t: "frame", frame: { ...frame, k: this.key } });
  }

  private toSeat(sid: string, message: Record<string, unknown>): void {
    const tab = this.seats.get(sid)?.tab;
    if (tab) this.say(tab, message);
  }

  private reach(to: readonly string[] | null): Tab[] {
    return to ? to.map((sid) => this.seats.get(sid)?.tab).filter((tab) => !!tab) : [...this.tabs.values()];
  }

  private note(tab: Tab, text: string): void {
    this.say(tab, { t: "note", text });
  }

  private say(tab: Tab, message: Record<string, unknown> | Uint8Array): void {
    if (!tab.greeted && !(message instanceof Uint8Array) && message.t !== "down" && message.t !== "fault") return;
    const { socket } = tab;
    this.app.later(() => socket?.send(message instanceof Uint8Array ? message : JSON.stringify(message)));
  }
}

const numberOf = (text: string | null, most: number): number => (text && /^\d{1,4}$/.test(text) ? Math.min(Number(text), most) : 0);

const signOf = (path: string): string => {
  try {
    const info = statSync(path);
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return "";
  }
};

const TOO_MUCH = /limit is \d|over \d+ MB/;

function packScript(dir: string): string {
  for (let at = dir; ; at = dirname(at)) {
    try {
      const { scripts } = record(JSON.parse(readFileSync(join(at, "package.json"), "utf8")));
      return Object.keys(record(scripts)).find((name) => /^(pack|bundle|build)(:|$)/.test(name)) ?? "";
    } catch {}
    if (dirname(at) === at) return "";
  }
}

const sameBytes = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean => (a && b ? Buffer.compare(a, b) === 0 : a === b);

class Saves {
  private readonly seen = new Map<string, string>();
  private readonly since = Date.now();

  fresh(path: string): boolean {
    let sign = "";
    try {
      const info = statSync(path);
      if (info.isDirectory()) return false;
      if (!this.seen.has(path) && info.mtimeMs < this.since) return false;
      sign = `${info.mtimeMs}:${info.size}`;
    } catch {}
    if (this.seen.get(path) === sign) return false;
    this.seen.set(path, sign);
    return true;
  }
}

const inside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const hidden = (path: string): boolean => path.split(sep).some((part) => part.startsWith(".") || part === "node_modules");

export class PreviewApp {
  hello: Hello | null = null;
  files: Readonly<Record<string, string>> = {};
  up = false;
  shared = false;
  why = "";
  private seats = 0;
  readonly words: WordLists;
  readonly ready: Promise<void>;
  private child: ChildProcess | null = null;
  private settled: () => void = () => {};
  private sdk: SdkPages | null = null;
  private turning: Promise<void> | null = null;
  private turned: () => void = () => {};
  private runs = 0;
  private readonly rooms = new Map<string, PreviewRoom>();
  private readonly tabs = new Map<string, Tab>();
  private readonly watchers = new Map<string, () => void>();
  private readonly deep: string[] = [];
  refusal = "";
  private refused = "";
  private softly = false;
  private aged = false;
  private ranAt = 0;
  private rebuilding: ReturnType<typeof setTimeout> | null = null;
  private readonly uses = new Map<string, string>();
  private readonly saves = new Saves();
  private readonly touched = new Set<string>();
  private readonly missed = new Set<string>();
  private saving: ReturnType<typeof setTimeout> | null = null;
  private savingAt = 0;
  private reloadDue = false;
  private restartDue = false;
  private lacking: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private turns = 0;
  private failed = false;
  private waiting: ReturnType<typeof setInterval> | null = null;
  private stopping = false;
  private seq = 0;

  constructor(private readonly options: PreviewModeOptions) {
    if (!existsSync(options.file)) throw invalid("preview: --mode", `is ${options.file}, which doesn't exist`);
    for (const path of options.watched) if (!existsSync(path)) throw invalid("preview: --watch", `is ${path}, which doesn't exist`);
    this.words = new WordLists(options.words);
    this.ready = new Promise((done) => {
      this.settled = done;
    });
    if (options.watch) {
      const folders = options.watched.filter((path) => statSync(path).isDirectory());
      for (const dir of [options.dir, ...(options.built ? [options.built] : []), ...folders]) this.watch(dir, true);
      for (const path of options.watched) if (!folders.includes(path)) this.watch(dirname(path), false);
    }
    this.run();
  }

  post(message: ToApp): void {
    if (this.child?.connected) this.child.send(message);
  }

  later(fn: () => void): void {
    if (this.options.lag) setTimeout(fn, this.options.lag / 2);
    else fn();
  }

  connect(socket: PageSocket, address: URLSearchParams): void {
    socket.heard = (data) => {
      if (typeof data !== "string") return;
      let hello: unknown;
      try {
        hello = JSON.parse(data);
      } catch {
        socket.close();
        return;
      }
      this.join(socket, address, str(record(hello).tab));
    };
  }

  sid(): string {
    return `s${++this.seats}`;
  }

  user(): number {
    let user = 1;
    while (!this.free(user, null)) user++;
    return user;
  }

  free(user: number, except: PreviewRoom | null): boolean {
    for (const room of this.rooms.values()) if (room !== except && room.has(user)) return false;
    return true;
  }

  nextTurn(): number {
    return ++this.turns;
  }

  private answering(key: string): PreviewRoom | undefined {
    const room = this.rooms.get(key);
    return room?.answers() ? room : undefined;
  }

  empty(room: PreviewRoom): void {
    if (this.rooms.get(room.key) === room) this.rooms.delete(room.key);
  }

  async pages(): Promise<SdkPages | null> {
    await this.turning;
    return this.sdk;
  }

  stale(tab: Tab): void {
    if (!this.up) return;
    if (this.moved()) {
      console.log("[preview] a page has a newer world definition than your mode's process, so your mode starts again");
      this.restart();
      return;
    }
    if (tab.run === this.runs) return;
    tab.run = this.runs;
    this.reload([tab]);
  }

  served(path: string): void {
    if (this.options.watch || this.aged || (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) <= this.ranAt) return;
    this.aged = true;
    console.log(`[preview] files of your client changed, and with --no-watch your mode's process still runs the code from ${new Date(this.ranAt).toTimeString().slice(0, 5)}. Start the preview again to change both`);
  }

  private refuses(why: string): string {
    const script = why && TOO_MUCH.test(why) ? packScript(this.options.dir) : "";
    if (!script) {
      if (why) console.error(`[preview] INVALID: a room would refuse this client, because ${why}`);
      return why;
    }
    if (!this.softly) console.log(`[preview] a room takes your client once your "${script}" script has packed it, not as it is here: ${why}`);
    this.softly = true;
    return "";
  }

  private moved(): boolean {
    return [...this.uses].some(([path, sign]) => signOf(path) !== sign);
  }

  private turn(): void {
    this.turning ??= new Promise((done) => {
      this.turned = () => {
        this.turning = null;
        done();
      };
    });
  }

  restart(): void {
    if (this.closed || this.stopping) return;
    this.turn();
    const child = this.child;
    if (!child) {
      this.run();
      return;
    }
    this.child = null;
    this.stopping = true;
    this.down("Your mode is starting again");
    void this.end(child).then(() => {
      this.stopping = false;
      this.run();
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.rest();
    this.turned();
    if (this.saving) clearTimeout(this.saving);
    if (this.rebuilding) clearTimeout(this.rebuilding);
    if (this.lacking) clearTimeout(this.lacking);
    for (const stop of this.watchers.values()) stop();
    for (const tab of this.tabs.values()) {
      if (tab.away) clearTimeout(tab.away);
      tab.socket?.close();
    }
    const child = this.child;
    this.child = null;
    if (child) await this.end(child);
  }

  private end(child: ChildProcess): Promise<void> {
    return new Promise((done) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), KILL_MS);
      child.once("exit", () => {
        clearTimeout(timer);
        done();
      });
      if (child.connected) child.send({ t: "stop" } satisfies ToApp);
    });
  }

  private run(): void {
    if (this.closed) return;
    this.rest();
    this.turn();
    this.runs++;
    this.ranAt = Date.now();
    this.aged = false;
    const gone = [...this.uses.keys()].filter((path) => !existsSync(path));
    this.uses.clear();
    for (const path of [this.options.file, ...gone]) this.uses.set(path, signOf(path));
    this.watch(dirname(this.options.file), false);
    const script = new URL(import.meta.url.endsWith(".ts") ? "./previewapp.ts" : "./previewapp.js", import.meta.url);
    const { file, dir, lag, still } = this.options;
    const config: PreviewAppConfig = { file, dir, lag, still };
    const child = fork(fileURLToPath(script), [JSON.stringify(config)], { serialization: "advanced", windowsHide: true, execArgv: [...process.execArgv.filter((arg) => !arg.startsWith("--test")), ...this.typescript()] });
    this.child = child;
    child.on("message", (message) => {
      if (this.child === child) this.hear(message as FromApp);
    });
    child.on("exit", (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.failed = true;
      console.error(`[preview] your mode's process stopped${code ? ` with code ${code}` : ""}. It starts again when you save it or open a page`);
      this.down("Your mode isn't running. The terminal says why, and it starts again when you save it or load this page again");
      if (!this.options.watch) this.waiting = setInterval(() => this.moved() && this.restart(), SAVE_POLL_MS);
      this.settled();
      this.turned();
    });
  }

  private rest(): void {
    if (this.waiting) clearInterval(this.waiting);
    this.waiting = null;
  }

  private typescript(): string[] {
    if (!/\.[cm]?ts$/.test(this.options.file) || process.execArgv.some((arg) => arg.includes("tsx"))) return [];
    try {
      return ["--import", pathToFileURL(createRequire(this.options.file).resolve("tsx")).href];
    } catch {
      return [];
    }
  }

  private hear(message: FromApp): void {
    switch (message.t) {
      case "hello":
        this.hello = message.hello;
        this.files = message.files;
        const turned = this.sdk !== null && message.shared !== this.shared;
        this.shared = message.shared;
        if (turned) for (const room of this.rooms.values()) room.renew();
        if (this.shared) this.people();
        if (this.up) return;
        const before = this.sdk;
        this.sdk = message.sdk;
        this.up = true;
        this.why = "";
        this.settled();
        this.turned();
        if (this.failed || turned || (before && Object.entries(message.sdk).some(([name, bytes]) => !sameBytes(before[name], bytes)))) this.reload();
        this.failed = false;
        for (const room of this.rooms.values()) room.begin();
        return;
      case "begun":
        this.rooms.get(message.k)?.answers(message.turn);
        return;
      case "opened":
        this.answering(message.k)?.opened(message.options);
        return;
      case "broke":
        this.answering(message.k)?.broke();
        return;
      case "options":
        this.answering(message.k)?.changed(message.options);
        return;
      case "refused":
        this.answering(message.k)?.refused(message.sid, message.why);
        return;
      case "frame": {
        this.answering(keyOf(message.frame))?.read(message.frame);
        return;
      }
      case "ask":
        this.post({ t: "reply", id: message.id, reply: this.answering(str(message.body.k))?.asked(message.what, message.body) ?? { ok: false, reason: "room" } });
        return;
      case "client":
        if (this.refused === message.why) return;
        this.refused = message.why;
        this.refusal = this.refuses(message.why);
        for (const room of this.rooms.values()) room.tellRoom();
        return;
      case "uses":
        if (message.file.includes(`${sep}node_modules${sep}`)) return;
        if (!this.uses.has(message.file)) this.uses.set(message.file, signOf(message.file));
        this.watch(dirname(message.file), false);
        return;
      case "error":
        for (const room of this.rooms.values()) room.fault(message.text);
    }
  }

  private people(): void {
    for (let i = 1; i <= this.options.rooms; i++) {
      const key = `crowd-${i}`;
      if (this.rooms.has(key)) continue;
      const room = new PreviewRoom(key, "", this, this.options, true);
      this.rooms.set(key, room);
      room.fill(this.options.players);
    }
  }

  private down(why: string): void {
    this.up = false;
    this.why = why;
    for (const room of this.rooms.values()) room.offline(why);
  }

  private join(socket: PageSocket, address: URLSearchParams, id: string): void {
    const known = this.tabs.get(id);
    const back = known?.away ? known : null;
    if (!back && !this.child) this.restart();
    if (back?.away) {
      clearTimeout(back.away);
      Object.assign(back, { away: null, socket, greeted: false });
    }
    const tab: Tab = back ?? { socket, id: `t${++this.seq}-${Date.now().toString(36)}`, seat: null, greeted: false, inputs: new Window(INPUTS, SECOND_MS), submits: new Window(SUBMITS, SECOND_MS), warned: 0, run: 0, away: null };
    this.tabs.set(tab.id, tab);
    const asked = address.get("room") || KEY;
    const key = ROOM.test(asked) ? asked : `${asked.replace(/[^A-Za-z0-9_-]+/g, "-").slice(0, 24)}-${fnv(asked).toString(36)}`;
    let room = back ? [...this.rooms.values()].find((r) => r.tabs.get(tab.id) === tab) : this.rooms.get(key);
    if (!room) {
      room = new PreviewRoom(key, address.toString(), this, this.options);
      this.rooms.set(key, room);
    }
    const mine = room;
    socket.heard = (data) => this.later(() => mine.hear(tab, data));
    socket.closed = () => {
      if (tab.socket !== socket) return;
      tab.socket = null;
      if (!tab.away) this.gone(tab, mine);
    };
    if (back) mine.back();
    else {
      const language = address.get("language") ?? "";
      mine.enter(tab, { language: LANGUAGE.test(language) ? language : "", guest: address.has("guest"), watching: address.has("spectate"), user: numberOf(address.get("user"), USERS), players: numberOf(address.get("players"), SEATS_MAX) });
    }
  }

  private gone(tab: Tab, room: PreviewRoom): void {
    this.tabs.delete(tab.id);
    room.leave(tab);
  }

  private reload(only: readonly Tab[] | null = null): void {
    if (this.options.watch && !existsSync(join(this.options.dir, "index.html"))) {
      this.reloadDue = true;
      return;
    }
    if (!only) this.reloadDue = false;
    for (const room of this.rooms.values()) {
      for (const tab of room.tabs.values()) {
        if (!tab.socket || (only && !only.includes(tab))) continue;
        if (tab.away) clearTimeout(tab.away);
        tab.away = setTimeout(() => {
          tab.away = null;
          if (!tab.socket) this.gone(tab, room);
        }, RELOAD_MS);
        tab.socket.send(JSON.stringify({ t: "reload", tab: tab.id }));
      }
    }
  }

  private watch(dir: string, deep: boolean): void {
    if (!this.options.watch || this.watchers.has(dir) || this.deep.some((root) => inside(root, dir))) return;
    if (deep) this.deep.push(dir);
    const heard = (name: string | null, again: boolean) => {
      if (name) return this.touch(join(dir, name));
      this.touch(dir, true);
      for (const path of this.options.watched) if (inside(dir, path) && existsSync(path)) this.touch(path, again);
    };
    this.watchers.set(dir, watchFolder(dir, deep, heard, (e) => console.error(`[preview] can't watch ${dir}:`, e instanceof Error ? e.message : e)));
  }

  private shown(path: string): boolean {
    return inside(this.options.dir, path) && !hidden(relative(this.options.dir, path));
  }

  private loaded(path: string): boolean {
    return [...this.uses.keys(), ...this.options.watched].some((used) => inside(used, path));
  }

  private rebuilt(folder: string): void {
    if (this.rebuilding) clearTimeout(this.rebuilding);
    this.rebuilding = setTimeout(() => {
      this.rebuilding = null;
      if (!existsSync(join(folder, "previewapp.js"))) return;
      console.log("[preview] @wordbombio/sdk was built again, so your mode starts again with it. Restart the preview for changes to the preview itself");
      this.reload();
      this.restart();
    }, REBUILT_MS);
  }

  private touch(path: string, unnamed = false): void {
    if (this.options.built && inside(this.options.built, path)) {
      if (unnamed || path.endsWith(".js")) this.rebuilt(this.options.built);
      return;
    }
    (unnamed ? this.missed : this.touched).add(path);
    if (!this.saving) this.savingAt = Date.now();
    else if (Date.now() - this.savingAt < SECOND_MS || unnamed || this.shown(path) || this.loaded(path)) clearTimeout(this.saving);
    else return;
    this.saving = setTimeout(() => {
      this.saving = null;
      const saved = [...this.touched].filter((p) => !basename(p).startsWith(".") && this.saves.fresh(p));
      const missed = [...this.missed];
      this.touched.clear();
      this.missed.clear();
      const client = this.reloadDue || missed.some((p) => inside(this.options.dir, p)) || saved.some((p) => this.shown(p));
      const own = this.restartDue || (missed.length > 0 && this.moved()) || missed.some((p) => this.options.watched.some((path) => inside(path, p))) || saved.some((p) => this.loaded(p));
      this.restartDue = own && !existsSync(this.options.file);
      if (client) this.reload();
      if (own && !this.restartDue) this.restart();
      else if (client && !this.reloadDue) this.post({ t: "saved" });
      this.lack();
    }, SAVE_MS);
  }

  private lack(): void {
    if (this.restartDue || this.reloadDue) {
      this.lacking ??= setTimeout(() => {
        for (const path of [this.options.file, join(this.options.dir, "index.html")]) if (!existsSync(path)) console.log(`[preview] ${path} is gone. What you save shows once it's back`);
      }, GONE_MS);
      return;
    }
    if (this.lacking) clearTimeout(this.lacking);
    this.lacking = null;
  }
}
