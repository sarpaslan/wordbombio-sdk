import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Writer } from "../src/world/codec.js";
import type { HostWorld, WorldDef } from "../src/world/index.js";
import { MOVER, pusher, slide, walk, type WalkData } from "./world-helpers.js";
import { Net, type NetOptions } from "./world-net.js";

interface Log {
  epoch: number;
  applied: Set<string>;
  doubles: number;
  clientSteps: number;
  on: boolean;
}

function newLog(on = true): Log {
  return { epoch: 0, applied: new Set(), doubles: 0, clientSteps: 0, on };
}

function runners(log: Log): WorldDef<WalkData> {
  return {
    axes: "xz",
    tick: 30,
    input: { move: "stick" },
    kinds: {
      runner: {
        own: MOVER,
        step(me, input, w) {
          if (!w.app) log.clientSteps++;
          else if (log.on) {
            const key = `${log.epoch}:${me.id}:${w.tick}`;
            if (log.applied.has(key)) log.doubles++;
            log.applied.add(key);
          }
          walk(me, input.move, w.dt);
          slide(me, undefined, w.data?.bounds);
        },
      },
      crate: { fields: { hp: "u8" } },
    },
  };
}

function spawner(keep: ReadonlySet<string> = new Set(), spectators: ReadonlySet<string> = new Set()): NetOptions<WalkData> {
  return {
    setup: (host) => {
      host.data = { bounds: { r: 40 } };
    },
    join: (host, sid) => {
      if (!spectators.has(sid)) host.spawn("runner", { owner: sid, x: 1, z: 1 });
    },
    leave: (host, sid) => {
      if (!keep.has(sid)) host.drop(sid);
    },
  };
}

function problems(net: Net<WalkData>, tol = 0.02): string[] {
  const out: string[] = [];
  const host = net.host;
  if (!host) return ["no host"];
  const where = new Map<number, { x: number; y: number; z: number }>();
  for (const e of host.all()) {
    const p = host.position(e);
    if (p) where.set(e.id, p);
  }
  const owned = new Map<string, number>();
  for (const e of host.all("runner")) if (e.owner) owned.set(e.owner, (owned.get(e.owner) ?? 0) + 1);
  for (const [sid, n] of owned) if (n > 1) out.push(`${sid} owns ${n} runners`);
  for (const p of net.peers.values()) {
    const w = p.world;
    if (!w.ready) out.push(`${p.sid} is not ready`);
    if (w.reconnecting) out.push(`${p.sid} is still reconnecting`);
    if (w.mismatch) out.push(`${p.sid} refused: ${w.mismatch}`);
    const seen = new Set<number>();
    for (const e of w.entities) {
      seen.add(e.id);
      const h = where.get(e.id);
      if (!h) {
        out.push(`${p.sid} draws ${e.kind} ${e.id}, which the app doesn't have`);
        continue;
      }
      if (Math.abs(e.x - h.x) > tol || Math.abs(e.z - h.z) > tol) out.push(`${p.sid} draws ${e.id} at ${e.x.toFixed(3)},${e.z.toFixed(3)}, the app has ${h.x.toFixed(3)},${h.z.toFixed(3)}`);
    }
    for (const id of where.keys()) if (!seen.has(id)) out.push(`${p.sid} misses ${id}`);
  }
  return out;
}

function still(net: Net<WalkData>): void {
  for (const p of net.peers.values()) p.world.input.set("move", { x: 0, y: 0 });
}

function sizeOf(target: object, key: string): number {
  const v: unknown = Reflect.get(target, key);
  if (v instanceof Map || v instanceof Set) return v.size;
  if (Array.isArray(v)) return v.length;
  throw new Error(`${key} is not a collection`);
}

function heldSids(host: HostWorld<WalkData>): Set<string> {
  const out = new Set<string>();
  const ents: unknown = Reflect.get(host, "ents");
  if (!(ents instanceof Map)) throw new Error("no ents");
  for (const e of ents.values()) {
    const held: unknown = Reflect.get(e, "held");
    if (held instanceof Map) for (const sid of held.keys()) if (typeof sid === "string") out.add(sid);
  }
  return out;
}

