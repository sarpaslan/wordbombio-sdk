import { randomUUID } from "node:crypto";
import { textOf } from "./commands.js";
import { invalid, WordBombError } from "./errors.js";
import type { Http } from "./http.js";
import type { Session } from "./session.js";
import { isUserId, list, num, record, remember, str, wholeNumber } from "./util.js";

export type BoardFormat = "number" | "time";
export type BoardOrder = "desc" | "asc";
export type BoardKeep = "best" | "last" | "sum";
export type BoardPeriod = "all" | "day" | "week" | "month";
export type BoardResult = "saved" | "kept" | "skipped" | "invalid" | "failed";
export type BoardPlayer = string | { readonly userId: string; readonly guest?: boolean };

export interface BoardVariant {
  id: string;
  name: string;
}

export interface BoardDef {
  id: string;
  name: string;
  format?: BoardFormat;
  order?: BoardOrder;
  keep?: BoardKeep;
  period?: BoardPeriod;
  decimals?: number;
  unit?: string;
  variants?: readonly BoardVariant[];
}

export interface Board {
  id: string;
  name: string;
  format: BoardFormat;
  order: BoardOrder;
  keep: BoardKeep;
  period: BoardPeriod;
  decimals: number;
  unit: string;
  variants: BoardVariant[];
}

export interface BoardEntry {
  rank: number;
  id: string | null;
  name: string;
  avatar: string;
  look: string;
  hidden: boolean;
  value: number;
  text: string;
}

export interface BoardPage {
  board: Board;
  variant: string | null;
  period: { start: number; end: number } | null;
  entries: BoardEntry[];
  hasMore: boolean;
}

export interface BoardRank {
  rank: number;
  capped: boolean;
  value: number;
  text: string;
}

export interface BoardRankQuery {
  variant?: string;
  period?: "current" | "previous";
  app?: string;
}

export interface BoardQuery extends BoardRankQuery {
  offset?: number;
  limit?: number;
}

export interface BoardSubmitOptions {
  variant?: string;
}

export interface BoardSetOptions {
  reset?: boolean;
}

interface Batch {
  id: string;
  items: Pending[];
  due?: number;
}

interface Pending {
  board: string;
  variant: string | undefined;
  user: string;
  value: number;
  tries: number;
  done: (result: BoardResult) => void;
}

export interface BoardTiming {
  gapMs: number;
  gatherMs: number;
  retryMs: number;
}

const SLUG = /^[a-z0-9-]{1,24}$/;
const APP_ID = /^\d{10,20}$/;
const FORMATS: readonly BoardFormat[] = ["number", "time"];
const ORDERS: readonly BoardOrder[] = ["desc", "asc"];
const KEEPS: readonly BoardKeep[] = ["best", "last", "sum"];
const PERIODS: readonly BoardPeriod[] = ["all", "day", "week", "month"];
const RESULTS: readonly BoardResult[] = ["saved", "kept", "skipped", "invalid"];
const MAX_BOARDS = 5;
const MAX_VARIANTS = 20;
const NAME_MAX = 40;
const UNIT_MAX = 12;
const DECIMALS_MAX = 3;
const TIME_DECIMALS = 2;
const VALUE_MAX = 1e15;
const BATCH = 100;
const PAGE_MAX = 50;
const OFFSET_MAX = 10_000;
const READ_MS = 10_000;
const READS_KEPT = 200;
const TRIES = 3;
const RETRY_MAX_MS = 60_000;
export const BOARD_TIMEOUT_MS = 20_000;
const TIMING: BoardTiming = { gapMs: 1_000, gatherMs: 200, retryMs: 2_000 };

function pick<T extends string>(value: unknown, options: readonly T[], fallback: T, path: string): T {
  if (value === undefined) return fallback;
  const found = options.find((option) => option === value);
  if (!found) throw invalid(path, `must be one of ${options.join(", ")}`);
  return found;
}

function slug(value: unknown, path: string): string {
  if (typeof value !== "string" || !SLUG.test(value)) throw invalid(path, `"${String(value).slice(0, 32)}" must be 1 to 24 lowercase letters, digits or -`);
  return value;
}

