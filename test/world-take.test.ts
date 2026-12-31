import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestGame } from "../src/testing.js";
import { doubts } from "../src/world/def.js";
import type { Ent, KindDef, WorldDef } from "../src/world/index.js";
import { field, fly, pitch, type Pitch } from "./world-ball.js";
import { Net } from "./world-net.js";

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

const LINES = [[0, 0], [200, 40], [300, 50], [500, 60]] as const;
const FRAME = (Math.hypot(7, 7) * 16) / 1000;
const TWO = [{ name: "Ann", x: -0.5, way: 1 }, { name: "Bob", x: 6, way: -1 }, { name: "Cem", x: 0, way: 1, spectating: true }];
const CLOSE = [{ name: "Ann", x: -0.5, way: 1 }, { name: "Bob", x: 0.5, way: -1 }, { name: "Cem", x: 0, way: 1, spectating: true }];

function settled(g: Pitch, names: readonly string[], owner: string | null): void {
  for (const name of names) {
    const e = g.see(name);
    assert.equal(e.owner, owner, `${name} says it is ${e.owner}'s`);
    assert.equal(e.mine, owner !== null && owner === g.sid(name));
    assert.ok(Math.hypot(e.x - g.ball.x, e.y - g.ball.y) < 0.02, `${name} has it at ${e.x}, the app at ${g.ball.x}`);
  }
  assert.equal(g.ball.owner, owner);
  assert.deepEqual(g.t.errors, []);
}

function clean(g: Pitch, name: string, corrections = 0, fixes = 0): void {
  const { stats } = g.page(name);
  assert.ok(stats.corrections <= corrections && stats.fixes <= fixes, `${name}: ${stats.corrections} corrections, ${stats.fixes} fixes`);
}

