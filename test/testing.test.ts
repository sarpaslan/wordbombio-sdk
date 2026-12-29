import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solves, WordBombError, type FedPrompt, type HostedGame, type LanguageDef, type PromptFeeder, type SyllablePool, type SyllableQuery } from "@wordbombio/sdk";
import { createTestFeed, createTestGame, createTestWords } from "@wordbombio/sdk/testing";
import type { WorldDef } from "@wordbombio/sdk/world";
import { walk } from "./world-helpers.js";

const options = {
  rounds: { type: "number", label: "Rounds", min: 1, max: 5, default: 2 },
  speed: { type: "choice", label: { en: "Speed", fr: "Vitesse" }, choices: ["slow", "fast"] },
} as const;

interface State {
  prompt: string;
  round: number;
  scores: Record<string, number>;
  endsAt: number;
}

interface View {
  solved: number;
}

type Game = HostedGame<State, View, typeof options>;

function fragments(pool: SyllablePool) {
  return (game: Game) => {
    game.state = { prompt: "", round: 0, scores: {}, endsAt: 0 };
    const roundMs = () => (game.options.speed === "fast" ? 5_000 : 10_000);
    const ranking = () =>
      [...game.players.values()]
        .filter((player) => !player.spectating)
        .map((player) => player.sid)
        .sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
    const round = () => {
      if (game.state.round >= game.options.rounds) {
        game.end({ ranking: ranking(), scores: game.state.scores }).catch(() => {});
        return;
      }
      game.state.round++;
      game.state.prompt = pool.take(game.languages[0] ?? game.language)?.syllable ?? "AN";
      game.state.endsAt = game.now() + roundMs();
      game.after(roundMs(), round);
    };
    game.on("join", ({ player }) => {
      game.view(player.sid).solved ??= 0;
    });
    game.on("start", () => {
      game.state.scores = {};
      game.state.round = 0;
      round();
    });
    game.on("submit", ({ player, word, valid }) => {
      if (!valid || !solves(word, game.state.prompt) || game.used.has(word)) {
        game.emit("nope", { word }, { to: player.sid });
        return;
      }
      game.used.add(word);
      game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length;
      game.view(player.sid).solved++;
      game.emit("solved", { sid: player.sid, word });
    });
    game.on("input", ({ player, name }) => {
      if (name === "give-up" && game.started) game.abort().catch(() => {});
      else if (name === "wave") game.emit("wave", { sid: player.sid });
    });
  };
}