describe("world networking: a player's connection", () => {
  it("drops for half a second and comes back with every input applied once and nothing corrected", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 11, ...spawner() });
    const a = net.add("a", { lag: 120, jitter: 20 });
    net.add("b", { lag: 80 });
    net.advance(1500);
    const id = a.world.mine?.id;
    a.world.input.set("move", { x: 1, y: 0.3 });
    net.advance(700);
    net.cut("a", 500);
    net.advance(900);
    still(net);
    net.advance(3000);
    assert.deepEqual(problems(net), []);
    assert.equal(a.world.stats.fixes, 0, "inputs sent during the drop were resent and applied");
    assert.equal(a.world.stats.corrections, 0);
    assert.equal(a.world.mine?.id, id);
    assert.equal(log.doubles, 0);
  });

  it("drops for five seconds and comes back to the same entity, reconnecting then resynced, with no ghost", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 12, ...spawner() });
    const a = net.add("a", { lag: 200, jitter: 40 });
    const b = net.add("b", { lag: 60 });
    net.advance(1500);
    const id = a.world.mine?.id;
    const events: string[] = [];
    a.world.on("reconnecting", () => events.push("reconnecting"));
    a.world.on("resynced", () => events.push("resynced"));
    a.world.input.set("move", { x: -1, y: 0 });
    b.world.input.set("move", { x: 0, y: 1 });
    net.advance(500);
    net.cut("a", 5000);
    net.advance(2500);
    assert.equal(a.world.reconnecting, true);
    assert.ok(a.world.ready, "the world stays drawn while it reconnects");
    assert.ok(a.world.entities.length >= 2);
    net.advance(3000);
    still(net);
    net.advance(3000);
    assert.deepEqual(problems(net), []);
    assert.deepEqual(events, ["reconnecting", "resynced"]);
    assert.equal(a.world.mine?.id, id);
    assert.ok(a.world.stats.fixes <= 2, `${a.world.stats.fixes} fixes`);
    assert.equal(log.doubles, 0);
  });

  it("comes back past the room's window as a new seat: the old entity goes, one new one comes", () => {
    const net = new Net(runners(newLog()), { seed: 13, ...spawner() });
    net.add("a", { lag: 100 });
    const b = net.add("b", { lag: 100 });
    net.advance(1500);
    const old = net.host?.all("runner").find((e) => e.owner === "a")?.id;
    assert.ok(old);
    net.remove("a");
    net.advance(800);
    const a2 = net.add("a2", { lag: 100 });
    net.advance(2000);
    assert.deepEqual(problems(net), []);
    assert.equal(b.world.get(old), null);
    assert.deepEqual(net.host?.all("runner").map((e) => e.owner).sort(), ["a2", "b"]);
    assert.ok(a2.world.mine);
  });
});

describe("world networking: a backgrounded tab", () => {
  it("is back in step within two frames after a minute away, with no catch-up storm", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 21, ...spawner() });
    const a = net.add("a", { lag: 150, jitter: 30 });
    const b = net.add("b", { lag: 90 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    b.world.input.set("move", { x: 0, y: -1 });
    net.advance(800);
    net.background("a", 60000);
    net.advance(30000);
    b.world.input.set("move", { x: 0, y: 0 });
    net.advance(30000);
    const steps = log.clientSteps;
    const fixes = a.world.stats.fixes;
    net.advance(32);
    assert.ok(log.clientSteps - steps <= 8, `${log.clientSteps - steps} steps ran in the first two frames back`);
    const host = net.host;
    assert.ok(host);
    assert.ok(Math.abs(a.world.tick - host.tick) <= 10, `the client's tick is ${a.world.tick}, the app's ${host.tick}`);
    const bid = host.all("runner").find((e) => e.owner === "b");
    const seen = bid && a.world.get(bid.id);
    assert.ok(bid && seen && Math.abs(seen.z - bid.z) < 0.02, "others are where the app has them on the first frames back");
    net.advance(2000);
    assert.deepEqual(problems(net), []);
    assert.ok(a.world.stats.fixes - fixes <= 1, `${a.world.stats.fixes - fixes} fixes after coming back`);
    assert.equal(log.doubles, 0);
  });

  it("runs throttled at one frame a second without slow motion or a replay storm", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 22, ...spawner() });
    const a = net.add("a", { lag: 100 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(600);
    net.background("a", 20000, 1000);
    const steps = log.clientSteps;
    net.advance(20000);
    assert.ok(log.clientSteps - steps < 20 * 20, `${log.clientSteps - steps} steps in 20 throttled frames`);
    still(net);
    net.advance(3000);
    assert.deepEqual(problems(net), []);
    assert.ok(a.world.stats.fixes <= 3, `${a.world.stats.fixes} fixes`);
    assert.equal(log.doubles, 0);
  });
});

