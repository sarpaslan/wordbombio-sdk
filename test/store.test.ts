import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { openStore, type StoreSource } from "../src/store.js";

const CHILD = fileURLToPath(new URL("./store-child.ts", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "wb-store-"));
after(() => rmSync(root, { recursive: true, force: true }));

interface Save {
  coins: number;
}

let folders = 0;

function place(): string {
  return join(root, String(folders++), "players.db");
}

function open(t: TestContext, file: string, from?: StoreSource) {
  const errors: string[] = [];
  const store = openStore<Save>(file, { from, onError: (e) => errors.push(e.message) });
  t.after(async () => {
    await store.copy().catch(() => {});
    store.close();
  });
  return { store, errors };
}

function scribble(file: string): void {
  const fd = openSync(file, "r+");
  const size = statSync(file).size;
  writeSync(fd, Buffer.alloc(size - 100, 0x5a), 0, size - 100, 100);
  closeSync(fd);
}

function wipe(file: string, text: string): void {
  const bytes = readFileSync(file);
  for (let at = bytes.indexOf(text); at >= 0; at = bytes.indexOf(text, at + 1)) bytes.fill(0, at - (at % 4_096), at - (at % 4_096) + 4_096);
  writeFileSync(file, bytes);
}

const long = (user: string, coins: number) => ({ coins, pad: "x".repeat(1_500), end: `${user} has ${coins}` });

const around = (file: string, sub = ".") => readdirSync(join(file, "..", sub)).sort();

async function filled(file: string, coins: number): Promise<void> {
  const store = openStore<Save>(file);
  for (let i = 0; i < 200; i++) store.save(`p${i}`, { coins });
  await store.copy();
  store.close();
}

describe("the player store", () => {
  it("keeps what was saved, reads its own unsaved writes and leaves guests out", (t) => {
    const file = place();
    const { store } = open(t, file);
    const ann = { coins: 1 };
    store.save({ userId: "ann" }, ann);
    ann.coins = 99;
    store.save({ userId: "bob", guest: true }, { coins: 5 });
    assert.deepEqual(store.load("ann"), { coins: 1 });
    assert.equal(store.load({ userId: "bob", guest: true }), null);
    store.close();
    const again = open(t, file).store;
    assert.deepEqual(again.load("ann"), { coins: 1 });
    assert.equal(again.load("bob"), null);
    assert.throws(() => store.save("ann", ann), /closed/);
  });

  it("forgets a player with everything under them, on disk and still waiting, and nobody else", (t) => {
    const file = place();
    const { store } = open(t, file);
    for (const key of ["ann", "ann/moon", "ann-marie", "anna", "ann0"]) store.save(key, { coins: 1 });
    store.flush();
    store.save("ann/mars", { coins: 2 });
    store.forget("ann");
    store.save("ann/sun", { coins: 3 });
    const check = (from: typeof store) =>
      assert.deepEqual(["ann", "ann/moon", "ann/mars", "ann/sun", "ann-marie", "anna", "ann0"].map((key) => from.load(key)?.coins ?? 0), [0, 0, 0, 3, 1, 1, 1]);
    check(store);
    store.flush();
    check(store);
  });

  it("expires only old entries with the prefix", (t) => {
    const file = place();
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const { store } = open(t, file);
    store.save("~old", { coins: 1 });
    store.save("ann", { coins: 1 });
    store.flush();
    t.mock.timers.tick(10_000);
    store.save("~new", { coins: 1 });
    store.flush();
    store.expire("~", 5_000);
    assert.deepEqual(["~old", "~new", "ann"].map((key) => store.load(key)?.coins ?? 0), [0, 1, 1]);
  });

  it("tries a failed write again and loses nothing", (t) => {
    const file = place();
    const { store, errors } = open(t, file);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const other = new DatabaseSync(file);
    other.exec("BEGIN IMMEDIATE");
    store.save("ann", { coins: 1 });
    t.mock.timers.tick(1_000);
    assert.match(errors[0] ?? "", /tried again in 2 seconds: database is locked/);
    store.save("bob", { coins: 2 });
    assert.deepEqual(store.load("ann"), { coins: 1 });
    t.mock.timers.tick(2_000);
    assert.match(errors[1] ?? "", /4 seconds/);
    other.exec("COMMIT");
    other.close();
    t.mock.timers.tick(4_000);
    assert.equal(errors.length, 2);
    const seen = new DatabaseSync(file, { readOnly: true });
    assert.deepEqual(seen.prepare("SELECT user, data FROM people ORDER BY user").all().map((row) => [row.user, row.data]), [["ann", '{"coins":1}'], ["bob", '{"coins":2}']]);
    seen.close();
  });

  it("has every finished write after the process is killed, and never half of one", async () => {
    const file = place();
    for (const [writes, delay] of [[4, 2], [9, 5], [15, 0]] as const) {
      const child = spawn(process.execPath, ["--import", "tsx", CHILD, file, "300"], { stdio: ["ignore", "pipe", "inherit"] });
      let told = "";
      await new Promise<void>((done) => {
        child.on("close", () => done());
        child.stdout.on("data", (part) => {
          const before = told.split("\n").length;
          told += part;
          if (before <= writes && told.split("\n").length > writes) setTimeout(() => child.kill("SIGKILL"), delay);
        });
      });
      const last = Number(told.slice(0, told.lastIndexOf("\n")).split("\n").at(-1));
      const errors: string[] = [];
      const store = openStore<{ round: number }>(file, { onError: (e) => errors.push(e.message) });
      const rounds = new Set(Array.from({ length: 300 }, (_, i) => store.load(`p${i}`)?.round));
      await store.copy();
      store.close();
      assert.ok(last >= writes, `${last}`);
      assert.equal(rounds.size, 1);
      assert.ok(([...rounds][0] ?? 0) >= last, `${[...rounds]} ${last}`);
      assert.deepEqual(errors, []);
    }
  });
});

