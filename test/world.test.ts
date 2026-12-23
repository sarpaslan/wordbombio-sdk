import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLane, hostWorld, joinWorld, type WorldDef } from "../src/world/index.js";
import { near, rig, walk, walker } from "./world-helpers.js";

describe("world walk", () => {
  for (const lag of [0, 100, 500]) {
    it(`a plain walk is never corrected at ${lag} ms`, () => {
      const r = rig(walker, [
        { sid: "a", lag, jitter: lag ? 100 : 0 },
        { sid: "b", lag, jitter: lag ? 100 : 0 },
      ], 3 + lag);
      r.host.data = { bounds: { r: 40 } };
      const ea = r.host.spawn("runner", { owner: "a", x: 0, z: 0 });
      r.host.spawn("runner", { owner: "b", x: 5, z: 0 });
      r.run(2000);
      const a = r.client("a");
      const b = r.client("b");
      assert.ok(a.ready && b.ready);
      assert.ok(a.mine);
      const moves = [
        { x: 1, y: 0 },
        { x: 0.7, y: 0.7 },
        { x: 0, y: -1 },
        { x: -1, y: 0.3 },
      ];
      for (const m of moves) {
        a.input.set("move", m);
        r.run(700);
        a.input.tap("dash");
        r.run(300);
      }
      a.input.set("move", { x: 0, y: 0 });
      r.run(3000);
      assert.equal(a.stats.fixes, 0);
      assert.equal(a.stats.corrections, 0);
      const host = r.host.get(ea.id);
      assert.ok(host);
      const mine = a.mine;
      assert.ok(mine);
      assert.ok(near(mine.x, host.x, 1e-4), `own ${mine.x} host ${host.x}`);
      assert.ok(near(mine.z, host.z, 1e-4));
      const seen = b.get(ea.id);
      assert.ok(seen);
      assert.ok(near(seen.x, host.x, 0.02), `b sees ${seen.x} host ${host.x}`);
      assert.ok(near(seen.z, host.z, 0.02));
      assert.ok(Math.abs(host.x) > 1);
    });
  }

  it("starts an entity spawned for a synced player where the app put it", () => {
    const r = rig(walker, [{ sid: "a", lag: 200 }], 5);
    r.run(1500);
    const a = r.client("a");
    const e = r.host.spawn("runner", { owner: "a", x: 7, z: 3 });
    r.run(1000);
    assert.ok(near(a.mine?.x ?? 0, 7, 0.01) && near(a.mine?.z ?? 0, 3, 0.01), `mine at ${a.mine?.x},${a.mine?.z}`);
    a.input.set("move", { x: 1, y: 0 });
    r.run(1000);
    a.input.set("move", { x: 0, y: 0 });
    r.run(2000);
    assert.equal(a.stats.corrections, 0);
    assert.ok(near(a.mine?.x ?? 0, r.host.get(e.id)?.x ?? -1, 1e-4));
  });

  it("uploads commands for a kind whose claim would not fit", () => {
    const own: Record<string, "num"> = {};
    for (let i = 0; i < 29; i++) own[`o${i}`] = "num";
    const def: WorldDef = { axes: "xz", input: { move: "stick" }, kinds: { big: { own: { ...own, vx: "num" }, step: (me, input, w) => walk(me, input.move, w.dt) } } };
    const r = rig(def, [{ sid: "a", lag: 100 }], 6);
    const e = r.host.spawn("big", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(1000);
    a.input.set("move", { x: 0, y: 0 });
    r.run(1500);
    assert.ok((r.host.get(e.id)?.x ?? 0) > 3);
    assert.ok(near(a.mine?.x ?? 0, r.host.get(e.id)?.x ?? -1, 1e-4));
  });

  for (const count of [1, 3]) {
    it(`finds and corrects a mismatch in any field of ${count} big entities, moving or standing still`, () => {
      const own: Record<string, "num"> = {};
      for (let i = 0; i < 29; i++) own[`o${i}`] = "num";
      let off: string | null = null;
      const def: WorldDef = {
        axes: "xz",
        input: { move: "stick" },
        kinds: {
          big: {
            own: { ...own, vx: "num" },
            step: (me, input, w) => {
              walk(me, input.move, w.dt);
              if (off && w.app) me[off] = Number(me[off]) + 2;
              if (w.app) off = null;
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a", lag: 100 }], 6);
      const all = Array.from({ length: count }, (_, i) => r.host.spawn("big", { owner: "a", x: i * 4 }));
      r.run(1500);
      const a = r.client("a");
      const kept: unknown = Reflect.get(a, "ents");
      assert.ok(kept instanceof Map);
      for (const still of [false, true]) {
        for (const key of ["x", "o0", "o14", "o28"]) {
          a.input.set("move", { x: 1, y: 0 });
          r.run(600);
          const { fixes } = a.stats;
          off = key;
          r.run(200);
          assert.equal(off, null, "the host went its own way once");
          if (still) a.input.set("move", { x: 0, y: 0 });
          r.run(1300);
          assert.ok(a.stats.fixes > fixes, `${key} was corrected ${still ? "standing" : "moving"}`);
          a.input.set("move", { x: 0, y: 0 });
          r.run(1500);
          for (const e of all) {
            const seen: unknown = Reflect.get(Reflect.get(kept.get(e.id) ?? {}, "me") ?? {}, key);
            assert.ok(near(Number(seen), Number(r.host.get(e.id)?.[key]), 0.05), `${key} is ${String(seen)} on the client, ${String(r.host.get(e.id)?.[key])} in the process, ${still ? "standing" : "moving"}`);
          }
        }
      }
      const { uploads } = a.stats;
      r.run(5000);
      assert.equal(a.stats.uploads, uploads, "and nothing more goes up once it stands");
    });
  }

  it("packs a steady walk whose step reads nothing into one run an upload", () => {
    const r = rig(walker, [{ sid: "a", lag: 100, jitter: 20 }, { sid: "b", lag: 100 }], 11);
    r.host.spawn("runner", { owner: "a" });
    r.host.spawn("runner", { owner: "b", x: 3 });
    r.run(2000);
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.client("b").input.set("move", { x: 0, y: 1 });
    r.run(1000);
    const peer = r.lane.peer("a");
    const up = peer.up;
    const bytes = peer.upBytes;
    r.run(10000);
    const each = (peer.upBytes - bytes) / (peer.up - up);
    assert.ok(each < 16, `${each.toFixed(1)} bytes an upload`);
  });

  it("uploads no more for a thing somebody pushed once it lies still", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      input: { move: "stick" },
      kinds: {
        runner: {
          step(me, input, w) {
            walk(me, input.move, w.dt);
            for (const pot of w.all("pot")) if (Math.abs(pot.x - me.x) < 1 && Math.abs(pot.z - me.z) < 1) pot.x = me.x + 1;
          },
        },
        pot: {},
      },
    };
    const r = rig(def, [{ sid: "a", lag: 100, jitter: 20 }], 11);
    r.host.spawn("runner", { owner: "a" });
    r.host.spawn("pot", { x: 2 });
    r.run(2000);
    const a = r.client("a");
    const peer = r.lane.peer("a");
    const walked = (x: number, z: number): number => {
      a.input.set("move", { x, y: z });
      r.run(500);
      const bytes = peer.upBytes;
      r.run(3000);
      return peer.upBytes - bytes;
    };
    const before = walked(0, 1);
    walked(0, -1);
    a.input.set("move", { x: 1, y: 0 });
    r.run(1500);
    assert.ok(Number(r.host.all("pot")[0]?.x) > 2.5, "it was pushed");
    const after = walked(0, 1);
    assert.ok(after < before * 1.2, `${before} bytes before, ${after} after`);
  });

  it("sends one small frame every 16 seconds and nothing up when idle", () => {
    const r = rig(walker, [{ sid: "a", lag: 100, jitter: 50 }, { sid: "b", lag: 100 }]);
    r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(500);
    a.input.set("move", { x: 0, y: 0 });
    r.run(34000);
    const { up } = r.lane.stats;
    const { frames, bytes } = r.host.stats;
    r.run(160000);
    assert.equal(r.host.stats.frames - frames, 10);
    assert.equal(r.host.stats.bytes - bytes, 40);
    assert.equal(r.lane.stats.up, up);
    assert.equal(r.lane.pending(), 1);
    r.host.leave("a");
    r.host.leave("b");
    r.run(3000);
    assert.equal(r.lane.pending(), 0);
  });

  it("adds a trip with the lag option and still never corrects", () => {
    const lane = createLane({ seed: 9 });
    const box: { host: ReturnType<typeof hostWorld> | null } = { host: null };
    const host = hostWorld(walker, lane.host((sid, data) => box.host?.receive(sid, data)));
    box.host = host;
    const a = joinWorld(walker, lane.client("a"), { lag: 400 });
    lane.attach("a", (d) => a.receive(d));
    host.join("a");
    lane.frame((now) => a.update(now));
    const e = host.spawn("runner", { owner: "a" });
    lane.advance(2000);
    a.input.set("move", { x: 1, y: 0 });
    let movedAt = -1;
    lane.frame((now) => {
      if (movedAt < 0 && (host.get(e.id)?.x ?? 0) > 0) movedAt = now;
    });
    const start = lane.now();
    lane.advance(1000);
    a.input.set("move", { x: 0, y: 0 });
    lane.advance(3000);
    assert.ok(movedAt - start >= 200, `the app saw the move after ${movedAt - start} ms`);
    assert.equal(a.stats.fixes, 0);
    assert.ok(near(a.mine?.x ?? 0, host.get(e.id)?.x ?? -1, 1e-4));
  });
});
