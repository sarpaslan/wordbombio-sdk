import { WordBombError, type AnchorKind, type SyllableRoll, type Words, type WordsInfo } from "@wordbombio/sdk";
import { LETTERS_ONLY, letterCount } from "../game/letters.js";
import type { DungeonRng } from "../game/rng.js";
import type { Anchor, AnchorAsk, ExactStartAsk, PickAsk, SyllableAsk, WordSource } from "./source.js";

export type WordsApi = Pick<Words, "syllables" | "anchors" | "pick" | "count" | "info">;

export const BANK = {
  IN_FLIGHT: 2,
  REQUESTS: 16,
  WINDOW_MS: 2000,
  SYLLABLES_N: 32,
  SYLLABLES_SIZE: 96,
  PREFIXES_SIZE: 256,
  ANCHORS_N: 16,
  ANCHORS_SIZE: 48,
  REFILL_READS: 16,
  DECK_SIZE: 3,
  RECENT_WORDS: 400,
  EXCLUDE_SYLLABLES: 200,
  SETS: 2,
  EXACT_SIZE: 12,
  EXACT_TRIES: 4,
  RETRY_MS: 30000,
  RATE_RETRY_MS: 2000,
  MAX_RETRY_MS: 600000,
};

class Throttle {
  private readonly started: number[] = [];
  private readonly urgent: Array<() => Promise<void>> = [];
  private readonly calm: Array<() => Promise<void>> = [];
  private running = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;

  run<T>(urgent: boolean, task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      (urgent ? this.urgent : this.calm).push(() => task().then(resolve, reject));
      this.pump();
    });
  }

  private pump(): void {
    const now = Date.now();
    while (this.started.length > 0 && now - (this.started[0] ?? now) >= BANK.WINDOW_MS) this.started.shift();
    while (this.running < BANK.IN_FLIGHT && this.started.length < BANK.REQUESTS) {
      const next = this.urgent.shift() ?? this.calm.shift();
      if (!next) return;
      this.running++;
      this.started.push(now);
      void next().finally(() => {
        this.running--;
        this.pump();
      });
    }
    if (this.timer || this.running >= BANK.IN_FLIGHT || (this.urgent.length === 0 && this.calm.length === 0)) return;
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.pump();
      },
      Math.max(0, BANK.WINDOW_MS - (now - (this.started[0] ?? now))),
    );
  }
}

interface BankSpec<T> {
  size: number;
  batch: number;
  full: boolean;
  paced?: boolean;
  key(item: T): string;
  fetch(skip: string[]): Promise<T[]>;
}

class Bank<T> {
  private items: T[] = [];
  private reads = 0;
  private complete = false;
  private retryAt = 0;
  private failures = 0;
  private loading: Promise<void> | null = null;
  private readonly handed: string[] = [];

  constructor(
    private readonly spec: BankSpec<T>,
    private readonly throttle: Throttle,
  ) {}

  read(): readonly T[] {
    this.reads++;
    this.top();
    return this.items;
  }

  take(item: T): void {
    const at = this.items.indexOf(item);
    if (at < 0) return;
    this.items.splice(at, 1);
    this.handed.push(this.spec.key(item));
    if (this.handed.length > BANK.RECENT_WORDS) this.handed.shift();
    this.top();
  }

  async settled(): Promise<boolean> {
    this.top();
    await this.loading;
    return this.items.length > 0;
  }

  private wants(): boolean {
    if (this.loading || Date.now() < this.retryAt) return false;
    if (this.spec.full) return this.items.length < this.spec.size;
    return this.items.length === 0 || (!this.complete && this.reads >= BANK.REFILL_READS);
  }

  private top(): void {
    if (!this.wants()) return;
    const skip = [...this.items.map((item) => this.spec.key(item)), ...this.handed];
    const fetch = () => this.spec.fetch(skip);
    this.loading = (this.spec.paced ? fetch() : this.throttle.run(this.items.length === 0, fetch))
      .then(
        (fresh) => this.store(fresh),
        (e: unknown) => {
          const base = e instanceof WordBombError && e.code === "RATE_LIMITED" ? BANK.RATE_RETRY_MS : BANK.RETRY_MS;
          this.retryAt = Date.now() + Math.min(BANK.MAX_RETRY_MS, base * 2 ** this.failures++);
        },
      )
      .finally(() => {
        this.loading = null;
      });
  }

  private store(fresh: T[]): void {
    this.failures = 0;
    const known = new Set(this.items.map((item) => this.spec.key(item)));
    const added = fresh.filter((item) => !known.has(this.spec.key(item)));
    if (added.length === 0) this.retryAt = Date.now() + BANK.RETRY_MS;
    if (added.length < this.spec.batch && !this.spec.full) this.complete = true;
    this.items = this.items.concat(added).slice(-this.spec.size);
    this.reads = 0;
  }
}

export class BankedWords implements WordSource {
  private readonly throttle = new Throttle();
  private readonly banks = new Map<string, Bank<unknown>>();
  private readonly infos = new Map<string, WordsInfo>();
  private readonly counts = new Map<string, Map<string, number>>();

  constructor(private readonly api: WordsApi) {}

  async warm(language: string): Promise<void> {
    if (this.infos.has(language)) return;
    this.infos.set(language, await this.throttle.run(true, () => this.api.info(language)));
  }

  async fill(language: string, asks: readonly SyllableAsk[]): Promise<boolean> {
    const filled = await Promise.all(asks.map((ask) => this.syllableBank(language, ask).settled()));
    return filled.some(Boolean);
  }

