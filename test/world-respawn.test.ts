import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const faller: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 20,
  up: 20,
  input: { move: "axis", jump: "button" },
  kinds: {
    runner: {
      own: { vy: "num", up: "flag" },
      step(me, input) {
        if (input.jump === true && me.y >= 0 && !me.up) {
          me.vy = -12;
          me.up = 1;
        }
        me.vy = (me.vy as number) + 40 / 60;
        me.y = Math.min(0, me.y + (me.vy as number) / 60);
        if (me.y >= 0) {
          me.vy = 0;
          me.up = 0;
        }
        me.x += (typeof input.move === "number" ? input.move : 0) * 0.1;
      },
    },
  },
};

describe("world respawns", () => {
  for (const [lag, jitter] of [[100, 30], [300, 60], [500, 100]] as const) {
    it(`an entity the app replaces for its owner mid-game stays in step with the owner at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(faller, [{ sid: "a", lag, jitter }], 17 + lag);
      let e = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
      r.run(500 + lag);
      const a = r.client("a");
      for (let round = 0; round < 6; round++) {
        a.input.set("move", round % 2 ? -1 : 1);
        a.input.set("jump", true);
        r.run(150);
        a.input.set("jump", false);
        a.input.set("move", 0);
        r.run(100 + round * 37);
        r.host.remove(e);
        e = r.host.spawn("runner", { owner: "a", x: round, y: -3 });
        r.run(900 + lag);
      }
      assert.equal(a.stats.fixes, 6, "one fix hands each new entity to its owner, and none after");
      const fixes = a.stats.fixes;
      a.input.set("move", 1);
      r.run(1500);
      a.input.set("move", 0);
      r.run(1000 + lag);
      assert.equal(a.stats.fixes - fixes, 0, "the replaced entity was corrected later on");
      assert.ok(Math.abs((a.mine?.x ?? 0) - (r.host.all("runner")[0]?.x ?? 0)) < 0.01);
    });
  }
});
