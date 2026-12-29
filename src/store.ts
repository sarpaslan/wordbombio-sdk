import { isUtf8 } from "node:buffer";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { invalid } from "./errors.js";

export type StorePlayer = string | { readonly userId: string; readonly guest?: boolean };

export interface StoreSource {
  file: string | URL;
  sql?: string;
}

export interface StoreOptions {
  from?: StoreSource;
  onError?: (error: Error) => void;
}

export interface Store<T> {
  readonly imported: number;
  load(player: StorePlayer): T | null;
  save(player: StorePlayer, data: T): void;
  forget(player: StorePlayer): void;
  expire(prefix: string, ms: number): void;
  flush(): boolean;
  copy(): Promise<void>;
  close(): void;
}

interface Place {
  file: string;
  folder: string;
  name: string;
  end: string;
}

interface Row {
  user: string;
  data: string;
  at: number;
}

interface Found extends Row {
  key: Uint8Array;
}

interface Gap {
  after: Found | null;
  before: Found | null;
  lost: Found[];
}

const KEEP = 7;
const GATHER_MS = 1_000;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;
const LOOK_MS = 3_600_000;
const START_LOCK_MS = 2_000;
const LOCK_MS = 250;
const WHOLE = 2 ** 31 - 1;
const CORRUPT = 11;
const NOT_A_DATABASE = 26;
const DAY = /^\d{4}-\d\d-\d\d$/;
const SIDES = ["", "-wal", "-shm", "-journal"];
const TABLE = "CREATE TABLE IF NOT EXISTS people(user TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID";
const ANYBODY = "SELECT 1 FROM people LIMIT 1";
const COPIED = "SELECT user, data, at FROM people WHERE instr(data, char(0)) = 0 AND";
const bytesOf = (column: string) => `CASE WHEN typeof(${column}) IN ('text', 'blob') THEN CAST(${column} AS BLOB) ELSE x'' END`;
const FOUND = `SELECT ${bytesOf("user")} AS key, ${bytesOf("data")} AS body, at FROM people`;
const SUSPECT = "SELECT CASE WHEN typeof(user) = 'text' THEN CAST(user AS BLOB) ELSE x'' END AS key, CASE WHEN typeof(data) <> 'text' OR instr(data, char(0)) THEN '' WHEN json_valid(data) THEN NULL ELSE data END AS data FROM people";
const CONTROL = /\p{Cc}/u;
const BEGUN = /^(?:$|[\0{[])/;
const NAMED = 10;
const NOBODY = { user: "\0", key: new Uint8Array() };

class Damage extends Error {}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const isDamage = (e: unknown) => e instanceof Damage || (e instanceof Error && "errcode" in e && typeof e.errcode === "number" && [CORRUPT, NOT_A_DATABASE].includes(e.errcode & 255));

function pathOf(value: unknown, what: string): string {
  if (value instanceof URL) return fileURLToPath(value);
  if (typeof value !== "string" || !value) throw invalid(what, "must be a path or a file URL");
  return resolve(value);
}

const isKey = (key: unknown): key is string => typeof key === "string" && key !== "" && !CONTROL.test(key);

function keyOf(player: StorePlayer): string | null {
  if (typeof player !== "string" && player.guest) return null;
  const key = typeof player === "string" ? player : player.userId;
  if (!isKey(key)) throw invalid("player", "must be a player with a userId, or a key that isn't empty and has no control characters");
  return key;
}

const holds = (file: string) => existsSync(file) && statSync(file).size > 0;

const asideOf = (file: string) => `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, "-")}`;

const names = (users: readonly string[]) => users.slice(0, NAMED).map((user) => user.replace(/[\p{C}\ufffd]+/gu, "?")).join(", ") + (users.length > NAMED ? ` and ${users.length - NAMED} more` : "");

function drop(file: string): void {
  for (const side of SIDES) rmSync(file + side, { force: true });
}

function isJson(text: unknown): text is string {
  if (typeof text !== "string") return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const textOf = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString();

const isIntact = (key: Uint8Array) => isUtf8(key) && isKey(textOf(key));

function isSound(db: DatabaseSync): boolean {
  let last: Uint8Array = new Uint8Array();
  for (const { key, data } of db.prepare(SUSPECT).iterate() as unknown as Iterable<Pick<Found, "key"> & { data: unknown }>) {
    if (!isIntact(key) || Buffer.compare(last, key) >= 0 || (data !== null && !isJson(data))) return false;
    last = key;
  }
  return true;
}

function together(db: DatabaseSync, run: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    run();
    db.exec("COMMIT");
  } catch (e) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw e;
  }
}

function verify(db: DatabaseSync): void {
  const state = db.prepare("PRAGMA quick_check(1)").get()?.quick_check;
  if (state !== "ok") throw new Damage(String(state));
}

function connect(file: string, used: boolean): DatabaseSync {
  const db = new DatabaseSync(file, { timeout: START_LOCK_MS });
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL");
    verify(db);
    if (used && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='people'").get()) throw new Damage("it has no players table");
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

function copiesOf({ folder, name, end }: Place): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((n) => n.startsWith(`${name}-`) && n.endsWith(end) && DAY.test(n.slice(name.length + 1, n.length - end.length)))
    .sort()
    .reverse()
    .map((n) => join(folder, n));
}

function usable(copy: string, fresh: string): boolean {
  drop(fresh);
  copyFileSync(copy, fresh);
  try {
    connect(fresh, true).close();
    return true;
  } catch (e) {
    if (!isDamage(e)) throw e;
    drop(fresh);
    return false;
  }
}

async function copyTo(file: string, fresh: string): Promise<void> {
  const source = new DatabaseSync(file, { readOnly: true, timeout: LOCK_MS });
  try {
    await backup(source, fresh, { rate: WHOLE });
  } finally {
    source.close();
  }
  const made = new DatabaseSync(fresh);
  try {
    made.exec("PRAGMA journal_mode=DELETE");
    verify(made);
    if (!isSound(made)) throw new Damage("it has saves that can't be read");
  } finally {
    made.close();
  }
}

function recover(file: string, copies: readonly string[], why: string): string {
  const fresh = `${file}.new`;
  const good = copies.find((copy) => usable(copy, fresh));
  const aside = asideOf(file);
  const kept = existsSync(file) ? `, and the old file is ${aside} now` : "";
  for (const side of SIDES) if (existsSync(file + side)) renameSync(file + side, aside + side);
  if (good) renameSync(fresh, file);
  return `${file} can't be used (${why}): ${good ? `players go back to ${good}` : "there is no good copy, so everybody starts over"}${kept}`;
}

function start(place: Place, failed: (text: string) => void): DatabaseSync {
  const { file } = place;
  const copies = copiesOf(place);
  if (!copies.length && !holds(file)) return connect(file, false);
  try {
    if (!holds(file)) throw new Damage(existsSync(file) ? "it is empty" : "it is gone");
    return connect(file, copies.length > 0);
  } catch (e) {
    if (!isDamage(e)) throw e;
    failed(recover(file, copies, reason(e)));
    return connect(file, false);
  }
}

function inOrder(rows: readonly Found[]): Set<Found> {
  const ends: Found[] = [];
  const before = new Map<Found, Found | undefined>();
  for (const row of rows) {
    if (!isIntact(row.key)) continue;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      const end = ends[mid];
      if (end && Buffer.compare(end.key, row.key) < 0) low = mid + 1;
      else high = mid;
    }
    before.set(row, ends[low - 1]);
    ends[low] = row;
  }
  const kept = new Set<Found>();
  for (let row = ends.at(-1); row; row = before.get(row)) kept.add(row);
  return kept;
}

function split(db: DatabaseSync): { good: Found[]; gaps: Gap[] } {
  const found = db.prepare(FOUND).iterate() as unknown as Iterable<Pick<Found, "key" | "at"> & { body: Uint8Array }>;
  const rows = Array.from(found, ({ key, body, at }): Found => ({ user: textOf(key), data: textOf(body), at, key }));
  const kept = inOrder(rows.filter((row) => isJson(row.data)));
  const good: Found[] = [];
  const gaps: Gap[] = [];
  let gap: Gap | null = null;
  let last: Found | null = null;
  for (const row of rows) {
    const twin = last !== null && Buffer.compare(last.key, row.key) === 0 && isJson(last.data);
    last = row;
    if (kept.has(row) && !twin) {
      if (gap) gap.before = row;
      gap = null;
      good.push(row);
    } else {
      if (!gap) gaps.push((gap = { after: good.at(-1) ?? null, before: null, lost: [] }));
      gap.lost.push(twin ? { ...row, ...NOBODY } : row);
    }
  }
  return { good, gaps };
}

function isNamed({ key, data }: Found, { after, before }: Gap): boolean {
  if (!isIntact(key) || (after && Buffer.compare(after.key, key) >= 0) || (before && Buffer.compare(key, before.key) >= 0)) return false;
  return BEGUN.test(data);
}

function fill(good: readonly Row[], gaps: readonly Gap[], place: Place): Row[] {
  const back: Row[] = [];
  const has = new Set(good.map((row) => row.user));
  const fresh = `${place.file}.new`;
  const take = (row: Row | undefined): boolean => {
    if (!row || has.has(row.user) || !isJson(row.data)) return false;
    has.add(row.user);
    back.push(row);
    return true;
  };
  let newest = true;
  for (const copy of copiesOf(place)) {
    if (!gaps.some((gap) => gap.lost.length)) break;
    if (!usable(copy, fresh)) continue;
    const old = new DatabaseSync(fresh);
    const exact = old.prepare(`${COPIED} user = ?`);
    for (const gap of gaps) gap.lost = gap.lost.filter((row) => !take(exact.get(row.user) as Row | undefined));
    if (newest) {
      const between = old.prepare(`${COPIED} user > ? AND (? IS NULL OR user < ?)`);
      for (const gap of gaps) {
        const nameless = gap.lost.filter((row) => !isNamed(row, gap));
        if (!nameless.length) continue;
        const before = gap.before?.user ?? null;
        const here = between.all(gap.after?.user ?? "", before, before) as unknown as Row[];
        const found = new Set(nameless.slice(0, here.filter(take).length));
        gap.lost = gap.lost.filter((row) => !found.has(row));
      }
    }
    newest = false;
    old.close();
  }
  drop(fresh);
  return back;
}

function mend(db: DatabaseSync, place: Place, failed: (text: string) => void): void {
  if (isSound(db)) return;
  const { file } = place;
  const aside = asideOf(file);
  const { good, gaps } = split(db);
  const back = fill(good, gaps, place);
  const lost = gaps.flatMap((gap) => gap.lost.map((row) => row.user));
  const put = db.prepare("INSERT INTO people(user, data, at) VALUES(?, ?, ?) ON CONFLICT(user) DO NOTHING");
  try {
    db.prepare("VACUUM INTO ?").run(aside);
    together(db, () => {
      db.exec("DELETE FROM people");
      for (const { user, data, at } of [...good, ...back]) put.run(user, data, at);
    });
  } catch (e) {
    drop(aside);
    throw e;
  }
  const again = back.length ? `. Back to the newest good copy: ${names(back.map((row) => row.user))}` : "";
  const over = lost.length ? `. Starting over: ${names(lost)}` : "";
  failed(`${file} had saves that can't be read, and ${aside} keeps them${again}${over}`);
}

function* oldRows(file: string, sql: string | undefined): Generator<[user: unknown, data: unknown]> {
  if (sql === undefined) {
    const all: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!all || typeof all !== "object" || Array.isArray(all)) throw new Error("it must be an object with one entry for each player");
    for (const [user, data] of Object.entries(all)) yield [user, JSON.stringify(data)];
    return;
  }
  const old = new DatabaseSync(file, { readOnly: true, timeout: START_LOCK_MS });
  try {
    for (const row of old.prepare(sql).iterate()) yield [row.user, row.data];
  } finally {
    old.close();
  }
}

