import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { WordBomb } from "../src/bot.js";
import { WordBombError } from "../src/errors.js";
import { AppLink } from "../src/link.js";
import { HostedGames, type HostedGame, type HostedGameEvents, type MatchResult } from "../src/modes.js";
import type { OptionDefs } from "../src/options.js";
import { solves, type SyllablePool } from "../src/words.js";
import { createTestGame, createTestWords } from "@wordbombio/sdk/testing";
import { applyPatch, type Patch } from "../src/patch.js";
import type { Capabilities } from "../src/session.js";
import { FakeNet, fakeSession, LIMITS, type Frame } from "./fakes.js";

const ANN = { s: "s1", u: "u1", n: "Ann", l: "en-US" };
const BOB = { s: "s2", u: "u2", n: "Bob", l: "tr-TR", sp: 1 };
const CEM = { s: "s3", u: "u3", n: "Cem", l: "en-US" };
const PAD = "x".repeat(100);
const HASH = "f".repeat(32);
const TICK = 100;

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let n = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  n = (n + Math.imul(n ^ (n >>> 7), 61 | n)) ^ n;
  return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
};

const settle = () => new Promise((resolve) => setImmediate(resolve));

type Shape = Record<string, unknown>;

interface HostOptions {
  publish?: (dir: string) => Promise<string>;
  watch?: (dir: string, changed: () => void) => () => void;
  capabilities?: Partial<Capabilities>;
}

function host(t: TestContext, options: HostOptions = {}) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  const session = fakeSession(options.capabilities);
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session, failed: (e) => errors.push(e) });
  const games = new HostedGames({ link, failed: (e) => errors.push(e), publish: options.publish ?? (async () => HASH), watch: options.watch ?? (() => () => {}) });
  return { net, session, link, errors, games };
}

async function reconnect(t: TestContext, net: FakeNet): Promise<void> {
  net.drop(1006);
  t.mock.timers.tick(1000);
  net.open();
  await settle();
}

async function setup(t: TestContext, options: { syncMs?: number; limits?: Partial<typeof LIMITS> } = {}) {
  const { net, session, link, errors, games } = host(t);
  net.limits = { ...LIMITS, ...options.limits };
  const opened: HostedGame[] = [];
  games.define({ client: "client", syncMs: options.syncMs }, (game) => {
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
  return { session, net, link, games, opened, errors, open };
}

function record<K extends keyof HostedGameEvents, O extends OptionDefs = {}>(game: HostedGame<Shape, Shape, O>, event: K): Array<HostedGameEvents<Shape, Shape, O>[K]> {
  const seen: Array<HostedGameEvents<Shape, Shape, O>[K]> = [];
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
  it("publishes the client, then says hello with its hash once uploaded and on every reconnect", async (t) => {
    const { net, session, games } = host(t);
    games.define({ client: "client" }, () => {});
    net.open();
    assert.deepEqual(net.frames("hello"), [], "a drawn mode waits for its upload before saying hello");
    await settle();
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true }]);
    await reconnect(t, net);
    assert.equal(net.frames("hello").length, 2);
    session.capabilities = { ...session.capabilities, mode: false };
    net.drop(1006);
    t.mock.timers.tick(1000);
    assert.equal(net.sockets.length, 2, "no reconnect without Game mode");
  });

  it("game.now() follows the server clock from the hello reply", async (t) => {
    const { net, open } = await setup(t);
    net.reply = (type) => (type === "hello" ? { ok: true, rooms: 0, limits: LIMITS, now: Date.now() + 5000 } : { ok: true });
    await reconnect(t, net);
    const game = open();
    assert.equal(game.now(), Date.now() + 5000);
    t.mock.timers.tick(1000);
    assert.equal(game.now(), Date.now() + 5000);
  });

  it("reports a refused hello", async (t) => {
    const { net, errors } = await setup(t);
    net.reply = () => ({ ok: false, reason: "denied" });
    await reconnect(t, net);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "FORBIDDEN");
  });

  it("paces hellos under 10 a minute and says the latest client once one is allowed", async (t) => {
    let n = 0;
    let changed: () => void = () => {};
    const hash = (i: number) => String(i).padStart(32, "0");
    const { net, games, errors } = host(t, { publish: async () => hash(++n), watch: (_dir, fn) => ((changed = fn), () => {}) });
    games.define({ client: "client", watch: true }, () => {});
    net.open();
    await settle();
    for (let i = 0; i < 12; i++) {
      changed();
      await settle();
    }
    assert.equal(net.frames("hello").length, 10);
    t.mock.timers.tick(61_000);
    await settle();
    assert.deepEqual(
      net.frames("hello").map((f) => f.client),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 13].map(hash),
    );
    assert.deepEqual(errors, []);
  });

  it("retries a failed upload with backoff and reports it once", async (t) => {
    let fails = 3;
    let calls = 0;
    const { net, games, errors } = host(t, {
      publish: async () => {
        calls++;
        if (fails-- > 0) throw new WordBombError("HTTP", "could not reach the modes server");
        return HASH;
      },
    });
    games.define({ client: "client" }, () => {});
    net.open();
    await settle();
    assert.equal(calls, 1);
    for (const wait of [999, 1, 2000, 4000]) {
      t.mock.timers.tick(wait);
      await settle();
    }
    await settle();
    assert.equal(calls, 4);
    assert.equal(errors.length, 1);
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true }]);
  });

  it("doesn't retry a client folder the server would refuse", async (t) => {
    let calls = 0;
    const { games } = host(t, {
      publish: async () => {
        calls++;
        throw new WordBombError("INVALID", "client bundle: no index.html");
      },
    });
    games.define({ client: "client" }, () => {});
    await settle();
    t.mock.timers.tick(120000);
    await settle();
    assert.equal(calls, 1);
  });

  it("checks the definition", (t) => {
    const { games } = host(t);
    assert.throws(() => games.define({ client: "" }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: new URL("https://example.com/client") }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: "client", syncMs: 49 }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ client: "client", syncMs: 1001 }, () => {}), { code: "INVALID" });
    games.define({ client: "client", syncMs: 50 }, () => {});
    assert.throws(() => games.define({ client: "client" }, () => {}), { code: "INVALID" });
  });

  it("warns when Game mode is off and doesn't connect", (t) => {
    const { net, games, errors } = host(t, { capabilities: { mode: false } });
    games.define({ client: "client" }, () => {});
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "MODE_OFF");
    assert.equal(net.sockets.length, 0);
  });

  it("uploads the client only once Game mode is on, looking again each minute", async (t) => {
    let uploads = 0;
    const { games, session, errors, net } = host(t, { capabilities: { mode: false }, publish: async () => (uploads++, HASH) });
    let logins = 0;
    session.refresh = async () => {
      if (++logins === 2) session.capabilities = { ...session.capabilities, mode: true };
    };
    games.define({ client: "client" }, () => {});
    await settle();
    t.mock.timers.tick(59_000);
    await settle();
    assert.deepEqual([uploads, logins], [0, 0]);
    for (let i = 0; i < 2; i++) {
      t.mock.timers.tick(60_000);
      await settle();
    }
    assert.deepEqual([uploads, logins], [1, 2]);
    assert.equal(net.sockets.length, 1);
    assert.equal(errors.length, 1, "only MODE_OFF");
  });

  it("types state and views from bot.mode's type arguments", async (t) => {
    const { net, games } = host(t);
    const seen: number[] = [];
    games.define<{ round: number }, { secret: string }>({ client: "client" }, (game) => {
      game.state = { round: 1 };
      game.view("s1", { secret: "ANT" });
      seen.push(game.state.round, game.view("s1").secret.length);
    });
    net.open();
    await settle();
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    assert.deepEqual(seen, [1, 3]);
  });
});

