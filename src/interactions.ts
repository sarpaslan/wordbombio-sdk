import type { CommandDef, CommandRegistry } from "./commands.js";
import { messageOf, plainText, replyOf, wireMessage, type BotMessage, type BotReply, type MessageInput } from "./embeds.js";
import { refusal, WordBombError } from "./errors.js";
import { avatarUrl } from "./media.js";
import { reasonOf, type Realtime } from "./realtime.js";
import type { GameRoom } from "./room.js";
import type { Session } from "./session.js";
import type { DirectMessage } from "./social.js";
import type { Player, Room, UserRef } from "./types.js";
import { list, plain, record, sleep, str } from "./util.js";
import type { WatchedFeed } from "./watched.js";

const REPLY_WINDOW = 14000;
const POST_GUARD = 30000;
const POST_LIMIT = 6;
const POST_WINDOW = 60000;
const TURN_POLL = 250;
const SETTLE_GAP = 300;
const SETTLE_TRIES = 3;
const DM_MAX = 400;

export type OptionValue = string | number | Player;

export interface CommandInteraction {
  id: string;
  name: string;
  room: Room | null;
  dm: DirectMessage | null;
  user: UserRef;
  member: Player | null;
  options: Readonly<Record<string, OptionValue>>;
  string(name: string): string | null;
  number(name: string): number | null;
  player(name: string): Player | null;
  reply(message: BotReply): Promise<string>;
}

export interface ButtonInteraction {
  id: string;
  room: Room;
  messageId: string;
  customId: string;
  value: string | null;
  user: UserRef;
  member: Player;
  reply(message: BotReply): Promise<string>;
  update(message: MessageInput): Promise<string>;
}

export interface InteractionsContext {
  realtime: Realtime | null;
  session: Session;
  commands: CommandRegistry;
  sendToChat(chatId: string, text: string): Promise<string>;
  command(cmd: CommandInteraction): void;
  button(btn: ButtonInteraction): void;
  failed(e: unknown): void;
}

type Extra = { eph?: true; up?: string };

function exactPlayer(all: Player[], ref: string): Player | null {
  const want = ref.trim().toLowerCase();
  if (!want) return null;
  return all.find((p) => p.id === ref || p.sessionId === ref) ?? all.find((p) => p.name.toLowerCase() === want) ?? null;
}

function coerce(type: string, choices: readonly string[] | undefined, value: unknown, players: Player[] | null): OptionValue | null {
  switch (type) {
    case "number": {
      const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : NaN;
      return Number.isFinite(n) ? n : null;
    }
    case "player":
      if (typeof value !== "string") return null;
      return players ? exactPlayer(players, value) : value.trim() || null;
    case "choice": {
      if (typeof value !== "string") return null;
      const want = value.trim().toLowerCase();
      return choices?.find((c) => c.toLowerCase() === want) ?? null;
    }
    default:
      return typeof value === "string" ? value : typeof value === "number" ? String(value) : null;
  }
}

function roomOptions(raw: unknown, def: CommandDef | null, players: Player[]): Record<string, OptionValue> {
  const out: Record<string, OptionValue> = {};
  if (!def) {
    for (const [name, value] of Object.entries(record(raw))) {
      if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value))) out[name] = value;
    }
    return out;
  }
  const defs = def.options ?? [];
  const positional = Array.isArray(raw) ? list(raw) : null;
  const named = record(raw);
  defs.forEach((option, index) => {
    const value = positional ? positional[index] : named[option.name];
    if (value === undefined || value === null || value === "") return;
    const parsed = coerce(option.type, option.choices, value, players);
    if (parsed !== null) out[option.name] = parsed;
  });
  return out;
}

function dmOptions(def: CommandDef, rest: string): Record<string, OptionValue> {
  const out: Record<string, OptionValue> = {};
  const defs = def.options ?? [];
  let remaining = rest.trim();
  defs.forEach((option, index) => {
    if (!remaining) return;
    let raw = remaining;
    if (option.type !== "message" && !(option.type === "choice" && index === defs.length - 1)) {
      const word = /^(\S+)\s*([\s\S]*)$/.exec(remaining);
      raw = word?.[1] ?? "";
      remaining = word?.[2] ?? "";
    } else {
      remaining = "";
    }
    const parsed = coerce(option.type, option.choices, raw, null);
    if (parsed !== null) out[option.name] = parsed;
  });
  return out;
}

