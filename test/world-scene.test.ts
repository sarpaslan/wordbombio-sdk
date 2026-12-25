import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { MOVER, near, rig, walk, walker, type WalkData } from "./world-helpers.js";

describe("world scene", () => {
  it("never moves or corrects a player whose entity another player's step only reads", () => {
    const looker: WorldDef = {
      input: { move: "stick" },
      kinds: {
        runner: {
          own: { near: "u8", ...MOVER },
          step(me, input, w) {
            let near = 0;
            for (const o of w.all("runner")) if (o.id !== me.id && Math.hypot(me.x - o.x, me.y - o.y, me.z - o.z) < 50) near++;
            me.near = near;
            walk(me, input.move, w.dt, { speed: 6 });
          },
        },
      },
    };
    const r = rig(looker, [{ sid: "a", lag: 240, jitter: 60 }, { sid: "b", lag: 120, jitter: 40 }], 56);
    const ea = r.host.spawn("runner", { owner: "a" });
    r.host.spawn("runner", { owner: "b", x: 3 });
    r.run(1500);
    const f0 = r.client("a").stats.fixes;
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.client("b").input.set("move", { x: 0, y: 1 });
    let last = -Infinity;
    for (let i = 0; i < 30; i++) {
      r.run(100);
      const x = r.host.get(ea.id)?.x ?? 0;
      assert.ok(x >= last - 1e-6, `a went back from ${last} to ${x}`);
      last = x;
    }
    assert.equal(r.client("a").stats.fixes, f0);
  });

  it("keeps full speed when frames come slowly", () => {
    const fast: WorldDef = {
      tick: 60,
      input: { move: "stick" },
      kinds: { runner: { own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt, { speed: 6 }) } },
    };
    const r = rig(fast, [{ sid: "a" }], 54);
    const e = r.host.spawn("runner", { owner: "a" });
    r.lane.advance(1000, 100);
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.lane.advance(2000, 100);
    const mine = r.client("a").mine;
    assert.ok(mine && mine.x > 10, `walked ${mine?.x} in 2 s at 10 frames a second`);
    assert.ok((r.host.get(e.id)?.x ?? 0) > 9);
  });

  it("keeps ticking at rates that don't divide a second", () => {
    for (const tick of [60, 45, 35]) {
      let runs = 0;
      const def: WorldDef = {
        axes: "xy",
        tick,
        kinds: {
          faller: {
            own: { vy: "num" },
            tick(me) {
              runs++;
              if (me.y < 50) me.y += 0.25;
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a" }], 53);
      r.host.spawn("faller", {});
      r.run(1000);
      assert.ok(runs >= tick - 2 && runs <= tick + 2, `${tick} a second ran ${runs} ticks`);
    }
  });

  it("plays cues at once for the actor, on time for others, and undoes what the app did not make", () => {
    const def: WorldDef<WalkData> = {
      ...walker,
      kinds: {
        runner: {
          own: { vx: "num", vz: "num", dash: "u8" },
          step(me, input, w) {
            const before = me.dash;
            walk(me, input.move, w.dt, { dash: input.dash === true });
            if (typeof before === "number" && typeof me.dash === "number" && me.dash > before) w.cue("dash");
            if (!w.app && input.dash === true) w.cue("bump");
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 400, jitter: 50 }, { sid: "b", lag: 200 }], 52);
    r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    const log: string[] = [];
    let at = 0;
    r.lane.frame((now) => {
      at = now;
    });
    a.on("cue", (c) => log.push(`a:${c.name}:${c.mine}:${at}`));
    a.on("undo", (c) => log.push(`a:undo:${c.name}:${at}`));
    b.on("cue", (c) => log.push(`b:${c.name}:${c.mine}:${at}`));
    r.host.on("cue", (c) => log.push(`host:${c.name}:${c.sid}`));
    a.input.set("move", { x: 1, y: 0 });
    r.run(300);
    const pressed = r.lane.now();
    a.input.tap("dash");
    r.run(2500);
    const first = log.find((l) => l.startsWith("a:dash"));
    assert.ok(first, log.join(" "));
    assert.ok(Number(first.split(":")[3]) - pressed <= 50);
    assert.ok(log.includes("host:dash:a"));
    const remote = log.find((l) => l.startsWith("b:dash:false"));
    assert.ok(remote, log.join(" "));
    assert.ok(Number(remote.split(":")[3]) - pressed > 300);
    assert.ok(log.some((l) => l.startsWith("a:bump")));
    assert.ok(log.some((l) => l.startsWith("a:undo:bump")));
    assert.ok(!log.some((l) => l.startsWith("a:undo:dash")));
    assert.ok(!log.some((l) => l.startsWith("b:bump")));
  });

  it("keeps a rider rigid on a computed platform on every screen", () => {
    const def: WorldDef = {
      input: { move: "stick" },
      kinds: {
        platform: {
          fields: { ox: "num" },
          at(me, tick, w) {
            me.x = (typeof me.ox === "number" ? me.ox : 0) + w.kit.sin(tick * 0.05) * 3;
          },
        },
        runner: { own: MOVER, step: (me, input, w) => walk(me, input.move, w.dt) },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 300, jitter: 80 }, { sid: "b", lag: 300, jitter: 80 }], 53);
    const plat = r.host.spawn("platform", { ox: 2 });
    r.host.spawn("runner", { owner: "a", parent: plat.id, x: 0.5 });
    r.run(2000);
    const a = r.client("a");
    const b = r.client("b");
    let worst = 0;
    let movedPlatform = 0;
    let lastP: number | null = null;
    r.lane.frame(() => {
      const pa = a.get(plat.id);
      const ma = a.mine;
      const pb = b.get(plat.id);
      const mb = b.entities.find((e) => e.kind === "runner");
      if (!pa || !ma || !pb || !mb) return;
      worst = Math.max(worst, Math.abs(ma.x - pa.x - 0.5), Math.abs(mb.x - pb.x - 0.5));
      if (lastP !== null) movedPlatform += Math.abs(pa.x - lastP);
      lastP = pa.x;
    });
    r.run(3000);
    assert.ok(movedPlatform > 3);
    assert.ok(worst < 1e-3, `rider slipped ${worst}`);
    const ma = a.mine;
    const pa = a.get(plat.id);
    assert.ok(ma && pa && near(ma.parent ?? 0, plat.id, 0));
  });

  it("tells your process where a computed entity is now", () => {
    let ticked = 0;
    const def: WorldDef = {
      kinds: {
        rocket: {
          fields: { sx: "num", vx: "num", born: "int" },
          at(me, tick) {
            me.x = Number(me.sx) + (Number(me.vx) * (tick - Number(me.born))) / 30;
          },
          tick(me) {
            ticked = me.x;
            me.vx = Number(me.vx);
          },
        },
        rider: { fields: { hp: "u8" } },
      },
    };
    const r = rig(def, [{ sid: "a" }], 61);
    const { host } = r;
    const rocket = host.spawn("rocket", { x: 2, sx: 2, vx: 6, born: host.tick });
    const rider = host.spawn("rider", { parent: rocket.id, x: 0.5 });
    const from = host.tick;
    r.run(1000);
    host.wake(rocket);
    r.run(100);
    const x = 2 + (6 * (host.tick - from)) / 30;
    assert.ok(x > 7);
    assert.ok(near(host.get(rocket.id)?.x ?? 0, x, 1e-4), `get says ${host.get(rocket.id)?.x}, not ${x}`);
    assert.ok(near(host.all("rocket")[0]?.x ?? 0, x, 1e-4));
    assert.ok(near(host.position(rider)?.x ?? 0, x + 0.5, 1e-4));
    assert.ok(ticked > 7, `its own tick saw ${ticked}`);
    host.remove(rocket);
    assert.ok(near(host.get(rider.id)?.x ?? 0, x + 0.5, 1e-4), `the rider fell off at ${host.get(rider.id)?.x}`);
  });

  it("starts every at from 0 and tells cue listeners where a computed entity is", () => {
    const def: WorldDef = {
      input: { set: "button" },
      cues: ["boom"],
      kinds: {
        bomb: {
          fields: { sx: "num", hp: "u8" },
          awake: true,
          at(me, tick, w) {
            me.x += Number(me.sx) + 5 * w.kit.sin(tick / 20);
          },
          tick(me, w) {
            if (w.tick % 7 === 0) me.hp = (Number(me.hp) + 1) % 200;
          },
        },
        runner: {
          own: { read: "num" },
          step(me, input, w) {
            const bomb = w.all("bomb")[0];
            if (!bomb) return;
            me.read = bomb.x;
            if (!input.set) return;
            w.cue("boom", bomb);
            w.remove(bomb);
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 120 }], 62);
    r.host.spawn("runner", { owner: "a" });
    r.host.spawn("bomb", { x: 2, sx: 20 });
    let heard = Number.NaN;
    r.host.on("cue", ({ entity }) => (heard = entity.x));
    for (let i = 0; i < 30; i++) {
      r.run(100);
      const x = r.host.all("bomb")[0]?.x ?? 0;
      assert.ok(x >= 15 && x <= 25, `the bomb ran off to ${x}`);
    }
    assert.equal(r.client("a").stats.fixes, 0);
    r.client("a").input.set("set", true);
    r.run(600);
    assert.ok(heard >= 15 && heard <= 25, `the boom was heard at ${heard}`);
  });

  it("keeps what a tick changed when an error listener reads the world", () => {
    const def: WorldDef = {
      cues: ["done"],
      kinds: {
        mob: { fields: { hp: "num" } },
        rocket: { fields: { v: "num" }, at: (me, tick) => void (me.x = tick) },
        boss: {
          fields: { did: "u8" },
          tick(me, w) {
            if (me.did) return;
            me.did = 1;
            w.all("mob").forEach((m, i) => (m.hp = i ? 7 : Number.NaN));
            w.cue("done");
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a" }], 63);
    let errors = 0;
    let cues = 0;
    r.host.on("error", () => {
      errors++;
      r.host.all();
    });
    r.host.on("cue", () => cues++);
    for (let i = 0; i < 3; i++) r.host.spawn("mob", { hp: 100 });
    r.host.spawn("rocket");
    r.host.spawn("boss");
    r.run(400);
    assert.ok(errors > 0);
    assert.deepEqual(r.host.all("mob").map((m) => m.hp), [0, 7, 7]);
    assert.equal(cues, 1);
  });

  it("lets a player the app stops go quiet, without the whole world again", () => {
    const def: WorldDef = {
      kinds: {
        runner: {
          fields: { n: "int", done: "flag" },
          step(me) {
            if (!me.done) me.n = Number(me.n) + 1;
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 80 }], 55);
    const me = r.host.spawn("runner", { owner: "a" });
    r.run(2000);
    r.host.set(me, { done: 1 });
    r.run(1000);
    const { stats } = r.client("a");
    const { uploads, syncs } = stats;
    r.run(4000);
    assert.equal(stats.syncs, syncs);
    assert.ok(stats.uploads - uploads <= 1, `${stats.uploads - uploads} uploads`);
  });

  it("puts a player in a zone and stops them at once with one whole world, not two", () => {
    const def: WorldDef = {
      kinds: {
        runner: {
          fields: { n: "int", done: "flag" },
          step(me) {
            if (!me.done) me.n = Number(me.n) + 1;
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 80 }, { sid: "b", lag: 80 }], 56);
    const me = r.host.spawn("runner", { owner: "a" });
    r.run(2000);
    const { stats } = r.client("a");
    const { syncs } = stats;
    r.host.zone("a", [1]);
    r.host.set(me, { done: 1 });
    r.run(5000);
    assert.equal(stats.syncs, syncs + 1);
  });

  it("moves a computed platform every frame for someone without an entity", () => {
    const def: WorldDef = { kinds: { platform: { at: (me, tick) => void (me.x = tick / 10) } } };
    const r = rig(def, [{ sid: "a", lag: 60, jitter: 10 }], 54);
    const plat = r.host.spawn("platform");
    r.run(3000);
    const seen = r.client("a").get(plat.id);
    assert.ok(seen);
    let last = seen.x;
    r.lane.frame(() => {
      assert.ok(seen.x > last && seen.x < last + 0.1, `${last} to ${seen.x}`);
      last = seen.x;
    });
    r.run(1000);
  });

  it("shows a spawn from step at once and swaps in the app's entity", () => {
    const def: WorldDef = {
      input: { place: "button" },
      kinds: {
        runner: {
          step(me, input, w) {
            if (input.place === true) w.spawn("block", { x: me.x + 1, z: me.z });
          },
        },
        block: {},
      },
    };
    const r = rig(def, [{ sid: "a", lag: 400, jitter: 50 }, { sid: "b", lag: 100 }], 54);
    r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    const counts: number[] = [];
    r.lane.frame(() => counts.push(a.entities.filter((e) => e.kind === "block").length));
    a.input.tap("place");
    r.run(100);
    assert.equal(a.entities.filter((e) => e.kind === "block").length, 1);
    r.run(3000);
    assert.ok(counts.slice(counts.indexOf(1)).every((n) => n === 1), counts.join(""));
    assert.equal(r.host.all("block").length, 1);
    const real = r.host.all("block")[0];
    assert.ok(real);
    assert.ok(a.get(real.id) && b.get(real.id));
    assert.equal(a.get(real.id)?.x, 1);
  });

  for (const seed of [50, 55, 63]) it(`never draws another player faster than they can move (seed ${seed})`, () => {
    const r = rig(walker, [{ sid: "a", lag: 500, jitter: 100 }, { sid: "b", lag: 500, jitter: 100 }], seed);
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(2000);
    const a = r.client("a");
    const b = r.client("b");
    let last: { x: number; z: number; t: number } | null = null;
    let fastest = 0;
    r.lane.frame((now) => {
      const seen = b.get(e.id);
      if (!seen) return;
      if (last && now > last.t) fastest = Math.max(fastest, Math.hypot(seen.x - last.x, seen.z - last.z) / ((now - last.t) / 1000));
      last = { x: seen.x, z: seen.z, t: now };
    });
    for (let k = 0; k < 12; k++) {
      a.input.set("move", { x: Math.cos(k), y: Math.sin(k) });
      r.run(400);
    }
    a.input.set("move", { x: 0, y: 0 });
    r.run(3000);
    assert.ok(fastest > 3, `b saw at most ${fastest}`);
    assert.ok(fastest < 6.4 * 1.25, `b saw ${fastest} units a second`);
    assert.ok(b.margin >= 250 && b.margin < 400, `margin ${b.margin}`);
  });

  it("uses world data on both halves", () => {
    const r = rig(walker, [{ sid: "a", lag: 300, jitter: 60 }], 56);
    r.host.data = { solids: [{ x: 3, z: 0, r: 1 }], bounds: { r: 50 } };
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.set("move", { x: 1, y: 0 });
    r.run(1500);
    a.input.set("move", { x: 0, y: 0 });
    r.run(2000);
    const host = r.host.get(e.id);
    assert.ok(host && host.x < 3 - 1 - 0.4 && host.x > 1, `stopped at ${host?.x}`);
    assert.equal(a.stats.fixes, 0);
    assert.ok(near(a.mine?.x ?? 0, host.x, 1e-4));
  });
});
