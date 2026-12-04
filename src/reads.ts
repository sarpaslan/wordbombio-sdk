import { invalid, WordBombError } from "./errors.js";
import type { Http } from "./http.js";
import type { UserLike, Users } from "./social.js";
import type { UserRef } from "./types.js";
import { list, num, record, str, time, wholeNumber } from "./util.js";

const OBJECT_ID = /^[0-9a-f]{24}$/i;
const BOARD = /^[A-Za-z0-9_-]{3,100}$/;
const MATCHES_MAX = 20;
const BOARD_PAGE_MAX = 50;
const BOARD_OFFSET_MAX = 950;

export interface MatchStats {
  words: number;
  wrong: number;
  wpm: number;
  combo: number;
  xp: number;
  longest: string;
  won: boolean;
  place: number;
  language: string;
}

export interface MatchPlayer extends UserRef {
  avatar: string;
  stats: MatchStats | null;
}

interface MatchHead {
  id: string;
  mode: number;
  language: string;
  scenario: number;
  ranked: boolean;
  startedAt: number;
  endedAt: number;
  turns: number;
  winner: string | null;
  name: string | null;
}

export interface Match extends MatchHead {
  players: MatchPlayer[];
}

export interface MatchSummary extends MatchHead {
  won: boolean;
  stats: MatchStats | null;
  players: UserRef[];
}

export interface MatchPage {
  matches: MatchSummary[];
  total: number;
  page: number;
  pages: number;
}

export interface MatchQuery {
  limit?: number;
  page?: number;
  mode?: number;
  language?: string;
  with?: UserLike;
}

function statsOf(value: unknown): MatchStats | null {
  if (!value || typeof value !== "object") return null;
  const s = record(value);
  return {
    words: num(s.correct_words),
    wrong: num(s.wrong_words),
    wpm: Math.round(num(s.wpm)),
    combo: num(s.combo),
    xp: num(s.xp),
    longest: str(s.longest_word),
    won: s.win === true,
    place: num(s.defeated),
    language: str(s.locale),
  };
}

function headOf(row: Record<string, unknown>): MatchHead {
  const m = record(row.match);
  return {
    id: str(m._id) || str(row._id),
    mode: num(m.mode),
    language: str(m.locale),
    scenario: num(m.scenario),
    ranked: m.ranked === true,
    startedAt: time(m.startTime),
    endedAt: time(m.endTime),
    turns: num(m.turn),
    winner: str(m.winner) || null,
    name: str(row.name) || null,
  };
}

function refs(row: Record<string, unknown>): Array<UserRef & { avatar: string }> {
  return list(row.playerDetails).map((entry) => {
    const p = record(entry);
    return { id: str(p.id), name: str(p.displayName) || str(p.userName), avatar: str(p.avatar) };
  });
}

export class Matches {
  constructor(
    private readonly http: Http,
    private readonly users: Users,
  ) {}

  async list(user: UserLike, query: MatchQuery = {}): Promise<MatchPage> {
    const playerId = await this.users.resolve(user);
    const r = record(
      await this.http.get("player", "/match/history", {
        playerId,
        limit: wholeNumber(query.limit, "limit", 1, MATCHES_MAX),
        page: wholeNumber(query.page, "page", 1, 10000),
        gameMode: wholeNumber(query.mode, "mode", 0, 1000),
        locale: query.language,
        withPlayer: query.with === undefined ? undefined : await this.users.resolve(query.with),
        minimal: true,
      }),
    );
    const matches = list(r.matches).map((entry) => {
      const row = record(entry);
      const head = headOf(row);
      const stats = statsOf(record(record(row.match).stats)[playerId]);
      return { ...head, won: head.winner === playerId || !!stats?.won, stats, players: refs(row).map(({ id, name }) => ({ id, name })) };
    });
    return { matches, total: num(r.totalCount, num(r.total)), page: num(r.currentPage, num(r.page, 1)), pages: num(r.totalPages) };
  }

  async get(matchId: string): Promise<Match> {
    if (!OBJECT_ID.test(matchId)) throw invalid("matchId", "must be a 24 character match id");
    const row = record(await this.http.get("player", `/match/${matchId}`));
    const stats = record(record(row.match).stats);
    return { ...headOf(row), players: refs(row).map((p) => ({ ...p, stats: statsOf(stats[p.id]) })) };
  }
}

