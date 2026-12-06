import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { HostedGames, type HostedGame, type HostedGameEvents } from "../src/modes.js";
import { AppBudget } from "../src/pace.js";
import { FakeRealtime, fakeSession, LIMITS, type Frame } from "./fakes.js";

const ANN = { s: "s1", u: "u1", n: "Ann", l: "en-US" };
const BOB = { s: "s2", u: "u2", n: "Bob", l: "tr-TR", sp: 1 };
const CEM = { s: "s3", u: "u3", n: "Cem", l: "en-US" };
const PAD = "x".repeat(100);
const HASH = "f".repeat(32);
const TICK = 100;
const publishing = () => ({ budget: new AppBudget(), publish: async () => HASH, watch: () => () => {} });

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function setup(t: TestContext, options: { syncMs?: number; limits?: Partial<typeof LIMITS>; rooms?: number } = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const session = fakeSession();
  const rt = new FakeRealtime(session);
  rt.limits = { ...LIMITS, ...options.limits };
  const errors: unknown[] = [];
  const games = new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e), ...publishing() });
  const opened: HostedGame[] = [];
  games.define({ client: "client", syncMs: options.syncMs }, (game) => {
    opened.push(game);
  });
  await settle();
  await settle();
  rt.clear();
  const open = (frame: Record<string, unknown> = {}): HostedGame => {
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB], ...frame });
    const game = opened[opened.length - 1];
    assert.ok(game);
    return game;
  };
  return { session, rt, games, opened, errors, open };
}

function record<K extends keyof HostedGameEvents>(game: HostedGame, event: K): Array<HostedGameEvents[K]> {
  const seen: Array<HostedGameEvents[K]> = [];
  game.on(event, (payload) => {
    seen.push(payload);
  });
  return seen;
}

function windows(frames: Frame[], ms: number, cost: (f: Frame) => number): number {
  let most = 0;
  for (let i = 0; i < frames.length; i++) {
    let sum = 0;
    for (let j = i; j < frames.length && (frames[j]?.at ?? 0) - (frames[i]?.at ?? 0) < ms; j++) sum += cost(frames[j] as Frame);
    most = Math.max(most, sum);
  }
  return most;
}

const isCode = (code: string, pattern: RegExp) => (e: unknown) => e instanceof WordBombError && e.code === code && pattern.test(e.message);

describe("bot.mode", () => {
  it("publishes the client, then sends am:ready with its hash on define and on every reconnect", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const games = new HostedGames({ realtime: rt, session, failed: () => {}, ...publishing() });
    games.define({ client: "client" }, () => {});
    assert.deepEqual(rt.frames("am:ready"), []);
    await settle();
    assert.deepEqual(rt.frames("am:ready"), [{ client: HASH, v: 2, resume: true }]);
    games.up();
    await settle();
    assert.equal(rt.frames("am:ready").length, 2);
    session.capabilities = { ...session.capabilities, mode: false };
    games.up();
    await settle();
    assert.equal(rt.frames("am:ready").length, 2);
  });

  it("game.now() follows the server clock from the am:ready reply", async (t) => {
    const { rt, games, open } = await setup(t);
    rt.reply = (e) => (e === "am:ready" ? { ok: true, rooms: 0, limits: LIMITS, now: Date.now() + 5000 } : { ok: true });
    games.up();
    await settle();
    const game = open();
    assert.equal(game.now(), Date.now() + 5000);
    t.mock.timers.tick(1000);
    assert.equal(game.now(), Date.now() + 5000);
  });

  it("reports a refused am:ready", async (t) => {
    const { rt, games, errors } = await setup(t);
    rt.reply = () => ({ ok: false, reason: "denied" });
    games.up();
    await settle();
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "FORBIDDEN");
  });

  it("announces the latest client again once a rate limited am:ready is allowed", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    const hashes = ["a".repeat(32), "b".repeat(32)];
    let changed: () => void = () => {};
    const games = new HostedGames({ realtime: rt, session, budget: new AppBudget(), failed: (e) => errors.push(e), publish: async () => hashes.shift() ?? "b".repeat(32), watch: (_dir, fn) => ((changed = fn), () => {}) });
    let limited = 2;
    rt.reply = (e) => {
      if (e === "am:ready" && limited-- > 0) throw new WordBombError("RATE_LIMITED", "am:ready was rejected");
      return { ok: true, rooms: 0, limits: LIMITS, now: Date.now() };
    };
    games.define({ client: "client", watch: true }, () => {});
    await settle();
    await settle();
    assert.equal(rt.frames("am:ready").length, 1);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /am:ready/)).length, 1);
    changed();
    await settle();
    await settle();
    assert.equal(rt.frames("am:ready").length, 1, "a new hash waits for the retry instead of hitting the limit again");
    t.mock.timers.tick(2000);
    await settle();
    await settle();
    assert.equal(rt.frames("am:ready").length, 2);
    t.mock.timers.tick(4000);
    await settle();
    assert.deepEqual(rt.frames("am:ready").map((f) => f.client), ["a".repeat(32), "b".repeat(32), "b".repeat(32)]);
    assert.equal(errors.length, 1);
  });

  it("retries a failed upload with backoff and reports it once", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    let fails = 3;
    let calls = 0;
    const games = new HostedGames({
      realtime: rt,
      session,
      budget: new AppBudget(),
      failed: (e) => errors.push(e),
      publish: async () => {
        calls++;
        if (fails-- > 0) throw new WordBombError("HTTP", "could not reach the modes server");
        return HASH;
      },
      watch: () => () => {},
    });
    games.define({ client: "client" }, () => {});
    await settle();
    assert.equal(calls, 1);
    for (const wait of [999, 1, 2000, 4000]) {
      t.mock.timers.tick(wait);
      await settle();
    }
    await settle();
    assert.equal(calls, 4);
    assert.equal(errors.length, 1);
    assert.deepEqual(rt.frames("am:ready"), [{ client: HASH, v: 2, resume: true }]);
  });

  it("doesn't retry a client folder the server would refuse", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    let calls = 0;
    const games = new HostedGames({
      realtime: rt,
      session,
      budget: new AppBudget(),
      failed: () => {},
      publish: async () => {
        calls++;
        throw new WordBombError("INVALID", "client bundle: no index.html");
      },
      watch: () => () => {},
    });
    games.define({ client: "client" }, () => {});
    await settle();
    t.mock.timers.tick(120000);
    await settle();
    assert.equal(calls, 1);
  });

  it("checks the definition", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const games = new HostedGames({ realtime: new FakeRealtime(session), session, failed: () => {}, ...publishing() });
    assert.throws(() => games.define({ client: "" }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: new URL("https://example.com/client") }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: "client", syncMs: 49 }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: "client", syncMs: 1001 }, () => {}), { code: "INVALID" });
    games.define({ client: "client", syncMs: 50 }, () => {});
    assert.throws(() => games.define({ client: "client" }, () => {}), { code: "INVALID" });
    const offline = new HostedGames({ realtime: null, session, failed: () => {}, ...publishing() });
    assert.throws(() => offline.define({ client: "client" }, () => {}), { code: "REALTIME_DOWN" });
  });

  it("warns when Game mode is off", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession({ mode: false });
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e), ...publishing() }).define({ client: "client" }, () => {});
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "MODE_OFF");
    assert.deepEqual(rt.frames("am:ready"), []);
  });

  it("types state and views from bot.mode's type arguments", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const games = new HostedGames({ realtime: rt, session, failed: () => {}, ...publishing() });
    const seen: number[] = [];
    games.define<{ round: number }, { secret: string }>({ client: "client" }, (game) => {
      game.state = { round: 1 };
      game.view("s1", { secret: "ANT" });
      seen.push(game.state.round, game.view("s1").secret.length);
    });
    await settle();
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    assert.deepEqual(seen, [1, 3]);
  });
});

