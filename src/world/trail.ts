export const READ_WINDOW = 8;
const REST_TICKS = 127;

const HOP_MS = 300;
const HOP_ROOM = 1.25;

export function span3(x: number, y: number, z: number): number {
  return Math.sqrt(x * x + y * y + z * z);
}

export interface Hop {
  tick: number;
  ms: number;
  most: number;
  rest: number;
  room: number;
}

export function makeHop(speed: number, stepMs: number, rate: number, unit: number): Hop {
  const ms = (speed * HOP_ROOM) / 1000;
  return { tick: ms * stepMs, ms, most: ms * Math.max(HOP_MS, 2500 / rate), rest: (ms * 2500) / rate, room: 4 * unit };
}

export function hopped(hop: Hop, moving: number, dx: number, dy: number, dz: number): boolean {
  const far = Math.min(moving, hop.most) + hop.room;
  return dx * dx + dy * dy + dz * dz > far * far;
}

export class Trail {
  n = 0;
  readonly width: number;
  private readonly wrap: number;
  private readonly step: number;
  private head = 0;
  private data: Float64Array | null = null;
  private starts: Uint8Array | null = null;
  private turning = false;

  constructor(cap: number, readonly nf: number) {
    this.wrap = 2 ** Math.ceil(Math.log2(cap)) - 1;
    this.width = 4 + nf;
    this.step = this.width + 2;
  }

  get cap(): number {
    return this.wrap + 1;
  }

  clear(): void {
    this.n = 0;
    this.turning = false;
  }

  turn(): void {
    this.turning = true;
    this.starts ??= new Uint8Array(this.wrap + 1);
  }

  private begins(i: number): boolean {
    return this.starts !== null && this.starts[(this.head + i) & this.wrap] === 1;
  }

  private lineOf(k: number, lo: number): number {
    if (this.starts) for (let i = k; i > lo; i--) if (this.begins(i)) return i;
    return lo;
  }

  start(seen: number): number {
    const k = this.newestAt(seen);
    const i = k < 0 ? 0 : this.lineOf(k, 0);
    return k >= 0 && this.begins(i) ? this.stamp(i) : -Infinity;
  }

  line(most: number): number {
    return this.lineOf(this.n - 1, Math.max(0, this.n - most));
  }

  private row(i: number): number {
    return ((this.head + i) & this.wrap) * this.step;
  }

  newestStamp(): number {
    return this.n > 0 ? this.stamp(this.n - 1) : -Infinity;
  }

  stamp(i: number): number {
    return this.data?.[this.row(i)] ?? 0;
  }

  frame(i: number): number {
    return this.data?.[this.row(i) + 1] ?? 0;
  }

  value(i: number, j: number): number {
    return this.data?.[this.row(i) + 2 + j] ?? 0;
  }

  push(stamp: number, frame: number, values: ArrayLike<number>): void {
    const o = this.next(stamp, frame);
    const data = this.data;
    if (data) for (let j = 0; j < this.width; j++) data[o + j] = values[j] ?? 0;
  }

  put(stamp: number, frame: number, q: Int32Array, qi: number, unit: number, f: Float64Array, fi: number, parent: number): void {
    const o = this.next(stamp, frame);
    const data = this.data;
    if (!data) return;
    data[o] = (q[qi] ?? 0) * unit;
    data[o + 1] = (q[qi + 1] ?? 0) * unit;
    data[o + 2] = (q[qi + 2] ?? 0) * unit;
    const { nf } = this;
    for (let j = 0; j < nf; j++) data[o + 3 + j] = f[fi + j] ?? 0;
    data[o + 3 + nf] = parent;
  }

  private next(stamp: number, frame: number): number {
    const data = (this.data ??= new Float64Array((this.wrap + 1) * this.step));
    if (this.n > 0 && !this.turning && stamp < this.newestStamp()) this.n = 0;
    if (this.n > this.wrap) {
      this.head = (this.head + 1) & this.wrap;
      this.n--;
    }
    if (this.starts) this.starts[(this.head + this.n) & this.wrap] = this.turning ? 1 : 0;
    this.turning = false;
    const o = this.row(this.n++);
    data[o] = stamp;
    data[o + 1] = frame;
    return o + 2;
  }

