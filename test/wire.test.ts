import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestGame, type TestGame } from "../src/testing.js";
import type { HostedGame } from "../src/modes.js";
import { fromText, letterOf, Receiver, Sender, toText } from "../src/wire/core.js";

const bytes = (n: number, seed = 1): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 17 + (i >> 8)) & 255);

interface Heard {
  name: string;
  data: any;
}

function opened(t: TestGame, sid: string, names: readonly string[]): Heard[] {
  const heard: Heard[] = [];
  const { wire } = t.page(sid);
  for (const name of names) wire.on(name, (data) => heard.push({ name, data }));
  void wire.open();
  return heard;
}

const two = { players: [{ name: "ANN" }, { name: "BO" }], started: true };

describe("game.wire", () => {
  it("holds what was sent before the page opened and brings it whole, in order, once", () => {
    const events: string[] = [];
    const t = createTestGame((game) => {
      game.on("wire", ({ player, again }) => events.push(`${player.name} ${again}`));
      game.wire.send("map", bytes(100_000), { to: "s1" });
      game.wire.send("hello", { a: [1, "ü"], b: null });
      game.wire.send("ping");
    }, two);
    t.advance(20_000);
    assert.equal(t.game.wire.isOpen("s1"), false);
    assert.ok(t.game.wire.waiting("s1") > 100_000);
    const heard = opened(t, "s1", ["map", "hello", "ping"]);
    t.advance(6000);
    assert.deepEqual(events, ["ANN false"]);
    assert.deepEqual(heard, [{ name: "map", data: bytes(100_000) }, { name: "hello", data: { a: [1, "ü"], b: null } }, { name: "ping", data: undefined }]);
    assert.equal(t.game.wire.waiting("s1"), 0);
    assert.ok(t.game.wire.waiting("s2") > 0, "the other page still loads");
    assert.deepEqual(t.errors, []);
  });

  it("takes a page's messages, also those sent before it opened", () => {
    const got: unknown[] = [];
    const t = createTestGame((game) => {
      game.wire.on("dig", ({ player, data }) => got.push([player.sid, data]));
    }, two);
    const { wire } = t.page("s2");
    wire.send("dig", { x: 1 });
    wire.send("dig", bytes(50_000, 3));
    void wire.open();
    wire.send("dig", "end");
    t.advance(6000);
    assert.deepEqual(got, [["s2", { x: 1 }], ["s2", bytes(50_000, 3)], ["s2", "end"]]);
    assert.equal(wire.waiting(), 0);
  });

  for (const loss of [0.05, 0.3]) {
    it(`survives ${loss * 100}% loss at 200 ms with jitter, both ways`, () => {
      const up: number[] = [];
      let game: HostedGame | undefined;
      const t = createTestGame((g) => {
        game = g;
        g.wire.on("up", ({ data }) => up.push(data));
      }, two);
      const page = t.page("s1");
      page.lag(200, 80);
      page.lose(loss);
      const heard = opened(t, "s1", ["n", "big"]);
      const done: boolean[] = [];
      for (let i = 0; i < 1000; i++) {
        game?.wire.send("n", i, { to: "s1", done: (_, ok) => done.push(ok) });
        if (i === 500) game?.wire.send("big", bytes(60_000), { to: "s1", bulk: true });
        if (i % 5 === 0) page.wire.send("up", i);
        t.advance(10);
      }
      t.advance(60_000);
      assert.deepEqual(heard.filter((h) => h.name === "n").map((h) => h.data), Array.from({ length: 1000 }, (_, i) => i));
      assert.deepEqual(heard.find((h) => h.name === "big")?.data, bytes(60_000));
      assert.deepEqual(up, Array.from({ length: 200 }, (_, i) => i * 5));
      assert.equal(done.length, 1000);
      assert.ok(done.every(Boolean));
      assert.equal(game?.wire.waiting("s1"), 0);
      assert.deepEqual(t.errors, []);
    });
  }

  it("lets small messages pass a bulk one", () => {
    const t = createTestGame(() => {}, two);
    const heard = opened(t, "s1", ["land", "chat"]);
    t.advance(500);
    t.game.wire.send("land", bytes(200_000), { to: "s1", bulk: true });
    t.advance(1000);
    t.game.wire.send("chat", "hi", { to: "s1" });
    t.advance(300);
    assert.deepEqual(heard, [{ name: "chat", data: "hi" }]);
    t.advance(10_000);
    assert.equal(heard[1]?.data.length, 200_000);
  });

  it("says who is gone, and what a reload lost", () => {
    const events: string[] = [];
    const done: string[] = [];
    const t = createTestGame((game) => {
      game.on("wire", ({ player, again }) => {
        events.push(`${player.sid} ${again}`);
        game.wire.send("base", 1, { to: player.sid });
      });
    }, two);
    const heard = opened(t, "s1", ["base", "big"]);
    t.advance(500);
    const send = (to: string) => t.game.wire.send("big", bytes(200_000), { to, done: (sid, ok) => done.push(`${sid} ${ok}`) });
    assert.equal(send("nobody"), 0);
    assert.deepEqual(done, ["nobody false"]);
    assert.equal(send("s1"), 1);
    t.advance(300);
    const { wire } = t.page("s1");
    const next = t.page("s1").reload();
    assert.notEqual(wire, next);
    next.on("base", (data) => heard.push({ name: "again", data }));
    void next.open();
    t.advance(1500);
    assert.deepEqual(done, ["nobody false", "s1 false"]);
    assert.deepEqual(events, ["s1 false", "s1 true"]);
    assert.deepEqual(heard, [{ name: "base", data: 1 }, { name: "again", data: 1 }]);
    assert.equal(send("s2"), 1);
    t.leave("s2");
    assert.deepEqual(done, ["nobody false", "s1 false", "s2 false"]);
    assert.equal(send("s2"), 0);
    assert.deepEqual(t.errors, []);
  });

  it("starts fresh with a new host process", () => {
    const host = (game: HostedGame) => {
      game.on("wire", ({ player, again }) => game.wire.send("base", again, { to: player.sid }));
      game.wire.on("up", ({ data }) => got.push(data));
    };
    const got: unknown[] = [];
    const t = createTestGame(host, two);
    const opens: boolean[] = [];
    const page = t.page("s1", { onopen: ({ again }) => opens.push(again) });
    const heard = opened(t, "s1", ["base"]);
    t.advance(500);
    const next = t.restart();
    t.advance(2000);
    page.wire.send("up", 2);
    t.advance(500);
    assert.deepEqual(opens, [false, true]);
    assert.deepEqual(heard.map((h) => h.data), [false, false]);
    assert.deepEqual(got, [2]);
    assert.deepEqual(next.errors, []);
  });

  it("goes to late joiners and spectators, and refuses what can't be sent", () => {
    const t = createTestGame((game) => {
      game.on("join", ({ player }) => game.wire.send("hi", player.name, { to: player.sid }));
    }, two);
    const late = t.join({ name: "CY", spectating: true });
    const heard = opened(t, late.sid, ["hi"]);
    t.advance(500);
    assert.deepEqual(heard, [{ name: "hi", data: "CY" }]);
    assert.throws(() => t.game.wire.send("", 1), /name is 1 to 64/);
    assert.throws(() => t.game.wire.send("x", () => 1), /bytes or JSON/);
    assert.throws(() => t.game.wire.send("x", bytes(1_048_577)), /the limit is 1048576/);
    assert.equal(t.game.wire.send("x", bytes(1_048_576)), 3);
    for (let i = 0; i < 6; i++) assert.equal(t.game.wire.send("x", bytes(1_048_576), { to: "s1" }), 1);
    assert.equal(t.game.wire.send("x", bytes(1_048_576), { to: "s1" }), 0, "a full queue takes no more");
  });

  it("keeps lossy bytes apart in a game without a world", () => {
    const t = createTestGame(() => {}, two);
    const raw: Uint8Array[] = [];
    const page = t.page("s1", { onbytes: (data) => raw.push(data) });
    void page.wire.open();
    t.advance(500);
    t.game.wire.send("x", 1);
    assert.equal(t.game.sendBytes(Uint8Array.of(1, 2)), true);
    assert.equal(t.game.sendBytes(Uint8Array.of(16, 0x57, 2, 9)), true);
    t.advance(100);
    assert.deepEqual(raw, [Uint8Array.of(1, 2), Uint8Array.of(16, 0x57, 2, 9)]);
  });

  it("sends one frame for what many get at once", () => {
    const t = createTestGame(() => {}, { players: Array.from({ length: 16 }, (_, i) => ({ name: `P${i}` })), started: true });
    const all = [...t.game.players.keys()].map((sid) => opened(t, sid, ["land"]));
    t.advance(500);
    assert.equal(t.game.wire.send("land", bytes(40_000)), 16);
    t.advance(6000);
    for (const heard of all) assert.deepEqual(heard[0]?.data, bytes(40_000));
  });

  it("never costs a real-time frame its place, and still moves when they fill the seat", () => {
    const run = (size: number) => {
      const t = createTestGame(() => {}, two);
      const heard = opened(t, "s1", ["land"]);
      t.advance(500);
      t.game.wire.send("land", bytes(60_000), { to: "s1" });
      let refused = 0;
      for (let i = 0; i < 600; i++) {
        if (!t.game.sendBytes(bytes(size), { to: "s1" })) refused++;
        t.advance(33);
      }
      return { refused, heard: heard.length };
    };
    assert.deepEqual(run(400), { refused: 0, heard: 1 });
    const full = run(3000);
    assert.ok(full.refused > 100);
    assert.equal(full.heard, 1);
  });

  it("leaves a game that never uses it alone", () => {
    const got: string[] = [];
    const t = createTestGame((game) => {
      game.on("input", ({ name }) => got.push(name));
    }, two);
    const raw: Uint8Array[] = [];
    const page = t.page("s1", { onbytes: (data) => raw.push(data) });
    void page.wire.open();
    t.advance(5000);
    assert.ok(got.length > 0 && got.every((name) => name === "sdk-wire"));
    assert.equal(page.wire.isOpen, false);
    assert.equal(t.game.sendBytes(bytes(4096)), true);
    t.advance(100);
    assert.equal(raw.length, 1);
  });

  it("answers a page as soon as the app reads game.wire, however long the page has called", () => {
    for (const early of [100, 1100, 6000]) {
      const t = createTestGame(() => {}, two);
      const page = t.page("s1");
      page.lag(30);
      void page.wire.open();
      t.advance(early);
      assert.equal(page.wire.isOpen, false);
      assert.ok(t.game.wire);
      t.advance(250);
      assert.equal(page.wire.isOpen, true, `called ${early} ms before`);
    }
  });

  it("leaves a zoned world every one of its frames, with small messages both ways", () => {
    const t = createTestGame((game) => void game.wire.on("up", () => {}), { ...two, world: { axes: "xz", tick: 30, rate: 30, kinds: { ball: {} } } });
    const ball = t.game.world.spawn("ball");
    for (const sid of ["s1", "s2"]) {
      t.game.world.zone(sid, [Number(sid.slice(1))]);
      opened(t, sid, ["m"]);
    }
    const syncs = () => t.game.world.stats.syncs;
    t.advance(200);
    const before = syncs();
    for (let i = 0; i < 1000; i++) {
      t.game.world.set(ball, { x: i % 50 });
      if (i % 5 === 0) {
        t.game.wire.send("m", i);
        t.page("s1").wire.send("up", i);
      }
      t.advance(10);
    }
    assert.equal(syncs(), before);
  });

  it("gives way to a whole world that has to reach the same player", () => {
    const t = createTestGame((game) => void game.wire, { ...two, world: { axes: "xz", kinds: { ball: { fields: { a: "int", b: "int" } } } } });
    for (let i = 0; i < 1900; i++) t.game.world.spawn("ball", { x: i % 200, a: i, b: i });
    opened(t, "s1", ["land"]);
    t.advance(3000);
    for (let i = 0; i < 3; i++) {
      t.game.wire.send("land", bytes(500_000), { to: "s1", bulk: true });
      t.advance(3000);
      const { syncs } = t.game.world.stats;
      t.game.world.zone("s1", [1 + i]);
      t.advance(2500);
      assert.equal(t.game.world.stats.syncs, syncs + 1);
    }
    assert.ok(t.errors.every((e) => e.message.includes("can be kept")));
  });

  it("keeps a page that floods to itself", () => {
    let heard = 0;
    const t = createTestGame((game) => {
      game.wire.on("dig", ({ data }) => {
        heard++;
        game.wire.send("dug", data);
      });
    }, two);
    const other = opened(t, "s2", ["dug"]);
    const { wire } = t.page("s1");
    void wire.open();
    for (let i = 0; i < 100; i++) {
      for (let k = 0; k < 500; k++) wire.send("dig");
      t.advance(100);
    }
    assert.ok(heard > 5000 && heard < 20_000, `${heard}`);
    assert.ok(other.length > 5000);
    assert.ok(t.game.wire.waiting("s2") < 200_000);
  });

  it("answers a broken page without harm", () => {
    const t = createTestGame(() => {}, two);
    opened(t, "s1", []);
    t.advance(500);
    for (const junk of [toText(Uint8Array.of(4, 0, 0, 255, 255, 255, 255, 15, 1, 1)), "???", 5, toText(Uint8Array.of(2))]) t.input("s1", "sdk-wire", junk);
    t.advance(500);
    assert.ok(t.errors.length <= 1);
  });
});

