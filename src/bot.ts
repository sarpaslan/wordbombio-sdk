import { randomUUID } from "node:crypto";
import { Client } from "@colyseus/sdk";
import { Activity, activityOf } from "./activity.js";
import type { AutoplayOptions } from "./autoplay.js";
import { ChatGames, type ChatGame, type ChatGameEvents } from "./chatgames.js";
import { CommandRegistry, type CommandDef, type CommandHandler, type Commands } from "./commands.js";
import { Cosmetics } from "./cosmetics.js";
import { Emitter } from "./emitter.js";
import { readEnv, requireKey, targetName } from "./env.js";
import { EVENTS_OFF_TEXT, invalid, REALTIME_CLOSE, WordBombError } from "./errors.js";
import type { SharedRoomEvents } from "./feed.js";
import { Http } from "./http.js";
import { Interactions, type ButtonInteraction, type CommandInteraction } from "./interactions.js";
import { AppLanguage, type LanguageDef } from "./language.js";
import { AppLink } from "./link.js";
import { ImageSlot } from "./media.js";
import { bundlePublisher, watchBundle } from "./bundle.js";
import { HostedGames, type ModeDef, type ModeHandler } from "./modes.js";
import { NotificationFeed, Notifications } from "./notifications.js";
import type { OptionDefs } from "./options.js";
import { PromptFeed, type PromptFeeder, type PromptsDef } from "./prompts.js";
import { Clans, Leaderboards, Matches } from "./reads.js";
import { BOARD_TIMEOUT_MS, Boards } from "./boards.js";
import { Realtime } from "./realtime.js";
import { RestartNotice } from "./restart.js";
import type { GameRoom, SeatedEvents } from "./room.js";
import { Lobby, RoomRegistry, type Rooms } from "./rooms.js";
import { Session, type Capabilities } from "./session.js";
import { STOP_MAX_MS, STOP_MIN_MS, STOP_MS, stopWith, type StopOptions } from "./stop.js";
import { Comments, directMessage, Dms, Friends, friendRoom, Names, OwnProfile, Users, type ChatGameKind, type DirectMessage, type FriendRequest, type Invite, type UserLike } from "./social.js";
import { resolveTarget, type Target, type TargetName } from "./targets.js";
import type { Friend, FriendRoom, Notification, Room, UserRef } from "./types.js";
import { DEFAULT_TYPING, resolveTyping, type Typing } from "./typing.js";
import { num, plain, record, remember, str, wholeNumber } from "./util.js";
import { WatchedRooms } from "./watched.js";
import { WordsClient, type Words } from "./words.js";

const NOTIFY_MAX = 200;
const REQUESTS_MAX = 200;
const RELIST_GAP = 5000;
const ACTIVITY_TIMEOUT_MS = 8000;

export interface ConnectOptions {
  key?: string;
  target?: TargetName | Target;
  language?: string;
  typing?: Typing;
  autoplay?: boolean | AutoplayOptions;
  acceptFriends?: boolean;
  followInvites?: boolean;
  realtime?: boolean;
  keepRoomsAlive?: boolean;
  rejoinRooms?: boolean;
  clientId?: string;
}

export interface ReceivedInvite extends Invite {
  join(): Promise<GameRoom>;
}

export interface ChatGameInvite {
  id: string;
  chatId: string;
  game: ChatGameKind;
  from: UserRef;
  join(): Promise<ChatGame>;
}

export interface BotEvents extends SharedRoomEvents<Room>, SeatedEvents {
  error: Error;
  banned: void;
  capabilities: Capabilities;
  "realtime.up": void;
  "realtime.down": { code: number; retryInMs: number };
  "server.restart": { at: number };
  "server.restart.canceled": void;
  command: CommandInteraction;
  button: ButtonInteraction;
  "dm.message": DirectMessage;
  notification: Notification;
  "friend.request": FriendRequest;
  "friend.request.canceled": { id: string };
  "friend.added": UserRef;
  "friend.removed": { id: string };
  "friend.online": { id: string; name: string; status: string };
  "friend.offline": { id: string; name: string };
  "friend.room": { id: string; name: string; room: FriendRoom | null };
  "friends.ready": Friend[];
  "invite.received": ReceivedInvite;
  "chatgame.invite": ChatGameInvite;
  "chatgame.state": ChatGameEvents["state"];
  "chatgame.frame": ChatGameEvents["frame"];
  "chatgame.closed": ChatGameEvents["closed"];
}

