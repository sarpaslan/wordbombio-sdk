import {
  A_BY,
  A_OWNER,
  A_PARENT,
  A_ZONE,
  bytesOf,
  chunk,
  DOWN_BYTES,
  DOWN_DELTA,
  DOWN_FIX,
  DOWN_SYNC,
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
  UP_ASK,
  UP_PIECES,
  UP_DELTAS,
  S_AFTER,
  sameBytes,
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
  writeKeys,
  Writer,
} from "./codec.js";
import {
  addCue,
  adds,
  cueTarget,
  decodeInput,
  doubts,
  FINE,
  LATE_MS,
  makeEnt,
  makeInput,
  makeSpec,
  neutral,
  numValue,
  packInput,
  int32,
  Q16,
  loops,
  parentOf,
  positionOf,
  pending,
  refuseLoops,
  qpos,
  quantField,
  readExact as readKey,
  readField,
  readQ,
  readValues,
  sameValues,
  settle,
  showValues,
  STALL_MS,
  untouched,
  writeExact as writeKey,
  writeField,
  writeQ,
  type About,
  type KindSpec,
  type Spec,
} from "./def.js";
import { Bus } from "./bus.js";
import { C_FAR, C_REC, C_SMALL, Crowd, Grid, LOOK_TURNS, Out, paceIndex, PACES, PARTS, RANK_TURNS, slowestPace, leaveTier, type Sheet, Tier, track, Viewer, type Track } from "./crowd.js";
import { fastKind, measureSlowly, type Fast } from "./fast.js";
import { KitState } from "./kit.js";
import { Trail } from "./trail.js";
import type {
  Ent,
  Point,
  HostEvents,
  HostPort,
  HostStats,
  HostWorld,
  Input,
  SpawnInit,
  StepWorld,
  WorldDef,
  WorldPerson,
} from "./types.js";

const KEEP_MS = 2250;
const KEEP_MAX = 16384;
const HOST_TRAIL = 64;
const PAST = 32;
const PAST_TICKS = 3;
const MAX_TICKS = 5;
const KEEP_MAGIC = 0x58;
const DATA_WARN = KEEP_MAX / 2;
const WINDOW_MS = 1000;
const SYNC_GAP_MS = 2000;
const PIECES_MS = 5000;
const AGAIN_BYTES = 16_384;
const AGAIN_LEAST = 1024;
const LOG_COUNT = 64;
const LOG_BYTES = 65_536;
const WIRE_AGE = 0x7000;
const PAUSE_MS = 40;
const EXTRA = 2;
const ROOM_SEATS = 32;
const STUCK_MS = 5000;
const SET_KEYS: readonly string[] = ["parent"];
const SPAWN_KEYS: readonly string[] = ["owner", "parent", "zone"];
const OWN_EXTRA = 4;
const ECHO_MS = 1000;
const ECHO_MAX = 16000;
const FIX_MS = 1000;
const dueIn = (tries: number): number => FIX_MS * 2 ** Math.min(tries + 1, 4);
const REACH_MS = 5000;
const CALM_MS = 10000;
const PART = 1.5;
const STAY = 1.2;
const VIEW_MS = 250;
const STALE_MS = 2000;
const HAIR_MS = 1e-6;
const CROWD_SLOWEST_MS = 250;
const CROWD_CALM_MS = 1500;
const CROWD_HURRY = 0.9;
const CROWD_FEEL = 0.2;
const CROWD_FULL = 1.1;
const BEEN = 4096;
const WHOLE = 4;
const ADDED = 5;

interface Held {
  frame: number;
  stamp: number;
  place: boolean;
  bits: number;
  vals: Float64Array | null;
}

interface Hands {
  by: string | null;
  was: string | null;
  told: number;
  frame: number;
  shift: number;
  lent: boolean;
  news: boolean;
  line: boolean;
  at: number;
  readonly q: Int32Array;
  readonly f: Float64Array;
  parent: number;
  setAt: number;
  setFrame: number;
}

interface Sum {
  by: number;
  last: number;
}

interface Unsure {
  gen: number;
  at: number;
  tries: number;
}

interface Owe {
  gen: number;
  next: number;
  at: number;
  named: Set<number>;
  sent: Map<number, number>;
  known: Float64Array;
}

interface Apart extends Point {
  on: number;
  since: number;
}

interface HEnt {
  id: number;
  seq: number;
  active: boolean;
  out: Out;
  kind: KindSpec;
  me: Ent;
  zone: number;
  stamp: number;
  born: boolean;
  removed: boolean;
  sentQ: Int32Array;
  sentF: Float64Array;
  sentParent: number;
  cues: number;
  about: number;
  goneIn: number;
  force: boolean;
  dirty: boolean;
  trail: Trail;
  held: Map<string, Held[]>;
  awake: boolean;
  drive: Uint8Array | null;
  rest: boolean;
  fixDue: boolean;
  again: boolean;
  by: { id: number; c: number; k: number } | null;
  reportTick: number;
  placed: number;
  owe: Owe | null;
  since: number;
  stood: Point & { on: number | null };
  apart: Apart | null;
  hands: Hands | null;
  ve: ViewEntry | null;
}

interface Audience {
  key: string;
  zones: Set<number>;
  sids: Set<string>;
  n: number;
  known: Set<number>;
  log: Uint8Array[];
  logBytes: number;
  echoAt: number;
  echoGap: number;
  view: View | null;
}

interface View {
  sid: string;
  focus: HEnt | Point | null;
  from: Point[];
  near: Set<number> | null;
  list: HEnt[] | null;
  sight: Viewer<HEnt, Face> | null;
}

interface Ids {
  has(id: number): boolean;
}

interface Group {
  zones: Set<number>;
  views: View[];
  from: Point[];
}

interface Player {
  sid: string;
  last: number;
  gen: number;
  seen: number;
  back: number;
  heard: number;
  aud: Audience;
  askAt: number;
  syncAt: number;
  syncSet: number;
  syncTick: number;
  again: number;
  againAt: number;
  pieces: Uint8Array[];
  pieceAt: number;
  needSync: boolean;
  waits: boolean;
  owed: boolean;
  synced: boolean;
  stale: boolean;
  warned: boolean;
  slack: number;
  slackAt: number;
  stalled: boolean;
  ents: Set<HEnt>;
  order: HEnt[] | null;
  extraAt: number[];
  sentAt: number[];
  stuckAt: number;
  unsure: Map<HEnt, Unsure>;
  sure: HEnt[];
  genAt: number;
  robbed: number;
}

interface Face extends WorldPerson {
  name: string;
  language: string;
  look: string;
  readonly ents: Set<HEnt>;
  here: boolean;
  fresh: boolean;
  version: number;
}

interface Rec {
  e: HEnt;
  q: [number, number, number];
  f: Float64Array;
  mask: number;
  moved: boolean;
  far: boolean;
  parent: boolean;
}

interface ViewEntry {
  h: HEnt;
  view: Ent;
  orig: Float64Array;
  parent: number | null;
  n: number;
  at: number;
  serial: number;
  sums: Map<number, Sum> | null;
  hand: boolean;
  fair: boolean;
  stale: boolean;
}

interface StepCall {
  me: Ent;
  self: HEnt | null;
  p: Player | null;
  tick: number;
  seen: number;
  back: number;
  serial: number;
  list: ViewEntry[];
  count: number;
  cues: number;
  about: About<HEnt>[];
  spawned: number;
  touched: boolean;
  freed: HEnt[];
  data: unknown;
}

function acts(e: HEnt): boolean {
  return !e.removed && ((e.drive !== null && (e.hands === null || !e.me.owner)) || (e.awake && !e.me.owner));
}

function makeHands(k: KindSpec, lent: boolean): Hands | null {
  if (!k.takes) return null;
  return { by: null, was: null, told: -Infinity, frame: -Infinity, shift: 0, lent, news: false, line: false, at: 0, q: new Int32Array(3), f: new Float64Array(k.fields.length), parent: 0, setAt: -Infinity, setFrame: -Infinity };
}

function putAt(e: Ent, at: Point, on: number | null): void {
  e.parent = on;
  e.x = at.x;
  e.y = at.y;
  e.z = at.z;
}

function stampAt(e: HEnt, tick: number): number {
  return e.hands ? tick - e.hands.shift : tick;
}

class Host<D> implements HostWorld<D> {
  readonly spec: Spec;
  readonly stats: HostStats = { frames: 0, bytes: 0, fixes: 0, syncs: 0, commands: 0, dropped: 0, stalls: 0 };
  private readonly bus = new Bus<HostEvents>();
  private readonly ents = new Map<number, HEnt>();
  private readonly byKind = new Map<string, Set<HEnt>>();
  private readonly players = new Map<string, Player>();
  private readonly audiences = new Map<string, Audience>();
  private readonly dirty = new Set<HEnt>();
  private readonly asides = new Set<HEnt>();
  private readonly faces = new Map<string, Face>();
  private newFaces = 0;
  private readonly roams: boolean;
  private lookAgain = false;
  private readonly crowd: Crowd<HEnt, Face> | null;
  private readonly active: HEnt[] = [];
  private turnAt = -1;
  private seqs = 0;
  private dataSerial = 0;
  private readonly fast: Fast[];
  private readonly joins: Trail[] = [];
  private readonly been = new Set<string>();
  private factor: ((entity: Ent, sid: string, distance: number) => number) | null = null;
  private gens = -1;
  private readonly gone: HEnt[] = [];
  private fresh: HEnt[] = [];
  private readonly kit: KitState;
  private readonly input: Input;
  private readonly w = new Writer(512);
  private readonly before: Float64Array;
  private readonly after: Float64Array;
  private readonly readBuf: Float64Array;
  private readonly neutralBytes: Uint8Array;
  private readonly t0: number;
  private base = 0;
  private nextId = 1;
  private tickRun = 0;
  private ticking = false;
  private pumping = false;
  private rested = -Infinity;
  private timer: (() => void) | null = null;
  private timerAt = Infinity;
  private lastFlush = -Infinity;
  private interval: number;
  private calmAt = -Infinity;
  private lastKeep = -Infinity;
  private keepDirty = false;
  private dataVersions: { tick: number; json: string; value: D | undefined }[] = [];
  private readonly regive = new Set<number>();
  private dataDirty = false;
  private readonly sentAt: number[] = [];
  private readonly extraAt: number[] = [];
  private deltaFrames = 1;
  stuckAt = Infinity;
  private stuckTold = false;
  private keepFree = 0;
  private partSet = 0;
  private firstN = 0;
  private viewN = 0;
  private call: StepCall | null = null;
  private readonly calls: StepCall;
  private disposed = false;
  private readonly sw: StepWorld<unknown>;
  private readonly failures = new Set<string>();
  private serial = 0;
  private dataWarned = false;
  private keepFull = false;
  private keptOnce = false;
  private restored: Set<HEnt> | null = null;
  private keptPresent: Set<string> | null = null;

  constructor(def: WorldDef<D>, private readonly port: HostPort) {
    this.spec = makeSpec(def);
    this.crowd = port.strict && this.spec.near ? new Crowd(new Grid<HEnt>(this.spec.reach, this.spec.axes === "xy"), Math.max(...this.spec.kinds.map((k) => k.fields.length))) : null;
    this.fast = this.spec.kinds.map((k) => fastKind(k, this.spec));
    this.factor = port.prefer ? (entity, sid) => port.prefer?.(entity, sid) ?? 1 : null;
    this.roams = this.spec.near && this.spec.kinds.some((k) => k.computed);
    for (const doubt of doubts(def)) this.warn(doubt);
    if (typeof def.size === "number" && def.size > this.spec.unit * FINE) console.warn(`[wordbomb world] size ${def.size} is past ${this.spec.unit * FINE}, where positions, kept as 32-bit floats, start moving in steps coarser than unit ${this.spec.unit}; keep the world inside that or use a bigger unit`);
    this.kit = new KitState(this.spec);
    this.input = makeInput(this.spec);
    let size = 3;
    for (const k of this.spec.kinds) {
      size = Math.max(size, k.size);
      this.byKind.set(k.name, new Set());
    }
    this.before = new Float64Array(size);
    this.after = new Float64Array(size);
    this.readBuf = new Float64Array(size + 1);
    this.neutralBytes = new Uint8Array(this.spec.inputSize);
    this.interval = 1000 / this.spec.rate;
    this.t0 = port.now();
    this.sw = this.makeStepWorld();
    this.calls = { me: { id: 0, kind: "", owner: null, parent: null, x: 0, y: 0, z: 0 }, self: null, p: null, tick: 0, seen: 0, back: 0, serial: 0, list: [], count: 0, cues: 0, about: [], spawned: 0, touched: false, freed: [], data: undefined };
    const kept = port.kept();
    if (kept && kept.length > 0) {
      this.lastKeep = this.t0;
      try {
        this.load(kept);
      } catch (e) {
        this.ents.clear();
        this.bus.emit("error", e instanceof Error ? e : new Error(String(e)));
      }
    }
    this.tickRun = this.tick;
    this.schedule();
  }

  get tick(): number {
    return this.base + Math.floor((this.port.now() - this.t0) / this.spec.stepMs + 1e-6);
  }

  get data(): D | undefined {
    return this.dataVersions[this.dataVersions.length - 1]?.value;
  }

  set data(value: D | undefined) {
    const json = value === undefined ? undefined : JSON.stringify(value);
    const parsed: D | undefined = json === undefined ? undefined : JSON.parse(json);
    if (json !== undefined && !this.dataWarned && this.port.keeps !== false && json.length * 3 > DATA_WARN) {
      const size = new TextEncoder().encode(json).length;
      if (size > DATA_WARN) {
        this.dataWarned = true;
        console.warn(`[wordbomb world] world.data is ${size} bytes as JSON, over half of the ${KEEP_MAX} bytes a world can keep with its entities; past ${KEEP_MAX} the world can't be kept and won't resume after your process restarts`);
      }
    }
    const tick = this.tick;
    const late = tick - this.lateTicks();
    this.dataVersions = this.dataVersions.filter((v, i, all) => v.tick < tick && (all[i + 1]?.tick ?? tick) > late);
    this.dataVersions.push({ tick, json: json ?? "", value: parsed });
    this.dataDirty = true;
    this.dataSerial++;
    this.keepDirty = true;
    for (const e of this.ents.values()) if (e.kind.def.tick) this.wakeEnt(e);
    this.schedule();
  }

  private limits(): { frames: number; bytes: number } {
    const l = this.port.limits();
    return { frames: Math.max(1, l.frames || 60), bytes: Math.max(64, l.bytes || 4096) };
  }

  private quickest(): number {
    const { rate } = this.port.limits();
    return 1000 / Math.min(this.spec.rate, rate && rate > 0 ? rate : Infinity);
  }

  private lateTicks(): number {
    return Math.ceil(LATE_MS / this.spec.stepMs);
  }

  private readonly up = (id: number): number | null => {
    const e = this.ents.get(id);
    return e && !e.removed ? e.me.parent : null;
  };

  private warn(text: string, about = text): void {
    let known = said.get(this.spec.def);
    if (!known) said.set(this.spec.def, (known = new Set()));
    if (known.has(about)) return;
    known.add(about);
    console.warn(`[wordbomb world] ${text}`);
  }

  private settled(me: Ent, k: KindSpec, by: string, whose = ""): void {
    const bad = settle(me, k);
    if (bad) this.codeFailed(new RangeError(`${by}${whose && ` of "${whose}"`} set ${bad} of a "${k.name}" to something that isn't a finite number, like 0 / 0, so it became 0`));
  }

  private known(k: KindSpec, values: Record<string, unknown>, extra: readonly string[]): void {
    for (const key in values) {
      const v = values[key];
      if (v === undefined || extra.includes(key) || (typeof v === "number" && k.slots.has(key))) continue;
      const why = k.slots.has(key) ? `${key} is ${String(v)}, not a number` : `it has no field ${key}`;
      this.warn(`a value given to a "${k.name}" was left out: ${why}`, `${k.name}.${key}`);
    }
  }

  private edge(k: KindSpec, key: string, v: number): void {
    const { unit, wide } = this.spec;
    if (wide || Math.abs(v) <= (Q16 + 1) * unit) return;
    this.warn(`${key} of a "${k.name}" is ${v}, past the ${Q16 * unit} that unit ${unit} reaches, so players see it stop there: give the world the size it needs${(k.slots.get(key) ?? 0) > 2 ? ', or use "int" for whole numbers' : ""}`, `${k.name}.${key} edge`);
  }

  private codeFailed(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    const key = `${e.name}: ${e.message}`;
    if (this.failures.has(key)) return;
    if (this.failures.size >= 32) this.failures.clear();
    this.failures.add(key);
    this.bus.emit("error", e);
  }

  on<K extends keyof HostEvents>(event: K, fn: (payload: HostEvents[K]) => void): () => void {
    return this.bus.on(event, fn);
  }

  join(sid: string, who?: Omit<WorldPerson, "sid">): void {
    if (this.disposed) return;
    if (who) this.introduce(sid, who);
    if (this.players.has(sid)) return;
    const aud = this.spec.near ? this.audienceOf(sid) : this.audienceFor([]);
    aud.sids.add(sid);
    const p: Player = {
      sid,
      last: -Infinity,
      gen: 0,
      seen: -Infinity,
      back: 0,
      heard: this.port.now(),
      aud,
      askAt: -Infinity,
      syncAt: -Infinity,
      syncSet: Math.floor(this.port.now()) & 127,
      syncTick: 0,
      again: 0,
      againAt: -Infinity,
      pieces: [],
      pieceAt: -Infinity,
      needSync: this.been.delete(sid),
      waits: false,
      owed: false,
      synced: false,
      stale: false,
      warned: false,
      slack: 0,
      slackAt: 0,
      stalled: false,
      ents: new Set(),
      order: null,
      extraAt: [],
      sentAt: [],
      stuckAt: Infinity,
      unsure: new Map(),
      sure: [],
      genAt: -Infinity,
      robbed: -Infinity,
    };
    for (const e of this.ents.values()) if (e.me.owner === sid && !e.removed) p.ents.add(e);
    this.players.set(sid, p);
    this.keepDirty = true;
    this.schedule();
  }

  private introduce(sid: string, { name, language, look }: Omit<WorldPerson, "sid">): void {
    let face = this.faces.get(sid);
    if (face && face.name === name && face.language === language && face.look === look) {
      face.here = true;
      return;
    }
    if (!face) {
      face = { sid, name, language, look, ents: new Set(), here: true, fresh: false, version: 0 };
      for (const e of this.ents.values()) if (e.me.owner === sid && !e.removed) face.ents.add(e);
      this.faces.set(sid, face);
    }
    Object.assign(face, { name, language, look, here: true });
    if (face.ents.size === 0) return;
    face.version++;
    if (!face.fresh) this.newFaces++;
    face.fresh = true;
    this.schedule();
  }

