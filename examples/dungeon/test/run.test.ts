import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actOrder, biomeFeatured } from "../src/game/acts.js";
import { actBoss, commonFoes, foeSpecies } from "../src/game/foes.js";
import { letterCount } from "../src/game/letters.js";
import { DungeonRng } from "../src/game/rng.js";
import type { DungeonRun } from "../src/game/run.js";
import { chainLetter, rollRuneOrFallback, runeAccepts, runeShared, runeSupported, type Rune, type RuneSource } from "../src/game/runes.js";
import {
  DG_ACT_LEVELS,
  DG_BIOME,
  DG_BIOME_TWIST,
  DG_CHEST,
  DG_FOE,
  DG_FOE_FLAG,
  DG_INTENT,
  DG_LEVELS,
  DG_LOOT,
  DG_MASK,
  DG_MAX_DOORS,
  DG_MERCHANT_AT,
  DG_MERCHANT_FROM,
  DG_PHASE,
  DG_PUZZLE,
  DG_RELIC,
  DG_ROOM,
  DG_RUNE,
  DG_RUNE_SEP,
  DG_TWIST,
  SUBMIT,
  dgAct,
} from "../src/game/shared.js";
import { PUZZLES, RUN } from "../src/tuning.js";
import { EN, FR, PL, TR, advance, count, findWord, lands, lastEvent, newRun, play, solve, syllablesOf, until, untilStrike, words, type Party } from "./helpers.js";

function runeOf(run: DungeonRun, id: number, sid: string): Rune {
  const rune = run["foes"].find((f) => f.state.id === id)?.runes.get(sid);
  assert.ok(rune, `no rune for ${sid} on foe ${id}`);
  return rune;
}

function source(seed: number): RuneSource {
  return { locale: EN, rng: new DungeonRng(seed), words, remaining: (s) => words.containing(EN, s), used: () => false };
}

function strikeAny(run: DungeonRun, party: Party, sid: string): boolean {
  for (const foe of run.state.foes) {
    const word = solve(run, party.languages[sid] ?? EN, runeOf(run, foe.id, sid));
    if (word && lands(run, party, sid, word)) return true;
  }
  return false;
}

function doorWord(run: DungeonRun, syllables: readonly string[], door: number): string | null {
  const own = syllables[door] ?? "";
  return findWord(EN, (w) => w.includes(own) && !run.used.has(w) && !syllables.slice(0, door).some((s) => w.includes(s)));
}

function act(run: DungeonRun, party: Party, players: readonly string[], skill: number, rng: DungeonRng): void {
  const st = run.state;
  for (const sid of players) {
    if (!rng.chance(skill)) continue;
    if (st.ph === DG_PHASE.STRIKE) {
      if (st.foes.length === 0) return;
      const target = rng.pick(st.foes);
      const word = solve(run, EN, runeOf(run, target.id, sid));
      assert.ok(word, `no answer for a rune on level ${st.lv}`);
      assert.ok(lands(run, party, sid, word), `${word} was rejected on level ${st.lv}`);
    } else if (st.ph === DG_PHASE.CHEST && st.ch === DG_CHEST.LOCKED) {
      lands(run, party, sid, run.chestWord(EN));
    } else if (st.ph === DG_PHASE.PUZZLE) {
      const letters = st.lk[EN] ?? "";
      if (st.pz === DG_PUZZLE.SEALED) lands(run, party, sid, run.chestWord(EN));
      else if (st.pz === DG_PUZZLE.WHEEL) lands(run, party, sid, findWord(EN, (w) => !run.used.has(w) && letterCount(w, EN) >= 4 && [...w].every((ch) => letters.includes(ch))));
      else if (st.pz === DG_PUZZLE.CHAIN) lands(run, party, sid, solve(run, EN, { kind: DG_RUNE.CHAIN, a: letters, b: "", n: 0 }, (w) => w.length > letters.length + 1));
    } else if (st.ph === DG_PHASE.SHOP && st.sh && st.sv[sid] === undefined) {
      const shelf = syllablesOf(st.sp[EN]);
      lands(run, party, sid, doorWord(run, shelf, shelf.length - 1));
    } else if (st.ph === DG_PHASE.VOTE && st.vt[sid] === undefined) {
      run.vote(sid, rng.int(0, Math.max(0, st.dr.length - 1)));
    }
  }
}

describe("dungeon runes", () => {
  const kinds = [DG_RUNE.CONTAINS, DG_RUNE.STARTS, DG_RUNE.ENDS, DG_RUNE.LONG, DG_RUNE.SHORT, DG_RUNE.REVERSE, DG_RUNE.BAN, DG_RUNE.PAIR, DG_RUNE.EXACT, DG_RUNE.CHAIN, DG_RUNE.SEALED, DG_RUNE.ECHO];

  it("rolls every rune kind at every depth with an answer in the dictionary", () => {
    const { run } = newRun(["a"], 1);
    for (const kind of kinds) {
      assert.ok(runeSupported(kind, EN, words));
      for (const depth of [0, 0.6, 1.4, 2.5, 4, 6, 9]) {
        for (let trial = 0; trial < 3; trial++) {
          const rune = rollRuneOrFallback(kind, depth, source(kind * 1000 + depth * 100 + trial));
          assert.equal(rune.kind, kind, `kind ${kind} fell back at depth ${depth}`);
          const answer = solve(run, EN, rune);
          assert.ok(answer, `kind ${kind} depth ${depth} rune ${rune.a}|${rune.b}|${rune.n} has no answer`);
          assert.ok(runeAccepts(rune, words.check(EN, answer), EN));
        }
      }
    }
  });

  it("dictionary runes need a valid word, given words do not", () => {
    const rune: Rune = { kind: DG_RUNE.CONTAINS, a: "ING", b: "", n: 0 };
    assert.ok(!runeAccepts(rune, { word: "XINGQZZ", valid: false, folded: false, categories: [] }, EN));
    assert.ok(runeAccepts(rune, { word: "THING", valid: true, folded: true, categories: [] }, EN));
    const ban: Rune = { kind: DG_RUNE.BAN, a: "AN", b: "E", n: 0 };
    assert.ok(!runeAccepts(ban, { word: "PLANE", valid: true, folded: true, categories: [] }, EN));
    const exact: Rune = { kind: DG_RUNE.EXACT, a: "AN", b: "", n: 4 };
    assert.ok(runeAccepts(exact, { word: "BAND", valid: true, folded: true, categories: [] }, EN));
    assert.ok(!runeAccepts(exact, { word: "BANDS", valid: true, folded: true, categories: [] }, EN));
    const reverse: Rune = { kind: DG_RUNE.REVERSE, a: "TACO", b: "", n: 0 };
    assert.ok(runeAccepts(reverse, { word: "OCAT", valid: false, folded: false, categories: [] }, EN));
  });
});

