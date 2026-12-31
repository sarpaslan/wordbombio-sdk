import { Reader, Writer } from "../world/codec.js";
import {
  DOWN_ACK,
  DOWN_ASK,
  DOWN_DATA,
  DOWN_MANY,
  DOWN_MAX,
  DOWN_OPEN,
  DOWN_OWN,
  FLUSH_MS,
  HEAD,
  isWire,
  letterOf,
  readAck,
  Receiver,
  Sender,
  toText,
  UP_ACK,
  UP_DATA,
  UP_HELLO,
  UP_MAX,
  UP_NAME,
  VERSION,
  writeAck,
  writeCuts,
  type Cut,
  UP_CUTS,
} from "./core.js";

const QUEUE_MAX = 8 * UP_MAX;
const ROOM = 1500;
const HELLO_MS = 1000;
const HELLO_MOST = 5000;
const ACK_MS = 60;
const FRAMES = 20;
const BURST = 8;
const LOST_AFTER = 3;
const PACE = { first: 12288, least: 1536, most: 49152, cuts: UP_CUTS };

export interface WireOptions {
  onopen?: (event: { again: boolean }) => void;
  onbytes?: (data: Uint8Array) => void;
}

export interface WireSendOptions {
  bulk?: boolean;
  done?: (arrived: boolean) => void;
}

export interface Wire {
  readonly isOpen: boolean;
  on(name: string, fn: (data: any) => void): () => void;
  open(): Promise<void>;
  send(name: string, data?: unknown, options?: WireSendOptions): boolean;
  waiting(): number;
  close(): void;
}

export interface PagePort {
  now(): number;
  send(text: string): void;
  after(ms: number, fn: () => void): () => void;
  listen(hear: (data: Uint8Array) => void, online: (on: boolean) => void): () => void;
  ready(run: () => void): void;
  online(): boolean;
}

