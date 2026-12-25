import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

function shooter(log: { app: Map<string, number>; client: Map<string, number> }): WorldDef {
  return {
    axes: "xz",
    tick: 30,
    rate: 15,
    input: { fire: "button" },
    kinds: {
      gun: {
        own: { shots: "int" },
        step(me, input, w) {
          if (!input.fire) return;
          me.shots = Number(me.shots) + 1;
          w.each("mob", (mob) => {
            const seen = log[w.app ? "app" : "client"];
            const at = `${w.tick}`;
            if (w.app || !seen.has(at)) seen.set(at, mob.x);
            if (w.tick % 3 === 0) mob.hp = Number(mob.hp) - 1;
          });
        },
      },
      mob: {
        fields: { hp: "int", face: "angle" },
        tick(me, w) {
          me.x += 5 * w.dt;
        },
      },
    },
  };
}

describe("a field a step changes on something that moves", () => {
  for (const lag of [40, 120, 300]) {
    it(`leaves it moving on the player's screen and in both halves at ${lag} ms`, () => {
      const log = { app: new Map<string, number>(), client: new Map<string, number>() };
      const r = rig(shooter(log), [{ sid: "a", lag, jitter: 10 }], 7 + lag);
      r.host.spawn("gun", { owner: "a" });
      const mob = r.host.spawn("mob", { x: -40, hp: 500 });
      r.run(2500);
      const a = r.client("a");
      const steps: number[] = [];
      const healths: number[] = [];
      let last: number | null = null;
      const stop = r.lane.frame(() => {
        const m = a.get(mob.id);
        if (!m) return;
        if (last !== null) steps.push(m.x - last);
        last = m.x;
        healths.push(m.fields.hp ?? 0);
      });
      a.input.set("fire", true);
      r.run(3000);
      a.input.set("fire", false);
      r.run(1500);
      stop();
      const usual = steps.reduce((sum, s) => sum + s, 0) / steps.length;
      const slowest = Math.min(...steps);
      const fastest = Math.max(...steps);
      assert.ok(slowest > usual * 0.4, `it nearly stood still: ${slowest.toFixed(3)} of ${usual.toFixed(3)} a frame`);
      assert.ok(fastest < usual * 1.8, `it jumped ${fastest.toFixed(3)} of ${usual.toFixed(3)} a frame`);
      for (let i = 1; i < healths.length; i++) assert.ok((healths[i] ?? 0) <= (healths[i - 1] ?? 0), `hp went back up at frame ${i}: ${healths[i - 1]} -> ${healths[i]}`);
      let compared = 0;
      let off = 0;
      for (const [tick, x] of log.client) {
        const app = log.app.get(tick);
        if (app === undefined) continue;
        compared++;
        off = Math.max(off, Math.abs(app - x));
      }
      assert.ok(compared > 60, `compared ${compared}`);
      assert.ok(off < 0.02, `the halves read it ${off.toFixed(3)} apart`);
      assert.equal(a.get(mob.id)?.fields.hp, r.host.get(mob.id)?.hp);
      assert.equal(a.stats.fixes, 0);
    });
  }
});

