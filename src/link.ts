import { Emitter } from "./emitter.js";
import { MODE_OFF_TEXT, refusal, WordBombError, type ErrorCode } from "./errors.js";
import { AppBudget, Window } from "./pace.js";
import { reasonOf } from "./realtime.js";
import type { Session } from "./session.js";
import { epochMs, REAL_CLOCK, record, str } from "./util.js";

const MIN_BACKOFF = 1000;
const MAX_BACKOFF = 30000;
const PAUSED_RETRY = 60000;
const REFUSED_RETRY = 300000;
const REQUEST_TIMEOUT = 8000;
const HELLOS = 10;
const HELLO_WINDOW_MS = 61000;
const HELLO_RETRY_MS = 5000;
const CONNECT_WAIT_MS = 15000;
const QUIET_MS = 15000;
const PING_GAP_MS = 5000;
const ANSWER_WAIT_MS = 10000;
const DEAD_CODE = 1006;
const PING = '{"t":"ping"}';

type Timer = ReturnType<typeof setTimeout>;

type Outcome = "retry" | "refresh" | "wait" | "refused";

const BOTS_OFF = 4503;
const RUNNING_ELSEWHERE = 4409;

const CLOSES: Record<number, { outcome: Outcome; error?: [code: ErrorCode, text: string] }> = {
  4001: { outcome: "wait", error: ["REPLACED", "another process opened the game connection with this key, so this one stopped hosting games, feeding prompts and checking words until it takes the connection back in a minute. Run one process per key"] },
  4401: { outcome: "refresh" },
  [RUNNING_ELSEWHERE]: { outcome: "wait", error: ["ALREADY_RUNNING", "another process is already running with this key, so this one isn't hosting games, feeding prompts or checking words, and tries again every minute to take over once that one stops. Run one process per key"] },
  4403: {
    outcome: "refused",
    error: [
      "FORBIDDEN",
      "the game server refused the application's game connection: Game mode is off, the application is deleted or banned, or its owner can't run applications right now. Hosted games, the prompt feed and the language stopped, and the connection tries again in 5 minutes, or at once when the application's toggles change",
    ],
  },
  4429: { outcome: "wait", error: ["RATE_LIMITED", "the game server closed the application's game connection for a minute because it sent too much or too many of its frames were dropped. Hosted games pace themselves, so look for flush() or emit() in a tight loop"] },
  [BOTS_OFF]: { outcome: "wait", error: ["BOTS_DISABLED", "bots and applications are switched off on Word Bomb right now; the game connection tries again every minute"] },
};

const LIMIT_KEYS = ["frames", "events", "bytes", "seatBytes", "seatFrames", "appFrames", "appBytes", "appEgress", "appSends", "rooms", "stateMax", "viewMax", "eventMax", "frameMax", "controlMax", "controlBytes", "checkMs", "logPatches", "logBytes", "targets"] as const;
const BYTE_KEYS = ["byteFrames", "byteMax", "inFrames", "inMax", "keepMax"] as const;
const NEW_KEYS = ["details", "byteParts"] as const;

export type AppLimits = Record<(typeof LIMIT_KEYS)[number] | (typeof BYTE_KEYS)[number] | (typeof NEW_KEYS)[number], number>;

const limit = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;

function limitsOf(value: unknown): AppLimits | null {
  const r = record(value);
  const limits = {} as AppLimits;
  for (const key of LIMIT_KEYS) {
    const n = r[key];
    if (!limit(n)) return null;
    limits[key] = n;
  }
  const told = BYTE_KEYS.filter((key) => r[key] !== undefined);
  for (const key of BYTE_KEYS) {
    const n = r[key];
    if (told.length && !limit(n)) return null;
    limits[key] = told.length ? (n as number) : 0;
  }
  for (const key of NEW_KEYS) {
    const n = r[key];
    limits[key] = limit(n) ? n : 0;
  }
  return limits;
}

const positive = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

function sameLimits(a: AppLimits | null, b: AppLimits): boolean {
  return !!a && [...LIMIT_KEYS, ...BYTE_KEYS, ...NEW_KEYS].every((key) => a[key] === b[key]);
}

export const sizeOf = (frame: string | Uint8Array) => (typeof frame === "string" ? Buffer.byteLength(frame) : frame.length);

export function byteFrame(header: string, body: Uint8Array): Uint8Array {
  const head = Buffer.from(`${header}\n`);
  const frame = new Uint8Array(head.length + body.length);
  frame.set(head, 0);
  frame.set(body, head.length);
  return frame;
}

function bytesOf(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  return null;
}

function down(): WordBombError {
  return new WordBombError("GAME_SERVER_DOWN", "the application's connection to the game server is down, try again in a moment");
}

