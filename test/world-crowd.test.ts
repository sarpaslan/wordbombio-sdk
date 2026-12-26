import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestGame } from "../src/testing.js";
import { hostWorld, joinWorld, type ClientWorld, type Ent, type HostPort, type HostWorld, type WorldDef } from "../src/world/index.js";

const REACH = 40;
const def: WorldDef = {
  axes: "xyz",
  size: 20_000,
  unit: 0.02,
  tick: 20,
  rate: 20,
  input: { move: "stick", hit: "button" },
  cues: ["puff", "hit"],
  kinds: {
    clock: { fields: { day: "int" } },
    hero: {
      near: REACH,
      fields: { hp: "int", face: "angle" },
      step(me, input, w) {
        const move = input.move as { x: number; y: number };
        me.x += move.x * 5 * w.dt;
        me.z += move.y * 5 * w.dt;
        if (move.x || move.y) me.face = w.kit.atan2(move.x, move.y);
        w.each("post", (post) => {
          if (Math.abs(post.x - me.x) < 1 && Math.abs(post.z - me.z) < 1) me.x += 0.5;
        });
      },
    },
    mob: {
      near: REACH,
      fields: { hp: "int", face: "angle", act: "u8" },
      tick(me, w) {
        if (!me.act) return;
        const a = (w.tick + Number(me.id) * 7) / 30;
        me.x += w.kit.cos(a) * 3 * w.dt;
        me.z += w.kit.sin(a) * 3 * w.dt;
        me.face = a % 3;
      },
    },
    post: { near: REACH, fields: {} },
    raft: { near: REACH, fields: { load: "int" }, tick: (me, w) => void (me.x += 2 * w.dt) },
  },
};

interface Net {
  now: number;
  host: HostWorld;
  pages: Map<string, ClientWorld>;
  sent: Map<string, number>;
  run(ms: number, each?: () => void): void;
  join(sid: string): ClientWorld;
  leave(sid: string): void;
}

