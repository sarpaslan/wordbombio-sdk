import * as nodeModule from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extraFiles, once, packBundle, PAGE_FILES, pageFiles, sdkFiles, worldFile } from "./bundle.js";
import { Emitter } from "./emitter.js";
import { invalid, WordBombError } from "./errors.js";
import { sizeOf, type AppLinkEvents, type Hello } from "./link.js";
import { HostedGames, type HostedGame, type ModeDef, type ModeLink } from "./modes.js";
import { ModeOptions } from "./options.js";
import { AppBudget } from "./pace.js";
import { byteRecord, keyOf, RoomLog, SERVER_LIMITS } from "./roomside.js";
import { REAL_CLOCK, record, str } from "./util.js";
import { joinWorld, type ClientWorld, type WorldDef } from "./world/index.js";

export interface PreviewAppConfig {
  file: string;
  dir: string;
  lag: number;
  still: boolean;
}

export type SdkPages = Readonly<Record<string, Uint8Array | null>>;

export type ToApp =
  | { t: "frame"; frame: Record<string, unknown>; query?: string; crowd?: string[]; turn?: number }
  | { t: "bytes"; kind: "m" | "k"; k: string; body: Uint8Array }
  | { t: "reply"; id: number; reply: Record<string, unknown> }
  | { t: "options"; k: string; sid: string; changes: unknown }
  | { t: "saved" }
  | { t: "stop" };

export type FromApp =
  | { t: "hello"; hello: Hello; files: Record<string, string>; sdk: SdkPages; shared: boolean }
  | { t: "begun"; k: string; turn: number }
  | { t: "opened"; k: string; options: Record<string, unknown> }
  | { t: "broke"; k: string }
  | { t: "options"; k: string; options: Record<string, unknown> }
  | { t: "refused"; k: string; sid: string; why: string }
  | { t: "frame"; frame: string | Uint8Array }
  | { t: "ask"; id: number; what: string; body: Record<string, unknown> }
  | { t: "uses"; file: string }
  | { t: "client"; why: string }
  | { t: "error"; text: string };

type Handler = (game: HostedGame, query: URLSearchParams) => unknown;
type LoadHook = (url: string, context: unknown, next: (url: string, context: unknown) => unknown) => unknown;

const FRAME_MS = 1000 / 60;
const STOP_MS = 50;

const post = (message: FromApp): void => {
  if (process.connected) process.send?.(message);
};

const textOf = (e: unknown): string => (e instanceof WordBombError ? `${e.code}: ${e.message}` : e instanceof Error ? (e.stack ?? e.message) : String(e));

function failed(e: unknown): void {
  console.error("[preview]", e instanceof WordBombError ? textOf(e) : e);
  post({ t: "error", text: textOf(e) });
}

class PreviewLink extends Emitter<AppLinkEvents> implements ModeLink {
  readonly budget = new AppBudget();
  readonly limits = SERVER_LIMITS;
  readonly allowed = true;
  greeting: () => Hello | null = () => null;
  greeted: (hello: Hello) => void = () => {};
  sent: (frame: string | Uint8Array) => void = () => {};
  private seq = 0;
  private readonly waiting = new Map<number, (reply: Record<string, unknown>) => void>();

  constructor() {
    super();
    this.budget.limit(SERVER_LIMITS);
  }

  now(): number {
    return REAL_CLOCK.now();
  }

  greet(greeting: () => Hello | null): void {
    this.greeting = greeting;
  }

  use(): void {}

  hello(): void {
    const hello = this.greeting();
    if (hello) this.greeted(hello);
  }

  async recheck(): Promise<void> {}

  send(frame: string | Uint8Array, bytes = sizeOf(frame), out = 0, sends = 0): boolean {
    this.budget.take(bytes, REAL_CLOCK.now(), out, sends);
    this.sent(frame);
    post({ t: "frame", frame });
    return true;
  }

  request(what: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      post({ t: "ask", id, what, body });
    });
  }

  answered(id: number, reply: Record<string, unknown>): void {
    const done = this.waiting.get(id);
    this.waiting.delete(id);
    done?.(reply);
  }

  push<K extends keyof AppLinkEvents>(event: K, payload: AppLinkEvents[K]): void {
    this.emit(event, payload);
  }

  protected override fault(_event: keyof AppLinkEvents, e: unknown): void {
    failed(e);
  }
}