const isDown = (e: unknown) => e instanceof WordBombError && e.code === "GAME_SERVER_DOWN";

export interface Hello {
  client?: string;
  options?: ReadonlyArray<Record<string, unknown>>;
  resume?: true;
  av?: 1;
  lj?: 0;
}

export interface LinkBytes {
  kind: "m" | "k";
  k: string;
  body: Uint8Array;
}

export interface AppLinkEvents {
  frame: Record<string, unknown>;
  bytes: LinkBytes;
  ready: void;
  down: void;
  closed: void;
  allowed: void;
  restart: { at: number; was: number; asked: number | null };
}

interface AppLinkContext {
  session: Session;
  cid?: string;
  failed(e: unknown): void;
  mark(): number;
}

interface Waiter {
  resolve(reply: Record<string, unknown>): void;
  reject(e: WordBombError): void;
}

interface Outgoing {
  frame: string;
  bytes: number;
  until: number;
  late: () => void;
}

export class AppLink extends Emitter<AppLinkEvents> {
  readonly budget = new AppBudget();
  private ws: WebSocket | null = null;
  private used = false;
  private closed = false;
  private refused = false;
  private backoff = MIN_BACKOFF;
  private retry: Timer | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, Waiter>();
  private readonly outbox: Outgoing[] = [];
  private outboxTimer: Timer | null = null;
  private pumping = false;
  private greeting: () => Hello | null = () => ({});
  private greets = false;
  private explain: (reply: Record<string, unknown>) => Error | null = () => null;
  private lang: Record<string, unknown> | null = null;
  private readonly hellos = new Window(HELLOS, HELLO_WINDOW_MS);
  private helloTimer: Timer | null = null;
  private offset = 0;
  private keepsResults = false;
  private current: AppLimits | null = null;
  private readonly told = new Set<string>();
  private shares = 0;
  private share = { sends: 0, bytes: 0 };
  private heardAt = 0;
  private pingAt = 0;
  private quiet: Timer | null = null;
  private silence: Timer | null = null;

  constructor(private readonly ctx: AppLinkContext) {
    super();
    ctx.session.onCapabilities(() => {
      if (this.refused && this.retry) {
        clearTimeout(this.retry);
        this.retry = null;
      }
      this.refused = false;
      this.connect();
      if (this.allowed) this.emit("allowed", undefined);
    });
  }

  get holds(): boolean {
    return this.keepsResults;
  }

  get allowed(): boolean {
    return this.ctx.session.capabilities.mode;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get limits(): AppLimits | null {
    return this.current;
  }

  now(): number {
    return REAL_CLOCK.now() + this.offset;
  }

  use(what: string): void {
    this.used = true;
    if (!this.allowed) this.ctx.failed(new WordBombError("MODE_OFF", `${what} once Game mode is on. ${MODE_OFF_TEXT}`));
    this.connect();
  }

  greet(greeting: () => Hello | null, explain: (reply: Record<string, unknown>) => Error | null = () => null): void {
    if (this.greets) throw new WordBombError("INVALID", "bot.prompts takes options only in an application without a client, and this one calls bot.mode, so declare them in bot.mode");
    this.greets = true;
    this.greeting = greeting;
    this.explain = explain;
  }

  language(wire: Record<string, unknown>): void {
    this.lang = wire;
    this.hello();
  }

  async recheck(): Promise<void> {
    if (await this.ctx.session.allows("mode")) this.connect();
  }

  connect(): void {
    if (this.closed || this.refused || !this.used || this.ws || this.retry || !this.allowed) return;
    const ws = new WebSocket(`${this.ctx.session.target.gameWs}/app?token=${encodeURIComponent(this.ctx.session.token)}&cid=${encodeURIComponent(this.ctx.cid ?? "")}`);
    this.ws = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => this.opened(ws);
    ws.onmessage = (ev) => this.receive(ws, ev.data);
    ws.onerror = () => this.lost(ws, DEAD_CODE);
    ws.onclose = (ev) => this.lost(ws, ev.code);
    this.expect(ws, CONNECT_WAIT_MS);
  }

  hello(): void {
    if (this.helloTimer || !this.isOpen) return;
    const body = this.greeting();
    if (!body) return;
    const now = REAL_CLOCK.now();
    const wait = this.hellos.wait(1, now);
    if (wait > 0) {
      this.helloTimer = setTimeout(() => {
        this.helloTimer = null;
        this.hello();
      }, wait);
      return;
    }
    this.hellos.take(1, now);
    const asked = this.ctx.mark();
    let shares = 0;
    this.request("hello", { ...body }, () => (shares = this.shares)).then(
      (reply) => this.greeted(reply, now, asked, shares === this.shares ? null : this.share),
      (e: unknown) => this.unanswered(e),
    );
    const lang = this.lang;
    if (!lang) return;
    this.request("lang", lang).then(
      (reply) => {
        if (reply.ok !== true) this.refuse(reply, refusal("lang", reasonOf(reply)));
      },
      (e: unknown) => this.unanswered(e),
    );
  }

  send(frame: string | Uint8Array, bytes = sizeOf(frame), out = 0, sends = 0): boolean {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(frame);
    this.budget.take(bytes, REAL_CLOCK.now(), out, sends);
    return true;
  }

  queue(frame: string, until = Number.POSITIVE_INFINITY, late: () => void = () => {}): void {
    if (!this.isOpen) return;
    this.outbox.push({ frame, bytes: Buffer.byteLength(frame), until, late });
    this.pump();
  }

  private pump(): void {
    if (this.outboxTimer || this.pumping) return;
    this.pumping = true;
    try {
      for (let next = this.outbox[0]; next; next = this.outbox[0]) {
        const ws = this.ws;
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          this.outbox.length = 0;
          return;
        }
        const now = REAL_CLOCK.now();
        const wait = this.budget.controlWait(next.bytes, now);
        if (!Number.isFinite(wait) || now + wait > next.until) {
          this.outbox.shift();
          next.late();
          continue;
        }
        if (wait > 0) {
          this.outboxTimer = setTimeout(() => {
            this.outboxTimer = null;
            this.pump();
          }, wait);
          return;
        }
        this.outbox.shift();
        ws.send(next.frame);
        this.budget.takeControl(next.bytes, now);
      }
    } finally {
      this.budget.hold(this.outboxTimer ? (this.outbox[0]?.bytes ?? 0) : 0);
      this.pumping = false;
    }
  }

