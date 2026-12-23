import { WordBombError } from "./errors.js";
import type { Target } from "./targets.js";
import { errorText, httpError, readBody, record, sleep, str } from "./util.js";

const KEY_PATTERN = /^wbb_(\d{17,20})_[A-Za-z0-9_-]{20,}$/;
const REFRESH_MS = 100 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const RECHECK_MS = 60 * 1000;
const LOGIN_GAP_MS = 2100;
const LOGIN_TRIES = 4;
const LOGIN_TIMEOUT_MS = 15 * 1000;

export interface Me {
  id: string;
  name: string;
  data: Record<string, unknown>;
}

export interface Capabilities {
  seat: boolean;
  events: boolean;
  mode: boolean;
}

interface Answer {
  res: Response;
  data: unknown;
  text: string;
}

const claimed = (value: unknown) => value === 1 || value === true;

function claims(token: string): Record<string, unknown> {
  const part = token.split(".")[1];
  if (!part) return {};
  try {
    return record(JSON.parse(Buffer.from(part, "base64url").toString("utf8")));
  } catch {
    return {};
  }
}

export class Session {
  token = "";
  capabilities: Readonly<Capabilities> = { seat: false, events: false, mode: false };
  readonly me: Me;
  private readonly key: string;
  private readonly tokenListeners = new Set<(token: string) => void>();
  private readonly capabilityListeners = new Set<(capabilities: Readonly<Capabilities>) => void>();
  private inflight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private recheckedAt = 0;
  private answeredAt = 0;

  constructor(
    readonly target: Target,
    key: string,
    private readonly onError: (e: Error) => void,
    private readonly onBanned: () => void,
  ) {
    const match = KEY_PATTERN.exec(key);
    if (!match?.[1]) throw new WordBombError("INVALID", "a key looks like wbb_<application id>_<secret>. Create an application in the Applications tab at https://wordbomb.io/bots");
    this.key = key;
    this.me = { id: match[1], name: "", data: {} };
  }

  onToken(fn: (token: string) => void): void {
    this.tokenListeners.add(fn);
  }

  onCapabilities(fn: (capabilities: Readonly<Capabilities>) => void): void {
    this.capabilityListeners.add(fn);
  }

  refresh(): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.exchange().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  async allows(capability: keyof Capabilities): Promise<boolean> {
    if (this.capabilities[capability] || Date.now() - this.recheckedAt < RECHECK_MS) return this.capabilities[capability];
    this.recheckedAt = Date.now();
    await this.refresh();
    return this.capabilities[capability];
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async login(): Promise<Answer> {
    for (let left = LOGIN_TRIES; ; left--) {
      const wait = this.answeredAt + LOGIN_GAP_MS - Date.now();
      if (wait > 0) await sleep(wait);
      const answer = await this.ask();
      this.answeredAt = Date.now();
      if (answer.res.status !== 429 || left <= 1) return answer;
    }
  }

  private async ask(): Promise<Answer> {
    try {
      const res = await fetch(`${this.target.game}/auth/bot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: this.key }),
        signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      });
      return { res, ...(await readBody(res)) };
    } catch (e) {
      throw new WordBombError("HTTP", `could not reach ${this.target.game}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private async exchange(): Promise<void> {
    const { res, data, text } = await this.login();
    const body = record(data);
    if (body.banned === true) throw new WordBombError("BANNED", str(body.banReason, "this application is banned"), res.status);
    if (res.status === 503) {
      const seconds = Number(res.headers.get("retry-after"));
      throw new WordBombError("BOTS_DISABLED", `login 503: ${errorText(data) ?? "bots are turned off"}, try again later`, 503, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined);
    }
    if (!res.ok) throw httpError("login", res, data, text);
    const token = str(body.token);
    if (!token) throw new WordBombError("AUTH_FAILED", "login returned no token", res.status);
    const user = record(body.user);
    const userData = record(user.data);
    const claim = claims(token);
    const before = this.capabilities;
    const first = !this.token;
    this.token = token;
    this.capabilities = { seat: claimed(claim.seat), events: claimed(claim.ev), mode: claimed(claim.mode) };
    this.me.id = str(user.id, this.me.id);
    this.me.name = str(userData.displayName) || str(user.displayName) || str(user.username) || this.me.name;
    this.me.data = Object.keys(userData).length ? userData : user;
    for (const fn of this.tokenListeners) fn(token);
    this.schedule(REFRESH_MS);
    if (first || (before.seat === this.capabilities.seat && before.events === this.capabilities.events && before.mode === this.capabilities.mode)) return;
    for (const fn of this.capabilityListeners) fn(this.capabilities);
  }

  private schedule(ms: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.refresh().catch((e: unknown) => {
        const err = e instanceof Error ? e : new Error(String(e));
        if (err instanceof WordBombError && err.code === "BANNED") {
          this.onBanned();
          return;
        }
        this.onError(err);
        if (err instanceof WordBombError && err.code === "AUTH_FAILED") return;
        this.schedule(RETRY_MS);
      });
    }, ms);
  }
}