describe("a damaged player store", () => {
  it("goes back to the newest good copy and keeps the damaged file", async (t) => {
    const file = place();
    await filled(file, 7);
    const day = around(file, "copies")[0] ?? "";
    const copies = join(file, "..", "copies");
    copyFileSync(join(copies, day), join(copies, "players-2001-01-01.db"));
    renameSync(join(copies, day), join(copies, "players-2001-01-02.db"));
    writeFileSync(join(copies, "players-2001-01-03.db"), "");
    copyFileSync(file, join(copies, "players-2001-01-04.db"));
    scribble(join(copies, "players-2001-01-04.db"));
    const late = openStore<Save>(file);
    late.save("p0", { coins: 8 });
    late.close();
    scribble(file);
    const bad = readFileSync(file);
    const { store, errors } = open(t, file);
    assert.equal(store.load("p0")?.coins, 7);
    assert.equal(store.load("p199")?.coins, 7);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /go back to .*players-2001-01-02\.db, and the old file is .*damaged-/);
    const aside = around(file).filter((name) => /damaged-[^.]*$/.test(name));
    assert.equal(aside.length, 1);
    assert.deepEqual(readFileSync(join(file, "..", aside[0] ?? "")), bad);
  });

  it("goes back to a copy when the file is gone or empty", async (t) => {
    const file = place();
    await filled(file, 7);
    rmSync(file);
    const first = open(t, file);
    assert.equal(first.store.load("p5")?.coins, 7);
    assert.match(first.errors[0] ?? "", /it is gone/);
    first.store.close();
    writeFileSync(file, "");
    const second = open(t, file);
    assert.equal(second.store.load("p5")?.coins, 7);
    assert.match(second.errors[0] ?? "", /it is empty/);
  });

  it("sends only the players back whose own saves can't be read, and keeps the damaged ones", async (t) => {
    const file = place();
    const first = open(t, file).store;
    for (let i = 0; i < 30; i++) first.save(`p${i}`, long(`p${i}`, 1));
    first.save("p70", { coins: 1 });
    await first.copy();
    first.forget("p70");
    for (let i = 0; i < 30; i++) first.save(`p${i}`, long(`p${i}`, 2));
    first.save("new", long("new", 2));
    first.close();
    wipe(file, "p7 has 2");
    wipe(file, "new has 2");
    const { store, errors } = open(t, file);
    store.expire("p", 3_600_000);
    assert.deepEqual(["p7", "new", "p6", "p29", "p70"].map((key) => store.load(key)?.coins ?? 0), [1, 0, 2, 2, 0]);
    assert.equal(errors.length, 1);
    assert.match(errors[0] ?? "", /Back to the newest good copy: p7\. Starting over: new$/);
    const aside = around(file).filter((name) => name.includes("damaged"));
    assert.equal(aside.length, 1);
    const kept = new DatabaseSync(join(file, "..", aside[0] ?? ""), { readOnly: true });
    assert.deepEqual(kept.prepare("SELECT user FROM people WHERE NOT json_valid(data) ORDER BY user").all().map((row) => row.user), ["new", "p7"]);
    kept.close();
    store.close();
    assert.deepEqual(open(t, file).errors, []);
  });

  it("gives a player whose key was damaged too their copy back, and tells it once", async (t) => {
    const player = "player-17";
    for (const [intact, byte] of [[8, 0], [8, 0xff], [2, 0xff]] as const) {
      const file = place();
      const first = open(t, file).store;
      const everybody = Array.from({ length: 30 }, (_, i) => `player-${i}`);
      for (const user of everybody) first.save(user, long(user, 1));
      await first.copy();
      for (const user of everybody) first.save(user, long(user, 2));
      first.close();
      const copies = join(file, "..", "copies");
      renameSync(join(copies, around(file, "copies")[0] ?? ""), join(copies, "players-2001-01-01.db"));
      const bytes = readFileSync(file);
      const at = bytes.indexOf(`${player}{"coins":2`);
      assert.ok(at > 0);
      writeFileSync(file, bytes.fill(byte, at + intact, at + 100));
      const { store, errors } = open(t, file);
      for (const user of everybody) assert.equal(store.load(user)?.coins, user === player ? 1 : 2, user);
      await store.copy();
      store.close();
      errors.push(...open(t, file).errors);
      assert.equal(errors.length, 1);
      assert.match(errors[0] ?? "", /Back to the newest good copy: player-17$/);
      assert.equal(around(file).filter((name) => name.includes("damaged")).length, 1);
      assert.equal(around(file, "copies").length, 2);
    }
  });

  it("starts empty only when no copy can be read", async (t) => {
    const file = place();
    await filled(file, 7);
    scribble(file);
    for (const name of around(file, "copies")) scribble(join(file, "..", "copies", name));
    const { store, errors } = open(t, file);
    assert.equal(store.load("p5"), null);
    assert.match(errors[0] ?? "", /no good copy/);
    store.save("p5", { coins: 1 });
    assert.ok(store.flush());
  });

  it("isn't taken for damaged when it is only locked", (t) => {
    const file = place();
    open(t, file).store.close();
    const other = new DatabaseSync(file);
    other.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE");
    assert.throws(() => openStore(file, { onError: () => {} }), /locked/);
    other.exec("COMMIT");
    other.close();
    assert.deepEqual(around(file).filter((name) => name.includes("damaged")), []);
  });
});