describe("world networking: presses and cues nobody was there for", () => {
  const def: WorldDef<WalkData> = {
    axes: "xz",
    input: { dash: "button" },
    cues: ["dash"],
    kinds: { runner: { step: (_me, input, w) => void (input.dash && w.cue("dash")) } },
  };

  it("fires no pile of old cues when a tab comes back, and no press from before the player had an entity", () => {
    const net = new Net(def, { seed: 23, join: (host, sid) => void (sid === "b" && host.spawn("runner", { owner: sid })) });
    const a = net.add("a", { lag: 80 });
    const b = net.add("b", { lag: 80 });
    net.advance(1500);
    const heard: boolean[] = [];
    a.world.on("cue", (c) => heard.push(c.mine));
    a.world.input.tap("dash");
    net.background("a", 30010);
    for (let i = 0; i < 30; i++) {
      b.world.input.tap("dash");
      net.advance(1000);
    }
    net.advance(500);
    assert.ok(heard.length <= 3, `${heard.length} cues at once`);
    net.host?.spawn("runner", { owner: "a" });
    net.advance(1000);
    assert.equal(heard.includes(true), false);
  });
});

describe("world input", () => {
  it("keeps the new keys when the old binding goes after them", () => {
    const net = new Net(runners(newLog()), { seed: 24, ...spawner() });
    const a = net.add("a");
    const page = new EventTarget();
    const old = a.world.input.bind(page, { keyTarget: page });
    a.world.input.bind(page, { keyTarget: page, keys: { move: ["KeyI", "KeyK", "KeyJ", "KeyL"] } });
    old();
    net.advance(500);
    page.dispatchEvent(Object.assign(new Event("keydown"), { code: "KeyL" }));
    net.advance(500);
    assert.ok((a.world.mine?.x ?? 0) > 1.5);
  });
});

