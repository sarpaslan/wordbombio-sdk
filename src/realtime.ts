import { Emitter } from "./emitter.js";
import { REALTIME_CLOSE, refusal, WordBombError } from "./errors.js";
import type { Session } from "./session.js";
import { num, record, str } from "./util.js";

const MIN_BACKOFF = 5000;
const MAX_BACKOFF = 120000;
const FAST_RETRY = 1000;
const REQUEST_TIMEOUT = 8000;
const SYLLABLE_MAX = 30;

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
  if (!realtime) throw new WordBombError("REALTIME_DOWN", "this needs the realtime connection (connect without realtime: false)");
  return realtime;
}

export function reasonOf(reply: Record<string, unknown>): string {
  return str(reply.reason) || str(reply.error);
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
  private ready = false;
  private closed = false;

  constructor(
    private readonly session: Session,
    private readonly clientId: string,
  ) {
    super();
  }

  get isOpen(): boolean {
    return this.ready && this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): void {
    if (this.closed) return;
    const url = `${this.session.target.ws2}/?token=${encodeURIComponent(this.session.token)}&cid=${encodeURIComponent(this.clientId)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    this.ready = false;
    ws.onmessage = (ev) => this.receive(ev.data);
    ws.onerror = () => {};
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.ready = false;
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

  async request(e: string, d: unknown): Promise<unknown> {
    await this.opened();
    return new Promise<unknown>((resolve, reject) => {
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
          else resolve(reply);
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
    throw refusal("bot:answer", reasonOf(r));
  }

  async count(d: CountRequest): Promise<number> {
    const p = d.p.trim();
    if (!p || p.length > SYLLABLE_MAX) throw new WordBombError("INVALID", `a syllable is 1 to ${SYLLABLE_MAX} characters`);
    const r = record(await this.request("bot:count", { ...d, p }));
    if (typeof r.n === "number" && Number.isFinite(r.n)) return r.n;
    throw refusal("bot:count", reasonOf(r));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    this.ready = false;
    this.failAll(new WordBombError("REALTIME_DOWN", "the bot closed"));
    ws?.close();
    this.emit("closed", undefined);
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
    if (e === "ready") {
      this.ready = true;
      this.backoff = MIN_BACKOFF;
      this.fastRetryUsed = false;
      this.emit("up", undefined);
      return;
    }
    this.emit("event", { e, d: frame.d });
  }
}