  private forgetFace(face: Face): void {
    if (face.here || face.ents.size > 0) return;
    if (face.fresh) this.newFaces--;
    this.faces.delete(face.sid);
  }

  leave(sid: string): void {
    const p = this.players.get(sid);
    if (!p) return;
    for (const e of [...p.ents]) if (e.hands?.lent && !e.removed) this.free(e, null);
    this.players.delete(sid);
    if ((p.synced || p.needSync) && this.port.strict) {
      this.been.add(sid);
      for (const old of this.been) {
        if (this.been.size <= BEEN) break;
        this.been.delete(old);
      }
    }
    const face = this.faces.get(sid);
    if (face) {
      face.here = false;
      this.forgetFace(face);
    }
    p.aud.view?.sight?.clear();
    this.leaveAudience(p);
    for (const e of this.ents.values()) e.held.delete(sid);
    this.keepDirty = true;
    this.schedule();
  }

  private leaveAudience(p: Player): void {
    p.aud.sids.delete(p.sid);
    if (p.aud.sids.size === 0) this.audiences.delete(p.aud.key);
  }

  private audienceFor(zones: readonly number[]): Audience {
    const key = zoneKey(zones);
    let aud = this.audiences.get(key);
    if (!aud) {
      this.firstN = (this.firstN + 37) & 255;
      aud = { key, zones: new Set(zones), sids: new Set(), n: this.firstN, known: new Set(), log: [], logBytes: 0, echoAt: Infinity, echoGap: ECHO_MS, view: null };
      for (const e of this.ents.values()) if (e.born && !e.removed && this.visible(e, aud)) aud.known.add(e.id);
      this.audiences.set(key, aud);
    }
    return aud;
  }

  private audienceOf(sid: string): Audience {
    const aud: Audience = { key: `@${sid}`, zones: new Set(), sids: new Set(), n: this.viewN, known: new Set(), log: [], logBytes: 0, echoAt: Infinity, echoGap: ECHO_MS, view: { sid, focus: null, from: [], near: this.crowd ? new Set() : null, list: null, sight: this.crowd ? new Viewer<HEnt, Face>(this.crowd.viewers++) : null } };
    this.audiences.set(aud.key, aud);
    return aud;
  }

  private visible(e: HEnt, aud: Audience): boolean {
    if (e.zone !== 0 && !aud.zones.has(e.zone)) return false;
    const { view } = aud;
    if (view?.sight) return e.kind.near === Infinity || e.me.owner === view.sid || view.sight.tracks.has(e.id) || (view.near?.has(e.id) ?? false);
    return !view?.near || e.kind.near === Infinity || e.me.owner === view.sid || view.near.has(e.id);
  }

  private shownTo(aud: Audience): Set<number> {
    const out = new Set<number>();
    for (const e of aud.view?.list ?? this.ents.values()) if (e.born && !e.removed && this.visible(e, aud)) out.add(e.id);
    return out;
  }

  private place(e: HEnt): Point {
    return e.me.parent === null && !e.kind.computed ? e.me : positionOf(this.current(e), { x: 0, y: 0, z: 0 }, (id) => this.get(id));
  }

  private standing(view: View): Point[] {
    const { focus } = view;
    const from: Point[] = [];
    for (const e of this.players.get(view.sid)?.ents ?? []) if (e.kind.controlled && !e.removed) from.push(this.place(e));
    if (focus && "kind" in focus) {
      if (focus.removed) view.focus = null;
      else from.push(this.place(focus));
    } else if (focus) from.push(focus);
    if (from.length > 0) view.from = from.map(({ x, y, z }) => ({ x, y, z }));
    return [...view.from];
  }

  private see({ zones, views, from }: Group, places: Map<HEnt, Point>): void {
    const was = [...new Set(views.map((view) => view.near))];
    const sids = new Set<string | null>(views.map((view) => view.sid));
    const near = new Set<number>();
    const list: HEnt[] = [];
    for (const view of views) {
      view.near = near;
      view.list = list;
    }
    let carried = false;
    for (const e of this.ents.values()) {
      if (e.removed || (e.zone !== 0 && !zones.has(e.zone))) continue;
      if (e.kind.near < Infinity) {
        if (!sids.has(e.me.owner)) {
          const at = places.get(e);
          const reach = e.kind.near * (was.some((seen) => seen?.has(e.id)) ? STAY : 1);
          if (!at || !within(from, at, reach * reach)) continue;
        }
        near.add(e.id);
      }
      list.push(e);
      if (e.me.parent !== null) carried = true;
    }
    if (!carried) return;
    const has = new Set(list);
    for (const e of list) {
      let up = e.me.parent === null ? null : this.ent(e.me.parent);
      while (up && !has.has(up)) {
        near.add(up.id);
        if (up.zone !== 0 && !zones.has(up.zone)) break;
        has.add(up);
        list.push(up);
        up = up.me.parent === null ? null : this.ent(up.me.parent);
      }
    }
  }

  private seeAll(): void {
    this.lookAgain = false;
    if (this.players.size === 0) return;
    const places = new Map<HEnt, Point>();
    for (const k of this.spec.kinds) if (k.near < Infinity) for (const e of this.pool(k.name)) if (!e.removed) places.set(e, this.place(e));
    const groups: Group[] = [];
    const apart = this.spec.close ** 2;
    for (const aud of this.audiences.values()) {
      if (!aud.view) continue;
      const group: Group = { zones: aud.zones, views: [aud.view], from: this.standing(aud.view) };
      if (group.from.length === 0) {
        aud.view.near = aud.view.list = null;
        if (this.port.strict) this.see(group, places);
        continue;
      }
      for (let i = groups.length - 1; i >= 0; i--) {
        const other = groups[i];
        if (!other || zoneKey([...other.zones]) !== zoneKey([...group.zones])) continue;
        const shared = group.views.some((v) => v.near && other.views.some((o) => o.near === v.near));
        if (!group.from.some((at) => within(other.from, at, shared ? apart * PART ** 2 : apart))) continue;
        groups.splice(i, 1);
        group.views.push(...other.views);
        group.from.push(...other.from);
      }
      groups.push(group);
    }
    for (const group of groups) this.see(group, places);
  }

  focus(sid: string, target: Ent | Point | number | null): void {
    const view = this.players.get(sid)?.aud.view;
    if (!view) return;
    if (target === null) view.focus = null;
    else if (typeof target === "number" || "id" in target) view.focus = this.ent(target);
    else view.focus = { x: numValue(target.x), y: numValue(target.y), z: numValue(target.z) };
    this.lookAgain = true;
    this.schedule();
  }

  prefer(factor: ((entity: Ent, sid: string, distance: number) => number) | null): void {
    this.factor = factor;
  }

  zone(sid: string, zones: readonly number[]): void {
    const p = this.players.get(sid);
    if (!p) return;
    if (p.aud.view) {
      p.aud.zones = new Set(zones);
      if (p.aud.view.sight) p.aud.view.sight.whole = true;
      this.lookAgain = true;
      this.leftBehind(p);
      this.schedule();
      return;
    }
    if (zoneKey(zones) === p.aud.key) return;
    this.leaveAudience(p);
    p.aud = this.audienceFor(zones);
    p.aud.sids.add(sid);
    p.needSync = true;
    this.leftBehind(p);
    this.schedule();
  }

  private leftBehind(p: Player): void {
    for (const e of [...p.ents]) if (e.hands?.lent && !e.removed && e.zone !== 0 && !p.aud.zones.has(e.zone)) this.free(e, null);
  }

  dispose(): void {
    this.disposed = true;
    this.timer?.();
    this.timer = null;
    this.timerAt = Infinity;
    this.players.clear();
    this.ents.clear();
    this.active.length = 0;
    for (const all of this.byKind.values()) all.clear();
    this.dirty.clear();
  }

  private ent(target: Ent | number): HEnt | null {
    const id = typeof target === "number" ? target : target.id;
    const e = this.ents.get(id);
    return e && !e.removed ? e : null;
  }

  get(id: number): Ent | null {
    const e = this.ent(id);
    return e ? this.current(e) : null;
  }

  private current(e: HEnt): Ent {
    if (!e.kind.computed) return e.me;
    const tick = this.call?.tick ?? this.tick;
    const inside = this.call !== null;
    if (!inside) this.beginCall(e.me, e, null, tick, tick, 0, this.dataAt(tick));
    this.compute(e.me, e.kind, tick);
    if (!inside) this.call = null;
    return e.me;
  }

  private pool(kind: string | null | undefined): Iterable<HEnt> {
    return kind === undefined || kind === null ? this.ents.values() : (this.byKind.get(kind) ?? []);
  }

  position(target: Ent | number, out?: Point): Point | null {
    const e = this.ent(target);
    if (!e) return null;
    return positionOf(this.current(e), out ?? { x: 0, y: 0, z: 0 }, (id) => this.get(id));
  }

  all(kind?: string): Ent[] {
    const out: Ent[] = [];
    for (const e of this.pool(kind)) if (!e.removed) out.push(this.current(e));
    return out;
  }

  spawn(kind: string, init: SpawnInit = {}): Ent {
    const back = this.reclaim(kind, init.owner);
    if (back) return back.me;
    const e = this.create(kind, init, null);
    if (!e) throw new RangeError(`world has no kind "${kind}" or no free id`);
    this.schedule();
    return e.me;
  }

  private reclaim(kind: string, owner: unknown): HEnt | null {
    if (!this.restored) return null;
    const who = typeof owner === "string" ? owner : null;
    for (const e of this.restored) {
      if (e.removed || (e.me.owner !== who && !(who === null && e.hands?.lent)) || e.kind.name !== kind) continue;
      this.restored.delete(e);
      return e;
    }
    return null;
  }

  private settleResume(): void {
    const present = this.keptPresent;
    this.restored = null;
    this.keptPresent = null;
    if (!present) return;
    for (const e of [...this.ents.values()]) {
      const owner = e.me.owner;
      if (!e.removed && owner && present.has(owner) && !this.players.has(owner)) this.part(e);
    }
  }

  private create(kind: string, init: SpawnInit, by: HEnt["by"]): HEnt | null {
    const k = this.spec.kindMap.get(kind);
    if (!k || this.ents.size >= 32766) return null;
    let id = this.nextId;
    while (this.ents.has(id)) id = id >= 32767 ? 1 : id + 1;
    this.nextId = id >= 32767 ? 1 : id + 1;
    const owner = typeof init.owner === "string" ? init.owner : null;
    const asked = typeof init.parent === "number" && init.parent > 0 ? init.parent : null;
    const missing = asked !== null && !this.ent(asked);
    if (missing) this.codeFailed(new RangeError(`world.spawn: there's no entity ${asked} (any more) to be the parent of a new "${kind}", so it has none and its x, y and z are a place in the world`));
    const parentId = asked === null || missing || loops(id, asked, this.up) ? null : asked;
    const me = makeEnt(k, id, owner, parentId);
    this.known(k, init, SPAWN_KEYS);
    for (const key of k.keys) {
      const v = init[key];
      if (typeof v === "number") me[key] = v;
    }
    this.settled(me, k, "world.spawn");
    const e: HEnt = {
      id,
      seq: ++this.seqs,
      active: false,
      out: new Out(),
      kind: k,
      me,
      zone: typeof init.zone === "number" && init.zone > 0 && init.zone < 256 ? Math.floor(init.zone) : 0,
      stamp: this.tick,
      born: false,
      removed: false,
      sentQ: new Int32Array(3),
      sentF: new Float64Array(k.fields.length),
      sentParent: 0,
      cues: 0,
      about: 0,
      goneIn: 0,
      force: false,
      dirty: true,
      trail: new Trail(HOST_TRAIL, k.fields.length),
      held: new Map(),
      awake: typeof k.def.tick === "function",
      drive: null,
      rest: true,
      fixDue: false,
      again: false,
      by,
      reportTick: -Infinity,
      placed: this.tick,
      owe: null,
      since: this.tick,
      stood: { x: 0, y: 0, z: 0, on: null },
      apart: null,
      hands: makeHands(k, owner === null),
      ve: null,
    };
    this.ents.set(id, e);
    this.byKind.get(k.name)?.add(e);
    this.dirty.add(e);
    this.fresh.push(e);
    this.keepDirty = true;
    if (owner) this.own(e, owner);
    this.activate(e);
    return e;
  }