describe("@wordbombio/sdk/testing", () => {
  it("refuses inputs a page can't send and trims text like the server", () => {
    const got: unknown[] = [];
    const t = createTestGame((game) => void game.on("input", ({ data }) => got.push(data)), { players: [{ name: "Ann" }] });
    assert.throws(() => t.input("s1", "say", "x".repeat(2047)), { code: "INVALID" });
    assert.throws(() => t.input("s1", "say", { text: "one\ntwo" }), { code: "INVALID" });
    assert.throws(() => t.input("s1", "say", [[[[[[[[[1]]]]]]]]]), { code: "INVALID" });
    assert.throws(() => t.submit("s1", "x".repeat(65)), { code: "INVALID" });
    t.input("s1", "say", { text: " hi " });
    assert.deepEqual(got, [{ text: "hi" }]);
  });

  it("seats a player under the user id given, who can leave and come back", () => {
    const joined: string[] = [];
    const t = createTestGame((game) => void game.on("join", ({ player }) => joined.push(`${player.userId}:${player.sid}`)), { players: [{ name: "Ann", userId: "ann" }, { name: "Bob" }] });
    assert.throws(() => t.join({ name: "Ann", userId: "ann" }), { code: "INVALID" });
    t.leave("s1");
    assert.equal(t.join({ name: "Ann", userId: "ann" }).userId, "ann");
    assert.deepEqual(joined.slice(-1), ["ann:s3"]);
  });

  it("stops the match when the last seated player leaves, and ranks only who played, like the server", async () => {
    let stops = 0;
    const t = createTestGame((game) => void game.on("stop", () => stops++), { players: [{ name: "Ann" }, { name: "Bob" }, { name: "Cid", spectating: true }] });
    t.start();
    t.leave("s1");
    const ending = t.game.end({ ranking: ["s1", "s3", "s2"], scores: { s1: 5, s2: 3, s3: 1 } });
    await t.settle();
    await ending;
    assert.deepEqual(t.result, { ranking: ["s1", "s2"], scores: { s1: 5, s2: 3 } });
    t.start();
    t.change("s2", { spectating: true });
    assert.equal(t.result, "aborted");
    assert.equal(stops, 2);
  });

  it("drops events that wait too long for the limits, like a live room", () => {
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }] });
    for (let i = 0; i < 40; i++) t.game.emit("piece", "x".repeat(8000), { to: "s1" });
    t.advance(5000);
    assert.ok(t.events.length < 40, `sent ${t.events.length}`);
    assert.ok(t.errors.some((e) => /waited over 1300 ms/.test(e.message)));
  });

  it("plays a whole match of a mode on a manual clock", async () => {
    const pool = createTestWords().pool({ difficulty: [0.5, 0.75], size: 8 });
    await pool.ready("en-US");
    const t = createTestGame(fragments(pool), { options: { defs: options, values: { speed: "fast" } }, players: [{ name: "Ann" }, { name: "Bob" }, { name: "Cem", spectating: true }] });
    const stops: number[] = [];
    t.game.on("stop", () => stops.push(t.now()));
    assert.deepEqual(t.game.options, { rounds: 2, speed: "fast" });
    t.start();
    const first = t.game.state.prompt;
    assert.equal(first, "BYEN");
    assert.equal(t.game.state.endsAt, t.now() + 5_000);
    t.submit("s1", ` ${first.toLowerCase()}ing `);
    t.submit("s2", `${first}ING`);
    t.submit("s2", "xq", { valid: false });
    assert.deepEqual(t.game.state.scores, { s1: first.length + 3 });
    assert.deepEqual([...t.game.used], [`${first}ING`]);
    assert.deepEqual(t.events, [
      { name: "solved", data: { sid: "s1", word: `${first}ING` }, to: null },
      { name: "nope", data: { word: `${first}ING` }, to: ["s2"] },
      { name: "nope", data: { word: "XQ" }, to: ["s2"] },
    ]);
    assert.deepEqual(t.view("s1"), { solved: 1 });
    t.advance(4_999);
    assert.equal(t.game.state.round, 1);
    t.advance(1);
    assert.equal(t.game.state.round, 2);
    assert.notEqual(t.game.state.prompt, first);
    t.submit("s2", `${t.game.state.prompt}STER`);
    t.advance(5_000);
    assert.equal(t.game.started, true, "the room answers an end on a later turn");
    await t.settle();
    assert.deepEqual(t.result, { ranking: ["s1", "s2"], scores: { s1: 7, s2: 6 } });
    assert.equal(t.game.started, false);
    assert.deepEqual(stops, [t.now()], "the end stops the match before it resolves");
    assert.deepEqual(t.errors, []);
  });

  it("starts with the server's defaults, takes option changes between matches and refuses them during one", () => {
    const t = createTestGame(fragments(createTestWords().pool({ count: [1, 0] })), { options: { defs: options } });
    const changes: string[] = [];
    t.game.on("options", ({ options: next, previous }) => changes.push(`${previous.speed}>${next.speed} ${next.rounds}`));
    assert.deepEqual(t.game.options, { rounds: 2, speed: "slow" });
    t.setOptions({ speed: "fast", rounds: 4 });
    t.setOptions({ rounds: 4 });
    assert.deepEqual(changes, ["slow>fast 4"]);
    assert.throws(() => t.setOptions({ rounds: 6 }), { code: "INVALID", message: "options.rounds is a whole number from 1 to 5" });
    assert.throws(() => t.setOptions({ speed: "warp" as "fast" }), { code: "INVALID", message: "options.speed is one of slow, fast" });
    assert.throws(() => t.setOptions({ colour: "red" } as never), { code: "INVALID", message: "options.colour isn't an option of this mode" });
    t.join({ name: "Ann" });
    t.start();
    assert.throws(() => t.setOptions({ speed: "slow" }), { code: "INVALID" });
    assert.throws(() => createTestGame(() => {}, { options: { defs: options, values: { rounds: 0 } } }), { code: "INVALID" });
  });

  it("records an abort and refuses an end when no match runs, like the server", async () => {
    const t = createTestGame(fragments(createTestWords().pool({ count: [1, 0] })), { players: [{ name: "Ann" }], options: { defs: options } });
    await assert.rejects(t.game.end({ ranking: ["s1"] }), { code: "INVALID", message: "end: no match is running" });
    t.start();
    t.input("s1", "give-up");
    assert.equal(t.game.started, true);
    await t.settle();
    assert.equal(t.result, "aborted");
    assert.equal(t.game.started, false);
    t.start();
    await t.game.end({ ranking: ["s1"], outcome: "win" });
    assert.deepEqual(t.result, { ranking: ["s1"], outcome: "win" });
    t.start();
    await t.game.end({ ranking: [], outcome: "loss" });
    assert.deepEqual(t.result, { ranking: [], outcome: "loss" });
  });

  it("stops the match before end resolves, like the server, and clears its timers within the same advance", async () => {
    const seen: string[] = [];
    const t = createTestGame(
      (game) => {
        game.on("start", () => {
          game.every(400, () => seen.push(`tick ${game.now() - start}`));
          game.after(1_000, async () => {
            seen.push("ending");
            await game.end({ ranking: ["s1"] });
            seen.push(`ended, started ${game.started}`);
            game.after(500, () => seen.push(`results ${game.now() - start}`));
          });
        });
        game.on("stop", () => seen.push(`stop, result ${JSON.stringify(t.result)}`));
      },
      { players: [{ name: "Ann" }] },
    );
    const start = t.now();
    t.start();
    t.advance(2_000);
    assert.deepEqual(seen, ["tick 400", "tick 800", "ending", 'stop, result {"ranking":["s1"]}']);
    await t.settle();
    assert.deepEqual(seen.slice(4), ["ended, started false"]);
    assert.equal(t.game.started, false);
    t.advance(500);
    assert.deepEqual(seen.slice(5), ["results 2500"]);
    t.start();
    assert.equal(t.game.match, 2);
  });

  it("answers an end on a later turn like the room, so the code right after end() still runs inside the match", async () => {
    const seen: string[] = [];
    const t = createTestGame(
      (game) => {
        game.on("start", () => {
          game.after(1_000, () => {
            const ending = game.end({ ranking: ["s1"] });
            seen.push(`after end(), started ${game.started}`);
            game.after(300, () => seen.push("a timer set right after end()"));
            ending.then(() => seen.push(`resolved, started ${game.started}`));
          });
          game.after(1_000, () => seen.push(`a timer due at the same time, started ${game.started}`));
        });
        game.on("stop", () => seen.push("stop"));
        game.on("input", ({ name }) => {
          if (name !== "give-up") return;
          game.abort().catch(() => {});
          seen.push(`after abort(), started ${game.started}`);
        });
      },
      { players: [{ name: "Ann" }] },
    );
    t.start();
    t.advance(5_000);
    assert.deepEqual(seen, ["after end(), started true", "a timer due at the same time, started true", "stop"], "the stop lands before any later timer");
    await t.settle();
    assert.deepEqual(seen.slice(3), ["resolved, started false"]);
    t.start();
    t.input("s1", "give-up");
    assert.deepEqual(seen.slice(4), ["after abort(), started true"]);
    t.start();
    assert.deepEqual(seen.slice(5), ["stop"], "the room answers before the test's next move");
    assert.equal(t.result, "aborted");
    assert.equal(t.game.match, 3);
  });

  it("records no result for an end still waiting for its answer when the game closes", async () => {
    const seen: string[] = [];
    const t = createTestGame(
      (game) => {
        game.on("input", () => {
          game.end({ ranking: ["s1"] }).catch((e: WordBombError) => seen.push(e.code));
        });
        game.on("stop", () => seen.push("stop"));
      },
      { players: [{ name: "Ann" }], started: true },
    );
    t.input("s1", "done");
    t.close();
    await t.settle();
    assert.equal(t.result, null);
    assert.deepEqual(seen, ["INVALID"]);
  });

  it("settles the handlers' pending async work without moving the clock", async () => {
    const seen: string[] = [];
    const words = createTestWords({ pick: async () => "PLUM" });
    const t = createTestGame((game) => {
      game.on("start", async () => {
        const word = await words.pick({ length: [4, 4] });
        await Promise.resolve();
        seen.push(`${word} ${game.now()}`);
        game.after(1_000, () => seen.push(`late ${game.now()}`));
      });
    });
    const at = t.now();
    t.start();
    assert.deepEqual(seen, []);
    await t.settle();
    assert.deepEqual(seen, [`PLUM ${at}`]);
    assert.equal(t.now(), at);
    t.advance(1_000);
    assert.deepEqual(seen, [`PLUM ${at}`, `late ${at + 1_000}`]);
  });

  it("keeps timers and the signal from between matches through the next match and ends them at its stop", () => {
    const ticks: string[] = [];
    const signals: AbortSignal[] = [];
    const t = createTestGame(
      (game) => {
        signals.push(game.signal);
        game.every(1_000, () => ticks.push(game.started ? "match" : "lobby"));
        game.on("stop", () => game.after(1_500, () => ticks.push(`after stop, started ${game.started}`)));
      },
      { players: [{ name: "Ann" }] },
    );
    t.advance(2_000);
    t.start();
    assert.equal(signals[0]?.aborted, false);
    t.advance(1_000);
    t.stop();
    assert.equal(signals[0]?.aborted, true);
    t.advance(3_000);
    assert.deepEqual(ticks, ["lobby", "lobby", "match", "after stop, started false"]);
  });

  it("fires timers in time order, intervals included, and only up to the time advanced", () => {
    const seen: string[] = [];
    const t = createTestGame((game) => {
      game.on("start", () => {
        game.every(300, () => seen.push(`every ${game.now()}`));
        game.after(600, () => seen.push(`after600 ${game.now()}`));
        game.after(300, () => {
          seen.push(`after300 ${game.now()}`);
          game.after(0, () => seen.push(`now ${game.now()}`));
        });
        game.after(1_000, () => seen.push("never"))();
      });
    });
    const start = t.now();
    t.start();
    t.advance(299);
    assert.equal(seen.length, 0);
    t.advance(1);
    t.advance(600);
    assert.deepEqual(
      seen.map((line) => line.replace(/\d+$/, (at) => String(Number(at) - start))),
      ["every 300", "after300 300", "now 300", "after600 600", "every 600", "every 900"],
      "timers due together run in the order they were set, and an interval is set again each time it runs",
    );
    assert.equal(t.now(), start + 900);
    t.stop();
    t.advance(10_000);
    assert.equal(seen.length, 6, "timers end with the match");
    assert.throws(() => t.advance(-1), { code: "INVALID" });
  });

  it("tracks players, languages and changes, and checks sessions", () => {
    const t = createTestGame(() => {}, { language: "fr-FR" });
    const seen: string[] = [];
    t.game.on("languages", ({ languages }) => seen.push(languages.join(",")));
    assert.deepEqual(t.game.languages, ["fr-FR"]);
    const ann = t.join({ name: "Ann", language: "tr-TR" });
    assert.deepEqual(ann, { sid: "s1", userId: "u1", name: "Ann", language: "tr-TR", spectating: false, guest: false, look: "", room: "TEST" });
    const bob = t.join({ name: "Bob", spectating: true });
    assert.equal(bob.language, "fr-FR");
    t.change("s2", { spectating: false });
    t.change("s1", { language: "en-US" });
    t.leave("s2");
    assert.deepEqual(seen, ["tr-TR", "fr-FR,tr-TR", "en-US,fr-FR", "en-US"]);
    assert.throws(() => t.leave("s2"), { code: "NOT_FOUND" });
    assert.throws(() => t.submit("s9", "word"), { code: "NOT_FOUND" });
    assert.throws(() => t.input("s1", "Bad Name"), { code: "INVALID" });
    assert.throws(() => t.submit("s1", "  "), { code: "INVALID" });
  });

  it("gives test players a guest flag and a look, and fires change when a look arrives", () => {
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }, { name: "Cat", guest: true, look: "5.2.0.1" }] });
    const cat = t.game.players.get("s2");
    assert.equal(cat?.guest, true);
    assert.equal(cat?.look, "5.2.0.1");
    const changes: string[] = [];
    t.game.on("change", ({ player, previous }) => changes.push(`${player.sid} ${previous.look}>${player.look}`));
    assert.equal(t.change("s1", { look: "7.b.1.0" }).look, "7.b.1.0");
    assert.equal(t.change("s1", { language: "tr-TR" }).look, "7.b.1.0");
    assert.equal(t.change("s2", { spectating: true }).guest, true);
    assert.equal(t.change("s2", { look: "not a look" }).look, "");
    assert.deepEqual(changes, ["s1 >7.b.1.0", "s1 7.b.1.0>7.b.1.0", "s2 5.2.0.1>5.2.0.1", "s2 5.2.0.1>"]);
    assert.throws(() => t.join({ name: "Dan", look: 5 as unknown as string }), { code: "INVALID" });
    t.close();
  });

  it("keeps spectators out of a running match while late join is off, and lets them in once the game turns it on", () => {
    const t = createTestGame(
      (game) => {
        game.on("input", ({ name }) => {
          if (name === "open") game.lateJoin = true;
          if (name === "shut") game.lateJoin = false;
        });
      },
      { lateJoin: false, started: true, players: [{ name: "Ann" }, { name: "Bob", spectating: true }] },
    );
    assert.equal(t.game.lateJoin, false);
    assert.throws(() => t.change("s2", { spectating: false }), { code: "INVALID", message: /late join is off/ });
    const cem = t.join({ name: "Cem", spectating: true });
    t.stop();
    t.change(cem.sid, { spectating: false });
    t.start();
    t.input("s1", "open");
    assert.equal(t.game.lateJoin, true);
    assert.equal(t.change("s2", { spectating: false }).spectating, false);
    t.input("s1", "shut");
    t.change("s2", { spectating: true });
    assert.throws(() => t.change("s2", { spectating: false }), { code: "INVALID" });
    assert.throws(() => createTestGame(() => {}, { lateJoin: "no" as never }), { code: "INVALID" });
    assert.deepEqual(t.errors, []);
  });

  it("checks submits in the player's language and passes inputs as JSON", () => {
    const submits: unknown[] = [];
    const inputs: unknown[] = [];
    const t = createTestGame((game) => {
      game.on("submit", ({ player, game: _game, ...rest }) => submits.push([player.sid, rest]));
      game.on("input", ({ name, data }) => inputs.push([name, data]));
    }, { players: [{ name: "Ayşe", language: "tr-TR" }, { name: "Eva", language: "es-ES" }] });
    t.submit("s1", " istanbul ");
    t.submit("s2", "coraz\u00f3n!");
    t.submit("s2", "?");
    t.submit("s1", "kedi", { word: "KEDİ", valid: false, folded: true, categories: ["animals"], data: { aim: 2 } });
    t.input("s1", "aim", { at: new Date(0), skip: undefined });
    t.input("s1", "ping");
    assert.deepEqual(submits, [
      ["s1", { word: "İSTANBUL", typed: "istanbul", valid: true, folded: false, categories: [], data: undefined }],
      ["s2", { word: "CORAZON", typed: "coraz\u00f3n!", valid: true, folded: false, categories: [], data: undefined }],
      ["s2", { word: "", typed: "?", valid: false, folded: false, categories: [], data: undefined }],
      ["s1", { word: "KEDİ", typed: "kedi", valid: false, folded: true, categories: ["animals"], data: { aim: 2 } }],
    ]);
    assert.deepEqual(inputs, [["aim", { at: "1970-01-01T00:00:00.000Z" }], ["ping", undefined]]);
  });

  it("shows each player the view they received, and collects listener errors", () => {
    const t = createTestGame<{ n: number }, { secret: string; list: number[] }>((game) => {
      game.on("join", ({ player }) => {
        game.view(player.sid, { secret: player.name.toUpperCase(), list: [] });
      });
      game.on("input", ({ player }) => {
        game.view(player.sid).list.push(game.view(player.sid).list.length);
        if (game.view(player.sid).list.length > 2) throw new Error("too many");
      });
    }, { players: [{ name: "Ann" }, { name: "Bob" }] });
    assert.deepEqual(t.view("s1"), { secret: "ANN", list: [] });
    for (let i = 0; i < 3; i++) {
      t.input("s1", "add");
      t.advance(100);
    }
    assert.deepEqual(t.view("s1"), { secret: "ANN", list: [0, 1, 2] });
    assert.deepEqual(t.view("s2"), { secret: "BOB", list: [] });
    assert.equal(t.view("s9"), null);
    assert.deepEqual(t.errors.map((e) => e.message), ["too many"]);
    const closes: string[] = [];
    t.game.on("close", ({ reason }) => closes.push(reason));
    t.close();
    assert.deepEqual(closes, ["closed"]);
    assert.equal(t.game.isOpen, false);
  });

  it("gives deterministic words that check arguments like bot.words, pool included", async () => {
    const words = createTestWords();
    const rolls = await words.syllables({ kind: "contains", difficulty: [0, 1], n: 3, exclude: ["abe"] });
    assert.deepEqual(rolls, [
      { syllable: "AA", count: 10_000 },
      { syllable: "ACEN", count: 9_800 },
      { syllable: "AD", count: 9_700 },
    ]);
    assert.deepEqual(await words.syllables({ kind: "contains", difficulty: [0, 1], n: 3, exclude: ["abe"] }), rolls);
    await assert.rejects(words.syllables({ kind: "contains", n: 3 }), { code: "INVALID" });
    await assert.rejects(words.pick({ length: [0, 4] }), { code: "INVALID" });
    await assert.rejects(words.count("abcde"), { code: "INVALID" });
    assert.equal(await words.pick(), null);
    assert.equal(await words.count("ing"), 0);
    assert.deepEqual(await words.anchors({ kind: "ban", count: [1, 9], n: 2 }), []);
    assert.equal((await words.info()).letters.length, 26);
    const pool = words.pool({ difficulty: [0, 1], size: 8 });
    await pool.ready("de-DE");
    assert.equal(pool.size("de-DE"), 32);
    assert.deepEqual([pool.take("de-DE")?.syllable, pool.take("de-DE")?.syllable, pool.take("de-DE")?.syllable], ["AA", "ABD", "ACDE"]);
    assert.deepEqual(
      words.calls.map((c) => c.op),
      ["syllables", "syllables", "pick", "count", "anchors", "info", "syllables"],
    );
    const first = words.calls[0];
    assert.ok(first?.op === "syllables");
    assert.deepEqual([first.query.language, first.query.exclude, first.query.difficulty], ["en-US", ["ABE"], [0, 1]]);
    const counted = words.calls[3];
    assert.ok(counted?.op === "count");
    assert.deepEqual([counted.query.pattern, counted.query.language], ["ING", "en-US"]);
    assert.deepEqual(words.errors, []);
  });

  it("rolls each language's own syllables inside the difficulty, count and length windows", async () => {
    const words = createTestWords();
    const roll = async (query: Partial<SyllableQuery>) => (await words.syllables({ kind: "contains", n: 32, ...query })).map((r) => `${r.syllable} ${r.count}`);
    assert.deepEqual(await roll({ difficulty: [0, 0] }), ["AA 10000"]);
    assert.deepEqual(await roll({ difficulty: [1, 1], language: "fr-FR" }), ["DV 100"]);
    assert.deepEqual(await roll({ difficulty: [0.02, 0.03], language: "fr-FR" }), ["ACFR 9800"]);
    const middle = await roll({ difficulty: [0.5, 0.75] });
    assert.equal(middle.length, 25);
    assert.deepEqual([middle[0], middle[1], middle[2], middle.at(-1)], ["BYEN 5000", "BZ 4900", "CAE 4800", "CWEN 2600"]);
    assert.deepEqual(await roll({ count: [9_000, 9_200], language: "de" }), ["AIDE 9200", "AJ 9100", "AKD 9000"]);
    assert.deepEqual(await roll({ difficulty: [0, 0.1], count: [9_500, 0] }), ["AA 10000", "ABE 9900", "ACEN 9800", "AD 9700", "AEE 9600", "AFEN 9500"]);
    assert.deepEqual(await roll({ difficulty: [0.5, 0.5] }), []);
    const short = await roll({ difficulty: [0, 1], length: [2, 2] });
    assert.deepEqual([short.length, short[0], short[1], short.at(-1)], [32, "AA 10000", "AD 9700", "DP 700"]);
    assert.deepEqual((await roll({ difficulty: [0, 0.1], length: [3, 4], language: "tr-TR" })).map((r) => r.split(" ")[0]), ["ABT", "ACTR", "AET", "AFTR", "AHT", "AITR"]);
    assert.deepEqual(await roll({ difficulty: [0, 1], length: [5, 8] }), []);
    const pool = words.pool({ difficulty: [0.5, 0.75] });
    await Promise.all([pool.ready("en-US"), pool.ready("tr-TR")]);
    assert.deepEqual([pool.take("en-US")?.syllable, pool.take("tr-TR")?.syllable, pool.take("en-US")?.syllable], ["BYEN", "BYTR", "BZ"]);
  });

  it("says, like Words, when a roll checked the whole window, so its pools deal a narrow window on their own", async () => {
    const asked = (words: ReturnType<typeof createTestWords>) => words.calls.filter((call) => call.op === "syllables").length;
    const play = async (words: ReturnType<typeof createTestWords>, query: { difficulty: [number, number]; size?: number }) => {
      const pool = words.pool(query);
      await pool.ready("en-US");
      const seen = new Set<string>();
      for (let i = 0; i < 300; i++) {
        const roll = pool.take("en-US");
        assert.ok(roll);
        seen.add(roll.syllable);
        for (let k = 0; k < 3; k++) await new Promise((resolve) => setImmediate(resolve));
      }
      return seen;
    };
    const narrow = createTestWords();
    assert.deepEqual([...(await play(narrow, { difficulty: [0.97, 1] }))].sort(), ["DTE", "DUEN", "DV"]);
    assert.equal(asked(narrow), 1, "the first roll, then nothing until the recheck 90 minutes later");
    const wide = createTestWords();
    assert.equal((await play(wide, { difficulty: [0, 1], size: 8 })).size, 100);
    assert.equal(asked(wide), 4, "rolls until it saw all 100, then deals them");
    const window = ["AB", "CD", "EF"];
    const whole = createTestWords({ syllables: ({ exclude }) => ({ rolls: window.filter((s) => !exclude.includes(s)).map((syllable) => ({ syllable, count: 1 })), all: true }) });
    await play(whole, { difficulty: [0, 1] });
    assert.equal(asked(whole), 1);
    const unsaid = createTestWords({ syllables: ({ exclude }) => window.filter((s) => !exclude.includes(s)).map((syllable) => ({ syllable, count: 1 })) });
    await play(unsaid, { difficulty: [0, 1] });
    assert.equal(asked(unsaid), 1 + Math.floor(300 / 16), "a plain list says nothing, like an older Words");
    const batched = createTestWords() as unknown as { syllableBatch(query: SyllableQuery): Promise<{ rolls: unknown[]; all: boolean }> };
    assert.deepEqual(await batched.syllableBatch({ kind: "contains", count: [1, 1], n: 4, disjoint: true }), { rolls: [], all: true }, "a roll from an empty window is whole even with disjoint, as on Words");
    assert.deepEqual(await batched.syllableBatch({ kind: "contains", difficulty: [0.97, 1], n: 4, exclude: ["DTE", "DUEN", "DV"], disjoint: true }), { rolls: [], all: false }, "a roll from a window with syllables in it is never whole with disjoint, even when exclude leaves none");
    assert.deepEqual(await batched.syllableBatch({ kind: "contains", difficulty: [0.97, 1], n: 4, disjoint: true }), { rolls: ["DTE", "DUEN", "DV"].map((syllable, i) => ({ syllable, count: 100 * (3 - i) })), all: false });
    assert.deepEqual(await batched.syllableBatch({ kind: "contains", difficulty: [0.97, 1], n: 4, exclude: ["DTE", "DUEN", "DV"] }), { rolls: [], all: true });
  });

  it("waits out a pool's backoff on the clock of the test game it was given to", async () => {
    let asked = 0;
    const words = createTestWords({
      syllables: () => {
        asked++;
        if (asked <= 2) throw new WordBombError("WORDS_DOWN", "the server can't look words up right now");
        return [{ syllable: "ING", count: 9 }];
      },
    });
    const pool = words.pool({ count: [1, 0] });
    const t = createTestGame(() => {}, { words });
    await assert.rejects(pool.ready("en-US"), { code: "WORDS_DOWN" });
    let state = "waiting";
    pool.ready("en-US").then(
      () => (state = "ready"),
      () => (state = "failed"),
    );
    t.advance(999);
    await t.settle();
    assert.deepEqual([asked, state], [1, "waiting"]);
    t.advance(1);
    await t.settle();
    assert.deepEqual([asked, state], [2, "failed"]);
    pool.ready("en-US").then(() => (state = "ready"));
    t.advance(1_999);
    await t.settle();
    assert.deepEqual([asked, state], [2, "failed"]);
    t.advance(1);
    await t.settle();
    assert.equal(state, "ready");
    assert.equal(pool.take("en-US")?.syllable, "ING");
    assert.equal(words.errors.length, 1);
    assert.throws(() => createTestGame(() => {}, { words: { ...words } }), { code: "INVALID", message: "words is what createTestWords returned" });
  });

  it("moves a shared createTestWords to each new test game's clock and drops the retries left on the last one", async () => {
    let down = true;
    const words = createTestWords({
      syllables: () => {
        if (down) throw new WordBombError("WORDS_DOWN", "the server can't look words up right now");
        return [{ syllable: "ING", count: 9 }];
      },
    });
    const pool = words.pool({ count: [1, 0] });
    const first = createTestGame(() => {}, { words });
    await assert.rejects(pool.ready("en-US"), { code: "WORDS_DOWN" });
    let state = "waiting";
    pool.ready("en-US").then(
      () => (state = "ready"),
      () => (state = "failed"),
    );
    await first.settle();
    first.close();
    down = false;
    const second = createTestGame(() => {}, { words });
    await second.settle();
    assert.equal(state, "ready", "the retry left on the closed game's clock doesn't hold up the new game");
    assert.equal(pool.take("en-US")?.syllable, "ING");
  });

  it("asks again on a new test game for a language Words said nothing fits", async () => {
    let rolls: Array<{ syllable: string; count: number }> = [];
    const words = createTestWords({ syllables: () => ({ rolls, all: true }) });
    const pool = words.pool({ count: [1, 0] });
    const first = createTestGame(() => {}, { words });
    await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" });
    rolls = [{ syllable: "ING", count: 9 }];
    await assert.rejects(pool.ready("en-US"), { code: "NOT_FOUND" }, "the same game waits for the recheck");
    first.close();
    const second = createTestGame(() => {}, { words });
    await second.settle();
    await pool.ready("en-US");
    assert.equal(pool.take("en-US")?.syllable, "ING");
  });

  it("leaves a shared createTestWords on its game when a new test game is refused", async () => {
    let down = true;
    const words = createTestWords({
      syllables: () => {
        if (down) throw new WordBombError("WORDS_DOWN", "the server can't look words up right now");
        return [{ syllable: "ING", count: 9 }];
      },
    });
    const pool = words.pool({ count: [1, 0] });
    const first = createTestGame(() => {}, { words, options: { defs: options } });
    await assert.rejects(pool.ready("en-US"), { code: "WORDS_DOWN" });
    let state = "waiting";
    pool.ready("en-US").then(
      () => (state = "ready"),
      () => (state = "failed"),
    );
    down = false;
    assert.throws(() => createTestGame(() => {}, { words, options: { defs: options, values: { rounds: 0 } } }), { code: "INVALID" });
    assert.throws(() => createTestGame(() => {}, { words, players: [{ name: " " }] }), { code: "INVALID" });
    await first.settle();
    assert.equal(state, "waiting", "the retry still waits on the first game's clock");
    first.advance(1_000);
    await first.settle();
    assert.equal(state, "ready");
  });

  it("answers with the functions it was given", async () => {
    const words = createTestWords({
      language: "fr-FR",
      syllables: ({ language, exclude }) => [{ syllable: `${language}-${exclude.length}`, count: 7 }],
      pick: ({ length }) => (length?.[0] === 5 ? "POMME" : null),
      count: (pattern, { edge }) => (edge === "ends" ? pattern.length : 1),
      info: (language) => ({ words: 9, letters: ["É"], hypo: language === "fr-FR", categories: [] }),
      anchors: () => [{ kind: "pair", anchor: "ON", count: 3, table: [["AN", 1]] }, { kind: "ban", anchor: "AN", count: 4, table: {} }],
    });
    assert.deepEqual(await words.syllables({ kind: "ends", count: [1, 0], n: 1, exclude: ["x", "y"] }), [{ syllable: "fr-FR-2", count: 7 }]);
    assert.equal(await words.pick({ length: [5, 5] }), "POMME");
    assert.equal(await words.count("ent", { edge: "ends" }), 3);
    assert.equal((await words.info()).hypo, true);
    assert.deepEqual(await words.anchors({ kind: "pair", count: [1, 0], n: 4 }), [{ kind: "pair", anchor: "ON", count: 3, table: [["AN", 1]] }]);
    const failing = createTestWords({
      syllables: () => {
        throw new WordBombError("WORDS_DOWN", "the server can't look words up right now");
      },
    });
    await assert.rejects(failing.pool({ count: [1, 0] }).ready("en-US"), { code: "WORDS_DOWN" });
    assert.equal(failing.errors.length, 1);
  });
});

