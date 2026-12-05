import type { DgLetters } from "./shared.js";

const SPACED_LOCALES = new Set(["vi"]);
const SCRIPT_LOCALES = new Set(["ja", "hi", "ar"]);
const DEVANAGARI_VIRAMA = 0x94d;
const DEVANAGARI_MARKS = new Set([0x93c, 0x93e, 0x93f, 0x940, 0x941, 0x942, 0x943, 0x947, 0x948, 0x949, 0x94b, 0x94c, 0x902, 0x901, 0x903]);
const NOT_PLAIN = new Set([0x20, 0x2d, 0x27, 0xb7, 0x30fc, 0x30fb]);

export const LETTERS_ONLY = /^\p{L}[\p{L}\p{M}]*$/u;
export const COMBINING_MARK = /\p{M}/u;

function aksharaStart(word: string, i: number): boolean {
  if (i <= 0 || i >= word.length) return true;
  const c = word.charCodeAt(i);
  if (DEVANAGARI_MARKS.has(c) || c === DEVANAGARI_VIRAMA) return false;
  if (c >= 0xdc00 && c <= 0xdfff && word.charCodeAt(i - 1) >= 0xd800 && word.charCodeAt(i - 1) <= 0xdbff) return false;
  return i === 1 || word.charCodeAt(i - 1) !== DEVANAGARI_VIRAMA;
}

function aksharas(word: string): number {
  let n = 0;
  for (let i = 1; i <= word.length; i++) if (aksharaStart(word, i)) n++;
  return n;
}

export function shortScript(locale: string): boolean {
  return SCRIPT_LOCALES.has(locale);
}

export function letterCount(word: string, locale: string): number {
  if (locale === "hi") return aksharas(word);
  return Array.from(SPACED_LOCALES.has(locale) ? word.replace(/ /g, "") : word).length;
}

export function usesBannedLetter(word: string, ban: string): boolean {
  for (const letter of ban) if (word.includes(letter)) return true;
  return false;
}

export function plainWord(word: string): boolean {
  if (!word) return false;
  for (let i = 0; i < word.length; i++) if (NOT_PLAIN.has(word.charCodeAt(i))) return false;
  return true;
}

export function uniqueLetters(word: string): string[] {
  return [...new Set(Array.from(word))];
}

export const LETTERS: DgLetters = { count: letterCount, banned: usesBannedLetter };
