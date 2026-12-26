import { byteParts } from "../src/roomside.js";
import type { TestContext } from "node:test";
import { Realtime } from "../src/realtime.js";
import { Session, type Capabilities } from "../src/session.js";
import { resolveTarget } from "../src/targets.js";
import { record } from "../src/util.js";

const RealDate = Date;
const realNow = Performance.prototype.now;
Performance.prototype.now = function () {
  return Date === RealDate ? realNow.call(this) : Date.now() - performance.timeOrigin;
};

const KEY = "wbb_12345678901234567_abcdefghijklmnopqrstuvwxyz";

export interface Frame {
  e: string;
  d: Record<string, unknown>;
  bytes: number;
  at: number;
}

export const LIMITS = { details: 4, byteParts: 0, frames: 30, events: 40, bytes: 98_304, seatBytes: 32_768, seatFrames: 30, appFrames: 400, appBytes: 196_608, appEgress: 2_097_152, appSends: 10_000, rooms: 16, stateMax: 65_000, viewMax: 8_192, eventMax: 8_192, frameMax: 163_840, controlMax: 32_768, controlBytes: 131_072, checkMs: 2_000, logPatches: 64, logBytes: 16_384, targets: 64, byteFrames: 60, byteMax: 4_096, inFrames: 30, inMax: 128, keepMax: 16_384 };

const toggles = new WeakMap<Session, (next: Partial<Capabilities>) => void>();

export function fakeSession(capabilities: Partial<Capabilities> = {}): Session {
  const session = new Session(resolveTarget("local"), KEY, () => {}, () => {});
  session.capabilities = { seat: false, events: false, mode: true, ...capabilities };
  session.refresh = async () => {};
  const listeners: Array<(next: Readonly<Capabilities>) => void> = [];
  session.onCapabilities = (fn) => {
    listeners.push(fn);
  };
  toggles.set(session, (next) => {
    session.capabilities = { ...session.capabilities, ...next };
    for (const fn of listeners) fn(session.capabilities);
  });
  return session;
}

export function toggle(session: Session, next: Partial<Capabilities>): void {
  toggles.get(session)?.(next);
}

export class FakeRealtime extends Realtime {
  readonly sent: Frame[] = [];
  connected = true;
  reply: (e: string, d: Record<string, unknown>) => unknown = () => ({ ok: true });

  constructor(session: Session) {
    super(session, "test");
  }

  override get isOpen(): boolean {
    return this.connected;
  }

  override send(e: string, d: unknown): boolean {
    if (!this.connected) return false;
    const json = JSON.stringify({ e, d });
    this.sent.push({ e, d: record(JSON.parse(json).d), bytes: Buffer.byteLength(json), at: Date.now() });
    return true;
  }

  override async request(e: string, d: unknown): Promise<unknown> {
    const json = JSON.stringify({ e, d });
    this.sent.push({ e, d: record(JSON.parse(json).d), bytes: Buffer.byteLength(json), at: Date.now() });
    return this.reply(e, record(JSON.parse(json).d));
  }

  frames(e: string): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.e === e).map((frame) => frame.d);
  }

  clear(): void {
    this.sent.length = 0;
  }
}

function views(body: Buffer): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let at = 0;
  while (at < body.length) {
    const end = body.indexOf(10, at);
    const [sid = "", kind = "", size = ""] = body.subarray(at, end).toString().split(" ");
    const from = end + 1;
    out[sid] = { [kind]: JSON.parse(body.subarray(from, from + Number(size)).toString()) };
    at = from + Number(size);
  }
  return out;
}

function decodeBytes(raw: Uint8Array): { t: string; id: unknown; d: Record<string, unknown> } {
  const end = raw.indexOf(10);
  const [kind = "", k = "", to = ""] = Buffer.from(raw.subarray(0, end)).toString().split(" ");
  const b = [...raw.subarray(end + 1)];
  if (kind === "bb") return { t: "parts", id: undefined, d: { k, parts: byteParts(raw.subarray(end + 1)) } };
  if (kind === "k") return { t: "keep", id: undefined, d: { k, b } };
  return { t: "bytes", id: undefined, d: to ? { k, to: to.split(","), b } : { k, b } };
}

