import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DungeonMarket, killGold, lootGold, potionPrice, relicPrice, type StrikeContext } from "../src/game/market.js";
import { MetaStore, RELIC_UNLOCKS, STARTER_RELICS, unlockedRelics } from "../src/game/meta.js";
import { DungeonRng } from "../src/game/rng.js";
import type { DungeonRun } from "../src/game/run.js";
import type { RuneSource } from "../src/game/runes.js";
import {
  DG_BUFF,
  DG_FOE,
  DG_LOOT,
  DG_PHASE,
  DG_POTION,
  DG_RELIC,
  DG_RELIC_COUNT,
  DG_RELIC_MAX,
  DG_ROOM,
  DG_RUNE,
  DG_SHELF_POTIONS,
  DG_SHELF_RELICS,
  dgParseShelf,
  dgRelicStacks,
} from "../src/game/shared.js";
import { newDungeonState, size } from "../src/game/state.js";
import { MARKET, RELICS, RUN } from "../src/tuning.js";
import type { WordCheck } from "../src/words/source.js";
import { MemoryWords } from "./memory.js";
import { WORDS } from "./fixture.js";
import { EN, advance, count, findWord, lands, newRun, syllablesOf, until, words } from "./helpers.js";

const ALL_RELICS = Array.from({ length: DG_RELIC_COUNT }, (_, i) => i);

class SetWords extends MemoryWords {
  constructor(private readonly set: readonly string[]) {
    super({ [EN]: { words: WORDS } });
  }

  override syllableSet(): readonly string[] {
    return this.set;
  }
}

function source(locale: string, rng: DungeonRng): RuneSource {
  return { locale, rng, words, remaining: (s) => words.containing(locale, s), used: () => false };
}

function check(word: string): WordCheck {
  return words.check(EN, word);
}

function ctx(over: Partial<StrikeContext>): StrikeContext {
  return { sid: "a", foe: 1, rune: DG_RUNE.CONTAINS, letters: 6, locale: EN, special: false, now: 0, ...over };
}

function stocked(gold: number, unlocked: Iterable<number> = ALL_RELICS, seed = 7) {
  const state = newDungeonState();
  const market = new DungeonMarket(state, unlocked);
  market.reset();
  market.stock(seed, 0.4, [EN], source);
  state.gd = gold;
  return { state, market };
}

function wordWith(syllable: string, avoid: readonly string[], used: (word: string) => boolean = () => false): string | null {
  return findWord(EN, (w) => w.includes(syllable) && !used(w) && !avoid.some((s) => s !== syllable && w.includes(s)));
}

function merchant(run: DungeonRun): string[] {
  run.start();
  run["enterRoom"](DG_ROOM.MERCHANT);
  until(run, DG_PHASE.SHOP, 50);
  return syllablesOf(run.state.sp[EN]);
}

