import { invalid, MODE_OFF_TEXT, WordBombError } from "./errors.js";
import type { AppBudget } from "./pace.js";
import { requireRealtime, type Realtime } from "./realtime.js";
import type { Session } from "./session.js";
import { list, num, record, str } from "./util.js";

const PROMPTS_MAX = 32;
const SYLLABLE_MAX = 6;
const QUESTION_MAX = 120;
const ANSWERS_MAX = 16;
const ANSWER_MAX = 32;
const PROBLEMS_MAX = 32;
const BUDGET_WAIT_MS = 2000;
const FRAME_MAX = 32 * 1024;
const ANSWER_MIN = 2;
const NO_PROMPT = "FNSHD";
const SPACE = /\s/;
const MATCHES = ["contains", "starts", "ends"] as const;

export type FeedMatch = (typeof MATCHES)[number];

export interface FedSyllable {
  syllable: string;
  match?: FeedMatch;
  language?: string;
}

export interface FedQuestion {
  question: string;
  answers: Iterable<string>;
  language?: string;
}

export type FedPrompt = FedSyllable | FedQuestion;

export interface PromptAsk {
  readonly room: string;
  readonly count: number;
  readonly languages: readonly string[];
}

type Fed = Iterable<FedPrompt> | null | undefined;

export type PromptFeeder = (ask: PromptAsk) => Fed | Promise<Fed>;

interface PromptFeedContext {
  realtime: Realtime | null;
  session: Session;
  budget: AppBudget;
  failed(e: unknown): void;
}

type Wire = Record<string, unknown>;

function shownText(text: string, question: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x200e || c === 0x200f || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return false;
    if (question && (c === 0x2028 || c === 0x2029 || (c >= 0xe000 && c <= 0xf8ff))) return false;
    if (c >= 0xdc00 && c <= 0xdfff) return false;
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = text.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) return false;
      i++;
    }
  }
  return true;
}

function isIterable(value: unknown): value is Iterable<unknown> {
  return value !== null && typeof value === "object" && typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === "function";
}

export class PromptFeed {
  private feeder: PromptFeeder | null = null;
  private stopped = false;
  private readonly busy = new Set<string>();
  private readonly problems = new Set<string>();

  constructor(private readonly ctx: PromptFeedContext) {}

  define(feeder: PromptFeeder): void {
    requireRealtime(this.ctx.realtime);
    if (this.feeder) throw new WordBombError("INVALID", "bot.prompts was already called: an application has one prompt feed");
    if (typeof feeder !== "function") throw invalid("feeder", "must be a function");
    this.feeder = feeder;
    if (!this.ctx.session.capabilities.mode) this.ctx.failed(new WordBombError("MODE_OFF", `bot.prompts feeds rooms once Game mode is on. ${MODE_OFF_TEXT}`));
  }

  receive(e: string, d: unknown): void {
    if (!this.feeder || this.stopped) return;
    const frame = record(d);
    const room = str(frame.k);
    if (!room) return;
    if (e === "am:need") this.need(room, frame);
    else if (e === "am:drop") this.dropped(room, frame);
  }

  stop(): void {
    this.stopped = true;
    this.busy.clear();
  }

  private need(room: string, frame: Record<string, unknown>): void {
    const feeder = this.feeder;
    const count = Math.min(Math.floor(num(frame.n)), PROMPTS_MAX);
    if (!feeder || count < 1 || this.busy.has(room)) return;
    const languages = Object.freeze(list(frame.languages).filter((l): l is string => typeof l === "string" && l.length > 0));
    const ask: PromptAsk = Object.freeze({ room, count, languages });
    this.busy.add(room);
    Promise.resolve()
      .then(() => feeder(ask))
      .then(
        (fed) => {
          this.busy.delete(room);
          this.send(ask, fed);
        },
        (e: unknown) => {
          this.busy.delete(room);
          this.ctx.failed(e);
        },
      );
  }

  private send(ask: PromptAsk, fed: unknown): void {
    if (this.stopped || fed === null || fed === undefined) return;
    if (!isIterable(fed) || typeof fed === "string") {
      this.report("INVALID", "the feeder returns a list of prompts (or nothing)");
      return;
    }
    const head = `{"e":"am:prompts","d":{"k":${JSON.stringify(ask.room)},"p":[`;
    const tail = "]}}";
    let body = "";
    let bytes = Buffer.byteLength(head) + tail.length;
    let count = 0;
    let extra = false;
    let full = false;
    for (const prompt of fed) {
      if (count >= ask.count) {
        extra = true;
        break;
      }
      const wire = this.wire(prompt, ask);
      if (!wire) continue;
      const json = JSON.stringify(wire);
      const size = Buffer.byteLength(json) + (count ? 1 : 0);
      if (bytes + size > FRAME_MAX) {
        full = true;
        break;
      }
      body += count ? `,${json}` : json;
      bytes += size;
      count++;
    }
    if (extra) this.report("INVALID", "the feeder returned more prompts than the room asked for (ask.count), so the ones past it weren't sent");
    if (full) this.report("INVALID", `the prompts didn't fit the server's ${FRAME_MAX} bytes for one answer, so the last ones weren't sent`);
    if (count) this.deliver(head + body + tail, Date.now() + BUDGET_WAIT_MS);
  }