describe("dungeon run", () => {
  it("a capable party climbs one level per room, meets no merchant in act 1 and descends past the act boss", () => {
    const players = ["a", "b", "c"];
    let best = 0;
    for (const seed of [1234, 4321, 999]) {
      const { run, party } = newRun(players, seed);
      const rng = new DungeonRng(seed + 7);
      const roomAt = new Map<number, number>();
      run.start();
      assert.equal(run.state.lv, 1);
      assert.equal(run.state.ac, DG_BIOME.CELLARS);
      let level = 1;
      for (let i = 0; i < 60000 && !run.finished && run.state.lv <= DG_ACT_LEVELS; i++) {
        run.state.hp = run.state.mhp;
        run.tick(100);
        assert.ok(run.state.lv === level || run.state.lv === level + 1, `level jumped from ${level} to ${run.state.lv}`);
        level = run.state.lv;
        if (!roomAt.has(level)) roomAt.set(level, run.state.rt);
        if (i % 5 === 0) act(run, party, players, 0.95, rng);
      }
      best = Math.max(best, run.state.lv);
      if (run.state.lv <= DG_ACT_LEVELS) continue;
      assert.notEqual(roomAt.get(DG_MERCHANT_AT), DG_ROOM.MERCHANT);
      assert.equal(roomAt.get(DG_ACT_LEVELS), DG_ROOM.BOSS);
      assert.ok(run.tally.loot.includes(DG_LOOT.BOSS));
      assert.ok(count(party, "dg-hit") > 0);
      assert.ok(players.every((sid) => (run.scores.get(sid) ?? 0) > 0));
      assert.equal(dgAct(run.state.lv), 2);
      assert.notEqual(run.state.ac, DG_BIOME.CELLARS);
      assert.notEqual(run.state.ac, DG_BIOME.CORE);
      return;
    }
    assert.fail(`no seeded party reached act 2, best level ${best}`);
  });

  it("acts 2-9 are a seeded order of the biome pool between the fixed first and final acts", () => {
    const a = actOrder(11);
    assert.deepEqual(a, actOrder(11));
    assert.equal(a.length, DG_LEVELS / DG_ACT_LEVELS);
    assert.equal(a[0], DG_BIOME.CELLARS);
    assert.equal(a[a.length - 1], DG_BIOME.CORE);
    const middle = a.slice(1, -1);
    assert.equal(new Set(middle).size, middle.length);
    assert.ok(middle.every((id) => id !== DG_BIOME.CELLARS && id !== DG_BIOME.CORE));
    assert.ok([3, 5, 7, 13, 21].some((seed) => actOrder(seed).join() !== a.join()));
    for (let act = 1; act < 10; act++) assert.notEqual(actBoss(act), DG_FOE.BOMB_LORD);
    assert.equal(actBoss(10), DG_FOE.BOMB_LORD);
    for (let biome = 0; biome < DG_BIOME_TWIST.length; biome++) assert.ok(commonFoes(9, biomeFeatured(biome)).some((f) => biomeFeatured(biome).has(f.id)));
  });

  it("level 100's boss ends the run in victory", () => {
    const players = ["a", "b"];
    const { run, party } = newRun(players, 5);
    run.start(DG_LEVELS);
    assert.equal(run.state.ac, DG_BIOME.CORE);
    untilStrike(run);
    assert.equal(run.state.foes[0]?.k, DG_FOE.BOMB_LORD);
    let sawVictory = false;
    for (let i = 0; i < 20000 && !run.finished; i++) {
      run.state.hp = run.state.mhp;
      run.tick(100);
      if (run.state.ph === DG_PHASE.VICTORY) sawVictory = true;
      if (run.state.ph !== DG_PHASE.STRIKE) continue;
      for (const foe of run.state.foes) {
        foe.hp = Math.min(foe.hp, 2);
        for (const sid of players) Object.assign(runeOf(run, foe.id, sid), { kind: DG_RUNE.CONTAINS, a: "E", b: "", n: 0 });
      }
      lands(run, party, players[i % 2] ?? "a", solve(run, EN, { kind: DG_RUNE.CONTAINS, a: "E", b: "", n: 0 }));
    }
    assert.ok(run.finished && sawVictory && run.won && party.finished);
    assert.equal(run.state.lv, DG_LEVELS);
    const end = run.tally.summary({ level: run.state.lv, ms: run.runMs, gold: run.state.gd });
    assert.equal(end.v, 1);
    assert.equal(end.by, -1);
  });

  it("the merchant spawns nothing, opens a timed shop and only then the door vote", () => {
    const { run, party } = newRun(["a", "b"], 23);
    run.start(DG_MERCHANT_FROM);
    until(run, DG_PHASE.SHOP);
    assert.equal(run.state.foes.length, 0);
    advance(run, 30000);
    assert.equal(run.state.ph, DG_PHASE.SHOP, "the shop closed before its clock ran out");
    const shelf = syllablesOf(run.state.sp[EN]);
    assert.ok(lands(run, party, "a", doorWord(run, shelf, shelf.length - 1)));
    assert.equal(run.state.sh, "", "the idle teammate held the shop open");
    until(run, DG_PHASE.VOTE, 40);
    assert.equal(run.state.dr.length, DG_MAX_DOORS);
  });

  it("biome twists bend the run: fast clocks and bigger packs", () => {
    const make = (biome: number) => {
      const { run } = newRun(["a", "b"], 17);
      run.start();
      run["acts"] = new Array<number>(10).fill(biome);
      run["setLevel"](31);
      run["enterRoom"](DG_ROOM.COMBAT);
      untilStrike(run);
      return run;
    };
    const calm = make(DG_BIOME.CELLARS);
    assert.equal(calm.state.foes.length, 2);
    const foe = calm["foes"][0];
    assert.ok(foe);
    const slow = calm["cadence"](foe);
    calm["acts"] = new Array<number>(10).fill(DG_BIOME.CLOCKWORK);
    calm["setLevel"](31);
    assert.equal(DG_BIOME_TWIST[calm.state.ac], DG_TWIST.FAST);
    assert.ok(calm["cadence"](foe) < slow);
    assert.equal(make(DG_BIOME.BELFRY).state.foes.length, 3);
  });

  it("an idle party is worn down and the run wipes", () => {
    const { run, party } = newRun(["a", "b"], 77);
    run.start();
    let sawWipe = false;
    for (let i = 0; i < 20000 && !run.finished; i++) {
      run.tick(100);
      if (run.state.ph === DG_PHASE.WIPE) sawWipe = true;
    }
    assert.ok(run.finished && sawWipe && party.finished);
    assert.equal(run.state.hp, 0);
    assert.ok(run.tally.wipedBy >= 0);
  });

  it("the party shares one health pool sized by party size", () => {
    const solo = newRun(["a"], 3).run;
    solo.start();
    assert.equal(solo.state.mhp, RUN.POOL_BASE);
    const players = ["a", "b", "c"];
    const { run } = newRun(players, 3);
    run.start();
    const full = Math.round(RUN.POOL_BASE * Math.pow(3, RUN.POOL_PARTY_EXPONENT));
    assert.equal(run.state.mhp, full);
    run.state.hp = Math.round(full / 2);
    players.splice(2, 1);
    run["enterRoom"](DG_ROOM.COMBAT);
    const smaller = Math.round(RUN.POOL_BASE * Math.pow(2, RUN.POOL_PARTY_EXPONENT));
    assert.equal(run.state.mhp, smaller);
    assert.equal(run.state.hp, Math.round((Math.round(full / 2) * smaller) / full));
  });

  it("foes act on their own clocks, telegraph and drain the pool while only votes show a clock", () => {
    const { run, party } = newRun(["a", "b", "c"], 90);
    run.start();
    untilStrike(run);
    let windup = false;
    for (let i = 0; i < 900 && run.state.hp === run.state.mhp; i++) {
      run.tick(100);
      if (run.state.foes.some((f) => (f.f & DG_FOE_FLAG.WINDUP) !== 0)) windup = true;
    }
    assert.ok(run.state.hp < run.state.mhp && windup);
    const dealt = party.events.filter((e) => e.type === "dg-act").reduce((sum, e) => sum + (typeof e.data.d === "number" ? e.data.d : 0), 0);
    assert.equal(run.state.mhp - run.state.hp, dealt);
    assert.ok(party.clock.length > 0 && party.clock.every((s) => s === 0));
    run["openVote"]();
    assert.ok((party.clock[party.clock.length - 1] ?? 0) > 0);
  });

  it("each hit pushes the struck foe's next action back, up to a cap", () => {
    const { run, party } = newRun(["a"], 52);
    run.start();
    untilStrike(run);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.state.mhp = foe.state.hp = 1000;
    const before = foe.actMs;
    for (let i = 0; i < 6; i++) assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, foe.state.id, "a"))));
    assert.equal(foe.actMs, before + RUN.STAGGER_CAP_MS);
  });

  it("doors open by majority vote and ignore leavers and bad doors", () => {
    const players = ["a", "b", "c"];
    const { run } = newRun(players, 5);
    run["openVote"]();
    assert.ok(run.state.dr.length >= 2);
    run.vote("a", 1);
    run.vote("b", 1);
    run.vote("c", 0);
    run.vote("a", 99);
    until(run, DG_PHASE.WALK, 30);
    assert.equal(run.state.pk, 1);
    const pair = ["a", "b"];
    const left = newRun(pair, 12).run;
    left["openVote"]();
    left.vote("a", 0);
    pair.splice(0, 1);
    left.tick(100);
    assert.equal(left.state.vt.a, undefined);
    left.vote("b", 1);
    until(left, DG_PHASE.WALK, 30);
    assert.equal(left.state.pk, 1);
  });

  it("a single door opens on its own after a short beat", () => {
    for (const level of [DG_MERCHANT_FROM - 1, DG_ACT_LEVELS - 1]) {
      const { run } = newRun(["a", "b"], 31);
      run.start();
      run.state.lv = level;
      run["openVote"]();
      assert.equal(run.state.dr.length, 1);
      let ms = 0;
      for (; run.state.ph === DG_PHASE.VOTE && ms < RUN.VOTE_MS; ms += 100) run.tick(100);
      assert.equal(run.state.ph, DG_PHASE.WALK);
      assert.equal(run.state.pk, 0);
      assert.ok(ms >= RUN.SINGLE_DOOR_MS && ms <= RUN.SINGLE_DOOR_MS + 100);
    }
  });

  it("a door vote with no humans left does not wait out the timer", () => {
    const { run } = newRun(["a", "b"], 5, { bots: ["a", "b"] });
    run["openVote"]();
    for (let i = 0; i < 12 && run.state.ph === DG_PHASE.VOTE; i++) run.tick(100);
    assert.equal(run.state.ph, DG_PHASE.WALK);
  });

  it("only players in the run vote and the vote closes once all of them voted", () => {
    const { run, party } = newRun(["a", "b", "c"], 14);
    party.out.add("c");
    run["openVote"]();
    assert.ok(run.canAct("a") && run.canAct("b") && !run.canAct("c"));
    run.vote("c", 0);
    assert.equal(run.state.vt.c, undefined);
    run.vote("a", 1);
    run.vote("b", 1);
    for (let i = 0; i < 12 && run.state.ph === DG_PHASE.VOTE; i++) run.tick(100);
    assert.equal(run.state.ph, DG_PHASE.WALK);
    assert.equal(run.state.pk, 1);
  });

  it("typing a door word votes for that door, typing another changes it, and door words may repeat", () => {
    const { run, party } = newRun(["a", "b"], 19);
    run.start();
    run["openVote"]();
    const syllables = syllablesOf(run.state.dp[EN]);
    assert.equal(syllables.length, run.state.dr.length);
    for (const s of syllables) assert.ok(syllables.every((o) => o === s || !o.includes(s)));
    const last = syllables.length - 1;
    const first = doorWord(run, syllables, 0);
    const other = doorWord(run, syllables, last);
    assert.ok(first && other);
    assert.equal(play(run, party, "a", "QZXQZXQ"), SUBMIT.WRONG);
    assert.ok(lands(run, party, "a", first));
    assert.equal(run.state.vt.a, 0);
    assert.ok(lands(run, party, "b", first), "a door word is not used up");
    assert.ok(lands(run, party, "a", other));
    assert.equal(run.state.vt.a, last);
    assert.ok(lands(run, party, "b", other));
    for (let i = 0; i < 12 && run.state.ph === DG_PHASE.VOTE; i++) run.tick(100);
    assert.equal(run.state.pk, last);
  });

  it("a strike hits only the foe its word fits best and the striker keeps typing", () => {
    const { run, party } = newRun(["a", "b", "c"], 41);
    run.start();
    run.state.lv = 11;
    run["enterRoom"](DG_ROOM.COMBAT);
    untilStrike(run);
    const foes = run.state.foes.slice();
    assert.ok(foes.length >= 2);
    const lastFoe = foes[foes.length - 1];
    assert.ok(lastFoe);
    const word = solve(run, EN, runeOf(run, lastFoe.id, "a"), (w) => foes.filter((f) => runeAccepts(runeOf(run, f.id, "a"), words.check(EN, w), EN)).length === 1);
    assert.ok(word);
    const before = new Map(foes.map((f) => [f.id, f.hp]));
    assert.ok(lands(run, party, "a", word));
    const hit = lastEvent(party, "dg-hit");
    assert.deepEqual(hit.f, [lastFoe.id]);
    for (const foe of foes) {
      if (foe.id === lastFoe.id) assert.ok(foe.hp < (before.get(foe.id) ?? 0));
      else assert.equal(foe.hp, before.get(foe.id));
    }
    assert.ok(strikeAny(run, party, "a"));
  });

  it("every player has their own rune on a foe and only their own hit changes it", () => {
    const players = ["a", "b", "c"];
    for (const seed of [61, 62, 63, 64, 65, 66, 67, 68, 69, 70]) {
      const { run, party } = newRun(players, seed);
      run.start();
      untilStrike(run);
      const foe = run.state.foes[0];
      assert.ok(foe);
      const first = runeOf(run, foe.id, "a");
      if (runeShared(first.kind)) continue;
      foe.mhp = foe.hp = 5000;
      assert.deepEqual(Object.keys(foe.r).sort(), players);
      const before = { ...foe.r };
      assert.equal(new Set(Object.values(before)).size, players.length);
      assert.ok(lands(run, party, "a", solve(run, EN, first)));
      const mine = foe.r.a;
      assert.ok(mine && mine !== before.a && mine !== before.b && mine !== before.c);
      assert.equal(foe.r.b, before.b);
      assert.equal(foe.r.c, before.c);
      const after = { ...foe.r };
      const acts = () => party.events.filter((e) => e.type === "dg-act" && e.data.f === foe.id).length;
      for (let i = 0; i < 600 && acts() < 2 && run.state.ph === DG_PHASE.STRIKE; i++) run.tick(100);
      assert.ok(acts() >= 2);
      assert.deepEqual(foe.r, after, "a foe acting never changes a rune");
      return;
    }
    assert.fail("no seed opened with a per-player rune foe");
  });

  it("a player who joins mid-fight gets runes and a leaver's runes are dropped", () => {
    const players = ["a", "b"];
    const { run } = newRun(players, 72);
    run.start();
    untilStrike(run);
    const foe = run.state.foes[0];
    assert.ok(foe);
    const kept = foe.r.a;
    players.push("d");
    run.tick(100);
    assert.ok(foe.r.d);
    players.splice(players.indexOf("b"), 1);
    run.tick(100);
    assert.equal(foe.r.b, undefined);
    assert.equal(foe.r.a, kept);
  });

  it("long, short and sealed runes are one rune per language that hits do not reroll", () => {
    const players = ["a", "b", "c"];
    const { run, party } = newRun(players, 81);
    run.start();
    untilStrike(run);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.state.mhp = foe.state.hp = 5000;
    foe.kind = DG_RUNE.LONG;
    foe.runes.clear();
    foe.shared.clear();
    foe.state.r = {};
    run["fillRunes"](foe, players);
    const value = foe.state.r.a;
    assert.ok(players.every((sid) => foe.state.r[sid] === value && foe.runes.get(sid) === foe.runes.get("a")));
    assert.ok(lands(run, party, "b", solve(run, EN, runeOf(run, foe.state.id, "b"))));
    assert.ok(players.every((sid) => foe.state.r[sid] === value));
  });

  it("a serpent's chain rune follows each player's own last strike on it", () => {
    const { run, party } = newRun(["a", "b"], 84);
    run.start();
    untilStrike(run);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.state.mhp = foe.state.hp = 5000;
    foe.kind = DG_RUNE.CHAIN;
    foe.runes.clear();
    foe.shared.clear();
    foe.state.r = {};
    run["fillRunes"](foe, ["a", "b"]);
    const other = foe.state.r.b;
    const word = solve(run, EN, runeOf(run, foe.state.id, "a"));
    assert.ok(word && lands(run, party, "a", word));
    const own = runeOf(run, foe.state.id, "a");
    assert.equal(own.kind, DG_RUNE.CHAIN);
    assert.equal(own.a, chainLetter(words, EN, word));
    assert.equal(foe.state.r.b, other);
  });

  it("a boss phase change only reaches each player's rune on their own next hit", () => {
    const { run, party } = newRun(["a", "b"], 93);
    run.start();
    run["enterRoom"](DG_ROOM.BOSS);
    untilStrike(run);
    const boss = run.state.foes[0];
    assert.ok(boss && boss.f & DG_FOE_FLAG.BOSS);
    const next = foeSpecies(boss.k).phases?.[1] ?? [];
    boss.mhp = 1000;
    boss.hp = 667;
    const theirs = boss.r.b;
    assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, boss.id, "a"))));
    assert.ok(count(party, "dg-roar") > 0);
    assert.equal(boss.r.b, theirs);
    assert.ok(next.includes(runeOf(run, boss.id, "a").kind));
    assert.ok(lands(run, party, "b", solve(run, EN, runeOf(run, boss.id, "b"))));
    assert.ok(next.includes(runeOf(run, boss.id, "b").kind));
  });

  it("summons stop at the per-room cap even when every minion falls", () => {
    const { run, party } = newRun(["a", "b"], 93);
    run.start();
    run["enterRoom"](DG_ROOM.BOSS);
    untilStrike(run);
    const boss = run["foes"][0];
    assert.ok(boss);
    boss.state.mhp = boss.state.hp = 60000;
    run.state.mhp = run.state.hp = 60000;
    for (let i = 0; i < 12; i++) {
      boss.state.it = DG_INTENT.SUMMON;
      boss.actMs = 0;
      run.tick(100);
      for (const foe of run["foes"]) if (foe !== boss) foe.state.hp = 0;
      run["removeDead"]();
    }
    const summoned = party.events.filter((e) => e.type === "dg-act" && e.data.i === DG_INTENT.SUMMON && e.data.o !== undefined).length;
    assert.equal(summoned, RUN.MAX_SUMMONS);
    assert.equal(run.state.ph, DG_PHASE.STRIKE);
  });

  it("a small foe mends a big one by a share of its own health", () => {
    const { run } = newRun(["a"], 93);
    run.start();
    run["enterRoom"](DG_ROOM.BOSS);
    untilStrike(run);
    const boss = run["foes"][0];
    assert.ok(boss);
    boss.state.mhp = 1000;
    boss.state.hp = 500;
    boss.actMs = 99999;
    const wraith = run["addFoe"](foeSpecies(DG_FOE.WRAITH));
    assert.ok(wraith);
    wraith.state.it = DG_INTENT.MEND;
    wraith.actMs = 0;
    run.tick(100);
    assert.ok(wraith.state.mhp < 1000);
    assert.equal(boss.state.hp, 500 + Math.ceil(wraith.state.mhp * RUN.MEND_HEAL));
  });

  it("commons sharing a room split their health and hit softer, elites never split", () => {
    const { run } = newRun(["a", "b", "c"], 93);
    run.start();
    untilStrike(run);
    run["foes"] = [];
    run.state.foes = [];
    const ghoul = foeSpecies(DG_FOE.GHOUL);
    const hexer = foeSpecies(DG_FOE.HEXER);
    const alone = run["addFoe"](ghoul, false, null, 1);
    const crowded = run["addFoe"](ghoul, false, null, 3);
    const elite = run["addFoe"](hexer, false, null, 3);
    assert.ok(alone && crowded && elite);
    assert.equal(alone.state.mhp, Math.round(RUN.ROUND_HP * ghoul.rounds * RUN.HP_PARTY));
    assert.equal(crowded.state.mhp, Math.round(RUN.ROUND_HP * ghoul.rounds * RUN.HP_PARTY * Math.pow(3, -RUN.CROWD_HP_EXPONENT)));
    assert.equal(elite.state.mhp, Math.round(RUN.ROUND_HP * hexer.rounds * RUN.HP_PARTY));
    assert.ok(run["hitFor"](crowded, DG_INTENT.ATTACK) < run["hitFor"](alone, DG_INTENT.ATTACK));
  });

  it("foes are sized for three players up to five, then grow a little per extra player", () => {
    const ghoul = foeSpecies(DG_FOE.GHOUL);
    const party = (n: number) => {
      const { run } = newRun(Array.from({ length: n }, (_, i) => `p${i}`), 93);
      run.start();
      untilStrike(run);
      run["foes"] = [];
      run.state.foes = [];
      return run;
    };
    const base = Math.round(RUN.ROUND_HP * ghoul.rounds * RUN.HP_PARTY);
    for (const n of [1, 3, 5]) assert.equal(party(n)["addFoe"](ghoul, false, null, 1)?.state.mhp, base);
    assert.equal(party(7)["addFoe"](ghoul, false, null, 1)?.state.mhp, Math.round(base * (1 + 2 * RUN.HP_PER_EXTRA_PLAYER)));
    const one = party(1);
    const three = party(3);
    const soloFoe = one["addFoe"](ghoul, false, null, 1);
    const trioFoe = three["addFoe"](ghoul, false, null, 1);
    assert.ok(soloFoe && trioFoe);
    assert.ok(one["hitFor"](soloFoe, DG_INTENT.ATTACK) < three["hitFor"](trioFoe, DG_INTENT.ATTACK));
  });

  it("a hypo room sends its waves one after another and pays out once the last falls", () => {
    const players = ["a", "b"];
    const languages = { a: FR, b: FR };
    const { run, party } = newRun(players, 63, { languages });
    run.start();
    run.state.lv = 11;
    run["enterRoom"](DG_ROOM.HYPO);
    run.state.mhp = run.state.hp = 60000;
    untilStrike(run);
    assert.equal(run.state.wn, 3);
    assert.equal(run.state.wv, 1);
    assert.equal(run.state.foes.length, 2);
    for (const foe of run.state.foes) for (const sid of players) {
      const [kind = "", syllable = ""] = (foe.r[sid] ?? "").split(DG_RUNE_SEP);
      assert.equal(Number(kind), DG_RUNE.HYPO);
      assert.ok(/['-]/.test(syllable));
    }
    let earlyClear = false;
    let maxWave = 0;
    for (let i = 0; i < 20000 && !run.finished && run.state.ph !== DG_PHASE.LOOT; i++) {
      run.tick(100);
      maxWave = Math.max(maxWave, run.state.wv);
      if (run.state.ph === DG_PHASE.CLEAR && run.state.wv < run.state.wn) earlyClear = true;
      if (run.state.ph !== DG_PHASE.STRIKE) continue;
      for (const sid of players) {
        const target = run.state.foes[0];
        if (target && run.canAct(sid)) lands(run, party, sid, solve(run, FR, runeOf(run, target.id, sid)));
      }
    }
    assert.ok(!earlyClear);
    assert.equal(maxWave, 3);
    assert.equal(run.state.ph, DG_PHASE.LOOT);
    assert.deepEqual(run.tally.loot, [DG_LOOT.HYPO]);
    for (const sid of players) assert.ok((run.scores.get(sid) ?? 0) >= RUN.HYPO_CLEAR_SCORE);
  });

  it("a beaten timid foe left alone for the leave delay is spared and leaves", () => {
    const { run, party } = newRun(["a"], 52);
    run.start();
    untilStrike(run);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.timid = true;
    foe.state.mhp = 1000;
    foe.state.hp = 320;
    const strike = () => assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, foe.state.id, "a"))));
    strike();
    assert.ok(!(foe.state.f & DG_FOE_FLAG.SPARE), "a single word never makes a foe spareable");
    strike();
    assert.ok(foe.state.f & DG_FOE_FLAG.SPARE);
    assert.equal(foe.state.it, DG_INTENT.IDLE);
    const almost = RUN.SPARE_LEAVE_MS / 100 - 1;
    advance(run, almost * 100);
    assert.equal(count(party, "dg-spare"), 0);
    strike();
    advance(run, almost * 100);
    assert.equal(count(party, "dg-spare"), 0, "another hit restarts the leave delay");
    const before = run.scores.get("a") ?? 0;
    run.tick(100);
    assert.deepEqual(lastEvent(party, "dg-spare"), { f: foe.state.id });
    assert.ok(!party.events.some((e) => e.type === "dg-act" && e.data.f === foe.state.id));
    assert.equal(run.tally.spared, 1);
    assert.equal(run.tally.slain, 0);
    run.tick(100);
    assert.equal(run.state.ph, DG_PHASE.CLEAR);
    assert.equal((run.scores.get("a") ?? 0) - before, RUN.SPARE_SCORE);
  });

  it("only timid common foes can be spared, and only some of them are timid", () => {
    const { run, party } = newRun(["a"], 52);
    run.start();
    untilStrike(run);
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.timid = false;
    foe.state.mhp = 1000;
    foe.state.hp = 320;
    for (let i = 0; i < 2; i++) assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, foe.state.id, "a"))));
    assert.ok(foe.state.hp < foe.state.mhp * RUN.SPARE_HP);
    assert.ok(!(foe.state.f & DG_FOE_FLAG.SPARE));
    let timid = 0;
    for (let i = 0; i < 400; i++) {
      run["foes"] = [];
      run.state.foes = [];
      if (run["addFoe"](foeSpecies(DG_FOE.SLIME))?.timid) timid++;
    }
    assert.ok(timid > 80 && timid < 200, `${timid} of 400 slimes were timid`);
    run["foes"] = [];
    run.state.foes = [];
    assert.equal(run["addFoe"](foeSpecies(DG_FOE.HEXER))?.timid, false);
  });

  it("strikes prefer a foe that is not spareable and fall back to the spareable one", () => {
    const players = ["a", "b", "c"];
    const { run, party } = newRun(players, 41);
    run.start();
    run.state.lv = 11;
    run["enterRoom"](DG_ROOM.COMBAT);
    untilStrike(run);
    const [spare, other, ...rest] = run.state.foes;
    assert.ok(spare && other);
    for (const foe of [spare, other]) {
      foe.mhp = foe.hp = 1000;
      for (const sid of players) Object.assign(runeOf(run, foe.id, sid), { kind: DG_RUNE.CONTAINS, a: "ING", b: "", n: 0 });
    }
    for (const foe of rest) for (const sid of players) Object.assign(runeOf(run, foe.id, sid), { kind: DG_RUNE.CONTAINS, a: "QZQZ", b: "", n: 0 });
    spare.f |= DG_FOE_FLAG.SPARE;
    assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, spare.id, "a"))));
    assert.deepEqual(lastEvent(party, "dg-hit").f, [other.id]);
    Object.assign(runeOf(run, other.id, "b"), { a: "QZQZ" });
    assert.ok(lands(run, party, "b", solve(run, EN, runeOf(run, spare.id, "b"))));
    assert.deepEqual(lastEvent(party, "dg-hit").f, [spare.id]);
  });

  it("one word hits every foe it fits, the extra foes for half the damage, more with the cleaver", () => {
    const word = findWord(EN, (w) => w.length >= 12);
    assert.ok(word);
    const splashOf = (cleavers: number) => {
      const { run, party } = newRun(["a"], 41);
      run.start();
      run.state.lv = 11;
      run["enterRoom"](DG_ROOM.COMBAT);
      untilStrike(run);
      for (let i = 0; i < cleavers; i++) run.market.gain(DG_RELIC.CLEAVER);
      const foes = run["foes"];
      const [first, second] = foes;
      assert.ok(first && second);
      for (const foe of foes) {
        foe.state.mhp = foe.state.hp = 1000;
        foe.state.f = 0;
        foe.gimmick = 0;
        foe.twin = null;
        foe.shared.clear();
        foe.runes.set("a", { kind: DG_RUNE.CONTAINS, a: "ZZQ", b: "", n: 0 });
      }
      first.runes.set("a", { kind: DG_RUNE.CONTAINS, a: word.slice(0, 4), b: "", n: 0 });
      second.runes.set("a", { kind: DG_RUNE.CONTAINS, a: word.slice(-4), b: "", n: 0 });
      assert.ok(lands(run, party, "a", word));
      const hit = lastEvent(party, "dg-hit");
      assert.deepEqual(hit.f, [first.state.id, second.state.id]);
      const dealt = hit.d as number[];
      return { main: dealt[0] ?? 0, extra: dealt[1] ?? 0 };
    };
    const plain = splashOf(0);
    assert.ok(Math.abs(plain.extra - plain.main * RUN.SPLASH_SCALE) <= 1);
    assert.ok(splashOf(2).extra > plain.extra);
  });

  it("an echo word landed on another foe rerolls every echo rune that showed it", () => {
    const players = ["a", "b", "c"];
    const { run, party } = newRun(players, 41);
    run.start();
    run.state.lv = 11;
    run["enterRoom"](DG_ROOM.COMBAT);
    untilStrike(run);
    const [first, second] = run["foes"];
    assert.ok(first && second);
    const word = findWord(EN, (w) => w.length >= 8);
    const own = findWord(EN, (w) => w.length >= 8 && w !== word && !w.includes(word?.slice(1, 5) ?? ""));
    assert.ok(word && own);
    first.shared.clear();
    second.shared.clear();
    second.kind = DG_RUNE.ECHO;
    first.state.mhp = first.state.hp = 1000;
    for (const sid of players) {
      first.runes.set(sid, { kind: DG_RUNE.CONTAINS, a: word.slice(1, 5), b: "", n: 0 });
      second.runes.set(sid, { kind: DG_RUNE.ECHO, a: sid === "a" ? own : word, b: "", n: 0 });
    }
    assert.ok(lands(run, party, "a", word));
    assert.deepEqual(lastEvent(party, "dg-hit").f, [first.state.id]);
    assert.equal(runeOf(run, second.state.id, "a").a, own);
    for (const sid of players) {
      const rune = runeOf(run, second.state.id, sid);
      assert.ok(!(rune.kind === DG_RUNE.ECHO && rune.a === word), `${sid} is still asked to type ${word}`);
    }
  });

  it("a blocked word that spends the last answer of a rune rerolls it instead of locking the fight", () => {
    const { run, party } = newRun(["a"], 52);
    run.start();
    untilStrike(run);
    run["foes"] = [];
    run.state.foes = [];
    const knight = run["addFoe"](foeSpecies(DG_FOE.LADDER_KNIGHT));
    assert.ok(knight);
    knight.ladder.set(EN, 20);
    const syllable = [2, 3].flatMap((n) => words.syllables(EN, { kind: "contains", length: [n, n], count: [1, 1], real: 1 }))[0]?.syllable;
    assert.ok(syllable);
    const only = findWord(EN, (w) => w.includes(syllable));
    assert.ok(only);
    knight.shared.clear();
    knight.runes.set("a", { kind: DG_RUNE.CONTAINS, a: syllable, b: "", n: 0 });
    assert.ok(lands(run, party, "a", only));
    assert.equal(lastEvent(party, "dg-hit").b, 1);
    const rune = runeOf(run, knight.state.id, "a");
    assert.notEqual(rune.a, syllable);
    assert.ok(solve(run, EN, rune));
  });

  it("determination refuses the wipe hit once per run", () => {
    const { run, party } = newRun(["a", "b"], 21);
    run.start();
    for (let i = 0; i < 20000 && count(party, "dg-det") === 0; i++) run.tick(100);
    assert.deepEqual(lastEvent(party, "dg-det"), {});
    assert.equal(run.state.hp, 1);
    assert.ok(!run.finished);
    for (let i = 0; i < 20000 && !run.finished; i++) run.tick(100);
    assert.ok(run.finished && party.finished);
    assert.equal(count(party, "dg-det"), 1);
    assert.equal(run.state.ph, DG_PHASE.WIPE);
  });

  it("players in different languages each strike and open chests in their own language", () => {
    const players = ["en", "tr"];
    const languages = { en: EN, tr: TR };
    const { run, party } = newRun(players, 77, { languages });
    run.start();
    untilStrike(run);
    const foe = run.state.foes[0];
    assert.ok(foe);
    assert.deepEqual(Object.keys(foe.r).sort(), ["en", "tr"]);
    const answers: Record<string, string> = {};
    for (const sid of players) {
      const locale = languages[sid as keyof typeof languages];
      const answer = solve(run, locale, runeOf(run, foe.id, sid));
      assert.ok(answer, `${locale} rune unanswerable`);
      answers[sid] = answer;
    }
    const onlyEnglish = findWord(EN, (w) => !words.check(TR, w).valid && runeAccepts(runeOf(run, foe.id, "tr"), { ...words.check(TR, w), valid: true }, TR));
    if (onlyEnglish) assert.equal(play(run, party, "tr", onlyEnglish), SUBMIT.NOT_IN_DICTIONARY);
    assert.ok(lands(run, party, "en", answers.en ?? null));
    run["enterRoom"](DG_ROOM.TREASURE);
    until(run, DG_PHASE.CHEST, 40);
    run.tick(RUN.CHEST_RISE_MS);
    const trWord = run.chestWord(TR);
    assert.ok(run.state.lk[EN] && run.state.lk[TR] && trWord);
    assert.ok(words.check(TR, trWord).valid);
    assert.ok(lands(run, party, "tr", trWord));
    assert.equal(run.state.ch, DG_CHEST.OPEN);
  });

  it("a treasure chest takes its sealed word only once it has risen, and pays loot", () => {
    const { run, party } = newRun(["a"], 33);
    run.start();
    run["enterRoom"](DG_ROOM.TREASURE);
    until(run, DG_PHASE.CHEST, 30);
    const secret = run.chestWord(EN);
    assert.ok(secret);
    assert.equal(play(run, party, "a", secret), SUBMIT.WRONG, "the chest is still rising");
    run.tick(RUN.CHEST_RISE_MS - 200);
    assert.equal(play(run, party, "a", secret), SUBMIT.WRONG);
    run.tick(200);
    assert.equal(play(run, party, "a", `${secret}X`), SUBMIT.WRONG);
    assert.ok(lands(run, party, "a", secret));
    assert.equal(run.state.ch, DG_CHEST.OPEN);
    assert.deepEqual(run.tally.loot, [DG_LOOT.CHEST]);
    assert.equal(run.scores.get("a"), RUN.LOCK_SCORE);
  });

  it("puzzle chests take no words until they rise, minigames start at once", () => {
    let held = 0;
    for (let seed = 40; seed < 80 && held === 0; seed++) {
      const { run } = newRun(["a"], seed);
      run.start();
      run["enterRoom"](DG_ROOM.PUZZLE);
      for (let i = 0; i < 30 && run.state.ph === DG_PHASE.ENTER; i++) run.tick(100);
      if (run.state.ph !== DG_PHASE.PUZZLE) continue;
      if (run.state.pz === DG_PUZZLE.TORCH || run.state.pz === DG_PUZZLE.STATUE) {
        assert.ok(run.canAct("a"));
        continue;
      }
      held++;
      assert.ok(!run.canAct("a"), `puzzle ${run.state.pz} took words before its chest rose`);
      run.tick(RUN.CHEST_RISE_MS);
      if (run.state.ph === DG_PHASE.PUZZLE) assert.ok(run.canAct("a"));
    }
    assert.ok(held > 0, "no chest puzzle rolled");
  });

  it("an untouched chest has no clock and closes a while after its letters stop revealing", () => {
    const { run, party } = newRun(["a"], 32);
    run.start();
    run["enterRoom"](DG_ROOM.TREASURE);
    until(run, DG_PHASE.CHEST, 30);
    const hidden = () => Array.from(run.state.lk[EN] ?? "").filter((c) => c === DG_MASK).length;
    for (let i = 0; i < 2000 && hidden() > 1; i++) {
      run.tick(100);
      assert.equal(run.state.ph, DG_PHASE.CHEST);
    }
    advance(run, RUN.CHEST_REVEAL_MS + PUZZLES.REVEALED_GRACE_MS + 500);
    assert.equal(run.state.ch, DG_CHEST.EMPTY);
    assert.ok(party.clock.every((s) => s === 0));
  });

  it("the shrine heals a quarter of the shared pool", () => {
    const { run } = newRun(["a", "b"], 8);
    run.start();
    const max = run.state.mhp;
    run.state.hp = 5;
    run["enterRoom"](DG_ROOM.SHRINE);
    until(run, DG_PHASE.SHRINE, 30);
    assert.equal(run.state.hp, Math.min(max, 5 + Math.ceil(max * RUN.ROOM_HEAL)));
    advance(run, RUN.SHRINE_MS + 100);
    assert.equal(run.state.ph, DG_PHASE.VOTE);
  });

  it("the shrine door is rare, never doubled, never right after a shrine and never replaces a boss or merchant", () => {
    const doorsAt = (chance: number, level: number, seed: number) => {
      const { run } = newRun(["a", "b"], seed, { shrine: chance });
      run.start();
      run.state.lv = level;
      return run;
    };
    const shrines = (chance: number, level: number, trials: number) => {
      const run = doorsAt(chance, level, 3 + level);
      let found = 0;
      for (let i = 0; i < trials; i++) {
        const n = run["rollDoors"]().filter((d) => d === DG_ROOM.SHRINE).length;
        assert.ok(n <= 1);
        found += n;
      }
      return found;
    };
    for (const level of [1, 2, 3]) assert.equal(shrines(0, level, 400), 0);
    for (const level of [1, 2, 3]) assert.equal(shrines(1, level, 200), 200);
    assert.ok(shrines(RUN.SHRINE_CHANCE, 2, 20000) < 60);
    assert.deepEqual(doorsAt(1, DG_ACT_LEVELS - 1, 4)["rollDoors"](), [DG_ROOM.BOSS]);
    assert.deepEqual(doorsAt(1, DG_MERCHANT_FROM - 1, 4)["rollDoors"](), [DG_ROOM.MERCHANT]);
    assert.ok(!doorsAt(1, DG_MERCHANT_AT - 1, 4)["rollDoors"]().includes(DG_ROOM.MERCHANT));
    const after = doorsAt(1, 2, 5);
    after["lastShrine"] = true;
    assert.ok(!after["rollDoors"]().includes(DG_ROOM.SHRINE));
  });

  it("a solo party never sees a shrine and each player past the second raises the chance a little", () => {
    const chance = (n: number) => {
      const { run } = newRun(Array.from({ length: n }, (_, i) => `p${i}`), 6);
      run.start();
      return run["shrineChance"]();
    };
    assert.equal(chance(1), RUN.SOLO_SHRINE_CHANCE);
    assert.equal(chance(2), RUN.SHRINE_CHANCE);
    assert.ok(Math.abs(chance(4) - (RUN.SHRINE_CHANCE + 2 * RUN.SHRINE_CHANCE_PER_PLAYER)) < 1e-12);
    assert.ok(chance(8) > chance(4) && chance(8) < 0.01);
    const { run } = newRun(["a"], 4);
    run.start();
    run.state.lv = 3;
    for (let i = 0; i < 2000; i++) assert.ok(!run["rollDoors"]().includes(DG_ROOM.SHRINE));
  });
});

