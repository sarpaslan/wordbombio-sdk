import { Writer } from "./codec.js";
import { Trail } from "./trail.js";

export const PACES = [1, 2, 4, 8] as const;
export const LOOK_TURNS = 3;
export const RANK_TURNS = 8;
export const SLOWEST_MS = 400;
export const C_NONE = 0;
export const C_SMALL = 1;
export const C_FAR = 2;
export const C_REC = 3;
export const PARTS = 6;
const CELL = 0.6;
const BUCKETS = 32;
const HEAT = Array.from({ length: 65 }, (_, i) => 0.8 ** i);
const FULL = 1.05;
const ROOMY = 0.85;

export const paceIndex = (n: number): number => (n === 1 ? 0 : n === 2 ? 1 : n === 4 ? 2 : 3);

export class Tier {
  users = 0;
  ready = false;
  readonly q = new Int32Array(3);
  readonly f: Float64Array;
  parent = 0;

  constructor(readonly trail: Trail) {
    this.f = new Float64Array(trail.nf);
  }
}

export class Out {
  cell = Number.NaN;
  slot = 0;
  x = 0;
  y = 0;
  z = 0;
  watch = 0;
  epoch = 0;
  hands = 0;
  mark = 0;
  turn = 0;
  urgent = 0;
  changed = 0;
  size = 9;
  row = 0;
  rowTurn = 0;
  readonly tiers: (Tier | null)[] = [null, null, null, null];
  live = 0;
  private heat = 0;
  private heatAt = 0;

  warm(turn: number): void {
    this.heat = this.warmth(turn) + 0.2;
    this.heatAt = turn;
  }

  warmth(turn: number): number {
    return this.heat * (HEAT[turn - this.heatAt] ?? 0);
  }
}

export class Sheet {
  rows = 0;
  at = new Int32Array(0);
  len = new Int32Array(0);
  type = new Uint8Array(0);
  items = new Uint8Array(0);
  q = new Int32Array(0);
  f = new Float64Array(0);
  private cap = 0;

  constructor(readonly nf: number) {}

  add(): number {
    if (this.rows === this.cap) this.grow();
    const row = this.rows++;
    this.len.fill(-1, row * PARTS, row * PARTS + PARTS);
    return row;
  }

  private grow(): void {
    this.cap = Math.max(256, this.cap * 2);
    const { at, len, type, items, q, f, cap } = this;
    (this.at = new Int32Array(cap * PARTS)).set(at);
    (this.len = new Int32Array(cap * PARTS)).set(len);
    (this.type = new Uint8Array(cap * PARTS)).set(type);
    (this.items = new Uint8Array(cap * PARTS)).set(items);
    (this.q = new Int32Array(cap * 3)).set(q);
    (this.f = new Float64Array(cap * this.nf)).set(f);
  }
}

export class Grid<T extends { out: Out }> {
  private readonly cells = new Map<number, T[]>();
  private readonly size: number;

  constructor(reach: number, private readonly flat: boolean) {
    this.size = reach * CELL;
  }

  put(e: T, x: number, y: number, z: number): void {
    const o = e.out;
    o.x = x;
    o.y = y;
    o.z = z;
    const key = this.key(Math.floor(x / this.size), Math.floor((this.flat ? y : z) / this.size));
    if (o.cell === key) return;
    this.drop(e);
    const cell = this.cells.get(key);
    o.cell = key;
    o.slot = cell ? cell.length : 0;
    if (cell) cell.push(e);
    else this.cells.set(key, [e]);
  }

  drop(e: T): void {
    const o = e.out;
    const cell = this.cells.get(o.cell);
    if (!cell) return;
    const last = cell.pop();
    if (last && last !== e) {
      cell[o.slot] = last;
      last.out.slot = o.slot;
    } else if (cell.length === 0) this.cells.delete(o.cell);
    o.cell = Number.NaN;
  }

  around(x: number, y: number, z: number, reach: number, found: T[]): void {
    const b = this.flat ? y : z;
    const { size } = this;
    const x1 = Math.floor((x + reach) / size);
    const b0 = Math.floor((b - reach) / size);
    const b1 = Math.floor((b + reach) / size);
    for (let i = Math.floor((x - reach) / size); i <= x1; i++) {
      for (let j = b0; j <= b1; j++) {
        const cell = this.cells.get(this.key(i, j));
        if (cell) for (const e of cell) found.push(e);
      }
    }
  }

  private key(a: number, b: number): number {
    return ((a + 0x8000) & 0xffff) * 0x10000 + ((b + 0x8000) & 0xffff);
  }
}

export interface Track<T, F = unknown> {
  readonly e: T;
  face: F | null;
  epoch: number;
  hands: number;
  n: number;
  want: number;
  told: number;
  toldAt: number;
  before: number;
  at: number;
  since: number;
  past: Trail | null;
  mark: number;
  d2: number;
  fixed: boolean;
  gone: boolean;
  lost: number;
  upto: number;
}

