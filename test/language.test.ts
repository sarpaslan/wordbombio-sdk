import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { AppLanguage, type LanguageDef, type WordCheck, type WordChecker } from "../src/language.js";
import { AppLink } from "../src/link.js";
import type { OptionDefs } from "../src/options.js";
import { PromptFeed, type FedPrompt } from "../src/prompts.js";
import { FakeNet, fakeSession } from "./fakes.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));
const codes = (errors: unknown[]) => errors.map((e) => (e instanceof WordBombError ? e.code : "?"));
const isCode = (code: string) => (e: unknown) => e instanceof WordBombError && e.code === code;
const NO_OPTIONS = () => ({});

function setup(t: TestContext, mode = true) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 });
  const net = new FakeNet(t);
  const session = fakeSession({ mode });
  const errors: unknown[] = [];
  const link = new AppLink({ mark: () => 0, session, failed: (e) => errors.push(e) });
  let values: (room: string, raw: unknown) => Readonly<Record<string, unknown>> = NO_OPTIONS;
  const language = new AppLanguage({ link, failed: (e) => errors.push(e), options: (room, raw) => values(room, raw) });
  const setValues = (fn: typeof values) => {
    values = fn;
  };
  const check = (frame: Record<string, unknown>) => net.push("check", { k: "K1", s: "s1", prompt: "KA", ...frame });
  const define = async <O extends OptionDefs>(def: LanguageDef<O>) => {
    language.define(def);
    net.open();
    await settle();
  };
  return { net, link, errors, language, define, check, session, setValues };
}

const rules = (check: WordChecker = () => true): LanguageDef => ({ letters: "AEIKLMNOSTU'", check });

