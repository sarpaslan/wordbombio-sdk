import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { AppLink } from "../src/link.js";
import { HostedGames, type HostedGame } from "../src/modes.js";
import { createTestGame } from "../src/testing.js";
import type { WorldDef } from "../src/world/index.js";
import { FakeNet, fakeSession } from "./fakes.js";

const ANN = { s: "s1", u: "u1", n: "Ann", l: "en-US" };
const BOB = { s: "s2", u: "u2", n: "Bob", l: "en-US" };
const HASH = "f".repeat(32);
const settle = () => new Promise((resolve) => setImmediate(resolve));

const def = { axes: "xz", tick: 30, kinds: { runner: {}, crate: { fields: { hp: "u8" } } } } satisfies WorldDef;

async function app(t: TestContext, net: FakeNet) {
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session: fakeSession(), cid: "bot.t1", failed: (e) => errors.push(e) });
  const games = new HostedGames({ link, failed: (e) => errors.push(e), publish: async () => HASH, watch: () => () => {} });
  const opened: HostedGame[] = [];
  games.define({ client: "client", world: def }, (game) => {
    opened.push(game);
    game.world.spawn("crate", { x: 3, hp: 9 });
    game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
    game.on("leave", ({ player }) => game.world.drop(player.sid));
  });
  net.open();
  await settle();
  await settle();
  t.after(() => link.close());
  return { opened, errors };
}

describe("a world resumed by bot.mode", () => {
  it("comes back with no second entity from the plain spawn-on-join handler, and without players who left meanwhile", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    const first = await app(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, players: [ANN, BOB] });
    const game = first.opened[0];
    assert.ok(game);
    t.mock.timers.tick(100);
    game.world.set(game.world.all("crate")[0] ?? 0, { x: 5, hp: 4 });
    t.mock.timers.tick(5000);
    const kept = net.frames("keep").at(-1);
    assert.ok(kept);

    const net2 = new FakeNet(t);
    const second = await app(t, net2);
    net2.push("open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN] });
    net2.pushBytes("k K1", kept.b as number[]);
    const back = second.opened[0];
    assert.ok(back);
    t.mock.timers.tick(50);
    const runners = back.world.all("runner").map((e) => e.owner);
    assert.deepEqual(runners, ["s1"], "one runner for Ann, none for Bob who left while the process was down");
    const crates = back.world.all("crate");
    assert.equal(crates.length, 1);
    assert.equal(crates[0]?.x, 5);
    assert.equal(crates[0]?.hp, 4);
    assert.deepEqual(second.errors, []);
    t.mock.timers.tick(100);
    back.world.spawn("crate", { x: 1 });
    assert.equal(back.world.all("crate").length, 2, "spawns after the opening make new entities");
    t.mock.timers.tick(1500);
    assert.equal(net2.frames("keep").length, 0, "the server refuses bytes sooner than 1.5 seconds after the last process's");
    t.mock.timers.tick(1000);
    assert.equal(net2.frames("keep").length, 1);
  });

  it("waits once more for the kept world when the process was stuck", async (t) => {
    const net = new FakeNet(t);
    const { opened } = await app(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN] });
    const until = performance.now() + 700;
    while (performance.now() < until);
    await sleep(5);
    assert.equal(opened.length, 0, "the kept world may still be on its way");
    net.pushBytes("k K1", [1, 2, 3]);
    assert.equal(opened.length, 1);
  });

  it("runs on when the system clock is set back", async (t) => {
    const net = new FakeNet(t);
    const { opened } = await app(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, players: [ANN] });
    const game = opened[0];
    assert.ok(game);
    await sleep(200);
    const tick = game.world.tick;
    const now = game.now();
    const real = Date.now;
    t.mock.method(Date, "now", () => real() - 5000);
    await sleep(300);
    assert.ok(game.world.tick > tick, "the world runs on");
    assert.ok(game.now() > now, "game.now() never goes back");
  });

  it("comes back at most 2.4 seconds old, whenever the process goes away", () => {
    const ages: number[] = [];
    for (let i = 0; i < 24; i++) {
      const t = createTestGame((game) => {
        if (!game.resumed) game.world.spawn("crate", { x: 0, hp: 9 });
      }, { world: def, players: [{ name: "Ann" }] });
      t.start();
      const crate = t.game.world.all("crate")[0]?.id ?? 0;
      let at = 0;
      for (; at < 9000 + i * 370; at += 50) {
        t.game.world.set(crate, { x: at / 1000 });
        t.advance(50);
      }
      ages.push(at / 1000 - (t.restart().game.world.all("crate")[0]?.x ?? 0));
    }
    assert.ok(Math.max(...ages) <= 2.4, `up to ${Math.max(...ages).toFixed(2)} s old`);
  });

  it("lets a game's test break the kept world, for a restart that comes back without it", () => {
    const t = createTestGame((game) => {
      if (!game.resumed) game.world.spawn("crate", { x: 0, hp: 9 });
    }, { world: def, players: [{ name: "Ann" }] });
    t.start();
    t.advance(5000);
    const back = t.restart();
    assert.equal(back.game.world.all("crate").length, 1);
    const kept: Uint8Array = Reflect.get(back, "kept");
    kept[1] = (kept[1] ?? 0) ^ 255;
    assert.equal(back.restart().game.world.all("crate").length, 0);
  });
});