function takeOver(db: DatabaseSync, file: string, sql: string | undefined, failed: (text: string) => void): number {
  if (db.prepare("PRAGMA user_version").get()?.user_version) return 0;
  if (!existsSync(file)) {
    if (!db.prepare(ANYBODY).get()) failed(`${file} isn't there, so nobody was taken over from it`);
    return 0;
  }
  const add = db.prepare("INSERT INTO people(user, data, at) VALUES(?, ?, ?) ON CONFLICT(user) DO NOTHING");
  const at = Date.now();
  let taken = 0;
  try {
    for (const [user, data] of oldRows(file, sql)) {
      if (!isKey(user) || !isJson(data)) throw new Error(`every row needs a user and its data as JSON text, and the row of ${String(user)} doesn't have both`);
      taken += Number(add.run(user, data, at).changes);
    }
  } catch (e) {
    throw new Error(`${file} can't be taken over, so nothing changed: ${reason(e)}`, { cause: e });
  }
  db.exec("PRAGMA user_version=1");
  return taken;
}

export function openStore<T>(path: string | URL, options: StoreOptions = {}): Store<T> {
  const file = pathOf(path, "path");
  const from = options.from && { file: pathOf(options.from.file, "from.file"), sql: options.from.sql };
  if (from?.file === file) throw invalid("from.file", "must be another file than the store's own");
  const end = extname(file);
  const place: Place = { file, folder: join(dirname(file), "copies"), name: basename(file, end), end };
  const tell = options.onError ?? ((error: Error) => console.error(`[wordbomb] ${error.message}`));
  const failed = (text: string, cause?: unknown) => tell(new Error(text, { cause }));

  mkdirSync(dirname(file), { recursive: true });
  const db = start(place, failed);
  const prepare = () => ({
    read: db.prepare("SELECT data FROM people WHERE user = ?"),
    write: db.prepare("INSERT INTO people(user, data, at) VALUES(?, ?, ?) ON CONFLICT(user) DO UPDATE SET data = excluded.data, at = excluded.at"),
    remove: db.prepare("DELETE FROM people WHERE user >= ? AND user < ? AND (user = ? OR user >= ?)"),
    old: db.prepare("DELETE FROM people WHERE user >= ? AND user < ? AND at < ?"),
  });
  let imported = 0;
  let sql: ReturnType<typeof prepare>;
  try {
    db.exec("BEGIN IMMEDIATE");
    db.exec(TABLE);
    sql = prepare();
    if (from) imported = takeOver(db, from.file, from.sql, failed);
    db.exec("COMMIT");
    db.exec(`PRAGMA busy_timeout=${LOCK_MS}`);
  } catch (e) {
    db.close();
    throw e;
  }

  try {
    mend(db, place, failed);
  } catch (e) {
    failed(`${file} has saves that can't be read, and mending them failed: ${reason(e)}`, e);
  }

  const waiting = new Map<string, string>();
  const gone = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wait = RETRY_MS;
  let copying = Promise.resolve();
  let closed = false;

  const under = (key: string, parent: string) => key === parent || key.startsWith(`${parent}/`);

  function forgotten(key: string): boolean {
    for (const parent of gone) if (under(key, parent)) return true;
    return false;
  }

  function flush(): boolean {
    clearTimeout(timer);
    timer = undefined;
    if (!waiting.size && !gone.size) return true;
    try {
      together(db, () => {
        for (const key of gone) sql.remove.run(key, `${key}0`, key, `${key}/`);
        const at = Date.now();
        for (const [key, data] of waiting) sql.write.run(key, data, at);
      });
    } catch (e) {
      if (closed) failed(`${file}: the last saves of ${waiting.size} players are lost: ${reason(e)}`, e);
      else {
        timer = setTimeout(flush, wait);
        failed(`${file}: saving failed and is tried again in ${wait / 1000} seconds: ${reason(e)}`, e);
        wait = Math.min(wait * 2, RETRY_MAX_MS);
      }
      return false;
    }
    waiting.clear();
    gone.clear();
    wait = RETRY_MS;
    return true;
  }

  async function copyToday(): Promise<void> {
    const today = join(place.folder, `${place.name}-${new Date().toISOString().slice(0, 10)}${end}`);
    if (closed || existsSync(today)) return;
    flush();
    if (!db.prepare(ANYBODY).get()) return;
    mend(db, place, failed);
    mkdirSync(place.folder, { recursive: true });
    const fresh = join(place.folder, `${place.name}.new`);
    drop(fresh);
    try {
      await copyTo(file, fresh);
      renameSync(fresh, today);
    } catch (e) {
      drop(fresh);
      throw e;
    }
    for (const old of copiesOf(place).slice(KEEP)) rmSync(old, { force: true });
  }

  const copy = () => (copying = copying.catch(() => {}).then(copyToday));

  const look = () => {
    copy().catch((e: unknown) => failed(`${file}: today's copy failed${isDamage(e) ? " because the file is damaged, and a restart mends it from the newest good copy" : ""}: ${reason(e)}`, e));
  };

  function close(): void {
    if (closed) return;
    closed = true;
    flush();
    waiting.clear();
    gone.clear();
    clearInterval(daily);
    process.off("exit", close);
    db.close();
  }

  function open(): void {
    if (closed) throw invalid("the store", "is closed");
  }

  const daily = setInterval(look, LOOK_MS);
  daily.unref();
  process.on("exit", close);
  look();

  return {
    imported,
    load(player) {
      open();
      const key = keyOf(player);
      if (key === null) return null;
      const text = waiting.get(key) ?? (gone.size && forgotten(key) ? undefined : sql.read.get(key)?.data);
      return typeof text === "string" ? JSON.parse(text) : null;
    },
    save(player, data) {
      open();
      const key = keyOf(player);
      if (key === null) return;
      const text = JSON.stringify(data);
      if (typeof text !== "string") throw invalid("data", "must be something JSON can hold");
      waiting.set(key, text);
      timer ??= setTimeout(flush, GATHER_MS);
    },
    forget(player) {
      open();
      const parent = keyOf(player);
      if (parent === null) return;
      for (const key of waiting.keys()) if (under(key, parent)) waiting.delete(key);
      gone.add(parent);
      timer ??= setTimeout(flush, GATHER_MS);
    },
    expire(prefix, ms) {
      open();
      if (typeof prefix !== "string" || !prefix) throw invalid("prefix", "must be text that isn't empty");
      if (typeof ms !== "number" || !(ms >= 0)) throw invalid("ms", "must be 0 or more milliseconds");
      try {
        sql.old.run(prefix, `${prefix}\u{10ffff}`, Date.now() - ms);
      } catch (e) {
        failed(`${file}: removing old entries failed: ${reason(e)}`, e);
      }
    },
    flush,
    copy,
    close,
  };
}