  private deliver(json: string, until: number): void {
    if (this.stopped) return;
    const bytes = Buffer.byteLength(json);
    const now = Date.now();
    const wait = this.ctx.budget.wait(bytes, now);
    if (wait > 0) {
      if (now + wait > until) this.report("RATE_LIMITED", "prompts waited too long for the application's frame and byte budget and were dropped");
      else setTimeout(() => this.deliver(json, until), wait);
      return;
    }
    if (this.ctx.realtime?.sendRaw(json)) this.ctx.budget.take(bytes, now);
  }

  private wire(prompt: unknown, ask: PromptAsk): Wire | null {
    const r = record(prompt);
    const out: Wire = {};
    if (r.language !== undefined) {
      if (typeof r.language !== "string" || !ask.languages.includes(r.language)) return this.skip(`a prompt for language ${String(r.language)} went to a room that plays ${ask.languages.join(", ")}`);
      out.l = r.language;
    }
    if (typeof r.syllable === "string" && r.question === undefined) {
      const s = r.syllable.trim();
      if (!s || [...s.normalize("NFC").toUpperCase()].length > SYLLABLE_MAX) return this.skip(`syllable ${JSON.stringify(r.syllable)} is 1 to ${SYLLABLE_MAX} letters`);
      if (SPACE.test(s) || !shownText(s, false)) return this.skip("a syllable can't hold spaces or control characters");
      if (r.match !== undefined && !MATCHES.includes(r.match as FeedMatch)) return this.skip(`match is one of ${MATCHES.join(", ")}`);
      return { s, ...(r.match !== undefined && r.match !== "contains" ? { m: r.match } : {}), ...out };
    }
    if (typeof r.question === "string" && r.syllable === undefined) {
      const q = r.question.trim();
      if (!q || q.length > QUESTION_MAX) return this.skip(`question is 1 to ${QUESTION_MAX} characters`);
      if (q === NO_PROMPT || q.startsWith("#") || q.includes("://") || !shownText(q, true)) return this.skip("a question can't start with #, hold a link or hold control characters");
      const answers = isIterable(r.answers) && typeof r.answers !== "string" ? [...r.answers] : [];
      if (!answers.length || answers.length > ANSWERS_MAX) return this.skip(`a question has 1 to ${ANSWERS_MAX} answers`);
      const a: string[] = [];
      for (const answer of answers) {
        if (typeof answer !== "string" || !answer || answer.length > ANSWER_MAX) return this.skip(`answers are 1 to ${ANSWER_MAX} characters each`);
        const text = answer.trim();
        if (text.length < ANSWER_MIN) continue;
        if (!shownText(text, false)) return this.skip("answers can't hold control characters");
        a.push(text);
      }
      if (!a.length) return this.skip(`a question needs an answer of at least ${ANSWER_MIN} characters`);
      return { q, a, ...out };
    }
    return this.skip("a prompt is { syllable, match?, language? } or { question, answers, language? }");
  }

  private skip(text: string): null {
    this.report("INVALID", `${text}, so it wasn't sent`);
    return null;
  }

  private dropped(room: string, frame: Record<string, unknown>): void {
    const reason = str(frame.reason) || "unknown";
    const at = list(frame.i).filter((i): i is number => typeof i === "number");
    const which = at.length ? ` at ${at.join(", ")}` : "";
    switch (reason) {
      case "limited":
        this.report("RATE_LIMITED", "the server dropped prompts: the application sent more frames or bytes than it may");
        return;
      case "unasked":
        if (at.length) this.report("INVALID", `the server dropped prompts past the count the room asked for${which}`);
        else this.report("INVALID", "the server dropped prompts the room wasn't waiting for: answer each ask once, before the room asks again");
        return;
      case "full":
        this.report("RATE_LIMITED", "Word Bomb's store is full right now, so prompts were dropped; the room asks again");
        return;
      case "busy":
        this.report("RATE_LIMITED", "Word Bomb is busy right now, so prompts were dropped; the room asks again");
        return;
      case "room":
        this.report("INVALID", `room ${room} doesn't take prompts from this application any more`);
        return;
      default:
        this.report("INVALID", `the server refused prompts${which} (${reason}): check lengths, languages and that shown text has no links`);
    }
  }

  private report(code: "INVALID" | "RATE_LIMITED", text: string): void {
    if (this.problems.has(text)) return;
    if (this.problems.size >= PROBLEMS_MAX) this.problems.clear();
    this.problems.add(text);
    this.ctx.failed(new WordBombError(code, `prompt feed: ${text}`));
  }
}
