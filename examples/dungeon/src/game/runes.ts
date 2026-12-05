import type { AnchorKind, SyllableRoll, WordRange } from "@wordbombio/sdk";
import { RUNES } from "../tuning.js";
import { NO_MAX, type Anchor, type SyllableAsk, type WordCheck, type WordSource } from "../words/source.js";
import { LETTERS, LETTERS_ONLY, letterCount, plainWord, shortScript } from "./letters.js";
import type { DungeonRng } from "./rng.js";
import { DG_MASK, DG_RUNE, dgRuneFits, type DgRune } from "./shared.js";

export type Rune = DgRune;

export interface RuneSource {
  readonly locale: string;
  readonly rng: DungeonRng;
  readonly words: WordSource;
  remaining(syllable: string): number;
  used(word: string): boolean;
}

const HYPO_EXCLUDED = new Set(["ar", "pl", "el-GR", "ja", "vi"]);
const PROMPT_BAN = "!";
const PROMPT_JOINER = "+";
const PROMPT_LENGTH = "=";
const WIDEN_STEPS = 5;

export function hypoAsk(): SyllableAsk {
  return { kind: "hypo", count: [1, NO_MAX], real: RUNES.HYPO_MIN_WORDS };
}

export function prefixAsk(size: number): SyllableAsk {
  return { kind: "starts", length: [size, size], count: [RUNES.CHAIN_WORDS, NO_MAX] };
}

export function hypoSupported(words: WordSource, locale: string, remaining?: (syllable: string) => number): boolean {
  if (HYPO_EXCLUDED.has(locale) || !words.info(locale)?.hypo) return false;
  let n = 0;
  for (const { syllable } of words.syllables(locale, hypoAsk())) {
    if (remaining && remaining(syllable) <= 0) continue;
    if (++n >= RUNES.HYPO_MIN_SYLLABLES) return true;
  }
  return false;
}

export function runeText(rune: Rune): string {
  switch (rune.kind) {
    case DG_RUNE.LONG:
    case DG_RUNE.SHORT:
      return String(rune.n);
    case DG_RUNE.BAN:
      return rune.a + PROMPT_BAN + rune.b;
    case DG_RUNE.PAIR:
      return rune.a + PROMPT_JOINER + rune.b;
    case DG_RUNE.EXACT:
      return rune.a + PROMPT_LENGTH + rune.n;
    case DG_RUNE.SEALED:
      return rune.b;
    default:
      return rune.a;
  }
}

export function runeShared(kind: number): boolean {
  return kind === DG_RUNE.LONG || kind === DG_RUNE.SHORT || kind === DG_RUNE.SEALED;
}

export function runeUsesDictionary(kind: number): boolean {
  return kind !== DG_RUNE.REVERSE && kind !== DG_RUNE.SEALED;
}

export function runeSupported(kind: number, locale: string, words: WordSource): boolean {
  if (kind === DG_RUNE.REVERSE) return !shortScript(locale);
  if (kind === DG_RUNE.ENDS || kind === DG_RUNE.BAN) return locale !== "ja";
  if (kind === DG_RUNE.HYPO) return hypoSupported(words, locale);
  return true;
}

export function runeFits(rune: Rune, word: string, locale: string): boolean {
  return dgRuneFits(rune, word, locale, LETTERS);
}

export function runeAccepts(rune: Rune, check: WordCheck, locale: string): boolean {
  return runeFits(rune, check.word, locale) && (!runeUsesDictionary(rune.kind) || check.valid);
}

export function runeExhausted(rune: Rune, src: RuneSource, word: string): boolean {
  switch (rune.kind) {
    case DG_RUNE.ECHO:
      return rune.a === word || src.used(rune.a);
    case DG_RUNE.CONTAINS:
    case DG_RUNE.HYPO:
      return src.remaining(rune.a) - (word.includes(rune.a) ? 1 : 0) <= 0;
    default:
      return false;
  }
}

export function maskReveal(rune: Rune, rng: DungeonRng, keepHidden: number): boolean {
  if (rune.kind !== DG_RUNE.SEALED) return false;
  const letters = Array.from(rune.a);
  const shown = Array.from(rune.b);
  const hidden: number[] = [];
  for (let i = 0; i < shown.length; i++) if (shown[i] === DG_MASK) hidden.push(i);
  if (hidden.length <= keepHidden) return false;
  const at = rng.pick(hidden);
  shown[at] = letters[at] ?? DG_MASK;
  rune.b = shown.join("");
  return true;
}