describe("HostedGame", () => {
  it("opens once per room with its players", async (t) => {
    const { opened, open } = await setup(t);
    const game = open({ locale: "tr-TR", players: [ANN, BOB] });
    assert.equal(opened.length, 1);
    assert.equal(game.key, "K1");
    assert.equal(game.language, "tr-TR");
    assert.equal(game.started, false);
    assert.equal(game.resumed, false);
    assert.equal(game.isOpen, true);
    assert.deepEqual(game.players.get("s2"), { sid: "s2", userId: "u2", name: "Bob", language: "tr-TR", spectating: true });
    assert.deepEqual(game.players.get("s1"), { sid: "s1", userId: "u1", name: "Ann", language: "en-US", spectating: false });
  });

  it("tracks joins, changes, leaves, starts and stops", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    const joins = record(game, "join");
    const changes = record(game, "change");
    const leaves = record(game, "leave");
    const starts = record(game, "start");
    const stops = record(game, "stop");
    game.view("s1").x = 1;
    games.receive("am:join", { k: "K1", p: CEM });
    games.receive("am:join", { k: "K1", p: { ...BOB, sp: undefined } });
    games.receive("am:join", { k: "K1", p: { ...BOB, sp: undefined } });
    games.receive("am:leave", { k: "K1", s: "s1" });
    games.receive("am:join", { k: "OTHER", p: CEM });
    games.receive("am:start", { k: "K1" });
    assert.equal(game.started, true);
    games.receive("am:stop", { k: "K1" });
    assert.equal(game.started, false);
    assert.deepEqual(joins.map((e) => e.player.sid), ["s3"]);
    assert.equal(changes.length, 1);
    assert.equal(changes[0]?.previous.spectating, true);
    assert.equal(changes[0]?.player.spectating, false);
    assert.deepEqual(leaves.map((e) => e.player.name), ["Ann"]);
    assert.equal(starts.length, 1);
    assert.equal(stops.length, 1);
    assert.deepEqual([...game.players.keys()], ["s2", "s3"]);
    assert.throws(() => game.view("s1"), { code: "NOT_FOUND" });
  });

  it("maps inputs and submits", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    const inputs = record(game, "input");
    const submits = record(game, "submit");
    games.receive("am:in", { k: "K1", s: "s2", u: "u2", n: "dg-watch", d: { s: "s1" } });
    games.receive("am:in", { k: "K1", s: "s1", u: "u1", n: "submit", d: { w: "hello", rw: "HELLO", ok: true, fo: false, cat: ["animals", 3, {}] } });
    games.receive("am:in", { k: "K1", s: "nobody", u: "u9", n: "dg-skip" });
    assert.deepEqual(
      inputs.map((e) => [e.player.sid, e.name]),
      [
        ["s2", "dg-watch"],
        ["s1", "submit"],
      ],
    );
    assert.equal(submits.length, 1);
    const { game: from, player, ...rest } = submits[0]!;
    assert.equal(from, game);
    assert.equal(player.sid, "s1");
    assert.deepEqual(rest, { word: "HELLO", typed: "hello", valid: true, folded: false, categories: ["animals", "3"] });
  });

  it("syncs the state every 100 ms by default: full first, then one batch of patches per tick", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK - 1);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(1);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 1 } }]);
    rt.clear();
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    game.state.a = 3;
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["a"], 3], [["b"], { c: [1, 2] }]] }]);
    rt.clear();
    t.mock.timers.tick(5 * TICK);
    assert.deepEqual(rt.sent, []);
    const b = game.state.b as { c: number[] };
    b.c[1] = 5;
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["b", "c", 1], 5]] }]);
    rt.clear();
    game.state = { pad: PAD, z: 1 };
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["z"], 1], [["a"]], [["b"]]] }]);
    assert.throws(() => Reflect.set(game, "state", []), { code: "INVALID" });
  });

  it("sends state as JSON: toJSON, dropped undefined and functions, null for non-finite numbers", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state = { at: new Date(0), gone: undefined, fn: () => 1, list: [undefined, Number.NaN, 1], line: "one\ntwo\t\"three\"" };
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: JSON.parse(JSON.stringify(game.state)) }]);
  });

  it("uses the configured cadence", async (t) => {
    const { rt, open } = await setup(t, { syncMs: 250 });
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(100);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(150);
    assert.equal(rt.frames("am:state").length, 1);
  });

  it("flush sends right away", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.flush();
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 1 } }]);
  });

  it("batches every player's view into one frame per tick", async (t) => {
    const { rt, games, open } = await setup(t);
    const game = open();
    games.receive("am:join", { k: "K1", p: CEM });
    game.view("s1", { pad: PAD, seats: { s3: { w: "AB" } } });
    game.view("s2", { pad: PAD, seats: { s3: { w: "AB" } } });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s1: { f: { pad: PAD, seats: { s3: { w: "AB" } } } }, s2: { f: { pad: PAD, seats: { s3: { w: "AB" } } } } } }]);
    rt.clear();
    const seats = (sid: string) => game.view(sid).seats as Record<string, { w: string }>;
    seats("s1").s3!.w = "ABC";
    seats("s2").s3!.w = "ABC";
    game.view("s3", { pad: PAD, x: 1 });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s3: { f: { pad: PAD, x: 1 } }, s1: { p: [[["seats", "s3", "w"], "ABC"]] }, s2: { p: [[["seats", "s3", "w"], "ABC"]] } } }]);
    rt.clear();
    game.view("s3", { pad: PAD, x: 2 });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s3: { p: [[["x"], 2]] } } }]);
  });

  it("puts at most 32 views in a frame and the rest in the next tick", async (t) => {
    const { rt, games, open } = await setup(t);
    const game = open({ players: [] });
    for (let i = 0; i < 40; i++) {
      games.receive("am:join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`).watching = "p0";
    }
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view").map((f) => Object.keys(f.v as object).length), [32]);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view").map((f) => Object.keys(f.v as object).length), [32, 8]);
    const sids = new Set(rt.frames("am:view").flatMap((f) => Object.keys(f.v as object)));
    assert.equal(sids.size, 40);
  });

  it("keeps a view frame under 64 KB", async (t) => {
    const { rt, games, open } = await setup(t);
    const game = open({ players: [] });
    for (let i = 0; i < 12; i++) {
      games.receive("am:join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`, { blob: "v".repeat(8000) });
    }
    for (let i = 0; i < 30; i++) t.mock.timers.tick(TICK);
    const frames = rt.sent.filter((f) => f.e === "am:view");
    assert.ok(frames.length >= 2);
    assert.ok(frames.every((f) => f.bytes <= 65536));
    assert.equal(new Set(frames.flatMap((f) => Object.keys(f.d.v as object))).size, 12);
  });

  it("sends the whole object when a patch would be bigger than it", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [
      { k: "K1", f: { a: 1 } },
      { k: "K1", f: { a: 2, b: { c: [1, 2] } } },
    ]);
  });

  it("sends the whole object when a patch would have more operations than the server takes", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    const big: Record<string, number> = {};
    for (let i = 0; i < 600; i++) big[`k${i}`] = 0;
    game.state.pad = Array.from({ length: 20 }, () => "y".repeat(2000));
    game.state.big = big;
    t.mock.timers.tick(TICK);
    t.mock.timers.tick(2000);
    rt.clear();
    for (let i = 0; i < 512; i++) big[`k${i}`] = 1;
    t.mock.timers.tick(TICK);
    const patched = rt.frames("am:state")[0];
    assert.ok(Array.isArray(patched?.p) && patched.p.length === 512);
    rt.clear();
    t.mock.timers.tick(2000);
    for (let i = 0; i < 513; i++) big[`k${i}`] = 2;
    t.mock.timers.tick(TICK);
    const full = rt.frames("am:state")[0];
    assert.equal(full?.p, undefined);
    assert.deepEqual(full?.f, game.state);
  });

  it("answers resync and full with the whole state, without warnings or waiting", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    game.state.a = 2;
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state")[1], { k: "K1", p: [[["a"], 2]] });
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 2 } }]);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.equal(rt.frames("am:state").length, 1);
    assert.deepEqual(errors, []);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "quota" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 2 } }], "quota is answered with a whole state to compact");
    assert.deepEqual(errors, []);
  });

  it("warns when the storage quota keeps refusing a game's updates", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    games.receive("am:drop", { k: "K1", kind: "state", reason: "quota" });
    t.mock.timers.tick(3000);
    assert.deepEqual(errors, []);
    games.receive("am:drop", { k: "K1", kind: "view", s: "s1", reason: "quota" });
    games.receive("am:drop", { k: "K1", kind: "state", reason: "quota" });
    assert.equal(errors.filter(isCode("INVALID", /too big, or change too much/)).length, 1);
    rt.clear();
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 1 } }]);
    games.receive("am:drop", { k: "K1", kind: "state", reason: "quota" });
    assert.equal(errors.length, 1, "warned once");
  });

  it("backs off quietly while Word Bomb is busy and resends whole", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "busy" });
    for (let i = 0; i < 9; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 1 } }]);
    assert.deepEqual(errors, []);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "full" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
    assert.equal(rt.frames("am:state").length, 1);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /store for game state is full/)).length, 1);
  });

  it("answers a player's resync request with their whole view", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.view("s1", { w: "A" });
    game.view("s2", { w: "B" });
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "resync" });
    games.receive("am:drop", { k: "K1", kind: "view", s: "s2", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: {} }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s2: { f: { w: "B" } } } }]);
    assert.deepEqual(errors, []);
  });

  it("sends a dropped state whole again, backing off when the same one keeps being dropped", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "invalid" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 1 } }]);
    assert.ok(errors.some(isCode("INVALID", /dropped a state update \(invalid\)/)));
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "state", reason: "limited" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(2 * TICK);
    assert.equal(rt.frames("am:state").length, 1);
    assert.ok(errors.some(isCode("RATE_LIMITED", /dropped a state update \(limited\)/)));
  });

  it("sends a dropped view whole again, and every view when the whole frame was refused", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.view("s1", { pad: PAD, w: "A" });
    game.view("s2", { pad: PAD, w: "B" });
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "view", s: "s2", reason: "invalid" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s2: { f: { pad: PAD, w: "B" } } } }]);
    assert.deepEqual(rt.frames("am:state"), []);
    rt.clear();
    t.mock.timers.tick(3000);
    games.receive("am:drop", { k: "K1", kind: "view", reason: "limited" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s1: { f: { pad: PAD, w: "A" } }, s2: { f: { pad: PAD, w: "B" } } } }]);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "view", s: "gone", reason: "seat" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.sent, []);
    assert.equal(errors.filter((e) => /view update/.test(String(e))).length, 2);
  });

  it("warns once about a dropped event and doesn't send it again", async (t) => {
    const { rt, games, errors, open } = await setup(t);
    const game = open();
    game.emit("boom");
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:drop", { k: "K1", kind: "event", n: "boom", reason: "limited" });
    games.receive("am:drop", { k: "K1", kind: "event", n: "boom", reason: "limited" });
    games.receive("am:drop", { k: "K1", kind: "event", n: "hint", reason: "seat" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.sent, []);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /dropped event boom/)).length, 1);
    assert.equal(errors.length, 1, "a targeted event whose players left isn't an error");
  });

  it("closes the game when the server says the room isn't hosted", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    games.receive("am:drop", { k: "K1", kind: "state", reason: "room" });
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
    assert.equal(games.size, 0);
  });

  it("keeps the state under the server's size limit", async (t) => {
    const { rt, errors, open } = await setup(t);
    const game = open();
    game.state.parts = Array.from({ length: 33 }, () => "z".repeat(2000));
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    assert.match(String(errors[0]), /state is \d+ bytes as JSON, the limit is 65000/);
    (game.state.parts as string[]).pop();
    t.mock.timers.tick(TICK);
    assert.equal(rt.frames("am:state").length, 1);
    assert.equal(errors.length, 1);
  });

  it("refuses state JSON can't hold or a patch can't carry", async (t) => {
    const { rt, errors, open } = await setup(t);
    const game = open();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    game.state.loop = loop;
    t.mock.timers.tick(TICK);
    game.state = { n: 10n };
    t.mock.timers.tick(TICK);
    game.state = JSON.parse('{"__proto__":{"x":1}}');
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    assert.match(String(errors[0]), /state\.loop\.self is circular/);
    assert.match(String(errors[1]), /state\.n is a BigInt/);
    assert.match(String(errors[2]), /state has the key __proto__/);
    assert.throws(() => game.emit("hit", { n: 1n }), { code: "INVALID" });
    game.state = { fine: "line\nbreaks and \u0001 control characters are just text" };
    t.mock.timers.tick(TICK);
    assert.equal(rt.frames("am:state").length, 1);
  });

  it("end flushes the state and asks the server to end", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state.over = true;
    await game.end(["s2", "s1"]);
    assert.deepEqual(
      rt.sent.map((f) => f.e),
      ["am:state", "am:end"],
    );
    assert.deepEqual(rt.frames("am:end"), [{ k: "K1", r: ["s2", "s1"] }]);
    await game.end([]);
    assert.deepEqual(rt.frames("am:end")[1], { k: "K1", r: [] });
    rt.reply = () => ({ ok: false, reason: "limited" });
    await assert.rejects(game.end(["s1"]), { code: "RATE_LIMITED" });
    await assert.rejects(game.end(["s1", "s1"]), { code: "INVALID" });
    await assert.rejects(game.end(Array.from({ length: 65 }, (_, i) => `p${i}`)), { code: "INVALID" });
  });

  it("queues one-shot events and sends them after the state and views of the same tick", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    game.state.hp = 3;
    game.view("s1").mine = 1;
    assert.equal(game.emit("dg-hit", { s: "s1", d: 4 }), true);
    assert.equal(game.emit("dg-roar"), true);
    game.emit("correct", { id: "s1", word: "ANT" }, { to: "s1" });
    game.emit("wrong", { id: "s2", word: "XQ", result: 5 }, { to: new Set(["s1", "s2"]) });
    assert.equal(game.emit("dg-det", {}, { to: [] }), false);
    assert.equal(rt.sent.length, 0);
    t.mock.timers.tick(TICK);
    assert.deepEqual(
      rt.sent.map((f) => f.e),
      ["am:state", "am:view", "am:event", "am:event", "am:event", "am:event"],
    );
    assert.deepEqual(rt.frames("am:event"), [
      { k: "K1", n: "dg-hit", d: { s: "s1", d: 4 } },
      { k: "K1", n: "dg-roar" },
      { k: "K1", n: "correct", d: { id: "s1", word: "ANT" }, to: "s1" },
      { k: "K1", n: "wrong", d: { id: "s2", word: "XQ", result: 5 }, to: ["s1", "s2"] },
    ]);
    assert.throws(() => game.emit("Bad Name"), { code: "INVALID" });
    assert.throws(() => game.emit("dg-hit", {}, { to: Array.from({ length: 33 }, (_, i) => `p${i}`) }), { code: "INVALID" });
    assert.throws(() => game.emit("big", { s: "x".repeat(9000) }), { code: "INVALID" });
  });

  it("refuses an event whose targets make it cost more than a game sends in a second", async (t) => {
    const { open } = await setup(t, { limits: { bytes: 20000 } });
    const game = open({ players: ["s1", "s2", "s3", "s4", "s5"].map((s) => ({ s, u: `u-${s}`, n: s, l: "en-US" })) });
    const to = ["s1", "s2", "s3", "s4", "s5"];
    assert.throws(() => game.emit("big", { s: "x".repeat(4000) }, { to }), { code: "INVALID" });
    assert.equal(game.emit("big", { s: "x".repeat(4000) }, { to: "s1" }), true);
  });

  it("paces events under the room's rate and drops ones that waited too long, warning once", async (t) => {
    const { rt, errors, open } = await setup(t, { limits: { events: 10 } });
    const game = open();
    for (let i = 0; i < 10; i++) assert.equal(game.emit("tick", { i }), true);
    assert.equal(game.emit("tick", { i: 10 }), false);
    for (let i = 0; i < 15; i++) t.mock.timers.tick(TICK);
    const sent = rt.frames("am:event").length;
    assert.ok(sent >= 7 && sent < 10, `sent ${sent}`);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /waited over 1000 ms/)).length, 1);
    assert.ok(windows(rt.sent.filter((f) => f.e === "am:event"), 1000, () => 1) <= 10);
  });

  it("holds every room and the whole application under the server's limits", async (t) => {
    const limits = { frames: 12, events: 10, bytes: 9000, appFrames: 30, appBytes: 20000 };
    const { rt, games, opened, errors } = await setup(t, { limits });
    for (let r = 0; r < 4; r++) games.receive("am:open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB, CEM] });
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let step = 0; step < 300; step++) {
      for (const game of opened) {
        game.state.clock = step;
        game.state[`k${Math.floor(rand() * 20)}`] = "w".repeat(Math.floor(rand() * 400));
        game.view(["s1", "s2", "s3"][Math.floor(rand() * 3)] ?? "s1").n = step;
        if (rand() < 0.3) game.emit("ping", { step });
        if (rand() < 0.05) game.flush();
      }
      t.mock.timers.tick(50);
    }
    const frames = rt.sent.filter((f) => f.e === "am:state" || f.e === "am:view" || f.e === "am:event");
    assert.ok(frames.length > 100);
    assert.ok(windows(frames, 1000, () => 1) <= limits.appFrames, "app frames");
    assert.ok(windows(frames, 1000, (f) => f.bytes) <= limits.appBytes, "app bytes");
    for (const game of opened) {
      const mine = frames.filter((f) => f.d.k === game.key);
      assert.ok(windows(mine.filter((f) => f.e !== "am:event"), 1000, () => 1) <= limits.frames, "room frames");
      assert.ok(windows(mine.filter((f) => f.e === "am:event"), 1000, () => 1) <= limits.events, "room events");
      assert.ok(windows(mine, 1000, (f) => f.bytes) <= limits.bytes, "room bytes");
      const states = mine.filter((f) => f.e === "am:state");
      assert.ok(states.length > 10, `${game.key} got ${states.length} state frames`);
    }
    for (let i = 0; i < 40; i++) t.mock.timers.tick(TICK);
    for (const game of opened) {
      const last = rt.sent.filter((f) => f.e === "am:state" && f.d.k === game.key);
      let shown: unknown = {};
      for (const f of last) shown = f.d.f ?? shown;
      const fullAt = last.map((f) => f.d.f !== undefined).lastIndexOf(true);
      for (const f of last.slice(fullAt + 1)) for (const [path, value] of f.d.p as Array<[string[], unknown]>) Reflect.set(shown as object, path[0] ?? "", value);
      assert.deepEqual(shown, JSON.parse(JSON.stringify(game.state)), "changes skipped while out of budget arrive merged");
    }
    assert.ok(errors.every((e) => !(e instanceof WordBombError && e.code === "INVALID")));
  });

  it("serves rooms in turn when the application is out of budget", async (t) => {
    const { rt, games, opened } = await setup(t, { limits: { appFrames: 10 } });
    for (let r = 0; r < 4; r++) games.receive("am:open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN] });
    for (let step = 0; step < 100; step++) {
      for (const game of opened) game.state.step = step;
      t.mock.timers.tick(TICK);
    }
    const counts = opened.map((game) => rt.frames("am:state").filter((f) => f.k === game.key).length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, counts.join(","));
    assert.ok(counts.reduce((a, b) => a + b, 0) <= 85);
  });

  it("keeps a game across a reconnect and sends everything again", async (t) => {
    const { rt, games, opened, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.view("s1").v = 1;
    t.mock.timers.tick(TICK);
    const leaves = record(game, "leave");
    const joins = record(game, "join");
    const starts = record(game, "start");
    games.down();
    rt.connected = false;
    game.state.a = 2;
    t.mock.timers.tick(TICK);
    assert.equal(game.emit("dg-hit"), false);
    rt.connected = true;
    rt.clear();
    games.up();
    await settle();
    assert.deepEqual(rt.frames("am:ready"), [{ client: HASH, v: 2 }]);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), []);
    games.receive("am:open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN, CEM] });
    assert.equal(opened.length, 1);
    assert.deepEqual(leaves.map((e) => e.player.sid), ["s2"]);
    assert.deepEqual(joins.map((e) => e.player.sid), ["s3"]);
    assert.equal(starts.length, 1);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 2 } }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s1: { f: { v: 1 } } } }]);
    t.mock.timers.tick(60000);
    assert.equal(game.isOpen, true);
  });

  it("keeps a live game when the room opens again without resume and sends it whole", async (t) => {
    const { rt, games, opened, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.view("s1").v = 1;
    t.mock.timers.tick(TICK);
    rt.clear();
    const closes = record(game, "close");
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB] });
    assert.equal(opened.length, 1);
    assert.deepEqual(closes, []);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 1 } }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s1: { f: { v: 1 } } } }]);
  });

  it("rebuilds a resumed room from the server's last full state and the patches since", async (t) => {
    const { rt, open } = await setup(t);
    const state = { f: { dg: { lv: 3, foes: [1, 2] }, gone: 1 }, ps: [[[["dg", "lv"], 4]], [[["gone"]], [["dg", "foes", 1], 9]]] };
    const game = open({ resume: 1, started: true, state, views: { s1: { f: null, ps: [[[["seats"], {}]]] }, ghost: { f: { x: 1 }, ps: [] } } });
    assert.equal(game.resumed, true);
    assert.equal(game.started, true);
    assert.deepEqual(game.state, { dg: { lv: 4, foes: [1, 9] } });
    assert.deepEqual(game.view("s1"), { seats: {} });
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { dg: { lv: 4, foes: [1, 9] } } }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", v: { s1: { f: { seats: {} } } } }]);
  });

  it("closes on am:close and stops syncing", async (t) => {
    const { rt, games, opened, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    t.mock.timers.tick(TICK);
    rt.clear();
    games.receive("am:close", { k: "K1" });
    assert.deepEqual(closes.map((e) => e.reason), ["closed"]);
    assert.equal(game.isOpen, false);
    assert.equal(games.size, 0);
    game.state.a = 1;
    game.flush();
    t.mock.timers.tick(500);
    assert.deepEqual(rt.sent, []);
    assert.equal(game.emit("dg-hit"), false);
    await assert.rejects(game.end([]), { code: "NOT_IN_ROOM" });
    open();
    assert.equal(opened.length, 2);
    assert.notEqual(opened[1], game);
  });

  it("waits 45 seconds after a reconnect for the server to hand a room back", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    games.down();
    games.up();
    await settle();
    t.mock.timers.tick(44999);
    assert.equal(game.isOpen, true);
    t.mock.timers.tick(1);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
  });

  it("closes every room when the connection stays down past the grace", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    games.down();
    t.mock.timers.tick(60000);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
    assert.equal(games.size, 0);
  });
});