describe("world networking: the app process", () => {
  it("crashes mid-match and comes back from kept bytes: reconnecting, then the same entities, with the plain spawn-on-join handler", () => {
    const log = newLog();
    const keep = new Set(["c"]);
    const net = new Net(runners(log), { seed: 31, ...spawner(keep) });
    const a = net.add("a", { lag: 140, jitter: 30 });
    const b = net.add("b", { lag: 70 });
    net.add("c", { lag: 70 });
    net.advance(1000);
    net.remove("c");
    a.world.input.set("move", { x: 1, y: 0 });
    b.world.input.set("move", { x: 0, y: 1 });
    net.advance(2000);
    still(net);
    net.advance(2500);
    const before = new Map(net.host?.all("runner").map((e) => [e.owner, { id: e.id, x: e.x, z: e.z }]));
    assert.equal(before.size, 3);
    const events: string[] = [];
    a.world.on("reconnecting", () => events.push("reconnecting"));
    a.world.on("resynced", () => events.push("resynced"));
    net.crash();
    net.advance(3000);
    assert.equal(a.world.reconnecting, true);
    assert.ok(a.world.ready && a.world.entities.length === 3, "the world stays on screen while the app is down");
    log.epoch++;
    net.revive(true);
    net.advance(1500);
    assert.deepEqual(problems(net), []);
    assert.deepEqual(events, ["reconnecting", "resynced"]);
    for (const owner of ["a", "b", "c"]) {
      const e = net.host?.all("runner").find((r) => r.owner === owner);
      const was = before.get(owner);
      assert.ok(e && was, `${owner} has a runner`);
      assert.equal(e.id, was.id);
      assert.ok(Math.abs(e.x - was.x) < 1e-3 && Math.abs(e.z - was.z) < 1e-3, `${owner}'s runner is where it was kept`);
    }
    a.world.input.set("move", { x: -1, y: 0 });
    net.advance(1200);
    still(net);
    net.advance(2500);
    assert.deepEqual(problems(net), []);
    assert.equal(log.doubles, 0);
  });

  it("drops the entities of players who left while it was down, and keeps the ones it kept on purpose", () => {
    const keep = new Set(["c"]);
    const net = new Net(runners(newLog()), { seed: 32, ...spawner(keep) });
    net.add("a", { lag: 50 });
    net.add("b", { lag: 50 });
    net.add("c", { lag: 50 });
    net.advance(800);
    net.remove("c");
    net.advance(2500);
    net.crash();
    net.remove("b");
    net.advance(1000);
    net.revive(true);
    net.advance(1500);
    assert.deepEqual(net.host?.all("runner").map((e) => e.owner).sort(), ["a", "c"]);
    assert.deepEqual(problems(net), []);
  });

  it("comes back with a fresh world when nothing was kept, and every screen resyncs to it", () => {
    const net = new Net(runners(newLog()), { seed: 33, ...spawner() });
    const a = net.add("a", { lag: 100 });
    net.add("b", { lag: 300, jitter: 60 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(1000);
    net.crash();
    net.advance(2000);
    net.revive(false);
    net.advance(500);
    still(net);
    net.advance(2500);
    assert.deepEqual(problems(net), []);
    assert.equal(net.host?.all("runner").length, 2);
  });

  it("reconnects its link and resumes the same world", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 41, ...spawner() });
    const a = net.add("a", { lag: 100, jitter: 20 });
    net.add("b", { lag: 200 });
    net.advance(1500);
    const host = net.host;
    const ids = host?.all().map((e) => e.id);
    a.world.input.set("move", { x: 0.5, y: 0.5 });
    net.advance(500);
    net.linkDown();
    net.advance(3000);
    assert.equal(a.world.reconnecting, true);
    net.linkBack();
    net.advance(800);
    still(net);
    net.advance(3000);
    assert.equal(net.host, host);
    assert.deepEqual(net.host?.all().map((e) => e.id), ids);
    assert.deepEqual(problems(net), []);
    assert.equal(log.doubles, 0);
  });

  it("runs input on time after the app was down for half a second", () => {
    const net = new Net(runners(newLog()), { seed: 34, ...spawner() });
    const a = net.add("a", { lag: 80 });
    net.advance(6000);
    net.host?.spawn("crate", { x: 3 });
    net.advance(300);
    net.crash();
    net.advance(500);
    net.revive(true);
    net.advance(1000);
    a.world.input.set("move", { x: -1, y: 0 });
    net.advance(400);
    const host = net.host;
    assert.ok(host);
    assert.ok(a.world.tick <= host.tick + 2, `the page is at tick ${a.world.tick}, the app at ${host.tick}`);
  });

  it("takes every command after the app was down twice in a row", () => {
    for (const lag of [40, 120, 200, 400]) for (const up of [50, 200, 350, 500, 900]) for (const down of [50, 300, 700]) {
      const net = new Net(runners(newLog()), { seed: 37, ...spawner() });
      const a = net.add("a", { lag });
      net.advance(4000);
      for (let i = 0; i < 2; i++) {
        net.crash();
        net.advance(down);
        net.revive(true);
        net.advance(i ? 2000 : up);
      }
      const { host } = net;
      assert.ok(host);
      const { dropped } = host.stats;
      a.world.input.set("move", { x: -1, y: 0 });
      net.advance(1000);
      assert.equal(host.stats.dropped - dropped, 0, `lag ${lag}, up for ${up} ms between two times down for ${down} ms`);
    }
  });

  it("lets a refused page in once the app runs the same world, with that world's data", () => {
    const now = runners(newLog());
    const net = new Net<WalkData>({ ...now, cues: ["old"] }, { seed: 35, setup: (host) => void (host.data = { bounds: { r: 9 } }) });
    const a = net.add("a", { lag: 80 }, now);
    const b = net.add("b", { lag: 80 });
    net.advance(1500);
    assert.ok(a.world.mismatch && b.world.data);
    net.crash();
    net.advance(500);
    net.revive(false, now);
    net.advance(2000);
    assert.ok(a.world.ready && a.world.mismatch === null);
    assert.ok(b.world.mismatch);
  });

  it("forgets the old world's data when the new one has none", () => {
    let first = true;
    const net = new Net(runners(newLog()), {
      seed: 36,
      setup: (host) => {
        if (first) host.data = { bounds: { r: 9 } };
        first = false;
      },
    });
    const a = net.add("a", { lag: 80 });
    net.advance(1500);
    assert.ok(a.world.data);
    net.crash();
    net.advance(1500);
    net.revive(false);
    net.advance(2000);
    assert.equal(a.world.data, undefined);
  });

  it("refuses a page running an older world definition and never runs its commands", () => {
    const log = newLog();
    const old = runners(log);
    const net = new Net(old, { seed: 51, ...spawner() });
    const a = net.add("a", { lag: 100 });
    net.advance(1500);
    const changed: WorldDef<WalkData> = { ...old, kinds: { ...old.kinds, gem: { fields: { v: "u8" } } } };
    const reasons: string[] = [];
    a.world.on("mismatch", ({ reason }) => reasons.push(reason));
    a.world.input.set("move", { x: 1, y: 0 });
    net.crash();
    net.advance(500);
    net.revive(false, changed);
    net.advance(3000);
    assert.equal(reasons.length, 1);
    assert.match(a.world.mismatch ?? "", /reload/);
    const e = net.host?.all("runner").find((r) => r.owner === "a");
    assert.ok(e);
    assert.equal(e.x, 1, "the stale page's commands were never run");
  });
});

