import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect, type Socket } from "node:net";
import { describe, it, type TestContext } from "node:test";
import { Activity, activityOf } from "../src/activity.js";
import { Http } from "../src/http.js";
import { Emitter } from "../src/emitter.js";
import { AppLink, type AppLinkEvents } from "../src/link.js";
import { HostedGames, type HostedGame, type ModeDef, type ModeHandler, type ModeLink } from "../src/modes.js";
import { AppBudget } from "../src/pace.js";
import { byteRecord } from "../src/roomside.js";
import { joinWorld, type WorldDef } from "../src/world/index.js";
import { FakeNet, fakeSession, LIMITS } from "./fakes.js";

type Message = Record<string, unknown>;

const RealSocket = globalThis.WebSocket;

const ACCOUNTS = [
  { id: "265196052192165888", name: "Ann", avatar: "https://cdn.discordapp.com/a.webp", look: "5.2.0.1.3.4", language: "tr-TR" },
  { id: "abcdefghijklmnopqrstuvwxyzAB", name: "Ann on Google", avatar: "", look: "1.0.0.0", language: "tr-TR" },
];

const asks: { route: string; body: unknown }[] = [];
const banned = new Set<string>();
const BOB = "300000000000000001";

class FakeHttp extends Http {
  constructor() {
    super(fakeSession());
  }

  override async post<T>(_service: "game" | "social" | "player", route: string, body: unknown = {}): Promise<T> {
    asks.push({ route, body });
    const { w, m, token, ids } = body as { w?: string; m?: string; token?: string; ids?: string[] };
    if (w === "broken") throw new Error("the dictionary is away");
    const answers: Record<string, unknown> = {
      "/apps/activity/players": ids ? { banned: ids.filter((id) => banned.has(id)) } : { accounts: token === "token-bob" ? [{ ...ACCOUNTS[0], id: BOB, name: "Bob" }] : ACCOUNTS },
      "/apps/activity/word": { rw: w?.toUpperCase(), ok: w === "bomba", fo: false, cat: ["things"] },
      "/apps/activity/chat": { m: m === "bad" ? "" : m },
    };
    return answers[route] as T;
  }
}

class DownLink extends Emitter<AppLinkEvents> implements ModeLink {
  readonly limits = null;
  readonly budget = new AppBudget();
  readonly allowed = true;
  greet(): void {}
  use(): void {}
  hello(): void {}
  async recheck(): Promise<void> {}
  now = () => Date.now();
  send = () => false;
  request = async () => ({ ok: false });

  close(): void {
    this.emit("closed", undefined);
  }
}

async function until<T>(what: string, find: () => T | undefined | null | false): Promise<T> {
  for (let left = 200; left > 0; left--) {
    const found = find();
    if (found) return found;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`never came: ${what}`);
}

class Page {
  readonly heard: (Message | string | Uint8Array)[] = [];
  closed = 0;
  readonly socket: WebSocket;

  constructor(port: number, hello: Message, t = "hello") {
    this.socket = new RealSocket(`ws://127.0.0.1:${port}/live`);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () => this.send({ t, ...hello });
    this.socket.onmessage = ({ data }) => void this.heard.push(typeof data !== "string" ? new Uint8Array(data as ArrayBuffer) : data.startsWith("{") ? JSON.parse(data) : data);
    this.socket.onclose = ({ code }) => (this.closed = code);
  }

  send(message: Message | Uint8Array): void {
    this.socket.send(message instanceof Uint8Array ? message : JSON.stringify(message));
  }

  got(t: string): Promise<Message> {
    return until(t, () => {
      const at = this.heard.findIndex((m) => typeof m === "object" && !(m instanceof Uint8Array) && m.t === t);
      return at < 0 ? null : (this.heard.splice(at, 1)[0] as Message);
    });
  }

  text(start: string): Promise<string> {
    return until(start, () => this.heard.find((m): m is string => typeof m === "string" && m.startsWith(start)));
  }
}

const MASKED = 0x80;

function frame(first: number, body: Buffer = Buffer.alloc(0)): Buffer {
  const long = body.length > 125;
  const head = Buffer.alloc(long ? 8 : 6);
  head[0] = first;
  head[1] = MASKED | (long ? 126 : body.length);
  if (long) head.writeUInt16BE(body.length, 2);
  return Buffer.concat([head, body]);
}