describe("createTestFeed", () => {
  const fedOptions = {
    length: { type: "number", label: "Letters", min: 2, max: 4, default: 3 },
    edge: { type: "choice", label: "Prompts", choices: ["contains", "starts"] },
  } as const;
  const words = ["LIMA", "LIME", "MILE", "SLIM"];
  const feeder: PromptFeeder<typeof fedOptions> = ({ count, languages, options: { length, edge } }) =>
    words.slice(0, count).map((word): FedPrompt => ({ syllable: word.slice(0, length), match: edge, language: languages[0] }));
  const language: LanguageDef<typeof fedOptions> = {
    letters: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    check: ({ word, prompt, match, options }) => words.includes(word) && word.length > options.length && solves(word, prompt ?? "", match),
  };

  it("hands the feeder and the check the room's values, the defaults for the rest, and changes them like a host", async () => {
    const t = createTestFeed(feeder, { options: { defs: fedOptions, values: { length: 2 } }, language });
    assert.deepEqual(t.options, { length: 2, edge: "contains" });
    assert.deepEqual(await t.ask(2, ["fr-FR"]), [
      { syllable: "LI", match: "contains", language: "fr-FR" },
      { syllable: "LI", match: "contains", language: "fr-FR" },
    ]);
    assert.equal(await t.check("SLIM", "LI"), true);
    t.setOptions({ edge: "starts", length: 4 });
    assert.deepEqual(t.options, { length: 4, edge: "starts" });
    assert.deepEqual(await t.ask(1), [{ syllable: "LIMA", match: "starts", language: "en-US" }]);
    assert.equal(await t.check("SLIM", "LI", "starts"), false);
    assert.equal(await t.check("LIMA", "LI", "starts"), false, "the check sees length 4 now");
  });

  it("checks values, counts and languages like a room, and needs a language to check words", async () => {
    assert.throws(() => createTestFeed(feeder, { options: { defs: fedOptions, values: { length: 9 } } }), { code: "INVALID" });
    const t = createTestFeed(feeder, { options: { defs: fedOptions } });
    assert.throws(() => t.setOptions({ length: 5 }), { code: "INVALID" });
    assert.deepEqual(t.options, { length: 3, edge: "contains" });
    await assert.rejects(t.ask(0), { code: "INVALID" });
    await assert.rejects(t.ask(33), { code: "INVALID" });
    await assert.rejects(t.ask(1, []), { code: "INVALID" });
    await assert.rejects(t.check("LIMA", "LI"), { code: "INVALID" });
    assert.equal((await t.ask()).length, 4, "a room asks for 24 by default, and gets what the feeder has");
    const plain = createTestFeed(({ count, options }) => (Object.keys(options).length ? null : Array.from({ length: count }, () => ({ syllable: "AN" }))));
    assert.deepEqual(plain.options, {});
    assert.equal((await plain.ask(3)).length, 3);
    assert.deepEqual(await createTestFeed(() => null).ask(), []);
    assert.equal((await createTestFeed(() => Array.from({ length: 9 }, () => ({ syllable: "AN" }))).ask(3)).length, 3, "only the first count go out");
  });

  it("plays a word like a room: case and map applied, and false without asking check when it can't be typed or doesn't solve", async () => {
    const seen: string[] = [];
    const t = createTestFeed(() => null, {
      language: {
        letters: "ADNOT'",
        map: { "’": "'" },
        max: 5,
        check: ({ word, prompt, match }) => {
          seen.push(`${word} ${prompt} ${match}`);
          return true;
        },
      },
    });
    assert.equal(await t.check(" don’t ", "on"), true);
    assert.equal(await t.check("donut", "on"), false, "U isn't one of the letters");
    assert.equal(await t.check("dotdot", "do"), false, "longer than max");
    assert.equal(await t.check("toad", "on"), false, "doesn't solve the prompt");
    assert.equal(await t.check("donna", "on", "ends"), false);
    assert.deepEqual(seen, ["DON'T ON contains"]);
    assert.throws(() => createTestFeed(() => null, { language: { letters: "", check: () => true } }), { code: "INVALID" });
  });
});