describe("what a step reads", () => {
  for (const [rate, frame, reads] of [[10, 16, "drawn"], [15, 33, "drawn"], [30, 16, "drawn"], [10, 16, "fresh"], [30, 16, undefined]] as const) {
    it(`is ${reads === "drawn" ? "where" : "a little ahead of where"} the player sees something that moves, at ${rate} updates a second and ${frame} ms a frame`, () => {
      let read: number | null = null;
      const def: WorldDef = {
        axes: "xz",
        tick: 30,
        rate,
        reads,
        input: { fire: "button" },
        kinds: {
          eye: {
            awake: true,
            step(_me, _input, w) {
              if (!w.app) w.each("mob", (mob) => void (read = mob.x));
            },
          },
          mob: {
            awake: true,
            tick(me, w) {
              me.x += 5 * w.dt;
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a", lag: 80, jitter: 8 }], 5);
      const a = r.client("a");
      r.host.spawn("eye", { owner: "a" });
      const mob = r.host.spawn("mob", { x: -60 });
      r.lane.advance(3000, frame);
      const gaps: number[] = [];
      for (let i = 0; i < 90; i++) {
        read = null;
        r.lane.advance(frame, frame);
        const seen = a.get(mob.id);
        if (seen && read !== null) gaps.push(seen.x - read);
      }
      gaps.sort((p, q) => p - q);
      const middle = gaps[gaps.length >> 1] ?? 1;
      assert.ok(gaps.length > 30);
      const ahead = reads === "drawn" ? 0 : 0.2;
      assert.ok(Math.abs(middle + ahead) < 0.07, `usually ${middle.toFixed(2)} apart`);
      assert.ok(Math.max(...gaps.map((gap) => Math.abs(gap + ahead))) < 0.2, `up to ${Math.max(...gaps.map(Math.abs)).toFixed(2)} apart`);
    });
  }
});

describe("changes a step makes on others", () => {
  const hitters = (every: number): WorldDef => ({
    axes: "xz",
    tick: 30,
    rate: 15,
    input: { fire: "button" },
    kinds: {
      man: {
        fields: { hits: "int" },
        step(me, input, w) {
          if (!input.fire || (w.tick + (me.owner === "b" ? 1 : 0)) % every) return;
          w.each("mob", (mob) => {
            w.add(mob, "hp", -10);
            me.hits = Number(me.hits) + 1;
          });
        },
      },
      mob: {
        fields: { hp: "int" },
        tick(me, w) {
          me.x += 4 * w.dt;
        },
      },
    },
  });

  for (const every of [3, 20]) {
    it(`add up when two players hit at once, every ${every} ticks`, () => {
      const r = rig(hitters(every), [{ sid: "a", lag: 100, jitter: 10 }, { sid: "b", lag: 150, jitter: 10 }], 3);
      const men = ["a", "b"].map((owner) => r.host.spawn("man", { owner }));
      const mob = r.host.spawn("mob", { x: -60, hp: 100000 });
      r.run(2000);
      for (const sid of ["a", "b"]) r.client(sid).input.set("fire", true);
      r.run(4000);
      for (const sid of ["a", "b"]) r.client(sid).input.set("fire", false);
      r.run(1500);
      const hits = men.reduce((sum, m) => sum + Number(r.host.get(m.id)?.hits), 0);
      assert.ok(hits > 8);
      assert.equal(r.host.get(mob.id)?.hp, 100000 - hits * 10);
      assert.equal(r.client("a").get(mob.id)?.fields.hp, 100000 - hits * 10);
    });
  }

  it("a value written after an add is kept as written, and a flag refuses one", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      input: { fire: "button" },
      kinds: {
        man: {
          step(_me, input, w) {
            if (!input.fire) return;
            w.each("mob", (mob) => {
              w.add(mob, "hp", -30);
              if (Number(mob.hp) < 0) mob.hp = 0;
              w.add(mob, "x", 0.5);
              w.add(mob, "lit", 1);
            });
          },
        },
        mob: { fields: { hp: "int", lit: "flag" } },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 60 }], 3);
    const errors: string[] = [];
    r.host.on("error", (err) => errors.push(err.message));
    r.host.spawn("man", { owner: "a" });
    const mob = r.host.spawn("mob", { hp: 20 });
    r.run(1500);
    r.client("a").input.hold("fire", true, 60);
    r.run(1500);
    assert.equal(r.host.get(mob.id)?.hp, 0);
    assert.equal(r.host.get(mob.id)?.lit, 0);
    assert.ok(Number(r.host.get(mob.id)?.x) >= 0.5);
    assert.match(errors[0] ?? "", /w\.add\(mob, "lit", 1\)/);
  });

  it("each end by themselves, so one push doesn't hold a mob that keeps getting hit", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      rate: 15,
      input: { fire: "button" },
      kinds: {
        gun: {
          own: { shots: "int" },
          step(me, input, w) {
            if (!input.fire) return;
            me.shots = Number(me.shots) + 1;
            w.each("mob", (mob) => {
              if (w.tick % 3 === 0) w.add(mob, "hp", -1);
              if (Number(me.shots) <= 3) mob.x += 0.25;
            });
          },
        },
        mob: {
          fields: { hp: "int" },
          tick(me, w) {
            me.x += 5 * w.dt;
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 200, jitter: 10 }], 7);
    const a = r.client("a");
    r.host.spawn("gun", { owner: "a" });
    const mob = r.host.spawn("mob", { x: -40, hp: 500 });
    r.run(2500);
    let last = a.get(mob.id)?.x ?? 0;
    let still = 0;
    let longest = 0;
    const stop = r.lane.frame(() => {
      const x = a.get(mob.id)?.x ?? 0;
      still = x - last < 0.02 ? still + 1 : 0;
      longest = Math.max(longest, still);
      last = x;
    });
    a.input.set("fire", true);
    r.run(3000);
    stop();
    assert.ok(longest * 16 < 450, `it stood still for ${longest * 16} ms`);
  });

  it("happen once on frames of any length", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      rate: 15,
      input: { go: "button" },
      kinds: {
        man: {
          awake: true,
          fields: { n: "int" },
          step(me, input, w) {
            if (!input.go) return;
            w.each("coin", (coin) => {
              if (Number(coin.from) > w.tick || coin.taken) return;
              coin.taken = 1;
              me.n = Number(me.n) + 1;
            });
          },
        },
        coin: { fields: { taken: "flag", from: "int" } },
      },
    };
    for (let seed = 0; seed < 3; seed++) {
      const r = rig(def, [{ sid: "a", lag: 100, jitter: 5 }], 5 + seed);
      const man = r.host.spawn("man", { owner: "a" });
      for (let i = 0; i < 60; i++) r.host.spawn("coin", { from: 100 + i * 5 });
      r.run(2500);
      r.client("a").input.set("go", true);
      for (let i = 0; i < 600; i++) {
        const ms = (i * 7 + seed) % 17 === 0 ? 100 : 16;
        r.lane.advance(ms, ms);
      }
      assert.equal(r.host.get(man.id)?.n, 60);
    }
  });

  it("show an angle at once and never show a hp going back up", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      rate: 15,
      input: { look: "angle", fire: "button" },
      kinds: {
        man: {
          awake: true,
          step(me, input, w) {
            if (me.owner === "a") w.each("gun", (gun) => void (gun.face = Number(input.look)));
            if (input.fire && (w.tick + (me.owner === "b" ? 2 : 0)) % 19 === 0) w.each("mob", (mob) => w.add(mob, "hp", -1));
          },
        },
        gun: { fields: { face: "angle" } },
        mob: { fields: { hp: "int" }, tick: (me, w) => void (me.x += 3 * w.dt) },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 90, jitter: 10 }, { sid: "b", lag: 60, jitter: 10 }], 9);
    const a = r.client("a");
    r.host.spawn("man", { owner: "a" });
    r.host.spawn("man", { owner: "b" });
    const gun = r.host.spawn("gun", {});
    const mob = r.host.spawn("mob", { x: -40, hp: 900 });
    r.run(2000);
    for (const sid of ["a", "b"]) r.client(sid).input.set("fire", true);
    let behind = 0;
    let rose = 0;
    let hp = Infinity;
    for (let i = 0; i < 400; i++) {
      const look = Math.sin(i / 25);
      a.input.set("look", look);
      r.client("b").input.set("look", look);
      r.lane.advance(16, 16);
      if (i > 30) behind = Math.max(behind, Math.abs((a.get(gun.id)?.fields.face ?? 9) - look));
      const now = a.get(mob.id)?.fields.hp ?? 0;
      if (now > hp) rose++;
      hp = now;
    }
    assert.ok(behind < 0.1, `${behind.toFixed(3)} behind, more than a tick of turning`);
    assert.equal(rose, 0);
  });
});

