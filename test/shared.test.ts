import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { AppLink } from "../src/link.js";
import { HostedGames, type HostedGame, type ModeDef } from "../src/modes.js";
import { createTestGame } from "../src/testing.js";
import { byteRecord } from "../src/roomside.js";
import { joinWorld, type WorldDef } from "../src/world/index.js";
import { FakeNet, fakeSession, LIMITS } from "./fakes.js";

const field: WorldDef = {
  axes: "xz",
  size: 50_000,
  unit: 0.02,
  rate: 15,
  input: { move: "stick" },
  kinds: {
    sun: { fields: { time: "int" } },
    hero: {
      near: 60,
      fields: { hp: "int" },
      step(me, input, w) {
        const move = input.move as { x: number; y: number };
        me.x += move.x * 5 * w.dt;
        me.z += move.y * 5 * w.dt;
      },
    },
    pet: { near: 60, fields: {} },
  },
};

const near = (a: number | undefined, b: number, by = 0.1) => a !== undefined && Math.abs(a - b) <= by;

function track(game: HostedGame, log: string[]): void {
  game.on("join", ({ player }) => void log.push(`join ${player.name}@${player.room}`));
  game.on("leave", ({ player }) => void log.push(`leave ${player.name}@${player.room}`));
  game.on("start", ({ room }) => void log.push(`start ${room.key}`));
  game.on("stop", ({ room }) => void log.push(`stop ${room.key}`));
  game.on("close", ({ reason }) => void log.push(`close ${reason}`));
}

