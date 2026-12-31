import { Bus } from "./bus.js";
import {
  A_BY,
  A_OWNER,
  A_PARENT,
  A_ZONE,
  bytesOf,
  DOWN_BYTES,
  DOWN_DELTA,
  DOWN_FIX,
  DOWN_PART,
  DOWN_SYNC,
  Parts,
  R_ABOUT,
  R_CUES,
  R_FAR,
  R_FIELDS,
  R_PARENT,
  R_SMALL,
  Reader,
  S_ADD,
  S_DATA,
  S_DEL,
  S_FAR,
  S_OWN,
  S_PACE,
  S_REC,
  S_SMALL,
  S_WHO,
  unwrap16,
  unwrap8,
  UP_ASK,
  UP_PIECES,
  UP_DELTAS,
  S_AFTER,
  before,
  writeKeys,
  SYNC_SET,
  UP_BYTES,
  UP_COMMANDS,
  heardOf,
  O_LINE,
  O_OWNER,
  U_CUES,
  U_HEARD,
  U_PARENT,
  UP_REPORT,
  readKeys,
  Writer,
} from "./codec.js";
import {
  addCue,
  adds,
  cueTarget,
  decodeInput,
  makeEnt,
  makeInput,
  int32,
  LATE_MS,
  makeSpec,
  neutral,
  numValue,
  loops,
  parentOf,
  quantField,
  positionOf,
  pending,
  refuseLoops,
  qpos,
  readExact as readKey,
  readField,
  readQ,
  readValues,
  RING,
  sameBytes,
  sameValues,
  settle,
  showValues,
  turnTo,
  untouched,
  writeExact as writeKey,
  writeField,
  writeQ,
  type About,
  type KindSpec,
  type Spec,
} from "./def.js";
import { InputState } from "./input.js";
import { atan2, KitState } from "./kit.js";
import { Clock, Draw, GAP_MS, hopped, REACH, READ_WINDOW, SPAN_MS, span3, Trail } from "./trail.js";
import type { ClientEvents, ClientPort, ClientStats, ClientWorld, Ent, Input, Point, SpawnInit, StepWorld, WorldDef, WorldEntity, WorldPerson } from "./types.js";

const MISMATCH = "this world's definition differs from the one the app runs: the game was updated, so reload it";

const CLIENT_TRAIL = 32;
const MAX_STEP_MS = 250;
const OWN_SMOOTH_MS = 110;
const REMOTE_SMOOTH_MS = 50;
const REMOTE_SNAP = 9;
const GLIDE_MS = 180;
const GLIDE_FAR = 6;
const GLIDE_REST = 0.001;
const HANDS_MS = 1000;
const HANDED = -1;
const ASK_MS = 1000;
const PIECE_MS = 200;
const PIECES_MS = 5000;
const OFFLINE_MS = 1000;
const CLAIM_MS = 1000;
const MARGIN_RATE = 0.05;
const MARGIN_GROW = 0.15;
const LAG_GROW = 0.35;
const LAG_RATE = 0.25;
const LATE_DECAY_MS = 10000;
const LATE_ROOM = 50;
const LATE_MOST = 300;
const DRY_MS = 150;
const CHASE = 2;
const CHASE_MS = 1000;
const STALL_SPAN_MS = 1700;
const MISS_SPAN_MS = 4000;
const STALL_ROOM = 1.25;
const STALL_PACE = 0.1;
const PACE_DECAY_MS = 4000;
const HUSH_MS = 150;
const HUSH_UP_MS = 250;
const HUSH_SHARE = 0.6;
const UPLOAD_SPAN = 64;
const CUE_KEEP = 256;
const SURE_MS = 1000;
const CUE_LATE_MS = 1500;
const CUE_SETTLE_MS = 250;

interface Held {
  c: number;
  place: boolean;
  bits: number;
  vals: Float64Array;
  parent: number | null;
  ackFrame: number;
  answer: { stamp: number; frame: number } | null;
  reading: boolean;
  placing: boolean;
  showing: boolean;
}

interface Owed {
  prev: number;
  gen: number;
  all: Set<number>;
  fresh: Set<number>;
}

interface CEnt {
  id: number;
  kind: KindSpec;
  owner: string | null;
  zone: number;
  parent: number | null;
  pred: boolean;
  out: WorldEntity;
  raw: Trail;
  draw: Draw;
  clock: Clock;
  refQ: Int32Array;
  fields: Float64Array;
  cues: { at: number; bits: number; got: number }[];
  held: Held[];
  fieldsAt: number;
  me: Ent | null;
  prev: Float64Array;
  err: Float64Array;
  glide: Float64Array;
  top: number;
  dry: boolean;
  walked: boolean;
  until: number;
  chase: boolean;
  shown: Float64Array;
  hasShown: boolean;
  on: number | null;
  source: number;
  rest: boolean;
  removeAt: number;
  goneIn: number;
  local: { c: number; byId: number; k: number; linked: number } | null;
  hidden: number;
  veiled: number;
  report: Float64Array | null;
  sureAt: number;
  fixGen: number;
  said: number;
  firstStamp: number;
  since: number;
  swap: boolean;
  turn: boolean;
  left: { on: number | null; tick: number; at: Point; slip: Point };
  under: number;
  ride: number;
  want: Point;
  pace: Point;
  calc: Ent | null;
  heard: number;
  drawn: number;
  stood: Point & { on: number | null };
  alone: boolean;
  moved: boolean;
  placing: boolean;
  lag: number;
  frames: number;
  framesWas: number;
  framesAt: number;
  wx: number;
  wy: number;
  wz: number;
  ve: ViewEntry | null;
  base: number | null;
  told: string | null;
  was: string | null;
  takenAt: number;
  guess: boolean;
  freedAt: number;
  yielded: boolean;
  gained: boolean;
  older: number[] | null;
  past: Float64Array | null;
}

interface Heard extends About<CEnt> {
  stamp: number;
}

interface Said extends About<CEnt> {
  c: number;
  sure: boolean;
}

interface ViewEntry {
  c: CEnt;
  view: Ent;
  orig: Float64Array;
  parent: number | null;
  at: number;
  serial: number;
  hand: boolean;
}

interface Call {
  me: Ent;
  self: CEnt;
  tick: number;
  seen: number;
  back: number;
  replay: boolean;
  serial: number;
  list: ViewEntry[];
  count: number;
  cues: number;
  about: About<CEnt>[];
  spawned: number;
  touched: boolean;
  moving: boolean;
  freed: CEnt[];
  data: unknown;
}

class Client<D> implements ClientWorld<D> {
  readonly spec: Spec;
  readonly input: InputState;
  readonly stats: ClientStats = { fixes: 0, corrections: 0, syncs: 0, asks: 0, uploads: 0, upBytes: 0, frames: 0, downBytes: 0 };
  private readonly bus = new Bus<ClientEvents>();
  private readonly kit: KitState;
  private readonly inputObj: Input;
  private readonly ents = new Map<number, CEnt>();
  private readonly waiting = new Set<CEnt>();
  private list: WorldEntity[] = [];
  private fresh: CEnt[] = [];
  private readonly faces = new Map<string, WorldPerson>();
  private readonly parting = new Set<string>();
  private placeId = -1;
  private listDirty = true;
  private own: CEnt[] = [];
  private readonly parts = new Parts();
  private readonly whole = new Parts(true);
  private late: Uint8Array[] = [];
  private lateFrom = Infinity;
  private hole = false;
  private syncTick = 0;
  private pieceAt = 0;
  private pieceGap = PIECE_MS;
  private readonly wclock = new Clock();
  private synced = false;
  private lastN = 0;
  private seen = -Infinity;
  private gen = 0;
  private readonly carried = new Set<CEnt>();
  private ack = -Infinity;
  private ct = -Infinity;
  private acc = 0;
  private paused = false;
  private lastNow = -1;
  private readonly ringTick: Float64Array;
  private readonly ringSeen: Float64Array;
  private readonly ringBack: Uint8Array;
  private readonly ringIn: Uint8Array;
  private readonly ringEff: Uint8Array;
  private readonly ringAt: Float64Array;
  private rtt = 0;
  private readonly scratch: Uint8Array;
  private readonly neutralBytes: Uint8Array;
  private lastCmd = -Infinity;
  private reads = false;
  private joined = false;
  private glideKeep = 1;
  private smooth = 0;
  private picture = -Infinity;
  private fieldLag = 0;
  private lastEffective = -Infinity;
  private lastNews = -Infinity;
  private unackedAt = Infinity;
  private lastSent = -Infinity;
  private lastUpAt = -Infinity;
  private lastClaimAt = -Infinity;
  private claimed = -Infinity;
  private claimFrom = -Infinity;
  private claimId = 0;
  private claimKey = 0;
  private claimDue = false;
  private lastReportAt = -Infinity;
  private readonly reportedAt = new WeakMap<CEnt, number>();
  private askAt = -Infinity;
  private frameAt = -Infinity;
  private offline = false;
  private appDown = false;
  private wantSync = false;
  private adrift = false;
  private missedAt = Infinity;
  private slowUntil = -Infinity;
  private everSynced = false;
  private lostLink = false;
  private marginMs: number;
  private lateMax = 0;
  private lateAt = 0;
  private frameTick = -Infinity;
  private gapMs: number;
  private readonly from = { x: 0, y: 0, z: 0 };
  private dataVersions: { tick: number; value: D | undefined }[] = [];
  private nextLocal = -1;
  private pendingCues: { c: number; bits: number; id: number }[] = [];
  private hostCues: { stamp: number; bits: number }[] = [];
  private saidCues: Said[] = [];
  private inbox: { at: number; data: Uint8Array }[] = [];
  private outbox: { at: number; data: Uint8Array }[] = [];
  private tokens: number;
  private tokensAt = 0;
  private call: Call | null = null;
  private callObj: Call | null = null;
  private serial = 0;
  private refusal: string | null = null;
  private readonly before: Float64Array;
  private readonly after: Float64Array;
  private readonly vals: Float64Array;
  private readonly pos = new Float64Array(3);
  private readonly gap: Point = { x: 0, y: 0, z: 0 };
  private readonly sw: StepWorld<unknown>;
  private warned = false;
  private refused = false;
  private disposed = false;
  private readonly failures = new Set<string>();
  private readonly me: string;
  private readonly lag: number;

  constructor(def: WorldDef<D>, private readonly port: ClientPort, opts: { lag?: number } = {}) {
    this.spec = makeSpec(def);
    this.kit = new KitState(this.spec);
    this.inputObj = makeInput(this.spec);
    this.input = new InputState(this.spec, () => this.port.now());
    this.input.onHide = () => this.hide();
    const size = this.spec.inputSize;
    this.ringTick = new Float64Array(RING).fill(-Infinity);
    this.ringSeen = new Float64Array(RING);
    this.ringBack = new Uint8Array(RING);
    this.ringIn = new Uint8Array(RING * Math.max(1, size));
    this.ringEff = new Uint8Array(RING);
    this.ringAt = new Float64Array(RING);
    this.scratch = new Uint8Array(Math.max(1, size));
    this.neutralBytes = new Uint8Array(Math.max(1, size));
    let width = 3;
    for (const k of this.spec.kinds) width = Math.max(width, k.size);
    this.before = new Float64Array(width);
    this.after = new Float64Array(width);
    this.vals = new Float64Array(width + 1);
    this.gapMs = 1000 / this.spec.rate;
    this.marginMs = this.baseMargin();
    this.me = port.me();
    this.lag = typeof opts.lag === "number" && opts.lag > 0 ? opts.lag : 0;
    this.tokens = this.limits().frames;
    this.sw = this.makeStepWorld();
  }

  private limits(): { frames: number; bytes: number } {
    const l = this.port.limits();
    return { frames: Math.max(1, l.frames || 30), bytes: Math.max(16, l.bytes || 128) };
  }

  private baseMargin(): number {
    return 1000 / this.spec.up + this.gapMs + 50;
  }

  get ready(): boolean {
    return this.synced;
  }

  get mismatch(): string | null {
    return this.refusal;
  }

  get reconnecting(): boolean {
    return this.lostLink;
  }

  link(online: boolean): void {
    if (this.disposed) return;
    this.parts.clear();
    this.whole.clear();
    this.forget();
    if (!online) {
      this.appDown = true;
      this.adrift = true;
      this.offline = true;
      this.lose();
      return;
    }
    this.appDown = false;
    this.refused = false;
    this.wantSync = true;
    this.askAt = -Infinity;
  }

  private lose(): void {
    this.hole = false;
    this.wantSync = true;
    if (this.lostLink || !this.everSynced || this.refused) return;
    this.lostLink = true;
    this.bus.emit("reconnecting", undefined);
  }

  get tick(): number {
    return this.ct;
  }

  get margin(): number {
    return this.marginMs;
  }

  get data(): D | undefined {
    return this.dataVersions[this.dataVersions.length - 1]?.value;
  }

  get entities(): readonly WorldEntity[] {
    if (this.listDirty) this.rebuild();
    return this.list;
  }

  get mine(): WorldEntity | null {
    let taken: WorldEntity | null = null;
    for (const c of this.own) {
      if (c.hidden) continue;
      if (!c.kind.takes) return c.out;
      taken ??= c.out;
    }
    if (taken) return taken;
    for (const c of this.ents.values()) if (c.out.mine && c.hidden === 0) return c.out;
    return null;
  }

  get(id: number): WorldEntity | null {
    const c = this.ents.get(id);
    return c && !c.hidden && !c.veiled ? c.out : null;
  }

  private readonly up = (id: number): number | null => {
    const c = this.ents.get(id);
    if (!c) return null;
    for (const h of c.held) if (h.place && h.ackFrame < 0) return h.parent;
    if (c.pred && c.me) return c.alone ? null : c.me.parent;
    return c.local ? c.parent : c.base;
  };

  private readonly drawnOn = (id: number): number | null => {
    const c = this.ents.get(id);
    if (!c) return null;
    return c.pred && c.me ? c.me.parent : c.parent;
  };

  private circles(c: CEnt, call: Call | null = null): boolean {
    const on = c.me?.parent ?? null;
    return on !== null && c.kind.authority === "app" && loops(c.id, on, pending(call, this.up));
  }

  private codeFailed(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    const key = `${e.name}: ${e.message}`;
    if (this.failures.has(key)) return;
    if (this.failures.size >= 32) this.failures.clear();
    this.failures.add(key);
    this.bus.emit("error", e);
  }

