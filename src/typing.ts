import { invalid } from "./errors.js";
import { upperFor } from "./feed.js";
import { record } from "./util.js";

export interface Typing {
  speed?: number;
  jitter?: number;
  typos?: number;
  typoPause?: number;
}

export type KeyEdit = { t: "r"; w: "" } | { t: "a"; a: string } | { t: "d"; l: number };

export interface Keystroke {
  gap: number;
  edit: KeyEdit;
}

export const KEY_GAP_MIN = 50;
export const TYPING_MARGIN = 500;

export const DEFAULT_TYPING: Readonly<Required<Typing>> = { speed: 300, jitter: 0, typos: 0, typoPause: 250 };

const RANGES: Record<keyof Typing, [number, number]> = {
  speed: [60, 1200],
  jitter: [0, 0.6],
  typos: [0, 0.2],
  typoPause: [80, 800],
};

const KEYS: Array<keyof Typing> = ["speed", "jitter", "typos", "typoPause"];

const QWERTY: Record<string, string> = {
  q: "wa", w: "qeas", e: "wrsd", r: "etdf", t: "ryfg", y: "tugh", u: "yihj", i: "uojk", o: "ipkl", p: "ol",
  a: "qwsz", s: "weadzx", d: "ersfxc", f: "rtdgcv", g: "tyfhvb", h: "yugjbn", j: "uihknm", k: "iojlm", l: "opk",
  z: "asx", x: "sdzc", c: "dfxv", v: "fgcb", b: "ghvn", n: "hjbm", m: "jkn",
};

export function resolveTyping(base: Readonly<Required<Typing>>, patch: unknown, what = "typing"): Required<Typing> {
  const out = { ...base };
  if (patch === undefined) return out;
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw invalid(what, "must be an object like { speed, jitter, typos, typoPause }");
  for (const [name, value] of Object.entries(record(patch))) {
    const key = KEYS.find((k) => k === name);
    if (!key) throw invalid(`${what}.${name}`, "is not a typing option, use speed, jitter, typos or typoPause");
    if (value === undefined) continue;
    if (typeof value !== "number" || Number.isNaN(value)) throw invalid(`${what}.${key}`, "must be a number");
    const [min, max] = RANGES[key];
    out[key] = Math.min(Math.max(value, min), max);
  }
  return out;
}

export function keyDelay(speed: number): number {
  return 60000 / speed;
}

function neighbours(ch: string): string {
  return QWERTY[ch.toLowerCase()] ?? "";
}

function wrongKey(ch: string): string {
  const near = neighbours(ch);
  const key = near[Math.floor(Math.random() * near.length)] ?? "";
  return ch === ch.toLowerCase() ? key : key.toUpperCase();
}

function slipAt(chars: string[], typos: number): number {
  if (!(Math.random() < typos)) return -1;
  const spots = chars.flatMap((ch, i) => (neighbours(ch) ? [i] : []));
  return spots[Math.floor(Math.random() * spots.length)] ?? -1;
}

function gapOf(ms: number, jitter: number): number {
  return Math.max(KEY_GAP_MIN, ms * (1 - jitter + Math.random() * 2 * jitter));
}

export function planTyping(text: string, typing: Required<Typing>, language: string, budgetMs: number): Keystroke[] {
  const chars = [...text];
  const delay = keyDelay(typing.speed);
  const slip = slipAt(chars, typing.typos);
  const keys: Keystroke[] = [];
  chars.forEach((a, i) => {
    if (i === slip) {
      keys.push({ gap: gapOf(delay, typing.jitter), edit: { t: "a", a: wrongKey(a) } });
      keys.push({ gap: gapOf(typing.typoPause, typing.jitter), edit: { t: "d", l: upperFor(chars.slice(0, i).join(""), language).length } });
    }
    keys.push({ gap: gapOf(delay, typing.jitter), edit: { t: "a", a } });
  });
  if (keys.reduce((sum, key) => sum + key.gap, 0) <= budgetMs) return keys;
  const gap = Math.max(KEY_GAP_MIN, Math.min(delay, budgetMs / chars.length));
  return chars.map((a) => ({ gap, edit: { t: "a", a } }));
}