function favorHigh(entry: SyllableRoll): number {
  return entry.count ** 3;
}

function localeScale(words: WordSource, locale: string): number {
  const size = words.info(locale)?.words ?? RUNES.REFERENCE_WORDS;
  return Math.max(RUNES.LOCALE_SCALE_MIN, Math.min(RUNES.LOCALE_SCALE_MAX, size / Math.max(1, RUNES.REFERENCE_WORDS)));
}

function every(difficulty: number, step: number): number {
  return step > 0 ? Math.floor(difficulty / step) : 0;
}

function bandOf(table: readonly number[], difficulty: number): number {
  return Math.max(0, Math.min(table.length - 1, Math.floor(difficulty)));
}

function windowAt(mins: readonly number[], maxes: readonly number[], at: number, scale: number): WordRange {
  const min = mins[at] ?? 1;
  const max = maxes[at] ?? 0;
  return [Math.max(1, Math.round(min * scale)), max > 0 ? Math.max(2, Math.round(max * scale)) : NO_MAX];
}

function widening(at: number, last: number): number[] {
  const out = [at];
  for (let step = 1; out.length < WIDEN_STEPS && step <= last; step++) {
    if (at - step >= 0) out.push(at - step);
    if (out.length < WIDEN_STEPS && at + step <= last) out.push(at + step);
  }
  return out;
}

export function containsWindow(difficulty: number, words: WordSource, locale: string): WordRange {
  return windowAt(RUNES.CONTAINS_MIN, RUNES.CONTAINS_MAX, bandOf(RUNES.CONTAINS_MIN, difficulty), localeScale(words, locale));
}

function containsAsk(words: WordSource, locale: string, at: number, length: number): SyllableAsk {
  const count = windowAt(RUNES.CONTAINS_MIN, RUNES.CONTAINS_MAX, at, localeScale(words, locale));
  return { kind: "contains", length: [length, length], count, real: RUNES.REAL_WORDS };
}

export function startAsks(words: WordSource, locale: string): SyllableAsk[] {
  return [containsAsk(words, locale, 0, 2), containsAsk(words, locale, 0, 3), prefixAsk(1)];
}

function containsLength(rng: DungeonRng, difficulty: number): number {
  const two = Math.max(RUNES.CONTAINS_TWO_MIN, RUNES.CONTAINS_TWO_BASE - difficulty * RUNES.CONTAINS_TWO_PER_DEPTH);
  const three = RUNES.CONTAINS_THREE;
  const four = difficulty >= RUNES.CONTAINS_FOUR_FROM ? Math.min(RUNES.CONTAINS_FOUR_MAX, (difficulty - RUNES.CONTAINS_FOUR_FROM + 1) * RUNES.CONTAINS_FOUR_PER_DEPTH) : 0;
  const roll = rng.next() * (two + three + four);
  if (roll < two) return 2;
  return roll < two + three || four <= 0 ? 3 : 4;
}

function sampleSyllable(src: RuneSource, difficulty: number, minLeft: number): string | null {
  for (const at of widening(bandOf(RUNES.CONTAINS_MIN, difficulty), RUNES.CONTAINS_MIN.length - 1)) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const bank = src.words.syllables(src.locale, containsAsk(src.words, src.locale, at, containsLength(src.rng, difficulty)));
      if (bank.length === 0) continue;
      const { syllable } = src.rng.pick(bank);
      if (!syllable.includes(" ") && src.remaining(syllable) >= minLeft) return syllable;
    }
  }
  const easiest = src.words.syllables(src.locale, containsAsk(src.words, src.locale, 0, 2));
  return src.rng.weighted(easiest, favorHigh)?.syllable ?? null;
}

