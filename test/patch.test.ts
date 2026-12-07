import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPatch, Differ, jsonBytes, type Patch, type PathKey } from "../src/patch.js";
import { record } from "../src/util.js";

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KEYS = ["a", "b", "c", "dg", "hp", "0", "12", "s1", "en-US", "x y", "\u00e9t\u00e9", "q\"uote"];

function value(rand: () => number, depth: number): unknown {
  const roll = rand();
  if (depth > 0 && roll < 0.25) {
    const out: Record<string, unknown> = {};
    const n = Math.floor(rand() * 5);
    for (let i = 0; i < n; i++) out[KEYS[Math.floor(rand() * KEYS.length)] ?? "a"] = value(rand, depth - 1);
    return out;
  }
  if (depth > 0 && roll < 0.45) return Array.from({ length: Math.floor(rand() * 5) }, () => value(rand, depth - 1));
  if (roll < 0.6) return Math.floor(rand() * 10);
  if (roll < 0.72) return rand() * 100 - 50;
  if (roll < 0.84) return ["", "A", "ING", "word", "0", "line\nbreak", "\u4e2d\u6587", "\ud83d\ude00"][Math.floor(rand() * 8)];
  if (roll < 0.92) return rand() < 0.5;
  return null;
}

function mutate(input: unknown, rand: () => number, depth: number): unknown {
  if (rand() < 0.15) return value(rand, depth);
  if (Array.isArray(input)) {
    const out = input.map((item) => (rand() < 0.3 ? mutate(item, rand, depth - 1) : item));
    if (rand() < 0.2) out.push(value(rand, depth - 1));
    if (rand() < 0.2) out.pop();
    return out;
  }
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(input)) {
      if (rand() < 0.15) continue;
      out[key] = rand() < 0.35 ? mutate(item, rand, depth - 1) : item;
    }
    if (rand() < 0.3) out[KEYS[Math.floor(rand() * KEYS.length)] ?? "a"] = value(rand, depth - 1);
    return out;
  }
  return rand() < 0.5 ? input : value(rand, depth);
}

function at(root: unknown, path: readonly PathKey[]): unknown {
  let node = root;
  for (const key of path) {
    if (Array.isArray(node) && typeof key === "number") node = node[key];
    else if (node && typeof node === "object" && typeof key === "string") node = record(node)[key];
    else return undefined;
  }
  return node;
}

function checkRules(prev: unknown, next: unknown, patches: Patch[]): void {
  for (const patch of patches) {
    const path = patch[0];
    assert.ok(path.length > 0, "the root is never replaced by a patch");
    const parentPath = path.slice(0, -1);
    const last = path[path.length - 1];
    const before = at(prev, parentPath);
    const after = at(next, parentPath);
    if (patch.length === 1) {
      assert.equal(typeof last, "string", "only object keys are deleted");
      assert.ok(before && typeof before === "object" && !Array.isArray(before));
      continue;
    }
    if (typeof last === "number") {
      assert.ok(Array.isArray(before) && Array.isArray(after), "an index is set only on an array");
      assert.equal(before.length, after.length, "index sets only on arrays whose length is unchanged");
      assert.ok(last >= 0 && last < before.length);
    } else {
      assert.equal(typeof last, "string");
      assert.ok(before && typeof before === "object" && !Array.isArray(before), "a key is set only on an object that was already an object");
    }
  }
}

function snapshot(d: Differ, live: unknown): unknown {
  assert.ok(d.run(undefined, live, "state", 10_000_000), d.problem);
  return d.next;
}

function patchesOf(prev: unknown, live: unknown): Patch[] {
  const d = new Differ();
  assert.ok(d.run(prev, live, "state", 10_000_000), d.problem);
  return JSON.parse(`[${d.ops.join(",")}]`);
}

