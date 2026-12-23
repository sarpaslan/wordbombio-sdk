import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { AppLink } from "../src/link.js";
import type { OptionDefs } from "../src/options.js";
import { PromptFeed, type FedPrompt, type PromptAsk, type PromptFeeder, type PromptsDef } from "../src/prompts.js";
import { FakeNet, fakeSession, LIMITS } from "./fakes.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const NO_LANGUAGE = { shape: () => null, fits: () => true };

async function setup<O extends OptionDefs = {}>(t: TestContext, feeder: PromptFeeder<O>, def?: PromptsDef<O>) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  const session = fakeSession();
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session, failed: (e) => errors.push(e) });
  const feed = new PromptFeed({ link, failed: (e) => errors.push(e), language: NO_LANGUAGE });
  feed.define(feeder, def);
  net.open();
  await settle();
  const hellos = net.frames("hello");
  net.clear();
  let seq = 0;
  const need = (n: number, languages: string[] = ["en-US"], k = "K1", o?: unknown) => net.push("need", { k, i: ++seq, n, languages, ...(o === undefined ? {} : { o }) });
  return { net, link, session, errors, feed, need, hellos };
}

const OPTIONS = {
  length: { type: "number", label: "Letters", min: 3, max: 6, default: 5 },
  kind: { type: "choice", label: "Prompts", choices: ["contains", "starts"] },
  hard: { type: "toggle", label: "Hard words" },
} as const;

const codes = (errors: unknown[]) => errors.map((e) => (e instanceof WordBombError ? e.code : "?"));
const isInvalid = (e: unknown) => e instanceof WordBombError && e.code === "INVALID";