  private activate(e: HEnt): void {
    if (e.active || !acts(e)) return;
    e.active = true;
    const { active } = this;
    let lo = 0;
    let hi = active.length;
    if (hi > 0 && (active[hi - 1]?.seq ?? 0) < e.seq) lo = hi;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((active[mid]?.seq ?? 0) < e.seq) lo = mid + 1;
      else hi = mid;
    }
    if (lo === active.length) active.push(e);
    else active.splice(lo, 0, e);
    if (lo <= this.turnAt) this.turnAt++;
  }

  private belong(e: HEnt, sid: string): Player | undefined {
    this.faces.get(sid)?.ents.add(e);
    const p = this.players.get(sid);
    if (p) {
      p.ents.add(e);
      p.order = null;
    }
    return p;
  }

  private own(e: HEnt, sid: string): void {
    const p = this.belong(e, sid);
    if (!e.kind.controlled) return;
    if (e.kind.authority === "player") e.owe = this.owes(e.me, e.kind, true);
    e.fixDue = true;
    if (p && Number.isFinite(p.last)) e.stamp = Math.min(e.stamp, p.last);
  }

  private owes(me: Ent, k: KindSpec, all: boolean): Owe {
    const named = new Set<number>();
    if (all) for (let i = 0; i <= k.size; i++) named.add(i);
    const gen = this.nextGen();
    const owe: Owe = { gen, next: (gen + 1) >>> 0, at: this.port.now(), named, sent: new Map(), known: new Float64Array(k.size + 1) };
    this.shared(owe, me, k);
    return owe;
  }

  private shared(owe: Owe, me: Ent, k: KindSpec): void {
    readValues(me, k, owe.known);
    owe.known[k.size] = parentOf(me);
  }

  private gather(e: HEnt, owe: Owe): void {
    const { named, known } = owe;
    const k = e.kind;
    for (let i = 0; i < k.size; i++) if (numValue(e.me[k.keys[i] ?? ""]) !== known[i]) named.add(i);
    if (parentOf(e.me) !== known[k.size]) named.add(k.size);
    if (named.has(k.size)) for (let i = 0; i < 3; i++) named.add(i);
    else if (named.has(0) || named.has(1) || named.has(2)) named.add(k.size);
  }

  private writeOwe(w: Writer, e: HEnt, owe: Owe): number {
    this.gather(e, owe);
    const gen = owe.named.size > 0 ? owe.next : owe.gen;
    w.u32(owe.gen);
    w.u32(gen);
    writeKeys(w, [...owe.sent.keys(), ...owe.named], e.kind.size + 1);
    writeKeys(w, owe.named, e.kind.size + 1);
    return gen;
  }

  private owed(e: HEnt, owe: Owe, gen: number): void {
    for (const key of owe.named) owe.sent.set(key, gen);
    if (owe.named.size > 0) owe.next = (gen + 1) >>> 0;
    owe.named.clear();
    owe.gen = gen;
    owe.at = this.port.now();
    this.shared(owe, e.me, e.kind);
    e.fixDue = e.again = false;
  }

  private unown(sid: string, e: HEnt): void {
    e.apart = null;
    const face = this.faces.get(sid);
    if (face?.ents.delete(e)) this.forgetFace(face);
    const p = this.players.get(sid);
    if (!p) return;
    p.ents.delete(e);
    p.order = null;
  }

  private rides(e: HEnt): number | null {
    return e.apart ? e.apart.on : e.me.parent;
  }

  private order(p: Player): HEnt[] {
    p.order ??= [...p.ents].sort((a, b) => a.id - b.id);
    return p.order;
  }

  remove(target: Ent | number): void {
    const e = this.ent(target);
    if (!e) return;
    this.kill(e);
    this.schedule();
  }

  private kill(e: HEnt): void {
    e.removed = true;
    e.goneIn = this.call?.serial ?? 0;
    this.dirty.delete(e);
    this.gone.push(e);
    this.keepDirty = true;
    if (e.me.owner) this.unown(e.me.owner, e);
    for (const other of this.asides) {
      if (other.apart?.on !== e.id) continue;
      other.apart = null;
      this.touch(other, true);
    }
    for (const other of this.ents.values()) if (other.me.parent === e.id && !other.removed) this.unparent(other, e);
  }

  private unparent(child: HEnt, parent: HEnt): void {
    if (this.call && child.id === this.calls.me.id && parent.me.parent === child.id) {
      putAt(child.me, child.stood, null);
      this.touch(child, true);
      return;
    }
    const { x, y, z } = this.current(parent);
    child.me.x = Math.fround(child.me.x + x);
    child.me.y = Math.fround(child.me.y + y);
    child.me.z = Math.fround(child.me.z + z);
    const up = parent.me.parent;
    const grand = up !== null && up !== child.id ? this.ent(up) : null;
    child.me.parent = grand ? grand.id : null;
    this.touch(child, true);
  }

  private part(e: HEnt): void {
    if (e.hands?.lent) this.free(e, null);
    else this.kill(e);
  }

  drop(sid: string): void {
    for (const e of [...this.ents.values()]) if (!e.removed && e.me.owner === sid) this.part(e);
    this.schedule();
  }

  private pass(e: HEnt, hands: Hands, sid: string | null, by: string | null): void {
    const old = e.me.owner;
    if (old) this.unown(old, e);
    if (!hands.news) hands.was = old;
    const p = this.players.get(old ?? hands.was ?? "");
    if (p && by !== p.sid) {
      p.robbed = this.tick + 1;
      if (e.dirty) this.reply(p);
    }
    Reflect.set(e.me, "owner", sid);
    hands.by = by;
    hands.news = true;
    hands.told = Infinity;
    e.fixDue = e.again = e.rest = false;
    e.held.clear();
    e.out.hands++;
    if (this.crowd) this.lookAgain = true;
    e.dirty = e.force = true;
    this.dirty.add(e);
    this.keepDirty = true;
  }

  private reply(p: Player): void {
    for (const e of p.ents) {
      if (e.removed || !e.kind.controlled || e.kind.authority !== "app") continue;
      e.stamp = Math.max(e.stamp, p.last);
      e.force = e.dirty = true;
      this.dirty.add(e);
      return;
    }
  }

  private free(e: HEnt, by: string | null): void {
    const { hands } = e;
    if (!hands || !e.me.owner) return;
    const p = this.players.get(e.me.owner);
    if (e.rest) e.stamp = Math.max(e.stamp, p && [...p.ents].some((o) => !o.rest) ? p.last : this.tick);
    this.pass(e, hands, null, by);
    if (by === null) hands.frame = Infinity;
    this.wakeEnt(e);
    this.activate(e);
    hands.shift = acts(e) ? Math.max(0, this.tick - e.stamp) : 0;
  }

  private startLine(e: HEnt, hands: Hands): void {
    hands.line = true;
    hands.frame = Infinity;
    hands.shift = 0;
    hands.at = e.stamp;
    for (let i = 0; i < 3; i++) hands.q[i] = qpos(numValue(e.me[e.kind.keys[i] ?? ""]), this.spec);
    e.kind.fields.forEach((f, i) => {
      hands.f[i] = quantField(f.type, numValue(e.me[f.name]), this.spec);
    });
    hands.parent = parentOf(e.me);
  }

  private grab(target: Ent | number): boolean {
    const { call } = this;
    const v = this.view(typeof target === "number" ? target : target.id);
    const h = v ? this.ents.get(v.id) : undefined;
    if (!call || !h?.hands) return false;
    if (h.me.owner === (call.p?.sid ?? null)) {
      const i = call.freed.indexOf(h);
      if (i >= 0) call.freed.splice(i, 1);
      return true;
    }
    const entry = h.ve;
    if (h === call.self || !entry || entry.serial !== call.serial) return false;
    if (call.p && !entry.fair) {
      call.touched = true;
      call.p.robbed = this.tick + 1;
      return false;
    }
    entry.hand = true;
    return true;
  }

  private letGo(target: Ent | number): void {
    const { call } = this;
    const h = this.ent(target);
    if (!call || !h?.hands || call.freed.includes(h)) return;
    const { owner } = h.me;
    const hand = h.ve?.serial === call.serial && h.ve.hand;
    if (!hand && (!owner || (call.p && owner !== call.p.sid))) return;
    call.freed.push(h);
    if (call.p) call.touched = true;
  }

  private taken(h: HEnt, hands: Hands, v: ViewEntry, call: StepCall, p: Player): void {
    const k = h.kind;
    this.settled(v.view, k, "step", call.me.kind);
    this.pass(h, hands, p.sid, p.sid);
    this.belong(h, p.sid);
    if (v.stale) h.fixDue = true;
    else {
      for (let i = 0; i < 3 + k.fields.length; i++) h.me[k.keys[i] ?? ""] = v.view[k.keys[i] ?? ""] ?? 0;
      h.me.parent = v.view.parent !== v.parent && loops(h.id, v.view.parent, this.up) ? v.parent : v.view.parent;
    }
    for (const f of k.own) h.me[f.name] = 0;
    h.stood.on = h.me.parent;
    if (h.me.parent !== null) positionOf(h.me, h.stood, this.viewOf);
    h.stamp = call.tick;
    hands.lent = true;
    this.startLine(h, hands);
    call.touched = true;
  }

  private freeAll(call: StepCall): void {
    const sid = call.p?.sid ?? null;
    for (const h of call.freed.splice(0)) {
      if (h.removed || !h.me.owner) continue;
      this.free(h, sid);
      if (sid === null) continue;
      hold(h, sid, true, (2 ** h.kind.fields.length - 1) | 0);
      const held = h.held.get(sid)?.[0];
      if (!held) continue;
      const vals = (held.vals = new Float64Array(h.kind.size + 1));
      readValues(h.me, h.kind, vals);
      vals[3 + h.kind.fields.length] = parentOf(h.me);
    }
  }

  give(target: Ent | number, sid: string | null): void {
    const e = this.ent(target);
    if (!e) return;
    const old = e.me.owner;
    if (old === sid) return;
    if (e.hands) {
      if (sid === null) this.free(e, null);
      else {
        const { stamp } = e;
        this.pass(e, e.hands, sid, null);
        this.own(e, sid);
        if (e.stamp < this.tick - 2 * this.spec.tick) e.stamp = stamp;
        this.startLine(e, e.hands);
        const p = this.players.get(sid);
        if (p) p.heard = this.port.now();
      }
      this.schedule();
      return;
    }
    if (old) this.unown(old, e);
    Reflect.set(e.me, "owner", sid);
    e.rest = true;
    e.fixDue = false;
    e.owe = null;
    e.reportTick = -Infinity;
    e.placed = this.tick;
    if (sid) this.own(e, sid);
    this.activate(e);
    e.held.clear();
    e.out.epoch++;
    if (this.crowd) this.lookAgain = true;
    this.regive.add(e.id);
    e.dirty = true;
    this.dirty.add(e);
    this.keepDirty = true;
    this.schedule();
  }

  drive(target: Ent | number, input: Input | null): void {
    const e = this.ent(target);
    if (!e) return;
    if (!input) e.drive = null;
    else {
      const b = new Uint8Array(this.spec.inputSize);
      packInput(this.spec, input, b, 0);
      e.drive = b;
      e.rest = false;
      this.activate(e);
    }
    this.schedule();
  }

  set(target: Ent | number, values: Record<string, number | null>): void {
    const e = this.ent(target);
    if (!e) return;
    this.known(e.kind, values, SET_KEYS);
    const refused = "parent" in values && !this.hang(e, values.parent ?? null);
    for (const [k, v] of Object.entries(values)) {
      const slot = e.kind.slots.get(k);
      if (slot === undefined || typeof v !== "number" || (refused && slot < 3)) continue;
      e.me[k] = v;
      if (slot < 3) e.apart = null;
      e.owe?.named.add(slot);
    }
    if ("parent" in values && !refused) {
      e.apart = null;
      e.owe?.named.add(e.kind.size);
    }
    this.settled(e.me, e.kind, "world.set");
    this.touch(e, true);
    if (e.hands) {
      e.hands.setAt = e.stamp;
      e.hands.setFrame = Infinity;
    }
    this.schedule();
  }

  private hang(e: HEnt, parent: number | null): boolean {
    const p = typeof parent === "number" && parent > 0 ? parent : null;
    const why = p === null ? "" : !this.ent(p) ? "there's no such entity (any more)" : loops(e.id, p, this.up) ? `${e.id} carries it` : "";
    if (!why) {
      e.me.parent = p;
      return true;
    }
    this.codeFailed(new RangeError(`world.set: entity ${p} can't be the parent of ${e.id}: ${why}, so ${e.id} keeps its old parent and place`));
    return false;
  }

  wake(target: Ent | number): void {
    const e = this.ent(target);
    if (!e) return;
    this.wakeEnt(e);
    this.schedule();
  }

  private wakeEnt(e: HEnt): void {
    if (typeof e.kind.def.tick === "function" && !e.me.owner) {
      if (e.hands && !e.awake) e.hands.shift = 0;
      e.awake = true;
      this.activate(e);
    }
  }

  private touch(e: HEnt, external: boolean): void {
    e.dirty = true;
    e.again = false;
    this.dirty.add(e);
    this.keepDirty = true;
    this.wakeEnt(e);
    if (!e.me.owner || !e.kind.controlled) e.stamp = Math.max(e.stamp, stampAt(e, this.tick));
    if (external && e.me.owner && e.kind.controlled) e.fixDue = true;
  }

  send(data: Uint8Array, to?: readonly string[]): boolean {
    const frame = new Uint8Array(data.length + 1);
    frame[0] = DOWN_BYTES;
    frame.set(data, 1);
    if (frame.length > this.limits().bytes) return false;
    if (!this.take(1, to)) return false;
    return this.out(frame, to);
  }

  private take(k: number, to?: readonly string[], p?: Player): boolean {
    const now = this.port.now();
    const max = this.limits().frames;
    const lists: number[][] = [];
    if (to) {
      for (const sid of to) {
        const seat = this.players.get(sid);
        if (seat) lists.push(seat.sentAt);
      }
    } else lists.push(this.sentAt);
    for (const sent of lists) {
      prune(sent, now);
      if (sent.length + k + (p ? this.keepFree : 0) > max) return false;
    }
    if (p) {
      const all = this.extraAt;
      const own = p.extraAt;
      prune(all, now);
      prune(own, now);
      const cap = max - Math.min(Math.ceil(max / 2), this.spec.rate * this.deltaFrames);
      if (all.length > 0 && all.length + k > EXTRA * max * Math.ceil(this.players.size / ROOM_SEATS)) return false;
      if (own.length > 0 && own.length + k > Math.max(OWN_EXTRA, Math.floor(cap / this.players.size))) return false;
      lists.push(all, own);
    }
    for (const sent of lists) for (let i = 0; i < k; i++) sent.push(now);
    return true;
  }

  private out(frame: Uint8Array, to?: readonly string[]): boolean {
    const ok = this.port.send(frame, to);
    if (ok) {
      this.stats.frames++;
      this.stats.bytes += frame.length;
    }
    return ok;
  }

  private sendPayload(payload: Uint8Array, to?: readonly string[], p?: Player): boolean {
    const frames = chunk(payload, this.limits().bytes, p ? SYNC_SET | p.syncSet : this.partSet);
    const lane = p ?? this;
    const fit = (frames.length > 1 || p) && this.port.fits ? this.port.fits(frames.reduce((sum, f) => sum + f.length, 0), frames.length, to, p !== undefined) : "now";
    if (p) p.waits = fit === "later";
    if (fit === "never" || (p && fit === "later")) this.stuck(lane, payload.length);
    if (fit !== "now" || frames.length === 0 || !this.take(frames.length, to, p)) return false;
    if (p) {
      p.syncSet = (p.syncSet + 1) & 127;
      p.pieces = frames.length > 1 ? frames : [];
    } else if (frames.length > 1) this.partSet = (this.partSet + 1) & 127;
    for (const f of frames) {
      if (this.out(f, to)) continue;
      if (f !== frames[0]) this.stuck(lane, payload.length);
      return false;
    }
    lane.stuckAt = Infinity;
    return true;
  }

  private stuck(lane: { stuckAt: number }, size: number): void {
    const now = this.port.now();
    if (now < lane.stuckAt) lane.stuckAt = now;
    if (this.stuckTold || now - lane.stuckAt < STUCK_MS) return;
    this.stuckTold = true;
    this.bus.emit("error", new Error(`the world is ${size} bytes, more than ${lane === this ? "everyone" : "one player"} can be sent at once, so it never reaches ${lane === this ? "anyone" : "players who join or come back"}: make world.data or the number of entities smaller`));
  }

  receive(sid: string, raw: Uint8Array | ArrayBuffer): void {
    if (this.disposed) return;
    const p = this.players.get(sid);
    if (!p) return;
    const data = bytesOf(raw);
    if (data.length === 0) return;
    const kind = data[0];
    try {
      if (kind === UP_COMMANDS) this.commands(p, new Reader(data));
      else if (kind === UP_REPORT) this.reports(p, new Reader(data));
      else if (kind === UP_ASK) this.ask(p, new Reader(data));
      else if (kind === UP_PIECES) this.resendPieces(p, new Reader(data));
      else if (kind === UP_DELTAS) this.resendDeltas(p, new Reader(data));
      else if (kind === UP_BYTES) this.bus.emit("bytes", { sid, data: data.slice(1) });
    } catch (e) {
      this.stats.dropped++;
      if (!(e instanceof RangeError)) this.bus.emit("error", e instanceof Error ? e : new Error(String(e)));
    }
    this.schedule();
  }

  private ask(p: Player, r: Reader): void {
    r.u8();
    const shape = r.u32();
    const now = this.port.now();
    if (shape !== this.spec.shape) {
      if (!p.warned) this.bus.emit("error", new Error(`world definition of ${p.sid} does not match the app's; restart the app or reload the client`));
      p.warned = true;
      p.stale = true;
      if (now - p.askAt < 1000) return;
      p.askAt = now;
      this.refuse(p);
      return;
    }
    p.stale = false;
    if (now - p.askAt < 1000 || now - p.syncAt < SYNC_GAP_MS || now - p.pieceAt < 1000) return;
    p.askAt = now;
    p.needSync = true;
  }

  private resendPieces(p: Player, r: Reader): void {
    r.u8();
    const now = this.port.now();
    if (r.u8() !== p.pieces[0]?.[1] || p.needSync || p.owed || now - p.syncAt >= PIECES_MS) return;
    for (const i of readKeys(r, p.pieces.length)) {
      const piece = p.pieces[i];
      if (!piece) continue;
      if (!this.take(1, [p.sid], p) || !this.out(piece, [p.sid])) return;
      p.pieceAt = now;
    }
  }

  private resendDeltas(p: Player, r: Reader): void {
    r.u8();
    const tick = r.u16();
    const from = r.u8();
    const count = r.u8();
    if (tick !== (p.syncTick & 0xffff) || p.needSync || p.owed) return;
    const now = this.port.now();
    const oldest = PIECES_MS / this.spec.stepMs;
    if (now - p.againAt >= 1000) {
      p.againAt = now;
      p.again = 0;
    }
    for (const payload of p.aud.log) {
      if ((((payload[1] ?? 0) - from) & 255) >= count || ((this.tick - (((payload[2] ?? 0) << 8) | (payload[3] ?? 0))) & 0xffff) > oldest) continue;
      p.again += Math.max(payload.length, AGAIN_LEAST);
      if (p.again > AGAIN_BYTES || !this.sendPayload(payload, [p.sid])) return;
      p.pieceAt = now;
    }
  }

  private logDelta(aud: Audience, payload: Uint8Array): void {
    aud.log.push(payload);
    aud.logBytes += payload.length;
    while (aud.log.length > LOG_COUNT || aud.logBytes > LOG_BYTES) aud.logBytes -= aud.log.shift()?.length ?? 0;
  }

  private refuse(p: Player): void {
    const w = new Writer(16);
    w.u8(DOWN_SYNC);
    w.u8(0);
    w.u32(this.tick);
    w.u32(this.spec.shape);
    w.u32(this.port.settled ? 0 : this.spec.source);
    if (this.take(1, [p.sid], p)) this.out(w.finish(), [p.sid]);
  }

  private unsynced(p: Player): boolean {
    if (p.synced) return false;
    const now = this.port.now();
    if (!p.stale && now - p.askAt >= 1000) {
      p.askAt = now;
      p.needSync = true;
    }
    return true;
  }

  private commands(p: Player, r: Reader): void {
    if (this.unsynced(p)) return;
    r.u8();
    const now = this.tick;
    const late = now - this.lateTicks();
    let t = unwrap16(r.u16(), now);
    const gen = r.u8();
    let seen = Math.max(late, Math.min(now, unwrap16(r.u16(), now)));
    let back = Math.min(r.u8(), seen - late);
    const runs = r.u8();
    p.heard = this.port.now();
    this.told(p, gen);
    if (seen > p.seen) p.seen = seen;
    p.back = back;
    const first = seen;
    const size = this.spec.inputSize;
    let ran = 0;
    let i = 0;
    for (; i < runs && t <= now + 2; i++) {
      const n = r.u8();
      if (n & 128) {
        t += n & 127;
        continue;
      }
      if (n === 0) {
        seen = Math.max(late, Math.min(now, unwrap16(r.u16(), now)));
        back = Math.min(r.u8(), seen - late);
        if (seen > p.seen) p.seen = seen;
        p.back = back;
        continue;
      }
      const bytes = r.bytes(size);
      for (let k = 0; k < n; k++, t++) {
        if (t <= p.last) continue;
        if (t < late || t > now + 2) {
          this.stats.dropped++;
          if (t > now + 2) break;
          continue;
        }
        p.last = t;
        this.stats.commands++;
        ran++;
        for (const e of this.order(p)) {
          if (e.removed || e.me.owner !== p.sid || !e.kind.controlled || e.kind.authority !== "app") continue;
          this.runStep(e, p, t, bytes, seen, back);
        }
      }
    }
    if (i === runs && r.left() > 0) {
      if (r.u8() === 0) while (r.left() > 0) this.claim(p, r, gen);
    }
    if (p.stalled && ran > 0) {
      p.stalled = false;
      for (const e of p.ents) if (e.kind.controlled && e.kind.authority === "app") e.fixDue = true;
    }
    if (ran > 0 && first < p.robbed) this.reply(p);
    this.answer(p);
  }

  private answer(p: Player): void {
    for (const e of p.sure) {
      if (e.removed || e.me.owner !== p.sid || e.kind.authority !== "app") continue;
      e.stamp = Math.max(e.stamp, p.last);
      e.force = e.dirty = true;
      this.dirty.add(e);
    }
    p.sure.length = 0;
  }

  private told(p: Player, gen: number): void {
    const now = this.port.now();
    for (const [e, due] of p.unsure) {
      if (((gen - due.gen) & 255) < 128) {
        p.unsure.delete(e);
        if (e.kind.authority === "app") p.sure.push(e);
      } else if (now - due.at >= FIX_MS) this.refix(p, e);
    }
  }

  private refix(p: Player, e: HEnt): void {
    if (e.removed || e.me.owner !== p.sid) p.unsure.delete(e);
    else e.fixDue = e.again = true;
  }

  private remindAt(p: Player): number {
    let at = Infinity;
    for (const due of p.unsure.values()) at = Math.min(at, due.at + dueIn(due.tries));
    for (const e of p.ents) if (e.owe?.sent.size) at = Math.min(at, e.owe.at + 2 * FIX_MS);
    return at;
  }

  private remind(p: Player, now: number): void {
    for (const [e, due] of p.unsure) {
      if (now < due.at + dueIn(due.tries)) continue;
      due.at = now;
      this.refix(p, e);
    }
    for (const e of p.ents) if (e.owe?.sent.size && now >= e.owe.at + 2 * FIX_MS) this.repeat(e, e.owe, now);
  }

  private repeat(e: HEnt, owe: Owe, now: number): void {
    owe.at = now;
    e.fixDue = e.again = true;
  }

  private claim(p: Player, r: Reader, gen: number): void {
    const id = r.id();
    const from = r.u8();
    const n = r.u8();
    const e = this.ents.get(id);
    const k = e?.kind;
    const spec = this.spec;
    const vals = this.readBuf;
    if (!e || !k) throw new RangeError("claim for an unknown entity");
    const dims = spec.dims;
    const head = dims.length + 1;
    if (n === 0 || from + n > head + k.size - 3) throw new RangeError("claim outside the entity");
    const at = e.apart ?? e.me;
    const on = this.rides(e) ?? 0;
    this.readOwn(e, this.after);
    this.readOwn(e, vals);
    let parent = on;
    for (let i = from; i < from + n; i++) {
      const d = dims[i];
      if (d) vals[d === "x" ? 0 : d === "y" ? 1 : 2] = r.f32();
      else if (i === dims.length) parent = r.id();
      else vals[i - head + 3] = readKey(r, k, i - head + 3);
    }
    if (gen !== p.gen || e.removed || e.me.owner !== p.sid) {
      if (e.hands && !e.removed && e.me.owner !== p.sid) for (const own of p.ents) if (own.kind.controlled) p.sure.push(own);
      if (gen !== p.gen && p.unsure.size === 0 && this.port.now() - p.genAt >= FIX_MS && !e.removed && e.me.owner === p.sid) e.fixDue = true;
      return;
    }
    let far = 0;
    for (let i = 0; i < k.size; i++) far = Math.max(far, Math.abs((vals[i] ?? 0) - (this.after[i] ?? 0)));
    if (far <= spec.unit && parent === on) return;
    let pos = 0;
    for (let i = 0; i < 3; i++) pos = Math.max(pos, Math.abs((vals[i] ?? 0) - (this.after[i] ?? 0)));
    let rest = 0;
    for (let i = 3; i < k.size; i++) rest = Math.max(rest, Math.abs((vals[i] ?? 0) - (this.after[i] ?? 0)));
    if (k.slack > 0 && parent === on && rest <= spec.unit && pos <= k.slack) {
      const now = this.port.now();
      p.slack = Math.max(0, p.slack - ((now - p.slackAt) / 1000) * 2 * k.slack);
      p.slackAt = now;
      if (p.slack + pos <= 2 * k.slack) {
        p.slack += pos;
        at.x = vals[0] ?? 0;
        at.y = vals[1] ?? 0;
        at.z = vals[2] ?? 0;
        settle(e.me, k);
        e.dirty = true;
        this.dirty.add(e);
        return;
      }
    }
    e.fixDue = true;
  }

  private reports(p: Player, r: Reader): void {
    if (this.unsynced(p)) return;
    r.u8();
    const now = this.tick;
    const t = unwrap16(r.u16(), now);
    const gen = r.u8();
    const count = r.u8();
    p.heard = this.port.now();
    this.told(p, gen);
    const spec = this.spec;
    for (let i = 0; i < count; i++) {
      const id = r.id();
      const e = this.ents.get(id);
      if (!e) throw new RangeError("report for an unknown entity");
      const k = e.kind;
      const flags = r.u8();
      const heard = flags & U_HEARD ? r.u32() : -1;
      const parent = flags & U_PARENT ? r.id() : 0;
      const cues = flags & U_CUES ? r.varint() : 0;
      const pos = [0, 0, 0];
      for (const d of spec.dims) pos[d === "x" ? 0 : d === "y" ? 1 : 2] = readQ(r, spec) * spec.unit;
      const mask = this.readMask(r, k);
      const fields: number[] = [];
      for (let j = 0; j < k.fields.length; j++) {
        const f = k.fields[j];
        if (f && mask & (1 << j)) fields[j] = readField(r, f.type, spec);
      }
      const { owe } = e;
      if (!owe || e.removed || e.me.owner !== p.sid) continue;
      this.confirm(e, owe, heard);
      if (t <= e.reportTick || t < now - this.lateTicks() || t > now + 2) continue;
      this.gather(e, owe);
      const mine = (key: number): boolean => owe.named.has(key) || owe.sent.has(key);
      const was = parentOf(e.me);
      const placed = !(parent !== was && mine(k.size)) && !(mine(0) && mine(1) && mine(2));
      const next = makeEnt(k, e.id, e.me.owner, placed ? parent || null : e.me.parent);
      readValues(e.me, k, this.before);
      for (let j = 0; j < k.size; j++) next[k.keys[j] ?? ""] = this.before[j] ?? 0;
      if (placed) for (let j = 0; j < 3; j++) if (!mine(j)) next[k.keys[j] ?? ""] = pos[j] ?? 0;
      for (let j = 0; j < k.fields.length; j++) {
        const f = k.fields[j];
        const v = fields[j];
        if (f && v !== undefined && !mine(3 + j)) next[f.name] = v;
      }
      if ((next.parent !== e.me.parent && next.parent !== null && (!this.ent(next.parent) || loops(e.id, next.parent, this.up))) || !this.allowed(e, next, t)) {
        for (let j = 0; j < 3 + k.fields.length; j++) owe.named.add(j);
        owe.named.add(k.size);
        e.fixDue = true;
        continue;
      }
      const prevTick = e.reportTick;
      e.reportTick = t;
      if (placed) e.placed = t;
      for (const key of k.keys) e.me[key] = next[key] ?? 0;
      e.me.parent = next.parent;
      settle(e.me, k);
      readValues(e.me, k, this.after);
      for (let j = 0; j < k.size; j++) if (!mine(j)) owe.known[j] = this.after[j] ?? 0;
      if (!mine(k.size)) owe.known[k.size] = parentOf(e.me);
      if (cues) {
        e.cues |= cues;
        this.tell(e, cues, p.sid, t);
      }
      const held = owe.sent.size > 0 || owe.named.size > 0;
      if (held || cues) e.force = true;
      if (held || cues || prevTick === -Infinity || was !== parentOf(e.me) || !sameValues(this.before, this.after, k.size)) {
        e.stamp = t;
        e.dirty = true;
        this.dirty.add(e);
        this.keepDirty = true;
      }
    }
  }

  private confirm(e: HEnt, owe: Owe, heard: number): void {
    if (owe.sent.size === 0) return;
    if (heardOf(owe.gen, heard)) for (const [key, gen] of owe.sent) if (heardOf(heard, gen)) owe.sent.delete(key);
    const now = this.port.now();
    if (owe.sent.size > 0 && now - owe.at >= FIX_MS) this.repeat(e, owe, now);
  }

  private allowed(e: HEnt, next: Ent, t: number): boolean {
    const k = e.kind;
    const ticks = Math.max(1, Math.min(t - e.placed, Math.ceil(REACH_MS / this.spec.stepMs)));
    const limit = k.def.limit;
    const data = this.dataAt(t);
    if (typeof limit === "function") {
      this.beginCall(next, e, null, t, t, 0, data);
      try {
        return Boolean(limit.call(k.def, e.me, next, this.sw, ticks * this.spec.dt));
      } catch (err) {
        this.codeFailed(err);
        return false;
      } finally {
        this.call = null;
      }
    }
    if (k.speed === Infinity) return true;
    const from = next.parent === e.me.parent ? e.me : this.at(e.me);
    const to = next.parent === e.me.parent ? next : this.at(next);
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const reach = k.speed * this.spec.dt * ticks + 2 * this.spec.unit;
    return dx * dx + dy * dy + dz * dz <= reach * reach;
  }

  private at(me: Ent): Point {
    return positionOf(me, { x: 0, y: 0, z: 0 }, (id) => this.get(id));
  }

  private readMask(r: Reader, k: KindSpec): number {
    let mask = 0;
    for (let i = 0; i < k.maskBytes; i++) mask |= r.u8() << (i * 8);
    return mask >>> 0;
  }

  private dataAt(tick: number): D | undefined {
    const list = this.dataVersions;
    for (let i = list.length - 1; i >= 0; i--) {
      const v = list[i];
      if (v && v.tick <= tick) return v.value;
    }
    return list[0]?.value;
  }

  private beginCall(me: Ent, self: HEnt | null, p: Player | null, tick: number, seen: number, back: number, data: unknown): StepCall {
    const call = this.calls;
    call.me = me;
    call.self = self;
    call.p = p;
    call.tick = tick;
    call.seen = seen;
    call.back = back;
    call.serial = ++this.serial;
    call.count = 0;
    call.cues = 0;
    call.about.length = 0;
    call.spawned = 0;
    call.touched = false;
    call.freed.length = 0;
    call.data = data;
    this.call = call;
    this.kit.begin(tick, me.id);
    return call;
  }

  private runStep(e: HEnt, p: Player | null, t: number, bytes: Uint8Array, seen: number, back: number): boolean {
    const k = e.kind;
    const step = k.def.step;
    if (typeof step !== "function") return false;
    decodeInput(this.spec, bytes, 0, this.input);
    const trusting = p !== null && !p.stalled;
    const was = trusting ? e.apart : null;
    e.apart = null;
    if (was) putAt(e.me, was, was.on);
    const call = this.beginCall(e.me, e, p, t, seen, back, this.dataAt(Math.max(t, e.since)));
    const hung = e.me.parent;
    if (hung !== null && e.stood.on === hung && loops(e.id, hung, this.viewUp)) {
      putAt(e.me, e.stood, null);
      settle(e.me, k);
    }
    readValues(e.me, k, this.before);
    const parentBefore = e.me.parent;
    try {
      step.call(k.def, e.me, this.input, this.sw);
    } catch (err) {
      this.codeFailed(err);
    }
    const busy = this.kit.busy;
    this.settled(e.me, k, "step", k.name);
    if (refuseLoops(e.me, parentBefore, this.before, call, this.up, this.viewOf, trusting)) settle(e.me, k);
    e.stood.on = e.me.parent;
    if (e.me.parent !== null) positionOf(e.me, e.stood, this.viewOf);
    const since = was ? was.since : this.tick;
    if (trusting) this.stepAside(e, since, call);
    this.endCall(call);
    if (trusting) this.stepAside(e, since);
    else if (e.me.parent !== parentBefore && loops(e.id, e.me.parent, this.up)) e.me.parent = parentBefore;
    const on = this.rides(e);
    const apart = on !== e.me.parent;
    const { cues, touched, spawned } = call;
    const cued = cues !== 0 || call.about.length > 0;
    this.readOwn(e, this.after);
    const changed = !sameValues(this.before, this.after, k.size) || parentBefore !== on || hung !== on;
    if (e.me.owner) e.stamp = t;
    if (changed || cued || touched || spawned || was || apart) {
      e.dirty = true;
      this.dirty.add(e);
      this.keepDirty = true;
      if (touched || cued || spawned || p) e.force = true;
    }
    e.rest = !changed && neutral(bytes, 0, bytes.length) && !touched && !cued && !busy && !k.awake;
    if (call.freed.length > 0) this.freeAll(call);
    if (cued) this.cues(e, call, p ? p.sid : null, t);
    return changed;
  }

  private stepAside(e: HEnt, since: number, call: StepCall | null = null): void {
    const { me } = e;
    if (me.parent === null || !loops(e.id, me.parent, pending(call, this.up))) return;
    e.apart = { on: me.parent, x: me.x, y: me.y, z: me.z, since };
    this.asides.add(e);
    putAt(me, e.stood, null);
    settle(me, e.kind);
  }

  private rejoin(tick: number): void {
    for (const e of this.asides) {
      const apart = e.removed ? null : e.apart;
      const late = apart !== null && tick - apart.since > this.lateTicks();
      if (apart && !late && loops(e.id, apart.on, this.up)) continue;
      this.asides.delete(e);
      e.apart = null;
      if (!apart) continue;
      if (late) {
        e.rest = false;
        e.fixDue = true;
        continue;
      }
      putAt(e.me, apart, apart.on);
      e.dirty = e.force = true;
      this.dirty.add(e);
      this.keepDirty = true;
    }
  }

  private readOwn(e: HEnt, out: Float64Array): void {
    readValues(e.me, e.kind, out);
    if (!e.apart) return;
    out[0] = e.apart.x;
    out[1] = e.apart.y;
    out[2] = e.apart.z;
  }

  private endCall(call: StepCall): void {
    for (let i = 0; i < call.count; i++) {
      const v = call.list[i];
      if (!v) continue;
      const h = v.h;
      const k = h.kind;
      if (v.hand && h.hands && !h.removed) {
        if (call.p) {
          this.taken(h, h.hands, v, call, call.p);
          continue;
        }
        this.free(h, null);
      }
      if (h.removed || (v.view.parent === v.parent && untouched(v.view, k, v.orig))) continue;
      this.settled(v.view, k, call.p ? "step" : "tick", call.me.kind);
      readValues(v.view, k, this.after);
      const n = v.n;
      let place = v.parent !== v.view.parent;
      for (let i = 0; i < 3 && !place; i++) if (this.after[i] !== v.orig[i]) place = true;
      let bits = 0;
      let diff = place;
      for (let i = 3; i < n; i++) {
        if (this.after[i] === v.orig[i]) continue;
        diff = true;
        if (i < 3 + k.fields.length) bits |= 1 << (i - 3);
      }
      if (!diff) continue;
      if (place && h.apart) {
        h.apart = null;
        h.fixDue = true;
      }
      for (let i = 0; i < n; i++) {
        const now = this.after[i] ?? 0;
        if (now === v.orig[i]) continue;
        const key = k.keys[i] ?? "";
        const sum = v.sums?.get(i);
        const kept = k.ints[i] ? int32 : Math.fround;
        h.me[key] = sum && kept(sum.last) === now ? kept(numValue(h.me[key]) + sum.by) : now;
      }
      if (v.parent !== v.view.parent && !loops(h.id, v.view.parent, this.up)) h.me.parent = v.view.parent;
      call.touched = true;
      const sid = call.p?.sid ?? null;
      this.touch(h, sid === null || h.me.owner !== sid);
      if (sid) hold(h, sid, place, bits);
    }
    this.call = null;
  }

  private cues(self: HEnt, call: StepCall, sid: string | null, tick: number): void {
    const about = call.about.splice(0);
    self.cues |= call.cues;
    for (const { on: e, bits } of about) {
      e.about |= bits;
      if (!e.me.owner || !e.kind.controlled) e.stamp = Math.max(e.stamp, stampAt(e, this.tick));
      if (e.removed) continue;
      e.force = e.dirty = true;
      this.dirty.add(e);
    }
    this.tell(self, call.cues, sid, tick);
    for (const { on, bits } of about) this.tell(on, bits, sid, tick);
  }

  private tell(e: HEnt, cues: number, sid: string | null, tick: number): void {
    if (!cues) return;
    for (let i = 0; i < this.spec.cues.length; i++) {
      if (cues & (1 << i)) this.bus.emit("cue", { entity: this.current(e), name: this.spec.cues[i] ?? "", sid, tick });
    }
  }

  private mark(call: StepCall, bit: number, entity: Ent | number | null | undefined): void {
    const id = cueTarget(entity, call.me);
    if (id === call.me.id) {
      call.cues |= bit;
      return;
    }
    const e = this.ents.get(id);
    if (e && (!e.removed || e.goneIn === call.serial)) addCue(call.about, e, bit);
  }

  private makeStepWorld(): StepWorld<unknown> {
    const host = this;
    return {
      get tick(): number {
        return host.call?.tick ?? host.tick;
      },
      get dt(): number {
        return host.spec.dt;
      },
      get data(): unknown {
        return host.call ? host.call.data : host.dataAt(host.tick);
      },
      get kit() {
        return host.kit;
      },
      get app(): boolean {
        return true;
      },
      get: (id) => this.view(id),
      all: (kind) => {
        const out: Ent[] = [];
        for (const e of this.pool(kind)) {
          if (e.removed) continue;
          const v = this.call && this.look(e, this.call);
          if (v) out.push(v);
        }
        return out;
      },
      each: (kind, fn) => {
        if (!this.call) return;
        for (const e of this.pool(kind)) {
          if (e.removed) continue;
          const v = this.call && this.look(e, this.call);
          if (v && fn(v) === true) return;
        }
      },
      position: (entity, out) => positionOf(entity, out ?? { x: 0, y: 0, z: 0 }, (id) => this.view(id)),
      tickOf: (target) => {
        const id = typeof target === "number" ? target : target.id;
        const h = this.view(id) ? this.ents.get(id) : undefined;
        return h?.ve && h.ve.serial === this.call?.serial ? h.ve.at : (this.call?.tick ?? this.tick);
      },
      add: (target, field, amount) => {
        const made = typeof target === "number" ? undefined : this.ents.get(target.id)?.me;
        const v = made && made === target && this.call ? made : this.view(typeof target === "number" ? target : target.id);
        if (!v || !this.call) return;
        const h = this.ents.get(v.id);
        const i = adds(h?.kind, field, amount);
        if (i < 0) return this.codeFailed(new RangeError(`w.add(${v.kind}, "${field}", ${amount}): that needs a number and a place or number field of the entity`));
        const was = numValue(v[field]);
        const now = was + amount;
        const entry = h?.ve;
        if (entry && entry.view === v) {
          const sum = entry.sums?.get(i);
          if (sum ? sum.last === was : entry.orig[i] === was) (entry.sums ??= new Map()).set(i, { by: (sum?.by ?? 0) + amount, last: now });
          else entry.sums?.delete(i);
        }
        v[field] = now;
      },
      cue: (name, entity) => {
        const i = this.spec.cueIndex.get(name);
        if (i === undefined) this.codeFailed(new RangeError(`w.cue("${name}"): the world's cues don't list it, so nobody gets it`));
        else if (this.call) this.mark(this.call, 1 << i, entity);
      },
      spawn: (kind, init) => {
        const call = this.call;
        if (!call) return null;
        const e = this.create(kind, init ?? {}, call.p && call.self ? { id: call.self.id, c: call.tick, k: call.spawned } : null);
        if (!e) return null;
        call.spawned++;
        call.p?.aud.view?.near?.add(e.id);
        if (call.p) hold(e, call.p.sid, true, (2 ** e.kind.fields.length - 1) | 0);
        return e.me;
      },
      remove: (target) => {
        const call = this.call;
        const e = this.ent(target);
        if (!e || !call) return;
        if (call.self === e) return;
        this.kill(e);
        call.touched = true;
      },
      take: (target) => this.grab(target),
      release: (target) => this.letGo(target),
    };
  }

  private readonly viewOf = (id: number): Ent | null => this.view(id);

  private readonly viewUp = (id: number): number | null | undefined => this.view(id)?.parent;

  private view(id: number | null | undefined): Ent | null {
    const call = this.call;
    if (id === null || id === undefined || !call) return null;
    if (id === call.me.id) return call.me;
    const h = this.ents.get(id);
    return h ? this.look(h, call) : null;
  }

  private look(h: HEnt, call: StepCall): Ent | null {
    if (h.id === call.me.id) return call.me;
    if (h.removed) return null;
    const p = call.p;
    if (p && !this.visible(h, p.aud)) return null;
    const cached = h.ve;
    if (cached && cached.serial === call.serial) return cached.view;
    const k = h.kind;
    const entry = cached ?? { h, view: makeEnt(k, h.id, h.me.owner, h.me.parent), orig: new Float64Array(k.size), parent: null, n: 0, at: 0, serial: 0, sums: null, hand: false, fair: false, stale: false };
    h.ve = entry;
    entry.at = call.tick;
    entry.sums = null;
    entry.hand = false;
    const view = entry.view;
    const { hands } = h;
    const owner = hands && p && call.seen < hands.told && hands.by !== p.sid ? hands.was : h.me.owner;
    if (view.owner !== owner) Reflect.set(view, "owner", owner);
    view.parent = h.me.parent;
    const vals = this.readBuf;
    let n = 3 + k.fields.length;
    if (!p || h.me.owner === p.sid) {
      if (p) {
        this.readOwn(h, vals);
        view.parent = this.rides(h);
      } else readValues(h.me, k, vals);
      n = k.size;
    } else {
      const t = p.aud.view?.sight?.tracks.get(h.id);
      const back = t ? call.back + Math.round((((call.seen >= t.toldAt ? t.told : t.before) - 1) * this.spec.tick) / this.spec.rate) : call.back;
      const trail = t ? this.seenBy(h, t, call.seen, back) : h.trail;
      const mark = trail.mark(call.seen, back);
      if (hands) {
        const k = trail.newestAt(call.seen);
        const frame = k < 0 ? -Infinity : trail.frame(k);
        const old = k >= 0 && k < trail.n - 1 && call.tick - trail.frame(k + 1) + call.back > this.spec.tick;
        entry.fair = k >= 0 && !old && (hands.by === p.sid || (frame >= hands.frame && mark >= trail.start(call.seen)));
        entry.stale = frame < hands.setFrame || mark < hands.setAt;
      }
      const held = h.held.get(p.sid);
      let known = trail.read(call.seen, back, vals, k.hop);
      let placed = false;
      let ended = false;
      if (held) for (const o of held) {
        const waits = o.frame < 0 || call.seen < o.frame;
        if (!waits && mark >= o.stamp) {
          if (call.seen - back >= o.stamp + this.spec.tick) ended = true;
          continue;
        }
        const i = waits ? -1 : trail.find(o.stamp, o.frame);
        if (!known) readValues(h.me, k, vals);
        known = true;
        if (o.place) {
          for (let j = 0; j < 3; j++) vals[j] = i >= 0 ? trail.value(i, j) : (o.vals?.[j] ?? numValue(h.me[k.keys[j] ?? ""]));
          vals[n] = i >= 0 ? trail.value(i, n) : (o.vals?.[n] ?? h.me.parent ?? 0);
          placed = true;
        }
        for (let j = 0; o.bits >> j; j++) if (o.bits & (1 << j)) vals[3 + j] = i >= 0 ? trail.value(i, 3 + j) : (o.vals?.[3 + j] ?? numValue(h.me[k.keys[3 + j] ?? ""]));
      }
      if (held && ended) {
        const left = held.filter((o) => o.frame < 0 || call.seen < o.frame || mark < o.stamp || call.seen - back < o.stamp + this.spec.tick);
        if (left.length > 0) h.held.set(p.sid, left);
        else h.held.delete(p.sid);
      }
      if (!known) return null;
      if (!placed && !k.computed) entry.at = Math.min(call.tick, mark);
      view.parent = vals[n] || null;
    }
    const { orig } = entry;
    showValues(view, k, vals, n, orig);
    if (k.computed) {
      this.compute(view, k, call.tick);
      readValues(view, k, orig);
    }
    entry.parent = view.parent;
    entry.n = n;
    entry.serial = call.serial;
    call.list[call.count++] = entry;
    return view;
  }

  private sourceOf(h: HEnt, n: number): Trail {
    return (n > 1 ? h.out.tiers[paceIndex(n)]?.trail : undefined) ?? h.trail;
  }

  private seenBy(h: HEnt, t: Track<HEnt>, seen: number, back: number): Trail {
    const source = this.sourceOf(h, t.n);
    if (t.lost >= 0) return this.joined(h, t.past ?? source, source, t.past ? t.since : t.upto, t.upto);
    if (!t.past || source.reaches(seen, back, t.since)) return source;
    return this.joined(h, t.past, source, t.since);
  }

  private joined(h: HEnt, past: Trail, source: Trail, since: number, upto = Infinity): Trail {
    const trail = (this.joins[h.kind.index] ??= new Trail(HOST_TRAIL, h.kind.fields.length));
    trail.clear();
    trail.take(past, -Infinity, Math.min(since, upto), PAST);
    trail.take(source, since, upto, PAST);
    return trail;
  }

  private settleChanges(crowd: Crowd<HEnt, Face>, T: number): void {
    for (const { t, n, from, upto, sample, line } of crowd.changes) {
      const { e } = t;
      if (!e.removed) {
        const past = new Trail(from ? PAST : 1, e.kind.fields.length);
        if (from) past.take(t.past ? this.joined(e, t.past, from, t.since) : from, -Infinity, upto, PAST);
        if (line) past.turn();
        if (sample) this.pushTrail(crowd, e, past, T, this.measure(crowd, e));
        t.past = past;
        t.since = T;
      }
      leaveTier(e.out, n);
    }
    crowd.changes.length = 0;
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
    settle(view, k);
  }

  private runTick(e: HEnt, tick: number): void {
    const k = e.kind;
    const fn = k.def.tick;
    if (typeof fn !== "function") {
      e.awake = false;
      return;
    }
    const call = this.beginCall(e.me, e, null, tick, tick, 0, this.dataAt(tick));
    if (k.computed) this.compute(e.me, k, tick);
    const fast = this.fast[k.index];
    if (!fast) return;
    fast.read(e.me, this.before);
    const parentBefore = e.me.parent;
    try {
      fn.call(k.def, e.me, this.sw);
    } catch (err) {
      this.codeFailed(err);
    }
    const busy = this.kit.busy;
    let read = fast.settle(e.me, this.after);
    if (!read) this.settled(e.me, k, "tick", k.name);
    if (call.count > 0 || e.me.parent !== parentBefore) {
      read = false;
      if (refuseLoops(e.me, parentBefore, this.before, call, this.up, this.viewOf)) settle(e.me, k);
      this.endCall(call);
      if (e.me.parent !== parentBefore && loops(e.id, e.me.parent, this.up)) e.me.parent = parentBefore;
    }
    this.call = null;
    if (call.freed.length > 0) this.freeAll(call);
    const { cues, touched } = call;
    const cued = cues !== 0 || call.about.length > 0;
    if (!read) readValues(e.me, k, this.after);
    const changed = !sameValues(this.before, this.after, k.size) || parentBefore !== e.me.parent;
    if (changed || cued || touched) {
      e.stamp = Math.max(e.stamp, stampAt(e, tick));
      if (!e.dirty) {
        e.dirty = true;
        this.dirty.add(e);
      }
      this.keepDirty = true;
    } else if (!busy && !k.awake) e.awake = false;
    if (cued) this.cues(e, call, null, tick);
  }

  private worldTick(tick: number): void {
    const now = this.port.now();
    if (this.asides.size > 0) this.rejoin(tick);
    const { active } = this;
    let off = 0;
    for (this.turnAt = 0; this.turnAt < active.length; this.turnAt++) {
      const e = active[this.turnAt];
      if (!e) continue;
      if (!acts(e)) {
        off++;
        continue;
      }
      if (e.hands && e.hands.shift > 0 && (tick & 15) === 0) e.hands.shift--;
      if (e.drive) {
        if (e.rest && neutral(e.drive, 0, e.drive.length)) continue;
        const owner = e.me.owner;
        const stamp = stampAt(e, tick);
        if (!owner) e.stamp = stamp;
        this.runStep(e, null, tick, e.drive, tick, 0);
        if (!owner && !e.me.owner) e.stamp = stamp;
        continue;
      }
      this.runTick(e, tick);
    }
    this.turnAt = -1;
    if (off > 0) this.settleActive();
    for (const p of this.players.values()) {
      if (now - p.heard < STALL_MS) continue;
      let moving = false;
      for (const e of p.ents) if (!e.removed && !e.rest && e.kind.controlled && e.kind.authority === "app") moving = true;
      if (!moving) continue;
      if (!p.stalled) this.stats.stalls++;
      p.stalled = true;
      if (p.last === -Infinity) continue;
      p.last++;
      for (const e of this.order(p)) {
        if (e.removed || e.me.owner !== p.sid || e.rest || !e.kind.controlled || e.kind.authority !== "app") continue;
        this.runStep(e, p, p.last, this.neutralBytes, p.seen, p.back);
        if (e.rest) e.fixDue = true;
      }
    }
  }

  private settleActive(): void {
    const { active } = this;
    let k = 0;
    for (const e of active) {
      if (acts(e)) active[k++] = e;
      else e.active = false;
    }
    active.length = k;
  }

  private tickWork(): boolean {
    if (this.asides.size > 0) return true;
    for (const e of this.active) {
      if (e.removed) continue;
      if (e.drive && acts(e) && !(e.rest && neutral(e.drive, 0, e.drive.length))) return true;
      if (e.awake && !e.me.owner) return true;
    }
    return this.stallAt() <= this.port.now();
  }

  private stallAt(): number {
    let at = Infinity;
    for (const p of this.players.values()) {
      for (const e of p.ents) {
        if (e.removed || e.rest || !e.kind.controlled || e.kind.authority !== "app") continue;
        at = Math.min(at, p.heard + STALL_MS);
        break;
      }
    }
    return at;
  }

  private flushDue(): boolean {
    if (this.dirty.size > 0 || this.gone.length > 0 || this.dataDirty || this.lookAgain || this.newFaces > 0 || this.crowd?.due) return true;
    const now = this.port.now();
    if (this.roams && this.players.size > 0 && now >= this.lastFlush + VIEW_MS) return true;
    for (const p of this.players.values()) {
      if (p.needSync || (p.owed && now >= p.syncAt + SYNC_GAP_MS)) return true;
      for (const e of p.ents) if (e.fixDue) return true;
    }
    return false;
  }

  private schedule(): void {
    if (this.disposed || (this.pumping && this.ticking)) return;
    const now = this.port.now();
    let due = Infinity;
    const T = this.tick;
    const next = this.t0 + (T + 1 - this.base) * this.spec.stepMs;
    if (this.ticking && this.timer && this.timerAt <= Math.min(next, Math.max(now, this.lastFlush + this.interval), Math.max(now, this.lastKeep + KEEP_MS))) return;
    const ticking = this.tickWork();
    if (!ticking || !this.ticking) this.tickRun = T;
    this.ticking = ticking;
    if (ticking) due = Math.min(due, next);
    const stall = this.stallAt();
    if (stall < Infinity) due = Math.min(due, Math.max(stall, next));
    if (this.flushDue()) due = Math.min(due, Math.max(now, this.lastFlush + this.interval));
    else if (this.roams && this.players.size > 0) due = Math.min(due, this.lastFlush + VIEW_MS);
    for (const p of this.players.values()) if (p.owed) due = Math.min(due, Math.max(p.syncAt + SYNC_GAP_MS, this.lastFlush + this.interval));
    for (const p of this.players.values()) due = Math.min(due, this.remindAt(p));
    for (const aud of this.audiences.values()) due = Math.min(due, aud.echoAt);
    if (this.keepDirty && this.port.keeps !== false) due = Math.min(due, Math.max(now, this.lastKeep + KEEP_MS));
    if (due === Infinity) {
      this.timer?.();
      this.timer = null;
      this.timerAt = Infinity;
      return;
    }
    due = Math.max(due, this.rested);
    if (this.timer && this.timerAt <= due) return;
    this.timer?.();
    this.timerAt = due;
    const at = Math.max(due, now);
    this.timer = this.wait(at - now, () => {
      this.timer = null;
      this.timerAt = Infinity;
      this.excuse(this.port.now() - at);
      this.pump();
    });
  }

  private wait(ms: number, run: () => void): () => void {
    if (this.port.wait) return this.port.wait(ms, run);
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
  }

  private excuse(late: number): void {
    if (late < PAUSE_MS) return;
    const now = this.port.now();
    for (const p of this.players.values()) p.heard = Math.min(now, p.heard + late + PAUSE_MS);
  }

  private pump(): void {
    if (this.disposed) return;
    this.pumping = true;
    this.rested = this.port.now() + this.interval;
    try {
      this.work();
      this.rested = -Infinity;
    } finally {
      this.pumping = false;
      this.schedule();
    }
  }

  private work(): void {
    if (this.restored) this.settleResume();
    const now = this.port.now();
    const T = this.tick;
    if (this.tickRun < T) {
      if (T - this.tickRun > MAX_TICKS) this.tickRun = T - MAX_TICKS;
      while (this.tickRun < T) {
        this.tickRun++;
        this.worldTick(this.tickRun);
      }
    }
    for (const p of this.players.values()) this.remind(p, now);
    this.port.gather?.(true);
    if (this.flushDue() && now >= this.lastFlush + this.interval - HAIR_MS) {
      if (this.crowd) this.crowdFlush(this.crowd);
      else this.flush();
    }
    for (const aud of this.audiences.values()) if (now >= aud.echoAt) this.echo(aud, now);
    this.port.gather?.(false);
    if (this.keepDirty && this.port.keeps !== false && now >= this.lastKeep + KEEP_MS) this.keepNow();
  }

  private reach(aud: Audience): string[] | undefined {
    return aud.sids.size === this.players.size ? undefined : [...aud.sids].filter((sid) => !this.players.get(sid)?.waits);
  }

  private reachAll(auds: readonly Audience[]): string[] | undefined {
    const [first] = auds;
    if (auds.length === 1 && first) return this.reach(first);
    const sids = auds.flatMap((aud) => [...aud.sids]);
    return sids.length === this.players.size ? undefined : sids.filter((sid) => !this.players.get(sid)?.waits);
  }

  private startDelta(aud: Audience, T: number): Writer {
    const w = this.w.reset();
    const n = ((aud.view && !this.crowd ? this.viewN : aud.n) + 1) & 255;
    w.u8(DOWN_DELTA);
    w.u8(n);
    w.u16(T);
    if (aud.n === ((n - 1) & 255)) return w;
    w.u8(S_AFTER);
    w.varint(1);
    w.u8(aud.n);
    return w;
  }

  private echo(aud: Audience, now: number): void {
    const alike = aud.view && !this.crowd ? [...this.audiences.values()].filter((o) => o.view && o.n === aud.n && now >= o.echoAt) : [aud];
    const w = this.startDelta(aud, this.tick);
    const to = this.reachAll(alike);
    const payload = w.finish();
    const sent = to?.length !== 0 && this.sendPayload(payload, to);
    if (sent && aud.view) this.viewN = payload[1] ?? 0;
    for (const one of alike) {
      if (sent) {
        this.logDelta(one, payload);
        one.n = payload[1] ?? 0;
        one.echoGap = Math.min(ECHO_MAX, one.echoGap * 2);
      }
      one.echoAt = now + one.echoGap;
    }
    this.lastFlush = now;
  }

  private clampStamp(e: HEnt, T: number): void {
    if (e.stamp < T - 127) e.stamp = T - 127;
    else if (e.stamp > T + 127) e.stamp = T + 127;
  }

  private record(e: HEnt, T: number): Rec | null {
    const k = e.kind;
    const grid = this.spec;
    this.clampStamp(e, T);
    const q: [number, number, number] = [qpos(e.me.x, grid), qpos(e.me.y, grid), qpos(e.me.z, grid)];
    const f = new Float64Array(k.fields.length);
    let mask = 0;
    for (let i = 0; i < k.fields.length; i++) {
      const fs = k.fields[i];
      if (!fs) continue;
      const v = numValue(e.me[fs.name]);
      f[i] = quantField(fs.type, v, grid);
      if (fs.type === "u8") {
        if (f[i] !== Math.round(v)) this.warn(`${fs.name} of a "${k.name}" is ${v} and a "u8" holds 0 to 255, so players get ${f[i]}: use "int"`, `${k.name}.${fs.name} u8`);
      } else if (fs.type === "num") this.edge(k, fs.name, v);
      if (f[i] !== e.sentF[i] || !e.born) mask |= 1 << i;
    }
    let moved = false;
    let far = false;
    if (!k.computed) {
      for (let i = 0; i < 3; i++) {
        const d = (q[i] ?? 0) - (e.sentQ[i] ?? 0);
        if (d !== 0) moved = true;
        if (d > 127 || d < -127) far = true;
        if (Math.abs(q[i] ?? 0) >= Q16) this.edge(k, k.keys[i] ?? "", numValue(e.me[k.keys[i] ?? ""]));
      }
      if (!e.born) {
        moved = true;
        far = true;
      }
    }
    const parent = parentOf(e.me) !== e.sentParent || rehung(e);
    if (!moved && !mask && !parent && !e.cues && !e.force && e.born) return null;
    return { e, q, f, mask, moved, far, parent };
  }

  private writeId(w: Writer, id: number): void {
    w.id(id);
  }

  private writePos(w: Writer, rec: Rec, far: boolean): void {
    const spec = this.spec;
    for (const d of spec.dims) {
      const i = d === "x" ? 0 : d === "y" ? 1 : 2;
      const q = rec.q[i] ?? 0;
      if (far) writeQ(w, q, spec);
      else w.i8(q - (rec.e.sentQ[i] ?? 0));
    }
  }

  private writeMask(w: Writer, k: KindSpec, mask: number): void {
    for (let i = 0; i < k.maskBytes; i++) w.u8((mask >>> (i * 8)) & 255);
  }

  private writeAdd(w: Writer, e: HEnt): void {
    w.id(e.id);
    w.u8(e.kind.index);
    const owner = e.me.owner;
    const parent = parentOf(e.me);
    let flags = 0;
    if (owner) flags |= A_OWNER;
    if (e.zone) flags |= A_ZONE;
    if (parent) flags |= A_PARENT;
    if (e.by) flags |= A_BY;
    w.u8(flags);
    if (owner) w.str(owner);
    if (e.zone) w.u8(e.zone);
    if (parent) w.id(parent);
    if (e.by) {
      w.id(e.by.id);
      w.u16(e.by.c);
      w.u8(e.by.k);
    }
  }

  private lineAt(hands: Hands, T: number): number {
    return Math.max(T - 127, Math.min(T + 127, hands.at));
  }

  private writeOwn(w: Writer, e: HEnt, line: boolean, at: number, q: Int32Array, qi: number, f: Float64Array, fi: number, parent: number): void {
    const owner = e.me.owner;
    w.id(e.id);
    w.u8((owner ? O_OWNER : 0) | (line ? O_LINE : 0));
    if (owner) w.str(owner);
    if (!line) return;
    w.u8(at);
    this.writePlace(w, q, qi, null);
    e.kind.fields.forEach((fs, i) => writeField(w, fs.type, f[fi + i] ?? 0, this.spec));
    w.id(parent);
  }

  private writeHands(w: Writer, e: HEnt, hands: Hands, T: number): void {
    this.writeOwn(w, e, hands.line, this.lineAt(hands, T), hands.q, 0, hands.f, 0, hands.parent);
  }

  private pushLine(e: HEnt, trail: Trail, T: number): void {
    const { hands } = e;
    if (!hands?.line || !e.born) return;
    trail.turn();
    trail.put(this.lineAt(hands, T), T, hands.q, 0, this.spec.unit, hands.f, 0, hands.parent);
  }

  private settleHands(e: HEnt, T: number): void {
    const { hands } = e;
    if (!hands) return;
    if (hands.told === Infinity) hands.told = T;
    if (hands.frame === Infinity) hands.frame = T;
    if (hands.setFrame === Infinity) hands.setFrame = T;
    hands.news = hands.line = false;
  }

  private writeRec(w: Writer, rec: Rec, full: boolean, T: number): void {
    const e = rec.e;
    const k = e.kind;
    w.id(e.id);
    w.u8(e.stamp);
    let flags = 0;
    const moved = full ? !k.computed : rec.moved;
    const far = full || rec.far;
    const mask = full ? (1 << k.fields.length) - 1 : rec.mask;
    if (moved) flags |= far ? R_FAR : R_SMALL;
    if (mask) flags |= R_FIELDS;
    const cues = e.cues || e.about;
    if (cues) flags |= e.cues ? R_CUES : R_CUES | R_ABOUT;
    if (rec.parent && !full) flags |= R_PARENT;
    w.u8(flags);
    if (moved) this.writePos(w, rec, far);
    if (mask) {
      this.writeMask(w, k, mask);
      for (let i = 0; i < k.fields.length; i++) {
        const fs = k.fields[i];
        if (fs && mask & (1 << i)) writeField(w, fs.type, rec.f[i] ?? 0, this.spec);
      }
    }
    if (cues) w.varint(cues);
    if (rec.parent && !full) w.id(parentOf(e.me));
  }

  private writeAbout(w: Writer, e: HEnt, T: number): void {
    this.clampStamp(e, T);
    w.id(e.id);
    w.u8(e.stamp);
    w.u8(R_CUES | R_ABOUT);
    w.varint(e.about);
  }

  private section(w: Writer, type: number, items: readonly Rec[], write: (rec: Rec) => void): void {
    if (items.length === 0) return;
    w.u8(type);
    w.varint(items.length);
    for (const rec of items) write(rec);
  }

  private buildDelta(aud: Audience, recs: Map<number, Rec>, T: number, removed: readonly HEnt[], regive: readonly number[]): { payload: Uint8Array; known: Set<number> } | null {
    if (aud.view && !this.players.get(aud.view.sid)?.synced) return null;
    const w = this.startDelta(aud, T);
    const start = w.n;
    const known = new Set(aud.known);
    const adds: HEnt[] = [];
    const dels: number[] = [];
    const about: HEnt[] = [];
    for (const e of removed) {
      if (known.has(e.id)) {
        dels.push(e.id);
        known.delete(e.id);
        if (e.about) about.push(e);
      }
    }
    for (const id of regive) {
      if (known.has(id)) {
        dels.push(id);
        known.delete(id);
      }
    }
    for (const id of aud.known) {
      const e = this.ents.get(id);
      if (e && !e.removed && !this.visible(e, aud) && known.has(id)) {
        dels.push(id);
        known.delete(id);
      }
    }
    const people: Face[] = [];
    if (this.newFaces > 0) for (const face of this.faces.values()) if (face.fresh && this.meets(face, known)) people.push(face);
    const small: Rec[] = [];
    const far: Rec[] = [];
    const full: Rec[] = [];
    const rec: Rec[] = [];
    const passed: HEnt[] = [];
    const list = aud.view?.list;
    for (const one of list ?? recs.values()) {
      const r = "e" in one ? one : recs.get(one.id);
      if (!r) continue;
      const e = r.e;
      if (!list && !this.visible(e, aud)) continue;
      if (!known.has(e.id)) continue;
      if (e.hands?.news) {
        passed.push(e);
        const face = e.me.owner === null ? undefined : this.faces.get(e.me.owner);
        if (face && !people.includes(face) && !this.meets(face, known, true)) people.push(face);
      }
      const only = r.moved && !r.mask && !e.cues && !e.about && !r.parent;
      if (e.cues && e.about) about.push(e);
      if (only && !r.far) small.push(r);
      else if (only && r.far) far.push(r);
      else rec.push(r);
    }
    for (const e of list ?? this.ents.values()) {
      if (e.removed || known.has(e.id) || (!list && !this.visible(e, aud))) continue;
      const r = recs.get(e.id) ?? this.fullRec(e, T);
      const face = e.me.owner === null ? undefined : this.faces.get(e.me.owner);
      if (face && !people.includes(face) && !this.meets(face, known)) people.push(face);
      adds.push(e);
      full.push(r);
      if (e.cues && e.about) about.push(e);
      known.add(e.id);
    }
    if (aud.view) dels.sort((a, b) => a - b);
    if (dels.length) {
      w.u8(S_DEL);
      w.varint(dels.length);
      for (const id of dels) w.id(id);
    }
    if (people.length) {
      w.u8(S_WHO);
      w.varint(people.length);
      for (const face of people) this.writeFace(w, face);
    }
    if (adds.length) {
      w.u8(S_ADD);
      w.varint(adds.length);
      for (const e of adds) this.writeAdd(w, e);
    }
    if (passed.length) {
      w.u8(S_OWN);
      w.varint(passed.length);
      for (const e of passed) if (e.hands) this.writeHands(w, e, e.hands, T);
    }
    this.section(w, S_SMALL, small, (r) => {
      this.writeId(w, r.e.id);
      w.u8(r.e.stamp);
      this.writePos(w, r, false);
    });
    this.section(w, S_FAR, far, (r) => {
      this.writeId(w, r.e.id);
      w.u8(r.e.stamp);
      this.writePos(w, r, true);
    });
    const count = rec.length + full.length + about.length;
    if (count) {
      w.u8(S_REC);
      w.varint(count);
      for (const r of full) this.writeRec(w, r, true, T);
      for (const r of rec) this.writeRec(w, r, false, T);
      for (const e of about) this.writeAbout(w, e, T);
    }
    if (this.dataDirty) this.writeData(w);
    if (w.n === start) return null;
    return { payload: w.finish(), known };
  }

  private meets(face: Face, known: Ids, told = false): boolean {
    for (const e of face.ents) if (known.has(e.id) && !(told && e.hands?.news)) return true;
    return false;
  }

  private writeFace(w: Writer, face: Face): void {
    w.str(face.sid);
    w.str(face.name);
    w.str(face.language);
    w.str(face.look);
  }

  private writeData(w: Writer): void {
    const v = this.dataVersions[this.dataVersions.length - 1];
    w.u8(S_DATA);
    w.varint(1);
    w.u16(v ? v.tick : this.tick);
    w.str(v ? v.json : "");
  }

  private fullRec(e: HEnt, T: number): Rec {
    this.clampStamp(e, T);
    const grid = this.spec;
    const k = e.kind;
    const f = new Float64Array(k.fields.length);
    for (let i = 0; i < k.fields.length; i++) {
      const fs = k.fields[i];
      if (fs) f[i] = quantField(fs.type, numValue(e.me[fs.name]), grid);
    }
    return { e, q: [qpos(e.me.x, grid), qpos(e.me.y, grid), qpos(e.me.z, grid)], f, mask: 0, moved: false, far: false, parent: false };
  }

  private flush(): void {
    const now = this.port.now();
    const T = this.tick;
    const recs = new Map<number, Rec>();
    for (const e of this.dirty) {
      if (e.removed) continue;
      if (e.owe) {
        this.gather(e, e.owe);
        if (e.owe.named.size > 0) e.fixDue = true;
      }
      const r = this.record(e, T);
      if (r) recs.set(e.id, r);
    }
    const removed = this.gone.splice(0);
    const regive = [...this.regive];
    this.regive.clear();
    let sent = 0;
    const refused: Audience[] = [];
    if (this.spec.near) this.seeAll();
    const auds = [...this.audiences.values()];
    const single = auds.length === 1;
    const before: Set<number>[] = [];
    const room = Math.max(1, this.limits().bytes - 4);
    const deltas = auds.map((aud) => this.buildDelta(aud, recs, T, removed, regive));
    let frames = 0;
    for (const built of deltas) if (built) frames = Math.max(frames, Math.ceil(built.payload.length / room));
    this.deltaFrames = Math.max(1, frames);
    this.keepFree = single ? 0 : frames;
    for (const p of this.players.values()) {
      if (now - p.syncAt >= PIECES_MS) p.pieces = [];
      if (p.owed && now >= p.syncAt + SYNC_GAP_MS) p.needSync = true;
      if (!p.needSync) continue;
      const { aud } = p;
      const was = aud.known;
      if (aud.view) aud.known = this.shownTo(aud);
      this.sync(p, regive);
      if (!aud.view) continue;
      if (p.needSync) aud.known = was;
      else deltas[auds.indexOf(aud)] = this.buildDelta(aud, recs, T, removed, regive);
    }
    this.keepFree = 0;
    const { viewN } = this;
    const counts = auds.map((aud) => aud.n);
    const alike: { payload: Uint8Array; auds: Audience[] }[] = [];
    auds.forEach((aud, i) => {
      const payload = deltas[i]?.payload;
      if (!payload) return;
      const same = aud.view ? alike.find((a) => a.auds[0]?.view && sameBytes(a.payload, payload)) : undefined;
      if (same) same.auds.push(aud);
      else alike.push({ payload, auds: [aud] });
    });
    for (const { payload, auds: list } of alike) {
      const all = this.reachAll(list);
      if (all?.length === 0) continue;
      if (this.sendPayload(payload, all)) sent++;
      else if (list.length === 1) refused.push(...list);
      else for (const aud of list) {
        const to = this.reach(aud);
        if (to?.length === 0) continue;
        if (this.sendPayload(payload, to)) sent++;
        else refused.push(aud);
      }
    }
    auds.forEach((aud, i) => {
      before.push(aud.known);
      const built = deltas[i];
      if (!built) return;
      aud.n = built.payload[1] ?? 0;
      if (aud.view) this.viewN = aud.n;
      if (aud.view) this.arrived(aud.view.sid, aud.known, built.known);
      aud.known = built.known;
      aud.echoGap = ECHO_MS;
      aud.echoAt = now + ECHO_MS;
    });
    this.lastFlush = now;
    if (refused.length > 0 && sent === 0) {
      auds.forEach((aud, i) => {
        if (aud.known === before[i]) return;
        aud.n = counts[i] ?? aud.n;
        aud.known = before[i] ?? aud.known;
      });
      this.viewN = viewN;
      this.gone.push(...removed);
      for (const id of regive) this.regive.add(id);
      this.interval = Math.min(1000, this.interval * 1.5);
      return;
    }
    auds.forEach((aud, i) => {
      const built = deltas[i];
      if (built) this.logDelta(aud, built.payload);
    });
    if (refused.length > 0) {
      this.interval = Math.min(1000, this.interval * 1.5);
      this.calmAt = now + CALM_MS;
      for (const aud of auds) {
        if (refused.includes(aud)) continue;
        this.audiences.delete(aud.key);
        this.audiences.set(aud.key, aud);
      }
    } else if (now >= this.calmAt) this.interval = Math.max(1000 / this.spec.rate, this.interval * 0.9);
    for (const aud of refused) {
      for (const sid of aud.sids) {
        const p = this.players.get(sid);
        if (!p || p.needSync) continue;
        if (now >= p.syncAt + SYNC_GAP_MS) p.needSync = true;
        else p.owed = true;
      }
    }
    for (const e of this.dirty) {
      if (e.removed) continue;
      const r = recs.get(e.id);
      if (r) this.commit(e, r, T);
      for (const [sid, held] of e.held) {
        const last = held[0];
        if (!last || last.frame >= 0) continue;
        if (r && (r.moved || r.mask || r.parent || last.vals)) {
          last.frame = T;
          last.stamp = e.stamp;
        } else if (held.length > 1) held.shift();
        else e.held.delete(sid);
      }
      e.dirty = false;
      this.settleHands(e, T);
    }
    for (const e of this.fresh) {
      if (e.removed || e.born) continue;
      this.commit(e, this.fullRec(e, T), T);
    }
    this.fresh = [];
    this.dirty.clear();
    this.bury(removed);
    this.finish();
  }

  private bury(removed: readonly HEnt[]): void {
    for (const e of removed) {
      if (this.ents.get(e.id) === e) this.ents.delete(e.id);
      this.byKind.get(e.kind.name)?.delete(e);
    }
  }

  private finish(): void {
    this.dataDirty = false;
    if (this.newFaces > 0) for (const face of this.faces.values()) face.fresh = false;
    this.newFaces = 0;
    for (const p of this.players.values()) {
      for (const e of p.ents) {
        if (!e.fixDue || e.removed) continue;
        if (!p.synced || !e.kind.controlled || !(p.aud.view?.sight?.tracks ?? p.aud.known).has(e.id)) e.fixDue = false;
        else if (!p.needSync && !p.owed) this.fix(p, e);
      }
    }
  }

  private locate(crowd: Crowd<HEnt, Face>, e: HEnt): void {
    if (e.kind.near === Infinity) return;
    if (e.me.parent === null) crowd.riders.delete(e);
    else {
      crowd.riders.add(e);
      return;
    }
    crowd.grid.put(e, e.me.x, e.me.y, e.me.z);
  }

  private crowdFlush(crowd: Crowd<HEnt, Face>): void {
    const now = this.port.now();
    const T = this.tick;
    const turn = ++crowd.turn;
    const { work } = crowd;
    crowd.arena.reset();
    crowd.sheet.rows = 0;
    crowd.warm.length = 0;
    work.length = 0;
    for (const e of this.dirty) {
      if (e.removed) continue;
      if (e.owe) {
        this.gather(e, e.owe);
        if (e.owe.named.size > 0) e.fixDue = true;
      }
      this.locate(crowd, e);
      this.enlist(crowd, e);
    }
    for (const e of crowd.lag) if (!e.removed && e.out.turn !== turn) this.enlist(crowd, e);
    for (const e of crowd.riders) {
      if (e.removed || e.me.parent === null) crowd.riders.delete(e);
      else {
        const { x, y, z } = this.place(e);
        crowd.grid.put(e, x, y, z);
      }
    }
    if (this.dirty.size > 0) crowd.stirred = turn;
    const again = this.lookAgain;
    this.lookAgain = false;
    const removed = this.gone.splice(0);
    const regive = [...this.regive];
    this.regive.clear();
    for (const e of removed) {
      crowd.grid.drop(e);
      crowd.riders.delete(e);
      crowd.lag.delete(e);
    }
    crowd.fresh = this.fresh;
    this.fresh = [];
    const each = this.port.limits().each ?? Infinity;
    const quickest = this.quickest();
    const next = Math.max(quickest, this.interval * CROWD_HURRY);
    const most = (Math.min(this.spec.budget, each) * quickest) / 1000 - 12;
    const slowest = slowestPace(quickest);
    crowd.bytes = 0;
    this.keepFree = 1;
    this.deltaFrames = 1;
    let sent = 0;
    const refused: Player[] = [];
    for (const p of this.players.values()) {
      const { view } = p.aud;
      const sight = view?.sight;
      if (!view || !sight) continue;
      if (now - p.syncAt >= PIECES_MS) p.pieces = [];
      if (p.owed && now >= p.syncAt + SYNC_GAP_MS) p.needSync = true;
      if (!p.synced && !p.needSync) continue;
      sight.coming.length = 0;
      const from = this.standing(view);
      const jumped = this.jumped(sight, from);
      if (again || jumped || p.needSync || sight.whole || (turn + sight.n) % LOOK_TURNS === 0 || this.meetsFresh(crowd, p, from)) this.lookAround(crowd, p, sight, from);
      if (p.needSync) this.crowdSync(crowd, p, sight, regive, T);
      if (!p.synced) continue;
      if ((turn + sight.n) % RANK_TURNS === 0) this.rank(sight, view.sid, turn, most, slowest);
      const went = this.crowdDelta(crowd, p, sight, T, now);
      if (went === true) sent++;
      else if (went === false && !this.port.away?.(p.sid)) refused.push(p);
      view.near?.clear();
    }
    this.keepFree = 0;
    for (const e of work) this.crowdCommit(crowd, e, T);
    for (const e of crowd.warm) if (!e.born) this.crowdCommit(crowd, e, T);
    this.settleChanges(crowd, T);
    this.lastFlush = now;
    if (refused.length > 0) {
      crowd.stirred = turn;
      this.interval = Math.min(CROWD_SLOWEST_MS, this.interval * 1.25);
      this.calmAt = now + CROWD_CALM_MS;
      for (const p of refused) {
        this.players.delete(p.sid);
        const rest = [...this.players];
        this.players.clear();
        this.players.set(p.sid, p);
        for (const [sid, other] of rest) this.players.set(sid, other);
      }
    } else {
      const share = each * this.players.size;
      crowd.load += ((crowd.bytes * 1000) / this.interval - crowd.load) * CROWD_FEEL;
      if (this.interval < quickest) this.interval = next;
      else if (crowd.load > share * CROWD_FULL) this.interval = Math.min(CROWD_SLOWEST_MS, this.interval / CROWD_HURRY);
      else if (now >= this.calmAt && (crowd.bytes * 1000) / next <= share) this.interval = next;
    }
    this.dirty.clear();
    this.bury(removed);
    this.finish();
  }

  private enlist(crowd: Crowd<HEnt, Face>, e: HEnt): void {
    const o = e.out;
    o.turn = crowd.turn;
    crowd.work.push(e);
    if (e.dirty) o.warm(crowd.turn);
    if (!e.born) return;
    const hung = parentOf(e.me) !== e.sentParent;
    if (hung) this.lookAgain = true;
    if (hung || e.cues || e.about || e.held.size > 0 || e.hands?.news) o.urgent = crowd.turn;
  }

  private jumped(sight: Viewer<HEnt, Face>, from: readonly Point[]): boolean {
    const [at] = from;
    if (!at) return false;
    const reach = this.spec.close * 0.4;
    const far = !(Math.abs(at.x - sight.x) <= reach && Math.abs(at.y - sight.y) <= reach && Math.abs(at.z - sight.z) <= reach);
    if (!far) return false;
    sight.x = at.x;
    sight.y = at.y;
    sight.z = at.z;
    return true;
  }

  private meetsFresh(crowd: Crowd<HEnt, Face>, p: Player, from: readonly Point[]): boolean {
    for (const e of crowd.fresh) {
      if (e.removed || (e.zone !== 0 && !p.aud.zones.has(e.zone))) continue;
      if (e.kind.near === Infinity || e.me.owner === p.sid) return true;
      if (nearest(from, e.out) <= e.kind.near ** 2) return true;
    }
    return false;
  }

  private lookAround(crowd: Crowd<HEnt, Face>, p: Player, sight: Viewer<HEnt, Face>, from: readonly Point[]): void {
    const { zones } = p.aud;
    const mark = ++crowd.marks;
    const { found, fresh } = crowd;
    const { coming } = sight;
    found.length = 0;
    const reach = this.spec.reach * STAY;
    for (const at of from) crowd.grid.around(at.x, at.y, at.z, reach, found);
    const want = (e: HEnt, d2: number, fixed: boolean): void => {
      const o = e.out;
      if (o.mark === mark) {
        if (fixed) {
          const t = sight.tracks.get(e.id);
          if (t) t.fixed = true;
          else for (const c of coming) if (c.e === e) c.fixed = true;
        }
        return;
      }
      o.mark = mark;
      const t = sight.tracks.get(e.id);
      if (t && t.e === e) {
        t.mark = mark;
        t.d2 = d2;
        t.fixed = fixed;
      } else coming.push({ e, d2, fixed });
      let up = e.me.parent === null ? null : this.ent(e.me.parent);
      for (let i = 0; up && i < 16; i++) {
        if (up.zone !== 0 && !zones.has(up.zone)) break;
        want(up, d2, fixed || up.kind.near === Infinity);
        up = null;
      }
    };
    for (const e of p.ents) if (!e.removed && (e.zone === 0 || zones.has(e.zone))) want(e, 0, true);
    const { focus } = p.aud.view ?? {};
    if (focus && "kind" in focus && !focus.removed && (focus.zone === 0 || zones.has(focus.zone))) want(focus, 0, true);
    for (const e of found) {
      if (e.removed || e.out.mark === mark || (e.zone !== 0 && !zones.has(e.zone))) continue;
      const d2 = nearest(from, e.out);
      const far = e.kind.near * (sight.tracks.has(e.id) ? STAY : 1);
      if (d2 <= far * far) want(e, d2, false);
    }
    const wide = (e: HEnt): void => {
      if (e.kind.near === Infinity && !e.removed && (e.zone === 0 || zones.has(e.zone))) want(e, 0, true);
    };
    if (sight.whole) {
      for (const k of this.spec.kinds) if (k.near === Infinity) for (const e of this.pool(k.name)) wide(e);
    } else for (const e of fresh) wide(e);
    for (const t of sight.list) t.gone = t.mark !== mark && (sight.whole || t.e.kind.near < Infinity);
    sight.whole = false;
  }

  private rank(sight: Viewer<HEnt, Face>, sid: string, turn: number, most: number, slowest: number): void {
    const { factor } = this;
    const old = this.tick - PAST_TICKS * this.spec.tick;
    for (const t of sight.list) if (t.past && t.since < old) t.past = null;
    sight.rank(turn, most, slowest, (t) => {
      if (!factor) return 1;
      try {
        const v = factor(t.e.me, sid, Math.sqrt(t.d2));
        return typeof v === "number" && v > 0 ? v : 1;
      } catch (err) {
        this.codeFailed(err);
        return 1;
      }
    });
  }

  private crowdSync(crowd: Crowd<HEnt, Face>, p: Player, sight: Viewer<HEnt, Face>, regive: readonly number[], T: number): void {
    const shown: { e: HEnt; d2: number; fixed: boolean }[] = [];
    const later: typeof shown = [];
    for (const t of sight.list) if (!t.gone && !t.e.removed) shown.push(t);
    for (const c of sight.coming) {
      if (!c.e.born && !this.dirty.has(c.e)) this.warmUp(crowd, c.e, T);
      (c.e.born ? shown : later).push(c);
    }
    this.sync(p, regive, shown.map((c) => c.e));
    if (p.needSync) {
      sight.whole = true;
      return;
    }
    const next = shown.map((c) => track(c.e, c.d2, c.fixed, this.faceOf(c.e)));
    for (const t of next) t.e.out.watch++;
    sight.clear();
    for (const t of next) {
      sight.add(t);
      t.e.out.watch--;
      const { trail } = t.e;
      t.past = new Trail(1, trail.nf);
      t.past.take(trail, -Infinity, Infinity, 1);
      t.since = trail.n > 0 ? trail.frame(trail.n - 1) : T - 1;
      if (regive.includes(t.e.id)) t.epoch--;
      if (t.e.hands?.news) t.hands--;
      this.greet(sight, t.face, 1);
    }
    sight.coming = later;
    sight.stale = -1;
    sight.data = this.dataDirty ? -1 : this.dataSerial;
    sight.gap = 0;
    sight.frame = T;
  }

  private faceOf(e: HEnt): Face | null {
    return e.me.owner === null ? null : (this.faces.get(e.me.owner) ?? null);
  }

  private greet(sight: Viewer<HEnt, Face>, face: Face | null, by: number): void {
    if (!face) return;
    const known = sight.people.get(face);
    if (known) known.count += by;
    else if (by > 0) sight.people.set(face, { count: by, version: face.version });
    if (known && known.count <= 0) sight.people.delete(face);
  }

  private warmUp(crowd: Crowd<HEnt, Face>, e: HEnt, T: number): void {
    this.measure(crowd, e);
    this.clampStamp(e, T);
    this.settleBase(crowd, e, T);
    e.born = true;
  }

  private measure(crowd: Crowd<HEnt, Face>, e: HEnt): number {
    const o = e.out;
    if (o.rowTurn === crowd.turn) return o.row;
    const { sheet } = crowd;
    const row = sheet.add();
    o.rowTurn = crowd.turn;
    o.row = row;
    const k = e.kind;
    if (this.fast[k.index]?.measure(e.me, sheet.q, row * 3, sheet.f, row * sheet.nf)) return row;
    measureSlowly(e.me, k, this.spec, sheet.q, row * 3, sheet.f, row * sheet.nf, (v) => qpos(v, this.spec));
    for (let i = 0; i < 3; i++) this.edge(k, k.keys[i] ?? "", numValue(e.me[k.keys[i] ?? ""]));
    k.fields.forEach((fs, i) => {
      const v = numValue(e.me[fs.name]);
      const f = sheet.f[row * sheet.nf + i] ?? 0;
      if (fs.type === "num") this.edge(k, fs.name, v);
      else if (fs.type === "u8" && f !== Math.round(v)) this.warn(`${fs.name} of a "${k.name}" is ${v} and a "u8" holds 0 to 255, so players get ${f}: use "int"`, `${k.name}.${fs.name} u8`);
    });
    return row;
  }

  private piece(crowd: Crowd<HEnt, Face>, e: HEnt, i: number, T: number): number {
    const row = this.measure(crowd, e);
    const { sheet, arena: w } = crowd;
    const part = row * PARTS + i;
    const done = sheet.len[part] ?? 0;
    if (done >= 0) return done;
    this.clampStamp(e, T);
    const o = e.out;
    const from = w.n;
    sheet.at[part] = from;
    sheet.items[part] = 1;
    const k = e.kind;
    const cues = e.cues || e.about;
    let type = C_REC;
    if (i === ADDED) this.writeAdd(w, e);
    else if (i === WHOLE) this.writePiece(w, crowd, e, (k.computed ? 0 : R_FAR) | R_PARENT, k.fields.length ? 2 ** k.fields.length - 1 : 0, cues, null);
    else {
      const tier = i > 0 ? o.tiers[i] : null;
      const q = tier ? tier.q : e.sentQ;
      const f = tier ? tier.f : e.sentF;
      const { q: nowQ, f: nowF } = sheet;
      const qi = row * 3;
      const fi = row * sheet.nf;
      let moved = 0;
      if (!k.computed) for (let j = 0; j < 3; j++) {
        const d = (nowQ[qi + j] ?? 0) - (q[j] ?? 0);
        if (d === 0) continue;
        if (d > 127 || d < -127) moved = R_FAR;
        else if (moved === 0) moved = R_SMALL;
      }
      let mask = 0;
      for (let j = 0; j < f.length; j++) if (nowF[fi + j] !== f[j]) mask |= 1 << j;
      const parent = parentOf(e.me) !== (tier ? tier.parent : e.sentParent) || rehung(e);
      if (!moved && !mask && !parent && !cues && !(e.force && (i === 0 || o.urgent === crowd.turn))) return (sheet.len[part] = 0);
      if (moved && !mask && !parent && !cues) {
        w.id(e.id);
        w.u8(e.stamp);
        this.writePlace(w, nowQ, qi, moved === R_FAR ? null : q);
        type = moved === R_FAR ? C_FAR : C_SMALL;
      } else this.writePiece(w, crowd, e, moved | (parent ? R_PARENT : 0), mask, cues, moved === R_SMALL ? q : null);
      o.size = w.n - from;
    }
    if (i !== ADDED && e.cues && e.about) {
      this.writeAbout(w, e, T);
      sheet.items[part] = 2;
    }
    sheet.type[part] = type;
    return (sheet.len[part] = w.n - from);
  }

  private writePlace(w: Writer, q: Int32Array, at: number, base: Int32Array | null): void {
    const { axes } = this.spec;
    for (let i = 0; i < 3; i++) {
      if ((i === 1 && axes === "xz") || (i === 2 && axes === "xy")) continue;
      if (base) w.i8((q[at + i] ?? 0) - (base[i] ?? 0));
      else writeQ(w, q[at + i] ?? 0, this.spec);
    }
  }

  private writePiece(w: Writer, { sheet }: Crowd<HEnt, Face>, e: HEnt, flags: number, mask: number, cues: number, base: Int32Array | null): void {
    const k = e.kind;
    const { row } = e.out;
    w.id(e.id);
    w.u8(e.stamp);
    if (mask) flags |= R_FIELDS;
    if (cues) flags |= e.cues ? R_CUES : R_CUES | R_ABOUT;
    w.u8(flags);
    if (flags & (R_FAR | R_SMALL)) this.writePlace(w, sheet.q, row * 3, base);
    if (mask) {
      this.writeMask(w, k, mask);
      for (let i = 0; i < k.fields.length; i++) {
        const fs = k.fields[i];
        if (fs && mask & (1 << i)) writeField(w, fs.type, sheet.f[row * sheet.nf + i] ?? 0, this.spec);
      }
    }
    if (cues) w.varint(cues);
    if (flags & R_PARENT) w.id(parentOf(e.me));
  }

  private crowdDelta(crowd: Crowd<HEnt, Face>, p: Player, sight: Viewer<HEnt, Face>, T: number, now: number): boolean | null {
    const { turn, arena, small, far, rec, sheet } = crowd;
    const { aud } = p;
    small.reset();
    far.reset();
    rec.reset();
    const { stale, coming } = sight;
    let smalls = 0;
    let fars = 0;
    let recs = 0;
    const dels: number[] = [];
    const about: HEnt[] = [];
    const adds = coming.slice();
    const turns: Track<HEnt, Face>[] = [];
    const notes: Track<HEnt, Face>[] = [];
    const back: Track<HEnt, Face>[] = [];
    const passed: Track<HEnt, Face>[] = [];
    let dead = false;
    for (const t of sight.list) {
      const { e } = t;
      const o = e.out;
      if (t.gone || e.removed || t.epoch !== o.epoch) {
        dels.push(e.id);
        dead = true;
        if (e.removed && e.about) about.push(e);
        else if (!e.removed && !t.gone) adds.push({ e, d2: t.d2, fixed: t.fixed });
        t.gone = true;
        continue;
      }
      let i = -1;
      const phase = turn + e.id;
      const { n, want } = t;
      const due = n === 1 || o.urgent === turn || (phase & (n - 1)) === 0;
      if (want !== n && turn >= t.at && (phase & (Math.max(want, n) - 1)) === 0) turns.push(t);
      else if (want > n && want !== t.told) notes.push(t);
      else if (want === n && t.told !== n) notes.push(t);
      if (t.lost < 0) {
        if (o.turn === turn && due) i = n === 1 ? 0 : paceIndex(n);
      } else if (due) {
        if (unsent(t, t.lost, turn)) i = WHOLE;
        back.push(t);
      } else crowd.stirred = turn;
      if (i < 0) continue;
      const len = this.piece(crowd, e, i, T);
      if (len === 0) continue;
      if (t.hands !== o.hands) passed.push(t);
      const part = o.row * PARTS + i;
      const type = sheet.type[part];
      const into = type === C_SMALL ? small : type === C_FAR ? far : rec;
      into.copy(arena, sheet.at[part] ?? 0, len);
      if (type === C_SMALL) smalls++;
      else if (type === C_FAR) fars++;
      else recs += sheet.items[part] ?? 1;
    }
    const people: Face[] = [];
    for (const { e } of adds) {
      const face = e.me.owner === null ? undefined : this.faces.get(e.me.owner);
      if (face && !people.includes(face) && !sight.people.has(face)) people.push(face);
    }
    for (const { e } of passed) {
      const face = this.faceOf(e);
      if (face && !people.includes(face) && !sight.people.has(face)) people.push(face);
    }
    if (this.newFaces > 0 || stale >= 0) for (const [face, known] of sight.people) if (known.version !== face.version && !people.includes(face)) people.push(face);
    if (adds.length > 1) adds.sort((a, b) => a.e.seq - b.e.seq);
    const w = this.startDelta(aud, T);
    const start = w.n;
    if (dels.length) {
      dels.sort((a, b) => a - b);
      w.u8(S_DEL);
      w.varint(dels.length);
      for (const id of dels) w.id(id);
    }
    if (people.length) {
      w.u8(S_WHO);
      w.varint(people.length);
      for (const face of people) this.writeFace(w, face);
    }
    if (adds.length) {
      w.u8(S_ADD);
      w.varint(adds.length);
      for (const { e } of adds) {
        const len = this.piece(crowd, e, ADDED, T);
        w.copy(arena, sheet.at[e.out.row * PARTS + ADDED] ?? 0, len);
      }
    }
    if (passed.length) {
      w.u8(S_OWN);
      w.varint(passed.length);
      for (const { e, lost } of passed) {
        if (e.hands?.news && lost < 0) this.writeHands(w, e, e.hands, T);
        else this.writeOwn(w, e, true, e.stamp, sheet.q, e.out.row * 3, sheet.f, e.out.row * sheet.nf, parentOf(e.me));
      }
    }
    if (smalls) {
      w.u8(S_SMALL);
      w.varint(smalls);
      w.copy(small, 0, small.n);
    }
    if (fars) {
      w.u8(S_FAR);
      w.varint(fars);
      w.copy(far, 0, far.n);
    }
    let count = recs + about.length;
    for (const { e } of adds) {
      this.piece(crowd, e, WHOLE, T);
      count += sheet.items[e.out.row * PARTS + WHOLE] ?? 1;
    }
    if (count) {
      w.u8(S_REC);
      w.varint(count);
      for (const { e } of adds) {
        const part = e.out.row * PARTS + WHOLE;
        w.copy(arena, sheet.at[part] ?? 0, sheet.len[part] ?? 0);
      }
      w.copy(rec, 0, rec.n);
      for (const e of about) this.writeAbout(w, e, T);
    }
    const base = 1000 / this.spec.rate;
    const gap = this.interval > base * 1.1 ? Math.min(255, Math.ceil((base * 1.25 ** Math.ceil(Math.log(this.interval / base) / Math.log(1.25))) / 4)) : 0;
    const paces = turns.filter((t) => t.told !== t.want);
    const tell = notes.length + paces.length + (gap === sight.gap ? 0 : 1);
    if (tell) {
      w.u8(S_PACE);
      w.varint(tell);
      if (gap !== sight.gap) {
        w.id(0);
        w.u8(gap);
      }
      for (const t of notes) {
        w.id(t.e.id);
        w.u8(t.want);
      }
      for (const t of paces) {
        w.id(t.e.id);
        w.u8(t.want);
      }
    }
    if (sight.data !== this.dataSerial && this.dataVersions.length > 0) this.writeData(w);
    if (w.n > start) {
      const payload = w.finish();
      if (p.waits || !this.sendPayload(payload, [p.sid])) {
        if (stale < 0) {
          sight.stale = turn - 1;
          sight.staleAt = now;
          for (const t of sight.list) {
            if (t.lost >= 0) continue;
            t.lost = turn - 1;
            t.upto = sight.frame;
          }
        } else if (now - sight.staleAt >= STALE_MS) p.owed = true;
        sight.whole = true;
        for (const t of sight.list) t.gone = false;
        return p.waits ? null : false;
      }
      crowd.bytes += payload.length;
      this.logDelta(aud, payload);
      aud.n = payload[1] ?? 0;
      aud.echoGap = ECHO_MS;
      aud.echoAt = now + ECHO_MS;
      this.deltaFrames = Math.max(this.deltaFrames, Math.ceil(payload.length / Math.max(1, this.limits().bytes - 4)));
    }
    sight.gap = gap;
    sight.data = this.dataSerial;
    for (const face of people) {
      const known = sight.people.get(face);
      if (known) known.version = face.version;
    }
    for (const t of passed) {
      this.greet(sight, t.face, -1);
      t.face = this.faceOf(t.e);
      this.greet(sight, t.face, 1);
    }
    for (const t of notes) tellPace(t, t.want, T);
    for (const t of turns) {
      const n = t.want;
      if (t.told !== n) tellPace(t, n, T);
      crowd.changes.push({ t, n: t.n, from: this.sourceOf(t.e, t.n), upto: t.lost >= 0 ? t.upto : T, sample: t.lost >= 0 && unsent(t, t.lost, turn), line: t.lost >= 0 && t.hands !== t.e.out.hands });
      t.lost = -1;
      if (n > 1) this.openTier(t.e, n, crowd);
      sight.switch(t, n);
    }
    for (const t of back) {
      if (t.lost >= 0 && unsent(t, t.lost, turn)) {
        crowd.changes.push({ t, n: t.n, from: this.sourceOf(t.e, t.n), upto: t.upto, sample: true, line: t.hands !== t.e.out.hands });
        sight.switch(t, t.n);
      }
      t.lost = -1;
    }
    for (const t of passed) t.hands = t.e.out.hands;
    if (dead) {
      for (const t of sight.list) if (t.gone) this.greet(sight, t.face, -1);
      sight.sweep();
    }
    for (const c of adds) {
      const { e } = c;
      const face = this.faceOf(e);
      const t = track(e, c.d2, c.fixed, face);
      sight.add(t);
      crowd.changes.push({ t, n: 1, from: null, upto: T, sample: true, line: false });
      this.greet(sight, face, 1);
      if (!e.born && e.out.turn !== turn) crowd.warm.push(e);
      if (e.kind.controlled && e.me.owner === p.sid) {
        e.fixDue = true;
        if (e.owe) for (let i = 0; i <= e.kind.size; i++) e.owe.named.add(i);
      }
    }
    coming.length = 0;
    sight.frame = T;
    sight.stale = -1;
    return w.n > start ? true : null;
  }

  private openTier(e: HEnt, n: number, crowd: Crowd<HEnt, Face>): void {
    const o = e.out;
    const i = paceIndex(n);
    if (o.tiers[i]) return;
    o.tiers[i] = new Tier(new Trail(HOST_TRAIL, e.kind.fields.length));
    o.live++;
    if (o.turn !== crowd.turn) {
      o.turn = crowd.turn;
      crowd.work.push(e);
    }
  }

  private settleBase(crowd: Crowd<HEnt, Face>, e: HEnt, T: number): void {
    keepBase(crowd.sheet, e.out.row, e.sentQ, e.sentF);
    e.sentParent = parentOf(e.me);
    this.pushLine(e, e.trail, T);
    this.pushTrail(crowd, e, e.trail, T);
  }

  private pushTrail({ sheet }: Crowd<HEnt, Face>, e: HEnt, trail: Trail, T: number, row = e.out.row): void {
    trail.put(e.stamp, T, sheet.q, row * 3, this.spec.unit, sheet.f, row * sheet.nf, parentOf(e.me));
  }

  private crowdCommit(crowd: Crowd<HEnt, Face>, e: HEnt, T: number): void {
    if (e.removed) return;
    const o = e.out;
    if (o.watch === 0) {
      e.born = e.force = e.dirty = false;
      e.cues = e.about = 0;
      e.trail.clear();
      e.held.clear();
      this.settleHands(e, T);
      crowd.lag.delete(e);
      return;
    }
    const { sheet } = crowd;
    const row = this.measure(crowd, e);
    this.clampStamp(e, T);
    const parent = parentOf(e.me);
    const placed = !e.kind.computed;
    const changed = !e.born || differs(sheet, row, e.sentQ, e.sentF, placed) || parent !== e.sentParent;
    if (changed || (e.dirty && (e.force || e.cues || e.about))) {
      this.settleBase(crowd, e, T);
      o.changed = crowd.turn;
    }
    if (e.dirty) this.settleHeld(e, changed, T);
    let late = false;
    if (o.live > 0) for (let i = 1; i < 4; i++) {
      const tier = o.tiers[i];
      if (!tier) continue;
      const due = !tier.ready || o.urgent === crowd.turn || ((crowd.turn + e.id) & ((PACES[i] ?? 1) - 1)) === 0;
      const other = differs(sheet, row, tier.q, tier.f, placed) || parent !== tier.parent;
      if (!due) {
        late ||= other;
        continue;
      }
      if (!tier.ready || other || (o.urgent === crowd.turn && (e.force || e.cues || e.about))) {
        this.pushLine(e, tier.trail, T);
        this.pushTrail(crowd, e, tier.trail, T);
      }
      keepBase(sheet, row, tier.q, tier.f);
      tier.parent = parent;
      tier.ready = true;
    }
    if (late) crowd.lag.add(e);
    else crowd.lag.delete(e);
    this.settleHands(e, T);
    e.cues = 0;
    e.about = 0;
    e.force = e.dirty = false;
    e.born = true;
  }

  private settleHeld(e: HEnt, changed: boolean, T: number): void {
    for (const [sid, held] of e.held) {
      const last = held[0];
      if (!last || last.frame >= 0) continue;
      if (changed || last.vals) {
        last.frame = T;
        last.stamp = e.stamp;
      } else if (held.length > 1) held.shift();
      else e.held.delete(sid);
    }
  }

  private commit(e: HEnt, r: Rec, T: number): void {
    const unit = this.spec.unit;
    e.sentQ[0] = r.q[0];
    e.sentQ[1] = r.q[1];
    e.sentQ[2] = r.q[2];
    e.sentF.set(r.f);
    e.sentParent = parentOf(e.me);
    const k = e.kind;
    const vals = this.readBuf;
    vals[0] = r.q[0] * unit;
    vals[1] = r.q[1] * unit;
    vals[2] = r.q[2] * unit;
    for (let i = 0; i < k.fields.length; i++) vals[3 + i] = r.f[i] ?? 0;
    vals[3 + k.fields.length] = e.sentParent;
    this.pushLine(e, e.trail, T);
    e.trail.push(e.stamp, T, vals);
    e.cues = 0;
    e.about = 0;
    e.force = false;
    e.born = true;
  }

  private nextGen(kept = this.gens): number {
    const now = Math.floor(this.port.now()) >>> 0;
    const after = heardOf(this.gens, kept) ? this.gens : kept;
    this.gens = heardOf(after, now) ? (after + 1) >>> 0 : now;
    return this.gens;
  }

  private arrived(sid: string, was: ReadonlySet<number>, known: ReadonlySet<number>): void {
    for (const e of this.players.get(sid)?.ents ?? []) {
      if (!e.kind.controlled || was.has(e.id) || !known.has(e.id)) continue;
      e.fixDue = true;
      if (e.owe) for (let i = 0; i <= e.kind.size; i++) e.owe.named.add(i);
    }
  }

  private fix(p: Player, e: HEnt): void {
    const { owe } = e;
    if (owe && !e.again) {
      this.gather(e, owe);
      if (owe.named.size === 0) {
        e.fixDue = false;
        return;
      }
    }
    const w = new Writer(64);
    const gen = (p.gen + 1) & 255;
    const k = e.kind;
    w.u8(DOWN_FIX);
    w.id(e.id);
    w.u8(gen);
    const T = this.tick;
    const tick = k.authority === "player" ? e.reportTick : p.last === -Infinity && e.hands ? p.syncTick : p.last;
    w.u16(tick === -Infinity ? T : Math.max(tick, T - WIRE_AGE));
    this.writeExact(w, e);
    const owed = owe ? this.writeOwe(w, e, owe) : 0;
    const frame = w.finish();
    if (!this.take(1, [p.sid], p) || !this.out(frame, [p.sid])) return;
    this.stats.fixes++;
    if (owe) {
      this.owed(e, owe, owed);
      return;
    }
    p.gen = gen;
    p.genAt = this.port.now();
    const due = e.again ? p.unsure.get(e) : undefined;
    p.unsure.set(e, { gen: due ? due.gen : gen, at: this.port.now(), tries: due ? due.tries + 1 : 0 });
    e.again = false;
    e.fixDue = false;
  }

  private writeExact(w: Writer, e: HEnt): void {
    const k = e.kind;
    const at = e.apart ?? e.me;
    for (const d of this.spec.dims) w.f32(at[d]);
    for (let i = 3; i < k.size; i++) writeKey(w, k, i, numValue(e.me[k.keys[i] ?? ""]));
    w.id(this.rides(e) ?? 0);
  }

  private sync(p: Player, regive: readonly number[], shown?: readonly HEnt[]): void {
    const T = this.tick;
    const aud = p.aud;
    const w = new Writer(1024);
    const n = aud.view && !this.crowd ? this.viewN : aud.n;
    const known: Ids = shown ? new Set(shown.map((e) => e.id)) : aud.known;
    w.u8(DOWN_SYNC);
    w.u8(n);
    w.u32(T);
    w.u32(this.spec.shape);
    w.u32(this.port.settled ? 0 : this.spec.source);
    const moved = [...p.ents].filter((e) => e.born && e.fixDue && !e.owe && !regive.includes(e.id));
    const gen = moved.length > 0 ? (p.gen + 1) & 255 : p.gen;
    w.u8(gen);
    const oldest = T - WIRE_AGE;
    w.u16(p.last === -Infinity ? T : Math.max(p.last, oldest));
    const v = this.dataVersions[this.dataVersions.length - 1];
    if (v) {
      w.u8(1);
      w.u16(Math.max(v.tick, oldest));
      w.str(v.json);
    } else w.u8(0);
    const list: HEnt[] = [];
    for (const e of shown ?? this.ents.values()) if (!e.removed && e.born && known.has(e.id)) list.push(e);
    w.varint(list.length);
    const grid = this.spec;
    const told: { e: HEnt; owe: Owe; gen: number }[] = [];
    for (const e of list) {
      this.writeAdd(w, e);
      const k = e.kind;
      const n = e.trail.n - 1;
      const stamp = n >= 0 ? e.trail.stamp(n) : e.stamp;
      const frame = n >= 0 ? e.trail.frame(n) : T;
      const shift = Math.max(0, oldest - frame);
      w.u16(stamp + shift);
      w.u16(frame + shift);
      for (const d of this.spec.dims) writeQ(w, e.sentQ[d === "x" ? 0 : d === "y" ? 1 : 2] ?? 0, grid);
      for (let i = 0; i < k.fields.length; i++) {
        const fs = k.fields[i];
        if (fs) writeField(w, fs.type, e.sentF[i] ?? 0, grid);
      }
      if (e.me.owner === p.sid && k.controlled) {
        w.u8(1);
        this.writeExact(w, e);
        if (e.owe) told.push({ e, owe: e.owe, gen: this.writeOwe(w, e, e.owe) });
      } else w.u8(0);
    }
    if (this.faces.size > 0) {
      const people = [...this.faces.values()].filter((face) => this.meets(face, known));
      w.varint(people.length);
      for (const face of people) this.writeFace(w, face);
    }
    if (!this.sendPayload(w.finish(), [p.sid], p)) return;
    aud.n = n;
    p.needSync = false;
    p.owed = false;
    p.synced = true;
    p.gen = gen;
    p.syncAt = p.genAt = this.port.now();
    p.syncTick = T;
    for (const due of p.unsure.values()) {
      due.at = p.syncAt;
      due.tries = Math.max(due.tries, 1);
    }
    for (const { e, owe, gen } of told) if (!regive.includes(e.id)) this.owed(e, owe, gen);
    for (const e of moved) {
      p.unsure.set(e, { gen, at: p.syncAt, tries: 1 });
      e.fixDue = e.again = false;
    }
    p.heard = p.syncAt;
    p.stalled = false;
    p.seen = Math.max(p.seen, T);
    this.stats.syncs++;
  }

  private keepNow(): void {
    this.lastKeep = this.port.now();
    this.keepDirty = false;
    const w = new Writer(1024);
    w.u8(KEEP_MAGIC);
    w.u32(this.spec.shape);
    w.u32(this.tick);
    w.u16(this.nextId);
    w.varint(this.players.size);
    for (const sid of this.players.keys()) w.str(sid);
    const v = this.dataVersions[this.dataVersions.length - 1];
    const head = w.n;
    w.str(v ? v.json : "");
    const list = [...this.ents.values()].filter((e) => !e.removed && e.kind.keep);
    const sizes = new Map([["world.data", w.n - head]]);
    w.varint(list.length);
    for (const e of list) {
      const from = w.n;
      const alone = this.ridesUnkept(e);
      const at = alone ? positionOf(e.me, { x: 0, y: 0, z: 0 }, (id) => this.get(id)) : null;
      w.id(e.id);
      w.u8(e.kind.index);
      w.str(e.me.owner ?? "");
      w.u8(e.zone);
      w.id(at ? 0 : parentOf(e.me));
      for (let i = 0; i < e.kind.size; i++) {
        const axis = i === 0 ? "x" : i === 1 ? "y" : i === 2 ? "z" : null;
        writeKey(w, e.kind, i, at && axis ? at[axis] : numValue(e.me[e.kind.keys[i] ?? ""]));
      }
      const { owe } = e;
      if (owe) {
        this.gather(e, owe);
        w.u32(owe.gen);
        writeKeys(w, owe.sent.keys(), e.kind.size + 1);
        writeKeys(w, owe.named, e.kind.size + 1);
      }
      if (e.hands) w.u8(e.hands.lent ? 1 : 0);
      sizes.set(e.kind.name, (sizes.get(e.kind.name) ?? 0) + w.n - from);
    }
    if (w.n > KEEP_MAX) {
      if (!this.keepFull) {
        const most = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([kind, bytes]) => `${kind} (${bytes})`);
        this.bus.emit("error", new Error(`world is ${w.n} bytes, over the ${KEEP_MAX} that can be kept, so until it fits a restart of your process gets ${this.keptOnce ? "the last one that did" : "no world back"}. Most of it is ${most.join(", ")}: set keep: false on kinds your handler makes again itself`));
      }
      this.keepFull = true;
      return;
    }
    this.keepFull = false;
    this.keptOnce = true;
    this.port.keep(w.finish());
  }

  private ridesUnkept(e: HEnt): boolean {
    const up = this.up(e.id);
    return up !== null && this.ent(up)?.kind.keep === false;
  }

  private load(bytes: Uint8Array): void {
    const r = new Reader(bytes);
    if (r.u8() !== KEEP_MAGIC) return;
    if (r.u32() !== this.spec.shape) return;
    const tick = r.u32();
    this.base = tick + 1;
    this.nextId = r.u16() || 1;
    const present = new Set<string>();
    const seats = r.varint();
    for (let i = 0; i < seats; i++) present.add(r.str());
    const json = r.str();
    if (json) this.dataVersions = [{ tick: this.base, json, value: JSON.parse(json) }];
    const count = r.varint();
    for (let i = 0; i < count; i++) {
      const id = r.id();
      const k = this.spec.kinds[r.u8()];
      const owner = r.str();
      const zone = r.u8();
      const parent = r.id();
      if (!k) throw new RangeError("kept world has an unknown kind");
      const me = makeEnt(k, id, owner || null, parent || null);
      for (let j = 0; j < k.size; j++) me[k.keys[j] ?? ""] = readKey(r, k, j);
      const owe = k.controlled && k.authority === "player" && owner !== "" ? this.owes(me, k, false) : null;
      if (owe) {
        owe.gen = r.u32();
        owe.next = this.nextGen(owe.gen);
        for (const key of readKeys(r, k.size + 1)) owe.sent.set(key, owe.gen);
        for (const key of readKeys(r, k.size + 1)) owe.named.add(key);
      }
      const hands = makeHands(k, k.takes && r.u8() === 1);
      this.ents.set(id, {
        id,
        seq: ++this.seqs,
        active: false,
        out: new Out(),
        kind: k,
        me,
        zone,
        stamp: this.base,
        born: false,
        removed: false,
        sentQ: new Int32Array(3),
        sentF: new Float64Array(k.fields.length),
        sentParent: 0,
        cues: 0,
        about: 0,
        goneIn: 0,
        force: false,
        dirty: true,
        trail: new Trail(HOST_TRAIL, k.fields.length),
        held: new Map(),
        awake: typeof k.def.tick === "function" && !owner,
        drive: null,
        rest: true,
        fixDue: k.controlled && owner !== "",
        again: false,
        by: null,
        reportTick: -Infinity,
        placed: this.base - Math.ceil(REACH_MS / this.spec.stepMs),
        owe,
        since: this.base,
        stood: { x: 0, y: 0, z: 0, on: null },
        apart: null,
        hands,
        ve: null,
      });
    }
    this.keptOnce = true;
    this.restored = new Set();
    this.keptPresent = present;
    for (const e of this.ents.values()) {
      this.byKind.get(e.kind.name)?.add(e);
      this.dirty.add(e);
      this.fresh.push(e);
      this.restored.add(e);
      this.activate(e);
    }
    this.dataDirty = this.dataVersions.length > 0;
  }
}