export class WordBomb extends Emitter<BotEvents> {
  readonly rooms: Rooms;
  readonly commands: Commands;
  readonly users: Users;
  readonly dm: Dms;
  readonly friends: Friends;
  readonly comments: Comments;
  readonly profile: OwnProfile;
  readonly notifications: Notifications;
  readonly matches: Matches;
  readonly leaderboards: Leaderboards;
  readonly boards: Boards;
  readonly clans: Clans;
  readonly cosmetics: Cosmetics;
  readonly words: Words;
  readonly chatGames: ChatGames;
  readonly avatar: ImageSlot;
  readonly banner: ImageSlot;
  readonly background: ImageSlot;
  private readonly session: Session;
  private readonly http: Http;
  private readonly realtime: Realtime | null;
  private readonly client: Client;
  private readonly registry: RoomRegistry;
  private readonly commandRegistry: CommandRegistry;
  private readonly interactions: Interactions;
  private readonly watched: WatchedRooms;
  private readonly link: AppLink;
  private readonly restart: RestartNotice;
  private readonly modes: HostedGames;
  private activity: Activity | null = null;
  private readonly promptFeed: PromptFeed;
  private readonly appLanguage: AppLanguage;
  private readonly feed: NotificationFeed;
  private readonly names = new Names();
  private readonly requests = new Map<string, FriendRequest>();
  private readonly defaultLanguage: string;
  private readonly autoplayWith: AutoplayOptions | null;
  private readonly acceptFriends: boolean;
  private readonly followInvites: boolean;
  private listedAt = 0;
  private closing: Promise<void> | null = null;
  private botsOffTold = false;
  private runningTold = false;
  private readonly hub = (event: PropertyKey, payload: unknown): void => this.emit(event as keyof BotEvents, payload as never);

  static async connect(opts: ConnectOptions = {}): Promise<WordBomb> {
    const bot = new WordBomb(opts);
    await bot.session.refresh();
    await Promise.all([bot.feed.prime().catch((e: unknown) => bot.fail(e)), bot.pendingRequests().catch((e: unknown) => bot.fail(e))]);
    bot.start();
    return bot;
  }