describe("dungeon gold", () => {
  it("pays kills by foe rounds, depth and party size, plus a flat kill coin", () => {
    assert.ok(Math.abs(killGold(2, 0, 1) - (MARKET.GOLD_PER_ROUND * 2 + MARKET.KILL_GOLD) * MARKET.GOLD_SCALE) < 1e-9);
    assert.ok(killGold(2, 3, 1) > killGold(2, 0, 1));
    assert.ok(killGold(2, 0, 4) > killGold(2, 0, 1));
    assert.ok(killGold(2, 0, 4) < killGold(2, 0, 1) * 2);
  });

  it("pays chests by loot kind with the boss chest the richest", () => {
    assert.ok(Math.abs(lootGold(DG_LOOT.CHEST, 0, 1) - (MARKET.LOOT_GOLD[DG_LOOT.CHEST] ?? 0) * MARKET.GOLD_SCALE) < 1e-9);
    assert.ok(lootGold(DG_LOOT.BOSS, 0, 1) > lootGold(DG_LOOT.ELITE, 0, 1));
    assert.ok(lootGold(DG_LOOT.CHEST, 5, 1) > lootGold(DG_LOOT.CHEST, 0, 1));
  });

  it("keeps one shared purse that Lucky Coin, Greed and the gold potion scale, capped at uint16", () => {
    const state = newDungeonState();
    const market = new DungeonMarket(state, STARTER_RELICS);
    market.reset();
    assert.equal(market.earn(10), 10);
    market.gain(DG_RELIC.LUCKY_COIN);
    assert.equal(market.earn(10), 12);
    market.gain(DG_RELIC.GREED);
    assert.equal(market.earn(10), 17);
    assert.equal(state.gd, 39);
    state.gd = MARKET.MAX_GOLD - 3;
    assert.equal(market.earn(100), 3);
    market.reset();
    assert.equal(state.gd, 0);
    assert.equal(state.rl, "");
  });

  it("carries fractional gold between payouts instead of rounding each one", () => {
    const state = newDungeonState();
    const market = new DungeonMarket(state, STARTER_RELICS);
    market.reset();
    assert.equal(market.earn(0.4), 0);
    assert.equal(market.earn(0.4), 0);
    assert.equal(market.earn(0.4), 1);
    assert.equal(market.earn(0.8), 1);
    assert.equal(state.gd, 2);
    market.earn(0.5);
    market.reset();
    assert.equal(market.earn(0.6), 0, "a new run starts with no carried gold");
  });

  it("fills the purse when the party kills a foe in a run", () => {
    const { run, party } = newRun(["a"], 31);
    run.start();
    until(run, DG_PHASE.STRIKE);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.state.hp = 1;
    foe.runes.set("a", { kind: DG_RUNE.CONTAINS, a: "IN", b: "", n: 0 });
    assert.equal(run.state.gd, 0);
    assert.ok(lands(run, party, "a", findWord(EN, (w) => w.includes("IN"))));
    assert.ok(run.state.gd > 0);
  });
});

