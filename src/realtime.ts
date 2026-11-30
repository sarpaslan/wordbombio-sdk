import { Emitter } from "./emitter.js";
import { REALTIME_CLOSE, WordBombError, type ErrorCode } from "./errors.js";
import type { Session } from "./session.js";
import { num, record, str } from "./util.js";

const MIN_BACKOFF = 5000;
const MAX_BACKOFF = 120000;
const FAST_RETRY = 1000;
const REQUEST_TIMEOUT = 8000;
const SYLLABLE_MAX = 30;

const WORD_REFUSALS: Record<string, [ErrorCode, string]> = {
  room: ["NOT_IN_ROOM", "the server isn't following this room for you yet"],
  turn: ["NOT_YOUR_TURN", "the server hasn't seen your turn yet"],
  used: ["INVALID", "this turn already got its answer, each turn gets one"],
  masked: ["INVALID", "masked prompts can't be answered"],
  none: ["NOT_FOUND", "no word fits this prompt"],
  down: ["WORDS_DOWN", "the server can't look words up right now, try again shortly"],
  limited: ["RATE_LIMITED", "too many answers or counts, slow down"],
  invalid: ["INVALID", "the server refused this syllable or language"],
};

export type WordEdge = "starts" | "ends";

export interface WordRules {
  l?: string;
  e?: WordEdge;
  c?: string;
  n?: number;
}

export interface AnswerRequest extends WordRules {
  k: string;
  x?: string[];
}

export interface CountRequest extends WordRules {
  p: string;
  k?: string;
}

export function requireRealtime(realtime: Realtime | null): Realtime {
  if (!realtime) throw new WordBombError("REALTIME_DOWN", "answers and word counts need the realtime connection (connect with realtime: true)");
  return realtime;
}

function wordRefusal(e: string, reply: Record<string, unknown>): WordBombError {
  const reason = str(reply.reason) || str(reply.error);
  const known = WORD_REFUSALS[reason];
  if (known) return new WordBombError(known[0], `${e}: ${known[1]}`);
  return new WordBombError("FORBIDDEN", `the server refused ${e}${reason ? `: ${reason}` : ""}`);
}

export interface RealtimeEvents {
  event: { e: string; d: unknown };
  up: void;
  down: { code: number; retryInMs: number };
  banned: void;
  replaced: void;
  closed: void;
}

interface Waiter {
  resolve(d: unknown): void;
  reject(e: WordBombError): void;
}

export class Realtime extends Emitter<RealtimeEvents> {
  private ws: WebSocket | null = null;
  private seq = 0;
  private readonly waiting = new Map<number, Waiter>();
  private backoff = MIN_BACKOFF;
  private fastRetryUsed = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private closed = false;

  constructor(
    private readonly session: Session,
    private readonly clientId: string,
  ) {
    super();
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    if (this.closed) return;
    const url = `${this.session.target.ws2}/?token=${encodeURIComponent(this.session.token)}&cid=${encodeURIComponent(this.clientId)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = MIN_BACKOFF;
      this.fastRetryUsed = false;
      this.emit("up", undefined);
    };
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onerror = () => {};
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failAll(new WordBombError("REALTIME_DOWN", "the realtime connection closed before answering"));
      if (this.closed) return;
      if (ev.code === REALTIME_CLOSE.BANNED) {
        this.emit("banned", undefined);
        return;
      }
      if (ev.code === REALTIME_CLOSE.REPLACED || ev.code === REALTIME_CLOSE.REPLACED_ELSEWHERE) {
        this.emit("replaced", undefined);
        return;
      }
      const expired = ev.code === REALTIME_CLOSE.TOKEN_EXPIRED;
      let delay = this.backoff;
      this.backoff = Math.min(this.backoff * 2, MAX_BACKOFF);
      if (expired && !this.fastRetryUsed) {
        this.fastRetryUsed = true;
        delay = FAST_RETRY;
      }
      this.emit("down", { code: ev.code, retryInMs: delay });
      this.retry = setTimeout(async () => {
        this.retry = null;
        if (expired) await this.session.refresh().catch(() => {});
        this.connect();
      }, delay);
    };
  }

  send(e: string, d: unknown): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ e, d }));
    return true;
  }

  async request<T>(e: string, d: unknown): Promise<T> {
    await this.opened();
    return new Promise<T>((resolve, reject) => {
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        reject(new WordBombError("REALTIME_DOWN", "the realtime connection is down, try again in a moment"));
        return;
      }
      const i = ++this.seq;
      const timer = setTimeout(() => {
        if (this.waiting.delete(i)) reject(new WordBombError("TIMEOUT", `${e} got no answer`));
      }, REQUEST_TIMEOUT);
      this.waiting.set(i, {
        resolve: (reply) => {
          clearTimeout(timer);
          if (reply === null || reply === undefined) reject(new WordBombError("RATE_LIMITED", `${e} was rejected (rate limit or not allowed)`));
          else resolve(reply as T);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      ws.send(JSON.stringify({ e, d, i }));
    });
  }

  async answer(d: AnswerRequest): Promise<string> {
    const r = record(await this.request("bot:answer", d));
    const w = str(r.w);
    if (w) return w;
    throw wordRefusal("bot:answer", r);
  }

  async count(d: CountRequest): Promise<number> {
    const p = d.p.trim();
    if (!p || p.length > SYLLABLE_MAX) throw new WordBombError("INVALID", `a syllable is 1 to ${SYLLABLE_MAX} characters`);
    const r = record(await this.request("bot:count", { ...d, p }));
    if (typeof r.n === "number" && Number.isFinite(r.n)) return r.n;
    throw wordRefusal("bot:count", r);
  }

  private opened(): Promise<void> {
    if (this.closed || this.isOpen) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        offUp();
        offClosed();
        resolve();
      };
      const timer = setTimeout(done, REQUEST_TIMEOUT);
      const offUp = this.once("up", done);
      const offClosed = this.once("closed", done);
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    this.failAll(new WordBombError("REALTIME_DOWN", "the bot closed"));
    ws?.close();
    this.emit("closed", undefined);
  }

  private failAll(err: WordBombError): void {
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
  }

  private receive(raw: unknown): void {
    let frame: Record<string, unknown>;
    try {
      frame = record(JSON.parse(String(raw)));
    } catch {
      return;
    }
    if (typeof frame.r === "number") {
      const id = num(frame.r);
      const waiter = this.waiting.get(id);
      this.waiting.delete(id);
      waiter?.resolve(frame.d);
      return;
    }
    const e = typeof frame.e === "string" ? frame.e : "";
    if (!e) return;
    if (e === "ping") {
      this.send("pong", {});
      return;
    }
    this.emit("event", { e, d: frame.d });
  }
}
