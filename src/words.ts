import { readFile } from "node:fs/promises";
import { WordBombError } from "./errors.js";
import { upperFor } from "./feed.js";
import { requireRealtime, type Realtime } from "./realtime.js";

export type PromptMatch = "contains" | "startsWith" | "endsWith";

export interface CandidateOptions {
  match?: PromptMatch;
  used?: ReadonlySet<string>;
  minLength?: number;
}

export interface PromptFit {
  needle: string;
  test(word: string): boolean;
}

const VIRAMA = 0x94d;
const MARKS = new Set([0x901, 0x902, 0x903, 0x93c, 0x93e, 0x93f, 0x940, 0x941, 0x942, 0x943, 0x947, 0x948, 0x949, 0x94b, 0x94c]);

function aksharas(word: string): number {
  let n = 0;
  for (let i = 1; i <= word.length; i++) {
    const c = word.charCodeAt(i);
    const prev = word.charCodeAt(i - 1);
    if (i < word.length && (MARKS.has(c) || c === VIRAMA || ((c & 0xfc00) === 0xdc00 && (prev & 0xfc00) === 0xd800) || (i > 1 && prev === VIRAMA))) continue;
    n++;
  }
  return n;
}

function letterCount(word: string, language: string): number {
  if (language === "hi") return aksharas(word);
  let n = 0;
  for (let i = 0; i < word.length; i++) {
    const c = word.charCodeAt(i);
    if ((c & 0xfc00) !== 0xdc00 && (c !== 32 || language !== "vi")) n++;
  }
  return n;
}

function spacelessLength(word: string, language: string): number {
  if (language !== "vi") return word.length;
  let n = word.length;
  for (let i = 0; i < word.length; i++) if (word.charCodeAt(i) === 32) n--;
  return n;
}

export function promptFit(prompt: string, match: PromptMatch = "contains", minLength = 0, language = ""): PromptFit {
  if (match !== "contains") {
    const starts = match === "startsWith";
    return { needle: "", test: (w) => (starts ? w.startsWith(prompt) : w.endsWith(prompt)) && spacelessLength(w, language) >= minLength };
  }
  let body = prompt;
  let length = 0;
  let ban = "";
  const lengthAt = body.lastIndexOf("=");
  if (lengthAt > 0) {
    const value = Number(body.slice(lengthAt + 1));
    if (Number.isInteger(value) && value > 0) {
      length = value;
      body = body.slice(0, lengthAt);
    }
  }
  const banAt = body.lastIndexOf("!");
  if (banAt > 0 && banAt < body.length - 1) {
    ban = body.slice(banAt + 1);
    body = body.slice(0, banAt);
  }
  const parts = body.includes("+") ? body.split("+").filter((part) => part.length > 0) : [body];
  const banned = [...ban];
  let needle = "";
  for (const part of parts) if (part.length > needle.length) needle = part;
  return {
    needle,
    test: (w) => {
      for (const part of parts) if (!w.includes(part)) return false;
      for (const letter of banned) if (w.includes(letter)) return false;
      return spacelessLength(w, language) >= minLength && (!length || letterCount(w, language) === length);
    },
  };
}

export class WordList {
  private readonly words = new Set<string>();
  private corpus: string | null = null;

  constructor(
    words: Iterable<string> = [],
    readonly language = "en-US",
  ) {
    for (const w of words) this.add(w);
  }

  static async fromFile(path: string, language = "en-US"): Promise<WordList> {
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (e) {
      throw new WordBombError("INVALID", `could not read ${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return new WordList(text.split(/\r?\n/), language);
  }

  static fromSpec(spec: string, defaultLanguage = "en-US"): Promise<WordList[]> {
    const parts = spec
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    return Promise.all(
      parts.map((part) => {
        const eq = part.indexOf("=");
        return eq > 0 ? WordList.fromFile(part.slice(eq + 1).trim(), part.slice(0, eq).trim()) : WordList.fromFile(part, defaultLanguage);
      }),
    );
  }

  get size(): number {
    return this.words.size;
  }

  normalize(word: string): string {
    return upperFor(word.trim(), this.language);
  }

  add(word: string): boolean {
    const w = this.normalize(word);
    if (w.length < 2 || w.includes("\n") || this.words.has(w)) return false;
    this.words.add(w);
    if (this.corpus !== null) this.corpus += `${w}\n`;
    return true;
  }

  remove(word: string): boolean {
    if (!this.words.delete(this.normalize(word))) return false;
    this.corpus = null;
    return true;
  }

  has(word: string): boolean {
    return this.words.has(this.normalize(word));
  }

  candidates(prompt: string, opts: CandidateOptions = {}): string[] {
    const fit = promptFit(this.normalize(prompt), opts.match, opts.minLength ?? 3, this.language);
    const used = opts.used;
    const out: string[] = [];
    const needle = fit.needle;
    if (!needle || needle.includes("\n")) {
      for (const w of this.words) if (fit.test(w) && !used?.has(w)) out.push(w);
      return out;
    }
    const corpus = (this.corpus ??= `\n${[...this.words].join("\n")}\n`);
    for (let at = corpus.indexOf(needle); at >= 0; ) {
      const end = corpus.indexOf("\n", at + needle.length);
      const w = corpus.slice(corpus.lastIndexOf("\n", at) + 1, end);
      if (fit.test(w) && !used?.has(w)) out.push(w);
      at = corpus.indexOf(needle, end);
    }
    return out;
  }
}

export class Words {
  constructor(
    private readonly realtime: Realtime | null,
    private readonly language: string,
  ) {}

  async count(syllable: string, language = this.language): Promise<number> {
    return requireRealtime(this.realtime).count({ p: upperFor(syllable, language), l: language });
  }
}
