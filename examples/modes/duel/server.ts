import type { ServerMode } from "@wordbombio/sdk/modules/server";

const LETTERS = "AEIOUAEIOURSTLNCDMPGBHKWY";
const TRIES = 40;
const MIN_WORDS = 150;

const scores = new Map<string, number>();
let target = 10;

function syllable(locale: string): string | null {
  for (let i = 0; i < TRIES; i++) {
    const size = Math.random() < 0.7 ? 2 : 3;
    let text = "";
    while (text.length < size) text += LETTERS.charAt(Math.floor(Math.random() * LETTERS.length));
    if (wb.dict.count(text, locale) >= MIN_WORDS && wb.dict.available(text, locale)) return text;
  }
  return null;
}

function points(word: string): number {
  return word.length >= 10 ? 3 : word.length >= 7 ? 2 : 1;
}

function standings(): string[] {
  return wb
    .players()
    .map((p) => p.sid)
    .sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
}

export default {
  setup({ settings }) {
    target = typeof settings.target === "number" ? settings.target : 10;
    scores.clear();
  },
  prompt({ locale }) {
    return syllable(locale);
  },
  solve({ sid, word }) {
    const gained = points(word);
    const total = (scores.get(sid) ?? 0) + gained;
    scores.set(sid, total);
    wb.score(sid, gained);
    wb.send("point", { sid, gained });
    if (total >= target) wb.finish(standings());
  },
} satisfies ServerMode;