  on<K extends keyof ClientEvents>(event: K, fn: (payload: ClientEvents[K]) => void): () => void {
    return this.bus.on(event, fn);
  }

  dispose(): void {
    this.disposed = true;
    this.synced = false;
    this.input.unbindAll();
    this.ents.clear();
    this.waiting.clear();
    this.own = [];
    this.faces.clear();
    this.parting.clear();
    this.list = [];
    this.inbox = [];
    this.outbox = [];
  }

  private showFresh(now: number): void {
    if (this.fresh.length === 0) return;
    const list = this.fresh;
    this.fresh = [];
    const frameId = --this.placeId;
    const live = (c: CEnt): boolean => this.ents.get(c.id) === c && !c.hidden && !c.veiled;
    for (const c of list) if (live(c)) this.place(c, now, 0, frameId);
    for (const c of list) if (live(c)) this.bus.emit("add", c.out);
  }

  private rebuild(): void {
    this.list = [];
    for (const c of this.ents.values()) if (!c.hidden && !c.veiled) this.list.push(c.out);
    this.listDirty = false;
  }

  private take(): boolean {
    const now = this.port.now();
    const l = this.limits();
    this.tokens = Math.min(l.frames, this.tokens + ((now - this.tokensAt) * l.frames) / 1000);
    this.tokensAt = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }

  private out(data: Uint8Array): boolean {
    if (data.length > this.limits().bytes || !this.take()) return false;
    if (this.lag > 0) {
      this.outbox.push({ at: this.port.now() + this.lag / 2, data });
      return true;
    }
    return this.port.send(data);
  }

  send(data: Uint8Array): boolean {
    const frame = new Uint8Array(data.length + 1);
    frame[0] = UP_BYTES;
    frame.set(data, 1);
    return this.out(frame);
  }

  receive(raw: Uint8Array | ArrayBuffer): void {
    if (this.disposed) return;
    const data = bytesOf(raw);
    if (this.lag > 0) {
      this.inbox.push({ at: this.port.now() + this.lag / 2, data: data.slice() });
      return;
    }
    this.handle(data);
  }

  private handle(data: Uint8Array): void {
    if (data.length === 0) return;
    this.stats.downBytes += data.length;
    const kind = data[0];
    try {
      if (kind === DOWN_PART) {
        if ((data[1] ?? 0) & SYNC_SET) this.piece(data);
        else {
          const whole = this.parts.add(data);
          if (whole) this.handle(whole);
        }
      } else if (kind === DOWN_DELTA) this.delta(data);
      else if (kind === DOWN_SYNC) this.catchUp(data);
      else if (kind === DOWN_FIX) this.fix(new Reader(data));
      else if (kind === DOWN_BYTES) this.bus.emit("bytes", data.slice(1));
    } catch (e) {
      if (e instanceof RangeError) this.lost();
      else this.bus.emit("error", e instanceof Error ? e : new Error(String(e)));
    }
  }

  private piece(data: Uint8Array): void {
    const now = this.port.now();
    const before = this.whole.missing();
    const whole = this.whole.add(data);
    if (whole) {
      if (whole[0] !== DOWN_SYNC) this.forget();
      this.handle(whole);
      return;
    }
    const after = this.whole.missing();
    if (!after) return;
    if (after.set !== before?.set) {
      if (this.hole) this.lost();
      this.late = [];
      this.lateFrom = now;
    } else if (after.pieces.length === before.pieces.length) return;
    this.pieceAt = now;
    this.pieceGap = PIECE_MS;
  }

  private forget(): void {
    this.late = [];
    this.lateFrom = Infinity;
    this.hole = false;
  }

  private catchUp(data: Uint8Array): void {
    const late = this.late;
    this.forget();
    this.whole.drop();
    const passed = this.synced && this.missedAt === Infinity && !this.adrift && late.length > 0;
    if (passed) return;
    this.syncFrame(new Reader(data));
    const n = data[1] ?? 0;
    for (const frame of late) {
      const gap = ((frame[1] ?? 0) - n) & 255;
      const since = ((((frame[2] ?? 0) << 8) | (frame[3] ?? 0)) - this.syncTick) & 0xffff;
      if (gap > 0 && gap < 128 && since < 0x8000) this.delta(frame);
    }
  }

  private askPieces(now: number): void {
    if (now - this.lateFrom > PIECES_MS) {
      this.whole.drop();
      this.forget();
    }
    if ((this.lateFrom === Infinity && !this.hole) || now - this.pieceAt < this.pieceGap) return;
    this.pieceAt = now;
    this.pieceGap *= 2;
    const w = new Writer(40);
    if (this.hole) {
      const from = (this.lastN + 1) & 255;
      w.u8(UP_DELTAS);
      w.u16(this.syncTick);
      w.u8(from);
      w.u8(Math.min(...this.late.map((f) => ((f[1] ?? 0) - from) & 255)));
      this.out(w.finish());
      return;
    }
    const open = this.whole.missing();
    if (!open) return;
    w.u8(UP_PIECES);
    w.u8(open.set);
    writeKeys(w, open.pieces, open.count);
    this.out(w.finish());
  }

  private fill(): void {
    const ahead = (f: Uint8Array): number => ((f[1] ?? 0) - this.lastN) & 255;
    for (;;) {
      this.late = this.late.filter((f) => ahead(f) > 0 && ahead(f) < 128);
      const next = this.late.find((f) => before(f) === this.lastN);
      if (!next) break;
      this.hole = false;
      this.missedAt = Infinity;
      this.delta(next);
      this.hole = true;
      this.missedAt = this.port.now();
      this.pieceGap = PIECE_MS;
    }
    if (this.late.length > 0) return;
    this.hole = false;
    this.missedAt = Infinity;
  }

  private lost(): void {
    this.hole = false;
    if (this.synced && this.missedAt === Infinity) this.missedAt = this.port.now();
    this.wantSync = true;
  }

  private clockTick(now: number): number {
    const c = this.wclock.now(now);
    return c === -Infinity ? this.seen : c / this.spec.stepMs;
  }

  private ref(): number {
    const t = Math.floor(this.clockTick(this.port.now()));
    return Number.isFinite(t) ? t : 0;
  }

  private noteLate(late: number, now: number): void {
    late = Math.min(late, LATE_MOST);
    const decayed = this.lateMax * Math.exp(-(now - this.lateAt) / LATE_DECAY_MS);
    this.lateMax = Math.max(late, decayed);
    this.lateAt = now;
  }

  private delta(frame: Uint8Array): void {
    if (this.lateFrom !== Infinity || this.hole) this.late.push(frame.slice());
    if (!this.synced) return;
    const now = this.port.now();
    if (this.missedAt !== Infinity || this.adrift) {
      this.frameAt = now;
      if (this.hole) this.fill();
      return;
    }
    const r = new Reader(frame);
    r.u8();
    const n = r.u8();
    const T = unwrap16(r.u16(), this.ref());
    if (before(frame) !== this.lastN) {
      const ahead = (n - this.lastN) & 255;
      if ((ahead === 0 || ahead >= 128) && T <= this.seen) return;
      this.askAt = -Infinity;
      if (this.wantSync || this.lateFrom !== Infinity || ahead === 0 || ahead >= 128) {
        this.lost();
        return;
      }
      this.hole = true;
      this.missedAt = now;
      this.late = [frame.slice()];
      this.pieceAt = -Infinity;
      this.pieceGap = PIECE_MS;
      return;
    }
    this.lastN = n;
    this.stats.frames++;
    this.frameAt = now;
    this.offline = false;
    this.wclock.saw(T * this.spec.stepMs, now);
    if (T > this.seen) this.seen = T;
    const touched = new Map<number, { stamp: number; frame: number }>();
    const dropped: CEnt[] = [];
    const heard: Heard[] = [];
    let ack = this.ack;
    while (r.left() > 0) {
      const type = r.u8();
      const count = r.varint();
      for (let i = 0; i < count; i++) {
        if (type === S_AFTER) r.u8();
        else if (type === S_WHO) this.meet(r);
        else if (type === S_PACE) this.paced(r.id(), r.u8(), T);
        else if (type === S_DEL) this.del(r.id(), now, dropped);
        else if (type === S_ADD) this.add(r).since = T;
        else if (type === S_OWN) this.passed(r, T, now);
        else if (type === S_SMALL || type === S_FAR) {
          const id = r.id();
          const stamp = unwrap8(r.u8(), T);
          const c = this.need(id);
          this.readPos(r, c, type === S_FAR);
          ack = this.sample(c, stamp, T, now, touched, ack);
        } else if (type === S_REC) {
          const id = r.id();
          const stamp = unwrap8(r.u8(), T);
          const flags = r.u8();
          const c = this.need(id);
          if (flags & (R_SMALL | R_FAR)) this.readPos(r, c, (flags & R_FAR) !== 0);
          if (flags & R_FIELDS) {
            const mask = this.readMask(r, c.kind);
            for (let j = 0; j < c.kind.fields.length; j++) {
              const f = c.kind.fields[j];
              if (f && mask & (1 << j)) c.fields[j] = readField(r, f.type, this.spec);
            }
          }
          let bits = 0;
          if (flags & R_CUES) bits = r.varint();
          if (flags & R_PARENT) {
            const p = r.id() || null;
            c.base = p;
            if (!c.pred) this.rebase(c);
          }
          const about = (flags & R_ABOUT) !== 0;
          if (!about || !touched.has(id)) ack = this.sample(c, stamp, T, now, touched, ack);
          if (about) heard.push({ on: c, bits, stamp });
          else if (bits && (c.pred ? c.told === this.me : stamp <= c.freedAt)) this.hostCues.push({ stamp, bits });
          else if (bits) this.queueCue(c, stamp * this.spec.stepMs, bits, now);
        } else if (type === S_DATA) {
          const tick = unwrap16(r.u16(), T);
          const json = r.str();
          this.dataVersions = this.dataVersions.filter((v, i, all) => v.tick < tick && (all[i + 1]?.tick ?? tick) > tick - 120);
          this.dataVersions.push({ tick, value: json ? JSON.parse(json) : undefined });
        } else throw new RangeError("unknown world section");
      }
    }
    this.hear(heard, Math.max(ack, this.ack), now);
    for (const c of dropped) {
      if (this.ents.get(c.id) !== c) continue;
      this.playCues(c, Infinity, now);
      this.drop(c);
    }
    if (ack > this.ack) this.acked(ack, T, touched);
    this.frameTick = T;
    this.showFresh(now);
  }

  private rebase(c: CEnt): void {
    const { base, raw, draw, kind: k } = c;
    if (loops(c.id, base, this.drawnOn)) {
      this.waiting.add(c);
      return;
    }
    const waited = this.waiting.delete(c);
    if (base !== c.parent) this.reframe(c, c.parent, base);
    else if (waited) c.moved = true;
    c.parent = c.out.parent = base;
    if (c.me) c.me.parent = base;
    if (!waited) return;
    for (let i = raw.line(raw.n); i < raw.n; i++) {
      const ms = raw.stamp(i) * this.spec.stepMs;
      if (ms < draw.newest() || (raw.value(i, 3 + k.fields.length) || null) !== base) continue;
      this.join(c, raw.value(i, 0), raw.value(i, 1), raw.value(i, 2));
      draw.add(ms, raw.value(i, 0), raw.value(i, 1), raw.value(i, 2), 0, 0, 0, false, k.hop, Infinity, false, false);
    }
  }

  private join(c: CEnt, x: number, y: number, z: number): void {
    if (!c.moved) return;
    c.moved = false;
    if (c.hasShown) c.draw.meet(x, y, z, REMOTE_SNAP, c.source === 0 ? c.glide : null);
  }

  private reframe(c: CEnt, from: number | null, to: number | null): void {
    const b = to === null ? undefined : this.ents.get(to);
    if (b && b.drawn === -1 && b.raw.n > 0) this.place(b, this.port.now(), 0, --this.placeId);
    const d = this.between(from, to);
    c.draw.shift(d.x, d.y, d.z);
    c.moved = true;
    if (c.on === from) this.rehang(c, to);
  }

  private between(from: number | null, to: number | null): Point {
    const a = from !== null ? this.ents.get(from) : undefined;
    const b = to !== null ? this.ents.get(to) : undefined;
    const d = this.gap;
    d.x = (a ? a.wx : 0) - (b ? b.wx : 0);
    d.y = (a ? a.wy : 0) - (b ? b.wy : 0);
    d.z = (a ? a.wz : 0) - (b ? b.wz : 0);
    return d;
  }

  private rehang(c: CEnt, to: number | null): void {
    if (c.on === to) return;
    const d = this.between(c.on, to);
    c.on = to;
    c.shown[0] = (c.shown[0] ?? 0) + d.x;
    c.shown[1] = (c.shown[1] ?? 0) + d.y;
    c.shown[2] = (c.shown[2] ?? 0) + d.z;
  }

  private need(id: number): CEnt {
    const c = this.ents.get(id);
    if (!c) throw new RangeError("world frame names an unknown entity");
    return c;
  }

  private readMask(r: Reader, k: KindSpec): number {
    let mask = 0;
    for (let i = 0; i < k.maskBytes; i++) mask |= r.u8() << (i * 8);
    return mask >>> 0;
  }

  private readPos(r: Reader, c: CEnt, far: boolean): void {
    for (const d of this.spec.dims) {
      const i = d === "x" ? 0 : d === "y" ? 1 : 2;
      if (far) c.refQ[i] = readQ(r, this.spec);
      else c.refQ[i] = (c.refQ[i] ?? 0) + r.i8();
    }
  }

  private sample(c: CEnt, stamp: number, T: number, now: number, touched: Map<number, { stamp: number; frame: number }>, ack: number): number {
    touched.set(c.id, { stamp, frame: T });
    const unit = this.spec.unit;
    const v = this.vals;
    v[0] = (c.refQ[0] ?? 0) * unit;
    v[1] = (c.refQ[1] ?? 0) * unit;
    v[2] = (c.refQ[2] ?? 0) * unit;
    for (let j = 0; j < c.kind.fields.length; j++) v[3 + j] = c.fields[j] ?? 0;
    v[3 + c.kind.fields.length] = c.base ?? 0;
    c.raw.push(stamp, T, v);
    if (c.freedAt > -Infinity && !c.guess) {
      ack = Math.max(ack, Math.min(stamp, c.freedAt));
      if (stamp >= c.freedAt && c.told === this.me) this.gain(c, stamp, v.slice());
      else if (c.told !== this.me) c.freedAt = -Infinity;
    }
    if (c.pred) {
      if (!c.hasShown && c.me) this.seed(c, v);
      return c.told === this.me ? Math.max(ack, stamp) : ack;
    }
    this.follow(c, stamp * this.spec.stepMs, T, now);
    return ack;
  }

