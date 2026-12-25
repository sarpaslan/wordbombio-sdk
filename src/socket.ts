import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const ACCEPT = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MESSAGE_MAX = 1_048_576;
const CONTINUED = 0;
const TEXT = 1;
const BINARY = 2;
const CLOSE = 8;
const PING = 9;
const PONG = 10;

export class PageSocket {
  heard: (data: string | Uint8Array) => void = () => {};
  closed: () => void = () => {};
  private waiting: Buffer = Buffer.alloc(0);
  private parts: Buffer[] = [];
  private kind = TEXT;
  private open = true;

  static accept(req: IncomingMessage, stream: Duplex, head: Buffer): PageSocket | null {
    const key = req.headers["sec-websocket-key"];
    if (!key || req.headers.upgrade?.toLowerCase() !== "websocket") {
      stream.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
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
    stream.on("error", () => this.over());
    stream.on("end", () => this.over());
    stream.on("close", () => this.over());
    if (head.length) queueMicrotask(() => this.read(head));
  }

  send(data: string | Uint8Array): void {
    this.write(typeof data === "string" ? TEXT : BINARY, Buffer.from(data));
  }

  close(): void {
    if (!this.open) return;
    this.write(CLOSE, Buffer.alloc(0));
    this.open = false;
    this.stream.end();
    this.closed();
  }

  private over(): void {
    if (!this.open) return;
    this.open = false;
    this.stream.destroy();
    this.closed();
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
    this.waiting = this.waiting.length ? Buffer.concat([this.waiting, data]) : data;
    while (this.open && this.frame());
  }

  private frame(): boolean {
    const data = this.waiting;
    if (data.length < 2) return false;
    const first = data[0] ?? 0;
    const second = data[1] ?? 0;
    if (!(second & 0x80)) return this.refuse();
    const short = second & 0x7f;
    const start = short === 127 ? 10 : short === 126 ? 4 : 2;
    if (data.length < start + 4) return false;
    const size = short === 127 ? Number(data.readBigUInt64BE(2)) : short === 126 ? data.readUInt16BE(2) : short;
    if (size > MESSAGE_MAX) return this.refuse();
    const from = start + 4;
    if (data.length < from + size) return false;
    const body = Buffer.from(data.subarray(from, from + size));
    for (let i = 0; i < size; i++) body[i] = (body[i] ?? 0) ^ (data[start + (i & 3)] ?? 0);
    this.waiting = data.subarray(from + size);
    this.take(first & 0x0f, (first & 0x80) !== 0, body);
    return true;
  }

  private refuse(): false {
    this.close();
    return false;
  }

  private take(kind: number, last: boolean, body: Buffer): void {
    if (kind === CLOSE) return this.close();
    if (kind === PING) return this.write(PONG, body);
    if (kind === PONG) return;
    if (kind !== CONTINUED) {
      this.kind = kind;
      this.parts = [];
    }
    this.parts.push(body);
    if (this.parts.reduce((n, part) => n + part.length, 0) > MESSAGE_MAX) return this.close();
    if (!last) return;
    const whole = Buffer.concat(this.parts);
    this.parts = [];
    this.heard(this.kind === TEXT ? whole.toString() : new Uint8Array(whole));
  }
}