function interaction(base: Omit<CommandInteraction, "string" | "number" | "player">): CommandInteraction {
  const { options } = base;
  return {
    ...base,
    string: (name) => {
      const v = options[name];
      return typeof v === "string" ? v : null;
    },
    number: (name) => {
      const v = options[name];
      return typeof v === "number" ? v : null;
    },
    player: (name) => {
      const v = options[name];
      return v && typeof v === "object" ? v : null;
    },
  };
}

function turnSignature(room: Room): string {
  return `${room.started ? 1 : 0}|${room.currentPlayer?.sessionId ?? ""}|${room.prompt}`;
}

async function turnMoves(room: Room, until: number): Promise<boolean> {
  const start = turnSignature(room);
  while (Date.now() + TURN_POLL <= until) {
    await sleep(TURN_POLL);
    if (!room.isOpen) return false;
    if (turnSignature(room) !== start) return true;
  }
  return false;
}

export class Interactions {
  private readonly seated = new Map<string, GameRoom>();
  private readonly seatKeys = new Map<GameRoom, string>();
  private readonly feeds = new Map<string, WatchedFeed>();
  private readonly posts = new Map<string, number[]>();

  constructor(private readonly ctx: InteractionsContext) {}

  seat(room: GameRoom, key: string): void {
    if ((this.seatKeys.get(room) ?? "") === key) return;
    this.unseat(room);
    if (!key) return;
    this.seatKeys.set(room, key);
    this.seated.set(key, room);
    this.ctx.realtime?.send("bot:sub", { k: key });
    this.feeds.get(key)?.reveal(false);
  }

  unseat(room: GameRoom): void {
    const key = this.seatKeys.get(room);
    if (!key) return;
    this.seatKeys.delete(room);
    if (this.seated.get(key) !== room) return;
    this.seated.delete(key);
    this.ctx.realtime?.send("bot:unsub", { k: key });
    this.feeds.get(key)?.reveal(true);
  }

  watch(key: string, feed: WatchedFeed): void {
    this.feeds.set(key, feed);
    feed.reveal(!this.seated.has(key));
  }

  unwatch(key: string, feed: WatchedFeed): void {
    if (this.feeds.get(key) === feed) this.feeds.delete(key);
  }

  resubscribe(): void {
    for (const key of this.seated.keys()) this.ctx.realtime?.send("bot:sub", { k: key });
  }

  receive(e: string, d: unknown): void {
    const frame = record(d);
    const key = str(frame.k);
    const room = this.seated.get(key) ?? this.feeds.get(key)?.room;
    const id = str(frame.i);
    const userId = str(frame.u);
    if (!room?.isOpen || !id || !userId || userId === this.ctx.session.me.id) return;
    const players = room.players;
    const member = players.find((p) => p.id === userId);
    if (!member) return;
    const user = { id: member.id, name: member.name };
    const answer = this.answerer(room, key, id);
    const reply = (input: BotReply) => {
      const { message, ephemeral } = replyOf(input);
      return answer(message, ephemeral ? { eph: true } : {});
    };
    if (e === "bot:cmd") {
      const name = str(frame.n);
      const def = this.ctx.commands.get(name);
      if (!name || (!def && this.ctx.commands.all.length)) return;
      this.run(interaction({ id, name: def?.name ?? name, room, dm: null, user, member, options: roomOptions(frame.o, def, players), reply }));
      return;
    }
    if (e !== "bot:btn") return;
    const messageId = str(frame.m);
    const customId = str(frame.c);
    if (!messageId || !customId) return;
    this.ctx.button({
      id,
      room,
      messageId,
      customId,
      value: str(frame.v) || null,
      user,
      member,
      reply,
      update: (input) => answer(messageOf(input), { up: messageId }),
    });
  }

