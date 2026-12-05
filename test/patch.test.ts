import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyPatch, diff, shapeProblem, type Patch, type PathKey } from "../src/patch.js";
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

const KEYS = ["a", "b", "c", "dg", "hp", "0", "12", "s1", "en-US", "x y"];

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
  if (roll < 0.84) return ["", "A", "ING", "word", "0"][Math.floor(rand() * 5)];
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
    if (!path.length) {
      assert.equal(patch.length, 2, "a root patch is always a set");
      continue;
    }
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

describe("diff and applyPatch", () => {
  it("round trip on random documents", () => {
    const rand = random(20261205);
    for (let i = 0; i < 3000; i++) {
      const prev = value(rand, 4);
      const next = rand() < 0.8 ? mutate(prev, rand, 4) : value(rand, 4);
      const frozen = structuredClone(prev);
      const patches = diff(prev, next);
      assert.deepEqual(applyPatch(prev, patches), next);
      assert.deepEqual(prev, frozen, "applyPatch leaves its target alone");
      checkRules(prev, next, patches);
      const wire: Patch[] = JSON.parse(JSON.stringify(patches));
      assert.deepEqual(applyPatch(prev, wire), next, "patches survive JSON");
    }
  });

  it("finds nothing between equal documents", () => {
    const rand = random(7);
    for (let i = 0; i < 300; i++) {
      const doc = value(rand, 4);
      assert.deepEqual(diff(doc, structuredClone(doc)), []);
    }
  });

  it("sends only the changed leaf", () => {
    const prev = { dg: { foes: [{ hp: 10, r: { s1: "c~ING" } }, { hp: 4, r: {} }], lv: 3 }, time: 5 };
    const next = { dg: { foes: [{ hp: 10, r: { s1: "c~ANT" } }, { hp: 4, r: {} }], lv: 3 }, time: 5 };
    assert.deepEqual(diff(prev, next), [[["dg", "foes", 0, "r", "s1"], "c~ANT"]]);
  });

  it("deletes removed keys and sets new ones", () => {
    assert.deepEqual(diff({ a: 1, b: 2 }, { b: 2, c: 3 }), [[["a"]], [["c"], 3]]);
  });

  it("replaces an array whose length changed", () => {
    assert.deepEqual(diff({ l: [1, 2] }, { l: [1, 2, 3] }), [[["l"], [1, 2, 3]]]);
    assert.deepEqual(diff({ l: [1, 2] }, { l: [1, 5] }), [[["l", 1], 5]]);
  });

  it("replaces the root when its type changes", () => {
    assert.deepEqual(diff({ a: 1 }, [1]), [[[], [1]]]);
    assert.deepEqual(diff(1, 2), [[[], 2]]);
    assert.deepEqual(applyPatch({ a: 1 }, [[[], { b: 2 }]]), { b: 2 });
  });

  it("creates missing objects on a set and appends at the array length", () => {
    assert.deepEqual(applyPatch({}, [[["a", "b", "c"], 1]]), { a: { b: { c: 1 } } });
    assert.deepEqual(applyPatch({ l: [1] }, [[["l", 1], 2]]), { l: [1, 2] });
    assert.deepEqual(applyPatch({ a: 1 }, [[["b"]]]), { a: 1 });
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

  it("keeps keys like __proto__ as plain data", () => {
    const next = applyPatch({}, [[["__proto__"], { polluted: true }]]);
    assert.equal(record({}).polluted, undefined);
    assert.deepEqual(Object.keys(record(next)), ["__proto__"]);
  });
});

describe("shapeProblem", () => {
  it("passes what fits and names what doesn't", () => {
    assert.equal(shapeProblem({ dg: { foes: [{ hp: 1 }] }, s: "x".repeat(2048) }, "state"), null);
    assert.match(shapeProblem({ dg: { foes: Array(257).fill(0) } }, "state") ?? "", /^state\.dg\.foes has 257 items/);
    assert.match(shapeProblem({ s: "x".repeat(2049) }, "state") ?? "", /^state\.s is 2049 characters/);
    assert.match(shapeProblem({ ["k".repeat(65)]: 1 }, "state") ?? "", /key of 65 characters/);
    assert.match(shapeProblem({ a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } }, "state") ?? "", /nested 9 levels/);
    assert.equal(shapeProblem({ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } }, "state"), null);
    assert.match(shapeProblem({ s: "a\u0001b" }, "state") ?? "", /^state\.s has a control character/);
    assert.match(shapeProblem({ l: ["ok", "\udc00x"] }, "state") ?? "", /^state\.l\[1\] has a lone surrogate/);
    assert.match(shapeProblem({ ["a\nb"]: 1 }, "state") ?? "", /key with a control character/);
    assert.match(shapeProblem(JSON.parse('{"__proto__":1}'), "state") ?? "", /key __proto__/);
    assert.equal(shapeProblem({ s: "emoji 😀 and tab-free text" }, "state"), null);
    for (const c of ["\u007f", "\u0085", "\u009f"]) assert.match(shapeProblem({ s: `a${c}b` }, "state") ?? "", /has a control character/);
    for (const c of ["‎", "‏", "‪", "‮", "⁦", "⁩"]) {
      assert.match(shapeProblem({ s: `a${c}b` }, "state") ?? "", /has a bidi control character/);
      assert.match(shapeProblem({ [`k${c}`]: 1 }, "state") ?? "", /key with a bidi control character/);
    }
    assert.equal(shapeProblem({ s: " ‍⁰ fine" }, "state"), null);
  });
});
