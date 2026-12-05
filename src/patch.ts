import { WordBombError } from "./errors.js";

export type PathKey = string | number;
export type Patch = [path: PathKey[], value: unknown] | [path: PathKey[]];

export const SHAPE = { depth: 8, items: 256, key: 64, text: 2048 } as const;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const BIDI = /[‎‏‪-‮⁦-⁩]/;
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function walk(prev: unknown, next: unknown, path: PathKey[], out: Patch[]): void {
  if (prev === next) return;
  if (isObject(prev) && isObject(next)) {
    for (const key of Object.keys(prev)) if (!Object.hasOwn(next, key)) out.push([[...path, key]]);
    for (const key of Object.keys(next)) {
      if (Object.hasOwn(prev, key)) walk(prev[key], next[key], [...path, key], out);
      else out.push([[...path, key], next[key]]);
    }
    return;
  }
  if (Array.isArray(prev) && Array.isArray(next) && prev.length === next.length) {
    for (let i = 0; i < next.length; i++) walk(prev[i], next[i], [...path, i], out);
    return;
  }
  out.push([path, next]);
}

export function diff(prev: unknown, next: unknown): Patch[] {
  const out: Patch[] = [];
  walk(prev, next, [], out);
  return out;
}

function reject(path: readonly PathKey[], why: string): WordBombError {
  return new WordBombError("INVALID", `patch at ${JSON.stringify(path)} rejected: ${why}`);
}

function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

function child(container: unknown, key: PathKey, path: readonly PathKey[], create: boolean): unknown {
  if (Array.isArray(container)) {
    if (typeof key !== "number" || !Number.isInteger(key) || key < 0 || key >= container.length) throw reject(path, "no such array index");
    return container[key];
  }
  if (!isObject(container) || typeof key !== "string") throw reject(path, "can't walk into a value that isn't an object or array");
  if (Object.hasOwn(container, key)) return container[key];
  if (!create) return undefined;
  const made = {};
  put(container, key, made);
  return made;
}

function applyOne(root: unknown, patch: Patch): unknown {
  const path = patch[0];
  if (!Array.isArray(path)) throw reject([], "the path isn't an array");
  const isSet = patch.length > 1;
  if (!path.length) {
    if (!isSet) throw reject(path, "the root can't be deleted");
    return structuredClone(patch[1]);
  }
  let parent = root;
  for (let i = 0; i < path.length - 1; i++) {
    parent = child(parent, path[i] ?? "", path, isSet);
    if (parent === undefined) return root;
  }
  const last = path[path.length - 1] ?? "";
  if (Array.isArray(parent)) {
    if (!isSet) throw reject(path, "array items can't be deleted");
    if (typeof last !== "number" || !Number.isInteger(last) || last < 0 || last > parent.length) throw reject(path, "an array index must be 0 to its length");
    parent[last] = structuredClone(patch[1]);
    return root;
  }
  if (!isObject(parent) || typeof last !== "string") throw reject(path, "can't set a key on a value that isn't an object");
  if (isSet) put(parent, last, structuredClone(patch[1]));
  else delete parent[last];
  return root;
}

export function applyPatch(target: unknown, patches: readonly Patch[]): unknown {
  let root = structuredClone(target);
  for (const patch of patches) root = applyOne(root, patch);
  return root;
}

function where(path: readonly PathKey[], root: string): string {
  return path.reduce<string>((at, key) => (typeof key === "number" ? `${at}[${key}]` : `${at}.${key}`), root);
}

function badText(value: string): string | null {
  if (CONTROL.test(value)) return "a control character";
  if (BIDI.test(value)) return "a bidi control character";
  if (LONE_SURROGATE.test(value)) return "a lone surrogate";
  return null;
}

export function shapeProblem(value: unknown, root: string): string | null {
  const check = (v: unknown, path: PathKey[], depth: number): string | null => {
    if (typeof v === "string") {
      if (v.length > SHAPE.text) return `${where(path, root)} is ${v.length} characters, the limit is ${SHAPE.text}`;
      const bad = badText(v);
      return bad ? `${where(path, root)} has ${bad}` : null;
    }
    if (typeof v !== "object" || v === null) return null;
    if (depth > SHAPE.depth) return `${where(path, root)} is nested ${depth} levels deep, the limit is ${SHAPE.depth}`;
    if (Array.isArray(v)) {
      if (v.length > SHAPE.items) return `${where(path, root)} has ${v.length} items, the limit is ${SHAPE.items}`;
      for (let i = 0; i < v.length; i++) {
        const found = check(v[i], [...path, i], depth + 1);
        if (found) return found;
      }
      return null;
    }
    for (const [key, item] of Object.entries(v)) {
      if (key.length > SHAPE.key) return `${where(path, root)} has a key of ${key.length} characters, the limit is ${SHAPE.key}`;
      if (key === "__proto__") return `${where(path, root)} has the key __proto__`;
      const bad = badText(key);
      if (bad) return `${where(path, root)} has a key with ${bad}`;
      const found = check(item, [...path, key], depth + 1);
      if (found) return found;
    }
    return null;
  };
  return check(value, [], 1);
}
