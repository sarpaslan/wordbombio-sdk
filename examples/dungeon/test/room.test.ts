import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { EmitOptions, HostedPlayer } from "@wordbombio/sdk";
import { MetaStore } from "../src/game/meta.js";
import type { DungeonRun } from "../src/game/run.js";
import { DG_PHASE, DG_RELIC, DG_RUNE, SUBMIT } from "../src/game/shared.js";
import type { DungeonState } from "../src/game/state.js";
import { DungeonRoom, type GameEvents, type ModeGame } from "../src/room.js";
import { ROOM, RUN } from "../src/tuning.js";
import { WORDS } from "./fixture.js";
import { EN, solve, words } from "./helpers.js";
import { MemoryWords } from "./memory.js";

interface Sent {
  name: string;
  data: unknown;
  to: string | Iterable<string> | undefined;
}

type Handlers = { [K in keyof GameEvents]: Array<(payload: GameEvents[K]) => unknown> };

class FakeGame implements ModeGame {
  readonly key = "K1";
  readonly language = EN;
  started = false;
  resumed = false;
  isOpen = true;
  readonly players = new Map<string, HostedPlayer>();
  state: Record<string, unknown> = {};
  readonly views = new Map<string, Record<string, unknown>>();
  readonly sent: Sent[] = [];
  readonly ended: string[][] = [];
  private readonly handlers: Handlers = { join: [], change: [], leave: [], start: [], stop: [], close: [], input: [], submit: [] };

  view(sid: string, next?: Record<string, unknown>): Record<string, unknown> {
    if (!this.players.has(sid)) throw new Error(`no player ${sid}`);
    if (next) this.views.set(sid, next);
    return this.views.get(sid) ?? {};
  }

  emit(name: string, data?: unknown, options: EmitOptions = {}): boolean {
    this.sent.push({ name, data, to: options.to });
    return true;
  }

  async end(ranking: Iterable<string>): Promise<void> {
    this.ended.push([...ranking]);
  }

  on<K extends keyof GameEvents>(event: K, fn: (payload: GameEvents[K]) => unknown): () => void {
    this.handlers[event].push(fn);
    return () => {};
  }

  fire<K extends keyof GameEvents>(event: K, payload: GameEvents[K]): void {
    for (const fn of this.handlers[event]) void fn(payload);
  }

  join(sid: string, language = EN, spectating = false): HostedPlayer {
    const player = { sid, userId: `user-${sid}`, name: sid.toUpperCase(), language, spectating, bot: false };
    const previous = this.players.get(sid);
    this.players.set(sid, player);
    this.fire(previous ? "change" : "join", { player });
    return player;
  }

  leave(sid: string): void {
    const player = this.players.get(sid);
    if (!player) return;
    this.players.delete(sid);
    this.views.delete(sid);
    this.fire("leave", { player });
  }

  input(sid: string, name: string, data: unknown = {}): void {
    const player = this.players.get(sid);
    assert.ok(player);
    this.fire("input", { player, name, data });
  }

  submit(sid: string, word: string): void {
    const player = this.players.get(sid);
    assert.ok(player);
    const check = words.check(player.language, word);
    this.fire("input", { player, name: "submit", data: { w: word } });
    this.fire("submit", { player, ...check });
  }

  events(name: string): Sent[] {
    return this.sent.filter((e) => e.name === name);
  }
}

class SlowWords extends MemoryWords {
  constructor(private readonly gate: Promise<void>) {
    super({ [EN]: { words: WORDS } });
  }

