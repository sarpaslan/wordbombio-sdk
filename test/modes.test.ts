import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { HostedGames, type HostedGame, type HostedGameEvents } from "../src/modes.js";
import { FakeRealtime, fakeSession } from "./fakes.js";

const ANN = { s: "s1", u: "u1", n: "Ann", l: "en-US" };
const BOB = { s: "s2", u: "u2", n: "Bob", l: "tr-TR", sp: 1 };
const CEM = { s: "s3", u: "u3", n: "Cem", l: "en-US" };
const PAD = "x".repeat(100);

function setup(t: TestContext, syncMs?: number) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const session = fakeSession();
  const rt = new FakeRealtime(session);
  const errors: unknown[] = [];
  const games = new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e) });
  const opened: HostedGame[] = [];
  games.define({ kit: "dungeon", syncMs }, (game) => {
    opened.push(game);
  });
  const open = (frame: Record<string, unknown> = {}): HostedGame => {
    games.receive("am:open", { k: "K1", locale: "en-US", started: 0, players: [ANN, BOB], ...frame });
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

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("bot.mode", () => {
  it("sends am:ready with the kit on define and on every reconnect", (t) => {
    const { rt, games, session } = setup(t);
    assert.deepEqual(rt.frames("am:ready"), [{ kit: "dungeon", v: 1 }]);
    games.up();
    assert.equal(rt.frames("am:ready").length, 2);
    session.capabilities = { ...session.capabilities, mode: false };
    games.up();
    assert.equal(rt.frames("am:ready").length, 2);
  });

  it("reports a refused am:ready", async (t) => {
    const { rt, games, errors } = setup(t);
    rt.reply = () => ({ ok: false, reason: "denied" });
    games.up();
    await settle();
    assert.equal(errors.length, 1);
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "FORBIDDEN");
  });

  it("checks the definition", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession();
    const games = new HostedGames({ realtime: new FakeRealtime(session), session, failed: () => {} });
    assert.throws(() => games.define({ kit: "Dungeon!" }, () => {}), { code: "INVALID" });
    assert.throws(() => games.define({ kit: "dungeon", syncMs: 20 }, () => {}), { code: "INVALID" });
    games.define({ kit: "dungeon" }, () => {});
    assert.throws(() => games.define({ kit: "dungeon" }, () => {}), { code: "INVALID" });
    const offline = new HostedGames({ realtime: null, session, failed: () => {} });
    assert.throws(() => offline.define({ kit: "dungeon" }, () => {}), { code: "REALTIME_DOWN" });
  });

  it("warns when Game mode is off", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const session = fakeSession({ mode: false });
    const rt = new FakeRealtime(session);
    const errors: unknown[] = [];
    new HostedGames({ realtime: rt, session, failed: (e) => errors.push(e) }).define({ kit: "dungeon" }, () => {});
    assert.ok(errors[0] instanceof WordBombError && errors[0].code === "MODE_OFF");
    assert.deepEqual(rt.frames("am:ready"), []);
  });
});

