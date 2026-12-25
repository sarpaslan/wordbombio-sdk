import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppBudget } from "../src/pace.js";
import { createTestGame, type TestGame } from "../src/testing.js";
import type { WorldDef } from "../src/world/index.js";
import { SERVER_LIMITS } from "../src/roomside.js";

const def: WorldDef = {
  axes: "xz",
  kinds: {
    rock: { fields: { a: "int", b: "int" } },
    mob: {
      fields: { hp: "int" },
      awake: true,
      tick(me, w) {
        me.x = Math.fround(me.x + (w.tick % 60 < 30 ? 0.2 : -0.2));
      },
    },
  },
};

interface Worst {
  still: number;
  message: number;
  bulk: number;
  back: number;
}

function play(seed: number): { label: string; worst: Worst } {
  let state = seed * 7919 + 1;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const rocks = pick([0, 400, 1000, 1500, 2000]);
  const mobs = pick([20, 200, 400, 600, 800]);
  const rate = pick([10, 15]);
  const lag = pick([0, 60, 200]);
  const loss = pick([0, 0.01, 0.05]);
  const bulk = pick([0, 40_000, 400_000]);
  const zoned = random() < 0.75;
  const label = `seed ${seed}: ${rocks} rocks, ${mobs} mobs, rate ${rate}, lag ${lag}, loss ${loss}, bulk ${bulk}, ${zoned ? "zones" : "no zones"}`;
  const t = createTestGame((game) => void game.wire, { players: [{ name: "Ann" }, { name: "Bob" }, { name: "Cem" }], started: true, world: { ...def, rate } });
  const { world, wire } = t.game;
  if (zoned) for (const [sid, zone] of [["s1", 1], ["s2", 1], ["s3", 2]] as const) world.zone(sid, [zone]);
  const place = zoned ? { zone: 1 } : {};
  for (let i = 0; i < rocks; i++) world.spawn("rock", { x: i % 200, z: i % 30, a: i, b: i, ...place });
  let mob = 0;
  for (let i = 0; i < mobs; i++) mob = world.spawn("mob", { x: i % 40, z: i % 30, ...place }).id;
  const pages = ["s1", "s2"].map((sid) => {
    const page = t.page(sid);
    const seen = { sid, page, client: t.client(sid).world, x: Number.NaN, movedAt: 0, land: 0 };
    page.wire.on("chat", (at) => void (worst.message = Math.max(worst.message, t.now() - Number(at))));
    page.wire.on("land", () => void seen.land++);
    void page.wire.open();
    page.lag(lag, lag / 4);
    return seen;
  });
  const worst: Worst = { still: 0, message: 0, bulk: 0, back: 0 };
  t.advance(6000);
  for (const { page } of pages) page.lose(loss);
  const from = t.now();
  for (const seen of pages) seen.movedAt = from;
  if (bulk) wire.send("land", new Uint8Array(bulk), { bulk: true, to: ["s1", "s2"] });
  for (let i = 0; i < 300; i++) {
    if (i % 5 === 0) for (const { sid } of pages) wire.send("chat", t.now(), { to: sid });
    if (i % 60 === 30) {
      const { page, client } = pick(pages);
      if (random() < 0.5) client.link(true);
      else {
        page.lose(1);
        t.advance(150);
        page.lose(loss);
      }
    }
    t.advance(100);
    for (const seen of pages) {
      const x = seen.client.get(mob)?.x ?? Number.NaN;
      if (x !== seen.x) seen.movedAt = t.now();
      seen.x = x;
      if (!loss) worst.still = Math.max(worst.still, t.now() - seen.movedAt);
    }
  }
  while (bulk && pages.some((seen) => !seen.land) && t.now() - from < 120_000) t.advance(500);
  worst.bulk = bulk ? t.now() - from : 0;
  for (const { page } of pages) page.lose(0);
  const calm = t.now();
  for (const seen of pages) seen.x = seen.client.get(mob)?.x ?? Number.NaN;
  const late = new Set(pages);
  while (late.size && t.now() - calm < 20_000) {
    t.advance(100);
    for (const seen of late) if (seen.client.get(mob)?.x !== seen.x && !seen.client.reconnecting) late.delete(seen);
  }
  worst.back = t.now() - calm;
  t.advance(3000);
  assert.equal(pages.filter((seen) => bulk && seen.land !== 1).length, 0, `${label}: the big message never came`);
  for (const { sid } of pages) assert.equal(wire.waiting(sid), 0, `${label}: ${sid} still waits for messages`);
  return { label, worst };
}

