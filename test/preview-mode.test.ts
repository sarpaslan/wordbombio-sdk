import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Duplex } from "node:stream";
import { after, before, describe, it } from "node:test";
import { createContext, runInContext } from "node:vm";
import { previewRuntime, startPreview, type Preview } from "../src/preview.js";
import { PageSocket } from "../src/socket.js";
import { move } from "./files.js";
import { joinWorld } from "../src/world/index.js";

type Message = Record<string, any>;

const MODE = `
export const def = {
  avatars: true,
  options: {
    goal: { type: "number", label: "Goal", default: 3, min: 1, max: 9 },
    table: { type: "choice", label: "Table", choices: ["any", { value: "pairs", seats: { min: 2, max: 2 } }], default: "any" },
  },
};
export default (game, query) => {
  game.state = game.resumed ? { ...game.state, resumed: true } : { taps: 0, level: query.get("level"), seen: [] };
  game.on("join", ({ player }) => {
    game.view(player.sid).card = "for " + player.name;
    game.state.seen.push(player.userId + ":" + player.sid);
  });
  game.on("leave", ({ player }) => game.state.seen.push("-" + player.sid));
  game.on("input", ({ player, name, data }) => {
    if (name === "tap") game.state.taps++;
    if (name === "whisper") game.emit("psst", data, { to: player.sid });
    if (name === "win") game.end({ ranking: [player.sid], scores: { [player.sid]: game.state.taps } });
  });
  game.on("submit", ({ word, valid, categories }) => {
    game.state.word = { word, valid, categories };
  });
};
`;

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

class Tab {
  readonly heard: Message[] = [];
  bytes: (data: ArrayBuffer) => void = () => {};
  private constructor(readonly socket: WebSocket) {}

  static async open(preview: Preview, search: string, token = "", first = "room"): Promise<Tab> {
    const socket = new WebSocket(`${preview.url.replace("http", "ws")}_preview/room?${search}`);
    const tab = new Tab(socket);
    socket.binaryType = "arraybuffer";
    socket.onmessage = (e) => {
      if (typeof e.data === "string") tab.heard.push(JSON.parse(e.data));
      else tab.bytes(e.data);
    };
    await new Promise((resolve) => (socket.onopen = resolve));
    socket.send(JSON.stringify({ t: "tab", tab: token }));
    await tab.sees(first, () => true);
    return tab;
  }

  get sid(): string {
    return this.last("init").sid;
  }

  last(t: string): Message {
    return this.heard.filter((m) => m.t === t).at(-1) ?? {};
  }

  say(t: string, more: Message = {}): void {
    this.socket.send(JSON.stringify({ t, ...more }));
  }

  close(): void {
    this.socket.close();
  }

  async sees(t: string, fits: (m: Message) => unknown): Promise<Message> {
    for (let i = 0; i < 1500; i++) {
      const last = this.last(t);
      if (last.t && fits(last)) return last;
      await settle(10);
    }
    throw new Error(`no such ${t}: ${JSON.stringify(this.last(t))}`);
  }
}

