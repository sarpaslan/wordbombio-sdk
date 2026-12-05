import type { AnchorKind, SyllableRoll, WordRange, WordsInfo } from "@wordbombio/sdk";
import { COMBINING_MARK, LETTERS_ONLY, letterCount, plainWord, uniqueLetters } from "../src/game/letters.js";
import { DungeonRng } from "../src/game/rng.js";
import type { Anchor, AnchorAsk, ExactStartAsk, PickAsk, SyllableAsk, WordCheck, WordSource } from "../src/words/source.js";

const SPECIAL = /['-]/;
const BAN_SHARE = 0.1;
const BAN_LETTERS = 8;
const PAIR_ROWS = 32;
const ANCHOR_SAMPLE = 48;
const STARTS_MIN = 3;

interface Lexicon {
  words: readonly string[];
  set: ReadonlySet<string>;
  categories: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface MemoryLanguage {
  words: readonly string[];
  categories?: Readonly<Record<string, readonly string[]>>;
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function within(n: number, [min, max]: WordRange): boolean {
  return n >= min && n <= max;
}

function nested(a: string, b: string): boolean {
  return a.includes(b) || b.includes(a);
}

export class MemoryWords implements WordSource {
  private readonly lexicons = new Map<string, Lexicon>();
  private readonly cache = new Map<string, unknown>();

  constructor(languages: Readonly<Record<string, MemoryLanguage>>) {
    for (const [language, { words, categories = {} }] of Object.entries(languages)) {
      const cats = new Map(Object.entries(categories).map(([id, list]) => [id, new Set(list)] as const));
      this.lexicons.set(language, { words, set: new Set(words), categories: cats });
    }
  }

  words(language: string): readonly string[] {
    return this.lexicon(language).words;
  }

  check(language: string, word: string): WordCheck {
    const lexicon = this.lexicon(language);
    const valid = lexicon.set.has(word);
    const categories = [...lexicon.categories].filter(([, members]) => members.has(word)).map(([id]) => id);
    return { word, valid, folded: valid, categories };
  }

  async warm(): Promise<void> {}

  async fill(): Promise<boolean> {
    return true;
  }

  info(language: string): WordsInfo | null {
    const lexicon = this.lexicons.get(language);
    if (!lexicon) return null;
    return this.memo(`info|${language}`, () => {
      const letters = new Set<string>();
      for (const word of lexicon.words) for (const ch of word) if (!SPECIAL.test(ch) && ch !== " ") letters.add(ch);
      return {
        words: lexicon.words.length,
        letters: [...letters].sort(),
        hypo: this.table(language, "hypo", 2).size + this.table(language, "hypo", 3).size > 0,
        categories: [...lexicon.categories].map(([id, members]) => ({ id, size: members.size })),
      };
    });
  }

  containing(language: string, syllable: string): number {
    return this.memo(`containing|${language}|${syllable}`, () => this.lexicon(language).words.filter((w) => w.includes(syllable)).length);
  }

  syllables(language: string, ask: SyllableAsk): readonly SyllableRoll[] {
    return this.memo(`syllables|${language}|${JSON.stringify(ask)}`, () => {
      const [lo, hi] = ask.length ?? (ask.kind === "starts" ? [1, 4] : [2, 4]);
      const out: SyllableRoll[] = [];
      for (let length = lo; length <= hi; length++) {
        for (const [syllable, count] of this.table(language, ask.kind, length)) {
          if (!within(count, ask.count) || count < (ask.real ?? 0) || (ask.kind === "starts" && count < STARTS_MIN)) continue;
          out.push({ syllable, count });
        }
      }
      return out.sort((a, b) => (a.syllable < b.syllable ? -1 : a.syllable > b.syllable ? 1 : 0));
    });
  }

  syllableSet(language: string, ask: SyllableAsk, rng: DungeonRng): readonly string[] | null {
    const want = ask.n ?? 1;
    const words = this.lexicon(language).words;
    const chosen: string[] = [];
    for (const { syllable } of rng.shuffle(this.syllables(language, ask).slice())) {
      if (chosen.some((other) => nested(other, syllable))) continue;
      if (chosen.some((other) => words.some((w) => w.includes(other) && w.includes(syllable)))) continue;
      chosen.push(syllable);
      if (chosen.length >= want) return chosen;
    }
    return null;
  }

  anchors<K extends AnchorKind>(language: string, ask: AnchorAsk<K>): readonly Anchor<K>[] {
    return this.memo(`anchors|${language}|${JSON.stringify(ask)}`, () => {
      const candidates = [2, 3].flatMap((length) => [...this.table(language, "contains", length)].filter(([, count]) => within(count, ask.count)).map(([syllable]) => syllable));
      const rng = new DungeonRng(hash(`${language}|${JSON.stringify(ask)}`));
      return rng
        .shuffle(candidates.sort())
        .slice(0, ANCHOR_SAMPLE)
        .map((anchor) => this.anchor(language, ask, anchor, rng));
    });
  }

  pick(language: string, ask: PickAsk, rng: DungeonRng, accept: (word: string) => boolean = () => true): string | null {
    const fitting = this.matches(language, ask).filter(accept);
    return fitting.length > 0 ? rng.pick(fitting) : null;
  }

  stocked(language: string, ask: PickAsk): boolean {
    return this.matches(language, ask).length > 0;
  }

  exactStarts(language: string, ask: ExactStartAsk): readonly string[] {
    return this.memo(`exact|${language}|${JSON.stringify(ask)}`, () => {
      const groups = new Map<string, Map<number, number>>();
      for (const word of this.lexicon(language).words) {
        const letters = Array.from(word);
        const start = letters.slice(0, ask.size).join("");
        if (letters.length <= ask.size || !LETTERS_ONLY.test(start) || !plainWord(word)) continue;
        const sizes = groups.get(start) ?? new Map<number, number>();
        const n = letterCount(word, language);
        sizes.set(n, (sizes.get(n) ?? 0) + 1);
        groups.set(start, sizes);
      }
      const out: string[] = [];
      for (const [start, sizes] of groups) for (const [n, count] of sizes) if (within(n, ask.length) && count >= ask.need) out.push(`${start}=${n}`);
      return out.sort();
    });
  }

  private lexicon(language: string): Lexicon {
    const lexicon = this.lexicons.get(language);
    if (!lexicon) throw new Error(`no fixture words for ${language}`);
    return lexicon;
  }

  private memo<T>(key: string, make: () => T): T {
    if (this.cache.has(key)) return this.cache.get(key) as T;
    const value = make();
    this.cache.set(key, value);
    return value;
  }

  private table(language: string, kind: SyllableAsk["kind"], length: number): ReadonlyMap<string, number> {
    return this.memo(`table|${language}|${kind}|${length}`, () => {
      const counts = new Map<string, number>();
      for (const word of this.lexicon(language).words) {
        const letters = Array.from(word);
        const pieces = new Set<string>();
        if (kind === "starts") pieces.add(letters.slice(0, length).join(""));
        else if (kind === "ends") pieces.add(letters.slice(-length).join(""));
        else for (let i = 0; i + length <= letters.length; i++) pieces.add(letters.slice(i, i + length).join(""));
        for (const piece of pieces) {
          if (Array.from(piece).length !== length || piece.includes(" ")) continue;
          if ((kind === "hypo") !== SPECIAL.test(piece)) continue;
          counts.set(piece, (counts.get(piece) ?? 0) + 1);
        }
      }
      return counts;
    });
  }

  private matches(language: string, ask: PickAsk): readonly string[] {
    return this.memo(`pick|${language}|${JSON.stringify(ask)}`, () =>
      this.lexicon(language).words.filter((word) => {
        const n = letterCount(word, language);
        if (ask.plain && !plainWord(word)) return false;
        if (ask.length && !within(n, ask.length)) return false;
        if (ask.uniqueLetters !== undefined && (COMBINING_MARK.test(word) || uniqueLetters(word).length !== ask.uniqueLetters)) return false;
        if (ask.category && !this.lexicon(language).categories.get(ask.category)?.has(word)) return false;
        if (ask.wordle && !(plainWord(word) && n === 5)) return false;
        return true;
      }),
    );
  }

  private anchor<K extends AnchorKind>(language: string, ask: AnchorAsk<K>, anchor: string, rng: DungeonRng): Anchor<K> {
    const words = this.lexicon(language).words.filter((w) => w.includes(anchor));
    const count = words.length;
    const entry: Anchor = { kind: "ban", anchor, count, table: {} };
    if (ask.kind === "ban") {
      const letters = (this.info(language)?.letters ?? []).filter((letter) => !anchor.includes(letter));
      const rows = letters
        .map((letter) => [letter, words.filter((w) => !w.includes(letter)).length] as const)
        .filter(([, left]) => (count - left) / Math.max(1, count) >= BAN_SHARE && left >= ask.need)
        .sort((a, b) => a[1] - b[1])
        .slice(0, BAN_LETTERS);
      return { ...entry, table: Object.fromEntries(rows) } as Anchor<K>;
    }
    if (ask.kind === "pair") {
      const shared = new Map<string, number>();
      for (const word of words) {
        const letters = Array.from(word);
        const pieces = new Set<string>();
        for (const length of [2, 3]) for (let i = 0; i + length <= letters.length; i++) pieces.add(letters.slice(i, i + length).join(""));
        for (const piece of pieces) if (LETTERS_ONLY.test(piece) && !nested(piece, anchor)) shared.set(piece, (shared.get(piece) ?? 0) + 1);
      }
      const rows = rng
        .shuffle([...shared].filter(([, n]) => n >= ask.need).sort())
        .slice(0, PAIR_ROWS)
        .sort((a, b) => a[1] - b[1]);
      return { kind: "pair", anchor, count, table: rows } as Anchor<K>;
    }
    const sizes = new Map<number, number>();
    for (const word of words) sizes.set(letterCount(word, language), (sizes.get(letterCount(word, language)) ?? 0) + 1);
    const rows = [...sizes].filter(([, n]) => n >= ask.need).sort((a, b) => a[0] - b[0]);
    return { kind: "exact", anchor, count, table: rows } as Anchor<K>;
  }
}