describe("HostedGame", () => {
  it("opens once per room with its players", async (t) => {
    const { opened, open } = await setup(t);
    const CAT = { s: "s3", u: "123456789012345678", n: "Cat", l: "en-US", lk: "5.2.0.1" };
    const DAN = { s: "s4", u: "998877665544332211", n: "Dan", l: "en-US", g: 1, lk: "5.2/0" };
    const game = open({ locale: "tr-TR", players: [ANN, BOB, CAT, DAN] });
    assert.equal(opened.length, 1);
    assert.equal(game.key, "K1");
    assert.equal(game.language, "tr-TR");
    assert.equal(game.started, false);
    assert.equal(game.resumed, false);
    assert.equal(game.isOpen, true);
    assert.deepEqual(game.players.get("s2"), { sid: "s2", userId: "u2", name: "Bob", language: "tr-TR", spectating: true, guest: true, look: "", room: "K1" });
    assert.deepEqual(game.players.get("s1"), { sid: "s1", userId: "u1", name: "Ann", language: "en-US", spectating: false, guest: true, look: "", room: "K1" });
    assert.deepEqual(game.players.get("s3"), { sid: "s3", userId: "123456789012345678", name: "Cat", language: "en-US", spectating: false, guest: false, look: "5.2.0.1", room: "K1" });
    assert.deepEqual(game.players.get("s4"), { sid: "s4", userId: "998877665544332211", name: "Dan", language: "en-US", spectating: false, guest: true, look: "", room: "K1" });
  });

  it("tracks joins, changes, leaves, starts and stops", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    const joins = record(game, "join");
    const changes = record(game, "change");
    const leaves = record(game, "leave");
    const starts = record(game, "start");
    const stops = record(game, "stop");
    game.view("s1").x = 1;
    net.push("join", { k: "K1", p: CEM });
    net.push("join", { k: "K1", p: { ...BOB, sp: undefined } });
    net.push("join", { k: "K1", p: { ...BOB, sp: undefined } });
    net.push("leave", { k: "K1", s: "s1" });
    net.push("join", { k: "OTHER", p: CEM });
    net.push("start", { k: "K1" });
    assert.equal(game.started, true);
    net.push("stop", { k: "K1" });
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

  it("maps inputs and submits, with the data a submit carries", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    const inputs = record(game, "input");
    const submits = record(game, "submit");
    net.push("in", { k: "K1", s: "s2", u: "u2", n: "dg-watch", d: { s: "s1" } });
    net.push("submit", { k: "K1", s: "s1", u: "u1", w: "hello", rw: "HELLO", ok: true, fo: false, cat: ["animals", "sea"], d: { aim: 3 } });
    net.push("submit", { k: "K1", s: "s2", u: "u2", w: "xq", rw: "XQ", ok: false, fo: false, cat: [] });
    net.push("in", { k: "K1", s: "nobody", u: "u9", n: "dg-skip" });
    net.push("submit", { k: "K1", s: "nobody", u: "u9", w: "ab", rw: "AB", ok: true, fo: false, cat: [] });
    assert.deepEqual(
      inputs.map((e) => [e.player.sid, e.name]),
      [["s2", "dg-watch"]],
      "submits aren't inputs",
    );
    assert.equal(submits.length, 2);
    const { game: from, player, ...rest } = submits[0]!;
    assert.equal(from, game);
    assert.equal(player.sid, "s1");
    assert.deepEqual(rest, { word: "HELLO", typed: "hello", valid: true, folded: false, categories: ["animals", "sea"], data: { aim: 3 } });
    assert.equal(submits[1]?.valid, false);
    assert.equal(submits[1]?.data, undefined);
  });

  it("syncs the state every 100 ms by default: full first, then one batch of patches per tick", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK - 1);
    assert.deepEqual(net.frames("state"), []);
    t.mock.timers.tick(1);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { pad: PAD, a: 1 } }]);
    net.clear();
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    game.state.a = 3;
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", p: [[["a"], 3], [["b"], { c: [1, 2] }]] }]);
    net.clear();
    t.mock.timers.tick(5 * TICK);
    assert.deepEqual(net.sent, []);
    const b = game.state.b as { c: number[] };
    b.c[1] = 5;
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", p: [[["b", "c", 1], 5]] }]);
    net.clear();
    game.state = { pad: PAD, z: 1 };
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", p: [[["z"], 1], [["a"]], [["b"]]] }]);
    assert.throws(() => Reflect.set(game, "state", []), { code: "INVALID" });
  });

  it("sends state as JSON: toJSON, dropped undefined and functions, null for non-finite numbers", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    game.state = { at: new Date(0), gone: undefined, fn: () => 1, list: [undefined, Number.NaN, 1], line: "one\ntwo\t\"three\"" };
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: JSON.parse(JSON.stringify(game.state)) }]);
  });

  it("uses the configured cadence", async (t) => {
    const { net, open } = await setup(t, { syncMs: 250 });
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(100);
    assert.deepEqual(net.frames("state"), []);
    t.mock.timers.tick(150);
    assert.equal(net.frames("state").length, 1);
  });

  it("flush sends right away", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.flush();
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { a: 1 } }]);
  });

  it("batches every player's view into one frame per tick", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    net.push("join", { k: "K1", p: CEM });
    game.view("s1", { pad: PAD, seats: { s3: { w: "AB" } } });
    game.view("s2", { pad: PAD, seats: { s3: { w: "AB" } } });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s1: { f: { pad: PAD, seats: { s3: { w: "AB" } } } }, s2: { f: { pad: PAD, seats: { s3: { w: "AB" } } } } } }]);
    net.clear();
    const seats = (sid: string) => game.view(sid).seats as Record<string, { w: string }>;
    seats("s1").s3!.w = "ABC";
    seats("s2").s3!.w = "ABC";
    game.view("s3", { pad: PAD, x: 1 });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s3: { f: { pad: PAD, x: 1 } }, s1: { p: [[["seats", "s3", "w"], "ABC"]] }, s2: { p: [[["seats", "s3", "w"], "ABC"]] } } }]);
    net.clear();
    game.view("s3", { pad: PAD, x: 2 });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s3: { p: [[["x"], 2]] } } }]);
  });

  it("puts every changed view in one frame, however many players there are", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ players: [] });
    for (let i = 0; i < 40; i++) {
      net.push("join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`).watching = "p0";
    }
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view").map((f) => Object.keys(f.v as object).length), [40]);
  });

  it("keeps a view frame within the link's frame size and sends the rest on the next tick", async (t) => {
    const { net, open } = await setup(t, { limits: { appBytes: 1_048_576 } });
    const game = open({ players: [] });
    for (let i = 0; i < 30; i++) {
      net.push("join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`, { blob: "v".repeat(8000) });
    }
    for (let i = 0; i < 3; i++) t.mock.timers.tick(TICK);
    const frames = net.sent.filter((f) => f.e === "view");
    assert.equal(frames.length, 2);
    assert.ok(frames.every((f) => f.bytes <= LIMITS.frameMax));
    assert.equal(new Set(frames.flatMap((f) => Object.keys(f.d.v as object))).size, 30);
  });

  it("paces each player's view under their own byte budget", async (t) => {
    const { net, open } = await setup(t, { limits: { seatBytes: 10_000 } });
    const game = open();
    game.view("s1", { blob: "a".repeat(7000) });
    game.view("s2", { blob: "b".repeat(1000) });
    t.mock.timers.tick(TICK);
    game.view("s1").blob = "c".repeat(7000);
    game.view("s2").blob = "d".repeat(1000);
    t.mock.timers.tick(TICK);
    assert.deepEqual(
      net.frames("view").map((f) => Object.keys(f.v as object)),
      [["s1", "s2"], ["s2"]],
      "s1 used up its budget, s2 didn't",
    );
    for (let i = 0; i < 10; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view").at(-1), { k: "K1", v: { s1: { f: { blob: "c".repeat(7000) } } } });
  });

  it("paces each player's view frames under their own frame budget and merges the changes that waited", async (t) => {
    const limits = { seatFrames: 5 };
    const { net, open } = await setup(t, { limits });
    const game = open();
    for (let step = 0; step < 50; step++) {
      game.view("s1").n = step;
      if (step % 10 === 5) game.view("s2").n = step;
      game.flush();
      t.mock.timers.tick(10);
    }
    for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
    const frames = net.sent.filter((f) => f.e === "view");
    const sections = (sid: string) => frames.filter((f) => (f.d.v as Record<string, unknown>)[sid] !== undefined);
    for (const sid of ["s1", "s2"]) {
      assert.equal(meterDrops(sections(sid), limits.seatFrames, () => 1), 0, sid);
      assert.ok(windows(sections(sid), 1000, () => 1) <= limits.seatFrames, sid);
    }
    assert.ok(sections("s1").length <= 2 * limits.seatFrames, `${sections("s1").length} frames for s1`);
    assert.ok(frames.some((f) => Object.keys(f.d.v as object).join() === "s2"), "s2's view goes out while s1 waits");
    for (const [sid, n] of [["s1", 49], ["s2", 45]] as const) {
      let shown: unknown;
      for (const f of sections(sid)) {
        const section = (f.d.v as Record<string, { f?: unknown; p?: Patch[] }>)[sid];
        shown = section?.f !== undefined ? section.f : applyPatch(shown, section?.p ?? []);
      }
      assert.deepEqual(shown, { n }, sid);
    }
  });

  it("sends the whole object when a patch would be bigger than it", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [
      { k: "K1", f: { a: 1 } },
      { k: "K1", f: { a: 2, b: { c: [1, 2] } } },
    ]);
  });

  it("sends a patch with any number of operations while it is smaller than the whole object", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    const big: Record<string, number> = {};
    for (let i = 0; i < 600; i++) big[`k${i}`] = 0;
    game.state.pad = Array.from({ length: 20 }, () => "y".repeat(2000));
    game.state.big = big;
    t.mock.timers.tick(TICK);
    t.mock.timers.tick(2000);
    net.clear();
    for (let i = 0; i < 600; i++) big[`k${i}`] = 1;
    t.mock.timers.tick(TICK);
    const patched = net.frames("state")[0];
    assert.ok(Array.isArray(patched?.p) && patched.p.length === 600);
  });

  it("keeps a big lively state on patches, going whole only before the server's log of patches would pass its limit", async (t) => {
    const { net, open } = await setup(t, { limits: { stateMax: 131_072, bytes: 1_048_576, appBytes: 4_194_304, appEgress: 16_777_216 } });
    const game = open({ started: true });
    const cells = Array.from({ length: 1500 }, () => 0);
    game.state.pad = "z".repeat(60_000);
    game.state.cells = cells;
    for (let step = 0; step < 50; step++) {
      for (let i = 0; i < cells.length; i++) if (i % 5 === step % 5 || i % 5 === (step + 1) % 5) cells[i] = step;
      t.mock.timers.tick(TICK);
    }
    const states = net.frames("state");
    const fulls = states.filter((f) => f.f !== undefined);
    const patches = states.filter((f) => f.p !== undefined);
    assert.ok(states.length >= 45, `${states.length} state frames`);
    assert.ok(patches.length >= 3 * fulls.length, `${patches.length} patches, ${fulls.length} whole states`);
    assert.ok(patches.every((f) => (f.p as unknown[]).length === 600));
    let shown: unknown;
    let fullBytes = 0;
    let logBytes = 0;
    let logged = 0;
    let sent = 0;
    for (const f of states) {
      const json = JSON.stringify(f.f ?? f.p);
      sent += Buffer.byteLength(json);
      if (f.f !== undefined) {
        shown = f.f;
        fullBytes = Buffer.byteLength(json);
        logBytes = 0;
        logged = 0;
        continue;
      }
      shown = applyPatch(shown, f.p as Patch[]);
      logBytes += Buffer.byteLength(json);
      logged++;
      assert.ok(logged <= 64 && logBytes <= Math.max(fullBytes, 16_384), `log of ${logged} patches and ${logBytes} bytes on a ${fullBytes} byte state`);
    }
    assert.deepEqual(shown, JSON.parse(JSON.stringify(game.state)));
    assert.ok(sent < (states.length * Buffer.byteLength(JSON.stringify(game.state))) / 2, `${sent} bytes sent`);
  });

  it("follows the application's share of egress from the server at once", async (t) => {
    const { net, opened } = await setup(t, { limits: { appSends: 30 } });
    for (let r = 0; r < 4; r++) net.push("open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB, CEM] });
    const run = (from: number) => {
      net.clear();
      for (let step = from; step < from + 20; step++) {
        for (const game of opened) game.state.step = step;
        t.mock.timers.tick(TICK);
      }
      return net.frames("state").length;
    };
    const before = run(0);
    assert.ok(before <= 20, `${before} state frames on the hello's share`);
    net.push("share", { sends: 3000, bytes: 10_000_000 });
    const after = run(20);
    assert.ok(after >= 76, `${after} state frames on the bigger share`);
    net.push("share", { sends: "lots", bytes: 10_000_000 });
    net.push("share", { sends: 30 });
    assert.ok(run(40) >= 76, "malformed shares change nothing");
  });

  it("answers resync and full with the whole state, without warnings or waiting", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    game.state.a = 2;
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state")[1], { k: "K1", p: [[["a"], 2]] });
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { pad: PAD, a: 2 } }]);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.equal(net.frames("state").length, 1);
    assert.deepEqual(errors, []);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "quota" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { pad: PAD, a: 2 } }], "quota is answered with a whole state to compact");
    assert.deepEqual(errors, []);
  });

  it("never sends an update that doesn't fit, whatever a game does to its state between refusals, reconnects and rejoins", async (t) => {
    const { net, errors, open } = await setup(t);
    const random = seeded(20261226);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const sids = ["s1", "s2", "s3"];
    let held: unknown;
    let gap = false;
    let refusing = true;
    let wrong = 0;
    const hear = (): void => {
      for (const { f, p } of net.frames("state")) {
        const refused = refusing && random() < 0.15;
        if (refused || (p && (held === undefined || gap))) {
          gap = true;
          net.push("drop", { k: "K1", kind: "state", reason: refused ? pick(["busy", "limited", "resync"]) : "resync" });
          continue;
        }
        try {
          held = f ?? applyPatch(held, p as Patch[]);
          gap = false;
        } catch {
          wrong++;
        }
      }
      net.clear();
    };
    let game = open({ started: true, match: 1 });
    let party: Shape = {};
    const acts: Array<() => void> = [
      () => void (game.state = { phase: "title", world: null }),
      () => void (game.state.party = party = {}),
      () => void (party[pick(sids)] = { hp: 20, bag: [1, 2] }),
      () => void (party[pick(sids)] = undefined),
      () => void delete party[pick(sids)],
      () => {
        const card = party[pick(sids)] as { hp: number; bag: unknown } | undefined;
        if (!card) return;
        card.hp = Math.floor(random() * 20);
        card.bag = pick<unknown>([[1], [1, 2, 3], null, { n: 1 }]);
      },
      () => void Object.assign(game.state, { phase: "play", world: pick<unknown>([null, undefined, { seed: random() }]), party: (party = { ...party }) }),
      () => void delete game.state.party,
      () => {
        net.push("leave", { k: "K1", s: "s2" });
        net.push("join", { k: "K1", p: BOB });
      },
    ];
    const pass = (): void => {
      t.mock.timers.tick(TICK);
      hear();
    };
    for (let round = 0; round < 60; round++) {
      for (let i = 0; i < 40; i++) {
        for (let n = random() * 4; n > 0; n--) pick(acts)();
        if (random() < 0.7) pass();
      }
      if (round % 3 === 0) {
        await reconnect(t, net);
        net.clear();
        gap = false;
        net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB], resume: true, state: { f: held } });
      } else if (round % 3 === 1) {
        pass();
        net.push("close", { k: "K1" });
        net.clear();
        held = undefined;
        gap = false;
        game = open({ started: true, match: 1 });
        party = {};
      }
      refusing = false;
      for (let i = 0; i < 60; i++) pass();
      refusing = true;
      assert.deepEqual(held ?? {}, JSON.parse(JSON.stringify(game.state)), `round ${round}`);
      assert.equal(wrong, 0);
    }
    assert.ok(errors.every(isCode("RATE_LIMITED", /goes out whole/)), String(errors[0]));
  });

  it("warns when the storage quota keeps refusing a game's updates", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    net.push("drop", { k: "K1", kind: "state", reason: "quota" });
    t.mock.timers.tick(3000);
    assert.deepEqual(errors, []);
    net.push("drop", { k: "K1", kind: "view", s: "s1", reason: "quota" });
    net.push("drop", { k: "K1", kind: "state", reason: "quota" });
    assert.equal(errors.filter(isCode("INVALID", /too big, or change too much/)).length, 1);
    net.clear();
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { a: 1 } }]);
    net.push("drop", { k: "K1", kind: "state", reason: "quota" });
    assert.equal(errors.length, 1, "warned once");
  });

  it("backs off quietly while Word Bomb is busy and resends whole", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "busy" });
    for (let i = 0; i < 9; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { a: 1 } }]);
    assert.deepEqual(errors, []);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "full" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
    assert.equal(net.frames("state").length, 1);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /store for game state is full/)).length, 1);
  });

  it("answers a player's resync request with their whole view", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.view("s1", { w: "A" });
    game.view("s2", { w: "B" });
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "resync" });
    net.push("drop", { k: "K1", kind: "view", s: "s2", reason: "resync" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: {} }]);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s2: { f: { w: "B" } } } }]);
    assert.deepEqual(errors, []);
  });

  it("sends a dropped state whole again, backing off when the same one keeps being dropped", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "invalid" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { pad: PAD, a: 1 } }]);
    assert.ok(errors.some(isCode("INVALID", /dropped a state update \(invalid\)/)));
    net.clear();
    net.push("drop", { k: "K1", kind: "state", reason: "limited" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    t.mock.timers.tick(2 * TICK);
    assert.equal(net.frames("state").length, 1);
    assert.ok(errors.some(isCode("RATE_LIMITED", /dropped a state update \(limited\)/)));
  });

  it("sends a dropped view whole again, and every view when the whole frame was refused", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.view("s1", { pad: PAD, w: "A" });
    game.view("s2", { pad: PAD, w: "B" });
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("drop", { k: "K1", kind: "view", s: "s2", reason: "invalid" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s2: { f: { pad: PAD, w: "B" } } } }]);
    assert.deepEqual(net.frames("state"), []);
    net.clear();
    t.mock.timers.tick(3000);
    net.push("drop", { k: "K1", kind: "view", reason: "limited" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s1: { f: { pad: PAD, w: "A" } }, s2: { f: { pad: PAD, w: "B" } } } }]);
    net.clear();
    net.push("drop", { k: "K1", kind: "view", s: "gone", reason: "seat" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.sent, []);
    assert.equal(errors.filter((e) => /view update/.test(String(e))).length, 2);
  });

  it("warns once about a dropped event and doesn't send it again", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.emit("boom");
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("drop", { k: "K1", kind: "event", n: "boom", reason: "limited" });
    net.push("drop", { k: "K1", kind: "event", n: "boom", reason: "limited" });
    net.push("drop", { k: "K1", kind: "event", n: "hint", reason: "seat" });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.sent, []);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /dropped event boom/)).length, 1);
    assert.equal(errors.length, 1, "a targeted event whose players left isn't an error");
  });

  it("keeps bytes again that came too close together or right before the connection dropped", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.keep(new Uint8Array([7]));
    net.push("drop", { k: "K1", kind: "keep", reason: "limited" });
    for (let i = 0; i < 30; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("keep").map((f) => f.b), [[7], [7]]);
    await reconnect(t, net);
    net.clear();
    open();
    for (let i = 0; i < 50; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("keep").map((f) => f.b), [[7]]);
    assert.deepEqual(errors, []);
  });

  it("closes the game when the server says the room isn't hosted, and leaves prompt drops to the feed", async (t) => {
    const { net, games, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    net.push("drop", { k: "K1", kind: "prompts", reason: "room" });
    assert.equal(game.isOpen, true);
    net.push("drop", { k: "K1", kind: "state", reason: "room" });
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
    assert.equal(games.size, 0);
  });

  it("keeps the state under the server's size limit", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.state.parts = Array.from({ length: 33 }, () => "z".repeat(2000));
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    assert.match(String(errors[0]), /state is \d+ bytes as JSON, the limit is 65000/);
    (game.state.parts as string[]).pop();
    t.mock.timers.tick(TICK);
    assert.equal(net.frames("state").length, 1);
    assert.equal(errors.length, 1);
  });

  it("refuses state JSON can't hold or a patch can't carry", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    game.state.loop = loop;
    t.mock.timers.tick(TICK);
    game.state = { n: 10n };
    t.mock.timers.tick(TICK);
    game.state = JSON.parse('{"__proto__":{"x":1}}');
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    assert.match(String(errors[0]), /state\.loop\.self is circular/);
    assert.match(String(errors[1]), /state\.n is a BigInt/);
    assert.match(String(errors[2]), /state has the key __proto__/);
    assert.throws(() => game.emit("hit", { n: 1n }), { code: "INVALID" });
    game.state = { fine: "line\nbreaks and \u0001 control characters are just text" };
    t.mock.timers.tick(TICK);
    assert.equal(net.frames("state").length, 1);
  });

  it("end flushes the state and asks the server to end", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true });
    game.state.over = true;
    await game.end({ ranking: ["s2", "s1"] });
    assert.deepEqual(
      net.sent.map((f) => f.e),
      ["state", "end"],
    );
    assert.deepEqual(net.frames("end"), [{ k: "K1", r: ["s2", "s1"] }]);
    await game.abort();
    assert.deepEqual(net.frames("end")[1], { k: "K1", r: [] });
    net.reply = () => ({ ok: false, reason: "stopped" });
    await assert.rejects(game.end({ ranking: ["s1"] }), isCode("INVALID", /no match is running/));
  });

  it("tries an end that didn't get through again until the match stops, with the newest result", async (t) => {
    const { net, open } = await setup(t);
    const pass = async (ms: number) => {
      await settle();
      for (let at = 0; at < ms; at += 1000) {
        t.mock.timers.tick(1000);
        await settle();
      }
    };
    const plain = net.reply;
    const busy: typeof net.reply = (type, d) => (type === "end" ? { ok: false, reason: "limited" } : plain(type, d));
    const game = open({ started: true });
    net.reply = busy;
    const first = game.end({ ranking: ["s1"] });
    await pass(4000);
    const second = game.end({ ranking: ["s2"] });
    net.reply = plain;
    await pass(3000);
    await Promise.all([first, second]);
    assert.deepEqual(net.frames("end").map((f) => f.r), [["s1"], ["s1"], ["s2"], ["s2"]]);

    net.reply = busy;
    const late = assert.rejects(game.end({ ranking: ["s1"] }), isCode("INVALID", /no match is running/));
    await pass(1000);
    net.push("stop", { k: "K1" });
    await late;

    net.push("start", { k: "K1" });
    net.reply = (type, d) => (type === "end" ? null : plain(type, d));
    const lost = game.end({ ranking: ["s1"] });
    net.push("stop", { k: "K1" });
    net.push("start", { k: "K1" });
    void game.end({ ranking: ["s1"] });
    await pass(9000);
    await lost;
    assert.equal(net.frames("end").length, 7, "a lost answer never ends the next match");
  });

  it("sends no end until the room is back and says which match runs", async (t) => {
    const { net, open } = await setup(t);
    const pass = async (ms: number) => {
      for (let at = 0; at < ms; at += TICK) {
        t.mock.timers.tick(TICK);
        await settle();
      }
    };
    const game = open({ started: true, match: 1 });
    net.drop(1006);
    const goes = game.end({ ranking: ["s1"] });
    await pass(2900);
    net.open();
    await pass(300);
    assert.deepEqual(net.frames("end"), [], "this one could end the next match");
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB] });
    await pass(3000);
    await goes;
    net.push("stop", { k: "K1", match: 1 });
    net.push("start", { k: "K1", match: 2 });
    net.drop(1006);
    const old = assert.rejects(game.end({ ranking: ["s1"] }), isCode("INVALID", /no match is running/));
    await pass(1000);
    net.open();
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 3, players: [ANN, BOB] });
    await old;
    await pass(3000);
    assert.equal(net.frames("end").length, 1);
  });

  it("drops a held result for a newer end or abort that is still being tried", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true });
    const plain = net.reply;
    net.reply = (type, d) => (type === "end" ? { ok: false, reason: "limited" } : plain(type, d));
    const held = game.end({ ranking: ["s1"], holdMs: 2000 });
    const newer = game.abort();
    for (let i = 0; i < 25; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    net.reply = plain;
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.deepEqual(net.frames("end").map((f) => f.r), [[], []]);
    await Promise.all([held, newer]);
  });

  it("sends a co-op outcome and the ranked players' scores", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true, players: [ANN, BOB, CEM] });
    await game.end({ ranking: new Set(["s3", "s1"]), outcome: "win", scores: { s1: 40, s3: -5, s2: 99 } });
    await game.end({ ranking: ["s1"], outcome: "loss", scores: new Map([["s1", 1_000_000_000], ["gone", 3]]) });
    await game.end({ ranking: [], outcome: "loss", scores: { s1: 2 } });
    await game.end({ ranking: ["s2"], scores: { s1: 5 } });
    const loose = (scores: unknown) => scores as MatchResult["scores"];
    await game.end({ ranking: ["s1", "s3"], scores: loose({ s1: 3, s2: 1.5, s9: Number.NaN, s3: undefined }) });
    await game.end({ ranking: ["s1"], scores: loose(new Map<unknown, unknown>([[1, "x"], ["s1", 7]])) });
    assert.deepEqual(net.frames("end"), [
      { k: "K1", r: ["s3", "s1"], out: "win", sc: { s3: -5, s1: 40 } },
      { k: "K1", r: ["s1"], out: "loss", sc: { s1: 1_000_000_000 } },
      { k: "K1", r: [], out: "loss" },
      { k: "K1", r: ["s2"] },
      { k: "K1", r: ["s1", "s3"], sc: { s1: 3 } },
      { k: "K1", r: ["s1"], sc: { s1: 7 } },
    ], "only ranked players' scores are checked and sent");
  });

  it("checks the result before sending", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    const refused: Array<[unknown, RegExp]> = [
      [["s1"], /^end takes \{ ranking, outcome, scores \}, and abort\(\) ends a match with no results/],
      [undefined, /^end takes/],
      [{}, /^ranking is a list of up to 64 distinct session ids, best first/],
      [{ ranking: "s1" }, /^ranking is a list/],
      [{ ranking: ["s1", "s1"] }, /^ranking is a list/],
      [{ ranking: ["s1", ""] }, /^ranking\.1 is "", not a session id: rank players by their sid from game\.players$/],
      [{ ranking: ["s1", 2] }, /^ranking\.1 is 2, not a session id/],
      [{ ranking: ["Ann Smith"] }, /^ranking\.0 is "Ann Smith", not a session id/],
      [{ ranking: ["u1:s1"] }, /^ranking\.0 is "u1:s1", not a session id/],
      [{ ranking: ["s".repeat(33)] }, /^ranking\.0 is "s{33}", not a session id/],
      [{ ranking: Array.from({ length: 65 }, (_, i) => `p${i}`) }, /^ranking is a list/],
      [{ ranking: [] }, /^ranking is empty, which only an outcome of "loss" may be. abort\(\) ends a match with no results/],
      [{ ranking: [], outcome: "win" }, /^ranking is empty/],
      [{ ranking: ["s1"], outcome: "draw" }, /^outcome is "win", "loss" or left out/],
      [{ ranking: ["s1"], scores: [["s1", 1]] }, /^scores is an object or a Map from session id to score/],
      [{ ranking: ["s1"], scores: 5 }, /^scores is an object or a Map/],
      [{ ranking: ["s1"], scores: { s1: 1.5 } }, /^scores\.s1 is a whole number from -1000000000 to 1000000000/],
      [{ ranking: ["s1", "s2"], scores: { s2: 1_000_000_001 } }, /^scores\.s2 is a whole number/],
      [{ ranking: ["s1"], scores: { s1: Number.NaN } }, /^scores\.s1 is a whole number/],
      [{ ranking: ["s1"], scores: new Map([["s1", "9"]]) }, /^scores\.s1 is a whole number/],
    ];
    for (const [result, message] of refused) await assert.rejects(game.end(result as MatchResult), isCode("INVALID", message), JSON.stringify(result));
    assert.deepEqual(net.frames("end"), []);
  });

  it("queues one-shot events and sends them after the state and views of the same tick", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    game.state.hp = 3;
    game.view("s1").mine = 1;
    assert.equal(game.emit("dg-hit", { s: "s1", d: 4 }), true);
    assert.equal(game.emit("dg-roar"), true);
    game.emit("correct", { id: "s1", word: "ANT" }, { to: "s1" });
    game.emit("wrong", { id: "s2", word: "XQ", result: 5 }, { to: new Set(["s1", "s2"]) });
    assert.equal(game.emit("dg-det", {}, { to: [] }), false);
    assert.equal(net.sent.length, 0);
    t.mock.timers.tick(TICK);
    assert.deepEqual(
      net.sent.map((f) => f.e),
      ["state", "view", "event", "event", "event", "event"],
    );
    assert.deepEqual(net.frames("event"), [
      { k: "K1", n: "dg-hit", d: { s: "s1", d: 4 } },
      { k: "K1", n: "dg-roar" },
      { k: "K1", n: "correct", d: { id: "s1", word: "ANT" }, to: "s1" },
      { k: "K1", n: "wrong", d: { id: "s2", word: "XQ", result: 5 }, to: ["s1", "s2"] },
    ]);
    assert.throws(() => game.emit("Bad Name"), { code: "INVALID" });
    assert.throws(() => game.emit("big", { s: "x".repeat(9000) }), { code: "INVALID" });
    const others = Array.from({ length: 63 }, (_, i) => `p${i}`);
    assert.throws(() => game.emit("hint", 1, { to: [...others, "s1", "s2"] }), { code: "INVALID" });
    assert.equal(game.emit("hint", 1, { to: [...others, "s1", "s1"] }), true, "64 distinct players is the most");
  });

  it("paces events to players under each player's own byte budget, sending one that waited for its window", async (t) => {
    const { net, errors, open } = await setup(t, { limits: { seatBytes: 10_000 } });
    const game = open();
    const hint = { s: "x".repeat(3000) };
    for (const to of ["s1", "s2", "s1", "s2", "s1"]) assert.equal(game.emit("hint", hint, { to }), true);
    t.mock.timers.tick(TICK);
    assert.deepEqual(
      net.frames("event").map((f) => f.to),
      ["s1", "s2", "s1", "s2"],
      "every player has a budget of their own",
    );
    for (let i = 0; i < 10; i++) t.mock.timers.tick(TICK);
    assert.equal(net.frames("event").length, 4);
    for (let i = 0; i < 2; i++) t.mock.timers.tick(TICK);
    assert.equal(net.frames("event").length, 5);
    assert.equal(errors.filter(isCode("RATE_LIMITED", /./)).length, 0);
  });

  it("names each event it drops, once a name", async (t) => {
    const { errors, open } = await setup(t, { limits: { seatBytes: 10_000 } });
    const game = open();
    const piece = { s: "x".repeat(3000) };
    for (let i = 0; i < 4; i++) for (const name of ["piece", "chunk"]) assert.equal(game.emit(name, piece, { to: "s1" }), true);
    for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
    const dropped = errors.filter(isCode("RATE_LIMITED", /waited over 1300 ms/)).map(String);
    assert.equal(dropped.length, 2);
    assert.ok(dropped.some((m) => m.includes("piece events")) && dropped.some((m) => m.includes("chunk events")), dropped.join(" | "));
  });

  it("paces events under the room's rate and drops ones that waited too long, warning once", async (t) => {
    const { net, errors, open } = await setup(t, { limits: { events: 10 } });
    const game = open();
    for (let i = 0; i < 10; i++) assert.equal(game.emit("first", { i }), true);
    assert.equal(game.emit("first", { i: 10 }), false);
    for (let i = 0; i < 5; i++) t.mock.timers.tick(TICK);
    for (let i = 0; i < 8; i++) assert.equal(game.emit("second", { i }), true);
    for (let i = 0; i < 25; i++) t.mock.timers.tick(TICK);
    const sent = net.frames("event");
    assert.equal(sent.filter((f) => f.n === "first").length, 10, "the ones that waited for the window went out");
    assert.ok(sent.length < 18, `sent ${sent.length}`);
    assert.deepEqual(errors.filter(isCode("RATE_LIMITED", /waited over 1300 ms/)).map((e) => String(e).includes("second events")), [true]);
    assert.ok(windows(net.sent.filter((f) => f.e === "event"), 1000, () => 1) <= 10);
  });

  it("counts an event's wait from the moment it was emitted", async (t) => {
    const { net, errors, open } = await setup(t, { syncMs: 250, limits: { events: 10 } });
    const game = open();
    for (let i = 0; i < 10; i++) assert.equal(game.emit("piece", { i }), true);
    for (let i = 0; i < 12; i++) t.mock.timers.tick(250);
    assert.equal(net.frames("event").length, 10);
    assert.deepEqual(errors, []);
  });

  it("still sends the events that waited while the process was stuck", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    t.mock.timers.tick(TICK);
    game.emit("before", 1);
    t.mock.timers.setTime(Date.now() + 5000);
    game.emit("after", 2);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("event").map((f) => f.n), ["before", "after"]);
    assert.deepEqual(errors, []);
  });

  it("gets a rare event out while another name floods the queue", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    const taken: boolean[] = [];
    for (let i = 0; i < 100; i++) {
      for (let n = 0; n < 6; n++) game.emit("nope", { why: "word" }, { to: "s1" });
      if (i % 20 === 19) taken.push(game.emit("reveal", { round: i }));
      t.mock.timers.tick(TICK);
    }
    for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
    assert.deepEqual(taken, [true, true, true, true, true]);
    assert.deepEqual(net.frames("event").filter((f) => f.n === "reveal").map((f) => f.d), [19, 39, 59, 79, 99].map((round) => ({ round })));
    assert.ok(errors.every((e) => String(e).includes("nope")), errors.join(" | "));
  });

  it("holds every room and the whole application under the server's limits", async (t) => {
    const limits = { frames: 12, events: 10, bytes: 9000, appFrames: 30, appBytes: 20000 };
    const { net, opened, errors } = await setup(t, { limits });
    for (let r = 0; r < 4; r++) net.push("open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB, CEM] });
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
    const frames = net.sent.filter((f) => f.e === "state" || f.e === "view" || f.e === "event");
    assert.ok(frames.length > 100);
    assert.ok(windows(frames, 1000, () => 1) <= limits.appFrames, "app frames");
    assert.ok(windows(frames, 1000, (f) => f.bytes) <= limits.appBytes, "app bytes");
    for (const game of opened) {
      const mine = frames.filter((f) => f.d.k === game.key);
      assert.ok(windows(mine.filter((f) => f.e !== "event"), 1000, () => 1) <= limits.frames, "room frames");
      assert.ok(windows(mine.filter((f) => f.e === "event"), 1000, () => 1) <= limits.events, "room events");
      assert.ok(windows(mine.filter((f) => f.e !== "view"), 1000, (f) => f.bytes) <= limits.bytes, "room bytes");
      const states = mine.filter((f) => f.e === "state");
      assert.ok(states.length > 10, `${game.key} got ${states.length} state frames`);
    }
    for (let i = 0; i < 40; i++) t.mock.timers.tick(TICK);
    for (const game of opened) {
      const last = net.sent.filter((f) => f.e === "state" && f.d.k === game.key);
      let shown: unknown = {};
      for (const f of last) shown = f.d.f ?? shown;
      const fullAt = last.map((f) => f.d.f !== undefined).lastIndexOf(true);
      for (const f of last.slice(fullAt + 1)) for (const [path, value] of f.d.p as Array<[string[], unknown]>) Reflect.set(shown as object, path[0] ?? "", value);
      assert.deepEqual(shown, JSON.parse(JSON.stringify(game.state)), "changes skipped while out of budget arrive merged");
    }
    assert.ok(errors.every((e) => !(e instanceof WordBombError && e.code === "INVALID")));
  });

  it("paces what reaches players under the application's egress share, counting everyone in the room", async (t) => {
    const limits = { appEgress: 24_000, appSends: 30 };
    const { net, opened } = await setup(t, { limits });
    for (let r = 0; r < 2; r++) net.push("open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB, CEM] });
    for (let step = 0; step < 200; step++) {
      for (const game of opened) {
        game.state.step = step;
        game.state.pad = "x".repeat(step % 2 ? 900 : 1000);
        game.emit("tick", { step });
        game.emit("hint", { step }, { to: "s1" });
      }
      t.mock.timers.tick(50);
    }
    const out = net.sent.filter((f) => f.e === "state" || f.e === "event");
    const recipients = (f: Frame) => (f.e === "event" && f.d.to !== undefined ? 1 : 3);
    const json = (f: Frame) => Buffer.byteLength(JSON.stringify(f.e === "state" ? (f.d.f ?? f.d.p) : f.d.d));
    assert.ok(windows(out, 1000, (f) => json(f) * recipients(f)) <= limits.appEgress, "egress bytes");
    assert.ok(windows(out, 1000, recipients) <= limits.appSends, "sends");
    assert.ok(net.frames("state").length > 10, "state still goes out");
  });

  it("sends a state bigger than the whole egress share alone, once nothing went to players for a second", async (t) => {
    const { net, open } = await setup(t, { limits: { appEgress: 2000 } });
    const game = open({ started: true, players: [ANN, BOB, CEM] });
    for (let step = 0; step < 60; step++) {
      game.state.pad = `${step}`.padEnd(1000, "x");
      t.mock.timers.tick(TICK);
    }
    const at = net.sent.filter((f) => f.e === "state").map((f) => f.at);
    assert.ok(at.length >= 3, `${at.length} states`);
    assert.ok(at.every((ms, i) => i === 0 || ms - (at[i - 1] ?? 0) >= 1100));
  });

  it("serves rooms in turn when the application is out of budget", async (t) => {
    const { net, opened } = await setup(t, { limits: { appFrames: 10 } });
    for (let r = 0; r < 4; r++) net.push("open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN] });
    for (let step = 0; step < 100; step++) {
      for (const game of opened) game.state.step = step;
      t.mock.timers.tick(TICK);
    }
    const counts = opened.map((game) => net.frames("state").filter((f) => f.k === game.key).length);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 2, counts.join(","));
    assert.ok(counts.reduce((a, b) => a + b, 0) <= 85);
  });

  it("keeps a game across a reconnect and sends everything again", async (t) => {
    const { net, opened, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.view("s1").v = 1;
    t.mock.timers.tick(TICK);
    const leaves = record(game, "leave");
    const joins = record(game, "join");
    const starts = record(game, "start");
    net.drop(1006);
    game.state.a = 2;
    t.mock.timers.tick(TICK);
    assert.equal(game.emit("dg-hit"), false);
    net.clear();
    t.mock.timers.tick(1000 - TICK);
    net.open();
    await settle();
    assert.deepEqual(net.frames("hello"), [{ client: HASH }]);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), []);
    net.push("open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN, CEM] });
    assert.equal(opened.length, 1);
    assert.deepEqual(leaves.map((e) => e.player.sid), ["s2"]);
    assert.deepEqual(joins.map((e) => e.player.sid), ["s3"]);
    assert.equal(starts.length, 1);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { a: 2 } }]);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s1: { f: { v: 1 } } } }]);
    t.mock.timers.tick(60000);
    assert.equal(game.isOpen, true);
  });

  it("keeps a live game when the room opens again without resume and sends it whole", async (t) => {
    const { net, opened, open } = await setup(t);
    const game = open();
    game.state.a = 1;
    game.view("s1").v = 1;
    t.mock.timers.tick(TICK);
    net.clear();
    const closes = record(game, "close");
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB] });
    assert.equal(opened.length, 1);
    assert.deepEqual(closes, []);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { a: 1 } }]);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s1: { f: { v: 1 } } } }]);
  });

  it("rebuilds a resumed room from the server's last full state and the patches since, stopping at a patch players would reject", async (t) => {
    const { net, open } = await setup(t);
    const state = { f: { dg: { lv: 3, foes: [1, 2] }, gone: 1 }, ps: [[[["dg", "lv"], 4]], [[["gone"]], [["dg", "foes", 1], 9]], [[["dg", "foes", 5], 0]], [[["dg", "lv"], 6]]] };
    const views = { s1: { f: { seats: {} }, ps: [[[["seats", "a"], 1]]] }, s2: { f: null, ps: [[[["x"], 1]]] }, ghost: { f: { x: 1 }, ps: [] } };
    const game = open({ resume: 1, started: true, state, views });
    assert.equal(game.resumed, true);
    assert.equal(game.started, true);
    assert.deepEqual(game.state, { dg: { lv: 4, foes: [1, 9] } });
    assert.deepEqual(game.view("s1"), { seats: { a: 1 } });
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("state"), [{ k: "K1", f: { dg: { lv: 4, foes: [1, 9] } } }]);
    assert.deepEqual(net.frames("view"), [{ k: "K1", v: { s1: { f: { seats: { a: 1 } } } } }], "a view log with no full value isn't restored");
  });

  it("closes on close and stops syncing", async (t) => {
    const { net, games, opened, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    t.mock.timers.tick(TICK);
    net.clear();
    net.push("close", { k: "K1" });
    assert.deepEqual(closes.map((e) => e.reason), ["closed"]);
    assert.equal(game.isOpen, false);
    assert.equal(games.size, 0);
    game.state.a = 1;
    game.flush();
    t.mock.timers.tick(500);
    assert.deepEqual(net.sent, []);
    assert.equal(game.emit("dg-hit"), false);
    await assert.rejects(game.end({ ranking: ["s1"] }), { code: "NOT_IN_ROOM" });
    await assert.rejects(game.abort(), { code: "NOT_IN_ROOM" });
    open();
    assert.equal(opened.length, 2);
    assert.notEqual(opened[1], game);
  });

  it("waits 45 seconds after a reconnect for the server to hand a room back", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    await reconnect(t, net);
    t.mock.timers.tick(44999);
    assert.equal(game.isOpen, true);
    t.mock.timers.tick(1);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
  });

  it("closes every room when the connection stays down past the grace", async (t) => {
    const { net, games, open } = await setup(t);
    const game = open();
    const closes = record(game, "close");
    net.drop(1006);
    t.mock.timers.tick(59999);
    assert.equal(game.isOpen, true);
    t.mock.timers.tick(1);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
    assert.equal(games.size, 0);
  });
});