function sampleStarts(src: RuneSource, difficulty: number): string | null {
  const scale = localeScale(src.words, src.locale);
  for (const at of widening(bandOf(RUNES.STARTS_MIN, difficulty), RUNES.STARTS_MIN.length - 1)) {
    const count = windowAt(RUNES.STARTS_MIN, RUNES.STARTS_MAX, at, scale);
    const bank = src.words.syllables(src.locale, { kind: "starts", count, real: RUNES.REAL_WORDS });
    for (let attempt = 0; attempt < 8 && bank.length > 0; attempt++) {
      const { syllable } = src.rng.pick(bank);
      if (!syllable.includes(" ")) return syllable;
    }
  }
  return null;
}

function endsNeed(difficulty: number): number {
  return Math.max(RUNES.ENDS_NEED_MIN, Math.round(RUNES.ENDS_NEED_BASE - difficulty * RUNES.ENDS_NEED_PER_DEPTH));
}

function ends(src: RuneSource, difficulty: number): Rune | null {
  const banked = (length: number) => src.words.syllables(src.locale, { kind: "ends", length: [length, length], count: [endsNeed(Math.floor(difficulty)), NO_MAX] });
  let bank: readonly SyllableRoll[] = difficulty < RUNES.ENDS_THREE_FROM ? [] : banked(3);
  if (bank.length === 0) bank = banked(2);
  const need = endsNeed(difficulty);
  const easy = difficulty < RUNES.ENDS_EASY_BELOW;
  for (let attempt = 0; attempt < 14 && bank.length > 0; attempt++) {
    const entry = easy ? src.rng.weighted(bank, favorHigh) : src.rng.pick(bank);
    if (entry && entry.count >= need && src.remaining(entry.syllable) >= need) return { kind: DG_RUNE.ENDS, a: entry.syllable, b: "", n: 0 };
  }
  return null;
}

const ANCHOR_NEED: Record<AnchorKind, () => number> = {
  ban: () => RUNES.BAN_NEED_MIN,
  pair: () => RUNES.PAIR_NEED_MIN,
  exact: () => RUNES.EXACT_NEED_MIN,
};

function anchorWindow(difficulty: number, scale: number): WordRange {
  const lo = Math.max(RUNES.ANCHOR_LO_MIN, Math.round((RUNES.ANCHOR_LO_BASE - difficulty * RUNES.ANCHOR_LO_PER_DEPTH) * scale));
  return [lo, Math.max(lo + RUNES.ANCHOR_SPAN_MIN, Math.round(RUNES.ANCHOR_HI * scale))];
}

function anchorFor<K extends AnchorKind>(src: RuneSource, difficulty: number, kind: K): Anchor<K> | null {
  const scale = localeScale(src.words, src.locale);
  const [lo, hi] = anchorWindow(difficulty, scale);
  const entries = src.words.anchors(src.locale, { kind, count: anchorWindow(Math.floor(difficulty), scale), need: ANCHOR_NEED[kind]() });
  let inside: Anchor<K> | null = null;
  let outside: Anchor<K> | null = null;
  let insideSeen = 0;
  let outsideSeen = 0;
  for (const entry of entries) {
    if (src.remaining(entry.anchor) < RUNES.ANCHOR_LEFT_MIN) continue;
    if (entry.count >= lo && entry.count <= hi) {
      if (src.rng.next() * ++insideSeen < 1) inside = entry;
    } else if (src.rng.next() * ++outsideSeen < 1) {
      outside = entry;
    }
  }
  return inside ?? outside;
}

function bannedLeft(entry: Anchor<"ban">, letters: readonly string[]): number {
  let left = entry.count;
  for (const letter of letters) left *= (entry.table[letter] ?? 0) / Math.max(1, entry.count);
  return left;
}

function ban(src: RuneSource, difficulty: number): Rune | null {
  const need = Math.max(RUNES.BAN_NEED_MIN, Math.round(RUNES.BAN_NEED_BASE - difficulty * RUNES.BAN_NEED_PER_DEPTH));
  const letters = Math.max(1, Math.min(RUNES.BAN_LETTERS_MAX, 1 + every(difficulty, RUNES.BAN_LETTERS_EVERY)));
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = anchorFor(src, difficulty, "ban");
    if (!entry) return null;
    const common = Object.keys(entry.table).filter((letter) => (entry.table[letter] ?? 0) >= need);
    if (common.length < letters) continue;
    const chosen = src.rng.shuffle(common).slice(0, letters);
    if (bannedLeft(entry, chosen) >= need) return { kind: DG_RUNE.BAN, a: entry.anchor, b: chosen.join(""), n: 0 };
  }
  return null;
}