describe("game timers and signal", () => {
  it("runs after and every, and clears them when the match stops", async (t) => {
    const { games, open } = await setup(t);
    const game = open({ started: true });
    const seen: string[] = [];
    game.after(250, () => seen.push("after"));
    game.every(100, () => seen.push("every"));
    const cancel = game.after(50, () => seen.push("canceled"));
    cancel();
    t.mock.timers.tick(300);
    assert.deepEqual(seen, ["every", "every", "after", "every"]);
    const signal = game.signal;
    games.receive("am:stop", { k: "K1" });
    assert.equal(signal.aborted, true);
    assert.equal(game.signal.aborted, false);
    t.mock.timers.tick(1000);
    assert.equal(seen.length, 4);
    game.every(100, () => seen.push("lobby"));
    t.mock.timers.tick(100);
    assert.deepEqual(seen.slice(4), ["lobby"]);
  });

  it("clears timers and aborts the signal for good when the game closes", async (t) => {
    const { games, errors, open } = await setup(t);
    const game = open();
    const seen: number[] = [];
    game.every(100, () => {
      seen.push(1);
      throw new Error("tick failed");
    });
    game.after(100, async () => {
      throw new Error("async failed");
    });
    t.mock.timers.tick(100);
    await settle();
    assert.equal(seen.length, 1);
    assert.ok(errors.some((e) => String(e).includes("tick failed")));
    assert.ok(errors.some((e) => String(e).includes("async failed")));
    games.receive("am:close", { k: "K1" });
    assert.equal(game.signal.aborted, true);
    t.mock.timers.tick(1000);
    assert.equal(seen.length, 1);
    game.after(10, () => seen.push(2))();
    t.mock.timers.tick(100);
    assert.equal(seen.length, 1);
    assert.throws(() => game.every(0, () => {}), { code: "INVALID" });
    assert.throws(() => game.after(-1, () => {}), { code: "INVALID" });
  });

  it("clears timers when the bot stops hosting", async (t) => {
    const { games, open } = await setup(t);
    const game = open();
    let runs = 0;
    game.every(100, () => runs++);
    games.stop();
    t.mock.timers.tick(1000);
    assert.equal(runs, 0);
    assert.equal(game.signal.aborted, true);
  });
});

