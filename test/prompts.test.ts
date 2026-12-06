import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WordBombError } from "../src/errors.js";
import { AppBudget } from "../src/pace.js";
import { PromptFeed, type FedPrompt, type PromptAsk, type PromptFeeder } from "../src/prompts.js";
import { FakeRealtime, fakeSession } from "./fakes.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function setup(feeder: PromptFeeder, mode = true) {
  const session = fakeSession({ mode });
  const rt = new FakeRealtime(session);
  const errors: unknown[] = [];
  const budget = new AppBudget();
  const feed = new PromptFeed({ realtime: rt, session, budget, failed: (e) => errors.push(e) });
  feed.define(feeder);
  const need = (n: number, languages: string[] = ["en-US"], k = "K1") => feed.receive("am:need", { k, n, languages });
  return { rt, errors, feed, need, budget };
}

const codes = (errors: unknown[]) => errors.map((e) => (e instanceof WordBombError ? e.code : "?"));

describe("bot.prompts", () => {
  it("answers each am:need with am:prompts in the wire shape, at most the asked count", async () => {
    const asks: PromptAsk[] = [];
    const { rt, errors, need } = setup((ask) => {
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
    assert.deepEqual(asks, [{ room: "K1", count: 4, languages: ["en-US", "tr-TR"] }]);
    assert.ok(Object.isFrozen(asks[0]));
    assert.deepEqual(rt.frames("am:prompts"), [{
      k: "K1",
      p: [{ s: "ing" }, { s: "UN", m: "starts", l: "tr-TR" }, { s: "ER" }, { q: "Capital of Peru?", a: ["LIMA", "Lima"], l: "en-US" }],
    }]);
    assert.deepEqual(codes(errors), ["INVALID"]);
    assert.match(String(errors[0]), /returned more prompts than the room asked for/);
  });

  it("caps an ask at 32 and sends nothing for an empty answer", async () => {
    const asks: PromptAsk[] = [];
    const { rt, need } = setup((ask) => {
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
    const sent = rt.frames("am:prompts");
    assert.equal(sent.length, 1);
    assert.equal((sent[0]?.p as unknown[]).length, 32);
  });

  it("skips prompts the server would refuse and reports each rule once", async () => {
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
    const { rt, errors, need } = setup(() => [...(bad as FedPrompt[]), { syllable: "OK" }]);
    need(32);
    await settle();
    assert.deepEqual(rt.frames("am:prompts"), [{ k: "K1", p: [{ s: "OK" }] }]);
    assert.ok(errors.length >= 8);
    assert.ok(codes(errors).every((c) => c === "INVALID"));
    const before = errors.length;
    need(32);
    await settle();
    assert.equal(errors.length, before);
  });

  it("asks one room once at a time and reports a failing feeder without stopping the feed", async () => {
    let release: () => void = () => {};
    let calls = 0;
    const { rt, errors, need } = setup(async () => {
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
    assert.deepEqual(rt.frames("am:prompts"), [{ k: "K1", p: [{ s: "AN" }] }]);
    need(5);
    await settle();
    assert.equal(calls, 3);
    assert.equal(rt.frames("am:prompts").length, 2);
  });

  it("refuses a feeder that doesn't return a list", async () => {
    const { rt, errors, need } = setup(() => "ING" as unknown as FedPrompt[]);
    need(5);
    await settle();
    assert.deepEqual(rt.frames("am:prompts"), []);
    assert.deepEqual(codes(errors), ["INVALID"]);
  });

  it("turns the server's prompt drops into errors", () => {
    const { errors, feed } = setup(() => []);
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "limited" });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "invalid", i: [0, 2] });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "unasked" });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "unasked", i: [3] });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "room" });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "busy" });
    feed.receive("am:drop", { k: "K1", kind: "prompts", reason: "full" });
    assert.deepEqual(codes(errors), ["RATE_LIMITED", "INVALID", "INVALID", "INVALID", "INVALID", "RATE_LIMITED", "RATE_LIMITED"]);
    assert.match((errors[1] as Error).message, /at 0, 2/);
    assert.match((errors[2] as Error).message, /wasn't waiting for/);
    assert.match((errors[3] as Error).message, /past the count the room asked for at 3/);
  });

  it("is defined once, needs the live connection, and reports MODE_OFF without Game mode", async () => {
    const { feed, rt } = setup(() => []);
    assert.throws(() => feed.define(() => []), (e: unknown) => e instanceof WordBombError && e.code === "INVALID");
    const off = setup(() => [{ syllable: "AN" }], false);
    assert.deepEqual(codes(off.errors), ["MODE_OFF"]);
    const session = fakeSession();
    assert.throws(() => new PromptFeed({ realtime: null, session, budget: new AppBudget(), failed: () => {} }).define(() => []), (e: unknown) => e instanceof WordBombError && e.code === "REALTIME_DOWN");
    assert.throws(() => new PromptFeed({ realtime: rt, session, budget: new AppBudget(), failed: () => {} }).define("x" as unknown as PromptFeeder), (e: unknown) => e instanceof WordBombError && e.code === "INVALID");
  });

  it("stops answering after stop()", async () => {
    let calls = 0;
    const { rt, feed, need } = setup(() => {
      calls++;
      return [{ syllable: "AN" }];
    });
    feed.stop();
    need(5);
    await settle();
    assert.equal(calls, 0);
    assert.deepEqual(rt.frames("am:prompts"), []);
  });

  it("shares the application's frame and byte budget with hosted games", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const { rt, errors, need, budget } = setup(() => [{ syllable: "AN" }]);
    budget.limit(10, 10_000);
    for (let i = 0; i < 8; i++) budget.take(10, Date.now());
    need(3);
    await settle();
    assert.deepEqual(rt.frames("am:prompts"), []);
    t.mock.timers.tick(1100);
    assert.deepEqual(rt.frames("am:prompts"), [{ k: "K1", p: [{ s: "AN" }] }]);
    assert.equal(budget.fits(0, Date.now()), true);
    for (let i = 0; i < 7; i++) budget.take(10, Date.now());
    assert.equal(budget.fits(0, Date.now()), false, "the prompt frame was charged");
    budget.limit(10, 30);
    need(3, ["en-US"], "K2");
    await settle();
    assert.equal(rt.frames("am:prompts").length, 1);
    assert.deepEqual(codes(errors), ["RATE_LIMITED"]);
  });

  it("gets the README example's question to the room within the asked count", async () => {
    const bot = {
      words: {
        syllables: async ({ n, language }: { n: number; language: string; kind: string; count: [number, number] }) =>
          Array.from({ length: n }, (_, i) => ({ syllable: `${language === "en-US" ? "E" : "T"}${String.fromCharCode(65 + i)}`, count: 500 })),
      },
    };
    const { rt, errors, need } = setup(async ({ count, languages }) => {
      const language = languages[0] ?? "en-US";
      const quiz = language === "en-US" ? [{ question: "Capital of Peru?", answers: ["LIMA"], language }] : [];
      const n = count - quiz.length;
      const rolls = n > 0 ? await bot.words.syllables({ language, kind: "contains", count: [300, 3000], n }) : [];
      return [...quiz, ...rolls.map((roll) => ({ syllable: roll.syllable, language }))];
    });
    need(24, ["en-US"]);
    need(1, ["en-US"], "K2");
    need(5, ["tr-TR"], "K3");
    await settle();
    await settle();
    const sent = rt.frames("am:prompts").map((f) => f.p as Array<Record<string, unknown>>);
    assert.equal(sent[0]?.length, 24);
    assert.ok(sent[0]?.some((p) => p.q === "Capital of Peru?"));
    assert.deepEqual(sent[1], [{ q: "Capital of Peru?", a: ["LIMA"], l: "en-US" }]);
    assert.equal(sent[2]?.length, 5);
    assert.deepEqual(errors, []);
  });

  it("checks ws2's entry rules before sending, so no prompt costs a strike", async () => {
    const fed: FedPrompt[] = [
      { syllable: "A B" },
      { question: "#hashtag?", answers: ["AB"] },
      { question: "See https://x.io", answers: ["AB"] },
      { question: "FNSHD", answers: ["AB"] },
      { question: "Short?", answers: ["A", " B "] },
      { question: "Mixed?", answers: ["A", "OK"] },
      { syllable: "ING" },
    ];
    const { rt, errors, need } = setup(() => fed);
    need(10);
    await settle();
    assert.deepEqual(rt.frames("am:prompts"), [{ k: "K1", p: [{ q: "Mixed?", a: ["OK"] }, { s: "ING" }] }]);
    assert.equal(errors.length, 3, "one warning per rule");
    assert.ok(codes(errors).every((c) => c === "INVALID"));
  });

  it("keeps one answer under the server's 32 KB a frame", async () => {
    const wide = String.fromCharCode(0x4e2d);
    const big = (i: number): FedPrompt => ({ question: `${wide.repeat(110)} ${i}?`, answers: Array.from({ length: 16 }, (_, j) => `${wide.repeat(28)}${String(j).padStart(2, "0")}`) });
    const { rt, errors, need } = setup(() => Array.from({ length: 32 }, (_, i) => big(i)));
    need(32);
    await settle();
    const frame = rt.sent.find((f) => f.e === "am:prompts");
    assert.ok(frame && frame.bytes <= 32 * 1024);
    const sent = (frame.d.p as unknown[]).length;
    assert.ok(sent > 0 && sent < 32, `${sent} prompts`);
    assert.equal(errors.filter((e) => /didn't fit the server's 32768 bytes/.test(String(e))).length, 1);
  });
});
