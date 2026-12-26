import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestGame } from "../src/testing.js";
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

it("ticks an entity once a tick, also when another wakes it in the tick it fell asleep", () => {
  const def: WorldDef = {
    axes: "xz",
    size: 5000,
    rate: 15,
    kinds: {
      crate: {
        fields: { push: "int" },
        tick(me) {
          if (Number(me.push) <= 0) return;
          me.push = Number(me.push) - 1;
          me.x += 1;
        },
      },
      piston: {
        awake: true,
        fields: { n: "int" },
        tick(me, w) {
          me.n = Number(me.n) + 1;
          const crate = Number(me.n) % 12 === 0 ? w.all("crate")[0] : undefined;
          if (crate) crate.push = 10;
        },
      },
    },
  };
  let crate: Ent | null = null;
  const t = createTestGame(
    (game) => {
      crate = game.world.spawn("crate");
      game.world.spawn("piston");
    },
    { started: true, world: def, players: [{ name: "Ann" }] },
  );
  const x = () => crate?.x ?? 0;
  let was = x();
  let tick = t.game.world.tick;
  for (let i = 0; i < 1000; i++) {
    t.advance(11);
    const now = t.game.world.tick;
    assert.ok(x() - was <= now - tick, `${x() - was} units in ${now - tick} ticks`);
    was = x();
    tick = now;
  }
  assert.ok(was > 50);
  t.close();
});
