import { fnv, type Reader, type Writer } from "./codec.js";
import { makeHop, type Hop } from "./trail.js";
import type { Axes, Ent, FieldType, Point, Input, InputType, KindDef, Vec, WorldDef } from "./types.js";

export interface FieldSpec {
  name: string;
  type: FieldType;
}

export interface KindSpec {
  name: string;
  index: number;
  def: KindDef<unknown>;
  fields: FieldSpec[];
  own: FieldSpec[];
  keys: string[];
  slots: Map<string, number>;
  ints: Uint8Array;
  size: number;
  maskBytes: number;
  authority: "app" | "player";
  controlled: boolean;
  computed: boolean;
  awake: boolean;
  takes: boolean;
  keep: boolean;
  slack: number;
  snap: number;
  speed: number;
  near: number;
  hop: Hop | null;
}

export interface InputSpec {
  name: string;
  type: InputType;
}

export interface Spec {
  def: WorldDef<unknown>;
  axes: Axes;
  dims: ("x" | "y" | "z")[];
  plane: ["x", "y" | "z"];
  tick: number;
  stepMs: number;
  dt: number;
  rate: number;
  up: number;
  unit: number;
  wide: boolean;
  drawn: boolean;
  near: boolean;
  takes: boolean;
  close: number;
  reach: number;
  budget: number;
  buttons: InputSpec[];
  inputs: InputSpec[];
  inputSize: number;
  kinds: KindSpec[];
  kindMap: Map<string, KindSpec>;
  cues: string[];
  cueIndex: Map<string, number>;
  shape: number;
  source: number;
}

export const LATE_MS = 2000;
export const STALL_MS = 1000;
export const RING = 128;
export const ANGLE_STEP = Math.PI / 128;
export const AIM_STEP = Math.PI / 32768;
export const Q16 = 32767;
export const FINE = 16777216;
const CLOSE = 0.25;
const BUDGET_KB = 8;
const Q32 = 2147483647;
const TAU = Math.PI * 2;
const FIELD_TYPES: readonly FieldType[] = ["num", "angle", "u8", "flag", "ref", "int"];
const INPUT_TYPES: readonly InputType[] = ["stick", "axis", "angle", "aim", "button", "point"];
const RESERVED = new Set(["id", "kind", "owner", "parent", "x", "y", "z", "mine", "fields", "yaw", "speed"]);

function clampInt(v: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(v)));
}

function fieldList(kind: string, record: Record<string, FieldType> | undefined, taken: Set<string>): FieldSpec[] {
  const out: FieldSpec[] = [];
  if (!record) return out;
  for (const [name, type] of Object.entries(record)) {
    if (!FIELD_TYPES.includes(type)) throw new TypeError(`world kind "${kind}": field "${name}" has unknown type "${String(type)}"`);
    if (RESERVED.has(name) || taken.has(name)) throw new TypeError(`world kind "${kind}": field name "${name}" is taken`);
    taken.add(name);
    out.push({ name, type });
  }
  return out;
}

function source(fn: unknown): string {
  return typeof fn === "function" ? String(fn) : "";
}

function takeable(kd: KindDef<unknown>): boolean {
  return typeof kd.step === "function" && typeof kd.at !== "function" && kd.authority !== "player";
}