  dm(message: DirectMessage): boolean {
    if (message.group) return false;
    const parts = /^\/(\S+)\s*([\s\S]*)$/.exec(message.text?.trim() ?? "");
    const def = parts?.[1] ? this.ctx.commands.get(parts[1].toLowerCase()) : null;
    if (!def) return false;
    let answered = false;
    let sending = false;
    const reply = async (input: BotReply): Promise<string> => {
      if (answered || sending) throw new WordBombError("INVALID", "this command already has its answer, each one gets exactly one reply");
      const body = plain(plainText(replyOf(input).message), "reply", DM_MAX);
      sending = true;
      try {
        const id = await this.ctx.sendToChat(message.chatId, body);
        answered = true;
        return id;
      } finally {
        sending = false;
      }
    };
    this.run(interaction({ id: message.id, name: def.name, room: null, dm: message, user: message.from, member: null, options: dmOptions(def, parts?.[2] ?? ""), reply }));
    return true;
  }

  async post(room: Room, key: string, input: MessageInput): Promise<string> {
    const wire = wireMessage(input, this.ownAvatar());
    if (!key) throw new WordBombError("NOT_IN_ROOM", `room ${room.id} has no message channel yet, wait for room.ready`);
    this.claimPost(key);
    return this.say({ k: key, ...wire }, room, Date.now() + POST_GUARD);
  }

  private run(cmd: CommandInteraction): void {
    const handler = this.ctx.commands.handler(cmd.name);
    if (!handler) {
      this.ctx.command(cmd);
      return;
    }
    try {
      const result = handler(cmd);
      if (result instanceof Promise) result.catch((e: unknown) => this.ctx.failed(e));
    } catch (e) {
      this.ctx.failed(e);
    }
  }

  private claimPost(key: string): void {
    const now = Date.now();
    for (const [k, times] of this.posts) {
      while (times.length && now - (times[0] ?? 0) >= POST_WINDOW) times.shift();
      if (!times.length) this.posts.delete(k);
    }
    const times = this.posts.get(key) ?? [];
    const oldest = times[0];
    if (times.length >= POST_LIMIT && oldest !== undefined) {
      const wait = oldest + POST_WINDOW - now;
      throw new WordBombError("RATE_LIMITED", `at most ${POST_LIMIT} posts a minute per room, next one in ${Math.ceil(wait / 1000)}s`, undefined, wait);
    }
    times.push(now);
    this.posts.set(key, times);
  }

  private answerer(room: Room, key: string, id: string): (message: BotMessage, extra: Extra) => Promise<string> {
    const deadline = Date.now() + REPLY_WINDOW;
    let answered = false;
    let sending = false;
    return async (message, extra) => {
      if (answered || sending) throw new WordBombError("INVALID", "this interaction already has its answer, each one gets exactly one reply or update");
      if (Date.now() > deadline) throw new WordBombError("TIMEOUT", "interactions must be answered within 14 seconds");
      const wire = wireMessage(message, this.ownAvatar());
      sending = true;
      try {
        const messageId = await this.say({ k: key, i: id, ...wire, ...extra }, room, deadline);
        answered = true;
        return messageId;
      } finally {
        sending = false;
      }
    };
  }

  private ownAvatar(): string | null {
    return avatarUrl(this.ctx.session.me.id, str(this.ctx.session.me.data.avatar));
  }

  private async say(frame: Record<string, unknown>, room: Room, until: number): Promise<string> {
    const rt = this.ctx.realtime;
    if (!rt) throw new WordBombError("REALTIME_DOWN", "posts and replies need the realtime connection (connect without realtime: false)");
    let settle = 0;
    for (;;) {
      const r = record(await rt.request("bot:say", frame));
      const m = str(r.m);
      if (m) return m;
      const reason = reasonOf(r);
      if (reason !== "turn") throw refusal("bot:say", reason);
      if (settle > 0 && Date.now() + SETTLE_GAP <= until) {
        settle--;
        await sleep(SETTLE_GAP);
        continue;
      }
      if (!(await turnMoves(room, until))) throw refusal("bot:say", reason);
      settle = SETTLE_TRIES;
    }
  }
}