for (const [lag, jitter] of LINES) {
  describe(`taking a ball at ${lag} ms`, () => {
    it("answers a kick in the same frames as without lag, with no correction", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      const seen = ["Ann", "Bob", "Cem"].map((name) => g.watch(name));
      const from = g.see("Ann").x;
      let frames = 0;
      let first = 0;
      g.page("Ann").input.set("kick", true);
      g.run(96, () => {
        frames++;
        if (!first && Math.abs(g.see("Ann").x - from) > 0.01) first = frames;
      });
      g.page("Ann").input.set("kick", false);
      assert.ok(first > 0 && first <= 4, `moved in frame ${first}`);
      assert.equal(g.see("Ann").owner, g.sid("Ann"));
      g.run(5000);
      assert.ok(g.ball.x > 5);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
      clean(g, "Ann");
      clean(g, "Bob");
      for (const s of seen) assert.ok(s.jump <= FRAME * 1.05, `jumped ${s.jump.toFixed(3)}`);
    });

    it("keeps a rally between two players free of corrections", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      const [ann, bob, cem] = [g.watch("Ann"), g.watch("Bob"), g.watch("Cem")];
      const play = (name: string, x: number, way: number) => {
        const b = g.see(name);
        g.page(name).input.set("kick", Math.abs(b.x - x) < 1.2 && num(b.fields.vx) * way <= 0 && b.y < 2);
      };
      let hands = 0;
      let last: string | null = null;
      g.run(20_000, () => {
        play("Ann", -0.5, 1);
        play("Bob", 6, -1);
        if (g.ball.owner !== last) hands++;
        last = g.ball.owner;
      });
      for (const name of ["Ann", "Bob"]) g.page(name).input.set("kick", false);
      g.run(5000);
      assert.ok(hands >= 10, `${hands} changes of hands`);
      clean(g, "Ann");
      clean(g, "Bob");
      settled(g, ["Ann", "Bob", "Cem"], g.ball.owner);
      assert.ok(Math.max(ann.jump, bob.jump) < FRAME * 2.8, `a player saw ${Math.max(ann.jump, bob.jump).toFixed(3)}`);
      assert.ok(cem.jump < FRAME * 1.8, `the third player saw ${cem.jump.toFixed(3)}`);
    });

    it("settles on one owner when two take it at the same moment", () => {
      const g = pitch(field(), CLOSE, lag, jitter);
      g.run(3000);
      const seen = ["Ann", "Bob", "Cem"].map((name) => g.watch(name));
      for (const name of ["Ann", "Bob"]) g.page(name).input.set("kick", true);
      g.run(100);
      for (const name of ["Ann", "Bob"]) g.page(name).input.set("kick", false);
      g.run(5000);
      assert.ok(g.ball.owner);
      settled(g, ["Ann", "Bob", "Cem"], g.ball.owner);
      const [ann, bob] = [g.page("Ann").stats, g.page("Bob").stats];
      assert.ok(ann.corrections + bob.corrections <= 1, `${ann.corrections} and ${bob.corrections} corrections`);
      assert.equal(ann.fixes + bob.fixes, 0);
      for (const s of seen) assert.ok(s.jump < FRAME * 1.8, `jumped ${s.jump.toFixed(3)}`);
    });

    it("gives it back to tick in flight without a correction", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      const seen = ["Ann", "Bob", "Cem"].map((name) => g.watch(name));
      g.tap("Ann", "kick");
      g.run(300);
      g.tap("Ann", "drop");
      g.run(lag + 200);
      assert.equal(g.ball.owner, null);
      const x = g.ball.x;
      g.run(5000);
      assert.ok(g.ball.x > x + 1, "tick moves it on");
      settled(g, ["Ann", "Bob", "Cem"], null);
      clean(g, "Ann");
      for (const s of seen) assert.ok(s.jump < FRAME * 1.8, `jumped ${s.jump.toFixed(3)}`);
    });

    it("goes back to the app when its owner leaves in flight", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      const seen = [g.watch("Bob"), g.watch("Cem")];
      g.tap("Ann", "kick");
      g.run(400);
      assert.equal(g.ball.owner, g.sid("Ann"));
      const x = g.ball.x;
      g.t.leave(g.sid("Ann"));
      g.run(5000);
      assert.ok(g.ball.x > x + 1, "tick moves it on");
      settled(g, ["Bob", "Cem"], null);
      for (const s of seen) assert.ok(s.jump <= FRAME * 1.05, `jumped ${s.jump.toFixed(3)}`);
    });

    it("lands while its owner's tab sleeps, and the owner wakes up to that", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      const seen = [g.watch("Bob"), g.watch("Cem")];
      g.tap("Ann", "kick");
      g.run(300);
      const ann = g.page("Ann");
      const { update } = ann;
      ann.update = () => {};
      g.run(6000);
      settled(g, ["Bob", "Cem"], g.sid("Ann"));
      assert.equal(g.ball.y, 0);
      ann.update = update;
      g.run(3000);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
      clean(g, "Ann", 1, 4);
      for (const s of seen) assert.ok(s.jump <= FRAME * 1.05, `jumped ${s.jump.toFixed(3)}`);
    });

    it("stays with its owner when the app restarts, and can be taken again", () => {
      const g = pitch(field(), TWO, lag, jitter);
      g.run(3000);
      g.tap("Ann", "kick");
      g.run(2600);
      g.restart();
      g.run(5000);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
      g.world.set(g.ball, { x: 6, y: 0, vx: 0, vy: 0 });
      g.run(1500);
      g.tap("Bob", "kick");
      g.run(5000);
      assert.ok(g.ball.x < 5);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Bob"));
      g.t.leave(g.sid("Bob"));
      g.run(1000);
      settled(g, ["Ann", "Cem"], null);
    });

    it("hands over smoothly with give, also to someone who does nothing", () => {
      const g = pitch(field(), TWO, lag, jitter, { vx: 4, vy: 9 });
      g.run(1200);
      const seen = ["Ann", "Bob", "Cem"].map((name) => g.watch(name));
      for (const to of ["Bob", "Ann", null]) {
        g.world.give(g.ball, to && g.sid(to));
        g.run(700);
        assert.equal(g.see("Cem").owner, to && g.sid(to));
      }
      g.run(5000);
      settled(g, ["Ann", "Bob", "Cem"], null);
      for (const name of ["Ann", "Bob"]) clean(g, name, 0, 1);
      for (const s of seen) assert.ok(s.jump < FRAME, `jumped ${s.jump.toFixed(3)}`);
    });

    it("carries and throws something that is taken and hung on its new owner", () => {
      const def = field();
      const { player } = def.kinds;
      assert.ok(player);
      player.step = (me, input, w) => {
        me.x += num(input.move) * 5 * w.dt;
        w.each("ball", (b) => {
          if (input.kick && b.parent === null && Math.abs(b.x - me.x) < 1 && w.take(b)) Object.assign(b, { parent: me.id, x: 0, y: 1, vx: 0, vy: 0 });
          else if (input.drop && b.parent === me.id && w.take(b)) Object.assign(b, { parent: null, x: me.x, y: me.y + 1, vx: 7, vy: 5 });
        });
      };
      const { ball } = def.kinds;
      assert.ok(ball);
      const free: KindDef["step"] = (me, _input, w) => {
        if (me.parent === null) fly(me, w.dt);
      };
      ball.step = free;
      ball.tick = (me, w) => free(me, {}, w);
      const g = pitch(def, TWO, lag, jitter);
      g.run(3000);
      g.tap("Ann", "kick");
      assert.equal(g.see("Ann").parent, g.body("Ann").id);
      g.page("Ann").input.set("move", 1);
      g.run(1000);
      g.page("Ann").input.set("move", 0);
      g.run(1000);
      for (const name of ["Ann", "Bob", "Cem"]) assert.ok(Math.abs(g.see(name).x - g.body("Ann").x) < 0.02, `${name} sees it carried`);
      g.tap("Ann", "drop");
      assert.equal(g.see("Ann").parent, null);
      g.run(5000);
      assert.ok(g.ball.x > g.body("Ann").x + 3);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
      clean(g, "Ann");
      clean(g, "Bob");
    });

    it("stops driving something while a player has it", () => {
      const def = field({ input: { move: "axis", kick: "button", drop: "button", push: "axis" } }, {
        tick: undefined,
        step(me: Ent, input: Record<string, unknown>, w: { dt: number }) {
          me.x += num(input.push) * 2 * w.dt;
          fly(me, w.dt);
        },
      });
      const g = pitch(def, TWO, lag, jitter, { x: -2 });
      g.world.drive(g.ball, { push: 1 });
      g.run(900);
      assert.ok(g.ball.x > -1.5);
      g.run(300);
      g.tap("Ann", "kick");
      g.run(5000);
      const { x } = g.ball;
      g.run(1000);
      assert.equal(g.ball.x, x);
      settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
      g.tap("Ann", "drop");
      g.run(2000);
      assert.ok(g.ball.x > x + 1, "driven again");
      assert.equal(g.ball.owner, null);
    });
  });
}