describe("the daily copies", () => {
  it("makes one a day, keeps the last 7 and leaves other files alone", async (t) => {
    const file = place();
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 12) });
    const { store } = open(t, file);
    await store.copy();
    assert.equal(existsSync(join(file, "..", "copies")), false);
    store.save("ann", { coins: 0 });
    await store.copy();
    writeFileSync(join(file, "..", "copies", "local-2026-01-01.db"), "");
    writeFileSync(join(file, "..", "copies", "players-old.db"), "");
    writeFileSync(join(file, "..", "copies", "players.new"), "half a copy");
    writeFileSync(join(file, "..", "copies", "players.new-journal"), "half a journal");
    for (let day = 1; day < 9; day++) {
      t.mock.timers.tick(86_400_000);
      store.save("ann", { coins: day });
      await store.copy();
      store.save("ann", { coins: 100 });
      await store.copy();
    }
    assert.deepEqual(around(file, "copies"), ["local-2026-01-01.db", ...[3, 4, 5, 6, 7, 8, 9].map((d) => `players-2026-01-0${d}.db`), "players-old.db"]);
    const db = new DatabaseSync(join(file, "..", "copies", "players-2026-01-09.db"), { readOnly: true });
    assert.equal(db.prepare("SELECT data FROM people").get()?.data, '{"coins":8}');
    db.close();
  });

  it("never lets a damaged file push out the good copies", async (t) => {
    const file = place();
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 12) });
    await filled(file, 7);
    const { store } = open(t, file);
    t.mock.timers.tick(86_400_000);
    const good = readFileSync(file);
    const fd = openSync(file, "r+");
    writeSync(fd, Buffer.alloc(4_096, 0x5a), 0, 4_096, 8_192);
    closeSync(fd);
    await assert.rejects(store.copy());
    writeFileSync(file, good);
    assert.deepEqual(around(file, "copies"), ["players-2026-01-01.db"]);
  });
});