  private constructor(opts: ConnectOptions) {
    super();
    const env = readEnv();
    const target = resolveTarget(opts.target ?? targetName(env.target));
    this.defaultLanguage = opts.language?.trim() || env.language;
    const typing = resolveTyping(DEFAULT_TYPING, opts.typing);
    this.autoplayWith = opts.autoplay === true ? {} : opts.autoplay || null;
    if (this.autoplayWith) resolveTyping(typing, this.autoplayWith.typing, "autoplay.typing");
    this.acceptFriends = opts.acceptFriends === true;
    this.followInvites = opts.followInvites === true;
    this.session = new Session(
      target,
      requireKey(opts.key ?? env.key),
      (e) => this.fail(e),
      () => this.cutOff(),
    );
    this.client = new Client(target.gameWs);
    this.session.onToken((token) => {
      this.client.auth.token = token;
    });
    this.http = new Http(this.session);
    const cid = `${opts.clientId ?? "bot"}.${randomUUID().slice(0, 8)}`;
    this.realtime = opts.realtime === false ? null : new Realtime(this.session, cid);
    this.users = new Users(this.http, this.names);
    this.dm = new Dms(this.http, this.users, this.names, this.session);
    this.friends = new Friends(this.http, this.users, this.names, this.realtime, this.session, (friends) => this.emit("friends.ready", friends));
    this.comments = new Comments(this.http, this.users, this.names, this.session);
    this.profile = new OwnProfile(this.http, this.users, this.session);
    this.notifications = new Notifications(this.http);
    this.feed = new NotificationFeed(this.notifications);
    this.matches = new Matches(this.http, this.users);
    this.leaderboards = new Leaderboards(this.http, this.users);
    this.boards = new Boards(new Http(this.session, BOARD_TIMEOUT_MS), this.session, (e) => this.fail(e));
    this.clans = new Clans(this.http);
    this.commandRegistry = new CommandRegistry(this.http, this.session, (e) => this.fail(e));
    this.commands = this.commandRegistry;
    this.interactions = new Interactions({
      realtime: this.realtime,
      session: this.session,
      commands: this.commandRegistry,
      sendToChat: (chatId, text) => this.dm.sendToChat(chatId, text),
      command: (cmd) => this.emit("command", cmd),
      button: (btn) => this.emit("button", btn),
      failed: (e) => this.fail(e),
    });
    this.watched = new WatchedRooms({ realtime: this.realtime, interactions: this.interactions, hub: this.hub, events: () => this.session.capabilities.events });
    const lobby = new Lobby(this.client, this.defaultLanguage);
    this.registry = new RoomRegistry(this.client, lobby, {
      language: this.defaultLanguage,
      keepAlive: opts.keepRoomsAlive !== false,
      typing,
      rejoin: opts.rejoinRooms !== false,
      realtime: this.realtime,
      interactions: this.interactions,
      watched: this.watched,
      hub: this.hub,
      myName: () => this.session.me.name,
      restart: (at, was) => this.restart.heard(at, was),
      canSeat: () => this.session.allows("seat"),
      failed: (e) => this.fail(e),
    });
    this.rooms = this.registry;
    this.cosmetics = new Cosmetics(this.session, (type, payload) => this.registry.broadcast(type, payload), lobby);
    this.words = new WordsClient(this.realtime, this.session, this.defaultLanguage, (e) => this.fail(e));
    this.link = new AppLink({ session: this.session, cid, failed: (e) => this.fail(e), mark: () => this.restart.mark });
    this.restart = new RestartNotice(
      () => this.link.now(),
      (at) => this.emit("server.restart", { at }),
      () => this.emit("server.restart.canceled", undefined),
    );
    this.link.on("restart", ({ at, was, asked }) => this.restart.heard(at, was, asked));
    this.modes = new HostedGames({ link: this.link, failed: (e) => this.fail(e), publish: bundlePublisher(this.session), watch: watchBundle });
    this.appLanguage = new AppLanguage({ link: this.link, failed: (e) => this.fail(e), options: (room, raw) => this.modes.optionsOf(room) ?? this.promptFeed.values(raw) });
    this.promptFeed = new PromptFeed({ link: this.link, failed: (e) => this.fail(e), language: this.appLanguage });
    this.chatGames = new ChatGames({ http: this.http, users: this.users, session: this.session, realtime: this.realtime, language: () => this.defaultLanguage, hub: this.hub });
    this.avatar = new ImageSlot(this.http, "avatar");
    this.banner = new ImageSlot(this.http, "banner");
    this.background = new ImageSlot(this.http, "background");
    this.session.onCapabilities((capabilities) => this.onCapabilities(capabilities));
  }

  get me(): Readonly<UserRef> {
    return { id: this.session.me.id, name: this.session.me.name };
  }

  get capabilities(): Readonly<Capabilities> {
    return { ...this.session.capabilities };
  }

  command(def: CommandDef, handler: CommandHandler): void {
    this.commandRegistry.define(def, handler);
  }

  mode<S extends object = Record<string, unknown>, V extends object = Record<string, unknown>, const O extends OptionDefs = {}, D = unknown>(def: ModeDef<O, D>, handler: ModeHandler<S, V, O, D>): void {
    const activity = activityOf(def?.activity);
    this.modes.define(def, handler);
    if (activity) this.activity = new Activity(activity, { games: this.modes, http: new Http(this.session, ACTIVITY_TIMEOUT_MS), me: () => this.me, failed: (e) => this.fail(e) });
  }

  prompts<const O extends OptionDefs = {}>(feeder: PromptFeeder<O>, def?: PromptsDef<O>): void {
    this.promptFeed.define(feeder, def);
  }

  language<const O extends OptionDefs = {}>(def: LanguageDef<O>): void {
    this.appLanguage.define(def);
  }

