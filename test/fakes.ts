import { Realtime } from "../src/realtime.js";
import { Session, type Capabilities } from "../src/session.js";
import { resolveTarget } from "../src/targets.js";
import { record } from "../src/util.js";

const KEY = "wbb_12345678901234567_abcdefghijklmnopqrstuvwxyz";

export interface Frame {
  e: string;
  d: Record<string, unknown>;
  bytes: number;
  at: number;
}

export const LIMITS = { frames: 30, events: 40, bytes: 98_304, appFrames: 400, appBytes: 196_608, rooms: 16, stateMax: 65_000, viewMax: 8_192, eventMax: 8_192, ops: 512, targets: 32 };

export function fakeSession(capabilities: Partial<Capabilities> = {}): Session {
  const session = new Session(resolveTarget("local"), KEY, () => {}, () => {});
  session.capabilities = { seat: false, events: false, mode: true, ...capabilities };
  session.refresh = async () => {};
  return session;
}

export class FakeRealtime extends Realtime {
  readonly sent: Frame[] = [];
  connected = true;
  limits: Record<string, number> = LIMITS;
  reply: (e: string, d: Record<string, unknown>) => unknown = (e) => (e === "am:ready" ? { ok: true, rooms: 0, limits: this.limits, now: Date.now() } : { ok: true });

  constructor(session: Session) {
    super(session, "test");
  }

  override get isOpen(): boolean {
    return this.connected;
  }

  override send(e: string, d: unknown): boolean {
    return this.sendRaw(JSON.stringify({ e, d }));
  }

  override sendRaw(json: string): boolean {
    if (!this.connected) return false;
    const frame = record(JSON.parse(json));
    this.sent.push({ e: String(frame.e), d: record(frame.d), bytes: Buffer.byteLength(json), at: Date.now() });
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