  newestAt(seen: number): number {
    for (let i = this.n - 1; i >= 0; i--) if (this.frame(i) <= seen) return i;
    return -1;
  }

  find(stamp: number, frame: number): number {
    for (let i = this.n - 1; i >= 0; i--) if (this.stamp(i) === stamp && this.frame(i) === frame) return i;
    return -1;
  }

  mark(seen: number, back: number): number {
    const k = this.newestAt(seen);
    return k < 0 ? -Infinity : this.stamp(k) - this.frame(k) + seen - back;
  }

  read(seen: number, back: number, out: Float64Array, hop: Hop | null): boolean {
    const k = this.newestAt(seen);
    const vals = this.data;
    if (k < 0 || !vals) return false;
    const lo = this.lineOf(k, Math.max(0, k - READ_WINDOW + 1));
    const m = this.stamp(k) - this.frame(k) + seen - back;
    const w = this.width;
    let a = k;
    let b = k;
    let f = 0;
    if (m <= this.stamp(lo)) {
      a = lo;
      b = lo;
    } else if (m < this.stamp(k)) {
      let i = lo;
      while (i < k && this.stamp(i + 1) <= m) i++;
      a = i;
      b = i + 1;
      const sb = this.stamp(b);
      const sa = Math.max(this.stamp(a), sb - REST_TICKS);
      f = sb > sa ? Math.max(0, (m - sa) / (sb - sa)) : 1;
    }
    const pj = w - 1;
    const ao = this.row(a) + 2;
    const bo = this.row(b) + 2;
    if (a !== b) {
      const dx = (vals[bo] ?? 0) - (vals[ao] ?? 0);
      const dy = (vals[bo + 1] ?? 0) - (vals[ao + 1] ?? 0);
      const dz = (vals[bo + 2] ?? 0) - (vals[ao + 2] ?? 0);
      if (vals[ao + pj] !== vals[bo + pj] || (hop && hopped(hop, hop.tick * (this.stamp(b) - this.stamp(a)), dx, dy, dz))) f = f === 1 ? 1 : 0;
    }
    for (let j = 0; j < 3; j++) {
      const va = vals[ao + j] ?? 0;
      const vb = vals[bo + j] ?? 0;
      out[j] = f === 0 ? va : f === 1 ? vb : va + (vb - va) * f;
    }
    const src = f === 1 ? bo : ao;
    for (let j = 3; j < w; j++) out[j] = vals[src + j] ?? 0;
    return true;
  }

  take(from: Trail, above: number, upto: number, most: number): void {
    const { data } = from;
    if (!data) return;
    let hi = from.n;
    while (hi > 0 && from.frame(hi - 1) > upto) hi--;
    let lo = hi;
    while (lo > 0 && hi - lo < most && from.frame(lo - 1) > above) lo--;
    for (let i = lo; i < hi; i++) {
      const row = from.row(i);
      if (from.begins(i)) this.turn();
      const o = this.next(data[row] ?? 0, data[row + 1] ?? 0);
      const into = this.data;
      if (into) for (let j = 0; j < this.width; j++) into[o + j] = data[row + 2 + j] ?? 0;
    }
  }

  reaches(seen: number, back: number, above: number): boolean {
    const k = this.newestAt(seen);
    if (k < 0) return false;
    const m = this.stamp(k) - this.frame(k) + seen - back;
    for (let i = k; i >= 0 && this.frame(i) > above; i--) if (this.stamp(i) <= m || this.begins(i)) return true;
    return false;
  }

  copy(i: number, out: Float64Array): void {
    for (let j = 0; j < this.width; j++) out[j] = this.value(i, j);
  }
}

export const GAP_MS = 600;
export const SPAN_MS = 200;
export const REACH = 1.5;
const LEAK_MS = 0.5;
const LATE_DECAY_MS = 4000;
const SLEW = 0.08;

export class Clock {
  offset = NaN;
  late = 0;
  private lateAt = 0;
  private last = -Infinity;

  saw(stampMs: number, local: number): number {
    if (stampMs === this.last) return 0;
    this.last = stampMs;
    const o = stampMs - local;
    this.offset = Number.isNaN(this.offset) ? o : Math.max(o, this.offset - LEAK_MS);
    const late = local + this.offset - stampMs;
    const decayed = this.late * Math.exp(-(local - this.lateAt) / LATE_DECAY_MS);
    this.late = Math.max(late, decayed);
    this.lateAt = local;
    return late;
  }

