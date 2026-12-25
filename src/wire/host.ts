import { Window } from "../pace.js";
import { Reader, Writer } from "../world/codec.js";
import {
  DOWN_ACK,
  DOWN_ASK,
  DOWN_DATA,
  DOWN_MANY,
  DOWN_MAX,
  DOWN_OPEN,
  FLUSH_MS,
  fromText,
  head,
  letterOf,
  readAck,
  Receiver,
  sameCuts,
  Sender,
  UP_ACK,
  UP_DATA,
  UP_HELLO,
  UP_MAX,
  VERSION,
  writeAck,
  writeCuts,
  type Cut,
  type Item,
  type Packet,
  type Plan,
  UP_CUTS,
} from "./core.js";

const QUEUE_MAX = 8 * DOWN_MAX;
const HEAD_ROOM = 32;
const MANY_ROOM = 10;
const MANY = 64;
const ASK_MS = 2000;
const ASK_MOST = 30000;
const FRESH_MS = 900;
const BURST = 40960;
const GAP_MS = 15;
const BATCH_MS = 80;
const ACK_MS = 100;
const ACK_EACH = 4;
const PACKETS = 30;
const PACE = { first: 8192, least: 4096, most: 65536, cuts: Infinity };

export interface WirePort {
  now(): number;
  max(): number;
  rate(): number;
  fits(sid: string, size: number): boolean;
  push(frame: Uint8Array, to: readonly string[]): boolean;
  after(ms: number, fn: () => void): () => void;
  opened(sid: string, again: boolean): void;
  heard(sid: string, name: string, data: unknown): void;
  failed(e: unknown): void;
  broken(sid: string): void;
}

export interface WireSend {
  to?: string | Iterable<string>;
  bulk?: boolean;
  done?: (sid: string, arrived: boolean) => void;
}

interface Line {
  readonly sid: string;
  page: number | null;
  stream: number;
  out: Sender;
  in: Receiver;
  openAt: number;
  opened: boolean;
  answer: boolean;
  askAt: number;
  askGap: number;
  tokens: number;
  tokensAt: number;
  waitAt: number;
  packets: Window;
  broken: boolean;
}

export class HostWire {
  private readonly lines = new Map<string, Line>();
  private readonly host = Math.floor(Math.random() * 0xffffffff);
  private stream = Math.floor(Math.random() * 0xffff);
  private timer: (() => void) | null = null;
  private timerAt = Number.POSITIVE_INFINITY;
  private lastFlush = Number.NEGATIVE_INFINITY;
  private turn = 0;
  private live = true;
  private closed = false;
  private flushing = false;
  private readonly w = new Writer(4096);

  constructor(private readonly port: WirePort) {}

  join(sid: string, known: boolean): void {
    if (this.closed || this.lines.has(sid)) return;
    const now = this.port.now();
    this.lines.set(sid, { sid, page: null, stream: 0, ...this.halves(sid), openAt: Number.NEGATIVE_INFINITY, opened: false, answer: false, askAt: known ? now : now + ASK_MS, askGap: ASK_MS, tokens: BURST, tokensAt: now, waitAt: 0, packets: new Window(PACKETS, 1000), broken: false });
    this.wake();
  }

  leave(sid: string): void {
    const line = this.lines.get(sid);
    if (!line) return;
    this.lines.delete(sid);
    line.out.drop();
  }

  close(): void {
    this.closed = true;
    this.rest();
    for (const sid of [...this.lines.keys()]) this.leave(sid);
  }

  offline(): void {
    this.live = false;
    this.rest();
  }

  online(): void {
    this.live = true;
    const now = this.port.now();
    for (const line of this.lines.values()) {
      line.askAt = now;
      line.askGap = ASK_MS;
      line.out.hurry();
    }
    this.wake();
  }

  isOpen(sid: string): boolean {
    return this.lines.get(sid)?.page != null;
  }

  waiting(sid?: string): number {
    if (sid !== undefined) return this.lines.get(sid)?.out.waiting ?? 0;
    let most = 0;
    for (const line of this.lines.values()) most = Math.max(most, line.out.waiting);
    return most;
  }

  send(name: string, data: unknown, to: readonly string[] | null, bulk: boolean, done: WireSend["done"]): number {
    const letter = letterOf(name, data, DOWN_MAX);
    let n = 0;
    for (const sid of new Set(to ?? this.lines.keys())) {
      const line = this.lines.get(sid);
      const room = line !== undefined && (line.out.waiting === 0 || line.out.waiting + letter.body.length <= QUEUE_MAX);
      if (!line || !room) {
        if (done) this.guard(() => done(sid, false));
        continue;
      }
      const settled: Item["done"] = done ? (arrived) => this.guard(() => done(sid, arrived)) : null;
      if (!line.out.queued) line.waitAt = Math.min(line.waitAt, line.out.lastAt + BATCH_MS);
      line.out.push(letter, bulk, settled);
      n++;
    }
    if (n > 0) this.wake();
    return n;
  }