describe("dungeon relic effects", () => {
  it("adds rune and length bonuses per stack", () => {
    const market = new DungeonMarket(newDungeonState(), ALL_RELICS);
    assert.equal(market.strikeScale(ctx({ letters: 9 })), 1);
    market.gain(DG_RELIC.LONG_BLADE);
    market.gain(DG_RELIC.LONG_BLADE);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 2, letters: 9 })) - (1 + 2 * RELICS.LONG_BLADE)) < 1e-9);
    assert.equal(market.strikeScale(ctx({ foe: 3, letters: 7 })), 1);
    market.gain(DG_RELIC.HYPO_HONE);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 4, rune: DG_RUNE.HYPO, letters: 7 })) - 1.1) < 1e-9);
    market.gain(DG_RELIC.SHORT_FUSE);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 5, letters: 4 })) - (1 + RELICS.SHORT_FUSE)) < 1e-9);
  });

  it("never stacks a relic past the cap", () => {
    const state = newDungeonState();
    const market = new DungeonMarket(state, ALL_RELICS);
    for (let i = 0; i < 5; i++) market.gain(DG_RELIC.LUCKY_COIN);
    assert.equal(market.relic(DG_RELIC.LUCKY_COIN), DG_RELIC_MAX);
    assert.equal(dgRelicStacks(state.rl)[DG_RELIC.LUCKY_COIN], DG_RELIC_MAX);
  });

  it("pays Opening Line once per foe and Polyglot Pin only when the language changes", () => {
    const market = new DungeonMarket(newDungeonState(), ALL_RELICS);
    market.gain(DG_RELIC.OPENING_LINE);
    market.gain(DG_RELIC.POLYGLOT_PIN);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 9 })) - 1.3) < 1e-9);
    assert.equal(market.strikeScale(ctx({ foe: 9, now: 5000 })), 1);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 9, locale: "de-DE", now: 10000 })) - 1.2) < 1e-9);
    market.forget(9);
    assert.ok(Math.abs(market.strikeScale(ctx({ foe: 9, now: 20000 })) - 1.3) < 1e-9);
  });

  it("grows Combo Candle with quick hits up to its cap and resets after a pause", () => {
    const market = new DungeonMarket(newDungeonState(), ALL_RELICS);
    market.gain(DG_RELIC.COMBO_CANDLE);
    const scales = Array.from({ length: 8 }, (_, i) => market.strikeScale(ctx({ now: i * 1000 })));
    assert.equal(scales[0], 1);
    assert.ok(Math.abs((scales[1] ?? 0) - 1.05) < 1e-9);
    assert.ok(Math.abs((scales[7] ?? 0) - (1 + RELICS.COMBO_CAP)) < 1e-9);
    assert.equal(market.strikeScale(ctx({ now: 20000 })), 1);
  });

  it("doubles a new longest word in the room with Scholar, only for 6+ letters", () => {
    const market = new DungeonMarket(newDungeonState(), ALL_RELICS);
    market.gain(DG_RELIC.SCHOLAR);
    assert.equal(market.strikeScale(ctx({ letters: 5 })), 1);
    assert.equal(market.strikeScale(ctx({ letters: 7 })), 2);
    assert.equal(market.strikeScale(ctx({ letters: 7 })), 1);
    assert.equal(market.strikeScale(ctx({ letters: 8 })), 2);
    market.room();
    assert.equal(market.strikeScale(ctx({ letters: 6 })), 2);
  });

  it("scales foe hits, pool, last stands, reveals, links, kills and spares", () => {
    const state = newDungeonState();
    const market = new DungeonMarket(state, ALL_RELICS);
    assert.equal(market.foeHit(10), 10);
    market.gain(DG_RELIC.GREED);
    assert.equal(market.foeHit(10), 11);
    state.wd = 1;
    assert.equal(market.foeHit(10), 6);
    assert.equal(state.wd, 0);
    market.gain(DG_RELIC.THICK_GLASS);
    assert.ok(Math.abs(market.poolScale() - 1.1) < 1e-9);
    assert.equal(market.determinations(), 1);
    market.gain(DG_RELIC.SECOND_WIND);
    assert.equal(market.determinations(), 2);
    assert.equal(market.revealScale(), 1);
    market.gain(DG_RELIC.LANTERN_OIL);
    assert.ok(market.revealScale() < 1);
    market.gain(DG_RELIC.TWIN_LOCKET);
    assert.equal(market.linkMs(), RELICS.TWIN_LOCKET_MS);
    market.gain(DG_RELIC.VAMPIRE_INK);
    assert.equal(market.killHeal(), RELICS.VAMPIRE_INK);
    market.gain(DG_RELIC.MERCY_BELL);
    assert.equal(market.spareGold(), 2);
    assert.equal(market.spareHeal(), RELICS.MERCY_BELL_HEAL);
    assert.equal(market.guardScale(), 0.5);
    market.gain(DG_RELIC.CROWBAR);
    assert.equal(market.guardScale(), 0.75);
    market.gain(DG_RELIC.QUICK_QUILL);
    assert.equal(market.staggerMs(), RELICS.QUICK_QUILL_MS);
    market.gain(DG_RELIC.BOUNTY_BOARD);
    assert.equal(market.killBonus(), RELICS.BOUNTY_BOARD);
    market.gain(DG_RELIC.FIELD_KIT);
    assert.equal(market.clearHeal(), RELICS.FIELD_KIT);
    market.gain(DG_RELIC.HEAVY_INK);
    assert.ok(Math.abs(market.heavyChance() - RELICS.HEAVY_INK) < 1e-9);
  });

  it("gives the party one more last stand per Second Wind", () => {
    const { run, party } = newRun(["a"], 77);
    run.start();
    run.market.gain(DG_RELIC.SECOND_WIND);
    for (let i = 0; i < 40000 && !run.finished; i++) run.tick(100);
    assert.ok(run.finished && party.finished);
    assert.equal(count(party, "dg-det"), 2);
  });

  it("grows the pool with Thick Glass on the next resize", () => {
    const { run } = newRun(["a", "b"], 5);
    run.start();
    const before = run.state.mhp;
    run.market.gain(DG_RELIC.THICK_GLASS);
    run["resizePool"]();
    assert.ok(Math.abs(run.state.mhp - before * 1.1) <= 1);
  });
});

