import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { REAL_CLOCK } from "../src/util.js";
import { solves, syllablePool, WordList, WordsClient, type SyllableBatch, type SyllablePool, type SyllableQuery, type SyllableRoll } from "../src/words.js";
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
  return { session, rt, words: new WordsClient(rt, session, "en-US", () => {}) };
}

describe("matching", () => {
  it("counts Korean blocks by their letters, like Word Bomb does", () => {
    assert.equal(solves("\ud559\uad50", "\ud558"), true);
    assert.equal(solves("\ud559\uad50", "\ud558", "ends"), false);
    assert.deepEqual(new WordList(["\ud559\uad50", "\ub098\ubb34"], "ko-KR").candidates("\ud558", { minLength: 2 }), ["\ud559\uad50"]);
  });
});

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
    await assert.rejects(finish(t, words.count("ing")), /kept refusing it: it's busy$/);
    assert.equal(rt.frames("am:words").length, 4);
  });

  it("throws QUOTA_SPENT for a spent daily quota at once, until 00:00 UTC", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 8, 22, 30) });
    const { rt, words } = setup();
    rt.reply = () => ({ ok: false, reason: "quota" });
    await assert.rejects(words.pick(), (e: unknown) => {
      assert.ok(e instanceof WordBombError);
      assert.equal(e.code, "QUOTA_SPENT");
      assert.equal(e.message, "bot.words.pick: the application used today's pick quota, it resets at 00:00 UTC");
      assert.equal(e.retryAfterMs, 90 * 60_000);
      return true;
    });
    await assert.rejects(words.syllables({ kind: "contains", difficulty: [0, 1], n: 1 }), { code: "QUOTA_SPENT", message: /today's syllables quota/ });
    assert.equal(rt.frames("am:words").length, 2, "a spent quota isn't tried again");
  });

  it("takes the wait until the reset from ws2, whose clock decides the day, at most a day, and computes it only when an older ws2 leaves it out", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 8, 23, 59, 59) });
    const { rt, words } = setup();
    for (const [ms, wait] of [
      [4_000, 4_000],
      [0, 0],
      [86_400_000, 86_400_000],
      [86_400_001, 86_400_000],
      [9e15, 86_400_000],
      [-5, 1_000],
      ["4000", 1_000],
      [Number.POSITIVE_INFINITY, 1_000],
      [undefined, 1_000],
    ] as const) {
      rt.reply = () => ({ ok: false, reason: "quota", ms });
      await assert.rejects(words.pick(), { code: "QUOTA_SPENT", retryAfterMs: wait }, String(ms));
    }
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

  it("rolls syllables by difficulty, by count, or by both", async () => {
    const { rt, words } = setup();
    rt.reply = () => ({ r: [{ s: "ING", c: 1200 }] });
    await words.syllables({ kind: "contains", difficulty: [0.5, 0.75], n: 4 });
    await words.syllables({ kind: "ends", difficulty: [0, 1], count: [10, 0], n: 1, common: true });
    assert.deepEqual(rt.frames("am:words"), [
      { op: "syllables", l: "en-US", kind: "contains", diff: [0.5, 0.75], n: 4 },
      { op: "syllables", l: "en-US", kind: "ends", count: [10, 0], diff: [0, 1], n: 1, common: true },
    ]);
    rt.clear();
    await assert.rejects(words.syllables({ kind: "contains", n: 4 }), isCode("INVALID", /^count or difficulty is required, or both$/));
    for (const bad of [[0.8, 0.2], [-0.1, 0.5], [0, 1.5], [Number.NaN, 1], [0.5], "hard"]) {
      await assert.rejects(words.syllables({ kind: "contains", difficulty: bad as [number, number], n: 4 }), isCode("INVALID", /^difficulty is \[min, max\], numbers from 0/), JSON.stringify(bad));
    }
    assert.deepEqual(rt.sent, []);
  });

  it("needs Game mode", async () => {
    const { rt, words } = setup(false);
    await assert.rejects(words.syllables({ kind: "contains", count: [1, 2], n: 1 }), { code: "MODE_OFF" });
    await assert.rejects(words.info(), { code: "MODE_OFF" });
    assert.deepEqual(rt.sent, []);
  });
});

const isCode = (code: string, pattern: RegExp) => (e: unknown) => e instanceof WordBombError && e.code === code && pattern.test(e.message);

type Rolled = SyllableRoll[] | SyllableBatch;

function rolling(answer: (query: SyllableQuery, call: number) => Rolled | Promise<Rolled> = (query, call) => Array.from({ length: query.n }, (_, i) => ({ syllable: `${query.language?.slice(0, 2).toUpperCase()}${call}-${i}`, count: 100 }))) {
  const calls: Array<SyllableQuery & { at: number }> = [];
  const errors: unknown[] = [];
  const syllableBatch = async (query: SyllableQuery): Promise<SyllableBatch> => {
    calls.push({ ...query, exclude: [...(query.exclude ?? [])], at: Date.now() });
    const rolled = await answer(query, calls.length);
    return Array.isArray(rolled) ? { rolls: rolled, all: false } : rolled;
  };
  const words = { syllables: async (query: SyllableQuery) => (await syllableBatch(query)).rolls, syllableBatch };
  return { calls, errors, words, failed: (e: unknown) => errors.push(e) };
}

function windowOf(syllables: () => readonly string[]) {
  return (query: SyllableQuery): SyllableBatch => {
    const skip = new Set(query.exclude);
    const free = syllables().filter((syllable) => !skip.has(syllable));
    return { rolls: free.slice(0, query.n).map((syllable) => ({ syllable, count: 1 })), all: syllables().length <= 600 && free.length < query.n };
  };
}

function xorshift(seed: number): () => number {
  let state = (Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ 0xc2b2ae35) >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4_294_967_296;
  };
}

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RECHECK_MS = 90 * MINUTE_MS;
const FORGET_MS = 2 * HOUR_MS;

class StepClock {
  at = 1_000_000;
  private timers: Array<{ due: number; fn: () => void; dead: boolean }> = [];
  now = () => this.at;
  after = (ms: number, fn: () => void) => {
    const timer = { due: this.at + ms, fn, dead: false };
    this.timers.push(timer);
    return () => {
      timer.dead = true;
    };
  };
  advance(ms: number): void {
    this.at += ms;
    for (const timer of [...this.timers]) {
      if (timer.dead || timer.due > this.at) continue;
      timer.dead = true;
      timer.fn();
    }
    this.timers = this.timers.filter((timer) => !timer.dead);
  }
  stepBack(ms: number): void {
    this.at -= ms;
    for (const timer of this.timers) timer.due -= ms;
  }
}

async function turns(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await settle();
}

