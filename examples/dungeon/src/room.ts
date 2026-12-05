import type { EmitOptions, HostedPlayer } from "@wordbombio/sdk";
import type { MetaStore } from "./game/meta.js";
import { DungeonRun, type DungeonHost } from "./game/run.js";
import { startAsks } from "./game/runes.js";
import { SUBMIT } from "./game/shared.js";
import { newDungeonState } from "./game/state.js";
import type { DungeonEnd } from "./game/tally.js";
import { ROOM } from "./tuning.js";
import type { WordSource } from "./words/source.js";

export interface GameEvents {
  join: { player: HostedPlayer };
  change: { player: HostedPlayer };
  leave: { player: HostedPlayer };
  start: object;
  stop: object;
  close: object;
  input: { player: HostedPlayer; name: string; data: unknown };
  submit: { player: HostedPlayer; word: string; valid: boolean; folded: boolean; categories: readonly string[] };
}

export interface ModeGame {
  readonly key: string;
  readonly language: string;
  readonly started: boolean;
  readonly resumed: boolean;
  readonly isOpen: boolean;
  readonly players: ReadonlyMap<string, HostedPlayer>;
  state: Record<string, unknown>;
  view(sid: string, next?: Record<string, unknown>): Record<string, unknown>;
  emit(name: string, data?: unknown, options?: EmitOptions): boolean;
  end(ranking: Iterable<string>): Promise<void>;
  on<K extends keyof GameEvents>(event: K, fn: (payload: GameEvents[K]) => unknown): () => void;
}

export interface RoomOptions {
  seed?: () => number;
  manual?: boolean;
}