describe("game timers and signal", () => {
  it("runs after and every, and clears them when the match stops", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true });
    const seen: string[] = [];
    game.after(250, () => seen.push("after"));
    game.every(100, () => seen.push("every"));
    const cancel = game.after(50, () => seen.push("canceled"));
    cancel();
    t.mock.timers.tick(300);
    assert.deepEqual(seen, ["every", "every", "after", "every"]);
    const signal = game.signal;
    net.push("stop", { k: "K1" });
    assert.equal(signal.aborted, true);
    assert.equal(game.signal.aborted, false);
    t.mock.timers.tick(1000);
    assert.equal(seen.length, 4);
    game.every(100, () => seen.push("lobby"));
    t.mock.timers.tick(100);
    assert.deepEqual(seen.slice(4), ["lobby"]);
  });

  it("clears timers and aborts the signal for good when the game closes", async (t) => {
    const { net, errors, open } = await setup(t);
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
    net.push("close", { k: "K1" });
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
    const { link, open } = await setup(t);
    const game = open();
    let runs = 0;
    game.every(100, () => runs++);
    link.close();
    t.mock.timers.tick(1000);
    assert.equal(runs, 0);
    assert.equal(game.signal.aborted, true);
  });
});

function meterDrops(frames: Frame[], limit: number, cost: (f: Frame) => number): number {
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

const roomCost = (f: Frame) => (f.e === "state" || (f.e === "event" && f.d.to === undefined) ? f.bytes : 0);

function seatCost(sid: string): (f: Frame) => number {
  return (f) => {
    if (f.e === "event") return f.d.to === sid || (Array.isArray(f.d.to) && f.d.to.includes(sid)) ? f.bytes : 0;
    if (f.e !== "view") return 0;
    const section = (f.d.v as Record<string, unknown>)[sid];
    return section === undefined ? 0 : Buffer.byteLength(JSON.stringify(section)) + sid.length + 8;
  };
}

describe("pacing against the server's fixed one-second meters", () => {
  for (const size of [26_000, 50_000, 60_000]) {
    it(`never overruns a room with a ${size} byte state changing every tick`, async (t) => {
      const { net, opened } = await setup(t);
      net.push("open", { k: "K1", locale: "en-US", started: true, players: [ANN] });
      const game = opened[0]!;
      for (let step = 0; step < 100; step++) {
        game.state.board = String(step % 10).repeat(size);
        t.mock.timers.tick(TICK);
      }
      const frames = net.sent.filter((f) => f.e === "state");
      assert.ok(frames.length >= 8, `${frames.length} frames in 10 s`);
      assert.equal(meterDrops(frames, LIMITS.bytes, (f) => f.bytes), 0);
      assert.equal(meterDrops(frames, LIMITS.frames, () => 1), 0);
      for (let i = 0; i < 20; i++) t.mock.timers.tick(TICK);
      const last = net.sent.filter((f) => f.e === "state").at(-1);
      assert.deepEqual(last?.d.f, game.state);
    });
  }

  it("never overruns the application, a room or a player with big states in many rooms, and serves every room", async (t) => {
    const { net, opened } = await setup(t);
    for (let r = 0; r < 5; r++) net.push("open", { k: `R${r}`, locale: "en-US", started: true, players: [ANN, BOB] });
    for (let step = 0; step < 150; step++) {
      for (const game of opened) {
        game.state.board = String(step % 10).repeat(40_000);
        game.view("s1").n = step;
        if (step % 3 === 0) game.emit("hit", { pad: "p".repeat(3000) }, { to: ["s1", "s2"] });
      }
      t.mock.timers.tick(TICK);
    }
    const frames = net.sent.filter((f) => f.e === "state" || f.e === "view" || f.e === "event");
    assert.equal(meterDrops(frames, LIMITS.appBytes, (f) => f.bytes), 0);
    assert.equal(meterDrops(frames, LIMITS.appFrames, () => 1), 0);
    for (const game of opened) {
      const mine = frames.filter((f) => f.d.k === game.key);
      assert.equal(meterDrops(mine, LIMITS.bytes, roomCost), 0);
      for (const sid of ["s1", "s2"]) assert.equal(meterDrops(mine, LIMITS.seatBytes, seatCost(sid)), 0);
      assert.ok(mine.filter((f) => f.e === "state").length >= 3, `${game.key} was starved`);
    }
  });
});

describe("games that open with players seated or mid-match", () => {
  async function hosted(t: TestContext) {
    const { net, games } = host(t);
    const seen: string[] = [];
    games.define({ client: "client" }, (game) => {
      seen.push(`open ${game.key} ${game.resumed}`);
      game.on("join", ({ player }) => seen.push(`join ${player.sid}`));
      game.on("start", () => seen.push(`start ${game.key}`));
    });
    net.open();
    await settle();
    return { net, games, seen };
  }

  it("fires join for every player already in the room, then start when the match runs", async (t) => {
    const { net, seen } = await hosted(t);
    net.push("open", { k: "K1", locale: "en-US", started: true, players: [ANN, BOB] });
    net.push("open", { k: "K2", locale: "en-US", started: false, players: [CEM] });
    assert.deepEqual(seen, ["open K1 false", "join s1", "join s2", "start K1", "open K2 false", "join s3"]);
  });

  it("does the same for a resumed game, and only calls a game resumed when the server sent its state", async (t) => {
    const { net, seen } = await hosted(t);
    net.push("open", { k: "K1", locale: "en-US", started: true, resume: 1, players: [ANN], state: { f: { a: 1 }, ps: [] }, views: {} });
    net.push("open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [BOB] });
    net.push("open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [CEM], state: { f: null, ps: [] }, views: {} });
    assert.deepEqual(seen, ["open K1 true", "join s1", "start K1", "open K2 false", "join s2", "start K2", "open K3 false", "join s3"]);
  });

  it("asks the server for its copy of the games only when the process holds none", async (t) => {
    const { net } = await hosted(t);
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true }]);
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    await reconnect(t, net);
    assert.deepEqual(net.frames("hello")[1], { client: HASH });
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
  const options = {
    seconds: { type: "number", label: "Match length (seconds)", min: 30, max: 300, step: 30, default: 60 },
    bonus: {
      type: "choice",
      label: { en: "Bonus letter", fr: "Lettre bonus" },
      choices: [
        { value: "on", label: { en: "Every 10 seconds", fr: "Toutes les 10 secondes" } },
        { value: "off", label: { en: "Off", fr: "Non" } },
      ],
    },
  } as const;
  type Game = HostedGame<State, View, typeof options>;

  const LETTERS = "ABCDEFGHIJKLMNOPRSTUW";
  const randomLetter = () => LETTERS[Math.floor(Math.random() * LETTERS.length)] ?? "A";
  const ranking = (game: Game) =>
    game.seated.map((player) => player.sid).sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));

  function handler(game: Game): void {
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
        game.state.endsAt = game.now() + game.options.seconds * 1000;
        game.state.bonus = game.options.bonus === "on" ? randomLetter() : "";
        game.state.scores = Object.fromEntries([...game.players.keys()].map((sid) => [sid, 0]));
      }
      const finish = () => {
        const ranked = ranking(game);
        return ranked.length ? game.end({ ranking: ranked, scores: game.state.scores }) : game.abort();
      };
      if (game.options.bonus === "on") {
        game.every(10_000, () => {
          game.state.bonus = randomLetter();
        });
      }
      game.after(Math.max(0, game.state.endsAt - game.now()), finish);
    });
    game.on("stop", () => {
      game.state.endsAt = 0;
      game.state.bonus = "";
    });
    game.on("submit", ({ player, word, valid }) => {
      if (!valid || game.used.has(word)) return game.emit("nope", { word }, { to: player.sid });
      game.used.add(word);
      const bonus = game.state.bonus !== "" && word.includes(game.state.bonus);
      game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length * (bonus ? 2 : 1);
    });
    game.on("input", ({ player, name, data }) => {
      if (name === "typing" && typeof data === "string") game.view(player.sid).typed = data.slice(0, 64);
    });
  }

  it("the best scorer wins when time runs out, and a word counts once", async () => {
    const t = createTestGame(handler, { options: { defs: options, values: { seconds: 30, bonus: "off" } }, players: [{ name: "Ann" }, { name: "Bob" }] });
    t.start();
    t.submit("s1", "apple");
    t.submit("s2", "apple");
    t.advance(30_000);
    await t.settle();
    assert.deepEqual(t.events, [{ name: "nope", data: { word: "APPLE" }, to: ["s2"] }]);
    assert.deepEqual(t.result, { ranking: ["s1", "s2"], scores: { s1: 5, s2: 0 } });
  });

  it("aborts a match with nobody to rank", async () => {
    const t = createTestGame(handler, { options: { defs: options }, players: [{ name: "Ann", spectating: true }] });
    t.start();
    t.advance(60_000);
    await t.settle();
    assert.equal(t.result, "aborted");
    assert.equal(t.game.started, false);
    assert.deepEqual(t.errors, []);
  });

  it("runs main.ts's bot.mode call with the handler's types", () => {
    const run = (bot: WordBomb) => bot.mode({ client: new URL("./client", import.meta.url), watch: true, options }, handler);
    assert.equal(typeof run, "function");
  });

  it("plays the bonus letter only when it's on, and takes the match length from the options", async () => {
    const t = createTestGame(handler, { options: { defs: options }, players: [{ name: "Ann" }] });
    t.start();
    assert.notEqual(t.game.state.bonus, "");
    assert.equal(t.game.state.endsAt, t.now() + 60_000);
    t.stop();
    t.setOptions({ bonus: "off", seconds: 120 });
    t.start();
    assert.equal(t.game.state.bonus, "");
    assert.equal(t.game.state.endsAt, t.now() + 120_000);
    t.advance(119_999);
    await t.settle();
    assert.equal(t.result, null);
    t.advance(1);
    await t.settle();
    assert.deepEqual(t.result, { ranking: ["s1"], scores: { s1: 0 } });
    assert.deepEqual(t.errors, []);
  });

  it("runs a fresh match, and picks up a resumed one mid-match without losing anything", async (t) => {
    const { net, games, errors } = host(t);
    const opened: Game[] = [];
    games.define<State, View, typeof options>({ client: "client", options }, (game) => {
      opened.push(game);
      handler(game);
    });
    net.open();
    await settle();
    await settle();
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB] });
    const game = opened[0]!;
    assert.deepEqual(game.state, { scores: { s1: 0, s2: 0 }, bonus: "", endsAt: 0 });
    assert.equal(game.view("s1").typed, "");
    net.push("start", { k: "K1" });
    assert.equal(game.state.endsAt, game.now() + 60_000);
    net.push("submit", { k: "K1", s: "s1", u: "u1", w: "zz", rw: "ZZ", ok: true, fo: false, cat: [] });
    net.push("submit", { k: "K1", s: "s2", u: "u2", w: "xq", rw: "XQ", ok: false, fo: false, cat: [] });
    net.push("in", { k: "K1", s: "s2", u: "u2", n: "typing", d: "HEL" });
    assert.ok((game.state.scores.s1 ?? 0) >= 2);
    assert.equal(game.view("s2").typed, "HEL");
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(net.frames("end"), [{ k: "K1", r: ["s1"], sc: { s1: 2 } }], "spectators aren't ranked, and nor are their scores sent");
    assert.ok(net.frames("event").some((e) => e.n === "nope" && e.to === "s2"));
    net.push("stop", { k: "K1" });
    assert.equal(game.state.endsAt, 0);
    net.push("start", { k: "K1" });
    assert.deepEqual(game.state.scores, { s1: 0, s2: 0 }, "a new match starts from zero");
    const endsAt = Date.now() + 30_000;
    net.push("open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN, BOB], state: { f: { scores: { s1: 7 }, bonus: "A", endsAt }, ps: [] }, views: { s1: { f: { typed: "AB" }, ps: [] } } });
    const resumed = opened[1]!;
    assert.deepEqual(resumed.state, { scores: { s1: 7, s2: 0 }, bonus: "A", endsAt });
    assert.equal(resumed.view("s1").typed, "AB");
    for (let i = 0; i < 300; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(net.frames("end")[1], { k: "K2", r: ["s1"], sc: { s1: 7 } });
    net.push("open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [ANN], state: { f: { scores: { s1: 3 }, bonus: "B", endsAt: Date.now() - 1_000 }, ps: [] }, views: {} });
    assert.deepEqual(opened[2]?.state, { scores: { s1: 0 }, bonus: "", endsAt: 0 }, "a game resumed between matches starts clean");
    assert.deepEqual(errors, []);
  });
});

