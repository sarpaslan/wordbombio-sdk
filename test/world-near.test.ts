import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Ent, WorldDef } from "../src/world/index.js";
import { Net } from "./world-net.js";
import { near } from "./world-helpers.js";

const def: WorldDef = {
  axes: "xz",
  tick: 30,
  rate: 15,
  size: 30_000,
  input: { move: "stick" },
  kinds: {
    flag: { fields: { hp: "u8" } },
    rock: { near: 40, fields: { hp: "u8" } },
    cart: { near: 40 },
    train: { at: (me, tick) => void (me.x = tick / 3) },
    hero: {
      near: 60,
      speed: 200,
      fields: { hp: "u8" },
      step(me, input, w) {
        const { move } = input;
        if (typeof move !== "object") return;
        me.x = Math.fround(me.x + move.x * 20 * w.dt);
        me.z = Math.fround(me.z + move.y * 20 * w.dt);
      },
    },
  },
};

function game(seed = 1, players = ["a", "b"], fault: object = { lag: 80 }) {
  const net = new Net<unknown>(def, { seed, frames: 1000 });
  for (const sid of players) net.add(sid, fault);
  const { host } = net;
  assert.ok(host);
  return { net, host };
}

const ids = (net: Net<unknown>, sid: string, kind: string): number[] =>
  net
    .peer(sid)
    .world.entities.filter((e) => e.kind === kind)
    .map((e) => e.id)
    .sort((x, y) => x - y);