describe("who may take what", () => {
  const tries = (ball: Partial<KindDef>): { said: boolean[]; g: Pitch } => {
    const said: boolean[] = [];
    const def = field({}, ball);
    const { player } = def.kinds;
    assert.ok(player);
    player.step = (_me, input, w) => {
      if (input.kick) w.each("ball", (b) => void said.push(w.take(b)));
    };
    const g = pitch(def, TWO, 100, 10);
    g.run(1000);
    g.tap("Ann", "kick");
    g.run(1000);
    return { said, g };
  };

  it("refuses a kind that doesn't say so, on both halves", () => {
    const { said, g } = tries({ takes: false });
    assert.ok(said.length >= 2 && !said.includes(true));
    settled(g, ["Ann", "Bob", "Cem"], null);
    clean(g, "Ann");
  });

  it("warns about a kind nobody could take", () => {
    const step = (): void => {};
    const def: WorldDef = { kinds: { a: { takes: true }, b: { takes: true, step, authority: "player" }, c: { takes: true, step } } };
    assert.deepEqual(doubts(def).filter((d) => d.includes("takes")).map((d) => d.slice(0, 8)), ['kind "a"', 'kind "b"']);
  });

  it("refuses a page whose world lets nobody take it, instead of letting the halves disagree", () => {
    const net = new Net<unknown>(field(), { setup: (h) => void h.spawn("ball") });
    const old = net.add("a", {}, field({}, { takes: false }));
    const now = net.add("b");
    net.advance(1500);
    assert.match(old.world.mismatch ?? "", /reload/);
    assert.equal(now.world.mismatch, null);
    assert.ok(now.world.ready);
  });

  it("lets a page that lies about what it saw take a ball from where it was up to a second ago, not longer", () => {
    for (const [ago, taken] of [[700, true], [1300, false]] as const) {
      const net = new Net<unknown>(field(), { setup: (h) => void h.spawn("ball", { x: 0, y: 0 }), join: (h, sid) => void h.spawn("player", { owner: sid, x: -0.5, way: 1 }) });
      const a = net.add("a");
      net.advance(3000);
      const { host } = net;
      const ball = host?.all("ball")[0];
      assert.ok(host && ball);
      host.set(ball, { x: 9 });
      const moved = host.tick;
      net.advance(ago);
      const { receive } = host;
      host.receive = (sid, data) => {
        const bytes = data instanceof Uint8Array ? data.slice() : new Uint8Array(data);
        new DataView(bytes.buffer).setUint16(4, (moved - 3) & 0xffff);
        receive.call(host, sid, bytes);
      };
      a.world.input.set("kick", true);
      net.advance(100);
      assert.equal(ball.owner, taken ? "a" : null, `${ago} ms after it moved`);
      if (!taken) assert.equal(ball.x, 9);
    }
  });

  it("keeps what the app set over what a take that was on its way wrote", () => {
    const g = pitch(field(), TWO, 300, 0);
    g.run(3000);
    g.page("Ann").input.set("kick", true);
    g.run(32);
    g.world.set(g.ball, { x: 3, y: 0, vx: 0, vy: 0 });
    g.run(32);
    g.page("Ann").input.set("kick", false);
    g.run(300);
    assert.ok(Math.abs(g.ball.x - 3) < 0.01, `the app has it at ${g.ball.x}`);
    g.run(1500);
    settled(g, ["Ann", "Bob", "Cem"], g.sid("Ann"));
    clean(g, "Ann", 1, 1);
  });
});

