import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { Realtime } from "../src/realtime.js";
import { fakeSession } from "./fakes.js";

class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.OPEN;
  readonly sent: string[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  push(frame: object): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
}

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
  const real = globalThis.WebSocket;
  FakeSocket.all = [];
  Reflect.set(globalThis, "WebSocket", FakeSocket);
  t.after(() => Reflect.set(globalThis, "WebSocket", real));
  const rt = new Realtime(fakeSession(), "test");
  const downs: Array<{ code: number; retryInMs: number }> = [];
  let ups = 0;
  rt.on("down", (info) => downs.push(info));
  rt.on("up", () => ups++);
  rt.connect();
  const socket = FakeSocket.all[0];
  assert.ok(socket);
  socket.push({ e: "ready" });
  return { rt, socket, downs, ups: () => ups };
}

describe("realtime connection", () => {
  it("pings every 15 seconds and stays up while the server answers", (t) => {
    const { rt, socket, downs } = setup(t);
    assert.equal(rt.isOpen, true);
    for (let i = 1; i <= 4; i++) {
      t.mock.timers.tick(15_000);
      assert.equal(socket.sent.length, i);
      assert.equal(socket.sent[i - 1], '{"e":"ping"}');
      t.mock.timers.tick(3_000);
      socket.push(i % 2 ? { e: "pong" } : { e: "notif", d: {} });
    }
    assert.equal(downs.length, 0);
    rt.close();
  });

  it("reconnects when nothing comes back within 10 seconds of a ping", (t) => {
    const { rt, socket, downs, ups } = setup(t);
    t.mock.timers.tick(15_000);
    t.mock.timers.tick(9_999);
    assert.equal(downs.length, 0);
    t.mock.timers.tick(1);
    assert.equal(downs.length, 1);
    assert.equal(downs[0]?.code, 1006);
    assert.equal(socket.readyState, FakeSocket.CLOSED);
    assert.equal(rt.isOpen, false);
    t.mock.timers.tick(downs[0]?.retryInMs ?? 0);
    const next = FakeSocket.all[1];
    assert.ok(next, "a new connection was opened");
    next.push({ e: "ready" });
    assert.equal(ups(), 2);
    socket.onclose?.({ code: 1006 });
    assert.equal(downs.length, 1, "the dead socket's late close is ignored");
    rt.close();
    t.mock.timers.tick(60_000);
    assert.equal(next.sent.length, 0, "no pings after close");
  });

  it("connects with its own process id, the same one on every reconnect", (t) => {
    const { rt, socket } = setup(t);
    assert.match(socket.url, /[?&]cid=test$/);
    socket.onclose?.({ code: 1006 });
    t.mock.timers.tick(5_000);
    assert.match(FakeSocket.all[1]?.url ?? "", /[?&]cid=test$/);
    rt.close();
  });

  it("tries again when a connection opens and the server never says it's ready", (t) => {
    const { rt, socket, downs } = setup(t);
    socket.onclose?.({ code: 1006 });
    t.mock.timers.tick(5_000);
    assert.equal(FakeSocket.all.length, 2);
    t.mock.timers.tick(30_000);
    assert.equal(downs.length, 2);
    t.mock.timers.tick(downs[1]?.retryInMs ?? 0);
    assert.equal(FakeSocket.all.length, 3);
    rt.close();
  });

  for (const code of [4001, 4009]) {
    it(`stops reconnecting when another connection takes over (${code})`, (t) => {
      const { socket, downs } = setup(t);
      const before = FakeSocket.all.length;
      socket.onclose?.({ code });
      assert.deepEqual(downs.at(-1), { code, retryInMs: -1 });
      t.mock.timers.tick(10 * 60_000);
      assert.equal(FakeSocket.all.length, before);
    });
  }

  it("waits a minute at a time while another process runs on the key (4409), and gets in once it stops", (t) => {
    const { rt, socket, downs, ups } = setup(t);
    let current = socket;
    for (const round of [0, 1]) {
      current.onclose?.({ code: 4409 });
      assert.deepEqual(downs[round], { code: 4409, retryInMs: 60_000 });
      assert.equal(rt.isOpen, false);
      t.mock.timers.tick(59_999);
      assert.equal(FakeSocket.all.length, round + 1);
      t.mock.timers.tick(1);
      const next = FakeSocket.all[round + 1];
      assert.ok(next, "a new connection was opened");
      current = next;
    }
    current.push({ e: "ready" });
    assert.equal(rt.isOpen, true);
    assert.equal(ups(), 2);
    rt.close();
  });
});