  private follow(c: CEnt, ms: number, T: number, now: number): void {
    const v = this.vals;
    const x = v[0] ?? 0;
    const y = v[1] ?? 0;
    const z = v[2] ?? 0;
    if (this.waiting.has(c)) {
      if (now - c.heard > GAP_MS) {
        c.clock.reset();
        c.fieldsAt = -Infinity;
      }
      c.heard = now;
      this.noteLate(c.clock.saw(ms, now), now);
      return;
    }
    this.join(c, x, y, z);
    const span = ms - c.draw.newest();
    let walked = false;
    if (c.kind.controlled && c.hasShown && span > 0 && span < Infinity) {
      const far = c.draw.far(x, y, z);
      const at = c.clock.now(now);
      walked = far > REACH && far <= c.top * STALL_ROOM * span && this.stalled(c, span);
      if (walked || (at - this.marginMs - c.lag - c.draw.newest() > DRY_MS && (far > REACH || at - ms > DRY_MS))) {
        c.dry = true;
        c.walked = walked;
        c.until = ms;
      }
      if (span <= GAP_MS && !(c.kind.hop && hopped(c.kind.hop, c.kind.hop.ms * span, far, 0, 0))) c.top = Math.max(c.top * Math.exp(-span / PACE_DECAY_MS), far / span);
    }
    const idle = now - c.heard > GAP_MS;
    if (idle || ms < c.draw.newest()) {
      if (ms < c.draw.newest()) c.draw.clear();
      c.clock.reset();
      c.fieldsAt = -Infinity;
    }
    c.heard = now;
    const late = c.clock.saw(ms, now);
    this.noteLate(late, now);
    if (c.firstStamp === -Infinity) c.firstStamp = ms;
    const d = this.between(c.on, c.parent);
    c.draw.add(ms, x, y, z, (c.shown[0] ?? 0) + d.x, (c.shown[1] ?? 0) + d.y, (c.shown[2] ?? 0) + d.z, c.hasShown, c.kind.hop, c.kind.controlled ? Infinity : this.unheard(c, T) * this.spec.stepMs, walked, idle);
  }

  private passed(r: Reader, T: number, now: number): void {
    const c = this.need(r.id());
    const flags = r.u8();
    const owner = flags & O_OWNER ? r.str() : null;
    const line = (flags & O_LINE) !== 0;
    c.told = owner;
    let at = -Infinity;
    const k = c.kind;
    const n = 3 + k.fields.length;
    const v = this.vals;
    if (line) {
      at = unwrap8(r.u8(), T);
      for (let i = 0; i < 3; i++) v[i] = 0;
      for (const d of this.spec.dims) v[d === "x" ? 0 : d === "y" ? 1 : 2] = readQ(r, this.spec) * this.spec.unit;
      for (let j = 0; j < k.fields.length; j++) {
        const f = k.fields[j];
        if (f) v[3 + j] = readField(r, f.type, this.spec);
      }
      v[n] = r.id();
      c.base = v[n] || null;
      c.raw.turn();
      c.raw.push(at, T, v);
    }
    const mine = line && (owner === null || owner === this.me);
    const sure = mine && at === c.takenAt;
    if (sure) {
      c.guess = false;
      c.older = null;
    } else if (mine && c.older?.includes(at)) return;
    if (owner === this.me) {
      if (!sure && at >= c.freedAt && !(c.guess && at < c.takenAt)) this.gain(c, at, v.slice(0, n + 1));
      return;
    }
    if (c.pred) {
      if (c.guess && !line) return;
      if (c.guess) this.stats.corrections++;
      this.quit(c, now);
      return;
    }
    this.setOwner(c, owner);
    if (!line) return;
    if (!sure) {
      c.held = [];
      c.freedAt = -Infinity;
      c.guess = c.yielded = false;
    }
    c.parent = c.out.parent = c.base;
    this.redraw(c, now);
  }

  private setOwner(c: CEnt, owner: string | null): void {
    if (c.owner === owner) return;
    if (c.owner !== null && this.faces.has(c.owner)) this.parting.add(c.owner);
    c.owner = c.out.owner = owner;
    c.out.mine = owner !== null && owner === this.me;
  }

  private redraw(c: CEnt, now: number): void {
    const { raw, draw, clock } = c;
    const ms = this.spec.stepMs;
    draw.clear();
    c.dry = c.walked = c.chase = false;
    c.until = c.fieldsAt = -Infinity;
    c.heard = now;
    c.source = HANDED;
    for (let i = raw.line(READ_WINDOW - 1); i < raw.n; i++) {
      if ((raw.value(i, 3 + c.kind.fields.length) || null) !== c.base) draw.clear();
      else draw.add(raw.stamp(i) * ms, raw.value(i, 0), raw.value(i, 1), raw.value(i, 2), 0, 0, 0, false, c.kind.hop, Infinity, false, false);
    }
    const newest = raw.n - 1;
    let offset = this.wclock.now(now) - now + (newest < 0 ? 0 : raw.stamp(newest) - raw.frame(newest)) * ms;
    if (c.owner !== null) for (const o of this.ents.values()) {
      if (o === c || o.pred || o.owner !== c.owner || !o.kind.controlled || o.kind.authority !== "app" || now - o.heard > GAP_MS) continue;
      offset = o.clock.now(now) - now;
      break;
    }
    clock.begin(offset, now);
    c.firstStamp = draw.oldest();
  }

  private reach(c: CEnt): number {
    return Math.max(REMOTE_SNAP, c.kind.snap, c.top * HANDS_MS);
  }

  private hold(c: CEnt, me: Ent, tick: number): void {
    this.waiting.delete(c);
    c.me = me;
    c.pred = true;
    c.takenAt = tick;
    c.freedAt = -Infinity;
    c.yielded = false;
    c.rest = c.alone = c.swap = c.turn = false;
    c.held = [];
    c.glide.fill(0);
    c.err.fill(0);
    c.pace.x = c.pace.y = c.pace.z = 0;
    c.parent = c.out.parent = me.parent;
    c.was = c.owner;
    this.setOwner(c, this.me);
    this.own = [...this.own, c].sort((a, b) => a.id - b.id);
    this.claimDue = this.joined = true;
  }

  private taken(v: ViewEntry, tick: number): void {
    const { c, view } = v;
    const k = c.kind;
    settle(view, k);
    const me = makeEnt(k, c.id, this.me, view.parent !== v.parent && loops(c.id, view.parent, this.up) ? v.parent : view.parent);
    for (let i = 0; i < 3 + k.fields.length; i++) me[k.keys[i] ?? ""] = view[k.keys[i] ?? ""] ?? 0;
    const local = c.veiled ? this.ents.get(c.veiled) : undefined;
    if (local) this.unveil(c, local);
    this.rehang(c, me.parent);
    const older = c.guess ? [...(c.older ?? []), c.takenAt] : null;
    this.hold(c, me, tick);
    c.guess = true;
    c.older = older;
    this.keepPrev(c);
    c.stood.on = me.parent;
    if (me.parent !== null) positionOf(me, c.stood, this.viewOf);
    const { shown, err } = c;
    const x = (shown[0] ?? 0) - me.x;
    const y = (shown[1] ?? 0) - me.y;
    const z = (shown[2] ?? 0) - me.z;
    if (!c.hasShown || span3(x, y, z) > this.reach(c)) return;
    err[0] = x;
    err[1] = y;
    err[2] = z;
  }

  private gain(c: CEnt, at: number, v: Float64Array): void {
    const k = c.kind;
    const vals = new Float64Array(k.size);
    for (let i = 0; i < 3 + k.fields.length; i++) vals[i] = v[i] ?? 0;
    const known = c.pred;
    if (!known) {
      const me = makeEnt(k, c.id, this.me, c.on);
      me.x = c.shown[0] ?? 0;
      me.y = c.shown[1] ?? 0;
      me.z = c.shown[2] ?? 0;
      this.hold(c, me, at);
      this.keepPrev(c);
      c.gained = true;
    }
    c.guess = false;
    c.older = null;
    c.takenAt = at;
    this.claimDue = true;
    this.adopt(c, at, vals, v[3 + k.fields.length] || null, !known, this.reach(c));
  }

  private leaveMe(c: CEnt): void {
    const { me } = c;
    if (me) c.top = Math.max(c.top, span3(me.x - (c.prev[0] ?? 0), me.y - (c.prev[1] ?? 0), me.z - (c.prev[2] ?? 0)) / this.spec.stepMs);
    c.on = c.parent;
    c.pred = c.guess = c.swap = c.turn = false;
    c.me = null;
    c.rest = true;
    c.held = [];
    c.glide.fill(0);
    c.takenAt = c.freedAt = -Infinity;
    c.older = null;
    this.own = this.own.filter((o) => o !== c);
  }

  private quit(c: CEnt, now: number): void {
    this.leaveMe(c);
    c.parent = c.out.parent = c.base;
    this.setOwner(c, c.told);
    this.redraw(c, now);
    if (this.own.some((o) => o.kind.takes)) return;
    const oldest = Math.max(this.ack, this.ct - RING);
    let t = this.lastEffective;
    for (; t > oldest; t--) {
      const slot = ((t % RING) + RING) % RING;
      if (this.ringTick[slot] === t && this.ringEff[slot] === 1) break;
    }
    if (t <= oldest) t = this.ack;
    this.lastEffective = t;
    if (Math.max(t, this.lastNews) <= this.ack) this.unackedAt = Infinity;
  }

  private letGo(c: CEnt, tick: number): void {
    const { me, kind: k, guess, takenAt, older } = c;
    if (!me) return;
    const n = 3 + k.fields.length;
    const vals = new Float64Array(k.size);
    readValues(me, k, vals);
    const { parent } = me;
    this.leaveMe(c);
    c.parent = c.out.parent = c.base;
    this.setOwner(c, null);
    this.redraw(c, this.port.now());
    c.freedAt = tick;
    c.guess = guess;
    c.takenAt = takenAt;
    c.older = older;
    c.yielded = true;
    c.held = [{ c: tick, place: true, bits: (2 ** k.fields.length - 1) | 0, vals: vals.slice(0, n), parent, ackFrame: -1, answer: null, reading: true, placing: true, showing: k.fields.length > 0 }];
  }

  private unheard(c: CEnt, T: number): number {
    const since = T - this.frameTick;
    if (c.frames === 1 && c.framesWas === 1) return since;
    const most = Math.max(c.frames, c.framesWas) * Math.max(since, this.spec.tick / this.spec.rate);
    return Math.max(since, Math.min(most, c.raw.n > 1 ? T - c.raw.frame(c.raw.n - 2) : most));
  }

  private stalled(c: CEnt, span: number): boolean {
    const v = this.vals;
    const missed = this.missedAt !== Infinity;
    if (span > (missed ? MISS_SPAN_MS : STALL_SPAN_MS)) return false;
    const switched = c.kind.fields.some((f, i) => f.type !== "num" && f.type !== "angle" && c.out.fields[f.name] !== v[3 + i]);
    return (missed && !switched) || c.draw.ran(c.top * STALL_PACE, v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, switched);
  }

  private staleCue(got: number, now: number): boolean {
    return now - got > this.marginMs + CUE_LATE_MS;
  }

  private queueCue(c: CEnt, at: number, bits: number, now: number): void {
    while (c.cues[0] && this.staleCue(c.cues[0].got, now)) c.cues.shift();
    c.cues.push({ at, bits, got: now });
  }

  private playCues(c: CEnt, until: number, now: number): void {
    while (c.cues.length && (c.cues[0]?.at ?? Infinity) <= until) {
      const cue = c.cues.shift();
      if (!cue) break;
      if (!this.staleCue(cue.got, now)) this.tell("cue", c.out, cue.bits, false);
    }
  }

  private tell(event: "cue" | "undo", entity: WorldEntity, bits: number, mine: boolean): void {
    for (let i = 0; i < this.spec.cues.length; i++) {
      if (bits & (1 << i)) this.bus.emit(event, { entity, name: this.spec.cues[i] ?? "", mine });
    }
  }

  private shownAs(c: CEnt): WorldEntity {
    return (this.ents.get(c.veiled) ?? c).out;
  }

  private hear(heard: readonly Heard[], ack: number, now: number): void {
    if (heard.length === 0 && this.saidCues.length === 0) return;
    const mine = new Map<number, number>();
    const waiting: Said[] = [];
    for (const said of this.saidCues) {
      if (said.c > ack) {
        waiting.push(said);
        continue;
      }
      const id = said.on.local?.linked || said.on.id;
      const made = heard.find((h) => h.on.id === id)?.bits ?? 0;
      mine.set(id, (mine.get(id) ?? 0) | said.bits);
      const missing = said.bits & ~made;
      if (missing && !said.sure) this.tell("undo", this.shownAs(said.on), missing, true);
    }
    this.saidCues = waiting;
    for (const { on, bits, stamp } of heard) {
      const others = bits & ~(mine.get(on.id) ?? 0);
      if (others) this.queueCue(on, on.pred ? -Infinity : stamp * this.spec.stepMs, others, now);
    }
  }

  private seed(c: CEnt, v: Float64Array): void {
    const me = c.me;
    if (!me) return;
    const n = 3 + c.kind.fields.length;
    for (let i = 0; i < n; i++) me[c.kind.keys[i] ?? ""] = v[i] ?? 0;
    settle(me, c.kind);
    this.keepPrev(c);
  }