describe("a take that goes wrong on the way", () => {
  const two = (lags: readonly [number, number], def = field()) => {
    const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid, x: sid === "a" ? -0.5 : 0.5, way: sid === "a" ? 1 : -1 }) });
    const [a, b] = [net.add("a", { lag: lags[0] }), net.add("b", { lag: lags[1] })];
    net.advance(3000);
    const ball = net.host?.all("ball")[0];
    assert.ok(ball);
    return { net, a, b, ball };
  };

  it("doesn't mistake someone else's take at the same tick for its own", () => {
    const { net, a, b, ball } = two([200, 200]);
    for (const p of [a, b]) p.world.input.set("kick", true);
    net.advance(60);
    for (const p of [a, b]) p.world.input.set("kick", false);
    for (const p of [a, b]) assert.equal(p.world.get(ball.id)?.owner, p.sid);
    net.advance(400);
    assert.equal(ball.owner, "a");
    assert.equal(b.world.get(ball.id)?.owner, "a");
    assert.equal(b.world.stats.corrections, 1);
    assert.equal(a.world.stats.corrections, 0);
  });

  it("keeps hold of something taken, let go of and taken again while the first take is still on its way", () => {
    for (const rate of [30, 15, 10]) for (const gap of [48, 66]) {
      const def = field({ rate });
      const { player } = def.kinds;
      assert.ok(player);
      player.step = (me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && b.owner !== me.owner && w.take(b)) b.x += 0.5;
          if (input.drop) w.release(b);
        });
      };
      const { net, a, ball } = two([500, 80], def);
      for (const key of ["kick", "drop", "kick", "drop", "kick"]) {
        a.world.input.tap(key);
        net.advance(gap);
      }
      assert.equal(a.world.get(ball.id)?.owner, "a");
      let lost = 0;
      for (let i = 0; i < 60; i++) {
        net.advance(16);
        if (a.world.get(ball.id)?.owner !== "a") lost++;
      }
      net.advance(5000);
      assert.equal(lost, 0, `at rate ${rate}`);
      assert.equal(ball.owner, "a");
      assert.equal(ball.x, 1.5);
      assert.deepEqual([a.world.stats.corrections, a.world.stats.fixes], [0, 0]);
    }
  });

  it("still notices its other things going wrong after a fix for a ball it had just let go of", () => {
    const { net, a, ball } = two([300, 80]);
    a.world.input.set("kick", true);
    net.advance(50);
    a.world.input.set("kick", false);
    net.advance(3000);
    assert.equal(ball.owner, "a");
    net.host?.set(ball, { x: 2 });
    a.world.input.set("drop", true);
    net.advance(50);
    a.world.input.set("drop", false);
    net.advance(2000);
    const body = net.host?.all("player").find((e) => e.owner === "a");
    assert.ok(body);
    assert.deepEqual([net.host?.stats.fixes, a.world.stats.fixes], [1, 0]);
    body.x += 1;
    a.world.input.set("move", 1);
    net.advance(500);
    a.world.input.set("move", 0);
    net.advance(4000);
    assert.ok(Math.abs((a.world.mine?.x ?? 0) - body.x) < 0.02, `the page has ${a.world.mine?.x}, the app ${body.x}`);
  });

  it("keeps what a step wrote on the player as it took or let go while their screen is set right", () => {
    for (const how of ["take", "release", "throw"]) for (let off = 0; off < 700; off += 40) {
      const def = field();
      const { player } = def.kinds;
      assert.ok(player);
      player.fields = { count: "int", hp: "int" };
      player.step = (me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && b.owner !== me.owner && w.take(b)) {
            me.count = Number(me.count) + 1;
            if (how === "throw") w.release(b);
          }
          if (input.drop && b.owner === me.owner) {
            me.count = Number(me.count) + 1;
            w.release(b);
          }
        });
      };
      const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const a = net.add("a", { lag: 300 });
      net.advance(2000);
      if (how === "release") {
        a.world.input.tap("kick");
        net.advance(2000);
      }
      const count = (): number => Number(a.world.mine?.fields.count);
      const start = count();
      const body = net.host?.all("player")[0]?.id ?? 0;
      net.at(net.t + off, () => net.host?.set(body, { hp: 1 }));
      net.at(net.t + 300, () => a.world.input.tap(how === "release" ? "drop" : "kick"));
      const seen: number[] = [];
      for (let i = 0; i < 100; i++) {
        net.advance(16);
        if (seen.at(-1) !== count()) seen.push(count());
      }
      assert.deepEqual(seen, [start, start + 1], `${how}, set ${off} ms in`);
      assert.equal(net.host?.get(body)?.count, start + 1);
    }
  });

  it("doesn't put the picture further behind when something that lay still is let go", () => {
    for (const lag of [60, 300]) for (const rested of [300, 5000]) for (const how of ["release", "give", "drop"]) {
      const def = field();
      const { player } = def.kinds;
      assert.ok(player);
      player.step = (_me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && w.take(b)) Object.assign(b, { x: 1, y: 0, vx: 0, vy: 0 });
          else if (input.drop && w.take(b)) {
            b.vy = 9;
            w.release(b);
          }
        });
      };
      const net = new Net<unknown>(def, { frames: 200, join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const [a, b] = [net.add("a", { lag }), net.add("b", { lag: 80 })];
      net.advance(100);
      const id = net.host?.spawn("ball").id ?? 0;
      net.advance(3000);
      a.world.input.tap("kick");
      net.advance(rested);
      assert.equal(net.host?.get(id)?.owner, "a");
      if (how === "release") a.world.input.tap("drop");
      else {
        if (how === "give") net.host?.give(id, null);
        else net.host?.drop("a");
        net.host?.set(id, { vy: 9 });
      }
      const tag = `${how} at ${lag} ms after ${rested} ms`;
      for (let i = 0; i < 60; i++) {
        net.advance(16);
        for (const p of [a, b]) assert.ok(p.world.margin < 130, `${tag}: ${p.sid} is ${p.world.margin.toFixed()} ms behind`);
        const late = (net.host?.tick ?? 0) - (b.world.get(id)?.tick ?? 0);
        if (i > 40) assert.ok(late < 20, `${tag}: the ball is ${late.toFixed()} ticks behind`);
      }
      assert.equal(net.host?.get(id)?.owner, null, tag);
    }
  });

  it("needs no resync when a ball somebody just set rolling goes to another player", () => {
    const def = field({ tick: 60 });
    const { player } = def.kinds;
    assert.ok(player);
    player.step = (me, input, w) => {
      if (input.kick) w.each("ball", (b) => void (w.take(b) && Object.assign(b, { vx: 6 })));
    };
    const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid }) });
    const [a, b] = [net.add("a", { lag: 300 }), net.add("b", { lag: 60 })];
    const id = net.host?.all("ball")[0]?.id ?? 0;
    net.advance(1000);
    net.host?.give(id, "a");
    net.advance(5000);
    a.world.input.tap("kick");
    net.advance(60);
    net.host?.give(id, "b");
    net.advance(5000);
    for (const p of [a, b]) {
      assert.equal(p.world.get(id)?.owner, "b");
      assert.equal(p.world.stats.syncs, 1, `${p.sid} resynced`);
    }
  });

  it("gives a player their own change back within a trip when somebody touched the same thing meanwhile", () => {
    for (let off = -240; off <= 480; off += 60) {
      const def = field();
      const { player, ball: kind } = def.kinds;
      assert.ok(player && kind);
      kind.fields = { hits: "int" };
      kind.step = kind.tick = () => {};
      player.step = (me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && w.take(b)) b.x += 3;
          if (input.drop) w.add(b, "hits", 1);
        });
      };
      const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const [a, b] = [net.add("a", { lag: 300 }), net.add("b", { lag: 60 })];
      const id = net.host?.all("ball")[0]?.id ?? 0;
      net.advance(1000);
      net.host?.give(id, "a");
      net.advance(4000);
      net.at(net.t + 300 + off, () => b.world.input.tap("drop"));
      net.at(net.t + 300, () => a.world.input.tap("kick"));
      let away = 0;
      for (let i = 0, moved = false; i < 250; i++) {
        net.advance(16);
        const x = a.world.get(id)?.x ?? 0;
        if (x > 2.9) moved = true;
        else if (moved && x < 2) away += 16;
      }
      assert.ok(away <= 600, `touched ${off} ms from the push: back at its old place for ${away} ms`);
      assert.equal(net.host?.get(id)?.hits, 1);
      assert.ok(Math.abs((a.world.get(id)?.x ?? 0) - 3) < 0.02);
    }
  });

  it("shows a player who stands still the ball they let go in flight after a trip", () => {
    for (const lag of [40, 200, 500]) for (const ballFirst of [false, true]) {
      const slide = (me: Ent, dt: number): void => void (me.x += num(me.vx) * dt);
      const def = field({}, { step: (me: Ent, _input: unknown, w: { dt: number }) => slide(me, w.dt), tick: (me: Ent, w: { dt: number }) => slide(me, w.dt) });
      const { player } = def.kinds;
      assert.ok(player);
      player.step = (me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && w.take(b)) b.vx = 6;
          if (input.drop) w.release(b);
        });
      };
      const net = new Net<unknown>(def, { frames: 200, setup: (h) => void (ballFirst && h.spawn("ball")), join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const a = net.add("a", { lag });
      if (!ballFirst) net.host?.spawn("ball");
      net.advance(2000);
      a.world.input.tap("kick");
      net.advance(1000);
      a.world.input.tap("drop");
      const id = net.host?.all("ball")[0]?.id ?? 0;
      const x = (): number => a.world.get(id)?.x ?? 0;
      let still = 0;
      for (let was = x(), i = 0; i < 150; i++, was = x()) {
        net.advance(16);
        if (Math.abs(x() - was) < 0.01) still += 16;
      }
      const tag = `lag ${lag}, ball first ${ballFirst}`;
      assert.equal(a.world.get(id)?.owner, null, tag);
      assert.ok(still <= lag + 300, `${tag}: it held still for ${still} ms`);
      assert.equal(a.world.stats.syncs, 1, tag);
    }
  });

  it("answers a player who stands still and lets go of a ball someone else took meanwhile", () => {
    for (const strict of [false, true]) for (const alone of [false, true]) for (let off = -120; off <= 400; off += 40) {
      const def = field({}, strict ? { near: 40 } : {});
      const { player, ball: kind } = def.kinds;
      assert.ok(player && kind);
      player.step = (me, input, w) => {
        w.each("ball", (b) => {
          if (input.kick && b.owner !== me.owner) w.take(b);
          if (input.drop && !alone) w.release(b);
        });
      };
      kind.step = (me, input, w) => {
        if (input.drop && alone) w.release(me);
      };
      const net = new Net<unknown>(def, { frames: 200, strict, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const [a, b] = [net.add("a", { lag: 300 }), net.add("b", { lag: 60 })];
      let lost = 0;
      a.world.on("reconnecting", () => lost++);
      net.advance(3000);
      a.world.input.tap("kick");
      net.advance(2000);
      net.at(net.t + 200, () => a.world.input.tap("drop"));
      net.at(net.t + 200 + off, () => b.world.input.tap("kick"));
      net.advance(5000);
      const ball = net.host?.all("ball")[0];
      const tag = `strict ${strict}, alone ${alone}, ${off} ms`;
      assert.equal(ball?.owner, "b", tag);
      assert.equal(a.world.get(ball.id)?.owner, "b", tag);
      assert.deepEqual([lost, a.world.stats.syncs], [0, 1], tag);
    }
  });

  it("lets go of a ball on both halves in the very frame its player hears it is theirs", () => {
    for (const strict of [false, true]) for (let after = 0; after <= 160; after += 8) {
      const def = field({ tick: 60, rate: 10 }, strict ? { near: 40 } : {});
      const { player } = def.kinds;
      assert.ok(player);
      player.step = (me, input, w) => {
        if (input.drop) w.each("ball", (b) => void (b.owner === me.owner && w.release(b)));
      };
      const net = new Net<unknown>(def, { frames: 200, strict, setup: (h) => void h.spawn("ball", { x: 2 }), join: (h, sid) => void h.spawn("player", { owner: sid }) });
      const a = net.add("a", { lag: 300 });
      const id = net.host?.all("ball")[0]?.id ?? 0;
      net.advance(2000);
      a.world.input.set("move", 1);
      net.advance(1000);
      net.host?.give(id, "a");
      net.advance(120 + after);
      let mine = false;
      let free = false;
      a.world.input.tap("drop");
      for (let i = 0; i < 125; i++) {
        net.advance(16);
        if (a.world.get(id)?.mine) mine = true;
        else if (mine) free = true;
      }
      const tag = `strict ${strict}, ${after} ms`;
      const owner = net.host?.get(id)?.owner;
      assert.equal(a.world.get(id)?.owner, owner, tag);
      assert.ok(!free || owner === null, `${tag}: the page let go, the app didn't`);
      assert.equal(a.world.stats.syncs, 1, tag);
    }
  });

  it("gives a ball back to a player whose release the app didn't make", () => {
    const def = field();
    const { player } = def.kinds;
    assert.ok(player);
    player.fields = { tries: "int" };
    player.step = (me, input, w) => {
      if (!input.drop) return;
      me.tries = Number(me.tries) + 1;
      if (!w.app) w.each("ball", (b) => w.release(b));
    };
    const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball", { x: 2 }), join: (h, sid) => void h.spawn("player", { owner: sid }) });
    const a = net.add("a", { lag: 200 });
    const id = net.host?.all("ball")[0]?.id ?? 0;
    net.host?.give(id, "a");
    net.advance(2000);
    a.world.input.tap("drop");
    net.advance(100);
    assert.equal(a.world.get(id)?.owner, null);
    net.advance(600);
    const e = a.world.get(id);
    assert.deepEqual([e?.owner, e?.mine, e?.x], ["a", true, 2]);
  });

  it("answers a player whose take the app overrules in the same frame", () => {
    const def = field({ rate: 10 });
    const { player } = def.kinds;
    assert.ok(player);
    player.step = (me, input, w) => {
      me.x += num(input.move) * w.dt;
      if (input.kick) w.each("ball", (b) => void (b.x < 10 && w.take(b) && Object.assign(b, { vx: 6, vy: 6 })));
    };
    const net = new Net<unknown>(def, { frames: 200, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid }) });
    const [a, b] = [net.add("a", { lag: 400 }), net.add("b", { lag: 60 })];
    const ball = net.host?.all("ball")[0];
    assert.ok(ball);
    net.host?.spawn("ball", { owner: "a", x: 15 });
    b.world.input.set("move", -1);
    net.advance(3000);
    a.world.input.tap("kick");
    for (let i = 0; i < 100 && ball.owner !== "a"; i++) net.advance(5);
    assert.equal(ball.owner, "a");
    net.host?.give(ball, "b");
    net.advance(8000);
    for (const p of [a, b]) {
      assert.equal(p.world.get(ball.id)?.owner, "b");
      assert.equal(p.world.stats.syncs, 1, `${p.sid} resynced`);
    }
  });

  it("lets go of a ball the app removed before the kick arrived", () => {
    const g = pitch(field(), TWO, 300, 0);
    g.run(3000);
    g.page("Ann").input.set("kick", true);
    g.run(48);
    assert.equal(g.see("Ann").owner, g.sid("Ann"));
    g.world.remove(g.ball);
    g.run(1000);
    g.page("Ann").input.set("kick", false);
    assert.equal(g.page("Ann").get(g.ball.id), null);
    assert.equal(g.page("Ann").mine?.kind, "player");
    assert.deepEqual(g.t.errors, []);
  });

  it("keeps or loses the ball as the app says when the line breaks right after the kick", () => {
    for (const lost of [40, 400, 2500]) {
      const net = new Net<unknown>(field(), { seed: lost, setup: (h) => void h.spawn("ball"), join: (h, sid) => void h.spawn("player", { owner: sid, x: -0.5, way: 1 }), leave: (h, sid) => h.drop(sid) });
      const a = net.add("a", { lag: 200, jitter: 20 });
      net.add("b", { lag: 80 });
      net.advance(2500);
      a.world.input.set("kick", true);
      net.advance(50);
      net.cut("a", lost);
      net.advance(50);
      a.world.input.set("kick", false);
      net.advance(lost + 8000);
      const ball = net.host?.all("ball")[0];
      assert.ok(ball);
      for (const p of net.peers.values()) {
        const e = p.world.get(ball.id);
        assert.equal(e?.owner, ball.owner);
        assert.ok(Math.abs((e?.x ?? NaN) - ball.x) < 0.02, `${p.sid} has it at ${e?.x}, the app at ${ball.x}`);
      }
      assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
    }
  });

  it("agrees on every screen after a minute of everything at once", () => {
    for (const [near, shared] of [[false, false], [true, false], [true, true]] as const) for (const faulty of [false, true]) for (let seed = 1; seed <= 4; seed++) scramble(near, shared, faulty, seed);
  });
});