export function track<T extends { out: Out }, F>(e: T, d2: number, fixed: boolean, face: F | null): Track<T, F> {
  return { e, face, epoch: e.out.epoch, hands: e.out.hands, n: 1, want: 1, told: 1, toldAt: Number.NEGATIVE_INFINITY, before: 1, at: 0, since: Number.NEGATIVE_INFINITY, past: null, mark: 0, d2, fixed, gone: false, lost: -1, upto: 0 };
}

export interface Change<T, F> {
  t: Track<T, F>;
  n: number;
  from: Trail | null;
  upto: number;
  sample: boolean;
  line: boolean;
}

export interface Coming<T> {
  e: T;
  d2: number;
  fixed: boolean;
}

export class Viewer<T extends { id: number; out: Out }, F> {
  readonly tracks = new Map<number, Track<T, F>>();
  list: Track<T, F>[] = [];
  coming: Coming<T>[] = [];
  readonly people = new Map<F, { count: number; version: number }>();
  x = Number.NaN;
  y = 0;
  z = 0;
  whole = true;
  stale = -1;
  staleAt = 0;
  data = -1;
  gap = 0;
  frame = 0;
  level = BUCKETS;
  private readonly sums = new Float64Array(BUCKETS);

  constructor(readonly n: number) {}

  add(t: Track<T, F>): void {
    this.tracks.set(t.e.id, t);
    this.list.push(t);
    t.e.out.watch++;
  }

  clear(): void {
    for (const t of this.list) this.release(t);
    this.tracks.clear();
    this.list = [];
    this.people.clear();
  }

  sweep(): void {
    let k = 0;
    for (const t of this.list) {
      if (t.gone) this.release(t);
      else this.list[k++] = t;
    }
    this.list.length = k;
  }

  switch(t: Track<T, F>, n: number): void {
    t.n = n;
    if (n === 1) return;
    const tier = t.e.out.tiers[paceIndex(n)];
    if (tier) tier.users++;
  }

  private release(t: Track<T, F>): void {
    leaveTier(t.e.out, t.n);
    t.e.out.watch--;
    if (this.tracks.get(t.e.id) === t) this.tracks.delete(t.e.id);
  }

  rank(turn: number, most: number, slowest: number, factor: (t: Track<T>) => number): void {
    const { sums } = this;
    sums.fill(0);
    let base = 0;
    for (const t of this.list) {
      const o = t.e.out;
      const cost = o.warmth(turn) * o.size;
      const f = t.fixed ? Number.POSITIVE_INFINITY : factor(t);
      if (f === Number.POSITIVE_INFINITY) {
        base += cost;
        t.mark = -1;
        continue;
      }
      const k = Math.max(0, Math.min(BUCKETS - 1, Math.round(2 * Math.log2(Math.sqrt(t.d2) / Math.max(f, 1e-3) + 1))));
      t.mark = -2 - k;
      sums[k] = (sums[k] ?? 0) + cost;
    }
    let level = this.level;
    const cost = (at: number): number => {
      let sum = base;
      for (let k = 0; k < BUCKETS; k++) sum += (sums[k] ?? 0) / paceOf(k, at, slowest);
      return sum;
    };
    while (level > -6 && cost(level) > most * FULL) level--;
    while (level < BUCKETS && cost(level + 1) <= most * ROOMY) level++;
    this.level = level;
    for (const t of this.list) {
      const k = -2 - t.mark;
      let want = t.mark === -1 ? 1 : paceOf(k, level, slowest);
      if (want > t.n) want = paceOf(k - 1, level, slowest) > t.n ? Math.min(want, t.n * 2) : t.n;
      t.mark = 0;
      if (want === t.want) continue;
      t.want = want;
      t.at = want > t.n ? turn + 2 * want : turn;
    }
  }
}

function paceOf(bucket: number, level: number, slowest: number): number {
  const n = bucket <= level ? 1 : bucket <= level + 2 ? 2 : bucket <= level + 4 ? 4 : 8;
  return Math.min(n, slowest);
}

export function leaveTier(o: Out, n: number): void {
  if (n === 1) return;
  const i = paceIndex(n);
  const tier = o.tiers[i];
  if (!tier || --tier.users > 0) return;
  o.tiers[i] = null;
  o.live--;
}

export class Crowd<T extends { id: number; out: Out }, F> {
  turn = 0;
  marks = 0;
  stirred = 0;
  bytes = 0;
  load = 0;
  readonly arena = new Writer(65_536);
  readonly small = new Writer(4096);
  readonly far = new Writer(4096);
  readonly rec = new Writer(4096);
  readonly work: T[] = [];
  readonly lag = new Set<T>();
  readonly riders = new Set<T>();
  readonly found: T[] = [];
  fresh: T[] = [];
  warm: T[] = [];
  readonly changes: Change<T, F>[] = [];
  viewers = 0;

  readonly sheet: Sheet;

  constructor(readonly grid: Grid<T>, nf: number) {
    this.sheet = new Sheet(nf);
  }

  get due(): boolean {
    return this.lag.size > 0 || this.turn < this.stirred + LOOK_TURNS;
  }
}

export function slowestPace(gapMs: number): number {
  let n = 1;
  while (n < 8 && n * 2 * gapMs <= SLOWEST_MS + 1) n *= 2;
  return n;
}
