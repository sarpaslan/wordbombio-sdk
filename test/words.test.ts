import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { Words } from "../src/words.js";
import { FakeRealtime, fakeSession } from "./fakes.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function finish<T>(t: TestContext, promise: Promise<T>): Promise<T> {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 50 && !done; i++) {
    await settle();
    t.mock.timers.tick(1000);
  }
  return promise;
}

function setup(mode = true) {
  const session = fakeSession({ mode });
  const rt = new FakeRealtime(session);
  return { session, rt, words: new Words(rt, session, "en-US") };
}

describe("bot.words", () => {
  it("rolls syllables", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ r: [{ s: "ING", c: 1200 }, { s: "", c: 1 }, { s: "TION", c: "900" }] });
    const rolls = await words.syllables({ kind: "contains", count: [200, 2000], n: 16, length: [2, 3], real: 5, disjoint: true, exclude: ["ab", " cd "] });
    assert.deepEqual(rt.frames("am:words"), [{ op: "syllables", l: "en-US", kind: "contains", count: [200, 2000], n: 16, len: [2, 3], real: 5, disjoint: true, x: ["AB", "CD"] }]);
    assert.deepEqual(rolls, [
      { syllable: "ING", count: 1200 },
      { syllable: "TION", count: 900 },
    ]);
  });

  it("sends only the most recent exclusions", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ r: [] });
    const used = Array.from({ length: 250 }, (_, i) => `w${i}`);
    await words.syllables({ language: "tr-TR", kind: "hypo", count: [1, 9], n: 1, exclude: used });
    const x = rt.frames("am:words")[0]?.x;
    assert.ok(Array.isArray(x));
    assert.equal(x.length, 200);
    assert.equal(x[0], "W50");
    assert.equal(rt.frames("am:words")[0]?.l, "tr-TR");
    rt.clear();
    rt.reply = () => ({ w: null });
    await words.pick({ exclude: Array.from({ length: 500 }, (_, i) => `w${i}`) });
    const words400 = rt.frames("am:words")[0]?.x;
    assert.ok(Array.isArray(words400));
    assert.equal(words400.length, 400);
  });

  it("checks arguments before sending", async () => {
    const { rt, words } = setup();
    await assert.rejects(words.syllables({ kind: "contains", count: [200, 2000], n: 0 }), { code: "INVALID" });
    await assert.rejects(words.syllables({ kind: "contains", count: [200, 2000], n: 33 }), { code: "INVALID" });
    await assert.rejects(words.syllables({ kind: "contains", count: [2000, 200], n: 4 }), { code: "INVALID" });
    await assert.rejects(words.anchors({ kind: "pair", count: [1, 2], n: 17 }), { code: "INVALID" });
    await assert.rejects(words.count(""), { code: "INVALID" });
    await assert.rejects(words.pick({ length: [0, 5] }), { code: "INVALID" });
    await assert.rejects(words.pick({ uniqueLetters: 46 }), { code: "INVALID" });
    await assert.rejects(words.syllables({ kind: "contains", count: [0, 5], n: 1 }), { code: "INVALID" });
    await assert.rejects(words.syllables({ kind: "contains", count: [1, 2], n: 1, length: [1, 9] }), { code: "INVALID" });
    await assert.rejects(words.anchors({ kind: "ban", count: [1, 2], n: 1, need: 0 }), { code: "INVALID" });
    await assert.rejects(words.syllables({ language: " ", kind: "contains", count: [1, 2], n: 1 }), { code: "INVALID" });
    assert.deepEqual(rt.sent, []);
  });

  it("rolls anchors with their tables", async () => {
    const { rt, words } = setup();
    rt.reply = (_e, d) => {
      if (d.kind === "ban") return { r: [{ a: "AN", c: 300, t: { E: 120, S: "80" } }, { c: 1 }] };
      if (d.kind === "pair") return { r: [{ a: "ING", c: 900, t: [["ER", 12], ["ST", 4]] }] };
      return { r: [{ a: "ANT", c: 60, t: [[6, 40], [7, 9]] }] };
    };
    assert.deepEqual(await words.anchors({ language: "de-DE", kind: "ban", count: [100, 900], n: 4, need: 20 }), [{ kind: "ban", anchor: "AN", count: 300, table: { E: 120, S: 80 } }]);
    assert.deepEqual(await words.anchors({ kind: "pair", count: [100, 900], n: 4 }), [{ kind: "pair", anchor: "ING", count: 900, table: [["ER", 12], ["ST", 4]] }]);
    const exact = await words.anchors({ kind: "exact", count: [10, 90], n: 2 });
    assert.deepEqual(exact, [{ kind: "exact", anchor: "ANT", count: 60, table: [[6, 40], [7, 9]] }]);
    assert.deepEqual(rt.frames("am:words")[0], { op: "anchors", l: "de-DE", kind: "ban", count: [100, 900], n: 4, need: 20 });
  });

  it("picks a word or none", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ w: "BANANA" });
    assert.equal(await words.pick({ length: [5, 8], plain: true, uniqueLetters: 3, category: "food", wordle: true, common: false, exclude: ["apple", "x".repeat(65)] }), "BANANA");
    assert.deepEqual(rt.frames("am:words")[0], { op: "pick", l: "en-US", len: [5, 8], plain: true, uniq: 3, cat: "food", wordle: true, x: ["APPLE"] });
    assert.equal(Object.hasOwn(rt.frames("am:words")[0] ?? {}, "starts"), false);
    rt.reply = () => ({ w: null });
    assert.equal(await words.pick(), null);
  });

  it("counts through the Words API with Game mode", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ c: 42 });
    assert.equal(await words.count("a!b", { edge: "starts" }), 42);
    assert.deepEqual(rt.frames("am:words"), [{ op: "count", l: "en-US", p: "A!B", edge: "starts" }]);
    await assert.rejects(words.count("ab", { edge: "middle" as "starts" }), { code: "INVALID" });
  });

  it("keeps count patterns to short fragments", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ c: 1 });
    const good = ["ing", "a!b", "an!esr", "ant=5", "abcd!x=9", "ab!xyz=4"];
    for (const ok of good) assert.equal(await words.count(ok), 1);
    for (const bad of ["abcde", "ab+cd", "ab+cd=6", "an!esrt", "ab!", "a!b!c", "ant=4", "ab!x=3", "=5", "ab=x", "ab=5=6", "ab=-6", "a1", "a-b", "ab!1", "ab=05", "ab=100", "ab=0", "a b"]) {
      await assert.rejects(words.count(bad), { code: "INVALID" });
    }
    assert.deepEqual(
      rt.frames("am:words").map((f) => f.p),
      ["ING", "A!B", "AN!ESR", "ANT=5", "ABCD!X=9", "AB!XYZ=4"],
    );
  });

  it("accepts an open count window", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ r: [] });
    await words.syllables({ kind: "contains", count: [200, 0], n: 3 });
    await words.anchors({ kind: "pair", count: [50, 0], n: 1 });
    assert.deepEqual(
      rt.frames("am:words").map((f) => f.count),
      [
        [200, 0],
        [50, 0],
      ],
    );
  });

  it("counts through bot:count without Game mode, with the same pattern rules", async () => {
    const { rt, words } = setup(false);
    rt.reply = () => ({ n: 7 });
    assert.equal(await words.count("cex", { language: "en-GB" }), 7);
    assert.equal(await words.count("an!e", { edge: "starts" }), 7);
    assert.deepEqual(rt.frames("bot:count"), [{ p: "CEX", l: "en-GB" }, { p: "AN!E", l: "en-US", e: "starts" }]);
    for (const bad of ["abcde", "ab+cd", "ant=4", "an!esrt"]) await assert.rejects(words.count(bad), { code: "INVALID" });
    assert.equal(rt.sent.length, 2);
  });

  it("paces counts without Game mode under 30 per 10 seconds", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { rt, words } = setup(false);
    rt.reply = () => ({ n: 1 });
    const calls = Array.from({ length: 33 }, () => words.count("ing"));
    for (let i = 0; i < 40; i++) await settle();
    assert.equal(rt.frames("bot:count").length, 30);
    t.mock.timers.tick(10_100);
    for (let i = 0; i < 40; i++) await settle();
    assert.equal(rt.frames("bot:count").length, 33);
    assert.equal((await Promise.all(calls)).length, 33);
  });

  it("keeps at most two requests in flight", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { rt, words } = setup();
    const pending: Array<() => void> = [];
    rt.reply = () => new Promise((resolve) => pending.push(() => resolve({ w: "WORD" })));
    const calls = [words.pick(), words.pick(), words.pick(), words.pick()];
    await settle();
    assert.equal(rt.frames("am:words").length, 2);
    pending.shift()?.();
    await settle();
    assert.equal(rt.frames("am:words").length, 3);
    while (pending.length) {
      pending.shift()?.();
      await settle();
    }
    assert.deepEqual(await Promise.all(calls), ["WORD", "WORD", "WORD", "WORD"]);
    rt.reply = () => ({ ok: false, reason: "limited" });
    await assert.rejects(finish(t, words.pick()), { code: "RATE_LIMITED" });
    rt.reply = () => ({ w: null });
    assert.deepEqual(await finish(t, Promise.all([words.pick(), words.pick(), words.pick()])), [null, null, null]);
  });

  it("paces itself under 20 calls per 2 seconds instead of failing", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { rt, words } = setup();
    rt.reply = () => ({ w: "WORD" });
    const calls = Array.from({ length: 25 }, () => words.pick());
    for (let i = 0; i < 30; i++) await settle();
    assert.equal(rt.frames("am:words").length, 20);
    t.mock.timers.tick(2099);
    for (let i = 0; i < 30; i++) await settle();
    assert.equal(rt.frames("am:words").length, 20);
    t.mock.timers.tick(1);
    for (let i = 0; i < 30; i++) await settle();
    assert.equal(rt.frames("am:words").length, 25);
    assert.equal((await Promise.all(calls)).length, 25);
  });

  it("tries a refused call again before giving up", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { rt, words } = setup();
    let refusals = 2;
    rt.reply = () => (refusals-- > 0 ? { ok: false, reason: "limited" } : { w: "LATE" });
    assert.equal(await finish(t, words.pick()), "LATE");
    assert.equal(rt.frames("am:words").length, 3);
    rt.clear();
    rt.reply = () => {
      throw new WordBombError("RATE_LIMITED", "am:words was rejected");
    };
    await assert.rejects(finish(t, words.count("ing")), /kept refusing it: it's busy, or the application used today's quota for count/);
    assert.equal(rt.frames("am:words").length, 4);
  });

  it("reads dictionary info", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ words: 250000, letters: "ABC", hypo: 1, cats: [{ id: "animals", n: 300 }, { id: 5, n: 2 }, { n: 1 }] });
    assert.deepEqual(await words.info("fr-FR"), {
      words: 250000,
      letters: ["A", "B", "C"],
      hypo: true,
      categories: [
        { id: "animals", size: 300 },
        { id: "5", size: 2 },
      ],
    });
    assert.deepEqual(rt.frames("am:words"), [{ op: "info", l: "fr-FR" }]);
    rt.reply = () => ({ words: 9, letters: ["अ", "क्ष"], hypo: false, cats: [] });
    assert.deepEqual((await words.info()).letters, ["अ", "क्ष"]);
  });

  it("maps refusals to error codes", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { rt, words } = setup();
    const cases: Array<[string, string]> = [
      ["limited", "RATE_LIMITED"],
      ["down", "WORDS_DOWN"],
      ["invalid", "INVALID"],
      ["denied", "FORBIDDEN"],
    ];
    for (const [reason, code] of cases) {
      rt.reply = () => ({ ok: false, reason });
      await assert.rejects(finish(t, words.syllables({ kind: "starts", count: [1, 2], n: 1 })), { code });
      await assert.rejects(finish(t, words.info()), { code });
    }
  });

  it("needs Game mode", async () => {
    const { rt, words } = setup(false);
    await assert.rejects(words.syllables({ kind: "contains", count: [1, 2], n: 1 }), { code: "MODE_OFF" });
    await assert.rejects(words.info(), { code: "MODE_OFF" });
    assert.deepEqual(rt.sent, []);
  });
});