export interface LeaderboardRow extends UserRef {
  avatar: string;
  score: number;
  raw: Record<string, unknown>;
}

export interface LeaderboardPage {
  rows: LeaderboardRow[];
  total: number;
  hasMore: boolean;
}

export interface LeaderboardQuery {
  offset?: number;
  limit?: number;
  language?: string;
  friends?: boolean;
}

function board(id: string): string {
  if (!BOARD.test(id)) throw invalid("board", `"${id.slice(0, 32)}" is not a leaderboard id like variable-win or score-wpm`);
  return encodeURIComponent(id);
}

function rowOf(entry: unknown): LeaderboardRow {
  const r = record(entry);
  return { id: str(r.id), name: str(r.displayName), avatar: str(r.avatar), score: num(r.score), raw: r };
}

export class Leaderboards {
  constructor(
    private readonly http: Http,
    private readonly users: Users,
  ) {}

  async page(id: string, query: LeaderboardQuery = {}): Promise<LeaderboardPage> {
    const r = record(
      await this.http.get("social", `/leaderboard/${board(id)}/page`, {
        offset: wholeNumber(query.offset, "offset", 0, BOARD_OFFSET_MAX),
        limit: wholeNumber(query.limit, "limit", 1, BOARD_PAGE_MAX),
        locale: query.language,
        friendsOnly: query.friends ? "true" : undefined,
      }),
    );
    return { rows: list(r.data).map(rowOf), total: num(r.total), hasMore: r.hasMore === true };
  }

  async position(id: string, user: UserLike, query: { language?: string } = {}): Promise<{ position: number; score: number } | null> {
    const path = `/leaderboard/${board(id)}/position/${encodeURIComponent(await this.users.resolve(user))}`;
    const r = await this.http.get<unknown>("social", path, { locale: query.language });
    if (!r || typeof r !== "object") return null;
    const p = record(r);
    return { position: num(p.position), score: num(p.score) };
  }

  async top(id: string): Promise<LeaderboardRow[]> {
    return list(await this.http.get<unknown>("social", `/leaderboard/${board(id)}/top`)).map(rowOf);
  }
}

export interface ClanSummary {
  id: string;
  name: string;
  tag: string;
  about: string;
  memberCount: number;
  maxMembers: number;
  exp: number;
  leader: string;
  createdAt: number;
  raw: Record<string, unknown>;
}

export interface ClanMember extends UserRef {
  avatar: string;
  role: string;
  exp: number;
}

export interface Clan extends ClanSummary {
  members: ClanMember[];
}

function summaryOf(value: unknown): ClanSummary {
  const c = record(value);
  return {
    id: str(c._id) || str(c.id),
    name: str(c.name),
    tag: str(c.tag),
    about: str(c.about),
    memberCount: num(c.memberCount, list(c.members).length),
    maxMembers: num(c.maxMembers),
    exp: num(c.exp),
    leader: str(c.leader),
    createdAt: time(c.createdAt),
    raw: c,
  };
}

function clanOf(value: unknown): Clan {
  return {
    ...summaryOf(value),
    members: list(record(value).members).map((entry) => {
      const m = record(entry);
      return { id: str(m.id), name: str(m.name), avatar: str(m.avatar), role: str(m.role), exp: num(m.exp) };
    }),
  };
}

export class Clans {
  constructor(private readonly http: Http) {}

  async get(clanId: string): Promise<Clan> {
    if (!OBJECT_ID.test(clanId)) throw invalid("clanId", "must be a 24 character clan id");
    const r = record(await this.http.get("social", `/clan/${clanId}`));
    if (!r.clan || typeof r.clan !== "object") throw new WordBombError("NOT_FOUND", `no clan ${clanId}`);
    return clanOf(r.clan);
  }

  async search(query: string): Promise<ClanSummary[]> {
    const q = query.trim();
    if (q.length < 2) throw invalid("query", "must be at least 2 characters");
    return list(record(await this.http.get("social", "/clan/search", { q })).clans).map(summaryOf);
  }
}
