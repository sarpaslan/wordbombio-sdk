import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const settler: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 20,
  up: 20,
  input: { move: "axis" },
  kinds: {
    walker: {
      own: { ready: "flag", wait: "u8" },
      step(me, input) {
        if (!me.ready) {
          me.ready = 1;
          me.wait = 3;
        } else if ((me.wait as number) > 0) me.wait = (me.wait as number) - 1;
        me.x += (typeof input.move === "number" ? input.move : 0) * 0.1;
      },
    },
  },
};

describe("world acks", () => {
  it("a player whose own page decides where they are slows to a stop without looking offline", () => {
    const glider: WorldDef = {
      input: { move: "axis" },
      kinds: {
        glider: {
          authority: "player",
          own: { vx: "num" },
          step(me, input, w) {
            me.vx = ((me.vx as number) + (typeof input.move === "number" ? input.move : 0)) * 0.9;
            me.x += me.vx * w.dt;
          },
        },
      },
    };
    const r = rig(glider, [{ sid: "a", lag: 80 }], 32);
    r.host.spawn("glider", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    let lost = 0;
    a.on("reconnecting", () => lost++);
    a.input.set("move", 1);
    r.run(1500);
    a.input.set("move", 0);
    r.run(6000);
    assert.equal(lost, 0);
    assert.equal(a.stats.syncs, 1);
  });

  for (const [lag, jitter] of [[0, 0], [300, 40], [500, 80]] as const) {
    it(`a step that changes only own fields is acknowledged, so an idle world never looks offline at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(settler, [{ sid: "a", lag, jitter }], 31 + lag);
      r.host.spawn("walker", { owner: "a", x: 0, y: 0 });
      r.run(500 + lag);
      const a = r.client("a");
      const asks = a.stats.asks;
      const syncs = a.stats.syncs;
      r.run(3000);
      assert.equal(a.stats.asks, asks, "the client asked for a sync while the world was idle");
      assert.equal(a.stats.syncs, syncs);
      const x0 = a.mine?.x ?? 0;
      a.input.set("move", 1);
      r.run(250);
      const moved = (a.mine?.x ?? 0) - x0;
      assert.ok(moved > 0.1 * 13, `the walker moved only ${moved} in its first 250 ms of input`);
      a.input.set("move", 0);
      r.run(1000 + lag);
      assert.equal(a.stats.fixes, 0);
    });
  }
});
