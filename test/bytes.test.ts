import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { AppLink, type LinkBytes } from "../src/link.js";
import { HostedGames, type HostedGame } from "../src/modes.js";
import type { WorldDef } from "../src/world/index.js";
import { FakeNet, fakeSession, LIMITS } from "./fakes.js";

const ANN = { s: "s1", u: "u1", n: "Ann", l: "en-US" };
const BOB = { s: "s2", u: "u2", n: "Bob", l: "en-US", sp: 1 };
const HASH = "f".repeat(32);

const settle = () => new Promise((resolve) => setImmediate(resolve));
const isCode = (code: string, pattern: RegExp) => (e: unknown) => e instanceof WordBombError && e.code === code && pattern.test(e.message);

function bytesOf(...records: Array<[sid: string, data: number[]]>): number[] {
  return records.flatMap(([sid, data]) => [sid.length, ...Buffer.from(sid), data.length, ...data]);
}

function linked(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session: fakeSession(), cid: "bot.t1", failed: (e) => errors.push(e) });
  return { net, link, errors };
}

async function hosted(t: TestContext, limits: Partial<typeof LIMITS> | null = {}) {
  const { net, link, errors } = linked(t);
  const base: Record<string, number> = { ...LIMITS };
  if (limits === null) for (const key of ["byteFrames", "byteMax", "inFrames", "inMax", "keepMax"]) delete base[key];
  net.limits = { ...base, ...limits };
  const published: boolean[] = [];
  const games = new HostedGames({
    link,
    failed: (e) => errors.push(e),
    publish: async (_dir, world) => {
      published.push(world);
      return HASH;
    },
    watch: () => () => {},
  });
  const opened: HostedGame[] = [];
  games.define({ client: "client" }, (game) => {
    opened.push(game);
  });
  net.open();
  await settle();
  await settle();
  net.clear();
  const open = (frame: Record<string, unknown> = {}): HostedGame => {
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB], ...frame });
    const game = opened[opened.length - 1];
    assert.ok(game);
    return game;
  };
  return { net, link, errors, games, open, opened, published };
}