const runners = {
  axes: "xz",
  tick: 30,
  input: { move: "stick" },
  kinds: {
    runner: {
      own: { vx: "num", vz: "num" },
      step(me, input, w) {
        walk(me, input.move, w.dt, { speed: 6.4 });
      },
    },
  },
} satisfies WorldDef;

describe("createTestGame with a world", () => {
  it("moves a player's runner on their screen at once and on the others' through the lag, on the test clock", () => {
    const t = createTestGame(
      (game) => {
        game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
        game.on("leave", ({ player }) => game.world.drop(player.sid));
      },
      { world: runners, players: [{ name: "Ann" }, { name: "Bob" }] },
    );
    t.client("s2").lag(300);
    t.advance(1000);
    const ann = t.client("s1").world;
    const bob = t.client("s2").world;
    assert.equal(ann.mine?.owner, "s1");
    assert.equal(bob.entities.length, 2);
    ann.input.hold("move", { x: 1, y: 0 }, 1000);
    t.advance(100);
    assert.ok((ann.mine?.x ?? 0) > 0, "the own runner moves at once");
    t.advance(2000);
    const moved = ann.mine?.x ?? 0;
    assert.ok(moved > 3, `ran ${moved}`);
    const seen = bob.entities.find((e) => e.owner === "s1");
    assert.ok(seen && Math.abs(seen.x - moved) < 0.05, `Bob sees ${seen?.x}, Ann is at ${moved}`);
    assert.equal(t.game.world.all("runner").find((e) => e.owner === "s1")?.x, moved);
    t.leave("s2");
    assert.throws(() => t.client("s2"), { code: "NOT_FOUND" });
    t.advance(500);
    assert.equal(ann.entities.length, 1);
    assert.deepEqual(t.errors, []);
    assert.throws(() => createTestGame(() => {}).client("s1"), { code: "INVALID" });
    t.close();
  });

  it("adds jitter to a client's trip, keeps its byte frames in order and never corrects a plain walk", () => {
    const t = createTestGame(
      (game) => {
        game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
      },
      { world: runners, players: [{ name: "Ann" }, { name: "Bob" }] },
    );
    t.client("s1").lag(300, 80);
    t.client("s2").lag(500, 120);
    assert.throws(() => t.client("s1").lag(100, -1), { code: "INVALID" });
    t.advance(1500);
    const ann = t.client("s1").world;
    const bob = t.client("s2").world;
    let back = 0;
    let last: number | null = null;
    let early = Infinity;
    const start = t.now();
    ann.input.hold("move", { x: 1, y: 0 }, 1500);
    for (let i = 0; i < 240; i++) {
      t.advance(16);
      const seen = bob.entities.find((e) => e.owner === "s1");
      if (seen && last !== null && seen.x < last - 1e-6) back++;
      if (seen) last = seen.x;
      if (seen && seen.x > 0.01 && early === Infinity) early = t.now() - start;
    }
    assert.equal(back, 0, "Bob saw Ann's runner step back");
    assert.ok(early >= 300, `Bob saw Ann move after ${early} ms, before half of each trip and the margin`);
    assert.equal(ann.stats.fixes, 0);
    assert.equal(bob.stats.fixes, 0);
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("opens the game again after a restart with the players, the state, the views and the world it had", () => {
    const def = { size: 100, kinds: { crate: { fields: { hp: "u8" as const } } } };
    type State = { round: number };
    const seen: unknown[] = [];
    const t = createTestGame<State, { card: string }>(
      (game) => {
        seen.push([game.resumed, game.started, game.match, { ...game.state }, [...game.players.keys()].map((sid) => game.view(sid).card)]);
        if (game.resumed) return;
        game.on("start", () => {
          game.state = { round: 3 };
          game.view("s1", { card: "ace" });
          game.world.spawn("crate", { x: 5, hp: 7 });
        });
      },
      { world: def, players: [{ name: "Ann" }], lateJoin: false },
    );
    t.start();
    t.advance(3000);
    const at = t.now();
    const back = t.restart();
    assert.equal(t.game.isOpen, false);
    assert.equal(back.now(), at);
    assert.equal(back.game.lateJoin, false);
    assert.deepEqual(seen[1], [true, true, 1, { round: 3 }, ["ace"]]);
    assert.deepEqual(back.game.world.all("crate").map((e) => [e.x, e.hp]), [[5, 7]]);
    assert.deepEqual(back.view("s1"), { card: "ace" });
    back.advance(500);
    assert.equal(back.client("s1").world.entities.length, 1);
    assert.equal(back.join({ name: "Bob" }).sid, "s2");
    assert.deepEqual([...t.errors, ...back.errors], []);
  });

  it("types game.world.data and the client's data from the world definition", () => {
    interface Level {
      solids: { x: number; z: number; r: number }[];
      bounds: { r: number };
    }
    const typed: WorldDef<Level> = runners;
    const t = createTestGame(
      (game) => {
        game.world.data = { solids: [{ x: 3, z: 0, r: 1 }], bounds: { r: 9 } };
        game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
      },
      { world: typed, players: [{ name: "Ann" }] },
    );
    t.advance(500);
    const host: Level | undefined = t.game.world.data;
    const seen: Level | undefined = t.client("s1").world.data;
    assert.equal(host?.solids[0]?.x, 3);
    assert.deepEqual(seen, host);
    assert.notEqual(seen, host);
    t.close();
  });

  it("reports Math calls in shared code that browsers answer differently, once each, without changing what they return", () => {
    const hypot = Math.hypot;
    const sin = Math.sin;
    const now = Date.now;
    const loose = {
      axes: "xz",
      input: { move: "stick" },
      kinds: {
        runner: {
          fields: { far: "num", wave: "num" },
          own: { vx: "num", vz: "num" },
          step(me, input, w) {
            walk(me, input.move, w.dt, { speed: 6.4 });
            me.far = Math.hypot(me.x, me.z);
            me.wave = Math.sin(w.tick) + w.kit.sin(0) + Math.sqrt(4);
          },
        },
      },
    } satisfies WorldDef;
    const t = createTestGame(
      (game) => {
        game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
      },
      { world: loose, players: [{ name: "Ann" }] },
    );
    t.advance(500);
    const ann = t.client("s1").world;
    ann.input.hold("move", { x: 0.6, y: 0.8 }, 800);
    t.advance(1500);
    const e = t.game.world.all("runner")[0];
    assert.ok(e && e.x > 1);
    assert.equal(e.far, Math.fround(Math.hypot(e.x, e.z)));
    assert.deepEqual(
      t.errors.map((err) => err.message),
      [
        'world kind "runner" step called Math.hypot, which can give other numbers in players\' browsers than in your process, so players get corrected; use Math.sqrt(x * x + y * y)',
        'world kind "runner" step called Math.sin, which can give other numbers in players\' browsers than in your process, so players get corrected; use w.kit.sin',
      ],
    );
    assert.equal(Math.hypot, hypot);
    assert.equal(Math.sin, sin);
    assert.equal(Date.now, now);
    assert.equal(Object.hasOwn(performance, "now"), false);
    assert.equal(loose.kinds.runner.step.name, "step");
    t.close();
  });

  it("leaves tick alone, which only the process runs", () => {
    const def = {
      axes: "xz",
      input: { move: "stick" },
      kinds: {
        moth: {
          awake: true,
          tick(me, w) {
            me.x = Math.sin(w.tick / 9) * Math.hypot(3, 4) + Math.random() * 0;
          },
        },
      },
    } satisfies WorldDef;
    const t = createTestGame((game) => void game.world.spawn("moth", {}), { world: def, players: [{ name: "Ann" }] });
    t.advance(1000);
    const moth = t.game.world.all("moth")[0];
    assert.ok(moth && moth.x !== 0);
    assert.deepEqual(t.errors, []);
    t.close();
  });

  it("watches whatever Math.random a test installed, and puts exactly that back", () => {
    const real = Math.random;
    const values: number[] = [];
    const drawing = {
      axes: "xz",
      input: { move: "stick" },
      kinds: {
        runner: {
          awake: true,
          step(me, _input, w) {
            me.x = w.tick * 0.01;
            if (w.app) values.push(Math.random());
          },
        },
      },
    } satisfies WorldDef;
    const game = () =>
      createTestGame(
        (g) => {
          g.on("join", ({ player }) => g.world.spawn("runner", { owner: player.sid }));
        },
        { world: drawing, players: [{ name: "Ann" }] },
      );
    const first = game();
    first.advance(500);
    const stub = () => 0.42;
    Math.random = stub;
    try {
      values.length = 0;
      first.advance(500);
      assert.equal(Math.random, stub);
      assert.ok(values.length > 0 && values.every((v) => v === 0.42));
    } finally {
      Math.random = real;
      first.close();
    }
    const other = () => 0.13;
    Math.random = other;
    const second = game();
    second.advance(500);
    Math.random = real;
    second.advance(500);
    assert.equal(Math.random, real);
    assert.equal(Object.hasOwn(Math, "random"), true);
    second.close();
  });

  it("warns once when a player sends more than a real page would", (test) => {
    const warned: string[] = [];
    test.mock.method(console, "warn", (text: string) => void warned.push(text));
    let heard = 0;
    const t = createTestGame((game) => void game.on("input", () => void heard++), { players: [{ name: "Ann" }] });
    for (let i = 0; i < 3; i++) {
      for (let n = 0; n < 60; n++) t.input("s1", "tap", n);
      t.advance(1000);
    }
    assert.deepEqual(warned, []);
    for (let n = 0; n < 100; n++) t.input("s1", "tap", n);
    assert.equal(heard, 280);
    assert.equal(warned.length, 1);
    assert.match(warned[0] ?? "", /wb\.send\("tap"\)/);
  });
});
