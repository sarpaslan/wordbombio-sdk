import { WordBombError } from "./errors.js";

export type PathKey = string | number;
export type Patch = [path: PathKey[], value: unknown] | [path: PathKey[]];

const OMIT = Symbol("omit");

interface Meta {
  size: number;
  keys: number;
}

class Fault {
  constructor(readonly message: string) {}
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function jsonBytes(text: string): number {
  let n = 2;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) {
      if (c >= 0x20) n += c === 0x22 || c === 0x5c ? 2 : 1;
      else n += c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6;
    } else if (c < 0x800) {
      n += 2;
    } else if (c < 0xd800 || c > 0xdfff) {
      n += 3;
    } else if (c <= 0xdbff && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else {
      n += 6;
    }
  }
  return n;
}

const commas = (n: number) => (n > 0 ? n - 1 : 0);

class Print {
  constructor(readonly keys: string[] | null, readonly values: unknown[]) {}
}

function print(v: object): Print | null {
  const list = Array.isArray(v);
  if ("toJSON" in v || (!list && Object.getPrototypeOf(v) !== Object.prototype)) return null;
  const keys: string[] = [];
  const values: unknown[] = [];
  const add = (item: unknown) => {
    const kept = typeof item === "object" && item !== null ? print(item) : item;
    values.push(kept);
    return kept !== null || item === null;
  };
  if (list) {
    for (let i = 0; i < v.length; i++) if (!add(v[i])) return null;
    return new Print(null, values);
  }
  for (const key in v) {
    keys.push(key);
    if (!add((v as Record<string, unknown>)[key])) return null;
  }
  return new Print(keys, values);
}

function same(was: unknown, v: unknown): boolean {
  if (was === v) return true;
  if (typeof was !== "object" || was === null || typeof v !== "object" || v === null) return false;
  const { keys, values } = was as Print;
  if (keys === null) {
    if (!Array.isArray(v) || v.length !== values.length) return false;
    for (let i = 0; i < values.length; i++) if (values[i] !== v[i] && !same(values[i], v[i])) return false;
    return true;
  }
  if (Object.getPrototypeOf(v) !== Object.prototype) return false;
  let i = 0;
  for (const key in v) {
    if (key !== keys[i]) return false;
    const old = values[i++];
    const now = (v as Record<string, unknown>)[key];
    if (old !== now && !same(old, now)) return false;
  }
  return i === keys.length;
}

export class Differ {
  next: unknown = undefined;
  size = 0;
  readonly ops: string[] = [];
  patchBytes = 0;
  overflow = false;
  problem = "";
  private opBytes = 0;
  private maxBytes = 0;
  private root = "";
  private readonly path: PathKey[] = [];
  private readonly stack: object[] = [];
  private readonly meta = new WeakMap<object, Meta>();
  private readonly prints = new WeakMap<object, Print>();

  run(prev: unknown, value: unknown, root: string, maxBytes: number): boolean {
    this.ops.length = 0;
    this.opBytes = 0;
    this.overflow = prev === undefined;
    this.problem = "";
    this.path.length = 0;
    this.stack.length = 0;
    this.maxBytes = maxBytes;
    this.root = root;
    try {
      const v = this.json(value, "");
      if (!isObject(v)) throw this.fault("must be an object");
      this.next = prev === undefined ? this.copy(v) : this.diff(prev, v);
    } catch (e) {
      this.problem = e instanceof Fault ? e.message : `${this.where()} can't be read as JSON (${e instanceof Error ? e.message : String(e)})`;
      this.next = prev;
      return false;
    }
    this.size = this.sizeOf(this.next);
    this.patchBytes = 2 + this.opBytes + commas(this.ops.length);
    return true;
  }

  private json(raw: unknown, key: PathKey): unknown {
    let v = raw;
    if (typeof v === "object" && v !== null && "toJSON" in v && typeof v.toJSON === "function") v = v.toJSON(String(key));
    switch (typeof v) {
      case "string":
      case "boolean":
      case "object":
        return v;
      case "number":
        return Number.isFinite(v) ? v || 0 : null;
      case "bigint":
        throw this.fault("is a BigInt, which JSON can't hold");
      default:
        return OMIT;
    }
  }

