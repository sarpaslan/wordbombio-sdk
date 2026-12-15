import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";
import { Net } from "./world-net.js";

const pair: WorldDef = {
  axes: "xz",
  tick: 30,
  rate: 20,
  input: { move: "axis" },
  kinds: {
    body: {
      step(me, input, w) {
        if (typeof input.move !== "number" || input.move === 0) return;
        let other = 0;
        w.each("body", (e) => {
          if (e.owner === me.owner && e.id !== me.id) other = e.x;
        });
        me.x = Math.max(-20, Math.min(20, other + input.move * 0.25));
      },
    },
  },
};

const lift: WorldDef = {
  axes: "xz",
  tick: 30,
  rate: 10,
  input: { move: "axis" },
  kinds: {
    hand: {
      own: { n: "num" },
      step(me, input, w) {
        const box = w.all("box")[0];
        if (!box) return;
        if (typeof input.move === "number" && input.move > 0 && box.parent === null) box.parent = me.id;
        if (box.parent === me.id) me.n = (me.n as number) + 1;
      },
    },
    box: {},
  },
};

describe("world step order", () => {
  for (const lag of [0, 100, 300]) {
    it(`steps a player's entities in one order on both halves after a give and an app restart at ${lag} ms`, () => {
      const net = new Net(pair, { seed: 5 + lag });
      const a = net.add("a", { lag, jitter: lag / 5 });
      const host = net.host;
      assert.ok(host);
      const first = host.spawn("body", { x: 0 });
      host.spawn("body", { owner: "a", x: 3 });
      net.advance(1000);
      host.give(first, "a");
      net.advance(3000);
      net.crash();
      net.advance(500);
      net.revive(true);
      net.advance(3000);
      assert.ok(a.world.ready);
      const fixes = a.world.stats.fixes;
      a.world.input.set("move", 1);
      net.advance(1000);
      a.world.input.set("move", -1);
      net.advance(1000);
      a.world.input.set("move", 0);
      net.advance(1500);
      assert.ok((net.host?.stats.commands ?? 0) > 30);
      assert.equal(a.world.stats.fixes - fixes, 0);
    });
  }
});

describe("world held parents", () => {
  for (const lag of [100, 300]) {
    it(`a step that only gives another entity a parent reads it the same on both halves at ${lag} ms`, () => {
      const r = rig(lift, [{ sid: "a", lag, jitter: 0 }], 9 + lag);
      const hand = r.host.spawn("hand", { owner: "a" });
      const box = r.host.spawn("box", { x: 2 });
      r.run(1500);
      const a = r.client("a");
      const fixes = a.stats.fixes;
      a.input.set("move", 1);
      r.run(100);
      a.input.set("move", 0);
      r.run(2000);
      assert.equal(r.host.get(box.id)?.parent, hand.id);
      assert.ok((r.host.get(hand.id)?.n as number) > 30);
      assert.equal(a.stats.fixes - fixes, 0);
    });
  }
});
