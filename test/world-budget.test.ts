import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { UP_ASK, UP_COMMANDS, Writer } from "../src/world/codec.js";
import { makeSpec, writeExact } from "../src/world/def.js";
import type { WorldDef } from "../src/world/index.js";
import { rig, walker, type WalkData } from "./world-helpers.js";
import { Net } from "./world-net.js";

function crowd(crates: number): Net<WalkData> {
  return new Net(walker, {
    seed: 9,
    setup(host) {
      for (let i = 0; i < crates; i++) host.spawn("crate", { x: (i % 60) - 30, z: Math.floor(i / 60) - 25 });
    },
    join(host, sid) {
      host.spawn("runner", { owner: sid });
    },
  });
}

describe("world budget", () => {
  it("keeps sending players already in their frames while a crowd joins a big world", () => {
    const net = crowd(1000);
    const old = ["a", "b"].map((sid) => net.add(sid, { lag: 100, jitter: 20 }));
    net.advance(5000);
    old.forEach((p, i) => p.world.input.set("move", { x: i ? 1 : -1, y: 0.5 }));
    net.advance(1000);
    const fresh = Array.from({ length: 16 }, (_, i) => net.add(`j${i}`, { lag: 100, jitter: 20 }));
    const rates: number[] = [];
    for (let s = 0; s < 5; s++) {
      const before = old.map((p) => p.world.stats.frames);
      net.advance(1000);
      for (const [i, p] of old.entries()) rates.push(p.world.stats.frames - (before[i] ?? 0));
    }
    assert.ok(Math.min(...rates) >= 8, `players already in got ${rates.join(",")} frames a second`);
    assert.deepEqual(fresh.filter((p) => !p.world.ready).map((p) => p.sid), []);
    assert.equal(net.host?.stats.syncs, 18);
  });

  it("gets a player its whole world while the app keeps correcting that player's entity", () => {
    const net = new Net(walker, {
      seed: 9,
      frames: 20,
      setup(host) {
        for (let i = 0; i < 600; i++) host.spawn("crate", { x: (i % 60) - 30, z: Math.floor(i / 60) - 25 });
      },
      join(host, sid) {
        host.spawn("runner", { owner: sid });
      },
    });
    const peers = ["a", "b", "c", "d"].map((sid) => net.add(sid, { lag: 100 }));
    net.advance(6000);
    const a = peers[0];
    const host = net.host;
    assert.ok(a && host);
    assert.ok(peers.every((p) => p.world.ready));
    const mine = host.all("runner").find((e) => e.owner === "a")?.id ?? 0;
    let n = 0;
    const nudge = (): void => {
      n++;
      host.set(mine, { x: n % 2 });
      net.at(net.t + 400, nudge);
    };
    nudge();
    net.advance(2000);
    const syncs = a.world.stats.syncs;
    host.zone("a", [1]);
    net.advance(3000);
    assert.equal(a.world.stats.syncs, syncs + 1);
    assert.ok(a.world.ready);
  });
});

describe("world budget at a start", () => {
  for (const teams of [1, 4]) {
    it(`puts 20 players in ${teams} zone${teams > 1 ? "s" : ""} at their new places at once, three times in a second, with no frame held back`, () => {
      const sids = Array.from({ length: 20 }, (_, i) => `p${i}`);
      const r = rig({ ...walker, rate: 30 }, sids.map((sid) => ({ sid, lag: 80 })), 12);
      const runners = sids.map((owner, i) => {
        r.host.zone(owner, [1 + (i % teams)]);
        return r.host.spawn("runner", { owner });
      });
      r.run(3000);
      const syncs = r.host.stats.syncs;
      const all = [...r.clients.values()];
      const frames = all.map((c) => c.stats.frames);
      for (let round = 1; round <= 3; round++) {
        runners.forEach((e, i) => r.host.set(e, { x: round * 9, z: i }));
        r.run(300);
        assert.deepEqual(all.filter((c) => Math.abs((c.mine?.x ?? 0) - round * 9) > 0.01).map((c) => c.mine?.x), []);
      }
      r.run(1000);
      assert.equal(r.host.stats.syncs, syncs);
      assert.equal(r.lane.stats.refusedDown, 0);
      assert.ok(all.every((c, i) => c.stats.frames - (frames[i] ?? 0) === (all[0]?.stats.frames ?? 0) - (frames[0] ?? 0)));
    });
  }
});

