import { WordBombError } from "./errors.js";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface GameClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
  every(ms: number, fn: () => void): () => void;
}

export const REAL_CLOCK: GameClock = {
  now: () => Math.round(performance.timeOrigin + performance.now()),
  after: (ms, fn) => {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  every: (ms, fn) => {
    const timer = setInterval(fn, ms);
    return () => clearInterval(timer);
  },
};

export function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

export function num(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function epochMs(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function time(value: unknown): number {
  if (typeof value === "number") return value;
  const parsed = Date.parse(str(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

export function plain(value: unknown, what: string, max: number): string {
  if (typeof value !== "string") throw new WordBombError("INVALID", `${what} must be a string`);
  const text = value.trim();
  if (!text) throw new WordBombError("INVALID", `${what} is empty`);
  if (text.length > max) throw new WordBombError("INVALID", `${what} is ${text.length} characters, the limit is ${max}`);
  return text;
}

export function wholeNumber(value: number | undefined, what: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < min || value > max) throw new WordBombError("INVALID", `${what} must be a whole number from ${min} to ${max}`);
  return value;
}

export function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

export function oncePerText(): (text: string) => boolean {
  const seen = new Set<string>();
  return (text) => {
    if (seen.has(text)) return false;
    if (seen.size >= 32) seen.clear();
    seen.add(text);
    return true;
  };
}

export async function readBody(res: Response): Promise<{ data: unknown; text: string }> {
  const text = await res.text();
  if (!text) return { data: null, text };
  try {
    return { data: JSON.parse(text), text };
  } catch {
    return { data: text, text };
  }
}

export function errorText(data: unknown): string | null {
  const body = record(data);
  for (const key of ["error", "e", "message"]) {
    const value = body[key];
    if (typeof value === "string" && value) return value;
  }
  return null;
}

export function httpError(what: string, res: Response, data: unknown, text: string): WordBombError {
  const html = text.trimStart().startsWith("<");
  const reason = errorText(data) ?? (html ? /<pre>([^<]*)<\/pre>/i.exec(text)?.[1] ?? res.statusText : text.slice(0, 200) || res.statusText);
  const message = `${what} ${res.status}: ${reason}`;
  if (res.status === 429) {
    const seconds = Number(res.headers.get("retry-after"));
    return new WordBombError("RATE_LIMITED", message, 429, Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined);
  }
  if (res.status === 400) return new WordBombError("INVALID", message, 400);
  if (res.status === 401) return new WordBombError("AUTH_FAILED", message, 401);
  if (res.status === 403) return new WordBombError("FORBIDDEN", message, 403);
  if (res.status === 404) return new WordBombError("NOT_FOUND", message, 404);
  return new WordBombError("HTTP", message, res.status);
}

export function chatIdWith(myId: string, userId: string): string {
  return [myId, userId].sort().join("_");
}

export function isUserId(ref: string): boolean {
  return /^\d{17,20}$/.test(ref) || (/^[A-Za-z0-9]{28}$/.test(ref) && /[A-Z]/.test(ref));
}
