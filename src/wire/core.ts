import { Reader, Writer } from "../world/codec.js";

export const MAGIC = 16;
export const MARK = 0x57;
export const HEAD = 3;

export const DOWN_OPEN = 1;
export const DOWN_DATA = 2;
export const DOWN_MANY = 3;
export const DOWN_ACK = 4;
export const DOWN_ASK = 5;
export const DOWN_OWN = 6;

export const UP_HELLO = 1;
export const UP_DATA = 2;
export const UP_ACK = 4;

export const UP_NAME = "sdk-wire";
export const VERSION = 1;
export const FLUSH_MS = 50;
export const DOWN_MAX = 1_048_576;
export const UP_MAX = 262_144;
export const UP_CUTS = 64;

const BULK = 1;
const FIRST = 2;
const LAST = 4;
const CUT_HEAD = 9;
const SLIVER = 64;
const FLIGHT = 32;
const AHEAD = 64;
const NAME_MAX = 64;
const ITEM_COST = 64;
const RTO_FIRST = 1500;
const RTO_MIN = 400;
const RTO_MAX = 4000;
const BACKOFF_MAX = 4;
const BLOAT_MS = 80;

const NOTHING = 0;
const JSON_DATA = 1;
const BYTES_DATA = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let letters = 0;

export interface Letter {
  readonly id: number;
  readonly body: Uint8Array;
}

export interface Item {
  readonly letter: Letter;
  left: number;
  readonly done: ((arrived: boolean) => void) | null;
}

export interface Cut {
  readonly item: Item;
  readonly bulk: boolean;
  readonly from: number;
  readonly to: number;
}

export interface Plan {
  readonly cuts: Cut[];
  readonly size: number;
}

export interface Packet extends Plan {
  readonly seq: number;
  order: number;
  at: number;
  lost: boolean;
  got: boolean;
}

export interface Ack {
  next: number;
  bits: number;
  top: number;
}

export interface Pace {
  first: number;
  least: number;
  most: number;
  cuts: number;
}

interface Lane {
  items: (Item | undefined)[];
  head: number;
  at: number;
}

interface Partial {
  body: Uint8Array;
  got: number;
}

export function letterOf(name: unknown, data: unknown, max: number): Letter {
  const named = typeof name === "string" ? encoder.encode(name) : null;
  if (!named || named.length < 1 || named.length > NAME_MAX) throw new RangeError(`a message name is 1 to ${NAME_MAX} bytes of text`);
  let kind = NOTHING;
  let content = new Uint8Array(0);
  if (data instanceof ArrayBuffer) {
    kind = BYTES_DATA;
    content = new Uint8Array(data);
  } else if (ArrayBuffer.isView(data)) {
    kind = BYTES_DATA;
    content = new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength);
  } else if (data !== undefined) {
    const json: string | undefined = JSON.stringify(data);
    if (json === undefined) throw new TypeError(`the data of "${String(name)}" is bytes or JSON`);
    kind = JSON_DATA;
    content = encoder.encode(json);
  }
  if (content.length > max) throw new RangeError(`the data of "${String(name)}" is ${content.length} bytes, the limit is ${max}`);
  const body = new Uint8Array(2 + named.length + content.length);
  body[0] = kind;
  body[1] = named.length;
  body.set(named, 2);
  body.set(content, 2 + named.length);
  letters = (letters + 1) % Number.MAX_SAFE_INTEGER;
  return { id: letters, body };
}

function read(body: Uint8Array): { name: string; data: unknown } {
  const from = 2 + (body[1] ?? 0);
  if (body.length < from) throw new RangeError("wire message ends early");
  const name = decoder.decode(body.subarray(2, from));
  if (body[0] === BYTES_DATA) return { name, data: body.slice(from) };
  if (body[0] !== JSON_DATA) return { name, data: undefined };
  try {
    return { name, data: JSON.parse(decoder.decode(body.subarray(from))) };
  } catch {
    throw new RangeError("wire message is not JSON");
  }
}

const wide = (n: number): number => (n < 128 ? 1 : n < 16384 ? 2 : n < 2097152 ? 3 : 4);