describe("events, ending and uploads", () => {
  it("leaves out event targets that left the room and drops an event with none left", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    assert.equal(game.emit("both", { x: 1 }, { to: ["s1", "s2", "nobody"] }), true);
    assert.equal(game.emit("solo", {}, { to: "s2" }), true);
    net.push("leave", { k: "K1", s: "s2" });
    assert.equal(game.emit("gone", {}, { to: "s2" }), false);
    t.mock.timers.tick(TICK);
    assert.deepEqual(net.frames("event"), [{ k: "K1", n: "both", d: { x: 1 }, to: "s1" }]);
  });

  it("says so clearly when the connection to the game server is down at the end", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    net.drop(1006);
    await assert.rejects(game.end({ ranking: ["s1"] }), { code: "GAME_SERVER_DOWN" });
  });

  it("waits as long as the upload limit asks before trying again", async (t) => {
    let calls = 0;
    const { games } = host(t, {
      publish: async () => {
        calls++;
        if (calls === 1) throw new WordBombError("RATE_LIMITED", "client bundle upload: wait", 429, 300_000);
        return HASH;
      },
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

describe("listener errors", () => {
  it("routes errors from game listeners to the error event, sync and async", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    game.on("join", () => {
      throw new Error("join listener broke");
    });
    game.on("start", async () => {
      throw new Error("start listener broke");
    });
    net.push("join", { k: "K1", p: CEM });
    net.push("start", { k: "K1" });
    await settle();
    assert.deepEqual(errors.map((e) => String(e)), ["Error: join listener broke", "Error: start listener broke"]);
  });
});

describe("the README game example", () => {
  interface State {
    scores: Record<string, number>;
    endsAt: number;
  }
  const options = { seconds: { type: "number", label: "Match length (seconds)", min: 30, max: 180, step: 30, default: 60 } } as const;
  const handler = (game: HostedGame<State, {}, typeof options>) => {
    if (!game.resumed || !game.started) game.state = { scores: {}, endsAt: 0 };
    const ranking = () =>
      game.seated.map((player) => player.sid).sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
    game.on("join", ({ player }) => {
      game.state.scores[player.sid] ??= 0;
    });
    game.on("start", () => {
      if (!game.state.endsAt) {
        game.state.endsAt = game.now() + game.options.seconds * 1000;
        game.state.scores = Object.fromEntries([...game.players.keys()].map((sid) => [sid, 0]));
      }
      const finish = () => {
        const ranked = ranking();
        return ranked.length ? game.end({ ranking: ranked, scores: game.state.scores }) : game.abort();
      };
      game.after(Math.max(0, game.state.endsAt - game.now()), finish);
    });
    game.on("stop", () => {
      game.state.endsAt = 0;
    });
    game.on("submit", ({ player, word, valid }) => {
      if (!valid || game.used.has(word)) return game.emit("nope", { word }, { to: player.sid });
      game.used.add(word);
      game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length;
    });
  };

  it("doesn't retry an end the server refuses for good, and aborts with nobody to rank", async (t) => {
    const { net, games, errors } = host(t);
    games.define<State, {}, typeof options>({ client: "client", options }, handler);
    net.open();
    await settle();
    await settle();
    const plain = net.reply;
    net.reply = (type, d) => (type === "end" && d.k === "K1" ? { ok: false, reason: "invalid" } : plain(type, d));
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB] });
    net.push("start", { k: "K1" });
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    for (let i = 0; i < 70; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.equal(net.frames("end").filter((f) => f.k === "K1").length, 1, "an INVALID end isn't tried again");
    net.push("open", { k: "K2", locale: "en-US", started: false, players: [BOB] });
    net.push("start", { k: "K2" });
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(
      net.frames("end").filter((f) => f.k === "K2"),
      [{ k: "K2", r: [] }],
    );
    assert.deepEqual(errors.map((e) => (e as WordBombError).code), ["INVALID"]);
  });

  it("tries an end that timed out again", async (t) => {
    const { net, games, errors } = host(t);
    games.define<State, {}, typeof options>({ client: "client", options }, handler);
    net.open();
    await settle();
    await settle();
    let silent = 1;
    const plain = net.reply;
    net.reply = (type, d) => (type === "end" && silent-- > 0 ? null : plain(type, d));
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    net.push("start", { k: "K1" });
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.equal(net.frames("end").length, 1);
    for (let i = 0; i < 120; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.deepEqual(net.frames("end"), [{ k: "K1", r: ["s1"], sc: { s1: 0 } }, { k: "K1", r: ["s1"], sc: { s1: 0 } }]);
    assert.deepEqual(errors, []);
  });

  it("types bot.mode from its three type arguments", () => {
    const run = (bot: WordBomb) => bot.mode<State, {}, typeof options>({ client: new URL("./client", import.meta.url), watch: true, options }, handler);
    assert.equal(typeof run, "function");
  });

  it("resets scores each match, ranks only players, and keeps a resumed match's deadline", async (t) => {
    const { net, games, errors } = host(t);
    const opened: Array<HostedGame<State, {}, typeof options>> = [];
    games.define<State, {}, typeof options>({ client: "client", options }, (game) => {
      opened.push(game);
      handler(game);
    });
    net.open();
    await settle();
    await settle();
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN, BOB, CEM] });
    const game = opened[0]!;
    net.push("start", { k: "K1" });
    net.push("submit", { k: "K1", s: "s3", u: "u3", w: "wordy", rw: "WORDY", ok: true, fo: false, cat: [] });
    net.push("submit", { k: "K1", s: "s1", u: "u1", w: "ab", rw: "AB", ok: true, fo: false, cat: [] });
    net.push("submit", { k: "K1", s: "s1", u: "u1", w: "wordy", rw: "WORDY", ok: true, fo: false, cat: [] });
    for (let i = 0; i < 600; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(net.frames("end"), [{ k: "K1", r: ["s3", "s1"], sc: { s3: 5, s1: 2 } }], "the spectator isn't ranked, and a word counts once");
    assert.deepEqual(
      net.frames("event").filter((e) => e.n === "nope"),
      [{ k: "K1", n: "nope", d: { word: "WORDY" }, to: "s1" }],
    );
    net.push("stop", { k: "K1" });
    net.push("start", { k: "K1" });
    assert.deepEqual(game.state.scores, { s1: 0, s2: 0, s3: 0 });
    const endsAt = Date.now() + 20_000;
    net.push("open", { k: "K2", locale: "en-US", started: true, resume: 1, players: [ANN], state: { f: { scores: { s1: 9 }, endsAt }, ps: [] }, views: {} });
    assert.deepEqual(opened[1]?.state, { scores: { s1: 9 }, endsAt });
    for (let i = 0; i < 200; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.deepEqual(net.frames("end")[1], { k: "K2", r: ["s1"], sc: { s1: 9 } }, "the resumed match ends on its own deadline");
    net.push("open", { k: "K3", locale: "en-US", started: false, resume: 1, players: [ANN], state: { f: { scores: { s1: 4 }, endsAt: Date.now() - 5_000 }, ps: [] }, views: {}, o: { seconds: 90 } });
    const between = opened[2]!;
    assert.deepEqual(between.state, { scores: { s1: 0 }, endsAt: 0 }, "a game resumed between matches starts clean");
    let refusals = 2;
    const plain = net.reply;
    net.reply = (type, d) => (type === "end" && d.k === "K3" && refusals-- > 0 ? { ok: false, reason: "limited" } : plain(type, d));
    net.push("start", { k: "K3" });
    assert.equal(between.state.endsAt, Date.now() + 90_000, "the next match lasts as long as the host picked");
    for (let i = 0; i < 900; i++) t.mock.timers.tick(TICK);
    await settle();
    assert.equal(net.frames("end").filter((f) => f.k === "K3").length, 1);
    for (let i = 0; i < 70; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.equal(net.frames("end").filter((f) => f.k === "K3").length, 3, "a refused end is tried again until it goes through");
    net.push("stop", { k: "K3" });
    for (let i = 0; i < 70; i++) {
      t.mock.timers.tick(TICK);
      await settle();
    }
    assert.equal(net.frames("end").filter((f) => f.k === "K3").length, 3, "no retries after the match stopped");
    assert.deepEqual(errors, []);
  });
});

describe("the room's match counter", () => {
  async function hostedGame(t: TestContext, frame: Record<string, unknown>) {
    const { net, open } = await setup(t);
    const game = open(frame);
    const seen: string[] = [];
    game.on("start", () => seen.push("start"));
    game.on("stop", () => seen.push("stop"));
    const reopen = async (next: Record<string, unknown>) => {
      await reconnect(t, net);
      net.push("open", { k: "K1", locale: "en-US", players: [ANN, BOB], resume: 1, ...next });
    };
    return { net, game, seen, reopen };
  }

  it("fires stop then start when a match ended and a new one began while away", async (t) => {
    const { game, seen, reopen } = await hostedGame(t, { started: true, match: 3 });
    assert.equal(game.match, 3);
    let signal = game.signal;
    await reopen({ started: true, match: 4 });
    assert.deepEqual(seen, ["stop", "start"]);
    assert.equal(signal.aborted, true, "the old match's timers and signal end");
    assert.equal(game.match, 4);
    signal = game.signal;
    await reopen({ started: false, match: 6 });
    assert.deepEqual(seen, ["stop", "start", "stop"]);
    assert.equal(signal.aborted, true);
  });

  it("ends the old match before the roster and languages it came back with", async (t) => {
    const { game, seen, reopen } = await hostedGame(t, { started: true, match: 3 });
    game.on("join", ({ player }) => seen.push(`join ${player.sid} ${game.started}`));
    game.on("leave", ({ player }) => seen.push(`leave ${player.sid} ${game.started}`));
    game.on("change", ({ player }) => seen.push(`change ${player.sid} ${game.started}`));
    game.on("languages", ({ languages }) => seen.push(`languages ${languages.join(",")} ${game.started}`));
    await reopen({ started: true, match: 4, players: [{ ...BOB, sp: 0 }, CEM] });
    assert.deepEqual(seen, ["stop", "leave s1 false", "change s2 false", "languages tr-TR false", "join s3 false", "languages en-US,tr-TR false", "start"]);
  });

  it("sends the events its listeners emit while it comes back", async (t) => {
    const { net, game, reopen } = await hostedGame(t, { started: true, match: 3 });
    const sent: boolean[] = [];
    game.on("stop", () => sent.push(game.emit("match-over", { match: game.match })));
    game.on("leave", ({ player }) => sent.push(game.emit("left", { sid: player.sid })));
    game.on("join", ({ player }) => sent.push(game.emit("hi", { sid: player.sid }, { to: [player.sid] })));
    game.on("start", () => sent.push(game.emit("go", { match: game.match })));
    await reopen({ started: true, match: 4, players: [BOB, CEM] });
    t.mock.timers.tick(500);
    await settle();
    assert.deepEqual(sent, [true, true, true, true]);
    assert.deepEqual(
      net.frames("event").map((frame) => `${frame.n} ${JSON.stringify(frame.d)}`),
      ['match-over {"match":3}', 'left {"sid":"s1"}', 'hi {"sid":"s3"}', 'go {"match":4}'],
    );
  });

  it("leaves its results with a game server that keeps them during a hold, so a match that stops then still has them", async (t) => {
    const { net, open } = await setup(t);
    open({ started: true });
    net.reply = (type) => (type === "hello" ? { ok: true, rooms: 0, limits: LIMITS, now: Date.now(), hold: 1 } : { ok: true });
    await reconnect(t, net);
    const game = open({ started: true });
    const done = game.end({ ranking: ["s2", "s1"], outcome: "win", holdMs: 5000 });
    await settle();
    assert.deepEqual(net.frames("hold"), [{ k: "K1", r: ["s2", "s1"], out: "win" }]);
    net.push("stop", { k: "K1" });
    await done;
    assert.deepEqual(net.frames("end"), []);
  });

  it("doesn't end the new match with the old one's results when players are found gone", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true, match: 1 });
    let refused: unknown;
    game.on("leave", () => void game.end({ ranking: ["s1"] }).catch((e: unknown) => (refused = e)));
    await reconnect(t, net);
    open({ started: true, match: 2, players: [ANN] });
    await settle();
    assert.deepEqual(net.frames("end"), []);
    assert.ok(isCode("INVALID", /no match is running/)(refused));
  });

  it("takes back a once listener with off", async (t) => {
    const { net, open } = await setup(t);
    const game = open();
    let calls = 0;
    const count = () => calls++;
    game.once("start", count);
    game.off("start", count);
    game.once("stop", count);
    net.push("start", { k: "K1", match: 1 });
    net.push("stop", { k: "K1" });
    net.push("start", { k: "K1", match: 2 });
    net.push("stop", { k: "K1" });
    assert.equal(calls, 1);
  });

  it("fires only start when the game wasn't in a match, and nothing when the match is the same", async (t) => {
    const { net, game, seen, reopen } = await hostedGame(t, { started: false, match: 2 });
    await reopen({ started: true, match: 3 });
    assert.deepEqual(seen, ["start"]);
    await reopen({ started: true, match: 3 });
    assert.deepEqual(seen, ["start"]);
    net.push("stop", { k: "K1", match: 3 });
    net.push("start", { k: "K1", match: 4 });
    assert.equal(game.match, 4);
    net.push("stop", { k: "K1", match: 4 });
    net.push("start", { k: "K1", match: 5 });
    assert.equal(game.match, 5, "takes the server's counter when start and stop carry it");
    await reopen({ started: true, match: 5 });
    assert.deepEqual(seen, ["start", "stop", "start", "stop", "start"]);
  });

  it("ends the old match when a start with a newer counter arrives before the room is handed back", async (t) => {
    const { net, game } = await hostedGame(t, { started: true, match: 3 });
    const seen: string[] = [];
    game.on("stop", () => seen.push(`stop@${game.match}`));
    game.on("start", () => seen.push(`start@${game.match}`));
    const before = game.signal;
    await reconnect(t, net);
    net.push("start", { k: "K1", match: 4 });
    net.push("open", { k: "K1", locale: "en-US", players: [ANN, BOB], resume: 1, started: true, match: 4 });
    assert.deepEqual(seen, ["stop@3", "start@4"]);
    assert.equal(before.aborted, true, "the old match's timers and signal end");
    assert.equal(game.match, 4);
  });

  it("reads the old counter inside stop and the new one inside start", async (t) => {
    const { net, game, reopen } = await hostedGame(t, { started: true, match: 3 });
    const seen: string[] = [];
    game.on("stop", () => seen.push(`stop@${game.match}`));
    game.on("start", () => seen.push(`start@${game.match}`));
    net.push("stop", { k: "K1", match: 3 });
    net.push("start", { k: "K1", match: 4 });
    await reopen({ started: true, match: 5 });
    assert.deepEqual(seen, ["stop@3", "start@4", "stop@4", "start@5"]);
  });

  it("falls back to the started flag when the server sends no counter", async (t) => {
    const { game, seen, reopen } = await hostedGame(t, { started: true });
    assert.equal(game.match, 0);
    await reopen({ started: true });
    assert.deepEqual(seen, []);
    await reopen({ started: false });
    assert.deepEqual(seen, ["stop"]);
  });
});

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const OPTIONS = {
  difficulty: { type: "choice", label: { en: "Difficulty", fr: "Difficulté" }, choices: ["easy", { value: "hard", label: { en: "Hard", fr: "Difficile" }, seats: { max: 4 } }], default: "hard" },
  rounds: { type: "number", label: "Rounds", min: 1, max: 9, step: 2 },
  hints: { type: "toggle", label: "Hints" },
} as const;