  private acked(ack: number, T: number, touched: Map<number, { stamp: number; frame: number }>): void {
    const slot = ((ack % RING) + RING) % RING;
    if (this.ringTick[slot] === ack) this.rtt = Math.max(this.port.now() - (this.ringAt[slot] ?? 0), this.rtt * 0.98);
    this.ack = ack;
    if (ack >= Math.max(this.lastEffective, this.lastNews)) this.unackedAt = Infinity;
    for (const c of this.ents.values()) {
      let refused = false;
      for (const h of c.held) {
        if (h.ackFrame >= 0 || h.c > ack) continue;
        h.ackFrame = T;
        h.answer = touched.get(c.id) ?? null;
        refused ||= h.answer === null;
      }
      if (refused) c.held = c.held.filter((h) => h.ackFrame < 0 || h.answer !== null);
      if (c.hidden > 0 && c.hidden <= ack) {
        if (c.removeAt === Infinity) {
          c.hidden = 0;
          this.listDirty = true;
          this.bus.emit("add", c.out);
        }
      }
      if (c.local && c.local.c <= ack && c.local.linked === 0) this.removeLocal(c);
    }
    if (this.spec.takes) for (const c of this.ents.values()) {
      if (c.guess && c.takenAt <= ack) this.sure(c);
      if (c.guess || c.freedAt === -Infinity || c.freedAt > ack || c.told !== this.me) continue;
      const v = new Float64Array(4 + c.kind.fields.length);
      c.raw.copy(c.raw.n - 1, v);
      this.gain(c, ack, v);
    }
    const keep: typeof this.pendingCues = [];
    for (const pc of this.pendingCues) {
      if (pc.c > ack) {
        keep.push(pc);
        continue;
      }
      let got = 0;
      for (const hc of this.hostCues) if (hc.stamp >= pc.c && hc.stamp <= ack) got |= hc.bits;
      const missing = pc.bits & ~got;
      if (!missing) continue;
      const c = this.ents.get(pc.id);
      if (c) this.tell("undo", c.out, missing, true);
    }
    this.pendingCues = keep;
    if (this.hostCues.length > CUE_KEEP) this.hostCues = this.hostCues.slice(-CUE_KEEP / 2);
    this.hostCues = this.hostCues.filter((h) => h.stamp > ack - 240);
  }

  private sure(c: CEnt): void {
    c.guess = false;
    c.older = null;
    if (c.told === this.me) this.claimDue = true;
    else if (c.pred) {
      this.stats.corrections++;
      this.quit(c, this.port.now());
    } else {
      c.freedAt = -Infinity;
      c.yielded = false;
    }
  }

  private removeLocal(c: CEnt): void {
    this.ents.delete(c.id);
    this.gone(c);
  }

  private gone(c: CEnt): void {
    this.listDirty = true;
    this.waiting.delete(c);
    if (c.owner !== null && this.faces.has(c.owner)) this.parting.add(c.owner);
    if (!c.hidden && !c.veiled) this.bus.emit("remove", c.out);
  }

  private paced(id: number, n: number, T: number): void {
    if (id === 0) {
      this.gapMs = n > 0 ? n * 4 : 1000 / this.spec.rate;
      return;
    }
    const c = this.ents.get(id);
    if (!c) return;
    c.framesWas = c.frames;
    c.frames = Math.max(1, n);
    c.framesAt = T;
  }

  private slowed(c: CEnt, seen: number): number {
    const n = seen >= c.framesAt ? c.frames : c.framesWas;
    return n === 1 ? 0 : Math.round(((n - 1) * this.spec.tick) / this.spec.rate);
  }

  private meet(r: Reader): void {
    const player: WorldPerson = Object.freeze({ sid: r.str(), name: r.str(), language: r.str(), look: r.str() });
    const previous = this.faces.get(player.sid) ?? null;
    if (previous && previous.name === player.name && previous.language === player.language && previous.look === player.look) return;
    this.faces.set(player.sid, player);
    this.parting.add(player.sid);
    this.bus.emit("meet", { player, previous });
  }

  private part(): void {
    if (this.parting.size === 0) return;
    for (const c of this.ents.values()) if (c.owner !== null) this.parting.delete(c.owner);
    for (const sid of this.parting) {
      const player = this.faces.get(sid);
      if (!player) continue;
      this.faces.delete(sid);
      this.bus.emit("part", { player });
    }
    this.parting.clear();
  }

  player(sid: string): WorldPerson | null {
    return this.faces.get(sid) ?? null;
  }

  private del(id: number, now: number, dropped: CEnt[]): void {
    const c = this.ents.get(id);
    if (!c) return;
    if (c.pred) {
      dropped.push(c);
      return;
    }
    c.removeAt = now + this.marginMs + c.lag + this.fieldLag;
  }

  private drop(c: CEnt, slot = false): void {
    if (!slot) this.ents.delete(c.id);
    this.own = this.own.filter((o) => o !== c);
    this.gone(c);
  }

  private makeC(id: number, k: KindSpec, owner: string | null, zone: number, parent: number | null): CEnt {
    const mine = owner !== null && owner === this.me;
    const pred = mine && k.controlled;
    const out: WorldEntity = { id, kind: k.name, owner, mine, parent, x: 0, y: 0, z: 0, yaw: 0, speed: 0, tick: 0, fields: {} };
    for (const f of k.fields) out.fields[f.name] = 0;
    return {
      id,
      kind: k,
      owner,
      zone,
      parent,
      pred,
      out,
      raw: new Trail(CLIENT_TRAIL, k.fields.length),
      draw: new Draw(),
      clock: new Clock(),
      refQ: new Int32Array(3),
      fields: new Float64Array(k.fields.length),
      cues: [],
      held: [],
      fieldsAt: -Infinity,
      me: pred ? makeEnt(k, id, owner, parent) : null,
      prev: new Float64Array(3),
      err: new Float64Array(3),
      glide: new Float64Array(3),
      top: 0,
      dry: false,
      walked: false,
      until: -Infinity,
      chase: false,
      shown: new Float64Array(3),
      hasShown: false,
      on: parent,
      source: 0,
      rest: true,
      removeAt: Infinity,
      goneIn: 0,
      local: null,
      hidden: 0,
      veiled: 0,
      report: null,
      sureAt: Infinity,
      fixGen: -1,
      said: 0,
      firstStamp: -Infinity,
      since: -Infinity,
      swap: false,
      turn: false,
      left: { on: null, tick: 0, at: { x: 0, y: 0, z: 0 }, slip: { x: 0, y: 0, z: 0 } },
      under: -1,
      ride: 0,
      want: { x: 0, y: 0, z: 0 },
      pace: { x: 0, y: 0, z: 0 },
      calc: null,
      heard: -Infinity,
      drawn: -1,
      stood: { x: 0, y: 0, z: 0, on: null },
      alone: false,
      moved: false,
      placing: false,
      lag: 0,
      frames: 1,
      framesWas: 1,
      framesAt: -Infinity,
      wx: 0,
      wy: 0,
      wz: 0,
      ve: null,
      base: parent,
      told: owner,
      was: null,
      takenAt: -Infinity,
      guess: false,
      freedAt: -Infinity,
      yielded: false,
      gained: false,
      older: null,
      past: null,
    };
  }

  private add(r: Reader): CEnt {
    const id = r.id();
    const k = this.spec.kinds[r.u8()];
    if (!k) throw new RangeError("world frame names an unknown kind");
    const flags = r.u8();
    const owner = flags & A_OWNER ? r.str() : null;
    const zone = flags & A_ZONE ? r.u8() : 0;
    const parent = flags & A_PARENT ? r.id() : null;
    let by: { id: number; c: number; k: number } | null = null;
    if (flags & A_BY) by = { id: r.id(), c: r.u16(), k: r.u8() };
    const old = this.ents.get(id);
    if (old) this.drop(old, true);
    const c = this.makeC(id, k, owner, zone, parent);
    this.ents.set(id, c);
    if (c.pred) this.addOwn(c);
    if (by) {
      const b = by;
      for (const l of this.ents.values()) {
        if (!l.local || l.local.linked !== 0 || l.local.byId !== b.id || (l.local.c & 0xffff) !== b.c || l.local.k !== b.k) continue;
        l.local.linked = id;
        c.veiled = l.id;
      }
    }
    this.listDirty = true;
    this.fresh.push(c);
    return c;
  }

  private addOwn(c: CEnt): void {
    this.own.push(c);
    this.own.sort((a, b) => a.id - b.id);
  }

  private syncFrame(r: Reader): void {
    r.u8();
    const n = r.u8();
    const now = this.port.now();
    const T = r.u32();
    const shape = r.u32();
    const source = r.u32();
    if (shape !== this.spec.shape) {
      if (!this.refused) {
        this.refused = true;
        this.synced = false;
        if (this.refusal) return;
        this.refusal = MISMATCH;
        this.bus.emit("mismatch", { reason: MISMATCH });
        this.bus.emit("error", new Error(MISMATCH));
      }
      return;
    }
    this.refusal = null;
    this.syncTick = T;
    if (source !== 0 && source !== this.spec.source && !this.warned) {
      this.warned = true;
      console.warn("[wordbomb world] the code of a step, tick, at or limit differs from what the app runs; restart the app to load the new one");
    }
    const gen = r.u8();
    const last = unwrap16(r.u16(), T);
    let data: { tick: number; value: D | undefined } | null = null;
    if (r.u8()) {
      const tick = unwrap16(r.u16(), T);
      const json = r.str();
      data = { tick, value: json ? JSON.parse(json) : undefined };
    }
    const same = this.synced && !this.adrift && T >= this.seen && this.wclock.now(now) - T * this.spec.stepMs < OFFLINE_MS;
    const count = r.varint();
    const keep = new Set<number>();
    const listed: CEnt[] = [];
    const exact: { c: CEnt; vals: Float64Array; parent: number | null; owed: Owed | null }[] = [];
    for (let i = 0; i < count; i++) {
      const id = r.id();
      const k = this.spec.kinds[r.u8()];
      if (!k) throw new RangeError("world sync names an unknown kind");
      const flags = r.u8();
      const owner = flags & A_OWNER ? r.str() : null;
      const zone = flags & A_ZONE ? r.u8() : 0;
      const parent = flags & A_PARENT ? r.id() : null;
      if (flags & A_BY) {
        r.id();
        r.u16();
        r.u8();
      }
      const stamp = unwrap16(r.u16(), T);
      const frame = unwrap16(r.u16(), T);
      let c = this.ents.get(id);
      let made = false;
      if (c && c.kind === k && k.takes) this.handed(c, owner, parent, same && c.guess && c.takenAt > last, now);
      const known = same && c !== undefined && c.kind === k && c.told === owner && c.source !== HANDED && !c.hidden && !c.veiled && c.parent === parent && c.on === parent;
      if (!c || c.kind !== k || c.told !== owner) {
        if (c) this.drop(c, true);
        c = this.makeC(id, k, owner, zone, parent);
        made = true;
        this.ents.set(id, c);
        if (c.pred) this.addOwn(c);
        this.fresh.push(c);
      } else if (c.hidden || c.veiled) {
        c.hidden = 0;
        c.veiled = 0;
        this.fresh.push(c);
      }
      c.base = parent;
      this.waiting.delete(c);
      if (!c.guess && (!c.pred || k.authority === "app" || made)) {
        c.parent = parent;
        c.out.parent = parent;
      }
      c.zone = zone;
      c.removeAt = Infinity;
      c.held = [];
      c.frames = c.framesWas = 1;
      c.framesAt = -Infinity;
      keep.add(id);
      listed.push(c);
      for (const d of this.spec.dims) c.refQ[d === "x" ? 0 : d === "y" ? 1 : 2] = readQ(r, this.spec);
      for (let j = 0; j < k.fields.length; j++) {
        const f = k.fields[j];
        if (f) c.fields[j] = readField(r, f.type, this.spec);
      }
      const unit = this.spec.unit;
      const v = this.vals;
      v[0] = (c.refQ[0] ?? 0) * unit;
      v[1] = (c.refQ[1] ?? 0) * unit;
      v[2] = (c.refQ[2] ?? 0) * unit;
      for (let j = 0; j < k.fields.length; j++) v[3 + j] = c.fields[j] ?? 0;
      v[3 + k.fields.length] = parent ?? 0;
      c.raw.clear();
      c.raw.push(stamp, frame, v);
      if (!c.pred && known && stamp * this.spec.stepMs >= c.draw.newest()) this.follow(c, stamp * this.spec.stepMs, T, now);
      else if (!c.pred) {
        c.clock.reset();
        c.fieldsAt = -Infinity;
        c.clock.saw(stamp * this.spec.stepMs, now);
        c.draw.clear();
        c.draw.add(stamp * this.spec.stepMs, v[0] ?? 0, v[1] ?? 0, v[2] ?? 0, 0, 0, 0, false, null, 0, false, false);
        c.firstStamp = stamp * this.spec.stepMs;
      }
      if (r.u8()) {
        const ev = new Float64Array(k.size);
        const p = this.readExact(r, k, ev);
        const owed = k.authority === "player" ? this.readOwed(r, k) : null;
        if (owed && made) for (let j = 0; j <= k.size; j++) owed.all.add(j);
        if (c.pred) exact.push({ c, vals: ev, parent: p, owed });
      }
    }
    if (r.left() > 0) for (let i = r.varint(); i > 0; i--) this.meet(r);
    for (const c of this.ents.values()) {
      if (keep.has(c.id)) continue;
      this.ents.delete(c.id);
      this.gone(c);
    }
    this.ents.clear();
    this.waiting.clear();
    for (const c of listed) this.ents.set(c.id, c);
    this.own = this.own.filter((c) => keep.has(c.id));
    this.listDirty = true;
    this.synced = true;
    const missed = n !== this.lastN;
    this.lastN = n;
    this.seen = T;
    if (!same) {
      this.wclock.reset();
      this.picture = -Infinity;
    }
    this.wclock.saw(T * this.spec.stepMs, now);
    this.missedAt = Infinity;
    this.gapMs = 1000 / this.spec.rate;
    this.frameAt = now;
    this.offline = this.appDown;
    this.gen = gen;
    this.dataVersions = data ? [data] : [];
    if (this.ct > (same ? Math.max(T, Math.floor(this.clockTick(now))) : T) + 2) this.restart();
    this.reclaim();
    const base = Math.max(last, T - Math.ceil(LATE_MS / this.spec.stepMs));
    this.ack = base;
    if (this.lastSent > this.ack) this.lastSent = this.ack;
    this.lastNews = -Infinity;
    this.unackedAt = this.lastEffective > this.ack ? now : Infinity;
    this.pendingCues = [];
    this.hostCues = [];
    if (missed) for (const said of this.saidCues) if (said.c <= base) said.sure = true;
    if (this.ct === -Infinity || this.ct < last) this.ct = Math.max(last, T - 1);
    for (const x of exact) {
      if (x.owed) this.settleOwed(x.c, base, x.vals, x.parent, x.owed, true);
      else this.adopt(x.c, base, x.vals, x.parent, true);
    }
    this.showFresh(now);
    this.stats.syncs++;
    this.wantSync = false;
    this.adrift = this.appDown;
    this.everSynced = true;
    this.frameTick = T;
    this.bus.emit("sync", { tick: T });
    if (this.lostLink) {
      this.lostLink = false;
      this.bus.emit("resynced", { tick: T });
    }
  }