function variantsOf(value: unknown, path: string): BoardVariant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length || value.length > MAX_VARIANTS) throw invalid(path, `needs 1 to ${MAX_VARIANTS} variants`);
  const ids = new Set<string>();
  return value.map((entry, i) => {
    const v = record(entry);
    const id = slug(v.id, `${path}[${i}].id`);
    if (ids.has(id)) throw invalid(`${path}[${i}].id`, "is used twice");
    ids.add(id);
    return { id, name: textOf(v.name, `${path}[${i}].name`, NAME_MAX).trim() };
  });
}

function defOf(value: unknown, path: string): Board {
  const b = record(value);
  const format = pick(b.format, FORMATS, "number", `${path}.format`);
  const decimals = b.decimals === undefined ? (format === "time" ? TIME_DECIMALS : 0) : b.decimals;
  if (typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > DECIMALS_MAX) throw invalid(`${path}.decimals`, `must be a whole number from 0 to ${DECIMALS_MAX}`);
  const unit = b.unit === undefined || b.unit === "" ? "" : textOf(b.unit, `${path}.unit`, UNIT_MAX).trim();
  if (unit && format === "time") throw invalid(`${path}.unit`, "only goes with format number");
  return {
    id: slug(b.id, `${path}.id`),
    name: textOf(b.name, `${path}.name`, NAME_MAX).trim(),
    format,
    order: pick(b.order, ORDERS, format === "time" ? "asc" : "desc", `${path}.order`),
    keep: pick(b.keep, KEEPS, "best", `${path}.keep`),
    period: pick(b.period, PERIODS, "all", `${path}.period`),
    decimals,
    unit,
    variants: variantsOf(b.variants, `${path}.variants`),
  };
}

export function boardDefs(defs: readonly BoardDef[]): Board[] {
  if (!Array.isArray(defs)) throw invalid("boards", "must be an array");
  if (defs.length > MAX_BOARDS) throw invalid("boards", `has ${defs.length} boards, the limit is ${MAX_BOARDS}`);
  const ids = new Set<string>();
  return defs.map((def, i) => {
    const board = defOf(def, `boards[${i}]`);
    if (ids.has(board.id)) throw invalid(`boards[${i}].id`, `"${board.id}" is used twice`);
    ids.add(board.id);
    return board;
  });
}

function wire(board: Board): Record<string, unknown> {
  const { unit, variants, ...rest } = board;
  return { ...rest, ...(unit ? { unit } : {}), ...(variants.length ? { variants } : {}) };
}

function boardOf(value: unknown): Board {
  const b = record(value);
  return {
    id: str(b.id),
    name: str(b.name),
    format: pick(b.format, FORMATS, "number", "format"),
    order: pick(b.order, ORDERS, "desc", "order"),
    keep: pick(b.keep, KEEPS, "best", "keep"),
    period: pick(b.period, PERIODS, "all", "period"),
    decimals: num(b.decimals),
    unit: str(b.unit),
    variants: list(b.variants).map((entry) => {
      const v = record(entry);
      return { id: str(v.id), name: str(v.name) };
    }),
  };
}

function pageOf(value: unknown): BoardPage {
  const r = record(value);
  const period = record(r.period);
  return {
    board: boardOf(r.board),
    variant: str(r.variant) || null,
    period: r.period ? { start: num(period.start), end: num(period.end) } : null,
    entries: list(r.entries).map((entry) => {
      const e = record(entry);
      return { rank: num(e.rank), id: str(e.id) || null, name: str(e.name), avatar: str(e.avatar), look: str(e.look), hidden: e.hidden === true, value: num(e.value), text: str(e.text) };
    }),
    hasMore: r.hasMore === true,
  };
}

function checkScore(board: Board, variant: string | undefined, value: number): void {
  if (board.variants.length && !board.variants.some((v) => v.id === variant)) throw invalid("variant", `must be one of ${board.id}'s variants: ${board.variants.map((v) => v.id).join(", ")}`);
  if (!board.variants.length && variant !== undefined) throw invalid("variant", `is set but ${board.id} has no variants`);
  if (board.format === "time" && value < 0) throw invalid("value", "must be 0 or more milliseconds");
  if (Math.abs(Math.round(value * (board.format === "number" ? 10 ** board.decimals : 1))) > VALUE_MAX) throw invalid("value", "is too large");
}