describe("byte frames on the link", () => {
  it("reads binary frames as array buffers and hands on m and k frames with their room", async (t) => {
    const { net, link } = linked(t);
    const got: LinkBytes[] = [];
    link.on("bytes", (bytes) => got.push(bytes));
    link.use("bot.mode hosts games");
    assert.equal(net.socket.binaryType, "arraybuffer");
    net.open();
    await settle();
    net.pushBytes("m K1", bytesOf(["s1", [1, 2, 3]]));
    net.pushBytes("k K2", [9, 8]);
    for (const header of ["b K1", "m", "m K1 s1", "x K1"]) net.pushBytes(header, [1]);
    net.socket.onmessage?.({ data: new Uint8Array([109, 32, 75]).buffer });
    assert.deepEqual(
      got.map(({ kind, k, body }) => [kind, k, [...body]]),
      [
        ["m", "K1", bytesOf(["s1", [1, 2, 3]])],
        ["k", "K2", [9, 8]],
      ],
    );
  });

  it("takes the byte limits from the hello reply, none from an older game server, and refuses a reply with some of them", async (t) => {
    const { net, link, errors } = linked(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    assert.deepEqual(
      [link.limits?.byteFrames, link.limits?.byteMax, link.limits?.inFrames, link.limits?.inMax, link.limits?.keepMax],
      [60, 4096, 30, 128, 16384],
    );
    const older: Record<string, number> = { ...LIMITS };
    for (const key of ["byteFrames", "byteMax", "inFrames", "inMax", "keepMax"]) delete older[key];
    net.reply = (type) => (type === "hello" ? { ok: true, limits: older, now: Date.now() } : { ok: true });
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.equal(link.limits?.byteMax, 0);
    assert.equal(link.limits?.frames, LIMITS.frames);
    assert.deepEqual(errors, []);
    net.reply = (type) => (type === "hello" ? { ok: true, limits: { ...older, byteMax: 4096 }, now: Date.now() } : { ok: true });
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.equal(errors.filter(isCode("INVALID", /no limits/)).length, 1);
  });
});

describe("game byte frames", () => {
  it("sends a byte frame to everyone or to listed players as one binary link frame", async (t) => {
    const { net, open } = await hosted(t);
    const game = open();
    assert.equal(game.sendBytes(new Uint8Array([1, 2, 3])), true);
    assert.equal(game.sendBytes(new Uint8Array([4]).buffer, { to: "s1" }), true);
    assert.equal(game.sendBytes(new Uint8Array([5, 6]), { to: ["s2", "s1", "s2", "gone"] }), true);
    assert.equal(game.sendBytes(new Uint8Array([7]), { to: ["gone"] }), false, "nobody listed is in the room");
    assert.deepEqual(net.frames("bytes"), [
      { k: "K1", b: [1, 2, 3] },
      { k: "K1", to: ["s1"], b: [4] },
      { k: "K1", to: ["s2", "s1"], b: [5, 6] },
    ]);
  });

  it("checks what it sends", async (t) => {
    const { open } = await hosted(t);
    const game = open();
    assert.throws(() => game.sendBytes(new Uint8Array(0)), { code: "INVALID" });
    assert.throws(() => game.sendBytes(new Uint8Array(4097)), isCode("INVALID", /4097 bytes, the limit is 4096/));
    assert.throws(() => game.sendBytes([1, 2] as unknown as Uint8Array), isCode("INVALID", /Uint8Array/));
    assert.throws(() => game.sendBytes(new Uint8Array(1), { to: Array.from({ length: 65 }, (_, i) => `s${i}`) }), { code: "INVALID" });
    assert.equal(game.sendBytes(new Uint8Array(4096)), true);
  });

  it("paces broadcasts at 80% of the room's byte frames and drops what doesn't fit instead of queueing it", async (t) => {
    const { net, open } = await hosted(t, { byteFrames: 10 });
    const game = open();
    const sent = Array.from({ length: 10 }, (_, i) => game.sendBytes(new Uint8Array([i])));
    assert.deepEqual(sent, [true, true, true, true, true, true, true, true, false, false]);
    t.mock.timers.tick(1100);
    assert.equal(game.sendBytes(new Uint8Array([10])), true);
    assert.deepEqual(
      net.frames("bytes").map((f) => (f.b as number[])[0]),
      [0, 1, 2, 3, 4, 5, 6, 7, 10],
      "nothing that was refused went out later",
    );
  });

  it("paces frames to listed players under each player's frames and bytes, and broadcasts under the room's bytes", async (t) => {
    const { open } = await hosted(t, { seatFrames: 5, bytes: 1000, byteMax: 400 });
    const game = open();
    const one = new Uint8Array(1);
    assert.deepEqual(
      Array.from({ length: 5 }, () => game.sendBytes(one, { to: "s1" })),
      [true, true, true, true, false],
    );
    assert.equal(game.sendBytes(one, { to: "s2" }), true, "another player has a budget of their own");
    const big = new Uint8Array(400);
    assert.equal(game.sendBytes(big), true);
    assert.equal(game.sendBytes(big), true);
    assert.equal(game.sendBytes(big), false, "800 bytes is 80% of the room's 1000");
  });

  it("hands each player's bytes to the game and skips records of players who aren't in the room", async (t) => {
    const { net, open } = await hosted(t);
    const game = open();
    const got: Array<[string, number[]]> = [];
    game.on("bytes", ({ player, data }) => got.push([player.sid, [...data]]));
    net.pushBytes("m K1", [...bytesOf(["s1", [1, 2, 3]], ["s9", [7]], ["s2", []], ["s2", [4, 5]]), 2, 115, 49, 9, 1]);
    net.pushBytes("m K2", bytesOf(["s1", [6]]));
    assert.deepEqual(got, [
      ["s1", [1, 2, 3]],
      ["s2", [4, 5]],
    ]);
  });

  it("reports refused byte frames once a reason", async (t) => {
    const first = await hosted(t);
    first.open();
    for (let i = 0; i < 2; i++) first.net.push("drop", { k: "K1", kind: "bytes", reason: "invalid" });
    first.net.push("drop", { k: "K1", kind: "bytes", reason: "seat" });
    assert.equal(first.errors.filter(isCode("INVALID", /dropped a byte frame \(invalid\)/)).length, 1);
    assert.equal(first.errors.length, 1);
  });

  it("sends nothing to a game server that predates byte frames", async (t) => {
    const { net, open, errors } = await hosted(t, null);
    const game = open();
    assert.equal(game.sendBytes(new Uint8Array(5000)), false);
    game.keep(new Uint8Array([1]));
    t.mock.timers.tick(100);
    assert.deepEqual([...net.frames("bytes"), ...net.frames("keep")], []);
    assert.equal(errors.filter(isCode("INVALID", /too old for byte frames/)).length, 1);
  });
});

describe("kept bytes", () => {
  it("keeps bytes at once, then the newest at most once per 2.2 seconds", async (t) => {
    const { net, open } = await hosted(t);
    const game = open();
    game.keep(new Uint8Array([1, 2]));
    assert.deepEqual(net.frames("keep"), [{ k: "K1", b: [1, 2] }]);
    game.keep(new Uint8Array([3]));
    const latest = new Uint8Array([4]);
    game.keep(latest);
    latest[0] = 99;
    t.mock.timers.tick(2100);
    assert.equal(net.frames("keep").length, 1);
    t.mock.timers.tick(200);
    assert.deepEqual(net.frames("keep"), [
      { k: "K1", b: [1, 2] },
      { k: "K1", b: [4] },
    ]);
    t.mock.timers.tick(5000);
    assert.equal(net.frames("keep").length, 2, "kept bytes go out once");
  });

  it("checks the size and drops what waits when the game closes", async (t) => {
    const { net, open } = await hosted(t);
    const game = open();
    assert.throws(() => game.keep(new Uint8Array(16385)), isCode("INVALID", /16385 bytes, the limit is 16384/));
    assert.throws(() => game.keep(new Uint8Array(0)), { code: "INVALID" });
    game.keep(new Uint8Array([1]));
    game.keep(new Uint8Array([2]));
    net.push("close", { k: "K1" });
    t.mock.timers.tick(3000);
    assert.deepEqual(net.frames("keep"), [{ k: "K1", b: [1] }]);
  });

  it("hands a resumed game the bytes the server kept, and has none for a game that wasn't kept", async (t) => {
    const { net, open, opened } = await hosted(t);
    const fresh = open();
    assert.equal(fresh.kept, null);
    net.push("open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN] });
    net.pushBytes("k K2", [5, 6, 7]);
    assert.deepEqual([...(opened[1]?.kept ?? [])], [5, 6, 7]);
    assert.equal(fresh.kept, null);
  });
});

describe("bot.mode with a world or avatars", () => {
  it("says av: 1 in the hello for avatars and uploads the world library with the client for a world", async (t) => {
    const { net, link } = linked(t);
    const published: boolean[] = [];
    const games = new HostedGames({
      link,
      failed: () => {},
      publish: async (_dir, world) => {
        published.push(world);
        return HASH;
      },
      watch: () => () => {},
    });
    games.define({ client: "client", avatars: true }, () => {});
    net.open();
    await settle();
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true, av: 1 }]);
    assert.deepEqual(published, [false]);
    const bad = new HostedGames({ link, failed: () => {}, publish: async () => HASH, watch: () => () => {} });
    assert.throws(() => bad.define({ client: "client", world: 3 as never }, () => {}), { code: "INVALID" });
    assert.throws(() => bad.define({ client: "client", avatars: "yes" as never }, () => {}), { code: "INVALID" });
  });

  it("uploads the world library with a world's client and warns once when the game server is too old for it", async (t) => {
    const { net, link, errors } = linked(t);
    const older: Record<string, number> = { ...LIMITS };
    for (const key of ["byteFrames", "byteMax", "inFrames", "inMax", "keepMax"]) delete older[key];
    net.limits = older;
    const published: boolean[] = [];
    const games = new HostedGames({
      link,
      failed: (e) => errors.push(e),
      publish: async (_dir, world) => {
        published.push(world);
        return HASH;
      },
      watch: () => () => {},
    });
    games.define({ client: "client", world: { kinds: {} } }, () => {});
    net.open();
    await settle();
    await settle();
    assert.deepEqual(published, [true]);
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true }]);
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.equal(errors.filter(isCode("INVALID", /too old for byte frames/)).length, 1, "once until it changes");
  });
});