  async notify(user: UserLike, text: string): Promise<void> {
    if (!(await this.session.allows("events"))) throw new WordBombError("EVENTS_OFF", `notifications need events: ${EVENTS_OFF_TEXT}`);
    const body = plain(text, "notification text", NOTIFY_MAX);
    await this.http.post("player", "/apps/notify", { to: await this.users.resolve(user), text: body });
  }

  close(): Promise<void> {
    return (this.closing ??= this.shut());
  }

  stopWith(save: () => unknown = () => {}, opts: StopOptions = {}): void {
    if (typeof save !== "function") throw invalid("save", "must be a function");
    stopWith(() => this.close(), save, wholeNumber(opts.ms, "ms", STOP_MIN_MS, STOP_MAX_MS) ?? STOP_MS, (e) => this.fail(e));
  }

  private async shut(): Promise<void> {
    for (const game of this.chatGames.all) game.leave();
    this.activity?.close();
    this.link.close();
    await Promise.all([this.registry.leaveAll().catch(() => {}), this.boards.close()]);
    this.realtime?.close();
    this.watched.closeAll();
    await this.boards.close();
    this.session.close();
  }

  private start(): void {
    const autoplay = this.autoplayWith;
    if (autoplay) {
      this.on("room.joined", ({ room }) => {
        if (!room.watched) room.autoplay(autoplay);
      });
    }
    const rt = this.realtime;
    if (!rt) return;
    rt.on("event", ({ e, d }) => this.onRealtime(e, d));
    rt.on("up", () => {
      this.botsOffTold = false;
      this.runningTold = false;
      this.interactions.resubscribe();
      this.watched.recheck();
      this.chatGames.rejoin();
      this.emit("realtime.up", undefined);
    });
    rt.on("down", (info) => {
      if (info.code === REALTIME_CLOSE.REPLACED || info.code === REALTIME_CLOSE.SUPERSEDED) {
        this.fail(new WordBombError("REPLACED", "another connection with this key took the live connection over, so this process stopped getting DMs, invites, commands, chat games, watched rooms and bot.words. Run one process per key"));
      } else if (info.code === REALTIME_CLOSE.BENCHED) {
        this.fail(new WordBombError("RATE_LIMITED", "the server closed the live connection for a minute because this application sent too much", undefined, info.retryInMs));
      } else if (info.code === REALTIME_CLOSE.BOTS_OFF && !this.botsOffTold) {
        this.botsOffTold = true;
        this.fail(new WordBombError("BOTS_DISABLED", "bots and applications are switched off on Word Bomb right now; the live connection tries again every minute"));
      } else if (info.code === REALTIME_CLOSE.RUNNING_ELSEWHERE && !this.runningTold) {
        this.runningTold = true;
        this.fail(new WordBombError("ALREADY_RUNNING", "another process is already running with this key, so this one gets no DMs, invites, commands, chat games, watched rooms or bot.words, and tries again every minute to take over once that one stops. Run one process per key", undefined, info.retryInMs));
      }
      this.emit("realtime.down", info);
    });
    rt.on("banned", () => this.cutOff());
    rt.on("closed", () => this.chatGames.closeAll());
    rt.connect();
  }

  private onCapabilities(capabilities: Readonly<Capabilities>): void {
    if (capabilities.seat) {
      this.listedAt = 0;
      this.pendingRequests().catch((e: unknown) => this.fail(e));
    } else {
      this.friends.online.clear();
      this.chatGames.closeAll();
    }
    if (!capabilities.events) this.watched.closeAll();
    if (!capabilities.mode) this.modes.closeAll();
    this.emit("capabilities", { ...capabilities });
  }

  private cutOff(): void {
    this.chatGames.closeAll();
    this.watched.closeAll();
    this.activity?.close();
    this.link.close();
    this.emit("banned", undefined);
  }

  private fail(e: unknown): void {
    const err = e instanceof Error ? e : new WordBombError("HTTP", String(e));
    if (this.listens("error")) this.emit("error", err);
    else console.error(`[wordbomb] ${err instanceof WordBombError ? `${err.code}: ` : ""}${err.message}`);
  }