describe("preview --mode", () => {
  let dir = "";
  let preview: Preview;
  const file = (name: string) => join(dir, name);

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "wb-preview-mode-"));
    await mkdir(file("client/story"), { recursive: true });
    await writeFile(file("client/index.html"), "<!doctype html><html><head></head><body></body></html>");
    await writeFile(file("mode.mjs"), MODE);
    await mkdir(file("built"));
    await writeFile(file("en.txt"), "apple\tfoods,fruit\nbanana\n");
    preview = await startPreview({ dir: file("client"), port: 0, mode: file("mode.mjs"), words: { "en-US": file("en.txt") }, seats: "1-3", watched: [file("client/story")], built: file("built") });
  });

  after(async () => {
    await preview.close();
    await rm(dir, { recursive: true, force: true });
  });

  it("runs the handler for the tabs of an address, each a player of its own", async () => {
    const a = await Tab.open(preview, "room=own&level=7");
    const b = await Tab.open(preview, "room=own");
    const other = await Tab.open(preview, "room=other&level=2");
    a.say("in", { n: "tap" });
    b.say("in", { n: "whisper", d: { text: " hi " } });
    assert.deepEqual((await a.sees("state", (m) => m.v.taps === 1)).v.level, "7");
    assert.deepEqual((await b.sees("event", () => true)).d, { text: "hi" });
    assert.equal((await b.sees("view", () => true)).v.card, "for Ay\u015fe");
    assert.equal(a.last("event").t, undefined);
    assert.deepEqual((await a.sees("players", (m) => m.players.every((p: Message) => p.look))).players.map((p: Message) => p.name), ["You", "Ay\u015fe"]);
    assert.equal((await other.sees("state", () => true)).v.level, "2");
    assert.equal(other.last("state").v.taps, 0);
  });

  it("makes the first tab of a room its host, and the next one when that tab goes", async () => {
    const a = await Tab.open(preview, "room=hosts");
    const b = await Tab.open(preview, "room=hosts");
    assert.equal((await b.sees("room", (m) => m.started && m.seated === 2)).leader, a.sid);
    a.close();
    await b.sees("room", (m) => m.leader === b.sid);
    b.say("stop");
    assert.equal((await b.sees("room", (m) => !m.started)).result, "aborted");
  });

  it("gives every room name its own room, whatever it holds", async () => {
    const tabs = await Promise.all(["scene:zombie", "scene:dragon", "scene-zombie", encodeURIComponent("oda ğ ".repeat(20)), "scene:zombie"].map((name) => Tab.open(preview, `room=${name}`)));
    tabs[0]?.say("in", { n: "tap" });
    const [first, second, third, long, again] = tabs;
    assert.ok(first && second && third && long && again);
    await again.sees("state", (m) => m.v.taps === 1);
    for (const other of [second, third, long]) assert.equal((await other.sees("state", () => true)).v.taps, 0);
  });

  it("seats players up to the limit, and one who comes back is the same user with a new session", async () => {
    const tabs = [await Tab.open(preview, "room=seats"), await Tab.open(preview, "room=seats"), await Tab.open(preview, "room=seats")];
    const watcher = await Tab.open(preview, "room=seats");
    const spectating = (tab: Tab) => tab.last("players").players.find((p: Message) => p.sid === tab.sid).spectating;
    assert.deepEqual([...tabs, watcher].map(spectating), [false, false, false, true]);
    tabs[1]?.close();
    await watcher.sees("players", (m) => m.players.length === 3);
    const back = await Tab.open(preview, "room=seats");
    const seen: string[] = (await back.sees("state", (m) => m.v.seen.includes("u2:s5"))).v.seen;
    assert.deepEqual(seen.filter((s) => s.startsWith("u2") || s.startsWith("-")), ["u2:s2", "-s2", "u2:s5"]);
    assert.equal(spectating(back), false);
  });

  it("takes a tab as a spectator from its address, until it asks for a seat", async () => {
    const watcher = await Tab.open(preview, "room=watch&spectate");
    const spectating = (m: Message) => m.players.find((p: Message) => p.sid === watcher.sid).spectating;
    assert.equal(watcher.last("room").started, false);
    assert.equal(spectating(watcher.last("players")), true);
    const a = await Tab.open(preview, "room=watch");
    await watcher.sees("room", (m) => m.started);
    a.say("stop");
    await a.sees("room", (m) => !m.started);
    a.say("start");
    await watcher.sees("room", (m) => m.started);
    assert.equal(spectating(watcher.last("players")), true);
    watcher.say("watch", { on: false });
    await watcher.sees("players", (m) => !spectating(m));
  });

  it("tells the page when a room would refuse the client, and when it's fine again", async () => {
    const a = await Tab.open(preview, "room=refused");
    await mkdir(file("client/tiles"));
    await Promise.all(Array.from({ length: 310 }, (_, i) => writeFile(file(`client/tiles/t${i}.txt`), "x")));
    const { refusal } = await a.sees("room", (m) => m.refusal);
    assert.match(refusal, /\d{3} files in .*limit is 300\. Most are in tiles \(\d+\)/);
    const { tab } = await a.sees("reload", () => true);
    a.close();
    const again = await Tab.open(preview, "room=refused", tab);
    assert.match((await again.sees("room", (m) => m.refusal.includes("tiles (310)"))).refusal, /311 files|312 files/);
    await rm(file("client/tiles"), { recursive: true });
    await again.sees("room", (m) => m.refusal === "");
  });

  it("starts the mode again with a package that was built again", async () => {
    const a = await Tab.open(preview, "room=built");
    a.say("in", { n: "tap" });
    await a.sees("state", (m) => m.v.taps === 1);
    await writeFile(file("built/previewapp.js"), "1");
    const { tab } = await a.sees("reload", () => true);
    a.close();
    const again = await Tab.open(preview, "room=built", tab);
    assert.equal((await again.sees("state", (m) => m.v.resumed)).v.taps, 1);
  });

  it("judges words by the list, with their categories", async () => {
    const a = await Tab.open(preview, "room=words");
    a.say("submit", { w: "Appl\u00e9" });
    assert.deepEqual(await a.sees("verdict", () => true), { t: "verdict", typed: "Appl\u00e9", word: "APPLE", valid: true, categories: ["foods", "fruit"] });
    await a.sees("state", (m) => m.v.word?.valid);
    assert.deepEqual(a.last("state").v.word, { word: "APPLE", valid: true, categories: ["foods", "fruit"] });
    a.say("submit", { w: "zzz" });
    assert.equal((await a.sees("state", (m) => m.v.word.word === "ZZZ")).v.word.valid, false);
  });

  it("shows the result of a match, takes options between matches and starts the next one", async () => {
    const a = await Tab.open(preview, "room=match");
    a.say("options", { o: { goal: 5 } });
    assert.match((await a.sees("note", () => true)).text, /only between matches/);
    a.say("in", { n: "tap" });
    a.say("in", { n: "win" });
    const { result } = await a.sees("room", (m) => !m.started);
    assert.deepEqual(result.ranking, [{ sid: a.sid, name: "You", score: 1 }]);
    a.say("options", { o: { goal: 50 } });
    assert.match((await a.sees("note", (m) => /goal/.test(m.text))).text, /1 to 9/);
    a.say("options", { o: { goal: 5, table: "pairs" } });
    assert.deepEqual((await a.sees("options", () => true)).options, { goal: 5, table: "pairs" });
    a.say("start");
    assert.match((await a.sees("note", (m) => /at least/.test(m.text))).text, /at least 2 players/);
    const b = await Tab.open(preview, "room=match");
    b.say("start");
    assert.equal((await b.sees("room", (m) => m.started)).max, 2);
    b.say("stop");
    assert.equal((await a.sees("room", (m) => !m.started)).result, "aborted");
  });

  it("restarts the handler when its file is saved, with the room resumed", async () => {
    const a = await Tab.open(preview, "room=save");
    a.say("in", { n: "tap" });
    await a.sees("state", (m) => m.v.taps === 1);
    await writeFile(file("mode.mjs"), `${MODE}\n`);
    await a.sees("down", () => true);
    assert.equal((await a.sees("state", (m) => m.v.resumed)).v.taps, 1);
    a.say("in", { n: "tap" });
    await a.sees("state", (m) => m.v.taps === 2);
  });

  it("reloads the tabs when the client is saved, and each keeps its seat", async () => {
    const a = await Tab.open(preview, "room=reload");
    await a.sees("state", (m) => m.v.seen.length);
    await writeFile(file("client/more.js"), "export {};");
    await a.sees("reload", () => true);
    a.close();
    const again = await Tab.open(preview, "room=reload", a.last("reload").tab);
    assert.equal(again.sid, a.sid);
    assert.deepEqual(again.last("init").state.seen, [`u1:${a.sid}`]);
  });

  it("hears saves after a build deleted, remade or swapped folders, also next to a busy log", async (t) => {
    t.mock.method(console, "error", () => {});
    const write = async (files: Record<string, string>) => {
      for (const [path, text] of Object.entries(files)) {
        await mkdir(dirname(file(path)), { recursive: true });
        await writeFile(file(path), text);
      }
    };
    const drop = (path: string) => rm(file(path), { recursive: true, force: true, maxRetries: 5 });
    const mode = (run: number) => `import { rule } from "./rules.mjs"; export default (game) => { game.state = { run: ${run}, rule, starts: (game.resumed ? game.state.starts : 0) + 1 }; };`;
    await write({ "dist/index.html": "1", "dist/levels/one.txt": "1", "app/mode.mjs": mode(1), "app/rules.mjs": "export const rule = 1;" });
    const at = await startPreview({ dir: file("dist"), port: 0, mode: file("app/mode.mjs"), watched: [file("dist/levels")] });
    let log: ReturnType<typeof setInterval> | undefined;
    try {
      const a = await Tab.open(at, "");
      const count = (type: string) => a.heard.filter((m) => m.t === type).length;
      let reloads = 0;
      const reloaded = async () => {
        for (let i = 0; i < 500 && count("reload") === reloads; i++) await settle(10);
        assert.ok(count("reload") > reloads, "the pages never reloaded");
        await settle(400);
        reloads = count("reload");
      };
      for (const path of ["app/mode.mjs", "dist/index.html", "dist"]) await drop(path);
      await settle(700);
      assert.deepEqual([count("reload"), count("down")], [0, 0], "something started without its file");
      await write({ "dist/index.html": "2", "dist/levels/one.txt": "1" });
      await reloaded();
      await write({ "dist/index.html": "3" });
      await reloaded();
      log = setInterval(() => appendFileSync(file("app/log.txt"), "."), 10);
      await write({ "app/mode.mjs": mode(2) });
      const { starts } = (await a.sees("state", (m) => m.v.run === 2)).v;
      clearInterval(log);
      await move(file("dist"), file("old"));
      await write({ "dist/main.js": "", "dist/levels/one.txt": "2" });
      await a.sees("state", (m) => m.v.starts > starts);
      assert.equal(count("reload"), reloads, "the pages reloaded without a page");
      await move(file("old/index.html"), file("dist/index.html"));
      await reloaded();
      await drop("old");
      await move(file("app"), file("old"));
      await write({ "app/rules.mjs": "export const rule = 2;" });
      await settle(900);
      await move(file("old/mode.mjs"), file("app/mode.mjs"));
      await a.sees("state", (m) => m.v.rule === 2);
      await drop("app/rules.mjs");
      await a.sees("down", (m) => m.why.includes("isn't running"));
      await write({ "app/rules.mjs": "export const rule = 3;" });
      await a.sees("state", (m) => m.v.rule === 3);
    } finally {
      clearInterval(log);
      await at.close();
    }
  });

  it("restarts the handler for a watched folder, and a tab that reloads meanwhile finds the room again", async () => {
    const a = await Tab.open(preview, "room=story");
    await a.sees("state", (m) => m.v.seen.length);
    await writeFile(file("client/story/one.txt"), "Once");
    await a.sees("reload", () => true);
    a.close();
    const again = await Tab.open(preview, "room=story", a.last("reload").tab);
    assert.equal(again.sid, a.sid);
    assert.equal(again.last("room").started, true);
    if (!again.last("init").state.resumed) await again.sees("state", (m) => m.v.resumed);
  });

  it("starts over after a start that failed, with the same seats, and gives open tabs the options of a new save", async () => {
    const shared = (more = "") => `export const def = { avatars: true, options: { ${more} } };`;
    const mode = (top: string) => `import { def } from "./client/def.mjs"; export { def }; export default (game) => { ${top} if (!game.resumed) game.state = { fresh: true }; };`;
    await writeFile(file("client/def.mjs"), shared());
    await writeFile(file("fix.mjs"), "export default {{");
    const client = process.platform === "win32" ? file("client").replace(/^./, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())) : file("client");
    const fixing = await startPreview({ dir: client, port: 0, mode: file("fix.mjs") });
    try {
      const a = await Tab.open(fixing, "", "", "down");
      await writeFile(file("fix.mjs"), mode("game.missing.x;"));
      const { tab } = await a.sees("reload", () => true);
      a.close();
      const again = await Tab.open(fixing, "", tab);
      assert.equal(again.sid, "s1");
      await writeFile(file("fix.mjs"), mode(""));
      await again.sees("state", (m) => m.v.fresh);
      await again.sees("players", (m) => m.players[0].look);
      await writeFile(file("client/def.mjs"), shared('speed: { type: "number", label: "Speed", default: 2, min: 1, max: 3 }'));
      assert.deepEqual((await again.sees("options", () => true)).options, { speed: 2 });
    } finally {
      await fixing.close();
    }
  });

  it("never hands a page what was on its way to the page it reloaded from", async () => {
    await writeFile(file("busy.mjs"), "export default (game) => { game.every(50, () => { game.state.n = (game.state.n ?? 0) + 1; }); };");
    const slow = await startPreview({ dir: file("client"), port: 0, mode: file("busy.mjs"), lag: 1000 });
    try {
      const a = await Tab.open(slow, "");
      await a.sees("state", (m) => m.v.n > 2);
      await writeFile(file("client/busy.js"), "export {};");
      const { tab } = await a.sees("reload", () => true);
      a.close();
      const again = await Tab.open(slow, "", tab);
      assert.equal(again.heard[0]?.t, "init");
      assert.equal(again.sid, a.sid);
    } finally {
      await slow.close();
    }
  });

  it("brings a page and a process with different worlds together, once, without watching", async () => {
    await writeFile(file("def.mjs"), "export default 1;");
    await writeFile(file("still.mjs"), `import "./def.mjs";${MODE}`);
    const still = await startPreview({ dir: file("client"), port: 0, mode: file("still.mjs"), watch: false });
    try {
      const a = await Tab.open(still, "");
      a.say("in", { n: "tap" });
      await a.sees("state", (m) => m.v.taps === 1);
      a.say("stale");
      const { tab } = await a.sees("reload", () => true);
      a.close();
      const again = await Tab.open(still, "", tab);
      assert.equal(again.sid, a.sid);
      for (let i = 0; i < 3; i++) again.say("stale");
      again.say("in", { n: "tap" });
      await again.sees("state", (m) => m.v.taps === 2);
      assert.equal(again.last("reload").t, undefined, "a page that's new enough never reloads again");
      await writeFile(file("def.mjs"), "export default 22;");
      again.say("stale");
      again.say("stale");
      assert.equal((await again.sees("state", (m) => m.v.resumed)).v.taps, 2);
      assert.equal(again.heard.filter((m) => m.t === "down").length, 1);
      again.say("stale");
      await again.sees("reload", () => true);
      again.say("stale");
      await settle(300);
      assert.equal(again.heard.filter((m) => m.t === "reload").length, 1);
      assert.equal(again.heard.filter((m) => m.t === "down").length, 1);
      again.close();
    } finally {
      await still.close();
    }
  });

  it("runs a mode's world with players who wander, and keeps late tabs out when late join is off", async () => {
    const step = "(me, input, w) => { me.x += input.move.x * 5 * w.dt; me.z += input.move.y * 5 * w.dt; }";
    await writeFile(
      file("world.mjs"),
      `export const def = { lateJoin: false, world: { input: { move: "stick" }, kinds: { runner: { step: ${step} } } } };
      export default (game) => { game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid })); };`,
    );
    const around = await startPreview({ dir: file("client"), port: 0, mode: file("world.mjs"), players: 2 });
    try {
      const a = await Tab.open(around, "");
      const def = { input: { move: "stick" as const }, kinds: { runner: { step: runInContext(step, createContext({})) } } };
      const world = joinWorld(def, { now: () => performance.now(), send: (data) => (a.socket.send(data), true), me: () => a.sid, limits: () => ({ frames: 30, bytes: 128 }) });
      a.bytes = (data) => world.receive(new Uint8Array(data));
      const far = () => Math.max(0, ...world.entities.filter((e) => e.owner === "s2").map((e) => Math.hypot(e.x, e.z)));
      for (let i = 0; i < 300 && far() < 1; i++) {
        world.update();
        await settle(10);
      }
      assert.deepEqual(world.entities.map((e) => e.owner).sort(), ["s1", "s2"]);
      assert.ok(far() >= 1);
      world.dispose();
      const late = await Tab.open(around, "");
      assert.equal(late.last("players").players.at(-1).spectating, true);
      late.say("stop");
      await late.sees("room", (m) => !m.started);
      late.say("start");
      await late.sees("players", (m) => !m.players.at(-1).spectating);
    } finally {
      await around.close();
    }
  });

  it("runs one shared game for every room, with its own people in each and rooms full of simulated players", async () => {
    await writeFile(
      file("shared.mjs"),
      `export const def = { shared: true, avatars: true, options: { goal: { type: "number", label: "Goal", default: 3, min: 1, max: 9 } } };
      export default (game, query) => {
        game.state = { level: query.get("level"), people: 0 };
        const count = () => { game.state.people = game.players.size; };
        game.on("join", ({ player }) => { game.view(player.sid).room = player.room; count(); });
        game.on("leave", count);
        game.on("input", ({ player, data }) => game.emit("hi", player.name, { to: data }));
      };`,
    );
    const around = await startPreview({ dir: file("client"), port: 0, mode: file("shared.mjs"), players: 2, rooms: 3 });
    try {
      const a = await Tab.open(around, "room=a&level=4");
      await a.sees("state", (m) => m.v.people === 8);
      const b = await Tab.open(around, "room=b&players=5");
      const twice = await Tab.open(around, "room=b&user=1&players=9");
      await a.sees("state", (m) => m.v.people === 14 && m.v.level === "4");
      assert.equal((await b.sees("view", (m) => m.v.room)).v.room, "b");
      const all = [...a.last("players").players, ...b.last("players").players];
      assert.equal(new Set(all.map((p) => p.sid)).size, all.length, "no session is in two rooms");
      assert.deepEqual(a.last("players").players.length, 2);
      const mine = (tab: Tab) => tab.last("players").players.find((p: Message) => p.sid === tab.sid);
      assert.equal(mine(twice).id, "u1");
      a.say("in", { n: "hi", d: [b.sid, twice.sid] });
      assert.equal((await b.sees("event", (m) => m.n === "hi")).d, mine(a).name);
      await twice.sees("event", (m) => m.n === "hi");
      a.say("stop");
      await b.sees("state", (m) => m.v.people === 12);
      a.say("start");
      await b.sees("state", (m) => m.v.people === 14);
      a.close();
      await b.sees("state", (m) => m.v.people === 12);
      b.say("restart");
      await b.sees("state", (m) => m.v.people === 12 && m.v.level !== "4");
    } finally {
      await around.close();
    }
  });

  it("starts a mode that stopped again when its file is saved, or a page opens, with --no-watch too", async (t) => {
    t.mock.method(console, "error", () => {});
    const code = (n: number) => `export default (game) => { game.state = { n: ${n} }; game.on("input", () => process.exit(3)); };`;
    await writeFile(file("frail.mjs"), code(1));
    const at = await startPreview({ dir: file("client"), port: 0, mode: file("frail.mjs"), watch: false });
    try {
      const a = await Tab.open(at, "");
      await a.sees("state", (m) => m.v.n === 1);
      await writeFile(file("frail.mjs"), code(2));
      await settle(1500);
      assert.equal(a.last("state").v.n, 1, "a save changes nothing while the mode runs");
      a.say("in", { n: "die" });
      await a.sees("state", (m) => m.v.n === 2);
      a.say("in", { n: "die" });
      for (let i = 0; i < 300 && a.heard.filter((m) => m.t === "down").length < 2; i++) await settle(10);
      const b = await Tab.open(at, "");
      await b.sees("state", (m) => m.v.n === 2);
      await writeFile(file("frail.mjs"), "export default (");
      b.say("in", { n: "die" });
      await settle(800);
      await writeFile(file("frail.mjs"), code(3));
      await b.sees("state", (m) => m.v.n === 3);
      a.close();
      b.close();
    } finally {
      await at.close();
    }
  });

  it("keeps the updates of a room that was left out of the one opened under its name right after", async (t) => {
    const errors = t.mock.method(console, "error", () => {});
    await writeFile(
      file("busy.mjs"),
      `export default (game) => {
        game.state = { phase: "title", world: null };
        game.state.party = {};
        let n = 0;
        game.on("join", ({ player }) => { game.state.party[player.sid] = { hp: 20 }; game.view(player.sid).n = 1; });
        const beat = () => { n++; for (const card of Object.values(game.state.party)) card.hp = n; for (const sid of game.players.keys()) game.view(sid).n = n; game.flush(); const until = performance.now() + 4; while (performance.now() < until); };
        game.every(5, beat);
      };`,
    );
    const at = await startPreview({ dir: file("client"), port: 0, mode: file("busy.mjs"), watch: false });
    try {
      for (let i = 0; i < 25; i++) {
        const tab = await Tab.open(at, "", "", "init");
        const { v } = await tab.sees("state", (m) => m.v?.party?.[tab.sid]);
        assert.deepEqual(Object.keys(v.party), [tab.sid]);
        assert.ok(v.party[tab.sid].hp <= 200, "the state is of the room before");
        tab.close();
      }
      assert.deepEqual(errors.mock.calls.map((c) => c.arguments), []);
    } finally {
      await at.close();
    }
  });

  it("doesn't start a mode that dies on every join over and over", async (t) => {
    t.mock.method(console, "error", () => {});
    await writeFile(file("deaths.txt"), "");
    await writeFile(
      file("doomed.mjs"),
      `import { appendFileSync } from "node:fs";
      export default (game) => { game.on("join", () => { appendFileSync(${JSON.stringify(file("deaths.txt"))}, "x"); process.exit(3); }); };`,
    );
    const at = await startPreview({ dir: file("client"), port: 0, mode: file("doomed.mjs"), watch: false });
    let over = false;
    const visit = async (slow: number): Promise<void> => {
      for (let token = ""; !over; ) {
        const socket = new WebSocket(`${at.url.replace("http", "ws")}_preview/room`);
        let next = "";
        socket.onopen = () => socket.send(JSON.stringify({ t: "tab", tab: token }));
        socket.onmessage = (e) => {
          const m = typeof e.data === "string" ? JSON.parse(e.data) : {};
          if (m.t === "reload") next = m.tab;
        };
        while (!over && !next) await settle(20);
        socket.close();
        token = next;
        await settle(slow);
      }
    };
    const visits: Promise<void>[] = [];
    try {
      visits.push(visit(0), visit(400));
      const deaths = async () => (await readFile(file("deaths.txt"), "utf8")).length;
      const died = async (n: number) => {
        for (let i = 0; i < 400 && (await deaths()) < n; i++) await settle(20);
        assert.ok((await deaths()) >= n, `${await deaths()} deaths, not ${n}`);
      };
      await died(1);
      await settle(500);
      visits.push(visit(800));
      await died(2);
      await settle(5000);
      const count = await deaths();
      assert.ok(count <= 3, `${count} deaths`);
    } finally {
      over = true;
      await Promise.all(visits);
      await at.close();
    }
  });

  it("waits a moment for a port that a closing preview still has", async () => {
    const first = await startPreview({ dir: file("client"), port: 0 });
    const port = Number(new URL(first.url).port);
    const next = startPreview({ dir: file("client"), port });
    await settle(400);
    await first.close();
    const second = await next;
    assert.equal(second.url, first.url);
    await second.close();
  });

  it("gives everybody a new session when a save makes the mode shared", async () => {
    const code = (shared: boolean) => `export const def = { shared: ${shared} }; export default (game) => { game.state = { shared: ${shared} }; };`;
    await writeFile(file("turns.mjs"), code(false));
    const around = await startPreview({ dir: file("client"), port: 0, mode: file("turns.mjs") });
    try {
      const old = [await Tab.open(around, "room=a"), await Tab.open(around, "room=b")];
      assert.equal(old[0]?.sid, old[1]?.sid, "two games of their own");
      await writeFile(file("turns.mjs"), code(true));
      await old[0]?.sees("reload", () => true);
      for (const tab of old) tab.close();
      const tabs = [await Tab.open(around, "room=a"), await Tab.open(around, "room=b"), await Tab.open(around, "room=a")];
      for (const tab of tabs) await tab.sees("state", (m) => m.v?.shared);
      assert.equal(new Set(tabs.map((tab) => tab.sid)).size, 3);
      for (const tab of tabs) tab.close();
    } finally {
      await around.close();
    }
  });

  it("warns about another step only when the client has the world file unpacked", async (t) => {
    const step = "(me, input, w) => { me.x += input.move.x * 4 * w.dt; }";
    const world = `export const world = { input: { move: "stick" }, kinds: { runner: { step: ${step} } } };`;
    await writeFile(file("runners.mjs"), `${world} export const def = { world }; export default (game) => { game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid })); };`);
    const warned = t.mock.method(console, "warn", () => {});
    for (const [name, code, count] of [["packed", "const w=1;", 0], ["plain", world, 1]] as const) {
      await mkdir(file(name));
      await writeFile(file(`${name}/index.html`), "<body></body>");
      await writeFile(file(`${name}/world.js`), code);
      const at = await startPreview({ dir: file(name), port: 0, mode: file("runners.mjs") });
      try {
        const a = await Tab.open(at, "");
        const packed = joinWorld({ input: { move: "stick" as const }, kinds: { runner: { step(m, i, w) { m.x += (i.move as { x: number }).x * 4 * w.dt; } } } }, { now: () => performance.now(), send: (data) => (a.socket.send(data), true), me: () => a.sid, limits: () => ({ frames: 30, bytes: 128 }) });
        a.bytes = (data) => packed.receive(new Uint8Array(data));
        for (let i = 0; i < 300 && !packed.mine; i++) {
          packed.update();
          await settle(10);
        }
        assert.ok(packed.mine, name);
        assert.equal(warned.mock.calls.filter((c) => /step, tick, at or limit/.test(String(c.arguments[0]))).length, count, name);
        packed.dispose();
        a.close();
      } finally {
        await at.close();
      }
    }
  });

  for (const players of [0, 3]) it(`fires leave for everybody before it closes the room, with ${players} simulated players`, async (t) => {
    const out = file(`left${players}.txt`);
    await writeFile(file("last.mjs"), `import { appendFileSync } from "node:fs"; export default (game) => { for (const p of game.players.keys()) appendFileSync(${JSON.stringify(out)}, "join" + p + " "); for (const name of ["join", "leave", "close"]) game.on(name, (e) => appendFileSync(${JSON.stringify(out)}, name + (e.player?.sid ?? "") + " ")); };`);
    const at = await startPreview({ dir: file("client"), port: 0, mode: file("last.mjs"), ...(players && { players }) });
    t.after(() => at.close());
    const a = await Tab.open(at, "");
    const b = await Tab.open(at, "");
    a.close();
    b.close();
    let said = "";
    for (let i = 0; i < 300 && !said.includes("close"); i++) {
      await settle(20);
      said = await readFile(out, "utf8").catch(() => "");
    }
    const told = said.trim().split(" ");
    assert.equal(told.pop(), "close");
    const names = (what: string) => told.filter((s) => s.startsWith(what)).map((s) => s.slice(what.length)).sort();
    assert.deepEqual(names("leave"), [...new Set(names("join"))], said);
    assert.ok(names("leave").length >= Math.max(2, players), said);
  });

  it("says once that a client has to be packed, and that a client is newer than its process", async (t) => {
    const told: string[] = [];
    for (const name of ["log", "error"] as const) t.mock.method(console, name, (...args: unknown[]) => void told.push(args.join(" ")));
    await mkdir(file("loose/src/tiles"), { recursive: true });
    await writeFile(file("loose/package.json"), JSON.stringify({ scripts: { pack: "x" } }));
    await writeFile(file("loose/src/index.html"), "<body></body>");
    await writeFile(file("loose/mode.mjs"), "export default () => {};");
    await Promise.all(Array.from({ length: 310 }, (_, i) => writeFile(file(`loose/src/tiles/t${i}.txt`), "x")));
    const at = await startPreview({ dir: file("loose/src"), port: 0, mode: file("loose/mode.mjs"), watch: false });
    t.after(() => at.close());
    const a = await Tab.open(at, "");
    for (let i = 0; i < 300 && !told.length; i++) await settle(20);
    assert.equal(a.last("room").refusal, "");
    assert.equal(told.length, 1);
    assert.match(told[0] ?? "", /"pack" script .* 311 files/);
    await fetch(at.url);
    assert.equal(told.length, 1);
    await writeFile(file("loose/src/index.html"), "<body>2</body>");
    for (let i = 0; i < 2; i++) await fetch(at.url);
    assert.equal(told.length, 2);
    assert.match(told[1] ?? "", /still runs the code from \d\d:\d\d/);
  });

  it("lets only its own pages into a room", async () => {
    const { port } = new URL(preview.url);
    const status = (headers: Record<string, string>) =>
      new Promise<number>((done) => {
        const req = request({ hostname: "127.0.0.1", port, path: "/_preview/room", agent: false, headers: { connection: "upgrade", upgrade: "websocket", "sec-websocket-key": "a", ...headers } });
        req.on("upgrade", (_res, socket) => {
          socket.destroy();
          done(101);
        });
        req.on("response", (res) => done(res.statusCode ?? 0));
        req.end();
      });
    assert.equal(await status({ origin: `http://localhost:${port}` }), 101);
    assert.equal(await status({ origin: "https://attacker.example" }), 403);
    assert.equal(await status({ host: `attacker.example:${port}` }), 403);
  });

  it("outlives a socket that asks for something else and breaks off", async () => {
    const { host, hostname, port } = new URL(preview.url);
    for (const path of ["/other", "//"]) {
      for (let i = 0; i < 10; i++) {
        const socket = connect(Number(port), hostname);
        socket.on("error", () => {});
        await new Promise<void>((done) => socket.once("connect", done));
        socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: a\r\n\r\n`);
        await settle(i % 3);
        socket.resetAndDestroy();
      }
    }
    const stranger = new WebSocket(new URL("/_preview/room", preview.url.replace("http", "ws")));
    stranger.onopen = () => stranger.send("hello?");
    await new Promise<void>((done) => (stranger.onclose = () => done()));
    assert.equal((await fetch(preview.url)).status, 200);
  });

  it("refuses options that don't go together", async () => {
    const dirOf = file("client");
    await assert.rejects(startPreview({ dir: dirOf, port: 0, mode: file("mode.mjs"), host: "scripts/type-exports.mjs" }), /only one of them/);
    await assert.rejects(startPreview({ dir: dirOf, port: 0, seats: "2-4" }), /--seats works with --mode/);
    await assert.rejects(startPreview({ dir: dirOf, port: 0, mode: file("mode.mjs"), seats: "4-2" }), /like 2-8/);
    await assert.rejects(startPreview({ dir: dirOf, port: 0, mode: file("missing.mjs") }), /doesn't exist/);
    await assert.rejects(startPreview({ dir: dirOf, port: 0, mode: file("mode.mjs"), words: { "en-US": file("missing.txt") } }), /doesn't exist/);
  });
});

describe("the page of preview --mode", () => {
  const INIT = () => ({ t: "init", sid: "s1", now: Date.now() + 5000, started: false, players: [{ sid: "s1", id: "u1", name: "You", language: "tr-TR", spectating: false, look: "" }], state: null, view: null, options: { goal: 3 } });
  const page = () => {
    const sent: unknown[] = [];
    class Socket {
      static last: Socket;
      readyState = 1;
      onopen = (): void => {};
      onclose = (): void => {};
      onmessage = (_e: { data: unknown }): void => {};
      constructor(readonly url: string) {
        Socket.last = this;
      }
      send(data: unknown): void {
        sent.push(typeof data === "string" ? JSON.parse(data) : data);
      }
    }
    const context = createContext({ console: { ...console, info() {} }, performance, queueMicrotask, setTimeout, TextEncoder, WebSocket: Socket, location: { protocol: "http:", host: "127.0.0.1:8790", search: "?room=a" } });
    context.window = context;
    runInContext(previewRuntime({ host: null, lag: 0, room: true }), context);
    const hear = (message: Message) => Socket.last.onmessage({ data: JSON.stringify(message) });
    Socket.last.onopen();
    hear(INIT());
    return { wb: context.wb, sent, hear, socket: Socket.last, context };
  };

  it("gives the client the room as wb, and unchanged parts of the state stay the same objects", async () => {
    const { wb, sent, hear } = page();
    await wb.ready;
    assert.equal(wb.me.name, "You");
    assert.equal(wb.language, "tr-TR");
    assert.equal(wb.options.goal, 3);
    assert.ok(Math.abs(wb.now() - Date.now() - 5000) < 50);
    const events: unknown[] = [];
    for (const name of ["start", "stop", "host"]) wb.on(name, (v: unknown) => events.push([name, v]));
    wb.event("boom", (data: unknown) => events.push(["boom", data]));
    hear({ t: "state", v: { board: { cells: [1, 2] }, turn: "s1" } });
    const { board } = wb.state;
    let previous: unknown;
    wb.on("state", (_next: unknown, before: unknown) => (previous = before));
    const was = wb.state;
    hear({ t: "state", v: { board: { cells: [1, 2] }, turn: "s2" } });
    assert.equal(wb.state.board, board);
    assert.equal(wb.state.turn, "s2");
    assert.equal(previous, was);
    hear({ t: "room", defs: [], started: true, result: null, seated: 1, min: 1, max: 32 });
    hear({ t: "event", n: "boom", d: { at: 1 } });
    hear({ t: "down", why: "saving" });
    assert.equal(wb.online, false);
    hear({ t: "host", online: true });
    assert.equal(JSON.stringify(events), '[["start",null],["boom",{"at":1}],["host",false],["host",true]]');
    wb.send("tap", { n: 1 });
    wb.submit(" kedi ");
    assert.deepEqual(sent, [{ t: "tab", tab: "" }, { t: "in", n: "tap", d: { n: 1 } }, { t: "submit", w: "kedi" }]);
  });

  it("leaves Space alone in a language whose words have spaces", async () => {
    const { wb, hear } = page();
    await wb.ready;
    assert.equal(wb.keys[" "], "-");
    hear({ ...INIT(), players: [{ ...INIT().players[0], language: "vi" }] });
    assert.equal(JSON.stringify(wb.keys), `{".":"'"}`);
  });

  it("shows every label in the player's language, or the nearest one it has", async () => {
    const { wb, hear, context } = page();
    await wb.ready;
    class Element {
      textContent = "";
      style = {};
      parts: unknown[] = [];
      shadowRoot?: Element;
      append(...parts: unknown[]): void {
        this.parts.push(...parts);
      }
      replaceChildren(...parts: unknown[]): void {
        this.parts = parts;
      }
      attachShadow(): Element {
        return (this.shadowRoot = new Element());
      }
      setAttribute(): void {}
      addEventListener(): void {}
      get text(): string {
        return this.textContent + this.parts.map((part) => (part instanceof Element ? part.text : part)).join(" ");
      }
    }
    const body = new Element();
    context.document = { body, createElement: () => new Element() };
    const others = { ar: "first", "en-US": "american" };
    const labels = [{ ...others, en: "english", tr: "base", "tr-TR": "own" }, { ...others, en: "english", tr: "base" }, { ...others, en: "english" }, others, { ar: "first", fr: "second" }, "plain"];
    const details = [{ label: labels[1], value: labels[2] }, { label: "late", value: false }, { label: "runs", value: 3 }];
    hear({ t: "room", defs: labels.map((label, i) => ({ k: `goal${i}`, type: "number", label })), started: false, result: { outcome: "win", ranking: [], details }, seated: 1, min: 1, max: 32 });
    const card = body.parts[0] as Element;
    assert.match(card.shadowRoot?.text ?? "", /base +english +late +Off +runs +3 +own +base +english +american +first +plain/);
  });

  it("lets the room's host stop the match from the client, after asking them", async () => {
    const { wb, sent, hear, context } = page();
    await wb.ready;
    const told: boolean[] = [];
    wb.on("canstop", (can: boolean) => told.push(can));
    await null;
    assert.equal(wb.stop(), false);
    const room = { t: "room", defs: [], started: true, leader: "s1", result: null, seated: 1, min: 1, max: 32 };
    hear(room);
    context.confirm = () => false;
    assert.equal(wb.stop(), true);
    assert.equal(sent.length, 1);
    context.confirm = () => true;
    assert.equal(wb.stop(), true);
    assert.deepEqual(sent.slice(1), [{ t: "stop" }]);
    hear({ ...room, started: false, result: "aborted" });
    assert.equal(wb.stop(), false);
    hear({ ...room, leader: "s2" });
    assert.deepEqual([wb.canStop, told], [false, [false, true, false]]);
  });

  it("keeps a burst of inputs in line, and says when it's too much", () => {
    const { wb, sent, context } = page();
    let now = 0;
    const timers: { at: number; fn: () => void }[] = [];
    const warned: string[] = [];
    context.performance = { now: () => now };
    context.console = { ...console, info() {}, warn: (text: string) => void warned.push(text) };
    context.setTimeout = (fn: () => void, ms: number) => timers.push({ at: now + ms, fn });
    const run = (ms: number) => {
      for (const end = now + ms; now < end; now++) for (const t of timers.splice(0)) if (t.at <= now) t.fn(); else timers.push(t);
    };
    const inputs = () => sent.filter((m) => (m as { t?: string }).t !== "tab").map((m) => { const { d, w } = m as { d?: number; w?: string }; return w ?? d; });
    const went = Array.from({ length: 130 }, (_, i) => (i === 70 ? wb.submit("WORD") : wb.send("ask", i)));
    assert.deepEqual([went.filter((said) => said === false).length, went.indexOf(false), went[0], went[100]], [10, 120, undefined, undefined]);
    assert.equal(inputs().length, 60);
    assert.deepEqual(warned.map((text) => text.split(" went")[0]), ['wb: wb.send("ask")', "wb: wb.submit"]);
    run(1000);
    assert.equal(inputs().length, 60);
    run(200);
    assert.deepEqual(inputs(), Array.from({ length: 120 }, (_, i) => (i === 70 ? "WORD" : i)));
    run(2000);
    sent.length = 0;
    let lost = 0;
    for (let i = 0; i < 600; i++) {
      if (wb.send("aim", i) === false) lost++;
      run(i % 3 ? 17 : 16);
    }
    assert.deepEqual([lost, inputs().length], [0, 600]);
    assert.equal(warned.length, 2);
    run(2000);
    sent.length = 0;
    for (let i = 0; i < 1440; i++) {
      if (wb.send("fast", i) === false) lost++;
      assert.equal(inputs().at(-1), i, "a steady stream never waits");
      run(7);
    }
    assert.equal(lost, 0);
    assert.equal(warned.length, 3);
  });

  it("lets a steady stream catch up after a burst", () => {
    const { wb, sent, context } = page();
    let now = 0;
    const timers: { at: number; fn: () => void }[] = [];
    context.performance = { now: () => now };
    context.console = { ...console, info() {}, warn() {} };
    context.setTimeout = (fn: () => void, ms: number) => timers.push({ at: now + ms, fn });
    const run = (ms: number) => {
      for (const end = now + ms; now < end; now++) for (const t of timers.splice(0)) if (t.at <= now) t.fn(); else timers.push(t);
    };
    for (let i = 0; i < 1200; i++) {
      if (i === 120) for (let k = 0; k < 100; k++) wb.send("drop", -1);
      wb.send("aim", i);
      if (i > 420) assert.equal((sent.at(-1) as { d: number }).d, i, "the newest goes out at once");
      run(i % 3 ? 17 : 16);
    }
  });

  it("says why the mode isn't running only until the room is there", () => {
    const { hear, context } = page();
    const shown = new Set<string>();
    const createElement = () => {
      let name = "";
      const el = { style: {}, addEventListener() {}, append() {}, setAttribute: (key: string) => shown.add((name = key)), remove: () => shown.delete(name) };
      return el;
    };
    context.document = { body: { appendChild() {} }, createElement };
    const room = { t: "room", defs: [], started: true, result: null, seated: 1, min: 1, max: 32 };
    hear(room);
    hear({ t: "down", why: "starting" });
    assert.deepEqual([...shown], ["data-wb-preview-down"]);
    hear(INIT());
    hear(room);
    assert.deepEqual([...shown], []);
  });

  it("sends at most 30 byte frames a second and hands over the ones it gets", async () => {
    const { wb, sent, socket } = page();
    await wb.ready;
    const went = Array.from({ length: 31 }, () => wb.sendBytes(new Uint8Array([1])));
    assert.deepEqual([went.filter(Boolean).length, went[30]], [30, false]);
    assert.equal(sent.length, 31);
    const got: unknown[] = [];
    wb.on("bytes", (data: ArrayBuffer) => got.push([...new Uint8Array(data)]));
    socket.onmessage({ data: new Uint8Array([7, 8]).buffer });
    assert.deepEqual(got, [[7, 8]]);
  });
});

describe("the preview's socket", () => {
  it("puts split messages together, answers pings and closes on a frame a browser never sends", () => {
    const out: Buffer[] = [];
    const stream = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        out.push(chunk);
        done();
      },
    });
    const masked = (first: number, text: string) => Buffer.concat([Buffer.from([first, 0x80 | text.length, 1, 2, 3, 4]), Buffer.from(text).map((byte, i) => byte ^ ((i & 3) + 1))]);
    const socket = PageSocket.accept({ headers: { upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" } } as never, stream, Buffer.alloc(0));
    assert.ok(socket);
    assert.match(String(out.shift()), /Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/);
    const heard: unknown[] = [];
    socket.heard = (data) => heard.push(data);
    const bytes = Buffer.concat([masked(0x01, "hel"), masked(0x89, "yo"), masked(0x80, "lo")]);
    for (const byte of bytes) stream.emit("data", Buffer.from([byte]));
    assert.deepEqual(heard, ["hello"]);
    assert.deepEqual(out.shift(), Buffer.from([0x8a, 2, ...Buffer.from("yo")]));
    socket.send("x".repeat(300));
    assert.deepEqual([...(out.shift()?.subarray(0, 4) ?? [])], [0x81, 126, 1, 44]);
    stream.emit("data", Buffer.from([0x81, 1, 65]));
    assert.equal(stream.writableEnded, true);
    assert.deepEqual(out.shift(), Buffer.from([0x88, 0]));
  });
});