export function typedOptions(bot: WordBomb): void {
  bot.mode<{ round: number }, { secret: string }, typeof OPTIONS>({ client: "client", options: OPTIONS }, (game) => {
    const values: Equal<typeof game.options, { readonly difficulty: "easy" | "hard"; readonly rounds: number; readonly hints: boolean }> = true;
    game.on("options", ({ options, previous }) => {
      const same: Equal<typeof options, typeof previous> = true;
      return same && values && options.difficulty === "hard";
    });
  });
  bot.mode({ client: "client", options: { size: { type: "choice", label: "Size", choices: ["s", { value: "l", label: "Large" }] }, on: { type: "toggle", label: "On" } } }, (game) => {
    const inferred: Equal<typeof game.options, { readonly size: "s" | "l"; readonly on: boolean }> = true;
    return inferred;
  });
  bot.mode({ client: "client" }, (game) => {
    const none: Equal<typeof game.options, {}> = true;
    return none;
  });
  const typedHandler = (game: HostedGame<{ round: number }, { secret: string }, typeof OPTIONS>) => game.options.rounds;
  bot.mode({ client: "client", options: OPTIONS }, typedHandler);
}

export const prompts = (pool: SyllablePool) => (game: HostedGame<{ prompt: string }>) => {
  game.state = { prompt: "" };
  const next = () => {
    game.state.prompt = pool.take(game.language, [game.state.prompt])?.syllable ?? game.state.prompt;
  };
  game.on("start", async () => {
    await pool.ready(game.language);
    next();
  });
  game.on("submit", ({ word, valid }) => {
    if (valid && solves(word, game.state.prompt)) next();
  });
};

