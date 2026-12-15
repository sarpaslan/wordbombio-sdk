export type ErrorCode =
  | "INVALID"
  | "AUTH_FAILED"
  | "BANNED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "HTTP"
  | "TIMEOUT"
  | "REALTIME_DOWN"
  | "REPLACED"
  | "ALREADY_RUNNING"
  | "NOT_IN_ROOM"
  | "ROOM_NOT_FOUND"
  | "JOIN_FAILED"
  | "JOIN_TOO_FAST"
  | "BOTS_NOT_ALLOWED"
  | "ALREADY_IN_ROOM"
  | "BOT_ROOM_LIMIT"
  | "BOT_OFF"
  | "EVENTS_OFF"
  | "MODE_OFF"
  | "BOTS_DISABLED"
  | "KICKED"
  | "LINK_DROPPED"
  | "NOT_YOUR_TURN"
  | "TURN_LIVE"
  | "WORDS_DOWN"
  | "QUOTA_SPENT"
  | "GAME_SERVER_DOWN";

export class WordBombError extends Error {
  override readonly name = "WordBombError";

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly status?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export const BOT_OFF_TEXT = "Bot is off for this application, its owner turns it on with the Bot toggle on the Settings page in the Applications tab";

export const EVENTS_OFF_TEXT = "events are off for this application, its owner turns them on with the Events toggle on the Settings page in the Applications tab";

export const MODE_OFF_TEXT = "Game mode is off for this application, its owner turns it on with the Game mode toggle on the Settings page in the Applications tab";

export function invalid(path: string, rule: string): WordBombError {
  return new WordBombError("INVALID", `${path} ${rule}`);
}

const REFUSALS: Record<string, [ErrorCode, string]> = {
  limited: ["RATE_LIMITED", "the server rate limited this, slow down"],
  expired: ["TIMEOUT", "the interaction expired before the answer arrived"],
  room: ["NOT_IN_ROOM", "the server isn't following this room for you yet"],
  invalid: ["INVALID", "the server refused this as invalid"],
  used: ["INVALID", "this turn already got its answer, each turn gets one"],
  none: ["NOT_FOUND", "no word fits this prompt (masked prompts never have one)"],
  down: ["WORDS_DOWN", "the server can't look words up right now, try again shortly"],
  denied: ["FORBIDDEN", "not allowed for this application"],
  stopped: ["INVALID", "no match is running"],
};

export function refusal(frame: string, reason: string): WordBombError {
  if (reason === "turn") {
    return frame === "bot:say"
      ? new WordBombError("TURN_LIVE", `${frame}: a player who would see this privately holds the live turn`)
      : new WordBombError("NOT_YOUR_TURN", `${frame}: the server hasn't seen your turn yet`);
  }
  const known = REFUSALS[reason];
  if (known) return new WordBombError(known[0], `${frame}: ${known[1]}`);
  return new WordBombError("FORBIDDEN", `the server refused ${frame}${reason ? `: ${reason}` : ""}`);
}

export const CLOSE = {
  NORMAL: 4000,
  BANNED: 4201,
  PLAYING: 4202,
  KICKED: 4203,
  JOIN_TOO_FAST: 4205,
  BOTS_NOT_ALLOWED: 4207,
  BOT_ROOM_LIMIT: 4208,
  BOT_OFF: 4209,
  ROOM_NOT_FOUND: 4212,
  AUTH_FAILED: 4215,
} as const;

export const REALTIME_CLOSE = {
  BANNED: 4201,
  TOKEN_EXPIRED: 4401,
  REPLACED: 4001,
  SUPERSEDED: 4009,
  RUNNING_ELSEWHERE: 4409,
  BENCHED: 4429,
  BOTS_OFF: 4503,
} as const;

function readError(e: unknown): { code: number; message: string } {
  if (e && typeof e === "object") {
    const code = "code" in e && typeof e.code === "number" ? e.code : 0;
    const message = "message" in e && typeof e.message === "string" ? e.message : String(e);
    return { code, message };
  }
  return { code: 0, message: String(e) };
}

export function joinError(e: unknown): WordBombError {
  if (e instanceof WordBombError) return e;
  const { code, message } = readError(e);
  switch (code) {
    case CLOSE.BANNED:
      return new WordBombError("BANNED", message || "banned from this room", code);
    case CLOSE.KICKED:
      return new WordBombError("KICKED", message || "kicked from this room", code);
    case CLOSE.JOIN_TOO_FAST:
      return new WordBombError("JOIN_TOO_FAST", message || "joined too many rooms too fast", code);
    case CLOSE.BOTS_NOT_ALLOWED:
      return new WordBombError("BOTS_NOT_ALLOWED", message || "this room does not allow bot accounts", code);
    case CLOSE.PLAYING:
      return new WordBombError("ALREADY_IN_ROOM", message || "this bot is already in that room", code);
    case CLOSE.BOT_ROOM_LIMIT:
      return new WordBombError("BOT_ROOM_LIMIT", message || "this bot is in as many rooms as it may be at once", code);
    case CLOSE.BOT_OFF:
      return new WordBombError("BOT_OFF", message || BOT_OFF_TEXT, code);
    case CLOSE.ROOM_NOT_FOUND:
      return new WordBombError("ROOM_NOT_FOUND", message || "room not found", code);
    case CLOSE.AUTH_FAILED:
      return new WordBombError("AUTH_FAILED", message || "room rejected the bot token", code);
    default:
      return new WordBombError("JOIN_FAILED", message || "could not join the room", code || undefined);
  }
}
