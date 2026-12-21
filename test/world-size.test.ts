import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSpec } from "../src/world/def.js";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

function course(size?: number): WorldDef {
  return {
    axes: "xyz",
    unit: 1 / 64,
    ...(size === undefined ? {} : { size }),
    input: { move: "stick", aim: "point" },
    kinds: {
      runner: {
        fields: { mark: "num", aimX: "num", aimZ: "num" },
        own: { vz: "num" },
        step(me, input, w) {
          const move = input.move;
          const aim = input.aim;
          if (typeof move === "object") me.vz = move.y * 40;
          me.z += Number(me.vz) * w.dt;
          me.mark = me.z * 0.5;
          if (typeof aim === "object" && (aim.x || aim.z)) {
            me.aimX = aim.x;
            me.aimZ = aim.z ?? 0;
          }
        },
      },
    },
  };
}

function race(def: WorldDef) {
  const r = rig(def, [{ sid: "a", lag: 120, jitter: 30 }, { sid: "b", lag: 80 }], 5);
  const e = r.host.spawn("runner", { owner: "a", x: 3, z: -7000 });
  r.run(1500);
  const a = r.client("a");
  a.input.set("move", { x: 0, y: -1 });
  r.run(1000);
  a.input.set("move", { x: 0, y: 0 });
  a.input.set("aim", { x: 5000, y: 0, z: -6000 });
  r.run(1500);
  const seen = r.client("b").entities.find((v) => v.id === e.id);
  assert.ok(seen);
  return { r, a, e, seen };
}

describe("world size", () => {
  it("sends positions, num fields and points past 256 units when size asks for it", () => {
    const { r, a, e, seen } = race(course(8192));
    const host = r.host.get(e.id);
    assert.ok(host);
    assert.ok(host.z < -7030, `host z ${host.z}`);
    assert.ok(Math.abs(seen.z - host.z) <= 1 / 64, `b sees ${seen.z}, host has ${host.z}`);
    assert.ok(Math.abs(seen.x - 3) <= 1 / 64);
    assert.ok(Math.abs((seen.fields.mark ?? 0) - host.z * 0.5) <= 1 / 64);
    assert.equal(seen.fields.aimX, 5000);
    assert.equal(seen.fields.aimZ, -6000);
    assert.equal(a.stats.fixes, 0);
    assert.ok(Math.abs((a.mine?.z ?? 0) - host.z) <= 1 / 64);
  });

  it("stops other screens at the edge of what the unit reaches without a size", () => {
    const { r, seen } = race(course());
    const host = r.host.get(seen.id);
    assert.ok(host && host.z < -7030);
    assert.equal(seen.z, -512);
  });

  it("changes the world's shape only when the size needs more than the unit reaches", () => {
    assert.equal(makeSpec(course(400)).shape, makeSpec(course()).shape);
    assert.notEqual(makeSpec(course(8192)).shape, makeSpec(course()).shape);
    assert.equal(makeSpec(course(8192)).wide, true);
    assert.equal(makeSpec(course(511)).wide, false);
    assert.equal(makeSpec({ ...course(), size: Number.NaN }).wide, false);
  });

  it("splits a player's reports over several frames when they don't fit in one", () => {
    const ships = (start: number): WorldDef => ({
      axes: "xz",
      size: 30000,
      input: { move: "stick" },
      kinds: {
        ship: {
          authority: "player",
          awake: true,
          fields: { a: "num", b: "num", c: "num", d: "num" },
          step(me, _input, w) {
            me.z = start - w.tick * 0.25;
            me.a = me.z;
            me.b = me.z;
            me.c = me.z;
            me.d = me.z;
          },
        },
      },
    });
    for (const start of [-100, -20000]) {
      const r = rig(ships(start), [{ sid: "a", lag: 60 }], 4);
      const ids: number[] = [];
      for (let i = 0; i < 6; i++) ids.push(r.host.spawn("ship", { owner: "a", z: start }).id);
      r.run(3000);
      const a = r.client("a");
      const mine = a.mine?.z ?? 0;
      for (const id of ids) {
        const z = r.host.get(id)?.z ?? 0;
        assert.ok(z < start - 1, `ship ${id} stuck at ${z}`);
        assert.ok(Math.abs(z - mine) < 10, `ship ${id} at ${z}, its owner at ${mine}`);
      }
    }
  });

  it("tells the page when one entity's report can't fit in a frame", () => {
    const fields: Record<string, "num"> = {};
    for (let i = 0; i < 31; i++) fields[`f${i}`] = "num";
    const huge: WorldDef = {
      axes: "xyz",
      size: 131072,
      input: { move: "stick" },
      kinds: {
        ship: {
          authority: "player",
          awake: true,
          fields,
          step(me, _input, w) {
            me.z = -100000 - w.tick;
            for (let i = 0; i < 31; i++) me[`f${i}`] = me.z;
          },
        },
      },
    };
    const r = rig(huge, [{ sid: "a" }], 2);
    const errors: Error[] = [];
    r.client("a").on("error", (e) => errors.push(e));
    r.host.spawn("ship", { owner: "a" });
    r.run(1500);
    assert.equal(errors.length, 1);
    assert.match(errors[0]?.message ?? "", /world kind "ship": one entity's report is \d+ bytes, over the 128/);
  });

  it("warns once when the size passes what 32-bit floats keep as fine as the unit", () => {
    const warn = console.warn;
    const seen: string[] = [];
    console.warn = (...args: unknown[]) => void seen.push(args.join(" "));
    try {
      rig(course(300000), [], 1);
      rig(course(200000), [], 1);
    } finally {
      console.warn = warn;
    }
    assert.equal(seen.length, 1);
    assert.match(seen[0] ?? "", /size 300000 is past 262144/);
  });

  it("tells a page with a different size that the game was updated", () => {
    const r = rig(course(8192), [], 3);
    const errors: Error[] = [];
    r.host.on("error", (e) => errors.push(e));
    const old = r.add({ sid: "old" }, course());
    old.on("error", (e) => errors.push(e));
    r.run(1500);
    assert.ok(errors.length >= 1);
    assert.ok(old.mismatch);
    assert.equal(old.ready, false);
  });
});
