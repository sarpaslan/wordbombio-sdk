import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig, type Rig } from "./world-helpers.js";

const SPEED = 7;

const def = (ages: number[], pace = SPEED): WorldDef => ({
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { move: "axis", hold: "button" },
  kinds: {
    cart: {
      awake: true,
      speed: 40,
      step(me, input, w) {
        me.x += (typeof input.move === "number" ? input.move : 0) * pace * w.dt;
      },
    },
    rider: {
      awake: true,
      speed: 40,
      step(me, input, w) {
        const move = typeof input.move === "number" ? input.move : 0;
        const cart = w.all("cart")[0];
        if (!cart) return;
        if (!w.app) ages.push(w.tickOf(cart));
        if (input.hold && me.parent === null) {
          me.x -= cart.x;
          me.y -= cart.y;
          me.parent = cart.id;
        } else if (!input.hold && me.parent !== null) {
          const at = w.position(me);
          me.parent = null;
          me.x = at.x;
          me.y = at.y;
        }
        me.x += move * SPEED * w.dt;
      },
    },
  },
});

const stack: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { move: "axis", hold: "button" },
  kinds: {
    cart: {
      awake: true,
      speed: 40,
      step(me, input, w) {
        me.x += (typeof input.move === "number" ? input.move : 0) * SPEED * w.dt;
      },
    },
    rider: {
      fields: { on: "ref" },
      awake: true,
      speed: 40,
      step(me, input, w) {
        const at = w.position(me);
        const base = me.parent === null ? null : w.get(me.parent);
        const next = w.get(Number(me.on));
        if (base ? base.kind === "rider" && base.parent === null : false) {
          me.parent = null;
          me.x = at.x;
          me.y = at.y;
        } else if (input.hold && next && me.parent === null && (next.kind === "cart" || next.parent !== null)) {
          const to = w.position(next);
          me.parent = next.id;
          me.x = at.x - to.x;
          me.y = at.y - to.y;
        } else if (!input.hold && me.parent !== null) {
          me.parent = null;
          me.x = at.x;
          me.y = at.y;
        }
      },
    },
  },
};

const mutual: WorldDef = {
  axes: "xy",
  tick: 60,
  rate: 30,
  up: 30,
  input: { move: "axis", hold: "button" },
  kinds: {
    dog: {
      awake: true,
      speed: 40,
      step(me, input, w) {
        const at = w.position(me);
        const other = w.all("dog").find((e) => e.id !== me.id);
        const move = (typeof input.move === "number" ? input.move : 0) * SPEED * w.dt;
        me.parent = input.hold && other ? other.id : null;
        const base = me.parent !== null && other ? w.position(other) : { x: 0, y: 0 };
        me.x = at.x - base.x + move;
        me.y = at.y - base.y;
      },
    },
  },
};

const steps = (r: Rig<unknown>, sid: string, id: number) => {
  const got = { most: 0, still: 0, x: NaN };
  let still = 0;
  r.lane.frame(() => {
    const e = r.client(sid).get(id);
    if (!e) return;
    const far = Math.abs(e.x - got.x);
    if (Number.isFinite(far)) {
      got.most = Math.max(got.most, far);
      still = far < 0.001 ? still + 1 : 0;
      got.still = Math.max(got.still, still);
    }
    got.x = e.x;
  });
  return got;
};