export function makeSpec<D>(def: WorldDef<D>): Spec {
  if (!def || typeof def !== "object" || !def.kinds || typeof def.kinds !== "object") throw new TypeError("world definition needs kinds");
  const axes: Axes = def.axes === "xy" || def.axes === "xyz" ? def.axes : "xz";
  const dims: ("x" | "y" | "z")[] = axes === "xy" ? ["x", "y"] : axes === "xz" ? ["x", "z"] : ["x", "y", "z"];
  const plane: ["x", "y" | "z"] = axes === "xy" ? ["x", "y"] : ["x", "z"];
  const tick = clampInt(def.tick, 20, 60, 30);
  const rate = clampInt(def.rate, 1, 30, 10);
  const up = clampInt(def.up, 1, 30, 10);
  const unit = typeof def.unit === "number" && def.unit > 0 && Number.isFinite(def.unit) ? def.unit : 1 / 128;
  const wide = typeof def.size === "number" && def.size / unit > Q16;
  const buttons: InputSpec[] = [];
  const inputs: InputSpec[] = [];
  for (const [name, type] of Object.entries(def.input ?? {})) {
    if (!INPUT_TYPES.includes(type)) throw new TypeError(`world input "${name}" has unknown type "${String(type)}"`);
    if (type === "button") buttons.push({ name, type });
    else inputs.push({ name, type });
  }
  let inputSize = Math.ceil(buttons.length / 8);
  for (const i of inputs) inputSize += inputBytes(i.type, dims.length, wide);
  const names = Object.keys(def.kinds).sort();
  if (names.length === 0) throw new TypeError("world definition needs at least one kind");
  if (names.length > 255) throw new TypeError("world definition has more than 255 kinds");
  const kinds: KindSpec[] = [];
  const kindMap = new Map<string, KindSpec>();
  let shapeText = `${axes}|${tick}|${rate}|${up}|${unit}${wide ? "w" : ""}|${buttons.map((b) => b.name).join(",")}|${inputs.map((i) => `${i.name}:${i.type}`).join(",")}|${(def.cues ?? []).join(",")}`;
  let sourceText = "";
  for (let index = 0; index < names.length; index++) {
    const name = names[index] ?? "";
    const k = def.kinds[name];
    if (!k || typeof k !== "object") throw new TypeError(`world kind "${name}" is not an object`);
    const kd: KindDef<unknown> = k;
    const taken = new Set<string>();
    const fields = fieldList(name, kd.fields, taken);
    const own = fieldList(name, kd.own, taken);
    if (fields.length > 31) throw new TypeError(`world kind "${name}" has more than 31 fields`);
    if (own.length > 31) throw new TypeError(`world kind "${name}" has more than 31 own fields`);
    const authority = kd.authority === "player" ? "player" : "app";
    const keys = ["x", "y", "z", ...fields.map((f) => f.name), ...own.map((f) => f.name)];
    const ints = new Uint8Array(keys.length);
    [...fields, ...own].forEach((f, i) => {
      if (f.type === "int") ints[3 + i] = 1;
    });
    const spec: KindSpec = {
      name,
      index,
      def: kd,
      fields,
      own,
      keys,
      slots: new Map(keys.map((k, i) => [k, i])),
      ints,
      size: 3 + fields.length + own.length,
      maskBytes: Math.ceil(fields.length / 8),
      authority,
      controlled: typeof kd.step === "function",
      computed: typeof kd.at === "function",
      awake: kd.awake === true,
      takes: kd.takes === true && takeable(kd),
      keep: kd.keep !== false,
      slack: typeof kd.slack === "number" && kd.slack > 0 ? kd.slack : 0,
      snap: typeof kd.snap === "number" && kd.snap > 0 ? kd.snap : 4,
      speed: typeof kd.speed === "number" && kd.speed > 0 ? kd.speed : Infinity,
      near: typeof kd.near === "number" && kd.near > 0 && typeof kd.at !== "function" ? kd.near : Infinity,
      hop: typeof kd.speed === "number" && kd.speed > 0 ? makeHop(kd.speed, 1000 / tick, rate, unit) : null,
    };
    kinds.push(spec);
    kindMap.set(name, spec);
    shapeText += `|${name}:${authority === "player" ? "player2" : authority}:${spec.controlled ? 1 : 0}${spec.computed ? 1 : 0}${spec.awake ? "a" : ""}${spec.near < Infinity ? "n" : ""}${spec.takes ? "t" : ""}:${fields.map((f) => `${f.name}=${f.type}`).join(",")}:${own.map((f) => `${f.name}=${f.type}`).join(",")}`;
    sourceText += `|${name}:${source(kd.step)}:${source(kd.tick)}:${source(kd.at)}:${source(kd.limit)}`;
  }
  const cues = [...(def.cues ?? [])].slice(0, 32);
  const cueIndex = new Map<string, number>();
  cues.forEach((c, i) => cueIndex.set(c, i));
  return {
    def,
    axes,
    dims,
    plane,
    tick,
    stepMs: 1000 / tick,
    dt: 1 / tick,
    rate,
    up,
    unit,
    wide,
    drawn: def.reads === "drawn",
    near: kinds.some((k) => k.near < Infinity),
    takes: kinds.some((k) => k.takes),
    close: Math.min(...kinds.map((k) => k.near)) * CLOSE,
    reach: Math.max(...kinds.map((k) => (k.near < Infinity ? k.near : 0))),
    budget: (typeof def.budget === "number" && def.budget > 0 ? def.budget : BUDGET_KB) * 1024,
    buttons,
    inputs,
    inputSize,
    kinds,
    kindMap,
    cues,
    cueIndex,
    shape: fnv(shapeText),
    source: fnv(sourceText),
  };
}