function ws2Drops(frames: Frame[], limit: number, cost: (f: Frame) => number): number {
  let at = Number.NEGATIVE_INFINITY;
  let used = 0;
  let drops = 0;
  for (const f of frames) {
    if (f.at - at >= 1000) {
      at = f.at;
      used = 0;
    }
    used += cost(f);
    if (used > limit) drops++;
  }
  return drops;
}

const fanOf = (f: Frame) => (Array.isArray(f.d.to) ? f.d.to.length : 1);

describe("pacing against ws2's fixed one-second meters", () => {
  for (const size of [26_000, 50_000, 60_000]) {
    it(`never overruns a room with a ${size} byte state changing every tick`, async (t) => {
      const { rt, games, opened } = await setup(t);
      games.receive("am:open", { k: "K1", locale: "en-US", started: true, players: [ANN] });
      const game = opened[0]!;
      for (let step = 0; step < 100; step++) {
        game.state.board = String(step % 10).repeat(size);
        t.mock.timers.tick(TICK);
      }
      const frames = rt.sent.filter((f) => f.e === "am:state");
      assert.ok(frames.length >= 8, `${frames.length} frames in 10 s`);
      assert.equal(ws2Drops(frames, LIMITS.bytes, (f) => f.bytes), 0);
      assert.equal(ws2Drops(frames, LIMITS.frames, () => 1), 0);
      for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
      const last = rt.sent.filter((f) => f.e === "am:state").at(-1);
      assert.deepEqual(last?.d.f, game.state);
    });
  }

  it("never overruns the application with big states in many rooms, and serves every room", async (t) => {
    const { rt, games, opened } = await setup(t);
    for (let r = 0; r < 5; r++) games.receive("am:open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB] });
    for (let step = 0; step < 150; step++) {
      for (const game of opened) {
        game.state.board = String(step % 10).repeat(40_000);
        game.view("s1").n = step;
        if (step % 3 === 0) game.emit("hit", { pad: "p".repeat(3000) }, { to: ["s1", "s2"] });
      }
      t.mock.timers.tick(TICK);
    }
    const frames = rt.sent.filter((f) => f.e.startsWith("am:") && f.e !== "am:ready");
    const cost = (f: Frame) => f.bytes * (f.e === "am:event" ? fanOf(f) : 1);
    assert.equal(ws2Drops(frames, LIMITS.appBytes, cost), 0);
    assert.equal(ws2Drops(frames, LIMITS.appFrames, () => 1), 0);
    for (const game of opened) {
      const mine = frames.filter((f) => f.d.k === game.key);
      assert.equal(ws2Drops(mine, LIMITS.bytes, cost), 0);
      assert.ok(mine.filter((f) => f.e === "am:state").length >= 3, `${game.key} was starved`);
    }
  });
});

describe("games that open with players seated or mid-match", () => {
  async function hosted(t: TestContext) {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const seen: string[] = [];
    const games = new HostedGames({ realtime: rt, session, failed: () => {}, ...publishing() });
    games.define({ client: "client" }, (game) => {
      seen.push(`open ${game.key} ${game.resumed}`);
      game.on("join", ({ player }) => seen.push(`join ${player.sid}`));
      game.on("start", () => seen.push(`start ${game.key}`));
    });
    await settle();
    return { rt, games, seen };
  }

  it("fires join for every player already in the room, then start when the match runs", async (t) => {
    const { games, seen } = await hosted(t);
    games.receive("am:open", { k: "K1", locale: "en-US", started: true, players: [ANN, BOB] });
    games.receive("am:open", { k: "K2", locale: "en-US", started: false, players: [CEM] });
    assert.deepEqual(seen, ["open K1 false", "join s1", "join s2", "start K1", "open K2 false", "join s3"]);
  });

  it("does the same for a resumed game, and only calls a game resumed when the server sent its state", async (t) => {
    const { games, seen } = await hosted(t);
    games.receive("am:open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN], state: { f: { a: 1 }, ps: [] }, views: {} });
    games.receive("am:open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [BOB] });
    games.receive("am:open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [CEM], state: { f: null, ps: [] }, views: {} });
    assert.deepEqual(seen, ["open K1 true", "join s1", "start K1", "open K2 false", "join s2", "start K2", "open K3 false", "join s3"]);
  });

  it("asks the server for its copy of the games only when the process holds none", async (t) => {
    const { rt, games } = await hosted(t);
    assert.deepEqual(rt.frames("am:ready"), [{ client: HASH, v: 2, resume: true }]);
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    games.down();
    games.up();
    await settle();
    assert.deepEqual(rt.frames("am:ready")[1], { client: HASH, v: 2 });
  });
});

describe("the AGENTS.md game example", () => {
  interface State {
    scores: Record<string, number>;
    bonus: string;
    endsAt: number;
  }
  interface View {
    typed: string;
  }
  type Game = HostedGame<State, View>;
  const LETTERS = "ABCDEFGHIJKLMNOPRSTUW";
  const randomLetter = () => LETTERS[Math.floor(Math.random() * LETTERS.length)] ?? "A";
  const ranking = (game: Game) =>
    [...game.players.values()]
      .filter((player) => !player.spectating)
      .map((player) => player.sid)
      .sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
  const handler = (game: Game) => {
    if (!game.resumed || !game.started) game.state = { scores: {}, bonus: "", endsAt: 0 };
    game.on("join", ({ player }) => {
      game.state.scores[player.sid] ??= 0;
      game.view(player.sid).typed ??= "";
    });
    game.on("leave", ({ player }) => {
      delete game.state.scores[player.sid];
    });
    game.on("start", () => {
      if (!game.state.endsAt) {
        game.state.endsAt = game.now() + 60_000;
        game.state.bonus = randomLetter();
        game.state.scores = Object.fromEntries([...game.players.keys()].map((sid) => [sid, 0]));
      }
      const signal = game.signal;
      const finish = () => {
        game.end(ranking(game)).catch(() => {
          if (!signal.aborted) game.after(3_000, finish);
        });
      };
      game.every(10_000, () => {
        game.state.bonus = randomLetter();
      });
      game.after(Math.max(0, game.state.endsAt - game.now()), finish);
    });
    game.on("stop", () => {
      game.state.endsAt = 0;
      game.state.bonus = "";
    });
    game.on("submit", ({ player, word, valid }) => {
      if (!valid) return game.emit("nope", { word }, { to: player.sid });
      const bonus = game.state.bonus !== "" && word.includes(game.state.bonus);
      game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length * (bonus ? 2 : 1);
    });
    game.on("input", ({ player, name, data }) => {
      if (name === "typing" && typeof data === "string") game.view(player.sid).typed = data.slice(0, 64);
    });
  };

  it("runs a fresh match, and picks up a resumed one mid-match without losing anything", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    const opened: Game[] = [];
    const games = new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e), ...publishing() });
    games.define<State, View>({ client: "client" }, (game) => {
      opened.push(game);
      handler(game);
    });
    await settle();
    await settle();
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB] });
    const game = opened[0]!;
    assert.deepEqual(game.state, { scores: { s1: 0, s2: 0 }, bonus: "", endsAt: 0 });
    assert.equal(game.view("s1").typed, "");
    games.receive("am:start", { k: "K1" });
    assert.equal(game.state.endsAt, game.now() + 60_000);
    games.receive("am:in", { k: "K1", s: "s1", u: "u1", n: "submit", d: { w: "zz", rw: "ZZ", ok: true } });
    games.receive("am:in", { k: "K1", s: "s2", u: "u2", n: "submit", d: { w: "xq", rw: "XQ", ok: false } });
    games.receive("am:in", { k: "K1", s: "s2", u: "u2", n: "typing", d: "HEL" });
    assert.ok((game.state.scores.s1 ?? 0) >= 2);
    assert.equal(game.view("s2").typed, "HEL");
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(rt.frames("am:end"), [{ k: "K1", r: ["s1"] }], "spectators aren't ranked");
    assert.ok(rt.frames("am:event").some((e) => e.n === "nope" && e.to === "s2"));
    games.receive("am:stop", { k: "K1" });
    assert.equal(game.state.endsAt, 0);
    games.receive("am:start", { k: "K1" });
    assert.deepEqual(game.state.scores, { s1: 0, s2: 0 }, "a new match starts from zero");
    const endsAt = Date.now() + 30_000;
    games.receive("am:open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN, BOB], state: { f: { scores: { s1: 7 }, bonus: "A", endsAt }, ps: [] }, views: { s1: { f: { typed: "AB" }, ps: [] } } });
    const resumed = opened[1]!;
    assert.deepEqual(resumed.state, { scores: { s1: 7, s2: 0 }, bonus: "A", endsAt });
    assert.equal(resumed.view("s1").typed, "AB");
    for (let i = 0; i < 300; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(rt.frames("am:end")[1], { k: "K2", r: ["s1"] });
    games.receive("am:open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [ANN], state: { f: { scores: { s1: 3 }, bonus: "B", endsAt: Date.now() - 1_000 }, ps: [] }, views: {} });
    assert.deepEqual(opened[2]?.state, { scores: { s1: 0 }, bonus: "", endsAt: 0 }, "a game resumed between matches starts clean");
    assert.deepEqual(errors, []);
  });
});

