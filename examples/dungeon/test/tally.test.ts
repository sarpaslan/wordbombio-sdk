import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { foeSpecies } from "../src/game/foes.js";
import { DG_FOE, DG_RUNE } from "../src/game/shared.js";
import { DungeonTally } from "../src/game/tally.js";
import { EN, findWord, lands, newRun, untilStrike } from "./helpers.js";

describe("dungeon run tally", () => {
  it("sums the party damage, score, words and time", () => {
    const tally = new DungeonTally();
    tally.hit("a", 10);
    tally.hit("b", 14);
    tally.hit("a", 9);
    tally.hit("b", 0);
    tally.scored(40);
    tally.scored(-5);
    tally.scored(15);
    tally.word();
    tally.word();
    assert.equal(tally.damage.get("a"), 19);
    const end = tally.summary({ level: 23, ms: 61400, gold: 37 });
    assert.deepEqual(end, { lv: 23, v: 0, t: 61, k: 0, m: 0, b: 0, w: 2, d: 33, s: 55, by: -1, br: -1, g: 37 });
  });

  it("a victory clears the wipe cause and marks the run won", () => {
    const tally = new DungeonTally();
    tally.met(DG_FOE.MIRROR, DG_RUNE.REVERSE);
    tally.wipe(DG_FOE.MIRROR);
    tally.victory();
    const end = tally.summary({ level: 100, ms: 0, gold: 0 });
    assert.equal(end.v, 1);
    assert.equal(end.by, -1);
    assert.equal(end.br, -1);
  });

  it("counts kills, spares and bosses and names the wipe foe with the rune it first showed", () => {
    const tally = new DungeonTally();
    tally.met(DG_FOE.SLIME, DG_RUNE.CONTAINS);
    tally.met(DG_FOE.MIRROR, DG_RUNE.REVERSE);
    tally.met(DG_FOE.MIRROR, DG_RUNE.CONTAINS);
    tally.slay(DG_FOE.SLIME, DG_RUNE.CONTAINS, false);
    tally.spare(DG_FOE.SLIME, DG_RUNE.CONTAINS);
    tally.slay(DG_FOE.BONE_KING, DG_RUNE.CONTAINS, true);
    tally.wipe(DG_FOE.MIRROR);
    const end = tally.summary({ level: 1, ms: 0, gold: 0 });
    assert.equal(end.k, 2);
    assert.equal(end.m, 1);
    assert.equal(end.b, 1);
    assert.equal(end.by, DG_FOE.MIRROR);
    assert.equal(end.br, DG_RUNE.REVERSE);
    assert.deepEqual(tally.slainByKind(), new Map([[DG_FOE.SLIME, 1], [DG_FOE.BONE_KING, 1]]));
  });

  it("records each player's strike damage and kills exactly as the hits were sent", () => {
    const players = ["a", "b"];
    const { run, party } = newRun(players, 52);
    run.start();
    untilStrike(run);
    for (const foe of run.state.foes) foe.mhp = foe.hp = 1000;
    for (const sid of players) {
      for (let i = 0; i < 3; i++) {
        const foe = run["foes"][0];
        if (!foe) break;
        for (const p of players) foe.runes.set(p, { kind: DG_RUNE.CONTAINS, a: "IN", b: "", n: 0 });
        assert.ok(lands(run, party, sid, findWord(EN, (w) => w.includes("IN") && !run.used.has(w))));
      }
    }
    const hits = party.events.filter((e) => e.type === "dg-hit").map((e) => e.data as { d: number[]; k: number[] });
    const sent = hits.reduce((sum, h) => sum + h.d.reduce((a, b) => a + b, 0), 0);
    assert.equal([...run.tally.damage.values()].reduce((a, b) => a + b, 0), sent);
    for (const sid of players) assert.ok((run.tally.damage.get(sid) ?? 0) > 0);
    assert.equal(run.tally.slain, hits.reduce((sum, h) => sum + h.k.length, 0));
    assert.equal(run.tally.words, run.used.size);
  });

  it("names the foe that landed the wipe and the rune it wanted", () => {
    const { run, party } = newRun(["a", "b"], 77);
    run.start();
    for (let i = 0; i < 20000 && !run.finished; i++) run.tick(100);
    assert.ok(run.finished && party.finished);
    assert.ok(run.tally.species.has(run.tally.wipedBy));
    foeSpecies(run.tally.wipedBy);
    const end = run.tally.summary({ level: run.state.lv, ms: run.runMs, gold: run.state.gd });
    assert.equal(end.by, run.tally.wipedBy);
    assert.equal(end.br, run.tally.species.get(run.tally.wipedBy)?.rune);
    assert.ok(end.t > 0);
  });
});