describe("the wire's core", () => {
  it("turns bytes into text and back", () => {
    for (let n = 0; n < 40; n++) assert.deepEqual(fromText(toText(bytes(n, n))), bytes(n, n));
    assert.equal(/[pP.:/+]/.test(toText(bytes(3000))), false);
    assert.equal(fromText("p"), null);
  });

  it("says a message arrived only once the page has read it", () => {
    const done: string[] = [];
    const sender = new Sender({ first: 1000, least: 100, most: 2000, cuts: 64 });
    for (const name of ["a", "b"]) {
      sender.push(letterOf(name, 1, 100), false, (ok) => done.push(`${name} ${ok}`));
      const plan = sender.peek(500);
      assert.ok(plan);
      sender.commit(plan, 0);
    }
    sender.acked({ next: 0, bits: 1, top: 2 }, 50);
    assert.deepEqual(done, []);
    sender.drop();
    assert.deepEqual(done, ["a false", "b false"]);
    assert.equal(sender.waiting, 0);
  });

  it("refuses an ack for what was never sent", () => {
    const sender = new Sender({ first: 1000, least: 100, most: 2000, cuts: 64 });
    assert.throws(() => sender.acked({ next: 1, bits: 0, top: 1 }, 0), RangeError);
    assert.ok(new Receiver(10, 64, () => {}).ack());
  });
});