describe("a save that gets damaged while the store runs", () => {
  it("never reaches a copy", async (t) => {
    const file = place();
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1, 12) });
    let store = open(t, file).store;
    for (let i = 0; i < 30; i++) store.save(`p${i}`, long(`p${i}`, 1));
    await store.copy();
    store.close();
    store = open(t, file).store;
    wipe(file, "p7 has 1");
    for (let day = 0; day < 9; day++) {
      t.mock.timers.tick(86_400_000);
      await store.copy().catch(() => {});
      if (day < 4) continue;
      store.close();
      store = open(t, file).store;
    }
    assert.equal(store.load("p7")?.coins, 1);
    const copies = around(file, "copies");
    assert.ok(copies.length > 1);
    for (const name of copies) {
      const copy = new DatabaseSync(join(file, "..", "copies", name), { readOnly: true });
      assert.equal(copy.prepare("SELECT count(*) AS n FROM people WHERE json_valid(data)").get()?.n, 30, name);
      copy.close();
    }
  });
});

describe("taking over old saves", () => {
  function crossword(file: string, killed = false): Map<string, Buffer> {
    const db = new DatabaseSync(file);
    db.exec("PRAGMA journal_mode=WAL; CREATE TABLE people(id TEXT PRIMARY KEY, data TEXT NOT NULL) WITHOUT ROWID");
    const put = db.prepare("INSERT INTO people(id, data) VALUES(?, ?)");
    for (let i = 0; i < 300; i++) put.run(`p${i}`, `{"coins":${i}}`);
    if (!killed) db.close();
    else {
      const held = [file, `${file}-wal`].map((name): [string, Buffer] => [name, readFileSync(name)]);
      db.close();
      for (const [name, data] of held) writeFileSync(name, data);
    }
    return new Map([file, `${file}-wal`].filter(existsSync).map((name) => [name, readFileSync(name)]));
  }

  it("reads another table once, with what only its log holds, and leaves the old file as it was", (t) => {
    const file = place();
    open(t, file.replace("players", "other")).store.close();
    const old = join(file, "..", "people.db");
    const before = crossword(old, true);
    assert.ok((before.get(`${old}-wal`)?.length ?? 0) > (before.get(old)?.length ?? 0));
    const from = { file: old, sql: "SELECT id AS user, data FROM people" };
    const { store, errors } = open(t, file, from);
    assert.equal(store.imported, 300);
    assert.equal(store.load("p299")?.coins, 299);
    store.save("p1", { coins: 1_000 });
    store.forget("p2");
    store.close();
    for (const [name, data] of before) assert.deepEqual(readFileSync(name), data);
    const again = open(t, file, from);
    assert.equal(again.store.imported, 0);
    assert.equal(again.store.load("p1")?.coins, 1_000);
    assert.equal(again.store.load("p2"), null);
    assert.deepEqual([...errors, ...again.errors], []);
  });

  it("reads a JSON file, never over newer saves", (t) => {
    const file = place();
    const old = join(file, "..", "players.json");
    const first = open(t, file, { file: old });
    assert.match(first.errors[0] ?? "", /isn't there/);
    first.store.save("ann", { coins: 50 });
    first.store.close();
    const text = '{"ann":{"coins":1},"bob":{"coins":2}}';
    writeFileSync(old, text);
    const { store } = open(t, file, { file: old });
    assert.equal(store.imported, 1);
    assert.deepEqual([store.load("ann")?.coins, store.load("bob")?.coins], [50, 2]);
    assert.equal(readFileSync(old, "utf8"), text);
  });

  it("takes nothing from an old file it can't read to the end, and says so", (t) => {
    const file = place();
    open(t, file.replace("players", "other")).store.close();
    const old = join(file, "..", "people.db");
    crossword(old);
    const db = new DatabaseSync(old);
    db.prepare("INSERT INTO people(id, data) VALUES(?, ?)").run("p-last", Buffer.from("x"));
    db.close();
    const from = { file: old, sql: "SELECT id AS user, data FROM people" };
    assert.throws(() => open(t, file, from), /can't be taken over/);
    assert.throws(() => open(t, file, { file: old }), /can't be taken over/);
    assert.throws(() => open(t, file, { file: old, sql: "SELECT id AS user, id AS data FROM people" }), /p-last doesn't have both/);
    const store = open(t, file).store;
    assert.equal(store.load("p1"), null);
    assert.throws(() => openStore(file, { from: { file } }), /another file/);
  });
});
