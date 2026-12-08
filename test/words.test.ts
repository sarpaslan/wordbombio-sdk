import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { WordBombError } from "../src/errors.js";
import { syllablePool, WordsClient, type SyllableBatch, type SyllablePool, type SyllableQuery, type SyllableRoll } from "../src/words.js";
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
      return { r: Array.from({ length: Number(d.n) }, (_, i) => ({ s: `${"AB"[call - 1]}${"ABCDEFGH"[i]}`, c: 300 - i })) };
    };
    const pool = words.pool({ difficulty: [0.5, 0.75], length: [2, 3], common: true, size: 8 });
    await pool.ready("fr-FR");
    assert.deepEqual(rt.frames("am:words")[0], { op: "syllables", l: "fr-FR", kind: "contains", diff: [0.5, 0.75], n: 8, len: [2, 3], common: true });
    assert.deepEqual(pool.take("fr-FR"), { syllable: "AA", count: 300 });
    for (let i = 0; i < 3; i++) pool.take("fr-FR");
    await settle();
    assert.deepEqual(rt.frames("am:words")[1]?.x, ["AA", "AB", "AC", "AD", "AE", "AF", "AG", "AH"], "the next roll excludes what it handed out and what is queued");
  });

  it("keeps a queue per language and refills it at half the size, one call at a time", async () => {
    let hold: (() => void) | null = null;
    const { calls, words, failed } = rolling(async (query, call) => {
      if (call === 3) await new Promise<void>((resolve) => (hold = resolve));
      return Array.from({ length: query.n }, (_, i) => ({ syllable: `S${call}-${i}`, count: 1 }));
    });
    const pool = syllablePool(words, { count: [100, 0], size: 16 }, failed);
    assert.equal(pool.take("en-US"), null, "the first take starts the queue");
    await settle();
    assert.equal(pool.size("en-US"), 16);
    assert.deepEqual(calls.map((c) => [c.language, c.kind, c.n]), [["en-US", "contains", 16]]);
    for (let i = 0; i < 7; i++) assert.equal(pool.take("en-US")?.syllable, `S1-${i}`);
    await settle();
    assert.equal(calls.length, 1, "9 left is more than half");
    pool.take("en-US");
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]?.n, 8);
    assert.deepEqual(calls[1]?.exclude, [...Array.from({ length: 8 }, (_, i) => `S1-${i}`), ...Array.from({ length: 8 }, (_, i) => `S1-${i + 8}`)]);
    assert.equal(pool.size("en-US"), 16);
    for (let i = 0; i < 9; i++) pool.take("en-US");
    await settle();
    assert.equal(calls.length, 3);
    for (let i = 0; i < 5; i++) pool.take("en-US");
    await settle();
    assert.equal(calls.length, 3, "one call in flight per language");
    pool.take("tr-TR");
    await settle();
    assert.deepEqual(calls.map((c) => c.language), ["en-US", "en-US", "en-US", "tr-TR"], "each language rolls on its own");
    assert.equal(calls[2]?.n, 8, "how many it asks for is set when it asks");
    hold!();
    await settle();
    assert.equal(pool.size("en-US"), 10);
  });

  it("asks for at most 32 at once and stops at the size", async () => {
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

  it("deals what it rolled again instead of calling until 250 takes later once a short roll checked the whole window, and fails NOT_FOUND when nothing fits at all", async () => {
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
    assert.equal(taken.length, 250, "it asks Words again 250 takes after the last call");
    assert.equal(calls[1]?.n, 32);
    assert.ok(taken.every((syllable, i) => syllable && syllable !== taken[i - 1]), "never the same syllable twice in a row");
    assert.deepEqual(new Set(taken), new Set(all));
    assert.deepEqual(errors, []);
    const none = rolling(() => ({ rolls: [], all: true }));
    const empty = syllablePool(none.words, { difficulty: [0, 0.000001] }, none.failed);
    await assert.rejects(empty.ready("en-US"), isCode("NOT_FOUND", /no syllable in en-US fits the pool's query right now/));
    assert.equal(none.errors.length, 1);
  });

  it("drops the syllables a check no longer finds in the window, the whole window at once when it is small", async () => {
    for (const [width, size, takes] of [[17, 32, 260], [100, 32, 1_300], [200, 128, 2_300]] as const) {
      let window = Array.from({ length: width }, (_, i) => `W${i}`);
      const { calls, words, failed } = rolling(windowOf(() => window));
      const pool = syllablePool(words, { difficulty: [0, 1], size }, failed);
      await pool.ready("en-US");
      for (let i = 0; i < 400; i++) {
        pool.take("en-US");
        await settle();
      }
      const gone = new Set(window.filter((_, i) => i % 7 === 3));
      window = window.filter((syllable) => !gone.has(syllable));
      const before = calls.length;
      for (let i = 0; i < takes; i++) {
        pool.take("en-US");
        await settle();
      }
      const late: string[] = [];
      for (let i = 0; i < 300; i++) {
        const syllable = pool.take("en-US")?.syllable;
        assert.ok(syllable, `width ${width}`);
        late.push(syllable);
        await settle();
      }
      assert.deepEqual(late.filter((syllable) => gone.has(syllable)), [], `width ${width} size ${size}`);
      assert.ok(calls.length - before <= Math.ceil((takes + 300) / 250) + 1, `width ${width} size ${size}: ${calls.length - before} calls`);
    }
  });

  it("keeps dealing while a check is out", async () => {
    for (const width of [1, 2, 4, 17]) {
      const window = Array.from({ length: width }, (_, i) => `W${i}`);
      let hold: Promise<void> | null = null;
      let release = () => {};
      const { calls, words, failed } = rolling(async (query) => {
        if (hold) await hold;
        return windowOf(() => window)(query);
      });
      const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
      await pool.ready("en-US");
      hold = new Promise<void>((resolve) => (release = resolve));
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
    for (let i = 0; i < 12; i++) taken.push(pool.take("en-US")?.syllable ?? null);
    assert.ok(taken.every(Boolean), taken.join(" "));
    await settle();
    assert.equal(calls.length, 2, "one call at a time");
    release();
    for (let i = 0; i < 3; i++) await settle();
  });

  it("rolls once per half its size after a short roll that didn't check the whole window, or from an older Words that doesn't say", async () => {
    const window = Array.from({ length: 5 }, (_, i) => `W${i}`);
    const cut = rolling((query) => ({ ...windowOf(() => window)(query), all: false }));
    const older = { calls: 0, syllables: async (query: SyllableQuery) => (older.calls++, windowOf(() => window)(query).rolls) };
    for (const [words, count] of [[cut.words, () => cut.calls.length], [older, () => older.calls]] as const) {
      const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, () => {});
      await pool.ready("en-US");
      for (let i = 0; i < 3; i++) await settle();
      assert.equal(count(), 1, "a short roll doesn't call again by itself");
      for (let i = 0; i < 20; i++) {
        assert.ok(pool.take("en-US"));
        await settle();
      }
      assert.equal(count(), 6, "a call every 4 takes, and what it rolled before in between");
    }
  });

  it("spends no more calls on a wide window that rolls short by chance than on any wide window, and hands out what it finds first", async () => {
    const total = 5_000;
    for (const every of [10, 25, 40]) {
      const fits = Array.from({ length: total / every }, (_, i) => `S${i * every}`);
      const { calls, words, failed } = rolling((query) => {
        const skip = new Set(query.exclude);
        const rolls: SyllableRoll[] = [];
        for (let k = 0; k < 600 && rolls.length < query.n; k++) {
          const p = Math.floor(Math.random() * total);
          if (p % every || skip.has(`S${p}`) || rolls.some((roll) => roll.syllable === `S${p}`)) continue;
          rolls.push({ syllable: `S${p}`, count: 1 });
        }
        return { rolls, all: false };
      });
      const pool = syllablePool(words, { difficulty: [0, 1] }, failed);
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
      assert.ok(calls.length - before <= 63, `1 in ${every}: ${calls.length - before} calls for 1000 takes`);
      assert.ok(first.size >= Math.min(90, fits.length * 0.4), `1 in ${every}: ${first.size} different in the first 100 takes`);
    }
  });

  it("asks again for a language whose first roll came back empty, after the usual backoff", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    for (const all of [false, true]) {
      let window: string[] = [];
      const { calls, words, failed } = rolling((query) => ({ ...windowOf(() => window)(query), all: all && !window.length }));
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
      assert.equal(state, "ready", `all ${all}`);
      assert.equal(calls.length, 2);
      assert.equal(pool.take("en-US")?.syllable, "AB");
    }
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
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    hold = new Promise<void>((resolve) => (release = resolve));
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
      for (let i = 0; i < 10; i++) {
        assert.ok(pool.take("en-US"), `all ${all}`);
        await settle();
      }
      assert.equal(rt.frames("am:words").length, all ? 1 : 3, `all ${all}`);
    }
  });

  it("spends well under a call per 10 takes on any narrow window, and goes back to rolling once a check comes back full", async () => {
    for (const [width, size] of [[17, 32], [65, 128], [201, 128], [201, 32], [9, 8]] as const) {
      let window = Array.from({ length: width }, (_, i) => `W${i}`);
      const { calls, words, failed } = rolling(windowOf(() => window));
      const pool = syllablePool(words, { difficulty: [0, 1], size }, failed);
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
        await settle();
      }
      assert.ok(calls.length - before <= 20, `width ${width} size ${size}: ${calls.length - before} calls for 1000 takes`);
      assert.ok(gap >= Math.min(width, size) / 2, `width ${width} size ${size}: a syllable came back after ${gap} takes`);
      window = Array.from({ length: 2_000 }, (_, i) => `X${i}`);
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
    for (let i = 0; i < 9; i++) taken.push(pool.take("en-US")?.syllable ?? null);
    await settle();
    assert.ok(taken.every(Boolean), taken.join(" "));
    const waiting = pool.ready("en-US");
    release();
    await waiting;
    assert.ok(pool.take("en-US"));
    assert.equal(calls.length, 2);
    assert.deepEqual(errors, []);
  });

  it("forgets syllables Words hasn't rolled for 30 minutes, even on a wide window that never says it checked everything", async () => {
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
    const soon = await play(600);
    const late = await play(600);
    assert.ok(soon.some((syllable) => gone.has(syllable)), "what it knew stays for a while");
    assert.deepEqual(late.filter((syllable) => gone.has(syllable)), []);
    assert.ok(new Set(late).size >= 60, `${new Set(late).size} of the 62 still in the window`);
  });

  it("clears one language or all of them", async () => {
    const { calls, words, failed } = rolling();
    const pool = syllablePool(words, { difficulty: [0, 1], size: 8 }, failed);
    await pool.ready("en-US");
    await pool.ready("tr-TR");
    pool.take("en-US");
    pool.clear("en-US");
    assert.deepEqual([pool.size("en-US"), pool.size("tr-TR")], [0, 8]);
    await pool.ready("en-US");
    assert.deepEqual(calls.at(-1)?.exclude, [], "a cleared language forgets what it handed out");
    pool.clear();
    assert.deepEqual([pool.size("en-US"), pool.size("tr-TR")], [0, 0]);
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
const FUZZ_SEEDS = FUZZ_WIDTHS.length * FUZZ_SIZES.length;
const FUZZ_STEPS = 3_000;
const FUZZ_LANGUAGES = ["en-US", "fr-FR", "tr-TR"];
const FRESH_MS = 30 * 60_000;

interface LaneView {
  known: Map<string, unknown>;
  queue: string[];
  last: string;
}

function lanesOf(pool: SyllablePool): Map<string, LaneView> {
  return (pool as unknown as { lanes: Map<string, LaneView> }).lanes;
}

async function fuzz(seed: number): Promise<string[]> {
  const random = xorshift(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
  const width = FUZZ_WIDTHS[(seed - 1) % FUZZ_WIDTHS.length] ?? 1;
  const size = FUZZ_SIZES[Math.floor((seed - 1) / FUZZ_WIDTHS.length) % FUZZ_SIZES.length] ?? 8;
  const hasAll = random() < 0.7;
  const every = width >= 1_000 && random() < 0.6 ? pick([10, 25, 40, 1_000]) : 1;
  let cut = random() < 0.3 ? 0.2 : 0;
  const lag = pick([0, 0, 1, 2, 5]);
  let failRate = pick([0, 0, 0.02, 0.1]);
  let emptyRate = pick([0, 0, 0.02, 0.1]);
  const config = `width ${width}${every > 1 ? ` 1/${every}` : ""} size ${size} ${hasAll ? "all" : "older"} lag ${lag} fail ${failRate} empty ${emptyRate} cut ${cut}`;
  const problems: string[] = [];
  const problem = (text: string) => {
    if (problems.length < 5) problems.push(`seed ${seed} [${config}] ${text}`);
  };
  let window = Array.from({ length: width }, (_, i) => `S${i}`);
  const fits = (syllable: string) => Number(syllable.slice(1)) % every === 0;
  const fitting = () => window.filter(fits).length;
  const sparse = () => fitting() * Math.min(1, 600 / window.length) < 2;
  let quota = false;
  let maxExclude = 0;
  const calls = new Map<string, number>();
  let pending: Array<{ resolve: () => void; age: number }> = [];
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
  const syllableBatch = async (query: SyllableQuery): Promise<SyllableBatch> => {
    const language = query.language ?? "";
    calls.set(language, (calls.get(language) ?? 0) + 1);
    maxExclude = Math.max(maxExclude, [...(query.exclude ?? [])].length);
    const r = random();
    let answer: () => SyllableBatch;
    if (quota) answer = () => {
      throw new WordBombError("QUOTA_SPENT", "bot.words.syllables: spent", undefined, 20_000);
    };
    else if (r < failRate) answer = () => {
      throw new WordBombError("WORDS_DOWN", "bot.words.syllables: down");
    };
    else if (r < failRate + emptyRate) answer = () => ({ rolls: [], all: false });
    else {
      const computed = compute(query);
      answer = () => computed;
    }
    if (lag > 0) await new Promise<void>((resolve) => pending.push({ resolve, age: 0 }));
    return answer();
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
  const clock = new StepClock();
  const pool = syllablePool(hasAll ? { syllables, syllableBatch } : { syllables }, { difficulty: [0, 1], size }, () => {}, clock, xorshift(seed + 99));
  const lane = (language: string) => lanesOf(pool).get(language);
  const lastBy = new Map<string, string>();
  const takers = new Map<string, string[]>();
  const readies = new Set<Promise<void>>();
  const gone = new Map<string, number>();
  const leave = (syllables: string[]) => {
    for (const syllable of syllables) gone.set(syllable, clock.at);
    window = window.filter((syllable) => !gone.has(syllable));
  };
  const quotaStep = Math.floor(FUZZ_STEPS * (0.1 + 0.6 * random()));
  const dropStep = Math.floor(FUZZ_STEPS * (0.2 + 0.3 * random()));
  const shrinkStep = Math.floor(FUZZ_STEPS * (0.5 + 0.3 * random()));
  const ready = (language: string) => {
    const settled = pool.ready(language).then(
      () => {},
      (e: unknown) => {
        const knew = lane(language)?.known.size ?? 0;
        if (knew) problem(`ready(${language}) rejected ${(e as WordBombError).code} while it knew ${knew} syllables`);
      },
    );
    readies.add(settled);
    settled.finally(() => readies.delete(settled));
  };
  const take = (language: string, avoid?: string[]) => {
    const before = lane(language)?.last ?? "";
    const got = pool.take(language, avoid);
    const after = lane(language);
    const avoided = new Set(avoid);
    if (!got) {
      const free = [...(after?.known.keys() ?? [])].filter((syllable) => syllable !== before && !avoided.has(syllable));
      if (free.length) problem(`take(${language}) returned null while it knew ${free.length} syllables it could deal, like ${free[0]}`);
      return null;
    }
    if (avoided.has(got.syllable)) problem(`take(${language}) dealt ${got.syllable}, which was in avoid`);
    if (got.syllable === lastBy.get(language) && fitting() > 1) problem(`take(${language}) dealt ${got.syllable} twice in a row`);
    lastBy.set(language, got.syllable);
    return got.syllable;
  };
  for (const language of FUZZ_LANGUAGES) ready(language);
  for (let step = 0; step < FUZZ_STEPS; step++) {
    if (step === quotaStep || step === quotaStep + 200) quota = step === quotaStep;
    if (step === dropStep && width > 2) leave(window.filter((_, i) => i % 7 === 3));
    if (step === shrinkStep && width > 2) leave(window.slice(Math.ceil(window.length * 0.6)));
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
      pool.clear(language);
      lastBy.delete(language);
    } else if (a < 0.702) {
      pool.clear();
      lastBy.clear();
    } else if (a < 0.85) {
      tick();
    } else if (a < 0.95) {
      clock.advance(Math.floor(random() * 800));
    } else {
      await turns(1 + Math.floor(random() * 3));
    }
    if (step % 3 === 0) await turns(1);
    for (const language of FUZZ_LANGUAGES) {
      const view = lane(language);
      if (!view) continue;
      if (view.known.size > 400) problem(`${language} knows ${view.known.size} syllables`);
      if (view.queue.length > size || new Set(view.queue).size !== view.queue.length || view.queue.some((syllable) => !view.known.has(syllable))) problem(`${language} has a bad queue`);
    }
  }
  if (maxExclude > 200) problem(`excluded ${maxExclude} syllables in one call`);
  failRate = 0;
  emptyRate = 0;
  cut = 0;
  quota = false;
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
    if ((calls.get(language) ?? 0) === before) problem(`${language} didn't ask Words in 401 takes or 40 seconds`);
  }
  for (let minute = 0; minute < 40; minute++) {
    for (const language of FUZZ_LANGUAGES) {
      for (let i = 0; i < 20; i++) {
        const got = take(language);
        if (!got && fitting() > 1 && !sparse()) problem(`${language} returned null in steady play on a window of ${fitting()}`);
        flush();
        await turns(2);
      }
      const stale = [...(lane(language)?.known.keys() ?? [])].filter((syllable) => clock.at - (gone.get(syllable) ?? Infinity) > FRESH_MS);
      if (stale.length) problem(`${language} still knows ${stale[0]} more than ${FRESH_MS / 60_000} minutes after it left the window`);
    }
    clock.advance(60_000);
  }
  return problems;
}

describe("bot.words.pool under seeded random load", () => {
  for (let seed = 1; seed <= FUZZ_SEEDS; seed++) {
    it(`keeps its promises with seed ${seed}`, async () => {
      assert.deepEqual(await fuzz(seed), []);
    });
  }
});
