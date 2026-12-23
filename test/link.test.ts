import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { AppLink, type Hello } from "../src/link.js";
import { RestartNotice } from "../src/restart.js";
import { Session } from "../src/session.js";
import { resolveTarget } from "../src/targets.js";
import { FakeNet, fakeSession, LIMITS, toggle } from "./fakes.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const codes = (errors: unknown[]) => errors.map((e) => (e instanceof WordBombError ? e.code : "?"));

function setup(t: TestContext, mode = true) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  const session = fakeSession({ mode });
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session, cid: "bot.t1", failed: (e) => errors.push(e) });
  const frames: Array<Record<string, unknown>> = [];
  let readies = 0;
  let downs = 0;
  let closes = 0;
  link.on("down", () => downs++);
  link.on("closed", () => closes++);
  link.on("frame", (frame) => frames.push(frame));
  link.on("ready", () => readies++);
  return { net, session, link, errors, frames, readies: () => readies, downs: () => downs, closes: () => closes };
}

describe("login", () => {
  it("leaves the server's 2 seconds between logins, its own and those of a process that just stopped", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let last = Date.now() - 500;
    const answers: number[] = [];
    t.mock.method(globalThis, "fetch", async () => {
      const early = Date.now() - last < 2000;
      if (!early) last = Date.now();
      answers.push(early ? 429 : 200);
      return Response.json(early ? { error: "Too many login attempts" } : { token: "a.e30.c" }, { status: answers.at(-1) });
    });
    const session = new Session(resolveTarget("local"), "wbb_12345678901234567_abcdefghijklmnopqrstuvwxyz", () => {}, () => {});
    t.after(() => session.close());
    const login = async () => {
      let done = false;
      const refreshed = session.refresh().finally(() => (done = true));
      refreshed.catch(() => {});
      for (let i = 0; i < 50 && !done; i++) {
        await settle();
        if (!done) t.mock.timers.tick(100);
      }
      await refreshed;
    };
    await login();
    await login();
    assert.deepEqual(answers, [429, 200, 200]);
  });
});