describe("world zones past the budget", () => {
  it("slows every zone down instead of leaving the last ones without frames", () => {
    const net = new Net({ ...walker, rate: 10 }, {
      seed: 3,
      join(host, sid) {
        host.zone(sid, [Number(sid.slice(1)) + 1]);
        host.spawn("runner", { owner: sid });
      },
    });
    const peers = Array.from({ length: 7 }, (_, i) => net.add(`p${i}`, { lag: 80 }));
    net.advance(3000);
    for (const p of peers) p.world.input.set("move", { x: 1, y: 0.1 });
    const frames = peers.map((p) => p.world.stats.frames);
    net.advance(20000);
    const rates = peers.map((p, i) => (p.world.stats.frames - (frames[i] ?? 0)) / 20);
    assert.ok(Math.min(...rates) > 3.5, `frames a second: ${rates.join(", ")}`);
  });
});

describe("world kept bytes", () => {
  it("says once that a world is too big to keep, and again only after it fit in between", () => {
    const net = crowd(800);
    const a = net.add("a");
    net.advance(1000);
    a.world.input.set("move", { x: 1, y: 0.2 });
    net.advance(10000);
    const full = () => net.hostErrors.filter((e) => /can be kept/.test(e.message)).length;
    assert.equal(full(), 1);
    assert.equal(net.kept, null);
    const host = net.host;
    assert.ok(host);
    const crates = host.all("crate");
    for (const c of crates.slice(100)) host.remove(c);
    net.advance(5000);
    assert.ok(net.kept);
    assert.equal(full(), 1);
    for (let i = 0; i < 800; i++) host.spawn("crate", { x: i % 40, z: Math.floor(i / 40) });
    net.advance(10000);
    assert.equal(full(), 2);
    assert.match(net.hostErrors.at(-1)?.message ?? "", /gets the last one that did\. Most of it is crate \(\d+\)/);
  });

  it("leaves out kinds that say so, and what rode them stays where it was", () => {
    const def: WorldDef = {
      ...walker,
      kinds: { ...walker.kinds, cart: { keep: false, fields: { load: "int" } }, box: { fields: { n: "u8" } } },
    };
    let made = 0;
    const net = new Net(def, {
      seed: 5,
      join(host, sid) {
        host.spawn("runner", { owner: sid });
      },
    });
    const a = net.add("a");
    const carts = Array.from({ length: 1500 }, (_, i) => net.host?.spawn("cart", { x: 3 + (i % 40), z: 2, load: i }));
    const base = net.host?.spawn("box", { x: 1, n: 1 });
    const rider = net.host?.spawn("box", { x: 0.5, z: 0.25, n: 7, parent: carts[0]?.id });
    const top = net.host?.spawn("box", { x: 0.5, n: 9, parent: base?.id });
    const hat = net.host?.spawn("box", { z: 0.5, n: 3, parent: rider?.id });
    assert.ok(base && rider && top && hat);
    net.advance(8000);
    assert.deepEqual(net.hostErrors, []);
    net.crash();
    net.advance(500);
    net.revive();
    const host = net.host;
    assert.ok(host);
    assert.equal(host.all("cart").length, 0);
    const alone = host.get(rider.id);
    assert.deepEqual([alone?.x, alone?.z, alone?.parent, alone?.n], [3.5, 2.25, null, 7]);
    assert.deepEqual([host.get(top.id)?.x, host.get(top.id)?.parent], [0.5, base.id]);
    assert.deepEqual([host.get(hat.id)?.z, host.get(hat.id)?.parent], [0.5, rider.id]);
    for (; made < 5; made++) host.spawn("cart", { x: made });
    net.advance(4000);
    assert.equal(a.world.entities.filter((e) => e.kind === "cart").length, 5);
    assert.equal(a.world.entities.filter((e) => e.kind === "box").length, 4);
    assert.equal(a.world.entities.filter((e) => e.kind === "runner").length, 1);
  });
});