export function poolExample(bot: WordBomb): void {
  bot.mode({ client: new URL("./client", import.meta.url) }, prompts(bot.words.pool({ difficulty: [0.5, 0.75] })));
}

describe("the AGENTS.md pool example", () => {
  it("plays the pool's prompts, a new one after each solve", async () => {
    const words = createTestWords();
    const t = createTestGame(prompts(words.pool({ difficulty: [0.5, 0.75] })), { players: [{ name: "Ann" }], words });
    t.start();
    await t.settle();
    assert.equal(t.game.state.prompt, "BYEN");
    t.submit("s1", "byen");
    assert.equal(t.game.state.prompt, "BZ");
    t.submit("s1", "xylophone");
    assert.equal(t.game.state.prompt, "BZ");
    assert.deepEqual(t.errors, []);
  });
});

describe("mode options", () => {
  async function hosting(t: TestContext, options: unknown = OPTIONS) {
    const { net, games, errors } = host(t);
    const opened: Array<HostedGame<Shape, Shape, typeof OPTIONS>> = [];
    games.define<Shape, Shape, typeof OPTIONS>({ client: "client", options: options as typeof OPTIONS }, (game) => {
      opened.push(game);
    });
    net.open();
    await settle();
    await settle();
    return { net, errors, opened };
  }

  it("says the options in hello in declaration order, with defaults and choices filled in", async (t) => {
    const { net } = await hosting(t);
    assert.deepEqual(net.frames("hello"), [
      {
        client: HASH,
        resume: true,
        options: [
          { k: "difficulty", type: "choice", label: { en: "Difficulty", fr: "Difficulté" }, choices: [{ v: "easy", label: "easy" }, { v: "hard", label: { en: "Hard", fr: "Difficile" }, seats: { max: 4 } }], def: "hard" },
          { k: "rounds", type: "number", label: "Rounds", min: 1, max: 9, step: 2, def: 1 },
          { k: "hints", type: "toggle", label: "Hints", def: false },
        ],
      },
    ]);
  });

  it("accepts real labels in every script, emoji sequences and stacked marks included", async (t) => {
    const labels = {
      en: "\ud83c\udff3\ufe0f\u200d\ud83c\udf08 Pride",
      es: "\ud83d\udc69\ud83c\udffd\u200d\ud83d\udcbb",
      hi: "\u091c\u094b\u0921\u093c\u0947\u0902",
      he: "\u05e9\u05b8\u05bc\u05c1",
      fa: "100 \ufdfc",
      ar: "\ufd3ex\ufd3f \ufdf2",
      fr: "\u00ab\u202fOui\u202f\u00bb",
      de: "10\u2007s",
      vi: "a\u0301\u0301\u0301\u0301",
      cs: "e\u0301\u0301\u0301\u0301\u0301",
      pt: "\ud83d\udc68\u200d\ud83d\udc69\u200d\ud83d\udc67 \ud83c\udfc3\ud83c\udffd\u200d\u2642\ufe0f",
    };
    const { net, errors } = await hosting(t, { real: { type: "toggle", label: labels } });
    const sent = net.frames("hello")[0]?.options as Array<{ label: unknown }> | undefined;
    assert.deepEqual(sent?.[0]?.label, labels);
    assert.deepEqual(errors, []);
  });

  it("leaves options out of hello when the mode declares none", async (t) => {
    const { net } = await hosting(t, {});
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true }]);
  });

  it("checks every rule before anything is sent, naming the field", (t) => {
    const { net, games } = host(t);
    const label = "Label";
    const bad: Array<[unknown, RegExp]> = [
      [[], /^options is an object/],
      [Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`o${i}`, { type: "toggle", label }])), /has 9 options, the limit is 8/],
      [{ Level: { type: "toggle", label } }, /options key "Level" is 1 to 24 letters/],
      [{ ["a".repeat(25)]: { type: "toggle", label } }, /letters and digits/],
      [{ level: "hard" }, /^options\.level is \{ type, label/],
      [{ level: { type: "slider", label } }, /^options\.level\.type is "choice", "number" or "toggle"/],
      [{ level: { type: "toggle" } }, /^options\.level\.label is a label of 1 to 32 characters/],
      [{ level: { type: "toggle", label: "" } }, /^options\.level\.label is a label/],
      [{ level: { type: "toggle", label: "   " } }, /^options\.level\.label is a label/],
      [{ level: { type: "toggle", label: "x".repeat(33) } }, /^options\.level\.label is a label/],
      [{ level: { type: "toggle", label: "\u{1F4A3}".repeat(33) } }, /^options\.level\.label is a label of 1 to 32 characters/],
      [{ level: { type: "toggle", label: "Hard " } }, /^options\.level\.label can't start or end with a space$/],
      [{ level: { type: "toggle", label: " Hard" } }, /^options\.level\.label can't start or end with a space$/],
      [{ level: { type: "toggle", label: "\ufeffHard" } }, /^options\.level\.label can't start or end with a space$/],
      [{ level: { type: "toggle", label: { fr: "Vitesse\u00a0:" } } }, /^options\.level\.label\.fr has a non-breaking space \(U\+00A0\), use a regular space$/],
      ...["\u200b", "\u200c", "\u2060", "\u2061", "\u2064", "\ufeff", "\u115f", "\u1160", "\u3164", "\uffa0"].map((c): [unknown, RegExp] => [
        { level: { type: "toggle", label: `Le${c}vel` } },
        new RegExp(`^options\\.level\\.label has an invisible character \\(U\\+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}\\), take it out or use a regular space$`),
      ]),
      [{ level: { type: "toggle", label: "\u0645\u061c\u0631" } }, /^options\.level\.label can't hold control, bidi/],
      [{ level: { type: "choice", label: "Mode", choices: ["a", { value: "b", label: { ar: "\ufdfd" } }] } }, /^options\.level\.choices\.1\.label\.ar has a wide Arabic ligature \(U\+FDFD\), which the room settings page doesn't show, so write the words out$/],
      ...["\ufdfa", "\ufdfb", "\ufdfe", "\ufdff"].map((c): [unknown, RegExp] => [{ level: { type: "toggle", label: `x${c}` } }, /^options\.level\.label has a wide Arabic ligature/]),
      [{ level: { type: "toggle", label: "\u0301Level" } }, /^options\.level\.label can't start with a combining mark$/],
      [{ level: { type: "toggle", label: "\u20ddLevel" } }, /^options\.level\.label can't start with a combining mark$/],
      [{ level: { type: "toggle", label: "x\u0301\u0301\u0301\u0301\u0301" } }, /^options\.level\.label has more than 4 combining marks in a row, which the room settings page cuts$/],
      ...["\u0dc1\u0dca\u200d\u0dbb\u0dd3 \u0dbd\u0d82\u0d9a\u0dcf", "\u0915\u094d\u200d\u0937", "Level\u200d", "\u200dLevel", "\ud83d\ude00\u200dx", "x\u200d\ud83d\ude00", "\ud83d\ude00\u200d\u200d\ud83d\ude00"].map((c): [unknown, RegExp] => [
        { level: { type: "toggle", label: c } },
        /^options\.level\.label has a zero-width joiner \(U\+200D\) that isn't between two emoji, which Word Bomb takes out, so leave it out$/,
      ]),
      [{ level: { type: "toggle", label: "Lev\u202eel" } }, /^options\.level\.label can't hold control, bidi/],
      [{ level: { type: "toggle", label: "Lev\nel" } }, /^options\.level\.label can't hold control/],
      [{ level: { type: "toggle", label: "Lev\ud800" } }, /^options\.level\.label can't hold/],
      [{ level: { type: "toggle", label: {} } }, /^options\.level\.label is a string, or an object of 1 to 24/],
      [{ level: { type: "toggle", label: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`l${String.fromCharCode(97 + i)}`, "x"])) } }, /1 to 24 language codes/],
      [{ level: { type: "toggle", label: { english: "Level" } } }, /^options\.level\.label has "english", but its keys are language codes/],
      [{ level: { type: "toggle", label: { "pt-br": "Nivel" } } }, /language codes like en, fr or pt-BR/],
      [{ level: { type: "toggle", label: { fr: "" } } }, /^options\.level\.label\.fr is a label/],
      [{ level: { type: "toggle", label, default: "yes" } }, /^options\.level\.default is true or false/],
      [{ level: { type: "choice", label, choices: ["a"] } }, /^options\.level\.choices is a list of 2 to 12 choices/],
      [{ level: { type: "choice", label, choices: Array.from({ length: 13 }, (_, i) => `c${i}`) } }, /2 to 12 choices/],
      [{ level: { type: "choice", label, choices: ["a", "B"] } }, /^options\.level\.choices\.1 is 1 to 24 characters of a-z, 0-9, _ and -/],
      [{ level: { type: "choice", label, choices: ["a", { value: "-b" }] } }, /^options\.level\.choices\.1\.value is 1 to 24/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b".repeat(25) }] } }, /^options\.level\.choices\.1\.value/],
      [{ level: { type: "choice", label, choices: ["a", 5] } }, /^options\.level\.choices\.1 is a value, or \{ value, label, seats \}/],
      [{ level: { type: "choice", label, choices: ["a", "b", "a"] } }, /^options\.level\.choices\.2 repeats the value a/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", label: { xx_YY: "B" } }] } }, /^options\.level\.choices\.1\.label has "xx_YY"/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", seats: { min: 0 } }] } }, /^options\.level\.choices\.1\.seats\.min is a whole number from 1 to 32/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", seats: { max: 33 } }] } }, /^options\.level\.choices\.1\.seats\.max is a whole number from 1 to 32/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", seats: { min: 2.5 } }] } }, /seats\.min is a whole number/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", seats: { min: 5, max: 4 } }] } }, /^options\.level\.choices\.1\.seats has min above max/],
      [{ level: { type: "choice", label, choices: ["a", { value: "b", seats: 4 }] } }, /^options\.level\.choices\.1\.seats is \{ min, max \}/],
      [{ level: { type: "choice", label, choices: ["a", "b"], default: "c" } }, /^options\.level\.default is one of a, b/],
      [{ level: { type: "number", label, min: 0.5, max: 5 } }, /^options\.level\.min is a whole number from -1000000 to 1000000/],
      [{ level: { type: "number", label, min: -1_000_001, max: 5 } }, /^options\.level\.min is a whole number/],
      [{ level: { type: "number", label, min: 0, max: 1_000_001 } }, /^options\.level\.max is a whole number/],
      [{ level: { type: "number", label, min: 5, max: 5 } }, /^options\.level\.max is above min/],
      [{ level: { type: "number", label, min: 0, max: 10, step: 0 } }, /^options\.level\.step is a whole number from 1/],
      [{ level: { type: "number", label, min: 0, max: 10, step: 1.5 } }, /^options\.level\.step is a whole number/],
      [{ level: { type: "number", label, min: 0, max: 10, step: 3 } }, /^options\.level\.step divides max - min into at most 1000 whole steps/],
      [{ level: { type: "number", label, min: 0, max: 1001 } }, /at most 1000 whole steps/],
      [{ level: { type: "number", label, min: 0, max: 10, step: 2, default: 3 } }, /^options\.level\.default is a whole number from 0 to 10 in steps of 2 from 0/],
      [{ level: { type: "number", label, min: 0, max: 10, default: 11 } }, /^options\.level\.default is a whole number from 0 to 10$/],
    ];
    for (const [options, message] of bad) {
      assert.throws(
        () => games.define({ client: "client", options: options as OptionDefs }, () => {}),
        (e: unknown) => e instanceof WordBombError && e.code === "INVALID" && message.test(e.message),
        JSON.stringify(options),
      );
    }
    assert.deepEqual(net.sockets, [], "nothing connects before the definition is valid");
    const wide = (letter: string) => ({ en: letter.repeat(32), fr: letter.repeat(32), de: letter.repeat(32), es: letter.repeat(32) });
    const big = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`o${i}`, { type: "choice", label: wide("x"), choices: Array.from({ length: 12 }, (_, c) => ({ value: `c${c}`, label: wide("z") })) }]));
    assert.throws(() => games.define({ client: "client", options: big as OptionDefs }, () => {}), isCode("INVALID", /^options are 19,153 bytes as JSON, the limit is 16,384: shorten labels or translate fewer of them$/));
    games.define({ client: "client", options: { level: { type: "number", label: { en: "Level", "pt-BR": "Nível", fil: "Antas" }, min: -1_000_000, max: 1_000_000, step: 2000, default: 2000 }, emoji: { type: "toggle", label: "\u{1F4A3}".repeat(32) }, spaced: { type: "toggle", label: { en: "Bonus letter", ar: "\u062d\u0631\u0641 \u0625\u0636\u0627\u0641\u064a", ko: "\ubcf4\ub108\uc2a4" } } } }, () => {});
  });

  it("gives every game the defaults when the server sends no values, as an old server does", async (t) => {
    const { net, opened } = await hosting(t);
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN] });
    const game = opened[0]!;
    assert.deepEqual(game.options, { difficulty: "hard", rounds: 1, hints: false });
    assert.ok(Object.isFrozen(game.options));
    const seen = record(game, "options");
    net.push("options", { k: "K1", o: {} });
    assert.deepEqual(seen, [], "defaults again aren't a change");
  });

  it("takes the room's values from open, and a default for any value that doesn't fit", async (t) => {
    const { net, opened } = await hosting(t);
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN], o: { difficulty: "easy", rounds: 5, hints: true } });
    net.push("open", { k: "K2", locale: "en-US", started: false, players: [ANN], o: { difficulty: "expert", rounds: 4, hints: 1, extra: 3 } });
    net.push("open", { k: "K3", locale: "en-US", started: false, players: [ANN], o: { rounds: 11 } });
    assert.deepEqual(opened.map((game) => game.options), [
      { difficulty: "easy", rounds: 5, hints: true },
      { difficulty: "hard", rounds: 1, hints: false },
      { difficulty: "hard", rounds: 1, hints: false },
    ]);
  });

  it("fires options with the previous values when the host changes them", async (t) => {
    const { net, opened } = await hosting(t);
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN], o: { difficulty: "easy", rounds: 3, hints: false } });
    const game = opened[0]!;
    const seen = record(game, "options");
    const before = game.options;
    net.push("options", { k: "K1", o: { difficulty: "hard", rounds: 3, hints: false } });
    net.push("options", { k: "K1", o: { difficulty: "hard", rounds: 3, hints: false } });
    net.push("options", { k: "K2", o: { difficulty: "easy", rounds: 9, hints: true } });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.game, game);
    assert.equal(seen[0]?.previous, before);
    assert.deepEqual(seen[0]?.options, { difficulty: "hard", rounds: 3, hints: false });
    assert.equal(game.options, seen[0]?.options);
    assert.ok(Object.isFrozen(game.options));
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN], resume: 1, o: { difficulty: "hard", rounds: 7, hints: true } });
    assert.deepEqual(seen.map((e) => e.options.rounds), [3, 7], "a room handed back with other values fires options too");
  });

  it("ends the old match before new values arrive on a reconnect, and starts the new one after", async (t) => {
    const { net, opened } = await hosting(t);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 2, players: [ANN], o: { difficulty: "easy", rounds: 3, hints: false } });
    const game = opened[0]!;
    const seen: string[] = [];
    game.on("stop", () => seen.push(`stop ${game.options.rounds} ${game.started}`));
    game.on("options", ({ options }) => seen.push(`options ${options.rounds} ${game.started}`));
    game.on("start", () => seen.push(`start ${game.options.rounds} ${game.match}`));
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 3, players: [ANN], resume: 1, o: { difficulty: "easy", rounds: 7, hints: false } });
    assert.deepEqual(seen, ["stop 3 false", "options 7 false", "start 7 3"]);
    seen.length = 0;
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: false, match: 3, players: [ANN], resume: 1, o: { difficulty: "easy", rounds: 5, hints: false } });
    assert.deepEqual(seen, ["stop 7 false", "options 5 false"], "a match that ended while away stops before the values move");
    seen.length = 0;
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 4, players: [ANN], resume: 1, o: { difficulty: "hard", rounds: 5, hints: false } });
    assert.deepEqual(seen, ["options 5 false", "start 5 4"]);
  });

  it("turns a label the chat filter refused into INVALID naming it, and stops saying hello", async (t) => {
    const { net, games, errors } = host(t);
    net.reply = (type) => (type === "hello" ? { ok: false, reason: "options", at: "difficulty.choices.1.label.fr" } : { ok: true });
    games.define({ client: "client", options: OPTIONS }, () => {});
    net.open();
    await settle();
    await settle();
    assert.equal(net.frames("hello").length, 1);
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "INVALID");
    assert.match(String(errors[0]), /options\.difficulty\.choices\.1\.label\.fr \("Difficile"\) was refused by Word Bomb's chat filter, so rooms can't open this mode/);
    await reconnect(t, net);
    assert.equal(net.frames("hello").length, 1, "the definition can't change while the process runs, so it doesn't ask again");
    assert.equal(net.frames("lang").length, 0);
    assert.equal(errors.length, 1);
  });

  it("gives the language check a room's values: the open game's, the defaults before it opens, and none without bot.mode", async (t) => {
    const { net, games } = host(t);
    assert.equal(games.optionsOf("K1"), null);
    games.define({ client: "client", options: OPTIONS }, () => {});
    net.open();
    await settle();
    await settle();
    assert.deepEqual(games.optionsOf("K1"), { difficulty: "hard", rounds: 1, hints: false });
    net.push("open", { k: "K1", locale: "en-US", started: false, players: [ANN], o: { difficulty: "easy", rounds: 3, hints: true } });
    assert.deepEqual(games.optionsOf("K1"), { difficulty: "easy", rounds: 3, hints: true });
    net.push("options", { k: "K1", o: { difficulty: "easy", rounds: 5, hints: true } });
    assert.deepEqual(games.optionsOf("K1"), { difficulty: "easy", rounds: 5, hints: true });
    assert.deepEqual(games.optionsOf("K2"), { difficulty: "hard", rounds: 1, hints: false });
  });

  it("throws for bot.mode in an application whose bot.prompts declared options", (t) => {
    const { net, link, games } = host(t);
    link.greet(() => ({ options: [] }));
    assert.throws(() => games.define({ client: "client" }, () => {}), (e: unknown) => e instanceof WordBombError && e.code === "INVALID" && /bot\.prompts takes options only in an application without a client/.test(e.message));
    assert.equal(games.optionsOf("K1"), null, "no mode was defined");
    assert.equal(net.sockets.length, 0, "nothing was sent");
  });

  it("names the whole options when the refusal doesn't say where", async (t) => {
    const { net, games, errors } = host(t);
    net.reply = (type) => (type === "hello" ? { ok: false, reason: "options" } : { ok: true });
    games.define({ client: "client", options: OPTIONS }, () => {});
    net.open();
    await settle();
    await settle();
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "INVALID" && errors[0].message.startsWith("options was refused by Word Bomb's chat filter"));
  });
});