export function sameCuts(a: readonly Cut[], b: readonly Cut[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x?.item.letter !== y?.item.letter || x?.from !== y?.from || x?.to !== y?.to || x?.bulk !== y?.bulk) return false;
  }
  return true;
}

export function writeCuts(w: Writer, cuts: readonly Cut[]): void {
  for (const { item, bulk, from, to } of cuts) {
    const { body } = item.letter;
    const first = from === 0;
    const last = to === body.length;
    w.u8((bulk ? BULK : 0) | (first ? FIRST : 0) | (last ? LAST : 0));
    w.varint(to - from);
    if (first && !last) w.varint(body.length);
    w.bytes(body.subarray(from, to));
  }
}

export function writeAck(w: Writer, ack: Ack): void {
  w.varint(ack.next);
  w.varint(ack.bits);
  w.varint(ack.top);
}

export function readAck(r: Reader): Ack {
  return { next: r.varint(), bits: r.varint(), top: r.varint() };
}

export class Sender {
  waiting = 0;
  flight: Packet[] = [];
  lastAt = Number.NEGATIVE_INFINITY;
  missed = 0;
  private readonly lanes: [Lane, Lane] = [
    { items: [], head: 0, at: 0 },
    { items: [], head: 0, at: 0 },
  ];
  private seq = 0;
  private order = 0;
  private inflight = 0;
  private window: number;
  private slow = Number.POSITIVE_INFINITY;
  private recover = 0;
  private movedAt = 0;
  private trip = 0;
  private vary = 0;
  private backoff = 1;
  private best = Number.POSITIVE_INFINITY;
  private last = 0;

  constructor(private readonly pace: Pace) {
    this.window = pace.first;
  }

  get queued(): boolean {
    return this.lanes.some((lane) => lane.head < lane.items.length);
  }

  get busy(): boolean {
    return this.flight.length > 0 || this.queued;
  }

  push(letter: Letter, bulk: boolean, done: Item["done"]): void {
    this.lanes[bulk ? 1 : 0].items.push({ letter, left: letter.body.length, done });
    this.waiting += letter.body.length + ITEM_COST;
  }

  peek(room: number): Plan | null {
    const oldest = this.flight[0];
    if (oldest && this.seq - oldest.seq >= FLIGHT) return null;
    const cuts: Cut[] = [];
    let size = 0;
    let full = false;
    for (let l = 0; l < 2 && !full; l++) {
      const lane = this.lanes[l === 1 ? 1 : 0];
      let at = lane.at;
      for (let i = lane.head; i < lane.items.length && !full && cuts.length < this.pace.cuts; i++, at = 0) {
        const item = lane.items[i];
        if (!item) break;
        const left = item.letter.body.length - at;
        const free = room - size - CUT_HEAD;
        if (free < left && (free < SLIVER || cuts.length > 0 && free < SLIVER * 2)) {
          full = true;
          break;
        }
        const took = Math.min(left, free);
        const whole = took === item.letter.body.length;
        cuts.push({ item, bulk: l === 1, from: at, to: at + took });
        size += took + 1 + wide(took) + (at === 0 && !whole ? wide(item.letter.body.length) : 0);
        full = took < left;
      }
    }
    if (cuts.length === 0) return null;
    if (this.flight.length > 0 && this.inflight + size > this.window) return null;
    return { cuts, size };
  }

  commit(plan: Plan, now: number): Packet {
    for (const { item, bulk, to } of plan.cuts) {
      const lane = this.lanes[bulk ? 1 : 0];
      if (to < item.letter.body.length) {
        lane.at = to;
        continue;
      }
      lane.at = 0;
      lane.items[lane.head++] = undefined;
      if (lane.head === lane.items.length || (lane.head >= 256 && lane.head * 2 >= lane.items.length)) {
        lane.items.splice(0, lane.head);
        lane.head = 0;
      }
    }
    if (this.flight.length === 0) this.movedAt = now;
    const packet: Packet = { ...plan, seq: this.seq++, order: ++this.order, at: now, lost: false, got: false };
    this.flight.push(packet);
    this.inflight += plan.size;
    this.lastAt = now;
    return packet;
  }

