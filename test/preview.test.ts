import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createContext, runInContext } from "node:vm";
import type { HostedGame } from "@wordbombio/sdk";
import { injectRuntime, previewRuntime, startPreview, type Preview } from "../src/preview.js";
import * as worldLib from "../src/world/index.js";
import * as worldPage from "../src/world/page.js";

describe("preview", () => {
  let dir = "";
  let preview: Preview;

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "wb-preview-"));
    await writeFile(join(dir, "index.html"), '<!doctype html><html><head><meta charset="utf-8"></head><body><script type="module" src="main.js"></script></body></html>');
    await writeFile(join(dir, "main.js"), "export {};");
    await writeFile(join(dir, ".secret"), "no");
    await mkdir(join(dir, "levels"));
    await writeFile(join(dir, "levels", "one.json"), "{}");
    preview = await startPreview({ dir, port: 0, host: "scripts/type-exports.mjs", lag: 120, world: async () => new TextEncoder().encode("export const joinWorld = 1;"), library: async () => new TextEncoder().encode("export const hostWorld = 1;") });
  });

  after(async () => {
    await preview.close();
    await rm(dir, { recursive: true, force: true });
  });

  const get = (path: string) => fetch(new URL(path, preview.url));

  it("serves the client folder with the stand-in runtime first in every page", async () => {
    const page = await get("/");
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type") ?? "", /text\/html/);
    assert.match(page.headers.get("content-security-policy") ?? "", /^default-src 'none'; script-src 'self' /);
    assert.match(await page.text(), /^<!doctype html><html><head><script src="\/_preview\/wb\.js"><\/script><meta/);
    assert.equal(await (await get("/main.js")).text(), "export {};");
    assert.equal((await get("/levels/one.json")).headers.get("content-type"), "application/json; charset=utf-8");
    assert.equal(await (await get("/_sdk/world.js")).text(), "export const joinWorld = 1;");
    assert.equal(await (await get("/_preview/world.js")).text(), "export const hostWorld = 1;");
    assert.equal((await get("/.secret")).status, 404);
    assert.equal((await get("/..%2fpackage.json")).status, 404);
    assert.equal((await get("/missing.js")).status, 404);
    assert.equal(injectRuntime("<p>hi</p>"), '<script src="/_preview/wb.js"></script><p>hi</p>');
    assert.equal(injectRuntime("<!DOCTYPE html><p>hi</p>"), '<!DOCTYPE html><script src="/_preview/wb.js"></script><p>hi</p>');
  });

  it("answers only to its own loopback names and port, so a rebound name can't read the folder", async () => {
    const url = new URL(preview.url);
    const status = (host: string, path = "/") =>
      new Promise<number>((done, fail) => {
        const req = request({ hostname: url.hostname, port: url.port, path, headers: { host }, agent: false }, (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        });
        req.on("error", fail);
        req.end();
      });
    for (const host of [`127.0.0.1:${url.port}`, `localhost:${url.port}`, `LOCALHOST:${url.port}`, `[::1]:${url.port}`]) assert.equal(await status(host), 200, host);
    for (const host of [`attacker.example:${url.port}`, `localhost.attacker.example:${url.port}`, "127.0.0.1", `127.0.0.1:${Number(url.port) + 1}`]) {
      assert.equal(await status(host), 403, host);
      assert.equal(await status(host, "/_preview/root/package.json"), 403, host);
    }
  });

  it("serves the host file and its scripts from the folder it runs in, and nothing else there", async () => {
    assert.equal((await get("/_preview/root/scripts/type-exports.mjs")).status, 200);
    assert.equal((await get("/_preview/root/package.json")).status, 200);
    assert.equal((await get("/_preview/root/README.md")).status, 403);
    assert.equal((await get("/_preview/root/.env")).status, 404);
    assert.equal((await get("/_preview/root/node_modules/msgpackr/package.json")).status, 404);
  });

  it("runs a stand-in wb with one player", async () => {
    const code = await (await get("/_preview/wb.js")).text();
    assert.match(code, /"host":"\/_preview\/root\/scripts\/type-exports\.mjs","lag":120/);
    const context = createContext({ console, performance, queueMicrotask, TextEncoder });
    context.window = context;
    runInContext(code, context);
    const wb = context.wb;
    const seen: string[] = [];
    wb.on("ready", () => seen.push("ready"));
    await wb.ready;
    assert.deepEqual(seen, ["ready"]);
    assert.equal(wb.me.sid, "s1");
    assert.equal(wb.me.look, "");
    assert.equal(wb.player("s1").name, "You");
    assert.equal(wb.player("s9"), null);
    let players = 0;
    const off = wb.on("players", (list: readonly unknown[]) => {
      players += list.length;
      off();
    });
    wb.on("players", () => assert.fail("removed before its first value"))();
    assert.equal(players, 0);
    await Promise.resolve();
    assert.equal(players, 1);
    assert.equal(wb.solves("APPLE", "PP"), true);
    assert.equal(wb.solves("APPLE", "AP", "ends"), false);
    assert.equal(await wb.avatar("s1"), null);
    assert.equal(wb.avatars, undefined);
    assert.equal(wb.asset, undefined);
    assert.equal(wb.focused, true);
    assert.equal(wb.chat.focus(), false);
    assert.throws(() => wb.chat.setKey("enter"), /KeyboardEvent\.code/);
    assert.throws(() => wb.alert("x".repeat(301)), /text of wb\.alert is 1 to 300 characters/);
    assert.throws(() => wb.confirm("one\ntwo"), /no control/);
    assert.equal(await wb.ask("Trade your \u{1f408}?"), null);
  });

  it("pans a sound file and cuts it short, playing or still loading", async () => {
    const param = (value: number) => ({ value, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime(to: number, at: number) { Object.assign(this, { to, at }); } });
    const nodes: { kind: string; stopped?: number; started?: boolean; gain?: { value: number; to?: number }; pan?: { value: number } }[] = [];
    const node = (kind: string, fields: object = {}) => {
      const made = { kind, connect: (to: unknown) => to, ...fields };
      nodes.push(made);
      return made;
    };
    class AudioContext {
      currentTime = 5;
      destination = {};
      createGain = () => node("gain", { gain: param(1) });
      createStereoPanner = () => node("pan", { pan: param(0) });
      createBufferSource = () => node("source", { playbackRate: param(1), start() { Object.assign(this, { started: true }); }, stop(at: number) { Object.assign(this, { stopped: at }); } });
      decodeAudioData = async () => ({ numberOfChannels: 1, duration: 3 });
    }
    const context = createContext({ console, performance, queueMicrotask, TextEncoder, URL, AudioContext, addEventListener() {}, location: { origin: "http://game.test" }, fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    context.document = { baseURI: "http://game.test/" };
    const wb = context.wb;
    const sources = () => nodes.filter((n) => n.kind === "source");
    wb.playSound("sounds/fuse.mp3", { pan: -3 });
    wb.playSound("sounds/door.mp3");
    await wb.loadSound("sounds/fuse.mp3");
    await wb.loadSound("sounds/door.mp3");
    assert.deepEqual(nodes.filter((n) => n.kind === "pan").map((n) => n.pan?.value), [-1]);
    assert.deepEqual(nodes.flatMap((n) => n.gain?.value ?? []).map((v) => v.toFixed(2)), ["1.00", "1.41", "1.00"], "a mono file is as loud on one side as in the middle");
    wb.stopSound("sounds/fuse.mp3");
    assert.deepEqual(sources().map((n) => n.stopped), [5.02, undefined], "only the named file stops");
    wb.playSound("sounds/late.mp3");
    wb.stopSound("sounds/late.mp3");
    await wb.loadSound("sounds/late.mp3");
    assert.equal(sources().length, 2, "one still loading never starts");
    assert.throws(() => wb.stopSound("fuse"), { name: "TypeError" });
    assert.throws(() => wb.playSound("sounds/door.mp3", { pan: "left" }), { name: "TypeError" });
  });

  it("plays music at the music volume until the game's own control sets a level", async () => {
    interface Wire { to: Wire | null; gain: { value: number } }
    const sources: Wire[] = [];
    const wire = () => {
      const gain = { value: 1, cancelScheduledValues() {}, setValueAtTime(v: number) { this.value = v; }, linearRampToValueAtTime(v: number) { this.value = v; } };
      const node = { to: null as Wire | null, gain, playbackRate: { value: 1 }, connect(to: Wire) { node.to = to; return to; }, disconnect() { node.to = null; }, start() {}, stop() {} };
      return node;
    };
    class AudioContext {
      currentTime = 0;
      destination = wire();
      createGain = wire;
      createBufferSource = () => {
        const node = wire();
        sources.push(node);
        return node;
      };
      decodeAudioData = async () => ({ numberOfChannels: 2, duration: 3 });
    }
    const context = createContext({
      console, performance, queueMicrotask, TextEncoder, URL, URLSearchParams, AudioContext,
      IDBFactory: class {},
      addEventListener() {},
      innerWidth: 800,
      innerHeight: 600,
      location: { origin: "http://game.test", search: "?volume=0.4&music=0&master=0.8" },
      fetch: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }),
      document: { baseURI: "http://game.test/", hasFocus: () => true, addEventListener() {}, documentElement: { style: { setProperty() {} } } },
    });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    const wb = context.wb;
    const heard = () => sources.map((source) => {
      let level = 1;
      for (let node = source.to; node; node = node.to) level *= node.gain.value;
      return Math.round(level * 1000) / 1000;
    });
    wb.playSound("sounds/door.mp3");
    wb.playLoop("music/theme.mp3", { music: true, volume: 0.5 });
    await wb.loadSound("music/theme.mp3");
    assert.deepEqual(heard(), [0.4, 0]);
    wb.playLoop("music/theme.mp3", { music: 0.5 });
    assert.deepEqual(heard(), [0.4, 0.2]);
    wb.playLoop("music/theme.mp3", { volume: 1, fade: 200 });
    assert.deepEqual(heard(), [0.4, 0.4]);
    assert.throws(() => wb.playLoop("music/theme.mp3", { music: "loud" }), { name: "TypeError" });
  });

  it("keeps a drawing loop going after an error and stops one the page cancelled", () => {
    const frames: ((now: number) => void)[] = [];
    const context = createContext({ console, performance, queueMicrotask, TextEncoder, requestAnimationFrame: (fn: (now: number) => void) => frames.push(fn), cancelAnimationFrame: (id: number) => { frames[id - 1] = () => {}; } });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    let drawn = 0;
    const last = () => frames.at(-1)?.(0);
    const id = context.requestAnimationFrame(function frame() {
      drawn++;
      if (drawn === 2) throw new Error("one bad frame");
      context.requestAnimationFrame(frame);
    });
    last();
    assert.throws(last, /one bad frame/);
    last();
    assert.equal(drawn, 3);
    assert.equal(frames.length, 4);
    context.cancelAnimationFrame(4);
    last();
    assert.equal(drawn, 3);
    assert.equal(id, 1);
  });

  it("refuses the inputs, words, bytes, buttons and picks a room refuses", async () => {
    const context = createContext({ console, performance, queueMicrotask, TextEncoder });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    const wb = context.wb;
    const refused: [string, () => unknown][] = [
      ["TypeError", () => wb.send("Bad name")],
      ["RangeError", () => wb.send("a", "x".repeat(2047))],
      ["TypeError", () => wb.send("a", { text: "one\ntwo" })],
      ["RangeError", () => wb.submit("x".repeat(65))],
      ["TypeError", () => wb.sendBytes([1])],
      ["RangeError", () => wb.sendBytes(new Uint8Array(129))],
      ["TypeError", () => wb.profile(1)],
      ["TypeError", () => wb.setButtons([{ id: "a", label: "A" }])],
      ["RangeError", () => wb.pick({ items: [] })],
      ["RangeError", () => wb.ask({ text: "Trade?", timeout: 100 })],
      ["TypeError", () => wb.setFullscreen("on")],
    ];
    for (const [name, call] of refused) assert.throws(call, { name }, String(call));
    wb.send("a", "x".repeat(2046));
    wb.submit("  ");
    wb.setButtons([{ id: "a", label: "A", icon: "A", menu: [{ id: "b", label: "B", on: true }] }]);
    assert.equal(wb.solves("\ud559\uad50", "\ud558"), true);
    assert.equal(wb.direction("ar-SA"), "rtl");
  });

  it("reads a typed word like Word Bomb's server and splits it into its tiles", async () => {
    const context = createContext({ console, performance, queueMicrotask, TextEncoder });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    const wb = context.wb;
    const read: [string, string, string][] = [
      ["en-US", " na\u00efve! ", "NAIVE"],
      ["es-ES", "coraz\u00f3n", "CORAZON"],
      ["de-DE", "stra\u00dfe", "STRASSE"],
      ["fr-FR", "aujourd\u2019hui", "AUJOURD'HUI"],
      ["tr-TR", "ka\u011f\u0131t i\u015fi", "KA\u011eIT\u0130\u015e\u0130"],
      ["ru", "\u0451\u043b\u043a\u0430", "\u0415\u041b\u041a\u0410"],
      ["sr", "\u0459\u0443\u0431\u0430\u0432", "LJUBAV"],
      ["ja", "shinkansen", "\u3057\u3093\u304b\u3093\u305b\u3093"],
      ["ja", "\uff76\uff9e\uff71", "\u304c\u3042"],
      ["ko", "\ud55c\uad6d".normalize("NFD"), "\ud55c\uad6d"],
      ["vi", "ho\u00e0", "H\u00d2A"],
      ["ar", "\u0623\u064e\u062d\u0645\u0640\u062f", "\u0627\u062d\u0645\u062f"],
      ["fa", "\u0643\u062a\u0627\u0628\u064a", "\u06a9\u062a\u0627\u0628\u06cc"],
    ];
    for (const [language, typed, word] of read) assert.equal(wb.spell(typed, language), word, language);
    const tiles: string[][] = [["B", "I\u0307"], ["\u0915\u094d\u0937", "\u092e\u093e"], ["\u0e19\u0e49\u0e33", "\u0e1b"], ["\u0643\u062a\u0627\u0628"]];
    for (const pieces of tiles) assert.deepEqual([...wb.letters(pieces.join(""))], pieces);
  });

  it("puts Word Bomb's bars and the phone's safe area in wb.safe while the page is fullscreen", async () => {
    const styles: Record<string, string> = {};
    const env: Record<string, string> = {};
    let resize = () => {};
    const context = createContext({
      console,
      performance,
      queueMicrotask,
      TextEncoder,
      URLSearchParams,
      IDBFactory: class {},
      location: { search: "?safe=17,69,0,29" },
      innerWidth: 840,
      innerHeight: 372,
      addEventListener: (name: string, fn: () => void) => {
        if (name === "resize") resize = fn;
      },
      getComputedStyle: () => ({ getPropertyValue: (name: string) => env[name] ?? "0px" }),
      document: { hasFocus: () => true, addEventListener: () => {}, documentElement: { style: { setProperty: (name: string, value: string) => (styles[name] = value) } } },
    });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0 }), context);
    const wb = context.wb;
    const variables = () => ["safe-top", "safe-right", "safe-bottom", "safe-left", "bar-top", "bar-bottom"].map((name) => styles[`--wb-${name}`]).join(" ");
    const heard: unknown[] = [];
    wb.on("safe", (safe: unknown) => heard.push(JSON.parse(JSON.stringify(safe))));
    wb.setFullscreen();
    assert.equal(wb.fullscreen, false);
    assert.equal(variables(), "0px 0px 0px 0px 0px 0px");
    await wb.ready;
    await Promise.resolve();
    assert.equal(wb.fullscreen, true);
    assert.equal(variables(), "61px 69px 58px 29px 44px 58px");
    env["--wb-preview-bottom"] = "21px";
    resize();
    resize();
    assert.equal(variables(), "61px 69px 79px 29px 44px 58px");
    wb.setFullscreen(false);
    await Promise.resolve();
    assert.equal(wb.fullscreen, false);
    assert.deepEqual(heard, [
      { top: 61, right: 69, bottom: 58, left: 29, bars: { top: 44, bottom: 58 } },
      { top: 61, right: 69, bottom: 79, left: 29, bars: { top: 44, bottom: 58 } },
      { top: 0, right: 0, bottom: 0, left: 0, bars: { top: 0, bottom: 0 } },
    ]);
    assert.equal(variables(), "0px 0px 0px 0px 0px 0px");
  });

  const def: worldLib.WorldDef = {
    input: { move: "stick" },
    kinds: { runner: { step(me, input, w) { const m = input.move; if (typeof m === "object") { me.x += m.x * 4 * w.dt; me.z += m.y * 4 * w.dt; } } } },
  };

  const sandbox = (code: string, setup: unknown) => {
    let clock = 0;
    let seq = 0;
    let seed = 1;
    const timers: { at: number; seq: number; every: number; run: () => void; live: boolean }[] = [];
    const later = (run: () => void, ms: number, every: number) => {
      const t = { at: clock + Math.max(0, ms), seq: seq++, every, run, live: true };
      timers.push(t);
      return t;
    };
    const stop = (t: { live: boolean } | undefined) => {
      if (t) t.live = false;
    };
    const advance = (ms: number) => {
      const end = clock + ms;
      for (;;) {
        const live = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at || a.seq - b.seq);
        const next = live[0];
        if (!next) break;
        clock = next.at;
        if (next.every > 0) next.at += next.every;
        else next.live = false;
        next.run();
      }
      clock = end;
    };
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };
    const context = createContext({
      console,
      performance: { now: () => clock },
      queueMicrotask,
      TextEncoder,
      Math: Object.create(Math, { random: { value: random } }),
      setTimeout: (run: () => void, ms = 0) => later(run, ms, 0),
      clearTimeout: stop,
      setInterval: (run: () => void, ms = 0) => later(run, ms, Math.max(1, ms)),
      clearInterval: stop,
    });
    context.window = context;
    const files: Record<string, unknown> = { "/_sdk/world.js": worldPage, "/_preview/world.js": worldLib };
    context.load = async (specifier: string) => files[specifier] ?? { default: setup };
    runInContext(code.replace(/\bimport\(/g, "load("), context);
    const run = (world: worldLib.ClientWorld, ms: number) => {
      for (let at = 0; at < ms; at += 16) {
        advance(16);
        world.update(clock);
      }
    };
    return { wb: context.wb, advance, run, live: () => timers.filter((t) => t.live).length };
  };

  const spawnAll = (world: worldLib.HostWorld, wb: { players: { sid: string }[] }) => wb.players.forEach((p, i) => world.spawn("runner", { owner: p.sid, x: i * 3 }));

  it("runs simulated players who join the world and wander", async () => {
    const { wb, advance, run, live } = sandbox(previewRuntime({ host: "/host.js", lag: 40, players: 3 }), spawnAll);
    await wb.ready;
    assert.equal(wb.players.map((p: { sid: string }) => p.sid).join(","), "s1,s2,s3");
    assert.equal(wb.player("s2").name, "Ay\u015fe");
    const world = await wb.world(def);
    try {
      run(world, 700);
      assert.ok(world.ready);
      assert.equal(world.entities.length, 3);
      const moved = world.entities.filter((e: worldLib.WorldEntity) => !e.mine && (Math.abs(e.x - (Number(e.owner?.slice(1)) - 1) * 3) > 0.05 || Math.abs(e.z) > 0.05));
      assert.equal(moved.length, 2);
    } finally {
      world.dispose();
    }
    advance(1000);
    assert.equal(live(), 0);
    await assert.rejects(() => startPreview({ dir, port: 0, players: 9 }), /--players/);
  });

  it("gives the host file a game that talks to the page like a process does", async () => {
    const log: unknown[] = [];
    const { wb, advance, run, live } = sandbox(previewRuntime({ host: "/host.js", lag: 40, players: 2 }), (world: worldLib.HostWorld, page: { players: { sid: string }[] }, game: HostedGame<{ round: number }, { card: string }>) => {
      spawnAll(world, page);
      assert.equal(game.world, world);
      game.on("join", ({ player }) => log.push(`join ${player.sid}`));
      game.on("start", () => {
        log.push("start");
        game.every(1000, () => { game.state.round += 1; });
      });
      game.on("input", ({ player, name, data }) => {
        log.push([name, player.name, data]);
        game.emit("opened", data);
        game.emit("secret", 1, { to: "s2" });
        assert.equal(game.emit("nobody", 1, { to: "s9" }), false);
        assert.throws(() => game.emit("Bad name"), { code: "INVALID" });
      });
      game.on("submit", ({ word, typed }) => log.push([word, typed]));
      game.state = { round: 1 };
      game.view("s1").card = "ace";
      game.view("s2").card = "two";
      game.emit("welcome");
    });
    const heard: unknown[] = [];
    wb.on("event", (name: string, data: unknown) => heard.push([name, data, wb.state?.round]));
    await wb.ready;
    const world = await wb.world(def);
    wb.event("welcome", () => heard.push("late listener"));
    wb.on("state", (next: { round: number } | null, last: { round: number } | null) => heard.push([last?.round, next?.round]));
    assert.deepEqual(log.splice(0), ["join s1", "join s2", "start"]);
    run(world, 200);
    assert.deepEqual(JSON.parse(JSON.stringify(heard.splice(0))), [[null, 1], ["welcome", null, 1], "late listener"]);
    assert.equal(wb.view.card, "ace");
    wb.send("open", { door: 3 });
    wb.submit("p\u00e2t\u00e9");
    run(world, 1000);
    assert.deepEqual(JSON.parse(JSON.stringify(log)), [["open", "You", { door: 3 }], ["PATE", "p\u00e2t\u00e9"]]);
    assert.deepEqual(JSON.parse(JSON.stringify(heard)), [["opened", { door: 3 }, 1], [1, 2]]);
    world.dispose();
    advance(1000);
    assert.equal(live(), 0);
  });

  it("keeps simulated players still with --still, and gives everyone a look with --avatars", async () => {
    const changed: string[] = [];
    const { wb, run } = sandbox(previewRuntime({ host: "/host.js", lag: 0, players: 3, still: true, avatars: true }), (world: worldLib.HostWorld, page: { players: { sid: string }[] }, game: HostedGame) => {
      spawnAll(world, page);
      game.on("change", ({ player, previous }) => changed.push(`${player.sid} ${previous.look}>${player.look}`));
    });
    await wb.ready;
    assert.equal(wb.me.look, "");
    const world = await wb.world(def);
    run(world, 8000);
    assert.deepEqual(world.entities.map((e: worldLib.WorldEntity) => [e.x, e.z]), [[0, 0], [3, 0], [6, 0]]);
    const looks = Array.from(wb.players as { look: string }[], (p) => p.look);
    assert.equal(new Set(looks).size, 3);
    assert.ok(looks.every((look) => /^[a-z0-9]+(\.[a-z0-9]+){3}$/.test(look)));
    assert.equal(wb.me, wb.players[0]);
    assert.deepEqual(changed, looks.map((look, i) => `s${i + 1} >${look}`));
    world.dispose();
  });

  it("gives the host file the page's own copy of the client's modules", async () => {
    const folder = await mkdtemp(join(process.cwd(), "preview-test-"));
    const name = basename(folder);
    try {
      await mkdir(join(folder, "client"));
      await mkdir(join(folder, "shared"));
      await writeFile(join(folder, "host.js"), 'export { default } from "./client/world.js";');
      await writeFile(join(folder, "client", "index.html"), '<!doctype html><html><head><script type="importmap">{"imports":{"kit":"./kit.js"}}</script></head></html>');
      const own = await startPreview({ dir: join(folder, "client"), port: 0, host: join(folder, "host.js"), files: { shared: join(folder, "shared"), "rules.js": join(folder, "host.js") } });
      try {
        const html = await (await fetch(own.url)).text();
        const map = /<script type="importmap">(.*?)<\/script>/.exec(html);
        assert.deepEqual(JSON.parse(map?.[1] ?? ""), {
          imports: {
            kit: "./kit.js",
            [`/_preview/root/${name}/client/`]: "/",
            [`/_preview/root/${name}/shared/`]: "/shared/",
            [`/_preview/root/${name}/host.js`]: "/rules.js",
          },
        });
      } finally {
        await own.close();
      }
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
    assert.equal(injectRuntime("<p>hi</p>", { "/a/": "/</" }), '<script src="/_preview/wb.js"></script><script type="importmap">{"imports":{"/a/":"/\\u003c/"}}</script><p>hi</p>');
    assert.equal(injectRuntime('<script type="importmap">{oops</script>', { "/a/": "/" }), '<script src="/_preview/wb.js"></script><script type="importmap">{oops</script>');
  });

  it("refuses a folder without index.html and a host file outside the folder it runs in", async () => {
    await assert.rejects(() => startPreview({ dir: join(dir, "levels"), port: 0 }), { code: "INVALID" });
    await assert.rejects(() => startPreview({ dir, port: 0, host: join(dir, "main.js") }), /outside/);
    await assert.rejects(() => startPreview({ dir, port: 0, lag: -1 }), { code: "INVALID" });
    await assert.rejects(() => startPreview({ dir, port: Number(new URL(preview.url).port) }), /--port \d+ is taken/);
    const other = createServer((_req, res) => res.end("other"));
    const open = await new Promise<boolean>((done) => {
      other.once("error", () => done(false));
      other.listen(0, "::1", () => done(true));
    });
    if (!open) return;
    const { port } = other.address() as AddressInfo;
    await assert.rejects(() => startPreview({ dir, port }), new RegExp(`--port ${port} is taken`));
    await new Promise((done) => other.close(done));
  });

  it("serves a --file that names a package's folder from node_modules, from the current folder up", async () => {
    const own = await startPreview({ dir, port: 0, files: { lib: "msgpackr", "pkg/sdk.json": "@colyseus/sdk/package.json", levels: join(dir, "levels"), gone: "no-such-package-here/x.js" } });
    try {
      const at = (path: string) => fetch(new URL(path, own.url));
      assert.equal(JSON.parse(await (await at("/lib/package.json")).text()).name, "msgpackr");
      assert.equal(JSON.parse(await (await at("/pkg/sdk.json")).text()).name, "@colyseus/sdk");
      assert.equal(await (await at("/levels/one.json")).text(), "{}");
      assert.equal((await at("/gone")).status, 404);
    } finally {
      await own.close();
    }
  });
});