describe("events, ending and uploads", () => {
  it("leaves out event targets that left the room and drops an event with none left", async (t) => {
    const { rt, games, open } = await setup(t);
    const game = open();
    assert.equal(game.emit("both", { x: 1 }, { to: ["s1", "s2", "nobody"] }), true);
    assert.equal(game.emit("solo", {}, { to: "s2" }), true);
    games.receive("am:leave", { k: "K1", s: "s2" });
    assert.equal(game.emit("gone", {}, { to: "s2" }), false);
    t.mock.timers.tick(TICK);
    assert.deepEqual(rt.frames("am:event"), [{ k: "K1", n: "both", d: { x: 1 }, to: "s1" }]);
  });

  it("says so clearly when the game server link is down at the end", async (t) => {
    const { rt, open } = await setup(t);
    const game = open();
    rt.reply = (e) => (e === "am:end" ? { ok: false, reason: "down" } : { ok: true });
    await assert.rejects(game.end(["s1"]), { code: "GAME_SERVER_DOWN" });
  });

  it("waits as long as the upload limit asks before trying again", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    let calls = 0;
    const games = new HostedGames({
      realtime: rt,
      session,
      budget: new AppBudget(),
      failed: () => {},
      publish: async () => {
        calls++;
        if (calls === 1) throw new WordBombError("RATE_LIMITED", "client bundle upload: wait", 429, 300_000);
        return HASH;
      },
      watch: () => () => {},
    });
    games.define({ client: "client" }, () => {});
    await settle();
    t.mock.timers.tick(299_999);
    await settle();
    assert.equal(calls, 1);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(calls, 2);
  });
});