  info(language: string): WordsInfo | null {
    return this.infos.get(language) ?? null;
  }

  containing(language: string, syllable: string): number {
    return this.counts.get(language)?.get(syllable) ?? 0;
  }

  syllables(language: string, ask: SyllableAsk): readonly SyllableRoll[] {
    return this.syllableBank(language, ask).read();
  }

  syllableSet(language: string, ask: SyllableAsk): readonly string[] | null {
    const bank = this.bank<string[]>(`set|${language}|${JSON.stringify(ask)}`, {
      size: BANK.SETS,
      batch: 1,
      full: true,
      key: (set) => set.join(" "),
      fetch: async () => {
        const rolls = await this.api.syllables({ language, ...ask, n: ask.n ?? BANK.SYLLABLES_N });
        this.learn(language, rolls);
        return rolls.length >= (ask.n ?? 1) ? [rolls.map((r) => r.syllable)] : [];
      },
    });
    const [set] = bank.read();
    if (!set) return null;
    bank.take(set);
    return set;
  }

  anchors<K extends AnchorKind>(language: string, ask: AnchorAsk<K>): readonly Anchor<K>[] {
    return this.bank<Anchor<K>>(`anchors|${language}|${JSON.stringify(ask)}`, {
      size: BANK.ANCHORS_SIZE,
      batch: BANK.ANCHORS_N,
      full: false,
      key: (entry) => entry.anchor,
      fetch: async () => {
        const rolls = await this.api.anchors({ language, ...ask, n: BANK.ANCHORS_N });
        for (const roll of rolls) this.learnAnchor(language, roll);
        return rolls;
      },
    }).read();
  }

  pick(language: string, ask: PickAsk, rng: DungeonRng, accept: (word: string) => boolean = () => true): string | null {
    const deck = this.deck(language, ask);
    const words = deck.read().slice();
    for (const word of words) if (!accept(word)) deck.take(word);
    const fitting = words.filter(accept);
    if (fitting.length === 0) return null;
    const word = rng.pick(fitting);
    deck.take(word);
    return word;
  }

  stocked(language: string, ask: PickAsk): boolean {
    return this.deck(language, ask).read().length > 0;
  }

  exactStarts(language: string, ask: ExactStartAsk): readonly string[] {
    return this.bank<string>(`exact|${language}|${JSON.stringify(ask)}`, {
      size: BANK.EXACT_SIZE,
      batch: 1,
      full: true,
      paced: true,
      key: (entry) => entry,
      fetch: async () => {
        for (let attempt = 0; attempt < BANK.EXACT_TRIES; attempt++) {
          const entry = await this.exactStart(language, ask);
          if (entry) return [entry];
        }
        return [];
      },
    }).read();
  }

  private async exactStart(language: string, ask: ExactStartAsk): Promise<string | null> {
    const word = await this.throttle.run(false, () => this.api.pick({ language, length: ask.length, common: true, plain: true }));
    const letters = word ? Array.from(word) : [];
    const start = letters.slice(0, ask.size).join("");
    if (!word || letters.length <= ask.size || !LETTERS_ONLY.test(start)) return null;
    const n = letterCount(word, language);
    if (n < ask.size + 2) return null;
    const entry = `${start}=${n}`;
    const found = await this.throttle.run(false, () => this.api.count(entry, { language, edge: "starts" }));
    return found >= ask.need ? entry : null;
  }

  private syllableBank(language: string, ask: SyllableAsk): Bank<SyllableRoll> {
    const prefixes = ask.kind === "starts" && ask.length !== undefined;
    return this.bank<SyllableRoll>(`syllables|${language}|${JSON.stringify(ask)}`, {
      size: prefixes ? BANK.PREFIXES_SIZE : BANK.SYLLABLES_SIZE,
      batch: BANK.SYLLABLES_N,
      full: false,
      key: (roll) => roll.syllable,
      fetch: async (skip) => {
        const rolls = await this.api.syllables({ language, ...ask, n: BANK.SYLLABLES_N, exclude: skip.slice(-BANK.EXCLUDE_SYLLABLES) });
        this.learn(language, rolls);
        return rolls;
      },
    });
  }

  private deck(language: string, ask: PickAsk): Bank<string> {
    return this.bank<string>(`pick|${language}|${JSON.stringify(ask)}`, {
      size: BANK.DECK_SIZE,
      batch: 1,
      full: true,
      key: (word) => word,
      fetch: async (skip) => {
        const word = await this.api.pick({ language, ...ask, exclude: skip });
        return word ? [word] : [];
      },
    });
  }

  private bank<T>(key: string, spec: BankSpec<T>): Bank<T> {
    let bank = this.banks.get(key) as Bank<T> | undefined;
    if (!bank) {
      bank = new Bank(spec, this.throttle);
      this.banks.set(key, bank as Bank<unknown>);
    }
    return bank;
  }

  private learn(language: string, rolls: readonly SyllableRoll[]): void {
    for (const roll of rolls) this.note(language, roll.syllable, roll.count);
  }

  private learnAnchor(language: string, roll: Anchor): void {
    this.note(language, roll.anchor, roll.count);
    if (roll.kind === "pair") for (const [syllable, shared] of roll.table) this.note(language, syllable, shared);
  }

  private note(language: string, syllable: string, count: number): void {
    let counts = this.counts.get(language);
    if (!counts) {
      counts = new Map();
      this.counts.set(language, counts);
    }
    if (count > (counts.get(syllable) ?? 0)) counts.set(syllable, count);
  }
}