  private diff(prev: unknown, v: unknown): unknown {
    if (v === prev) return prev;
    if (Array.isArray(v)) {
      if (Array.isArray(prev) && prev.length === v.length) return this.stack.length === 1 ? this.compare(prev, v) : this.diffArray(prev, v);
    } else if (isObject(v)) {
      if (isObject(prev)) return this.stack.length === 1 ? this.compare(prev, v) : this.diffObject(prev, v);
    } else {
      this.set(v);
      return v;
    }
    const node = this.copy(v);
    this.set(node);
    return node;
  }

  private compare(prev: object, cur: object): unknown {
    const was = this.prints.get(prev);
    if (was && same(was, cur)) return prev;
    const node = Array.isArray(cur) ? this.diffArray(prev as unknown[], cur) : this.diffObject(prev as Record<string, unknown>, cur as Record<string, unknown>);
    if (node !== prev) return node;
    const now = print(cur);
    if (now) this.prints.set(prev, now);
    return prev;
  }

  private diffObject(prev: Record<string, unknown>, cur: Record<string, unknown>): Record<string, unknown> {
    this.enter(cur);
    let out: Record<string, unknown> | null = null;
    let seen = 0;
    let count = 0;
    let delta = 0;
    const plain = Object.getPrototypeOf(cur) === Object.prototype;
    for (const key in cur) {
      if (!plain && !Object.hasOwn(cur, key)) continue;
      const old = key === "__proto__" ? this.checkKey(key) : prev[key];
      const had = old !== undefined && typeof old !== "function";
      const raw = cur[key];
      if (had && raw === old && (typeof raw !== "object" || raw === null)) {
        seen++;
        count++;
        if (out) out[key] = old;
        continue;
      }
      this.path.push(key);
      const v = this.json(raw, key);
      if (had) {
        seen++;
        if (v === OMIT) {
          this.remove();
          delta -= this.entry(key, old);
          out ??= this.fork(prev, cur, key);
        } else {
          const node = this.diff(old, v);
          if (node !== old) {
            delta += this.sizeOf(node) - this.sizeOf(old);
            out ??= this.fork(prev, cur, key);
          }
          if (out) out[key] = node;
          count++;
        }
      } else if (v !== OMIT) {
        const node = this.copy(v);
        this.set(node);
        delta += this.entry(key, node);
        out ??= this.fork(prev, cur, key);
        out[key] = node;
        count++;
      }
      this.path.pop();
    }
    let total = 0;
    for (const _ in prev) total++;
    if (seen < total) {
      for (const key in prev) {
        if (Object.hasOwn(cur, key)) continue;
        this.path.push(key);
        this.remove();
        this.path.pop();
        delta -= this.entry(key, prev[key]);
        out ??= this.fork(prev, cur, null);
      }
    }
    this.leave();
    if (!out) return prev;
    this.remember(out, this.metaOf(prev).size + delta - commas(total) + commas(count), count);
    return out;
  }

  private diffArray(prev: unknown[], cur: unknown[]): unknown[] {
    this.enter(cur);
    let out: unknown[] | null = null;
    let delta = 0;
    for (let i = 0; i < cur.length; i++) {
      const old = prev[i];
      const item = cur[i];
      if (item === old && (typeof item !== "object" || item === null)) {
        if (out) out.push(old);
        continue;
      }
      this.path.push(i);
      const raw = this.json(item, i);
      const node = this.diff(old, raw === OMIT ? null : raw);
      if (node !== old) {
        delta += this.sizeOf(node) - this.sizeOf(old);
        out ??= prev.slice(0, i);
      }
      if (out) out.push(node);
      this.path.pop();
    }
    this.leave();
    if (!out) return prev;
    this.remember(out, this.metaOf(prev).size + delta, out.length);
    return out;
  }