describe("reconnect announce", () => {
  it("checks the bundle again before announcing after a reconnect, and announces the last one if that fails", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    let calls = 0;
    let broken = false;
    const games = new HostedGames({
      realtime: rt,
      session,
      budget: new AppBudget(),
      failed: () => {},
      publish: async () => {
        calls++;
        if (broken) throw new WordBombError("INVALID", "client bundle: no index.html");
        return HASH;
      },
      watch: () => () => {},
    });
    games.define({ client: "client" }, () => {});
    await settle();
    await settle();
    games.up();
    await settle();
    await settle();
    assert.equal(calls, 2);
    assert.equal(rt.frames("am:ready").length, 2);
    broken = true;
    games.up();
    await settle();
    await settle();
    assert.equal(calls, 3);
    assert.deepEqual(rt.frames("am:ready")[2], { client: HASH, v: 2, resume: true });
  });
});

describe("listener errors", () => {
  it("routes errors from game listeners to the error event, sync and async", async (t) => {
    const { games, errors, open } = await setup(t);
    const game = open();
    game.on("join", () => {
      throw new Error("join listener broke");
    });
    game.on("start", async () => {
      throw new Error("start listener broke");
    });
    games.receive("am:join", { k: "K1", p: CEM });
    games.receive("am:start", { k: "K1" });
    await settle();
    assert.deepEqual(errors.map((e) => String(e)), ["Error: join listener broke", "Error: start listener broke"]);
  });
});

