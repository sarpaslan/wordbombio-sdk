import { Realtime } from "../src/realtime.js";
import { Session, type Capabilities } from "../src/session.js";
import { resolveTarget } from "../src/targets.js";
import { record } from "../src/util.js";

const KEY = "wbb_12345678901234567_abcdefghijklmnopqrstuvwxyz";

export interface Frame {
  e: string;
  d: Record<string, unknown>;
}

export function fakeSession(capabilities: Partial<Capabilities> = {}): Session {
  const session = new Session(resolveTarget("local"), KEY, () => {}, () => {});
  session.capabilities = { seat: false, events: false, mode: true, ...capabilities };
  session.refresh = async () => {};
  return session;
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
    this.sent.push({ e, d: record(JSON.parse(JSON.stringify(d))) });
    return true;
  }

  override async request(e: string, d: unknown): Promise<unknown> {
    const frame = record(JSON.parse(JSON.stringify(d)));
    this.sent.push({ e, d: frame });
    return this.reply(e, frame);
  }

  frames(e: string): Array<Record<string, unknown>> {
    return this.sent.filter((frame) => frame.e === e).map((frame) => frame.d);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
