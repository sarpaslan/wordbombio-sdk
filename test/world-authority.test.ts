import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UP_REPORT, Writer } from "../src/world/codec.js";
import { makeSpec } from "../src/world/def.js";
import type { Ent, WorldDef } from "../src/world/index.js";
import { Net } from "./world-net.js";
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

function report(id: number, tick: number, gen: number, x: number, z: number, heard: number): Uint8Array {
  const w = new Writer(32);
  w.u8(2);
  w.u16(tick);
  w.u8(gen);
  w.u8(1);
  w.id(id);
  w.u8(4);
  w.u32(heard);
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
    const made = Math.floor(r.lane.now()) + 1;
    r.run(1500);
    r.host.receive("x", report(e.id, r.host.tick & 0xffff, 0, 0.5, 0, made));
    for (let gen = 0; gen < 4; gen++) r.host.receive("x", report(e.id, r.host.tick & 0xffff, gen, 200, 0, made));
    assert.equal(r.host.get(e.id)?.x, 0.5);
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
    const made = Math.floor(r.lane.now()) + 1;
    r.run(1500);
    for (let gen = 0; gen < 4; gen++) r.host.receive("x", report(e.id, r.host.tick & 0xffff, gen, 1, 0, made));
    assert.equal(r.host.get(e.id)?.x, 1);
    r.run(5000);
    r.host.give(e, "y");
    const given = Math.floor(r.lane.now()) + 1;
    for (let gen = 0; gen < 4; gen++) r.host.receive("y", report(e.id, r.host.tick & 0xffff, gen, 30, 0, given));
    assert.equal(r.host.get(e.id)?.x, 1);
    r.run(500);
    for (let gen = 0; gen < 4; gen++) r.host.receive("y", report(e.id, r.host.tick & 0xffff, gen, 2, 0, given));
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
    r.host.receive("a", report(e.id, r.host.tick & 0xffff, 0, 0, z0 + 4, 0));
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

const far: WorldDef = {
  axes: "xyz",
  tick: 30,
  rate: 15,
  up: 15,
  unit: 1 / 64,
  size: 70_000,
  input: { move: "stick", jump: "button" },
  cues: ["hop"],
  kinds: {
    boat: { fields: { hp: "u8" }, tick: (me, w) => void (me.x = Math.fround(me.x + 2 * w.dt)) },
    hero: {
      authority: "player",
      awake: true,
      speed: 40,
      fields: { hp: "u8", face: "angle" },
      own: { vy: "num", fuel: "num" },
      step(me, input, w) {
        const { move } = input;
        if (typeof move !== "object") return;
        me.x = Number(me.x) + move.x * 6 * w.dt;
        me.z = Number(me.z) + move.y * 6 * w.dt;
        me.fuel = Number(me.fuel) + w.dt;
        if (input.jump && me.y <= 0) {
          me.vy = 8;
          w.cue("hop");
        }
        me.vy = Number(me.vy) - 20 * w.dt;
        me.y = Math.max(0, me.y + me.vy * w.dt);
        if (me.y === 0) me.vy = 0;
        if (me.parent !== null) return;
        w.each("boat", (b) => {
          if (Math.abs(b.x - me.x) > 1 || Math.abs(b.z - me.z) > 1) return;
          me.parent = b.id;
          me.x = me.z = 0;
          return true;
        });
      },
    },
  },
};

const BASE = 60_000;

function walking(seed: number, fault: object = { lag: 150 }) {
  const net = new Net<unknown>(far, { seed, frames: 1000 });
  const a = net.add("a", fault);
  const b = net.add("b", { lag: 80 });
  const hero = net.host?.spawn("hero", { owner: "a", x: BASE, z: BASE, hp: 20 });
  assert.ok(hero);
  net.advance(1500);
  a.world.input.set("move", { x: 1, y: 0 });
  let back = 0;
  let last = BASE;
  const run = (ms: number, act: (i: number) => void = () => {}): void => {
    for (let i = 0; i < ms / 16; i++) {
      act(i);
      net.advance(16);
      const x = a.world.mine?.x ?? last;
      if (x < last) back += last - x;
      last = x;
    }
  };
  const settled = (): number => {
    a.world.input.set("move", { x: 0, y: 0 });
    net.advance(4000);
    const at = net.host?.get(hero.id)?.x ?? 0;
    assert.ok(near(a.world.mine?.x ?? 0, at, 0.02), `page ${a.world.mine?.x} app ${at}`);
    assert.ok(near(b.world.get(hero.id)?.x ?? 0, at, 0.02), `other ${b.world.get(hero.id)?.x} app ${at}`);
    assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
    return at - BASE;
  };
  return { net, a, b, hero, run, settled, back: () => back };
}

describe("world.set on what a player's page runs", () => {
  it("sends only what it names, so a player keeps moving while the app sets a field every tick", () => {
    const { net, a, hero, run, settled, back } = walking(1);
    run(5000, (i) => {
      if (i % 2 === 0) net.host?.set(hero, { hp: i % 200 });
    });
    assert.ok(back() < 0.02, `went back ${back()}`);
    assert.ok(settled() > 28);
    assert.equal(a.world.mine?.fields.hp, hero.hp);
  });

  it("knocks a player without pulling them back, and leaves the rest of their own fields alone", () => {
    const { net, a, hero, run, settled, back } = walking(2);
    run(1000);
    net.host?.set(hero, { vy: 10 });
    let high = 0;
    run(1500, () => (high = Math.max(high, a.world.mine?.y ?? 0)));
    assert.ok(high > 1.5, `rose ${high}`);
    assert.ok(back() < 0.02, `went back ${back()}`);
    settled();
  });

  it("teleports once, also when the frame that says so is lost among others", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { net, a, hero, run, settled } = walking(seed);
      run(500);
      net.setFault("a", { lag: 150, lossDown: 0.7 });
      net.host?.set(hero, { x: BASE + 500 });
      run(300, () => net.host?.set(hero, { hp: (hero.hp ?? 0) === 9 ? 8 : 9 }));
      net.setFault("a", { lag: 150 });
      run(5000);
      const at = settled();
      assert.ok(at > 500 && at < 545, `seed ${seed} ended ${at}`);
      assert.equal(a.world.mine?.fields.hp, hero.hp);
    }
  });

  it("lets a player walk on over a cut, a lost process and a changed zone", () => {
    const cases: ((net: Net<unknown>) => void)[] = [(net) => net.cut("a", 3000), (net) => net.host?.zone("a", [1]), (net) => (net.crash(), void net.at(net.t + 2000, () => net.revive()))];
    for (const act of cases) {
      const { net, run, settled, back } = walking(5);
      run(1000);
      act(net);
      run(6000);
      assert.ok(back() < 0.02, `went back ${back()}`);
      assert.ok(settled() > 25);
    }
  });

  it("isn't told a value arrived by a page that still talks to the lost process", () => {
    for (let seed = 1; seed <= 12; seed++) {
      const { net, a, hero, run, settled } = walking(seed);
      run(1000, (i) => {
        if (i % 10 === 0) net.host?.set(hero, { hp: i });
      });
      net.crash();
      net.advance(1000);
      net.setFault("a", { lag: 150, lossDown: 0.6 });
      net.revive();
      net.host?.set(hero.id, { hp: 77, x: BASE + 300 });
      run(2000);
      net.setFault("a", { lag: 150 });
      run(4000);
      assert.ok(settled() > 300, `seed ${seed}`);
      assert.equal(net.host?.get(hero.id)?.hp, 77);
      assert.equal(a.world.mine?.fields.hp, 77);
    }
  });

  it("holds a page to its speed after a long quiet stand", () => {
    const { net, a, hero } = walking(6);
    a.world.input.set("move", { x: 0, y: 0 });
    net.advance(60_000);
    const x = net.host?.get(hero.id)?.x ?? 0;
    const w = new Writer(32);
    w.u8(UP_REPORT);
    w.u16((net.host?.tick ?? 0) & 0xffff);
    w.u8(0);
    w.u8(1);
    w.id(hero.id);
    w.u8(4);
    w.u32(100);
    w.varint(Math.round((x + 1000) * 64) * 2);
    w.varint(0);
    w.varint(Math.round(BASE * 64) * 2);
    w.u8(3);
    w.u8(20);
    w.u8(0);
    net.host?.receive("a", w.finish());
    assert.equal(net.host?.get(hero.id)?.x, x);
  });

  it("tells limit how long the move took", () => {
    const seen: number[] = [];
    const hero = far.kinds.hero;
    assert.ok(hero);
    const net = new Net<unknown>({ ...far, kinds: { hero: { ...hero, limit: (_prev, _next, _w, seconds) => seen.push(seconds) > 0 } } }, { frames: 1000 });
    const a = net.add("a", { lag: 100 });
    net.host?.spawn("hero", { owner: "a", x: 0, z: 0 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(1000);
    seen.length = 0;
    net.setFault("a", { lag: 100, lossUp: 1 });
    net.advance(600);
    net.setFault("a", { lag: 100 });
    net.advance(300);
    const most = Math.max(...seen);
    assert.ok(most > 0.5 && most < 0.9, `${most}`);
    assert.ok((seen.at(-1) ?? 0) < 0.15);
  });
});

describe("what the app changes without world.set", () => {
  const def: WorldDef = {
    axes: "xz",
    size: 5000,
    input: { move: "stick" },
    kinds: {
      pusher: {
        step(me, _input, w) {
          w.each("drone", (d) => void (d.x = Math.fround(d.x + 0.1)));
          me.z = Math.fround(me.z + w.dt);
        },
      },
      drone: {
        authority: "player",
        awake: true,
        own: { ammo: "num" },
        step(me, input, w) {
          if (typeof input.move === "object") me.x = Math.fround(me.x + input.move.x * 5 * w.dt);
        },
      },
      train: { at: (me, tick) => void (me.x = 100 + tick / 3) },
      rider: {
        authority: "player",
        speed: 40,
        step(me, input, w) {
          if (typeof input.move !== "object" || input.move.x <= 0 || me.parent !== null) return;
          w.each("train", (t) => {
            const at = w.position(me);
            const on = w.position(t);
            me.parent = t.id;
            me.x = at.x - on.x;
            return true;
          });
        },
      },
    },
  };

  it("reaches the page after drive lets go", () => {
    const net = new Net<unknown>(def, { frames: 1000 });
    const a = net.add("a", { lag: 100 });
    const e = net.host?.spawn("drone", { owner: "a" });
    assert.ok(e);
    net.advance(1500);
    net.host?.drive(e, { move: { x: 1, y: 0 } });
    net.advance(1000);
    net.host?.drive(e, null);
    net.advance(1000);
    a.world.input.set("move", { x: -1, y: 0 });
    net.advance(2000);
    a.world.input.release();
    net.advance(2000);
    assert.ok((a.world.mine?.x ?? 0) < 0);
    assert.ok(near(net.host?.get(e.id)?.x ?? 0, a.world.mine?.x ?? 9, 0.02));
  });

  it("takes a player onto something that moves by its clock", () => {
    const net = new Net<unknown>(def, { frames: 1000 });
    const a = net.add("a", { lag: 100 });
    const train = net.host?.spawn("train");
    const e = net.host?.spawn("rider", { owner: "a", x: 700 });
    assert.ok(e && train);
    net.advance(60_000);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(1500);
    a.world.input.release();
    net.advance(1000);
    assert.equal(net.host?.get(e.id)?.parent, train.id);
    assert.equal(a.world.mine?.parent, train.id);
    assert.equal(a.world.stats.fixes, 0);
  });

  it("still arrives after the process that set it is gone", () => {
    const net = new Net<unknown>(def, { frames: 1000 });
    const a = net.add("a", { lag: 100 });
    const e = net.host?.spawn("drone", { owner: "a", ammo: 5 });
    assert.ok(e);
    net.advance(3000);
    net.cut("a", 9000);
    net.host?.set(e, { x: 200, ammo: 50 });
    net.advance(4000);
    net.crash();
    net.advance(500);
    net.revive();
    net.advance(9000);
    assert.ok(near(a.world.mine?.x ?? 0, 200, 0.02), `${a.world.mine?.x}`);
    assert.ok(near(net.host?.get(e.id)?.x ?? 0, 200, 0.02));
  });

  it("still arrives when the process goes down twice before it kept anything", () => {
    for (const up of [500, 1500, 3000]) {
      const net = new Net<unknown>(def, { frames: 1000 });
      const a = net.add("a", { lag: 100 });
      const e = net.host?.spawn("drone", { owner: "a" });
      assert.ok(e);
      net.advance(5000);
      for (const x of [100, 200]) {
        net.crash();
        net.advance(300);
        net.revive();
        const again = net.host?.get(e.id);
        assert.ok(again);
        net.host?.set(again, { x });
        net.advance(x === 100 ? up : 3000);
      }
      assert.ok(near(a.world.mine?.x ?? 0, 200, 0.02), `${up}: ${a.world.mine?.x}`);
      assert.ok(near(net.host?.get(e.id)?.x ?? 0, 200, 0.02));
    }
  });

  it("arrives however often the owner changed while the page was away", () => {
    for (const times of [1, 16, 20, 33, 70, 300]) {
      const net = new Net<unknown>(def, { frames: 1000 });
      const a = net.add("a", { lag: 100 });
      net.add("b", { lag: 100 });
      const e = net.host?.spawn("drone", { owner: "a" });
      assert.ok(e);
      net.advance(2000);
      net.cut("a", 3000);
      for (let i = 0; i < times; i++) {
        net.host?.give(e, "b");
        net.host?.give(e, "a");
      }
      net.host?.set(e, { x: 77 });
      net.advance(6000);
      assert.ok(near(a.world.mine?.x ?? 0, 77, 0.02), `${times}: ${a.world.mine?.x}`);
    }
  });

  it("isn't lost however long the page was away", () => {
    for (let away = 16_600; away < 17_600; away += 100) {
      const net = new Net<unknown>({ ...def, rate: 15 }, { frames: 1000 });
      const a = net.add("a", { lag: 100 });
      const e = net.host?.spawn("drone", { owner: "a" });
      assert.ok(e);
      net.advance(2000);
      net.cut("a", away);
      net.host?.set(e, { x: 200 });
      for (let i = 0; i < away / 33; i++) {
        net.host?.set(e, { ammo: i % 50 });
        net.advance(33);
      }
      net.advance(5000);
      assert.ok(near(a.world.mine?.x ?? 0, 200, 0.02), `away ${away}: ${a.world.mine?.x}`);
    }
  });
});

describe("what a player's page runs", () => {
  it("lets others hear its cues, once, and never takes them back", () => {
    const { net, a, b, run, settled } = walking(7);
    const heard: string[] = [];
    net.host?.on("cue", ({ name, sid }) => heard.push(`app ${name} ${sid}`));
    a.world.on("cue", ({ name, mine }) => heard.push(`a ${name} ${mine}`));
    a.world.on("undo", ({ name }) => heard.push(`undo ${name}`));
    b.world.on("cue", ({ name, mine }) => heard.push(`b ${name} ${mine}`));
    run(500);
    a.world.input.tap("jump");
    run(2000);
    assert.deepEqual(heard, ["a hop true", "app hop a", "b hop false"]);
    settled();
  });

  it("gets on what it walks into, for everyone", () => {
    const { net, a, b, hero, run } = walking(8);
    const boat = net.host?.spawn("boat", { x: BASE + 8, z: BASE });
    assert.ok(boat);
    run(3000);
    a.world.input.set("move", { x: 0, y: 0 });
    run(2500);
    assert.equal(net.host?.get(hero.id)?.parent, boat.id);
    assert.equal(b.world.get(hero.id)?.parent, boat.id);
    assert.ok(near((b.world.get(hero.id)?.x ?? 0) - (b.world.get(boat.id)?.x ?? 0), net.host?.get(hero.id)?.x ?? 0, 0.05));
    net.host?.set(hero, { parent: null, x: BASE - 50 });
    run(2000);
    assert.equal(a.world.mine?.parent, null);
    assert.ok(near(a.world.mine?.x ?? 0, BASE - 50, 0.02));
    assert.equal(b.world.get(hero.id)?.parent, null);
  });

  it("agrees everywhere after 32 players had a bad time", () => {
    for (let seed = 1; seed <= 3; seed++) {
      const net = new Net<unknown>(far, { seed, frames: 10_000 });
      const sids = Array.from({ length: 32 }, (_, i) => `p${i}`);
      const spawn = (sid: string, i: number): void => void net.host?.spawn("hero", { owner: sid, x: BASE + i * 40, z: BASE - i * 40, hp: 5 });
      sids.forEach((sid, i) => {
        net.add(sid, { lag: 20 + net.random() * 300, jitter: net.random() * 80, lossDown: 0.02, lossUp: 0.02 });
        spawn(sid, i);
      });
      net.advance(2000);
      const pick = (): string => sids[Math.floor(net.random() * sids.length)] ?? "p0";
      const heroes = (): Ent[] => [...(net.host?.all("hero") ?? [])];
      for (let i = 0; i < 400; i++) {
        const sid = pick();
        const roll = net.random();
        const hero = heroes()[Math.floor(net.random() * 32)];
        if (roll < 0.4) net.peers.get(sid)?.world.input.set("move", { x: net.random() * 2 - 1, y: net.random() * 2 - 1 });
        else if (roll < 0.55 && hero) net.host?.set(hero, { hp: Math.floor(net.random() * 100) });
        else if (roll < 0.62 && hero) net.host?.set(hero, { x: BASE + net.random() * 5000, z: BASE, vy: 0 });
        else if (roll < 0.66 && hero) net.host?.set(hero, { vy: 9 });
        else if (roll < 0.69 && hero) net.host?.give(hero, sid);
        else if (roll < 0.72) net.cut(sid, 500 + net.random() * 2500);
        else if (roll < 0.75) net.background(sid, 3000, net.random() < 0.5 ? 1000 : 0);
        else if (roll < 0.76 && net.hostUp) {
          net.crash();
          net.at(net.t + 800, () => net.revive());
        }
        net.advance(40);
      }
      for (const sid of sids) net.setFault(sid, { lag: 60 });
      net.advance(4000);
      for (const p of net.peers.values()) p.world.input.release();
      net.advance(12_000);
      const late = net.add("late", { lag: 60 });
      net.advance(2000);
      assert.equal(heroes().length, 32);
      for (const e of heroes()) for (const peer of [...net.peers.values(), late]) {
        const seen = peer.world.get(e.id);
        const where = `seed ${seed} ${e.id} of ${e.owner} on ${peer.sid}`;
        assert.ok(seen, where);
        for (const d of ["x", "y", "z"] as const) assert.ok(near(seen[d], e[d], 0.05), `${where}: ${d} ${seen[d]} app ${e[d]}`);
        assert.equal(seen.fields.hp, e.hp, where);
      }
      assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
    }
  });
});

describe("a player the app moves", () => {
  const field = (authority: "app" | "player"): WorldDef => ({
    axes: "xz",
    size: 70_000,
    rate: 15,
    input: { move: "stick" },
    kinds: {
      hero: {
        authority,
        awake: true,
        speed: 40,
        fields: { hp: "u8" },
        step(me, input, w) {
          if (typeof input.move === "object") me.x = Number(me.x) + input.move.x * 6 * w.dt;
        },
      },
    },
  });

  it("stays moved whatever their page had already sent, hears of it, and goes on from there", () => {
    for (const authority of ["player", "app"] as const) {
      for (const lag of [0, 75, 200]) {
        for (let seed = 1; seed <= 6; seed++) {
          const net = new Net<unknown>(field(authority), { seed, frames: 1000 });
          const a = net.add("a", { lag, jitter: lag / 5, lossDown: 0.15, lossUp: 0.15 });
          const hero = net.host?.spawn("hero", { owner: "a", hp: 9 });
          assert.ok(hero);
          for (let ms = 0; ms < 20_000 && (ms < 3000 || !a.world.mine); ms += 100) net.advance(100);
          a.world.input.set("move", { x: 1, y: 0 });
          let heard = 0;
          a.world.on("moved", (m) => {
            assert.equal(m.entity, a.world.mine);
            heard = m.x;
          });
          const where = `${authority}, ${lag} ms, seed ${seed}`;
          for (let k = 1; k <= 4; k++) {
            net.advance(600);
            if (seed % 2) net.cut("a", 700);
            if (seed % 2) net.advance(700);
            net.host?.set(hero, { x: k * 1000 + 500 });
            net.advance(16 * (seed % 5));
            net.host?.set(hero, { x: k * 1000 });
            for (let ms = 0; heard < k * 1000 || heard > k * 1000 + 400; ms += 16) {
              assert.ok(ms < 20_000, `${where}: never heard of move ${k}`);
              net.advance(16);
              const x = net.host?.get(hero.id)?.x ?? 0;
              assert.ok(x >= k * 1000 && x < k * 1000 + 400, `${where}: the app has ${x} after move ${k}`);
            }
            assert.ok((a.world.mine?.x ?? 0) >= k * 1000, where);
          }
          net.setFault("a", { lag });
          a.world.input.set("move", { x: 0, y: 0 });
          net.advance(5000);
          assert.ok(near(a.world.mine?.x ?? 0, net.host?.get(hero.id)?.x ?? 1, 0.05), where);
          assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
        }
      }
    }
  });

  it("hears of a move once, before the next step, and arrives when what says so is lost twice", () => {
    for (const authority of ["player", "app"] as const) {
      for (const lose of [0, 2]) {
        const net = new Net<unknown>(field(authority), { frames: 1000 });
        const a = net.add("a", { lag: 60 });
        const hero = net.host?.spawn("hero", { owner: "a", hp: 9 });
        assert.ok(hero);
        net.advance(4000);
        const heard: number[][] = [];
        a.world.on("moved", ({ entity, x }) => heard.push([entity.x, x]));
        net.host?.set(hero, { x: 50 });
        for (let i = 0; i < lose; i++) {
          net.setFault("a", { lag: 60, lossDown: 1 });
          net.advance(i ? 2500 : 200);
          net.setFault("a", { lag: 60 });
          net.advance(i ? 0 : 1000);
        }
        net.advance(12_000);
        assert.deepEqual(heard, [[0, 50]], authority);
        assert.ok(near(a.world.mine?.x ?? 0, 50, 0.01));
        const before = net.host?.stats.fixes ?? 0;
        net.advance(60_000);
        assert.equal(net.host?.stats.fixes, before, "nothing repeats once it arrived");
      }
    }
  });

  it("hears where it is in the world when it's put on something, also on what came with the move", () => {
    const boats = field("player");
    const ride: WorldDef = { ...boats, kinds: { ...boats.kinds, boat: { fields: {} }, moon: { fields: { r: "u8" }, at: (me, tick) => void (me.x = 700 + Number(me.r) + tick * 0) } } };
    for (const lag of [0, 200]) {
      for (const [kind, x] of [["boat", 500], ["moon", 709]] as const) {
        for (const wait of [0, 100, 2000]) {
          const net = new Net<unknown>(ride, { frames: 1000 });
          const a = net.add("a", { lag });
          const hero = net.host?.spawn("hero", { owner: "a", hp: 9 });
          assert.ok(hero);
          net.advance(4000);
          const heard: number[] = [];
          a.world.on("moved", (m) => heard.push(m.x));
          const boat = net.host?.spawn(kind, kind === "boat" ? { x: 500 } : { r: 9 });
          assert.ok(boat);
          net.advance(wait);
          net.host?.set(hero, { parent: boat.id, x: 1 });
          net.advance(2000);
          assert.deepEqual(heard, [x + 1], `${kind}, ${lag} ms, spawned ${wait} ms before`);
        }
      }
    }
  });

  it("stays where it is on every screen when it's put on something made at the same moment", () => {
    for (const authority of ["player", "app"] as const) {
      const base = field(authority);
      const ride: WorldDef = { ...base, kinds: { ...base.kinds, raft: { fields: {} } } };
      for (const lag of [0, 60, 150]) {
        for (let phase = 0; phase < 70; phase += 14) {
          const net = new Net<unknown>(ride, { frames: 1000, seed: phase + 1 });
          net.add("a", { lag, jitter: 6 });
          net.add("b", { lag, jitter: 6 });
          const hero = net.host?.spawn("hero", { owner: "a", x: 501, z: 302, hp: 9 });
          assert.ok(hero);
          net.advance(3000 + phase);
          const raft = net.host?.spawn("raft", { x: 500, z: 300 });
          net.host?.set(hero, { parent: raft?.id ?? null, x: 1, z: 2 });
          for (let i = 0; i < 60; i++) {
            net.advance(16);
            for (const sid of ["a", "b"]) {
              const e = net.peer(sid).world.get(hero.id);
              assert.ok(e && near(e.x, 501, 0.1) && near(e.z, 302, 0.1), `${authority}, ${lag} ms: ${sid} sees ${e?.x}, ${e?.z}`);
            }
          }
        }
      }
    }
  });

  it("shows a new hero in its place when something made just before it is put on it in the same tick", () => {
    for (const authority of ["player", "app"] as const) {
      const base = field(authority);
      const carry: WorldDef = { ...base, kinds: { bag: { fields: { wood: "int" } }, ...base.kinds } };
      for (const lag of [0, 60, 150]) {
        for (let phase = 0; phase < 70; phase += 14) {
          const net = new Net<unknown>(carry, { frames: 1000, seed: phase + 1 });
          const a = net.add("a", { lag, jitter: 6 });
          net.add("b", { lag, jitter: 6 });
          let moved = 0;
          a.world.on("moved", () => moved++);
          net.advance(3000 + phase);
          const bag = net.host?.spawn("bag", { x: 0, z: 0, wood: 5 });
          const hero = net.host?.spawn("hero", { owner: "a", x: 501, z: 302, hp: 9 });
          assert.ok(bag && hero);
          net.host?.set(bag, { parent: hero.id, x: 1, z: 2 });
          for (let i = 0; i < 60; i++) {
            net.advance(16);
            for (const sid of ["a", "b"]) {
              for (const [id, x, z] of [[hero.id, 501, 302], [bag.id, 502, 304]] as const) {
                const e = net.peer(sid).world.get(id);
                if (e) assert.ok(near(e.x, x, 0.1) && near(e.z, z, 0.1), `${authority}, ${lag} ms: ${sid} sees ${e.kind} at ${e.x}, ${e.z}`);
              }
            }
          }
          assert.equal(moved, 0, `${authority}, ${lag} ms`);
        }
      }
    }
  });
});
