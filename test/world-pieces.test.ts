import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestGame } from "../src/testing.js";
import { DOWN_FIX, DOWN_PART, DOWN_SYNC, SYNC_SET, UP_DELTAS, UP_PIECES } from "../src/world/codec.js";
import type { WorldDef } from "../src/world/index.js";
import { Net, type Peer } from "./world-net.js";

const def: WorldDef = {
  axes: "xz",
  rate: 15,
  kinds: {
    rock: { fields: { a: "int", b: "int" }, keep: false },
    mob: {
      fields: { hp: "int" },
      awake: true,
      keep: false,
      tick(me, w) {
        me.x = Math.fround(me.x + (w.tick % 60 < 30 ? 0.2 : -0.2));
      },
    },
  },
};

function big(rocks: number, mobs: number, seed = 1): Net<unknown> {
  const net = new Net<unknown>(def, {
    seed,
    setup: (host) => {
      for (let i = 0; i < rocks; i++) host.spawn("rock", { x: i % 200, z: i % 30, a: i, b: i });
      for (let i = 0; i < mobs; i++) host.spawn("mob", { x: i % 40, z: i % 30, hp: i });
    },
  });
  net.advance(3000);
  return net;
}

function filter(peer: Peer<unknown>, keep: (data: Uint8Array) => boolean): void {
  const receive = peer.world.receive.bind(peer.world);
  peer.world.receive = (raw) => {
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    if (keep(data)) receive(data);
  };
}

const piece = (data: Uint8Array): number => (data[0] === DOWN_PART && (data[1] ?? 0) >= SYNC_SET ? (data[2] ?? 0) : -1);

function same(net: Net<unknown>, sid: string, label: string): void {
  const { host } = net;
  assert.ok(host);
  const { world } = net.peer(sid);
  assert.ok(world.ready && !world.reconnecting, `${label}: ${sid} has no world`);
  assert.equal([...world.entities].length, [...host.all()].length, `${label}: ${sid} has another number of entities`);
  for (const e of host.all()) {
    const mine = world.get(e.id);
    const fields = (["a", "hp"] as const).every((key) => mine?.fields[key] === Reflect.get(e, key));
    assert.ok(mine && fields && Math.abs(mine.x - e.x) < 4, `${label}: ${sid} has another ${e.kind} ${e.id}`);
  }
}

