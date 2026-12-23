import { invalid, WordBombError } from "./errors.js";
import type { AppLink } from "./link.js";
import { ModeOptions, type OptionDefs, type OptionValues } from "./options.js";
import { reasonOf } from "./realtime.js";
import { list, num, oncePerText, REAL_CLOCK, record, remember, str } from "./util.js";

const PROMPTS_MAX = 32;
const SYLLABLE_MAX = 6;
const QUESTION_MAX = 120;
const ANSWERS_MAX = 16;
const ANSWER_MAX = 32;
const COUNT_MAX = 1_000_000;
const BUDGET_WAIT_MS = 2000;
const FEEDER_MS = 20_000;
const ANSWERED_ROOMS = 64;
const ANSWER_MIN = 2;
const NO_PROMPT = "FNSHD";
const SPACE = /\s/;
export const MATCHES = ["contains", "starts", "ends"] as const;

export type FeedMatch = (typeof MATCHES)[number];

export interface FedSyllable {
  syllable: string;
  match?: FeedMatch;
  count?: number;
  language?: string;
}

export interface FedQuestion {
  question: string;
  answers: Iterable<string>;
  language?: string;
}

export type FedPrompt = FedSyllable | FedQuestion;

export interface PromptAsk<O extends OptionDefs = {}> {
  readonly room: string;
  readonly count: number;
  readonly languages: readonly string[];
  readonly options: OptionValues<O>;
}

export interface PromptsDef<O extends OptionDefs = {}> {
  options?: O;
}

type Fed = Iterable<FedPrompt> | null | undefined;

export type PromptFeeder<O extends OptionDefs = {}> = (ask: PromptAsk<O>) => Fed | Promise<Fed>;

type Asked = Omit<PromptAsk, "options">;

interface PromptLanguage {
  shape(text: string): string | null;
  fits(shaped: string): boolean;
}

interface PromptFeedContext {
  link: AppLink;
  failed(e: unknown): void;
  language: PromptLanguage;
}

type Wire = Record<string, unknown>;