function scramble(near: boolean, shared: boolean, faulty: boolean, seed: number): void {
  const def = field({}, near ? { near: 9 } : {});
  const { player, ball: kind } = def.kinds;
  assert.ok(player && kind);
  if (near) player.near = 9;
  const step = player.step;
  player.step = (me, input, w) => {
    step?.(me, input, w);
    me.x = Math.max(-12, Math.min(12, me.x));
  };
  let balls: number[] = [];
  let n = 0;
  const net = new Net<unknown>(def, {
    seed,
    strict: shared,
    frames: 200,
    bytes: 8192,
    setup: (h) => void (balls = [h.spawn("ball", { x: 1, y: 3 }).id, h.spawn("ball", { x: -4 }).id]),
    join: (h, sid) => void h.spawn("player", { owner: sid, x: (n++ % 5) * 2 - 4, way: n % 2 ? 1 : -1 }),
    leave: (h, sid) => h.drop(sid),
  });
  const { random } = net;
  const sids = ["a", "b", "c", "d"];
  const any = (): string => sids[Math.floor(random() * sids.length)] ?? "a";
  const add = (sid: string) => net.add(sid, { lag: random() * 500, jitter: random() * 60, ...(faulty ? { lossDown: 0.03, lossUp: 0.03, dupe: 0.03, reorder: 0.03 } : {}) });
  for (const sid of sids) add(sid);
  net.advance(2000);
  let crashed = 0;
  for (let i = 0; i < 300; i++) {
    for (const { world } of net.peers.values()) {
      if (random() < 0.2) world.input.set("move", random() < 0.4 ? 0 : random() * 2 - 1);
      world.input.set("kick", random() < 0.25);
      world.input.set("drop", random() < 0.08);
    }
    const id = balls[random() < 0.5 ? 0 : 1] ?? 0;
    const sid = any();
    if (random() < 0.01) net.host?.give(id, net.joined.has(sid) ? sid : null);
    if (random() < 0.01) net.host?.set(id, { x: random() * 8 - 4, y: 3, vx: 0, vy: 0 });
    if (random() < 0.01 && net.peers.has(sid)) net.background(sid, random() * 4000);
    if (faulty && random() < 0.01 && net.peers.has(sid)) net.cut(sid, random() * 3000);
    if (random() < 0.006 && net.peers.has("d")) net.remove("d");
    else if (random() < 0.02 && !net.peers.has("d")) add("d");
    if (faulty && random() < 0.004 && net.t - crashed > 5000) {
      crashed = net.t;
      net.crash();
      net.advance(500);
      net.revive();
    }
    net.advance(100);
  }
  for (const p of net.peers.values()) {
    p.world.input.release();
    net.setFault(p.sid, { lag: p.fault.lag, jitter: p.fault.jitter });
  }
  net.advance(12_000);
  const tag = `near ${near}, shared ${shared}, faulty ${faulty}, seed ${seed}`;
  assert.deepEqual([...net.hostErrors, ...net.clientErrors], [], tag);
  for (const p of net.peers.values()) {
    assert.equal(p.world.mine?.kind, "player", tag);
    for (const id of balls) {
      const real = net.host?.get(id);
      const e = p.world.get(id);
      assert.ok(real, `${tag}: a ball is gone`);
      if (!e) {
        assert.ok(near && Math.abs((p.world.mine?.x ?? 0) - real.x) > 8, `${tag}: ${p.sid} sees no ball`);
        continue;
      }
      assert.equal(e.owner, real.owner, `${tag}: ${p.sid}`);
      assert.ok(Math.hypot(e.x - real.x, e.y - real.y) < 0.05, `${tag}: ${p.sid} has it at ${e.x}, the app at ${real.x}`);
    }
  }
}

