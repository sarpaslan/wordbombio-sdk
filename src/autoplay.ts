import { WordBombError } from "./errors.js";
import type { MissReason } from "./feed.js";
import type { GameRoom, Turn } from "./room.js";
import { keyDelay, resolveTyping, type Typing } from "./typing.js";
import { sleep } from "./util.js";
import { WordList } from "./words.js";

export interface AutoplayOptions {
  words?: WordList | WordList[] | Iterable<string>;
  typing?: Typing;
  thinkMs?: [number, number];
  learn?: boolean;
  forgetInvalid?: boolean;
  attempts?: number;
  pickLanguage?: boolean;
}

const PLAYABLE_MODES = new Set([0, 1]);
const TURN_DONE = new Set<MissReason>(["timeout", "turnOver", "busy", "left"]);

const rand = (min: number, max: number) => min + Math.random() * (max - min);

const languageKey = (language: string) => language.toLowerCase();

const isList = (value: unknown): value is WordList => value instanceof WordList;

const weight = (word: string) => 1 / Math.pow(word.length, 1.6);

function take(words: string[], maxLength: number): string | undefined {
  let total = 0;
  for (const w of words) if (w.length <= maxLength) total += weight(w);
  let r = Math.random() * total;
  let at = -1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w.length > maxLength) continue;
    at = i;
    r -= weight(w);
    if (r <= 0) break;
  }
  if (at < 0) return undefined;
  const word = words[at]!;
  words[at] = words[words.length - 1]!;
  words.pop();
  return word;
}

function toLists(words: AutoplayOptions["words"], language: string): WordList[] {
  if (!words) return [];
  if (words instanceof WordList) return [words];
  const items = [...words];
  const lists = items.filter(isList);
  if (lists.length === items.length) return lists;
  return [new WordList(items.filter((w): w is string => typeof w === "string"), language)];
}

export class Autoplayer {
  readonly lists = new Map<string, WordList>();
  private overrides: Typing;
  private readonly offs: Array<() => void>;
  private readonly halt = new AbortController();
  private syncing = false;

  constructor(
    readonly room: GameRoom,
    private readonly opts: AutoplayOptions,
    private readonly base: Readonly<Required<Typing>>,
  ) {
    resolveTyping(base, opts.typing, "autoplay.typing");
    this.overrides = { ...opts.typing };
    for (const list of toLists(opts.words, room.myLanguage)) this.lists.set(languageKey(list.language), list);
    this.offs = [
      room.on("game.turn", (turn) => {
        this.play(turn).catch((e: unknown) => console.error("[wordbomb] autoplay turn failed:", e));
      }),
      room.on("game.solve", ({ word, mine, player }) => {
        if (!mine && this.opts.learn && player) this.listFor(player.language)?.add(word);
      }),
      room.on("room.settings", () => this.syncLanguage()),
      room.on("room.language", ({ player }) => {
        if (player.isMe) this.syncLanguage();
      }),
      room.on("game.stop", () => this.syncLanguage()),
      room.on("room.closed", () => this.stop()),
    ];
    if (room.me) this.syncLanguage();
    else this.offs.push(room.once("room.ready", () => this.syncLanguage()));
  }

  get typing(): Typing {
    return this.overrides;
  }

  set typing(next: Typing) {
    resolveTyping(this.base, next, "autoplayer.typing");
    this.overrides = { ...next };
  }

  get isRunning(): boolean {
    return !this.halt.signal.aborted;
  }

  get languages(): string[] {
    return [...this.lists.values()].map((list) => list.language);
  }

  get canPlay(): boolean {
    return PLAYABLE_MODES.has(this.room.mode);
  }

  listFor(language: string): WordList | undefined {
    return this.lists.get(languageKey(language));
  }

  stop(): void {
    if (this.halt.signal.aborted) return;
    this.halt.abort();
    for (const off of this.offs) off();
  }

  private syncLanguage(): void {
    const room = this.room;
    if (this.syncing || !this.isRunning || this.opts.pickLanguage === false || !room.isOpen || !room.multiLanguage || room.started) return;
    if (this.listFor(room.myLanguage)) return;
    const want = this.listFor(room.language)?.language ?? this.languages[0];
    if (!want) return;
    this.syncing = true;
    room
      .setLanguage(want)
      .catch(() => false)
      .finally(() => {
        this.syncing = false;
      });
  }

  private async play(turn: Turn): Promise<void> {
    if (!this.isRunning || turn.masked || !turn.prompt || !PLAYABLE_MODES.has(turn.mode)) return;
    const typing = resolveTyping(this.base, this.typing, "autoplayer.typing");
    const [min, max] = this.opts.thinkMs ?? [400, 1200];
    await sleep(Math.min(rand(min, max), turn.timeLeftMs() * 0.4));
    const list = this.listFor(turn.language);
    if (list && (await this.fromList(turn, list, typing))) return;
    if (!this.isRunning || !turn.active()) return;
    await turn.answer({ typing, signal: this.halt.signal }).catch((e: unknown) => {
      if (!(e instanceof WordBombError) || e.code !== "NOT_FOUND") throw e;
    });
  }

  private async fromList(turn: Turn, list: WordList, typing: Required<Typing>): Promise<boolean> {
    const options = list.candidates(turn.prompt, { match: turn.match, used: turn.used, minLength: turn.minLength || undefined });
    for (let attempt = 0; attempt < (this.opts.attempts ?? 3); attempt++) {
      if (!this.isRunning || !turn.active()) return true;
      const word = take(options, Math.floor(turn.timeLeftMs() / keyDelay(typing.speed)));
      if (!word) return false;
      const outcome = await turn.play(word, { typing, signal: this.halt.signal });
      if (outcome.ok) return true;
      if (outcome.reason === "notAWord" && this.opts.forgetInvalid !== false) list.remove(word);
      if (TURN_DONE.has(outcome.reason)) return true;
    }
    return false;
  }
}