async function plug(t: TestContext, port: number, key = "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"): Promise<{ socket: Socket; heard: () => string; gone: () => boolean }> {
  const socket = connect(port, "127.0.0.1");
  let heard = "";
  let gone = false;
  socket.on("data", (part) => (heard += part.toString("latin1")));
  socket.on("error", () => {});
  socket.on("close", () => (gone = true));
  t.after(() => void socket.destroy());
  socket.write(`GET /live HTTP/1.1\r\nHost: a\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n${key}\r\n`);
  await until("an answer", () => heard);
  return { socket, heard: () => heard, gone: () => gone };
}

async function setup(t: TestContext, def: Partial<ModeDef>, handler: ModeHandler, link: ModeLink & { close(): void } = new DownLink()) {
  const errors: unknown[] = [];
  const failed = (e: unknown) => void errors.push(e);
  const codes: string[] = [];
  const discord = createServer((req, res) => {
    let sent = "";
    req.on("data", (part) => (sent += part));
    req.on("end", () => {
      const form = new URLSearchParams(sent);
      codes.push(form.get("code") ?? "");
      if (form.get("code") === "rest") return void res.writeHead(429, { "Retry-After": "1" }).end("{}");
      const ok = form.get("client_secret") === "secret" && form.get("code")?.startsWith("code");
      res.writeHead(ok ? 200 : 400).end(JSON.stringify(ok ? { access_token: `token-${form.get("code")?.slice(5)}` } : { error: "invalid_grant" }));
    });
  });
  await new Promise<void>((done) => discord.listen(0, "127.0.0.1", done));
  const games = new HostedGames({ link, failed, publish: async () => "a".repeat(32), watch: () => () => {} });
  games.define({ client: import.meta.dirname, syncMs: 50, ...def }, handler);
  const at = discord.address();
  const activity = new Activity({ id: "1266394578702041119", secret: "secret", port: 0 }, { games, http: new FakeHttp(), me: () => ({ id: "6198047970584635427", name: "WobCraft" }), failed, discord: `http://127.0.0.1:${typeof at === "object" && at ? at.port : 0}` });
  await until("the port", () => activity.port);
  t.after(() => {
    activity.close();
    link.close();
    discord.close();
  });
  const enter = async (code: string, caller = "") => {
    const res = await fetch(`http://127.0.0.1:${activity.port}/enter`, { method: "POST", body: JSON.stringify({ code, locale: "tr" }), headers: { "X-Activity-Caller": caller } });
    return { status: res.status, body: (await res.json()) as { key: string; token: string; seal: string; accounts: typeof ACCOUNTS; error?: string } };
  };
  const join = async (code: string, room: string, as = 0) => {
    const { body } = await enter(code);
    return new Page(activity.port, { key: body.key, room, as: body.accounts[as]?.id });
  };
  return { activity, games, errors, codes, enter, join };
}