  lost(): Packet | null {
    return this.flight.find((p) => p.lost) ?? null;
  }

  resent(packet: Packet, now: number): void {
    packet.lost = false;
    packet.order = ++this.order;
    packet.at = now;
    this.lastAt = now;
  }

  get nextOrder(): number {
    return this.order + 1;
  }

  get nextSeq(): number {
    return this.seq;
  }

  check(now: number): void {
    const oldest = this.flight[0];
    if (!oldest || this.flight.some((p) => p.lost)) return;
    if (now < this.dueAt()) return;
    oldest.lost = true;
    this.missed++;
    this.movedAt = now;
    this.backoff = Math.min(BACKOFF_MAX, this.backoff * 2);
    this.window = Math.max(this.pace.least, Math.min(this.window, this.pace.first / 2));
  }

  dueAt(): number {
    if (this.flight.length === 0) return Number.POSITIVE_INFINITY;
    const rto = this.trip ? Math.min(RTO_MAX, Math.max(RTO_MIN, this.trip + 4 * this.vary + 2 * FLUSH_MS)) : RTO_FIRST;
    return Math.max(this.movedAt, this.lastAt) + Math.min(RTO_MAX, rto * this.backoff);
  }

  hurry(): void {
    this.backoff = 1;
    const oldest = this.flight[0];
    if (oldest) oldest.lost = true;
  }

  acked(ack: Ack, now: number): void {
    if (ack.next > this.seq || ack.top > this.order) throw new RangeError("wire ack for a packet that was never sent");
    let got = 0;
    let kept = 0;
    const arrived: Packet[] = [];
    const crowded = this.inflight * 2 >= this.window;
    for (const p of this.flight) {
      const bit = p.seq - ack.next - 1;
      if (p.order === ack.top) this.timed(now - p.at);
      const here = p.got || p.seq < ack.next || (bit >= 0 && bit < 32 && ((ack.bits >>> bit) & 1) === 1);
      if (here && !p.got) {
        p.got = true;
        p.lost = false;
        got += p.size;
      }
      if (p.seq < ack.next) arrived.push(p);
      else {
        if (!here && !p.lost && p.order < ack.top) {
          p.lost = true;
          this.shrink(p.order, 0.7);
        }
        this.flight[kept++] = p;
      }
    }
    this.flight.length = kept;
    if (got === 0 && arrived.length === 0) return;
    this.inflight -= got;
    this.movedAt = now;
    this.backoff = 1;
    this.missed = 0;
    if (this.last > this.best + BLOAT_MS) this.shrink(ack.top, 0.85);
    else if (crowded) this.window = Math.min(this.pace.most, this.window + (this.window < this.slow ? got : (this.pace.least * got) / this.window));
    for (const p of arrived) this.settle(p);
  }

  drop(): void {
    const left = new Set<Item>();
    for (const p of this.flight) for (const { item } of p.cuts) left.add(item);
    for (const lane of this.lanes) for (let i = lane.head; i < lane.items.length; i++) {
      const item = lane.items[i];
      if (item) left.add(item);
    }
    this.flight = [];
    for (const lane of this.lanes) {
      lane.items = [];
      lane.head = lane.at = 0;
    }
    this.waiting = this.inflight = 0;
    for (const item of left) item.done?.(false);
  }

  private settle(p: Packet): void {
    for (const { item, from, to } of p.cuts) {
      item.left -= to - from;
      this.waiting -= to - from;
      if (item.left > 0) continue;
      this.waiting -= ITEM_COST;
      item.done?.(true);
    }
  }

  private shrink(order: number, by: number): void {
    if (order <= this.recover) return;
    this.recover = this.order;
    this.window = this.slow = Math.max(this.pace.least, this.window * by);
  }

  private timed(ms: number): void {
    const trip = Math.max(1, ms);
    this.last = trip;
    this.best = Math.min(trip, this.best + 1);
    if (!this.trip) {
      this.trip = trip;
      this.vary = trip / 2;
      return;
    }
    this.vary += (Math.abs(trip - this.trip) - this.vary) / 4;
    this.trip += (trip - this.trip) / 8;
  }
}

