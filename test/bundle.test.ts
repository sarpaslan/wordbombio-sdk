import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { bundlePublisher, extraFiles, packBundle, sdkFiles, watchBundle } from "../src/bundle.js";
import { WordBombError } from "../src/errors.js";
import { AppLink } from "../src/link.js";
import { HostedGames } from "../src/modes.js";
import { FakeNet, fakeSession } from "./fakes.js";
import { move } from "./files.js";

async function folder(t: TestContext, files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "wb-bundle-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await Promise.all(
    Object.entries(files).map(async ([path, text]) => {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }),
  );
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

function fileIn(body: Uint8Array, path: string): string {
  let at = 4 + new DataView(body.buffer, body.byteOffset).getUint32(0);
  for (const { p, s } of manifestOf(body).files) {
    if (p === path) return new TextDecoder().decode(body.subarray(at, at + s));
    at += s;
  }
  return assert.fail(`no ${path} in the bundle`);
}

const preloads = (html: string): string[] => Array.from(html.matchAll(/<link rel="modulepreload" href="([^"]+)">/g), (m) => m[1] ?? "");

describe("client bundles", () => {
  it("ships extra files and folders under the paths given, and refuses one the client has or one under _sdk", async (t) => {
    const dir = await folder(t, { "index.html": "", "lib/x.js": "1" });
    const pkg = await folder(t, { "index.js": "a", "move.js": "b", "deep/more.js": "c", ".hidden": "d" });
    const one = join(pkg, "index.js");
    const added = await extraFiles({ "avatar-toolkit": pkg, "single.js": new URL(`file:///${one.replace(/\\/g, "/")}`) });
    assert.deepEqual(added.map((f) => f.p).sort(), ["avatar-toolkit/deep/more.js", "avatar-toolkit/index.js", "avatar-toolkit/move.js", "single.js"]);
    const bundle = await packBundle(dir, added);
    assert.deepEqual(manifestOf(bundle.body).files.map((f) => f.p), ["avatar-toolkit/deep/more.js", "avatar-toolkit/index.js", "avatar-toolkit/move.js", "index.html", "lib/x.js", "single.js"]);
    await assert.rejects(packBundle(dir, await extraFiles({ "lib/x.js": one })), /lib\/x\.js is in your client and in files/);
    await assert.rejects(extraFiles({ "_sdk/world.js": one }), /not under _sdk/);
    await assert.rejects(extraFiles({ "../up": one }), /isn't a bundle path/);
    await assert.rejects(extraFiles({ missing: join(pkg, "nope") }), /doesn't exist/);
  });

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

  it("lists every module a page will import in the page, so they load side by side", async (t) => {
    const page = '<!doctype html>\n<!-- <script type="module" src="old.js"></script> -->\n<p>Grüße</p>\n<textarea><script type="module" src="old.js"></script></textarea><i title=\'<script type="module" src="old.js"></script>\'></i>\n<link rel="modulepreload" href="js/kit.js">\n<script type="module" src="js/main.js"></script>\n<script type="module">\nimport "./js/boot.js";\n</script>\n';
    const dir = await folder(t, {
      "index.html": page,
      "js/main.js": 'import def, { a as b } from "./world.js";\nimport * as kit from "./kit.js";\nimport{x}from"../lib/deep.mjs";export*from"./world.js";\nimport data from "./data.json" with { type: "json" };\nimport gone from "./gone.js";\nimport out from "other";\nconst later = () => import("./later.js");\nexport const path = "./later.js";\n  // import "./later.js";\n/* import a from "./later.js" */\n/** @import { X } from "./later.js" */',
      "js/world.js": 'import "./main.js";\nexport default 1;',
      "js/kit.js": 'import {\n  one,\n  two,\n} from "./inner.js";',
      "js/inner.js": "",
      "js/boot.js": "",
      "js/later.js": "",
      "js/data.json": "{}",
      "lib/deep.mjs": "",
      "old.js": "",
      "sub/more.html": '<script src="../js/later.js" type=module></script><script type="module" src="two.js"></script>',
      "sub/two.js": 'export { q } from "../js/kit.js";',
      "map.html": '<script type="importmap">{"imports":{}}</script><script type="module" src="js/main.js"></script>',
      "plain.html": '<script src="js/main.js"></script>',
    });
    const { body, bytes } = await packBundle(dir, [{ p: "_sdk/world.js", data: new Uint8Array(1) }]);
    const html = fileIn(body, "index.html");
    assert.deepEqual(preloads(html), ["js/kit.js", "js/boot.js", "js/world.js", "lib/deep.mjs", "js/inner.js", "_sdk/world.js"]);
    assert.equal(html.replace(/<link rel="modulepreload" href="(?!js\/kit)[^"]+">/g, ""), page);
    assert.ok(html.indexOf("js/world.js") < html.indexOf('<script type="module" src="js/main.js">'));
    assert.deepEqual(preloads(fileIn(body, "sub/more.html")).sort(), ["../js/inner.js", "../js/kit.js"]);
    for (const p of ["map.html", "plain.html"]) assert.deepEqual(preloads(fileIn(body, p)), [], p);
    assert.equal(manifestOf(body).files.reduce((sum, f) => sum + f.s, 0), bytes);
  });

  it("leaves the links out of a page they would push over the size limit", async (t) => {
    const script = '<script type="module" src="main.js"></script>';
    const page = script + " ".repeat(4 * 1024 * 1024 - script.length);
    const { body } = await packBundle(await folder(t, { "index.html": page, "main.js": 'import "./kit.js";', "kit.js": "" }));
    assert.equal(fileIn(body, "index.html"), page);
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

  it("counts the files of a client over the limit and names its biggest folders", async (t) => {
    const files: Record<string, string> = { "index.html": "" };
    for (let i = 0; i < 200; i++) files[`img/blocks/b${i}.txt`] = "x";
    for (let i = 0; i < 120; i++) files[`sounds/s${i}.txt`] = "x";
    await assert.rejects(packBundle(await folder(t, files)), /321 files in .*limit is 300\. Most are in img\/blocks \(200\), sounds \(120\), the top folder \(1\)$/);
  });

  it("adds _sdk/wire.js and _sdk/pace.js only when a page's code names them", async (t) => {
    const wire = async () => new Uint8Array([1]);
    const names = async (files: Record<string, string>, extra: Array<{ p: string; data: Uint8Array }> = []) => (await sdkFiles(await folder(t, files), extra, null, wire)).map((f) => f.p);
    const code = 'import { createWire } from "./_sdk/wire.js";';
    assert.deepEqual(await names({ "index.html": "", "main.js": "" }), []);
    assert.deepEqual(await names({ "index.html": "", "notes.txt": code }), []);
    assert.deepEqual(await names({ "index.html": "", "lib/net.js": code }), ["_sdk/wire.js"]);
    assert.deepEqual(await names({ "index.html": "" }, [{ p: "lib/net.js", data: new TextEncoder().encode(code) }]), ["_sdk/wire.js"]);
    assert.deepEqual(await names({ "index.html": code, "_sdk/wire.js": "" }), [], "a client's own file stays");
    const more = 'import { guess } from "./_sdk/pace.js";';
    assert.deepEqual(await names({ "index.html": "", "main.js": more }), ["_sdk/pace.js"]);
    assert.deepEqual(await names({ "index.html": code, "main.js": more }), ["_sdk/wire.js", "_sdk/pace.js"]);
  });

  it("adds the world library as _sdk/world.js and refuses a client folder with its own _sdk", async (t) => {
    const world = [{ p: "_sdk/world.js", data: new TextEncoder().encode("export const joinWorld = 1;") }];
    const bundle = await packBundle(await folder(t, { "index.html": "", "main.js": "1" }), world);
    const manifest = manifestOf(bundle.body);
    assert.deepEqual(manifest.files.map((f) => f.p), ["_sdk/world.js", "index.html", "main.js"]);
    assert.equal(manifest.files[0]?.h, createHash("sha256").update("export const joinWorld = 1;").digest("hex"));
    const own = await folder(t, { "index.html": "", "_sdk/mine.js": "1" });
    await assert.rejects(packBundle(own, world), /_sdk\/mine\.js: _sdk is where the package puts its libraries/);
    assert.equal((await packBundle(own)).files, 2, "without a world _sdk is an ordinary folder");
  });

  it("uploads the world library with the client only for a mode with a world", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
    const dir = await folder(t, { "index.html": "a" });
    const bodies: Uint8Array[] = [];
    t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
      if (init.method === "HEAD") return new Response(null, { status: 404 });
      bodies.push(new Uint8Array(init.body as Uint8Array));
      return new Response(JSON.stringify({ ok: true }), { status: 201 });
    });
    let reads = 0;
    const publish = bundlePublisher(fakeSession(), async () => {
      reads++;
      return new TextEncoder().encode("world");
    });
    const plain = await publish(dir);
    const withWorld = await publish(dir, true);
    assert.notEqual(plain, withWorld);
    assert.equal(reads, 1);
    assert.deepEqual(bodies.map((body) => manifestOf(body).files.map((f) => f.p)), [["index.html"], ["_sdk/world.js", "index.html"]]);
  });

  it("ships the world library its process started with, and another client after an update of it", async (t) => {
    const dir = await folder(t, { "index.html": "a" });
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 200 }));
    let disk = "one";
    const start = () => bundlePublisher(fakeSession(), async () => new TextEncoder().encode(disk));
    const old = start();
    const before = await old(dir, true);
    disk = "two";
    assert.equal(await old(dir, true), before, "a running process keeps its half");
    const after = await start()(dir, true);
    assert.notEqual(after, before, "the pages of an updated process load the new half");
    assert.equal(await start()(dir, true), after, "a restart without a change keeps the client");
    disk = "one";
    assert.equal(await start()(dir, true), before, "going back brings the old client back");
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

  it("keeps watching a client folder that's deleted and made again, or swapped for another one", async (t) => {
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
    const made = changes;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(changes, made, "a deleted folder counts as saved");
    await mkdir(dir);
    await writeFile(join(dir, "index.html"), "b");
    await until(() => changes > made);
    const back = changes;
    await new Promise((resolve) => setTimeout(resolve, 400));
    await writeFile(join(dir, "main.js"), "1");
    await until(() => changes > back);
    const old = changes;
    await mkdir(join(root, "next"));
    await writeFile(join(root, "next", "index.html"), "c");
    await move(dir, join(root, "old"));
    await move(join(root, "next"), dir);
    await until(() => changes > old);
    const swapped = changes;
    await writeFile(join(dir, "main.js"), "2");
    await until(() => changes > swapped);
    assert.deepEqual(failures, []);
  });

  it("refuses a file list the server's 64 KB manifest cap would refuse", async (t) => {
    const files: Record<string, string> = { "index.html": "" };
    for (let i = 0; i < 299; i++) files[`${"d".repeat(120)}/${"f".repeat(30)}${i}.txt`] = "";
    await assert.rejects(packBundle(await folder(t, files)), /file list is \d+ bytes, the limit is 65536/);
  });

  it("passes a refused login on as it is instead of calling the server unreachable", async (t) => {
    const dir = await folder(t, { "index.html": "" });
    const session = fakeSession();
    const refused = new WordBombError("RATE_LIMITED", "login: too fast", 429, 2000);
    session.refresh = () => Promise.reject(refused);
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 401 }));
    await assert.rejects(bundlePublisher(session)(dir), (e) => e === refused);
    t.mock.method(globalThis, "fetch", async () => Promise.reject(new TypeError("fetch failed")));
    await assert.rejects(bundlePublisher(session)(dir), /could not reach .*: fetch failed/);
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