function pair(src: RuneSource, difficulty: number): Rune | null {
  const need = Math.max(RUNES.PAIR_NEED_MIN, Math.round(RUNES.PAIR_NEED_BASE - difficulty * RUNES.PAIR_NEED_PER_DEPTH));
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = anchorFor(src, difficulty, "pair");
    if (!entry) return null;
    const viable = entry.table.filter(([, shared]) => shared >= need);
    if (viable.length === 0) continue;
    const [second] = src.rng.pick(viable);
    if (src.remaining(second) > 0) return { kind: DG_RUNE.PAIR, a: entry.anchor, b: second, n: 0 };
  }
  return null;
}

function exact(src: RuneSource, difficulty: number): Rune | null {
  const need = Math.max(RUNES.EXACT_NEED_MIN, Math.round(RUNES.EXACT_NEED_BASE - difficulty * RUNES.EXACT_NEED_PER_DEPTH));
  for (let attempt = 0; attempt < 6; attempt++) {
    const entry = anchorFor(src, difficulty, "exact");
    if (!entry) return null;
    const viable = entry.table.filter(([n, count]) => count >= need && n >= RUNES.EXACT_LENGTH_MIN && n <= RUNES.EXACT_LENGTH_MAX).map(([n]) => n);
    if (viable.length === 0) continue;
    return { kind: DG_RUNE.EXACT, a: entry.anchor, b: "", n: src.rng.pick(viable) };
  }
  return null;
}

export function chainLetter(words: WordSource, locale: string, word: string, size = 1): string | null {
  const letters = Array.from(word);
  for (let n = size; n >= 1; n--) {
    const known = new Set(words.syllables(locale, prefixAsk(n)).map((e) => e.syllable));
    for (let end = letters.length; end >= Math.max(n, letters.length - 2); end--) {
      const piece = letters.slice(end - n, end).join("");
      if (n > 1 && !LETTERS_ONLY.test(piece)) continue;
      if (known.has(piece)) return piece;
    }
  }
  return null;
}

export function chainStart(src: RuneSource, size = 1): string | null {
  for (let n = size; n >= 1; n--) {
    const starts = src.words.syllables(src.locale, prefixAsk(n)).filter((e) => n === 1 || LETTERS_ONLY.test(e.syllable));
    if (starts.length > 0) return src.rng.pick(starts).syllable;
  }
  return null;
}

function commonWord(src: RuneSource, minLetters: number, maxLetters: number, accept: (word: string) => boolean = () => true): string | null {
  const fits = (word: string) => {
    const n = letterCount(word, src.locale);
    return plainWord(word) && n >= minLetters && n <= maxLetters && accept(word);
  };
  const length: WordRange = [minLetters, maxLetters];
  return src.words.pick(src.locale, { length, common: true, plain: true }, src.rng, fits) ?? src.words.pick(src.locale, { length, plain: true }, src.rng, fits);
}

export function sealedRune(src: RuneSource, difficulty: number): Rune | null {
  const min = Math.min(30, RUNES.SEALED_BASE + Math.min(RUNES.SEALED_EXTRA_MAX, every(difficulty, RUNES.SEALED_EVERY)));
  const word = commonWord(src, min, min + RUNES.SEALED_SPAN) ?? commonWord(src, 3, min + RUNES.SEALED_SPAN);
  if (!word) return null;
  const rune: Rune = { kind: DG_RUNE.SEALED, a: word, b: Array.from(word, () => DG_MASK).join(""), n: 0 };
  maskReveal(rune, src.rng, 0);
  return rune;
}

function hypo(src: RuneSource, difficulty: number): Rune | null {
  if (HYPO_EXCLUDED.has(src.locale)) return null;
  const pool = src.words.syllables(src.locale, hypoAsk()).slice().sort((x, y) => y.count - x.count);
  if (pool.length === 0) return null;
  const [start, end] = hypoBand(pool, containsWindow(Math.max(0, difficulty - RUNES.HYPO_EASE), src.words, src.locale));
  for (let widen = 0; widen < 3; widen++) {
    if (widen === 1 && start === 0) continue;
    const lo = widen === 0 ? start : 0;
    const hi = widen === 2 ? pool.length - 1 : end;
    for (let attempt = 0; attempt < 16; attempt++) {
      const syllable = pool[src.rng.int(lo, hi)]?.syllable;
      if (syllable && src.remaining(syllable) >= RUNES.HYPO_MIN_WORDS) return { kind: DG_RUNE.HYPO, a: syllable, b: "", n: 0 };
    }
  }
  return null;
}