describe("a game shared by rooms", () => {
  it("runs the handler once and has the people of every room whose match runs", () => {
    const log: string[] = [];
    let runs = 0;
    const t = createTestGame(
      (game) => {
        runs++;
        track(game, log);
      },
      { shared: true, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }, { name: "Cem", room: "b" }] },
    );
    assert.equal(runs, 1);
    assert.deepEqual([...t.game.rooms.keys()], ["a", "b"]);
    assert.equal(t.game.players.size, 0);
    assert.equal(t.game.started, false);
    t.start("b");
    assert.deepEqual(log.splice(0), ["start b", "join Bob@b", "join Cem@b"]);
    assert.deepEqual([...t.game.players.values()].map((p) => p.name), ["Bob", "Cem"]);
    t.start("a");
    t.join({ name: "Dan", room: "c" });
    t.join({ name: "Eda", room: "a" });
    assert.deepEqual(log.splice(0), ["start a", "join Ann@a", "join Eda@a"]);
    assert.equal(t.game.rooms.get("c")?.started, false);
    t.stop("b");
    assert.deepEqual(log.splice(0), ["leave Bob@b", "leave Cem@b", "stop b"]);
    t.leave("s1");
    t.leave("s5");
    assert.deepEqual(log.splice(0), ["leave Ann@a", "leave Eda@a", "stop a"]);
    assert.deepEqual([...t.game.rooms.keys()], ["b", "c"]);
    t.leave("s2");
    t.leave("s3");
    t.leave("s4");
    assert.equal(t.game.rooms.size, 0);
    assert.equal(t.game.isOpen, true);
    t.join({ name: "Fia", room: "d" });
    t.start();
    assert.deepEqual(log.splice(0), ["start d", "join Fia@d"]);
    assert.equal(runs, 1);
    t.close();
    assert.deepEqual(log.splice(0), ["leave Fia@d", "stop d", "close closed"]);
    assert.deepEqual(t.errors, []);
  });

  it("sorts views, events and inputs by room, and gives state to all of them", () => {
    const heard: string[] = [];
    const t = createTestGame<{ day: number }, { bag?: number }>(
      (game) => {
        game.state = { day: 1 };
        game.on("input", ({ game: g, player, name, data }) => {
          assert.equal(g, game);
          heard.push(`${player.name} ${name} ${String(data)}`);
        });
      },
      { shared: true, started: true, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }, { name: "Cem", room: "b" }] },
    );
    t.game.view("s1").bag = 5;
    t.game.view("s3", { bag: 7 });
    assert.deepEqual([t.view("s1"), t.view("s2"), t.view("s3")], [{ bag: 5 }, {}, { bag: 7 }]);
    assert.throws(() => t.game.view("s9"), /NOT_FOUND|no player/);
    assert.equal(t.game.emit("hi", 1, { to: ["s1", "s3", "s9"] }), true);
    assert.deepEqual(t.events, [{ name: "hi", data: 1, to: ["s1"], room: "a" }, { name: "hi", data: 1, to: ["s3"], room: "b" }]);
    assert.equal(t.game.emit("all"), true);
    assert.deepEqual(t.events.slice(2).map((e) => [e.name, e.to, e.room]), [["all", null, "a"], ["all", null, "b"]]);
    assert.equal(t.game.emit("no", 1, { to: "s9" }), false);
    t.input("s2", "go", 3);
    t.stop("b");
    t.input("s2", "go", 4);
    assert.deepEqual(heard, ["Bob go 3"]);
    t.start("b");
    assert.deepEqual(t.game.view("s3"), {}, "a view starts empty at each join");
    assert.deepEqual(t.view("s3"), {});
    t.close();
  });

  it("puts details on the match of every room, and a room can have its own", () => {
    const day = (value: number) => [{ label: "Day", value }];
    const t = createTestGame((game) => void (game.details = day(1)), { shared: true, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }] });
    const of = (key: string) => t.game.rooms.get(key)?.details;
    assert.deepEqual([t.game.details, of("a"), of("b")], [day(1), [], []]);
    t.start("a");
    assert.deepEqual([of("a"), of("b")], [day(1), []]);
    t.game.details = day(2);
    t.start("b");
    assert.deepEqual([of("a"), of("b")], [day(2), day(2)]);
    const b = t.game.rooms.get("b");
    assert.ok(b);
    b.details = day(9);
    assert.deepEqual([t.game.details, of("a"), of("b")], [day(2), day(2), day(9)]);
    t.stop("b");
    t.start("b");
    assert.deepEqual(of("b"), day(2));
    assert.throws(() => {
      t.game.details = [{ label: "Day", value: "x".repeat(33) }];
    }, /details\[0\]\.value/);
    assert.deepEqual(t.game.details, day(2));
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("takes new details in every handler, also while a match ends", () => {
    const t = createTestGame(
      (game) => {
        const count = () => void (game.details = [{ label: "Players", value: game.players.size }]);
        for (const event of ["start", "join", "leave", "stop"] as const) game.on(event, count);
      },
      { shared: true, started: true, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "a" }, { name: "Cem", room: "b" }] },
    );
    const b = () => t.game.rooms.get("b")?.details[0]?.value;
    assert.equal(b(), 3);
    t.stop("a");
    assert.equal(b(), 1);
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("ends one room's match and refuses what a game for ever can't do", async () => {
    const t = createTestGame(() => {}, { shared: true, started: true, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }] });
    await assert.rejects(t.game.end({ ranking: ["s1"] }), /game\.rooms/);
    await assert.rejects(t.game.abort(), /game\.rooms/);
    assert.throws(() => t.game.keep(new Uint8Array(1)), /shared game keeps nothing/);
    let ticks = 0;
    t.game.every(100, () => ticks++);
    const { signal } = t.game;
    const ended = t.game.rooms.get("a")?.end({ ranking: ["s1"], scores: { s1: 3 } });
    await t.settle();
    await ended;
    assert.deepEqual(t.result, { ranking: ["s1"], scores: { s1: 3 } });
    assert.deepEqual([...t.game.players.keys()], ["s2"]);
    t.stop("b");
    t.advance(1000);
    assert.equal(ticks, 10, "timers go on without a match");
    assert.equal(signal.aborted, false);
    t.close();
    assert.equal(signal.aborted, true);
  });

  it("shows people of other rooms only while they are in sight, with name, language and look", () => {
    const t = createTestGame(
      (game) => {
        const at: Record<string, number> = { Ann: 0, Bob: 20, Cem: 20_000 };
        game.world.spawn("sun", { time: 7 });
        game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid, x: at[player.name] ?? 0 }));
        game.on("leave", ({ player }) => game.world.drop(player.sid));
      },
      { shared: true, started: true, world: field, players: [{ name: "Ann", room: "a", look: "5.2.0.1" }, { name: "Bob", room: "b", look: "1.3.0.0", language: "tr-TR" }, { name: "Cem", room: "c", look: "2.0.1.2" }] },
    );
    const ann = t.client("s1").world;
    const log: string[] = [];
    ann.on("meet", ({ player, previous }) => log.push(`meet ${player.name} ${player.look}${previous ? ` was ${previous.look}` : ""}`));
    ann.on("part", ({ player }) => log.push(`part ${player.name}`));
    ann.on("add", (e) => {
      if (e.owner) log.push(`add ${ann.player(e.owner)?.name}`);
    });
    ann.on("remove", (e) => {
      if (e.owner) log.push(`remove ${ann.player(e.owner)?.name}`);
    });
    t.advance(500);
    assert.deepEqual(log.splice(0), ["meet Ann 5.2.0.1", "meet Bob 1.3.0.0", "add Ann", "add Bob"]);
    assert.deepEqual(ann.player("s2"), { sid: "s2", name: "Bob", language: "tr-TR", look: "1.3.0.0" });
    assert.equal(ann.player("s3"), null);
    assert.equal(t.client("s3").world.entities.length, 2, "the sun and themselves");
    t.change("s2", { look: "7.5.0.3" });
    t.advance(300);
    assert.deepEqual(log.splice(0), ["meet Bob 7.5.0.3 was 1.3.0.0"]);
    const cem = t.game.world.all("hero").find((e) => e.owner === "s3");
    const pet = t.game.world.spawn("pet", { owner: "s3", x: 5 });
    t.advance(300);
    assert.deepEqual(log.splice(0), ["meet Cem 2.0.1.2", "add Cem"]);
    assert.ok(cem);
    t.game.world.set(cem, { x: 10 });
    t.advance(300);
    assert.deepEqual(log.splice(0), ["add Cem"]);
    t.game.world.remove(pet);
    t.advance(600);
    assert.deepEqual(log.splice(0), ["remove Cem"]);
    t.game.world.set(cem, { x: 20_000 });
    t.advance(600);
    assert.deepEqual(log.splice(0), ["remove Cem", "part Cem"]);
    assert.equal(ann.player("s3"), null);
    const mine = t.client("s3").world.mine;
    assert.ok(near(mine?.x, 20_000), "a player's own hero stays through a jump");
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("keeps knowing somebody who left while a body of theirs is in sight, and shows nothing before a player has a place", () => {
    const t = createTestGame((game) => void game.on("join", ({ player }) => player.name !== "Eve" && void game.world.spawn("hero", { owner: player.sid })), {
      shared: true,
      started: true,
      world: field,
      players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b", look: "1.3.0.0" }, { name: "Eve", room: "e" }],
    });
    t.advance(500);
    assert.deepEqual(t.client("s3").world.entities, []);
    t.leave("s2");
    t.advance(500);
    const ann = t.client("s1").world;
    assert.equal(ann.player("s2")?.name, "Bob");
    t.join({ name: "Dan", room: "d" });
    t.advance(500);
    assert.equal(t.client("s4").world.player("s2")?.look, "1.3.0.0");
    t.game.world.drop("s2");
    t.advance(500);
    assert.equal(ann.player("s2"), null);
    assert.equal(t.client("s4").world.player("s2"), null);
    t.close();
  });

  it("moves people of different rooms against each other over lossy lines", () => {
    const t = createTestGame((game) => void game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid })), {
      shared: true,
      started: true,
      world: field,
      players: Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, room: `r${i % 3}` })),
    });
    for (let i = 1; i <= 6; i++) t.client(`s${i}`).lag(120, 30);
    t.advance(1000);
    t.client("s1").world.input.set("move", { x: 1, y: 0 });
    t.advance(2000);
    t.client("s1").world.input.set("move", { x: 0, y: 0 });
    t.advance(1000);
    const x = t.game.world.all("hero").find((e) => e.owner === "s1")?.x;
    assert.ok(x !== undefined && x > 9);
    for (let i = 1; i <= 6; i++) assert.ok(near(t.client(`s${i}`).world.entities.find((e) => e.owner === "s1")?.x, x), `s${i}`);
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("carries messages of game.wire to and from every room", () => {
    const got: string[] = [];
    const t = createTestGame(
      (game) => {
        game.wire.on("ask", ({ game: g, player, data }) => {
          got.push(`${player.name} ${data.n}`);
          assert.equal(g, game);
          game.wire.send("answer", { n: data.n + 1 }, { to: player.sid });
        });
      },
      { shared: true, started: true, players: [{ name: "Ann", room: "a" }] },
    );
    t.join({ name: "Bob", room: "b" });
    const answers: number[] = [];
    for (const sid of ["s1", "s2"]) {
      const { wire } = t.page(sid);
      wire.on("answer", ({ n }: { n: number }) => answers.push(n));
      void wire.open();
      wire.send("ask", { n: sid === "s1" ? 1 : 10 });
    }
    t.advance(2000);
    assert.deepEqual(got.sort(), ["Ann 1", "Bob 10"]);
    assert.deepEqual(answers.sort((a, b) => a - b), [2, 11]);
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("takes its rooms back into one new game after a restart", () => {
    const log: string[] = [];
    const t = createTestGame(
      (game) => {
        track(game, log);
        game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid, x: 3 }));
      },
      { shared: true, started: true, world: field, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }] },
    );
    t.game.view("s1", { bag: 1 });
    t.advance(500);
    log.length = 0;
    const next = t.restart();
    assert.deepEqual(log.splice(0), ["leave Ann@a", "stop a", "leave Bob@b", "stop b", "close lost", "start a", "join Ann@a", "start b", "join Bob@b"]);
    next.advance(500);
    assert.equal(next.game.resumed, false);
    assert.deepEqual(next.game.view("s1"), {});
    assert.equal(next.client("s1").world.entities.length, 2);
    assert.deepEqual(next.errors, []);
    next.close();
  });
});

