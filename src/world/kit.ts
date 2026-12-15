import { numValue, type KindSpec, type Spec } from "./def.js";
import type { Ent, Kit } from "./types.js";

const PI = 3.141592653589793;
const TWO_PI = 6.283185307179586;
const HALF_PI = 1.5707963267948966;

export function sin(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let x = a - TWO_PI * Math.round(a / TWO_PI);
  if (x > HALF_PI) x = PI - x;
  else if (x < -HALF_PI) x = -PI - x;
  const x2 = x * x;
  return x * (1 + x2 * (-1 / 6 + x2 * (1 / 120 + x2 * (-1 / 5040 + x2 * (1 / 362880 + x2 * (-1 / 39916800 + x2 * (1 / 6227020800)))))));
}

export function cos(a: number): number {
  return sin(a + HALF_PI);
}

function atanSmall(t: number): number {
  const t2 = t * t;
  let s = 0;
  let p = t;
  for (let k = 0; k < 9; k++) {
    s += (k % 2 === 0 ? p : -p) / (2 * k + 1);
    p *= t2;
  }
  return s;
}

function atan(t: number): number {
  const neg = t < 0;
  let x = neg ? -t : t;
  const inv = x > 1;
  if (inv) x = 1 / x;
  const h1 = x / (1 + Math.sqrt(1 + x * x));
  const h2 = h1 / (1 + Math.sqrt(1 + h1 * h1));
  let r = 4 * atanSmall(h2);
  if (inv) r = HALF_PI - r;
  return neg ? -r : r;
}

export function atan2(y: number, x: number): number {
  if (x > 0) return atan(y / x);
  if (x < 0) return y >= 0 ? atan(y / x) + PI : atan(y / x) - PI;
  if (y > 0) return HALF_PI;
  if (y < 0) return -HALF_PI;
  return 0;
}

export function mix(a: number, b: number): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13) ^ (b | 0), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

function finite(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function shown(v: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(v) ?? String(v);
  } catch {
    text = String(v);
  }
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
}

export class KitState implements Kit {
  tick = 0;
  busy = false;
  private seed = 1;

  constructor(private readonly spec: Spec) {}

  begin(tick: number, id: number): void {
    this.seed = mix(tick, id) || 1;
    this.tick = tick;
    this.busy = false;
  }

  private intSlot(me: Ent, field: string, fn: string): string {
    const kind: KindSpec | undefined = typeof me === "object" && me !== null ? this.spec.kindMap.get(String(me.kind)) : undefined;
    if (!kind) throw new TypeError(`kit.${fn}: ${shown(me)} is not an entity of this world`);
    const slot = kind.slots.get(field);
    if (slot === undefined || slot < 3 || !kind.ints[slot]) throw new TypeError(`kit.${fn}: kind "${kind.name}" has no "int" field "${field}": declare it in fields or own as { ${field}: "int" }`);
    return field;
  }

  timer(me: Ent, field: string, seconds: number): void {
    const key = this.intSlot(me, field, "timer");
    if (!finite(seconds) || seconds < 0) throw new TypeError(`kit.timer: seconds is ${shown(seconds)}, not a number of seconds of at least 0`);
    const ticks = Math.round(seconds * this.spec.tick);
    if (ticks <= 0) {
      me[key] = 0;
      return;
    }
    me[key] = this.tick + ticks;
    this.busy = true;
  }

  left(me: Ent, field: string): number {
    const key = this.intSlot(me, field, "left");
    const left = numValue(me[key]) - this.tick;
    if (left <= 0) return 0;
    this.busy = true;
    return left / this.spec.tick;
  }

  random(): number {
    this.seed = (this.seed + 0x6d2b79f5) >>> 0;
    let t = this.seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  sin(a: number): number {
    return sin(a);
  }

  cos(a: number): number {
    return cos(a);
  }

  atan2(y: number, x: number): number {
    return atan2(y, x);
  }
}
