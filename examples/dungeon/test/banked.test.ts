import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AnchorKind, AnchorQuery, CountQuery, PickQuery, SyllableQuery, SyllableRoll, WordsInfo } from "@wordbombio/sdk";
import { letterCount } from "../src/game/letters.js";
import { DungeonRng } from "../src/game/rng.js";
import { rollRuneOrFallback, startAsks, type RuneSource } from "../src/game/runes.js";
import { DG_RUNE } from "../src/game/shared.js";
import { BANK, BankedWords, type WordsApi } from "../src/words/banked.js";
import type { Anchor } from "../src/words/source.js";
import { EN, words } from "./helpers.js";

class FakeApi implements WordsApi {
  readonly calls: string[] = [];
  busiest = 0;
  private busy = 0;
  private readonly rng = new DungeonRng(5);

  private async answer<T>(op: string, reply: () => T): Promise<T> {
    this.calls.push(op);
    this.busiest = Math.max(this.busiest, ++this.busy);
    await new Promise((resolve) => setImmediate(resolve));
    this.busy--;
    return reply();
  }

  syllables(query: SyllableQuery): Promise<SyllableRoll[]> {
    return this.answer("syllables", () => {
      const language = query.language ?? EN;
      const ask = { kind: query.kind, count: query.count, length: query.length, real: query.real, n: query.n };
      if (query.disjoint) return (words.syllableSet(language, ask, this.rng) ?? []).map((syllable) => ({ syllable, count: words.containing(language, syllable) }));
      const skip = new Set(query.exclude);
      return this.rng.shuffle(words.syllables(language, ask).filter((r) => !skip.has(r.syllable))).slice(0, query.n);
    });
  }

  anchors<K extends AnchorKind>(query: AnchorQuery<K>): Promise<Anchor<K>[]> {
    return this.answer("anchors", () => words.anchors(query.language ?? EN, { kind: query.kind, count: query.count, need: query.need ?? 0 }).slice(0, query.n));
  }

  pick(query: PickQuery = {}): Promise<string | null> {
    return this.answer("pick", () => {
      const { language = EN, exclude, ...ask } = query;
      const skip = new Set(exclude);
      return words.pick(language, ask, this.rng, (w) => !skip.has(w));
    });
  }

  count(pattern: string, query: CountQuery = {}): Promise<number> {
    return this.answer("count", () => {
      const language = query.language ?? EN;
      const [start = "", length = "0"] = pattern.split("=");
      assert.ok(Array.from(start).length <= 4 && Number(length) >= Array.from(start).length + 2, `count pattern ${pattern} breaks the Words API rules`);
      return words.words(language).filter((w) => w.startsWith(start) && letterCount(w, language) === Number(length)).length;
    });
  }

  info(language?: string): Promise<WordsInfo> {
    return this.answer("info", () => {
      const info = words.info(language ?? EN);
      assert.ok(info);
      return info;
    });
  }
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
};

function source(banked: BankedWords): RuneSource {
  return { locale: EN, rng: new DungeonRng(9), words: banked, remaining: (s) => banked.containing(EN, s), used: () => false };
}

describe("dungeon words on the SDK", () => {
  it("warms a language with a handful of requests and rolls runes from the banks after that", async () => {
    const api = new FakeApi();
    const banked = new BankedWords(api);
    await banked.warm(EN);
    await banked.fill(EN, startAsks(banked, EN));
    assert.deepEqual(api.calls.sort(), ["info", "syllables", "syllables", "syllables"]);
    const rune = rollRuneOrFallback(DG_RUNE.CONTAINS, 0, source(banked));
    assert.equal(rune.kind, DG_RUNE.CONTAINS);
    const banks = startAsks(banked, EN).flatMap((ask) => banked.syllables(EN, ask).map((r) => r.syllable));
    assert.ok(banks.includes(rune.a), "the roll came from a bank");
    assert.ok(banked.containing(EN, rune.a) > 0, "the bank remembers how many words hold the syllable");
  });

  it("falls back to contains while a bank fills, then rolls the wanted rune", async () => {
    const banked = new BankedWords(new FakeApi());
    await banked.warm(EN);
    await banked.fill(EN, startAsks(banked, EN));
    const early = rollRuneOrFallback(DG_RUNE.ECHO, 0, source(banked));
    assert.equal(early.kind, DG_RUNE.CONTAINS);
    await settle();
    const later = rollRuneOrFallback(DG_RUNE.ECHO, 0, source(banked));
    assert.equal(later.kind, DG_RUNE.ECHO);
    assert.ok(words.check(EN, later.a).valid);
  });

  it("builds exact torch starts from picks and counts that keep to the count rules", async () => {
    const banked = new BankedWords(new FakeApi());
    await banked.warm(EN);
    assert.deepEqual(banked.exactStarts(EN, { size: 2, length: [3, 9], need: 8 }), []);
    for (let i = 0; i < 10; i++) await settle();
    const entries = banked.exactStarts(EN, { size: 2, length: [3, 9], need: 8 });
    assert.ok(entries.length > 0);
    for (const entry of entries) {
      const [start = "", n = "0"] = entry.split("=");
      assert.equal(start.length, 2);
      assert.ok(Number(n) >= 4 && words.words(EN).filter((w) => w.startsWith(start) && letterCount(w, EN) === Number(n)).length >= 8);
    }
  });

  it("keeps at most two requests in flight and no more than the budget in one window", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    const api = new FakeApi();
    const banked = new BankedWords(api);
    await banked.warm(EN);
    for (let n = 1; n <= 40; n++) banked.syllables(EN, { kind: "contains", count: [n, 10_000], length: [2, 2] });
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(api.calls.length, BANK.REQUESTS);
    assert.equal(api.busiest, BANK.IN_FLIGHT);
    t.mock.timers.tick(BANK.WINDOW_MS);
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(api.calls.length, BANK.REQUESTS * 2);
  });
});