  reset(): void {
    this.offset = NaN;
    this.late = 0;
    this.last = -Infinity;
    this.shown = NaN;
  }

  private shown = NaN;
  private shownAt = 0;

  begin(offset: number, local: number): void {
    this.reset();
    this.offset = this.shown = offset;
    this.lateAt = this.shownAt = local;
  }

  draw(local: number, snap: number): number {
    if (Number.isNaN(this.offset)) return -Infinity;
    const dt = Math.max(0, local - this.shownAt);
    this.shownAt = local;
    if (Number.isNaN(this.shown) || Math.abs(this.offset - this.shown) > snap) this.shown = this.offset;
    else {
      const room = dt * SLEW;
      const d = this.offset - this.shown;
      this.shown += d > room ? room : d < -room ? -room : d;
    }
    return local + this.shown;
  }

  behind(): number {
    return Number.isNaN(this.offset) || Number.isNaN(this.shown) ? 0 : this.offset - this.shown;
  }

  now(local: number): number {
    return Number.isNaN(this.offset) ? -Infinity : local + this.offset;
  }
}

export class Draw {
  n = 0;
  x = 0;
  y = 0;
  z = 0;
  vx = 0;
  vy = 0;
  vz = 0;
  hop = -Infinity;
  held = false;
  private readonly cut = new Uint8Array(READ_WINDOW);
  private readonly t = new Float64Array(READ_WINDOW);
  private readonly d = new Float64Array(READ_WINDOW * 3);

  clear(): void {
    this.n = 0;
    this.hop = -Infinity;
  }

  private pending(): boolean {
    for (let i = 0; i < this.n; i++) if (this.cut[i] === 1 && (this.t[i] ?? 0) > this.hop) return true;
    return false;
  }