describe("bot.words.pool", () => {
  it("rolls through the public words surface with the pool's query", async () => {
    const { rt, words } = setup();
    let call = 0;
    rt.reply = (_, d) => {
      call++;
      return { r: Array.from({ length: Number(d.n) }, (_, i) => ({ s: `${"AB"[call - 1]}${"ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"[i]}`, c: 300 - i })) };
    };
    const pool = words.pool({ difficulty: [0.5, 0.75], length: [2, 3], common: true, size: 8 });
    await pool.ready("fr-FR");
    assert.deepEqual(rt.frames("am:words")[0], { op: "syllables", l: "fr-FR", kind: "contains", diff: [0.5, 0.75], n: 32, len: [2, 3], common: true });
    assert.deepEqual(pool.take("fr-FR"), { syllable: "AA", count: 300 });
    for (let i = 0; i < 27; i++) pool.take("fr-FR");
    await settle();
    assert.deepEqual(rt.frames("am:words")[1]?.x, [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"].map((letter) => `A${letter}`), "the next roll excludes what it handed out and what is queued");
  });

  it("keeps every fresh syllable a call brings and refills at half the size, one call of 32 at a time per language", async () => {
    let hold: (() => void) | null = null;
    const { calls, words, failed } = rolling(async (query, call) => {
      if (call === 3) await new Promise<void>((resolve) => (hold = resolve));
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${call}-${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { count: [100, 0], size: 16 }, failed);
    assert.equal(pool.take("en-US"), null, "the first take starts the queue");
    await settle();
    assert.equal(pool.size("en-US"), 32);
    assert.deepEqual(calls.map((c) => [c.language, c.kind, c.n]), [["en-US", "contains", 32]]);
    for (let i = 0; i < 23; i++) assert.equal(pool.take("en-US")?.syllable, `S1-${i}`);
    await settle();
    assert.equal(calls.length, 1, "9 left is more than half the size");
    pool.take("en-US");
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.n, 32);
    assert.deepEqual(calls[1]?.exclude, Array.from({ length: 32 }, (_, i) => `S1-${i}`));
    assert.equal(pool.size("en-US"), 40);
    for (let i = 0; i < 32; i++) pool.take("en-US");
    await settle();
    assert.equal(calls.length, 3);
    for (let i = 0; i < 5; i++) pool.take("en-US");
    await settle();
    assert.equal(calls.length, 3, "one call in flight per language");
    pool.take("tr-TR");
    await settle();
    assert.deepEqual(calls.map((c) => c.language), ["en-US", "en-US", "en-US", "tr-TR"], "each language rolls on its own");
    hold!();
    await settle();
    assert.equal(pool.size("en-US"), 35, "the 3 left and the 32 the call brought");
  });

  it("asks for at most 32 at once and stops once more than half its size is queued", async () => {
    const { calls, words, failed } = rolling();
    const pool = syllablePool(words, { difficulty: [0, 1], size: 128 }, failed);
    await pool.ready("en-US");
    for (let i = 0; i < 5; i++) await settle();
    assert.deepEqual(calls.map((c) => c.n), [32, 32, 32]);
    assert.equal(pool.size("en-US"), 96);
  });

  it("skips avoided syllables and keeps them for later", async () => {
    const { words, failed } = rolling((query) => ["AN", "BE", "CI", "DO"].slice(0, query.n).map((syllable) => ({ syllable, count: 5 })));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    assert.deepEqual(pool.take("en-US", new Set(["AN", "BE"])), { syllable: "CI", count: 5 });
    assert.equal(pool.take("en-US", ["AN", "BE", "DO"]), null, "nothing left that isn't avoided");
    assert.equal(pool.take("en-US")?.syllable, "AN");
  });

  it("excludes everything queued and as many of the newest syllables it handed out as fit in 200", async () => {
    for (const size of [8, 32, 128]) {
      const taken: string[] = [];
      const seen: Array<{ exclude: string[]; taken: string[]; queued: number }> = [];
      let pool: SyllablePool | null = null;
      const { words, failed } = rolling((query, call) => {
        seen.push({ exclude: [...(query.exclude ?? [])], taken: [...taken], queued: pool?.size("en-US") ?? 0 });
        return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${call}-${i}`, count: 1 }));
      });
      pool = syllablePool(words, { difficulty: [0, 1], size }, failed);
      await pool.ready("en-US");
      for (let i = 0; i < 400; i++) {
        const roll = pool.take("en-US");
        if (roll) taken.push(roll.syllable);
        await settle();
      }
      const last = seen.at(-1)!;
      const recent = 200 - last.queued;
      assert.ok(last.queued >= size / 2, `size ${size}`);
      assert.equal(last.exclude.length, 200, `size ${size}`);
      assert.deepEqual(last.exclude.slice(0, recent), last.taken.slice(-recent), `size ${size}: the newest syllables handed out`);
      assert.ok(last.exclude.slice(recent).every((syllable) => !last.taken.includes(syllable)), `size ${size}: then the whole queue`);
    }
  });

  it("backs off from 1 to 30 seconds after errors and reports each message once", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let failing = true;
    const { calls, errors, words, failed } = rolling((query) => {
      if (failing) throw new WordBombError("WORDS_DOWN", "the server can't look words up right now");
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0.2, 0.4] }, failed);
    for (let ms = 0; ms <= 70_000; ms += 500) {
      assert.equal(pool.take("en-US"), null);
      await settle();
      t.mock.timers.tick(500);
    }
    assert.deepEqual(
      calls.map((c) => c.at - 1_000_000),
      [0, 1000, 3000, 7000, 15000, 31000, 61000],
    );
    assert.equal(errors.length, 1);
    assert.ok(isCode("WORDS_DOWN", /look words up/)(errors[0]));
    failing = false;
    t.mock.timers.tick(30_000);
    assert.equal(pool.take("en-US"), null);
    await settle();
    assert.equal(pool.size("en-US"), 32);
    failing = true;
    for (let i = 0; i < 17; i++) pool.take("en-US");
    await settle();
    t.mock.timers.tick(999);
    pool.take("en-US");
    await settle();
    const after = calls.length;
    t.mock.timers.tick(1);
    pool.take("en-US");
    await settle();
    assert.equal(calls.length, after + 1, "a success starts the backoff over at a second");
  });

  it("lets ready reject with the Words API error, then wait out the backoff for the next try", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let fails = 1;
    const { calls, words, failed } = rolling((query) => {
      if (fails-- > 0) throw new WordBombError("REALTIME_DOWN", "the live connection is reconnecting");
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { count: [50, 500] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "REALTIME_DOWN" });
    let ready = false;
    pool.ready("en-US").then(() => (ready = true));
    await settle();
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1000);
    await settle();
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(ready, true);
    await pool.ready("en-US");
    assert.equal(calls.length, 2, "ready resolves at once while rolls are queued");
  });

  it("keeps trying through RATE_LIMITED, which only means busy", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 8, 23, 0) });
    let busy = 2;
    const { calls, errors, words, failed } = rolling((query) => {
      if (busy-- > 0) throw new WordBombError("RATE_LIMITED", "bot.words.syllables: the server kept refusing it: it's busy");
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "RATE_LIMITED" });
    t.mock.timers.tick(1000);
    assert.equal(pool.take("en-US"), null);
    await settle();
    assert.equal(calls.length, 2, "it tries again after a second, not the next day");
    t.mock.timers.tick(2000);
    await pool.ready("en-US");
    assert.equal(calls.length, 3);
    assert.equal(pool.size("en-US"), 32);
    assert.equal(errors.length, 1);
  });

  it("stops refilling until the next UTC day once the daily quota is spent", async (t) => {
    const lateEvening = Date.UTC(2026, 11, 8, 23, 0);
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: lateEvening });
    const { calls, errors, words, failed } = rolling((query) => {
      if (Date.now() < Date.UTC(2026, 11, 9)) throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: the application used today's syllables quota, it resets at 00:00 UTC");
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "QUOTA_SPENT" });
    for (let i = 0; i < 59; i++) {
      t.mock.timers.tick(60_000);
      pool.take("en-US");
      pool.take("de-DE");
      await settle();
    }
    assert.equal(calls.length, 1);
    await assert.rejects(pool.ready("fr-FR"), { code: "QUOTA_SPENT" });
    assert.equal(errors.length, 1);
    t.mock.timers.tick(60_000);
    await pool.ready("en-US");
    assert.equal(pool.size("en-US"), 32);
  });

  it("stops until the reset ws2 named, and tells every later ready how long is left", async (t) => {
    const midnight = Date.UTC(2026, 11, 9);
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: midnight - 3_600_000 });
    const behind = () => Date.now() - 3_000;
    const { calls, words, failed } = rolling((query) => {
      if (behind() < midnight) throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: the application used today's syllables quota, it resets at 00:00 UTC", undefined, midnight - behind());
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "QUOTA_SPENT", retryAfterMs: 3_603_000 });
    t.mock.timers.tick(3_601_000);
    await assert.rejects(pool.ready("en-US"), { code: "QUOTA_SPENT", message: /today's syllables quota/, retryAfterMs: 2_000 });
    t.mock.timers.tick(1_500);
    await assert.rejects(pool.ready("de-DE"), { code: "QUOTA_SPENT", retryAfterMs: 500 });
    assert.equal(calls.length, 1);
    t.mock.timers.tick(500);
    await pool.ready("en-US");
    assert.equal(calls.length, 2);
  });

  it("waits at most a day for a QUOTA_SPENT that names a longer wait", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.UTC(2026, 11, 8, 12, 0) });
    let spent = true;
    const { calls, words, failed } = rolling((query) => {
      if (spent) throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: the application used today's syllables quota, it resets at 00:00 UTC", undefined, 30 * 86_400_000);
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "QUOTA_SPENT", retryAfterMs: 86_400_000 });
    spent = false;
    t.mock.timers.tick(86_399_999);
    await assert.rejects(pool.ready("en-US"), { code: "QUOTA_SPENT", retryAfterMs: 1 });
    t.mock.timers.tick(1);
    await pool.ready("en-US");
    assert.equal(calls.length, 2);
  });

  it("deals what it rolled again instead of calling once a short roll checked the whole window, and fails NOT_FOUND when nothing fits at all", async () => {
    const all = ["AB", "CD", "EF"];
    const { calls, errors, words, failed } = rolling(windowOf(() => all));
    const pool = syllablePool(words, { difficulty: [0.99, 1], size: 8 }, failed);
    await pool.ready("ja-JP");
    for (let i = 0; i < 3; i++) await settle();
    assert.equal(calls.length, 1, "Words checked every syllable of the window");
    const taken: string[] = [];
    while (calls.length === 1 && taken.length < 1_000) {
      taken.push(pool.take("ja-JP")?.syllable ?? "");
      await settle();
    }
    assert.deepEqual(taken.slice(0, 3), all, "what it rolled first, in the order Words rolled it");
    assert.equal(taken.length, 1_000, "it doesn't ask Words again before the recheck, however many takes");
    assert.ok(taken.every((syllable, i) => syllable && syllable !== taken[i - 1]), "never the same syllable twice in a row");
    assert.deepEqual(new Set(taken), new Set(all));
    assert.deepEqual(errors, []);
    const none = rolling(() => ({ rolls: [], all: true }));
    const empty = syllablePool(none.words, { difficulty: [0, 0.000001] }, none.failed);
    await assert.rejects(empty.ready("en-US"), isCode("NOT_FOUND", /no syllable in en-US fits the pool's query right now/));
    assert.equal(none.errors.length, 1);
  });

  it("drops the syllables a check no longer finds in the window, 31 at a time and the whole window at once when it is small", async () => {
    for (const [width, size] of [[17, 32], [100, 32], [200, 128]] as const) {
      const clock = new StepClock();
      let window = Array.from({ length: width }, (_, i) => `W${i}`);
      const { calls, words, failed } = rolling(windowOf(() => window));
      const pool = syllablePool(words, { difficulty: [0, 1], size }, failed, clock, xorshift(width));
      await pool.ready("en-US");
      for (let i = 0; i < 400; i++) {
        clock.advance(1_000);
        pool.take("en-US");
        await settle();
      }
      const gone = new Set(window.filter((_, i) => i % 7 === 3));
      window = window.filter((syllable) => !gone.has(syllable));
      const before = calls.length;
      clock.advance(RECHECK_MS);
      pool.take("en-US");
      await turns(3 * Math.ceil(width / 31) + 3);
      const late: string[] = [];
      for (let i = 0; i < 300; i++) {
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable, `width ${width}`);
        late.push(syllable);
        await settle();
      }
      assert.deepEqual(late.filter((syllable) => gone.has(syllable)), [], `width ${width} size ${size}`);
      assert.equal(calls.length - before, Math.ceil(width / 31), `width ${width} size ${size}`);
    }
  });

  it("keeps dealing while a check is out", async () => {
    for (const width of [1, 2, 4, 17]) {
      const clock = new StepClock();
      const window = Array.from({ length: width }, (_, i) => `W${i}`);
      let hold: Promise<void> | null = null;
      let release = () => {};
      const { calls, words, failed } = rolling(async (query) => {
        if (hold) await hold;
        return windowOf(() => window)(query);
      });
      const pool = syllablePool(words, { difficulty: [0, 1] }, failed, clock);
      await pool.ready("en-US");
      hold = new Promise<void>((resolve) => (release = resolve));
      clock.advance(RECHECK_MS);
      while (calls.length === 1) {
        assert.ok(pool.take("en-US"));
        await settle();
      }
      const burst: Array<string | null> = [];
      for (let i = 0; i < 40; i++) burst.push(pool.take("en-US")?.syllable ?? null);
      assert.ok(burst.every(Boolean), `width ${width}: ${burst.join(" ")}`);
      assert.equal(calls.length, 2, `width ${width}: one check at a time`);
      release();
      for (let i = 0; i < 3; i++) await settle();
      assert.ok(pool.take("en-US"));
    }
  });

  it("deals what it rolled while a refill is out after a short roll that didn't check the whole window", async () => {
    const window = ["AB", "CD", "EF"];
    let hold: Promise<void> | null = null;
    let release = () => {};
    const { calls, words, failed } = rolling(async (query) => {
      if (hold) await hold;
      return windowOf(() => window)(query).rolls;
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    hold = new Promise<void>((resolve) => (release = resolve));
    const taken: Array<string | null> = [];
    for (let i = 0; i < 20; i++) taken.push(pool.take("en-US")?.syllable ?? null);
    assert.ok(taken.every(Boolean), taken.join(" "));
    await settle();
    assert.equal(calls.length, 2, "one call at a time");
    release();
    for (let i = 0; i < 3; i++) await settle();
  });

  it("asks again once a short roll's fresh syllables went out, at most once per 16 takes, when the roll didn't check the whole window or came from an older Words", async () => {
    const window = Array.from({ length: 5 }, (_, i) => `W${i}`);
    const cut = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const older = { calls: 0, syllables: async (query: SyllableQuery) => (older.calls++, windowOf(() => window)(query).rolls) };
    for (const [words, count] of [[cut.words, () => cut.calls.length], [older, () => older.calls]] as const) {
      const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, () => {});
      await pool.ready("en-US");
      for (let i = 0; i < 3; i++) await settle();
      assert.equal(count(), 1, "a short roll doesn't call again by itself");
      for (let i = 0; i < 40; i++) {
        assert.ok(pool.take("en-US"));
        await settle();
      }
      assert.equal(count(), 3, "a call every 16 takes, and what it rolled before in between");
    }
  });

  it("deals every fresh syllable of a short roll before it asks again", async () => {
    const window = Array.from({ length: 20 }, (_, i) => `W${i}`);
    const { calls, words, failed } = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 32 }, failed);
    await pool.ready("en-US");
    for (let i = 0; i < 19; i++) {
      assert.ok(pool.take("en-US"));
      await turns(3);
    }
    assert.equal(calls.length, 1, "one fresh syllable is still queued");
    assert.ok(pool.take("en-US"));
    await turns(3);
    assert.equal(calls.length, 2);
  });

  it("goes back to rolling after a check that comes back full even when nothing in it is new", async () => {
    const clock = new StepClock();
    const window = Array.from({ length: 100 }, (_, i) => `W${i}`);
    const { calls, words, failed } = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 32 }, failed, clock);
    await pool.ready("en-US");
    clock.advance(RECHECK_MS);
    assert.ok(pool.take("en-US"));
    await turns(3);
    assert.equal(calls.length, 2, "the recheck");
    assert.deepEqual(calls[1]?.exclude, [], "a check of 32 it already had");
    for (let i = 0; i < 15; i++) {
      assert.ok(pool.take("en-US"));
      await turns(3);
    }
    assert.equal(calls.length, 3, "refills once half of size are left, like any wide window");
  });

  it("keeps its 90 minute recheck when a short roll checks early", async () => {
    const clock = new StepClock();
    const window = Array.from({ length: 20 }, (_, i) => `W${i}`);
    const older = { calls: 0, syllables: async (query: SyllableQuery) => (older.calls++, windowOf(() => window)(query).rolls) };
    const pool = syllablePool(older, { difficulty: [0, 1], size: 32 }, () => {}, clock);
    await pool.ready("en-US");
    for (let i = 0; i < 20; i++) {
      clock.advance(3 * MINUTE_MS);
      assert.ok(pool.take("en-US"));
      await turns(3);
    }
    assert.equal(older.calls, 2, "the queue ran out an hour in");
    clock.advance(RECHECK_MS - 60 * MINUTE_MS);
    assert.ok(pool.take("en-US"));
    await turns(3);
    assert.equal(older.calls, 3, "the recheck 90 minutes after the first call");
  });

  it("spends about as many calls on a wide window that rolls short by chance as on any wide window, and hands out what it finds first", async () => {
    const total = 5_000;
    for (const every of [1, 10, 25, 40]) {
      const random = xorshift(every);
      const fits = Array.from({ length: total / every }, (_, i) => `S${i * every}`);
      const { calls, words, failed } = rolling((query) => {
        const skip = new Set(query.exclude);
        const rolls: SyllableRoll[] = [];
        for (let k = 0; k < 600 && rolls.length < query.n; k++) {
          const p = Math.floor(random() * total);
          if (p % every || skip.has(`S${p}`) || rolls.some((roll) => roll.syllable === `S${p}`)) continue;
          rolls.push({ syllable: `S${p}`, count: 1 });
        }
        return { rolls, all: false };
      });
      const pool = syllablePool(words, { difficulty: [0, 1] }, failed, REAL_CLOCK, xorshift(every + 1));
      await pool.ready("en-US");
      await settle();
      const before = calls.length;
      const first = new Set<string>();
      for (let i = 0; i < 1_000; i++) {
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable, `1 in ${every}: take ${i}`);
        if (i < 100) first.add(syllable);
        await settle();
      }
      assert.ok(calls.length - before <= 1_000 / 16 + 2, `1 in ${every}: ${calls.length - before} calls for 1000 takes`);
      assert.ok(first.size >= Math.min(90, fits.length * 0.4), `1 in ${every}: ${first.size} different in the first 100 takes`);
    }
  });

  it("asks again for a language whose first roll came back empty, after the usual backoff", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    let window: string[] = [];
    const { calls, words, failed } = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
    await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" });
    window = ["AB", "CD"];
    let state = "waiting";
    pool.ready("en-US").then(() => (state = "ready"));
    await settle();
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1_000);
    await settle();
    await settle();
    assert.equal(state, "ready");
    assert.equal(calls.length, 2);
    assert.equal(pool.take("en-US")?.syllable, "AB");
  });

  it("takes Words' word that nothing fits as an answer, and asks again only at the recheck or once the language is cleared", async () => {
    const clock = new StepClock();
    let window: string[] = [];
    const { calls, errors, words, failed } = rolling(windowOf(() => window));
    const pool = syllablePool(words, { difficulty: [0, 1] }, failed, clock);
    await assert.rejects(pool.ready("en-US"), isCode("NOT_FOUND", /no syllable in en-US fits/));
    window = ["AB", "CD"];
    for (let i = 0; i < 200; i++) {
      clock.advance(5_000);
      assert.equal(pool.take("en-US"), null);
      await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" });
    }
    assert.equal(calls.length, 1, "no call for 1,000 seconds of takes and readies");
    assert.equal(errors.length, 1, "reported once");
    clock.advance(RECHECK_MS - 1_000_000);
    await pool.ready("en-US");
    assert.equal(calls.length, 2);
    assert.equal(pool.take("en-US")?.syllable, "AB");
    window = [];
    pool.clear("en-US");
    await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" });
    window = ["EF"];
    await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" });
    pool.clear("en-US");
    await pool.ready("en-US");
    assert.equal(calls.length, 4);
    assert.equal(pool.take("en-US")?.syllable, "EF");
  });

  it("doesn't trust a roll that was out when its language was cleared", async () => {
    const window = ["AB", "CD", "EF"];
    let hold: Promise<void> | null = null;
    let release = () => {};
    const { calls, words, failed } = rolling(async (query) => {
      if (!hold) return windowOf(() => window)(query);
      await hold;
      return { rolls: [], all: true };
    });
    const clock = new StepClock();
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock);
    await pool.ready("en-US");
    hold = new Promise<void>((resolve) => (release = resolve));
    clock.advance(RECHECK_MS);
    while (calls.length === 1) {
      pool.take("en-US");
      await settle();
    }
    pool.clear("en-US");
    let state = "waiting";
    pool.ready("en-US").then(
      () => (state = "ready"),
      (e: unknown) => (state = String(e)),
    );
    hold = null;
    release();
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(state, "ready");
    assert.equal(calls.length, 3, "it asks again with the cleared language's exclude");
    assert.deepEqual(calls[2]?.exclude, []);
    assert.ok(pool.take("en-US"));
  });

  it("learns from ws2 whether a roll checked the whole window", async () => {
    for (const all of [true, undefined]) {
      const { rt, words } = setup();
      rt.reply = (_, d) => {
        const skip = new Set(Array.isArray(d.x) ? d.x : []);
        return { r: ["AB", "CD", "EF"].filter((s) => !skip.has(s)).map((s) => ({ s, c: 5 })), ...(all === undefined ? {} : { all }) };
      };
      const pool = words.pool({ difficulty: [0, 1], size: 8 });
      await pool.ready("en-US");
      for (let i = 0; i < 40; i++) {
        assert.ok(pool.take("en-US"), `all ${all}`);
        await settle();
      }
      assert.equal(rt.frames("am:words").length, all ? 1 : 3, `all ${all}`);
    }
  });

  it("spends a few calls an hour on any narrow window at any pace, and goes back to rolling once a check comes back full", async () => {
    for (const [width, size] of [[17, 32], [65, 128], [201, 128], [201, 32], [9, 8]] as const) {
      const clock = new StepClock();
      let window = Array.from({ length: width }, (_, i) => `W${i}`);
      const { calls, words, failed } = rolling(windowOf(() => window));
      const pool = syllablePool(words, { difficulty: [0, 1], size }, failed, clock);
      await pool.ready("en-US");
      await settle();
      const before = calls.length;
      const last = new Map<string, number>();
      let gap = Infinity;
      for (let i = 0; i < 1_000; i++) {
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable, `width ${width} size ${size}: take ${i}`);
        gap = Math.min(gap, i - (last.get(syllable) ?? -Infinity));
        last.set(syllable, i);
        clock.advance(i % 2 ? 2_000 : 18_000);
        await settle();
      }
      assert.ok(calls.length - before <= 10 + 2 * Math.ceil(width / 31), `width ${width} size ${size}: ${calls.length - before} calls for 1000 takes in 2 hours 47 minutes`);
      assert.ok(gap >= Math.min(width, size) / 2, `width ${width} size ${size}: a syllable came back after ${gap} takes`);
      window = Array.from({ length: 2_000 }, (_, i) => `X${i}`);
      clock.advance(RECHECK_MS);
      while (!pool.take("en-US")?.syllable.startsWith("X")) await settle();
      const rolled = calls.length;
      for (let i = 0; i < 64; i++) {
        pool.take("en-US");
        await settle();
      }
      assert.ok(calls.length > rolled, `width ${width} size ${size}: rolls again from Words once the window grew`);
    }
  });

  it("never keeps a game on one prompt, and deals every syllable that fits a wide window that keeps rolling short", async () => {
    const random = xorshift(7);
    const total = 20_000;
    const { calls, words, failed } = rolling((query) => {
      const skip = new Set(query.exclude);
      const rolls: SyllableRoll[] = [];
      for (let k = 0; k < 600 && rolls.length < query.n; k++) {
        const p = Math.floor(random() * total);
        if (p % 40 || skip.has(`S${p}`) || rolls.some((roll) => roll.syllable === `S${p}`)) continue;
        rolls.push({ syllable: `S${p}`, count: 1 });
      }
      return { rolls, all: false };
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 32 }, failed, new StepClock(), xorshift(8));
    await pool.ready("en-US");
    let current = "";
    const dealt = new Set<string>();
    for (let i = 0; i < 3_000; i++) {
      const next = pool.take("en-US", [current])?.syllable;
      assert.ok(next && next !== current, `solve ${i}: ${current} then ${next}`);
      dealt.add(next);
      current = next;
      await settle();
    }
    for (let i = 0; i < 3_000; i++) {
      const next = pool.take("en-US")?.syllable;
      assert.ok(next && next !== current, `take ${i}: ${current} twice in a row`);
      current = next;
      await settle();
    }
    assert.ok(calls.length <= 6_000 / 16 + 1, `${calls.length} calls, one per half the size`);
    assert.ok(dealt.size >= 480, `${dealt.size} of the 500 that fit`);
  });

  it("resolves ready while it knows syllables, even when the refill that was out comes back empty", async () => {
    let release = () => {};
    const { calls, errors, words, failed } = rolling(async (query, call) => {
      if (call === 1) return { rolls: Array.from({ length: query.n }, (_, i) => ({ syllable: `W${i}`, count: 1 })), all: false };
      await new Promise<void>((resolve) => (release = resolve));
      return { rolls: [], all: false };
    });
    const pool = syllablePool(words, { difficulty: [0.5, 0.75], size: 8 }, failed);
    await pool.ready("en-US");
    const taken: Array<string | null> = [];
    for (let i = 0; i < 28; i++) taken.push(pool.take("en-US")?.syllable ?? null);
    await settle();
    assert.ok(taken.every(Boolean), taken.join(" "));
    const waiting = pool.ready("en-US");
    release();
    await waiting;
    assert.ok(pool.take("en-US"));
    assert.equal(calls.length, 2);
    assert.deepEqual(errors, []);
  });

  it("forgets syllables Words hasn't rolled for 2 hours, even on a wide window that never says it checked everything", async () => {
    const clock = new StepClock();
    const random = xorshift(11);
    const total = 5_000;
    const gone = new Set<string>();
    const { words, failed } = rolling((query) => {
      const skip = new Set(query.exclude);
      const rolls: SyllableRoll[] = [];
      for (let k = 0; k < 600 && rolls.length < query.n; k++) {
        const p = Math.floor(random() * total);
        const syllable = `S${p}`;
        if (p % 40 || gone.has(syllable) || skip.has(syllable) || rolls.some((roll) => roll.syllable === syllable)) continue;
        rolls.push({ syllable, count: 1 });
      }
      return { rolls, all: false };
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 32 }, failed, clock, xorshift(12));
    await pool.ready("en-US");
    const play = async (takes: number) => {
      const out: string[] = [];
      for (let i = 0; i < takes; i++) {
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable);
        out.push(syllable);
        clock.advance(3_000);
        await settle();
      }
      return out;
    };
    await play(300);
    for (let p = 0; p < total; p += 80) gone.add(`S${p}`);
    const soon = await play(2_700);
    const late = await play(600);
    assert.ok(soon.some((syllable) => gone.has(syllable)), "what it knew stays for a while");
    assert.deepEqual(late.filter((syllable) => gone.has(syllable)), []);
    assert.ok(new Set(late).size >= 60, `${new Set(late).size} of the 62 still in the window`);
  });

  it("forgets what Words hasn't rolled for 2 hours only when a roll comes back, and takes it out of the queue too", async () => {
    const clock = new StepClock();
    let window = Array.from({ length: 2_000 }, (_, i) => `S${i}`);
    const { calls, words, failed } = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 128 }, failed, clock, xorshift(21));
    await pool.ready("en-US");
    await turns(5);
    assert.equal(pool.size("en-US"), 96);
    assert.ok(pool.take("en-US")?.syllable.startsWith("S"));
    await turns(3);
    const before = calls.length;
    clock.advance(FORGET_MS + MINUTE_MS);
    window = Array.from({ length: 2_000 }, (_, i) => `N${i}`);
    await pool.ready("en-US");
    assert.equal(calls.length, before, "two hours of nothing forgets nothing");
    assert.ok(pool.take("en-US")?.syllable.startsWith("S"), "the take that rechecks still deals what it knew");
    await turns(3);
    assert.deepEqual(calls[before]?.exclude, [], "nothing it knows was confirmed in the last 90 minutes");
    const later: Array<string | null> = [];
    for (let i = 0; i < 40; i++) {
      later.push(pool.take("en-US")?.syllable ?? null);
      await turns(2);
    }
    assert.ok(later.every((syllable) => syllable?.startsWith("N")), later.join(" "));
  });

  it("keeps what a check left out of exclude however long nobody took, and repeats a syllable only when Words says it's the whole window", async () => {
    const clock = new StepClock();
    const first = Array.from({ length: 601 }, (_, i) => `X${i}`);
    const later = ["X5", ...Array.from({ length: 63 }, (_, i) => `Y${i}`)];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const { calls, words, failed } = rolling(async (query, call) => {
      if (call >= 5) throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: spent", undefined, 3 * HOUR_MS);
      if (call === 2) await held;
      return windowOf(() => (call === 1 ? first : later))(query);
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 128 }, failed, clock, xorshift(41));
    await pool.ready("en-US");
    clock.advance(MINUTE_MS);
    release();
    await turns(6);
    const lane = lanesOf(pool).get("en-US");
    assert.equal(lane?.known.size, 95, "32 from the wide window, then the 63 new ones of the window of 64");
    assert.equal(calls.length, 3);
    clock.advance(FORGET_MS + MINUTE_MS);
    assert.equal(pool.take("en-US")?.syllable, "X0");
    await turns(4);
    assert.equal([...(calls[3]?.exclude ?? [])].length, 64, "the check leaves out the 31 confirmed longest ago");
    assert.equal(calls.length, 5, "then checks the next 31, and finds the quota spent");
    assert.equal(lane?.known.size, 65, "it drops the 30 the check didn't find and keeps the 64 it left out");
    const taken: string[] = [];
    for (let i = 0; i < 48; i++) {
      clock.advance(150_000);
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `take ${i}`);
      assert.notEqual(syllable, taken.at(-1), `take ${i} repeats ${syllable}`);
      taken.push(syllable);
      await turns(2);
    }
    assert.ok(taken.every((syllable) => later.includes(syllable)), taken.join(" "));
  });

  it("deals the one syllable it can still deal twice in a row only once Words says the window holds just that one", async () => {
    for (const found of [[], ["Y"]]) {
      const clock = new StepClock();
      const { calls, words, failed } = rolling((query, call) => {
        if (call === 1) return Array.from({ length: 32 }, (_, i) => ({ syllable: `S${i}`, count: 1 }));
        if (call === 2) return { rolls: [], all: true };
        if (call === 3) return { rolls: found.map((syllable) => ({ syllable, count: 1 })), all: true };
        throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: spent", undefined, 3 * HOUR_MS);
      });
      const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock, xorshift(47));
      await pool.ready("en-US");
      for (let i = 0; i < 32; i++) {
        pool.take("en-US");
        clock.advance(1000);
        await turns(2);
      }
      clock.advance(RECHECK_MS);
      const dealt = [pool.take("en-US")?.syllable];
      await turns(6);
      assert.equal(calls.length, 4, "a refill, a check, and the next check finds the quota spent");
      assert.equal([...(calls[2]?.exclude ?? [])].length, 1, "the check left out the one Words confirmed last");
      const known = [...(lanesOf(pool).get("en-US")?.known.keys() ?? [])];
      assert.equal(known.length, found.length + 1);
      const avoid = known.filter((syllable) => !found.includes(syllable));
      for (let i = 0; i < 4; i++) dealt.push(pool.take("en-US", found.length ? avoid : undefined)?.syllable);
      for (let i = 1; i < dealt.length; i++) assert.ok(dealt[i] === undefined || dealt[i] !== dealt[i - 1], `${found.length} found: ${dealt.join(" ")}`);
    }
  });

  it("keeps what a refill left out of exclude when the clock jumps while it is out", async () => {
    const clock = new StepClock();
    let window = Array.from({ length: 1_000 }, (_, i) => `X${i}`);
    let release = () => {};
    const { calls, words, failed } = rolling(async (query, call) => {
      if (call === 2) await new Promise<void>((resolve) => (release = resolve));
      if (call >= 3) throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: spent", undefined, 3 * HOUR_MS);
      return windowOf(() => window)(query);
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 32 }, failed, clock, xorshift(42));
    await pool.ready("en-US");
    const taken: string[] = [];
    for (let i = 0; i < 16; i++) taken.push(pool.take("en-US")?.syllable ?? "");
    await turns(2);
    assert.equal(calls.length, 2, "the refill is out");
    clock.advance(FORGET_MS + MINUTE_MS);
    window = [...Array.from({ length: 16 }, (_, i) => `X${16 + i}`), "N0"];
    release();
    await turns(8);
    assert.equal([...(calls[1]?.exclude ?? [])].length, 32);
    assert.equal(calls.length, 3, "the check after it finds the quota spent");
    assert.equal(lanesOf(pool).get("en-US")?.known.size, 33, "it keeps the 32 the refill left out");
    for (let i = 0; i < 17; i++) {
      clock.advance(60_000);
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `take ${i}`);
      assert.notEqual(syllable, taken.at(-1), `take ${i} repeats ${syllable}`);
      taken.push(syllable);
      await turns(3);
    }
    assert.deepEqual(taken.slice(16).sort(), [...window].sort());
  });

  it("forgets what left a narrow window of an older Words 2 hours after Words last rolled it, though every check that could have had it comes back empty", async () => {
    const clock = new StepClock();
    let window = Array.from({ length: 200 }, (_, i) => `A${i}`);
    const older = { syllables: async (query: SyllableQuery) => windowOf(() => window)(query).rolls };
    const pool = syllablePool(older, { difficulty: [0, 1], size: 8 }, () => {}, clock, xorshift(43));
    await pool.ready("en-US");
    for (let i = 0; i < 300; i++) {
      pool.take("en-US");
      clock.advance(5_000);
      await turns(2);
    }
    window = Array.from({ length: 17 }, (_, i) => `B${i}`);
    const changed = clock.at;
    let last = 0;
    for (let i = 0; i < 2_000; i++) {
      if (pool.take("en-US")?.syllable.startsWith("A")) last = clock.at - changed;
      clock.advance(5_000);
      await turns(2);
    }
    assert.ok(last > 0 && last <= FORGET_MS + 2 * MINUTE_MS, `the last one went out ${last / MINUTE_MS} minutes after the window changed`);
  });

  it("rechecks a whole window every 90 minutes at any pace", async () => {
    const clock = new StepClock();
    let window = Array.from({ length: 20 }, (_, i) => `W${i}`);
    const { calls, words, failed } = rolling(windowOf(() => window));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock, xorshift(22));
    await pool.ready("en-US");
    await turns(3);
    const taken: string[] = [];
    for (let minute = 1; minute <= 270; minute++) {
      clock.advance(60_000);
      if (minute === 5) window = window.filter((syllable) => syllable !== "W3");
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `minute ${minute}`);
      taken.push(syllable);
      await turns(2);
    }
    assert.equal(calls.length, 4, "the first roll, then one check at 90, 180 and 270 minutes");
    assert.ok(calls.slice(1).every((call) => [...(call.exclude ?? [])].length === 0), "a window under 32 is checked whole");
    assert.deepEqual(taken.slice(90).filter((syllable) => syllable === "W3"), []);
  });

  it("notices a whole window of one growing at the usual pace", async () => {
    let window = ["AB"];
    const { calls, words, failed } = rolling(windowOf(() => window));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    const taken: string[] = [];
    for (let i = 0; i < 40; i++) {
      if (i === 10) window = ["AB", "CD"];
      taken.push(pool.take("en-US")?.syllable ?? "");
      await turns(3);
    }
    assert.deepEqual(taken.slice(0, 10), Array.from({ length: 10 }, () => "AB"), "the only syllable, again and again");
    assert.equal(taken.indexOf("CD"), 32, taken.join(" "));
    assert.equal(calls.length, 2, "a check every 32 takes while it knows one, as often as a wide window refills");
    const still = rolling(windowOf(() => ["EF"]));
    const one = syllablePool(still.words, { difficulty: [0, 1], size: 8 }, still.failed);
    await one.ready("en-US");
    for (let i = 0; i < 70; i++) {
      assert.equal(one.take("en-US")?.syllable, "EF", `take ${i}`);
      await turns(3);
    }
    assert.deepEqual(still.calls.map((call) => call.exclude), [[], [], []], "each call checks the whole window");
  });

  it("chains checks on a whole window until every syllable it knows was confirmed in the last 90 minutes", async () => {
    const clock = new StepClock();
    let window = Array.from({ length: 100 }, (_, i) => `W${i}`);
    const gone = new Set(Array.from({ length: 10 }, (_, i) => `W${i * 10}`));
    const { calls, words, failed } = rolling(windowOf(() => window));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 128 }, failed, clock, xorshift(23));
    await pool.ready("en-US");
    for (let i = 0; i < 40; i++) {
      pool.take("en-US");
      await turns(2);
    }
    assert.equal(lanesOf(pool).get("en-US")?.known.size, 100);
    const learned = calls.length;
    const taken: string[] = [];
    for (let step = 1; step <= 80; step++) {
      clock.advance(3 * MINUTE_MS);
      if (step === 10) window = window.filter((syllable) => !gone.has(syllable));
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `minute ${3 * step}`);
      taken.push(syllable);
      await turns(4);
      if (step === 30) assert.ok(calls.length - learned >= 3, `${calls.length - learned} checks at 90 minutes`);
    }
    assert.ok(calls.length - learned <= 10, `${calls.length - learned} checks in 4 hours`);
    assert.deepEqual(taken.slice(30).filter((syllable) => gone.has(syllable)), []);
  });

  it("doesn't queue again what it dealt in the last 200, it only counts it as still there", async () => {
    const clock = new StepClock();
    const window = Array.from({ length: 16 }, (_, i) => `W${i}`);
    const { words, failed } = rolling(() => window.map((syllable) => ({ syllable, count: 1 })));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock, xorshift(24));
    await pool.ready("en-US");
    const last = new Map<string, number>();
    let shortest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 240; i++) {
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `take ${i}`);
      const at = last.get(syllable);
      if (at !== undefined) shortest = Math.min(shortest, i - at);
      last.set(syllable, i);
      clock.advance(30_000);
      await turns(2);
    }
    assert.equal(shortest, 15, "from the oldest eighth of the 16 it keeps dealing");
  });

  it("checks again at once the syllables it forgot when a roll first shows the whole window", async () => {
    const clock = new StepClock();
    const window = Array.from({ length: 60 }, (_, i) => `W${i}`);
    let says = false;
    const { calls, words, failed } = rolling((query) => {
      const batch = windowOf(() => window)(query);
      return { rolls: batch.rolls, all: says && batch.all };
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock, xorshift(26));
    await pool.ready("en-US");
    for (let i = 0; i < 60; i++) {
      assert.ok(pool.take("en-US"));
      await turns(2);
    }
    clock.advance(FORGET_MS + MINUTE_MS);
    says = true;
    const before = calls.length;
    const later = new Set<string>();
    for (let i = 0; i < 60; i++) {
      later.add(pool.take("en-US")?.syllable ?? "");
      await turns(3);
    }
    assert.ok(later.size >= 55, `${later.size} of the 60 dealt again`);
    assert.ok(calls.length - before <= 4, `${calls.length - before} calls`);
  });

  it("spends a call per 32 takes on a window just above what Words checks whole, queueing what it dealt over 200 takes ago", async () => {
    for (const size of [8, 32, 128]) {
      const clock = new StepClock();
      const random = xorshift(size);
      const window = Array.from({ length: 232 }, (_, i) => `W${i}`);
      const { calls, words, failed } = rolling((query) => {
        const skip = new Set(query.exclude);
        const free = window.filter((syllable) => !skip.has(syllable)).sort(() => random() - 0.5);
        return { rolls: free.slice(0, query.n).map((syllable) => ({ syllable, count: 1 })), all: free.length < query.n };
      });
      const pool = syllablePool(words, { difficulty: [0, 1], size }, failed, clock, xorshift(size + 1));
      await pool.ready("en-US");
      const last = new Map<string, number>();
      let shortest = Number.POSITIVE_INFINITY;
      let before = 0;
      for (let i = 0; i < 3_000; i++) {
        if (i === 1_000) before = calls.length;
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable, `size ${size}: take ${i}`);
        const at = last.get(syllable);
        if (at !== undefined) shortest = Math.min(shortest, i - at);
        last.set(syllable, i);
        clock.advance(2_000);
        await turns(2);
      }
      assert.ok(calls.length - before <= 2_000 / 30, `size ${size}: ${calls.length - before} calls for 2000 takes`);
      assert.ok(shortest > 200, `size ${size}: a syllable came back after ${shortest} takes`);
    }
  });

  it("goes back to rolling after a check that comes back full of syllables it dealt lately, so a wide window keeps its gaps at any pace", async () => {
    const clock = new StepClock();
    const random = xorshift(27);
    const total = 1_000;
    const { words, failed } = rolling((query) => {
      const skip = new Set(query.exclude);
      const rolls: SyllableRoll[] = [];
      for (let k = 0; k < 600 && rolls.length < query.n; k++) {
        const syllable = `S${Math.floor(random() * total)}`;
        if (skip.has(syllable) || rolls.some((roll) => roll.syllable === syllable)) continue;
        rolls.push({ syllable, count: 1 });
      }
      return { rolls, all: false };
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 128 }, failed, clock, xorshift(28));
    await pool.ready("en-US");
    const last = new Map<string, number>();
    let shortest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 1_500; i++) {
      const syllable = pool.take("en-US")?.syllable;
      assert.ok(syllable, `take ${i}`);
      const at = last.get(syllable);
      if (at !== undefined) shortest = Math.min(shortest, i - at);
      last.set(syllable, i);
      clock.advance(10_000);
      await turns(3);
    }
    assert.ok(shortest > 200, `a syllable came back after ${shortest} takes`);
  });

  it("keeps its own time when the clock steps back", async () => {
    const clock = new StepClock();
    const { calls, words, failed } = rolling(windowOf(() => ["AB", "CD", "EF"]));
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, clock, xorshift(25));
    await pool.ready("en-US");
    pool.take("en-US");
    clock.stepBack(3 * HOUR_MS);
    for (let minute = 1; minute <= 91; minute++) {
      clock.advance(60_000);
      assert.ok(pool.take("en-US"));
      await turns(2);
    }
    assert.equal(calls.length, 2, "a check 90 minutes later by the pool's own clock");
  });

  it("deals the only syllable of an older Words once, then null until the window grows", async () => {
    let window = ["AB"];
    const older = { calls: 0, syllables: async (query: SyllableQuery) => (older.calls++, windowOf(() => window)(query).rolls) };
    const pool = syllablePool(older, { difficulty: [0, 1], size: 8 }, () => {});
    await pool.ready("en-US");
    assert.equal(pool.take("en-US")?.syllable, "AB");
    for (let i = 0; i < 12; i++) {
      assert.equal(pool.take("en-US"), null, "the only syllable it knows is the one it just dealt");
      await turns(2);
    }
    assert.ok(older.calls <= 6, `${older.calls} calls`);
    window = ["AB", "CD"];
    const next: Array<string | null> = [];
    for (let i = 0; i < 5; i++) {
      next.push(pool.take("en-US")?.syllable ?? null);
      await turns(2);
    }
    assert.ok(next.includes("CD"), next.join(" "));
  });

  it("clears one language or all of them", async () => {
    const { calls, words, failed } = rolling();
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    await pool.ready("tr-TR");
    pool.take("en-US");
    pool.clear("en-US");
    assert.deepEqual([pool.size("en-US"), pool.size("tr-TR")], [0, 32]);
    await pool.ready("en-US");
    assert.deepEqual(calls.at(-1)?.exclude, [], "a cleared language forgets what it handed out");
    pool.clear();
    assert.deepEqual([pool.size("en-US"), pool.size("tr-TR")], [0, 0]);
    const asked = calls.length;
    await turns(3);
    assert.equal(calls.length, asked, "nobody waits, so it doesn't ask");
    assert.equal(pool.size("de-DE"), 0);
    pool.clear("de-DE");
    assert.equal(lanesOf(pool).has("de-DE"), false, "size and clear don't start a language");
  });

  it("asks at once for a cleared language someone waits on, even during a backoff", async () => {
    const { calls, words, failed } = rolling((query, call) => {
      if (call === 1) throw new WordBombError("WORDS_DOWN", "down");
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${call}-${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed, new StepClock(), xorshift(29));
    await assert.rejects(pool.ready("en-US"), { code: "WORDS_DOWN" });
    let state = "waiting";
    pool.ready("en-US").then(() => (state = "ready"));
    await turns(3);
    assert.equal(calls.length, 1, "a second of backoff first");
    pool.clear("en-US");
    await turns(3);
    assert.equal(state, "ready", "a cleared language starts over without the backoff");
    assert.equal(calls.length, 2);
  });

  it("checks the query and languages", () => {
    const { words, failed } = rolling();
    assert.throws(() => syllablePool(words, {}, failed), isCode("INVALID", /^count or difficulty is required/));
    assert.throws(() => syllablePool(words, { difficulty: [0.5, 0.1] }, failed), isCode("INVALID", /^difficulty is/));
    assert.throws(() => syllablePool(words, { count: [0, 9] }, failed), isCode("INVALID", /^count is/));
    assert.throws(() => syllablePool(words, { count: [1, 9], kind: "middle" as "contains" }, failed), isCode("INVALID", /^kind is one of/));
    for (const size of [7, 129, 8.5]) assert.throws(() => syllablePool(words, { count: [1, 9], size }, failed), isCode("INVALID", /^size must be a whole number from 8 to 128/));
    const pool = syllablePool(words, { count: [1, 9], size: 8 }, failed);
    assert.throws(() => pool.take(" "), isCode("INVALID", /^language must be a language/));
    assert.throws(() => pool.size(""), { code: "INVALID" });
  });
});

const FUZZ_WIDTHS = [1, 2, 3, 17, 31, 127, 220, 1_000, 5_000, 20_000];
const FUZZ_SIZES = [8, 32, 128];
const FUZZ_CASES = FUZZ_WIDTHS.length * FUZZ_SIZES.length;
const FUZZ_STEPS = 2_000;
const FUZZ_LANGUAGES = ["en-US", "fr-FR", "tr-TR"];
const FUZZ_RATES = [1_000, 10_000, 30_000, 60_000, 120_000];
const SLOW_MS = 2 * HOUR_MS;
const IDLES_MS = [30 * MINUTE_MS, HOUR_MS, 2 * HOUR_MS, 3 * HOUR_MS];

interface LaneView {
  known: Map<string, unknown>;
  queue: string[];
  handedAt: Map<string, number>;
  handed: number;
}

interface Heard {
  generation: number;
  rolled: Map<string, number>;
  asked: Map<string, number>;
  one: string | null;
  last: string;
}

function lanesOf(pool: SyllablePool): Map<string, LaneView> {
  return (pool as unknown as { lanes: Map<string, LaneView> }).lanes;
}

function gapFloor(width: number): number {
  return width > 200 ? 201 : width - Math.ceil((width - 1) / 8) + 1;
}

async function fuzz(seed: number): Promise<string[]> {
  const random = xorshift(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const index = (seed - 1) % FUZZ_CASES;
  const width = FUZZ_WIDTHS[index % FUZZ_WIDTHS.length] ?? 1;
  const size = FUZZ_SIZES[Math.floor(index / FUZZ_WIDTHS.length)] ?? 8;
  const hasAll = seed <= FUZZ_CASES;
  const every = width >= 1_000 && random() < 0.6 ? pick([10, 25, 40, 1_000]) : 1;
  let cut = random() < 0.3 ? 0.2 : 0;
  const lag = pick([0, 0, 1, 2, 5]);
  let failRate = pick([0, 0, 0.02, 0.1]);
  let emptyRate = pick([0, 0, 0.02, 0.1]);
  const config = `width ${width}${every > 1 ? ` 1/${every}` : ""} size ${size} ${hasAll ? "all" : "older"} lag ${lag} fail ${failRate} empty ${emptyRate} cut ${cut}`;
  const problems: string[] = [];
  let phase = "chaos";
  const problem = (text: string) => {
    if (problems.length < 5) problems.push(`seed ${seed} [${config}] ${phase}: ${text}`);
  };
  let window = Array.from({ length: width }, (_, i) => `S${i}`);
  const present = new Set(window);
  const fits = (syllable: string) => Number(syllable.slice(1)) % every === 0;
  const fitting = () => window.filter(fits).length;
  const sparse = () => fitting() * Math.min(1, 600 / window.length) < 2;
  let outage: "quota" | "down" | null = null;
  let quotaMs = 20_000;
  let maxExclude = 0;
  const calls = new Map<string, number>();
  let pending: Array<{ resolve: () => void; age: number }> = [];
  const clock = new StepClock();
  let skew = 0;
  const time = () => clock.at + skew;
  const heard = new Map<string, Heard>(FUZZ_LANGUAGES.map((language) => [language, { generation: 0, rolled: new Map(), asked: new Map(), one: null, last: "" }]));
  const ear = (language: string) => heard.get(language) as Heard;
  const forget = (language: string) => {
    const ears = ear(language);
    ears.generation++;
    ears.rolled.clear();
    ears.asked.clear();
    ears.one = null;
    ears.last = "";
  };
  const unconfirmed = (ears: Heard, syllable: string, at: number) => (ears.asked.get(syllable) ?? at) - at;
  const known = (language: string) => {
    const ears = ear(language);
    return [...ears.rolled].filter(([syllable, at]) => present.has(syllable) && unconfirmed(ears, syllable, at) < FORGET_MS).map(([syllable]) => syllable);
  };
  const compute = (query: SyllableQuery): SyllableBatch => {
    const skip = new Set(query.exclude ?? []);
    const total = window.length;
    const positions: number[] = [];
    if (total <= 600) {
      positions.push(...Array.from({ length: total }, (_, i) => i));
      for (let i = positions.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [positions[i], positions[j]] = [positions[j] ?? 0, positions[i] ?? 0];
      }
    } else {
      const seen = new Set<number>();
      while (positions.length < 600) {
        const p = Math.floor(random() * total);
        if (seen.has(p)) continue;
        seen.add(p);
        positions.push(p);
      }
    }
    let all = total <= 600;
    const stop = cut && random() < cut ? Math.floor(random() * positions.length) : -1;
    const rolls: SyllableRoll[] = [];
    for (let k = 0; k < positions.length; k++) {
      if (k === stop) {
        all = false;
        break;
      }
      const syllable = window[positions[k] ?? 0] ?? "";
      if (skip.has(syllable) || !fits(syllable)) continue;
      rolls.push({ syllable, count: 1 });
      if (rolls.length >= query.n) {
        all = false;
        break;
      }
    }
    return { rolls, all };
  };
  const asking = new Map<string, number>();
  const syllableBatch = async (query: SyllableQuery): Promise<SyllableBatch> => {
    const language = query.language ?? "";
    const generation = asking.get(language) ?? ear(language).generation;
    calls.set(language, (calls.get(language) ?? 0) + 1);
    maxExclude = Math.max(maxExclude, [...(query.exclude ?? [])].length);
    const r = random();
    let answer: () => SyllableBatch;
    if (outage === "quota") {
      const spent = new WordBombError("QUOTA_SPENT", "bot.words.syllables: spent", undefined, quotaMs);
      answer = () => {
        throw spent;
      };
    } else if (outage === "down" || r < failRate) {
      answer = () => {
        throw new WordBombError("WORDS_DOWN", "bot.words.syllables: down");
      };
    } else if (r < failRate + emptyRate) {
      answer = () => ({ rolls: [], all: false });
    } else {
      const computed = compute(query);
      answer = () => computed;
    }
    if (lag > 0) await new Promise<void>((resolve) => pending.push({ resolve, age: 0 }));
    const batch = answer();
    const ears = ear(language);
    if (generation === ears.generation) {
      const excluded = new Set(query.exclude);
      const told = hasAll && batch.all;
      for (const syllable of ears.rolled.keys()) if (!excluded.has(syllable)) ears.asked.set(syllable, time());
      for (const roll of batch.rolls) {
        ears.rolled.set(roll.syllable, time());
        ears.asked.set(roll.syllable, time());
      }
      ears.one = told && !excluded.size && batch.rolls.length === 1 ? (batch.rolls[0]?.syllable ?? null) : null;
    }
    return batch;
  };
  const syllables = async (query: SyllableQuery) => (await syllableBatch(query)).rolls;
  const tick = () => {
    const keep: typeof pending = [];
    for (const call of pending) {
      call.age++;
      if (call.age >= lag || random() < 0.2) call.resolve();
      else keep.push(call);
    }
    pending = keep;
  };
  const flush = () => {
    for (const call of pending) call.resolve();
    pending = [];
  };
  const pool = syllablePool(hasAll ? { syllables, syllableBatch } : { syllables }, { difficulty: [0, 1], size }, () => {}, clock, xorshift(seed + 99));
  type Inner = { language: string; waiting: unknown };
  const inner = pool as unknown as Record<"check" | "refill", (lane: Inner, now: number) => unknown> & { answer(lane: Inner, error: unknown): void };
  for (const name of ["check", "refill"] as const) {
    const call = inner[name].bind(pool);
    inner[name] = (lane, now) => {
      asking.set(lane.language, ear(lane.language).generation);
      return call(lane, now);
    };
  }
  const answer = inner.answer.bind(pool);
  inner.answer = (lane, error) => {
    const free = lane.waiting && error !== null ? known(lane.language) : [];
    if (free.length) problem(`ready(${lane.language}) rejected ${(error as WordBombError).code} though Words rolled ${free.length} it still knows, like ${free[0]}`);
    answer(lane, error);
  };
  const lane = (language: string) => lanesOf(pool).get(language);
  const takers = new Map<string, string[]>();
  const readies = new Set<Promise<void>>();
  const leave = (syllables: string[]) => {
    for (const syllable of syllables) present.delete(syllable);
    window = window.filter((syllable) => present.has(syllable));
  };
  let born = width;
  const reshape = () => {
    const kept = pick([0, 0.02, 0.5, 0.9]);
    leave(window.filter(() => random() >= kept));
    const grown = Array.from({ length: Math.floor(random() * Math.min(width, 300)) + pick([0, 1, 2]) }, () => `S${born++}`);
    window.push(...grown);
    for (const syllable of grown) present.add(syllable);
  };
  const ready = (language: string) => {
    const settled = pool.ready(language).then(
      () => {},
      () => {},
    );
    readies.add(settled);
    settled.finally(() => readies.delete(settled));
  };
  const take = (language: string, avoid?: string[]) => {
    const ears = ear(language);
    const view = lane(language);
    const handed = view?.handed ?? 0;
    const queued = new Map((view?.queue ?? []).map((syllable) => [syllable, view?.handedAt.get(syllable)]));
    const got = pool.take(language, avoid);
    const avoided = new Set(avoid);
    if (!got) {
      const free = known(language).filter((syllable) => syllable !== ears.last && !avoided.has(syllable));
      if (free.length) problem(`take(${language}) returned null though Words rolled ${free.length} it could deal, like ${free[0]}`);
      return null;
    }
    const syllable = got.syllable;
    const at = ears.rolled.get(syllable);
    if (avoided.has(syllable)) problem(`take(${language}) dealt ${syllable}, which was in avoid`);
    const before = queued.get(syllable);
    const spaced = (at: number | undefined) => at === undefined || handed - at > 200;
    if (!spaced(before) && [...queued].some(([queuedSyllable, queuedAt]) => queuedSyllable !== ears.last && !avoided.has(queuedSyllable) && spaced(queuedAt))) problem(`take(${language}) dealt ${syllable} again ${handed - (before ?? 0)} handouts after the last time while the queue held one it could deal`);
    if (syllable === ears.last && ears.one !== syllable) problem(`take(${language}) dealt ${syllable} twice in a row while the window has ${fitting()}`);
    if (at === undefined) problem(`take(${language}) dealt ${syllable}, which Words never rolled for it`);
    else if (!present.has(syllable) && unconfirmed(ears, syllable, at) >= FORGET_MS) problem(`take(${language}) dealt ${syllable} after it left the window and a roll that could have had it came back ${FORGET_MS / MINUTE_MS} minutes after Words last rolled it`);
    ears.last = syllable;
    return syllable;
  };
  const inspect = () => {
    for (const language of FUZZ_LANGUAGES) {
      const view = lane(language);
      if (!view) continue;
      if (view.known.size > 400) problem(`${language} knows ${view.known.size} syllables`);
      const ears = ear(language);
      const missing = known(language).filter((syllable) => !view.known.has(syllable));
      const capped = missing.length ? ([...ears.rolled.values()].sort((a, b) => b - a)[400] ?? Number.NEGATIVE_INFINITY) : 0;
      const lost = missing.find((syllable) => (ears.rolled.get(syllable) ?? 0) > capped);
      if (lost !== undefined) problem(`${language} forgot ${lost}, which no roll that could have had it left out for ${FORGET_MS / MINUTE_MS} minutes`);
      if (new Set(view.queue).size !== view.queue.length || view.queue.some((syllable) => !view.known.has(syllable))) problem(`${language} has a bad queue`);
    }
  };
  const play = async (duration: number, rates: readonly number[]) => {
    const end = clock.at + duration;
    const next = rates.map((rate) => clock.at + rate);
    for (;;) {
      const soonest = Math.min(...next);
      if (soonest > end) break;
      const i = next.indexOf(soonest);
      clock.advance(soonest - clock.at);
      flush();
      await turns(2);
      take(FUZZ_LANGUAGES[i] ?? "");
      next[i] = soonest + (rates[i] ?? HOUR_MS);
      await turns(2);
      inspect();
    }
    clock.advance(end - clock.at);
    flush();
    await turns(2);
  };

  const quotaStep = Math.floor(FUZZ_STEPS * (0.1 + 0.6 * random()));
  const dropStep = Math.floor(FUZZ_STEPS * (0.2 + 0.3 * random()));
  const shrinkStep = Math.floor(FUZZ_STEPS * (0.5 + 0.3 * random()));
  const backStep = Math.floor(FUZZ_STEPS * random());
  for (const language of FUZZ_LANGUAGES) ready(language);
  for (let step = 0; step < FUZZ_STEPS; step++) {
    if (step === quotaStep) outage = "quota";
    if (step === quotaStep + 200) outage = null;
    if (step === dropStep && width > 2) leave(window.filter((_, i) => i % 7 === 3));
    if (step === shrinkStep && width > 2) leave(window.slice(Math.ceil(window.length * 0.6)));
    if (step === backStep) {
      take(pick(FUZZ_LANGUAGES));
      const back = Math.floor(random() * HOUR_MS);
      clock.stepBack(back);
      skew += back;
      take(pick(FUZZ_LANGUAGES));
    }
    const a = random();
    if (a < 0.65) {
      const language = pick(FUZZ_LANGUAGES);
      const who = `${language}#${Math.floor(random() * 3)}`;
      const mine = takers.get(who) ?? [];
      const got = take(language, random() < 0.5 ? mine.slice(-3) : undefined);
      if (got) takers.set(who, [...mine, got].slice(-10));
    } else if (a < 0.7) {
      ready(pick(FUZZ_LANGUAGES));
    } else if (a < 0.7015) {
      const language = pick(FUZZ_LANGUAGES);
      forget(language);
      pool.clear(language);
    } else if (a < 0.702) {
      for (const language of FUZZ_LANGUAGES) forget(language);
      pool.clear();
    } else if (a < 0.7035) {
      clock.advance(pick(IDLES_MS) + Math.floor(random() * 10 * MINUTE_MS));
    } else if (a < 0.7055) {
      reshape();
    } else if (a < 0.85) {
      tick();
    } else if (a < 0.95) {
      clock.advance(Math.floor(random() * 800));
    } else {
      await turns(1 + Math.floor(random() * 3));
    }
    if (step % 3 === 0) await turns(1);
    inspect();
  }
  if (maxExclude > 200) problem(`excluded ${maxExclude} syllables in one call`);

  phase = "recovery";
  failRate = 0;
  emptyRate = 0;
  cut = 0;
  outage = null;
  for (let i = 0; i < 10; i++) {
    flush();
    clock.advance(10_000);
    await turns(3);
  }
  if (readies.size) problem(`${readies.size} ready calls never settled on their own`);
  for (const language of FUZZ_LANGUAGES) {
    let state = "pending";
    pool.ready(language).then(
      () => (state = "ready"),
      (e: unknown) => (state = `rejected ${(e as WordBombError).code}`),
    );
    for (let i = 0; i < 40 && state === "pending"; i++) {
      flush();
      clock.advance(5_000);
      await turns(3);
    }
    if (state !== "ready" && !sparse()) problem(`${language}: ready ${state} once Words answered again`);
    const before = calls.get(language) ?? 0;
    for (let i = 0; i < 401 && (calls.get(language) ?? 0) === before; i++) {
      take(language);
      flush();
      clock.advance(100);
      await turns(2);
    }
    if ((calls.get(language) ?? 0) === before) {
      clock.advance(RECHECK_MS);
      take(language);
      await turns(2);
    }
    if ((calls.get(language) ?? 0) === before) problem(`${language} didn't ask Words in 401 takes, nor at the first take after the recheck`);
  }

  const asked = () => [...calls.values()].reduce((sum, n) => sum + n, 0);
  for (const kind of seed % 2 ? (["quota", "down"] as const) : (["down", "quota"] as const)) {
    phase = kind === "quota" ? "quota spent" : "outage";
    await play(10 * MINUTE_MS, [5_000, 5_000, 5_000]);
    const outageMs = FORGET_MS + (5 + Math.floor(random() * 30)) * MINUTE_MS;
    const before = asked();
    outage = kind;
    quotaMs = outageMs;
    await play(outageMs, [pick([10_000, 30_000]), 60_000, 120_000]);
    if (kind === "quota" && asked() - before > FUZZ_LANGUAGES.length) problem(`asked Words ${asked() - before} times while its quota was spent`);
    outage = null;
  }

  phase = "slow";
  const rates = [...FUZZ_RATES].sort(() => random() - 0.5).slice(0, FUZZ_LANGUAGES.length);
  const slowBefore = FUZZ_LANGUAGES.map((language) => calls.get(language) ?? 0);
  await play(SLOW_MS, rates);
  FUZZ_LANGUAGES.forEach((language, i) => {
    const rate = rates[i] ?? HOUR_MS;
    if (rate < 30_000 || sparse()) return;
    const perHour = ((calls.get(language) ?? 0) - (slowBefore[i] ?? 0)) / (SLOW_MS / HOUR_MS);
    const allowed = HOUR_MS / rate / 16 + 4 + Math.ceil(Math.min(fitting(), 231) / 31);
    if (perHour > allowed) problem(`${language} asked Words ${perHour} times an hour taking every ${rate / 1000} seconds, more than ${allowed}`);
  });

  phase = "steady";
  const lastAt = new Map(FUZZ_LANGUAGES.map((language) => [language, new Map<string, number>()]));
  const shortest = new Map(FUZZ_LANGUAGES.map((language) => [language, Number.POSITIVE_INFINITY]));
  for (let i = 0; i < 700; i++) {
    for (const language of FUZZ_LANGUAGES) {
      const got = take(language);
      const seen = lastAt.get(language) ?? new Map<string, number>();
      if (!got) continue;
      const at = seen.get(got);
      if (at !== undefined && i >= 300) shortest.set(language, Math.min(shortest.get(language) ?? 0, i - at));
      seen.set(got, i);
    }
    clock.advance(2_000);
    flush();
    await turns(2);
    inspect();
  }
  if (!sparse() && fitting() > 1 && (every === 1 || window.length <= 600)) {
    for (const language of FUZZ_LANGUAGES) {
      const gap = shortest.get(language) ?? 0;
      if (gap < gapFloor(fitting())) problem(`${language} dealt a syllable again after ${gap} takes, where a window of ${fitting()} allows ${gapFloor(fitting())}`);
    }
  }
  return problems;
}

describe("bot.words.pool under seeded random load", () => {
  for (let seed = 1; seed <= 2 * FUZZ_CASES; seed++) {
    it(`keeps its promises with seed ${seed}`, async () => {
      assert.deepEqual(await fuzz(seed), []);
    });
  }
});