const runners = { axes: "xz", tick: 30, kinds: { runner: {} } } satisfies WorldDef;

async function worlds(t: TestContext, net: FakeNet) {
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session: fakeSession(), cid: "bot.t1", failed: (e) => errors.push(e) });
  const games = new HostedGames({ link, failed: (e) => errors.push(e), publish: async () => HASH, watch: () => () => {} });
  const seen: Array<{ game: HostedGame; runners: number; kept: number[] | null }> = [];
  games.define({ client: "client", world: runners }, (game) => {
    seen.push({ game, runners: game.world.all("runner").length, kept: game.kept && [...game.kept] });
    game.on("join", ({ player }) => {
      if (!game.world.all("runner").some((e) => e.owner === player.sid)) game.world.spawn("runner", { owner: player.sid });
    });
  });
  net.open();
  await settle();
  await settle();
  t.after(() => link.close());
  return { link, games, seen, errors };
}

describe("a mode with a world", () => {
  it("owns the game's byte frames and kept bytes, and keeps the world for a restart", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    const first = await worlds(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, players: [ANN] });
    const game = first.seen[0]?.game;
    assert.ok(game);
    assert.throws(() => game.sendBytes(new Uint8Array(1)), isCode("INVALID", /world\.send/));
    assert.throws(() => game.keep(new Uint8Array(1)), { code: "INVALID" });
    const heard: unknown[] = [];
    game.on("bytes", (e) => heard.push(e));
    net.pushBytes("m K1", bytesOf(["s1", [3]]));
    assert.deepEqual(heard, [], "players' bytes go to the world");
    t.mock.timers.tick(5000);
    const kept = net.frames("keep").at(-1);
    assert.ok(kept, "the world kept itself");
    assert.deepEqual(first.errors, []);

    const net2 = new FakeNet(t);
    const third = await worlds(t, net2);
    net2.push("open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN] });
    assert.equal(third.seen.length, 0, "a resumed world waits for its kept bytes");
    net2.pushBytes("k K1", kept.b as number[]);
    assert.equal(third.seen.length, 1);
    assert.equal(third.seen[0]?.runners, 1, "the world came back before the handler ran");
    assert.deepEqual(third.seen[0]?.kept, kept.b);
    assert.equal(third.seen[0]?.game.world.all("runner").length, 1, "join didn't spawn a second runner");
    net2.push("open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN] });
    t.mock.timers.tick(499);
    assert.equal(third.seen.length, 1);
    t.mock.timers.tick(1);
    assert.equal(third.seen.length, 2, "a world the server kept nothing for opens half a second later");
    assert.equal(third.seen[1]?.kept, null);
    assert.deepEqual(third.errors, []);
  });
});