  private handed(c: CEnt, owner: string | null, parent: number | null, pending: boolean, now: number): void {
    c.told = owner;
    c.base = parent;
    const mine = owner === this.me;
    if (c.pred) {
      if (mine || pending) c.guess = !mine;
      else this.quit(c, now);
      return;
    }
    c.freedAt = -Infinity;
    c.guess = false;
    if (c.owner === owner) return;
    if (!mine) {
      this.setOwner(c, owner);
      c.source = HANDED;
      return;
    }
    const me = makeEnt(c.kind, c.id, this.me, c.on);
    me.x = c.shown[0] ?? 0;
    me.y = c.shown[1] ?? 0;
    me.z = c.shown[2] ?? 0;
    this.hold(c, me, -Infinity);
    this.keepPrev(c);
  }

  private restart(): void {
    this.ct = -Infinity;
    this.ack = -Infinity;
    this.acc = 0;
    this.ringTick.fill(-Infinity);
    this.lastCmd = -Infinity;
    this.lastEffective = -Infinity;
    this.lastNews = -Infinity;
    this.lastSent = -Infinity;
    this.saidCues = [];
  }

  private readExact(r: Reader, k: KindSpec, out: Float64Array): number | null {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    for (const d of this.spec.dims) out[d === "x" ? 0 : d === "y" ? 1 : 2] = r.f32();
    for (let i = 0; i < k.fields.length + k.own.length; i++) out[3 + i] = readKey(r, k, 3 + i);
    const p = r.id();
    return p || null;
  }

  private fix(r: Reader): void {
    r.u8();
    const id = r.id();
    const gen = r.u8();
    const t16 = r.u16();
    const c = this.ents.get(id);
    if (!c || !c.pred || !this.synced) {
      if (this.synced && c?.kind.takes) this.gen = gen;
      return;
    }
    const T = unwrap16(t16, Number.isFinite(this.ct) ? this.ct : this.ref());
    const vals = new Float64Array(c.kind.size);
    const parent = this.readExact(r, c.kind, vals);
    this.stats.fixes++;
    if (c.kind.authority === "player") {
      this.settleOwed(c, T, vals, parent, this.readOwed(r, c.kind), false);
      this.lastNews = -Infinity;
      if (this.ack >= this.lastEffective) this.unackedAt = Infinity;
      return;
    }
    this.gen = gen;
    this.adopt(c, T, vals, parent, c.gained, c.gained ? this.reach(c) : c.kind.snap);
    c.gained = false;
    this.reclaim();
  }

  private readOwed(r: Reader, k: KindSpec): Owed {
    return { prev: r.u32(), gen: r.u32(), all: readKeys(r, k.size + 1), fresh: readKeys(r, k.size + 1) };
  }

  private settleOwed(c: CEnt, T: number, vals: Float64Array, parent: number | null, owed: Owed, quiet: boolean): void {
    const { me, kind: k } = c;
    if (!me) return;
    const keys = heardOf(c.fixGen, owed.gen) ? null : heardOf(c.fixGen, owed.prev) ? owed.fresh : owed.all;
    c.fixGen = owed.gen;
    c.report = null;
    c.sureAt = Infinity;
    if (!keys || keys.size === 0) return;
    const next = new Float64Array(k.size);
    readValues(me, k, next);
    const swap = keys.has(k.size) && parent !== me.parent;
    let place = swap;
    for (let i = 0; i < k.size; i++) {
      if (!keys.has(i) && !(swap && i < 3)) continue;
      next[i] = vals[i] ?? 0;
      if (i < 3) place = true;
    }
    if (place) {
      this.adopt(c, T, next, swap ? parent : me.parent, quiet);
      return;
    }
    for (let i = 3; i < k.size; i++) me[k.keys[i] ?? ""] = next[i] ?? 0;
    settle(me, k);
    c.rest = false;
  }

  private reclaim(): void {
    this.claimed = -Infinity;
    this.claimId = 0;
    this.claimKey = 0;
  }

  private render(c: CEnt, out: Float64Array): void {
    const me = c.me;
    if (!me) return;
    const a = this.alpha();
    out[0] = (c.prev[0] ?? 0) + (me.x - (c.prev[0] ?? 0)) * a + (c.err[0] ?? 0);
    out[1] = (c.prev[1] ?? 0) + (me.y - (c.prev[1] ?? 0)) * a + (c.err[1] ?? 0);
    out[2] = (c.prev[2] ?? 0) + (me.z - (c.prev[2] ?? 0)) * a + (c.err[2] ?? 0);
  }

  private drawnTick(): number {
    return this.paused ? this.ct : this.ct - 1 + this.alpha();
  }

  private alpha(): number {
    const a = this.acc / this.spec.stepMs;
    return a < 0 ? 0 : a > 1 ? 1 : a;
  }

  private adopt(c: CEnt, T: number, vals: Float64Array, parent: number | null, quiet: boolean, reach = c.kind.snap): void {
    const me = c.me;
    if (!me) return;
    const k = c.kind;
    const before = new Float64Array(3);
    this.render(c, before);
    const ready = c.hasShown;
    const was = me.parent;
    for (let i = 0; i < k.size; i++) me[k.keys[i] ?? ""] = vals[i] ?? 0;
    me.parent = parent;
    c.parent = parent;
    c.out.parent = parent;
    settle(me, k);
    c.prev[0] = me.x;
    c.prev[1] = me.y;
    c.prev[2] = me.z;
    c.rest = false;
    if (k.authority === "app" && Number.isFinite(T)) {
      if (k.takes && T < this.lastCmd) this.claimDue = true;
      const from = Math.max(T + 1, this.ct - RING + 1);
      for (let t = from; t <= this.ct; t++) {
        const slot = ((t % RING) + RING) % RING;
        if (this.ringTick[slot] !== t) continue;
        const size = this.spec.inputSize;
        this.stepEnt(c, t, this.ringIn.subarray(slot * size, slot * size + size), this.ringSeen[slot] ?? 0, this.ringBack[slot] ?? 0, true);
        if (this.spec.takes) this.remember(c, t);
      }
    }
    const after = new Float64Array(3);
    c.err[0] = 0;
    c.err[1] = 0;
    c.err[2] = 0;
    this.render(c, after);
    const ex = (before[0] ?? 0) - (after[0] ?? 0);
    const ey = (before[1] ?? 0) - (after[1] ?? 0);
    const ez = (before[2] ?? 0) - (after[2] ?? 0);
    const gap = Math.max(Math.abs(ex), Math.abs(ey), Math.abs(ez));
    if (!quiet && gap > this.spec.unit) this.stats.corrections++;
    if (ready && (me.parent !== was || gap > (k.authority === "player" ? this.spec.unit : reach))) this.carried.add(c);
    if (me.parent !== was) this.swapped(c);
    else if (ready && gap <= reach) {
      c.err[0] = ex;
      c.err[1] = ey;
      c.err[2] = ez;
    }
  }

  private tellMoved(): void {
    const all = [...this.carried];
    this.carried.clear();
    for (const c of all) {
      if (!c.me || this.ents.get(c.id) !== c) continue;
      const at = positionOf(c.me, { x: 0, y: 0, z: 0 }, this.latest);
      this.bus.emit("moved", { entity: c.out, x: at.x, y: at.y, z: at.z });
    }
  }

  private readonly latest = (id: number): Ent | null => {
    const c = this.ents.get(id);
    if (!c || c.me) return c?.me ?? null;
    const k = c.kind;
    const e = makeEnt(k, c.id, c.owner, c.parent);
    const i = c.raw.n - 1;
    if (i >= 0) {
      for (let j = 0; j < k.size && j < 3 + k.fields.length; j++) e[k.keys[j] ?? ""] = c.raw.value(i, j);
      e.parent = c.raw.value(i, 3 + k.fields.length) || null;
    }
    if (k.computed) this.compute(e, k, this.ct);
    return e;
  };

  private hide(): void {
    if (!this.synced || this.own.length === 0) return;
    this.upload(this.port.now(), true);
  }

  update(nowArg?: number): void {
    if (this.disposed) return;
    const now = nowArg ?? this.port.now();
    if (this.lag > 0) this.pumpLag(now);
    if (this.carried.size) this.tellMoved();
    const dt = this.lastNow < 0 ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.part();
    if (this.refused) return;
    if (!this.appDown) this.askPieces(now);
    if (!this.synced) {
      if (!this.appDown && now - this.askAt >= ASK_MS) this.ask(now);
      this.drawAll(now, dt);
      return;
    }
    if (!this.offline && this.unackedAt !== Infinity && now - this.frameAt > OFFLINE_MS && now - this.unackedAt > OFFLINE_MS + this.marginMs) {
      this.offline = true;
      this.askAt = -Infinity;
      this.lose();
    }
    if (now - this.missedAt > OFFLINE_MS) this.lose();
    if (this.unackedAt !== Infinity && Math.max(this.lastEffective, this.lastNews) > this.ack && this.ct - Math.max(this.lastEffective, this.lastNews) > Math.min(RING - 8, (2 * LATE_MS) / this.spec.stepMs)) this.wantSync = true;
    if (!this.appDown && (this.offline || this.wantSync || this.hole) && now - this.askAt >= ASK_MS) this.ask(now);
    if (this.saidCues.length > 0 && now - this.frameAt > CUE_SETTLE_MS) this.hear([], this.ack, now);
    if (this.spec.takes) for (const c of this.own) if (c.guess && (this.ct - c.takenAt) * this.spec.stepMs > this.rtt + LATE_MS) this.quit(c, now);
    this.stepOwn(now, dt);
    if (!this.appDown) {
      this.upload(now, false);
      this.reportUp(now);
    }
    this.drawAll(now, dt);
  }

  private pumpLag(now: number): void {
    if (this.inbox.length) {
      let i = 0;
      while (i < this.inbox.length && (this.inbox[i]?.at ?? Infinity) <= now) i++;
      const due = this.inbox.splice(0, i);
      for (const m of due) this.handle(m.data);
    }
    if (this.outbox.length) {
      let i = 0;
      while (i < this.outbox.length && (this.outbox[i]?.at ?? Infinity) <= now) i++;
      const due = this.outbox.splice(0, i);
      for (const m of due) this.port.send(m.data);
    }
  }

  private ask(now: number): void {
    this.askAt = now;
    const w = new Writer(16);
    w.u8(UP_ASK);
    w.u32(this.spec.shape);
    w.u32(this.spec.source);
    if (this.out(w.finish())) this.stats.asks++;
  }

  private trailing(dt: number): number {
    if (dt <= 0) return REMOTE_SMOOTH_MS;
    const keep = Math.exp(-dt / REMOTE_SMOOTH_MS);
    return (dt * keep) / (1 - keep);
  }

  private stepOwn(now: number, dt: number): void {
    const stepMs = this.spec.stepMs;
    const target = Math.floor(this.clockTick(now));
    if (this.own.length === 0) {
      if (Number.isFinite(target)) {
        const at = Math.max(this.ct + this.alpha(), this.clockTick(now));
        this.ct = Math.floor(at);
        this.acc = (at - this.ct) * stepMs;
      }
      this.paused = false;
      this.input.untap();
      return;
    }
    this.acc += dt;
    let steps = Math.floor(this.acc / stepMs);
    const most = Math.max(1, Math.ceil(MAX_STEP_MS / stepMs));
    if (steps > most) {
      steps = most;
      this.acc = 0;
    } else this.acc -= steps * stepMs;
    if (dt > 0) {
      const k = OWN_SMOOTH_MS <= 0 ? 1 : 1 - Math.exp(-dt / OWN_SMOOTH_MS);
      for (const c of this.own) {
        c.err[0] = (c.err[0] ?? 0) * (1 - k);
        c.err[1] = (c.err[1] ?? 0) * (1 - k);
        c.err[2] = (c.err[2] ?? 0) * (1 - k);
      }
    }
    const size = this.spec.inputSize;
    const picture = this.clockTick(now) - (this.marginMs + (this.spec.drawn ? this.trailing(dt) : 0)) / stepMs;
    if (picture > this.picture) this.picture = picture;
    const back = Number.isFinite(this.picture) ? Math.max(0, Math.min(255, Math.round(this.seen - this.picture))) : 0;
    for (let s = 0; s < steps; s++) {
      let next = Math.max(this.ct, this.ack) + 1;
      if (Number.isFinite(target)) {
        if (next < target - 6) next = target;
        if (next > target + 2) {
          for (const c of this.own) this.keepPrev(c);
          this.paused = true;
          continue;
        }
      }
      this.ct = next;
      this.paused = false;
      const bytes = this.scratch;
      if (this.offline) {
        bytes.set(this.neutralBytes.subarray(0, size));
        this.input.untap();
      }
      else this.input.sample(now, bytes, 0);
      const still = neutral(bytes, 0, size);
      let resting = true;
      for (const c of this.own) if (!c.hidden && (!c.rest || this.circles(c))) resting = false;
      if (still && resting) {
        for (const c of this.own) this.keepPrev(c);
        continue;
      }
      const slot = ((next % RING) + RING) % RING;
      this.ringTick[slot] = next;
      this.ringSeen[slot] = this.seen;
      this.ringBack[slot] = back;
      this.ringIn.set(bytes.subarray(0, size), slot * size);
      let effective = 0;
      this.reads = this.joined && this.spec.takes;
      this.joined = false;
      for (const c of this.own) {
        if (c.pred && !c.hidden && this.stepEnt(c, next, bytes.subarray(0, size), this.seen, back, false) && c.kind.authority === "app") effective = c.kind.takes ? effective || 2 : 1;
      }
      if (this.spec.takes) for (const c of this.own) this.remember(c, next);
      const prev = ((this.lastCmd % RING) + RING) % RING;
      if (!this.reads && this.ringTick[prev] === this.lastCmd) {
        this.ringSeen[slot] = this.ringSeen[prev] ?? 0;
        this.ringBack[slot] = this.ringBack[prev] ?? 0;
      }
      this.ringEff[slot] = effective;
      this.ringAt[slot] = now;
      this.lastCmd = next;
      if (effective) {
        this.lastEffective = next;
        if (this.unackedAt === Infinity) this.unackedAt = now;
      }
    }
  }

