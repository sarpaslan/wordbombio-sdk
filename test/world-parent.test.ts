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

const climber: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { grab: "button" },
  kinds: {
    climber: {
      step(me, input, w) {
        const at = w.position(me);
        const other = w.all("climber").find((e) => e.id !== me.id);
        if (input.grab === true && other) {
          const base = w.position(other);
          me.parent = other.id;
          me.x = at.x - base.x;
          me.y = at.y - base.y;
        } else {
          me.parent = null;
          me.x = at.x;
          me.y = at.y;
        }
      },
    },
  },
};

const carrier: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { grab: "button" },
  kinds: {
    carrier: {
      step(me, input, w) {
        const box = w.all("box")[0];
        if (input.grab !== true || !box) return;
        const at = w.position(me);
        const base = w.position(box);
        if (me.parent === null) {
          me.parent = box.id;
          me.x = at.x - base.x;
          me.y = at.y - base.y;
          return;
        }
        box.parent = me.id;
        box.x = base.x - at.x;
        box.y = base.y - at.y;
      },
    },
    box: {},
  },
};

describe("world parents that would loop", () => {
  for (const [lag, jitter] of [[0, 0], [100, 30], [300, 40], [500, 80]] as const) {
    it(`two entities that grab each other at once both stay where they are at ${lag} ms, ${jitter} ms jitter`, () => {
      const r = rig(climber, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 11 + lag);
      const one = r.host.spawn("climber", { owner: "a", x: 40, y: 7 });
      const two = r.host.spawn("climber", { owner: "b", x: 43, y: 9 });
      r.run(1500);
      let off = 0;
      r.lane.frame(() => {
        for (const [e, x, y] of [[one, 40, 7], [two, 43, 9]] as const) {
          const p = r.host.position(e);
          assert.ok(p);
          off = Math.max(off, Math.abs(p.x - x), Math.abs(p.y - y));
          for (const sid of ["a", "b"]) {
            const seen = r.client(sid).get(e.id);
            if (seen) off = Math.max(off, Math.abs(seen.x - x), Math.abs(seen.y - y));
          }
        }
      });
      for (let i = 0; i < 4; i++) {
        r.client("a").input.set("grab", true);
        r.client("b").input.set("grab", true);
        r.run(700 + lag);
        assert.ok(one.parent !== two.id || two.parent !== one.id, "never both");
        r.client("a").input.set("grab", false);
        r.client("b").input.set("grab", false);
        r.run(700 + lag);
      }
      assert.ok(off < 0.02, `somebody was ${off.toFixed(2)} away from where they stood`);
    });
  }

  it("a refused link is corrected within a round trip, not at the next check", () => {
    const { step } = climber.kinds.climber ?? {};
    const falling: WorldDef = {
      ...climber,
      kinds: {
        climber: {
          own: { free: "int" },
          step(me, input, w) {
            step?.call(this, me, input, w);
            if (me.parent === null) me.free = Number(me.free) + 1;
          },
        },
      },
    };
    let worst = 0;
    for (let phase = 0; phase < 1000; phase += 130) {
      const r = rig(falling, [{ sid: "a", lag: 100, jitter: 0 }, { sid: "b", lag: 100, jitter: 0 }], 9);
      const one = r.host.spawn("climber", { owner: "a", x: 40, y: 7 });
      const two = r.host.spawn("climber", { owner: "b", x: 43, y: 9 });
      r.run(2500 + phase);
      const before = ["a", "b"].map((sid) => r.client(sid).stats.fixes);
      let linked = -1;
      let fixed = -1;
      let t = 0;
      r.lane.frame(() => {
        t += 16;
        if (linked < 0 && (one.parent || two.parent)) linked = t;
        if (fixed < 0 && ["a", "b"].some((sid, i) => r.client(sid).stats.fixes > (before[i] ?? 0))) fixed = t;
      });
      r.client("a").input.set("grab", true);
      r.client("b").input.set("grab", true);
      r.run(2500);
      assert.ok(linked > 0, "one of them got hold of the other");
      assert.ok(fixed > 0, "and the other one was told");
      worst = Math.max(worst, fixed - linked);
    }
    assert.ok(worst < 80, `it took ${worst} ms`);
  });

  for (const [lag, jitter] of [[100, 0], [300, 40], [500, 80]] as const) {
    it(`an entity stays where it is when what it rides was riding it in the step's older view, at ${lag} ms`, () => {
      const r = rig(climber, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 5 + lag);
      const one = r.host.spawn("climber", { owner: "a", x: 40, y: 7 });
      const two = r.host.spawn("climber", { owner: "b", x: 43, y: 9 });
      r.run(1500);
      let off = 0;
      let linked = 0;
      r.lane.frame(() => {
        if (two.parent === one.id) linked++;
        for (const [e, x, y] of [[one, 40, 7], [two, 43, 9]] as const) {
          const p = r.host.position(e);
          assert.ok(p);
          off = Math.max(off, Math.abs(p.x - x), Math.abs(p.y - y));
          for (const sid of ["a", "b"]) {
            const seen = r.client(sid).get(e.id);
            if (seen) off = Math.max(off, Math.abs(seen.x - x), Math.abs(seen.y - y));
          }
        }
      });
      for (const hold of [50, 90, 130, 200]) {
        r.client("a").input.set("grab", true);
        r.run(hold);
        r.client("a").input.set("grab", false);
        r.client("b").input.set("grab", true);
        r.run(900 + lag);
        r.client("b").input.set("grab", false);
        r.run(700 + lag);
      }
      assert.ok(linked > 0, "the second one did ride the first");
      assert.ok(off < 0.02, `somebody was ${off.toFixed(2)} away from where they stood`);
    });
  }

  it("a parent that doesn't exist is refused, and says so once", () => {
    const errors: string[] = [];
    const r = rig(
      { axes: "xz", input: { hit: "button" }, kinds: { runner: { step: (me, input, w) => { if (input.hit) w.spawn("hat", { parent: 900, x: 6 }); } }, hat: { fields: { hue: "u8" } } } },
      [{ sid: "a", lag: 100 }],
      1,
      (host) => host.on("error", (e) => errors.push(e.message)),
    );
    r.host.spawn("runner", { owner: "a" });
    const seat = r.host.spawn("hat", { x: 4 });
    const hat = r.host.spawn("hat", { parent: seat.id, x: 1 });
    const gone = r.host.spawn("hat", { x: 9 });
    r.host.remove(gone);
    const lost = [1, 2].map((x) => r.host.spawn("hat", { parent: gone.id, x }));
    r.host.set(hat, { parent: gone.id, x: 0, hue: 7 });
    r.run(1000);
    assert.deepEqual(lost.map((e) => [e.parent, r.host.position(e)?.x]), [[null, 1], [null, 2]]);
    assert.deepEqual([hat.parent, r.client("a").get(hat.id)?.x, r.client("a").get(hat.id)?.fields.hue], [seat.id, 5, 7]);
    r.client("a").input.tap("hit");
    r.run(1000);
    assert.equal([...r.client("a").entities].filter((e) => e.x === 6 && e.parent === null).length, 1);
    assert.deepEqual(errors.map((text) => text.split(" (any more)")[0]), [`world.spawn: there's no entity ${gone.id}`, `world.set: entity ${gone.id} can't be the parent of ${hat.id}: there's no such entity`, "world.spawn: there's no entity 900"]);
  });

  it("an entity a step hangs on its own rider stays where it is", () => {
    const r = rig(carrier, [{ sid: "a", lag: 100, jitter: 0 }], 3);
    const box = r.host.spawn("box", { x: 20, y: 5 });
    r.host.spawn("carrier", { owner: "a", x: 22, y: 5 });
    r.run(1000);
    r.client("a").input.set("grab", true);
    r.run(1000);
    assert.equal(box.parent, null);
    assert.ok(Math.abs(box.x - 20) < 0.01 && Math.abs(box.y - 5) < 0.01, `the box went to ${box.x}, ${box.y}`);
    const seen = r.client("a").get(box.id);
    assert.ok(seen && Math.abs(seen.x - 20) < 0.01 && Math.abs(seen.y - 5) < 0.01, `and is drawn at ${seen?.x}, ${seen?.y}`);
  });
});
