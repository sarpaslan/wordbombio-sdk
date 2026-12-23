import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UP_REPORT, Writer } from "../src/world/codec.js";
import { makeSpec } from "../src/world/def.js";
import type { WorldDef } from "../src/world/index.js";
import { MOVER, near, rig, walk, walker, type WalkData } from "./world-helpers.js";

const free: WorldDef<WalkData> = {
  axes: "xz",
  input: { move: "stick" },
  kinds: {
    hopper: {
      authority: "player",
      speed: 8,
      own: MOVER,
      step(me, input, w) {
        walk(me, input.move, w.dt, { speed: 6.4 });
        const r = w.data?.bounds?.r;
        const d = Math.sqrt(me.x * me.x + me.z * me.z);
        if (r && d > r) {
          me.x = Math.fround((me.x / d) * r);
          me.z = Math.fround((me.z / d) * r);
        }
      },
      limit(prev, next, w) {
        const r = w.data?.bounds?.r ?? Infinity;
        const dx = next.x - prev.x;
        const dz = next.z - prev.z;
        return next.x * next.x + next.z * next.z <= r * r + 1e-6 && dx * dx + dz * dz <= 1;
      },
    },
  },
};

function report(id: number, tick: number, gen: number, x: number, z: number): Uint8Array {
  const w = new Writer(32);
  w.u8(2);
  w.u16(tick);
  w.u8(gen);
  w.u8(1);
  w.id(id);
  w.i16(Math.round(x * 128));
  w.i16(Math.round(z * 128));
  return w.finish();
}

function ask(def: WorldDef<WalkData>): Uint8Array {
  const spec = makeSpec(def);
  const w = new Writer(16);
  w.u8(3);
  w.u32(spec.shape);
  w.u32(spec.source);
  return w.finish();
}

function command(tick: number, seen: number, back: number, stick: readonly [number, number]): Uint8Array {
  const w = new Writer(32);
  w.u8(1);
  w.u16(tick);
  w.u8(0);
  w.u16(seen);
  w.u8(back);
  w.u8(1);
  w.u8(1);
  w.u8(stick[0]);
  w.u8(stick[1]);
  return w.finish();
}

describe("world cheats", () => {
  it("holds a player's first report to the kind's speed too", () => {
    const def: WorldDef<WalkData> = {
      axes: "xz",
      input: { move: "stick" },
      kinds: { hopper: { authority: "player", speed: 8, own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt) } },
    };
    const r = rig(def, [{ sid: "b", lag: 100 }], 44);
    r.host.join("x");
    r.host.receive("x", ask(def));
    r.run(500);
    const e = r.host.spawn("hopper", { owner: "x" });
    r.run(1500);
    for (let gen = 0; gen < 4; gen++) r.host.receive("x", report(e.id, r.host.tick & 0xffff, gen, 200, 0));
    assert.equal(r.host.get(e.id)?.x, 0);
  });

  it("counts a new owner's speed allowance from the hand-off, not the last owner's report", () => {
    const def: WorldDef<WalkData> = {
      axes: "xz",
      input: { move: "stick" },
      kinds: { hopper: { authority: "player", speed: 8, own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt) } },
    };
    const r = rig(def, [{ sid: "b", lag: 100 }], 46);
    for (const sid of ["x", "y"]) {
      r.host.join(sid);
      r.host.receive(sid, ask(def));
    }
    r.run(500);
    const e = r.host.spawn("hopper", { owner: "x" });
    r.run(1500);
    for (let gen = 0; gen < 4; gen++) r.host.receive("x", report(e.id, r.host.tick & 0xffff, gen, 1, 0));
    assert.equal(r.host.get(e.id)?.x, 1);
    r.run(5000);
    r.host.give(e, "y");
    for (let gen = 0; gen < 4; gen++) r.host.receive("y", report(e.id, r.host.tick & 0xffff, gen, 30, 0));
    assert.equal(r.host.get(e.id)?.x, 1);
    r.run(500);
    for (let gen = 0; gen < 4; gen++) r.host.receive("y", report(e.id, r.host.tick & 0xffff, gen, 2, 0));
    assert.equal(r.host.get(e.id)?.x, 2);
  });

  it("reads other entities no further back than commands may be late", () => {
    const def: WorldDef<WalkData> = {
      axes: "xz",
      input: { move: "stick" },
      kinds: {
        runner: {
          own: MOVER,
          step(me, input, w) {
            const s = input.move;
            if (typeof s !== "object" || s.x <= 0) return;
            w.each("door", (d) => {
              if (d.x > 5) me.z = me.z + 1;
            });
          },
        },
        door: {},
      },
    };
    const r = rig(def, [{ sid: "a" }], 45);
    const runner = r.host.spawn("runner", { owner: "a" });
    const door = r.host.spawn("door", { x: 10 });
    r.run(1000);
    const open = r.host.tick;
    r.run(1000);
    r.host.set(door, { x: 0 });
    r.run(6000);
    r.host.receive("a", command(r.host.tick & 0xffff, open & 0xffff, 0, [127, 0]));
    r.host.receive("a", command((r.host.tick + 1) & 0xffff, r.host.tick & 0xffff, 255, [127, 0]));
    assert.equal(r.host.get(runner.id)?.z, 0);
  });
});

