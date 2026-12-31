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

  const { step } = climber.kinds.climber ?? {};
  const counting: WorldDef = {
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

  const pair = (def: WorldDef, lag: number, jitter: number, ms = 1500) => {
    const r = rig(def, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 9 + lag);
    const one = r.host.spawn("climber", { owner: "a", x: 40, y: 7 });
    const two = r.host.spawn("climber", { owner: "b", x: 43, y: 9 });
    r.run(ms);
    const fixes = () => ["a", "b"].map((sid) => r.client(sid).stats.fixes);
    return { r, one, two, before: fixes(), fixes };
  };

  for (const [lag, jitter] of [[100, 0], [300, 40], [500, 80]] as const) {
    it(`the second of two that get on each other at once rides on its own player's screen until they see the first, at ${lag} ms`, () => {
      for (let phase = 0; phase < 120; phase += 40) {
        const { r, one, two, before, fixes } = pair(counting, lag, jitter, 1500 + phase);
        let alone = 0;
        r.lane.frame(() => {
          assert.ok(one.parent === null || two.parent === null, "never both for everyone");
          for (const [sid, me, other] of [["a", one, two], ["b", two, one]] as const) {
            if (other.parent === me.id && r.client(sid).get(me.id)?.parent === other.id) alone++;
          }
        });
        r.client("a").input.set("grab", true);
        r.client("b").input.set("grab", true);
        r.run(1000 + 3 * lag);
        assert.ok(alone * 16 > lag / 2, `it rode for ${alone} frames`);
        assert.deepEqual(fixes(), before, "nobody was corrected");
        assert.ok(one.parent === two.id || two.parent === one.id, "one of them rides for everyone");
        for (const sid of ["a", "b"]) for (const e of [one, two]) assert.equal(r.client(sid).get(e.id)?.parent, e.parent);
      }
    });
  }

  it("a ride only its own player saw is everybody's as soon as the other one gets off", () => {
    const { r, one, two, before, fixes } = pair(counting, 300, 0);
    let off = -1;
    let on = -1;
    let t = 0;
    r.lane.frame(() => {
      t += 16;
      if (off < 0 && one.parent === two.id) off = 0;
      if (off === 0 && one.parent === null) off = t;
      if (on < 0 && two.parent === one.id) on = t;
    });
    r.client("a").input.set("grab", true);
    r.run(32);
    r.client("b").input.set("grab", true);
    r.run(64);
    r.client("a").input.set("grab", false);
    r.run(1500);
    assert.ok(off > 0 && on >= off && on - off <= 34, `off at ${off}, on at ${on}`);
    assert.equal(two.parent, one.id);
    assert.deepEqual(fixes(), before);
  });

  const sitter: WorldDef = {
    ...climber,
    input: { grab: "button", drop: "button" },
    kinds: {
      climber: {
        fields: { hue: "u8" },
        own: { sat: "flag" },
        step(me, input, w) {
          const at = w.position(me);
          const other = w.all("climber").find((e) => e.id !== me.id);
          if (input.grab === true && other && me.parent === null) {
            const base = w.position(other);
            me.parent = other.id;
            me.x = at.x - base.x;
            me.y = at.y - base.y;
            me.sat = 1;
          } else if (input.drop === true && me.parent !== null) {
            me.parent = null;
            me.x = at.x;
            me.y = at.y;
          }
        },
      },
    },
  };

  const sit = (def = sitter, ms = 1500) => {
    const { r, one, two, before, fixes } = pair(def, 300, 0, ms);
    r.client("a").input.tap("grab");
    r.run(32);
    r.client("b").input.tap("grab");
    r.run(32);
    const both = () => {
      while (two.sat !== 1) r.run(16);
      assert.deepEqual([one.parent, two.parent], [two.id, null]);
    };
    return { r, one, two, before, fixes, both };
  };

  it("your process makes such a ride everybody's too when its player stands still and sends nothing", () => {
    const { r, one, two, before, fixes, both } = sit();
    r.run(64);
    r.client("a").input.tap("drop");
    both();
    while (one.parent !== null) r.run(16);
    r.run(16);
    assert.equal(two.parent, one.id);
    r.run(2000);
    assert.deepEqual(fixes(), before);
    for (const sid of ["a", "b"]) for (const e of [one, two]) assert.equal(r.client(sid).get(e.id)?.parent, e.parent);
  });

  it("a player who stands still lets go once they see the first one on them", () => {
    const { r, one, two, before, fixes } = sit();
    r.run(4000);
    assert.deepEqual([one.parent, two.parent, r.client("b").get(two.id)?.parent], [two.id, null, null]);
    assert.deepEqual(fixes(), before);
  });

  it("a ride the first one left before anybody could see it stays", () => {
    let stayed = 0;
    for (let phase = 0; phase < 100; phase += 16) {
      const { r, one, two, before, fixes } = sit({ ...sitter, rate: 10 }, 1500 + phase);
      r.client("a").input.tap("drop");
      r.run(4000);
      if (two.parent === one.id) stayed++;
      assert.deepEqual(fixes(), before);
      for (const sid of ["a", "b"]) for (const e of [one, two]) assert.equal(r.client(sid).get(e.id)?.parent, e.parent);
    }
    assert.ok(stayed > 0, "it never happened between two snapshots");
  });

  it("a value your process sets in such a ride doesn't end it", () => {
    const { r, one, two, both } = sit();
    both();
    r.host.set(two, { hue: 7 });
    const told: unknown[] = [];
    r.lane.frame(() => {
      const seen = r.client("b").get(two.id);
      if (seen?.fields.hue === 7 && told.length === 0) told.push(seen.parent, seen.x, seen.y);
    });
    r.run(400);
    assert.deepEqual(told, [one.id, 43, 9]);
  });

  const runner: WorldDef = {
    ...climber,
    input: { grab: "button", move: "axis", take: "button" },
    kinds: {
      climber: {
        speed: 40,
        step(me, input, w) {
          step?.call(this, me, input, w);
          me.x += (typeof input.move === "number" ? input.move : 0) * 7 * w.dt;
          const key = w.all("key")[0];
          if (input.take !== true || !key || key.parent !== null) return;
          key.parent = me.id;
          key.x = 0;
          key.y = -1;
        },
      },
      key: {},
    },
  };

  it("everyone else sees such a ride go where its player goes with it", () => {
    const { r, one, two, before, fixes } = pair(runner, 300, 0);
    r.client("a").input.set("move", 1);
    r.run(500);
    const from = two.x;
    let last = r.client("a").get(two.id)?.x ?? 0;
    let most = 0;
    r.lane.frame(() => {
      const x = r.client("a").get(two.id)?.x ?? 0;
      most = Math.max(most, Math.abs(x - last));
      last = x;
    });
    r.client("a").input.set("grab", true);
    r.run(48);
    r.client("b").input.set("grab", true);
    r.run(1500);
    assert.deepEqual([one.parent, two.parent], [two.id, null]);
    assert.ok(two.x - from > 2, `it went ${(two.x - from).toFixed(1)}`);
    assert.ok(most < 0.4, `one frame moved it ${most.toFixed(2)}`);
    assert.deepEqual(fixes(), before);
  });

  it("whoever is in such a ride can pick things up", () => {
    for (let wait = 0; wait < 560; wait += 40) {
      const { r, one, two, before, fixes } = pair(runner, 300, 0);
      const key = r.host.spawn("key", { x: 43, y: 8 });
      r.run(1000);
      r.client("a").input.set("grab", true);
      r.run(48);
      r.client("b").input.set("grab", true);
      r.run(16 + wait);
      r.client("b").input.set("take", true);
      r.run(48);
      r.client("b").input.set("take", false);
      let gone = 0;
      r.lane.frame(() => {
        const mine = r.client("b").get(key.id);
        if (mine?.parent !== two.id || mine.x !== 43 || mine.y !== 8) gone++;
      });
      r.run(1500);
      assert.deepEqual([one.parent, key.parent, gone], [two.id, two.id, 0], `${wait} ms into it`);
      assert.deepEqual(fixes(), before);
    }
  });

  it("such a ride ends by itself when its player's page has gone quiet", () => {
    const { r, one, two, both } = sit();
    r.run(64);
    Object.assign(r.client("b"), { update: () => undefined });
    both();
    const { fixes } = r.host.stats;
    r.run(1900);
    assert.equal(r.host.stats.fixes, fixes);
    r.run(200);
    assert.deepEqual([one.parent, two.parent], [two.id, null]);
    assert.equal(r.host.stats.fixes, fixes + 1, "the page is told it rides nothing");
  });

  it("your process can move or remove what is in such a ride", () => {
    const moved = sit();
    moved.both();
    moved.r.host.set(moved.two, { x: 60, y: 3 });
    moved.r.run(1000);
    assert.deepEqual([moved.two.parent, moved.two.x, moved.two.y], [null, 60, 3]);
    const { parent, x, y } = moved.r.client("b").get(moved.two.id) ?? {};
    assert.deepEqual([parent, x, y], [null, 60, 3]);
    const left = sit();
    left.both();
    left.r.host.remove(left.one);
    left.r.run(1000);
    assert.deepEqual([left.two.parent, left.two.x, left.two.y], [null, 43, 9]);
    const seen = left.r.client("b").get(left.two.id);
    assert.deepEqual([seen?.parent, seen?.x, seen?.y], [null, 43, 9]);
  });

  const porter: WorldDef = {
    ...climber,
    input: { grab: "button", pick: "button", smash: "button" },
    kinds: {
      climber: {
        fields: { to: "ref" },
        step(me, input, w) {
          const at = w.position(me);
          const to = w.get(Number(me.to));
          if (input.smash && me.parent !== null) {
            w.remove(me.parent);
          } else if (input.grab && me.parent === null && to) {
            const base = w.position(to);
            me.parent = to.id;
            me.x = at.x - base.x;
            me.y = at.y - base.y;
          }
          if (input.pick) for (const box of w.all("box")) if (box.parent === null) Object.assign(box, { parent: me.id, x: 0, y: -1 });
        },
      },
      box: {},
    },
  };

  for (const lag of [100, 300]) {
    it(`picking up what somebody climbs on at that moment throws nobody away, at ${lag} ms`, () => {
      const r = rig(porter, ["a", "b"].map((sid) => ({ sid, lag, jitter: 0 })), 5);
      const box = r.host.spawn("box", { x: 102, y: 50 });
      const two = r.host.spawn("climber", { owner: "b", x: 101, y: 49, to: box.id });
      const one = r.host.spawn("climber", { owner: "a", x: 100, y: 48, to: two.id });
      r.run(1500);
      r.client("a").input.set("grab", true);
      r.run(1000);
      r.client("b").input.set("grab", true);
      r.run(48);
      r.client("a").input.tap("pick");
      r.run(2000);
      for (const [e, x, y] of [[one, 100, 48], [two, 101, 49]] as const) {
        const at = r.host.position(e);
        assert.ok(at && Math.abs(at.x - x) < 5 && Math.abs(at.y - y) < 5, `it is at ${at?.x}, ${at?.y}`);
      }
    });

    it(`removing what you ride in a ride only you see leaves you where you stand, at ${lag} ms`, () => {
      for (const [first, second] of [["a", "b"], ["b", "a"]] as const) {
        const r = rig(porter, ["a", "b"].map((sid) => ({ sid, lag, jitter: 0 })), 5);
        const one = r.host.spawn("climber", { owner: "a", x: 100, y: 48 });
        const two = r.host.spawn("climber", { owner: "b", x: 101, y: 48, to: one.id });
        r.host.set(one, { to: two.id });
        r.run(1500);
        r.client(first).input.tap("grab");
        r.run(30);
        r.client(second).input.tap("grab");
        r.run(60);
        r.client(second).input.tap("smash");
        r.run(1500);
        const [me, x] = second === "a" ? [one, 100] as const : [two, 101] as const;
        assert.deepEqual([r.host.position(me)?.x, r.host.position(me)?.y, me.parent], [x, 48, null]);
        const seen = r.client(second).get(me.id);
        assert.deepEqual([seen?.x, seen?.y], [x, 48]);
      }
    });
  }

  it("somebody on one of two that get on each other is never thrown away", () => {
    const three: WorldDef = {
      ...climber,
      input: { grab: "button", drop: "button" },
      kinds: {
        climber: {
          awake: true,
          speed: 40,
          fields: { to: "ref" },
          step(me, input, w) {
            const at = w.position(me);
            const to = w.get(Number(me.to));
            if (input.grab && me.parent === null && to) {
              const base = w.position(to);
              me.parent = to.id;
              me.x = at.x - base.x;
              me.y = at.y - base.y;
            } else if (input.drop && me.parent !== null) {
              me.parent = null;
              me.x = at.x;
              me.y = at.y;
            }
          },
        },
      },
    };
    let far = 0;
    let rode = 0;
    for (let k = 0; k < 60; k++) {
      const r = rig(three, ["a", "b", "c"].map((sid) => ({ sid, lag: 200, jitter: 60 })), 100 + k);
      const one = r.host.spawn("climber", { owner: "a", x: 0, y: 0 });
      const two = r.host.spawn("climber", { owner: "b", x: 9, y: 1, to: one.id });
      const top = r.host.spawn("climber", { owner: "c", x: 4, y: 2, to: one.id });
      r.host.set(one, { to: two.id });
      r.run(1500 + k * 7);
      r.client("c").input.set("grab", true);
      r.run(900);
      if (top.parent === one.id) rode++;
      r.lane.frame(() => {
        const at = r.host.position(top);
        assert.ok(at);
        far = Math.max(far, Math.abs(at.x - 4), Math.abs(at.y - 2));
      });
      r.client("a").input.set("grab", true);
      r.run(16 + ((k * 67) % 400));
      r.client("b").input.set("grab", true);
      r.run(30 + ((k * 41) % 300));
      r.client("a").input.set("grab", false);
      r.client("a").input.set("drop", true);
      r.run(1500);
    }
    assert.equal(rode, 60);
    assert.ok(far < 1, `it was ${far.toFixed(1)} away from where it stood`);
  });

  it("another entity of a player in such a ride reads it as their own screen does", () => {
    const pets: WorldDef = {
      ...sitter,
      kinds: {
        ...sitter.kinds,
        pet: {
          awake: true,
          fields: { of: "ref", riding: "flag" },
          step(me, input, w) {
            const of = w.get(Number(me.of));
            if (of) me.riding = of.parent === null ? 0 : 1;
          },
        },
      },
    };
    const { r, one, two } = pair(pets, 300, 0);
    for (const e of [one, two]) r.host.spawn("pet", { owner: e.owner ?? "", of: e.id });
    r.run(1500);
    const before = ["a", "b"].map((sid) => r.client(sid).stats.fixes);
    r.client("a").input.tap("grab");
    r.run(32);
    r.client("b").input.tap("grab");
    r.run(2000);
    assert.deepEqual(["a", "b"].map((sid) => r.client(sid).stats.fixes), before);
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