class Walker {
  private turn = 0;
  private tap = 0;
  private readonly stick: string | undefined;
  private readonly axis: string | undefined;
  private readonly buttons: string[];

  constructor(
    def: WorldDef,
    readonly world: ClientWorld,
    private readonly still: boolean,
  ) {
    const inputs = Object.entries(def.input ?? {});
    this.stick = inputs.find(([, type]) => type === "stick")?.[0];
    this.axis = inputs.find(([, type]) => type === "axis")?.[0];
    this.buttons = inputs.filter(([, type]) => type === "button").map(([name]) => name);
  }

  step(now: number): void {
    if (!this.still && now >= this.turn) {
      const first = this.turn === 0;
      this.turn = now + 800 + Math.random() * 1200;
      const a = Math.floor(Math.random() * (first ? 8 : 9));
      const dir = a === 8 ? { x: 0, y: 0 } : { x: Math.round(Math.cos((a * Math.PI) / 4) * 100) / 100, y: Math.round(Math.sin((a * Math.PI) / 4) * 100) / 100 };
      if (this.stick) this.world.input.set(this.stick, dir);
      if (this.axis) this.world.input.set(this.axis, Math.sign(dir.x));
    }
    if (!this.still && this.buttons.length && now >= this.tap) {
      const button = this.buttons[Math.floor(Math.random() * this.buttons.length)];
      if (this.tap && button) this.world.input.tap(button);
      this.tap = now + 3000 + Math.random() * 4000;
    }
    this.world.update(now);
  }
}

class Crowds {
  private readonly rooms = new Map<string, { log: RoomLog; walkers: Map<string, Walker> }>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly def: WorldDef,
    private readonly link: PreviewLink,
    private readonly config: PreviewAppConfig,
  ) {}

  open(k: string, sids: readonly string[]): void {
    this.close(k);
    const walkers = new Map<string, Walker>();
    for (const sid of sids) {
      const world = joinWorld(this.def, {
        now: () => performance.now(),
        send: (data) => {
          const body = byteRecord(sid, data);
          setTimeout(() => this.link.push("bytes", { kind: "m", k, body }), this.config.lag / 2);
          return true;
        },
        me: () => sid,
        limits: () => ({ frames: SERVER_LIMITS.inFrames, bytes: SERVER_LIMITS.inMax }),
      });
      walkers.set(sid, new Walker(this.def, world, this.config.still));
    }
    this.rooms.set(k, { log: new RoomLog(), walkers });
    this.timer ??= setInterval(() => {
      const now = performance.now();
      for (const room of this.rooms.values()) for (const walker of room.walkers.values()) walker.step(now);
    }, FRAME_MS);
  }

  hear(frame: string | Uint8Array): void {
    if (typeof frame === "string") return;
    const room = this.rooms.get(keyOf(frame));
    const took = room?.log.take(frame);
    if (!room) return;
    if (took?.kind === "bytes") for (const sid of took.to ?? room.walkers.keys()) this.tell(room.walkers.get(sid), took.body);
    if (took?.kind === "parts") for (const { to, body } of took.parts) for (const sid of to) this.tell(room.walkers.get(sid), body);
  }

  private tell(walker: Walker | undefined, body: Uint8Array): void {
    if (!walker) return;
    const data = new Uint8Array(body);
    setTimeout(() => walker.world.receive(data), this.config.lag / 2);
  }

  close(k: string): void {
    for (const walker of this.rooms.get(k)?.walkers.values() ?? []) walker.world.dispose();
    this.rooms.delete(k);
    if (this.rooms.size || !this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }
}

