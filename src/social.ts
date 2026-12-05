import { LINK } from "./commands.js";
import { collectionFrom } from "./cosmetics.js";
import { BOT_OFF_TEXT, invalid, WordBombError } from "./errors.js";
import type { Http } from "./http.js";
import { avatarUrl } from "./media.js";
import type { Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import type { Collection, Conversation, Friend, FriendRoom, HistoryMessage, Profile, ProfilePage, UserRef } from "./types.js";
import { chatIdWith, isUserId, list, num, plain, record, remember, str, time } from "./util.js";

export type UserLike = string | UserRef;

export type ChatGameKind = "xox" | "rps" | "four" | "checkers" | "chess" | "bomb" | "pong";

export const CHAT_GAME_KINDS: readonly ChatGameKind[] = ["xox", "rps", "four", "checkers", "chess", "bomb", "pong"];

const DM_MAX = 400;
const COMMENT_MAX = 500;
const NAMES_MAX = 2000;
const LOOKUPS_MAX = 500;
const TAGS_MAX = 5;
const TAG = /^[a-z0-9-]{1,20}$/;
const SECTIONS_MAX = 4;
const SECTION_TITLE_MAX = 40;
const SECTION_TEXT_MAX = 600;
const GITHUB_SOURCE = /^https:\/\/github\.com\/[A-Za-z0-9-]+(\/[A-Za-z0-9._-]+)?\/?$/;

export class Names {
  private readonly names = new Map<string, string>();

  set(id: string, name: string): void {
    if (id && name) remember(this.names, id, name, NAMES_MAX);
  }

  get(id: string): string {
    return this.names.get(id) ?? "";
  }

  friend(id: string): string {
    return this.names.get(id) || "a friend";
  }
}

export interface Achievements {
  total: number;
  unlocked: Array<{ id: string; name: string; at: number }>;
}

export interface RankDay {
  date: string;
  rank: number;
  tier: string;
  wp: number;
}

function pageOf(value: unknown): ProfilePage | null {
  const p = record(value);
  const sections = list(p.s).map((entry) => {
    const s = record(entry);
    return { title: str(s.t), text: str(s.b) };
  });
  return sections.length || str(p.src) ? { sections, source: str(p.src) } : null;
}

export class Users {
  private readonly byName = new Map<string, string>();

  constructor(
    private readonly http: Http,
    private readonly names: Names,
  ) {}

  async resolve(ref: UserLike): Promise<string> {
    if (typeof ref !== "string") return ref.id;
    const value = ref.trim();
    if (!value) throw new WordBombError("INVALID", "empty user reference");
    if (isUserId(value)) return value;
    const cached = this.byName.get(value.toLowerCase());
    if (cached) return cached;
    const r = record(await this.http.get("player", `/profile/username/${encodeURIComponent(value)}`));
    const id = str(r.id);
    if (!id) throw new WordBombError("NOT_FOUND", `no player named ${value}`);
    remember(this.byName, value.toLowerCase(), id, LOOKUPS_MAX);
    return id;
  }

  async get(ref: UserLike): Promise<Profile> {
    const id = await this.resolve(ref);
    const r = record(await this.http.get("player", `/profile/${id}`));
    const p = record(r.p);
    const name = str(p.displayName) || str(p.username) || id;
    this.names.set(id, name);
    const clan = record(r.clan);
    return {
      id,
      name,
      username: str(p.username),
      avatar: str(p.avatar),
      avatarUrl: avatarUrl(id, str(p.avatar)),
      about: str(p.about) || str(p.aboutMe),
      exp: num(p.exp),
      wins: num(p.win),
      score: num(p.score),
      wp: num(p.wp),
      clan: str(clan.id) ? { id: str(clan.id), tag: str(clan.tag) } : null,
      isFriend: r.friend === true,
      isBot: p.bot === true,
      tags: list(p.tags).map((tag) => str(tag)).filter(Boolean),
      page: pageOf(p.page),
      raw: p,
    };
  }

  async achievements(ref: UserLike): Promise<Achievements> {
    const id = await this.resolve(ref);
    const r = record(await this.http.get("social", `/achievements/${encodeURIComponent(id)}`));
    const names = new Map(list(r.definitions).map((entry) => [str(record(entry).id), str(record(entry).name)]));
    const unlocked = list(r.unlocked).map((entry) => {
      const u = record(entry);
      const achievement = str(u.achievementId);
      return { id: achievement, name: names.get(achievement) || achievement, at: time(u.unlockedAt) };
    });
    return { total: num(r.total, unlocked.length), unlocked };
  }

  async rankHistory(ref: UserLike): Promise<RankDay[]> {
    const id = await this.resolve(ref);
    const rows = await this.http.get<unknown>("social", `/leaderboard/rank-history/${encodeURIComponent(id)}`);
    return list(rows).map((entry) => {
      const d = record(entry);
      return { date: str(d.date), rank: num(d.rank), tier: String(d.tier ?? ""), wp: num(d.wp) };
    });
  }

  async collection(ref: UserLike): Promise<Collection> {
    const id = await this.resolve(ref);
    return collectionFrom(record(await this.http.get("player", `/profile/collection/${encodeURIComponent(id)}`)));
  }
}

export interface DirectMessage {
  id: string;
  chatId: string;
  group: boolean;
  from: UserRef;
  kind: string;
  text: string | null;
  game: ChatGameKind | null;
  reply(text: string): Promise<string>;
}

export class Dms {
  constructor(
    private readonly http: Http,
    private readonly users: Users,
    private readonly names: Names,
    private readonly session: Session,
  ) {}

  async send(to: UserLike, text: string): Promise<string> {
    const id = await this.users.resolve(to);
    return this.sendToChat(chatIdWith(this.session.me.id, id), text);
  }

  async sendToChat(chatId: string, text: string): Promise<string> {
    const body = plain(text, "message", DM_MAX);
    const r = record(await this.http.post("social", `/inbox/${encodeURIComponent(chatId)}/send`, { t: body }));
    if (r.i === "0") throw new WordBombError("LINK_DROPPED", "messages with links are dropped");
    return str(r.i);
  }

  async history(withUser: UserLike, limit = 20): Promise<HistoryMessage[]> {
    const id = await this.users.resolve(withUser);
    const l = Math.min(Math.max(Math.round(limit), 1), 100);
    const r = record(await this.http.get("social", `/inbox/${chatIdWith(this.session.me.id, id)}`, { l }));
    return list(r.d)
      .map((entry) => {
        const m = record(entry);
        const kind = str(m.y, "text");
        return { id: str(m.i) || str(m._id), senderId: str(m.s), mine: str(m.s) === this.session.me.id, kind, text: kind === "text" ? str(m.t) : null };
      })
      .reverse();
  }

  async inbox(limit = 20): Promise<Conversation[]> {
    const l = Math.min(Math.max(Math.round(limit), 1), 50);
    const r = record(await this.http.get("social", "/inbox", { l }));
    return list(r.d).map((entry) => {
      const c = record(entry);
      const other = list(c.p).map(record).find((p) => str(p.id) !== this.session.me.id);
      const last = c.l ? record(c.l) : null;
      const lastKind = last ? str(last.y, "text") : "";
      if (other) this.names.set(str(other.id), str(other.displayName));
      return {
        chatId: str(c.i),
        group: !!c.g,
        with: other ? { id: str(other.id), name: str(other.displayName) } : null,
        unread: num(c.nc),
        last: last ? { senderId: str(record(last.s).id) || str(last.s), kind: lastKind, text: lastKind === "text" ? str(last.t) : null } : null,
      };
    });
  }
}

export function directMessage(d: unknown, myId: string, names: Names, dms: Dms): DirectMessage | null {
  const payload = record(d);
  const m = record(payload.m);
  const senderId = str(m.s);
  const kind = str(m.y, "text");
  if (!senderId || senderId === myId || kind === "deleted" || kind === "system") return null;
  const chatId = str(payload.i);
  const name = str(record(payload.u).n) || names.get(senderId) || "someone";
  names.set(senderId, name);
  const game = kind === "game" ? CHAT_GAME_KINDS.find((k) => k === m.t) ?? null : null;
  return {
    id: str(m.i),
    chatId,
    group: chatId.split("_").length !== 2,
    from: { id: senderId, name },
    kind,
    text: kind === "text" ? str(m.t) : null,
    game,
    reply: (text) => dms.sendToChat(chatId, text),
  };
}

export interface FriendRequest {
  from: UserRef;
  accept(): Promise<void>;
  decline(): Promise<void>;
}

export interface Invite {
  from: UserRef;
  roomId: string | null;
}

export interface InviteResult {
  delivered: boolean;
  reason: string | null;
}

export interface FriendPresence {
  name: string;
  status: string;
  room: FriendRoom | null;
}

interface Arrival {
  readonly promise: Promise<Friend[]>;
  settled: boolean;
  resolve(friends: Friend[]): void;
  reject(e: Error): void;
}

function arrival(): Arrival {
  let resolve: (friends: Friend[]) => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<Friend[]>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  promise.catch(() => {});
  const next: Arrival = {
    promise,
    settled: false,
    resolve: (friends) => {
      next.settled = true;
      resolve(friends);
    },
    reject: (e) => {
      next.settled = true;
      reject(e);
    },
  };
  return next;
}

export class Friends {
  readonly online = new Map<string, FriendPresence>();
  private arrival = arrival();
  private ended = false;

  constructor(
    private readonly http: Http,
    private readonly users: Users,
    private readonly names: Names,
    private readonly realtime: Realtime | null,
    private readonly session: Session,
    announce: (friends: Friend[]) => void,
  ) {
    if (!realtime) return;
    realtime.on("event", ({ e, d }) => {
      if (e === "friends:init") announce(this.arrived(record(d).online));
    });
    realtime.on("up", () => {
      if (this.session.capabilities.seat) return;
      this.online.clear();
      this.next().resolve([]);
    });
    realtime.on("down", () => this.next());
    const ended = () => {
      this.ended = true;
      this.next().reject(new WordBombError("REALTIME_DOWN", "the realtime connection closed for good, so no friends list is coming"));
    };
    realtime.on("closed", ended);
    realtime.on("banned", ended);
    realtime.on("replaced", ended);
  }

  ready(): Promise<Friend[]> {
    if (!this.realtime) return Promise.reject(new WordBombError("REALTIME_DOWN", "the friends list comes over the realtime connection (connect without realtime: false)"));
    if (!this.ended && !this.session.capabilities.seat) return Promise.resolve([]);
    return this.arrival.promise;
  }

  private arrived(online: unknown): Friend[] {
    this.online.clear();
    for (const entry of list(online)) {
      const f = record(entry);
      const id = str(f.id);
      if (id) this.online.set(id, { name: this.names.friend(id), status: str(f.status, "online"), room: friendRoom(f.room) });
    }
    const friends = [...this.online].map(([id, p]) => ({ id, name: p.name, online: true, status: p.status, room: p.room }));
    this.next().resolve(friends);
    return friends;
  }

  async list(): Promise<{ friends: Friend[]; incoming: UserRef[] }> {
    const [friends, requests] = await Promise.all([this.http.get("player", "/friends"), this.http.get("player", "/friends/requests")]);
    const toRef = (entry: unknown): UserRef => {
      const f = record(entry);
      const ref = { id: str(f.id), name: str(f.displayName) };
      this.names.set(ref.id, ref.name);
      return ref;
    };
    return {
      friends: list(record(friends).mapped).map((entry) => {
        const ref = toRef(entry);
        const presence = this.online.get(ref.id);
        return { ...ref, online: !!presence, status: presence?.status ?? null, room: presence?.room ?? null };
      }),
      incoming: list(record(requests).mapped).map(toRef),
    };
  }

  async accept(user: UserLike): Promise<void> {
    await this.http.post("player", "/friends/accept", { friendId: await this.users.resolve(user) });
  }

  async decline(user: UserLike): Promise<void> {
    await this.http.delete("player", "/friends/request", { friendId: await this.users.resolve(user) });
  }

  async remove(user: UserLike): Promise<void> {
    await this.http.delete("player", `/friends/${encodeURIComponent(await this.users.resolve(user))}`);
  }

  async invite(user: UserLike, roomId: string | null): Promise<InviteResult> {
    if (!this.realtime) throw new WordBombError("REALTIME_DOWN", "invites need the realtime connection (connect without realtime: false)");
    if (!(await this.session.allows("seat"))) throw new WordBombError("BOT_OFF", `invites need Bot. ${BOT_OFF_TEXT}`);
    const r = record(await this.realtime.request("friend:invite", { friendId: await this.users.resolve(user), roomId }));
    return { delivered: r.delivered === true, reason: str(r.reason) || null };
  }

  private next(): Arrival {
    if (this.arrival.settled) this.arrival = arrival();
    return this.arrival;
  }
}

export function friendRoom(value: unknown): FriendRoom | null {
  const r = record(value);
  const id = str(r.id);
  if (!id) return null;
  return { id, locked: r.locked === true || r.kind === "private", started: r.started === true, players: num(r.players) };
}

export interface Comment {
  id: string;
  profileId: string;
  parentId: string | null;
  author: UserRef;
  text: string;
  at: number;
  pinned: boolean;
  reply(text: string): Promise<Comment>;
}

export interface CommentThread extends Comment {
  replies: Comment[];
}

function commentId(comment: Comment | string): string {
  const id = typeof comment === "string" ? comment : comment.id;
  if (!/^[a-f0-9]{24}$/i.test(id)) throw invalid("comment", "must be a comment or a comment id");
  return id;
}

export class Comments {
  constructor(
    private readonly http: Http,
    private readonly users: Users,
    private readonly names: Names,
    private readonly session: Session,
  ) {}

  async list(profile?: UserLike, limit = 20): Promise<{ total: number; canComment: boolean; threads: CommentThread[] }> {
    const profileId = profile ? await this.users.resolve(profile) : this.session.me.id;
    const l = Math.min(Math.max(Math.round(limit), 1), 50);
    const r = record(await this.http.get("player", `/profile/comments/${profileId}`, { l }));
    const all = list(r.comments).map((entry) => this.toComment(record(entry), profileId));
    const threads: CommentThread[] = all.filter((c) => !c.parentId).map((c) => ({ ...c, replies: all.filter((x) => x.parentId === c.id) }));
    return { total: num(r.total, threads.length), canComment: r.canComment !== false, threads };
  }

  async post(profile: UserLike, text: string): Promise<Comment> {
    return this.create({ profileId: await this.users.resolve(profile) }, text);
  }

  async reply(to: Comment, text: string): Promise<Comment> {
    const target: Record<string, string> = { profileId: to.profileId, parentId: to.parentId ?? to.id };
    if (to.parentId) target.replyToId = to.id;
    return this.create(target, text);
  }

  async delete(comment: Comment | string): Promise<void> {
    await this.http.delete("player", `/profile/comment/delete/${commentId(comment)}`);
  }

  async pin(comment: Comment | string, on = true): Promise<boolean> {
    const id = commentId(comment).toLowerCase();
    const top = (await this.list(undefined, 1)).threads[0];
    if ((top?.pinned === true && top.id === id) === on) return on;
    return record(await this.http.post("player", `/profile/comment/pin/${id}`)).pinned === true;
  }

  private async create(target: Record<string, string>, text: string): Promise<Comment> {
    const body = plain(text, "comment", COMMENT_MAX);
    const r = record(await this.http.post("player", "/profile/comment/create", { ...target, text: body }));
    if (r.success !== true) throw new WordBombError("FORBIDDEN", `comment not posted: ${str(r.error, "unknown reason")}`);
    const c = record(r.comment);
    return this.toComment(
      { ...c, id: str(c.id), r: target.parentId ?? null, authorId: this.session.me.id, authorName: this.session.me.name, text: str(c.text, body) },
      str(target.profileId),
    );
  }

  private toComment(c: Record<string, unknown>, profileId: string): Comment {
    const comment: Comment = {
      id: str(c.id),
      profileId,
      parentId: str(c.r) || null,
      author: { id: str(c.authorId), name: str(c.authorName) },
      text: str(c.text),
      at: time(c.timestamp),
      pinned: c.pinned === true,
      reply: (text) => this.reply(comment, text),
    };
    this.names.set(comment.author.id, comment.author.name);
    return comment;
  }
}

export interface ProfileUpdate {
  displayName?: string;
  about?: string;
  tags?: string[];
  page?: ProfilePage | null;
}

function tagsOf(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalid("tags", "must be an array");
  if (value.length > TAGS_MAX) throw invalid("tags", `has ${value.length} tags, the limit is ${TAGS_MAX}`);
  const seen = new Set<string>();
  return value.map((tag, index) => {
    if (typeof tag !== "string" || !TAG.test(tag)) throw invalid(`tags[${index}]`, "must be 1 to 20 lowercase letters, digits or -");
    if (seen.has(tag)) throw invalid(`tags[${index}]`, `"${tag}" is used twice`);
    seen.add(tag);
    return tag;
  });
}

function sectionText(value: unknown, path: string, max: number): string {
  const text = plain(value, path, max);
  if (LINK.test(text)) throw invalid(path, "can't contain links (put your repository in source)");
  return text;
}

function pageBody(page: ProfilePage | null): { sections: Array<{ title: string; text: string }>; source: string } {
  if (page === null) return { sections: [], source: "" };
  const p = record(page);
  if (!Array.isArray(p.sections)) throw invalid("page.sections", "must be an array");
  if (p.sections.length > SECTIONS_MAX) throw invalid("page.sections", `has ${p.sections.length} sections, the limit is ${SECTIONS_MAX}`);
  const source = p.source === undefined ? "" : p.source;
  if (typeof source !== "string" || (source && !GITHUB_SOURCE.test(source))) throw invalid("page.source", "must be empty or a GitHub link like https://github.com/you/repo");
  const sections = p.sections.map((entry, index) => {
    const s = record(entry);
    return { title: sectionText(s.title, `page.sections[${index}].title`, SECTION_TITLE_MAX), text: sectionText(s.text, `page.sections[${index}].text`, SECTION_TEXT_MAX) };
  });
  return { sections, source };
}

export class OwnProfile {
  constructor(
    private readonly http: Http,
    private readonly users: Users,
    private readonly session: Session,
  ) {}

  get(): Promise<Profile> {
    return this.users.get(this.session.me.id);
  }

  async update(fields: ProfileUpdate): Promise<void> {
    const game: Record<string, string> = {};
    if (fields.displayName !== undefined) game.displayName = fields.displayName;
    if (fields.about !== undefined) game.aboutMe = fields.about;
    const app: Record<string, unknown> = {};
    if (fields.tags !== undefined) app.tags = tagsOf(fields.tags);
    if (fields.page !== undefined) app.page = pageBody(fields.page);
    if (Object.keys(app).length) await this.http.patch("player", "/bots/me", app);
    if (!Object.keys(game).length) return;
    const r = record(await this.http.post("game", "/profile/update", game));
    if (r.cooldown) throw new WordBombError("RATE_LIMITED", `name change on cooldown (${str(r.cooldown, String(r.cooldown))})`);
    if (r.success !== true) throw new WordBombError("FORBIDDEN", `profile not updated: ${str(r.error, "unknown reason")}`);
    if (game.displayName) this.session.me.name = game.displayName;
  }
}
