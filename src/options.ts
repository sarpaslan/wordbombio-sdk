import { invalid, WordBombError } from "./errors.js";
import { record } from "./util.js";

export type OptionLabel = string | Readonly<Record<string, string>>;

export interface MatchDetail {
  readonly label: OptionLabel;
  readonly value: OptionLabel | number | boolean;
}

export type OptionChoice = string | { readonly value: string; readonly label?: OptionLabel; readonly seats?: { readonly min?: number; readonly max?: number } };

export type OptionDef =
  | { readonly type: "choice"; readonly label: OptionLabel; readonly choices: readonly OptionChoice[]; readonly default?: string }
  | { readonly type: "number"; readonly label: OptionLabel; readonly min: number; readonly max: number; readonly step?: number; readonly default?: number }
  | { readonly type: "toggle"; readonly label: OptionLabel; readonly default?: boolean };

export type OptionDefs = Readonly<Record<string, OptionDef>>;

export type OptionValues<O extends OptionDefs> = {
  readonly [K in keyof O]: O[K] extends { type: "choice"; choices: readonly (infer C)[] } ? (C extends string ? C : C extends { value: infer V } ? V : string) : O[K] extends { type: "number" } ? number : boolean;
};

type OptionValue = string | number | boolean;

type Values = Readonly<Record<string, OptionValue>>;

const KEY = /^[a-z][a-zA-Z0-9]{0,23}$/;
const VALUE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]|\p{Cs}/u;
const NO_BREAK = /[\u00a0]/u;
const INVISIBLE = /[\u200b\u200c\u2060-\u2064\ufeff\u115f\u1160\u3164\uffa0]/u;
const LIGATURE = /[\ufdfa\ufdfb\ufdfd-\ufdff]/u;
const LOOSE_JOINER = /\u200d(?:(?<!\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]?\u200d)|(?!\p{Extended_Pictographic}))/u;
const FIRST_MARK = /^[\p{Mn}\p{Me}]/u;
const MARK_RUN = /[\p{Mn}\p{Me}]{5}/u;
const OPTIONS_MAX = 8;
const DETAILS_MAX = 4;
const LABEL_MAX = 32;
const LANGUAGES_MAX = 24;
const CHOICES_MIN = 2;
const CHOICES_MAX = 12;
const SEATS_MAX = 32;
const NUMBER_MAX = 1_000_000;
const STEPS_MAX = 1000;
const WIRE_MAX = 16_384;

interface Option {
  key: string;
  def: OptionValue;
  rule: string;
  fits(value: unknown): boolean;
  wire: Record<string, unknown>;
}

const isWhole = (value: unknown, min: number, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const codePoint = (c: string) => `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`;

function text(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim() || [...value].length > LABEL_MAX) throw invalid(path, `is a label of 1 to ${LABEL_MAX} characters`);
  if (value !== value.trim()) throw invalid(path, "can't start or end with a space");
  const blank = NO_BREAK.exec(value)?.[0];
  if (blank) throw invalid(path, `has a non-breaking space (${codePoint(blank)}), use a regular space`);
  const hidden = INVISIBLE.exec(value)?.[0];
  if (hidden) throw invalid(path, `has an invisible character (${codePoint(hidden)}), take it out or use a regular space`);
  if (UNSHOWABLE.test(value)) throw invalid(path, "can't hold control, bidi or unpaired surrogate characters");
  if (LOOSE_JOINER.test(value)) throw invalid(path, "has a zero-width joiner (U+200D) that isn't between two emoji, which Word Bomb takes out, so leave it out");
  const wide = LIGATURE.exec(value)?.[0];
  if (wide) throw invalid(path, `has a wide Arabic ligature (${codePoint(wide)}), which the room settings page doesn't show, so write the words out`);
  const shown = value.normalize("NFC");
  if (FIRST_MARK.test(shown)) throw invalid(path, "can't start with a combining mark");
  if (MARK_RUN.test(shown)) throw invalid(path, "has more than 4 combining marks in a row, which the room settings page cuts");
  return value;
}