function userOf(player: BoardPlayer): string {
  const id = typeof player === "string" ? player : player.guest ? "" : player.userId;
  if (typeof id !== "string") throw invalid("user", "must be a user id or a player with userId");
  return isUserId(id) ? id : "";
}

function periodOf(value: unknown): "previous" | undefined {
  if (value === undefined || value === "current") return undefined;
  if (value === "previous") return value;
  throw invalid("period", "must be current or previous");
}

function retryable(e: WordBombError): boolean {
  if (e.code === "TIMEOUT") return true;
  if (e.code === "HTTP") return e.status === undefined || e.status >= 500;
  return e.code === "RATE_LIMITED" && (e.retryAfterMs ?? 0) <= RETRY_MAX_MS;
}

export class Boards {
  private known: Board[] | null = null;
  private readonly queue: Pending[] = [];
  private again: Batch | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sending = false;
  private urgent = false;
  private closing = false;
  private next = 0;
  private readonly idle: Array<() => void> = [];
  private readonly reads = new Map<string, { at: number; page: Promise<BoardPage> }>();

  constructor(
    private readonly http: Http,
    private readonly session: Session,
    private readonly failed: (e: WordBombError) => void,
    private readonly timing: BoardTiming = TIMING,
  ) {}

  async set(defs: readonly BoardDef[], opts: BoardSetOptions = {}): Promise<Board[]> {
    const boards = boardDefs(defs);
    if (opts.reset !== undefined && typeof opts.reset !== "boolean") throw invalid("reset", "must be true or false");
    const r = record(await this.http.put("player", "/apps/me/boards", { boards: boards.map(wire), ...(opts.reset ? { reset: true } : {}) }));
    this.known = list(r.boards).map(boardOf);
    this.reads.clear();
    return this.known;
  }

  async list(app?: string): Promise<Board[]> {
    const id = this.appOf(app);
    const boards = list(record(await this.http.get("player", `/apps/${id}/boards`)).boards).map(boardOf);
    if (id === this.session.me.id) this.known = boards;
    return boards;
  }

  submit(board: string, player: BoardPlayer, value: number, opts: BoardSubmitOptions = {}): Promise<BoardResult> {
    const id = slug(board, "board");
    const variant = opts.variant === undefined ? undefined : slug(opts.variant, "variant");
    if (typeof value !== "number" || !Number.isFinite(value)) throw invalid("value", "must be a finite number");
    if (this.known) {
      const def = this.known.find((b) => b.id === id);
      if (!def) throw invalid("board", `"${id}" isn't one of this application's boards, set it with bot.boards.set`);
      checkScore(def, variant, value);
    }
    const user = userOf(player);
    if (!user) return Promise.resolve("skipped");
    return new Promise((done) => {
      this.queue.push({ board: id, variant, user, value, tries: 0, done });
      this.schedule();
    });
  }

  flush(): Promise<void> {
    if (!this.waiting() && !this.sending) return Promise.resolve();
    return new Promise((resolve) => {
      this.idle.push(resolve);
      this.urgent = true;
      if (this.timer && !this.sending) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.schedule();
    });
  }

  async close(): Promise<void> {
    if (!this.closing) {
      this.closing = true;
      if (this.again) this.again.due = this.next;
      this.next = 0;
    }
    await this.flush();
  }

  async top(board: string, query: BoardQuery = {}): Promise<BoardPage> {
    const app = this.appOf(query.app);
    const id = slug(board, "board");
    const params = {
      variant: query.variant === undefined ? undefined : slug(query.variant, "variant"),
      period: periodOf(query.period),
      offset: wholeNumber(query.offset, "offset", 0, OFFSET_MAX),
      limit: wholeNumber(query.limit, "limit", 1, PAGE_MAX),
    };
    const key = `${app}:${id}:${JSON.stringify(params)}`;
    const hit = this.reads.get(key);
    if (hit && Date.now() - hit.at < READ_MS) return hit.page;
    const page = this.http.get("player", `/apps/${app}/boards/${id}`, params).then(pageOf);
    const entry = { at: Date.now(), page };
    page.catch(() => {
      if (this.reads.get(key) === entry) this.reads.delete(key);
    });
    remember(this.reads, key, entry, READS_KEPT);
    return page;
  }

