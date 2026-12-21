import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { makeSpec } from "../src/world/def.js";
import type { Ent, StepWorld, WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

interface Timed {
  at: number;
}

function later(me: Ent, w: StepWorld<Timed>): void {
  me.x = w.data && w.tick >= w.data.at ? 5 : 0;
}

function timed(awake: boolean): WorldDef<Timed> {
  return {
    axes: "xz",
    input: { move: "stick" },
    kinds: {
      runner: { awake, step: (me, _input, w) => later(me, w) },
      gate: { awake, tick: (me, w) => later(me, w) },
    },
  };
}

function play(awake: boolean) {
  const r = rig(timed(awake), [{ sid: "a", lag: 100 }], 4);
  r.host.data = { at: r.host.tick + 60 };
  const runner = r.host.spawn("runner", { owner: "a" });
  const gate = r.host.spawn("gate", {});
  r.run(4000);
  return { r, runner: r.host.get(runner.id), gate: r.host.get(gate.id), a: r.client("a") };
}

describe("world awake kinds", () => {
  it("keeps stepping and ticking an entity that changes with time alone", () => {
    const { runner, gate, a } = play(true);
    assert.equal(runner?.x, 5);
    assert.equal(gate?.x, 5);
    assert.equal(a.mine?.x, 5);
    assert.equal(a.stats.fixes, 0);
  });

  it("lets an unchanged entity rest without it", () => {
    const { runner, gate } = play(false);
    assert.equal(runner?.x, 0);
    assert.equal(gate?.x, 0);
  });

  it("is part of the world's shape", () => {
    assert.notEqual(makeSpec(timed(true)).shape, makeSpec(timed(false)).shape);
  });
});