function labelOf(value: unknown, path: string): OptionLabel {
  if (!isObject(value)) return text(value, path);
  const entries = Object.entries(value);
  if (!entries.length || entries.length > LANGUAGES_MAX) throw invalid(path, `is a string, or an object of 1 to ${LANGUAGES_MAX} language codes to strings`);
  const out: Record<string, string> = {};
  for (const [language, label] of entries) {
    if (!LANGUAGE.test(language)) throw invalid(path, `has ${JSON.stringify(language)}, but its keys are language codes like en, fr or pt-BR`);
    out[language] = text(label, `${path}.${language}`);
  }
  return out;
}

export function detailsOf(value: unknown): readonly MatchDetail[] {
  if (!Array.isArray(value) || value.length > DETAILS_MAX) throw invalid("details", `is a list of up to ${DETAILS_MAX} { label, value }`);
  const out = value.map((raw: unknown, i) => {
    const path = `details[${i}]`;
    if (!isObject(raw)) throw invalid(path, "is { label, value }");
    const v = raw.value;
    if (typeof v === "number" && !Number.isFinite(v)) throw invalid(`${path}.value`, "is a finite number");
    return Object.freeze({ label: labelOf(raw.label, `${path}.label`), value: typeof v === "number" || typeof v === "boolean" ? v : labelOf(v, `${path}.value`) });
  });
  return Object.freeze(out);
}

function seatsOf(value: unknown, path: string): { min?: number; max?: number } | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw invalid(path, "is { min, max }");
  const out: { min?: number; max?: number } = {};
  for (const side of ["min", "max"] as const) {
    const n = value[side];
    if (n === undefined) continue;
    if (!isWhole(n, 1, SEATS_MAX)) throw invalid(`${path}.${side}`, `is a whole number from 1 to ${SEATS_MAX}`);
    out[side] = n;
  }
  if (out.min !== undefined && out.max !== undefined && out.min > out.max) throw invalid(path, "has min above max");
  return out.min === undefined && out.max === undefined ? undefined : out;
}

function choiceOf(value: unknown, path: string): Record<string, unknown> {
  const c = typeof value === "string" ? { value } : value;
  if (!isObject(c)) throw invalid(path, "is a value, or { value, label, seats }");
  const v = c.value;
  if (typeof v !== "string" || !VALUE.test(v)) throw invalid(typeof value === "string" ? path : `${path}.value`, "is 1 to 24 characters of a-z, 0-9, _ and -, starting with a letter or digit");
  const seats = seatsOf(c.seats, `${path}.seats`);
  return { v, label: c.label === undefined ? v : labelOf(c.label, `${path}.label`), ...(seats ? { seats } : {}) };
}

function choice(key: string, def: Record<string, unknown>, path: string, label: OptionLabel): Option {
  const list = def.choices;
  if (!Array.isArray(list) || list.length < CHOICES_MIN || list.length > CHOICES_MAX) throw invalid(`${path}.choices`, `is a list of ${CHOICES_MIN} to ${CHOICES_MAX} choices`);
  const choices = list.map((c, i) => choiceOf(c, `${path}.choices.${i}`));
  const values = choices.map((c) => String(c.v));
  values.forEach((v, i) => {
    if (values.indexOf(v) !== i) throw invalid(`${path}.choices.${i}`, `repeats the value ${v}`);
  });
  const rule = `is one of ${values.join(", ")}`;
  const first = def.default ?? values[0];
  if (typeof first !== "string" || !values.includes(first)) throw invalid(`${path}.default`, rule);
  return { key, def: first, rule, fits: (v) => typeof v === "string" && values.includes(v), wire: { k: key, type: "choice", label, choices, def: first } };
}

function number(key: string, def: Record<string, unknown>, path: string, label: OptionLabel): Option {
  const { min, max } = def;
  const step = def.step ?? 1;
  const bound = `is a whole number from ${-NUMBER_MAX} to ${NUMBER_MAX}`;
  if (!isWhole(min, -NUMBER_MAX, NUMBER_MAX)) throw invalid(`${path}.min`, bound);
  if (!isWhole(max, -NUMBER_MAX, NUMBER_MAX)) throw invalid(`${path}.max`, bound);
  if (max <= min) throw invalid(`${path}.max`, "is above min");
  if (!isWhole(step, 1, Number.MAX_SAFE_INTEGER)) throw invalid(`${path}.step`, "is a whole number from 1");
  const steps = (max - min) / step;
  if (!Number.isInteger(steps) || steps > STEPS_MAX) throw invalid(`${path}.step`, `divides max - min into at most ${STEPS_MAX} whole steps`);
  const rule = `is a whole number from ${min} to ${max}${step > 1 ? ` in steps of ${step} from ${min}` : ""}`;
  const fits = (v: unknown) => isWhole(v, min, max) && (v - min) % step === 0;
  const first = def.default ?? min;
  if (!fits(first)) throw invalid(`${path}.default`, rule);
  return { key, def: first as number, rule, fits, wire: { k: key, type: "number", label, min, max, step, def: first } };
}