describe("languages, used words and solves", () => {
  it("lists the seated players' languages and fires languages only when they change", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ locale: "fr-FR", players: [ANN, BOB] });
    assert.deepEqual(game.languages, ["en-US"], "spectators don't count");
    assert.ok(Object.isFrozen(game.languages));
    assert.deepEqual(game.seated.map((player) => player.sid), ["s1"]);
    const seen: string[] = [];
    game.on("join", ({ player }) => seen.push(`join ${player.sid}`));
    game.on("languages", ({ game: from, languages, previous }) => {
      assert.equal(from, game);
      seen.push(`${previous.join(",")} > ${languages.join(",")}`);
    });
    net.push("join", { k: "K1", p: CEM });
    net.push("join", { k: "K1", p: { s: "s4", u: "u4", n: "Dan", l: "de-DE" } });
    net.push("join", { k: "K1", p: { ...BOB, sp: 0 } });
    net.push("join", { k: "K1", p: { ...BOB, n: "Bobby", sp: 0 } });
    net.push("leave", { k: "K1", s: "s1" });
    net.push("leave", { k: "K1", s: "s3" });
    net.push("join", { k: "K1", p: { s: "s4", u: "u4", n: "Dan", l: "de-DE", sp: 1 } });
    net.push("leave", { k: "K1", s: "s2" });
    assert.deepEqual(seen, ["join s3", "join s4", "en-US > de-DE,en-US", "de-DE,en-US > de-DE,en-US,tr-TR", "de-DE,en-US,tr-TR > de-DE,tr-TR", "de-DE,tr-TR > tr-TR", "tr-TR > fr-FR"]);
    assert.deepEqual(game.languages, ["fr-FR"], "the room's language when nobody is seated");
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "it-IT", started: false, players: [{ s: "s4", u: "u4", n: "Dan", l: "de-DE", sp: 1 }] });
    assert.deepEqual(seen.at(-1), "fr-FR > it-IT");
    assert.equal(seen.length, 8);
  });

  it("clears the used words right before every start", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true, match: 1 });
    const sizes: number[] = [];
    game.on("start", () => sizes.push(game.used.size));
    game.used.add("APPLE");
    net.push("stop", { k: "K1", match: 1 });
    assert.equal(game.used.size, 1, "the words stay after the match for the results");
    net.push("start", { k: "K1", match: 2 });
    game.used.add("PEAR").add("PLUM");
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 3, resume: 1, players: [ANN, BOB] });
    assert.deepEqual(sizes, [0, 0]);
  });

  it("solves follows Word Bomb's own rule", () => {
    assert.equal(solves("WALKING", "ING"), true);
    assert.equal(solves("WALKING", "LKI", "contains"), true);
    assert.equal(solves("WALKING", "WA", "starts"), true);
    assert.equal(solves("WALKING", "ING", "starts"), false);
    assert.equal(solves("WALKING", "ING", "ends"), true);
    assert.equal(solves("WALKING", "WA", "ends"), false);
    assert.equal(solves("WALKING", "ing"), false, "the word and the prompt are compared as they are");
    assert.equal(solves("ÇİÇEK", "Çİ", "starts"), true);
    assert.throws(() => solves("WALKING", "WA", "startsWith" as "starts"), isCode("INVALID", /^match is "contains", "starts" or "ends"/));
    assert.throws(() => solves("ABC", 1 as unknown as string), isCode("INVALID", /^prompt is a string$/));
    assert.throws(() => solves(undefined as unknown as string, "A"), isCode("INVALID", /^word is a string$/));
    assert.throws(() => solves(null as unknown as string, "A", "ends"), isCode("INVALID", /^word is a string$/));
  });
});