function ask(shape: number): Uint8Array {
  const w = new Writer(16);
  w.u8(UP_ASK);
  w.u32(shape);
  w.u32(0);
  return w.finish();
}

describe("world definition mismatch", () => {
  it("tells the app once per player, even when that player's asks keep switching between shapes", () => {
    const net = crowd(0);
    net.add("a");
    net.advance(1500);
    const host = net.host;
    assert.ok(host);
    const shape = makeSpec(walker).shape;
    for (let i = 0; i < 20; i++) {
      host.receive("a", ask(i % 2 ? shape : (shape + 1) >>> 0));
      net.advance(1100);
    }
    assert.equal(net.hostErrors.filter((e) => /does not match/.test(e.message)).length, 1);
  });
});

describe("world budget abuse", () => {
  it("keeps a player's frames and fixes coming while a dozen others spam bad claims and sync asks", () => {
    const net = crowd(300);
    const honest = ["h0", "h1"].map((sid) => net.add(sid, { lag: 100, jitter: 20 }));
    const bad = Array.from({ length: 12 }, (_, i) => net.add(`x${i}`, { lag: 50 }));
    net.advance(6000);
    honest.forEach((p, i) => p.world.input.set("move", { x: i ? 1 : -1, y: 0.5 }));
    net.advance(1000);
    const host = net.host;
    assert.ok(host);
    const spec = makeSpec(walker);
    const runner = spec.kindMap.get("runner");
    assert.ok(runner);
    const players: unknown = Reflect.get(host, "players");
    assert.ok(players instanceof Map);
    const runnerOf = new Map(host.all("runner").map((e) => [e.owner, e.id]));
    const claim = (sid: string, n: number): Uint8Array => {
      const t = host.tick & 0xffff;
      const w = new Writer(64);
      w.u8(UP_COMMANDS);
      w.u16(t);
      w.u8(Number(Reflect.get(players.get(sid), "gen")));
      w.u16(t);
      w.u8(0);
      w.u8(0);
      w.u8(0);
      w.id(runnerOf.get(sid) ?? 0);
      w.u8(0);
      w.u8(runner.size);
      w.f32(n % 30);
      w.f32((n * 7) % 30);
      w.id(0);
      for (let i = 3; i < runner.size; i++) writeExact(w, runner, i, 1);
      return w.finish();
    };
    let n = 0;
    const spam = (): void => {
      n++;
      for (const p of bad) host.receive(p.sid, n % 2 ? claim(p.sid, n) : ask(spec.shape));
      net.at(net.t + 50, spam);
    };
    spam();
    const mine = runnerOf.get("h0") ?? 0;
    const nudge = (): void => {
      host.set(mine, { x: (n % 4) - 2 });
      net.at(net.t + 500, nudge);
    };
    nudge();
    const frames = honest.map((p) => p.world.stats.frames);
    const fixes = honest[0]?.world.stats.fixes ?? 0;
    net.advance(5000);
    assert.equal((honest[0]?.world.stats.fixes ?? 0) - fixes, 10);
    for (const [i, p] of honest.entries()) assert.ok(p.world.stats.frames - (frames[i] ?? 0) >= 44, `${p.sid} got ${p.world.stats.frames - (frames[i] ?? 0)} frames`);
    assert.equal(net.refusedDown, 0);
  });
});