export function doubts<D>(def: WorldDef<D>): string[] {
  const out: string[] = [];
  const range = (name: string, v: unknown, lo: number, hi: number, fallback: number): void => {
    if (v === undefined || (typeof v === "number" && v >= lo && v <= hi)) return;
    out.push(`${name} is ${String(v)}, not a number from ${lo} to ${hi}, so the world runs at ${clampInt(typeof v === "number" ? v : undefined, lo, hi, fallback)}`);
  };
  const above = (name: string, v: unknown, instead: string): void => {
    if (v !== undefined && !(typeof v === "number" && v > 0)) out.push(`${name} is ${String(v)}, not a number above 0, so ${instead}`);
  };
  if (def.axes !== undefined && !["xy", "xz", "xyz"].includes(def.axes)) out.push(`axes is ${JSON.stringify(def.axes)}, not "xy", "xz" or "xyz", so the world runs in "xz"`);
  if (def.reads !== undefined && def.reads !== "fresh" && def.reads !== "drawn") out.push(`reads is ${JSON.stringify(def.reads)}, not "fresh" or "drawn", so it's "fresh"`);
  range("tick", def.tick, 20, 60, 30);
  range("rate", def.rate, 1, 30, 10);
  range("up", def.up, 1, 30, 10);
  above("unit", def.unit, "it's 1/128");
  above("size", def.size, "it's left out");
  above("budget", def.budget, `it's ${BUDGET_KB}`);
  if (def.cues && def.cues.length > 32) out.push(`cues lists ${def.cues.length} names, and a world has room for 32, so ${def.cues.slice(32).join(", ")} never fire`);
  for (const [name, kind] of Object.entries(def.kinds)) {
    if (kind.authority !== undefined && kind.authority !== "app" && kind.authority !== "player") out.push(`kind "${name}": authority is ${JSON.stringify(kind.authority)}, not "app" or "player", so it's "app"`);
    for (const fn of ["step", "tick", "at", "limit"] as const) if (kind[fn] !== undefined && typeof kind[fn] !== "function") out.push(`kind "${name}": ${fn} is not a function, so it never runs`);
    if (kind.speed !== Infinity) above(`kind "${name}": speed`, kind.speed, "it's left out");
    if (kind.near !== Infinity) above(`kind "${name}": near`, kind.near, "everyone gets them all");
    if (kind.near !== undefined && typeof kind.at === "function") out.push(`kind "${name}": near does nothing next to "at", which costs no bytes while it moves, so everyone gets them all`);
    if (kind.takes === true && !takeable(kind)) out.push(`kind "${name}": takes needs a step, no "at" and authority "app", so nobody can take one`);
  }
  return out;
}

