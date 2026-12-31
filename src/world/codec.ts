export const UP_COMMANDS = 1;
export const UP_REPORT = 2;
export const UP_ASK = 3;
export const UP_BYTES = 4;
export const UP_PIECES = 5;
export const UP_DELTAS = 6;

export const SYNC_SET = 128;

export const DOWN_DELTA = 11;
export const DOWN_SYNC = 12;
export const DOWN_FIX = 13;
export const DOWN_BYTES = 14;
export const DOWN_PART = 15;

export const S_SMALL = 1;
export const S_FAR = 2;
export const S_REC = 3;
export const S_ADD = 4;
export const S_DEL = 5;
export const S_DATA = 6;
export const S_AFTER = 7;
export const S_WHO = 8;
export const S_PACE = 9;
export const S_OWN = 10;

export const R_SMALL = 1;
export const R_FAR = 2;
export const R_FIELDS = 4;
export const R_CUES = 8;
export const R_PARENT = 16;
export const R_ABOUT = 32;

export const U_PARENT = 1;
export const U_CUES = 2;
export const U_HEARD = 4;

export const A_OWNER = 1;
export const A_ZONE = 2;
export const A_PARENT = 4;
export const A_BY = 8;

export const O_OWNER = 1;
export const O_LINE = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function before(delta: Uint8Array): number {
  return delta[4] === S_AFTER ? (delta[6] ?? 0) : ((delta[1] ?? 0) - 1) & 255;
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function heardOf(heard: number, gen: number): boolean {
  return heard >= 0 && (heard - gen) >>> 0 < 0x80000000;
}

export function writeKeys(w: Writer, keys: Iterable<number>, size: number): void {
  const at = w.mark();
  for (let i = 0; i < size; i += 8) w.u8(0);
  for (const key of keys) w.patch8(at + (key >> 3), (w.buf[at + (key >> 3)] ?? 0) | (1 << (key & 7)));
}

export function readKeys(r: Reader, size: number): Set<number> {
  const out = new Set<number>();
  for (let i = 0; i < size; i += 8) {
    const bits = r.u8();
    for (let b = 0; b < 8; b++) if (bits & (1 << b)) out.add(i + b);
  }
  return out;
}

export class Writer {
  buf: Uint8Array;
  view: DataView;
  n = 0;

  constructor(size = 256) {
    this.buf = new Uint8Array(size);
    this.view = new DataView(this.buf.buffer);
  }

  reset(): this {
    this.n = 0;
    return this;
  }

  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.n + k) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.n));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.room(1);
    this.buf[this.n++] = v & 255;
  }

  i8(v: number): void {
    this.room(1);
    this.view.setInt8(this.n, v);
    this.n += 1;
  }

  u16(v: number): void {
    this.room(2);
    this.view.setUint16(this.n, v & 0xffff);
    this.n += 2;
  }

  i16(v: number): void {
    this.room(2);
    this.view.setInt16(this.n, v);
    this.n += 2;
  }

  u32(v: number): void {
    this.room(4);
    this.view.setUint32(this.n, v >>> 0);
    this.n += 4;
  }

  f32(v: number): void {
    this.room(4);
    this.view.setFloat32(this.n, v);
    this.n += 4;
  }

  i32(v: number): void {
    this.room(4);
    this.view.setInt32(this.n, v);
    this.n += 4;
  }

  varint(v: number): void {
    let x = v >>> 0;
    while (x >= 128) {
      this.u8((x & 127) | 128);
      x >>>= 7;
    }
    this.u8(x);
  }

  id(v: number): void {
    if (v < 128) this.u8(v);
    else {
      this.u8(128 | ((v >> 8) & 127));
      this.u8(v & 255);
    }
  }

  bytes(b: Uint8Array): void {
    this.room(b.length);
    this.buf.set(b, this.n);
    this.n += b.length;
  }

  copy(from: Writer, at: number, len: number): void {
    this.room(len);
    const { buf } = this;
    const src = from.buf;
    let n = this.n;
    if (len > 48) buf.set(src.subarray(at, at + len), n);
    else for (let i = at; i < at + len; i++) buf[n++] = src[i] ?? 0;
    this.n += len;
  }

  str(s: string): void {
    const b = encoder.encode(s);
    this.varint(b.length);
    this.bytes(b);
  }

  mark(): number {
    return this.n;
  }

  patch8(at: number, v: number): void {
    this.buf[at] = v & 255;
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.n);
  }
}