describe("app link", () => {
  it("opens one connection to the game server's app route once a feature uses it", (t) => {
    const { net, link, session } = setup(t);
    link.connect();
    assert.equal(net.sockets.length, 0, "nothing uses it yet");
    session.token = "a.b.c";
    link.use("bot.mode hosts games");
    link.use("bot.prompts feeds rooms");
    link.connect();
    assert.equal(net.sockets.length, 1);
    assert.equal(net.socket.url, "ws://localhost:2567/app?token=a.b.c&cid=bot.t1");
  });

  it("waits for Game mode before connecting, and says so", (t) => {
    const { net, link, session, errors } = setup(t, false);
    link.use("bot.prompts feeds rooms");
    assert.equal(net.sockets.length, 0);
    assert.deepEqual(codes(errors), ["MODE_OFF"]);
    assert.match(String(errors[0]), /bot\.prompts feeds rooms once Game mode is on/);
    session.capabilities = { ...session.capabilities, mode: true };
    link.connect();
    assert.equal(net.sockets.length, 1);
  });

  it("says hello on open, then the language, and takes the limits and the clock from the reply", async (t) => {
    const { net, link, readies, errors } = setup(t);
    link.language({ letters: "AB" });
    link.use("bot.mode hosts games");
    net.reply = (type) => (type === "hello" ? { ok: true, rooms: 2, limits: { ...LIMITS, extra: 1 }, now: Date.now() + 2500 } : { ok: true });
    net.open();
    assert.deepEqual(
      net.sent.map((f) => [f.e, f.d]),
      [
        ["hello", {}],
        ["lang", { letters: "AB" }],
      ],
    );
    await settle();
    assert.equal(readies(), 1);
    assert.deepEqual(link.limits, LIMITS);
    assert.equal(link.now(), Date.now() + 2500);
    assert.deepEqual(errors, []);
  });

  it("holds hello while the greeting isn't ready and says it again when asked", (t) => {
    const { net, link } = setup(t);
    let greeting: Hello | null = null;
    link.greet(() => greeting);
    link.use("bot.mode hosts games");
    link.hello();
    net.open();
    assert.deepEqual(net.frames("hello"), []);
    greeting = { client: "a".repeat(32), resume: true };
    link.hello();
    greeting = { client: "b".repeat(32) };
    link.hello();
    assert.deepEqual(net.frames("hello"), [{ client: "a".repeat(32), resume: true }, { client: "b".repeat(32) }]);
  });

  it("paces hellos under 10 a minute and says the latest greeting when one is allowed", async (t) => {
    const { net, link } = setup(t);
    let n = 0;
    link.greet(() => ({ client: String(n).padStart(32, "0") }));
    link.use("bot.mode hosts games");
    net.open();
    for (n = 1; n < 12; n++) link.hello();
    await settle();
    assert.equal(net.frames("hello").length, 10);
    t.mock.timers.tick(60_999);
    assert.equal(net.frames("hello").length, 10);
    t.mock.timers.tick(1);
    assert.equal(net.frames("hello").length, 11);
    assert.equal(net.frames("hello")[10]?.client, "12".padStart(32, "0"));
  });

  it("says hello and the language again when the game server gave no answer, saying so once", async (t) => {
    const { net, link, errors, readies } = setup(t);
    link.language({ letters: "AB" });
    link.use("bot.mode hosts games");
    const reply = net.reply;
    net.reply = () => null;
    net.open();
    for (let i = 0; i < 3; i++) {
      t.mock.timers.tick(8000);
      await settle();
      t.mock.timers.tick(5000);
    }
    assert.deepEqual(codes(errors), ["TIMEOUT"]);
    net.reply = reply;
    t.mock.timers.tick(8000);
    await settle();
    t.mock.timers.tick(5000);
    await settle();
    assert.equal(readies(), 1);
    assert.equal(net.sockets.length, 1);
    const said = net.sent.length;
    t.mock.timers.tick(14_000);
    await settle();
    assert.equal(net.sent.length, said);
  });

  it("reports refused hellos, refused languages and replies without limits", async (t) => {
    const { net, link, errors, readies } = setup(t);
    link.language({ letters: "AB" });
    link.use("bot.mode hosts games");
    net.reply = (type) => (type === "hello" ? { ok: true, now: Date.now() } : { ok: false, reason: "invalid" });
    net.open();
    await settle();
    assert.deepEqual(codes(errors), ["INVALID", "INVALID"]);
    assert.match(String(errors[0]), /no limits/);
    assert.match(String(errors[1]), /lang/);
    assert.equal(readies(), 0);
    assert.equal(link.limits, null);
  });

  for (const key of ["seatFrames", "controlBytes"] as const) {
    it(`refuses a hello reply missing any limit, ${key} included`, async (t) => {
      const { net, link, errors, readies } = setup(t);
      link.use("bot.mode hosts games");
      const rest: Record<string, number> = { ...LIMITS };
      delete rest[key];
      net.reply = (type) => (type === "hello" ? { ok: true, limits: rest, now: Date.now() } : { ok: true });
      net.open();
      await settle();
      assert.deepEqual(codes(errors), ["INVALID"]);
      assert.match(String(errors[0]), /no limits/);
      assert.equal(readies(), 0);
      assert.equal(link.limits, null);
    });
  }

  it("takes the application's egress share from share messages, ignores malformed ones and goes back to the hello's on reconnect", async (t) => {
    const { net, link, frames } = setup(t);
    net.limits = { ...LIMITS, appSends: 10 };
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    const now = Date.now();
    assert.equal(link.budget.fits(0, now, 0, 9), false, "80% of 10 sends");
    for (const bad of [{ sends: "100", bytes: 1_000_000 }, { sends: 100 }, { sends: -5, bytes: 1_000_000 }, { sends: 1.5, bytes: 1_000_000 }, { sends: 100, bytes: 0 }]) net.push("share", bad);
    assert.equal(link.budget.fits(0, now, 0, 9), false);
    net.push("share", { sends: 100, bytes: 1_000_000 });
    assert.equal(link.budget.fits(0, now, 0, 80), true);
    assert.equal(link.budget.fits(0, now, 0, 81), false);
    link.budget.take(0, now, 100, 50);
    net.push("share", { sends: 50, bytes: 1_000_000 });
    assert.equal(link.budget.fits(0, now, 0, 1), false, "what went out still counts under the new share");
    assert.deepEqual(frames.filter((f) => f.t === "share"), []);
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    t.mock.timers.tick(1100);
    assert.equal(link.budget.fits(0, Date.now(), 0, 8), true);
    assert.equal(link.budget.fits(0, Date.now(), 0, 9), false, "the hello's share again");
  });

  it("hands on a planned restart from restart frames and the hello reply, and nothing from a reply without one", async (t) => {
    const { net, link, frames } = setup(t);
    const heard: Array<{ at: number; was: number; asked: number | null }> = [];
    link.on("restart", (restart) => heard.push(restart));
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    assert.deepEqual(heard, [], "an older game server's reply");
    for (const at of [2_000_000, -1, "soon", 1.5]) net.push("restart", { at });
    net.push("restart", { at: 0, was: 2_000_000 });
    assert.deepEqual(frames.filter((f) => f.t === "restart"), []);
    net.reply = (t) => (t === "hello" ? { ok: true, rooms: 0, limits: net.limits, now: Date.now(), restart: 3_000_000 } : { ok: true });
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.deepEqual(heard, [
      { at: 2_000_000, was: 0, asked: null },
      { at: 0, was: 2_000_000, asked: null },
      { at: 3_000_000, was: 0, asked: 0 },
    ]);
  });

  it("keeps a planned restart heard after the hello went out when the reply says 0, read right behind it or told by a seated room", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    const heard: Array<number | "canceled"> = [];
    const link: AppLink = new AppLink({ session: fakeSession({ mode: true }), cid: "bot.t1", failed: () => {}, mark: (): number => restart.mark });
    const restart = new RestartNotice(() => link.now(), (at) => heard.push(at), () => heard.push("canceled"));
    link.on("restart", ({ at, was, asked }) => restart.heard(at, was, asked));
    let room = () => {};
    net.reply = (t) => {
      if (t !== "hello") return { ok: true };
      room();
      return { ok: true, rooms: 0, limits: net.limits, now: Date.now(), restart: 0 };
    };
    const first = 1_000_000 + 30 * 60_000;
    net.behind.push({ t: "restart", at: first });
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    assert.deepEqual(heard, [first], "the reply was written before the update was planned");
    net.push("restart", { at: 0, was: first });
    const second = first + 60_000;
    room = () => restart.heard(second);
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.deepEqual(heard, [first, "canceled", second]);
    room = () => {};
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.deepEqual(heard, [first, "canceled", second, "canceled"], "a reply of 0 with nothing new since the hello still cancels");
  });

  it("keeps a share told right behind the hello reply over the reply's own", async (t) => {
    const { net, link } = setup(t);
    net.limits = { ...LIMITS, appSends: 10 };
    net.behind.push({ t: "share", sends: 100, bytes: 1_000_000 });
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    assert.equal(link.budget.fits(0, Date.now(), 0, 80), true, "new limits, then the newer share");
    assert.equal(link.budget.fits(0, Date.now(), 0, 81), false);
    net.behind.push({ t: "share", sends: 50, bytes: 1_000_000 });
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    assert.equal(link.budget.fits(0, Date.now(), 0, 40), true, "the same limits, and the newer share");
    assert.equal(link.budget.fits(0, Date.now(), 0, 41), false);
  });

  it("paces every control frame under the application's control bytes, in order, instead of dropping it", async (t) => {
    const { net, link, errors } = setup(t);
    const controlBytes = 10_000;
    net.limits = { ...LIMITS, controlBytes };
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    net.clear();
    const pad = "x".repeat(2900);
    let late = 0;
    for (let i = 1; i <= 6; i++) link.queue(JSON.stringify({ t: "checked", k: "K1", i, ok: true, pad }), Date.now() + 5000, () => late++);
    const ending = link.request("end", { k: "K1", r: [] });
    assert.deepEqual(net.frames("checked").map((f) => f.i), [1, 2]);
    for (let i = 0; i < 40; i++) t.mock.timers.tick(100);
    assert.equal((await ending).ok, true);
    assert.deepEqual(net.sent.map((f) => (f.e === "checked" ? f.d.i : f.e)), [1, 2, 3, 4, 5, 6, "end"]);
    assert.equal(late, 0);
    for (const first of net.sent) {
      const used = net.sent.filter((f) => f.at >= first.at && f.at - first.at < 1000).reduce((sum, f) => sum + f.bytes, 0);
      assert.ok(used <= controlBytes, `${used} control bytes in a second`);
    }
    assert.deepEqual(errors, []);
  });

  it("hands every server frame but replies to its listeners", async (t) => {
    const { net, link, frames } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    net.push("need", { k: "K1", n: 3, languages: ["en-US"] });
    net.socket.push({ t: "re", id: 99, ok: true });
    net.socket.push({ k: "K1" });
    assert.deepEqual(frames, [{ t: "need", k: "K1", n: 3, languages: ["en-US"] }]);
  });

  it("answers requests by id, and fails them when the link drops or is down", async (t) => {
    const { net, link } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    net.reply = (type, d) => (type === "end" ? { ok: d.k === "K1" } : { ok: true });
    assert.equal((await link.request("end", { k: "K1", r: [] })).ok, true);
    assert.equal((await link.request("end", { k: "K2", r: [] })).ok, false);
    assert.deepEqual(net.frames("end"), [
      { k: "K1", r: [] },
      { k: "K2", r: [] },
    ]);
    net.reply = () => null;
    const pending = link.request("end", { k: "K1", r: [] });
    net.drop(1006);
    await assert.rejects(pending, { code: "GAME_SERVER_DOWN" });
    await assert.rejects(link.request("end", { k: "K1", r: [] }), { code: "GAME_SERVER_DOWN" });
  });

  it("times a request out after 8 seconds", async (t) => {
    const { net, link } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    net.reply = () => null;
    const pending = link.request("end", { k: "K1", r: [] });
    t.mock.timers.tick(8000);
    await assert.rejects(pending, { code: "TIMEOUT" });
  });

  it("charges every frame it sends and paces queued frames under the application's budget", async (t) => {
    const { net, link } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    for (let i = 0; i < 319; i++) link.send("e K1 tick\n");
    assert.equal(link.budget.fits(0, Date.now()), true);
    link.send("e K1 tick\n");
    assert.equal(link.budget.fits(0, Date.now()), false, "320 frames fill 80% of 400");
    let late = 0;
    link.queue('{"t":"checked","k":"K1","i":1,"ok":true}', Date.now() + 2000, () => late++);
    assert.deepEqual(net.frames("checked"), []);
    t.mock.timers.tick(1100);
    assert.deepEqual(net.frames("checked"), [{ k: "K1", i: 1, ok: true }]);
    for (let i = 0; i < 319; i++) link.send("e K1 tick\n");
    link.queue('{"t":"checked","k":"K1","i":2,"ok":true}', Date.now() + 500, () => late++);
    assert.equal(late, 1);
    assert.equal(net.frames("checked").length, 1);
  });

  it("gets the end of a match out while the games fill the application's frame budget", async (t) => {
    const { net, link } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    const busy = setInterval(() => {
      while (link.budget.fits(60, Date.now())) link.send("e K1 tick\n");
    }, 1);
    t.mock.timers.tick(2000);
    link.request("end", { k: "K1", r: [] }).catch(() => {});
    for (let i = 0; i < 1200; i++) t.mock.timers.tick(1);
    clearInterval(busy);
    assert.equal(net.frames("end").length, 1);
  });

  it("gives up on a connection that never opens and tries another", (t) => {
    const { net, link } = setup(t);
    link.use("bot.mode hosts games");
    t.mock.timers.tick(15_000);
    t.mock.timers.tick(1000);
    assert.equal(net.sockets.length, 2);
  });

  it("reconnects with backoff from 1 to 30 seconds, resetting it once the hello reply arrives", async (t) => {
    const { net, link, downs } = setup(t);
    link.use("bot.mode hosts games");
    const retriesAfter = (wait: number) => {
      const count = net.sockets.length;
      t.mock.timers.tick(wait - 1);
      assert.equal(net.sockets.length, count);
      t.mock.timers.tick(1);
      assert.equal(net.sockets.length, count + 1);
    };
    for (const wait of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      net.drop(1006);
      retriesAfter(wait);
    }
    assert.equal(downs(), 7);
    net.open();
    net.drop(1006);
    retriesAfter(30000);
    net.open();
    await settle();
    net.drop(1006);
    retriesAfter(1000);
  });

  it("refreshes the token after 4401 before connecting again", async (t) => {
    const { net, link, session, downs } = setup(t);
    let refreshed = 0;
    session.refresh = async () => {
      refreshed++;
      session.token = "fresh";
    };
    link.use("bot.mode hosts games");
    net.open();
    net.drop(4401);
    assert.equal(downs(), 1);
    t.mock.timers.tick(999);
    assert.equal(refreshed, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(refreshed, 1);
    assert.equal(net.sockets.length, 2);
    assert.equal(net.socket.url, "ws://localhost:2567/app?token=fresh&cid=bot.t1");
  });

  it("waits a minute after 4429 and 4503, warning about bots being off once until it's back", async (t) => {
    const { net, link, downs, errors } = setup(t);
    link.use("bot.mode hosts games");
    const accept = net.reply;
    net.reply = () => null;
    net.open();
    for (const code of [4429, 4503, 4503]) {
      net.drop(code);
      const count = net.sockets.length;
      t.mock.timers.tick(59_999);
      assert.equal(net.sockets.length, count);
      t.mock.timers.tick(1);
      assert.equal(net.sockets.length, count + 1);
      net.open();
      await settle();
    }
    assert.equal(downs(), 3);
    assert.deepEqual(codes(errors), ["RATE_LIMITED", "BOTS_DISABLED"]);
    assert.deepEqual(
      errors.map((e) => (e instanceof WordBombError ? [e.status, e.retryAfterMs] : [])),
      [
        [4429, 60_000],
        [4503, 60_000],
      ],
    );
    net.reply = accept;
    net.drop(1006);
    t.mock.timers.tick(30_000);
    net.open();
    await settle();
    net.drop(4503);
    assert.deepEqual(codes(errors), ["RATE_LIMITED", "BOTS_DISABLED", "BOTS_DISABLED"]);
  });

  it("takes the link back a minute after another process took it over (4001), with REPLACED each time", (t) => {
    const { net, link, errors, downs, closes } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    for (const round of [1, 2]) {
      net.drop(4001);
      assert.equal(downs(), round);
      assert.equal(closes(), 0, "it never closes for good, so a stray second process can't stop hosting forever");
      const count = net.sockets.length;
      t.mock.timers.tick(59_999);
      assert.equal(net.sockets.length, count);
      t.mock.timers.tick(1);
      assert.equal(net.sockets.length, count + 1);
      net.open();
    }
    assert.deepEqual(codes(errors), ["REPLACED", "REPLACED"]);
    assert.deepEqual(
      errors.map((e) => (e instanceof WordBombError ? [e.status, e.retryAfterMs] : [])),
      [
        [4001, 60_000],
        [4001, 60_000],
      ],
    );
  });

  it("waits a minute at a time while another process runs on the key (4409), saying ALREADY_RUNNING once until it gets in", async (t) => {
    const { net, link, errors, downs, closes } = setup(t);
    link.use("bot.mode hosts games");
    const accept = net.reply;
    net.reply = () => null;
    for (const round of [1, 2]) {
      net.open();
      await settle();
      net.drop(4409);
      assert.equal(downs(), round);
      assert.equal(closes(), 0);
      const count = net.sockets.length;
      t.mock.timers.tick(59_999);
      assert.equal(net.sockets.length, count);
      t.mock.timers.tick(1);
      assert.equal(net.sockets.length, count + 1);
    }
    assert.deepEqual(codes(errors), ["ALREADY_RUNNING"]);
    assert.deepEqual(
      errors.map((e) => (e instanceof WordBombError ? [e.status, e.retryAfterMs] : [])),
      [[4409, 60_000]],
    );
    net.reply = accept;
    net.open();
    await settle();
    net.drop(4409);
    assert.deepEqual(codes(errors), ["ALREADY_RUNNING", "ALREADY_RUNNING"]);
  });

  it("stops with FORBIDDEN when the server refuses the link (4403), and tries again once the toggles change", async (t) => {
    const { net, link, errors, downs, session } = setup(t);
    let refreshed = 0;
    session.refresh = async () => {
      refreshed++;
    };
    link.use("bot.mode hosts games");
    net.open();
    net.drop(4403);
    t.mock.timers.tick(120_000);
    link.connect();
    await settle();
    assert.equal(downs(), 1);
    assert.deepEqual(codes(errors), ["FORBIDDEN"]);
    assert.equal((errors[0] as WordBombError).status, 4403);
    assert.match(String(errors[0]), /Game mode is off/);
    assert.equal(refreshed, 1, "it logs in again to learn the toggles");
    assert.equal(net.sockets.length, 1);
    toggle(session, { events: true });
    assert.equal(net.sockets.length, 2);
    net.open();
    net.drop(4403);
    toggle(session, { mode: false });
    assert.equal(net.sockets.length, 2, "no Game mode, no connection");
    toggle(session, { mode: true });
    assert.equal(net.sockets.length, 3);
  });

  it("tries a refused link again every 5 minutes, saying FORBIDDEN once until it's in", async (t) => {
    const { net, link, errors } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    net.drop(4403);
    await settle();
    t.mock.timers.tick(299_999);
    assert.equal(net.sockets.length, 1);
    t.mock.timers.tick(1);
    assert.equal(net.sockets.length, 2, "a refusal from a store error on the server doesn't stop the app for good");
    net.open();
    net.drop(4403);
    await settle();
    t.mock.timers.tick(300_000);
    assert.equal(net.sockets.length, 3);
    assert.deepEqual(codes(errors), ["FORBIDDEN"]);
    assert.equal((errors[0] as WordBombError).retryAfterMs, 300_000);
  });

  it("pings after 15 quiet seconds, and any frame from the server counts as life", (t) => {
    const { net, link, downs, frames } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    t.mock.timers.tick(14_999);
    assert.deepEqual(net.frames("ping"), []);
    t.mock.timers.tick(1);
    assert.equal(net.frames("ping").length, 1, "quiet for 15 seconds");
    t.mock.timers.tick(15_000);
    assert.equal(net.frames("ping").length, 2, "the pong counted as hearing from the server");
    t.mock.timers.tick(10_000);
    net.push("need", { k: "K1", n: 1, languages: [] });
    t.mock.timers.tick(14_999);
    assert.equal(net.frames("ping").length, 2, "the frame at 40 s pushed the next ping to 55 s");
    t.mock.timers.tick(1);
    assert.equal(net.frames("ping").length, 3);
    t.mock.timers.tick(120_000);
    const at = net.sent.filter((f) => f.e === "ping").map((f) => f.at);
    assert.ok(at.every((ms, i) => i === 0 || ms - (at[i - 1] ?? 0) >= 15_000), "never more than one ping in 5 seconds");
    assert.equal(downs(), 0);
    assert.equal(link.isOpen, true);
    assert.deepEqual(
      frames.map((f) => f.t),
      ["need"],
      "pongs aren't handed on",
    );
  });

  it("closes and reconnects with the normal backoff when nothing answers a ping within 10 seconds", (t) => {
    const { net, link, downs, errors } = setup(t);
    net.pongs = false;
    link.use("bot.mode hosts games");
    net.open();
    t.mock.timers.tick(15_000);
    assert.equal(net.frames("ping").length, 1);
    t.mock.timers.tick(9_999);
    assert.equal(link.isOpen, true);
    t.mock.timers.tick(1);
    assert.equal(link.isOpen, false);
    assert.equal(downs(), 1);
    t.mock.timers.tick(999);
    assert.equal(net.sockets.length, 1);
    t.mock.timers.tick(1);
    assert.equal(net.sockets.length, 2);
    assert.deepEqual(errors, []);
  });

  it("closes for good, failing what was waiting", async (t) => {
    const { net, link, closes } = setup(t);
    link.use("bot.mode hosts games");
    net.open();
    await settle();
    net.reply = () => null;
    const pending = link.request("end", { k: "K1", r: [] });
    link.close();
    await assert.rejects(pending, { code: "GAME_SERVER_DOWN" });
    assert.equal(link.isOpen, false);
    assert.equal(closes(), 1);
    link.connect();
    assert.equal(net.sockets.length, 1);
    assert.equal(link.send("e K1 tick\n"), false);
  });
});
