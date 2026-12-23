import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import type { Client } from "@colyseus/sdk";
import { WordBombError } from "../src/errors.js";
import type { Interactions } from "../src/interactions.js";
import { Lobby, RoomRegistry, type RoomsContext } from "../src/rooms.js";
import { DEFAULT_TYPING } from "../src/typing.js";
import type { WatchedRooms } from "../src/watched.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

class FakeRaw {
  readonly reconnection = { enabled: true };
  readonly state = {};
  private left: ((code: number) => void) | null = null;
  private readonly handlers = new Map<string, (message: unknown) => void>();

  constructor(
    readonly roomId: string,
    readonly sessionId: string,
  ) {}

  onMessage(type: string, fn: (message: unknown) => void): void {
    this.handlers.set(type, fn);
  }
  message(type: string, message: unknown): void {
    this.handlers.get(type)?.(message);
  }
  onStateChange(): void {}
  onLeave(fn: (code: number) => void): void {
    this.left = fn;
  }
  send(): void {}
  async leave(): Promise<void> {
    this.left?.(4000);
  }
  drop(code: number): void {
    this.left?.(code);
  }
}

class Gate {
  pass: () => void = () => {};
  fail: (e: Error) => void = () => {};
  readonly done = new Promise<void>((resolve, reject) => {
    this.pass = resolve;
    this.fail = reject;
  });
}

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const raws: FakeRaw[] = [];
  const plan: Array<Error | Gate | "ok"> = [];
  const errors: unknown[] = [];
  const restarts: Array<[number, number]> = [];
  let joins = 0;
  const client = {
    joinById: async (id: string) => {
      joins++;
      const next = plan.shift() ?? "ok";
      if (next instanceof Gate) await next.done;
      else if (next !== "ok") throw next;
      const raw = new FakeRaw(id, `s${raws.length}`);
      raws.push(raw);
      return raw;
    },
  } as unknown as Client;
  const interactions = { seat() {}, unseat() {} } as unknown as Interactions;
  const watched = { visible: [], get: () => null } as unknown as WatchedRooms;
  const ctx: RoomsContext = {
    keepAlive: false,
    typing: DEFAULT_TYPING,
    realtime: null,
    interactions,
    myName: () => "bot",
    hub: () => {},
    restart: (at, was) => restarts.push([at, was]),
    language: "en-US",
    rejoin: true,
    watched,
    canSeat: async () => true,
    failed: (e) => errors.push(e),
  };
  const rooms = new RoomRegistry(client, new Lobby(client, "en-US"), ctx);
  const seat = async (id: string) => {
    const joining = rooms.join(id);
    await settle();
    t.mock.timers.tick(3000);
    return joining;
  };
  const step = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settle();
    await settle();
  };
  return { rooms, raws, plan, errors, restarts, seat, step, joins: () => joins };
}

const codes = (errors: unknown[]) => errors.map((e) => (e instanceof WordBombError ? e.code : "?"));

describe("seated rooms", () => {
  it("hands on a seated room's restart time, and the time a cancel calls off, ignoring malformed ones", async (t) => {
    const { raws, restarts, seat } = setup(t);
    await seat("ABCD");
    const raw = raws[0];
    assert.ok(raw);
    for (const time of [-1, "soon", 1.5, null]) raw.message("restart-countdown", { time });
    raw.message("restart-countdown", { time: 2_800_000 });
    raw.message("restart-countdown", { time: 0, was: 2_800_000 });
    raw.message("restart-countdown", { time: 0 });
    raw.message("restart-countdown", { time: 0, was: "2800000" });
    assert.deepEqual(restarts, [
      [2_800_000, 0],
      [0, 2_800_000],
      [0, 0],
      [0, 0],
    ]);
  });

  it("turns off the client's own reconnect, which the server never accepts for an application", async (t) => {
    const { raws, seat } = setup(t);
    await seat("ABCD");
    assert.equal(raws[0]?.reconnection.enabled, false);
  });

  it("keeps rejoining a dropped room with backoff while the network is down, and gets back in", async (t) => {
    const { rooms, raws, plan, errors, seat, step } = setup(t);
    await seat("ABCD");
    plan.push(new TypeError("fetch failed"), new TypeError("fetch failed"));
    raws[0]?.drop(1006);
    assert.equal(rooms.get("ABCD"), null);
    await step(2000);
    assert.equal(raws.length, 1);
    await step(4000);
    assert.equal(raws.length, 1);
    await step(8000);
    assert.equal(raws.length, 2, "the third try gets in once the network is back");
    await step(3000);
    assert.notEqual(rooms.get("ABCD"), null);
    assert.deepEqual(errors, []);
  });

  it("keeps one line of tries for a room that drops the bot again right after each rejoin", async (t) => {
    const { raws, errors, seat, step, joins } = setup(t);
    await seat("ABCD");
    raws[0]?.drop(1006);
    for (let i = 0; i < 120; i++) {
      await step(1000);
      raws.at(-1)?.drop(1006);
      await settle();
    }
    assert.ok(joins() <= 11, `${joins()} joins`);
    assert.ok(errors.length <= 1);
  });

  it("doesn't come back to a dropped room the app left while the bot waited to rejoin", async (t) => {
    const { rooms, raws, seat, step, joins } = setup(t);
    await seat("ABCD");
    raws[0]?.drop(1006);
    await rooms.leave("ABCD");
    await step(120_000);
    assert.equal(joins(), 1);
  });

  it("stops rejoining at once when the room is gone", async (t) => {
    const { rooms, raws, plan, errors, seat, step } = setup(t);
    await seat("ABCD");
    plan.push(Object.assign(new Error("room not found"), { code: 4212 }));
    raws[0]?.drop(1006);
    await step(2000);
    await step(120_000);
    assert.equal(raws.length, 1);
    assert.equal(rooms.get("ABCD"), null);
    assert.deepEqual(codes(errors), ["ROOM_NOT_FOUND"]);
  });

  it("stops rejoining once its rooms are left, even when a try is out and fails after", async (t) => {
    const { rooms, raws, plan, errors, seat, step, joins } = setup(t);
    await seat("ABCD");
    const held = new Gate();
    plan.push(held);
    raws[0]?.drop(1006);
    await step(2000);
    assert.equal(joins(), 2);
    await rooms.leaveAll();
    held.fail(new TypeError("fetch failed"));
    await step(0);
    await step(300_000);
    assert.equal(joins(), 2, "no try after bot.close()");
    assert.deepEqual(errors, []);
  });

  it("drops a connection that a try already out gets after its rooms were left", async (t) => {
    const { rooms, raws, plan, errors, seat, step } = setup(t);
    await seat("ABCD");
    const held = new Gate();
    plan.push(held);
    raws[0]?.drop(1006);
    await step(2000);
    await rooms.leaveAll();
    held.pass();
    await step(0);
    await step(3000);
    assert.equal(raws.length, 2);
    assert.equal(rooms.get("ABCD"), null);
    assert.deepEqual(errors, []);
  });

  it("gives a join the app makes after leaving its rooms its own seat while an old try is still out", async (t) => {
    const { rooms, raws, plan, errors, seat, step, joins } = setup(t);
    await seat("ABCD");
    const held = new Gate();
    plan.push(held);
    raws[0]?.drop(1006);
    await step(2000);
    await rooms.leaveAll();
    const mine = rooms.join("ABCD");
    held.pass();
    await step(0);
    await step(3000);
    const room = await mine;
    assert.equal(joins(), 3);
    assert.equal(room.isOpen, true);
    assert.equal(rooms.get("ABCD"), room);
    assert.deepEqual(errors, []);
  });
});