describe("HostedGame", () => {
  it("opens once per room with its players", (t) => {
    const { opened, open } = setup(t);
    const game = open({ locale: "tr-TR", players: [ANN, { ...BOB, b: 1 }] });
    assert.equal(opened.length, 1);
    assert.equal(game.key, "K1");
    assert.equal(game.language, "tr-TR");
    assert.equal(game.started, false);
    assert.equal(game.resumed, false);
    assert.equal(game.isOpen, true);
    assert.deepEqual(game.players.get("s2"), { sid: "s2", userId: "u2", name: "Bob", language: "tr-TR", spectating: true, bot: true });
    assert.deepEqual(game.players.get("s1"), { sid: "s1", userId: "u1", name: "Ann", language: "en-US", spectating: false, bot: false });
  });

  it("tracks joins, changes, leaves, starts and stops", (t) => {
    const { games, open } = setup(t);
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

  it("maps inputs and submits", (t) => {
    const { games, open } = setup(t);
    const game = open();
    const inputs = record(game, "input");
    const submits = record(game, "submit");
    games.receive("am:in", { k: "K1", s: "s2", u: "u2", n: "dg-watch", d: { s: "s1" } });
    games.receive("am:in", { k: "K1", s: "s1", u: "u1", n: "submit", d: { w: "hello", rw: "HELLO", ok: 1, fo: 0, cat: ["animals", 3, {}] } });
    games.receive("am:in", { k: "K1", s: "nobody", u: "u9", n: "dg-skip" });
    assert.deepEqual(
      inputs.map((e) => [e.player.sid, e.name, e.data]),
      [
        ["s2", "dg-watch", { s: "s1" }],
        ["s1", "submit", { w: "hello", rw: "HELLO", ok: 1, fo: 0, cat: ["animals", 3, {}] }],
      ],
    );
    assert.equal(submits.length, 1);
    const { game: from, player, ...rest } = submits[0]!;
    assert.equal(from, game);
    assert.equal(player.sid, "s1");
    assert.deepEqual(rest, { word: "HELLO", typed: "hello", valid: true, folded: false, categories: ["animals", "3"] });
  });

  it("syncs the state on the cadence: full first, then one batch of patches per tick", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(49);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(1);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 1 } }]);
    rt.clear();
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    game.state.a = 3;
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["a"], 3], [["b"], { c: [1, 2] }]] }]);
    rt.clear();
    t.mock.timers.tick(200);
    assert.deepEqual(rt.sent, []);
    const b = game.state.b as { c: number[] };
    b.c[1] = 5;
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["b", "c", 1], 5]] }]);
    rt.clear();
    game.state = { pad: PAD, z: 1 };
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", p: [[["a"]], [["b"]], [["z"], 1]] }]);
    assert.throws(() => Reflect.set(game, "state", []), { code: "INVALID" });
  });

  it("uses the configured cadence", (t) => {
    const { rt, open } = setup(t, 100);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:state").length, 1);
  });

  it("flush sends right away", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    game.state.a = 1;
    game.flush();
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 1 } }]);
  });

  it("sends each view to its players and groups identical ones", (t) => {
    const { rt, games, open } = setup(t);
    const game = open();
    games.receive("am:join", { k: "K1", p: CEM });
    game.view("s1", { pad: PAD, seats: { s3: { w: "AB" } } });
    game.view("s2", { pad: PAD, seats: { s3: { w: "AB" } } });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: ["s1", "s2"], f: { pad: PAD, seats: { s3: { w: "AB" } } } }]);
    rt.clear();
    const seats = (sid: string) => game.view(sid).seats as Record<string, { w: string }>;
    seats("s1").s3!.w = "ABC";
    seats("s2").s3!.w = "ABC";
    game.view("s3", { pad: PAD, x: 1 });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:view"), [
      { k: "K1", s: "s3", f: { pad: PAD, x: 1 } },
      { k: "K1", s: ["s1", "s2"], p: [[["seats", "s3", "w"], "ABC"]] },
    ]);
    rt.clear();
    game.view("s3", { pad: PAD, x: 2 });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: "s3", p: [[["x"], 2]] }]);
  });

  it("sends a view to at most 32 players per frame", (t) => {
    const { rt, games, open } = setup(t);
    const game = open({ players: [] });
    for (let i = 0; i < 40; i++) {
      games.receive("am:join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`).watching = "p0";
    }
    t.mock.timers.tick(50);
    const frames = rt.frames("am:view");
    assert.deepEqual(
      frames.map((f) => (Array.isArray(f.s) ? f.s.length : 1)),
      [32, 8],
    );
  });

  it("sends the whole object when a patch would be bigger than it", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    game.state.a = 1;
    t.mock.timers.tick(50);
    game.state.a = 2;
    game.state.b = { c: [1, 2] };
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [
      { k: "K1", f: { a: 1 } },
      { k: "K1", f: { a: 2, b: { c: [1, 2] } } },
    ]);
  });

  it("sends the whole object when a patch would have more than 512 operations", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    const big: Record<string, number> = {};
    for (let i = 0; i < 600; i++) big[`k${i}`] = 0;
    game.state.pad = Array.from({ length: 20 }, () => "y".repeat(2000));
    game.state.big = big;
    t.mock.timers.tick(50);
    rt.clear();
    for (let i = 0; i < 512; i++) big[`k${i}`] = 1;
    t.mock.timers.tick(50);
    const patched = rt.frames("am:state")[0];
    assert.ok(Array.isArray(patched?.p) && patched.p.length === 512);
    rt.clear();
    t.mock.timers.tick(1000);
    for (let i = 0; i < 513; i++) big[`k${i}`] = 2;
    t.mock.timers.tick(50);
    const full = rt.frames("am:state")[0];
    assert.equal(full?.p, undefined);
    assert.deepEqual(full?.f, game.state);
  });

  it("sends the whole state again after the server drops an update", (t) => {
    const { rt, games, errors, open } = setup(t);
    const game = open();
    game.state.pad = PAD;
    game.state.a = 1;
    t.mock.timers.tick(50);
    game.state.a = 2;
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state")[1], { k: "K1", p: [[["a"], 2]] });
    rt.clear();
    games.receive("am:drop", { k: "K1", reason: "shape" });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 2 } }]);
    assert.ok(errors.some((e) => e instanceof WordBombError && e.code === "INVALID" && /dropped a state update \(shape\)/.test(e.message)));
    rt.clear();
    games.receive("am:drop", { k: "K1", reason: "rate" });
    t.mock.timers.tick(200);
    assert.deepEqual(rt.frames("am:state"), []);
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { pad: PAD, a: 2 } }]);
    assert.ok(errors.some((e) => e instanceof WordBombError && e.code === "RATE_LIMITED"));
    rt.clear();
    t.mock.timers.tick(3000);
    games.receive("am:drop", { k: "K1", reason: "filter" });
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:state").length, 1);
  });

  it("sends a dropped view whole again to its players", (t) => {
    const { rt, games, open } = setup(t);
    const game = open();
    game.view("s1", { pad: PAD, w: "A" });
    game.view("s2", { pad: PAD, w: "A" });
    t.mock.timers.tick(50);
    rt.clear();
    games.receive("am:drop", { k: "K1", s: ["s1", "s2"], reason: "bytes" });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: ["s1", "s2"], f: { pad: PAD, w: "A" } }]);
    assert.deepEqual(rt.frames("am:state"), []);
    rt.clear();
    t.mock.timers.tick(2000);
    games.receive("am:drop", { k: "K1", s: "s2", reason: "filter" });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: "s2", f: { pad: PAD, w: "A" } }]);
  });

  it("never sends a frame over 64 KB", (t) => {
    const { rt, errors, open } = setup(t);
    const game = open();
    const parts: string[] = [];
    for (let i = 0; i < 32; i++) parts.push("z".repeat(2040));
    game.state.parts = parts;
    const room = 65536 - Buffer.byteLength(JSON.stringify(game.state)) - 1;
    game.state.tail = "z".repeat(room - '"tail":"",'.length);
    assert.ok(Buffer.byteLength(JSON.stringify(game.state)) <= 65536);
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), []);
    assert.match(String(errors[0]), /frame of \d+ bytes, the limit is 65536/);
    game.state.tail = "";
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:state").length, 1);
  });

  it("refuses text the server would reject", (t) => {
    const { rt, errors, open } = setup(t);
    const game = open();
    game.state.line = "one\ntwo";
    t.mock.timers.tick(50);
    game.state.line = "\ud800";
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), []);
    assert.match(String(errors[0]), /state\.line has a control character/);
    assert.match(String(errors[1]), /state\.line has a lone surrogate/);
    assert.throws(() => game.emit("dg-hit", { w: "a\tb" }), { code: "INVALID" });
  });

  it("end flushes the state and asks the server to end", async (t) => {
    const { rt, open } = setup(t);
    const game = open();
    game.state.over = true;
    await game.end(["s2", "s1"]);
    assert.deepEqual(
      rt.sent.map((f) => f.e),
      ["am:ready", "am:state", "am:end"],
    );
    assert.deepEqual(rt.frames("am:end"), [{ k: "K1", r: ["s2", "s1"] }]);
    await game.end([]);
    assert.deepEqual(rt.frames("am:end")[1], { k: "K1", r: [] });
    rt.reply = () => ({ ok: false, reason: "limited" });
    await assert.rejects(game.end(["s1"]), { code: "RATE_LIMITED" });
    await assert.rejects(game.end(["s1", "s1"]), { code: "INVALID" });
    await assert.rejects(game.end(Array.from({ length: 65 }, (_, i) => `p${i}`)), { code: "INVALID" });
  });

  it("emits one-shot events to everyone or to some players", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    assert.equal(game.emit("dg-hit", { s: "s1", d: 4 }), true);
    assert.equal(game.emit("dg-roar"), true);
    game.emit("correct", { id: "s1", word: "ANT" }, { to: "s1" });
    game.emit("wrong", { id: "s2", word: "XQ", result: 5 }, { to: new Set(["s1", "s2"]) });
    assert.equal(game.emit("dg-det", {}, { to: [] }), false);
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

  it("holds one-shot events to 40 a second", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    let sent = 0;
    for (let i = 0; i < 45; i++) if (game.emit("dg-hit", { i })) sent++;
    assert.equal(sent, 40);
    t.mock.timers.tick(1000);
    assert.equal(game.emit("dg-hit"), true);
    assert.equal(rt.frames("am:event").length, 41);
  });

  it("charges events to the room's 96 KB a second with state and views", (t) => {
    const { rt, open } = setup(t);
    const game = open();
    game.state.parts = Array.from({ length: 25 }, () => "s".repeat(2000));
    t.mock.timers.tick(50);
    const stateBytes = Buffer.byteLength(JSON.stringify({ e: "am:state", d: rt.frames("am:state")[0] }));
    const data = { blob: Array.from({ length: 4 }, () => "e".repeat(2000)) };
    const eventBytes = Buffer.byteLength(JSON.stringify({ e: "am:event", d: { k: "K1", n: "dg-hit", d: data } }));
    let sent = 0;
    while (game.emit("dg-hit", data)) sent++;
    assert.equal(sent, Math.floor((96 * 1024 - stateBytes) / eventBytes));
    assert.ok(sent < 40);
    game.state.more = Array.from({ length: 5 }, () => "m".repeat(2000));
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:state").length, 1);
    t.mock.timers.tick(1000);
    assert.equal(rt.frames("am:state").length, 2);
    assert.equal(game.emit("dg-hit", data), true);
  });

  it("holds state and view frames to 30 a second per room", (t) => {
    const { rt, games, open } = setup(t);
    const game = open({ players: [] });
    for (let i = 0; i < 40; i++) {
      games.receive("am:join", { k: "K1", p: { s: `p${i}`, u: `u${i}`, n: `P${i}`, l: "en-US" } });
      game.view(`p${i}`).n = i;
    }
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:state").length, 1);
    assert.equal(rt.frames("am:view").length, 29);
    t.mock.timers.tick(950);
    assert.equal(rt.frames("am:view").length, 29);
    t.mock.timers.tick(50);
    assert.equal(rt.frames("am:view").length, 40);
    const targets = new Set(rt.frames("am:view").map((f) => f.s));
    assert.equal(targets.size, 40);
  });

  it("reports a state over the shape limits once and sends it once it fits", (t) => {
    const { rt, errors, open } = setup(t);
    const game = open();
    game.state.list = Array(300).fill(0);
    t.mock.timers.tick(100);
    assert.deepEqual(rt.frames("am:state"), []);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /state\.list has 300 items/);
    game.state.list = [0, 1];
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { list: [0, 1] } }]);
  });

  it("keeps a game across a reconnect and sends everything again", (t) => {
    const { rt, games, opened, open } = setup(t);
    const game = open();
    game.state.a = 1;
    game.view("s1").v = 1;
    t.mock.timers.tick(50);
    const leaves = record(game, "leave");
    const joins = record(game, "join");
    const starts = record(game, "start");
    games.down();
    rt.connected = false;
    game.state.a = 2;
    t.mock.timers.tick(50);
    assert.equal(game.emit("dg-hit"), false);
    rt.connected = true;
    rt.clear();
    games.up();
    assert.deepEqual(rt.frames("am:ready"), [{ kit: "dungeon", v: 1 }]);
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), []);
    games.receive("am:open", { k: "K1", locale: "en-US", started: 1, resume: 1, players: [ANN, CEM], state: { stale: true }, views: { s1: { v: 0 } } });
    assert.equal(opened.length, 1);
    assert.deepEqual(leaves.map((e) => e.player.sid), ["s2"]);
    assert.deepEqual(joins.map((e) => e.player.sid), ["s3"]);
    assert.equal(starts.length, 1);
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { a: 2 } }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: "s1", f: { v: 1 } }]);
    t.mock.timers.tick(10000);
    assert.equal(game.isOpen, true);
  });

  it("resumes a room from the cached state in a new process", (t) => {
    const { rt, open } = setup(t);
    const game = open({ resume: 1, started: 1, state: { dg: { lv: 3 } }, views: { s1: { seats: {} }, ghost: { x: 1 } } });
    assert.equal(game.resumed, true);
    assert.equal(game.started, true);
    assert.deepEqual(game.state, { dg: { lv: 3 } });
    assert.deepEqual(game.view("s1"), { seats: {} });
    t.mock.timers.tick(50);
    assert.deepEqual(rt.frames("am:state"), [{ k: "K1", f: { dg: { lv: 3 } } }]);
    assert.deepEqual(rt.frames("am:view"), [{ k: "K1", s: "s1", f: { seats: {} } }]);
  });

  it("closes on am:close and stops syncing", async (t) => {
    const { rt, games, opened, open } = setup(t);
    const game = open();
    const closes = record(game, "close");
    t.mock.timers.tick(50);
    rt.clear();
    games.receive("am:close", { k: "K1" });
    assert.deepEqual(closes.map((e) => e.reason), ["closed"]);
    assert.equal(game.isOpen, false);
    assert.deepEqual(games.all, []);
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

  it("drops a room the server doesn't announce again after a reconnect", (t) => {
    const { games, open } = setup(t);
    const game = open();
    const closes = record(game, "close");
    games.down();
    games.up();
    t.mock.timers.tick(9999);
    assert.equal(game.isOpen, true);
    t.mock.timers.tick(1);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
  });

  it("closes every room when the connection stays down past the grace", (t) => {
    const { games, open } = setup(t);
    const game = open();
    const closes = record(game, "close");
    games.down();
    t.mock.timers.tick(60000);
    assert.deepEqual(closes.map((e) => e.reason), ["lost"]);
    assert.deepEqual(games.all, []);
  });

  it("replaces a game when the room opens again without resume", (t) => {
    const { opened, open } = setup(t);
    const first = open();
    const closes = record(first, "close");
    const second = open();
    assert.notEqual(first, second);
    assert.equal(opened.length, 2);
    assert.deepEqual(closes.map((e) => e.reason), ["closed"]);
  });
});
