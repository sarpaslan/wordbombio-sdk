export class UsedWords {
  private readonly words = new Set<string>();
  private readonly counts = new Map<string, number>();

  get size(): number {
    return this.words.size;
  }

  has(word: string): boolean {
    return this.words.has(word);
  }

  add(word: string): void {
    if (this.words.has(word)) return;
    this.words.add(word);
    for (const [syllable, n] of this.counts) if (word.includes(syllable)) this.counts.set(syllable, n + 1);
  }

  containing(syllable: string): number {
    let n = this.counts.get(syllable);
    if (n === undefined) {
      n = 0;
      for (const word of this.words) if (word.includes(syllable)) n++;
      this.counts.set(syllable, n);
    }
    return n;
  }
}