describe("another player's entity that gets on and off mine", () => {
  for (const [lag, jitter, pace] of [[100, 15, SPEED], [300, 40, SPEED], [500, 60, SPEED], [300, 0, 10]] as const) {
    it(`slides onto one of mine that moves at ${pace} and off it again, at ${lag} ms`, () => {
      const r = rig(def([], pace), [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 3 + lag);
      const cart = r.host.spawn("cart", { owner: "b", x: 0, y: 0 });
      const rider = r.host.spawn("rider", { owner: "a", x: 1, y: -1 });
      r.run(1500);
      r.client("b").input.set("move", 1);
      r.run(1200);
      const seen = steps(r, "b", rider.id);
      for (const ms of [900, 40, 900, 90, 900, 30, 900]) {
        r.client("a").input.set("hold", rider.parent === null);
        r.run(ms);
      }
      const lead = (pace * (2 * lag + 250)) / 1000;
      assert.ok(seen.most < pace / 28 + lead * 0.12, `one frame moved it ${seen.most.toFixed(2)}`);
      assert.ok(cart.x > 20);
    });
  }

  for (const [lag, jitter] of [[100, 15], [300, 40], [500, 60]] as const) {
    it(`never freezes or throws mine when we ride each other, at ${lag} ms`, () => {
      const r = rig(mutual, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 5 + lag);
      const one = r.host.spawn("dog", { owner: "a", x: 0, y: 0 });
      const two = r.host.spawn("dog", { owner: "b", x: 3, y: -1 });
      r.run(1500);
      for (const sid of ["a", "b"]) r.client(sid).input.set("move", 1);
      r.run(1000);
      const seen = [steps(r, "a", one.id), steps(r, "b", two.id)];
      for (let i = 0; i < 4; i++) {
        for (const sid of ["a", "b"]) r.client(sid).input.set("hold", i % 2 === 0);
        r.run(700 + 2 * lag);
      }
      for (const { most, still } of seen) assert.ok(most < 0.6 && still < 3, `one frame moved it ${most.toFixed(2)}, ${still} without any move`);
    });

    it(`carries mine over smoothly when what I ride turns out to be somewhere else, at ${lag} ms`, () => {
      const r = rig(stack, ["a", "b", "c"].map((sid) => ({ sid, lag, jitter })), 7 + lag);
      const cart = r.host.spawn("cart", { owner: "c", x: 0, y: 0 });
      const mid = r.host.spawn("rider", { owner: "b", x: 0, y: -1, on: cart.id });
      const top = r.host.spawn("rider", { owner: "a", x: 0, y: -2, on: mid.id });
      r.run(1500);
      r.client("b").input.set("hold", true);
      r.run(500 + lag);
      r.client("a").input.set("hold", true);
      r.run(500 + lag);
      r.client("c").input.set("move", 1);
      r.run(1500 + lag);
      assert.deepEqual([mid.parent, top.parent], [cart.id, mid.id]);
      const seen = steps(r, "a", top.id);
      r.client("a").input.set("hold", false);
      r.client("a").input.set("hold", true);
      r.client("b").input.set("hold", false);
      r.run(1500 + lag);
      assert.deepEqual([mid.parent, top.parent], [null, null]);
      assert.ok(seen.most < 0.6, `one frame moved it ${seen.most.toFixed(2)}`);
    });
  }
});

describe("another player's entity that leaves what it rides", () => {
  it("cuts to a far place your process puts it, and doesn't slide across the world", () => {
    const r = rig(def([]), [{ sid: "a", lag: 100, jitter: 0 }, { sid: "b", lag: 100, jitter: 0 }], 5);
    const cart = r.host.spawn("cart", { owner: "b", x: 0, y: 0 });
    const rider = r.host.spawn("rider", { owner: "a", x: 1, y: -1 });
    r.run(1500);
    r.client("a").input.set("hold", true);
    r.run(1000);
    assert.equal(rider.parent, cart.id);
    r.client("a").input.set("hold", false);
    const seen = new Set<number>();
    r.lane.frame(() => seen.add(Math.round(r.client("b").get(rider.id)?.x ?? NaN)));
    r.host.set(rider, { parent: null, x: 26, y: -1 });
    r.run(1500);
    assert.deepEqual([...seen], [1, 26]);
  });

  it("is drawn where it is after your process swaps who carries whom", () => {
    const body: WorldDef = { axes: "xy", input: { move: "axis" }, kinds: { body: { fields: { hue: "u8" }, step(me, input, w) { me.x += Number(input.move) * 5 * w.dt; } } } };
    const r = rig(body, ["a", "b", "c"].map((sid) => ({ sid, lag: 100, jitter: 0 })), 5);
    const low = r.host.spawn("body", { owner: "b", x: 20, y: 0 });
    const top = r.host.spawn("body", { owner: "a", x: 0, y: 0 });
    r.run(1500);
    r.host.set(top, { parent: low.id, x: 0, y: -1 });
    r.client("b").input.set("move", 0.5);
    r.run(600);
    r.client("b").input.set("move", 0);
    r.run(1200);
    for (const sid of ["a", "b"]) Object.assign(r.client(sid), { update: () => undefined });
    r.host.set(low, { hue: 1 });
    r.host.set(top, { parent: null, x: 20, y: 0 });
    r.host.set(low, { parent: top.id, x: 5, y: -1 });
    r.run(3000);
    for (const [e, x, y] of [[top, 20, 0], [low, 25, -1]] as const) {
      const seen = r.client("c").get(e.id);
      assert.ok(seen && seen.parent === e.parent && Math.abs(seen.x - x) < 0.01 && Math.abs(seen.y - y) < 0.01, `it is drawn at ${seen?.x}, ${seen?.y}`);
    }
  });
});

describe("changing what an entity rides on", () => {
  for (const [speed, y] of [[undefined, 40], [40, 40], [40, 0]] as const) {
    it(`cuts to something ${y ? "far" : "near"} ${speed ? "with" : "without"} a speed, and stays put when what it rode on is gone`, () => {
      const d: WorldDef = {
        axes: "xy",
        tick: 60,
        input: { hold: "button" },
        kinds: {
          cart: { awake: true },
          rider: {
            speed,
            step(me, input, w) {
              const [near, far] = w.all("cart");
              if (input.hold && me.parent === null && far) {
                me.parent = far.id;
                me.x = 0;
                me.y = 0;
              } else if (!input.hold && me.parent !== null && near) {
                const at = w.position(me);
                const old = w.get(me.parent);
                me.parent = null;
                me.x = at.x;
                me.y = at.y;
                if (old) w.remove(old);
              }
            },
          },
        },
      };
      const r = rig(d, [{ sid: "a", lag: 100, jitter: 0 }], 5);
      r.host.spawn("cart", { x: -9, y: 0 });
      r.host.spawn("cart", { x: 1.5, y });
      const rider = r.host.spawn("rider", { owner: "a", x: 0, y: 0 });
      const mine = r.client("a");
      r.run(1200);
      const seen = new Set<string>();
      r.lane.frame(() => {
        const e = mine.get(rider.id);
        if (e) seen.add(`${e.x.toFixed(2)},${e.y.toFixed(2)}`);
      });
      r.run(50);
      mine.input.set("hold", true);
      r.run(600);
      mine.input.set("hold", false);
      r.run(600);
      assert.deepEqual([...seen], ["0.00,0.00", `1.50,${y.toFixed(2)}`]);
    });
  }

  for (const [lag, jitter] of [[0, 0], [100, 15], [300, 40]] as const) {
    const start = (moving: boolean) => {
      const ages: number[] = [];
      const r = rig(def(ages), [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 11 + lag);
      const cart = r.host.spawn("cart", { owner: "b", x: 0, y: 0 });
      const rider = r.host.spawn("rider", { owner: "a", x: 1, y: -1 });
      const mine = r.client("a");
      r.run(1500);
      if (moving) r.client("b").input.set("move", 1);
      mine.input.set("hold", true);
      return { r, cart, rider, mine, ages };
    };

    it(`never moves its picture by more than it moved, at ${lag} ms`, () => {
      const { r, rider, mine } = start(true);
      r.run(500 + lag * 2);
      let last = NaN;
      let most = 0;
      r.lane.frame(() => {
        const x = mine.get(rider.id)?.x ?? 0;
        if (Number.isFinite(last)) most = Math.max(most, Math.abs(x - last));
        last = x;
      });
      for (let i = 0; i < 6; i++) {
        mine.input.set("move", i % 3 === 0 ? 1 : 0);
        mine.input.set("hold", i % 2 === 1);
        r.run(330);
      }
      assert.ok(most <= ((SPEED * 2) / 60) * 1.6, `one frame moved it ${most.toFixed(2)}`);
      assert.equal(mine.stats.fixes, 0);
    });

    it(`draws getting on and off something at rest without delay, at ${lag} ms`, () => {
      const walk = (rides: boolean) => {
        const { r, rider, mine } = start(false);
        mine.input.set("hold", false);
        r.run(500 + lag * 2);
        const xs: number[] = [];
        r.lane.frame(() => xs.push(mine.get(rider.id)?.x ?? 0));
        mine.input.set("move", 1);
        for (let i = 0; i < 6; i++) {
          mine.input.set("hold", rides && i % 2 === 1);
          r.run(200);
        }
        return xs;
      };
      const plain = walk(false);
      const off = walk(true).map((x, i) => Math.abs(x - (plain[i] ?? 0)));
      assert.ok(plain.length > 60 && Math.max(...off) < 0.01, `${Math.max(...off).toFixed(3)} off`);
    });

    it(`shows what it rides on where its step reads it, at ${lag} ms`, () => {
      const { r, cart, mine, ages } = start(true);
      r.run(1200 + lag * 2);
      const off: number[] = [];
      for (let i = 0; i < 60; i++) {
        r.run(16.7);
        off.push((ages.at(-1) ?? 0) - (mine.get(cart.id)?.tick ?? 0));
      }
      const mean = off.reduce((a, b) => a + b, 0) / off.length;
      assert.ok(Math.abs(mean) <= 1.5, `${mean.toFixed(1)} ticks off`);
    });
  }
});