  async rank(board: string, player: BoardPlayer, query: BoardRankQuery = {}): Promise<BoardRank | null> {
    const app = this.appOf(query.app);
    const id = slug(board, "board");
    const params = { variant: query.variant === undefined ? undefined : slug(query.variant, "variant"), period: periodOf(query.period) };
    const user = userOf(player);
    if (!user) return null;
    const r = await this.http.get<unknown>("player", `/apps/${app}/boards/${id}/users/${user}`, params);
    if (!r || typeof r !== "object") return null;
    const p = record(r);
    return { rank: num(p.rank), capped: p.capped === true, value: num(p.value), text: str(p.text) };
  }

  async remove(board: string, player: BoardPlayer): Promise<number> {
    const id = slug(board, "board");
    const user = userOf(player);
    if (!user) return 0;
    const r = record(await this.http.delete("player", `/apps/${this.session.me.id}/boards/${id}/users/${user}`));
    this.forget(id);
    return num(r.removed);
  }

  private appOf(app: string | undefined): string {
    const id = app ?? this.session.me.id;
    if (!APP_ID.test(id)) throw invalid("app", "must be an application id");
    return id;
  }

  private forget(board: string): void {
    const prefix = `${this.session.me.id}:${board}:`;
    for (const key of [...this.reads.keys()]) if (key.startsWith(prefix)) this.reads.delete(key);
  }

  private waiting(): boolean {
    return !!this.again || this.queue.length > 0;
  }

  private schedule(): void {
    if (this.timer || this.sending || !this.waiting()) return;
    const wait = Math.max(this.urgent || this.closing ? 0 : this.timing.gatherMs, this.next - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send();
    }, wait);
  }

  private async send(): Promise<void> {
    const batch: Batch = this.again ?? { id: randomUUID(), items: this.queue.splice(0, BATCH) };
    this.again = null;
    if (!batch.items.length) return this.settle();
    this.sending = true;
    this.next = this.closing ? 0 : Date.now() + this.timing.gapMs;
    try {
      const body = { batch: batch.id, scores: batch.items.map((p) => ({ board: p.board, ...(p.variant ? { variant: p.variant } : {}), user: p.user, value: p.value })) };
      const r = record(await this.http.post("player", "/apps/me/scores", body));
      const results = list(r.results);
      batch.items.forEach((p, i) => p.done(RESULTS.find((result) => result === results[i]) ?? "failed"));
      const refused = record(list(r.errors)[0]);
      if (str(refused.error)) this.failed(new WordBombError("INVALID", `the server refused a score: ${str(refused.error)}`, 400));
      for (const board of new Set(batch.items.map((p) => p.board))) this.forget(board);
    } catch (e) {
      this.retry(batch, e instanceof WordBombError ? e : new WordBombError("HTTP", e instanceof Error ? e.message : String(e)));
    }
    this.sending = false;
    this.settle();
  }

  private retry(batch: Batch, e: WordBombError): void {
    const { due } = batch;
    if (due !== undefined && retryable(e)) {
      batch.due = undefined;
      this.again = batch;
      this.next = Math.max(due, Date.now() + (e.retryAfterMs ?? 0));
      return;
    }
    const tries = (batch.items[0]?.tries ?? 0) + 1;
    for (const p of batch.items) p.tries = tries;
    if (this.closing || !retryable(e) || tries >= TRIES) {
      for (const p of batch.items) p.done("failed");
      this.failed(e);
      return;
    }
    this.again = batch;
    this.next = Date.now() + (e.retryAfterMs ?? this.timing.retryMs * tries);
  }

  private settle(): void {
    if (this.waiting()) return this.schedule();
    this.urgent = false;
    for (const resolve of this.idle.splice(0)) resolve();
  }
}