describe("world player authority", () => {
  it("reports a stop again when the last report is lost", () => {
    const r = rig(free, [{ sid: "a", lag: 100 }], 4);
    const e = r.host.spawn("hopper", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(1000);
    a.input.set("move", { x: 0, y: 0 });
    const receive = r.host.receive.bind(r.host);
    r.host.receive = (sid, data) => {
      if (new Uint8Array(data)[0] !== UP_REPORT) receive(sid, data);
    };
    r.run(900);
    r.host.receive = receive;
    r.run(1500);
    assert.ok(near(e.x, a.mine?.x ?? 0, 0.02), `page ${a.mine?.x} app ${e.x}`);
  });

  it("takes back a change the app never made, also when it corrects a player run entity meanwhile", () => {
    const def: WorldDef = {
      input: { hit: "button" },
      kinds: {
        runner: {
          step(me, input, w) {
            if (input.hit && !w.app) for (const c of w.all("crate")) c.hp = Number(c.hp) + 1;
          },
        },
        drone: { authority: "player", step: () => undefined },
        crate: { fields: { hp: "u8" } },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 80 }], 5);
    r.host.spawn("runner", { owner: "a" });
    const drone = r.host.spawn("drone", { owner: "a" });
    const crate = r.host.spawn("crate");
    r.run(3000);
    const a = r.client("a");
    a.input.set("hit", true);
    r.run(100);
    a.input.set("hit", false);
    r.host.set(drone, { x: 5 });
    r.run(6000);
    assert.equal(a.get(crate.id)?.fields.hp, 0);
  });

  it("keeps where a player's own page puts one entity while the app corrects another of theirs", () => {
    const pair: WorldDef = {
      input: { move: "axis" },
      kinds: {
        runner: { step: () => undefined },
        drone: {
          authority: "player",
          step(me, input, w) {
            me.x += Number(input.move) * 5 * w.dt;
          },
        },
      },
    };
    const r = rig(pair, [{ sid: "a", lag: 200 }], 3);
    const runner = r.host.spawn("runner", { owner: "a" });
    const drone = r.host.spawn("drone", { owner: "a" });
    r.run(2000);
    const a = r.client("a");
    a.input.set("move", 1);
    r.run(1000);
    a.input.set("move", 0);
    r.run(20);
    r.host.set(runner, { x: 9 });
    r.run(4000);
    assert.ok(near(drone.x, a.get(drone.id)?.x ?? 0, 0.02), `page ${a.get(drone.id)?.x} app ${drone.x}`);
  });

  it("keeps reports inside the limits and runs no step", () => {
    const r = rig(free, [{ sid: "a", lag: 200, jitter: 80 }, { sid: "b", lag: 100 }], 41);
    r.host.data = { bounds: { r: 20 } };
    const e = r.host.spawn("hopper", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    a.input.set("move", { x: 1, y: 0 });
    r.run(1500);
    a.input.set("move", { x: 0, y: 0 });
    r.run(2000);
    assert.equal(a.stats.fixes, 0);
    assert.equal(r.host.stats.commands, 0);
    const host = r.host.get(e.id);
    assert.ok(host && host.x > 5);
    assert.ok(near(host.x, a.mine?.x ?? 0, 0.01));
    assert.ok(near(b.get(e.id)?.x ?? 0, host.x, 0.02));
  });

  it("refuses a teleport and a step out of bounds", () => {
    const r = rig(free, [{ sid: "a", lag: 100 }], 42);
    r.host.data = { bounds: { r: 6 } };
    const e = r.host.spawn("hopper", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 0, y: 1 });
    r.run(500);
    a.input.set("move", { x: 0, y: 0 });
    r.run(1500);
    const before = r.host.get(e.id);
    assert.ok(before);
    const z0 = before.z;
    r.host.receive("a", report(e.id, r.host.tick & 0xffff, 0, 0, z0 + 4));
    assert.equal(r.host.get(e.id)?.z, z0);
    r.run(1500);
    assert.ok(a.stats.fixes >= 1);
    assert.ok(near(a.mine?.z ?? 0, z0, 0.01));
    a.input.set("move", { x: 0, y: 1 });
    r.run(2500);
    a.input.set("move", { x: 0, y: 0 });
    r.run(1500);
    const host = r.host.get(e.id);
    assert.ok(host);
    assert.ok(Math.hypot(host.x, host.z) <= 6 + 1e-3, `host at ${host.z}`);
    assert.ok(near(a.mine?.z ?? 0, host.z, 0.02), `client ${a.mine?.z} host ${host.z}`);
  });

  it("steps a silent mover to rest and fixes it when heard again", () => {
    const r = rig(
      {
        axes: "xz",
        input: { move: "stick" },
        kinds: { runner: { own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt) } },
      },
      [{ sid: "a", lag: 100 }],
      43,
    );
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(600);
    r.lane.link("a", { lag: 4000 });
    r.run(2500);
    assert.ok(r.host.stats.stalls >= 1);
    const stopped = r.host.get(e.id);
    assert.ok(stopped && stopped.vx === 0);
    r.lane.link("a", { lag: 100 });
    a.input.set("move", { x: 0, y: 0 });
    r.run(6000);
    const host = r.host.get(e.id);
    assert.ok(host);
    assert.ok(a.stats.fixes >= 1);
    assert.ok(near(a.mine?.x ?? 0, host.x, 1e-3), `client ${a.mine?.x} host ${host.x}`);
  });

  it("doesn't take its own process standing still for players gone silent", () => {
    let stuck = -1;
    const timers: (() => void)[] = [];
    const frames: (() => void)[] = [];
    const r = rig(walker, [{ sid: "a", lag: 100 }, { sid: "b", lag: 60 }], 47, undefined, (port) => ({
      ...port,
      wait: (ms, run) => port.wait?.(ms, () => (port.now() < stuck ? timers.push(run) : run())) ?? (() => {}),
    }));
    const receive = r.host.receive.bind(r.host);
    r.host.receive = (sid, data) => (r.lane.now() < stuck ? frames.push(() => receive(sid, data)) : receive(sid, data));
    for (const owner of ["a", "b"]) r.host.spawn("runner", { owner });
    r.run(1500);
    for (const c of r.clients.values()) c.input.set("move", { x: 1, y: 0 });
    r.run(1000);
    const fixes = r.host.stats.fixes;
    stuck = r.lane.now() + 1300;
    r.run(1300);
    for (const run of [...timers, ...frames]) run();
    r.run(1500);
    assert.equal(r.host.stats.stalls, 0);
    assert.equal(r.host.stats.fixes, fixes);
  });
});