function toggle(key: string, def: Record<string, unknown>, path: string, label: OptionLabel): Option {
  const first = def.default ?? false;
  const rule = "is true or false";
  if (typeof first !== "boolean") throw invalid(`${path}.default`, rule);
  return { key, def: first, rule, fits: (v) => typeof v === "boolean", wire: { k: key, type: "toggle", label, def: first } };
}

function optionOf(key: string, value: unknown): Option {
  const path = `options.${key}`;
  if (!KEY.test(key)) throw invalid(`options key ${JSON.stringify(key)}`, "is 1 to 24 letters and digits, starting with a lowercase letter");
  if (!isObject(value)) throw invalid(path, "is { type, label, ... }");
  const label = labelOf(value.label, `${path}.label`);
  switch (value.type) {
    case "choice":
      return choice(key, value, path, label);
    case "number":
      return number(key, value, path, label);
    case "toggle":
      return toggle(key, value, path, label);
  }
  throw invalid(`${path}.type`, 'is "choice", "number" or "toggle"');
}

function walk(value: unknown, parts: readonly string[]): unknown {
  let at = value;
  for (const part of parts) {
    if (Array.isArray(at)) at = at[Number(part)];
    else if (isObject(at) && Object.hasOwn(at, part)) at = at[part];
    else return undefined;
  }
  return at;
}

export class ModeOptions {
  readonly wire: ReadonlyArray<Record<string, unknown>> | null;
  readonly defaults: Values;
  private readonly list: readonly Option[];

  private constructor(list: readonly Option[]) {
    this.list = list;
    this.wire = list.length ? list.map((o) => o.wire) : null;
    this.defaults = this.read(undefined);
  }

  static of(defs: unknown): ModeOptions {
    if (defs === undefined) return new ModeOptions([]);
    if (!isObject(defs)) throw invalid("options", "is an object of option definitions");
    const entries = Object.entries(defs);
    if (entries.length > OPTIONS_MAX) throw invalid("options", `has ${entries.length} options, the limit is ${OPTIONS_MAX}`);
    const options = new ModeOptions(entries.map(([key, def]) => optionOf(key, def)));
    const bytes = Buffer.byteLength(JSON.stringify(options.wire ?? []));
    if (bytes > WIRE_MAX) throw invalid("options", `are ${bytes.toLocaleString("en-US")} bytes as JSON, the limit is ${WIRE_MAX.toLocaleString("en-US")}: shorten labels or translate fewer of them`);
    return options;
  }

  read(raw: unknown): Values {
    const r = record(raw);
    const out: Record<string, OptionValue> = {};
    for (const o of this.list) {
      const value = Object.hasOwn(r, o.key) ? r[o.key] : undefined;
      out[o.key] = o.fits(value) ? (value as OptionValue) : o.def;
    }
    return Object.freeze(out);
  }

  merge(current: Values, changes: unknown): Values {
    if (!isObject(changes)) throw invalid("options", "is an object of option values");
    for (const [key, value] of Object.entries(changes)) {
      const o = this.list.find((option) => option.key === key);
      if (!o) throw invalid(`options.${key}`, "isn't an option of this mode");
      if (!o.fits(value)) throw invalid(`options.${key}`, o.rule);
    }
    return this.read({ ...current, ...changes });
  }

  same(a: Values, b: Values): boolean {
    return this.list.every((o) => a[o.key] === b[o.key]);
  }

  refused(at: string): WordBombError {
    const [key = "", ...rest] = at.split(".");
    const shown = walk(this.wire?.find((o) => o.k === key), rest);
    const what = typeof shown === "string" ? ` (${JSON.stringify(shown)})` : "";
    return invalid(at ? `options.${at}${what}` : "options", "was refused by Word Bomb's chat filter, so rooms can't open this mode until you change that label and restart");
  }
}