export class PageWire implements Wire {
  private readonly heard = new Map<string, Set<(data: any) => void>>();
  private readonly page = Math.floor(Math.random() * 0xffffffff);
  private readonly w = new Writer(2048);
  private readonly unheard = new Set<string>();
  private out = new Sender(PACE);
  private in: Receiver;
  private stream = -1;
  private host = 0;
  private started: Promise<void> | null = null;
  private opened: () => void = () => {};
  private stop: () => void = () => {};
  private timer: (() => void) | null = null;
  private timerAt = Number.POSITIVE_INFINITY;
  private helloAt = 0;
  private helloGap = HELLO_MS;
  private asking = false;
  private listening = false;
  private closed = false;
  private online = true;
  private tokens = BURST;
  private tokensAt = 0;
  private sentAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly port: PagePort,
    private readonly options: WireOptions = {},
  ) {
    this.in = this.receiver();
  }

  get isOpen(): boolean {
    return this.stream >= 0 && !this.closed;
  }

  on(name: string, fn: (data: any) => void): () => void {
    if (typeof name !== "string" || typeof fn !== "function") throw new TypeError("wire.on takes a message name and a function");
    let set = this.heard.get(name);
    if (!set) this.heard.set(name, (set = new Set()));
    const mine = set;
    mine.add(fn);
    return () => {
      mine.delete(fn);
    };
  }

  open(): Promise<void> {
    this.started ??= new Promise((resolve) => {
      this.opened = resolve;
      this.port.ready(() => {
        if (this.closed) return;
        this.stop = this.port.listen(
          (data) => this.receive(data),
          (on) => this.link(on),
        );
        this.online = this.port.online();
        this.listening = this.asking = true;
        this.flush();
      });
    });
    return this.started;
  }

  send(name: string, data?: unknown, options: WireSendOptions = {}): boolean {
    const letter = letterOf(name, data, UP_MAX);
    if (this.closed || (this.out.waiting > 0 && this.out.waiting + letter.body.length > QUEUE_MAX)) return false;
    const { done } = options;
    this.out.push(letter, options.bulk === true, done ? (arrived) => this.guard(() => done(arrived)) : null);
    this.wake(0);
    return true;
  }

  waiting(): number {
    return this.out.waiting;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stop();
    this.rest();
    this.out.drop();
  }

  private receiver(): Receiver {
    return new Receiver(DOWN_MAX, Infinity, (name, data) => {
      const set = this.heard.get(name);
      if (!set?.size) {
        if (!this.unheard.has(name)) console.warn(`[wordbomb wire] nothing listens for "${name}": call wire.on("${name}", ...) before wire.open()`);
        this.unheard.add(name);
        return;
      }
      for (const fn of [...set]) this.guard(() => fn(data));
    });
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.error("[wordbomb wire]", e);
    }
  }

  private link(on: boolean): void {
    this.online = on;
    if (!on) return;
    this.ask();
    this.out.hurry();
    this.flush();
  }

  private ask(): void {
    this.asking = true;
    this.helloAt = this.port.now();
    this.helloGap = HELLO_MS;
  }

  private receive(data: Uint8Array): void {
    if (this.closed) return;
    if (!isWire(data)) {
      this.guard(() => this.options.onbytes?.(data));
      return;
    }
    try {
      this.read(data);
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      console.error("[wordbomb wire]", e);
    }
    this.flush();
  }

  private read(data: Uint8Array): void {
    const r = new Reader(data);
    r.n = HEAD - 1;
    const kind = r.u8();
    const now = this.port.now();
    if (kind === DOWN_OWN) this.guard(() => this.options.onbytes?.(data.slice(HEAD)));
    else if (kind === DOWN_ASK) this.ask();
    else if (kind === DOWN_OPEN) this.agree(r.u32(), r.u16(), r.u32());
    else if (kind === DOWN_MANY) {
      const n = r.u8();
      let seq = -1;
      let order = 0;
      for (let i = 0; i < n; i++) {
        const mine = r.u16() === this.stream;
        const s = r.varint();
        const o = r.varint();
        if (!mine) continue;
        seq = s;
        order = o;
      }
      if (seq >= 0) this.in.take(seq, order, r, now);
    } else if (kind === DOWN_DATA || kind === DOWN_ACK) {
      if (r.u16() !== this.stream) return;
      this.out.acked(readAck(r), now);
      if (kind === DOWN_DATA) this.in.take(r.varint(), r.varint(), r, now);
    }
  }

  private agree(page: number, stream: number, host: number): void {
    if (page !== this.page) return;
    this.asking = false;
    if (stream === this.stream && host === this.host) return;
    const again = this.stream >= 0;
    const old = this.out;
    if (again) {
      this.out = new Sender(PACE);
      this.in = this.receiver();
    }
    this.stream = stream;
    this.host = host;
    if (again) old.drop();
    this.opened();
    this.guard(() => this.options.onopen?.({ again }));
  }

  private rest(): void {
    this.timer?.();
    this.timer = null;
    this.timerAt = Number.POSITIVE_INFINITY;
  }

  private wake(ms: number): void {
    if (this.closed || !this.listening || !this.online) return;
    const at = this.port.now() + Math.max(0, ms);
    if (at === Number.POSITIVE_INFINITY || (this.timer && this.timerAt <= at)) return;
    this.rest();
    this.timerAt = at;
    this.timer = this.port.after(Math.max(0, ms), () => {
      this.timer = null;
      this.timerAt = Number.POSITIVE_INFINITY;
      this.flush();
    });
  }

  private flush(): void {
    if (this.closed || !this.listening || !this.online) return;
    const now = this.port.now();
    this.tokens = Math.min(BURST, this.tokens + ((now - this.tokensAt) * FRAMES) / 1000);
    this.tokensAt = now;
    if (this.asking && now >= this.helloAt) this.hello(now);
    if (this.stream >= 0) {
      this.out.check(now);
      if (this.out.missed >= LOST_AFTER && !this.asking) this.ask();
      this.pump(now);
      this.ack(now);
    }
    this.wake(this.dueAt(now) - now);
  }

  private hello(now: number): void {
    const w = this.w.reset();
    w.u8(UP_HELLO);
    w.u8(VERSION);
    w.u32(this.page);
    this.post(w, now);
    this.helloAt = now + this.helloGap;
    this.helloGap = Math.min(HELLO_MOST, this.helloGap * 1.5);
  }

  private pump(now: number): void {
    for (let packet = this.out.lost(); packet && this.tokens >= 1; packet = this.out.lost()) {
      this.data(packet.seq, this.out.nextOrder, packet.cuts, now);
      this.out.resent(packet, now);
    }
    while (this.tokens >= 1 && !this.out.lost()) {
      const plan = this.out.peek(ROOM);
      if (!plan || (plan.size * 2 < ROOM && now - this.out.lastAt < FLUSH_MS)) return;
      this.data(this.out.nextSeq, this.out.nextOrder, plan.cuts, now);
      this.out.commit(plan, now);
    }
  }

  private data(seq: number, order: number, cuts: readonly Cut[], now: number): void {
    const w = this.w.reset();
    w.u8(UP_DATA);
    w.u16(this.stream);
    writeAck(w, this.in.ack());
    w.varint(seq);
    w.varint(order);
    writeCuts(w, cuts);
    this.in.answered();
    this.tokens--;
    this.post(w, now);
  }

  private ackAt(): number {
    if (this.in.owed === 0) return Number.POSITIVE_INFINITY;
    return Math.max(this.sentAt + ACK_MS, this.in.urgent || this.in.owed > 1 ? 0 : this.in.owedAt + ACK_MS);
  }

  private ack(now: number): void {
    if (now < this.ackAt()) return;
    const w = this.w.reset();
    w.u8(UP_ACK);
    w.u16(this.stream);
    writeAck(w, this.in.ack());
    this.in.answered();
    this.post(w, now);
  }

  private post(w: Writer, now: number): void {
    this.sentAt = now;
    this.port.send(toText(w.finish()));
  }

  private dueAt(now: number): number {
    let at = this.asking ? this.helloAt : Number.POSITIVE_INFINITY;
    if (this.stream < 0) return at;
    at = Math.min(at, this.ackAt(), this.out.dueAt());
    if (this.out.queued || this.out.lost()) at = Math.min(at, now + FLUSH_MS);
    return at;
  }
}

interface Wb {
  readonly ready: Promise<unknown>;
  readonly online: boolean;
  on(name: string, fn: (value: any) => void): () => void;
  send(name: string, data?: unknown): void;
}

export function createWire(options: WireOptions = {}): Wire {
  const wb = (globalThis as { wb?: Wb }).wb;
  if (!wb) throw new Error("createWire runs in your client's page, where Word Bomb puts wb");
  return new PageWire(
    {
      now: () => performance.now(),
      send: (text) => wb.send(UP_NAME, text),
      after: (ms, fn) => {
        if (ms <= 0) {
          let live = true;
          queueMicrotask(() => live && fn());
          return () => (live = false);
        }
        const timer = setTimeout(fn, ms);
        return () => clearTimeout(timer);
      },
      listen: (hear, online) => {
        const offs = [wb.on("bytes", (data) => hear(new Uint8Array(data))), wb.on("host", online)];
        return () => {
          for (const off of offs) off();
        };
      },
      ready: (run) => void wb.ready.then(run),
      online: () => wb.online,
    },
    options,
  );
}