  receive(sid: string, text: unknown): void {
    const line = this.lines.get(sid);
    const bytes = typeof text === "string" ? fromText(text) : null;
    if (!line || !bytes || this.closed) return;
    try {
      this.read(line, new Reader(bytes));
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
      line.broken = true;
      this.port.broken(sid);
    }
    this.wake();
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.port.failed(e);
    }
  }

  private halves(sid: string): { out: Sender; in: Receiver } {
    return { out: new Sender(PACE), in: new Receiver(UP_MAX, UP_CUTS, (name, data) => this.guard(() => this.port.heard(sid, name, data))) };
  }

  private read(line: Line, r: Reader): void {
    const kind = r.u8();
    const now = this.port.now();
    if (kind === UP_HELLO) {
      if (r.u8() === VERSION) this.hello(line, r.u32(), now);
      return;
    }
    if (kind !== UP_DATA && kind !== UP_ACK) return;
    const stream = r.u16();
    if (line.page === null || stream !== line.stream) {
      if (line.page === null) line.askAt = Math.min(line.askAt, now);
      else line.answer = true;
      return;
    }
    if (line.broken) return;
    line.out.acked(readAck(r), now);
    if (kind !== UP_DATA || !line.packets.fits(1, now)) return;
    line.packets.take(1, now);
    line.in.take(r.varint(), r.varint(), r, now);
  }

  private hello(line: Line, page: number, now: number): void {
    if (line.page === page) {
      line.answer = true;
      line.out.hurry();
      return;
    }
    if (now - line.openAt < FRESH_MS) return;
    line.answer = true;
    const old = line.page === null ? null : line.out;
    const again = line.opened;
    if (old) Object.assign(line, this.halves(line.sid));
    line.page = page;
    line.stream = this.stream = (this.stream + 1) & 0xffff;
    line.openAt = now;
    line.opened = true;
    line.broken = false;
    old?.drop();
    this.guard(() => this.port.opened(line.sid, again));
  }

  private rest(): void {
    this.timer?.();
    this.timer = null;
    this.timerAt = Number.POSITIVE_INFINITY;
  }

  private wake(at = this.port.now()): void {
    if (this.closed || !this.live || this.flushing) return;
    const now = this.port.now();
    const due = Math.max(now, at, this.lastFlush + GAP_MS);
    if (this.timer && this.timerAt <= due) return;
    this.rest();
    this.timerAt = due;
    this.timer = this.port.after(due - now, () => {
      this.timer = null;
      this.timerAt = Number.POSITIVE_INFINITY;
      this.flush();
    });
  }

  private flush(): void {
    const max = this.port.max();
    const now = this.port.now();
    this.lastFlush = now;
    if (max <= 0) return;
    this.flushing = true;
    try {
      this.pump(max, now);
    } finally {
      this.flushing = false;
    }
    let next = Number.POSITIVE_INFINITY;
    for (const line of this.lines.values()) next = Math.min(next, this.dueAt(line, now));
    if (next < Number.POSITIVE_INFINITY) this.wake(next);
  }

  private dueAt(line: Line, now: number): number {
    if (line.answer) return now;
    if (line.page === null) return line.askAt;
    const lost = line.out.lost() ? line.waitAt : Number.POSITIVE_INFINITY;
    const queued = line.out.queued ? line.waitAt : Number.POSITIVE_INFINITY;
    return Math.min(lost, queued, line.out.dueAt(), this.ackAt(line));
  }

  private ackAt({ in: heard }: Line): number {
    if (heard.owed === 0) return Number.POSITIVE_INFINITY;
    return heard.urgent || heard.owed >= ACK_EACH ? 0 : heard.owedAt + ACK_MS;
  }

  private pump(max: number, now: number): void {
    const all = [...this.lines.values()];
    const first = all.length ? this.turn++ % all.length : 0;
    const lines = [...all.slice(first), ...all.slice(0, first)];
    this.ask(lines, now);
    const rate = this.port.rate();
    const ready: Line[] = [];
    for (const line of lines) {
      if (line.page === null) continue;
      if (line.answer && !this.answer(line)) continue;
      line.out.check(now);
      line.tokens = Math.min(BURST, line.tokens + ((now - line.tokensAt) * rate) / 1000);
      line.tokensAt = now;
      line.waitAt = now + FLUSH_MS;
      let blocked = false;
      for (let packet = line.out.lost(); packet && !blocked; packet = line.out.lost()) {
        blocked = this.dry(line, rate, now) || !this.repeat(line, packet, now);
      }
      if (!blocked && line.out.queued) ready.push(line);
    }
    let open = ready;
    while (open.length > 0) open = this.round(open, max, now);
    for (const line of lines) if (line.page !== null && now >= this.ackAt(line)) this.ack(line);
  }

  private dry(line: Line, rate: number, now: number): boolean {
    if (line.tokens > 0) return false;
    line.waitAt = now + Math.max(1, (-line.tokens * 1000) / rate);
    return true;
  }

  private ask(lines: readonly Line[], now: number): void {
    const to = lines.filter((line) => line.page === null && now >= line.askAt);
    for (let i = 0; i < to.length; i += MANY) {
      const some = to.slice(i, i + MANY);
      const sent = this.port.push(head(this.w, DOWN_ASK).finish(), some.map((line) => line.sid));
      for (const line of some) {
        line.askAt = now + (sent ? line.askGap : FLUSH_MS);
        if (sent) line.askGap = Math.min(ASK_MOST, line.askGap * 2);
      }
    }
  }

  private answer(line: Line): boolean {
    const w = head(this.w, DOWN_OPEN);
    w.u32(line.page ?? 0);
    w.u16(line.stream);
    w.u32(this.host);
    if (!this.port.push(w.finish(), [line.sid])) return false;
    line.answer = false;
    return true;
  }

  private ack(line: Line): void {
    const w = head(this.w, DOWN_ACK);
    w.u16(line.stream);
    writeAck(w, line.in.ack());
    if (this.port.push(w.finish(), [line.sid])) line.in.answered();
  }

  private repeat(line: Line, packet: Packet, now: number): boolean {
    const frame = this.data(line, packet.seq, line.out.nextOrder, packet.cuts);
    if (!this.port.fits(line.sid, frame.length) || !this.port.push(frame, [line.sid])) return false;
    line.out.resent(packet, now);
    line.in.answered();
    line.tokens -= frame.length;
    return true;
  }

  private round(lines: readonly Line[], max: number, now: number): Line[] {
    const rate = this.port.rate();
    const room = max - HEAD_ROOM - MANY_ROOM * Math.min(MANY, this.lines.size);
    const groups = new Map<string, { plan: Plan; lines: { line: Line; plan: Plan }[] }[]>();
    for (const line of lines) {
      if (this.dry(line, rate, now)) continue;
      const plan = line.out.peek(room);
      if (!plan) {
        if (line.out.queued) line.waitAt = Number.POSITIVE_INFINITY;
        continue;
      }
      if (plan.size * 2 < room && now - line.out.lastAt < BATCH_MS) {
        line.waitAt = line.out.lastAt + BATCH_MS;
        continue;
      }
      if (!this.port.fits(line.sid, plan.size + HEAD_ROOM + MANY_ROOM)) continue;
      const one = plan.cuts[0];
      const key = `${one?.item.letter.id}:${one?.from}:${plan.cuts.length}:${plan.size}`;
      const known = groups.get(key) ?? [];
      const same = known.find((g) => g.lines.length < MANY && sameCuts(g.plan.cuts, plan.cuts));
      if (same) same.lines.push({ line, plan });
      else known.push({ plan, lines: [{ line, plan }] });
      groups.set(key, known);
    }
    const more: Line[] = [];
    for (const known of groups.values()) for (const group of known) {
      for (let some = group.lines; some.length > 0; some = some.length > 1 ? some.slice(0, Math.ceil(some.length / 2)) : []) {
        const frame = this.frame(group.plan.cuts, some.map((g) => g.line));
        if (!this.port.push(frame, some.map((g) => g.line.sid))) continue;
        for (const { line, plan } of some) {
          line.out.commit(plan, now);
          if (some.length === 1) line.in.answered();
          line.tokens -= frame.length;
          more.push(line);
        }
        break;
      }
    }
    return more;
  }

  private frame(cuts: readonly Cut[], lines: readonly Line[]): Uint8Array {
    const [only] = lines;
    if (only && lines.length === 1) return this.data(only, only.out.nextSeq, only.out.nextOrder, cuts);
    const w = head(this.w, DOWN_MANY);
    w.u8(lines.length);
    for (const { stream, out } of lines) {
      w.u16(stream);
      w.varint(out.nextSeq);
      w.varint(out.nextOrder);
    }
    writeCuts(w, cuts);
    return w.finish();
  }

  private data(line: Line, seq: number, order: number, cuts: readonly Cut[]): Uint8Array {
    const w = head(this.w, DOWN_DATA);
    w.u16(line.stream);
    writeAck(w, line.in.ack());
    w.varint(seq);
    w.varint(order);
    writeCuts(w, cuts);
    return w.finish();
  }
}