const said = new WeakMap<object, Set<string>>();

function rehung(e: HEnt): boolean {
  return e.hands !== null && e.hands.line && e.hands.parent !== parentOf(e.me);
}

function hold(h: HEnt, sid: string, place: boolean, bits: number): void {
  const held = h.held.get(sid) ?? [];
  let last = held[0];
  if (!last || last.frame >= 0) held.unshift((last = { frame: -1, stamp: 0, place, bits, vals: null }));
  last.place ||= place;
  last.bits |= bits;
  const top = last;
  h.held.set(sid, held.filter((o) => {
    if (o === top) return true;
    if (place) o.place = false;
    o.bits &= ~bits;
    return o.place || o.bits !== 0;
  }));
}

function within(from: readonly Point[], at: Point, reach: number): boolean {
  for (const o of from) {
    const dx = at.x - o.x;
    const dy = at.y - o.y;
    const dz = at.z - o.z;
    if (dx * dx + dy * dy + dz * dz <= reach) return true;
  }
  return false;
}

function nearest(from: readonly Point[], at: Point): number {
  let d2 = Infinity;
  for (const o of from) {
    const dx = at.x - o.x;
    const dy = at.y - o.y;
    const dz = at.z - o.z;
    d2 = Math.min(d2, dx * dx + dy * dy + dz * dz);
  }
  return d2;
}