describe("dungeon merchant", () => {
  it("stocks the plates from one disjoint syllable set when the word source has one", () => {
    const set = ["QU", "ZZ", "XY", "JO", "VE"];
    const source = new SetWords(set);
    const state = newDungeonState();
    const market = new DungeonMarket(state, ALL_RELICS);
    market.reset();
    market.stock(7, 0.4, [EN], (locale, rng) => ({ locale, rng, words: source, remaining: () => 99, used: () => false }));
    assert.deepEqual(syllablesOf(state.sp[EN]), set);
    const fallback = syllablesOf(stocked(0, ALL_RELICS, 7).state.sp[EN]);
    assert.equal(fallback.length, set.length);
    for (const a of fallback) for (const b of fallback) if (a !== b) assert.ok(!a.includes(b), `${a} sits inside ${b}`);
  });

  it("stocks a health potion, one other potion and two distinct unlocked relics, plus a leave syllable", () => {
    const { state, market } = stocked(0, STARTER_RELICS);
    const offers = dgParseShelf(state.sh);
    assert.equal(offers.length, DG_SHELF_POTIONS + DG_SHELF_RELICS);
    assert.ok(offers[0]?.potion && offers[0].id === DG_POTION.HEALTH);
    assert.ok(offers[1]?.potion && offers[1].id !== DG_POTION.HEALTH);
    const relics = offers.filter((o) => !o.potion).map((o) => o.id);
    assert.equal(new Set(relics).size, DG_SHELF_RELICS);
    for (const id of relics) assert.ok(STARTER_RELICS.includes(id));
    const syllables = syllablesOf(state.sp[EN]);
    assert.equal(syllables.length, offers.length + 1);
    assert.equal(market.leave, offers.length);
    for (const a of syllables) for (const b of syllables) if (a !== b) assert.ok(!a.includes(b));
  });

  it("shelves the health potion every visit next to each of the other potions over time", () => {
    const others = new Set<number>();
    for (let seed = 1; seed <= 60; seed++) {
      const shelf = dgParseShelf(stocked(0, ALL_RELICS, seed).state.sh);
      assert.equal(shelf[0]?.id, DG_POTION.HEALTH);
      others.add(shelf[1]?.id ?? -1);
    }
    assert.equal(others.size, 4);
  });

  it("rolls the same shelf for the same room seed", () => {
    assert.equal(stocked(0, ALL_RELICS, 99).state.sh, stocked(0, ALL_RELICS, 99).state.sh);
    assert.notEqual(stocked(0, ALL_RELICS, 99).state.sh, stocked(0, ALL_RELICS, 100).state.sh);
  });

  it("prices relics by rarity and potions rise after each purchase", () => {
    assert.ok(relicPrice(DG_RELIC.GREED, 0, 0) > relicPrice(DG_RELIC.HEAVY_INK, 0, 0));
    assert.ok(relicPrice(DG_RELIC.HEAVY_INK, 0, 0) > relicPrice(DG_RELIC.LONG_BLADE, 0, 0));
    assert.ok(relicPrice(DG_RELIC.LONG_BLADE, 3, 0) > relicPrice(DG_RELIC.LONG_BLADE, 0, 0));
    assert.ok(relicPrice(DG_RELIC.LONG_BLADE, 0, 1) < relicPrice(DG_RELIC.LONG_BLADE, 0, 0));
    assert.ok(potionPrice(DG_POTION.HEALTH, 0, 0, 1) > potionPrice(DG_POTION.HEALTH, 0, 0, 0));
  });

  it("buys only when most of the living party votes for the same offer", () => {
    const { state, market } = stocked(1000);
    const alive = ["a", "b", "c"];
    const relic = DG_SHELF_POTIONS;
    const offer = dgParseShelf(state.sh)[relic];
    assert.ok(offer);
    assert.equal(market.vote("a", relic, alive), null);
    assert.equal(state.sv.a, relic);
    assert.equal(market.vote("b", 0, alive), null);
    assert.equal(market.vote("b", relic, alive)?.id, offer.id);
    assert.equal(state.gd, 1000 - offer.price);
    assert.equal(market.relic(offer.id), 1);
    assert.equal(size(state.sv), 0);
    assert.ok(dgParseShelf(state.sh)[relic]?.sold);
    assert.equal(market.vote("c", relic, alive), null, "a sold relic can't be bought twice");
  });

  it("buys instantly for a solo party and lets potions be bought again at a higher price", () => {
    const { state, market } = stocked(1000);
    const first = dgParseShelf(state.sh)[0]?.price ?? 0;
    assert.equal(market.vote("a", 0, ["a"])?.potion, true);
    const next = dgParseShelf(state.sh)[0];
    assert.ok(next && !next.sold && next.price > first);
    assert.ok(market.vote("a", 0, ["a"]));
    assert.equal(state.gd, 1000 - first - next.price);
  });

  it("refuses words and votes for offers the purse can't afford, and sends a word fitting two plates to the leftmost buyable one", () => {
    const { state, market } = stocked(0);
    const syllables = syllablesOf(state.sp[EN]);
    const word = wordWith(syllables[DG_SHELF_POTIONS] ?? "", syllables);
    assert.ok(word);
    assert.equal(market.offerFor(check(word), EN, false), -1);
    assert.equal(market.vote("a", DG_SHELF_POTIONS, ["a"]), null);
    state.gd = 999;
    assert.equal(market.offerFor(check(word), EN, true), DG_SHELF_POTIONS);
    const leave = syllables[market.leave] ?? "";
    const both = `${syllables[0]}${leave}`;
    assert.equal(market.offerFor({ word: both, valid: true, folded: true, categories: [] }, EN, true), 0);
    state.gd = 0;
    assert.equal(market.offerFor({ word: both, valid: true, folded: true, categories: [] }, EN, true), market.leave);
  });

  it("settles a pending majority when a voter leaves", () => {
    const { state, market } = stocked(1000);
    market.vote("a", DG_SHELF_POTIONS, ["a", "b", "c"]);
    assert.equal(state.gd, 1000);
    const bought = market.sweep(["a"]);
    assert.ok(bought && !bought.potion);
  });

  it("applies ward, haste and gold potions to the next room only", () => {
    const seen = new Set<number>();
    for (let seed = 1; seed <= 80 && seen.size < 4; seed++) {
      const { state, market } = stocked(5000, ALL_RELICS, seed);
      const potion = dgParseShelf(state.sh)[1];
      if (!potion || seen.has(potion.id)) continue;
      seen.add(potion.id);
      market.vote("a", 1, ["a"]);
      if (potion.id === DG_POTION.WARD) assert.equal(state.wd, MARKET.WARD_HITS);
      if (potion.id === DG_POTION.HASTE || potion.id === DG_POTION.GOLD) {
        assert.equal(market.actScale(), 1);
        assert.notEqual(state.pb, 0);
        market.room();
        if (potion.id === DG_POTION.HASTE) assert.equal(market.actScale(), MARKET.HASTE_SCALE);
        else assert.equal(market.earn(10), 15);
        market.room();
        assert.equal(state.pb, 0);
      }
      if (potion.id === DG_POTION.BIG) assert.ok(market.poolScale() > 1);
      assert.ok(state.pb === 0 || (state.pb & (DG_BUFF.HASTE | DG_BUFF.GOLD)) !== 0);
    }
    assert.equal(seen.size, 4);
  });

  it("leaves only on a living majority of leave votes, never buying with them", () => {
    const { state, market } = stocked(1000);
    const alive = ["a", "b", "c"];
    assert.equal(market.vote("a", market.leave, alive), null);
    assert.ok(!market.leaving(alive));
    market.vote("b", 0, alive);
    market.vote("c", market.leave, alive);
    assert.ok(market.leaving(alive));
    assert.equal(state.gd, 1000);
    assert.ok(market.leaving(["a"]));
    market.close();
    assert.ok(!market.leaving(alive));
    assert.equal(market.vote("a", 0, alive), null);
  });

  it("runs the merchant room in a run: shop first, purchases, a leave vote, then the door vote", () => {
    const { run, party } = newRun(["a", "b"], 11);
    const shop = merchant(run);
    assert.ok(run.state.sh);
    assert.equal(run.state.dr, "");
    assert.equal(size(run.state.dp), 0);
    run.state.gd = 2000;
    party.clock.length = 0;
    advance(run, 10000);
    assert.equal(run.state.ph, DG_PHASE.SHOP);
    assert.ok(party.clock.length > 0 && party.clock.every((s) => s > 0 && s <= RUN.SHOP_MS / 1000));
    const leave = shop[shop.length - 1] ?? "";
    const relic = shop[DG_SHELF_POTIONS] ?? "";
    const first = wordWith(relic, shop);
    assert.ok(lands(run, party, "a", first));
    assert.ok(lands(run, party, "b", wordWith(relic, shop, (w) => w === first)));
    assert.ok(count(party, "dg-buy") > 0);
    assert.equal(run.state.rl.length, 1);
    assert.ok(lands(run, party, "a", wordWith(leave, shop)));
    assert.equal(run.state.ph, DG_PHASE.SHOP);
    assert.ok(run.state.sh, "one of two leave votes closed the shop");
    assert.ok(lands(run, party, "b", wordWith(leave, shop)));
    assert.equal(run.state.sh, "");
    assert.ok(!run.canAct("a"), "words count again only at the door vote");
    until(run, DG_PHASE.VOTE, 40);
    assert.ok(run.state.dr.length > 0 && (run.state.dp[EN] ?? "").length > 0);
    assert.ok(party.clock.some((s) => s > 0));
    assert.equal(run.used.size, 0, "shop words never use a word up");
  });

  it("an idle party member never holds the merchant open", () => {
    const { run, party } = newRun(["a", "b"], 11);
    const shop = merchant(run);
    assert.ok(lands(run, party, "a", wordWith(shop[shop.length - 1] ?? "", shop)));
    assert.ok(run.isActive("a") && !run.isActive("b"));
    assert.equal(run.state.sh, "");
    until(run, DG_PHASE.VOTE, 40);
  });

  it("closes an untouched shop when its clock runs out, then opens the door vote", () => {
    const { run, party } = newRun(["a", "b"], 11);
    merchant(run);
    party.clock.length = 0;
    advance(run, RUN.SHOP_MS - 200);
    assert.ok(run.state.sh);
    assert.equal(Math.max(...party.clock), RUN.SHOP_MS / 1000 - 1);
    advance(run, 300);
    assert.equal(run.state.sh, "");
    assert.equal(run.state.ph, DG_PHASE.SHOP, "the shopkeeper says goodbye first");
    until(run, DG_PHASE.VOTE, 40);
  });

  it("a lone leave vote closes the shop after the leave countdown, and dropping it cancels the countdown", () => {
    const { run, party } = newRun(["a", "b", "c"], 11);
    const shop = merchant(run);
    run.state.gd = 2000;
    for (const sid of ["b", "c"]) run["acted"].set(sid, run.runMs);
    const leave = shop[shop.length - 1] ?? "";
    assert.ok(lands(run, party, "a", wordWith(leave, shop)));
    party.clock.length = 0;
    advance(run, RUN.SHOP_LEAVE_MS / 2);
    assert.ok(run.state.sh);
    assert.ok(party.clock.length > 0 && party.clock.every((s) => s <= RUN.SHOP_LEAVE_MS / 1000));
    assert.ok(lands(run, party, "a", wordWith(shop[0] ?? "", shop)));
    party.clock.length = 0;
    advance(run, RUN.SHOP_LEAVE_MS);
    assert.ok(run.state.sh);
    assert.ok(party.clock.some((s) => s > RUN.SHOP_LEAVE_MS / 1000));
    assert.ok(lands(run, party, "b", wordWith(leave, shop)));
    advance(run, RUN.SHOP_LEAVE_MS - 200);
    assert.ok(run.state.sh);
    advance(run, 300);
    assert.equal(run.state.sh, "");
    until(run, DG_PHASE.VOTE, 40);
  });

  it("a party with no humans left closes the shop at once", () => {
    const { run } = newRun(["b", "c"], 29, { bots: ["b", "c"] });
    merchant(run);
    run.tick(100);
    assert.equal(run.state.sh, "");
    until(run, DG_PHASE.VOTE, 40);
  });
});