describe("dungeon gimmick foes", () => {
  function spawnSpecial(run: DungeonRun, kind: number, hp = 5000) {
    untilStrike(run);
    run["foes"] = [];
    run.state.foes = [];
    run["addSpecial"](foeSpecies(kind));
    for (const foe of run.state.foes) foe.mhp = foe.hp = hp;
    return run.state.foes.slice();
  }

  it("special foes only spawn when the party can beat their gimmick", () => {
    const { run, party } = newRun(["a"], 5);
    assert.ok(!run["specialReady"](foeSpecies(DG_FOE.TWIN_SUN), ["a"]));
    assert.ok(run["specialReady"](foeSpecies(DG_FOE.TWIN_SUN), ["a", "b"]));
    assert.ok(!run["specialReady"](foeSpecies(DG_FOE.POLYGLOT), ["a", "b"]));
    assert.ok(run["specialReady"](foeSpecies(DG_FOE.LADDER_KNIGHT), ["a"]));
    party.languages.a = PL;
    party.languages.b = PL;
    assert.ok(!run["specialReady"](foeSpecies(DG_FOE.HYPO_GOLEM), ["a", "b"]));
    party.languages.b = TR;
    assert.ok(run["specialReady"](foeSpecies(DG_FOE.POLYGLOT), ["a", "b"]));
    assert.equal(run["rollSpecial"](RUN.SPECIAL_MIN_DEPTH - 0.2), null);
    assert.ok(!commonFoes(9).some((f) => f.special));
  });

  it("the hypo golem only takes hypo words, clangs everything else and drops its armor without a hypo player", () => {
    const players = ["fr", "pl"];
    const languages = { fr: FR, pl: PL };
    const { run, party } = newRun(players, 31, { languages });
    run.start();
    untilStrike(run);
    run["foes"] = [];
    run.state.foes = [];
    run["addSpecial"](foeSpecies(DG_FOE.HYPO_GOLEM));
    const golem = run.state.foes[0];
    assert.ok(golem);
    assert.equal(golem.mhp, Math.round((RUN.ROUND_HP * foeSpecies(DG_FOE.HYPO_GOLEM).rounds * RUN.HP_PARTY) / 2));
    golem.mhp = golem.hp = 5000;
    assert.equal(runeOf(run, golem.id, "fr").kind, DG_RUNE.HYPO);
    const locked = runeOf(run, golem.id, "pl");
    assert.notEqual(locked.kind, DG_RUNE.HYPO);
    const before = golem.r.pl;
    assert.ok(lands(run, party, "pl", solve(run, PL, locked)), "a clang still counts as a solve");
    assert.equal(golem.hp, 5000);
    assert.equal(lastEvent(party, "dg-hit").b, 1);
    assert.equal(golem.r.pl, before);
    assert.ok(lands(run, party, "fr", solve(run, FR, runeOf(run, golem.id, "fr"))));
    assert.ok(golem.hp < 5000);
    assert.equal(lastEvent(party, "dg-hit").b, undefined);
    players.splice(0, 1);
    run.tick(100);
    const hp = golem.hp;
    assert.ok(lands(run, party, "pl", solve(run, PL, runeOf(run, golem.id, "pl"))));
    assert.ok(golem.hp < hp);
  });

  it("the polyglot wraith ignores a language twice in a row until one language is left", () => {
    const players = ["en", "tr"];
    const languages: Record<string, string> = { en: EN, tr: TR };
    const { run, party } = newRun(players, 44, { languages });
    run.start();
    const [wraith] = spawnSpecial(run, DG_FOE.POLYGLOT);
    assert.ok(wraith);
    const strike = (sid: string) => {
      assert.ok(lands(run, party, sid, solve(run, languages[sid] ?? EN, runeOf(run, wraith.id, sid))));
      return lastEvent(party, "dg-hit");
    };
    assert.equal(wraith.g, "");
    let hp = wraith.hp;
    assert.equal(strike("en").b, undefined);
    assert.ok(wraith.hp < hp);
    assert.equal(wraith.g, EN);
    hp = wraith.hp;
    assert.equal(strike("en").b, 1);
    assert.equal(wraith.hp, hp);
    assert.equal(strike("tr").b, undefined);
    assert.equal(wraith.g, TR);
    players.splice(players.indexOf("tr"), 1);
    run.tick(100);
    assert.equal(wraith.g, "");
    hp = wraith.hp;
    strike("en");
    strike("en");
    assert.ok(wraith.hp < hp - 1);
  });

  it("twin echoes only take damage when both are hit inside the link window", () => {
    const players = ["a", "b"];
    const { run, party } = newRun(players, 57);
    run.start();
    const [sun, moon] = spawnSpecial(run, DG_FOE.TWIN_SUN);
    assert.ok(sun && moon);
    assert.equal(sun.k, DG_FOE.TWIN_SUN);
    assert.equal(moon.k, DG_FOE.TWIN_MOON);
    const sunWord = (sid: string) => solve(run, EN, runeOf(run, sun.id, sid));
    const moonWord = (sid: string) => solve(run, EN, runeOf(run, moon.id, sid), (w) => !runeAccepts(runeOf(run, sun.id, sid), words.check(EN, w), EN));
    assert.ok(lands(run, party, "a", sunWord("a")));
    assert.equal(lastEvent(party, "dg-hit").c, 1);
    assert.equal(sun.hp, 5000);
    assert.ok(sun.f & DG_FOE_FLAG.LINKED);
    advance(run, RUN.LINK_MS + 200);
    assert.ok(!(sun.f & DG_FOE_FLAG.LINKED), "an unanswered link fizzles");
    assert.ok(lands(run, party, "a", sunWord("a")));
    assert.ok(lands(run, party, "b", moonWord("b")));
    const hit = lastEvent(party, "dg-hit");
    assert.equal(hit.c, 2);
    assert.deepEqual([...(hit.f as number[])].sort(), [sun.id, moon.id].sort());
    assert.ok(sun.hp < 5000 && sun.hp === moon.hp);
    assert.ok((run.scores.get("a") ?? 0) > 0 && (run.scores.get("b") ?? 0) > 0);
    players.splice(players.indexOf("b"), 1);
    run.tick(100);
    assert.ok(lands(run, party, "a", sunWord("a")));
    advance(run, RUN.LINK_MS + 500);
    assert.ok(sun.f & DG_FOE_FLAG.LINKED, "a lone player gets the longer solo window");
  });

  it("the ladder knight wants each hit longer than the last and a block resets the ladder", () => {
    const { run, party } = newRun(["a"], 66);
    run.start();
    const [knight] = spawnSpecial(run, DG_FOE.LADDER_KNIGHT);
    assert.ok(knight);
    assert.equal(knight.g, `${EN}${DG_RUNE_SEP}${RUN.LADDER_MIN}`);
    const rune = () => runeOf(run, knight.id, "a");
    const first = solve(run, EN, rune(), (w) => letterCount(w, EN) >= 6 && letterCount(w, EN) <= 8);
    assert.ok(first);
    const climbed = letterCount(first, EN);
    let hp = knight.hp;
    assert.ok(lands(run, party, "a", first));
    assert.ok(knight.hp < hp);
    assert.equal(knight.g, `${EN}${DG_RUNE_SEP}${climbed + 1}`);
    const own = knight.r.a;
    const short = solve(run, EN, rune(), (w) => letterCount(w, EN) <= climbed && letterCount(w, EN) >= 3);
    assert.ok(short);
    hp = knight.hp;
    assert.ok(lands(run, party, "a", short), "a blocked word is still accepted");
    assert.equal(lastEvent(party, "dg-hit").b, 1);
    assert.equal(knight.hp, hp);
    assert.equal(knight.r.a, own);
    const reset = letterCount(short, EN) + 1;
    assert.equal(knight.g, `${EN}${DG_RUNE_SEP}${Math.max(RUN.LADDER_MIN, reset)}`);
    assert.ok(lands(run, party, "a", solve(run, EN, rune(), (w) => letterCount(w, EN) >= reset)));
    assert.ok(knight.hp < hp);
    const runtime = run["foes"][0];
    assert.ok(runtime);
    runtime.ladder.set(EN, 40);
    run["publishGimmick"](runtime);
    assert.equal(knight.g, `${EN}${DG_RUNE_SEP}${RUN.LADDER_CAP}`);
  });

  it("beating a special foe pays a bounty to everyone and loot after the room", () => {
    const { run, party } = newRun(["a", "b"], 72);
    run.start();
    const [knight] = spawnSpecial(run, DG_FOE.LADDER_KNIGHT, 1);
    assert.ok(knight);
    assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, knight.id, "a"), (w) => letterCount(w, EN) >= RUN.LADDER_MIN)));
    assert.deepEqual(lastEvent(party, "dg-hit").k, [knight.id]);
    assert.equal(run.scores.get("b"), foeSpecies(DG_FOE.LADDER_KNIGHT).bounty);
    until(run, DG_PHASE.LOOT, 60);
    assert.deepEqual(run.tally.loot, [DG_LOOT.ELITE]);
  });

  it("a foe that lands three hits while a player's rune goes unanswered rerolls that rune", () => {
    const players = ["a", "b"];
    const { run, party } = newRun(players, 52);
    run.start();
    untilStrike(run);
    run.state.mhp = run.state.hp = 60000;
    const foe = run["foes"][0];
    assert.ok(foe);
    foe.state.mhp = foe.state.hp = 60000;
    foe.kind = DG_RUNE.CONTAINS;
    foe.shared.clear();
    for (const sid of players) foe.runes.set(sid, { kind: DG_RUNE.CONTAINS, a: "IN", b: "", n: 0 });
    const strike = () => {
      foe.state.it = DG_INTENT.ATTACK;
      run["act"](foe);
    };
    const bRune = foe.runes.get("b");
    strike();
    strike();
    assert.equal(foe.runes.get("b"), bRune);
    assert.ok(lands(run, party, "a", solve(run, EN, runeOf(run, foe.state.id, "a"))));
    const fresh = foe.runes.get("a");
    strike();
    assert.notEqual(foe.runes.get("b"), bRune);
    assert.equal(foe.runes.get("a"), fresh);
    strike();
    assert.equal(foe.runes.get("a"), fresh);
    strike();
    assert.notEqual(foe.runes.get("a"), fresh, "the hit restarted the count");
  });

  it("always shows at least one door, hides chest doors and shows a single door", () => {
    const { run } = newRun(["a", "b", "c"], 9);
    run.start();
    const visibleCounts = new Set<number>();
    let chests = 0;
    for (const level of [1, 12, 23, 47]) {
      run["setLevel"](level);
      for (let i = 0; i < 150; i++) {
        run["openVote"]();
        const dr = run.state.dr;
        const truth = run["doorTruth"];
        assert.equal(dr.length, truth.length);
        let visible = 0;
        for (let d = 0; d < dr.length; d++) {
          if (truth[d] === DG_ROOM.TREASURE) chests++;
          if (dr[d] === String(DG_ROOM.HIDDEN)) continue;
          visible++;
          assert.equal(dr[d], String(truth[d]));
          assert.notEqual(truth[d], DG_ROOM.TREASURE);
        }
        assert.ok(visible >= 1);
        visibleCounts.add(visible);
      }
    }
    assert.ok(chests > 0);
    assert.deepEqual([...visibleCounts].sort(), [1, 2, 3]);
    run["setLevel"](DG_ACT_LEVELS - 1);
    run["openVote"]();
    assert.equal(run.state.dr, String(DG_ROOM.BOSS));
  });
});