describe("taking between zones", () => {
  for (const near of [undefined, 40]) it(`gives the ball back when its owner goes to another zone in flight, ${near ? "with" : "without"} near`, () => {
    const def = field({}, near ? { near } : {});
    if (near && def.kinds.player) def.kinds.player.near = near;
    const g = pitch(def, TWO, 300, 50, { zone: 1 });
    const { world } = g;
    world.zone(g.sid("Ann"), [1]);
    world.zone(g.sid("Bob"), [2]);
    world.zone(g.sid("Cem"), [1]);
    g.run(3000);
    assert.equal(g.page("Bob").get(g.ball.id), null);
    g.tap("Ann", "kick");
    g.run(400);
    world.zone(g.sid("Bob"), [1]);
    world.zone(g.sid("Ann"), [2]);
    g.run(5000);
    assert.ok(g.ball.x > 5 && g.ball.y === 0);
    assert.equal(g.page("Ann").get(g.ball.id), null);
    settled(g, ["Bob", "Cem"], null);
    world.zone(g.sid("Ann"), [1]);
    world.set(g.ball, { x: 6, y: 0, vx: 0, vy: 0 });
    g.run(2000);
    g.tap("Bob", "kick");
    g.run(5000);
    assert.ok(g.ball.x < 5);
    settled(g, ["Ann", "Bob", "Cem"], g.sid("Bob"));
  });
});