describe("world networking: who's in the room", () => {
  it("handles joins, spectators and leaves at any moment with nothing left behind", () => {
    const spectators = new Set(["w0", "w3", "w6"]);
    const net = new Net(runners(newLog()), { seed: 61, ...spawner(new Set(), spectators) });
    net.add("a", { lag: 120 });
    net.add("b", { lag: 60 });
    net.advance(1000);
    for (let i = 0; i < 30; i++) {
      const sid = `w${i % 9}`;
      if (net.peers.has(sid)) net.remove(sid);
      else net.add(sid, { lag: 40 + (i % 5) * 60 });
      const p = net.peers.get(sid) ?? net.peers.get("a");
      p?.world.input.set("move", { x: (i % 3) - 1, y: 0.5 });
      net.advance(150 + (i % 4) * 170);
    }
    still(net);
    net.advance(3000);
    assert.deepEqual(problems(net), []);
    const host = net.host;
    assert.ok(host);
    const present = [...net.peers.keys()].filter((s) => !spectators.has(s)).sort();
    assert.deepEqual(host.all("runner").map((e) => e.owner).sort(), present);
    assert.equal(sizeOf(host, "players"), net.peers.size);
    assert.ok(sizeOf(host, "audiences") <= 1);
    for (const sid of heldSids(host)) assert.ok(net.peers.has(sid), `held changes of ${sid}, who left, are still kept`);
    for (const p of net.peers.values()) if (spectators.has(p.sid)) assert.equal(p.world.mine, null);
  });
});