  private remember(c: CEnt, t: number): void {
    const { me, kind: k } = c;
    if (!me) return;
    const width = k.size + 2;
    const past = (c.past ??= new Float64Array(RING * width).fill(-Infinity));
    const at = (((t % RING) + RING) % RING) * width;
    past[at] = t;
    for (let i = 0; i < k.size; i++) past[at + 1 + i] = numValue(me[k.keys[i] ?? ""]);
    past[at + 1 + k.size] = parentOf(me);
  }

  private recall(c: CEnt, t: number, out: Float64Array): boolean {
    const { past, kind: k } = c;
    if (!past) return false;
    const width = k.size + 2;
    for (let s = t; s > t - RING; s--) {
      const at = (((s % RING) + RING) % RING) * width;
      if (past[at] !== s) continue;
      for (let i = 0; i <= k.size; i++) out[i] = past[at + 1 + i] ?? 0;
      return true;
    }
    return false;
  }

  private keepPrev(c: CEnt): void {
    const me = c.me;
    if (!me) return;
    c.prev[0] = me.x;
    c.prev[1] = me.y;
    c.prev[2] = me.z;
  }

  private dataAt(tick: number): D | undefined {
    const list = this.dataVersions;
    for (let i = list.length - 1; i >= 0; i--) {
      const v = list[i];
      if (v && v.tick <= tick) return v.value;
    }
    return list[0]?.value;
  }