describe("a world that comes in pieces", () => {
  it("sends only the lost pieces again, and nothing that moved meanwhile is missed", () => {
    for (const lost of [[0], [3], [99], [0, 1, 2, 5, 8]]) {
      const net = big(1500, 100);
      const peer = net.add("a", { lag: 80 });
      let count = 0;
      let again = 0;
      const seen = new Set<number>();
      filter(peer, (data) => {
        const i = piece(data);
        if (i < 0) return true;
        count = data[3] ?? 0;
        if (seen.has(i)) again++;
        const first = !seen.has(i);
        seen.add(i);
        return !(first && lost.some((n) => Math.min(n, count - 1) === i));
      });
      net.advance(900);
      assert.ok(count > 5, `${count} pieces`);
      assert.equal(again, lost.length);
      assert.equal(net.host?.stats.syncs, 1);
      assert.equal(peer.world.stats.syncs, 1);
      same(net, "a", `lost ${lost.join()}`);
      net.advance(3000);
      assert.equal(net.host?.stats.syncs, 1);
      same(net, "a", `lost ${lost.join()}, later`);
    }
  });

  it("gets a big world over a line that holds little at once", () => {
    const net = big(2300, 50);
    const peer = net.add("a", { lag: 80 });
    let held = 0;
    let at = 0;
    filter(peer, (data) => {
      held = Math.max(0, held - (net.t - at) * 100);
      at = net.t;
      if (held + data.length > 16_384) return false;
      held += data.length;
      return true;
    });
    net.advance(2500);
    same(net, "a", "small buffer");
    net.advance(6000);
    assert.equal(net.host?.stats.syncs, 1);
    same(net, "a", "small buffer, later");
  });

  it("sends a lost change again without sending the world again", () => {
    for (const lost of [1, 3]) {
      const net = big(600, 300);
      const peer = net.add("a", { lag: 80 });
      net.advance(3000);
      let left = lost;
      filter(peer, (data) => data[0] === DOWN_FIX || left-- <= 0);
      net.host?.spawn("rock", { a: 5, b: 5 });
      net.advance(700);
      same(net, "a", `${lost} lost`);
      net.advance(3000);
      assert.equal(net.host?.stats.syncs, 1);
      assert.equal(peer.world.stats.syncs, 1);
      same(net, "a", `${lost} lost, later`);
    }
  });

  it("never takes changes from before a late world for ones after it", () => {
    for (const rate of [10, 20, 30]) {
      for (let frames = 120; frames <= 260; frames += 20) {
        const net = new Net<unknown>({ ...def, rate, tick: 30 }, {
          frames: 1000,
          setup: (host) => {
            for (let i = 0; i < 30; i++) host.spawn("rock", { x: i, a: i });
            for (let i = 0; i < 5; i++) host.spawn("mob", { x: i, hp: i });
          },
        });
        const peer = net.add("a", { lag: 40 });
        net.advance(3000);
        const end = net.t + (frames * 1000) / rate;
        let lost = false;
        filter(peer, (data) => {
          if (data[0] === DOWN_SYNC || data[0] === DOWN_PART) return net.t > end;
          if (lost || data[0] === DOWN_FIX) return true;
          lost = true;
          return false;
        });
        net.setFault("a", { lag: 40, lossUp: 1 });
        net.at(end, () => net.setFault("a", { lag: 40 }));
        const label = `rate ${rate}, ${frames} frames late`;
        const [first, second] = net.host?.all() ?? [];
        assert.ok(first && second);
        net.advance(300);
        net.host?.remove(first);
        net.host?.set(second, { x: 30 });
        net.advance(200);
        net.host?.set(second, { x: 60 });
        net.advance(end - net.t + 2500);
        for (let i = 0; i < 40; i++) {
          net.advance(100);
          same(net, "a", label);
        }
      }
    }
  });

  it("starts over when a page never asks for pieces, as 5.18 does", () => {
    const net = big(1500, 50);
    const { host } = net;
    assert.ok(host);
    const receive = host.receive.bind(host);
    host.receive = (sid, data) => {
      const kind = new Uint8Array(data)[0];
      if (kind !== UP_PIECES && kind !== UP_DELTAS) receive(sid, data);
    };
    const peer = net.add("a", { lag: 80 });
    let dropped = false;
    filter(peer, (data) => {
      if (dropped || piece(data) !== 2) return true;
      dropped = true;
      return false;
    });
    net.advance(4000);
    assert.equal(host.stats.syncs, 2);
    same(net, "a", "no pieces");
  });

  it("shows the right zone when what came with the change of zone is lost", () => {
    for (const [rocks, apart, lost] of [[20, 0, "sync"], [20, 400, "sync"], [20, 1500, "sync"], [900, 0, "piece"], [900, 400, "piece"]] as const) {
      const net = new Net<unknown>(def, {
        setup: (host) => {
          for (const zone of [1, 2]) for (let i = 0; i < rocks; i++) host.spawn("rock", { x: i % 200, z: i % 30, a: i, b: zone, zone });
          for (let i = 0; i < 10; i++) host.spawn("mob", { x: i, z: i });
        },
        join: (host, sid) => host.zone(sid, [sid === "b" ? 2 : 1]),
      });
      net.add("b");
      if (apart) net.advance(apart);
      const peer = net.add("a", { lag: 80 });
      net.advance(4000);
      let left = 1;
      filter(peer, (data) => !((lost === "sync" ? data[0] === DOWN_SYNC : piece(data) === 1) && left-- > 0));
      net.host?.zone("a", [2]);
      net.advance(3000);
      const label = `${rocks} rocks, ${apart} ms apart, lost ${lost}`;
      assert.ok(left <= 0, label);
      const seen = peer.world.entities;
      assert.equal(seen.length, rocks + 10, label);
      assert.ok(seen.every((e) => e.kind === "mob" || e.fields.b === 2), label);
    }
  });

  it("stops nobody else when a page asks for the same changes all the time", () => {
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }, { name: "Bob" }, { name: "Cem" }], started: true, world: def });
    const { world } = t.game;
    for (const [sid, zone] of [["s1", 1], ["s2", 1], ["s3", 2]] as const) world.zone(sid, [zone]);
    let mob = 0;
    for (let i = 0; i < 200; i++) mob = world.spawn("mob", { x: i % 40, zone: 1 }).id;
    t.advance(5000);
    const players: Map<string, { syncTick: number }> = Reflect.get(world, "players");
    const tick = players.get("s1")?.syncTick ?? 0;
    const { world: other } = t.client("s2");
    let x = Number.NaN;
    let at = t.now();
    const before = world.stats.bytes;
    for (let i = 0; i < 600; i++) {
      world.receive("s1", Uint8Array.of(UP_DELTAS, (tick >> 8) & 255, tick & 255, 0, 255));
      t.advance(i % 3 ? 33 : 34);
      const now = other.get(mob)?.x ?? Number.NaN;
      if (now !== x) at = t.now();
      x = now;
      assert.ok(t.now() - at <= 500, `still for ${t.now() - at} ms`);
    }
    assert.ok((world.stats.bytes - before) / 20_000 < 80, `${world.stats.bytes - before} bytes`);
  });

  it("never mixes pieces of the world before a restart with the one after it", () => {
    const net = big(1500, 0);
    const peer = net.add("a", { lag: 80 });
    let half = true;
    filter(peer, (data) => !half || piece(data) < 3);
    net.advance(100);
    net.crash();
    half = false;
    net.advance(500);
    net.linkUp = false;
    net.revive();
    net.advance(500);
    net.linkBack();
    net.advance(600);
    same(net, "a", "restart");
    assert.ok(Math.abs(peer.world.tick - (net.host?.tick ?? 0)) < 10, `page at ${peer.world.tick}, app at ${net.host?.tick}`);
  });

  it("everyone gets there on any line, with reconnects and restarts in the middle", () => {
    for (let seed = 1; seed <= 16; seed++) {
      const net = big(0, 0, seed);
      const pick = <T>(list: readonly T[]): T => list[Math.floor(net.random() * list.length)] as T;
      const loss = pick([0, 0.01, 0.05, 0.15]);
      const rocks = pick([200, 800, 1500, 2300]);
      const mobs = pick([0, 100, 400]);
      const label = `seed ${seed}: ${rocks} rocks, ${mobs} mobs, loss ${loss}`;
      const fill = () => {
        for (let i = 0; i < rocks; i++) net.host?.spawn("rock", { x: i % 200, z: i % 30, a: i, b: i });
        for (let i = 0; i < mobs; i++) net.host?.spawn("mob", { x: i % 40, z: i % 30, hp: i });
      };
      fill();
      net.advance(3000);
      const fault = { lag: pick([20, 80, 300]), jitter: 20, lossDown: loss, lossUp: loss, dupe: pick([0, 0.05]), reorder: pick([0, 0.02]) };
      const from = net.t;
      for (const sid of ["a", "b"]) net.add(sid, fault);
      while (!(net.peer("a").world.ready && net.peer("b").world.ready) && net.t - from < 20_000) net.advance(50);
      const took = net.t - from;
      assert.ok(took <= (loss ? 12_000 : 1500), `${label}: joining took ${took} ms`);
      for (let i = 0; i < 6; i++) {
        net.advance(pick([50, 150, 400, 1500]));
        const act = pick(["cut", "link", "crash", "spawn", "none"]);
        if (act === "cut") net.cut(pick(["a", "b"]), pick([100, 700, 2500]));
        else if (act === "link") {
          net.linkDown();
          net.advance(300);
          net.linkBack();
        } else if (act === "crash") {
          net.crash();
          net.advance(400);
          net.revive();
          fill();
        } else if (act === "spawn") net.host?.spawn("rock", { a: 7, b: 7 });
      }
      net.advance(2500);
      for (const sid of ["a", "b"]) net.setFault(sid, { lag: fault.lag });
      net.advance(4500);
      for (const sid of ["a", "b"]) same(net, sid, label);
      assert.deepEqual(net.clientErrors, [], label);
      assert.deepEqual(net.hostErrors, [], label);
    }
  });

  it("comes back within seconds on a bad line while the wire is busy", () => {
    const t = createTestGame((game) => void game.wire, { players: [{ name: "Ann" }, { name: "Bob" }], started: true, world: def });
    const { world, wire } = t.game;
    for (let i = 0; i < 1500; i++) world.spawn("rock", { x: i % 200, z: i % 30, a: i, b: i });
    for (let i = 0; i < 100; i++) world.spawn("mob", { x: i % 40, z: i % 30 });
    const page = t.page("s1");
    void page.wire.open();
    page.lag(80, 20);
    t.advance(5000);
    page.lose(0.05);
    wire.send("land", new Uint8Array(600_000), { bulk: true, to: ["s1"] });
    const { world: mine } = t.client("s1");
    const waits: number[] = [];
    for (let i = 0; i < 12; i++) {
      t.advance(2500);
      mine.link(false);
      t.advance(300);
      const { syncs } = mine.stats;
      mine.link(true);
      const from = t.now();
      while (mine.stats.syncs === syncs && t.now() - from < 20_000) t.advance(50);
      waits.push(t.now() - from);
    }
    waits.sort((a, b) => a - b);
    assert.ok((waits[6] ?? 0) <= 1500 && (waits[11] ?? 0) <= 6000, waits.join(" "));
  });
});
