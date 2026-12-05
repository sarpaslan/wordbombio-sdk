import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { letterCount } from "../src/game/letters.js";
import { lootGold } from "../src/game/market.js";
import { chainWords, prefixSize, puzzleReady, statueCategories, torchCount, torchRow, wheelWords, wordleReady, wordleScore } from "../src/game/puzzles.js";
import { DungeonRng } from "../src/game/rng.js";
import type { DungeonRun } from "../src/game/run.js";
import { DG_CHEST, DG_LOOT, DG_PHASE, DG_PUZZLE, DG_ROOM, DG_RUNE_SEP, DG_SEP, DG_WORDLE_TRIES, SUBMIT, dgTorchLength, dgTorchStart } from "../src/game/shared.js";
import { size } from "../src/game/state.js";
import { PUZZLES, RUN } from "../src/tuning.js";
import { CATEGORIES } from "./fixture.js";
import { EN, TR, advance, count, findWord, lands, newRun, play, syllablesOf, words, type Party } from "./helpers.js";

function begin(players: string[], kind: number, rt: number, languages: Record<string, string> = {}, seed = 7, level = 1) {
  const { run, party } = newRun(players, seed, { languages, shrine: 0 });
  run.start();
  run.state.lv = level;
  run.state.rt = rt;
  const started = run["startMini"](kind);
  return { run, party, started };
}

function startingWith(run: DungeonRun, language: string, entry: string, skip: readonly string[] = []): string {
  const start = dgTorchStart(entry);
  const exact = dgTorchLength(entry);
  return (
    findWord(language, (w) => {
      if (!w.startsWith(start) || run.used.has(w) || skip.includes(w)) return false;
      const n = letterCount(w, language);
      return exact > 0 ? n === exact : n >= Math.max(PUZZLES.TORCH_MIN_LETTERS, Array.from(start).length + 1);
    }) ?? ""
  );
}

function secret(run: DungeonRun): string {
  return run["mini"]?.solution?.(EN) ?? "";
}

function rows(run: DungeonRun): Array<{ word: string; res: string }> {
  return run.state.zd ? run.state.zd.split(DG_SEP).map((part) => ({ word: part.split(DG_RUNE_SEP)[0] ?? "", res: part.split(DG_RUNE_SEP)[1] ?? "" })) : [];
}