  private request(from: UserRef): void {
    if (this.requests.has(from.id)) return;
    let accepting: Promise<void> | null = null;
    const req: FriendRequest = {
      from,
      accept: () => (accepting ??= this.friends.accept(from).finally(() => this.requests.delete(from.id))),
      decline: () => {
        this.requests.delete(from.id);
        return this.friends.decline(from);
      },
    };
    remember(this.requests, from.id, req, REQUESTS_MAX);
    if (this.acceptFriends) req.accept().catch((e: unknown) => this.fail(e));
    this.emit("friend.request", req);
  }

  private async pendingRequests(): Promise<void> {
    if (!this.session.capabilities.seat || Date.now() - this.listedAt < RELIST_GAP) return;
    this.listedAt = Date.now();
    const { incoming } = await this.friends.list();
    for (const from of incoming) this.request(from);
  }

  private onInbox(d: unknown): void {
    const message = directMessage(d, this.session.me.id, this.names, this.dm);
    if (!message) return;
    const game = message.group ? null : message.game;
    if (game) {
      const ref = { id: message.id, chatId: message.chatId, game };
      this.emit("chatgame.invite", { ...ref, from: message.from, join: () => this.chatGames.join(ref) });
      return;
    }
    if (!this.interactions.dm(message)) this.emit("dm.message", message);
  }

  private onInvite(data: Record<string, unknown>): void {
    const fromId = str(data.fromId);
    if (!fromId) return;
    const from = { id: fromId, name: str(data.fromName) || this.names.friend(fromId) };
    this.names.set(from.id, from.name);
    const roomId = str(data.roomId) || null;
    let joining: Promise<GameRoom> | null = null;
    const join = () => (joining ??= roomId ? this.rooms.join(roomId) : Promise.reject(new WordBombError("INVALID", "this invite has no room")));
    if (this.followInvites && roomId && this.session.capabilities.seat) join().catch((e: unknown) => this.fail(e));
    this.emit("invite.received", { from, roomId, join });
  }

  private onRealtime(e: string, d: unknown): void {
    const data = record(d);
    const id = str(data.id);
    switch (e) {
      case "bot:cmd":
      case "bot:btn":
        this.interactions.receive(e, d);
        return;
      case "app:room":
      case "app:ev":
        this.watched.receive(e, d);
        return;
      case "cg:state":
      case "cg:tick":
        this.chatGames.receive(e, d);
        return;
      case "notif":
        this.feed
          .poll((fresh) => {
            for (const n of fresh) this.emit("notification", n);
          })
          .catch((err: unknown) => this.fail(err));
        return;
      case "inbox":
        this.onInbox(d);
        return;
      case "friends:init":
        if (num(data.requestsCount) > 0) this.pendingRequests().catch((err: unknown) => this.fail(err));
        return;
      case "friend:room": {
        if (!id) return;
        const room = friendRoom(data.room);
        const presence = this.friends.online.get(id);
        if (presence) presence.room = room;
        this.emit("friend.room", { id, name: this.names.friend(id), room });
        return;
      }
      case "friend:online": {
        if (!id) return;
        const status = str(data.status, "online");
        this.friends.online.set(id, { name: this.names.friend(id), status, room: this.friends.online.get(id)?.room ?? null });
        this.emit("friend.online", { id, name: this.names.friend(id), status });
        return;
      }
      case "friend:offline":
        if (!id) return;
        this.friends.online.delete(id);
        this.emit("friend.offline", { id, name: this.names.friend(id) });
        return;
      case "friend:request": {
        const ref = this.userRef(data.friend);
        if (ref) this.request(ref);
        return;
      }
      case "friend:request_canceled":
        if (!id) return;
        this.requests.delete(id);
        this.emit("friend.request.canceled", { id });
        return;
      case "friend:added": {
        const ref = this.userRef(data.friend);
        if (!ref) return;
        this.requests.delete(ref.id);
        this.emit("friend.added", ref);
        return;
      }
      case "friend:removed":
        if (!id) return;
        this.friends.online.delete(id);
        this.emit("friend.removed", { id });
        return;
      case "friend:invite":
        this.onInvite(data);
        return;
    }
  }

  private userRef(value: unknown): UserRef | null {
    const f = record(value);
    const id = str(f.id);
    if (!id) return null;
    const ref = { id, name: str(f.displayName) || str(f.name) || "someone" };
    this.names.set(ref.id, ref.name);
    return ref;
  }
}
