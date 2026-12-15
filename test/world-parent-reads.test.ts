import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const hopper: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 20,
  up: 20,
  input: { move: "axis" },
  kinds: {
    rider: {
      step(me, input, w) {
        const plat = w.all("plat")[0];
        const base = me.parent && plat ? plat : null;
        const x = me.x + (base ? base.x : 0) + (typeof input.move === "number" ? input.move : 0) * 0.05;
        const y = me.y + (base ? base.y : 0);
        if (plat && x >= plat.x && x <= plat.x + 2) {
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
    watcher: {
      own: { seen: "num" },
      step(me, input, w) {
        const r = w.all("rider")[0];
        if (!r) return;
        const p = r.parent ? w.get(r.parent) : null;
        me.seen = r.x + (p ? p.x : 0);
        me.x += (typeof input.move === "number" ? input.move : 0) * 0.01;
      },
    },
    plat: {},
  },
};

describe("world reads of a parented entity", () => {
  for (const [lag, jitter] of [[100, 0], [300, 40], [500, 80]] as const) {
    it(`a step reading another player's rider sees it where its trail had it, with the parent of that moment, at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(hopper, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 41 + lag);
      r.host.spawn("plat", { x: 10, y: 5 });
      r.host.spawn("watcher", { owner: "a", x: 0, y: 0 });
      r.host.spawn("rider", { owner: "b", x: 7, y: 5 });
      r.run(1500 + lag);
      const a = r.client("a");
      const b = r.client("b");
      const fixes = a.stats.fixes;
      let watched = Infinity;
      let high = -Infinity;
      r.lane.frame(() => {
        const w = r.host.all("watcher")[0];
        if (!w) return;
        const s = w.seen as number;
        if (s === 0) return;
        watched = Math.min(watched, s);
        high = Math.max(high, s);
      });
      a.input.set("move", 1);
      b.input.set("move", 1);
      r.run(1500);
      b.input.set("move", -1);
      r.run(1500);
      a.input.set("move", 0);
      b.input.set("move", 0);
      r.run(1500 + lag);
      assert.ok(high < 12.5 && watched > 6.5, `the app's watcher saw the rider from ${watched} to ${high}`);
      assert.equal(a.stats.fixes - fixes, 0);
    });
  }
});