function guesses(answer: string, n: number): string[] {
  return words
    .words(EN)
    .filter((w) => w !== answer && letterCount(w, EN) === 5 && !/['-]/.test(w))
    .slice(0, n);
}

function categoryWord(run: DungeonRun, language: string, name: string): string {
  return (CATEGORIES[name] ?? []).find((w) => !run.used.has(w) && words.check(language, w).valid) ?? "";
}

function lightAll(run: DungeonRun, party: Party, sid: string, entries: readonly string[]): void {
  for (const entry of entries) assert.ok(lands(run, party, sid, startingWith(run, EN, entry)), `could not light ${entry}`);
}

describe("dungeon puzzle rooms", () => {
  it("mixed language parties get torches but never the same-language vault", () => {
    assert.ok(puzzleReady(DG_PUZZLE.TORCH, [EN, TR], words));
    assert.ok(puzzleReady(DG_PUZZLE.WORDLE, [EN], words));
    assert.ok(!puzzleReady(DG_PUZZLE.WORDLE, [EN, TR], words));
    assert.ok(!wordleReady(words, [EN, TR]));
  });

  describe("torch alphabet", () => {
    it("rolls 5 to 7 torches with starts that begin real words in each language", () => {
      assert.equal(torchCount(0), PUZZLES.TORCH_MIN);
      assert.equal(torchCount(50), PUZZLES.TORCH_MAX);
      const { run, started } = begin(["a", "b"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE, { b: TR });
      assert.ok(started);
      assert.equal(run.state.ph, DG_PHASE.PUZZLE);
      for (const language of [EN, TR]) {
        const starts = syllablesOf(run.state.lk[language]);
        assert.equal(starts.length, run.state.pn);
        assert.equal(new Set(starts).size, starts.length);
        for (const start of starts) assert.ok(words.words(language).filter((w) => w.startsWith(dgTorchStart(start))).length >= PUZZLES.TORCH_WORDS);
      }
    });

    it("lights left to right in each player's own starts and resets when the flame dies", () => {
      const { run, party } = begin(["a", "b"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE, { b: TR });
      const en = syllablesOf(run.state.lk[EN]);
      const tr = syllablesOf(run.state.lk[TR]);
      assert.equal(play(run, party, "a", startingWith(run, EN, en[1] ?? "")), SUBMIT.WRONG);
      assert.ok(lands(run, party, "a", startingWith(run, EN, en[0] ?? "")));
      assert.equal(run.state.pg, 1);
      assert.ok(run.state.zm > 0 && run.state.zt > 0);
      assert.ok(lands(run, party, "b", startingWith(run, TR, tr[1] ?? "")));
      assert.equal(run.state.pg, 2);
      advance(run, PUZZLES.BURN_MS + 300);
      assert.equal(run.state.pg, 0);
      assert.equal(run.state.zm, 0);
      assert.equal(run.state.ph, DG_PHASE.PUZZLE);
    });

    it("all torches lit opens the puzzle chest and pays every word", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE);
      const starts = syllablesOf(run.state.lk[EN]);
      lightAll(run, party, "a", starts);
      assert.equal(run.state.ph, DG_PHASE.LOOT);
      assert.equal(run.state.ch, DG_CHEST.OPEN);
      assert.deepEqual(run.tally.loot, [DG_LOOT.PUZZLE]);
      assert.equal(run.scores.get("a"), starts.length * RUN.PUZZLE_WORD_SCORE);
    });

    it("torch and chain starts grow with the level tiers and fall back a size when a tier is too thin", () => {
      assert.deepEqual([1, 20, 21, 45, 46, 70, 71].map((lv) => prefixSize(lv, EN)), [1, 1, 2, 2, 3, 3, 4]);
      assert.equal(prefixSize(90, "ja"), PUZZLES.SCRIPT_PREFIX_MAX);
      for (const [level, tier] of [[1, 1], [30, 2], [60, 3], [80, 4]] as const) {
        const torch = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE, {}, 7, level);
        const starts = syllablesOf(torch.run.state.lk[EN]);
        assert.equal(starts.length, torch.run.state.pn);
        for (const entry of starts) assert.equal(Array.from(dgTorchStart(entry)).length, Math.min(PUZZLES.TORCH_PREFIX_MAX, tier));
        assert.equal(play(torch.run, torch.party, "a", dgTorchStart(starts[0] ?? "")), SUBMIT.WRONG, "the start alone never lights a torch");
        const chain = begin(["a"], DG_PUZZLE.CHAIN, DG_ROOM.PUZZLE, {}, 7, level);
        chain.run.tick(RUN.CHEST_RISE_MS);
        const link = chain.run.state.lk[EN] ?? "";
        assert.ok(Array.from(link).length >= Math.min(tier, 3) && Array.from(link).length <= tier, `level ${level} chain ${link}`);
        assert.ok(lands(chain.run, chain.party, "a", startingWith(chain.run, EN, link)));
        const next = Array.from(chain.run.state.lk[EN] ?? "").length;
        assert.ok(next >= 1 && next <= tier);
      }
    });

    it("late torch rows can ask for an exact letter count", () => {
      const row = torchRow(words, EN, 5, new DungeonRng(11), 2, true);
      assert.ok(row && row.length === 5);
      for (const entry of row) {
        assert.ok(dgTorchLength(entry) > Array.from(dgTorchStart(entry)).length && dgTorchLength(entry) <= PUZZLES.TORCH_EXACT_MAX);
      }
      for (let seed = 1; seed < 40; seed++) {
        const { run, party } = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE, {}, seed, PUZZLES.TORCH_EXACT_FROM);
        const entry = syllablesOf(run.state.lk[EN])[0] ?? "";
        const exact = dgTorchLength(entry);
        if (exact === 0) continue;
        const start = dgTorchStart(entry);
        const wrong = findWord(EN, (w) => w.startsWith(start) && letterCount(w, EN) === exact + 1);
        if (wrong) assert.equal(play(run, party, "a", wrong), SUBMIT.WRONG);
        assert.ok(lands(run, party, "a", startingWith(run, EN, entry)));
        assert.equal(run.state.pg, 1);
        return;
      }
      assert.fail("no seed rolled an exact torch row");
    });

    it("relighting after the flame dies never keeps the room open forever", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE);
      const starts = syllablesOf(run.state.lk[EN]);
      lightAll(run, party, "a", starts.slice(0, -1));
      let relit = 0;
      for (;;) {
        advance(run, PUZZLES.BURN_MS * PUZZLES.BURN_SOLO_SCALE + 200);
        if (run.state.ph !== DG_PHASE.PUZZLE || relit >= 10) break;
        assert.equal(run.state.pg, 0);
        assert.ok(lands(run, party, "a", startingWith(run, EN, starts[0] ?? "")));
        relit++;
      }
      assert.ok(relit <= 2);
      assert.equal(run.state.ch, DG_CHEST.EMPTY);
    });

    it("a retry started after the flame dies can still finish the row", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE);
      const starts = syllablesOf(run.state.lk[EN]);
      lightAll(run, party, "a", starts.slice(0, -1));
      advance(run, PUZZLES.BURN_MS * PUZZLES.BURN_SOLO_SCALE + 200);
      assert.equal(run.state.pg, 0);
      starts.forEach((entry, i) => {
        if (i > 0) advance(run, PUZZLES.BURN_MS - 1000);
        assert.ok(lands(run, party, "a", startingWith(run, EN, entry)));
      });
      assert.equal(run.state.ch, DG_CHEST.OPEN);
    });

    it("closes empty when nobody lights a torch", () => {
      const { run } = begin(["a"], DG_PUZZLE.TORCH, DG_ROOM.PUZZLE);
      advance(run, PUZZLES.TORCH_IDLE_MS + 200);
      assert.equal(run.state.ph, DG_PHASE.LOOT);
      assert.equal(run.state.ch, DG_CHEST.EMPTY);
    });
  });

  describe("lock puzzles", () => {
    it("the letter wheel and the chain grow with level and party", () => {
      assert.deepEqual([wheelWords(1, 1), wheelWords(9, 3), wheelWords(15, 6), wheelWords(50, 1), wheelWords(100, 2)], [3, 5, 9, 8, 12]);
      assert.equal(chainWords(1, 1), PUZZLES.CHAIN_WORDS + 2);
      assert.equal(chainWords(1, 3) - chainWords(1, 2), 2);
      assert.ok(chainWords(80, 3) > chainWords(1, 3));
    });

    it("counts alive players live, so a leaver lowers the goal and can finish the puzzle", () => {
      const players = ["a", "b", "c"];
      const wheel = begin(players, DG_PUZZLE.WHEEL, DG_ROOM.PUZZLE, {}, 7, 15);
      assert.ok(wheel.started);
      assert.equal(new Set(wheel.run.state.lk[EN] ?? "").size, PUZZLES.WHEEL_LETTERS);
      assert.equal(wheel.run.state.pn, wheelWords(15, 3));
      players.pop();
      wheel.run.tick(100);
      assert.equal(wheel.run.state.pn, wheelWords(15, 2));
      players.push("c", "d");
      wheel.run.tick(100);
      assert.equal(wheel.run.state.pn, wheelWords(15, 4));
      const pair = ["a", "b"];
      const chain = begin(pair, DG_PUZZLE.CHAIN, DG_ROOM.PUZZLE);
      assert.equal(chain.run.state.pn, chainWords(1, 2));
      chain.run.state.pg = chainWords(1, 1);
      chain.run.tick(100);
      assert.equal(chain.run.state.ph, DG_PHASE.PUZZLE);
      pair.pop();
      chain.run.tick(100);
      assert.equal(chain.run.state.ph, DG_PHASE.LOOT);
      assert.equal(chain.run.state.ch, DG_CHEST.OPEN);
    });

    it("the wheel takes 4+ letter words made of its letters", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.WHEEL, DG_ROOM.PUZZLE, {}, 7, 15);
      run.tick(RUN.CHEST_RISE_MS);
      const letters = run.state.lk[EN] ?? "";
      const word = findWord(EN, (w) => letterCount(w, EN) >= 4 && [...w].every((ch) => letters.includes(ch)));
      const off = findWord(EN, (w) => letterCount(w, EN) >= 4 && ![...w].every((ch) => letters.includes(ch)));
      assert.ok(word && off);
      assert.equal(play(run, party, "a", off), SUBMIT.WRONG);
      assert.ok(lands(run, party, "a", word));
      assert.equal(run.state.pg, 1);
      assert.equal(play(run, party, "a", word), SUBMIT.TYPED_BEFORE);
    });
  });

  describe("category statues", () => {
    it("only offers categories every party language has with enough words", () => {
      assert.ok(statueCategories(words, [EN]).length >= PUZZLES.STATUES);
      assert.ok(statueCategories(words, [EN, TR]).length >= PUZZLES.STATUES);
      assert.ok(!puzzleReady(DG_PUZZLE.STATUE, ["xx-XX"], words));
    });

    it("lights a statue with a word from its category in the player's language", () => {
      const { run, party, started } = begin(["a", "b"], DG_PUZZLE.STATUE, DG_ROOM.PUZZLE, { b: TR });
      assert.ok(started);
      const names = run.state.zd.split(DG_SEP).map((part) => part.split(DG_RUNE_SEP)[0] ?? "");
      assert.equal(names.length, PUZZLES.STATUES);
      assert.equal(play(run, party, "a", "ZZZZQX"), SUBMIT.WRONG);
      assert.ok(lands(run, party, "b", categoryWord(run, TR, names[0] ?? "")));
      assert.equal(run.state.pg, 1);
      assert.ok(run.state.zd.split(DG_SEP).some((part) => part.endsWith(`${DG_RUNE_SEP}b`)));
    });

    it("waking all three statues opens the chest", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.STATUE, DG_ROOM.PUZZLE);
      for (let i = 0; i < PUZZLES.STATUES && run.state.ph === DG_PHASE.PUZZLE; i++) {
        const open = run.state.zd
          .split(DG_SEP)
          .map((part) => part.split(DG_RUNE_SEP))
          .find(([, by]) => !by);
        assert.ok(open);
        assert.ok(lands(run, party, "a", categoryWord(run, EN, open[0] ?? "")));
      }
      assert.equal(run.state.ph, DG_PHASE.LOOT);
      assert.deepEqual(run.tally.loot, [DG_LOOT.PUZZLE]);
    });
  });

  describe("wordle vault", () => {
    it("scores guesses with the shared Wordle rules", () => {
      assert.equal(wordleScore("CRANE", "CRANE"), "22222");
      assert.equal(wordleScore("ALLEY", "LLAMA"), "12100");
      assert.equal(wordleScore("EERIE", "THERE"), "10102");
      assert.equal(wordleScore("SPEED", "ABIDE"), "00101");
    });

    it("the vault door is only offered to same language parties", () => {
      const doors = (languages: Record<string, string>) => {
        const { run } = newRun(["a", "b"], 99, { languages, shrine: 0 });
        run.start();
        run.state.lv = 12;
        let vaults = 0;
        for (let i = 0; i < 400; i++) vaults += run["rollDoors"]().filter((d) => d === DG_ROOM.VAULT).length;
        return vaults;
      };
      assert.ok(doors({}) > 0);
      assert.equal(doors({ b: TR }), 0);
      assert.ok(!begin(["a", "b"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT, { b: TR }).started);
    });

    it("a solo guess is played at once and the answer opens the big chest", () => {
      const { run, party, started } = begin(["a"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      assert.ok(started);
      const answer = secret(run);
      assert.equal(letterCount(answer, EN), 5);
      const [miss = ""] = guesses(answer, 1);
      assert.ok(lands(run, party, "a", miss));
      assert.deepEqual(rows(run), [{ word: miss, res: wordleScore(miss, answer) }]);
      assert.equal(play(run, party, "a", miss), SUBMIT.WRONG, "a played word can't be guessed again");
      assert.ok(lands(run, party, "a", answer));
      assert.equal(run.state.pg, 2);
      advance(run, PUZZLES.WORDLE_REVEAL_MS + 200);
      assert.equal(run.state.ch, DG_CHEST.OPEN);
      assert.deepEqual(run.tally.loot, [DG_LOOT.VAULT]);
      assert.equal(run.state.lk[EN], answer);
    });

    it("the party decides together: a majority plays, a full tie goes to the earliest", () => {
      const { run, party } = begin(["a", "b", "c"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      const [x = "", y = ""] = guesses(secret(run), 2);
      assert.ok(lands(run, party, "a", x));
      assert.equal(rows(run).length, 0);
      assert.equal(run.state.zp.a, x);
      assert.ok(run.state.zm > 0);
      assert.ok(lands(run, party, "b", y));
      assert.equal(rows(run).length, 0);
      assert.ok(lands(run, party, "c", x), "backing a proposed word is allowed");
      assert.deepEqual(rows(run).map((r) => r.word), [x]);
      assert.equal(size(run.state.zp), 0);
      const duo = begin(["a", "b"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT, {}, 11);
      const [p = "", q = ""] = guesses(secret(duo.run), 2);
      assert.ok(lands(duo.run, duo.party, "a", p));
      assert.ok(lands(duo.run, duo.party, "b", q));
      assert.deepEqual(rows(duo.run).map((r) => r.word), [p]);
    });

    it("a lone proposal is played when the vote window runs out", () => {
      const { run, party } = begin(["a", "b", "c"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      const [x = ""] = guesses(secret(run), 1);
      assert.ok(lands(run, party, "a", x));
      advance(run, PUZZLES.WORDLE_VOTE_MS + 300);
      assert.deepEqual(rows(run).map((r) => r.word), [x]);
    });

    it("a stalled try burns a blank row, an untouched vault seals empty", () => {
      const stalled = begin(["a"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      assert.ok(lands(stalled.run, stalled.party, "a", guesses(secret(stalled.run), 1)[0] ?? ""));
      advance(stalled.run, PUZZLES.WORDLE_TRY_MS + 300);
      assert.deepEqual(rows(stalled.run).map((r) => r.word), [rows(stalled.run)[0]?.word, ""]);
      assert.equal(stalled.run.state.ph, DG_PHASE.PUZZLE);
      const idle = begin(["a"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      const answer = secret(idle.run);
      advance(idle.run, PUZZLES.WORDLE_IDLE_MS + 300);
      assert.equal(idle.run.state.ch, DG_CHEST.EMPTY);
      assert.equal(idle.run.state.lk[EN], answer);
    });

    it("missing the sixth try wipes the party and determination cannot save it", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT, {}, 5);
      for (const word of guesses(secret(run), DG_WORDLE_TRIES)) assert.ok(lands(run, party, "a", word));
      assert.equal(rows(run).length, DG_WORDLE_TRIES);
      advance(run, PUZZLES.WORDLE_REVEAL_MS + 200);
      assert.equal(count(party, "dg-det"), 0);
      assert.equal(run.state.ph, DG_PHASE.WIPE);
      assert.equal(run.state.hp, 0);
    });

    it("a solved vault pays big and heals a quarter of the pool", () => {
      const { run, party } = begin(["a"], DG_PUZZLE.WORDLE, DG_ROOM.VAULT);
      run.state.hp = 1;
      const gold = run.state.gd;
      assert.ok(lands(run, party, "a", secret(run)));
      advance(run, PUZZLES.WORDLE_REVEAL_MS + 200);
      assert.deepEqual(run.tally.loot, [DG_LOOT.VAULT]);
      assert.equal(run.state.hp, Math.min(run.state.mhp, 1 + Math.ceil(run.state.mhp * RUN.ROOM_HEAL)));
      assert.ok(run.state.gd - gold >= Math.floor(lootGold(DG_LOOT.VAULT, 0, 1) * (1 + RUN.WORDLE_GOLD_SCALE)));
      assert.ok((run.scores.get("a") ?? 0) >= RUN.VAULT_SCORE);
    });
  });
});