describe("a page that stays loaded between two matches of its room", () => {
  it("sees the world move again, whether it plays or watches", () => {
    let day = 0;
    const t = createTestGame(
      (game) => {
        const sun = game.world.spawn("sun");
        game.every(100, () => game.world.set(sun, { time: ++day }));
        game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid }));
      },
      { shared: true, started: true, world: field, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }] },
    );
    const time = (sid: string) => Number(t.client(sid).world.entities.find((e) => e.kind === "sun")?.fields.time ?? -1);
    t.advance(5000);
    for (let i = 0; i < 3; i++) {
      t.stop("a");
      t.advance(10_000);
      t.start("a");
      t.advance(3000);
      assert.ok(day - time("s1") <= 5, `${time("s1")} of ${day}`);
      assert.ok(day - time("s2") <= 5);
      assert.ok(t.client("s1").world.mine);
    }
    assert.deepEqual(t.errors, []);
    t.close();
  });
});

describe("people and places of a shared game", () => {
  const spots: Record<string, number> = { Ann: 1000, Bob: 10, Cem: 0 };
  const town = (names: string[]) =>
    createTestGame((game) => void game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid, x: spots[player.name] ?? 0 })), { shared: true, started: true, world: field, players: names.map((name) => ({ name })) });

  it("introduces somebody again after they gave away what was in sight", () => {
    const t = town(["Ann", "Bob", "Cem"]);
    const cem = t.client("s3").world;
    const log: string[] = [];
    cem.on("meet", ({ player }) => log.push(`meet ${player.name}`));
    cem.on("part", ({ player }) => log.push(`part ${player.name}`));
    t.advance(2000);
    const pet = t.game.world.spawn("pet", { owner: "s1", x: 5 });
    t.advance(1500);
    t.game.world.give(pet, "s2");
    t.advance(1500);
    assert.deepEqual(log.splice(0), ["meet Bob", "meet Cem", "meet Ann", "part Ann"]);
    t.game.world.set(t.game.world.all("hero").find((e) => e.owner === "s1") ?? 0, { x: 12 });
    t.advance(1500);
    assert.deepEqual(log, ["meet Ann"]);
    assert.equal(cem.player("s1")?.name, "Ann");
    t.close();
  });

  it("notices at once what is put near a player or far from them while nothing else moves", () => {
    for (let i = 0; i < 6; i++) {
      const t = town(["Ann", "Cem"]);
      const crate = t.game.world.spawn("pet", { x: 5 });
      t.advance(4000 + i * 37);
      const page = t.client("s2").world;
      const ann = t.game.world.all("hero").find((e) => e.owner === "s1");
      assert.ok(ann && page.get(crate.id) && !page.get(ann.id));
      t.game.world.set(ann, { x: 8 });
      t.advance(700);
      assert.ok(page.get(ann.id));
      t.game.world.set(crate, { x: 900 });
      t.advance(1200);
      assert.equal(page.get(crate.id), null);
      t.close();
    }
  });

  it("shows the world of now after a match that stopped before anybody had it", () => {
    for (const gap of [0, 20, 60]) {
      const t = createTestGame(
        (game) => {
          const sun = game.world.spawn("sun");
          game.every(50, () => game.world.set(sun, { time: Number(sun.time) + 1 }));
        },
        { shared: true, started: true, world: field, players: [{ name: "Ann", room: "a" }, { name: "Bob", room: "b" }] },
      );
      t.advance(2000);
      t.stop("a");
      t.advance(3000);
      t.start("a");
      t.advance(gap);
      t.stop("a");
      t.advance(3000);
      t.start("a");
      t.advance(3000);
      const sun = t.game.world.all("sun")[0];
      assert.ok(Number(sun?.time) - Number(t.client("s1").world.entities.find((e) => e.kind === "sun")?.fields.time) <= 10, `after ${gap} ms`);
      t.close();
    }
  });

  it("forgets a message of somebody who left while it was on its way", () => {
    for (const shared of [true, false]) {
      const got: unknown[] = [];
      const t = createTestGame((game) => void game.wire.on("hi", ({ data }) => got.push(data)), { shared, started: true, players: [{ name: "Ann" }, { name: "Bob" }] });
      const { wire } = t.page("s1");
      void wire.open();
      t.advance(1000);
      t.page("s1").lag(200);
      wire.send("hi", 1);
      t.leave("s1");
      t.advance(1000);
      assert.deepEqual(got, []);
      assert.deepEqual(t.errors, []);
      t.close();
    }
  });
});

