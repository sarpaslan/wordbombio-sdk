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
});
