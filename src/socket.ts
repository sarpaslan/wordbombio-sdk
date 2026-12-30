import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const ACCEPT = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MESSAGE_MAX = 1_048_576;
const CONTROL_MAX = 125;
const PARTS_MAX = 1_024;
const PONG_LAG = 65_536;
const PONG_MS = 1_000;
const FRAMES_MAX = 2_000;
const LAST_MS = 2_000;
const CONTINUED = 0;
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

export class PageSocket {
  heard: (data: string | Uint8Array) => void = () => {};
  closed: () => void = () => {};
  drained: () => void = () => {};
  most = MESSAGE_MAX;
  private waiting: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private frames = 0;
  private size = 0;
  private kind = TEXT;
  private ponged = -PONG_MS;
  private second = 0;
  private rate = 0;
  private open = true;

  static accept(req: IncomingMessage, stream: Duplex, head: Buffer): PageSocket | null {
    stream.on("error", () => {});
    const key = req.headers["sec-websocket-key"];
    if (!key || req.headers.upgrade?.toLowerCase() !== "websocket") {
      stream.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n", () => stream.destroy());
      return null;
    }
    const accept = createHash("sha1").update(key + ACCEPT).digest("base64");
    stream.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    return new PageSocket(stream, head);
  }

  private constructor(
    private readonly stream: Duplex,
    head: Buffer,
  ) {
    stream.on("data", (data: Buffer) => this.read(data));
    stream.on("drain", () => this.drained());
    stream.on("error", () => this.over());
    stream.on("end", () => this.over());
    stream.on("close", () => this.over());
    if (head.length) queueMicrotask(() => this.read(head));
  }

  send(data: string | Uint8Array): void {
    this.write(typeof data === "string" ? TEXT : BINARY, Buffer.from(data));
  }

  get buffered(): number {
    return this.stream.writableLength;
  }

  close(code = 0): void {
    if (!this.open) return;
    const body = Buffer.alloc(code ? 2 : 0);
    if (code) body.writeUInt16BE(code);
    this.write(CLOSE, body);
    this.open = false;
    this.forget();
    this.stream.end();
    const last = setTimeout(() => this.stream.destroy(), LAST_MS);
    last.unref();
    this.stream.once("close", () => clearTimeout(last));
    this.closed();
  }

  private over(): void {
    if (!this.open) return;
    this.open = false;
    this.forget();
    this.stream.destroy();
    this.closed();
  }

  private forget(): void {
    this.waiting = Buffer.alloc(0);
    this.parts = [];
    this.frames = this.size = 0;
  }

  private write(kind: number, body: Buffer): void {
    if (!this.open) return;
    const n = body.length;
    const head = Buffer.alloc(n < 126 ? 2 : n < 65_536 ? 4 : 10);
    head[0] = 0x80 | kind;
    if (n < 126) head[1] = n;
    else if (n < 65_536) {
      head[1] = 126;
      head.writeUInt16BE(n, 2);
    } else {
      head[1] = 127;
      head.writeBigUInt64BE(BigInt(n), 2);
    }
    this.stream.write(Buffer.concat([head, body]));
  }

  private read(data: Buffer): void {
    if (!this.open) return;
    this.waiting = this.waiting.length ? Buffer.concat([this.waiting, data]) : data;
    while (this.open && this.frame());
  }

  private frame(): boolean {
    const data = this.waiting;
    if (data.length < 2) return false;
    const first = data[0] ?? 0;
    const next = data[1] ?? 0;
    const short = next & 0x7f;
    const last = (first & 0x80) !== 0;
    if (!(next & 0x80) || ((first & CLOSE) !== 0 && (!last || short > CONTROL_MAX))) return this.refuse();
    const start = short === 127 ? 10 : short === 126 ? 4 : 2;
    if (data.length < start + 4) return false;
    const size = short === 127 ? Number(data.readBigUInt64BE(2)) : short === 126 ? data.readUInt16BE(2) : short;
    if (size > this.most) return this.refuse();
    const from = start + 4;
    if (data.length < from + size) return false;
    const body = Buffer.from(data.subarray(from, from + size));
    for (let i = 0; i < size; i++) body[i] = (body[i] ?? 0) ^ (data[start + (i & 3)] ?? 0);
    this.waiting = data.subarray(from + size);
    const second = Math.floor(performance.now() / 1_000);
    if (second !== this.second) {
      this.second = second;
      this.rate = 0;
    }
    if (++this.rate > FRAMES_MAX) return this.refuse();
    this.take(first & 0x0f, last, body);
    return true;
  }

  private refuse(): false {
    this.close();
    return false;
  }

  private take(kind: number, last: boolean, body: Buffer): void {
    if (kind === CLOSE) return this.close();
    if (kind === PING) {
      const now = performance.now();
      if (now - this.ponged < PONG_MS || this.buffered >= PONG_LAG) return;
      this.ponged = now;
      return this.write(PONG, body);
    }
    if (kind === PONG) return;
    if (kind !== CONTINUED) {
      this.kind = kind;
      this.parts = [];
      this.frames = this.size = 0;
    }
    this.parts.push(body);
    this.size += body.length;
    if (this.size > this.most || ++this.frames > PARTS_MAX) return this.close();
    if (!last) return;
    const whole = Buffer.concat(this.parts, this.size);
    this.parts = [];
    this.frames = this.size = 0;
    this.heard(this.kind === TEXT ? whole.toString() : new Uint8Array(whole));
  }
}
