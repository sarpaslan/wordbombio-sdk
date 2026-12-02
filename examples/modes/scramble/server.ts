import type { ServerScenario } from "@wordbombio/sdk/modules/server";

let sets: string[] = [];
let open: string[] = [];

function letters(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const ch of text) out.set(ch, (out.get(ch) ?? 0) + 1);
  return out;
}

function refill(): void {
  open = sets
    .map((set) => ({ set, at: Math.random() }))
    .sort((a, b) => a.at - b.at)
    .map((entry) => entry.set);
}

export default {
  setup() {
    sets = (wb.data("sets.txt") ?? "")
      .split("\n")
      .map((line) => line.trim().toUpperCase())
      .filter((line) => /^[A-Z]{3}$/.test(line));
    refill();
  },
  prompt() {
    if (!sets.length) return null;
    if (!open.length) refill();
    return open.pop() ?? null;
  },
  check({ word, prompt, locale }) {
    const have = letters(word);
    for (const [ch, need] of letters(prompt)) {
      if ((have.get(ch) ?? 0) < need) return false;
    }
    return wb.dict.has(word, locale);
  },
} satisfies ServerScenario;