describe("bot.prompts", () => {
  it("answers each need with prompts in the wire shape, at most the asked count", async (t) => {
    const asks: PromptAsk[] = [];
    const { net, errors, need } = await setup(t, (ask) => {
      asks.push(ask);
      return [
        { syllable: " ing " },
        { syllable: "UN", match: "starts", language: "tr-TR" },
        { syllable: "ER", match: "contains" },
        { question: " Capital of Peru? ", answers: new Set(["LIMA", " Lima "]), language: "en-US" },
        { syllable: "AN" },
      ];
    });
    need(4, ["en-US", "tr-TR"]);
    await settle();
    assert.deepEqual(asks, [{ room: "K1", count: 4, languages: ["en-US", "tr-TR"], options: {} }]);
    assert.ok(Object.isFrozen(asks[0]));
    assert.deepEqual(net.frames("prompts"), [{
      k: "K1",
      i: 1,
      p: [{ s: "ing" }, { s: "UN", m: "starts", l: "tr-TR" }, { s: "ER" }, { q: "Capital of Peru?", a: ["LIMA", "Lima"], l: "en-US" }],
    }]);
    assert.deepEqual(codes(errors), ["INVALID"]);
    assert.match(String(errors[0]), /returned more prompts than the room asked for/);
  });

  it("names the ask each answer is for and skips an ask without an id", async (t) => {
    let calls = 0;
    const { net, need } = await setup(t, () => {
      calls++;
      return [{ syllable: "AN" }];
    });
    net.push("need", { k: "K1", n: 3, languages: ["en-US"] });
    await settle();
    assert.equal(calls, 0);
    need(3, ["en-US"], "K1");
    need(3, ["en-US"], "K2");
    await settle();
    assert.deepEqual(net.frames("prompts").map((f) => [f.k, f.i]), [["K1", 1], ["K2", 2]]);
  });

  it("caps an ask at 32 and sends nothing for an empty answer", async (t) => {
    const asks: PromptAsk[] = [];
    const { net, need } = await setup(t, (ask) => {
      asks.push(ask);
      return asks.length === 1 ? Array.from({ length: 40 }, () => ({ syllable: "AN" })) : asks.length === 2 ? [] : null;
    });
    need(48, ["en-US"], "A");
    await settle();
    need(5, ["en-US"], "B");
    await settle();
    need(5, ["en-US"], "C");
    await settle();
    need(0, ["en-US"], "D");
    await settle();
    assert.equal(asks[0]?.count, 32);
    assert.equal(asks.length, 3);
    const sent = net.frames("prompts");
    assert.equal(sent.length, 1);
    assert.equal((sent[0]?.p as unknown[]).length, 32);
  });

  it("skips prompts the server would refuse and reports each rule once", async (t) => {
    const bad: unknown[] = [
      { syllable: "" },
      { syllable: "ABCDEFG" },
      { syllable: "IN", match: "middle" },
      { syllable: "IN", language: "de-DE" },
      { question: "Q".repeat(121), answers: ["A"] },
      { question: "None?", answers: [] },
      { question: "Long?", answers: ["X".repeat(33)] },
      { question: "Many?", answers: Array.from({ length: 17 }, () => "AA") },
      { question: "Text?", answers: "LIMA" },
      { syllable: "IN", question: "Both?" },
      "ING",
      null,
    ];
    const { net, errors, need } = await setup(t, () => [...(bad as FedPrompt[]), { syllable: "OK" }]);
    need(32);
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ s: "OK" }] }]);
    assert.ok(errors.length >= 8);
    assert.ok(codes(errors).every((c) => c === "INVALID"));
    const before = errors.length;
    need(32);
    await settle();
    assert.equal(errors.length, before);
  });

  it("asks one room once at a time and reports a failing feeder without stopping the feed", async (t) => {
    let release: () => void = () => {};
    let calls = 0;
    const { net, errors, need } = await setup(t, async () => {
      const call = ++calls;
      if (call === 1) await new Promise<void>((resolve) => (release = resolve));
      if (call === 2) throw new Error("feeder broke");
      return [{ syllable: "AN" }];
    });
    need(5);
    need(5);
    await settle();
    assert.equal(calls, 1);
    need(5, ["en-US"], "K2");
    await settle();
    assert.equal(calls, 2);
    assert.equal((errors[0] as Error).message, "feeder broke");
    release();
    await settle();
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ s: "AN" }] }]);
    need(5);
    await settle();
    assert.equal(calls, 3);
    assert.equal(net.frames("prompts").length, 2);
  });

  it("names a refused prompt, and a whole language only when the room still asks for it", async (t) => {
    const { net, errors, need } = await setup(t, () => [
      { syllable: "ABC", language: "en-US" },
      { syllable: "ЖЖ", language: "de-DE" },
      { syllable: "Ñ", language: "en-US" },
    ]);
    const refuse = async (languages: string[], i: number[]) => {
      need(3, languages);
      await settle();
      net.push("drop", { k: "K1", kind: "prompts", reason: "invalid", i });
    };
    await refuse(["en-US", "de-DE"], [1]);
    need(3, ["en-US"]);
    await settle();
    assert.deepEqual(errors.filter((e) => /refused/.test(String(e))), [], "de-DE left the room");
    await refuse(["en-US", "de-DE"], [2]);
    assert.match(String(errors.at(-1)), /refused en-US prompts like "Ñ"/);
    await refuse(["en-US", "de-DE"], [1]);
    need(3, ["en-US", "de-DE"]);
    assert.match(String(errors.at(-1)), /refused de-DE prompts like "ЖЖ"/);
  });

  it("asks a feeder again when a call never finishes, and drops what that call still brings", async (t) => {
    let release: () => void = () => {};
    let calls = 0;
    const { net, errors, need } = await setup(t, async () => {
      if (++calls === 1) await new Promise<void>((resolve) => (release = resolve));
      return [{ syllable: calls === 1 ? "OLD" : "NEW" }];
    });
    need(5);
    await settle();
    t.mock.timers.tick(20_000);
    need(5);
    await settle();
    release();
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 2, p: [{ s: "NEW" }] }]);
    assert.deepEqual(codes(errors), ["TIMEOUT"]);
  });

  it("refuses a feeder that doesn't return a list", async (t) => {
    const { net, errors, need } = await setup(t, () => "ING" as unknown as FedPrompt[]);
    need(5);
    await settle();
    assert.deepEqual(net.frames("prompts"), []);
    assert.deepEqual(codes(errors), ["INVALID"]);
  });

  it("turns the server's prompt drops into errors and leaves game drops to hosted games", async (t) => {
    const { net, errors } = await setup(t, () => []);
    net.push("drop", { k: "K1", kind: "state", reason: "invalid" });
    net.push("drop", { k: "K1", kind: "prompts", reason: "limited" });
    net.push("drop", { k: "K1", kind: "prompts", reason: "invalid", i: [0, 2] });
    net.push("drop", { k: "K1", kind: "prompts", reason: "unasked" });
    net.push("drop", { k: "K1", kind: "prompts", reason: "unasked", i: [3] });
    net.push("drop", { k: "K1", kind: "prompts", reason: "room" });
    assert.equal(errors.length, 4, "a room that closed while the feeder worked is no error");
    net.push("drop", { k: "K1", kind: "prompts", reason: "busy" });
    net.push("drop", { k: "K1", kind: "prompts", reason: "full" });
    assert.deepEqual(codes(errors), ["RATE_LIMITED", "INVALID", "INVALID", "INVALID", "RATE_LIMITED", "RATE_LIMITED"]);
    assert.match((errors[1] as Error).message, /at 0, 2/);
    assert.match((errors[2] as Error).message, /wasn't waiting for/);
    assert.match((errors[3] as Error).message, /past the count the room asked for at 3/);
  });

  it("declares its options in hello and hands the feeder the room's values, the defaults where o is missing or doesn't fit", async (t) => {
    const asks: Array<{ length: number; kind: "contains" | "starts"; hard: boolean }> = [];
    const { need, hellos } = await setup(
      t,
      ({ options }) => {
        asks.push(options);
        return null;
      },
      { options: OPTIONS },
    );
    assert.deepEqual(hellos, [{
      options: [
        { k: "length", type: "number", label: "Letters", min: 3, max: 6, step: 1, def: 5 },
        { k: "kind", type: "choice", label: "Prompts", choices: [{ v: "contains", label: "contains" }, { v: "starts", label: "starts" }], def: "contains" },
        { k: "hard", type: "toggle", label: "Hard words", def: false },
      ],
    }]);
    need(3, ["en-US"], "A", { length: 4, kind: "starts", hard: true });
    need(3, ["en-US"], "B", { length: 7, kind: "ends", hard: 1, other: true });
    need(3, ["en-US"], "C");
    await settle();
    assert.deepEqual(asks, [
      { length: 4, kind: "starts", hard: true },
      { length: 5, kind: "contains", hard: false },
      { length: 5, kind: "contains", hard: false },
    ]);
    assert.ok(asks.every((options) => Object.isFrozen(options)));
  });

  it("says hello without options when it declares none, and checks the ones it declares before anything is sent", async (t) => {
    const { hellos } = await setup(t, () => null, {});
    assert.deepEqual(hellos, [{}]);
    const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: () => {} });
    const bad = [{ options: { Bad: { type: "toggle", label: "x" } } }, { options: { a: { type: "number", label: "x", min: 2, max: 1 } } }, { options: { a: { type: "choice", label: "x", choices: ["one"] } } }];
    for (const def of bad) assert.throws(() => new PromptFeed({ link, failed: () => {}, language: NO_LANGUAGE }).define(() => null, def as PromptsDef), isInvalid, JSON.stringify(def));
  });

  it("says hello again with its options when the feed is declared after the game connection opened", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: () => {} });
    link.use("bot.language applies to rooms");
    net.open();
    await settle();
    const asks: unknown[] = [];
    new PromptFeed({ link, failed: () => {}, language: NO_LANGUAGE }).define(({ options }) => {
      asks.push(options);
      return null;
    }, { options: OPTIONS });
    await settle();
    assert.deepEqual(net.frames("hello").map((hello) => Object.keys(hello)), [[], ["options"]]);
    net.push("need", { k: "K1", i: 1, n: 3, languages: ["en-US"], o: { length: 6, kind: "starts", hard: true } });
    await settle();
    assert.deepEqual(asks, [{ length: 6, kind: "starts", hard: true }]);
  });

  it("stops saying hello when Word Bomb refuses an option label, and names it", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    net.reply = (t) => (t === "hello" ? { ok: false, reason: "options", at: "hard.label" } : { ok: true });
    const errors: unknown[] = [];
    const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: (e) => errors.push(e) });
    new PromptFeed({ link, failed: (e) => errors.push(e), language: NO_LANGUAGE }).define(() => null, { options: OPTIONS });
    net.open();
    await settle();
    assert.deepEqual(codes(errors), ["INVALID"]);
    assert.match(String(errors[0]), /options\.hard\.label \("Hard words"\)/);
    link.hello();
    await settle();
    assert.equal(net.frames("hello").length, 1);
  });

  it("throws for options in bot.prompts in an application that calls bot.mode", (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
    const net = new FakeNet(t);
    const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: () => {} });
    link.greet(() => ({ client: "a".repeat(32) }));
    const feed = new PromptFeed({ link, failed: () => {}, language: NO_LANGUAGE });
    assert.throws(() => feed.define(() => null, { options: OPTIONS }), isInvalid);
    assert.equal(net.sockets.length, 0, "nothing was sent");
    assert.doesNotThrow(() => feed.define(() => null));
  });

  it("is defined once and reports MODE_OFF without Game mode", async (t) => {
    const { feed, link } = await setup(t, () => []);
    assert.throws(() => feed.define(() => []), (e: unknown) => e instanceof WordBombError && e.code === "INVALID");
    assert.throws(() => new PromptFeed({ link, failed: () => {}, language: NO_LANGUAGE }).define("x" as unknown as PromptFeeder), (e: unknown) => e instanceof WordBombError && e.code === "INVALID");
    const off: unknown[] = [];
    const offline = new AppLink({ mark: () => 0, session: fakeSession({ mode: false }), failed: (e) => off.push(e) });
    new PromptFeed({ link: offline, failed: (e) => off.push(e), language: NO_LANGUAGE }).define(() => [{ syllable: "AN" }]);
    assert.deepEqual(codes(off), ["MODE_OFF"]);
  });

  it("sends nothing for an answer that comes after the connection closed", async (t) => {
    let answer: (fed: FedPrompt[]) => void = () => {};
    const { net, errors, link, need } = await setup(t, () => new Promise<FedPrompt[]>((resolve) => (answer = resolve)));
    need(5);
    await settle();
    link.close();
    answer([{ syllable: "AN" }]);
    await settle();
    t.mock.timers.tick(5000);
    assert.deepEqual(net.frames("prompts"), []);
    assert.deepEqual(errors, []);
  });

  it("shares the application's frame and byte budget with hosted games", async (t) => {
    const { net, errors, need, link } = await setup(t, () => [{ syllable: "AN" }]);
    const budget = link.budget;
    budget.limit({ ...LIMITS, appFrames: 10, appBytes: 10_000 });
    for (let i = 0; i < 8; i++) budget.take(10, Date.now());
    need(3);
    await settle();
    assert.deepEqual(net.frames("prompts"), []);
    t.mock.timers.tick(1100);
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ s: "AN" }] }]);
    assert.equal(budget.fits(0, Date.now()), true);
    for (let i = 0; i < 7; i++) budget.take(10, Date.now());
    assert.equal(budget.fits(0, Date.now()), false, "the prompt frame was charged");
    budget.limit({ ...LIMITS, appFrames: 10, appBytes: 30 });
    need(3, ["en-US"], "K2");
    await settle();
    assert.equal(net.frames("prompts").length, 1);
    assert.deepEqual(codes(errors), ["RATE_LIMITED"]);
  });

  it("gets the README example's question to the room within the asked count", async (t) => {
    const bot = {
      words: {
        syllables: async ({ n, language }: { n: number; language: string; kind: string; count: [number, number] }) =>
          Array.from({ length: n }, (_, i) => ({ syllable: `${language === "en-US" ? "E" : "T"}${String.fromCharCode(65 + i)}`, count: 500 })),
      },
    };
    const { net, errors, need } = await setup(t, async ({ count, languages }) => {
      const language = languages[0] ?? "en-US";
      const quiz = language === "en-US" ? [{ question: "Capital of Peru?", answers: ["LIMA"], language }] : [];
      const n = count - quiz.length;
      const rolls = n > 0 ? await bot.words.syllables({ language, kind: "contains", count: [300, 3000], n }) : [];
      return [...quiz, ...rolls.map((roll) => ({ syllable: roll.syllable, count: roll.count, language }))];
    });
    need(24, ["en-US"]);
    need(1, ["en-US"], "K2");
    need(5, ["tr-TR"], "K3");
    await settle();
    await settle();
    const sent = net.frames("prompts").map((f) => f.p as Array<Record<string, unknown>>);
    assert.equal(sent[0]?.length, 24);
    assert.ok(sent[0]?.some((p) => p.q === "Capital of Peru?"));
    assert.deepEqual(sent[1], [{ q: "Capital of Peru?", a: ["LIMA"], l: "en-US" }]);
    assert.equal(sent[2]?.length, 5);
    assert.deepEqual(sent[2]?.[0], { s: "TA", c: 500, l: "tr-TR" });
    assert.deepEqual(errors, []);
  });

  it("checks the server's entry rules before sending, so no prompt costs a strike", async (t) => {
    const fed: FedPrompt[] = [
      { syllable: "A B" },
      { question: "#hashtag?", answers: ["AB"] },
      { question: "See https://x.io", answers: ["AB"] },
      { question: "FNSHD", answers: ["AB"] },
      { question: "Short?", answers: ["A", " B "] },
      { question: "Mixed?", answers: ["A", "OK"] },
      { syllable: "ING" },
    ];
    const { net, errors, need } = await setup(t, () => fed);
    need(10);
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ q: "Mixed?", a: ["OK"] }, { s: "ING" }] }]);
    assert.equal(errors.length, 3, "one warning per rule");
    assert.ok(codes(errors).every((c) => c === "INVALID"));
  });

  it("sends a syllable's count as c and skips counts out of range", async (t) => {
    const fed: FedPrompt[] = [
      { syllable: "ING", count: 1520 },
      { syllable: "UN", match: "starts", count: 0 },
      { syllable: "ER", count: 1_000_001 },
      { syllable: "AN", count: 2.5 },
      { syllable: "ON", count: -1 },
    ];
    const { net, errors, need } = await setup(t, () => fed);
    need(10);
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ s: "ING", c: 1520 }, { s: "UN", m: "starts", c: 0 }] }]);
    assert.deepEqual(codes(errors), ["INVALID"]);
    assert.match(String(errors[0]), /count is a whole number from 0 to 1000000/);
  });

  it("keeps one answer under the server's 32 KB a frame", async (t) => {
    const wide = String.fromCharCode(0x4e2d);
    const big = (i: number): FedPrompt => ({ question: `${wide.repeat(110)} ${i}?`, answers: Array.from({ length: 16 }, (_, j) => `${wide.repeat(28)}${String(j).padStart(2, "0")}`) });
    const { net, errors, need } = await setup(t, () => Array.from({ length: 32 }, (_, i) => big(i)));
    need(32);
    await settle();
    const frame = net.sent.find((f) => f.e === "prompts");
    assert.ok(frame && frame.bytes <= 32 * 1024);
    const sent = (frame.d.p as unknown[]).length;
    assert.ok(sent > 0 && sent < 32, `${sent} prompts`);
    assert.equal(errors.filter((e) => /didn't fit the server's 32768 bytes/.test(String(e))).length, 1);
  });
});