describe("bot.language", () => {
  it("sends lang with the rules it was given right after hello, and again on every reconnect", async (t) => {
    const { net, define } = setup(t);
    await define({ letters: "ABC D", bar: "ABC", case: "keep", map: { b: "BB" }, max: 12, check: () => true });
    assert.deepEqual(net.sent.map((f) => f.e), ["hello", "lang"]);
    assert.deepEqual(net.frames("lang"), [{ letters: "ABC D", bar: "ABC", case: "keep", map: { b: "BB" }, max: 12 }]);
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    assert.equal(net.frames("lang").length, 2);
  });

  it("sends only the rules that were set", async (t) => {
    const { net, define } = setup(t);
    await define(rules());
    assert.deepEqual(net.frames("lang"), [{ letters: "AEIKLMNOSTU'" }]);
  });

  it("refuses rules the server would refuse before sending anything", (t) => {
    const { net, link } = setup(t);
    const check = () => true;
    const bad: unknown[] = [
      { letters: "", check },
      { letters: "A".repeat(201), check },
      { letters: "ABA", check },
      { letters: "AB\n", check },
      { letters: "Ab", check },
      { letters: "AB", case: "lower", check },
      { letters: "AB", bar: "AC", check },
      { letters: "AB", bar: "AA", check },
      { letters: "AB", bar: "", check },
      { letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?.,#", check },
      { letters: " ", check },
      { letters: "AB‍", check },
      { letters: "AB", check },
      { letters: "AB ", check },
      { letters: "AÅ", check },
      { letters: "AB", map: { "ß": "A" }, check },
      { letters: "AB", map: { CD: "A" }, check },
      { letters: "AB", map: { c: "ABABA" }, check },
      { letters: "AB", map: { c: "" }, check },
      { letters: "AB", map: { c: "AX" }, check },
      { letters: "AB", map: ["A"], check },
      { letters: "AB", map: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [String.fromCharCode(0x100 + i), "A"])), check },
      { letters: "AB", max: 1, check },
      { letters: "AB", max: 65, check },
      { letters: "AB", max: 2.5, check },
      { letters: "AB" },
      { letters: ["A", "B"], check },
    ];
    const fresh = () => new AppLanguage({ link, failed: () => {}, options: NO_OPTIONS });
    for (const def of bad) assert.throws(() => fresh().define(def as LanguageDef), isCode("INVALID"), JSON.stringify(def));
    assert.equal(net.sockets.length, 0, "nothing was sent");
    assert.doesNotThrow(() => fresh().define({ letters: "abc", case: "keep", map: { x: "ab" }, check }));
    assert.doesNotThrow(() => fresh().define({ letters: "AB'", map: { "’": "'", b: "ab" }, check }));
    assert.doesNotThrow(() => fresh().define({ letters: "AÉ", map: { e: "É" }, check }));
  });

  it("is defined once and waits for Game mode", (t) => {
    const { net, link, language, errors, session } = setup(t, false);
    language.define(rules());
    assert.throws(() => language.define(rules()), isCode("INVALID"));
    assert.deepEqual(codes(errors), ["MODE_OFF"]);
    assert.equal(net.sockets.length, 0);
    session.capabilities = { ...session.capabilities, mode: true };
    link.connect();
    net.open();
    assert.equal(net.frames("lang").length, 1);
  });

  it("answers each check once with what check returns", async (t) => {
    const seen: WordCheck[] = [];
    let calls = 0;
    const { net, errors, define, check } = setup(t);
    await define(
      rules(async (c) => {
        calls++;
        seen.push(c);
        return c.word === "KALE";
      }),
    );
    check({ i: 1, word: "KALE", match: "starts" });
    check({ i: 1, word: "KALE", match: "starts" });
    check({ i: 2, word: "SOKA" });
    check({ i: 3, word: "MAKO", match: "middle" });
    check({ i: "x4", word: "MAKO" });
    check({ word: "KALE" });
    net.push("check", { i: 4, s: "s1", word: "KALE" });
    await settle();
    assert.equal(calls, 3);
    assert.deepEqual(seen, [
      { room: "K1", sid: "s1", word: "KALE", prompt: "KA", match: "starts", options: {} },
      { room: "K1", sid: "s1", word: "SOKA", prompt: "KA", match: "contains", options: {} },
      { room: "K1", sid: "s1", word: "MAKO", prompt: "KA", match: "contains", options: {} },
    ]);
    assert.ok(Object.isFrozen(seen[0]));
    assert.deepEqual(net.frames("checked"), [
      { k: "K1", i: 1, ok: true },
      { k: "K1", i: 2, ok: false },
      { k: "K1", i: 3, ok: false },
    ]);
    check({ i: 1, word: "KALE" });
    await settle();
    assert.equal(net.frames("checked").length, 4, "a later check with a used id is a new check");
    assert.deepEqual(errors, []);
  });

  it("checks words players submit in hosted games, which come without a prompt", async (t) => {
    const seen: WordCheck[] = [];
    const { net, define } = setup(t);
    await define(
      rules((c) => {
        seen.push(c);
        return c.word === "MALI";
      }),
    );
    net.push("check", { k: "K2", i: 7, s: "s2", word: "MALI" });
    await settle();
    assert.deepEqual(seen, [{ room: "K2", sid: "s2", word: "MALI", options: {} }]);
    assert.deepEqual(net.frames("checked"), [{ k: "K2", i: 7, ok: true }]);
  });

  it("hands check the room's option values, read from the check's o for the room it came from", async (t) => {
    const options = { rounds: { type: "number", label: "Rounds", min: 1, max: 9, default: 3 }, hard: { type: "toggle", label: "Hard" } } as const;
    const seen: Array<{ rounds: number; hard: boolean }> = [];
    const asked: Array<[string, unknown]> = [];
    const { net, define, check, setValues, link, language } = setup(t);
    const feed = new PromptFeed({ link, failed: () => {}, language });
    feed.define(() => null, { options });
    setValues((room, raw) => {
      asked.push([room, raw]);
      return feed.values(raw);
    });
    await define<typeof options>({
      letters: "AEIKLMNOSTU'",
      check: ({ options: { rounds, hard } }) => {
        seen.push({ rounds, hard });
        return hard;
      },
    });
    check({ i: 1, word: "KALE", o: { rounds: 5, hard: true } });
    check({ i: 2, word: "KALE", o: { rounds: 50, hard: "yes" } });
    check({ i: 3, word: "KALE" });
    net.push("check", { k: "K2", i: 4, s: "s1", word: "KALE", o: { rounds: 2 } });
    await settle();
    assert.deepEqual(asked, [["K1", { rounds: 5, hard: true }], ["K1", { rounds: 50, hard: "yes" }], ["K1", undefined], ["K2", { rounds: 2 }]]);
    assert.deepEqual(seen, [{ rounds: 5, hard: true }, { rounds: 3, hard: false }, { rounds: 3, hard: false }, { rounds: 2, hard: false }]);
    assert.deepEqual(net.frames("checked").map((f) => f.ok), [true, false, false, false]);
  });

  it("answers false when check throws, returns something else or takes too long", async (t) => {
    let release: (ok: boolean) => void = () => {};
    const { net, errors, define, check } = setup(t);
    await define(
      rules((c) => {
        if (c.word === "THROW") throw new Error("check broke");
        if (c.word === "ODD") return "yes" as unknown as boolean;
        return new Promise<boolean>((resolve) => (release = resolve));
      }),
    );
    check({ i: 1, word: "THROW" });
    check({ i: 2, word: "ODD" });
    check({ i: 3, word: "SLOW" });
    await settle();
    assert.deepEqual(net.frames("checked"), [
      { k: "K1", i: 1, ok: false },
      { k: "K1", i: 2, ok: false },
    ]);
    t.mock.timers.tick(1499);
    assert.equal(net.frames("checked").length, 2);
    t.mock.timers.tick(1);
    assert.deepEqual(net.frames("checked")[2], { k: "K1", i: 3, ok: false });
    release(true);
    await settle();
    assert.equal(net.frames("checked").length, 3, "a late result isn't sent");
    assert.equal((errors[0] as Error).message, "check broke");
    assert.deepEqual(codes(errors.slice(1)), ["INVALID", "TIMEOUT"]);
    check({ i: 4, word: "THROW" });
    await settle();
    assert.equal(errors.length, 3, "the same failure is reported once");
  });

  it("drops checks still running when the connection goes down or the bot stops", async (t) => {
    const releases: Array<(ok: boolean) => void> = [];
    const { net, link, errors, define, check } = setup(t);
    await define(rules(() => new Promise<boolean>((resolve) => releases.push(resolve))));
    check({ i: 1, word: "KALE" });
    await settle();
    net.drop(1006);
    t.mock.timers.tick(1000);
    net.open();
    await settle();
    check({ i: 1, word: "KALE" });
    await settle();
    for (const release of releases) release(true);
    await settle();
    assert.deepEqual(net.frames("checked"), [{ k: "K1", i: 1, ok: true }]);
    check({ i: 2, word: "KALE" });
    await settle();
    link.close();
    t.mock.timers.tick(2000);
    for (const release of releases) release(true);
    await settle();
    assert.equal(net.frames("checked").length, 1);
    assert.deepEqual(errors, [], "a check cut off by the closed connection isn't reported as slow");
  });

  it("keeps fed prompts to the language's letters and length, after its case and map", async (t) => {
    const { net, link, errors, language } = setup(t);
    language.define({ ...rules(), max: 5, map: { q: "KU" } });
    const feed = new PromptFeed({ link, failed: (e) => errors.push(e), language });
    const fed: FedPrompt[] = [
      { syllable: "ka", count: 40 },
      { syllable: "O'", match: "ends" },
      { syllable: "XA" },
      { syllable: "qa" },
      { question: "Fruit?", answers: ["KALE", "MANGO"] },
      { question: "Long?", answers: ["KOALAS"] },
      { question: "Short?", answers: ["SOK"] },
    ];
    feed.define(() => fed);
    net.open();
    await settle();
    net.push("need", { k: "K1", i: 1, n: 10, languages: ["en-US"] });
    await settle();
    assert.deepEqual(net.frames("prompts"), [{ k: "K1", i: 1, p: [{ s: "ka", c: 40 }, { s: "O'", m: "ends" }, { s: "qa" }, { q: "Fruit?", a: ["KALE"] }, { q: "Short?", a: ["SOK"] }] }]);
    assert.deepEqual(codes(errors), ["INVALID", "INVALID", "INVALID"]);
    assert.equal(language.shape("qué’"), "KUUÉ’");
    assert.equal(language.fits(language.shape("kalé") ?? ""), false);
    assert.equal(new AppLanguage({ link, failed: () => {}, options: NO_OPTIONS }).shape("anything at all"), null);
  });
});