interface Sent {
  language: string;
  text: string;
}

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
  private feeder: ((ask: Asked, values: unknown) => Fed | Promise<Fed>) | null = null;
  private options = ModeOptions.of(undefined);
  private refusedOptions = false;
  private readonly busy = new Map<string, number>();
  private readonly answered = new Map<string, Sent[]>();
  private readonly doubts = new Map<string, Sent[]>();
  private readonly firstTime = oncePerText();

  constructor(private readonly ctx: PromptFeedContext) {
    ctx.link.on("frame", (frame) => this.receive(frame));
  }

  define<O extends OptionDefs>(feeder: PromptFeeder<O>, def: PromptsDef<O> = {}): void {
    if (this.feeder) throw new WordBombError("INVALID", "bot.prompts was already called: an application has one prompt feed");
    if (typeof feeder !== "function") throw invalid("feeder", "must be a function");
    const options = ModeOptions.of(def?.options);
    const wire = options.wire;
    if (wire) {
      this.ctx.link.greet(
        () => (this.refusedOptions ? null : { options: wire }),
        (reply) => {
          if (reasonOf(reply) !== "options") return null;
          this.refusedOptions = true;
          return options.refused(str(reply.at));
        },
      );
      this.ctx.link.hello();
    }
    this.options = options;
    this.feeder = (ask, values) => feeder(Object.freeze({ ...ask, options: options.read(values) as OptionValues<O> }));
    this.ctx.link.use("bot.prompts feeds rooms");
  }

  values(raw: unknown): Readonly<Record<string, unknown>> {
    return this.options.read(raw);
  }

  private receive(frame: Record<string, unknown>): void {
    if (!this.feeder) return;
    const room = str(frame.k);
    if (!room) return;
    if (frame.t === "need") this.need(room, frame);
    else if (frame.t === "drop" && frame.kind === "prompts") this.dropped(room, frame);
  }

  private need(room: string, frame: Record<string, unknown>): void {
    const feeder = this.feeder;
    const count = Math.min(Math.floor(num(frame.n)), PROMPTS_MAX);
    const id = frame.i;
    if (!feeder || count < 1 || !Number.isSafeInteger(id)) return;
    const languages = Object.freeze(list(frame.languages).filter((l): l is string => typeof l === "string" && l.length > 0));
    for (const sent of this.doubts.get(room) ?? []) if (languages.includes(sent.language)) this.refused(sent);
    this.doubts.delete(room);
    const now = REAL_CLOCK.now();
    const since = this.busy.get(room);
    if (since !== undefined && now - since < FEEDER_MS) return;
    if (since !== undefined) this.report("TIMEOUT", `a feeder call hadn't finished after ${FEEDER_MS / 1000} seconds, so its room asks again without it: put a time limit on what it waits for`);
    const ask: Asked = { room, count, languages };
    this.busy.set(room, now);
    const done = () => this.busy.get(room) === now && this.busy.delete(room);
    Promise.resolve()
      .then(() => feeder(ask, frame.o))
      .then(
        (fed) => {
          if (done()) this.send(ask, id, fed);
        },
        (e: unknown) => {
          done();
          this.ctx.failed(e);
        },
      );
  }

  private send(ask: Asked, id: unknown, fed: unknown): void {
    const limits = this.ctx.link.limits;
    if (!limits || fed === null || fed === undefined) return;
    if (!isIterable(fed) || typeof fed === "string") {
      this.report("INVALID", "the feeder returns a list of prompts (or nothing)");
      return;
    }
    const head = `{"t":"prompts","k":${JSON.stringify(ask.room)},"i":${JSON.stringify(id)},"p":[`;
    const tail = "]}";
    let body = "";
    let bytes = Buffer.byteLength(head) + tail.length;
    let count = 0;
    const sent: Sent[] = [];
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
      if (bytes + size > limits.controlMax) {
        full = true;
        break;
      }
      body += count ? `,${json}` : json;
      bytes += size;
      count++;
      sent.push({ language: str(wire.l), text: str(wire.s) || str(wire.q) });
    }
    if (extra) this.report("INVALID", "the feeder returned more prompts than the room asked for (ask.count), so the ones past it weren't sent");
    if (full) this.report("INVALID", `the prompts didn't fit the server's ${limits.controlMax} bytes for one answer, so the last ones weren't sent`);
    if (!count) return;
    remember(this.answered, ask.room, sent, ANSWERED_ROOMS);
    this.ctx.link.queue(head + body + tail, REAL_CLOCK.now() + BUDGET_WAIT_MS, () => this.report("RATE_LIMITED", "prompts waited too long for the application's frame and byte budget and were dropped"));
  }

  private wire(prompt: unknown, ask: Asked): Wire | null {
    const r = record(prompt);
    const out: Wire = {};
    if (r.language !== undefined) {
      if (typeof r.language !== "string" || !ask.languages.includes(r.language)) return this.skip(`a prompt for language ${String(r.language)} went to a room that plays ${ask.languages.join(", ")}`);
      out.l = r.language;
    }
    if (typeof r.syllable === "string" && r.question === undefined) {
      const s = r.syllable.trim();
      const shaped = this.ctx.language.shape(s);
      const shown = shaped ?? s.normalize("NFC").toUpperCase();
      if (!s || s.length > SYLLABLE_MAX * 2 || [...shown].length > SYLLABLE_MAX) return this.skip(`syllable ${JSON.stringify(r.syllable)} is 1 to ${SYLLABLE_MAX} letters`);
      if (SPACE.test(shown) || !shownText(s, false)) return this.skip("a syllable can't hold spaces or control characters");
      if (r.match !== undefined && !MATCHES.includes(r.match as FeedMatch)) return this.skip(`match is one of ${MATCHES.join(", ")}`);
      if (r.count !== undefined && !(typeof r.count === "number" && Number.isInteger(r.count) && r.count >= 0 && r.count <= COUNT_MAX)) return this.skip(`count is a whole number from 0 to ${COUNT_MAX}`);
      if (shaped !== null && !this.ctx.language.fits(shaped)) return this.skip("a syllable uses only the letters set with bot.language");
      return { s, ...(r.match !== undefined && r.match !== "contains" ? { m: r.match } : {}), ...(r.count !== undefined ? { c: r.count } : {}), ...out };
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
        const shaped = this.ctx.language.shape(text);
        if (shaped !== null && (shaped.length < ANSWER_MIN || !this.ctx.language.fits(shaped))) {
          this.report("INVALID", "answers players can't type with the letters set with bot.language, or longer than its max, were left out");
          continue;
        }
        a.push(text);
      }
      if (!a.length) return this.skip(`a question needs an answer of at least ${ANSWER_MIN} characters that players can type`);
      return { q, a, ...out };
    }
    return this.skip("a prompt is { syllable, match?, count?, language? } or { question, answers, language? }");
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
        return;
      case "invalid":
        if (this.blame(room, at)) return;
      default:
        this.report("INVALID", `the server refused prompts${which} (${reason}): check lengths, languages and that shown text has no links`);
    }
  }

  private blame(room: string, at: readonly number[]): boolean {
    const sent = this.answered.get(room);
    const refused = at.flatMap((i) => sent?.[i] ?? []);
    if (!sent || !refused.length) return false;
    const doubts: Sent[] = [];
    for (const language of new Set(refused.map((p) => p.language))) {
      const of = (prompts: readonly Sent[]) => prompts.filter((p) => p.language === language);
      const [first] = of(refused);
      if (!first) continue;
      if (language && of(refused).length === of(sent).length) doubts.push(first);
      else this.refused(first);
    }
    if (doubts.length) remember(this.doubts, room, doubts, ANSWERED_ROOMS);
    return true;
  }

  private refused({ language, text }: Sent): void {
    const which = language ? `${language} prompts` : "prompts";
    this.report("INVALID", `the server refused ${which} like ${JSON.stringify(text)}: a syllable uses only letters its language can type, and the chat filter must leave questions and answers as they are`, `refused ${language}`);
  }

  private report(code: "INVALID" | "RATE_LIMITED" | "TIMEOUT", text: string, once = text): void {
    if (this.firstTime(once)) this.ctx.failed(new WordBombError(code, `prompt feed: ${text}`));
  }
}
