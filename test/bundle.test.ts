import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { bundlePublisher, packBundle, watchBundle } from "../src/bundle.js";
import { WordBombError } from "../src/errors.js";
import { AppLink } from "../src/link.js";
import { HostedGames } from "../src/modes.js";
import { FakeNet, fakeSession } from "./fakes.js";

async function folder(t: TestContext, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wb-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), text);
  }
  return dir;
}

async function until(done: () => boolean, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) assert.fail("timed out waiting for the watcher");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function manifestOf(body: Uint8Array): { v: number; files: Array<{ p: string; s: number; h: string }> } {
  const length = new DataView(body.buffer, body.byteOffset).getUint32(0);
  return JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length)));
}

describe("client bundles", () => {
  it("packs files sorted by path with their sizes and hashes, skipping dotfiles", async (t) => {
    const dir = await folder(t, { "index.html": "<p>hi</p>", "js/main.js": "1", "a.css": "b{}", ".env": "secret", "node_modules/x.js": "x" });
    const bundle = await packBundle(dir);
    const manifest = manifestOf(bundle.body);
    assert.deepEqual(manifest.files.map((f) => f.p), ["a.css", "index.html", "js/main.js"]);
    assert.equal(manifest.files[1]?.h, createHash("sha256").update("<p>hi</p>").digest("hex"));
    assert.equal(bundle.files, 3);
    assert.equal(bundle.bytes, 3 + 9 + 1);
    assert.match(bundle.hash, /^[a-f0-9]{32}$/);
    assert.equal((await packBundle(dir)).hash, bundle.hash);
  });

  it("packs files of any type, with or without an extension", async (t) => {
    const files = { "index.html": "", "LICENSE": "MIT", "models/ship.glb": "glTF", "models/ship.bin": "0", "sfx/hit.m4a": "a", "fonts/a.woff": "w", "main.js.map": "{}", "notes.md": "#" };
    const bundle = await packBundle(await folder(t, files));
    assert.equal(bundle.files, Object.keys(files).length);
  });

  it("changes the hash when any file changes", async (t) => {
    const a = await packBundle(await folder(t, { "index.html": "a" }));
    const b = await packBundle(await folder(t, { "index.html": "b" }));
    assert.notEqual(a.hash, b.hash);
  });

  it("refuses bundles the server would refuse", async (t) => {
    await assert.rejects(packBundle(await folder(t, { "main.js": "1" })), /no index\.html/);
    await assert.rejects(packBundle(await folder(t, { "index.html": "", "wordbomb.js": "x" })), /Word Bomb runtime/);
    await assert.rejects(packBundle(await folder(t, { "index.html": "", "game/wordbomb.js": "x" })), /game\/wordbomb\.js: wordbomb\.js is the Word Bomb runtime/);
    assert.equal((await packBundle(await folder(t, { "index.html": "", "wordbomb.json": "{}", "my-wordbomb.js": "1" }))).files, 3);
    await assert.rejects(packBundle(await folder(t, { "index.html": "", "my file.js": "x" })), /paths are letters/);
    await assert.rejects(packBundle(join(tmpdir(), "wb-bundle-missing-folder")), /could not read/);
  });

  it("publishes again when the watched folder changes and announces the new hash", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"] });
    const net = new FakeNet(t);
    const session = fakeSession();
    const link = new AppLink({ mark: () => 0, session, failed: (e) => assert.fail(String(e)) });
    const hashes = ["a".repeat(32), "b".repeat(32)];
    let changed: () => void = () => {};
    let stopped = false;
    const games = new HostedGames({
      link,
      failed: (e) => assert.fail(String(e)),
      publish: async () => hashes.shift() ?? "b".repeat(32),
      watch: (_dir, fn) => {
        changed = fn;
        return () => { stopped = true; };
      },
    });
    games.define({ client: "client", watch: true }, () => {});
    net.open();
    await new Promise((resolve) => setImmediate(resolve));
    changed();
    await new Promise((resolve) => setImmediate(resolve));
    changed();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(net.frames("hello"), [{ client: "a".repeat(32), resume: true }, { client: "b".repeat(32), resume: true }]);
    link.close();
    assert.equal(stopped, true);
  });

  it("keeps watching a client folder that's deleted and made again", async (t) => {
    const root = await mkdtemp(join(tmpdir(), "wb-watch-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const dir = join(root, "client");
    let changes = 0;
    const failures: unknown[] = [];
    const stop = watchBundle(dir, () => changes++, (e) => failures.push(e));
    t.after(stop);
    await mkdir(dir);
    await writeFile(join(dir, "index.html"), "a");
    await until(() => changes > 0);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const gone = changes;
    await mkdir(dir);
    await writeFile(join(dir, "index.html"), "b");
    await until(() => changes > gone);
    const back = changes;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await writeFile(join(dir, "main.js"), "1");
    await until(() => changes > back);
    assert.deepEqual(failures, []);
  });

  it("refuses a file list the server's 64 KB manifest cap would refuse", async (t) => {
    const files: Record<string, string> = { "index.html": "" };
    for (let i = 0; i < 299; i++) files[`${"d".repeat(120)}/${"f".repeat(30)}${i}.txt`] = "";
    await assert.rejects(packBundle(await folder(t, files)), /file list is \d+ bytes, the limit is 65536/);
  });

  it("uploads only what the server doesn't have, and waits out the hourly upload limit", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const dir = await folder(t, { "index.html": "v0" });
    const calls: string[] = [];
    let has = false;
    let refuse = false;
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      calls.push(String(init.method));
      if (init.method === "HEAD") return new Response(null, { status: has ? 200 : 404 });
      if (refuse) return new Response(JSON.stringify({ ok: false, error: "at most 60 uploads an hour" }), { status: 429 });
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });
    const publish = bundlePublisher(fakeSession());
    const first = await publish(dir);
    assert.deepEqual(calls, ["HEAD", "PUT"]);
    has = true;
    assert.equal(await publish(dir), first);
    assert.deepEqual(calls, ["HEAD", "PUT", "HEAD"], "every publish checks again, since the server keeps only its newest bundles");
    await writeFile(join(dir, "index.html"), "v1");
    await publish(dir);
    assert.deepEqual(calls.slice(3), ["HEAD"], "a bundle the server already has isn't uploaded");
    has = false;
    refuse = true;
    await writeFile(join(dir, "index.html"), "v2");
    await assert.rejects(publish(dir), (e: unknown) => e instanceof WordBombError && e.code === "RATE_LIMITED" && e.retryAfterMs === 300_000);
    await writeFile(join(dir, "index.html"), "v3");
    calls.length = 0;
    await assert.rejects(publish(dir), { code: "RATE_LIMITED" });
    assert.deepEqual(calls, ["HEAD"], "no upload while the server said to wait");
    refuse = false;
    t.mock.timers.tick(300_000);
    await publish(dir);
    assert.deepEqual(calls.slice(1), ["HEAD", "PUT"]);
    for (let i = 0; i < 58; i++) {
      await writeFile(join(dir, "index.html"), `w${i}`);
      await publish(dir);
    }
    calls.length = 0;
    await writeFile(join(dir, "index.html"), "over");
    await assert.rejects(publish(dir), (e: unknown) => e instanceof WordBombError && e.code === "RATE_LIMITED" && (e.retryAfterMs ?? 0) > 0);
    assert.deepEqual(calls, ["HEAD"], "the 61st upload in an hour waits without being sent");
  });
});