  shift(dx: number, dy: number, dz: number): void {
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      this.d[o] = (this.d[o] ?? 0) + dx;
      this.d[o + 1] = (this.d[o + 1] ?? 0) + dy;
      this.d[o + 2] = (this.d[o + 2] ?? 0) + dz;
    }
    this.x += dx;
    this.y += dy;
    this.z += dz;
  }

  newest(): number {
    return this.n > 0 ? (this.t[this.n - 1] ?? 0) : -Infinity;
  }

  oldest(): number {
    return this.n > 0 ? (this.t[0] ?? 0) : -Infinity;
  }

  far(x: number, y: number, z: number): number {
    const o = (this.n - 1) * 3;
    return this.n > 0 ? span3((this.d[o] ?? 0) - x, (this.d[o + 1] ?? 0) - y, (this.d[o + 2] ?? 0) - z) : 0;
  }

  meet(x: number, y: number, z: number, most: number, glide: Float64Array | null): void {
    const far = this.far(x, y, z);
    if (far === 0 || far > most) return;
    const o = (this.n - 1) * 3;
    const dx = x - (this.d[o] ?? 0);
    const dy = y - (this.d[o + 1] ?? 0);
    const dz = z - (this.d[o + 2] ?? 0);
    this.shift(dx, dy, dz);
    if (!glide) return;
    glide[0] = (glide[0] ?? 0) - dx;
    glide[1] = (glide[1] ?? 0) - dy;
    glide[2] = (glide[2] ?? 0) - dz;
  }

  ran(pace: number, x: number, y: number, z: number, onward: boolean): boolean {
    const a = this.n - 2;
    if (a < 0) return false;
    const o = a * 3;
    const d = this.d;
    const px = d[o + 3] ?? 0;
    const py = d[o + 4] ?? 0;
    const pz = d[o + 5] ?? 0;
    const dx = px - (d[o] ?? 0);
    const dy = py - (d[o + 1] ?? 0);
    const dz = pz - (d[o + 2] ?? 0);
    return span3(dx, dy, dz) > pace * ((this.t[a + 1] ?? 0) - (this.t[a] ?? 0)) && (!onward || dx * (x - px) + dy * (y - py) + dz * (z - pz) > 0);
  }

  add(tMs: number, x: number, y: number, z: number, restX: number, restY: number, restZ: number, hasRest: boolean, hop: Hop | null, since: number, walked: boolean, idle: boolean): void {
    const n = this.n;
    const last = n > 0 ? (this.t[n - 1] ?? 0) : -Infinity;
    if (tMs <= last && n > 0) {
      if (tMs < last) this.n = 0;
      else if (!idle) {
        const o = (n - 1) * 3;
        if (hop && hopped(hop, hop.rest, x - (this.d[o] ?? 0), y - (this.d[o + 1] ?? 0), z - (this.d[o + 2] ?? 0))) {
          this.cut[n - 1] = 1;
          if (this.hop >= last) this.hop = -Infinity;
        }
        this.d[o] = x;
        this.d[o + 1] = y;
        this.d[o + 2] = z;
        return;
      }
    }
    const rested = this.n === 0 || idle || tMs - last > GAP_MS;
    if (rested) {
      const cut = this.pending();
      let hx = x;
      let hy = y;
      let hz = z;
      if (this.n > 0) {
        const o = (this.n - 1) * 3;
        const px = this.d[o] ?? 0;
        const py = this.d[o + 1] ?? 0;
        const pz = this.d[o + 2] ?? 0;
        if (hop || walked || span3(px - x, py - y, pz - z) <= REACH * 4) {
          hx = px;
          hy = py;
          hz = pz;
        }
      } else if (hasRest && span3(restX - x, restY - y, restZ - z) <= REACH) {
        hx = restX;
        hy = restY;
        hz = restZ;
      }
      this.n = 0;
      this.push(tMs - SPAN_MS, hx, hy, hz, cut);
    }
    const o = (this.n - 1) * 3;
    const far = hop !== null && !walked && hopped(hop, Math.min(hop.ms * since, !rested ? hop.ms * (tMs - (this.t[this.n - 1] ?? 0)) : since < Infinity || tMs === last ? hop.rest : hop.most), x - (this.d[o] ?? 0), y - (this.d[o + 1] ?? 0), z - (this.d[o + 2] ?? 0));
    this.push(tMs, x, y, z, far);
  }

  private push(t: number, x: number, y: number, z: number, cut: boolean): void {
    if (this.n === READ_WINDOW) {
      this.t.copyWithin(0, 1);
      this.d.copyWithin(0, 3);
      this.cut.copyWithin(0, 1);
      this.n--;
    }
    const k = this.n++;
    const o = k * 3;
    this.t[k] = t;
    this.cut[k] = cut ? 1 : 0;
    this.d[o] = x;
    this.d[o + 1] = y;
    this.d[o + 2] = z;
  }

  read(at: number): void {
    const n = this.n;
    if (n === 0) return;
    const t = this.t;
    const d = this.d;
    let k = 0;
    while (k < n && (t[k] ?? 0) < at) k++;
    const b = Math.min(k, n - 1);
    const a = k > 0 && k < n ? k - 1 : b;
    const ta = t[a] ?? 0;
    const tb = t[b] ?? 0;
    const cut = a !== b && this.cut[b] === 1;
    this.held = cut;
    const f = a === b || cut || tb <= ta ? 0 : (at - ta) / (tb - ta);
    for (let i = 0; i <= a; i++) if (this.cut[i] === 1) this.hop = Math.max(this.hop, t[i] ?? 0);
    const ao = a * 3;
    const bo = b * 3;
    this.x = (d[ao] ?? 0) + ((d[bo] ?? 0) - (d[ao] ?? 0)) * f;
    this.y = (d[ao + 1] ?? 0) + ((d[bo + 1] ?? 0) - (d[ao + 1] ?? 0)) * f;
    this.z = (d[ao + 2] ?? 0) + ((d[bo + 2] ?? 0) - (d[ao + 2] ?? 0)) * f;
    if (a !== b && !cut && tb > ta) {
      const s = 1000 / (tb - ta);
      this.vx = ((d[bo] ?? 0) - (d[ao] ?? 0)) * s;
      this.vy = ((d[bo + 1] ?? 0) - (d[ao + 1] ?? 0)) * s;
      this.vz = ((d[bo + 2] ?? 0) - (d[ao + 2] ?? 0)) * s;
    } else {
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
    }
  }
}
