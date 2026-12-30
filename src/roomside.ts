import { invalid } from "./errors.js";
import type { AppLimits } from "./link.js";
import { applyPatch, type Patch } from "./patch.js";
import { list, record, str } from "./util.js";

const DATA_BYTES = 2048;
const DATA_DEPTH = 8;
const DATA_KEY_MAX = 64;
const LF = 10;

export const UNSENDABLE = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u;

const TLDS = "(?:com|gg|io|net|org|fun|xyz|dev|app|me|tv|cc|co|us|uk|ru|de|fr|pro|link|click|info|biz|ws|top|site|online|live|store|space|tech|world)";
const STRIP = /[\u{0}-\u{9}\u{B}-\u{1F}\u{7F}-\u{A0}\u{200B}\u{200C}\u{202A}-\u{202E}\u{2066}-\u{2069}\u{FEFF}]|\u{200D}(?:(?<!\p{Extended_Pictographic}[\u{FE0F}\p{Emoji_Modifier}]?\u{200D})|(?!\p{Extended_Pictographic}))/gu;
const MASK = new RegExp(`https?:\\/\\/\\S+|(?<![-.a-z0-9])[-.a-z0-9]*\\.${TLDS}\\b[-.a-z0-9]*|p(?:a?[e3\u00e9\u00e8\u00ea]|\u00e6|\u00e4)\\u{301}?d[o0\u00f3\u00f2](?:(?:ph|f)[i1\u00edy]l|-?crimin)[\\p{L}\\p{M}\\p{N}]*`, "giu");

export const SERVER_LIMITS: AppLimits = { details: 4, byteParts: 64, frames: 60, events: 60, bytes: 196_608, seatBytes: 65_536, seatFrames: 60, appFrames: 1_000, appBytes: 1_048_576, appEgress: 8_388_608, appSends: 6_000, rooms: 16, stateMax: 131_072, viewMax: 32_768, eventMax: 32_768, frameMax: 163_840, controlMax: 32_768, controlBytes: 262_144, checkMs: 2_000, logPatches: 64, logBytes: 16_384, targets: 64, byteFrames: 60, byteMax: 4_096, inFrames: 30, inMax: 128, keepMax: 16_384 };

export interface MatchOutcome {
  ranking: string[];
  outcome?: "win" | "loss";
  scores?: Record<string, number>;
}

export interface BytePart {
  to: string[];
  body: Uint8Array;
}

export type AppFrame =
  | { kind: "state" }
  | { kind: "views"; sids: string[] }
  | { kind: "event"; name: string; data: unknown; to: string[] | null }
  | { kind: "bytes"; body: Uint8Array; to: string[] | null }
  | { kind: "parts"; parts: BytePart[] }
  | { kind: "kept" };

function received(value: unknown, left: number): unknown {
  if (typeof value === "string") {
    if (UNSENDABLE.test(value)) throw invalid("data", "holds a control (newlines included), bidi or unpaired surrogate character, which wb.send refuses");
    return value.trim();
  }
  if (typeof value !== "object" || value === null) return value;
  if (left <= 0) throw invalid("data", `nests more than ${DATA_DEPTH} deep, which wb.send refuses`);
  if (Array.isArray(value)) return value.map((item) => received(item, left - 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (key.length > DATA_KEY_MAX || key === "__proto__" || UNSENDABLE.test(key)) throw invalid("data", `has a key wb.send refuses: up to ${DATA_KEY_MAX} characters, not __proto__, no control characters`);
      return [key, received(item, left - 1)];
    }),
  );
}

export function inputData(data: unknown): unknown {
  if (data === undefined) return undefined;
  const text = JSON.stringify(data);
  if (text === undefined || Buffer.byteLength(text) > DATA_BYTES) throw invalid("data", `is JSON of at most ${DATA_BYTES} bytes, as wb.send takes`);
  return received(JSON.parse(text), DATA_DEPTH);
}

export function cleanText(text: string): string {
  return text.replace(STRIP, "").replace(MASK, "***").trim();
}

function cleaned(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(cleaned);
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (cleanText(key) !== key) throw invalid("data", "has a key the server refuses");
      return [key, cleaned(item)];
    }),
  );
}

export function cleanData(data: unknown): unknown {
  return cleaned(inputData(data));
}