function chest(slots: number, gap: number): WorldDef {
  const fields: Record<string, "flag" | "int"> = { n: "int" };
  for (let i = 0; i < slots; i++) fields[`s${i}`] = "flag";
  return {
    axes: "xz",
    tick: 30,
    rate: 10,
    input: { go: "button" },
    kinds: {
      man: {
        awake: true,
        fields: { got: "int" },
        own: { t: "int" },
        step(me, input, w) {
          if (!input.go) return;
          me.t = Number(me.t) + 1;
          w.each("chest", (c) => {
            for (let i = 0; i < slots; i++) {
              if (Number(me.t) < 5 + i * gap || c[`s${i}`]) continue;
              c[`s${i}`] = 1;
              me.got = Number(me.got) + 1;
            }
          });
        },
      },
      chest: { fields },
      clockwork: {
        awake: true,
        fields: { n: "int" },
        tick(me, w) {
          me.n = w.tick;
        },
      },
    },
  };
}

describe("things a step does once", () => {
  it("are done once when read times shift between samples", () => {
    let taken = 0;
    let slots = 0;
    for (let seed = 1; seed < 5; seed++) {
      const r = rig(chest(20, 8), [{ sid: "a", lag: 80, jitter: 10 }], seed);
      const man = r.host.spawn("man", { owner: "a" });
      r.host.spawn("chest", {});
      r.host.spawn("clockwork", {});
      r.run(2500 + seed * 17);
      r.client("a").input.set("go", true);
      r.run(7500);
      slots += 20;
      taken += Number(r.host.get(man.id)?.got);
      assert.equal(r.client("a").get(man.id)?.fields.got, r.host.get(man.id)?.got);
    }
    assert.equal(taken, slots);
  });

  it("don't look done to steps that run again from before them", () => {
    const r = rig(chest(20, 6), [{ sid: "a", lag: 100, jitter: 10 }], 3);
    const man = r.host.spawn("man", { owner: "a" });
    r.host.spawn("chest", {});
    r.host.spawn("clockwork", {});
    r.run(2500);
    const a = r.client("a");
    let last = 0;
    let back = 0;
    const stop = r.lane.frame(() => {
      const got = Number(a.get(man.id)?.fields.got ?? 0);
      if (got < last) back++;
      last = got;
    });
    a.input.set("go", true);
    for (let i = 0; i < 20; i++) {
      if (i % 3 === 1) r.host.set(man, { x: i });
      r.run(300);
    }
    r.run(1500);
    stop();
    assert.equal(r.host.get(man.id)?.got, 20);
    assert.equal(back, 0, "the count went back");
  });
});