const HASH = "f".repeat(32);
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function hosted(t: TestContext, def: Partial<ModeDef> = {}, limits: Partial<typeof LIMITS> = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  net.limits = { ...LIMITS, ...limits };
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: (e) => errors.push(e) });
  const games = new HostedGames({ link, failed: (e) => errors.push(e), publish: async () => HASH, watch: () => () => {} });
  const log: string[] = [];
  const seen: HostedGame[] = [];
  games.define({ client: "client", shared: true, ...def }, (game) => {
    seen.push(game);
    track(game, log);
  });
  const game = (): HostedGame => {
    assert.equal(seen.length, 1);
    return seen[0] as HostedGame;
  };
  const open = (k: string, sids: string[], more: Record<string, unknown> = {}) => net.push("open", { k, locale: "en-US", started: true, match: 1, players: sids.map((s) => ({ s, u: `u${s}`, n: s, l: "en-US" })), ...more });
  return { net, link, games, errors, log, seen, game, open };
}

describe("a shared game on the game connection", () => {
  it("opens with the connection and outlives its rooms, a lost link and a room the server doesn't give back", async (t) => {
    const { net, errors, log, seen, game, open, games } = await hosted(t);
    assert.equal(seen.length, 0, "the handler waits for the connection");
    net.open();
    await settle();
    await settle();
    assert.equal(game().rooms.size, 0);
    open("K1", ["a1"]);
    open("K2", ["b1", "b2"]);
    assert.deepEqual(log.splice(0), ["start K1", "join a1@K1", "start K2", "join b1@K2", "join b2@K2"]);
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    open("K1", ["a1", "a2"]);
    assert.deepEqual(log.splice(0), ["join a2@K1"]);
    t.mock.timers.tick(45_000);
    assert.deepEqual(log.splice(0), ["leave b1@K2", "leave b2@K2", "stop K2"]);
    net.drop(1006);
    t.mock.timers.tick(61_000);
    assert.deepEqual(log.splice(0), ["leave a1@K1", "leave a2@K1", "stop K1"]);
    assert.equal(game().isOpen, true);
    assert.equal(games.size, 0);
    assert.deepEqual(errors, []);
  });

  it("puts everything of one tick for a room in one byte frame when the server takes that", async (t) => {
    for (const byteParts of [64, 0]) {
      const { net, game, open, errors } = await hosted(t, { world: field }, { byteParts, seatFrames: 60, appFrames: 1000 });
      net.open();
      await settle();
      await settle();
      const sids = ["a1", "a2", "b1"];
      open("K1", ["a1", "a2"]);
      open("K2", ["b1"]);
      const heroes = sids.map((owner, i) => game().world.spawn("hero", { owner, x: i * 1000 }));
      const pages = new Map(sids.map((sid) => {
        const world = joinWorld(field, { now: () => Date.now(), me: () => sid, limits: () => ({ frames: 30, bytes: 128 }), send: (data) => (net.pushBytes(`m ${sid[0] === "a" ? "K1" : "K2"}`, byteRecord(sid, data)), true) });
        return [sid, world] as const;
      }));
      const play = (ms: number): number => {
        let frames = 0;
        for (let at = 0; at < ms; at += 10) {
          t.mock.timers.tick(10);
          for (const world of pages.values()) world.update(Date.now());
          for (const { d } of net.sent.splice(0).filter(({ e: kind }) => kind === "parts" || kind === "bytes")) {
            frames++;
            const parts = (d.parts ?? [{ to: d.to, body: new Uint8Array(d.b as number[]) }]) as { to: string[]; body: Uint8Array }[];
            for (const { to, body } of parts) for (const sid of to) {
              assert.equal(sid[0] === "a" ? "K1" : "K2", d.k);
              pages.get(sid)?.receive(body);
            }
          }
        }
        return frames;
      };
      play(1000);
      for (let i = 0; i < 20; i++) {
        heroes.forEach((hero, at) => game().world.set(hero, { hp: i + at }));
        play(50);
      }
      let frames = 0;
      for (let i = 0; i < 20; i++) {
        heroes.forEach((hero, at) => game().world.set(hero, { hp: 100 + i + at }));
        frames += play(100);
      }
      play(300);
      sids.forEach((sid, at) => assert.equal(pages.get(sid)?.mine?.fields.hp, 119 + at));
      assert.ok(byteParts ? frames >= 40 && frames <= 70 : frames >= 60, `${frames} frames with ${byteParts} parts`);
      assert.deepEqual(errors, []);
      t.mock.timers.reset();
    }
  });

  it("empties the view of somebody the old process had, and answers for people who are gone", async (t) => {
    const { net, game, open, errors } = await hosted(t);
    net.open();
    await settle();
    await settle();
    open("K1", ["a1"], { views: { a1: { bag: 9 } } });
    await settle();
    t.mock.timers.tick(100);
    assert.deepEqual(game().view("a1"), {});
    assert.deepEqual(net.frames("view").at(-1)?.v, { a1: { f: {} } });
    const done: unknown[] = [];
    game().wire.send("hello", 1, { to: ["zz"], done: (sid, ok) => done.push([sid, ok]) });
    assert.deepEqual(done, [["zz", false]]);
    assert.deepEqual(errors, []);
  });

  it("tells a room only what differs from the late join its definition has", async (t) => {
    for (const lateJoin of [true, false]) {
      const { net, game, open, errors } = await hosted(t, { lateJoin });
      net.open();
      await settle();
      await settle();
      open("K1", ["a1"]);
      await settle();
      assert.equal(game().lateJoin, lateJoin);
      assert.deepEqual(net.frames("late"), []);
      game().lateJoin = !lateJoin;
      await settle();
      open("K2", ["b1"]);
      await settle();
      assert.deepEqual(net.frames("late").map((f) => [f.k, f.on]), [["K1", !lateJoin], ["K2", !lateJoin]]);
      assert.deepEqual(errors, []);
      t.mock.timers.reset();
    }
  });
});