export function outcomeOf(body: Readonly<Record<string, unknown>>, played: ReadonlySet<string>): MatchOutcome | "aborted" {
  const sent = list(body.r).map((sid) => str(sid));
  const ranking = sent.filter((sid) => played.has(sid));
  const outcome = body.out === "win" || body.out === "loss" ? body.out : undefined;
  if (!sent.length && !outcome) return "aborted";
  const scores = body.sc === undefined ? undefined : (Object.fromEntries(Object.entries(record(body.sc)).filter(([sid]) => ranking.includes(sid))) as Record<string, number>);
  return { ranking, ...(outcome ? { outcome } : {}), ...(scores ? { scores } : {}) };
}

export function byteRecord(sid: string, data: Uint8Array): Uint8Array {
  const sidBytes = Buffer.from(sid, "latin1");
  const out = new Uint8Array(2 + sidBytes.length + data.length);
  out[0] = sidBytes.length;
  out.set(sidBytes, 1);
  out[1 + sidBytes.length] = data.length;
  out.set(data, 2 + sidBytes.length);
  return out;
}

export function bytePart(to: readonly string[], body: Uint8Array): Uint8Array {
  let head = 3;
  for (const sid of to) head += 1 + sid.length;
  const out = new Uint8Array(head + body.length);
  let at = 0;
  out[at++] = to.length;
  for (const sid of to) {
    out[at++] = sid.length;
    for (let i = 0; i < sid.length; i++) out[at++] = sid.charCodeAt(i);
  }
  out[at++] = body.length >> 8;
  out[at++] = body.length & 255;
  out.set(body, at);
  return out;
}

export function byteParts(body: Uint8Array): BytePart[] {
  const out: BytePart[] = [];
  for (let at = 0; at < body.length; ) {
    const to: string[] = [];
    for (let left = body[at++] ?? 0; left > 0; left--) {
      const end = at + 1 + (body[at] ?? 0);
      to.push(String.fromCharCode(...body.subarray(at + 1, end)));
      at = end;
    }
    const from = at + 2;
    at = from + (((body[at] ?? 0) << 8) | (body[at + 1] ?? 0));
    out.push({ to, body: new Uint8Array(body.subarray(from, at)) });
  }
  return out;
}

function headOf(frame: string | Uint8Array): string[] {
  return (typeof frame === "string" ? frame.slice(0, frame.indexOf("\n")) : Buffer.from(frame.subarray(0, frame.indexOf(LF))).toString()).split(" ");
}

export function kindOf(frame: string | Uint8Array): string {
  return headOf(frame)[0] ?? "";
}

export function keyOf(frame: string | Uint8Array): string {
  return headOf(frame)[1] ?? "";
}

export class RoomLog {
  state: unknown = undefined;
  kept: Uint8Array | null = null;
  readonly views = new Map<string, unknown>();

  static after(from: RoomLog): RoomLog {
    const log = new RoomLog();
    log.state = from.state;
    log.kept = from.kept;
    for (const [sid, view] of from.views) log.views.set(sid, view);
    return log;
  }

  resume(): Record<string, unknown> {
    return { resume: true, state: { f: this.state }, views: Object.fromEntries([...this.views].map(([sid, f]) => [sid, { f }])) };
  }

  take(frame: string | Uint8Array): AppFrame | null {
    const bytes = Buffer.from(frame);
    const end = bytes.indexOf(LF);
    const [kind = "", , ...rest] = bytes.subarray(0, end).toString().split(" ");
    const body = bytes.subarray(end + 1);
    const to = (sids = ""): string[] | null => (sids ? sids.split(",") : null);
    switch (kind) {
      case "f":
        this.state = JSON.parse(body.toString());
        return { kind: "state" };
      case "p":
        this.state = applyPatch(this.state, list(JSON.parse(body.toString())) as Patch[]);
        return { kind: "state" };
      case "v":
        return { kind: "views", sids: this.takeViews(body) };
      case "e":
        return { kind: "event", name: rest[0] ?? "", data: body.length ? JSON.parse(body.toString()) : undefined, to: to(rest[1]) };
      case "b":
        return { kind: "bytes", body: new Uint8Array(body), to: to(rest[0]) };
      case "bb":
        return { kind: "parts", parts: byteParts(body) };
      case "k":
        this.kept = new Uint8Array(body);
        return { kind: "kept" };
    }
    return null;
  }

  private takeViews(body: Buffer): string[] {
    const sids: string[] = [];
    for (let at = 0; at < body.length; ) {
      const end = body.indexOf(LF, at);
      const [sid = "", kind = "", size = "0"] = body.subarray(at, end).toString().split(" ");
      const from = end + 1;
      const value = JSON.parse(body.subarray(from, from + Number(size)).toString());
      this.views.set(sid, kind === "f" ? value : applyPatch(this.views.get(sid), list(value) as Patch[]));
      sids.push(sid);
      at = from + Number(size);
    }
    return sids;
  }
}