export class Reader {
  private readonly view: DataView;
  n = 0;

  constructor(readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  left(): number {
    return this.buf.length - this.n;
  }

  private need(k: number): void {
    if (this.n + k > this.buf.length) throw new RangeError("world frame ends early");
  }

  u8(): number {
    this.need(1);
    return this.view.getUint8(this.n++);
  }

  i8(): number {
    this.need(1);
    return this.view.getInt8(this.n++);
  }

  u16(): number {
    this.need(2);
    const v = this.view.getUint16(this.n);
    this.n += 2;
    return v;
  }

  i16(): number {
    this.need(2);
    const v = this.view.getInt16(this.n);
    this.n += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.view.getUint32(this.n);
    this.n += 4;
    return v;
  }

  f32(): number {
    this.need(4);
    const v = this.view.getFloat32(this.n);
    this.n += 4;
    return v;
  }

  i32(): number {
    this.need(4);
    const v = this.view.getInt32(this.n);
    this.n += 4;
    return v;
  }

  varint(): number {
    let v = 0;
    let shift = 0;
    for (;;) {
      const b = this.u8();
      v += (b & 127) * 2 ** shift;
      if (b < 128) return v;
      shift += 7;
      if (shift > 28) throw new RangeError("world varint too long");
    }
  }

  id(): number {
    const a = this.u8();
    if (a < 128) return a;
    return ((a & 127) << 8) | this.u8();
  }

  bytes(k: number): Uint8Array {
    this.need(k);
    const b = this.buf.subarray(this.n, this.n + k);
    this.n += k;
    return b;
  }

  str(): string {
    const k = this.varint();
    return decoder.decode(this.bytes(k));
  }
}

export function unwrap16(v: number, ref: number): number {
  let d = (v - ref) & 0xffff;
  if (d >= 0x8000) d -= 0x10000;
  return ref + d;
}

export function unwrap8(v: number, ref: number): number {
  let d = (v - ref) & 0xff;
  if (d >= 0x80) d -= 0x100;
  return ref + d;
}

export function bytesOf(data: Uint8Array | ArrayBuffer): Uint8Array {
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export function chunk(payload: Uint8Array, max: number, set: number): Uint8Array[] {
  if (payload.length <= max) return [payload];
  const room = Math.max(1, max - 4);
  const count = Math.ceil(payload.length / room);
  if (count > 255) return [];
  const out: Uint8Array[] = [];
  for (let i = 0; i < count; i++) {
    const part = payload.subarray(i * room, Math.min(payload.length, (i + 1) * room));
    const frame = new Uint8Array(part.length + 4);
    frame[0] = DOWN_PART;
    frame[1] = set & 255;
    frame[2] = i;
    frame[3] = count;
    frame.set(part, 4);
    out.push(frame);
  }
  return out;
}

export class Parts {
  private set = -1;
  private count = 0;
  private got = 0;
  private parts: (Uint8Array | null)[] = [];

  private done = -1;

  constructor(private readonly once = false) {}

  clear(): void {
    this.drop();
    this.done = -1;
  }

  drop(): void {
    this.set = -1;
    this.count = 0;
    this.parts = [];
  }

  missing(): { set: number; count: number; pieces: number[] } | null {
    if (this.set < 0) return null;
    return { set: this.set, count: this.count, pieces: this.parts.flatMap((p, i) => (p ? [] : [i])) };
  }

  add(frame: Uint8Array): Uint8Array | null {
    if (frame.length < 4) return null;
    const set = frame[1] ?? 0;
    if (this.once && set === this.done) return null;
    const index = frame[2] ?? 0;
    const count = frame[3] ?? 0;
    if (set !== this.set || count !== this.count) {
      this.set = set;
      this.count = count;
      this.got = 0;
      this.parts = new Array<Uint8Array | null>(count).fill(null);
    }
    if (index >= count || this.parts[index]) return null;
    this.parts[index] = frame.slice(4);
    this.got++;
    if (this.got < count) return null;
    let size = 0;
    for (const p of this.parts) size += p ? p.length : 0;
    const out = new Uint8Array(size);
    let at = 0;
    for (const p of this.parts) {
      if (!p) continue;
      out.set(p, at);
      at += p.length;
    }
    this.drop();
    this.done = set;
    return out;
  }
}

export function fnv(text: string, seed = 0x811c9dc5): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
