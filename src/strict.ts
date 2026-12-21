import type { KindDef, WorldDef } from "./world/index.js";

type Shared = "step" | "tick" | "at" | "limit";
type Sink = (name: string, where: string) => void;

const SHARED: readonly Shared[] = ["step", "tick", "at", "limit"];

const KIT = "w.kit.sin, w.kit.cos and w.kit.atan2";
const AWAY = "a value worked out outside shared code (a table in w.data or a module) or the allowed math";

const MATH: Readonly<Record<string, string>> = {
  sin: "w.kit.sin",
  cos: "w.kit.cos",
  atan2: "w.kit.atan2",
  atan: "w.kit.atan2(y, 1)",
  tan: KIT,
  asin: KIT,
  acos: KIT,
  sinh: AWAY,
  cosh: AWAY,
  tanh: AWAY,
  asinh: AWAY,
  acosh: AWAY,
  atanh: AWAY,
  exp: AWAY,
  expm1: AWAY,
  log: AWAY,
  log1p: AWAY,
  log2: AWAY,
  log10: AWAY,
  cbrt: AWAY,
  pow: "multiplication (x * x)",
  hypot: "Math.sqrt(x * x + y * y)",
  random: "w.kit.random()",
};

interface Slot {
  find: () => unknown;
  key: string;
  name: string;
  owner: object | null;
  real: unknown;
  own: boolean;
  trap: (...args: unknown[]) => unknown;
}

let slots: Slot[] | null = null;
let busy = false;
let sink: Sink | null = null;
let where = "";

function makeSlots(): Slot[] {
  const out: Slot[] = [];
  const add = (find: () => unknown, ownerName: string, key: string) => {
    const name = `${ownerName}.${key}`;
    const slot: Slot = {
      find,
      key,
      name,
      owner: null,
      real: null,
      own: false,
      trap(this: unknown, ...args: unknown[]) {
        sink?.(name, where);
        return typeof slot.real === "function" ? Reflect.apply(slot.real, this, args) : undefined;
      },
    };
    out.push(slot);
  };
  for (const key of Object.keys(MATH)) add(() => Reflect.get(globalThis, "Math"), "Math", key);
  add(() => Reflect.get(globalThis, "Date"), "Date", "now");
  add(() => Reflect.get(globalThis, "performance"), "performance", "now");
  return out;
}

function hint(name: string): string {
  const [owner = "", key = ""] = name.split(".");
  return owner === "Math" ? (MATH[key] ?? AWAY) : "w.tick";
}

function arm(list: Slot[]): void {
  for (const s of list) {
    s.owner = null;
    const owner = s.find();
    if (!owner || (typeof owner !== "object" && typeof owner !== "function")) continue;
    const real: unknown = Reflect.get(owner, s.key);
    if (typeof real !== "function") continue;
    s.real = real;
    s.own = Object.prototype.hasOwnProperty.call(owner, s.key);
    if (Reflect.set(owner, s.key, s.trap)) s.owner = owner;
  }
}

function disarm(list: Slot[]): void {
  for (const s of list) {
    const owner = s.owner;
    if (!owner) continue;
    if (s.own) Reflect.set(owner, s.key, s.real);
    else Reflect.deleteProperty(owner, s.key);
    s.owner = null;
  }
}

function guard(fn: (...args: never[]) => unknown, label: string, found: Sink): (...args: unknown[]) => unknown {
  return function (this: unknown, ...args: unknown[]): unknown {
    if (busy) return Reflect.apply(fn, this, args);
    const list = (slots ??= makeSlots());
    busy = true;
    sink = found;
    where = label;
    arm(list);
    try {
      return Reflect.apply(fn, this, args);
    } finally {
      disarm(list);
      busy = false;
      sink = null;
    }
  };
}

export function strictWorld<D>(def: WorldDef<D>, fail: (error: Error) => void): WorldDef<D> {
  if (!def || typeof def !== "object" || !def.kinds || typeof def.kinds !== "object") return def;
  const told = new Set<string>();
  const found: Sink = (name, at) => {
    const key = `${at} ${name}`;
    if (told.has(key)) return;
    told.add(key);
    fail(new Error(`world ${at} called ${name}, which can give other numbers in players' browsers than in your process, so players get corrected; use ${hint(name)}`));
  };
  const kinds: Record<string, KindDef<D>> = {};
  for (const [name, kind] of Object.entries(def.kinds)) {
    if (!kind || typeof kind !== "object") {
      kinds[name] = kind;
      continue;
    }
    const next: KindDef<D> = { ...kind };
    for (const part of SHARED) {
      const fn = kind[part];
      if (typeof fn === "function") Reflect.set(next, part, guard(fn, `kind "${name}" ${part}`, found));
    }
    kinds[name] = next;
  }
  return { ...def, kinds };
}
