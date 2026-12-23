import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig, type Rig } from "./world-helpers.js";

const smasher: WorldDef = {
  axes: "xz",
  input: { hit: "button", take: "button", dash: "button", fake: "button", make: "button" },
  cues: ["smash", "hurt", "dash", "pop"],
  kinds: {
    runner: {
      step(me, input, w) {
        const pot = w.all("pot")[0];
        const other = w.all("runner").find((e) => e.id !== me.id);
        if (input.dash) w.cue("dash");
        if (input.hit && other) w.cue("hurt", other);
        if (input.fake && !w.app && pot) w.cue("smash", pot.id);
        if (input.take && pot) {
          w.remove(pot);
          w.cue("smash", pot);
          w.cue("smash", pot);
        }
        if (input.make) w.cue("pop", w.spawn("shard", { x: me.x }));
        w.cue("pop", null);
        w.cue("pop", 4000);
      },
    },
    pot: {},
    shard: {},
  },
};

function listen(r: Rig<unknown>): string[] {
  const log: string[] = [];
  r.host.on("cue", (c) => log.push(`app ${c.name} ${c.entity.kind} ${c.entity.owner ?? "-"} by ${c.sid}`));
  for (const [sid, world] of r.clients) {
    world.on("cue", (c) => log.push(`${sid} ${c.name} ${c.entity.kind} ${c.entity.owner ?? "-"}${c.mine ? " mine" : ""}`));
    world.on("undo", (c) => log.push(`${sid} undo ${c.name} ${c.entity.kind}`));
    world.on("remove", (e) => log.push(`${sid} remove ${e.kind}`));
  }
  return log;
}

function scene(seed: number, setup?: (r: Rig<unknown>) => void): { r: Rig<unknown>; log: string[] } {
  const r = rig(smasher, [{ sid: "a", lag: 300, jitter: 40 }, { sid: "b", lag: 120 }, { sid: "c", lag: 200, jitter: 30 }], seed);
  r.host.spawn("runner", { owner: "a" });
  r.host.spawn("runner", { owner: "b", x: 3 });
  r.host.spawn("pot", { x: 1 });
  setup?.(r);
  r.run(2000);
  return { r, log: listen(r) };
}

describe("world cues about another entity", () => {
  it("plays at once for who made it and once for everyone else, also when the thing goes away with it", () => {
    const { r, log } = scene(3);
    r.client("a").input.tap("take");
    r.run(50);
    assert.deepEqual(log, ["a remove pot", "a smash pot - mine"]);
    r.run(3000);
    assert.deepEqual(log.slice(2).sort(), ["app smash pot - by a", "b remove pot", "b smash pot -", "c remove pot", "c smash pot -"]);
    for (const sid of ["b", "c"]) assert.ok(log.indexOf(`${sid} smash pot -`) < log.indexOf(`${sid} remove pot`), "the cue comes before the thing goes");
  });

  it("reaches the player it is about, next to a cue of their own", () => {
    const { r, log } = scene(4);
    r.client("a").input.tap("hit");
    r.run(90);
    r.client("b").input.tap("dash");
    r.run(3000);
    assert.deepEqual(log.filter((l) => l.startsWith("b")).sort(), ["b dash runner b mine", "b hurt runner b"]);
    assert.deepEqual(log.filter((l) => l.startsWith("a")).sort(), ["a dash runner b", "a hurt runner b mine", "app dash runner b by b", "app hurt runner b by a"]);
    assert.deepEqual(log.filter((l) => l.startsWith("c")).sort(), ["c dash runner b", "c hurt runner b"]);
  });

  it("is undone when the app didn't make it, and found on an entity the same step spawned", () => {
    const { r, log } = scene(5);
    r.client("a").input.tap("fake");
    r.run(3000);
    assert.deepEqual(log.splice(0), ["a smash pot - mine", "a undo smash pot"]);
    r.client("a").input.tap("make");
    r.run(3000);
    const cues = log.filter((l) => !l.includes("remove"));
    assert.deepEqual(cues.sort(), ["a pop shard - mine", "app pop shard - by a", "b pop shard -", "c pop shard -"]);
  });

  it("never plays twice for who made it, whatever frame gets lost around it", () => {
    for (let wait = 0; wait <= 400; wait += 50) {
      const { r, log } = scene(6 + wait);
      r.client("a").input.tap("take");
      r.run(wait);
      r.lane.drop("a", 1);
      r.host.set(r.host.spawn("pot", { x: 9 }), { x: 10 });
      r.run(4000);
      assert.deepEqual(log.filter((l) => /^a (undo )?smash/.test(l)), ["a smash pot - mine"], `a frame lost after ${wait} ms`);
    }
  });
});
