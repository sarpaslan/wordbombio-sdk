import { invalid, WordBombError } from "./errors.js";
import type { AppLink } from "./link.js";
import type { OptionDefs, OptionValues } from "./options.js";
import { MATCHES, type FeedMatch } from "./prompts.js";
import { oncePerText, REAL_CLOCK, str, wholeNumber } from "./util.js";

const LETTERS_MAX = 200;
const BAR_MAX = 40;
const MAP_MAX = 64;
const MAP_TO_MAX = 4;
const LENGTH_MIN = 2;
const LENGTH_MAX = 64;
const LENGTH_DEFAULT = 30;
const CHECK_MARGIN_MS = 500;
const ANSWER_MARGIN_MS = 200;
const CASES = ["upper", "keep"] as const;
const UNTYPABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;

export type LetterCase = (typeof CASES)[number];

export interface WordCheck<O extends OptionDefs = {}> {
  readonly room: string;
  readonly sid: string;
  readonly word: string;
  readonly prompt?: string;
  readonly match?: FeedMatch;
  readonly options: OptionValues<O>;
}

export type WordChecker<O extends OptionDefs = {}> = (check: WordCheck<O>) => boolean | Promise<boolean>;

export interface LanguageDef<O extends OptionDefs = {}> {
  letters: string;
  bar?: string;
  case?: LetterCase;
  map?: Readonly<Record<string, string>>;
  max?: number;
  check: WordChecker<O>;
}

interface AppLanguageContext {
  link: AppLink;
  failed(e: unknown): void;
  options(room: string, raw: unknown): Readonly<Record<string, unknown>>;
}

type Checked = Omit<WordCheck, "options">;

export interface Rules {
  letters: ReadonlySet<string>;
  upper: boolean;
  map: ReadonlyMap<string, string>;
  max: number;
  wire: Record<string, unknown>;
  check(check: Checked, options: Readonly<Record<string, unknown>>): boolean | Promise<boolean>;
}

const quote = (text: string) => JSON.stringify(text);

function badCharacter(c: string): string {
  if (UNTYPABLE.test(c)) return "can't hold control, format, private use or separator characters";
  if (c.normalize("NFC") !== c) return `holds ${quote(c)}, which isn't in NFC form: pass text through .normalize("NFC")`;
  return "";
}

function charactersOf(value: unknown, what: string, max: number): string[] {
  if (typeof value !== "string") throw invalid(what, "must be a string of characters");
  const chars = [...value];
  if (chars.length < 1 || chars.length > max) throw invalid(what, `is 1 to ${max} characters, not ${chars.length}`);
  const seen = new Set<string>();
  for (const c of chars) {
    const bad = badCharacter(c);
    if (bad) throw invalid(what, bad);
    if (seen.has(c)) throw invalid(what, `holds ${quote(c)} twice: list each character once`);
    seen.add(c);
  }
  return chars;
}

function checkBar(value: unknown, letters: readonly string[]): void {
  if (value === undefined) {
    const tiles = letters.filter((c) => c !== " ").length;
    if (tiles < 1 || tiles > BAR_MAX) throw invalid("bar", `is 1 to ${BAR_MAX} characters, and the default (letters without space) has ${tiles}, so pass bar`);
    return;
  }
  const stray = charactersOf(value, "bar", BAR_MAX).find((c) => !letters.includes(c));
  if (stray !== undefined) throw invalid("bar", `holds ${quote(stray)}, which isn't in letters`);
}

function mapOf(value: unknown, letters: ReadonlySet<string>, upper: boolean): Map<string, string> {
  const out = new Map<string, string>();
  if (value === undefined) return out;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid("map", "is an object from one character to the 1 to 4 characters it becomes");
  const entries = Object.entries(value);
  if (entries.length > MAP_MAX) throw invalid("map", `holds at most ${MAP_MAX} replacements, not ${entries.length}`);
  for (const [raw, to] of entries) {
    const from = upper ? raw.toUpperCase() : raw;
    if ([...from].length !== 1 || badCharacter(from)) throw invalid("map", `keys are single characters${upper ? " once uppercased" : ""}, and ${quote(raw)} isn't one`);
    const chars = typeof to === "string" ? [...(upper ? to.toUpperCase() : to).normalize("NFC")] : [];
    if (chars.length < 1 || chars.length > MAP_TO_MAX) throw invalid(`map[${quote(raw)}]`, `is 1 to ${MAP_TO_MAX} characters`);
    const stray = chars.find((c) => !letters.has(c));
    if (stray !== undefined) throw invalid(`map[${quote(raw)}]`, `holds ${quote(stray)}, which isn't in letters`);
    out.set(from, chars.join(""));
  }
  return out;
}