function budgetOf(t: TestGame): AppBudget {
  const ctx: { link: { budget: AppBudget } } = Reflect.get(t.game, "ctx");
  return ctx.link.budget;
}

describe("world and wire at once", () => {
  it("both always get through, whatever the other sends", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const { label, worst } = play(seed);
      assert.ok(worst.still <= 3000, `${label}: the world stood still for ${worst.still} ms`);
      assert.ok(worst.back <= 4500, `${label}: the world took ${worst.back} ms to come back once nothing was lost`);
      assert.ok(worst.bulk <= 120_000, `${label}: the big message took ${worst.bulk} ms`);
      assert.ok(worst.message <= 3000, `${label}: a message took ${worst.message} ms`);
    }
  });

  it("brings one player back while other rooms take nearly the whole app's budget, and stops nobody else", () => {
    for (const [rocks, mobs, load] of [[2300, 200, 730], [2600, 200, 722], [1500, 400, 760]] as const) {
      const t = createTestGame(() => {}, { players: ["Ann", "Bob", "Cem", "Dee"].map((name) => ({ name })), started: true, world: def });
      const { world } = t.game;
      const budget = budgetOf(t);
      budget.limit(SERVER_LIMITS);
      for (const sid of ["s1", "s2", "s3"]) world.zone(sid, [1]);
      world.zone("s4", [2]);
      for (let i = 0; i < rocks; i++) world.spawn("rock", { x: i % 200, z: i % 30, a: i, b: i, zone: 1 });
      let mob = 0;
      for (let i = 0; i < mobs; i++) mob = world.spawn("mob", { x: i % 40, zone: 1 }).id;
      let tried = 0;
      let taken = 0;
      const pass = (ms: number) => {
        for (let i = 0; i < ms; i += 10) {
          t.advance(10);
          tried++;
          if (!budget.fits(load * 10, t.now(), load * 40, 4)) continue;
          taken++;
          budget.take(load * 10, t.now(), load * 40, 4);
        }
      };
      t.advance(8000);
      pass(3000);
      const { syncs } = world.stats;
      const pages = ["s1", "s2", "s3"].map((sid) => ({ sid, client: t.client(sid).world, x: Number.NaN, at: t.now(), worst: 0 }));
      t.client("s1").world.link(true);
      for (let i = 0; i < 100; i++) {
        pass(100);
        for (const page of pages) {
          const x = page.client.get(mob)?.x ?? Number.NaN;
          if (x !== page.x) page.at = t.now();
          page.x = x;
          page.worst = Math.max(page.worst, t.now() - page.at);
        }
      }
      const label = `${rocks} rocks, ${load} KB/s elsewhere`;
      assert.equal(world.stats.syncs, syncs + 1, label);
      for (const { sid, worst } of pages) assert.ok(worst <= 2000, `${label}: ${sid} stood still for ${worst} ms`);
      assert.ok(taken > tried * 0.9, `${label}: other rooms sent ${taken} of ${tried}`);
    }
  });

  it("lets a big world through while many small ones go out elsewhere", () => {
    const budget = new AppBudget();
    budget.limit(SERVER_LIMITS);
    let went = -1;
    for (let now = 0; now < 8000 && went < 0; now += 10) {
      if (budget.fits(7300, now, 29_200, 4)) budget.take(7300, now, 29_200, 4);
      if (now % 50 === 0 && budget.fitsWhole(2000, 1, now, 1, true)) budget.take(2000, now, 2000, 1);
      if (now >= 3000 && now % 100 === 0 && budget.fitsWhole(45_000, 11, now, 1, true)) went = now - 3000;
    }
    assert.ok(went >= 0 && went <= 1500, `after ${went} ms`);
  });
});