describe("dungeon meta unlocks", () => {
  it("starts every player with the starter relics and covers every relic exactly once", () => {
    assert.deepEqual(unlockedRelics(null), [...STARTER_RELICS].sort((a, b) => a - b));
    assert.deepEqual(unlockedRelics({ best: 0, slain: {} }), unlockedRelics(null));
    assert.deepEqual([...STARTER_RELICS, ...RELIC_UNLOCKS.map((r) => r.id)].sort((a, b) => a - b), ALL_RELICS);
  });

  it("unlocks milestone relics by best level and bestiary relics by slain counts", () => {
    assert.ok(!unlockedRelics({ best: 10, slain: {} }).includes(DG_RELIC.HEAVY_INK));
    assert.ok(unlockedRelics({ best: 11, slain: {} }).includes(DG_RELIC.OPENING_LINE));
    assert.ok(unlockedRelics({ best: 41, slain: {} }).includes(DG_RELIC.GREED));
    assert.ok(!unlockedRelics({ best: 3, slain: { [DG_FOE.SERPENT]: 6 } }).includes(DG_RELIC.CHAIN_SMITH));
    assert.ok(unlockedRelics({ best: 3, slain: { [DG_FOE.SERPENT]: 12 } }).includes(DG_RELIC.CHAIN_SMITH));
  });

  it("remembers runs in memory and adds them up per player", () => {
    const meta = new MetaStore();
    meta.record("u1", { level: 25, slain: new Map([[DG_FOE.SERPENT, 6]]) });
    meta.record("u1", { level: 12, slain: new Map([[DG_FOE.SERPENT, 5]]) });
    assert.equal(meta.get("u1")?.best, 25);
    assert.ok(meta.unlocks("u1").includes(DG_RELIC.SCHOLAR));
    assert.ok(meta.unlocks("u1").includes(DG_RELIC.CHAIN_SMITH));
    assert.deepEqual(meta.unlocks("u2"), unlockedRelics(null));
  });

  it("rolls the shelf only from relics someone in the party unlocked", () => {
    const shelved = new Set<number>();
    for (let seed = 1; seed <= 200; seed++) {
      const state = newDungeonState();
      const market = new DungeonMarket(state, STARTER_RELICS);
      market.unlock(unlockedRelics({ best: 41, slain: {} }));
      market.stock(seed, 0.4, [EN], source);
      for (const offer of dgParseShelf(state.sh)) if (!offer.potion) shelved.add(offer.id);
    }
    assert.ok(shelved.has(DG_RELIC.GREED));
    assert.ok(!shelved.has(DG_RELIC.CHAIN_SMITH));
  });
});