describe("near", () => {
  it("sends a player what is near, and adds and removes the rest as they walk, without a resync", () => {
    const { net, host } = game();
    host.spawn("hero", { owner: "a", x: 0 });
    host.spawn("hero", { owner: "b", x: 1000 });
    const rocks = Array.from({ length: 20 }, (_, i) => host.spawn("rock", { x: i * 20, hp: i }).id);
    const flag = host.spawn("flag", { x: 5000 }).id;
    net.advance(1500);
    const { world } = net.peer("a");
    assert.deepEqual(ids(net, "a", "rock"), rocks.slice(0, 3));
    assert.deepEqual(ids(net, "b", "rock"), []);
    assert.equal(ids(net, "a", "hero").length, 1);
    assert.deepEqual([ids(net, "a", "flag"), ids(net, "b", "flag")], [[flag], [flag]]);
    const log: string[] = [];
    world.on("add", (e) => log.push(`+${e.id}`));
    world.on("remove", (e) => log.push(`-${e.id}`));
    const { syncs } = world.stats;
    world.input.set("move", { x: 1, y: 0 });
    net.advance(10_000);
    world.input.release();
    net.advance(1500);
    const x = world.mine?.x ?? 0;
    const seen = ids(net, "a", "rock");
    for (const [i, id] of rocks.entries()) {
      if (Math.abs(i * 20 - x) <= 40) assert.ok(seen.includes(id), `rock ${i} at ${x}`);
      if (Math.abs(i * 20 - x) > 48) assert.ok(!seen.includes(id), `rock ${i} at ${x}`);
      assert.ok(log.filter((l) => l === `+${id}`).length <= 1);
    }
    assert.ok(log.length > 10);
    assert.equal(world.stats.syncs, syncs);
    for (const id of seen) assert.equal(world.get(id)?.fields.hp, host.get(id)?.hp);
  });

  it("doesn't flicker at the edge", () => {
    const { net, host } = game(2, ["a"]);
    const hero = host.spawn("hero", { owner: "a" });
    host.spawn("rock", { x: 40 });
    let changes = 0;
    net.advance(1000);
    net.peer("a").world.on("add", () => changes++);
    net.peer("a").world.on("remove", () => changes++);
    for (let i = 0; i < 40; i++) {
      host.set(hero, { x: i % 2 ? -4 : 1 });
      net.advance(200);
    }
    assert.ok(changes <= 1, `${changes}`);
  });

  it("shows everything to a player with nothing of their own until the app points them somewhere", () => {
    const { net, host } = game();
    const rocks = [0, 100, 200].map((x) => host.spawn("rock", { x }));
    const [first, second, third] = rocks.map((r) => r.id);
    assert.ok(first && second && third);
    net.advance(1500);
    assert.equal(ids(net, "a", "rock").length, 3);
    host.focus("a", { x: 0, y: 0, z: 0 });
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [first]);
    assert.equal(ids(net, "b", "rock").length, 3);
    host.focus("a", second);
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [second]);
    host.set(second, { x: 205 });
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [second, third]);
    host.remove(second);
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [third]);
    host.focus("a", null);
    const hero = host.spawn("hero", { owner: "a", x: 0 });
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [first]);
    host.remove(hero);
    net.advance(800);
    assert.deepEqual(ids(net, "a", "rock"), [first]);
    host.focus("nobody", null);
  });

  it("brings what a near thing rides, and follows a player who rides", () => {
    const { net, host } = game(4, ["a"]);
    const cart = host.spawn("cart", { x: 30 });
    const flag = host.spawn("flag", { parent: cart.id, x: 500 });
    const train = host.spawn("train");
    host.spawn("hero", { owner: "a", x: 900 });
    const rocks = Array.from({ length: 30 }, (_, i) => host.spawn("rock", { x: i * 30 }).id);
    net.advance(1500);
    assert.deepEqual(ids(net, "a", "cart"), [cart.id]);
    assert.equal(net.peer("a").world.get(flag.id)?.parent, cart.id);
    const hero = host.all("hero")[0];
    assert.ok(hero);
    host.set(hero, { parent: train.id, x: 0 });
    net.advance(1000);
    const early = ids(net, "a", "rock");
    net.advance(20_000);
    const late = ids(net, "a", "rock");
    const x = host.position(hero)?.x ?? 0;
    assert.ok(x > 200);
    assert.notDeepEqual(early, late);
    assert.ok(late.includes(rocks[Math.round(x / 30)] ?? 0));
  });

  it("changes zones without a resync, and keeps them apart from distance", () => {
    const { net, host } = game(5, ["a"]);
    host.spawn("hero", { owner: "a" });
    const open = host.spawn("rock", { x: 5 }).id;
    const hidden = host.spawn("rock", { x: 6, zone: 3 }).id;
    const far = host.spawn("flag", { x: 6000, zone: 3 }).id;
    net.advance(1500);
    const { syncs } = net.peer("a").world.stats;
    assert.deepEqual(ids(net, "a", "rock"), [open]);
    host.zone("a", [3]);
    net.advance(500);
    assert.deepEqual(ids(net, "a", "rock"), [open, hidden]);
    assert.deepEqual(ids(net, "a", "flag"), [far]);
    host.zone("a", []);
    net.advance(500);
    assert.deepEqual(ids(net, "a", "rock"), [open]);
    assert.equal(net.peer("a").world.stats.syncs, syncs);
  });

  it("brings a player's own entity whole when its zone opens", () => {
    for (const authority of ["app", "player"] as const) {
      const own: WorldDef = { ...def, kinds: { ...def.kinds, hero: { near: 60, authority, fields: { left: "u8" }, own: { ammo: "num" }, step(me, input, w) {
        if (typeof input.move !== "object") return;
        me.x = Math.fround(me.x + input.move.x * w.dt);
        me.left = Number(me.ammo);
      } } } };
      const net = new Net<unknown>(own, { frames: 1000 });
      const a = net.add("a", { lag: 80 });
      const hero = net.host?.spawn("hero", { owner: "a", zone: 1, x: 3.3, ammo: 7 });
      assert.ok(hero);
      net.advance(1500);
      for (let i = 0; i < 2; i++) {
        net.host?.zone("a", [1]);
        net.advance(1000);
        a.world.input.set("move", { x: 1, y: 0 });
        net.advance(1500);
        assert.equal(a.world.mine?.fields.left, 7, authority);
        a.world.input.release();
        net.advance(1500);
        assert.ok(near(net.host?.get(hero.id)?.x ?? 0, a.world.mine?.x ?? 0, 0.02), authority);
        net.host?.zone("a", []);
        net.advance(500);
      }
    }
  });

  it("lets a step see what the same player just made", () => {
    const own: WorldDef = {
      ...def,
      rate: 10,
      input: { build: "button" },
      kinds: {
        crate: { near: 40 },
        hero: {
          step(me, input, w) {
            if (!input.build) return;
            let any = false;
            w.each("crate", () => (any = true));
            if (!any) w.spawn("crate", { x: me.x });
          },
        },
      },
    };
    for (let i = 0; i < 10; i++) {
      const net = new Net<unknown>(own, { seed: i, frames: 1000 });
      const a = net.add("a", { lag: 100 });
      net.host?.spawn("hero", { owner: "a" });
      net.advance(1500 + i * 13);
      a.world.input.set("build", true);
      net.advance(600);
      a.world.input.release();
      net.advance(1000);
      assert.equal(net.host?.all("crate").length, 1);
    }
  });

  it("sends a joiner only what is near them", () => {
    const { net, host } = game(6, ["a"]);
    for (let i = 0; i < 1000; i++) host.spawn("rock", { x: 100 + i * 20 });
    host.spawn("hero", { owner: "b", x: 10_000 });
    net.advance(1000);
    const b = net.add("b", { lag: 80 });
    net.advance(1500);
    assert.ok(b.world.entities.length < 8, `${b.world.entities.length}`);
    assert.ok(b.world.stats.downBytes < 600, `${b.world.stats.downBytes}`);
  });

  it("agrees with the app after a bad time for 12 players", () => {
    for (let seed = 1; seed <= 4; seed++) {
      const sids = Array.from({ length: 12 }, (_, i) => `p${i}`);
      const net = new Net<unknown>(def, { seed, frames: seed % 2 ? 1000 : 150 });
      for (const sid of sids) {
        net.add(sid, { lag: 20 + net.random() * 200, jitter: 40, lossDown: 0.03, lossUp: 0.03 });
        net.host?.spawn("hero", { owner: sid, x: net.random() * 300, z: net.random() * 300 });
      }
      for (let i = 0; i < 120; i++) net.host?.spawn("rock", { x: net.random() * 300, z: net.random() * 300, hp: i });
      const any = (kind: string): Ent | undefined => {
        const all = net.host?.all(kind) ?? [];
        return all[Math.floor(net.random() * all.length)];
      };
      for (let i = 0; i < 350; i++) {
        const sid = sids[Math.floor(net.random() * 12)] ?? "p0";
        const roll = net.random();
        const rock = any("rock");
        const hero = any("hero");
        if (roll < 0.3) net.peer(sid).world.input.set("move", { x: net.random() * 2 - 1, y: net.random() * 2 - 1 });
        else if (roll < 0.6 && rock) net.host?.set(rock, { x: net.random() * 300, z: net.random() * 300, hp: Math.floor(net.random() * 200) });
        else if (roll < 0.65 && rock) net.host?.remove(rock);
        else if (roll < 0.7) net.host?.spawn(net.random() < 0.5 ? "rock" : "flag", { x: net.random() * 300, z: net.random() * 300 });
        else if (roll < 0.72) net.host?.spawn("flag", { x: net.random() * 300, zone: 1 });
        else if (roll < 0.74) net.host?.zone(sid, [1 + Math.floor(net.random() * 2)]);
        else if (roll < 0.78) net.host?.focus(sid, net.random() < 0.5 && rock ? rock.id : net.random() < 0.5 ? null : { x: net.random() * 300, y: 0, z: net.random() * 300 });
        else if (roll < 0.8 && rock && hero && rock.parent === null) net.host?.set(hero, { parent: hero.parent === null ? rock.id : null });
        else if (roll < 0.82 && hero) net.host?.set(hero, { x: net.random() * 300 });
        else if (roll < 0.84 && hero) net.host?.give(hero, sid);
        else if (roll < 0.86) net.cut(sid, 1000);
        else if (roll < 0.865 && net.hostUp) {
          net.crash();
          net.at(net.t + 500, () => net.revive());
        }
        net.advance(40);
      }
      for (const sid of sids) net.setFault(sid, { lag: 50 });
      net.advance(3000);
      for (const p of net.peers.values()) p.world.input.release();
      for (const sid of sids) {
        net.host?.zone(sid, []);
        net.host?.focus(sid, null);
      }
      net.advance(12_000);
      const { host } = net;
      assert.ok(host);
      for (const p of net.peers.values()) {
        const own = (sid: string) => host.all("hero").filter((h) => h.owner === sid).map((h) => host.position(h));
        const from = own(p.sid);
        const mates = [...from];
        const others = new Set(sids.filter((sid) => sid !== p.sid));
        for (let joined = from.length > 0; joined; ) {
          joined = false;
          for (const sid of others) {
            const theirs = own(sid);
            if (!theirs.some((a) => mates.some((b) => Math.hypot((a?.x ?? 0) - (b?.x ?? 0), (a?.z ?? 0) - (b?.z ?? 0)) <= 15.1))) continue;
            mates.push(...theirs);
            others.delete(sid);
            joined = true;
          }
        }
        const ridden = new Set(p.world.entities.map((e) => e.parent));
        for (const e of [...host.all("rock"), ...host.all("hero")]) {
          const at = host.position(e);
          const seen = p.world.get(e.id);
          const where = `seed ${seed}: ${e.kind} ${e.id} for ${p.sid}`;
          if (seen) assert.equal(seen.parent, e.parent, where);
          if (seen && e.parent !== null) assert.ok(p.world.get(e.parent), `${where} rides ${e.parent}`);
          if (seen) for (const d of ["x", "z"] as const) assert.ok(near(seen[d], at?.[d] ?? 0, 0.05), `${where}: ${d} ${seen[d]} app ${at?.[d]}`);
          if (seen) assert.equal(seen.fields.hp, e.hp, where);
          if (from.length === 0 || !at || e.owner === p.sid) continue;
          const reach = e.kind === "hero" ? 60 : 40;
          const away = (all: typeof from): number => Math.min(...all.map((o) => Math.hypot(at.x - (o?.x ?? 0), at.z - (o?.z ?? 0))));
          const d = away(from);
          if (away(mates) > reach * 1.2 + 0.1 && !ridden.has(e.id)) assert.ok(!seen, `${where} is ${d} away`);
          if (d < reach - 0.1) assert.ok(seen, `${where} is ${d} away`);
        }
      }
      assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
    }
  });

  describe("players who stand together", () => {
    it("stay together at the edge of it, so nothing flickers", () => {
      const net = new Net<unknown>({ axes: "xz", rate: 10, kinds: { rock: { near: 20, fields: { hp: "int" } } } }, { seed: 3 });
      net.add("a", { lag: 20 });
      net.add("b", { lag: 20 });
      for (let i = 0; i < 100; i++) net.host?.spawn("rock", { x: i - 50 });
      net.host?.focus("a", { x: 0, y: 0, z: 0 });
      net.host?.focus("b", { x: 4, y: 0, z: 0 });
      net.advance(2000);
      let changes = 0;
      net.peer("a").world.on("add", () => void changes++);
      net.peer("a").world.on("remove", () => void changes++);
      for (let i = 0; i < 100; i++) {
        net.host?.focus("b", { x: 5 + (i % 10 < 5 ? 0.6 : -0.6), y: 0, z: 0 });
        net.advance(100);
      }
      assert.ok(changes < 10, `${changes} came or went`);
      net.host?.focus("b", { x: 9, y: 0, z: 0 });
      net.advance(500);
      assert.equal(net.peer("a").world.entities.some((e) => e.x > 25), false, "apart again");
    });

    const crowd: WorldDef = {
      size: 4000,
      axes: "xz",
      rate: 15,
      input: { move: "stick" },
      kinds: {
        rock: { near: 80, fields: { hp: "int" } },
        mob: {
          near: 80,
          fields: { hp: "int" },
          awake: true,
          tick(me, w) {
            me.x = Math.fround(me.x + (w.tick % 60 < 30 ? 0.1 : -0.1));
            if (w.tick % 90 === 0) me.hp = Number(me.hp) + 1;
          },
        },
        hero: {
          authority: "player",
          fields: { hp: "int" },
          step(me, input, w) {
            const { move } = input;
            if (typeof move === "object") me.x = Math.fround(me.x + move.x * 40 * w.dt);
          },
        },
      },
    };
    const sids = ["a", "b", "c", "d", "e", "f", "g", "h"];

    function party(place: (i: number) => number, seed = 1) {
      const net = new Net<unknown>(crowd, { seed, frames: 1000 });
      const { host } = net;
      assert.ok(host);
      for (let i = 0; i < 200; i++) {
        host.spawn("rock", { x: i * 5, z: i % 9, hp: i });
        host.spawn("mob", { x: i * 5 + 2, z: -(i % 9) });
      }
      const heroes = sids.map((sid, i) => {
        net.add(sid, { lag: 80 });
        return host.spawn("hero", { owner: sid, x: place(i) });
      });
      net.advance(3000);
      return { net, host, heroes };
    }

    function sends(net: Net<unknown>, ms = 4000): number {
      const from = net.host?.stats.frames ?? 0;
      net.advance(ms);
      return ((net.host?.stats.frames ?? 0) - from) / (ms / 1000);
    }

    function right(net: Net<unknown>, label: string): void {
      const { host } = net;
      assert.ok(host);
      const aud: Map<string, { aud: { known: Set<number> } }> = Reflect.get(host, "players");
      for (const sid of net.peers.keys()) {
        const { world } = net.peer(sid);
        const known = [...(aud.get(sid)?.aud.known ?? [])].sort((x, y) => x - y);
        assert.deepEqual(world.entities.map((e) => e.id).sort((x, y) => x - y), known, `${label}: ${sid}`);
        const own = host.all("hero").find((e) => e.owner === sid);
        assert.ok(own);
        for (const e of host.all()) if (near(e.x, own.x, 78) && near(e.z, 0, 10)) assert.ok(known.includes(e.id), `${label}: ${sid} misses ${e.kind} ${e.id}`);
        for (const e of world.entities) {
          const real = host.get(e.id);
          assert.ok(real && near(e.x, real.x, 3) && near(Number(e.fields.hp), Number(real.hp), e.kind === "mob" ? 1 : 0), `${label}: ${sid} has another ${e.kind} ${e.id}`);
        }
      }
    }

    it("share their frames, and groups apart get one each", () => {
      for (const [groups, most] of [[1, 16], [2, 31], [8, 121]] as const) {
        const { net, host } = party((i) => 50 + (i % groups) * 120 + Math.floor(i / groups) * 3);
        const { syncs } = host.stats;
        const count = sends(net);
        assert.ok(count <= most, `${groups} groups: ${count} frames a second`);
        assert.equal(host.stats.syncs, syncs);
        right(net, `${groups} groups`);
      }
    });

    it("part and meet again without a resync, and share again", () => {
      const { net, host } = party((i) => 300 + i * 3);
      const { syncs } = host.stats;
      for (const [i, sid] of sids.entries()) net.peer(sid).world.input.set("move", { x: i < 4 ? -1 : 1, y: 0 });
      net.advance(4000);
      for (const sid of sids) net.peer(sid).world.input.set("move", { x: 0, y: 0 });
      net.advance(1000);
      right(net, "apart");
      const apart = sends(net);
      assert.ok(apart > 28 && apart <= 31, `apart: ${apart}`);
      for (const [i, sid] of sids.entries()) net.peer(sid).world.input.set("move", { x: i < 4 ? 1 : -1, y: 0 });
      net.advance(4000);
      for (const sid of sids) net.peer(sid).world.input.set("move", { x: 0, y: 0 });
      net.advance(1000);
      right(net, "together");
      const together = sends(net);
      assert.ok(together <= 16, `together: ${together}`);
      assert.equal(host.stats.syncs, syncs);
    });

    it("stay right while they come, go, lose frames and stand still for long", () => {
      for (let seed = 1; seed <= 12; seed++) {
        const { net, host } = party((i) => 100 + (i % 3) * 60, seed);
        const pick = <T>(list: readonly T[]): T => list[Math.floor(net.random() * list.length)] as T;
        const loss = pick([0.02, 0.08, 0.15]);
        for (const sid of sids) net.setFault(sid, { lag: pick([40, 150]), jitter: 20, lossDown: loss, lossUp: loss, dupe: 0.03, reorder: 0.02 });
        for (let i = 0; i < 30; i++) {
          const sid = pick(sids);
          const act = Math.floor(net.random() * 5);
          if (act === 0) net.cut(sid, pick([200, 1500]));
          else if (act === 1) host.focus(sid, pick([null, { x: net.random() * 900, y: 0, z: 0 }]));
          else if (act === 2) {
            net.remove(sid);
            net.add(sid, { lag: 80, lossDown: loss, lossUp: loss });
          } else net.peer(sid).world.input.set("move", { x: pick([-1, 0, 1]), y: 0 });
          net.advance(pick([50, 300, 1000]));
        }
        for (const sid of sids) {
          net.setFault(sid, { lag: 40 });
          net.peer(sid).world.input.set("move", { x: 0, y: 0 });
        }
        net.advance(6000);
        right(net, `seed ${seed}`);
        assert.deepEqual([...net.hostErrors, ...net.clientErrors], []);
      }
    });

    it("go on when one of them has no room left", () => {
      const { net, host } = party((i) => 300 + i * 3);
      const send: (data: Uint8Array, to?: readonly string[]) => boolean = Reflect.get(host, "port").send;
      let full = true;
      Reflect.get(host, "port").send = (data: Uint8Array, to?: readonly string[]) => (full && (!to || to.includes("h")) ? false : send(data, to));
      const mob = host.all("mob").find((e) => near(e.x, 300, 20));
      assert.ok(mob);
      for (let i = 0; i < 30; i++) {
        const before = net.peer("a").world.tick;
        const x = net.peer("a").world.get(mob.id)?.x;
        net.advance(200);
        assert.ok(net.peer("a").world.tick > before && net.peer("a").world.get(mob.id)?.x !== x, `${i}`);
      }
      full = false;
      net.advance(4000);
      right(net, "room again");
    });
  });
});
