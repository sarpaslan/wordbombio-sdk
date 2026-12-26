import assert from "node:assert/strict";
import { it } from "node:test";
import { makeSpec, qpos, readValues, settle } from "../src/world/def.js";
import { fastKind, measureSlowly } from "../src/world/fast.js";
import type { Ent, WorldDef } from "../src/world/index.js";

const def = (size: number): WorldDef => ({
  axes: "xyz",
  size,
  unit: 0.02,
  kinds: { mob: { fields: { hp: "int", face: "angle", act: "u8", on: "flag", mate: "ref", "odd name\"": "num" }, own: { ammo: "int", fuel: "num" } } },
});

it("reads, settles and measures an entity with made code exactly as without", () => {
  const odd: unknown[] = [0, -0, 0.1, -7.3, 1e9, -1e9, 1e300, -3e9, 255, 256, 40_000, 2.5, -2.5, true, false, "5", null, undefined, Number.NaN, Infinity, -Infinity, 655.34, -655.36, 0.01, 0.03];
  let n: number = 7;
  const pick = () => odd[(n = (n * 48_271) % 2147483647) % odd.length];
  let quick = 0;
  for (const size of [600, 50_000]) {
    const spec = makeSpec(def(size));
    const [kind] = spec.kinds;
    assert.ok(kind);
    const fast = fastKind(kind, spec);
    for (let i = 0; i < 20_000; i++) {
      const usual = i % 2 === 0;
      const made = (): Ent => ({ id: 1, kind: "mob", owner: null, parent: null, x: 0, y: 0, z: 0 });
      const a = made();
      for (const key of kind.keys) Reflect.set(a, key, usual ? (n = (n * 48_271) % 2147483647) % 300 / 7 : pick());
      if (!usual) a.parent = pick() as number | null;
      const b = { ...a };
      const slow: Float64Array = new Float64Array(kind.size);
      const out: Float64Array = new Float64Array(kind.size);
      const whole = fast.settle(a, out);
      const bad = settle(b, kind);
      readValues(b, kind, slow);
      if (whole) {
        quick++;
        assert.equal(bad, "");
        assert.deepEqual(out, slow);
      } else settle(a, kind);
      assert.deepEqual(a, b);
      const q = [new Int32Array(3), new Int32Array(3)] as const;
      const f: [Float64Array, Float64Array] = [new Float64Array(kind.fields.length), new Float64Array(kind.fields.length)];
      if (!fast.measure(a, q[0], 0, f[0], 0)) continue;
      measureSlowly(b, kind, spec, q[1], 0, f[1], 0, (v) => qpos(v, spec));
      assert.deepEqual(q[0], q[1]);
      assert.deepEqual(f[0], f[1]);
    }
  }
  assert.ok(quick > 20_000, `${quick}`);
});