describe("world networking: bad networks", () => {
  it("keeps one sync on an ordered link at 500 ms with 100 ms of jitter", () => {
    const net = new Net(runners(newLog()), { seed: 71, ...spawner() });
    const a = net.add("a", { lag: 500, jitter: 100 });
    const b = net.add("b", { lag: 500, jitter: 100 });
    net.advance(2000);
    a.world.input.set("move", { x: 1, y: 0.2 });
    b.world.input.set("move", { x: -0.4, y: -1 });
    net.advance(4000);
    still(net);
    net.advance(4000);
    assert.deepEqual(problems(net), []);
    assert.equal(a.world.stats.syncs, 1);
    assert.equal(b.world.stats.syncs, 1);
    assert.equal(a.world.stats.fixes + b.world.stats.fixes, 0);
  });

  it("plays on through a lost frame while it asks for it again", () => {
    const net = new Net(runners(newLog()), { seed: 81, ...spawner() });
    const a = net.add("a", { lag: 80 });
    const b = net.add("b", { lag: 80 });
    net.advance(1500);
    for (const p of [a, b]) p.world.input.set("move", { x: 1, y: 0 });
    net.advance(1000);
    net.setFault("a", { lag: 80, lossDown: 1 });
    net.at(net.t + 110, () => net.setFault("a", { lag: 80 }));
    let x = a.world.mine?.x ?? 0;
    for (let i = 0; i < 20; i++) {
      net.advance(48);
      const next = a.world.mine?.x ?? 0;
      assert.ok(a.world.ready && !a.world.reconnecting && next > x, `frame ${i}: ready ${a.world.ready}, ${x} to ${next}`);
      x = next;
    }
    still(net);
    net.advance(2000);
    assert.equal(a.world.stats.syncs, 1);
    assert.equal(a.world.stats.corrections, 0);
    assert.deepEqual(problems(net), []);
  });

  it("keeps its player moving through two losses within two seconds", () => {
    const net = new Net(runners(newLog()), { seed: 83, ...spawner() });
    const a = net.add("a", { lag: 80 });
    const b = net.add("b", { lag: 80 });
    net.advance(3500);
    for (const p of [a, b]) p.world.input.set("move", { x: 1, y: 0 });
    net.advance(1000);
    for (let i = 0; i < 2; i++) {
      net.setFault("a", { lag: 80, lossDown: 1 });
      net.advance(110);
      net.setFault("a", { lag: 80 });
      net.advance(390);
    }
    let x = a.world.mine?.x ?? 0;
    for (let i = 0; i < 40; i++) {
      net.advance(48);
      const next = a.world.mine?.x ?? 0;
      assert.ok(next > x, `frame ${i}: ${x} to ${next}`);
      x = next;
    }
  });

  it("puts a player who stopped between two losses where the app has them", () => {
    const def: WorldDef<WalkData> = {
      axes: "xz",
      input: { move: "axis" },
      kinds: { runner: { step: (me, input, w) => void (me.x += (typeof input.move === "number" ? input.move : 0) * 6.4 * w.dt) } },
    };
    const net = new Net(def, { seed: 85, ...spawner() });
    const a = net.add("a", { lag: 80 });
    net.advance(1500);
    a.world.input.set("move", 1);
    net.advance(500);
    net.cut("a", 70, false);
    net.advance(300);
    a.world.input.set("move", 0);
    net.cut("a", 340, false);
    net.advance(6000);
    assert.deepEqual(problems(net), []);
  });

  it("still sets a player right after it lost a correction of something that is gone now", () => {
    const def: WorldDef = {
      axes: "xz",
      tick: 30,
      input: { slip: "button" },
      kinds: {
        runner: {
          step(me, input, w) {
            if (input.slip) me.x += w.app ? 2 : 1;
          },
        },
      },
    };
    const net = new Net<unknown>(def, { seed: 77, join: (host, sid) => void host.spawn("runner", { owner: sid }) });
    const a = net.add("a", { lag: 100 });
    const body = net.host?.all("runner")[0]?.id ?? 0;
    const other = net.host?.spawn("runner", { owner: "a" });
    assert.ok(other);
    net.advance(2000);
    const off = (): number => Math.abs((a.world.get(body)?.x ?? NaN) - (net.host?.get(body)?.x ?? NaN));
    a.world.input.tap("slip");
    net.advance(3000);
    assert.ok(off() < 0.01, `off by ${off()}`);
    net.setFault("a", { lag: 100, lossDown: 1 });
    net.host?.set(other, { x: 5 });
    net.advance(200);
    net.setFault("a", { lag: 100 });
    net.host?.remove(other);
    net.advance(5000);
    a.world.input.tap("slip");
    net.advance(5000);
    assert.equal(a.world.entities.length, 1);
    assert.ok(off() < 0.01, `off by ${off()} after the lost correction`);
  });

  it("never steps its player back when the link gets slower for good", () => {
    const net = new Net(runners(newLog()), { seed: 84, join: (host, sid) => void host.spawn("runner", { owner: sid, x: -100 }) });
    const a = net.add("a", { lag: 40 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(1000);
    const from = { ...(a.world.mine ?? { x: 0, tick: 0 }) };
    net.advance(500);
    const mine = a.world.mine;
    assert.ok(mine);
    const pace = (mine.x - from.x) / (mine.tick - from.tick);
    net.setFault("a", { lag: 400 });
    let { x } = mine;
    for (let i = 0; i < 1500; i++) {
      net.advance(16);
      assert.ok(mine.x > x - 0.01, `frame ${i}: ${x} to ${mine.x}`);
      assert.ok(Math.abs(mine.x - from.x - pace * (mine.tick - from.tick)) < 0.01, `frame ${i}: drawn at ${mine.x} for tick ${mine.tick}`);
      ({ x } = mine);
    }
  });

  for (const speed of [undefined, 6.4]) {
    const def = runners(newLog());
    it(`walks a player whose connection stalled back to their place instead of jumping them there, ${speed ? "with" : "without"} a speed`, () => {
      const net = new Net({ ...def, kinds: { ...def.kinds, runner: { ...def.kinds.runner, speed } } }, { seed: 82, ...spawner() });
      const a = net.add("a", { lag: 80 });
      const b = net.add("b", { lag: 80 });
      net.advance(1500);
      const id = b.world.mine?.id ?? 0;
      b.world.input.set("move", { x: 1, y: 0 });
      net.advance(1500);
      b.upAt = b.downAt = net.t + 700;
      let x = a.world.get(id)?.x ?? 0;
      let fastest = 0;
      for (let i = 0; i < 180; i++) {
        net.advance(16);
        const next = a.world.get(id)?.x ?? 0;
        fastest = Math.max(fastest, (next - x) / 0.016);
        x = next;
      }
      assert.ok(fastest > 7 && fastest < 6.4 * 3, `a saw b at ${fastest} units a second`);
      still(net);
      net.advance(2000);
      assert.deepEqual(problems(net), []);
    });
  }

  it("survives loss bursts, duplicates and reordering both ways and converges once they stop", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 72, ...spawner() });
    const a = net.add("a", { lag: 300, jitter: 80 });
    const b = net.add("b", { lag: 100 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    b.world.input.set("move", { x: 0, y: 1 });
    net.setFault("a", { lag: 500, jitter: 100, lossDown: 0.4 });
    net.advance(2000);
    net.setFault("a", { lag: 500, jitter: 100, lossUp: 0.4 });
    net.advance(2000);
    net.setFault("a", { lag: 300, jitter: 100, dupe: 0.3, reorder: 0.3 });
    net.setFault("b", { lag: 100, jitter: 50, dupe: 0.2, reorder: 0.2 });
    net.advance(2000);
    a.world.input.set("move", { x: -1, y: -1 });
    net.advance(1500);
    net.setFault("a", { lag: 300, jitter: 80 });
    net.setFault("b", { lag: 100 });
    still(net);
    net.advance(5000);
    assert.deepEqual(problems(net), []);
    assert.ok(a.world.stats.asks < 40, `${a.world.stats.asks} asks`);
    assert.equal(log.doubles, 0);
  });

  it("stretches its frames when the room's budget is spent and never wedges", () => {
    const net = new Net(runners(newLog()), { seed: 73, frames: 5, ...spawner() });
    const peers = ["a", "b", "c", "d"].map((sid, i) => net.add(sid, { lag: 80 * i, jitter: 20 }));
    net.advance(2500);
    peers.forEach((p, i) => p.world.input.set("move", { x: i % 2 ? 1 : -1, y: i < 2 ? 1 : -1 }));
    const sent = net.sentDown;
    net.advance(4000);
    assert.ok(net.sentDown - sent >= 18, "the budget ran out");
    still(net);
    net.advance(6000);
    assert.equal(net.refusedDown, 0);
    assert.deepEqual(problems(net), []);
  });
});

function commands(t: number, runs: number, n: number, input: number[]): Uint8Array {
  const w = new Writer(512);
  w.u8(1);
  w.u16(t);
  w.u8(0);
  w.u16(t);
  w.u8(0);
  w.u8(runs);
  for (let i = 0; i < runs; i++) {
    w.u8(n);
    for (const b of input) w.u8(b);
  }
  return w.finish();
}

describe("world networking: hostile input", () => {
  it("can't crash the app or reach other players with malformed or abusive frames", () => {
    const log = newLog();
    const net = new Net(runners(log), { seed: 81, ...spawner() });
    const a = net.add("a", { lag: 100 });
    const b = net.add("b", { lag: 150 });
    net.add("x", { lag: 0 });
    net.advance(1500);
    const host = net.host;
    assert.ok(host);
    a.world.input.set("move", { x: 1, y: 0 });
    b.world.input.set("move", { x: 0, y: -1 });
    const start = host.tick;
    const commandsBefore = host.stats.commands;
    for (let i = 0; i < 300; i++) {
      const kind = i % 6;
      let frame: Uint8Array;
      if (kind === 0) {
        frame = new Uint8Array(1 + Math.floor(net.random() * 127));
        for (let j = 0; j < frame.length; j++) frame[j] = Math.floor(net.random() * 256);
        frame[0] = 1 + Math.floor(net.random() * 4);
      } else if (kind === 1) frame = commands(host.tick, 255, 127, [127, 127]);
      else if (kind === 2) frame = commands(host.tick - 50, 40, 100, [129, 128]);
      else if (kind === 3) frame = Uint8Array.of(3, 0, 0, 0, 0);
      else if (kind === 4) {
        const w = new Writer(64);
        w.u8(1);
        w.u16(host.tick);
        w.u8(0);
        w.u16(host.tick + 30000);
        w.u8(255);
        w.u8(1);
        w.u8(1);
        w.u8(127);
        w.u8(127);
        w.u8(255);
        for (let j = 0; j < 8; j++) w.f32(Number.NaN);
        frame = w.finish();
      } else frame = Uint8Array.of(2, 0, 0, 0, 3, 1, 255, 255, 127, 127);
      assert.doesNotThrow(() => host.receive("x", frame));
      net.advance(33);
    }
    still(net);
    net.advance(3000);
    const ticks = host.tick - start;
    const xs = host.all("runner").find((e) => e.owner === "x");
    assert.ok(xs && Math.hypot(xs.x, xs.z) <= 40, "x stayed inside the bounds");
    assert.ok(host.stats.commands - commandsBefore <= 3 * (ticks + 80), `${host.stats.commands - commandsBefore} commands in ${ticks} ticks`);
    assert.deepEqual(net.hostErrors.filter((e) => !/does not match/.test(e.message)), []);
    assert.equal(a.world.stats.fixes + b.world.stats.fixes, 0);
    const others = problems(net).filter((p) => !p.startsWith("x "));
    assert.deepEqual(others, []);
    assert.equal(log.doubles, 0);
  });
});

describe("world networking: stale and departed players", () => {
  it("runs no command from a player it hasn't synced, and syncs them instead", () => {
    const net = new Net(runners(newLog()), { seed: 95, ...spawner() });
    net.add("a", { lag: 100 });
    net.advance(1500);
    const host = net.host;
    assert.ok(host);
    const e = host.all("runner").find((r) => r.owner === "a");
    assert.ok(e);
    host.leave("a");
    host.join("a");
    const syncs = host.stats.syncs;
    host.receive("a", commands(host.tick, 1, 3, [127, 0]));
    assert.equal(host.get(e.id)?.x, 1, "commands from before the sync didn't run");
    net.advance(100);
    assert.ok(host.stats.syncs > syncs, "the app pushed a sync");
  });

  it("forgets a departed player's held changes", () => {
    const net = new Net(pusher, {
      seed: 96,
      join: (host, sid) => {
        host.spawn("runner", { owner: sid, x: 0, z: 0 });
      },
      leave: (host, sid) => host.drop(sid),
    });
    const a = net.add("a", { lag: 200 });
    net.add("b", { lag: 50 });
    const host = net.host;
    assert.ok(host);
    host.spawn("crate", { x: 0.6, z: 0 });
    net.advance(1500);
    a.world.input.set("move", { x: 1, y: 0 });
    net.advance(150);
    assert.ok(heldSids(host).has("a"), "a's push is held");
    net.remove("a");
    net.advance(100);
    assert.equal(heldSids(host).has("a"), false);
  });
});

describe("world networking: entities", () => {
  it("shows a new entity where the app put it from its first frame, never at the origin", () => {
    const net = new Net(runners(newLog()), { seed: 91, ...spawner() });
    const a = net.add("a", { lag: 200, jitter: 30 });
    const seen: string[] = [];
    a.world.on("add", (e) => {
      if (e.x === 0 && e.z === 0) seen.push(`add ${e.kind} ${e.id}`);
    });
    for (let round = 0; round < 4; round++) {
      const host = net.host;
      assert.ok(host);
      for (const c of host.all("crate")) host.remove(c);
      for (let k = 0; k < 4; k++) host.spawn("crate", { x: 3 + k, z: 2 });
      for (let s = 0; s < 150; s++) {
        net.advance(5);
        for (const e of a.world.entities) if (e.x === 0 && e.z === 0) seen.push(`${net.t}: ${e.kind} ${e.id}`);
      }
    }
    assert.deepEqual(seen, []);
  });

  it("never lets two entities become each other's parent, on either half", () => {
    const hop: WorldDef = {
      axes: "xz",
      tick: 30,
      input: { move: "stick", land: "button" },
      kinds: {
        dog: {
          own: MOVER,
          step(me, input, w) {
            walk(me, input.move, w.dt);
            if (!input.land || me.parent !== null) return;
            for (const o of w.all("dog")) {
              if (o.id === me.id || o.parent !== null) continue;
              const dx = me.x - o.x;
              const dz = me.z - o.z;
              if (dx * dx + dz * dz > 4) continue;
              me.parent = o.id;
              me.x = dx;
              me.z = dz;
              me.y = 1;
              return;
            }
          },
        },
      },
    };
    const net = new Net<unknown>(hop, {
      seed: 92,
      join: (host, sid) => {
        host.spawn("dog", { owner: sid, x: sid === "a" ? 0 : 1, z: 0 });
      },
    });
    const a = net.add("a", { lag: 300, jitter: 50 });
    const b = net.add("b", { lag: 300, jitter: 50 });
    net.advance(1500);
    const host = net.host;
    assert.ok(host);
    const cycle = (up: (id: number) => number | null, id: number): boolean => {
      let p = up(id);
      for (let i = 0; i < 8 && p !== null; i++) {
        if (p === id) return true;
        p = up(p);
      }
      return false;
    };
    let worst = 0;
    for (let k = 0; k < 6; k++) {
      a.world.input.tap("land");
      b.world.input.tap("land");
      for (let s = 0; s < 40; s++) {
        net.advance(25);
        for (const d of host.all("dog")) assert.ok(!cycle((id) => host.get(id)?.parent ?? null, d.id), "the app has a parent loop");
        for (const p of [a, b]) for (const e of p.world.entities) worst = Math.max(worst, Math.abs(e.x), Math.abs(e.y), Math.abs(e.z));
      }
      for (const d of host.all("dog")) host.set(d, { parent: null, x: d.owner === "a" ? 0 : 1, y: 0, z: 0 });
      net.advance(800);
    }
    assert.ok(worst < 5, `an entity was drawn ${worst} units out`);
    const [d1, d2] = host.all("dog");
    assert.ok(d1 && d2);
    host.set(d1, { parent: d2.id });
    host.set(d2, { parent: d1.id });
    assert.equal(host.get(d2.id)?.parent, null, "set refuses a loop");
    assert.equal(net.hostErrors.filter((e) => /parent/.test(e.message)).length, 1);
  });
});