  override async warm(): Promise<void> {
    await this.gate;
  }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

async function hosted(players: readonly string[], spectators: readonly string[] = [], meta = new MetaStore()) {
  const game = new FakeGame();
  for (const sid of players) game.join(sid);
  for (const sid of spectators) game.join(sid, EN, true);
  const room = new DungeonRoom(game, words, meta, { seed: () => 1234, manual: true });
  game.started = true;
  game.fire("start", {});
  await settle();
  const run = room.dungeon;
  assert.ok(run, "the run did not start");
  return { game, room, run };
}

function dg(game: FakeGame): DungeonState {
  const value = game.state.dg;
  assert.ok(value && typeof value === "object");
  return value as DungeonState;
}

function ticks(room: DungeonRoom, ms: number): void {
  for (let t = 0; t < ms; t += ROOM.TICK_MS) room.tick(ROOM.TICK_MS);
}

function untilStrike(room: DungeonRoom, game: FakeGame): void {
  for (let i = 0; i < 100 && dg(game).ph !== DG_PHASE.STRIKE; i++) room.tick(ROOM.TICK_MS);
  assert.equal(dg(game).ph, DG_PHASE.STRIKE);
}

function answer(run: DungeonRun, sid: string): string {
  for (const foe of run["foes"]) {
    const rune = foe.runes.get(sid);
    const word = rune ? solve(run, EN, rune) : null;
    if (word) return word;
  }
  assert.fail(`no answer for ${sid}`);
}

describe("dungeon room glue", () => {
  it("publishes the kit's state root and runs the dungeon on the start event", async () => {
    const { game, room } = await hosted(["a", "b"]);
    assert.deepEqual(Object.keys(game.state).sort(), ["dg", "maxTime", "time"]);
    assert.equal(dg(game).lv, 1);
    untilStrike(room, game);
    assert.ok(dg(game).foes.length > 0);
    assert.deepEqual(Object.keys(dg(game).foes[0]?.r ?? {}).sort(), ["a", "b"]);
    assert.deepEqual(Object.keys(dg(game).seats).sort(), ["a", "b"]);
    assert.equal(game.state.time, 0);
    assert.equal(game.state.maxTime, 0);
    assert.doesNotThrow(() => JSON.stringify(game.state));
  });

  it("judges submits on the normalized word and answers with correct, wrong and the kit events", async () => {
    const { game, room, run } = await hosted(["a", "b"]);
    untilStrike(room, game);
    const word = answer(run, "a");
    game.submit("a", word);
    assert.deepEqual(game.events("correct").at(-1)?.data, { id: "a", word });
    assert.ok(game.events("dg-hit").length > 0);
    for (const foe of run["foes"]) foe.runes.set("b", { kind: DG_RUNE.CONTAINS, a: word.slice(0, 2), b: "", n: 0 });
    game.submit("b", word);
    assert.deepEqual(game.events("wrong").at(-1)?.data, { id: "b", word, result: SUBMIT.TYPED_BEFORE });
    game.submit("b", "QQQQXZ");
    assert.equal((game.events("wrong").at(-1)?.data as { result: number }).result, SUBMIT.WRONG);
  });

  it("shows a player's live word only to the spectators who watch them, and clears it on a strike", async () => {
    const { game, room, run } = await hosted(["a", "b"], ["s"]);
    untilStrike(room, game);
    game.input("b", "dg-watch", { s: "a" });
    game.input("s", "dg-watch", { s: "a" });
    game.input("a", "dg-type", { w: "thi" });
    room.tick(ROOM.TICK_MS);
    assert.deepEqual(game.views.get("s"), { seats: { a: { w: "THI" } } });
    assert.equal(game.views.get("b"), undefined, "players in the party never get a watch view");
    assert.equal(JSON.stringify(game.state).includes("THI"), false, "live words stay out of the public state");
    game.submit("a", answer(run, "a"));
    room.tick(ROOM.TICK_MS);
    assert.deepEqual(game.views.get("s"), { seats: { a: { w: "" } } });
    game.input("a", "dg-type", { w: 42 });
    game.input("a", "dg-type", { w: "x".repeat(500) });
    room.tick(ROOM.TICK_MS);
    assert.deepEqual(game.views.get("s"), { seats: { a: { w: "" } } });
  });

  it("puts the door vote fuse in time and maxTime", async () => {
    const { game, room, run } = await hosted(["a", "b"]);
    run["openVote"]();
    room.tick(ROOM.TICK_MS);
    assert.equal(game.state.maxTime, RUN.VOTE_MS / 1000);
    assert.ok(typeof game.state.time === "number" && game.state.time > 0);
  });

  it("gives mid-run joiners runes and their relic unlocks, and drops leavers", async () => {
    const meta = new MetaStore();
    meta.record("user-c", { level: 41, slain: new Map() });
    const { game, room, run } = await hosted(["a", "b"], [], meta);
    untilStrike(room, game);
    assert.ok(!run.market["pool"].has(DG_RELIC.GREED));
    game.join("c");
    room.tick(ROOM.TICK_MS);
    assert.ok(dg(game).foes[0]?.r.c);
    assert.ok(run.market["pool"].has(DG_RELIC.GREED));
    game.leave("b");
    room.tick(ROOM.TICK_MS);
    assert.equal(dg(game).foes[0]?.r.b, undefined);
    game.join("c", EN, true);
    room.tick(ROOM.TICK_MS);
    assert.equal(dg(game).foes[0]?.r.c, undefined, "a player who starts spectating leaves the party");
  });

  it("shows the run summary, holds it, then ends the match ranked by score", async () => {
    const { game, room, run } = await hosted(["a", "b"], ["s"]);
    untilStrike(room, game);
    game.submit("b", answer(run, "b"));
    for (let i = 0; i < 40000 && game.events("dg-end").length === 0; i++) room.tick(ROOM.TICK_MS);
    const ends = game.events("dg-end");
    assert.equal(ends.length, 2);
    const party = ends.find((e) => (e.data as { p?: number }).p === 1);
    assert.deepEqual(party?.to, ["a", "b"]);
    assert.deepEqual(ends.find((e) => e !== party)?.to, ["s"]);
    assert.ok(!("c" in (party?.data as object)), "applications pay no coins");
    ticks(room, ROOM.SUMMARY_MS - 1000);
    assert.equal(game.ended.length, 0);
    game.input("s", "dg-sum");
    assert.deepEqual(game.events("dg-end").at(-1)?.to, "s");
    ticks(room, 1500);
    assert.deepEqual(game.ended, [["b", "a"]]);
  });

  it("ends the summary early once every party player skips it", async () => {
    const { game, room } = await hosted(["a", "b"]);
    for (let i = 0; i < 40000 && game.events("dg-end").length === 0; i++) room.tick(ROOM.TICK_MS);
    game.input("a", "dg-skip");
    assert.equal(game.ended.length, 0);
    game.input("b", "dg-skip");
    assert.equal(game.ended.length, 1);
  });

  it("waits for a language that is still loading when the match starts", async () => {
    let loaded = () => {};
    const slow = new SlowWords(new Promise<void>((resolve) => (loaded = resolve)));
    const game = new FakeGame();
    game.join("a");
    const room = new DungeonRoom(game, slow, new MetaStore(), { manual: true });
    game.started = true;
    game.fire("start", {});
    await settle();
    assert.equal(room.dungeon, null);
    loaded();
    await settle();
    assert.ok(room.dungeon, "the run never started");
    assert.deepEqual(game.ended, []);
  });

  it("aborts a started run it lost in a restart instead of faking a new one", async () => {
    const game = new FakeGame();
    game.join("a");
    game.started = true;
    game.resumed = true;
    const room = new DungeonRoom(game, words, new MetaStore(), { manual: true });
    await settle();
    assert.deepEqual(game.ended, [[]]);
    assert.equal(room.dungeon, null);
  });

  it("drops the run when the room stops the match", async () => {
    const { game, room } = await hosted(["a", "b"]);
    game.started = false;
    game.fire("stop", {});
    assert.equal(room.dungeon, null);
    assert.equal(dg(game).foes.length, 0);
  });
});