describe("Differ and applyPatch", () => {
  it("round trips random documents and measures them exactly", () => {
    const rand = random(20261205);
    const d = new Differ();
    for (let i = 0; i < 3000; i++) {
      const before = { root: value(rand, 4) };
      const live = rand() < 0.8 ? { root: mutate(before.root, rand, 4) } : { root: value(rand, 4) };
      const prev = snapshot(d, before);
      assert.equal(d.size, Buffer.byteLength(JSON.stringify(before)));
      const frozen = structuredClone(prev);
      assert.ok(d.run(prev, live, "state", 10_000_000), d.problem);
      const patches: Patch[] = JSON.parse(`[${d.ops.join(",")}]`);
      assert.deepEqual(d.next, live);
      assert.equal(d.size, Buffer.byteLength(JSON.stringify(live)));
      assert.equal(d.patchBytes, Buffer.byteLength(JSON.stringify(patches)));
      assert.deepEqual(applyPatch(prev, patches), live);
      assert.deepEqual(prev, frozen, "the previous snapshot is never changed");
      checkRules(prev, live, patches);
    }
  });

  it("finds nothing between equal documents and keeps the same snapshot", () => {
    const rand = random(7);
    const d = new Differ();
    for (let i = 0; i < 300; i++) {
      const live = { root: value(rand, 4) };
      const prev = snapshot(d, live);
      assert.ok(d.run(prev, structuredClone(live), "state", 100_000));
      assert.deepEqual(d.ops, []);
      assert.equal(d.next, prev);
    }
  });

  it("reuses unchanged parts in the next snapshot and never shares objects with the live state", () => {
    const d = new Differ();
    const live = { a: { deep: [1, 2] }, b: { n: 1 } };
    const prev = record(snapshot(d, live));
    live.b.n = 2;
    assert.ok(d.run(prev, live, "state", 100_000));
    const next = record(d.next);
    assert.equal(next.a, prev.a);
    assert.notEqual(next.b, prev.b);
    assert.notEqual(next.b, live.b);
  });

  it("sends only the changed leaf", () => {
    const prev = snapshot(new Differ(), { dg: { foes: [{ hp: 10, r: { s1: "c~ING" } }, { hp: 4, r: {} }], lv: 3 }, time: 5 });
    assert.deepEqual(patchesOf(prev, { dg: { foes: [{ hp: 10, r: { s1: "c~ANT" } }, { hp: 4, r: {} }], lv: 3 }, time: 5 }), [[["dg", "foes", 0, "r", "s1"], "c~ANT"]]);
  });

  it("sets new keys and deletes removed ones", () => {
    const d = new Differ();
    assert.deepEqual(patchesOf(snapshot(d, { a: 1, b: 2 }), { b: 2, c: 3 }), [[["c"], 3], [["a"]]]);
    assert.deepEqual(patchesOf(snapshot(d, { a: 1, b: 2 }), { a: undefined, b: () => 2 }), [[["a"]], [["b"]]]);
  });

  it("replaces an array whose length changed", () => {
    const d = new Differ();
    assert.deepEqual(patchesOf(snapshot(d, { l: [1, 2] }), { l: [1, 2, 3] }), [[["l"], [1, 2, 3]]]);
    assert.deepEqual(patchesOf(snapshot(d, { l: [1, 2] }), { l: [1, 5] }), [[["l", 1], 5]]);
  });

  it("follows JSON.stringify for toJSON, undefined, functions and non-finite numbers", () => {
    const d = new Differ();
    const live = { at: new Date(5), list: [undefined, () => 1, Number.POSITIVE_INFINITY, Number.NaN, -0], gone: undefined, nested: { toJSON: (key: string) => `key ${key}` } };
    assert.deepEqual(snapshot(d, live), JSON.parse(JSON.stringify(live)));
    assert.equal(d.size, Buffer.byteLength(JSON.stringify(live)));
  });

  it("collects any number of operations, and stops past the byte limit and says so", () => {
    const d = new Differ();
    const live: Record<string, number> = {};
    for (let i = 0; i < 2000; i++) live[`k${i}`] = 0;
    const prev = snapshot(d, live);
    for (let i = 0; i < 2000; i++) live[`k${i}`] = 1;
    assert.ok(d.run(prev, live, "state", 100_000));
    assert.equal(d.overflow, false);
    assert.equal(d.ops.length, 2000);
    assert.equal(d.patchBytes, Buffer.byteLength(`[${d.ops.join(",")}]`));
    assert.ok(d.run(prev, live, "state", 20));
    assert.equal(d.overflow, true);
    assert.deepEqual(d.next, live);
  });

  it("names what JSON can't hold or a patch can't carry", () => {
    const d = new Differ();
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = { back: loop };
    assert.equal(d.run(undefined, { loop }, "state", 1000), false);
    assert.match(d.problem, /^state\.loop\.self\.back is circular/);
    assert.equal(d.run(undefined, { l: [1, 2n] }, "view of s1", 1000), false);
    assert.match(d.problem, /^view of s1\.l\[1\] is a BigInt/);
    assert.equal(d.run(undefined, JSON.parse('{"a":{"__proto__":1}}'), "state", 1000), false);
    assert.match(d.problem, /^state\.a has the key __proto__/);
    const prev = snapshot(d, { a: {} });
    assert.equal(d.run(prev, JSON.parse('{"a":{"__proto__":1}}'), "state", 1000), false);
    assert.equal(d.next, prev);
    const getter = {
      get bad(): number {
        throw new Error("nope");
      },
    };
    assert.equal(d.run(undefined, { getter }, "state", 1000), false);
    assert.match(d.problem, /^state\.getter\.bad can't be read as JSON \(nope\)/);
    assert.equal(d.run(undefined, [1], "state", 1000), false);
    assert.match(d.problem, /^state must be an object/);
  });

  it("counts JSON bytes like Buffer.byteLength(JSON.stringify())", () => {
    const texts = ["", "plain", 'quote " and \\ slash', "tab\tline\nnull\u0000bell\u0007", "\u007f\u0085\u2028", "accents \u00e9\u00fc", "emoji \ud83d\ude00", "lone \ud800 and \udc00 halves", "\ud800", "end \ud83d"];
    for (const text of texts) assert.equal(jsonBytes(text), Buffer.byteLength(JSON.stringify(text)), JSON.stringify(text));
  });

  it("creates missing objects on a set and appends at the array length", () => {
    assert.deepEqual(applyPatch({}, [[["a", "b", "c"], 1]]), { a: { b: { c: 1 } } });
    assert.deepEqual(applyPatch({ l: [1] }, [[["l", 1], 2]]), { l: [1, 2] });
    assert.deepEqual(applyPatch({ a: 1 }, [[["b"]]]), { a: 1 });
    assert.deepEqual(applyPatch({ l: [] }, [[["l", 3, "x"]]]), { l: [] });
    assert.deepEqual(applyPatch({ a: 1 }, [[[], { b: 2 }]]), { b: 2 });
  });

  it("rejects a whole frame on a bad patch and changes nothing", () => {
    const target = { l: [1, 2], o: { k: 1 } };
    const frozen = structuredClone(target);
    const bad: Patch[][] = [
      [[["o", "k"], 2], [["l", 3], 9]],
      [[["l", -1], 9]],
      [[["l", 0]]],
      [[["l", "0"], 1]],
      [[["o", 0], 1]],
      [[["o", "k", "deep"], 1]],
      [[[]]],
    ];
    for (const patches of bad) {
      assert.throws(() => applyPatch(target, patches), { code: "INVALID" });
      assert.deepEqual(target, frozen);
    }
  });

  it("refuses a __proto__ key in a path, as players' clients do", () => {
    assert.throws(() => applyPatch({}, [[["__proto__"], { polluted: true }]]), { code: "INVALID" });
    assert.equal(record({}).polluted, undefined);
  });
});

describe("Differ across many ticks of in-place changes", () => {
  it("always reproduces the live value's JSON through patches, with exact sizes", () => {
    const rand = random(12345);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rand() * items.length)] as T;
    const keys = ["a", "b", "c", "0", "1", "10", "\u00e9", "k\"q", "z"];
    const leaf = (): unknown => pick<unknown>([1, -0, 2.5, Number.NaN, Number.POSITIVE_INFINITY, "x", "", "\u00fc\ud83d\ude00", true, false, null, undefined, () => 1]);
    const make = (depth: number): unknown => {
      const r = rand();
      if (depth > 3 || r < 0.35) return leaf();
      if (r < 0.65) {
        const out: Record<string, unknown> = {};
        for (let i = 0; i < Math.floor(rand() * 4); i++) out[pick(keys)] = make(depth + 1);
        return out;
      }
      return Array.from({ length: Math.floor(rand() * 4) }, () => make(depth + 1));
    };
    const change = (node: unknown, depth: number): void => {
      if (node === null || typeof node !== "object") return;
      if (Array.isArray(node)) {
        const r = rand();
        if (r < 0.2) node.push(make(depth + 1));
        else if (r < 0.3) node.pop();
        else if (node.length) {
          const i = Math.floor(rand() * node.length);
          if (rand() < 0.5) node[i] = make(depth + 1);
          else change(node[i], depth + 1);
        }
        return;
      }
      const o = record(node);
      const k = pick(keys);
      const r = rand();
      if (r < 0.3) o[k] = make(depth + 1);
      else if (r < 0.45) delete o[k];
      else if (r < 0.5) o[k] = undefined;
      else if (o[k] && typeof o[k] === "object") change(o[k], depth + 1);
      else o[k] = make(depth + 1);
    };
    const d = new Differ();
    for (let run = 0; run < 200; run++) {
      const live: Record<string, unknown> = { root: make(0) };
      let sent: unknown = undefined;
      let shown: unknown = undefined;
      for (let step = 0; step < 50; step++) {
        change(live, 0);
        if (rand() < 0.3) change(live.root, 1);
        assert.ok(d.run(sent, live, "state", 65_000), d.problem);
        const expected = JSON.parse(JSON.stringify(live));
        if (sent === undefined || d.overflow || d.patchBytes > d.size) {
          shown = JSON.parse(JSON.stringify(d.next));
        } else {
          const ops = `[${d.ops.join(",")}]`;
          assert.equal(Buffer.byteLength(ops), d.patchBytes);
          shown = applyPatch(shown, JSON.parse(ops));
        }
        assert.equal(d.size, Buffer.byteLength(JSON.stringify(d.next)));
        assert.deepEqual(shown, expected);
        sent = d.next;
      }
    }
  });
});