function decode(raw: string | Uint8Array): { t: string; id: unknown; d: Record<string, unknown> } {
  if (typeof raw !== "string") return decodeBytes(raw);
  if (raw.startsWith("{")) {
    const { t, id, ...d } = record(JSON.parse(raw));
    return { t: String(t), id, d };
  }
  const bytes = Buffer.from(raw);
  const end = bytes.indexOf(10);
  const [kind = "", k = "", name = "", to = ""] = bytes.subarray(0, end).toString().split(" ");
  const body = bytes.subarray(end + 1);
  if (kind === "f") return { t: "state", id: undefined, d: { k, f: JSON.parse(body.toString()) } };
  if (kind === "p") return { t: "state", id: undefined, d: { k, p: JSON.parse(body.toString()) } };
  if (kind === "v") return { t: "view", id: undefined, d: { k, v: views(body) } };
  const d: Record<string, unknown> = { k, n: name };
  if (body.length) d.d = JSON.parse(body.toString());
  if (to) {
    const sids = to.split(",");
    d.to = sids.length === 1 ? sids[0] : sids;
  }
  return { t: "event", id: undefined, d };
}

export class FakeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string | ArrayBuffer }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;

  constructor(
    readonly url: string,
    private readonly net: FakeNet,
  ) {
    net.sockets.push(this);
  }

  send(raw: string | Uint8Array): void {
    this.net.capture(this, raw);
  }

  close(): void {
    this.readyState = FakeSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.onopen?.();
  }

  push(frame: object): void {
    if (this.readyState === FakeSocket.OPEN) this.onmessage?.({ data: JSON.stringify(frame) });
  }

  pushBytes(header: string, body: ArrayLike<number>): void {
    const head = Buffer.from(`${header}\n`);
    const data = new Uint8Array(head.length + body.length);
    data.set(head, 0);
    data.set(Array.from(body), head.length);
    if (this.readyState === FakeSocket.OPEN) this.onmessage?.({ data: data.buffer });
  }

  drop(code: number): void {
    this.readyState = FakeSocket.CLOSED;
    this.onclose?.({ code });
  }
}

export class FakeNet {
  readonly sockets: FakeSocket[] = [];
  readonly sent: Frame[] = [];
  limits: Record<string, number> = LIMITS;
  pongs = true;
  readonly behind: object[] = [];
  reply: (t: string, d: Record<string, unknown>) => Record<string, unknown> | null = (t) => (t === "hello" ? { ok: true, rooms: 0, limits: this.limits, now: Date.now() } : { ok: true });

  constructor(t: TestContext) {
    const net = this;
    class Socket extends FakeSocket {
      constructor(url: string) {
        super(url, net);
      }
    }
    const real = globalThis.WebSocket;
    Reflect.set(globalThis, "WebSocket", Socket);
    t.after(() => Reflect.set(globalThis, "WebSocket", real));
  }

  get socket(): FakeSocket {
    const socket = this.sockets[this.sockets.length - 1];
    if (!socket) throw new Error("no socket was opened");
    return socket;
  }

  open(): void {
    this.socket.open();
  }

  push(t: string, d: object = {}): void {
    this.socket.push({ t, ...d });
  }

  pushBytes(header: string, body: ArrayLike<number>): void {
    this.socket.pushBytes(header, body);
  }

  drop(code: number): void {
    this.socket.drop(code);
  }

  capture(socket: FakeSocket, raw: string | Uint8Array): void {
    const { t, id, d } = decode(raw);
    this.sent.push({ e: t, d, bytes: typeof raw === "string" ? Buffer.byteLength(raw) : raw.length, at: Date.now() });
    if (t === "ping" && this.pongs) socket.push({ t: "pong" });
    if (typeof id !== "number") return;
    const reply = this.reply(t, d);
    if (!reply) return;
    queueMicrotask(() => {
      socket.push({ ...reply, t: "re", id });
      for (const frame of this.behind.splice(0)) socket.push(frame);
    });
  }

  frames(t: string): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.e === t).map((frame) => frame.d);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
