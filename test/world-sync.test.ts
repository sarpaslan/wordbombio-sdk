import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLane, hostWorld, joinWorld, type HostPort, type WorldDef } from "../src/world/index.js";
import { DOWN_DELTA, DOWN_FIX, DOWN_SYNC, UP_ASK, Writer } from "../src/world/codec.js";
import { makeSpec } from "../src/world/def.js";
import { MOVER, near, pusher, rig, walk, walker, type Rig, type WalkData } from "./world-helpers.js";

describe("world sync", () => {
  it("catches up after lost frames", () => {
    const r = rig(walker, [{ sid: "a", lag: 100, jitter: 50 }, { sid: "b", lag: 200, jitter: 100 }], 31);
    const ea = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    a.input.set("move", { x: 1, y: 0.2 });
    r.run(600);
    r.lane.drop("b", 3);
    r.run(600);
    a.input.set("move", { x: -0.3, y: 1 });
    r.run(800);
    a.input.set("move", { x: 0, y: 0 });
    r.run(3000);
    assert.ok(b.stats.syncs >= 2, `b synced ${b.stats.syncs} times`);
    const host = r.host.get(ea.id);
    const seen = b.get(ea.id);
    assert.ok(host && seen);
    assert.ok(near(seen.x, host.x, 0.02) && near(seen.z, host.z, 0.02));
    assert.equal(a.stats.fixes, 0);
  });

  it("gives a player what they missed in the last frames before a quiet spell, without waking the world", () => {
    let ticks = 0;
    const sleeper = { ...walker, kinds: { ...walker.kinds, crate: { tick: () => void ticks++ } } };
    for (const lost of [2, 3]) {
      const r = rig(sleeper, [{ sid: "a", lag: 100 }, { sid: "b", lag: 100 }], 32);
      r.host.spawn("crate");
      r.run(2000);
      const ran = ticks;
      r.lane.drop("a", lost);
      r.host.spawn("runner", { owner: "a" });
      r.run(4000);
      assert.ok(r.client("a").mine);
      assert.equal(r.client("b").stats.syncs, 1);
      assert.equal(ticks, ran);
    }
  });

  for (const moving of [true, false]) {
    it(`corrects a ${moving ? "moving" : "standing"} player again when the first correction is lost`, () => {
      let eat = false;
      const r = rig(walker, [{ sid: "a", lag: 100 }], 34, undefined, (port) => ({
        ...port,
        send(data, to) {
          if (!eat || data[0] !== DOWN_FIX) return port.send(data, to);
          eat = false;
          return true;
        },
      }));
      const e = r.host.spawn("runner", { owner: "a" });
      r.run(4000);
      const a = r.client("a");
      a.input.set("move", { x: 0, y: moving ? 0.5 : 0 });
      r.run(500);
      eat = true;
      r.host.set(e, { x: 9 });
      r.run(3000);
      assert.ok(near(a.mine?.x ?? 0, 9, 0.01), `at ${a.mine?.x}`);
    });
  }

  it("corrects a player again when the correction and the whole world after it are both lost", () => {
    const r = rig(walker, [{ sid: "a", lag: 100 }], 35);
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(4000);
    const a = r.client("a");
    a.input.set("move", { x: 0, y: 0.5 });
    r.run(500);
    let eat = 0;
    r.host.set(e, { x: 9 });
    r.lane.attach("a", (data) => {
      if (data[0] === DOWN_FIX || data[0] === DOWN_SYNC) if (eat++ < 2) return;
      a.receive(data);
    });
    r.run(200);
    const w = new Writer(16);
    w.u8(UP_ASK);
    w.u32(makeSpec(walker).shape);
    w.u32(0);
    r.host.receive("a", w.finish());
    r.run(4000);
    assert.ok(near(a.mine?.x ?? 0, 9, 0.01), `at ${a.mine?.x}`);
  });

  it("gives the exact state of an own entity spawned as the player's sync goes out", () => {
    const r = rig(walker, [{ sid: "a", lag: 100 }], 33);
    const old = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    r.host.remove(old);
    r.run(1000);
    const a = r.client("a");
    const syncs = a.stats.syncs;
    r.host.zone("a", [1]);
    const e = r.host.spawn("runner", { owner: "a", x: 0.3, vx: 3, dash: 9 });
    r.run(1000);
    assert.equal(a.stats.syncs, syncs + 1);
    a.input.set("move", { x: 0, y: 1 });
    r.run(2000);
    a.input.set("move", { x: 0, y: 0 });
    r.run(2000);
    assert.equal(a.stats.corrections, 0);
    const host = r.host.get(e.id);
    assert.ok(host);
    assert.ok(near(a.get(e.id)?.z ?? 0, host.z, 1e-3), `client ${a.get(e.id)?.z} host ${host.z}`);
  });

  it("gives the exact state of an entity handed to a player as their sync goes out", () => {
    const r = rig(walker, [{ sid: "a", lag: 100 }], 39);
    const e = r.host.spawn("runner", { x: 0.3 });
    r.run(1500);
    const a = r.client("a");
    const syncs = a.stats.syncs;
    r.host.set(e, { vx: 3, dash: 9 });
    r.host.zone("a", [1]);
    r.host.give(e, "a");
    r.run(1000);
    assert.equal(a.stats.syncs, syncs + 1);
    a.input.set("move", { x: 0, y: 1 });
    r.run(2000);
    a.input.set("move", { x: 0, y: 0 });
    r.run(2000);
    assert.equal(a.stats.corrections, 0);
    const host = r.host.get(e.id);
    assert.ok(host);
    const seen = a.get(e.id);
    assert.ok(seen && near(seen.x, host.x, 1e-3) && near(seen.z, host.z, 1e-3), `client ${seen?.x},${seen?.z} host ${host.x},${host.z}`);
  });

  for (const how of ["spawned for", "handed to"]) {
    it(`does not correct a moving entity ${how} an idle player`, () => {
      const r = rig(walker, [{ sid: "a", lag: 100 }], 40);
      const held = how === "handed to" ? r.host.spawn("runner", { x: 0.3 }) : null;
      r.run(1500);
      const a = r.client("a");
      let e = held;
      if (held) {
        r.host.set(held, { vx: 3, dash: 9 });
        r.host.give(held, "a");
      } else e = r.host.spawn("runner", { owner: "a", x: 0.3, vx: 3, dash: 9 });
      r.run(1000);
      a.input.set("move", { x: 0, y: 1 });
      r.run(1000);
      a.input.set("move", { x: 0, y: 0 });
      r.run(1500);
      assert.equal(a.stats.corrections, 0);
      assert.equal(a.stats.fixes, 1);
      const host = e && r.host.get(e.id);
      const seen = e && a.get(e.id);
      assert.ok(host && seen && near(seen.x, host.x, 1e-3) && near(seen.z, host.z, 1e-3), `client ${seen?.x},${seen?.z} host ${host?.x},${host?.z}`);
    });
  }

  it("a late joiner gets the whole world", () => {
    const r = rig(pusher, [{ sid: "a", lag: 100 }], 32);
    r.host.data = { bounds: { r: 30 } };
    r.host.spawn("runner", { owner: "a" });
    const crate = r.host.spawn("crate", { x: 3, z: 0, hp: 9 });
    r.run(1000);
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.run(1500);
    r.client("a").input.set("move", { x: 0, y: 0 });
    r.run(1500);
    const c = r.add({ sid: "c", lag: 300, jitter: 100 });
    r.run(1500);
    assert.ok(c.ready);
    assert.equal(c.entities.length, 2);
    const host = r.host.get(crate.id);
    const seen = c.get(crate.id);
    assert.ok(host && seen);
    assert.ok(near(seen.x, host.x, 0.01));
    assert.equal(seen.fields.hp, 9);
    assert.deepEqual(c.data, { bounds: { r: 30 } });
  });

  it("refuses a sync when the definitions differ", () => {
    const r = rig(walker, [{ sid: "a" }], 33);
    const other: WorldDef = { ...walker, kinds: { ...walker.kinds, extra: { fields: { n: "u8" } } } };
    const errors: Error[] = [];
    const hostErrors: Error[] = [];
    r.host.on("error", (e) => hostErrors.push(e));
    const c = r.add({ sid: "c" }, other);
    c.on("error", (e) => errors.push(e));
    r.run(2500);
    assert.equal(c.ready, false);
    assert.ok(hostErrors.length >= 1);
    assert.ok(r.client("a").ready);
  });

  it("resumes from kept bytes", () => {
    const lane = createLane({ seed: 34 });
    const box: { host: ReturnType<typeof hostWorld> | null } = { host: null };
    const port = lane.host((sid, data) => box.host?.receive(sid, data));
    const first = hostWorld(pusher, port);
    box.host = first;
    first.data = { bounds: { r: 20 } };
    const crate = first.spawn("crate", { x: 4, z: -2, hp: 3 });
    first.spawn("runner", { owner: "a", x: 1 });
    lane.advance(2500);
    assert.ok(lane.kept);
    first.dispose();
    const second = hostWorld(pusher, port);
    box.host = second;
    lane.advance(100);
    const back = second.get(crate.id);
    assert.ok(back);
    assert.equal(back.x, 4);
    assert.equal(back.hp, 3);
    assert.deepEqual(second.data, { bounds: { r: 20 } });
    assert.ok(second.tick >= 1);
    const cp = lane.client("a");
    const cw = joinWorld(pusher, cp);
    lane.attach("a", (d) => cw.receive(d));
    second.join("a");
    lane.frame((now) => cw.update(now));
    lane.advance(1500);
    assert.ok(cw.ready);
    assert.ok(cw.mine);
    assert.equal(cw.get(crate.id)?.x, 4);
  });

  it("a player keeps moving after the app resumes behind their clock", () => {
    const lane = createLane({ seed: 36 });
    const box: { host: ReturnType<typeof hostWorld> | null } = { host: null };
    const port = lane.host((sid, data) => box.host?.receive(sid, data));
    const first = hostWorld(walker, port);
    box.host = first;
    const a = joinWorld(walker, lane.client("a", { lag: 100 }));
    lane.attach("a", (d) => a.receive(d));
    first.join("a");
    lane.frame((now) => a.update(now));
    const e = first.spawn("runner", { owner: "a" });
    lane.advance(1500);
    first.dispose();
    lane.advance(4000);
    const second = hostWorld(walker, port);
    box.host = second;
    second.join("a");
    lane.advance(1500);
    const x0 = second.get(e.id)?.x ?? 0;
    a.input.set("move", { x: 1, y: 0 });
    lane.advance(1000);
    a.input.set("move", { x: 0, y: 0 });
    lane.advance(2000);
    const x = second.get(e.id)?.x ?? 0;
    assert.ok(x > x0 + 3, `the app has it at ${x}`);
    assert.ok(near(a.mine?.x ?? 0, x, 1e-3));
  });

  it("tells a player about a removal whose frame failed to go out", () => {
    const lane = createLane({ seed: 37 });
    const box: { host: ReturnType<typeof hostWorld> | null } = { host: null };
    const inner = lane.host((sid, data) => box.host?.receive(sid, data));
    let down = false;
    const port: HostPort = { ...inner, send: (data, to) => !down && inner.send(data, to) };
    const host = hostWorld(pusher, port);
    box.host = host;
    const a = joinWorld(pusher, lane.client("a"));
    lane.attach("a", (d) => a.receive(d));
    host.join("a");
    lane.frame((now) => a.update(now));
    const crate = host.spawn("crate", { x: 1 });
    lane.advance(1500);
    assert.ok(a.get(crate.id));
    down = true;
    host.remove(crate);
    lane.advance(150);
    down = false;
    lane.advance(1500);
    assert.equal(a.get(crate.id), null);
  });

  it("shows each player only their zones", () => {
    const r = rig(pusher, [{ sid: "a", lag: 50 }, { sid: "b", lag: 50 }], 35);
    r.host.zone("a", [1]);
    r.host.zone("b", [2]);
    const shared = r.host.spawn("crate", { x: 0, z: 5 });
    const one = r.host.spawn("crate", { x: 1, z: 1, zone: 1 });
    const two = r.host.spawn("crate", { x: 2, z: 2, zone: 2 });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    assert.ok(a.get(shared.id) && b.get(shared.id));
    assert.ok(a.get(one.id) && !a.get(two.id));
    assert.ok(b.get(two.id) && !b.get(one.id));
    r.host.zone("b", [1, 2]);
    r.run(500);
    const syncs = r.host.stats.syncs;
    r.host.zone("b", [2, 1]);
    r.run(500);
    assert.equal(r.host.stats.syncs, syncs);
    r.run(1500);
    assert.ok(b.get(one.id) && b.get(two.id));
    r.host.zone("b", []);
    r.run(1500);
    assert.ok(b.get(shared.id) && !b.get(one.id) && !b.get(two.id));
  });

  const hoppers: WorldDef<WalkData> = {
    axes: "xz",
    input: { move: "stick" },
    kinds: {
      hopper: { authority: "player", own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt) },
      marker: { authority: "player", fields: { hp: "u8" } },
    },
  };

  function walksOn(r: Rig<WalkData>, id: number): void {
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(1000);
    a.input.set("move", { x: 0, y: 0 });
    r.run(1000);
    const host = r.host.get(id);
    const mine = a.get(id);
    assert.ok(host && mine);
    assert.ok(host.x > 1, `app x ${host.x}`);
    assert.ok(near(host.x, mine.x, 0.02), `client ${mine.x} app ${host.x}`);
    assert.equal(a.stats.fixes, r.host.stats.fixes);
  }

  it("keeps taking a player's reports while they own an entity outside their zones", () => {
    const r = rig(hoppers, [{ sid: "a", lag: 50 }], 36);
    const seen = r.host.spawn("hopper", { owner: "a" });
    r.run(1500);
    const away = r.host.spawn("hopper", { owner: "a", x: 5, zone: 2 });
    r.run(500);
    assert.equal(r.client("a").get(away.id), null);
    walksOn(r, seen.id);
  });

  it("keeps taking a player's reports after the app sets their entity that has no step", () => {
    const r = rig(hoppers, [{ sid: "a", lag: 50 }], 37);
    const seen = r.host.spawn("hopper", { owner: "a" });
    const mark = r.host.spawn("marker", { owner: "a" });
    r.run(1500);
    r.host.set(mark, { hp: 3 });
    r.run(500);
    assert.equal(r.client("a").get(mark.id)?.fields.hp, 3);
    walksOn(r, seen.id);
  });

  it("holds a fix for an entity whose add rode in a delta refused to that player", () => {
    let down = false;
    const r = rig(hoppers, [{ sid: "a", lag: 50 }, { sid: "b", lag: 50 }], 38, undefined, (inner) => ({
      ...inner,
      send: (data, to) => !(down && data[0] === DOWN_DELTA && to?.includes("a")) && inner.send(data, to),
    }));
    r.host.zone("a", [1]);
    const seen = r.host.spawn("hopper", { owner: "a" });
    r.run(1500);
    const syncs = r.client("a").stats.syncs;
    down = true;
    const late = r.host.spawn("hopper", { owner: "a", x: 3 });
    r.run(60);
    down = false;
    r.run(1000);
    assert.ok(r.client("a").get(late.id));
    walksOn(r, seen.id);
    const host = r.host.get(late.id);
    assert.ok(host && host.x > 4, `app x ${host?.x}`);
    assert.ok(near(r.client("a").get(late.id)?.x ?? 0, host.x, 0.02));
    assert.equal(r.client("a").stats.syncs, syncs + 1);
  });

  it("lets players join, come back and read the level in a world that has run for ten minutes", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 60,
      input: { move: "axis" },
      kinds: {
        runner: {
          step(me, input, w) {
            const x = me.x + (typeof input.move === "number" ? input.move : 0) * 0.1;
            if (w.all("wall").every((e) => x < e.x)) me.x = x;
          },
        },
        wall: {},
      },
    };
    const r = rig(def, [{ sid: "a", lag: 80 }], 40);
    r.host.spawn("wall", { x: 3 });
    r.host.spawn("runner", { owner: "a" });
    r.run(1000);
    r.client("a").input.set("move", 1);
    r.run(200);
    r.client("a").input.set("move", 0);
    r.run(600_000);
    const b = r.add({ sid: "b", lag: 80 });
    r.host.spawn("runner", { owner: "b" });
    r.client("a").link(true);
    r.run(1500);
    for (const c of r.clients.values()) c.input.set("move", 1);
    r.run(2000);
    assert.ok(near(b.mine?.x ?? 0, 3, 0.11), `the player who joined stands at ${b.mine?.x}`);
    assert.ok(near(r.client("a").mine?.x ?? 0, 3, 0.11), `the player who came back stands at ${r.client("a").mine?.x}`);
    assert.equal(b.stats.fixes, 0);
  });
});