function inputBytes(type: InputType, dims: number, wide: boolean): number {
  if (type === "stick" || type === "aim") return 2;
  if (type === "point") return dims * (wide ? 4 : 2);
  return 1;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function numOf(v: unknown): number {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  return v ? 1 : 0;
}

function prop(v: unknown, k: string): unknown {
  return typeof v === "object" && v !== null ? Reflect.get(v, k) : undefined;
}

function vecOf(v: unknown): Vec | null {
  if (typeof v !== "object" || v === null) return null;
  return { x: numOf(prop(v, "x")), y: numOf(prop(v, "y")) };
}

export function packInput(spec: Spec, input: Readonly<Record<string, unknown>>, out: Uint8Array, at: number): void {
  let o = at;
  const nb = Math.ceil(spec.buttons.length / 8);
  for (let i = 0; i < nb; i++) out[o + i] = 0;
  for (let i = 0; i < spec.buttons.length; i++) {
    const b = spec.buttons[i];
    if (b && input[b.name]) out[o + (i >> 3)] = (out[o + (i >> 3)] ?? 0) | (1 << (i & 7));
  }
  o += nb;
  for (const spec1 of spec.inputs) {
    const v = input[spec1.name];
    if (spec1.type === "stick") {
      const s = vecOf(v);
      out[o++] = Math.round(clamp(s ? s.x : 0, -1, 1) * 127) & 255;
      out[o++] = Math.round(clamp(s ? s.y : 0, -1, 1) * 127) & 255;
    } else if (spec1.type === "axis") {
      out[o++] = Math.round(clamp(numOf(v), -1, 1) * 127) & 255;
    } else if (spec1.type === "angle") {
      const a = numOf(v);
      out[o++] = Math.round(a / ANGLE_STEP) & 255;
    } else if (spec1.type === "aim") {
      const q = Math.round(numOf(v) / AIM_STEP);
      out[o++] = (q >> 8) & 255;
      out[o++] = q & 255;
    } else {
      for (const d of spec.dims) {
        const q = qpos(numOf(prop(v, d)), spec);
        if (spec.wide) {
          out[o++] = (q >> 24) & 255;
          out[o++] = (q >> 16) & 255;
        }
        out[o++] = (q >> 8) & 255;
        out[o++] = q & 255;
      }
    }
  }
}

function i8(b: number): number {
  return b >= 128 ? b - 256 : b;
}

export function makeInput(spec: Spec): Input {
  const input: Input = {};
  for (const b of spec.buttons) input[b.name] = false;
  for (const i of spec.inputs) {
    if (i.type === "stick") input[i.name] = { x: 0, y: 0 };
    else if (i.type === "point") input[i.name] = { x: 0, y: 0, z: 0 };
    else input[i.name] = 0;
  }
  return input;
}

export function decodeInput(spec: Spec, bytes: Uint8Array, at: number, into: Input): Input {
  let o = at;
  const nb = Math.ceil(spec.buttons.length / 8);
  for (let i = 0; i < spec.buttons.length; i++) {
    const b = spec.buttons[i];
    if (b) into[b.name] = (((bytes[o + (i >> 3)] ?? 0) >> (i & 7)) & 1) === 1;
  }
  o += nb;
  for (const s of spec.inputs) {
    if (s.type === "stick") {
      const v = vecIn(into, s.name);
      v.x = i8(bytes[o++] ?? 0) / 127;
      v.y = i8(bytes[o++] ?? 0) / 127;
    } else if (s.type === "axis") {
      into[s.name] = i8(bytes[o++] ?? 0) / 127;
    } else if (s.type === "angle") {
      into[s.name] = i8(bytes[o++] ?? 0) * ANGLE_STEP;
    } else if (s.type === "aim") {
      into[s.name] = ((i8(bytes[o] ?? 0) << 8) | (bytes[o + 1] ?? 0)) * AIM_STEP;
      o += 2;
    } else {
      const v = vecIn(into, s.name);
      v.x = 0;
      v.y = 0;
      v.z = 0;
      for (const d of spec.dims) {
        let q: number;
        if (spec.wide) {
          q = ((bytes[o] ?? 0) << 24) | ((bytes[o + 1] ?? 0) << 16) | ((bytes[o + 2] ?? 0) << 8) | (bytes[o + 3] ?? 0);
          o += 4;
        } else {
          q = ((bytes[o] ?? 0) << 8) | (bytes[o + 1] ?? 0);
          if (q >= 32768) q -= 65536;
          o += 2;
        }
        v[d] = q * spec.unit;
      }
    }
  }
  return into;
}

function vecIn(into: Input, name: string): Vec {
  const v = into[name];
  if (typeof v === "object" && v !== null) return v;
  const made: Vec = { x: 0, y: 0 };
  into[name] = made;
  return made;
}

export function neutral(bytes: Uint8Array, at: number, size: number): boolean {
  for (let i = 0; i < size; i++) if (bytes[at + i] !== 0) return false;
  return true;
}

export function sameBytes(a: Uint8Array, ai: number, b: Uint8Array, bi: number, size: number): boolean {
  for (let i = 0; i < size; i++) if (a[ai + i] !== b[bi + i]) return false;
  return true;
}

export interface Grid {
  unit: number;
  wide: boolean;
}

export function qpos(v: number, grid: Grid): number {
  const max = grid.wide ? Q32 : Q16;
  return clamp(Math.round(v / grid.unit), -max - 1, max);
}

export function writeQ(w: Writer, q: number, grid: Grid): void {
  if (grid.wide) w.varint(((q << 1) ^ (q >> 31)) >>> 0);
  else w.i16(q);
}

export function readQ(r: Reader, grid: Grid): number {
  if (!grid.wide) return r.i16();
  const u = r.varint();
  return (u >>> 1) ^ -(u & 1);
}

export function int32(v: number): number {
  const n = Math.round(v);
  return n < -2147483648 ? -2147483648 : n > 2147483647 ? 2147483647 : n;
}

export function turnTo(a: number, b: number, f: number): number {
  const v = a + (b - a - TAU * Math.round((b - a) / TAU)) * f;
  return v - TAU * Math.round(v / TAU);
}

export function quantField(type: FieldType, v: number, grid: Grid): number {
  if (type === "num") return qpos(v, grid) * grid.unit;
  if (type === "int") return int32(v);
  if (type === "angle") return i8(Math.round(v / ANGLE_STEP) & 255) * ANGLE_STEP;
  if (type === "u8") return clamp(Math.round(v), 0, 255);
  if (type === "flag") return v ? 1 : 0;
  return clamp(Math.round(v), 0, 32767);
}

export function writeField(w: Writer, type: FieldType, v: number, grid: Grid): void {
  if (type === "num") writeQ(w, qpos(v, grid), grid);
  else if (type === "int") {
    const q = int32(v);
    w.varint(((q << 1) ^ (q >> 31)) >>> 0);
  }
  else if (type === "angle") w.u8(Math.round(v / ANGLE_STEP) & 255);
  else if (type === "u8") w.u8(clamp(Math.round(v), 0, 255));
  else if (type === "flag") w.u8(v ? 1 : 0);
  else w.id(clamp(Math.round(v), 0, 32767));
}

export function readField(r: Reader, type: FieldType, grid: Grid): number {
  if (type === "num") return readQ(r, grid) * grid.unit;
  if (type === "int") {
    const u = r.varint();
    return (u >>> 1) ^ -(u & 1);
  }
  if (type === "angle") return i8(r.u8()) * ANGLE_STEP;
  if (type === "u8") return r.u8();
  if (type === "flag") return r.u8() ? 1 : 0;
  return r.id();
}

export function numValue(v: unknown): number {
  return numOf(v);
}

export function makeEnt(kind: KindSpec, id: number, owner: string | null, parent: number | null): Ent {
  const e: Ent = { id, kind: kind.name, owner, parent, x: 0, y: 0, z: 0 };
  for (const f of kind.fields) e[f.name] = 0;
  for (const f of kind.own) e[f.name] = 0;
  return e;
}

export function readValues(e: Ent, kind: KindSpec, out: Float64Array): void {
  const keys = kind.keys;
  out[0] = numOf(e.x);
  out[1] = numOf(e.y);
  out[2] = numOf(e.z);
  for (let i = 3; i < keys.length; i++) out[i] = numOf(e[keys[i] ?? ""]);
}

export function writeValues(e: Ent, kind: KindSpec, values: Float64Array, upto = kind.size): void {
  const keys = kind.keys;
  for (let i = 0; i < upto; i++) e[keys[i] ?? ""] = values[i] ?? 0;
}

export function writeExact(w: Writer, kind: KindSpec, i: number, v: number): void {
  if (kind.ints[i]) w.i32(int32(v));
  else w.f32(v);
}

export function readExact(r: Reader, kind: KindSpec, i: number): number {
  return kind.ints[i] ? r.i32() : r.f32();
}

export function settle(e: Ent, kind: KindSpec): string {
  const keys = kind.keys;
  const ints = kind.ints;
  let bad = "";
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i] ?? "";
    const v = e[k];
    const n = ints[i] ? int32(numOf(v)) : Math.fround(numOf(v));
    if (v === n) continue;
    if (typeof v === "number" && !Number.isFinite(v)) bad = k;
    e[k] = n;
  }
  const p = e.parent;
  if (p !== null && (typeof p !== "number" || !Number.isFinite(p) || p <= 0)) e.parent = null;
  return bad;
}

