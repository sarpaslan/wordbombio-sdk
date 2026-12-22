import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { MOVER, near, pusher, rig, walk } from "./world-helpers.js";

describe("world held changes", () => {
  for (const lag of [0, 100, 500]) {
    it(`a push nobody contests is never undone at ${lag} ms`, () => {
      const jitter = lag ? 100 : 0;
      const r = rig(pusher, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 11 + lag);
      r.host.spawn("runner", { owner: "a", x: 0, z: 0 });
      const crate = r.host.spawn("crate", { x: 3, z: 0, hp: 5 });
      r.run(2000);
      const a = r.client("a");
      const b = r.client("b");
      const seenA: number[] = [];
      const seenB: number[] = [];
      const stop = r.lane.frame(() => {
        const ca = a.get(crate.id);
        const cb = b.get(crate.id);
        if (ca) seenA.push(ca.x);
        if (cb) seenB.push(cb.x);
      });
      let undone = 0;
      a.on("undo", () => undone++);
      a.input.set("move", { x: 1, y: 0 });
      r.run(1500);
      a.input.set("move", { x: 0, y: 0 });
      r.run(3000);
      stop();
      const host = r.host.get(crate.id);
      assert.ok(host && host.x > 5, `crate at ${host?.x}`);
      assert.equal(a.stats.fixes, 0);
      assert.equal(undone, 0);
      for (let i = 1; i < seenA.length; i++) assert.ok((seenA[i] ?? 0) >= (seenA[i - 1] ?? 0) - 1e-3, `a saw the crate go back at frame ${i}: ${seenA[i - 1]} -> ${seenA[i]}`);
      for (let i = 1; i < seenB.length; i++) assert.ok((seenB[i] ?? 0) >= (seenB[i - 1] ?? 0) - 1e-3, `b saw the crate go back at frame ${i}`);
      assert.ok(near(seenA[seenA.length - 1] ?? 0, host.x, 0.02));
      assert.ok(near(seenB[seenB.length - 1] ?? 0, host.x, 0.02));
    });
  }

  it("stops stepping an own entity that another own entity's step removed, as the app does", () => {
    const def: WorldDef = {
      axes: "xz",
      input: { go: "button" },
      kinds: {
        lead: {
          step(me, input, w) {
            if (input.go === true && me.x >= 3) for (const t of w.all("tail")) w.remove(t);
          },
        },
        tail: {
          step(_me, input, w) {
            if (input.go === true) for (const l of w.all("lead")) l.x = l.x + 1;
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 100 }], 31);
    const lead = r.host.spawn("lead", { owner: "a" });
    const tail = r.host.spawn("tail", { owner: "a" });
    r.run(2000);
    const a = r.client("a");
    a.input.set("go", true);
    r.run(1000);
    a.input.set("go", false);
    r.run(3000);
    assert.equal(r.host.get(tail.id), null);
    assert.equal(r.host.get(lead.id)?.x, 3);
    assert.equal(a.get(tail.id), null);
    assert.equal(a.stats.fixes, 0);
    assert.ok(near(a.get(lead.id)?.x ?? 0, 3, 1e-3), `client at ${a.get(lead.id)?.x}`);
  });

  it("two players pushing one crate agree on the app's answer", () => {
    const r = rig(pusher, [{ sid: "a", lag: 300, jitter: 100 }, { sid: "b", lag: 300, jitter: 100 }], 21);
    r.host.spawn("runner", { owner: "a", x: 0, z: 0.1 });
    r.host.spawn("runner", { owner: "b", x: 6, z: -0.1 });
    const crate = r.host.spawn("crate", { x: 3, z: 0 });
    r.run(2000);
    const a = r.client("a");
    const b = r.client("b");
    let jumpA = 0;
    let last: number | null = null;
    r.lane.frame(() => {
      const ca = a.get(crate.id);
      if (ca && last !== null) jumpA = Math.max(jumpA, Math.abs(ca.x - last));
      if (ca) last = ca.x;
    });
    a.input.set("move", { x: 1, y: 0 });
    b.input.set("move", { x: -1, y: 0 });
    r.run(2500);
    a.input.set("move", { x: 0, y: 0 });
    b.input.set("move", { x: 0, y: 0 });
    r.run(4000);
    const host = r.host.get(crate.id);
    assert.ok(host);
    const ca = a.get(crate.id);
    const cb = b.get(crate.id);
    assert.ok(ca && cb);
    assert.ok(near(ca.x, host.x, 0.02) && near(ca.z, host.z, 0.02), `a ${ca.x},${ca.z} host ${host.x},${host.z}`);
    assert.ok(near(cb.x, host.x, 0.02) && near(cb.z, host.z, 0.02), `b ${cb.x},${cb.z} host ${host.x},${host.z}`);
    const ma = a.mine;
    const ha = r.host.all("runner").find((e) => e.owner === "a");
    assert.ok(ma && ha && near(ma.x, ha.x, 1e-3) && near(ma.z, ha.z, 1e-3));
    assert.ok(jumpA < 1, `a's crate jumped ${jumpA} in one frame`);
  });

  for (const lag of [100, 400]) {
    it(`reads an entity a step spawned once, from the tick it was spawned, on both halves at ${lag} ms`, () => {
      const counts = { app: new Map<number, number>(), client: new Map<number, number>() };
      const def: WorldDef = {
        axes: "xz",
        input: { move: "stick", fire: "button" },
        kinds: {
          runner: {
            own: MOVER,
            step(me, input, w) {
              walk(me, input.move, w.dt);
              if (input.fire) w.spawn("ball", { x: me.x });
              let n = 0;
              w.each("ball", () => {
                n++;
              });
              counts[w.app ? "app" : "client"].set(w.tick, n);
            },
          },
          ball: {},
        },
      };
      const r = rig(def, [{ sid: "a", lag, jitter: 50 }], 13 + lag);
      r.host.spawn("runner", { owner: "a" });
      r.run(1500);
      const a = r.client("a");
      a.input.set("move", { x: 1, y: 0 });
      r.run(300);
      a.input.tap("fire");
      r.run(2500);
      let compared = 0;
      for (const [tick, n] of counts.client) {
        const app = counts.app.get(tick);
        if (app === undefined) continue;
        compared++;
        assert.equal(n, app, `tick ${tick}: the client counted ${n} balls, the app ${app}`);
      }
      assert.ok(compared > 60);
      assert.ok(Math.max(...counts.app.values()) === 1);
    });
  }

  const carry: WorldDef = {
    axes: "xy",
    tick: 60,
    rate: 30,
    input: { move: "axis", drop: "button" },
    kinds: {
      dog: {
        speed: 40,
        awake: true,
        step(me, input, w) {
          me.x += Number(input.move ?? 0) * 0.1;
          for (const key of w.all("key")) {
            if (key.parent === me.id && input.drop === true) {
              key.parent = null;
              key.x = me.x;
              key.y = me.y;
            } else if (key.parent === null && input.drop !== true && Math.abs(me.x - key.x) < 0.3) {
              key.parent = me.id;
              key.x = 0;
              key.y = -1.5;
            }
          }
        },
      },
      key: { speed: 40 },
    },
  };

  for (const lag of [0, 80, 300]) {
    it(`shows a thing on its taker at once, and back on the ground, at ${lag} ms`, () => {
      const r = rig(carry, [{ sid: "a", lag, jitter: lag / 5 }, { sid: "b", lag }], 5 + lag);
      const dog = r.host.spawn("dog", { owner: "a", x: 5, y: 10 });
      const key = r.host.spawn("key", { x: 7, y: 10 });
      r.run(1500);
      const a = r.client("a");
      const b = r.client("b");
      let taken = 0;
      let letGo = 0;
      let was: number | null = null;
      const last = new Map<string, { x: number; y: number }>();
      const step = { a: 0, b: 0 };
      let off = 0;
      const stop = r.lane.frame(() => {
        for (const [sid, w] of [["a", a], ["b", b]] as const) {
          const k = w.get(key.id);
          assert.ok(k);
          const before = last.get(sid);
          if (before) step[sid] = Math.max(step[sid], Math.hypot(k.x - before.x, k.y - before.y));
          last.set(sid, { x: k.x, y: k.y });
        }
        const k = a.get(key.id);
        const me = a.get(dog.id);
        assert.ok(k && me);
        if (k.parent !== was) {
          if (k.parent === dog.id) taken++;
          else letGo++;
          was = k.parent;
        }
        if (k.parent === dog.id) off = Math.max(off, Math.abs(k.x - me.x));
      });
      a.input.set("move", 1);
      r.run(1200);
      assert.equal(taken, 1, `on its taker ${taken} times`);
      assert.equal(letGo, 0);
      a.input.set("move", 0);
      r.run(1000);
      const held = a.get(key.id);
      assert.ok(held && near(held.y, 8.5, 0.02), `carried at ${held?.y}`);
      a.input.set("drop", true);
      r.run(2000);
      stop();
      const end = r.host.get(key.id);
      const seen = a.get(key.id);
      assert.ok(end && seen && end.parent === null && seen.parent === null);
      assert.ok(near(seen.x, end.x, 0.02) && near(seen.y, 10, 0.02), `at ${seen.x}, ${seen.y}`);
      assert.equal(taken, 1);
      assert.equal(letGo, 1);
      assert.ok(off < 0.5, `${off.toFixed(2)} away from its taker`);
      assert.ok(step.a < 1, `moved ${step.a.toFixed(2)} in a frame on the taker's screen`);
      assert.ok(step.b < 1, `moved ${step.b.toFixed(2)} in a frame on the other screen`);
      assert.equal(a.stats.fixes, 0);
    });
  }

  it("moves a thing from the loser to the winner when two take it at once", () => {
    for (const lag of [80, 200]) {
      const r = rig(carry, [{ sid: "a", lag }, { sid: "b", lag }], 40 + lag);
      const one = r.host.spawn("dog", { owner: "a", x: 5, y: 10 });
      const two = r.host.spawn("dog", { owner: "b", x: 9, y: 10 });
      const key = r.host.spawn("key", { x: 7, y: 10 });
      r.run(1500);
      let far = 0;
      r.lane.frame(() => {
        for (const sid of ["a", "b"]) {
          const w = r.client(sid);
          const k = w.get(key.id);
          assert.ok(k);
          const holder = k.parent === null ? null : w.get(k.parent);
          if (holder) far = Math.max(far, Math.abs(k.x - holder.x));
          assert.ok(k.x > 4 && k.x < 10 && k.y > 8.3 && k.y < 10.2, `${sid} sees it at ${k.x.toFixed(2)}, ${k.y.toFixed(2)}`);
        }
      });
      r.client("a").input.set("move", 1);
      r.client("b").input.set("move", -1);
      r.run(400);
      r.client("a").input.set("move", 0);
      r.client("b").input.set("move", 0);
      r.run(2000);
      const end = r.host.get(key.id);
      assert.ok(end && (end.parent === one.id || end.parent === two.id));
      for (const sid of ["a", "b"]) {
        const k = r.client(sid).get(key.id);
        assert.equal(k?.parent, end.parent);
        const holder = r.client(sid).get(end.parent ?? 0);
        assert.ok(k && holder && near(k.x, holder.x, 0.02) && near(k.y, 8.5, 0.02));
      }
    }
  });
});