function net(loss: () => boolean, busy: () => boolean, each: number | undefined, shape: WorldDef = def): Net {
  const pages = new Map<string, ClientWorld>();
  const sent = new Map<string, number>();
  const timers = new Set<{ at: number; run: () => void }>();
  const post: { at: number; run: () => void }[] = [];
  const later = (run: () => void) => void post.push({ at: self.now + 30, run });
  const port: HostPort = {
    strict: true,
    keeps: false,
    now: () => self.now,
    kept: () => null,
    keep: () => {},
    limits: () => ({ frames: 60, bytes: 4096, ...(each ? { each } : {}) }),
    send: (data, to) => {
      if (busy()) return false;
      const copy = data.slice();
      for (const sid of to ?? pages.keys()) {
        sent.set(sid, (sent.get(sid) ?? 0) + copy.length);
        if (!loss()) later(() => pages.get(sid)?.receive(copy));
      }
      return true;
    },
    wait: (ms, run) => {
      const timer = { at: self.now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  };
  const self: Net = {
    now: 1_000_000,
    pages,
    sent,
    host: undefined as unknown as HostWorld,
    join(sid) {
      const page = joinWorld(shape, {
        now: () => self.now,
        me: () => sid,
        limits: () => ({ frames: 30, bytes: 128 }),
        send: (data) => {
          const copy = data.slice();
          if (!loss()) later(() => self.host.receive(sid, copy));
          return true;
        },
      });
      pages.set(sid, page);
      self.host.join(sid, { name: sid, language: "en-US", look: "" });
      return page;
    },
    leave(sid) {
      pages.get(sid)?.dispose();
      pages.delete(sid);
      self.host.leave(sid);
    },
    run(ms, each) {
      const end = self.now + ms;
      while (self.now < end) {
        self.now += 5;
        for (const timer of [...timers]) if (timer.at <= self.now && timers.delete(timer)) timer.run();
        while (post[0] && post[0].at <= self.now) post.shift()?.run();
        if (self.now % 15 === 0) for (const page of pages.values()) page.update(self.now);
        if (self.now % 50 === 0) each?.();
      }
    },
  };
  self.host = hostWorld(shape, port);
  return self;
}

function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function placeOf(host: HostWorld, e: Ent): { x: number; y: number; z: number } {
  return host.position(e) ?? { x: 0, y: 0, z: 0 };
}

function compare(net: Net, sid: string, far: number): string[] {
  const { host } = net;
  const page = net.pages.get(sid);
  const wrong: string[] = [];
  if (!page) return ["no page"];
  const mine = host.all().filter((e) => e.owner === sid);
  const heroes = mine.filter((e) => e.kind === "hero").map((e) => placeOf(host, e));
  const shown = new Map(page.entities.map((e) => [e.id, e]));
  for (const e of host.all()) {
    const at = placeOf(host, e);
    const d = Math.min(...heroes.map((h) => Math.hypot(h.x - at.x, h.y - at.y, h.z - at.z)));
    const seen = shown.get(e.id);
    if (!seen) {
      if (e.owner === sid || e.kind === "clock" || d < REACH - 1) wrong.push(`${sid} misses ${e.kind} ${e.id} at ${d.toFixed(1)}`);
      continue;
    }
    shown.delete(e.id);
    if (e.kind !== "clock" && d > REACH * 1.2 + 1 && e.owner !== sid && !host.all().some((o) => o.parent === e.id)) wrong.push(`${sid} still sees ${e.kind} ${e.id} at ${d.toFixed(1)}`);
    if (seen.owner !== e.owner) wrong.push(`${sid} has owner ${seen.owner} of ${e.id}, not ${e.owner}`);
    if (seen.parent !== e.parent) wrong.push(`${sid} has parent ${seen.parent} of ${e.id}, not ${e.parent}`);
    if (Math.hypot(seen.x - at.x, seen.y - at.y, seen.z - at.z) > far) wrong.push(`${sid} has ${e.kind} ${e.id} ${Math.hypot(seen.x - at.x, seen.y - at.y, seen.z - at.z).toFixed(2)} off`);
    for (const [name, v] of Object.entries(seen.fields)) if (Math.abs(v - Number(e[name])) > (name === "face" ? 0.03 : 0) && !(name === "face" && Math.abs(Math.abs(v - Number(e[name])) - 2 * Math.PI) < 0.03)) wrong.push(`${sid} has ${name} ${v} of ${e.kind} ${e.id}, not ${String(e[name])}`);
  }
  for (const e of shown.values()) wrong.push(`${sid} still has ${e.kind} ${e.id}`);
  return wrong;
}

describe("crowds in a shared world", () => {
  it("shows every page the right things after random play with loss, refusals and a tiny budget", () => {
    for (const seed of [1, 2, 3, 4, 5, 8, 28, 50, 99, 103, 104]) {
      const random = seeded(seed);
      const pick = <T>(list: readonly T[]): T | undefined => list[Math.floor(random() * list.length)];
      let calm = false;
      const n = net(() => !calm && seed < 10 && seed % 3 === 0 && random() < 0.1, () => !calm && (seed % 4 === 0 || seed >= 10) && random() < 0.05, seed % 2 || seed >= 10 ? 700 : undefined);
      const { host } = n;
      const errors: string[] = [];
      host.on("error", (e) => errors.push(e.message));
      const spot = () => ({ x: pick([0, 0, 0, 30, 60, 5000]) ?? 0, y: 0, z: (random() - 0.5) * 40 });
      host.spawn("clock", { day: 1 });
      for (let i = 0; i < 40; i++) host.spawn("mob", { ...spot(), act: random() < 0.7 ? 1 : 0, hp: i });
      for (let i = 0; i < 10; i++) host.spawn("post", spot());
      let sids = 0;
      const enter = () => {
        const sid = `p${++sids}`;
        n.join(sid);
        if (random() < 0.9) host.spawn("hero", { owner: sid, ...spot(), hp: 9 });
      };
      for (let i = 0; i < 6; i++) enter();
      n.run(12_000, () => {
        for (const page of n.pages.values()) if (random() < 0.1) page.input.set("move", random() < 0.4 ? { x: 0, y: 0 } : { x: random() * 2 - 1, y: random() * 2 - 1 });
        if (random() > 0.35) return;
        const all = host.all();
        const e = pick(all.filter((o) => o.kind !== "clock"));
        const what = Math.floor(random() * 12);
        if (!e) return;
        if (what === 0) host.set(e, { ...spot(), parent: null });
        else if (what === 1) host.set(e, "hp" in e ? { hp: Math.floor(random() * 100) } : { y: random() });
        else if (what === 2 && e.kind === "mob") host.set(e, { act: random() < 0.6 ? 1 : 0 });
        else if (what === 3 && e.kind !== "hero") host.remove(e);
        else if (what === 4) host.spawn("mob", { ...spot(), act: 1 });
        else if (what === 5 && e.kind === "mob") host.give(e, pick([...n.pages.keys(), null]) ?? null);
        else if (what === 6) {
          const raft = pick(host.all("raft")) ?? host.spawn("raft", spot());
          if (e.kind !== "raft") host.set(e, { parent: raft.id, x: 1, y: 1, z: 0 });
        } else if (what === 7 && e.parent !== null) {
          const at = placeOf(host, e);
          host.set(e, { parent: null, ...at });
        } else if (what === 8 && n.pages.size < 9) enter();
        else if (what === 9 && n.pages.size > 4) {
          const sid = pick([...n.pages.keys()]) ?? "";
          n.leave(sid);
          if (random() < 0.7) host.drop(sid);
        } else if (what === 10) host.set(host.all("clock")[0] ?? 0, { day: Math.floor(random() * 50) });
      });
      calm = true;
      for (const page of n.pages.values()) page.input.set("move", { x: 0, y: 0 });
      for (const e of host.all("mob")) host.set(e, { act: 0 });
      for (const e of host.all("raft")) host.remove(e);
      n.run(12_000);
      assert.deepEqual([...n.pages.keys()].flatMap((sid) => compare(n, sid, 0.12)), [], `seed ${seed}`);
      assert.deepEqual(errors, [], `seed ${seed}`);
      host.dispose();
    }
  });

  interface Watched {
    late: number;
    step: number;
    far: number;
  }

  function watch(n: Net, sid: string, ids: readonly number[], ms: number): Map<number, Watched> {
    const past = new Map<number, { at: number; x: number; z: number }[]>();
    const seen = new Map<number, { at: number; x: number; z: number }[]>();
    const steps = new Map<number, number>();
    const page = n.pages.get(sid);
    n.run(ms, () => {
      for (const id of ids) {
        const e = n.host.get(id);
        const shown = page?.get(id);
        if (!e || !shown) continue;
        const list = seen.get(id) ?? [];
        const last = list.at(-1);
        if (last) steps.set(id, Math.max(steps.get(id) ?? 0, Math.hypot(shown.x - last.x, shown.z - last.z) / (n.now - last.at)));
        list.push({ at: n.now, x: shown.x, z: shown.z });
        seen.set(id, list);
        past.set(id, [...(past.get(id) ?? []), { at: n.now, x: e.x, z: e.z }]);
      }
    });
    return new Map(ids.map((id) => {
      const was = past.get(id) ?? [];
      const now = (seen.get(id) ?? []).slice(-60);
      let best = { late: Number.NaN, far: Infinity };
      for (let k = 0; k < 30; k++) {
        let sum = 0;
        let count = 0;
        for (const s of now) {
          const i = was.findIndex((w) => w.at === s.at) - k;
          const w = was[i];
          if (!w) continue;
          sum += Math.hypot(w.x - s.x, w.z - s.z);
          count++;
        }
        if (count && sum / count < best.far) best = { late: k * 50, far: sum / count };
      }
      return [id, { ...best, step: (steps.get(id) ?? 0) * 1000 }];
    }));
  }

  function crowd(n: Net, each: (i: number) => Partial<Ent>): number[] {
    n.join("me");
    n.host.spawn("hero", { owner: "me", hp: 9 });
    return Array.from({ length: 120 }, (_, i) => {
      const d = 2 + i * 0.28;
      return n.host.spawn("mob", { x: Math.cos(i * 2.4) * d, z: Math.sin(i * 2.4) * d, act: 1, ...each(i) }).id;
    });
  }

  it("keeps a crowd inside the budget, with near ones at the full rate and far ones slower but smooth", () => {
    const n = net(() => false, () => false, undefined);
    const ids = crowd(n, () => ({}));
    n.run(6000);
    const from = n.sent.get("me") ?? 0;
    const seen = watch(n, "me", ids, 10_000);
    const rate = ((n.sent.get("me") ?? 0) - from) / 10;
    assert.ok(rate < 8 * 1024 * 1.1, `${Math.round(rate)} bytes a second`);
    assert.ok(rate > 8 * 1024 * 0.5, `only ${Math.round(rate)} bytes a second`);
    const near = ids.slice(0, 12).map((id) => seen.get(id)?.late ?? Infinity);
    const far = ids.slice(-12).map((id) => seen.get(id)?.late ?? 0);
    assert.ok(Math.max(...near) <= 350, `near ones are ${near.join(" ")} ms late`);
    assert.ok(Math.min(...far) >= Math.max(...near) + 100, `far ones are ${far.join(" ")} ms late`);
    for (const id of ids) {
      const one = seen.get(id);
      assert.ok(one && one.far < 0.16, `${id} is ${one?.far.toFixed(2)} off its path`);
      assert.ok(one.step < 3 * 1.6, `${id} moved at ${one.step.toFixed(1)} a second`);
    }
    n.host.dispose();
  });

  it("gives what the game prefers the full rate, however far away", () => {
    const n = net(() => false, () => false, undefined);
    const ids = crowd(n, (i) => ({ hp: i >= 115 ? 1 : 0 }));
    n.host.prefer((e, sid) => (sid === "me" && e.hp === 1 ? Infinity : 1));
    n.run(8000);
    const seen = watch(n, "me", ids, 6000);
    const loved = ids.slice(115).map((id) => seen.get(id)?.late ?? Infinity);
    const other = ids.slice(100, 115).map((id) => seen.get(id)?.late ?? 0);
    assert.ok(Math.max(...loved) + 50 <= Math.min(...other), `preferred ${loved.join(" ")}, others ${other.join(" ")}`);
    n.host.dispose();
  });

  it("keeps a fight at the full rate in a crowd that has used up its budget", () => {
    const n = net(() => false, () => false, undefined, { ...def, budget: 1 });
    const ids = crowd(n, () => ({}));
    n.host.prefer((_, sid, distance) => (sid === "me" && distance < 16 ? Infinity : 1));
    n.run(8000);
    const seen = watch(n, "me", ids, 6000);
    const near = ids.slice(0, 35).map((id) => seen.get(id)?.late ?? Infinity);
    const far = ids.slice(80).map((id) => seen.get(id)?.late ?? 0);
    assert.ok(Math.max(...near) <= 350, `near ones are ${near.join(" ")} ms late`);
    assert.ok(Math.min(...far) >= 600, `far ones are ${far.join(" ")} ms late`);
    n.host.dispose();
  });

  it("slows down far things, not everybody, when a crowd reaches what the application may send", () => {
    const each = 4000;
    const cap = (20 * each) / 0.75;
    let refused = 0;
    let turns: { at: number; all: number }[] = [];
    const n: Net = net(() => false, () => {
      const all = [...n.sent.values()].reduce((a, b) => a + b, 0);
      turns = turns.filter((turn) => n.now - turn.at < 1000);
      turns.push({ at: n.now, all });
      if (all - (turns[0]?.all ?? 0) < cap) return false;
      refused++;
      return true;
    }, each);
    const ids = crowd(n, () => ({}));
    for (let i = 0; i < 19; i++) {
      n.join(`p${i}`);
      n.host.spawn("hero", { owner: `p${i}`, x: i / 10, hp: 9 });
    }
    n.run(12_000);
    refused = 0;
    const seen = watch(n, "me", ids, 10_000);
    assert.equal(refused, 0);
    const near = ids.slice(0, 5).map((id) => seen.get(id)?.late ?? Infinity);
    assert.ok(Math.max(...near) <= 400, `near ones are ${near.join(" ")} ms late`);
    n.host.dispose();
  });

  it("shows what changed while nothing got through, also when the world goes quiet right after", () => {
    for (let seed = 1; seed <= 8; seed++) {
      let busy = false;
      const n = net(() => false, () => busy, undefined);
      const ids = crowd(n, () => ({}));
      n.run(5000 + seed * 50);
      for (const id of ids) n.host.set(id, { act: 0 });
      n.run(3000);
      busy = true;
      for (const id of ids.slice(-10)) n.host.set(id, { hp: seed, x: seed });
      n.run(900);
      busy = false;
      n.run(5000);
      assert.deepEqual(compare(n, "me", 0.05), []);
      n.host.dispose();
    }
  });

  it("gets a crowd going again after a second in which nothing got through", () => {
    const each = 2500;
    const cap = (20 * each) / 0.75;
    let blocked = false;
    let refused = 0;
    let turns: { at: number; all: number }[] = [];
    const n: Net = net(() => false, () => {
      if (blocked) return true;
      const all = [...n.sent.values()].reduce((a, b) => a + b, 0);
      turns = turns.filter((turn) => n.now - turn.at < 1000);
      turns.push({ at: n.now, all });
      if (all - (turns[0]?.all ?? 0) < cap) return false;
      refused++;
      return true;
    }, each);
    crowd(n, () => ({}));
    for (let i = 0; i < 19; i++) {
      n.join(`p${i}`);
      n.host.spawn("hero", { owner: `p${i}`, x: i / 10, hp: 9 });
    }
    n.run(12_000);
    blocked = true;
    n.run(1000);
    blocked = false;
    n.run(2000);
    refused = 0;
    n.run(5000);
    assert.equal(refused, 0);
    n.host.dispose();
  });

  it("corrects nothing when things that stood still for long start to move in a crowd", () => {
    const shape: WorldDef = {
      ...def,
      kinds: {
        ...def.kinds,
        hero: {
          near: REACH,
          fields: { hp: "int" },
          own: { sum: "num" },
          step(me, input, w) {
            const move = input.move as { x: number; y: number };
            me.x += move.x * w.dt;
            let sum = 0;
            w.each("mob", (mob) => void (sum += (mob.x % 7) + (mob.z % 5)));
            me.sum = sum % 100;
          },
        },
      },
    };
    const n = net(() => false, () => false, undefined, shape);
    const still = crowd(n, () => ({ act: 0 }));
    const page = n.pages.get("me");
    n.run(9000);
    for (let i = 0; i < 80; i++) n.host.spawn("mob", { x: Math.cos(i) * 12, z: Math.sin(i) * 12, act: 1 });
    n.run(5000);
    const before = page?.stats.fixes ?? 0;
    let turn = 0;
    n.run(8000, () => {
      page?.input.set("move", { x: Math.sin(turn / 20), y: 0 });
      const id = still[turn++];
      if (id !== undefined) n.host.set(id, { act: 1 });
    });
    assert.equal((page?.stats.fixes ?? Infinity) - before, 0);
    n.host.dispose();
  });

  it("lets a step read slowed entities just as its player saw them, so nothing has to be corrected", () => {
    const shape: WorldDef = {
      ...def,
      kinds: {
        ...def.kinds,
        hero: {
          near: REACH,
          fields: { hp: "int" },
          own: { sum: "num" },
          step(me, input, w) {
            const move = input.move as { x: number; y: number };
            me.x += move.x * 5 * w.dt;
            me.z += move.y * 5 * w.dt;
            let sum = 0;
            w.each("mob", (mob) => {
              if (Math.hypot(mob.x - me.x, mob.z - me.z) < REACH / 2) sum += (mob.x % 7) + (mob.z % 5);
            });
            me.sum = sum % 100;
          },
        },
      },
    };
    const n = net(() => false, () => false, undefined, shape);
    const ids = crowd(n, (i) => ({ act: i % 3 ? 1 : 0 }));
    const page = n.pages.get("me");
    n.run(5000);
    const before = page?.stats.fixes ?? 0;
    let turn = 0;
    n.run(12_000, () => {
      page?.input.set("move", { x: Math.sin(turn++ / 40), y: Math.cos(turn / 40) });
      const id = ids[(turn * 7) % ids.length] ?? 0;
      if (turn % 5 === 0) n.host.set(id, { act: n.host.get(id)?.act ? 0 : 1 });
    });
    assert.equal((page?.stats.fixes ?? Infinity) - before, 0);
    n.host.dispose();
  });

  it("lets a step find and hit what stands still in a crowd, however long ago it slowed down", () => {
    const shape: WorldDef = {
      axes: "xz",
      size: 5000,
      rate: 15,
      input: { move: "stick", shoot: "button" },
      kinds: {
        hero: {
          near: REACH,
          step(me, input, w) {
            if (!input.shoot) return;
            me.x += 0.5;
            w.each("dummy", (dummy) => {
              me.x += 0.5;
              dummy.hp = Number(dummy.hp) - 1;
            });
          },
        },
        dummy: { near: REACH, fields: { hp: "int" } },
        crab: {
          near: REACH,
          awake: true,
          tick(me, w) {
            const turn = (w.tick + me.id * 7) / 20;
            me.x += w.kit.cos(turn) * 3 * w.dt;
            me.z += w.kit.sin(turn) * 3 * w.dt;
          },
        },
      },
    };
    const t = createTestGame(
      (game) => {
        game.world.spawn("dummy", { z: 30, hp: 1000 });
        for (let i = 0; i < 200; i++) game.world.spawn("crab", { x: Math.cos(i * 2.4) * (3 + i / 6), z: Math.sin(i * 2.4) * (3 + i / 6) });
        game.on("join", ({ player }) => game.world.spawn("hero", { owner: player.sid }));
      },
      { shared: true, started: true, world: shape, players: [{ name: "Ann" }] },
    );
    const page = t.client("s1").world;
    t.advance(12_000);
    for (let i = 0; i < 10; i++) {
      page.input.set("shoot", true);
      t.advance(100);
      page.input.set("shoot", false);
      t.advance(200);
    }
    t.advance(1000);
    const hp = Number(t.game.world.all("dummy")[0]?.hp);
    assert.ok(hp <= 990, `the dummy has ${hp} hp`);
    assert.equal(page.stats.fixes, 0);
    t.close();
  });
});