  request(t: string, body: Record<string, unknown>, answered?: () => void): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      if (!this.isOpen) {
        reject(down());
        return;
      }
      const id = ++this.seq;
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) reject(new WordBombError("TIMEOUT", `${t} got no answer from the game server`));
      }, REQUEST_TIMEOUT);
      this.waiting.set(id, {
        resolve: (reply) => {
          clearTimeout(timer);
          answered?.();
          resolve(reply);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.queue(JSON.stringify({ t, id, ...body }), REAL_CLOCK.now() + REQUEST_TIMEOUT, () => {
        const waiter = this.waiting.get(id);
        this.waiting.delete(id);
        waiter?.reject(new WordBombError("RATE_LIMITED", `${t} waited too long for the application's control frame budget and wasn't sent`));
      });
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    this.reset();
    ws?.close();
    this.emit("closed", undefined);
  }

  protected override fault(_event: keyof AppLinkEvents, e: unknown): void {
    this.ctx.failed(e);
  }

  private opened(ws: WebSocket): void {
    if (this.ws !== ws) return;
    this.heardAt = REAL_CLOCK.now();
    if (this.silence) clearTimeout(this.silence);
    this.silence = null;
    this.watch(ws);
    this.hello();
  }

  private watch(ws: WebSocket): void {
    const due = Math.max(this.heardAt + QUIET_MS, this.pingAt + PING_GAP_MS);
    this.quiet = setTimeout(() => this.ping(ws), Math.max(0, due - REAL_CLOCK.now()));
  }

  private ping(ws: WebSocket): void {
    this.quiet = null;
    if (this.ws !== ws) return;
    const now = REAL_CLOCK.now();
    if (now < this.heardAt + QUIET_MS || now < this.pingAt + PING_GAP_MS) {
      this.watch(ws);
      return;
    }
    this.pingAt = now;
    this.expect(ws, ANSWER_WAIT_MS);
    this.queue(PING);
  }

  private expect(ws: WebSocket, ms: number): void {
    this.silence = setTimeout(() => {
      this.silence = null;
      if (this.ws !== ws) return;
      try {
        ws.close();
      } catch {}
      this.lost(ws, DEAD_CODE);
    }, ms);
  }

  private greeted(reply: Record<string, unknown>, sent: number, asked: number | null, newer: { sends: number; bytes: number } | null): void {
    if (reply.ok !== true) {
      this.refuse(reply, this.explain(reply) ?? refusal("hello", reasonOf(reply)));
      return;
    }
    if (typeof reply.now === "number" && Number.isFinite(reply.now)) this.offset = reply.now - (sent + REAL_CLOCK.now()) / 2;
    const limits = limitsOf(reply.limits);
    if (!limits) {
      this.ctx.failed(new WordBombError("INVALID", "the game server's hello reply had no limits, so the application can't send game frames until it does"));
      return;
    }
    this.keepsResults = reply.hold === 1;
    if (!sameLimits(this.current, limits)) {
      this.current = limits;
      this.budget.limit(limits);
      if (newer) this.budget.share(newer.sends, newer.bytes);
    } else if (!newer) {
      this.budget.share(limits.appSends, limits.appEgress);
    }
    this.backoff = MIN_BACKOFF;
    this.told.clear();
    const restart = epochMs(reply.restart);
    if (restart !== null) this.emit("restart", { at: restart, was: 0, asked });
    this.emit("ready", undefined);
  }

  private refuse(reply: Record<string, unknown>, e: Error): void {
    if (reasonOf(reply) === "limited") this.unanswered(e);
    else this.ctx.failed(e);
  }

  private unanswered(e: unknown): void {
    if (isDown(e)) return;
    this.tell(e, true);
    if (this.helloTimer || !this.isOpen) return;
    this.helloTimer = setTimeout(() => {
      this.helloTimer = null;
      this.hello();
    }, HELLO_RETRY_MS);
  }

  private reset(): void {
    if (this.helloTimer) clearTimeout(this.helloTimer);
    if (this.quiet) clearTimeout(this.quiet);
    if (this.silence) clearTimeout(this.silence);
    if (this.outboxTimer) clearTimeout(this.outboxTimer);
    this.helloTimer = null;
    this.quiet = null;
    this.silence = null;
    this.outboxTimer = null;
    this.outbox.length = 0;
    this.budget.hold(0);
    for (const waiter of this.waiting.values()) waiter.reject(down());
    this.waiting.clear();
  }

  private tell(e: unknown, once: boolean): void {
    const code = e instanceof WordBombError ? e.code : "";
    if (once && this.told.has(code)) return;
    if (once) this.told.add(code);
    this.ctx.failed(e);
  }

  private lost(ws: WebSocket, code: number): void {
    if (this.ws !== ws) return;
    this.ws = null;
    this.reset();
    const close = CLOSES[code];
    const outcome = close?.outcome ?? "retry";
    const retryInMs = outcome === "wait" ? PAUSED_RETRY : outcome === "refused" ? REFUSED_RETRY : this.backoff;
    if (outcome === "retry" || outcome === "refresh") this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF);
    this.emit("down", undefined);
    if (close?.error) this.tell(new WordBombError(close.error[0], close.error[1], code, retryInMs), outcome === "refused" || code === BOTS_OFF || code === RUNNING_ELSEWHERE);
    if (outcome === "refused") {
      this.refused = true;
      this.ctx.session.refresh().catch(() => {});
    }
    this.retry = setTimeout(() => {
      this.retry = null;
      this.refused = false;
      if (outcome !== "refresh") {
        this.connect();
        return;
      }
      this.ctx.session
        .refresh()
        .catch((e: unknown) => this.tell(e, true))
        .then(() => this.connect());
    }, retryInMs);
  }

  private receive(ws: WebSocket, raw: unknown): void {
    if (this.ws !== ws) return;
    this.heardAt = REAL_CLOCK.now();
    if (this.silence) {
      clearTimeout(this.silence);
      this.silence = null;
      this.watch(ws);
    }
    const binary = bytesOf(raw);
    if (binary) {
      this.binary(binary);
      return;
    }
    let frame: Record<string, unknown>;
    try {
      frame = record(JSON.parse(String(raw)));
    } catch {
      return;
    }
    const t = str(frame.t);
    if (t === "pong") return;
    if (t === "share") {
      if (!positive(frame.sends) || !positive(frame.bytes)) return;
      this.shares++;
      this.share = { sends: frame.sends, bytes: frame.bytes };
      this.budget.share(frame.sends, frame.bytes);
      return;
    }
    if (t === "restart") {
      const at = epochMs(frame.at);
      if (at !== null) this.emit("restart", { at, was: epochMs(frame.was) ?? 0, asked: null });
      return;
    }
    if (t !== "re") {
      if (t) this.emit("frame", frame);
      return;
    }
    const id = frame.id;
    if (typeof id !== "number") return;
    const waiter = this.waiting.get(id);
    this.waiting.delete(id);
    waiter?.resolve(frame);
  }

  private binary(data: Uint8Array): void {
    const end = data.indexOf(10);
    if (end < 0) return;
    const [kind = "", k = "", extra] = Buffer.from(data.buffer, data.byteOffset, end).toString("latin1").split(" ");
    if ((kind !== "m" && kind !== "k") || !k || extra !== undefined) return;
    this.emit("bytes", { kind, k, body: data.subarray(end + 1) });
  }
}