describe("the last change before something goes", () => {
  it("is drawn", () => {
    let seen = 0;
    for (let s = 0; s < 8; s++) {
      const def: WorldDef = {
        axes: "xz",
        tick: 30,
        rate: 30,
        input: {},
        kinds: {
          reaper: {
            awake: true,
            fields: { n: "int" },
            tick(me, w) {
              me.n = Number(me.n) + 1;
              w.each("mob", (mob) => {
                if (mob.dead) w.remove(mob);
              });
            },
          },
          mob: {
            fields: { dead: "flag", t: "int", at: "int" },
            tick(me, w) {
              me.x += 3 * w.dt;
              me.t = Number(me.t) + 1;
              if (me.t === me.at) me.dead = 1;
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a", lag: 80, jitter: 5 }], s + 1);
      r.host.spawn("reaper", {});
      const mob = r.host.spawn("mob", { x: -20, at: 60 + s });
      const a = r.client("a");
      let drawn = false;
      r.lane.frame(() => {
        if (a.get(mob.id)?.fields.dead) drawn = true;
      });
      r.run(4500);
      assert.equal(a.get(mob.id), null);
      if (drawn) seen++;
    }
    assert.equal(seen, 8);
  });
});

describe("adding to something the same step spawned", () => {
  it("counts at once and keeps the step's other changes", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      rate: 15,
      input: { go: "button" },
      kinds: {
        man: {
          own: { n: "int", got: "int" },
          step(me, input, w) {
            if (!input.go || me.n) return;
            me.n = 1;
            const ball = w.spawn("ball", { x: 5, hp: 10 });
            if (!ball) return;
            w.add(ball, "hp", 3);
            ball.x += 2;
            me.got = ball.hp ?? 0;
          },
        },
        ball: { fields: { hp: "int" } },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 150, jitter: 5 }], 5);
    const man = r.host.spawn("man", { owner: "a" });
    r.run(2500);
    const a = r.client("a");
    const seen = new Set<string>();
    r.lane.frame(() => {
      const ball = a.entities.find((e) => e.kind === "ball");
      if (ball) seen.add(`${ball.x} ${ball.fields.hp}`);
    });
    a.input.set("go", true);
    r.run(2500);
    assert.deepEqual([...seen], ["7 13"]);
    assert.equal(r.host.get(man.id)?.got, 13);
    assert.equal(r.host.all("ball")[0]?.hp, 13);
  });
});

describe("a step that runs again after a lost frame", () => {
  it("sees no parent on something that has none", () => {
    let runs = 0;
    let wrong = 0;
    for (let s = 1; s < 8; s++) {
      let max = -1;
      const def: WorldDef = {
        axes: "xz",
        tick: 30,
        rate: 15,
        input: { go: "button" },
        kinds: {
          man: {
            awake: true,
            own: { t: "int" },
            step(me, input, w) {
              if (!input.go) return;
              me.t = Number(me.t) + 1;
              w.each("crate", () => {});
              w.each("mob", (mob) => {
                if (!w.app && w.tick <= max) {
                  runs++;
                  if (mob.parent !== null) wrong++;
                }
                if (w.tick % 2 === 0) w.add(mob, "hp", -1);
              });
              if (!w.app) max = Math.max(max, w.tick);
            },
          },
          crate: { fields: { a: "int", b: "int" } },
          mob: {
            fields: { hp: "int" },
            tick(me, w) {
              me.x += 3 * w.dt;
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a", lag: 200, jitter: 10 }], s);
      const man = r.host.spawn("man", { owner: "a" });
      r.host.spawn("crate", { a: 55, b: 77 });
      r.host.spawn("mob", { x: -20, hp: 700 });
      r.host.spawn("mob", { x: -20, hp: 300 });
      r.run(2500);
      r.client("a").input.set("go", true);
      r.run(700 + s * 11);
      r.lane.drop("a", 1);
      for (let i = 0; i < 12; i++) {
        r.run(90);
        r.host.set(man, { x: i });
      }
    }
    assert.ok(runs > 100, `ran ${runs}`);
    assert.equal(wrong, 0);
  });
});
