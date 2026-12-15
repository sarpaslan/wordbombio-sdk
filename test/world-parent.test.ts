import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const stepper: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 20,
  up: 20,
  input: { move: "axis" },
  kinds: {
    walker: {
      step(me, input, w) {
        const plat = w.all("plat")[0];
        const base = me.parent && plat ? plat : null;
        const x = me.x + (base ? base.x : 0) + (typeof input.move === "number" ? input.move : 0) * 0.1;
        const y = me.y + (base ? base.y : 0);
        if (plat && x >= plat.x && x <= plat.x + 1) {
          me.parent = plat.id;
          me.x = x - plat.x;
          me.y = y - plat.y;
        } else {
          me.parent = null;
          me.x = x;
          me.y = y;
        }
      },
    },
    plat: {},
  },
};

const reader: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 20,
  up: 20,
  input: { move: "axis" },
  kinds: {
    reader: {
      own: { m: "num" },
      step(me, input, w) {
        const mover = w.all("mover")[0];
        me.m = mover ? mover.x : 0;
      },
    },
    mover: {
      own: { d: "num" },
      tick(me) {
        if (!me.d) me.d = 1;
        me.x += (me.d as number) * 0.05;
        if (me.x > 20) me.d = -1;
        if (me.x < 0) me.d = 1;
      },
    },
  },
};

describe("world reads", () => {
  for (const [lag, jitter] of [[0, 0], [100, 0], [300, 40]] as const) {
    it(`a step that only reads an app-ticked mover is never corrected at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(reader, [{ sid: "a", lag, jitter }], 3 + lag);
      const mover = r.host.spawn("mover", { x: 5, y: 0 });
      r.host.spawn("reader", { owner: "a", x: 0, y: 0 });
      r.run(1500);
      const a = r.client("a");
      const seen: number[] = [];
      r.lane.frame(() => {
        const m = a.get(mover.id);
        if (m) seen.push(m.x);
      });
      const fixes = a.stats.fixes;
      a.input.set("move", 1);
      r.run(3000);
      assert.equal(a.stats.fixes - fixes, 0);
      let still = 0;
      let longest = 0;
      for (let i = 1; i < seen.length; i++) {
        still = seen[i] === seen[i - 1] ? still + 1 : 0;
        longest = Math.max(longest, still);
      }
      assert.ok(longest < 4, `the mover stood still for ${longest} frames on the reader's screen`);
    });
  }
});

describe("world parents", () => {
  for (const [lag, jitter] of [[300, 0], [300, 40], [500, 80]] as const) {
    it(`a late parent from the app never moves an own entity at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(stepper, [{ sid: "a", lag, jitter }], 5 + lag + jitter);
      r.host.spawn("plat", { x: 10, y: 20 });
      r.host.spawn("walker", { owner: "a", x: 8, y: 20 });
      r.run(2000);
      const a = r.client("a");
      let last: number | null = null;
      let jump = 0;
      let low = Infinity;
      let high = -Infinity;
      r.lane.frame(() => {
        const me = a.mine;
        if (!me) return;
        if (last !== null) jump = Math.max(jump, Math.abs(me.x - last));
        last = me.x;
        low = Math.min(low, me.y);
        high = Math.max(high, me.y);
      });
      a.input.set("move", 1);
      r.run(1500);
      a.input.set("move", 0);
      r.run(1500);
      assert.ok(jump < 0.25, `the walker jumped ${jump} in one frame`);
      assert.ok(near(low, 20) && near(high, 20), `the walker left its row: ${low} to ${high}`);
      assert.equal(a.stats.fixes, 0);
      const host = r.host.all("walker")[0];
      assert.ok(host && host.parent === null && host.x > 12, `the app has it at ${host?.x}`);
    });
  }
});

describe("world parents seen by others", () => {
  for (const [lag, jitter] of [[100, 0], [300, 40]] as const) {
    it(`another player's entity never jumps when it changes parent at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(stepper, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 9 + lag);
      r.host.spawn("plat", { x: 10, y: 20 });
      const walker = r.host.spawn("walker", { owner: "a", x: 8, y: 20 });
      r.run(2000);
      const a = r.client("a");
      const b = r.client("b");
      let last: { x: number; y: number } | null = null;
      let jump = 0;
      let parented = 0;
      r.lane.frame(() => {
        const seen = b.get(walker.id);
        if (!seen) return;
        if (seen.parent) parented++;
        if (last) jump = Math.max(jump, Math.hypot(seen.x - last.x, seen.y - last.y));
        last = { x: seen.x, y: seen.y };
      });
      a.input.set("move", 1);
      r.run(1500);
      a.input.set("move", 0);
      r.run(1500);
      assert.ok(parented > 0, "b saw the walker on the platform");
      assert.ok(jump < 0.25, `b saw the walker jump ${jump} in one frame`);
    });
  }
});

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-3;
}