export class Receiver {
  owed = 0;
  owedAt = 0;
  urgent = false;
  private next = 0;
  private top = 0;
  private readonly early = new Map<number, Uint8Array>();
  private readonly partial: [Partial | null, Partial | null] = [null, null];

  constructor(
    private readonly max: number,
    private readonly cuts: number,
    private readonly hear: (name: string, data: unknown) => void,
  ) {}

  take(seq: number, order: number, r: Reader, now: number): void {
    if (seq >= this.next + AHEAD) return;
    this.top = Math.max(this.top, order);
    if (this.owed++ === 0) this.owedAt = now;
    if (seq !== this.next) {
      this.urgent = true;
      if (seq > this.next && !this.early.has(seq)) this.early.set(seq, r.bytes(r.left()).slice());
      return;
    }
    if (this.early.size > 0) this.urgent = true;
    this.next++;
    this.chunks(r);
    for (let held = this.early.get(this.next); held; held = this.early.get(this.next)) {
      this.early.delete(this.next++);
      this.chunks(new Reader(held));
    }
  }

  ack(): Ack {
    let bits = 0;
    for (const seq of this.early.keys()) {
      const bit = seq - this.next - 1;
      if (bit >= 0 && bit < 32) bits |= 1 << bit;
    }
    return { next: this.next, bits: bits >>> 0, top: this.top };
  }

  answered(): void {
    this.owed = 0;
    this.urgent = false;
  }

  private chunks(r: Reader): void {
    for (let i = 0; r.left() > 0; i++) {
      if (i >= this.cuts) throw new RangeError("wire packet has too many messages");
      const flags = r.u8();
      const n = r.varint();
      const l = flags & BULK ? 1 : 0;
      if (flags & FIRST) {
        const total = flags & LAST ? n : r.varint();
        if (this.partial[l] || total > this.max + NAME_MAX + 2 || n > total) throw new RangeError("wire message is out of place");
        if (flags & LAST) {
          this.tell(r.bytes(n));
          continue;
        }
        this.partial[l] = { body: new Uint8Array(total), got: 0 };
      }
      const part = this.partial[l];
      const bytes = r.bytes(n);
      if (!part || part.got + n > part.body.length) throw new RangeError("wire message is out of place");
      part.body.set(bytes, part.got);
      part.got += n;
      if (!(flags & LAST)) continue;
      if (part.got !== part.body.length) throw new RangeError("wire message is out of place");
      this.partial[l] = null;
      this.tell(part.body);
    }
  }

  private tell(body: Uint8Array): void {
    const { name, data } = read(body);
    this.hear(name, data);
  }
}

export function head(w: Writer, kind: number): Writer {
  w.reset();
  w.u8(MAGIC);
  w.u8(MARK);
  w.u8(kind);
  return w;
}

export const isWire = (data: Uint8Array): boolean => data.length >= HEAD && data[0] === MAGIC && data[1] === MARK;

export function ownFrame(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(HEAD + data.length);
  out.set([MAGIC, MARK, DOWN_OWN]);
  out.set(data, HEAD);
  return out;
}

const DIGITS = "ABCDEFGHIJKLMNOQRSTUVWXYZabcdefghijklmnoqrstuvwxyz0123456789-_!*";
const VALUES = new Uint8Array(128).fill(255);
for (let i = 0; i < DIGITS.length; i++) VALUES[DIGITS.charCodeAt(i)] = i;

export function toText(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i;
    const v = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += (DIGITS[v >> 18] ?? "") + (DIGITS[(v >> 12) & 63] ?? "");
    if (left > 1) out += DIGITS[(v >> 6) & 63] ?? "";
    if (left > 2) out += DIGITS[v & 63] ?? "";
  }
  return out;
}

export function fromText(text: string): Uint8Array | null {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let n = 0;
  let v = 0;
  let bits = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    const digit = code < 128 ? (VALUES[code] ?? 255) : 255;
    if (digit === 255) return null;
    v = ((v << 6) | digit) & 0xffffff;
    bits += 6;
    if (bits < 8) continue;
    bits -= 8;
    out[n++] = (v >> bits) & 255;
  }
  return out;
}
