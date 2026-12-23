import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { createTestGame } from "../src/testing.js";
import { rig, walker } from "./world-helpers.js";

type Log = Map<string, number>;

const def = (logs: { host: Log; client: Log }, side: () => "host" | "client"): WorldDef<{ v: number }> => ({
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { move: "axis" },
  kinds: {
    runner: {
      step(me, input, w) {
        me.x += (typeof input.move === "number" ? input.move : 0) * 6 * w.dt;
        logs[w.app ? "host" : side()].set(`${me.id}:${w.tick}`, w.data?.v ?? -1);
      },
    },
  },
});

describe("world data over time", () => {
  for (const [lag, jitter] of [[0, 0], [100, 20], [300, 40]] as const) {
    const start = (seed: number) => {
      const logs = { host: new Map<string, number>(), client: new Map<string, number>() };
      const r = rig(def(logs, () => "client"), [{ sid: "a", lag, jitter }], seed);
      r.host.data = { v: 1 };
      const one = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
      r.client("a").input.set("move", 1);
      return { r, logs, one };
    };

    it(`a late command runs with the data of its own tick, however old that data is, at ${lag} ms`, () => {
      const { r, logs, one } = start(3 + lag);
      r.run(6000);
      const at = r.host.tick;
      r.host.data = { v: 2 };
      r.run(1500);
      const read = (log: Log) => [...log].map(([k, v]) => ({ tick: Number(k.split(":")[1]), v })).filter((e) => e.tick > at - 60);
      assert.deepEqual(read(logs.host).filter((e) => e.v !== (e.tick < at ? 1 : 2)), [], "host");
      assert.deepEqual(read(logs.client).filter((e) => e.tick < at && e.v !== 1), [], "client");
      assert.equal(read(logs.client).at(-1)?.v, 2);
      assert.ok(logs.host.has(`${one.id}:${at - 1}`) && logs.host.has(`${one.id}:${at + 1}`));
    });

    it(`an entity never steps with data from before it was there, at ${lag} ms`, () => {
      const { r, logs, one } = start(9 + lag);
      r.run(3000);
      r.host.data = { v: 2 };
      r.run(400);
      r.host.remove(one);
      r.host.data = { v: 3 };
      const two = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
      r.run(1500);
      for (const side of ["host", "client"] as const) {
        const seen = [...logs[side]].filter(([k]) => k.startsWith(`${two.id}:`)).map(([, v]) => v);
        assert.ok(seen.length > 30, side);
        assert.deepEqual([...new Set(seen)], [3], side);
      }
    });
  }
});

describe("world data past what a player can be sent", () => {
  it("tells the app why a player who joins never gets the world", () => {
    const g = createTestGame((game) => game.on("start", () => (game.world.data = { text: "x".repeat(60_000) })), { players: [{ name: "Ann" }], world: walker as WorldDef<unknown> });
    g.advance(2000);
    g.start();
    g.advance(2000);
    const { sid } = g.join({ name: "Bob" });
    g.advance(10_000);
    assert.equal(g.client(sid).world.ready, false);
    assert.equal(g.errors.filter((e) => /more than one player can be sent at once.*world\.data/.test(e.message)).length, 1);
    g.close();
  });
});