describe("taking in a game most of the room shares", () => {
  it("reaches everyone through createTestGame with near and a crowd", () => {
    const def = field({}, { near: 30 });
    const { player } = def.kinds;
    assert.ok(player);
    player.near = 30;
    const names = Array.from({ length: 12 }, (_, i) => ({ name: `P${i}` }));
    const t = createTestGame((game) => {
      game.world.spawn("ball");
      let i = 0;
      for (const p of game.players.values()) game.world.spawn("player", { owner: p.sid, x: i++ * 2 - 0.5, way: 1 });
    }, { players: names, world: def, started: true });
    const { world } = t.game;
    const pages = [...t.game.players.keys()].map((sid) => t.client(sid));
    for (const page of pages) page.lag(200, 40);
    t.advance(3000);
    const first = pages[0]?.world;
    assert.ok(first);
    first.input.set("kick", true);
    t.advance(50);
    first.input.set("kick", false);
    t.advance(6000);
    const ball = world.all("ball")[0];
    assert.ok(ball?.owner);
    for (const page of pages) {
      const e = page.world.get(ball.id);
      assert.equal(e?.owner, ball.owner);
      assert.ok(Math.abs((e?.x ?? NaN) - ball.x) < 0.02);
      assert.equal(page.world.stats.corrections, 0);
    }
  });
});