function unsent({ e: { out }, n }: Track<HEnt, Face>, stale: number, turn: number): boolean {
  return out.turn === turn || out.changed > stale - n + 1;
}

function differs({ q: nowQ, f: nowF, nf }: Sheet, row: number, q: Int32Array, f: Float64Array, placed: boolean): boolean {
  const at = row * 3;
  if (placed && (nowQ[at] !== q[0] || nowQ[at + 1] !== q[1] || nowQ[at + 2] !== q[2])) return true;
  for (let i = 0; i < f.length; i++) if (nowF[row * nf + i] !== f[i]) return true;
  return false;
}

function keepBase({ q: nowQ, f: nowF, nf }: Sheet, row: number, q: Int32Array, f: Float64Array): void {
  for (let i = 0; i < 3; i++) q[i] = nowQ[row * 3 + i] ?? 0;
  for (let i = 0; i < f.length; i++) f[i] = nowF[row * nf + i] ?? 0;
}

function tellPace(t: Track<HEnt>, n: number, T: number): void {
  t.before = t.told;
  t.told = n;
  t.toldAt = T;
}

function zoneKey(zones: readonly number[]): string {
  return [...new Set(zones.filter((z) => Number.isInteger(z) && z > 0 && z < 256))].sort((a, b) => a - b).join(",");
}

function prune(list: number[], now: number): void {
  let i = 0;
  while (i < list.length && (list[i] ?? 0) <= now - WINDOW_MS) i++;
  if (i > 0) list.splice(0, i);
}

export function hostWorld<D>(def: WorldDef<D>, port: HostPort): HostWorld<D> {
  return new Host(def, port);
}