function watchImports(): void {
  const { registerHooks } = nodeModule as { registerHooks?: (hooks: { load: LoadHook }) => unknown };
  registerHooks?.({
    load(url, context, next) {
      if (url.startsWith("file:")) post({ t: "uses", file: fileURLToPath(url.replace(/[?#].*$/, "")) });
      return next(url, context);
    },
  });
}

function localPaths(files: ModeDef["files"]): Record<string, string> {
  return Object.fromEntries(Object.entries(files ?? {}).map(([p, local]) => [p, local instanceof URL ? fileURLToPath(local) : local]));
}

async function run(config: PreviewAppConfig): Promise<void> {
  watchImports();
  const worldHalf = once(worldFile);
  const page = pageFiles();
  const own: SdkPages = Object.fromEntries(await Promise.all((["world.js", ...PAGE_FILES] as const).map(async (name) => [name, await (name === "world.js" ? worldHalf() : page(name)).catch(() => null)] as const)));
  const link = new PreviewLink();
  const queries = new Map<string, string>();
  let changed = (): void => {};
  let crowds: Crowds | null = null;
  let options: ModeOptions | null = null;
  const publish = async (dir: string, world: boolean, files: ModeDef["files"] | null): Promise<string> => {
    let why = "";
    try {
      const extra = await extraFiles(files);
      await packBundle(dir, [...(await sdkFiles(dir, extra, world ? worldHalf : null, page)), ...extra]);
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    }
    post({ t: "client", why });
    return "preview";
  };
  const games = new HostedGames({ link, failed, publish, watch: (_dir, fn) => ((changed = fn), () => {}) });
  let first: string | null = null;
  let shared = false;
  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    link.push("closed", undefined);
    setTimeout(() => process.exit(0), STOP_MS);
  };
  process.on("message", (raw) => {
    const m = raw as ToApp;
    switch (m.t) {
      case "frame": {
        const k = str(m.frame.k);
        if (m.query !== undefined) queries.set(k, m.query);
        if (m.frame.t === "open") first ??= k;
        if (m.turn !== undefined) post({ t: "begun", k, turn: m.turn });
        link.push("frame", m.frame);
        if (m.frame.t === "open") crowds?.open(k, m.crowd ?? []);
        if (m.frame.t === "open" && shared) post({ t: "opened", k, options: { ...games.optionsOf(k) } });
        if (m.frame.t === "close") crowds?.close(k);
        return;
      }
      case "bytes":
        link.push("bytes", { kind: m.kind, k: m.k, body: m.body });
        return;
      case "reply":
        link.answered(m.id, m.reply);
        return;
      case "options": {
        if (!options) return;
        try {
          const next = options.merge(options.read(games.optionsOf(m.k)), m.changes);
          link.push("frame", { t: "options", k: m.k, o: next });
          post({ t: "options", k: m.k, options: { ...next } });
        } catch (e) {
          post({ t: "refused", k: m.k, sid: m.sid, why: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      case "saved":
        changed();
        return;
      case "stop":
        stop();
    }
  });
  process.on("disconnect", stop);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
  const mod = record(await import(pathToFileURL(config.file).href));
  if (typeof mod.default !== "function") throw invalid("--mode", `is ${config.file}, whose default export isn't a function: export default the handler you pass to bot.mode, and its settings as def`);
  if (mod.def !== undefined && (typeof mod.def !== "object" || mod.def === null || Array.isArray(mod.def))) throw invalid("--mode", `is ${config.file}, whose def isn't an object: export the settings you pass to bot.mode, like { options, avatars: true }`);
  const handler = mod.default as Handler;
  const def = { ...record(mod.def), client: config.dir, watch: true } as ModeDef;
  options = ModeOptions.of(def.options);
  shared = def.shared === true;
  if (def.world) crowds = new Crowds(def.world, link, config);
  link.sent = (frame) => crowds?.hear(frame);
  link.greeted = (hello) => post({ t: "hello", hello, files: localPaths(def.files), sdk: own, shared });
  games.define(def, (game: HostedGame) => {
    if (!shared) post({ t: "opened", k: game.key, options: { ...game.options } });
    try {
      return handler(game, new URLSearchParams(queries.get(shared ? (first ?? "") : game.key) ?? ""));
    } catch (e) {
      if (!game.resumed && !shared) post({ t: "broke", k: game.key });
      throw e;
    }
  });
}

run(JSON.parse(process.argv[2] ?? "{}") as PreviewAppConfig).catch((e: unknown) => {
  if (e instanceof WordBombError) failed(e);
  else post({ t: "error", text: textOf(e) });
  setTimeout(() => {
    if (e instanceof WordBombError) process.exit(1);
    throw e;
  }, STOP_MS);
});