  private copy(v: unknown): unknown {
    if (typeof v !== "object" || v === null) return v;
    this.enter(v);
    let size = 2;
    let n = 0;
    let node: unknown[] | Record<string, unknown>;
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      for (let i = 0; i < v.length; i++) {
        this.path.push(i);
        const raw = this.json(v[i], i);
        const child = this.copy(raw === OMIT ? null : raw);
        out.push(child);
        size += this.sizeOf(child);
        this.path.pop();
      }
      n = out.length;
      node = out;
    } else {
      const out: Record<string, unknown> = {};
      const from = isObject(v) ? v : {};
      for (const key of Object.keys(from)) {
        this.checkKey(key);
        this.path.push(key);
        const raw = this.json(from[key], key);
        if (raw !== OMIT) {
          const child = this.copy(raw);
          out[key] = child;
          size += jsonBytes(key) + 1 + this.sizeOf(child);
          n++;
        }
        this.path.pop();
      }
      node = out;
    }
    this.leave();
    this.remember(node, size + commas(n), n);
    return node;
  }

  private fork(prev: Record<string, unknown>, cur: Record<string, unknown>, stop: string | null): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key in cur) {
      if (key === stop) break;
      const old = Object.hasOwn(cur, key) ? prev[key] : undefined;
      if (old !== undefined && typeof old !== "function") out[key] = old;
    }
    return out;
  }

  private set(node: unknown): void {
    if (this.overflow) return;
    const bytes = this.pathBytes() + this.sizeOf(node) + 3;
    if (this.opBytes + bytes > this.maxBytes) {
      this.overflow = true;
      return;
    }
    this.ops.push(`[${JSON.stringify(this.path)},${JSON.stringify(node)}]`);
    this.opBytes += bytes;
  }

  private remove(): void {
    if (this.overflow) return;
    const bytes = this.pathBytes() + 2;
    if (this.opBytes + bytes > this.maxBytes) {
      this.overflow = true;
      return;
    }
    this.ops.push(`[${JSON.stringify(this.path)}]`);
    this.opBytes += bytes;
  }

  private pathBytes(): number {
    let n = 2 + commas(this.path.length);
    for (const key of this.path) n += typeof key === "number" ? String(key).length : jsonBytes(key);
    return n;
  }

  private entry(key: string, node: unknown): number {
    return jsonBytes(key) + 1 + this.sizeOf(node);
  }

  private sizeOf(node: unknown): number {
    switch (typeof node) {
      case "string":
        return jsonBytes(node);
      case "number":
        return String(node).length;
      case "boolean":
        return node ? 4 : 5;
      case "object":
        return node === null ? 4 : this.metaOf(node).size;
      default:
        return 0;
    }
  }

  private metaOf(node: object): Meta {
    let meta = this.meta.get(node);
    if (!meta) {
      meta = { size: Buffer.byteLength(JSON.stringify(node)), keys: Array.isArray(node) ? node.length : Object.keys(node).length };
      this.meta.set(node, meta);
    }
    return meta;
  }

  private remember(node: object, size: number, keys: number): void {
    this.meta.set(node, { size, keys });
  }

  private checkKey(key: string): never | undefined {
    if (key === "__proto__") throw this.fault("has the key __proto__, which a patch can't carry");
    return undefined;
  }

  private enter(node: object): void {
    if (this.stack.includes(node)) throw this.fault("is circular, which JSON can't hold");
    this.stack.push(node);
  }

  private leave(): void {
    this.stack.pop();
  }

  private where(): string {
    let at = this.root;
    for (const key of this.path) at += typeof key === "number" ? `[${key}]` : `.${key}`;
    return at;
  }

  private fault(why: string): Fault {
    return new Fault(`${this.where()} ${why}`);
  }
}

function reject(path: readonly PathKey[], why: string): WordBombError {
  return new WordBombError("INVALID", `patch at ${JSON.stringify(path)} rejected: ${why}`);
}

function put(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
}

const pathKey = (key: unknown) => (typeof key === "string" ? key !== "__proto__" : Number.isInteger(key) && (key as number) >= 0);

function child(container: unknown, key: PathKey, path: readonly PathKey[], create: boolean): unknown {
  if (Array.isArray(container)) {
    if (typeof key !== "number") throw reject(path, "an array is walked by index");
    if (key < container.length) return container[key];
    if (create) throw reject(path, "no such array index");
    return undefined;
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
  if (!Array.isArray(path) || !path.every(pathKey)) throw reject(Array.isArray(path) ? path : [], "a path is string keys (not __proto__) and whole indexes from 0");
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