describe("the README game example", () => {
  type State = { scores: Record<string, number>; endsAt: number };
  const handler = (game: HostedGame<State>) => {
    if (!game.resumed || !game.started) game.state = { scores: {}, endsAt: 0 };
    const ranking = () =>
      [...game.players.values()]
        .filter((player) => !player.spectating)
        .map((player) => player.sid)
        .sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
    game.on("join", ({ player }) => {
      game.state.scores[player.sid] ??= 0;
    });
    game.on("start", () => {
      if (!game.state.endsAt) {
        game.state.endsAt = game.now() + 60_000;
        game.state.scores = Object.fromEntries([...game.players.keys()].map((sid) => [sid, 0]));
      }
      const signal = game.signal;
      const finish = () => {
        game.end(ranking()).catch(() => {
          if (!signal.aborted) game.after(3_000, finish);
        });
      };
      game.after(Math.max(0, game.state.endsAt - game.now()), finish);
    });
    game.on("stop", () => {
      game.state.endsAt = 0;
    });
    game.on("submit", ({ player, word, valid }) => {
      if (!valid) return game.emit("nope", { word }, { to: player.sid });
      game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length;
    });
  };

  it("resets scores each match, ranks only players, and keeps a resumed match's deadline", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const session = fakeSession();
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    const opened: Array<HostedGame<State>> = [];
    const games = new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e), ...publishing() });
    games.define<State>({ client: "client" }, (game) => {
      opened.push(game);
      handler(game);
    });
    await settle();
    await settle();
    games.receive("am:open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB, CEM] });
    const game = opened[0]!;
    games.receive("am:start", { k: "K1" });
    games.receive("am:in", { k: "K1", s: "s3", u: "u3", n: "submit", d: { w: "wordy", rw: "WORDY", ok: true } });
    games.receive("am:in", { k: "K1", s: "s1", u: "u1", n: "submit", d: { w: "ab", rw: "AB", ok: true } });
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(rt.frames("am:end"), [{ k: "K1", r: ["s3", "s1"] }], "the spectator isn't ranked");
    games.receive("am:stop", { k: "K1" });
    games.receive("am:start", { k: "K1" });
    assert.deepEqual(game.state.scores, { s1: 0, s2: 0, s3: 0 });
    const endsAt = Date.now() + 20_000;
    games.receive("am:open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN], state: { f: { scores: { s1: 9 }, endsAt }, ps: [] }, views: {} });
    assert.deepEqual(opened[1]?.state, { scores: { s1: 9 }, endsAt });
    for (let i = 0; i < 200; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(rt.frames("am:end")[1], { k: "K2", r: ["s1"] }, "the resumed match ends on its own deadline");
    games.receive("am:open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [ANN], state: { f: { scores: { s1: 4 }, endsAt: Date.now() - 5_000 }, ps: [] }, views: {} });
    const between = opened[2]!;
    assert.deepEqual(between.state, { scores: { s1: 0 }, endsAt: 0 }, "a game resumed between matches starts clean");
    let refusals = 2;
    rt.reply = (e, d) => (e === "am:end" && d.k === "K3" && refusals-- > 0 ? { ok: false, reason: "down" } : { ok: true });
    games.receive("am:start", { k: "K3" });
    assert.equal(between.state.endsAt, Date.now() + 60_000, "the next match gets a whole minute");
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.equal(rt.frames("am:end").filter((f) => f.k === "K3").length, 1);
    for (let i = 0; i < 70; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.equal(rt.frames("am:end").filter((f) => f.k === "K3").length, 3, "a refused end is tried again until it goes through");
    games.receive("am:stop", { k: "K3" });
    for (let i = 0; i < 70; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.equal(rt.frames("am:end").filter((f) => f.k === "K3").length, 3, "no retries after the match stopped");
    assert.deepEqual(errors, []);
  });
});

describe("the room's match counter", () => {
  async function hostedGame(t: TestContext, frame: Record<string, unknown>) {
    const { games, open } = await setup(t);
    const game = open(frame);
    const seen: string[] = [];
    game.on("start", () => seen.push("start"));
    game.on("stop", () => seen.push("stop"));
    const reopen = (next: Record<string, unknown>) => {
      games.down();
      games.up();
      games.receive("am:open", { k: "K1", locale: "en-US", players: [ANN, BOB], resume: 1, ...next });
    };
    return { games, game, seen, reopen };
  }

  it("fires stop then start when a match ended and a new one began while away", async (t) => {
    const { game, seen, reopen } = await hostedGame(t, { started: true, match: 3 });
    assert.equal(game.match, 3);
    let signal = game.signal;
    reopen({ started: true, match: 4 });
    assert.deepEqual(seen, ["stop", "start"]);
    assert.equal(signal.aborted, true, "the old match's timers and signal end");
    assert.equal(game.match, 4);
    signal = game.signal;
    reopen({ started: false, match: 6 });
    assert.deepEqual(seen, ["stop", "start", "stop"]);
    assert.equal(signal.aborted, true);
  });

  it("fires only start when the game wasn't in a match, and nothing when the match is the same", async (t) => {
    const { games, game, seen, reopen } = await hostedGame(t, { started: false, match: 2 });
    reopen({ started: true, match: 3 });
    assert.deepEqual(seen, ["start"]);
    reopen({ started: true, match: 3 });
    assert.deepEqual(seen, ["start"]);
    games.receive("am:stop", { k: "K1" });
    games.receive("am:start", { k: "K1" });
    assert.equal(game.match, 4, "counts the starts it saw");
    games.receive("am:stop", { k: "K1", match: 4 });
    games.receive("am:start", { k: "K1", match: 5 });
    assert.equal(game.match, 5, "takes the server's counter when start and stop carry it");
    reopen({ started: true, match: 5 });
    assert.deepEqual(seen, ["start", "stop", "start", "stop", "start"]);
  });

  it("ends the old match when a start with a newer counter arrives before the room is handed back", async (t) => {
    const { games, game, reopen } = await hostedGame(t, { started: true, match: 3 });
    const seen: string[] = [];
    game.on("stop", () => seen.push(`stop@${game.match}`));
    game.on("start", () => seen.push(`start@${game.match}`));
    const before = game.signal;
    games.down();
    games.up();
    games.receive("am:start", { k: "K1", match: 4 });
    reopen({ started: true, match: 4 });
    assert.deepEqual(seen, ["stop@3", "start@4"]);
    assert.equal(before.aborted, true, "the old match's timers and signal end");
    assert.equal(game.match, 4);
  });

  it("reads the old counter inside stop and the new one inside start", async (t) => {
    const { games, game, reopen } = await hostedGame(t, { started: true, match: 3 });
    const seen: string[] = [];
    game.on("stop", () => seen.push(`stop@${game.match}`));
    game.on("start", () => seen.push(`start@${game.match}`));
    games.receive("am:stop", { k: "K1", match: 3 });
    games.receive("am:start", { k: "K1", match: 4 });
    reopen({ started: true, match: 5 });
    assert.deepEqual(seen, ["stop@3", "start@4", "stop@4", "start@5"]);
  });

  it("falls back to the started flag when the server sends no counter", async (t) => {
    const { game, seen, reopen } = await hostedGame(t, { started: true });
    assert.equal(game.match, 0);
    reopen({ started: true });
    assert.deepEqual(seen, []);
    reopen({ started: false });
    assert.deepEqual(seen, ["stop"]);
  });
});