describe("views a game touches", () => {
  it("compares a view at every update until the game touches it, then only after a touch, a new object or a loss", async (t) => {
    const { net, open, errors } = await setup(t);
    const game = open({ started: true, match: 1 });
    const [a, b] = [ANN.s, BOB.s];
    const sent = () => {
      t.mock.timers.tick(300);
      const sids = net.frames("view").flatMap((f) => Object.keys(f.v as object));
      net.clear();
      return sids.sort();
    };
    game.view(a).n = 1;
    game.view(b).n = 1;
    assert.deepEqual(sent(), [a, b].sort());
    game.view(a).n = 2;
    game.touch(a);
    game.view(b).n = 2;
    assert.deepEqual(sent(), [a, b].sort());
    game.view(a).n = 3;
    game.view(b).n = 3;
    assert.deepEqual(sent(), [b]);
    game.touch(a);
    assert.deepEqual(sent(), [a]);
    game.touch(a);
    assert.deepEqual(sent(), [], "nothing changed");
    game.view(a, { n: 4 });
    assert.deepEqual(sent(), [a]);
    game.view(a).n = 5;
    net.push("drop", { k: "K1", kind: "view", s: a, reason: "resync" });
    assert.deepEqual(sent(), [a]);
    assert.throws(() => game.touch("nobody"), isCode("NOT_FOUND", /^no player/));
    assert.deepEqual(errors, []);
  });
});

describe("late join", () => {
  it("says lj: 0 in the hello when bot.mode turns late join off, and opens games with the room's setting", async (t) => {
    const { net, games, link } = host(t);
    const opened: HostedGame[] = [];
    games.define({ client: "client", lateJoin: false }, (game) => {
      opened.push(game);
    });
    net.open();
    await settle();
    assert.deepEqual(net.frames("hello"), [{ client: HASH, resume: true, lj: 0 }]);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB], lj: 0 });
    assert.equal(opened[0]?.lateJoin, false);
    assert.deepEqual(net.frames("late"), [], "the room already has it off");
    const bad = new HostedGames({ link, failed: () => {}, publish: async () => HASH, watch: () => () => {} });
    assert.throws(() => bad.define({ client: "client", lateJoin: "no" as never }, () => {}), isCode("INVALID", /^lateJoin is true or false$/));
  });

  it("leaves lj out of the hello by default, so games open with late join on", async (t) => {
    const { net, open } = await setup(t);
    assert.equal(open().lateJoin, true);
    assert.deepEqual(net.frames("late"), []);
  });

  it("game.lateJoin tells the room once per change, and again after a reconnect when the room missed it", async (t) => {
    const { net, open, errors } = await setup(t);
    const game = open({ started: true, match: 1 });
    game.lateJoin = false;
    game.lateJoin = false;
    assert.equal(game.lateJoin, false);
    assert.deepEqual(net.frames("late"), [{ k: "K1", on: false }]);
    assert.throws(() => {
      game.lateJoin = 1 as unknown as boolean;
    }, isCode("INVALID", /^lateJoin is true or false$/));
    net.drop(1006);
    game.lateJoin = true;
    t.mock.timers.tick(1000);
    net.clear();
    net.open();
    await settle();
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB], lj: 0 });
    assert.deepEqual(net.frames("late"), [{ k: "K1", on: true }]);
    net.clear();
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB] });
    assert.deepEqual(net.frames("late"), [], "the room has it as the game does");
    await settle();
    assert.deepEqual(errors, []);
  });

  it("says nothing when the room closed before a change or the details reached it", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open({ started: true });
    net.reply = () => ({ ok: false, reason: "room" });
    game.on("stop", () => (game.lateJoin = false));
    game.details = [{ label: "Rounds", value: 1 }];
    const ending = game.end({ ranking: ["s1"] });
    net.push("stop", { k: "K1" });
    net.push("close", { k: "K1" });
    await assert.rejects(ending, { code: "NOT_IN_ROOM", message: "game K1 is closed" });
    assert.deepEqual(errors, []);
  });

  it("tells the room again when a change got no answer, but only the newest", async (t) => {
    const { net, errors, open } = await setup(t);
    const game = open();
    const reply = net.reply;
    net.reply = () => null;
    game.lateJoin = false;
    game.lateJoin = true;
    game.lateJoin = false;
    t.mock.timers.tick(8000);
    await settle();
    net.reply = reply;
    t.mock.timers.tick(20_000);
    await settle();
    assert.deepEqual(net.frames("late").map((f) => f.on), [false, true, false, false]);
    assert.equal(errors.length, 1);
  });

  it("reports a refused change", async (t) => {
    const { net, open, errors } = await setup(t);
    net.reply = (t) => (t === "late" ? { ok: false, reason: "invalid" } : { ok: true });
    open().lateJoin = false;
    await settle();
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /lateJoin/);
  });
});

describe("match details", () => {
  const level = (value: string) => [{ label: { en: "Level reached", fr: "Niveau atteint" }, value }];

  it("tells the room each time, again after a reconnect, and starts every match with none", async (t) => {
    const { net, open, errors } = await setup(t);
    const game = open({ started: true, match: 1 });
    game.details = level("1-2");
    const told = [{ k: "K1", d: [{ l: { en: "Level reached", fr: "Niveau atteint" }, v: "1-2" }] }];
    assert.deepEqual(net.frames("details"), told);
    assert.throws(() => {
      game.details = [{ label: "Level", value: "x".repeat(33) }];
    }, isCode("INVALID", /^details\[0\]\.value /));
    net.clear();
    await reconnect(t, net);
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [ANN, BOB] });
    assert.deepEqual(net.frames("details"), told);
    net.push("stop", { k: "K1", match: 1 });
    net.push("start", { k: "K1", match: 2 });
    assert.deepEqual(game.details, []);
    await settle();
    assert.deepEqual(errors, []);
  });

  it("sends at most one list a second with the newest winning, and what still waits before the match ends", async (t) => {
    const { net, open } = await setup(t);
    const game = open({ started: true, match: 1 });
    const sent = () => net.frames("details").map((f) => (f as { d: { v: string }[] }).d[0]?.v);
    for (let i = 0; i < 30; i++) game.details = level(`1-${i}`);
    assert.deepEqual(sent(), ["1-0"]);
    t.mock.timers.tick(1000);
    assert.deepEqual(sent(), ["1-0", "1-29"]);
    game.details = level("2-1");
    void game.abort().catch(() => {});
    assert.deepEqual(sent(), ["1-0", "1-29", "2-1"]);
    game.details = level("2-2");
    net.push("stop", { k: "K1", match: 1 });
    net.push("start", { k: "K1", match: 2 });
    t.mock.timers.tick(5000);
    assert.equal(sent().length, 3, "a list from the last match went out in the next one");
  });

  it("stays quiet on a game server that doesn't know them", async (t) => {
    const { net, open, errors } = await setup(t, { limits: { details: 0 } });
    open({ started: true, match: 1 }).details = level("1-1");
    await settle();
    assert.deepEqual(net.frames("details"), []);
    assert.deepEqual(errors, []);
  });
});