describe("a mode as a Discord Activity", () => {
  it("checks its settings", () => {
    assert.equal(activityOf(undefined), null);
    assert.throws(() => activityOf({ id: "x", secret: "s", port: 1 }), /activity\.id/);
    assert.throws(() => activityOf({ id: "1266394578702041119", secret: "", port: 1 }), /activity\.secret/);
    assert.throws(() => activityOf({ id: "1266394578702041119", secret: "s" }), /activity\.port/);
  });

  it("signs a player in with Discord and lists every account they have", async (t) => {
    const { enter, activity } = await setup(t, {}, () => {});
    const { status, body } = await enter("code-ann");
    assert.equal(status, 200);
    assert.equal(body.token, "token-ann");
    assert.deepEqual(body.accounts, ACCOUNTS);
    assert.deepEqual(asks.at(-1), { route: "/apps/activity/players", body: { token: "token-ann", client: "1266394578702041119", locale: "tr" } });
    assert.deepEqual([(await enter("wrong")).status, (await enter("wrong")).body.error], [400, "login"]);
    const strange = new Page(activity.port, { key: "nope", room: "i-1", as: ACCOUNTS[0]?.id });
    assert.equal(await until("a refusal", () => strange.closed), 4401);
  });

  it("signs a player in over the live socket and seats whoever has one account", async (t) => {
    const { activity, codes } = await setup(t, {}, () => {});
    const page = (code: string) => new Page(activity.port, { code, room: "i-1", locale: "tr" }, "enter");
    const bob = page("code-bob");
    const { key, token, accounts } = await bob.got("entered");
    assert.deepEqual([token, (accounts as Message[]).length], ["token-bob", 1]);
    assert.equal(((await bob.got("init")).players as Message[])[0]?.id, BOB);
    const again = new Page(activity.port, { key, room: "i-1", as: BOB });
    await again.got("init");
    assert.equal(await until("the old page", () => bob.closed), 4001);
    const ann = page("code-ann");
    const entered = await ann.got("entered");
    assert.deepEqual(entered.accounts, ACCOUNTS);
    ann.send({ t: "hello", key: entered.key, room: "i-1", as: ACCOUNTS[1]?.id });
    assert.equal(((await ann.got("init")).players as Message[]).length, 2);
    const wrong = page("wrong");
    assert.equal((await wrong.got("entered")).error, "login");
    assert.equal(await until("a refusal", () => wrong.closed), 4401);
    assert.deepEqual(codes, ["code-bob", "code-ann", "wrong"]);
  });

  it("puts the players of every launch in the one shared game", async (t) => {
    const log: string[] = [];
    let runs = 0;
    let shared: HostedGame | null = null;
    const { join, errors } = await setup(t, { shared: true }, (game) => {
      runs++;
      shared = game;
      game.state = { day: 1 };
      game.on("join", ({ player }) => void log.push(`join ${player.name} ${player.userId} ${player.look} ${player.language} ${player.guest}`));
      game.on("leave", ({ player }) => void log.push(`leave ${player.name}`));
      game.on("input", ({ player, name, data }) => void log.push(`${player.name} ${name} ${JSON.stringify(data)}`));
      game.on("submit", ({ player, word, valid }) => void log.push(`${player.name} typed ${word} ${valid}`));
      game.on("bytes", ({ player, data }) => void game.sendBytes(data, { to: player.sid }));
    });
    const ann = await join("code-ann", "i-1-gc-1-2", 1);
    const bob = await join("code-bob", "i-2-gc-3-4");
    const init = await ann.got("init");
    await bob.got("init");
    assert.deepEqual([init.app, init.name, init.client], ["6198047970584635427", "WobCraft", "a".repeat(32)]);
    await until("both", () => log.length === 2);
    assert.deepEqual(log.splice(0), [`join Ann on Google ${ACCOUNTS[1]?.id} 1.0.0.0 tr-TR false`, "join Bob 300000000000000001 5.2.0.1.3.4 tr-TR false"]);
    assert.equal(runs, 1);
    const game = shared as HostedGame | null;
    assert.ok(game);
    assert.equal(game.rooms.size, 2);
    game.state.day = 2;
    assert.equal(game.emit("hi", { n: 1 }), true);
    await until("the day", () => ann.heard.some((m) => typeof m === "string" && m.includes("2")) || String((init.state as Message).f).includes("2"));
    assert.equal(await bob.text("Ehi"), 'Ehi\n{"n":1}');
    ann.send({ t: "in", n: "go", d: { x: 1 } });
    ann.send({ t: "submit", w: "bomba" });
    const verdict = await ann.got("verdict");
    assert.deepEqual(verdict, { t: "verdict", w: "bomba", rw: "BOMBA", ok: true, cat: ["things"] });
    await until("the word", () => log.length === 2);
    assert.deepEqual(log.splice(0), ['Ann on Google go {"x":1}', "Ann on Google typed BOMBA true"]);
    ann.send(new Uint8Array(200).fill(7));
    const echoed = await until("the bytes", () => ann.heard.find((m): m is Uint8Array => m instanceof Uint8Array));
    assert.equal(echoed.length, 200);
    ann.send({ t: "say", id: 4, m: "hello" });
    assert.deepEqual([await ann.got("said"), await ann.got("chat")], [{ t: "said", id: 4, r: "sent" }, { t: "chat", s: init.sid, m: "hello" }]);
    ann.send({ t: "say", id: 5, m: "bad" });
    assert.equal((await ann.got("said")).r, "refused");
    bob.send({ t: "bye" });
    await until("bob left", () => log.length === 1);
    assert.deepEqual(log, ["leave Bob"]);
    assert.equal(game.rooms.size, 1);
    assert.deepEqual(errors, []);
  });

  it("starts a match for whoever launches it and another one when a player asks", async (t) => {
    const log: string[] = [];
    let last: HostedGame | null = null;
    const { join, errors } = await setup(t, {}, (game) => {
      last = game;
      log.push(`open ${game.started}`);
      game.on("start", () => void log.push(`start ${game.match} ${game.seated.length}`));
      game.on("stop", () => void log.push("stop"));
      game.on("close", () => void log.push("close"));
    });
    const ann = await join("code-ann", "i-1");
    const { sid } = await ann.got("init");
    const game = last as HostedGame | null;
    assert.ok(game);
    game.lateJoin = false;
    await new Promise((done) => setTimeout(done, 20));
    const bob = await join("code-bob", "i-1");
    const seen = (await bob.got("init")).players as Message[];
    assert.deepEqual(seen.map((p) => [p.name, p.spectating]), [["Ann", false], ["Bob", true]]);
    assert.equal(game.players.size, 2);
    await game.end({ ranking: [String(sid)], scores: { [String(sid)]: 42 }, outcome: "win" });
    await ann.got("started");
    const over = await ann.got("started");
    assert.deepEqual(over, { t: "started", started: false, result: { ranking: [{ sid, name: "Ann", score: 42 }], outcome: "win", scores: { [String(sid)]: 42 }, details: [] } });
    ann.send({ t: "again" });
    assert.equal((await ann.got("started")).started, true);
    assert.deepEqual(log.splice(0), ["open false", "start 1 1", "stop", "start 2 2"]);
    ann.send({ t: "bye" });
    bob.send({ t: "bye" });
    await until("the end", () => log.includes("close"));
    assert.deepEqual(log, ["stop", "close"]);
    assert.deepEqual(errors, []);
  });

  it("tells a player who closed the page from one whose connection broke", async (t) => {
    const log: unknown[] = [];
    const { join, errors } = await setup(t, {}, (game) => {
      game.on("leave", (e) => void log.push([e.player.name, e.lost]));
    });
    const ann = await join("code-ann", "i-1");
    const bob = await join("code-bob", "i-1");
    await bob.got("init");
    ann.send({ t: "bye" });
    await until("ann left", () => log.length === 1);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    bob.socket.close();
    for (let i = 0; i < 200 && log.length === 1; i++) {
      await new Promise((done) => setImmediate(done));
      t.mock.timers.tick(100);
    }
    assert.deepEqual(log, [["Ann", undefined], ["Bob", true]]);
    assert.deepEqual(errors, []);
  });

  it("gives a player who lost the connection the same seat and all of the state again", async (t) => {
    const log: string[] = [];
    const { activity, enter } = await setup(t, {}, (game) => {
      game.state = { score: 5 };
      game.on("join", ({ player }) => void log.push(`join ${player.sid}`));
      game.on("leave", ({ player }) => void log.push(`leave ${player.sid}`));
    });
    const { body } = await enter("code-ann");
    const hello = { key: body.key, room: "i-9", as: body.accounts[0]?.id };
    const first = new Page(activity.port, hello);
    const { sid } = await first.got("init");
    await first.text('S{"score":5}');
    first.socket.close();
    await until("the close", () => first.closed);
    const second = new Page(activity.port, hello);
    const again = await second.got("init");
    assert.equal(again.sid, sid);
    assert.deepEqual(again.state, { f: '{"score":5}', ps: [] });
    const third = new Page(activity.port, hello);
    assert.equal((await third.got("init")).sid, sid);
    assert.equal(await until("the older page closes", () => second.closed), 4001);
    assert.deepEqual(log, [`join ${sid}`]);
  });

  it("stays up when somebody sends it garbage", async (t) => {
    const { activity, enter } = await setup(t, {}, () => {});
    const bare = await plug(t, activity.port, "");
    assert.match(bare.heard(), /^HTTP\/1\.1 400/);
    bare.socket.resetAndDestroy();
    const crumbs = await plug(t, activity.port);
    const at = Date.now();
    crumbs.socket.write(Buffer.concat([frame(0x01), ...Array.from({ length: 100_000 }, () => frame(0x00))]));
    const ping = await plug(t, activity.port);
    ping.socket.write(frame(0x89, Buffer.alloc(126)));
    const long = await plug(t, activity.port);
    long.socket.write(frame(0x81, Buffer.alloc(5_000, 32)));
    const refused = await plug(t, activity.port);
    refused.socket.write(frame(0x81, Buffer.from('{"t":"hello"}')));
    refused.socket.on("end", () => refused.socket.write(Buffer.alloc(1_000_000)));
    await until("all of them are cut off", () => [crumbs, ping, long].every(({ heard }) => heard().includes("\x88")) && refused.heard().includes("\x88\x02\x11\x31"));
    assert.ok(Date.now() - at < 1_500);
    assert.equal((await enter("code-ann")).status, 200);
  });

  it("limits logins by caller, and junk doesn't count", async (t) => {
    const { activity, enter } = await setup(t, {}, () => {});
    const junk = await Promise.all(Array.from({ length: 160 }, () => fetch(`http://127.0.0.1:${activity.port}/enter`, { method: "POST", body: "{}" })));
    assert.ok(junk.every(({ status }) => status === 400));
    const spam = await Promise.all(Array.from({ length: 30 }, (_, i) => enter("wrong", `2001:db8:1:2::${i + 1}`)));
    assert.deepEqual([400, 429].map((code) => spam.filter(({ status }) => status === code).length), [20, 10]);
    const [ann, again] = [await enter("code-ann"), await enter("code-ann", "203.0.113.9")];
    assert.deepEqual([ann.status, again.status], [200, 200]);
    assert.equal(ann.body.key, again.body.key);
  });

  it("takes a token back only with the seal it gave out", async (t) => {
    const { activity, enter } = await setup(t, {}, () => {});
    const { token, seal } = (await enter("code-ann")).body;
    const back = (body: object) => fetch(`http://127.0.0.1:${activity.port}/enter`, { method: "POST", body: JSON.stringify(body) });
    const before = asks.length;
    const refused = [{ token }, { token, seal: "00" }, { token: "token-bob", seal }, { token, seal: seal.replace(/./g, "0") }];
    for (const body of refused) assert.deepEqual([(await back(body)).status, asks.length], [400, before]);
    const res = await back({ token, seal });
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { seal: string }).seal, seal);
  });

  it("leaves Discord alone while it asks to wait", async (t) => {
    const { enter, codes, errors } = await setup(t, {}, () => {});
    assert.deepEqual([(await enter("rest")).status, (await enter("code-ann")).status], [429, 429]);
    assert.deepEqual(codes, ["rest"]);
    await new Promise((done) => setTimeout(done, 1_050));
    assert.equal((await enter("code-ann")).status, 200);
    assert.deepEqual(errors, []);
  });

  it("answers one ping a second and cuts off a flood", async (t) => {
    const { activity } = await setup(t, {}, () => {});
    const calm = await plug(t, activity.port);
    const pongs = () => calm.heard().split("\x8a").length - 1;
    calm.socket.write(Buffer.concat(Array.from({ length: 900 }, () => frame(0x89))));
    await until("a pong", pongs);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(pongs(), 1);
    assert.ok(!calm.gone());
    const flood = await plug(t, activity.port);
    flood.socket.write(Buffer.concat(Array.from({ length: 5_000 }, () => frame(0x89))));
    await until("the flood is cut off", () => flood.heard().includes("\x88"));
  });

  it("puts out players who are banned while they play", async (t) => {
    const { activity, join, enter } = await setup(t, {}, () => {});
    t.after(() => banned.clear());
    const ann = await join("code-ann", "i-1", 1);
    const bob = await join("code-bob", "i-1");
    await ann.got("init");
    await bob.got("init");
    await activity.recheck();
    assert.equal(bob.closed, 0);
    const { key } = (await enter("code-bob")).body;
    banned.add(BOB);
    await activity.recheck();
    assert.equal(await until("bob is out", () => bob.closed), 4401);
    const back = new Page(activity.port, { key, room: "i-1", as: BOB });
    assert.equal(await until("the old key is refused", () => back.closed), 4401);
    assert.equal(ann.closed, 0);
    banned.add(String(ACCOUNTS[0]?.id));
    await activity.recheck();
    assert.equal(await until("ann is out with every account", () => ann.closed), 4401);
  });

  it("ends a match nobody plays any more and remembers who played", async (t) => {
    const log: string[] = [];
    let last: HostedGame | null = null;
    const { join, errors } = await setup(t, {}, (game) => {
      last = game;
      game.on("start", () => void log.push(`start ${game.seated.length}`));
      game.on("stop", () => void log.push("stop"));
    });
    const ann = await join("code-ann", "i-1");
    const { sid } = await ann.got("init");
    const game = last as HostedGame | null;
    assert.ok(game);
    game.lateJoin = false;
    await new Promise((done) => setTimeout(done, 20));
    const bob = await join("code-bob", "i-1");
    const mine = await bob.got("init");
    ann.send({ t: "bye" });
    assert.deepEqual(await bob.got("started"), { t: "started", started: false, result: null });
    bob.send({ t: "again" });
    assert.equal((await bob.got("started")).started, true);
    game.lateJoin = true;
    await new Promise((done) => setTimeout(done, 20));
    const back = await join("code-ann", "i-1");
    const own = String((await back.got("init")).sid);
    back.send({ t: "bye" });
    await until("ann left", () => game.players.size === 1);
    await game.end({ ranking: [own, String(mine.sid)] });
    const { result } = await bob.got("started");
    assert.deepEqual((result as Message).ranking, [{ sid: own, name: "Ann", score: null }, { sid: mine.sid, name: "Bob", score: null }]);
    assert.notEqual(own, sid);
    assert.deepEqual(log, ["start 1", "stop", "start 1", "stop"]);
    assert.deepEqual(errors, []);
  });

  it("cleans what players send like Word Bomb does", async (t) => {
    const log: string[] = [];
    const { join, errors } = await setup(t, {}, (game) => {
      game.on("input", ({ name, data }) => void log.push(`${name} ${JSON.stringify(data)}`));
      game.on("submit", ({ word, typed }) => void log.push(`${typed} ${word}`));
    });
    const ann = await join("code-ann", "i-1");
    await ann.got("init");
    for (const n of ["constructor-", "Go", "a\nb", "x".repeat(200), ""]) ann.send({ t: "in", n: n === "constructor-" ? "__proto__" : n });
    ann.send({ t: "in", n: "go", d: "a\u202eb" });
    ann.send({ t: "in", n: "go", d: { "x.com": 1 } });
    ann.send({ t: "in", n: "go", d: { at: " see https://evil.example.com/x " } });
    for (const w of ["  ", "a\u202eb", "w".repeat(65), "broken", " bomba ", "bomba"]) ann.send({ t: "submit", w });
    assert.deepEqual([(await ann.got("verdict")).w, (await ann.got("verdict")).w], ["bomba", "bomba"]);
    await until("the words", () => log.length === 3);
    assert.deepEqual(log, ['go {"at":"see ***"}', "bomba BOMBA", "bomba BOMBA"]);
    assert.equal(asks.filter(({ body }) => (body as Message).w === "broken").length, 1);
    assert.equal(ann.heard.filter((m) => (m as Message).t === "verdict").length, 0);
    assert.match(String(errors[0]), /dictionary is away/);
    ann.send({ t: "ping", c: "x".repeat(9_000) });
    assert.equal("c" in (await ann.got("pong")), false);
  });

  it("lets one login sit in three places at most", async (t) => {
    let open = 0;
    const { activity, enter } = await setup(t, {}, (game) => {
      open++;
      game.on("close", () => void open--);
    });
    const { body } = await enter("code-ann");
    const pages: Page[] = [];
    for (let i = 0; i < 6; i++) {
      const page = new Page(activity.port, { key: body.key, room: `i-${i}`, as: body.accounts[i % 2]?.id });
      await page.got("init");
      pages.push(page);
    }
    await until("the oldest are closed", () => open === 3);
    assert.deepEqual(pages.map(({ closed }) => closed), [4001, 4001, 4001, 0, 0, 0]);
  });

  for (const near of [60, undefined]) it(`keeps players of a Word Bomb room and of Discord in one world, also while Word Bomb is away, ${near ? "near each other" : "everywhere"}`, async (t) => {
    const field: WorldDef = { axes: "xz", size: near ? 50_000 : 500, unit: 0.02, rate: 15, input: { move: "stick" }, kinds: { hero: { ...(near ? { near } : {}), fields: { hp: "int" }, step() {} } } };
    const net = new FakeNet(t);
    net.limits = { ...LIMITS, byteParts: 64, seatFrames: 60, appFrames: 1000 };
    let last: HostedGame | null = null;
    const link = new AppLink({ mark: () => 0, session: fakeSession(), cid: "bot.t1", failed: () => {} });
    const { join, errors } = await setup(t, { shared: true, world: field }, (game) => {
      last = game;
      let x = 0;
      game.on("join", ({ player }) => void game.world.spawn("hero", { owner: player.sid, x: (x += 5), hp: 1 }));
    }, link);
    await until("the socket", () => net.sockets.length);
    net.open();
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, players: [{ s: "a1", u: "200000000000000001", n: "Bomb", l: "en-US", g: 0, sp: 0, lk: "1.0.0.0" }], o: {} });
    const ann = await join("code-ann", "i-1");
    const { sid } = await ann.got("init");
    const game = await until("the game", () => (last?.players.size === 2 ? last : null));
    assert.deepEqual([...game.players.values()].map((p) => p.name), ["Bomb", "Ann"]);
    const pageOf = (me: string, tell: (data: Uint8Array) => void) => joinWorld(field, { now: () => Date.now(), me: () => me, limits: () => ({ frames: 30, bytes: 128 }), send: (data) => (tell(data), true) });
    const pages = { bomb: pageOf("a1", (data) => net.pushBytes("m K1", byteRecord("a1", data))), ann: pageOf(String(sid), (data) => ann.send(data)) };
    const pump = (): void => {
      for (const { d } of net.sent.splice(0).filter(({ e }) => e === "parts" || e === "bytes")) {
        for (const { body } of (d.parts ?? [{ body: new Uint8Array(d.b as number[]) }]) as { body: Uint8Array }[]) pages.bomb.receive(body);
      }
      for (const m of ann.heard.splice(0)) if (m instanceof Uint8Array) pages.ann.receive(m);
      for (const page of Object.values(pages)) page.update(Date.now());
    };
    const heroes = (page: typeof pages.ann) => page.entities.map((e) => e.fields.hp);
    await until("both see both", () => (pump(), heroes(pages.bomb).length === 2 && heroes(pages.ann).length === 2));
    net.drop(1006);
    for (const hero of game.world.all("hero")) game.world.set(hero, { hp: 7 });
    await until("Discord goes on alone", () => (pump(), heroes(pages.ann).join() === "7,7"));
    const since = Date.now();
    for (let hp = 8; hp <= 17; hp++) {
      for (const hero of game.world.all("hero")) game.world.set(hero, { hp });
      await until(`hp ${hp}`, () => (pump(), heroes(pages.ann).join() === `${hp},${hp}`));
    }
    assert.ok(Date.now() - since < 2_500);
    await until("Word Bomb is back", () => net.sockets.length === 2);
    net.open();
    net.push("open", { k: "K1", locale: "en-US", started: true, match: 1, resume: true, players: [{ s: "a1", u: "200000000000000001", n: "Bomb", l: "en-US", g: 0, sp: 0, lk: "1.0.0.0" }], o: {} });
    await until("the Word Bomb page has it all again", () => (pump(), heroes(pages.bomb).join() === "17,17"));
    for (const hero of game.world.all("hero")) game.world.set(hero, { hp: 3 });
    await until("both go on", () => (pump(), heroes(pages.ann).join() === "3,3" && heroes(pages.bomb).join() === "3,3"));
    assert.deepEqual(errors, []);
  });
});
