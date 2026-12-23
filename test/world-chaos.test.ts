import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HostWorld, WorldDef } from "../src/world/index.js";
import { MOVER, slide, walk, type WalkData } from "./world-helpers.js";
import { Net } from "./world-net.js";

interface Log {
  epoch: number;
  applied: Set<string>;
  doubles: number;
}

function def(log: Log | null): WorldDef<WalkData> {
  return {
    axes: "xz",
    tick: 30,
    input: { move: "stick" },
    kinds: {
      runner: {
        own: MOVER,
        step(me, input, w) {
          if (log && w.app) {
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

const options = {
  setup: (host: HostWorld<WalkData>) => {
    host.data = { bounds: { r: 30 } };
    host.spawn("crate", { x: 2, z: -3, hp: 5 });
  },
  join: (host: HostWorld<WalkData>, sid: string) => {
    host.spawn("runner", { owner: sid, x: 0, z: 0 });
  },
  leave: (host: HostWorld<WalkData>, sid: string) => {
    host.drop(sid);
  },
};

function check(net: Net<WalkData>, tol = 0.02): string[] {
  const out: string[] = [];
  const host = net.host;
  if (!host) return ["no host"];
  const at = new Map(host.all().map((e) => [e.id, e]));
  const owners = host.all("runner").map((e) => e.owner ?? "");
  if (new Set(owners).size !== owners.length) out.push(`duplicate runners: ${owners.join(",")}`);
  const expected = [...net.peers.keys()].sort();
  if (owners.sort().join() !== expected.join()) out.push(`runners ${owners.join(",")} for players ${expected.join(",")}`);
  if (host.all("crate").length !== 1) out.push(`${host.all("crate").length} crates`);
  for (const p of net.peers.values()) {
    const w = p.world;
    if (!w.ready || w.reconnecting) out.push(`${p.sid} ready ${w.ready} reconnecting ${w.reconnecting}`);
    const ids = new Set<number>();
    for (const e of w.entities) {
      ids.add(e.id);
      const h = at.get(e.id);
      if (!h) out.push(`${p.sid} draws a ghost ${e.id}`);
      else if (Math.abs(e.x - h.x) > tol || Math.abs(e.z - h.z) > tol) out.push(`${p.sid} draws ${e.id} ${(e.x - h.x).toFixed(3)},${(e.z - h.z).toFixed(3)} off`);
    }
    for (const id of at.keys()) if (!ids.has(id)) out.push(`${p.sid} misses ${id}`);
  }
  return out;
}

function size(target: object, key: string): number {
  const v: unknown = Reflect.get(target, key);
  if (v instanceof Map || v instanceof Set) return v.size;
  if (Array.isArray(v)) return v.length;
  throw new Error(`${key} is not a collection`);
}

function leaks(net: Net<WalkData>): string[] {
  const out: string[] = [];
  const host = net.host;
  if (!host) return ["no host"];
  if (size(host, "players") !== net.peers.size) out.push(`host keeps ${size(host, "players")} players for ${net.peers.size}`);
  if (size(host, "audiences") > 1) out.push(`${size(host, "audiences")} audiences`);
  if (size(host, "gone") > 0) out.push("removed entities pile up");
  if (size(host, "dataVersions") > 4) out.push(`${size(host, "dataVersions")} data versions`);
  if (size(host, "ents") !== host.all().length) out.push("removed entities stay in the map");
  for (const p of net.peers.values()) {
    const w = p.world;
    for (const key of ["pendingCues", "hostCues", "inbox", "outbox", "fresh"]) if (size(w, key) > 0) out.push(`${p.sid} keeps ${size(w, key)} ${key}`);
    if (size(w, "ents") !== host.all().length) out.push(`${p.sid} keeps ${size(w, "ents")} entities`);
    if (size(w, "dataVersions") > 4) out.push(`${p.sid} keeps ${size(w, "dataVersions")} data versions`);
  }
  if (net.pending() > 40) out.push(`${net.pending()} timers pending`);
  return out;
}

function stick(net: Net<WalkData>): { x: number; y: number } {
  const r = net.random();
  if (r < 0.3) return { x: 0, y: 0 };
  return { x: Math.round((net.random() * 2 - 1) * 10) / 10, y: Math.round((net.random() * 2 - 1) * 10) / 10 };
}

function chaos(seed: number): { net: Net<WalkData>; log: Log; counts: Record<string, number> } {
  const log: Log = { epoch: 0, applied: new Set(), doubles: 0 };
  const net = new Net(def(log), { seed, ...options });
  let next = 0;
  for (let i = 0; i < 3; i++) net.add(`p${next++}`, { lag: 50 + 100 * i, jitter: 20 * i });
  net.advance(1500);
  const counts: Record<string, number> = {};
  let outage: "crash" | "link" | null = null;
  let outageEnd = 0;
  const end = net.t + 90000;
  while (net.t < end) {
    if (outage && net.t >= outageEnd) {
      if (outage === "crash") {
        log.epoch++;
        net.revive(net.random() < 0.8);
      } else net.linkBack();
      outage = null;
    }
    const roll = net.random();
    const peers = [...net.peers.values()];
    const any = peers[Math.floor(net.random() * peers.length)];
    let what = "input";
    if (roll < 0.35) {
      for (const p of peers) if (net.random() < 0.5) p.world.input.set("move", stick(net));
    } else if (roll < 0.45 && any) {
      what = "cut";
      net.cut(any.sid, 200 + net.random() * 4000);
    } else if (roll < 0.53 && any) {
      what = "lag";
      net.setFault(any.sid, { lag: net.random() * 500, jitter: net.random() * 100 });
    } else if (roll < 0.6 && any && !any.frozen) {
      what = "background";
      net.background(any.sid, 1000 + net.random() * 9000, net.random() < 0.5 ? 1000 : 0);
    } else if (roll < 0.66 && !outage) {
      what = "crash";
      outage = "crash";
      outageEnd = net.t + 500 + net.random() * 4000;
      net.crash();
    } else if (roll < 0.72 && !outage) {
      what = "link";
      outage = "link";
      outageEnd = net.t + 500 + net.random() * 4000;
      net.linkDown();
    } else if (roll < 0.8 && net.peers.size < 6) {
      what = "join";
      net.add(`p${next++}`, { lag: net.random() * 400, jitter: net.random() * 80 });
    } else if (roll < 0.87 && any && net.peers.size > 1) {
      what = "leave";
      net.remove(any.sid);
    } else if (any) {
      what = "loss";
      const f = { lag: 100 + net.random() * 300, jitter: net.random() * 80, lossDown: net.random() * 0.4, lossUp: net.random() * 0.4 };
      net.setFault(any.sid, f);
      const sid = any.sid;
      net.at(net.t + 500 + net.random() * 2500, () => {
        if (net.peers.has(sid)) net.setFault(sid, { lag: f.lag, jitter: f.jitter });
      });
    }
    counts[what] = (counts[what] ?? 0) + 1;
    net.advance(300 + net.random() * 1500);
  }
  if (outage === "crash") {
    log.epoch++;
    net.revive(true);
  } else if (outage === "link") net.linkBack();
  for (const p of net.peers.values()) {
    net.setFault(p.sid, { lag: p.fault.lag, jitter: p.fault.jitter });
    p.world.input.set("move", { x: 0, y: 0 });
  }
  net.advance(12000);
  return { net, log, counts };
}

describe("world networking chaos", () => {
  for (const seed of [101, 202, 303, 387, 404]) {
    it(`converges after drops, reconnects, restarts, lag, backgrounding, joins and leaves (seed ${seed})`, () => {
      const { net, log, counts } = chaos(seed);
      for (const key of ["cut", "crash", "link", "join", "leave", "background"]) assert.ok((counts[key] ?? 0) > 0, `the run had no ${key}: ${JSON.stringify(counts)}`);
      assert.deepEqual(check(net), [], JSON.stringify(counts));
      assert.deepEqual(leaks(net), []);
      assert.equal(log.doubles, 0, "an input ran twice");
      assert.deepEqual(net.hostErrors, []);
      assert.deepEqual(net.clientErrors, []);
    });
  }
});

describe("world networking over an hour", () => {
  it("keeps memory, trails and timers flat through an hour of play and the tick wrapping", () => {
    const net = new Net(def(null), { seed: 505, ...options });
    for (let i = 0; i < 3; i++) net.add(`p${i}`, { lag: 80 + 120 * i, jitter: 30 });
    for (const p of net.peers.values()) p.frameMs = 50;
    net.advance(2000);
    const samples: number[] = [];
    let next = 3;
    for (let minute = 0; minute < 60; minute++) {
      for (let k = 0; k < 12; k++) {
        for (const p of net.peers.values()) if (net.random() < 0.6) p.world.input.set("move", stick(net));
        net.advance(5000);
      }
      if (minute % 10 === 9) {
        const leaving = [...net.peers.keys()][0];
        if (leaving) net.remove(leaving);
        const p = net.add(`p${next++}`, { lag: 150, jitter: 30 });
        p.frameMs = 50;
      }
      samples.push(net.pending());
    }
    for (const p of net.peers.values()) p.world.input.set("move", { x: 0, y: 0 });
    net.advance(5000);
    const host = net.host;
    assert.ok(host);
    assert.ok(host.tick > 65536 + 30, `the tick wrapped (${host.tick})`);
    assert.deepEqual(check(net), []);
    assert.deepEqual(leaks(net), []);
    assert.ok(Math.max(...samples) <= 40, `timers peaked at ${Math.max(...samples)}`);
    assert.deepEqual(net.hostErrors, []);
    assert.deepEqual(net.clientErrors, []);
    for (const p of net.peers.values()) assert.ok(p.world.stats.fixes < 30, `${p.sid} had ${p.world.stats.fixes} fixes`);
  });
});