export function hypoBand(pool: readonly SyllableRoll[], [min, max]: WordRange): [number, number] {
  let lo = 0;
  while (lo < pool.length && (pool[lo]?.count ?? 0) > max) lo++;
  let hi = lo - 1;
  while (hi + 1 < pool.length && (pool[hi + 1]?.count ?? 0) >= min) hi++;
  const need = Math.min(pool.length, Math.max(1, RUNES.HYPO_BAND_MIN));
  while (hi - lo + 1 < need && lo > 0) lo--;
  while (hi - lo + 1 < need && hi < pool.length - 1) hi++;
  return [lo, hi];
}

function rollRune(kind: number, difficulty: number, src: RuneSource): Rune | null {
  switch (kind) {
    case DG_RUNE.CONTAINS: {
      const syllable = sampleSyllable(src, difficulty, 4);
      return syllable ? { kind, a: syllable, b: "", n: 0 } : null;
    }
    case DG_RUNE.STARTS: {
      const prefix = sampleStarts(src, difficulty);
      return prefix ? { kind, a: prefix, b: "", n: 0 } : null;
    }
    case DG_RUNE.ENDS:
      return ends(src, difficulty);
    case DG_RUNE.LONG: {
      const base = shortScript(src.locale) ? RUNES.LONG_SCRIPT_BASE : RUNES.LONG_BASE;
      return { kind, a: "", b: "", n: Math.max(2, base + Math.min(RUNES.LONG_EXTRA_MAX, every(difficulty, RUNES.LONG_EVERY))) };
    }
    case DG_RUNE.SHORT: {
      const base = shortScript(src.locale) ? RUNES.SHORT_SCRIPT_BASE : RUNES.SHORT_BASE;
      return { kind, a: "", b: "", n: Math.max(2, difficulty >= RUNES.SHORT_TIGHT_FROM ? base - 1 : base) };
    }
    case DG_RUNE.REVERSE: {
      const n = RUNES.REVERSE_BASE + Math.min(RUNES.REVERSE_EXTRA_MAX, every(difficulty, RUNES.REVERSE_EVERY));
      const word = commonWord(src, n, n + RUNES.REVERSE_SPAN);
      return word ? { kind, a: word, b: "", n: 0 } : null;
    }
    case DG_RUNE.ECHO: {
      const n = RUNES.ECHO_BASE + Math.min(RUNES.ECHO_EXTRA_MAX, Math.floor(difficulty));
      const fresh = (word: string) => !src.used(word);
      const word = commonWord(src, n, n + RUNES.ECHO_SPAN, fresh) ?? commonWord(src, 5, 30, fresh);
      return word ? { kind, a: word, b: "", n: 0 } : null;
    }
    case DG_RUNE.BAN:
      return ban(src, difficulty);
    case DG_RUNE.PAIR:
      return pair(src, difficulty);
    case DG_RUNE.EXACT:
      return exact(src, difficulty);
    case DG_RUNE.CHAIN: {
      const letter = chainStart(src);
      return letter ? { kind, a: letter, b: "", n: 0 } : null;
    }
    case DG_RUNE.SEALED:
      return sealedRune(src, difficulty);
    case DG_RUNE.HYPO:
      return hypo(src, difficulty);
    default:
      return null;
  }
}

export function rollRuneOrFallback(kind: number, difficulty: number, src: RuneSource): Rune {
  const wanted = runeSupported(kind, src.locale, src.words) ? rollRune(kind, difficulty, src) : null;
  if (wanted) return wanted;
  const syllable = sampleSyllable(src, Math.max(0, difficulty - RUNES.FALLBACK_EASE), 1);
  return { kind: DG_RUNE.CONTAINS, a: syllable ?? "A", b: "", n: 0 };
}