export function rulesOf<O extends OptionDefs>(def: LanguageDef<O>): Rules {
  if (typeof def?.check !== "function") throw invalid("check", "must be a function");
  const letters = charactersOf(def.letters, "letters", LETTERS_MAX);
  if (def.case !== undefined && !CASES.includes(def.case)) throw invalid("case", `is one of ${CASES.join(", ")}`);
  const upper = def.case !== "keep";
  const lower = upper ? letters.find((c) => c.toUpperCase() !== c) : undefined;
  if (lower !== undefined) throw invalid("letters", `hold ${quote(lower)}, which players can't type while case is "upper": write letters in uppercase, or set case to "keep"`);
  const set = new Set(letters);
  checkBar(def.bar, letters);
  const map = mapOf(def.map, set, upper);
  const max = wholeNumber(def.max, "max", LENGTH_MIN, LENGTH_MAX) ?? LENGTH_DEFAULT;
  const wire = {
    letters: def.letters,
    ...(def.bar !== undefined ? { bar: def.bar } : {}),
    ...(def.case !== undefined ? { case: def.case } : {}),
    ...(def.map !== undefined ? { map: { ...def.map } } : {}),
    ...(def.max !== undefined ? { max } : {}),
  };
  const check = def.check;
  return { letters: set, upper, map, max, wire, check: (checked, options) => check(Object.freeze({ ...checked, options: options as OptionValues<O> })) };
}

const matchOf = (value: unknown): FeedMatch => MATCHES.find((m) => m === value) ?? "contains";

export function shapeText(rules: Rules, text: string): string {
  const nfc = text.normalize("NFC");
  let out = "";
  for (const c of rules.upper ? nfc.toUpperCase() : nfc) out += rules.map.get(c) ?? c;
  return out;
}

export function fitsText(rules: Rules, shaped: string): boolean {
  let n = 0;
  for (const c of shaped) if (!rules.letters.has(c) || ++n > rules.max) return false;
  return n > 0;
}

export class AppLanguage {
  private rules: Rules | null = null;
  private readonly pending = new Map<string, () => void>();
  private readonly firstTime = oncePerText();

  constructor(private readonly ctx: AppLanguageContext) {
    ctx.link.on("frame", (frame) => this.receive(frame));
    ctx.link.on("down", () => this.cancelAll());
    ctx.link.on("closed", () => this.cancelAll());
  }

  define<O extends OptionDefs>(def: LanguageDef<O>): void {
    if (this.rules) throw new WordBombError("INVALID", "bot.language was already called: an application has one language");
    const rules = rulesOf(def);
    this.rules = rules;
    this.ctx.link.language(rules.wire);
    this.ctx.link.use("bot.language applies to rooms");
  }

  shape(text: string): string | null {
    return this.rules ? shapeText(this.rules, text) : null;
  }

  fits(shaped: string): boolean {
    return this.rules ? fitsText(this.rules, shaped) : true;
  }

  private cancelAll(): void {
    for (const cancel of [...this.pending.values()]) cancel();
    this.pending.clear();
  }

  private receive(frame: Record<string, unknown>): void {
    const rules = this.rules;
    const limits = this.ctx.link.limits;
    if (frame.t !== "check" || !rules || !limits) return;
    const room = str(frame.k);
    const i = frame.i;
    if (!room || !Number.isSafeInteger(i)) return;
    const id = `${room}\n${String(i)}`;
    if (this.pending.has(id)) return;
    const waitMs = limits.checkMs - CHECK_MARGIN_MS;
    const until = REAL_CLOCK.now() + limits.checkMs - ANSWER_MARGIN_MS;
    let open = true;
    const cancel = () => {
      open = false;
      clearTimeout(timer);
      this.pending.delete(id);
    };
    const answer = (ok: boolean) => {
      if (!open) return;
      cancel();
      this.ctx.link.queue(JSON.stringify({ t: "checked", k: room, i, ok }), until, () => this.report("RATE_LIMITED", "a check answer waited too long for the application's frame and byte budget and was dropped, so the word counted as wrong"));
    };
    const timer = setTimeout(() => {
      this.report("TIMEOUT", `check took over ${waitMs} ms, so the word counted as wrong`);
      answer(false);
    }, waitMs);
    this.pending.set(id, cancel);
    const prompt = str(frame.prompt);
    const base = { room, sid: str(frame.s), word: str(frame.word) };
    const checked: Checked = prompt ? { ...base, prompt, match: matchOf(frame.match) } : base;
    Promise.resolve()
      .then(() => rules.check(checked, this.ctx.options(room, frame.o)))
      .then(
        (ok) => {
          if (typeof ok !== "boolean") this.report("INVALID", "check returns true or false (or a promise of one), and anything else counts as false");
          answer(ok === true);
        },
        (e: unknown) => {
          if (this.firstTime(`threw ${e instanceof Error ? e.message : String(e)}`)) this.ctx.failed(e);
          answer(false);
        },
      );
  }

  private report(code: "INVALID" | "RATE_LIMITED" | "TIMEOUT", text: string): void {
    if (this.firstTime(text)) this.ctx.failed(new WordBombError(code, `language: ${text}`));
  }
}