const TYPED_MAX = 128;
const WORD_MAX = 45;
const TYPED_LETTER = /[\p{L}\p{M}' -]/u;

function field(data: unknown, key: string): unknown {
  return typeof data === "object" && data !== null ? Reflect.get(data, key) : undefined;
}

function upper(text: string, language: string): string {
  try {
    return text.toLocaleUpperCase(language);
  } catch {
    return text.toUpperCase();
  }
}

function typedWord(raw: unknown, language: string): string | null {
  if (typeof raw !== "string" || raw.length > TYPED_MAX) return null;
  return Array.from(upper(raw.normalize("NFC"), language))
    .filter((ch) => TYPED_LETTER.test(ch))
    .slice(0, WORD_MAX)
    .join("");
}

export class DungeonRoom {
  private run: DungeonRun | null = null;
  private loop: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private generation = 0;
  private readonly ready = new Set<string>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly retryAt = new Map<string, number>();
  private readonly watching = new Map<string, string>();
  private summary: DungeonEnd | null = null;
  private summaryLeft = 0;
  private summaryParty = new Set<string>();
  private readonly skipped = new Set<string>();
  private readonly asked = new Map<string, number>();
  private readonly host: DungeonHost = {
    locales: () => this.locales(),
    localeOf: (sid) => this.languageOf(sid),
    alive: () => this.alive(),
    humans: () => this.alive().filter((sid) => !this.game.players.get(sid)?.bot),
    setClock: (seconds, max) => {
      this.game.state.time = seconds;
      this.game.state.maxTime = max;
    },
    emit: (type, data) => {
      this.game.emit(type, data);
    },
    finished: () => this.finish(),
  };

  constructor(
    private readonly game: ModeGame,
    private readonly words: WordSource,
    private readonly meta: MetaStore,
    private readonly options: RoomOptions = {},
  ) {
    this.idle();
    game.on("join", ({ player }) => this.joined(player));
    game.on("change", ({ player }) => this.joined(player));
    game.on("leave", ({ player }) => this.left(player));
    game.on("start", () => this.start());
    game.on("stop", () => this.stop());
    game.on("close", () => this.stop());
    game.on("input", ({ player, name, data }) => this.input(player, name, data));
    game.on("submit", ({ player, word, valid, folded, categories }) => this.submit(player, { word, valid, folded, categories }));
    for (const player of game.players.values()) void this.warm(player.language);
    if (!game.started) return;
    if (game.resumed) this.abort();
    else void this.start();
  }

  get dungeon(): DungeonRun | null {
    return this.run;
  }

  async start(): Promise<void> {
    this.stop();
    const generation = this.generation;
    for (let attempt = 0; attempt < ROOM.WARM_TRIES && this.alive().length === 0; attempt++) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, ROOM.WARM_RETRY_MS));
      if (generation !== this.generation) return;
      await Promise.all(this.partyLanguages().map((language) => this.warm(language)));
    }
    if (generation !== this.generation || !this.game.isOpen || !this.game.started) return;
    if (this.alive().length === 0) {
      console.error(`[dungeon] ${this.game.key}: no words for this party's languages, aborting`);
      this.abort();
      return;
    }
    const seed = this.options.seed?.() ?? (Math.random() * 4294967296) >>> 0;
    const run = new DungeonRun(this.host, this.words, seed);
    this.run = run;
    for (const player of this.game.players.values()) if (!player.spectating) run.market.unlock(this.meta.unlocks(player.userId));
    this.game.state = { dg: run.state, time: 0, maxTime: 0 };
    run.start();
    this.lastTick = Date.now();
    if (!this.options.manual) this.loop = setInterval(() => this.tick(), ROOM.TICK_MS);
  }

  tick(dt?: number): void {
    const now = Date.now();
    const step = dt ?? Math.min(ROOM.MAX_TICK_MS, Math.max(0, now - this.lastTick));
    this.lastTick = now;
    const run = this.run;
    if (!run) return;
    for (const language of this.partyLanguages()) void this.warm(language);
    if (this.summary) {
      this.summaryLeft -= step;
      if (this.summaryLeft <= 0) this.end();
      return;
    }
    run.tick(step);
    this.syncViews();
  }

  private stop(): void {
    this.generation++;
    this.halt();
    for (const watcher of this.watching.keys()) this.clearView(watcher);
    this.watching.clear();
    this.idle();
  }

  private halt(): void {
    if (this.loop) clearInterval(this.loop);
    this.loop = null;
    this.run = null;
    this.summary = null;
    this.summaryParty.clear();
    this.skipped.clear();
    this.asked.clear();
  }

  private idle(): void {
    this.game.state = { dg: newDungeonState(), time: 0, maxTime: 0 };
  }

  private warm(language: string): Promise<void> {
    if (this.ready.has(language)) return Promise.resolve();
    const pending = this.loading.get(language);
    if (pending) return pending;
    if (Date.now() < (this.retryAt.get(language) ?? 0)) return Promise.resolve();
    const job = this.load(language).finally(() => this.loading.delete(language));
    this.loading.set(language, job);
    return job;
  }

  private async load(language: string): Promise<void> {
    try {
      await this.words.warm(language);
      if (await this.words.fill(language, startAsks(this.words, language))) {
        this.ready.add(language);
        return;
      }
      console.error(`[dungeon] ${this.game.key}: no words came back for ${language} yet`);
    } catch (e) {
      console.error(`[dungeon] ${this.game.key}: could not load words for ${language}`, e);
    }
    this.retryAt.set(language, Date.now() + ROOM.WARM_RETRY_MS);
  }

  private languageOf(sid: string): string {
    return this.game.players.get(sid)?.language ?? this.game.language;
  }

  private partyLanguages(): string[] {
    const out = new Set<string>();
    for (const player of this.game.players.values()) if (!player.spectating) out.add(player.language);
    return [...out];
  }

  private locales(): string[] {
    return this.partyLanguages().filter((language) => this.ready.has(language));
  }

  private alive(): string[] {
    const out: string[] = [];
    for (const player of this.game.players.values()) if (!player.spectating && this.ready.has(player.language)) out.push(player.sid);
    return out;
  }

  private joined(player: HostedPlayer): void {
    void this.warm(player.language);
    if (!player.spectating) {
      this.run?.market.unlock(this.meta.unlocks(player.userId));
      if (this.watching.delete(player.sid)) this.clearView(player.sid);
    }
  }

  private left(player: HostedPlayer): void {
    this.watching.delete(player.sid);
  }

  private input(player: HostedPlayer, name: string, data: unknown): void {
    switch (name) {
      case "dg-type":
        return this.typed(player, field(data, "w"));
      case "dg-watch":
        return this.watch(player, field(data, "s"));
      case "dg-skip":
        return this.skip(player.sid);
      case "dg-sum":
        return this.ask(player.sid);
    }
  }

  private typed(player: HostedPlayer, raw: unknown): void {
    const word = typedWord(raw, player.language);
    if (word !== null && !this.summary) this.run?.type(player.sid, word);
  }

  private watch(player: HostedPlayer, target: unknown): void {
    if (!this.run || !player.spectating || typeof target !== "string") return;
    const watched = this.game.players.get(target);
    if (!watched || watched.spectating) return;
    this.watching.set(player.sid, target);
  }

  private syncViews(): void {
    const run = this.run;
    if (!run) return;
    for (const [watcher, target] of this.watching) {
      if (!this.game.players.has(watcher)) continue;
      const seats = this.game.players.has(target) ? { [target]: { w: run.typed(target) } } : {};
      this.game.view(watcher, { seats });
    }
  }

  private clearView(sid: string): void {
    if (this.game.players.has(sid)) this.game.view(sid, {});
  }

  private submit(player: HostedPlayer, check: { word: string; valid: boolean; folded: boolean; categories: readonly string[] }): void {
    const run = this.run;
    if (!run || run.finished) return;
    const result = run.submit(player.sid, check);
    if (result === SUBMIT.CORRECT) this.game.emit("correct", { id: player.sid, word: check.word });
    else this.game.emit("wrong", { id: player.sid, word: check.word, result });
  }

  private finish(): void {
    const run = this.run;
    if (!run || this.summary) return;
    this.summary = run.tally.summary({ level: run.level, ms: run.runMs, gold: run.state.gd });
    this.summaryLeft = ROOM.SUMMARY_MS;
    this.summaryParty = new Set(this.alive().filter((sid) => !this.game.players.get(sid)?.bot));
    const slain = run.tally.slainByKind();
    for (const sid of this.summaryParty) {
      const userId = this.game.players.get(sid)?.userId;
      if (userId) this.meta.record(userId, { level: run.level, slain });
    }
    const party = [...this.summaryParty];
    const others = [...this.game.players.keys()].filter((sid) => !this.summaryParty.has(sid));
    if (party.length > 0) this.game.emit("dg-end", { ...this.summary, p: 1 }, { to: party });
    if (others.length > 0) this.game.emit("dg-end", this.summary, { to: others });
  }

  private ask(sid: string): void {
    if (!this.summary) return;
    const now = Date.now();
    if (now - (this.asked.get(sid) ?? 0) < ROOM.SUMMARY_ASK_MS) return;
    this.asked.set(sid, now);
    const end = this.summaryParty.has(sid) ? { ...this.summary, p: 1 } : this.summary;
    this.game.emit("dg-end", end, { to: sid });
  }

  private skip(sid: string): void {
    if (!this.summary || !this.summaryParty.has(sid)) return;
    this.skipped.add(sid);
    const waiting = [...this.summaryParty].filter((s) => this.game.players.has(s));
    if (waiting.every((s) => this.skipped.has(s))) this.end();
  }

  private abort(): void {
    this.game.end([]).catch((e: unknown) => console.error(`[dungeon] ${this.game.key}: could not abort the match`, e));
  }

  private end(): void {
    const run = this.run;
    if (!run) return;
    this.halt();
    if (!this.game.isOpen || !this.game.started) return;
    this.game.end(this.ranking(run)).catch((e: unknown) => console.error(`[dungeon] ${this.game.key}: could not end the match`, e));
  }

  private ranking(run: DungeonRun): string[] {
    const score = (sid: string) => run.scores.get(sid) ?? 0;
    return [...this.game.players.values()]
      .filter((player) => !player.spectating || run.scores.has(player.sid))
      .map((player) => player.sid)
      .sort((a, b) => score(b) - score(a));
  }
}