export function showValues(view: Ent, k: KindSpec, vals: Float64Array, upto: number, orig: Float64Array): void {
  const { keys, ints } = k;
  view.x = orig[0] = Math.fround(vals[0] ?? 0);
  view.y = orig[1] = Math.fround(vals[1] ?? 0);
  view.z = orig[2] = Math.fround(vals[2] ?? 0);
  for (let i = 3; i < keys.length; i++) {
    const v = i < upto ? (vals[i] ?? 0) : 0;
    view[keys[i] ?? ""] = orig[i] = ints[i] ? int32(v) : Math.fround(v);
  }
}

export function sameValues(a: Float64Array, b: Float64Array, size: number): boolean {
  for (let i = 0; i < size; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function untouched(view: Ent, k: KindSpec, orig: Float64Array): boolean {
  const { keys } = k;
  if (view.x !== orig[0] || view.y !== orig[1] || view.z !== orig[2]) return false;
  for (let i = 3; i < keys.length; i++) if (view[keys[i] ?? ""] !== orig[i]) return false;
  return true;
}

export function parentOf(e: Ent): number {
  const p = e.parent;
  return typeof p === "number" && p > 0 ? p : 0;
}

export const CHAIN_MAX = 32;

export function loops(id: number, parent: number | null, up: (id: number) => number | null | undefined): boolean {
  let p: number | null | undefined = parent;
  for (let i = 0; i <= CHAIN_MAX; i++) {
    if (p === null || p === undefined || p <= 0) return false;
    if (p === id) return true;
    p = up(p);
  }
  return true;
}

export interface About<E> {
  on: E;
  bits: number;
}

export function cueTarget(entity: Ent | number | null | undefined, me: Ent): number {
  if (entity === undefined) return me.id;
  return typeof entity === "number" ? entity : (entity?.id ?? 0);
}

export function adds(kind: KindSpec | undefined, field: string, amount: number): number {
  const i = kind?.slots.get(field) ?? -1;
  if (!kind || i < 0 || typeof amount !== "number" || !Number.isFinite(amount)) return -1;
  const type = (kind.fields[i - 3] ?? kind.own[i - 3 - kind.fields.length])?.type;
  return type === "flag" || type === "ref" ? -1 : i;
}

export function addCue<E>(list: About<E>[], on: E, bit: number): void {
  const known = list.find((a) => a.on === on);
  if (known) known.bits |= bit;
  else list.push({ on, bits: bit });
}

interface Rehung {
  list: readonly ({ view: Ent; parent: number | null; orig: Float64Array } | undefined)[];
  count: number;
}

function rehang(e: Ent, was: number | null, before: Float64Array, get: (id: number) => Ent | null): void {
  let x = numOf(e.x);
  let y = numOf(e.y);
  let z = numOf(e.z);
  let turned = false;
  let p = e.parent;
  const top = p;
  for (let i = 0; i <= (turned ? 2 * CHAIN_MAX : CHAIN_MAX) && typeof p === "number" && p > 0; i++) {
    if (i > 0 && p === top && !turned) break;
    if (p === e.id) {
      if (turned) break;
      turned = true;
      x += before[0] ?? 0;
      y += before[1] ?? 0;
      z += before[2] ?? 0;
      p = was;
      continue;
    }
    const q = get(p);
    if (!q) break;
    x += numOf(q.x);
    y += numOf(q.y);
    z += numOf(q.z);
    p = q.parent;
  }
  p = was;
  for (let i = 0; i < CHAIN_MAX && typeof p === "number" && p > 0 && p !== e.id; i++) {
    const q = get(p);
    if (!q) break;
    x -= numOf(q.x);
    y -= numOf(q.y);
    z -= numOf(q.z);
    p = q.parent;
  }
  e.parent = was;
  e.x = x;
  e.y = y;
  e.z = z;
}

export function pending(call: Rehung | null, up: (id: number) => number | null | undefined): (id: number) => number | null | undefined {
  return (id) => {
    if (call) for (let i = 0; i < call.count; i++) {
      const v = call.list[i];
      if (v && v.view.id === id) return v.view.parent !== v.parent ? v.view.parent : up(id);
    }
    return up(id);
  };
}

export function refuseLoops(me: Ent, was: number | null, before: Float64Array, call: Rehung, up: (id: number) => number | null | undefined, get: (id: number) => Ent | null, trusting = false): boolean {
  let moved = me.parent !== was;
  for (let i = 0; i < call.count && !moved; i++) {
    const v = call.list[i];
    if (v && v.view.parent !== v.parent) moved = true;
  }
  if (!moved) return false;
  let alone = false;
  const given = pending(call, up);
  const next = (id: number): number | null | undefined => (id === me.id ? (alone ? null : me.parent) : given(id));
  const seen = (id: number): number | null | undefined => (id === me.id ? me.parent : get(id)?.parent);
  const bad = (e: Ent): boolean => loops(e.id, e.parent, next) || loops(e.id, e.parent, seen);
  if (me.parent !== was && (trusting ? loops(me.id, me.parent, seen) : bad(me))) rehang(me, was, before, get);
  alone = trusting && loops(me.id, me.parent, next);
  const count = call.count;
  for (let i = 0; i < count; i++) {
    const v = call.list[i];
    if (v && v.view.parent !== v.parent && bad(v.view)) rehang(v.view, v.parent, v.orig, get);
  }
  return true;
}

export function positionOf(e: Ent, out: Point, get: (id: number) => Ent | null): Point {
  let x = numOf(e.x);
  let y = numOf(e.y);
  let z = numOf(e.z);
  let p = e.parent;
  for (let i = 0; i < 32 && typeof p === "number" && p > 0 && p !== e.id; i++) {
    const q = get(p);
    if (!q) break;
    x += numOf(q.x);
    y += numOf(q.y);
    z += numOf(q.z);
    p = q.parent;
  }
  out.x = x;
  out.y = y;
  out.z = z;
  return out;
}