  private stepEnt(c: CEnt, t: number, bytes: Uint8Array, seen: number, back: number, replay: boolean): boolean {
    const me = c.me;
    const k = c.kind;
    const step = k.def.step;
    if (!me || typeof step !== "function") return false;
    c.prev[0] = me.x;
    c.prev[1] = me.y;
    c.prev[2] = me.z;
    const hung = me.parent;
    const from = this.from;
    const known = hung === null || c.stood.on === hung;
    from.x = hung === null ? me.x : c.stood.x;
    from.y = hung === null ? me.y : c.stood.y;
    from.z = hung === null ? me.z : c.stood.z;
    decodeInput(this.spec, bytes, 0, this.inputObj);
    const data = this.dataAt(Math.max(t, c.since));
    const call = (this.callObj ??= { me, self: c, tick: t, seen, back, replay, serial: 0, list: [], count: 0, cues: 0, about: [], spawned: 0, touched: false, moving: false, freed: [], data });
    call.me = me;
    call.self = c;
    call.tick = t;
    call.seen = seen;
    call.back = back;
    call.replay = replay;
    call.serial = ++this.serial;
    call.count = 0;
    call.cues = 0;
    call.about.length = 0;
    call.spawned = 0;
    call.touched = false;
    call.moving = false;
    call.freed.length = 0;
    call.data = data;
    this.call = call;
    if (this.spec.takes) settle(me, k);
    if (hung !== null && c.stood.on === hung && loops(me.id, hung, this.viewUp)) {
      me.parent = null;
      me.x = c.stood.x;
      me.y = c.stood.y;
      me.z = c.stood.z;
      settle(me, k);
    }
    readValues(me, k, this.before);
    const parentBefore = me.parent;
    this.kit.begin(t, me.id);
    try {
      step.call(k.def, me, this.inputObj, this.sw);
    } catch (err) {
      if (!replay) this.codeFailed(err);
    }
    const busy = this.kit.busy;
    settle(me, k);
    const trusting = k.authority === "app";
    if (refuseLoops(me, parentBefore, this.before, call, this.up, this.viewOf, trusting)) settle(me, k);
    c.alone = this.circles(c, call);
    c.stood.on = me.parent;
    if (me.parent !== null) positionOf(me, c.stood, this.viewOf);
    if (me.parent !== hung && !replay) this.turned(c, me, hung, t, known);
    if (this.spec.takes && !replay) for (let i = 0; i < call.count; i++) {
      const v = call.list[i];
      if (v?.hand) this.taken(v, t);
    }
    this.call = null;
    const cued = call.cues !== 0 || call.about.length > 0;
    this.endCall(call);
    if (!trusting && me.parent !== parentBefore && loops(c.id, me.parent, this.up)) me.parent = parentBefore;
    readValues(me, k, this.after);
    const changed = !sameValues(this.before, this.after, k.size) || parentBefore !== me.parent || hung !== me.parent;
    if (hung !== me.parent) {
      c.parent = me.parent;
      c.out.parent = me.parent;
      const to = me.parent === null ? me : c.stood;
      const { left } = c;
      const { slip } = left;
      const thrown = known && c.turn && left.on === hung && left.tick === t && (k.hop ? hopped(k.hop, k.hop.tick, slip.x, slip.y, slip.z) : Math.max(Math.abs(slip.x), Math.abs(slip.y), Math.abs(slip.z)) > k.snap);
      const dx = to.x - from.x - (thrown ? slip.x : 0);
      const dy = to.y - from.y - (thrown ? slip.y : 0);
      const dz = to.z - from.z - (thrown ? slip.z : 0);
      if (thrown) slip.x = slip.y = slip.z = 0;
      const far = k.hop ? hopped(k.hop, k.hop.tick, dx, dy, dz) : Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) > k.snap;
      if (known && !far) {
        c.prev[0] = me.x - dx;
        c.prev[1] = me.y - dy;
        c.prev[2] = me.z - dz;
      } else {
        if (known) c.swap = c.turn = false;
        c.prev[0] = me.x;
        c.prev[1] = me.y;
        c.prev[2] = me.z;
      }
    } else if (k.hop && hopped(k.hop, k.hop.tick, me.x - (c.prev[0] ?? 0), me.y - (c.prev[1] ?? 0), me.z - (c.prev[2] ?? 0))) {
      c.prev[0] = me.x;
      c.prev[1] = me.y;
      c.prev[2] = me.z;
    }
    if (call.moving || hung !== me.parent) this.claimDue = true;
    if (call.count > 0 && !replay) this.reads = true;
    c.rest = !changed && neutral(bytes, 0, bytes.length) && !call.touched && !cued && !busy && !k.awake;
    if (!replay && this.own.length > 1) for (const o of this.own) if (o !== c && o.me && o.me.parent !== o.parent) this.moveOver(o, o.me);
    if (call.freed.length > 0) for (const o of call.freed.splice(0)) {
      call.touched = true;
      this.letGo(o, t);
    }
    return changed || call.touched || cued || call.spawned > 0;
  }

  private turned(c: CEnt, me: Ent, hung: number | null, t: number, known: boolean): void {
    if (c.swap || c.turn || c.drawn === -1) return;
    const { left } = c;
    c.turn = true;
    left.on = hung;
    left.tick = t;
    left.slip.x = left.slip.y = left.slip.z = 0;
    if (hung === null) return;
    if (!this.view(hung)) {
      left.on = null;
      return;
    }
    const { x, y, z, parent } = me;
    me.x = me.y = me.z = 0;
    me.parent = hung;
    positionOf(me, left.at, this.viewOf);
    me.x = x;
    me.y = y;
    me.z = z;
    me.parent = parent;
    if (!known) return;
    left.slip.x = left.at.x - this.from.x + (c.prev[0] ?? 0);
    left.slip.y = left.at.y - this.from.y + (c.prev[1] ?? 0);
    left.slip.z = left.at.z - this.from.z + (c.prev[2] ?? 0);
  }

  private moveOver(c: CEnt, me: Ent): void {
    this.swapped(c);
    c.parent = c.out.parent = me.parent;
    this.keepPrev(c);
  }

  private swapped(c: CEnt): void {
    if (c.swap || c.drawn === -1) return;
    c.swap = true;
    c.turn = false;
    c.want.x = c.wx + c.pace.x;
    c.want.y = c.wy + c.pace.y;
    c.want.z = c.wz + c.pace.z;
  }

  private endCall(call: Call): void {
    for (let i = 0; i < call.count; i++) {
      const v = call.list[i];
      if (!v) continue;
      const c = v.c;
      const k = c.kind;
      if (v.hand) call.touched = true;
      if (v.hand || (v.view.parent === v.parent && untouched(v.view, k, v.orig))) continue;
      settle(v.view, k);
      readValues(v.view, k, this.after);
      const n = 3 + k.fields.length;
      let place = v.parent !== v.view.parent;
      for (let i = 0; i < 3 && !place; i++) if (this.after[i] !== v.orig[i]) place = true;
      let bits = 0;
      for (let i = 3; i < n; i++) if (this.after[i] !== v.orig[i]) bits |= 1 << (i - 3);
      if (!place && bits === 0) continue;
      call.touched = true;
      if (call.replay) continue;
      if (c.local) {
        const lm = c.me;
        if (lm) for (let i = 0; i < n; i++) lm[k.keys[i] ?? ""] = this.after[i] ?? 0;
        continue;
      }
      const vals = new Float64Array(n);
      for (let i = 0; i < n; i++) vals[i] = this.after[i] ?? 0;
      const parent = v.view.parent !== v.parent && loops(c.id, v.view.parent, this.up) ? v.parent : v.view.parent;
      const held: Held[] = [{ c: call.tick, place, bits, vals, parent, ackFrame: -1, answer: null, reading: true, placing: place, showing: bits !== 0 }];
      for (const old of c.held) {
        if (place) old.place = old.placing = false;
        old.bits &= ~bits;
        if (old.bits === 0) old.showing = false;
        if (old.place || old.bits !== 0) held.push(old);
      }
      c.held = held;
    }
    if (call.replay) return;
    const mine = call.self.kind.authority === "player";
    if (call.cues) {
      if (mine) call.self.said |= call.cues;
      else this.pendingCues.push({ c: call.tick, bits: call.cues, id: call.self.id });
      this.tell("cue", call.self.out, call.cues, true);
    }
    for (const { on, bits } of call.about.splice(0)) {
      this.saidCues.push({ c: call.tick, bits, on, sure: mine });
      this.tell("cue", this.shownAs(on), bits, true);
    }
  }

  private makeStepWorld(): StepWorld<unknown> {
    const client = this;
    return {
      get tick(): number {
        return client.call?.tick ?? client.ct;
      },
      get dt(): number {
        return client.spec.dt;
      },
      get data(): unknown {
        return client.call ? client.call.data : client.data;
      },
      get kit() {
        return client.kit;
      },
      get app(): boolean {
        return false;
      },
      get: (id) => this.view(id),
      all: (kind) => {
        const out: Ent[] = [];
        for (const c of this.ents.values()) {
          if (kind !== undefined && c.kind.name !== kind) continue;
          const v = this.view(c.id);
          if (v) out.push(v);
        }
        return out;
      },
      each: (kind, fn) => {
        if (!this.call) return;
        for (const c of this.ents.values()) {
          if (kind !== null && kind !== undefined && c.kind.name !== kind) continue;
          const v = this.view(c.id);
          if (v && fn(v) === true) return;
        }
      },
      position: (entity, out) => positionOf(entity, out ?? { x: 0, y: 0, z: 0 }, (id) => this.view(id)),
      tickOf: (target) => {
        const id = typeof target === "number" ? target : target.id;
        const c = this.view(id) ? this.ents.get(id) : undefined;
        return c?.ve && c.ve.serial === this.call?.serial ? c.ve.at : (this.call?.tick ?? this.ct);
      },
      add: (target, field, amount) => {
        const made = typeof target === "number" ? undefined : this.ents.get(target.id)?.me;
        const v = made && made === target ? made : this.view(typeof target === "number" ? target : target.id);
        if (v && adds(this.ents.get(v.id)?.kind, field, amount) >= 0) v[field] = numValue(v[field]) + amount;
      },
      cue: (name, entity) => {
        const i = this.spec.cueIndex.get(name);
        if (i !== undefined && this.call) this.mark(this.call, 1 << i, entity);
      },
      spawn: (kind, init) => this.spawnLocal(kind, init ?? {}),
      remove: (target) => {
        const call = this.call;
        if (!call) return;
        const id = typeof target === "number" ? target : target.id;
        const c = this.ents.get(id);
        if (!c || c === call.self) return;
        call.touched = true;
        if (call.replay) return;
        c.goneIn = call.serial;
        if (c.local) {
          this.removeLocal(c);
          return;
        }
        if (!c.hidden) {
          c.hidden = call.tick;
          this.listDirty = true;
          this.bus.emit("remove", c.out);
        } else c.hidden = call.tick;
      },
      take: (target) => this.grab(typeof target === "number" ? target : target.id),
      release: (target) => {
        const { call } = this;
        const c = this.ents.get(typeof target === "number" ? target : target.id);
        if (!call || call.replay || !c?.kind.takes || call.freed.includes(c)) return;
        if (c.pred || (c.ve?.serial === call.serial && c.ve.hand)) call.freed.push(c);
      },
    };
  }

  private grab(id: number): boolean {
    const { call } = this;
    const c = this.ents.get(id);
    if (!call || !c?.kind.takes || c.local || call.self.kind.authority === "player") return false;
    if (c.pred) {
      if (call.replay) return call.tick >= c.takenAt;
      const i = call.freed.indexOf(c);
      if (i >= 0) call.freed.splice(i, 1);
      return true;
    }
    if (call.replay) return call.tick >= c.takenAt && call.tick <= c.freedAt;
    if (!this.view(id) || !c.ve || c.raw.newestAt(call.seen) < 0) return false;
    if (!c.yielded && c.raw.mark(call.seen, call.back + this.slowed(c, call.seen)) < c.raw.start(call.seen)) return false;
    c.ve.hand = true;
    return true;
  }

  private mark(call: Call, bit: number, entity: Ent | number | null | undefined): void {
    const id = cueTarget(entity, call.me);
    if (id === call.me.id) {
      call.cues |= bit;
      return;
    }
    const c = this.ents.get(id);
    if (c && c.removeAt === Infinity && (!c.hidden || c.goneIn === call.serial)) addCue(call.about, c, bit);
  }

  private spawned(id: number): boolean {
    const c = id > 0 ? this.ents.get(id) : undefined;
    return c !== undefined && c.removeAt === Infinity;
  }

  private spawnLocal(kind: string, init: SpawnInit): Ent | null {
    const call = this.call;
    const k = this.spec.kindMap.get(kind);
    if (!call || !k) return null;
    const ordinal = call.spawned++;
    for (const c of this.ents.values()) {
      if (c.local && c.local.byId === call.self.id && c.local.c === call.tick && c.local.k === ordinal) return c.me;
    }
    if (call.replay) return null;
    const id = this.nextLocal--;
    const owner = typeof init.owner === "string" ? init.owner : null;
    const parent = typeof init.parent === "number" && this.spawned(init.parent) ? init.parent : null;
    const c = this.makeC(id, k, owner, 0, parent);
    c.pred = false;
    c.out.mine = false;
    const me = makeEnt(k, id, owner, parent);
    for (const key of k.keys) {
      const v = init[key];
      if (typeof v === "number") me[key] = v;
    }
    settle(me, k);
    c.me = me;
    c.local = { c: call.tick, byId: call.self.id, k: ordinal, linked: 0 };
    this.ents.set(id, c);
    this.listDirty = true;
    this.place(c, this.port.now(), 0, --this.placeId);
    this.bus.emit("add", c.out);
    return me;
  }

  private readonly viewOf = (id: number): Ent | null => this.view(id);

  private readonly viewUp = (id: number): number | null | undefined => (id === this.call?.me.id ? this.call.me.parent : this.view(id)?.parent);

  private view(id: number | null | undefined): Ent | null {
    const call = this.call;
    if (id === null || id === undefined || !call) return null;
    if (id === call.me.id) return call.me;
    const c = this.ents.get(id);
    if (!c || c.removeAt !== Infinity) return null;
    if (c.hidden && !call.replay) return null;
    const own = c.pred && c.me !== null && (!call.replay || !this.spec.takes || call.tick > c.takenAt);
    if (own && (!call.replay || !this.spec.takes)) return c.me;
    if (c.local && c.local.linked !== 0) return null;
    const cached = c.ve;
    if (cached && cached.serial === call.serial) return cached.view;
    const k = c.kind;
    const entry = cached ?? { c, view: makeEnt(k, c.id, c.owner, c.parent), orig: new Float64Array(k.size), parent: null, at: 0, serial: 0, hand: false };
    c.ve = entry;
    entry.at = call.tick;
    entry.hand = false;
    const view = entry.view;
    view.parent = c.parent;
    const owner = call.replay && call.tick <= c.takenAt ? c.was : call.replay && call.tick <= c.freedAt ? this.me : c.owner;
    if (view.owner !== owner) Reflect.set(view, "owner", owner);
    const vals = this.vals;
    let n = 3 + k.fields.length;
    if (own) {
      n = k.size;
      if (!this.recall(c, c.id < call.me.id ? call.tick : call.tick - 1, vals)) return c.me;
      view.parent = vals[n] || null;
    } else if (c.local && c.me) {
      readValues(c.me, k, vals);
    } else {
      const back = call.back + this.slowed(c, call.seen);
      const mark = c.raw.mark(call.seen, back);
      let known = c.raw.read(call.seen, back, vals, k.hop);
      let placed = false;
      for (const h of c.held) {
        if (!h.reading || (call.replay && call.tick <= h.c)) continue;
        const waits = h.ackFrame < 0 || call.seen < h.ackFrame;
        const i = !waits && h.answer && mark < h.answer.stamp ? c.raw.find(h.answer.stamp, h.answer.frame) : -1;
        if (!waits && i < 0) {
          if (!call.replay && !(h.answer && mark >= h.answer.stamp && call.seen - back < h.answer.stamp + this.spec.tick)) h.reading = false;
          continue;
        }
        if (!known) {
          for (let j = 0; j < n; j++) vals[j] = h.vals[j] ?? 0;
          vals[n] = h.parent ?? 0;
        }
        known = true;
        if (h.place) {
          for (let j = 0; j < 3; j++) vals[j] = waits ? (h.vals[j] ?? 0) : c.raw.value(i, j);
          vals[n] = waits ? (h.parent ?? 0) : c.raw.value(i, n);
          placed = true;
        }
        for (let j = 0; h.bits >> j; j++) if (h.bits & (1 << j)) vals[3 + j] = waits ? (h.vals[3 + j] ?? 0) : c.raw.value(i, 3 + j);
      }
      if (!known) return null;
      if (!placed && !k.computed) entry.at = Math.min(call.tick, mark);
      view.parent = vals[n] || null;
      if (c.raw.n >= 2) {
        const a = c.raw.n - 1;
        const fresh = call.seen - back - c.raw.frame(a) < (this.spec.tick / this.spec.rate) * 2 * c.frames;
        for (let j = 0; fresh && j < 3; j++) if (c.raw.value(a, j) !== c.raw.value(a - 1, j)) call.moving = true;
      }
      if (c.held.length > 0) call.moving = true;
    }
    const { orig } = entry;
    showValues(view, k, vals, n, orig);
    if (k.computed) {
      this.compute(view, k, call.tick);
      settle(view, k);
      readValues(view, k, orig);
    }
    entry.parent = view.parent;
    entry.serial = call.serial;
    call.list[call.count++] = entry;
    return view;
  }

  private compute(view: Ent, k: KindSpec, tick: number): void {
    const at = k.def.at;
    if (typeof at !== "function") return;
    const saved = this.call;
    view.x = view.y = view.z = 0;
    try {
      at.call(k.def, view, tick, this.sw);
    } catch (err) {
      this.codeFailed(err);
    }
    this.call = saved;
  }

  private overdue(now: number): boolean {
    if (this.lastEffective <= this.ack) return false;
    const wait = Math.min(this.rtt, OFFLINE_MS) + 2000 / this.spec.up + 150;
    for (let t = Math.max(this.ack + 1, this.ct - RING + 1); t <= this.lastEffective; t++) {
      const slot = ((t % RING) + RING) % RING;
      if (this.ringTick[slot] !== t || !this.ringEff[slot]) continue;
      return now - (this.ringAt[slot] ?? 0) > wait;
    }
    return false;
  }

  private upGap(now: number): number {
    const gap = 1000 / this.spec.up;
    const hush = 2500 / this.spec.rate + HUSH_MS;
    if (this.rtt > 0 && now - this.frameAt > hush && now - this.unackedAt > hush + this.rtt) {
      this.slowUntil = now + 1000;
      return Math.max(gap, HUSH_UP_MS);
    }
    return now < this.slowUntil ? Math.max(gap, 1000 / (this.limits().frames * HUSH_SHARE)) : gap;
  }

  private upload(now: number, force: boolean): void {
    const resend = this.lastSent > this.ack && this.overdue(now);
    if (resend) this.reclaim();
    const claim = this.claimed < this.lastCmd && (this.claimDue || this.claimId !== 0 || now - this.lastClaimAt >= CLAIM_MS);
    if (this.lastCmd <= this.lastSent && !force && !resend && !claim) return;
    if (!force && now - this.lastUpAt < this.upGap(now)) return;
    if (resend) this.lastSent = this.ack;
    let appOwn = false;
    for (const c of this.own) if (c.kind.authority === "app") appOwn = true;
    if (!appOwn) return;
    const newest = this.lastCmd;
    if (newest === -Infinity) return;
    let from = Math.max(this.lastSent + 1, this.ack + 1, newest - UPLOAD_SPAN, this.ct - RING + 2);
    const max = this.limits().bytes;
    for (;;) {
      const w = this.buildUpload(from, newest, claim);
      if (!w) return;
      if (w.n > max) {
        if (from >= newest) return;
        else from += Math.max(1, Math.ceil((newest - from) / 4));
        continue;
      }
      const app = this.own.filter((c) => c.kind.authority === "app" && c.me);
      const next = claim ? this.writeClaims(w, app, max) : null;
      const frame = w.finish();
      if (!this.out(frame)) return;
      this.stats.uploads++;
      this.stats.upBytes += frame.length;
      this.lastSent = newest;
      this.lastUpAt = now;
      if (next) {
        if (this.claimId === 0) {
          this.claimFrom = newest;
          this.claimDue = false;
        }
        this.claimId = next.id;
        this.claimKey = next.key;
        if (next.id === 0) {
          this.lastClaimAt = now;
          this.claimed = this.claimFrom;
        }
      }
      return;
    }
  }

  private buildUpload(from: number, newest: number, claim: boolean): Writer | null {
    const size = this.spec.inputSize;
    const ticks: number[] = [];
    for (let t = from; t <= newest; t++) {
      const slot = ((t % RING) + RING) % RING;
      if (this.ringTick[slot] === t) ticks.push(t);
    }
    if (ticks.length === 0 && !claim) return null;
    const first = ticks[0] ?? newest;
    const firstSlot = ((first % RING) + RING) % RING;
    const w = new Writer(128);
    w.u8(UP_COMMANDS);
    w.u16(first);
    w.u8(this.gen);
    let seen = this.ringSeen[firstSlot] ?? 0;
    let back = this.ringBack[firstSlot] ?? 0;
    w.u16(Number.isFinite(seen) ? seen : 0);
    w.u8(back);
    const runsAt = w.mark();
    w.u8(0);
    let runs = 0;
    let t = first;
    let i = 0;
    while (i < ticks.length) {
      const tick = ticks[i] ?? 0;
      if (tick > t) {
        let gap = tick - t;
        while (gap > 0) {
          const g = Math.min(127, gap);
          w.u8(128 | g);
          runs++;
          gap -= g;
        }
        t = tick;
      }
      const slot = ((tick % RING) + RING) % RING;
      const s2 = this.ringSeen[slot] ?? 0;
      const b2 = this.ringBack[slot] ?? 0;
      if (s2 !== seen || b2 !== back) {
        seen = s2;
        back = b2;
        w.u8(0);
        w.u16(Number.isFinite(seen) ? seen : 0);
        w.u8(back);
        runs++;
      }
      let n = 1;
      while (
        n < 127 &&
        i + n < ticks.length &&
        ticks[i + n] === tick + n &&
        this.ringSeen[((tick + n) % RING + RING) % RING] === seen &&
        this.ringBack[((tick + n) % RING + RING) % RING] === back &&
        sameBytes(this.ringIn, slot * size, this.ringIn, (((tick + n) % RING + RING) % RING) * size, size)
      )
        n++;
      w.u8(n);
      w.bytes(this.ringIn.subarray(slot * size, slot * size + size));
      runs++;
      i += n;
      t = tick + n;
    }
    if (runs > 255) return null;
    w.patch8(runsAt, runs);
    return w;
  }

  private writeClaims(w: Writer, app: readonly CEnt[], max: number): { id: number; key: number } | null {
    const dims = this.spec.dims;
    let i = Math.max(0, app.findIndex((c) => c.id === this.claimId));
    let key = app[i]?.id === this.claimId ? this.claimKey : 0;
    let wrote = false;
    for (; i < app.length; i++, key = 0) {
      const c = app[i];
      const me = c?.me;
      if (!c || !me) continue;
      const head = dims.length + 1;
      const all = head + c.kind.size - 3;
      const n = Math.min(all - key, Math.floor((max - w.n - (wrote ? 4 : 5)) / 4));
      if (n <= 0) return wrote ? { id: c.id, key } : null;
      if (!wrote) w.u8(0);
      wrote = true;
      w.id(c.id);
      w.u8(key);
      w.u8(n);
      for (const end = key + n; key < end; key++) {
        const d = dims[key];
        if (d) w.f32(numValue(me[d]));
        else if (key === dims.length) w.id(parentOf(me));
        else writeKey(w, c.kind, key - head + 3, numValue(me[c.kind.keys[key - head + 3] ?? ""]));
      }
      if (key < all) return { id: c.id, key };
    }
    return { id: 0, key: 0 };
  }

  private reportUp(now: number): void {
    if (now - this.lastReportAt < 1000 / this.spec.up) return;
    const list: CEnt[] = [];
    for (const c of this.own) {
      if (c.kind.authority !== "player" || !c.me) continue;
      readValues(c.me, c.kind, this.after);
      const n = 3 + c.kind.fields.length;
      if (c.report && !c.said && now < c.sureAt && c.report[n] === parentOf(c.me) && sameValues(c.report, this.after, n)) continue;
      list.push(c);
    }
    if (list.length === 0) return;
    list.sort((a, b) => (this.reportedAt.get(a) ?? -Infinity) - (this.reportedAt.get(b) ?? -Infinity));
    const max = this.limits().bytes;
    const tick = Number.isFinite(this.ct) ? this.ct : 0;
    const one = new Writer(64);
    const w = new Writer(128);
    const batch: CEnt[] = [];
    const flush = (): boolean => {
      if (batch.length === 0) return true;
      w.patch8(4, batch.length);
      if (!this.out(w.finish())) return false;
      this.lastReportAt = now;
      this.stats.uploads++;
      for (const c of batch) {
        if (!this.reported(c, now)) continue;
        this.lastNews = Math.max(this.lastNews, tick);
        if (this.unackedAt === Infinity) this.unackedAt = now;
      }
      batch.length = 0;
      return true;
    };
    const start = () => {
      w.reset();
      w.u8(UP_REPORT);
      w.u16(tick);
      w.u8(this.gen);
      w.u8(0);
    };
    start();
    for (const c of list) {
      if (batch.length === 255) {
        if (!flush()) return;
        start();
      }
      this.writeReport(one.reset(), c);
      if (one.n + 5 > max) {
        this.codeFailed(new RangeError(`world kind "${c.kind.name}": one entity's report is ${one.n + 5} bytes, over the ${max} a frame can carry, so its player's moves stop reaching your process; give the kind fewer fields`));
        continue;
      }
      if (w.n + one.n > max) {
        if (!flush()) return;
        start();
      }
      w.bytes(one.buf.subarray(0, one.n));
      batch.push(c);
    }
    flush();
  }

  private writeReport(w: Writer, c: CEnt): void {
    const me = c.me;
    if (!me) return;
    const parent = parentOf(me);
    w.id(c.id);
    w.u8((parent ? U_PARENT : 0) | (c.said ? U_CUES : 0) | (c.fixGen >= 0 ? U_HEARD : 0));
    if (c.fixGen >= 0) w.u32(c.fixGen);
    if (parent) w.id(parent);
    if (c.said) w.varint(c.said);
    for (const d of this.spec.dims) writeQ(w, qpos(numValue(me[d]), this.spec), this.spec);
    for (let i = 0; i < c.kind.maskBytes; i++) w.u8(i === c.kind.maskBytes - 1 && c.kind.fields.length % 8 ? (1 << c.kind.fields.length % 8) - 1 : 255);
    for (const f of c.kind.fields) writeField(w, f.type, numValue(me[f.name]), this.spec);
  }

  private reported(c: CEnt, now: number): boolean {
    const me = c.me;
    if (!me) return false;
    this.reportedAt.set(c, now);
    const n = 3 + c.kind.fields.length;
    readValues(me, c.kind, this.after);
    const last = c.report;
    let news = c.said !== 0 || (last !== null && last[n] !== parentOf(me));
    c.said = 0;
    for (let i = 0; last && i < n; i++) {
      const type = c.kind.fields[i - 3]?.type ?? "num";
      if (quantField(type, last[i] ?? 0, this.spec) !== quantField(type, this.after[i] ?? 0, this.spec)) news = true;
    }
    c.sureAt = news || !last ? now + SURE_MS : Infinity;
    c.report ??= new Float64Array(n + 1);
    c.report.set(this.after.subarray(0, n));
    c.report[n] = parentOf(me);
    return news;
  }

  private drawAll(now: number, dt: number): void {
    const target = Math.max(this.baseMargin(), this.lateMax * Math.exp(-(now - this.lateAt) / LATE_DECAY_MS) + this.gapMs + LATE_ROOM);
    if (this.marginMs < target) this.marginMs = Math.min(target, this.marginMs + dt * MARGIN_GROW);
    else this.marginMs = Math.max(target, this.marginMs - dt * MARGIN_RATE);
    this.glideKeep = Math.exp(-dt / GLIDE_MS);
    this.smooth = 1 - Math.exp(-dt / REMOTE_SMOOTH_MS);
    this.fieldLag = this.trailing(dt);
    const frameId = now;
    for (const c of this.own) {
      let on = c.me?.parent ?? null;
      for (let i = 0; i < 16 && on !== null; i++) {
        const p = this.ents.get(on);
        if (!p || p.under === frameId) break;
        p.under = frameId;
        on = p.pred ? p.me?.parent ?? null : p.parent;
      }
    }
    for (const c of this.ents.values()) {
      if (c.removeAt <= now) {
        this.playCues(c, Infinity, now);
        this.ents.delete(c.id);
        this.gone(c);
        continue;
      }
      this.place(c, now, dt, frameId);
    }
    for (const c of this.waiting) this.rebase(c);
    for (const c of this.ents.values()) {
      if (c.local && c.local.linked !== 0) {
        const real = this.ents.get(c.local.linked);
        if (!real || real.clock.now(now) - this.marginMs >= real.firstStamp) {
          if (real && real.veiled === c.id) this.unveil(real, c);
          else this.removeLocal(c);
        }
      }
    }
  }

  private unveil(real: CEnt, local: CEnt): void {
    real.glide[0] = local.out.x - real.out.x + (real.glide[0] ?? 0);
    real.glide[1] = local.out.y - real.out.y + (real.glide[1] ?? 0);
    real.glide[2] = local.out.z - real.out.z + (real.glide[2] ?? 0);
    real.veiled = 0;
    this.bus.emit("add", real.out);
    this.removeLocal(local);
  }

  private place(c: CEnt, now: number, dt: number, frameId: number): void {
    if (c.drawn === frameId) return;
    const before = c.drawn !== -1;
    c.drawn = frameId;
    const k = c.kind;
    const out = c.out;
    let lx = 0;
    let ly = 0;
    let lz = 0;
    let vx = 0;
    let vy = 0;
    let vz = 0;
    if (c.pred && c.me) {
      const p = this.pos;
      this.render(c, p);
      out.tick = this.drawnTick();
      lx = p[0] ?? 0;
      ly = p[1] ?? 0;
      lz = p[2] ?? 0;
      const me = c.me;
      vx = (me.x - (c.prev[0] ?? 0)) / this.spec.dt;
      vy = (me.y - (c.prev[1] ?? 0)) / this.spec.dt;
      vz = (me.z - (c.prev[2] ?? 0)) / this.spec.dt;
      for (const f of k.fields) out.fields[f.name] = numValue(me[f.name]);
      this.playCues(c, Infinity, now);
    } else if (c.local && c.me) {
      out.tick = this.ct;
      lx = c.me.x;
      ly = c.me.y;
      lz = c.me.z;
      for (const f of k.fields) out.fields[f.name] = numValue(c.me[f.name]);
    } else {
      c.ride += ((c.under === frameId ? 1 : 0) - c.ride) * (1 - this.glideKeep);
      const lag = c.lag;
      const slow = (c.frames - 1) * this.gapMs;
      if (dt > 0 && lag !== slow) c.lag = lag < slow ? Math.min(slow, lag + dt * LAG_GROW) : Math.max(slow, lag - dt * LAG_RATE);
      const drawAt = c.clock.draw(now, this.marginMs) - this.marginMs - c.lag + c.ride * ((this.spec.drawn ? 0 : REMOTE_SMOOTH_MS) + c.clock.behind());
      let at = drawAt > -Infinity ? drawAt / this.spec.stepMs : out.tick;
      if (k.computed) at = this.drawnTick() + 1;
      let src = 0;
      let cut = false;
      let on = c.parent;
      const v = this.vals;
      const nf = k.fields.length;
      const seenAt = (c.fieldsAt = Math.max(c.fieldsAt, drawAt - this.fieldLag));
      let placed: Held | null = null;
      let ended = false;
      for (const h of c.held) {
        const end = h.answer ? h.answer.stamp * this.spec.stepMs : Infinity;
        if (drawAt >= end) h.placing = false;
        if (seenAt >= end) h.showing = false;
        if (h.placing) placed = h;
        if (!h.placing && !h.showing && !h.reading) ended = true;
      }
      if (ended) c.held = c.held.filter((h) => h.placing || h.showing || h.reading);
      if (placed) {
        src = placed.answer ? 2 : 1;
        const i = placed.answer ? c.raw.find(placed.answer.stamp, placed.answer.frame) : -1;
        for (let j = 0; j < 3; j++) v[j] = i >= 0 ? c.raw.value(i, j) : (placed.vals[j] ?? 0);
        on = i >= 0 ? c.raw.value(i, 3 + nf) || null : placed.parent;
      } else {
        const { hop } = c.draw;
        c.draw.read(drawAt);
        cut = c.draw.hop > hop;
        if (cut) c.glide.fill(0);
        v[0] = c.draw.x;
        v[1] = c.draw.y;
        v[2] = c.draw.z;
        vx = c.draw.vx;
        vy = c.draw.vy;
        vz = c.draw.vz;
      }
      let fi = -1;
      let next = -1;
      const first = c.raw.line(c.raw.n);
      for (let i = c.raw.n - 1; i >= first; i--) {
        if (c.raw.stamp(i) * this.spec.stepMs <= drawAt) {
          fi = i;
          break;
        }
        if (next < 0 || c.raw.stamp(i) < c.raw.stamp(next)) next = i;
      }
      let turn = 0;
      if (fi >= 0 && next >= 0 && !k.computed && !(src === 0 && c.draw.held)) {
        const end = c.raw.stamp(next) * this.spec.stepMs;
        const span = end - c.raw.stamp(fi) * this.spec.stepMs;
        turn = Math.max(0, 1 - (end - drawAt) / (span > GAP_MS ? SPAN_MS : span));
      }
      fi = Math.max(first, fi);
      let si = fi;
      while (si > first && c.raw.stamp(si) * this.spec.stepMs > seenAt) si--;
      for (let j = 0; j < nf; j++) {
        const turns = !k.computed && k.fields[j]?.type === "angle";
        v[3 + j] = c.raw.value(turns ? fi : si, 3 + j);
        if (turns && turn > 0) v[3 + j] = turnTo(v[3 + j] ?? 0, c.raw.value(next, 3 + j), turn);
      }
      let set = 0;
      for (const h of c.held) {
        if (!h.showing) continue;
        const i = h.answer ? c.raw.find(h.answer.stamp, h.answer.frame) : -1;
        for (let j = 0; h.bits >> j; j++) if (h.bits & (1 << j)) v[3 + j] = i >= 0 ? c.raw.value(i, 3 + j) : (h.vals[3 + j] ?? 0);
        set |= h.bits;
      }
      if (k.computed) {
        const view = (c.calc ??= makeEnt(k, c.id, c.owner, c.parent));
        view.parent = c.parent;
        for (const key of k.keys) view[key] = 0;
        for (let j = 0; j < k.fields.length; j++) {
          const f = k.fields[j];
          if (f) view[f.name] = v[3 + j] ?? 0;
        }
        this.compute(view, k, this.drawnTick() + 1);
        v[0] = view.x;
        v[1] = view.y;
        v[2] = view.z;
        src = 3;
        on = c.parent;
      }
      this.rehang(c, on);
      out.parent = on;
      const tx = v[0] ?? 0;
      const ty = v[1] ?? 0;
      const tz = v[2] ?? 0;
      if (c.hasShown && src !== c.source) {
        const gx = (c.shown[0] ?? 0) - tx;
        const gy = (c.shown[1] ?? 0) - ty;
        const gz = (c.shown[2] ?? 0) - tz;
        if (span3(gx, gy, gz) <= (c.source === HANDED ? this.reach(c) : GLIDE_FAR)) {
          c.glide[0] = gx;
          c.glide[1] = gy;
          c.glide[2] = gz;
        } else if (c.source === HANDED) c.glide.fill(0);
      }
      c.source = src;
      if (c.dry) c.chase = c.top > 0;
      c.dry = false;
      if (src !== 0 || cut || c.under === frameId) c.chase = false;
      if (dt > 0) {
        const keep = this.glideKeep;
        for (let i = 0; i < 3; i++) {
          const g = (c.glide[i] ?? 0) * keep;
          c.glide[i] = Math.abs(g) < GLIDE_REST ? 0 : g;
        }
      }
      let sx = tx + (c.glide[0] ?? 0);
      let sy = ty + (c.glide[1] ?? 0);
      let sz = tz + (c.glide[2] ?? 0);
      let ease = src !== 0 && c.hasShown && dt > 0 && !k.computed ? this.smooth : 1;
      if (src === 0 && c.hasShown && dt > 0 && !k.computed && !cut) {
        const px = c.shown[0] ?? 0;
        const py = c.shown[1] ?? 0;
        const pz = c.shown[2] ?? 0;
        const ex = sx - px;
        const ey = sy - py;
        const ez = sz - pz;
        const left = span3(ex, ey, ez);
        if (left <= REMOTE_SNAP || (c.chase && (k.hop !== null || c.walked))) {
          let f = this.smooth;
          const pace = drawAt < c.until ? c.top : Math.max(c.top, span3(vx, vy, vz) / 1000);
          const most = dt * (pace * CHASE + left / CHASE_MS);
          if (c.chase && left * f > most) f = most / left;
          else if (drawAt >= c.until) c.chase = false;
          sx = px + (sx - px) * f;
          sy = py + (sy - py) * f;
          sz = pz + (sz - pz) * f;
          at = out.tick + (at - out.tick) * f;
          ease = f;
        }
      }
      for (let j = 0; ease < 1 && j < nf; j++) {
        const a = k.fields[j];
        if (a?.type === "angle" && !(set & (1 << j))) v[3 + j] = turnTo(out.fields[a.name] ?? 0, v[3 + j] ?? 0, ease);
      }
      for (let j = 0; j < k.fields.length; j++) {
        const f = k.fields[j];
        if (f) out.fields[f.name] = v[3 + j] ?? 0;
      }
      out.tick = at;
      c.shown[0] = sx;
      c.shown[1] = sy;
      c.shown[2] = sz;
      c.hasShown = c.draw.n > 0 || src !== 0;
      lx = sx;
      ly = sy;
      lz = sz;
      this.playCues(c, seenAt, now);
    }
    if (c.pred) {
      c.shown[0] = lx;
      c.shown[1] = ly;
      c.shown[2] = lz;
      c.hasShown = true;
    }
    let wx = lx;
    let wy = ly;
    let wz = lz;
    const pid = c.pred || c.local ? c.parent : c.on;
    if (pid !== null) {
      const p = this.ents.get(pid);
      if (p && p !== c && !p.placing) {
        c.placing = true;
        this.place(p, now, dt, frameId);
        c.placing = false;
        wx += p.wx;
        wy += p.wy;
        wz += p.wz;
      } else if (p && before) {
        wx = c.wx;
        wy = c.wy;
        wz = c.wz;
      }
    }
    if (c.swap || c.turn) {
      let ex = 0;
      let ey = 0;
      let ez = 0;
      if (c.swap) {
        ex = c.want.x - wx;
        ey = c.want.y - wy;
        ez = c.want.z - wz;
      } else {
        const { left, me } = c;
        const old = left.on === null ? undefined : this.ents.get(left.on);
        if (old && old !== c && !old.placing) {
          c.placing = true;
          this.place(old, now, dt, frameId);
          c.placing = false;
          const f = left.tick - this.drawnTick();
          ex = old.wx - left.at.x + left.slip.x * f;
          ey = old.wy - left.at.y + left.slip.y * f;
          ez = old.wz - left.at.z + left.slip.z * f;
        }
        if (me && pid !== null && c.stood.on === pid) {
          ex += lx - wx + c.stood.x - me.x;
          ey += ly - wy + c.stood.y - me.y;
          ez += lz - wz + c.stood.z - me.z;
        }
      }
      c.swap = c.turn = false;
      if (Math.max(Math.abs(ex), Math.abs(ey), Math.abs(ez)) <= k.snap) {
        c.err[0] = (c.err[0] ?? 0) + ex;
        c.err[1] = (c.err[1] ?? 0) + ey;
        c.err[2] = (c.err[2] ?? 0) + ez;
        wx += ex;
        wy += ey;
        wz += ez;
      }
    }
    if (c.pred) {
      const { pace } = c;
      const far = !before || Math.max(Math.abs(wx - c.wx), Math.abs(wy - c.wy), Math.abs(wz - c.wz)) > (k.hop ? k.hop.tick + k.hop.room : k.snap);
      pace.x = far ? 0 : wx - c.wx;
      pace.y = far ? 0 : wy - c.wy;
      pace.z = far ? 0 : wz - c.wz;
    }
    c.wx = wx;
    c.wy = wy;
    c.wz = wz;
    out.x = wx;
    out.y = wy;
    out.z = wz;
    const flat = this.spec.axes === "xy";
    const speed = flat ? Math.sqrt(vx * vx + vy * vy) : Math.sqrt(vx * vx + vz * vz);
    out.speed = speed;
    if (speed > 0.05) out.yaw = flat ? atan2(vy, vx) : atan2(vx, vz);
  }
}

export function joinWorld<D>(def: WorldDef<D>, port: ClientPort, opts?: { lag?: number }): ClientWorld<D> {
  return new Client(def, port, opts);
}
