import type { AnchorKind, AnchorRoll, PickQuery, SyllableKind, SyllableRoll, WordRange, WordsInfo } from "@wordbombio/sdk";
import type { DungeonRng } from "../game/rng.js";

export const NO_MAX = 10_000_000;

export interface SyllableAsk {
  kind: SyllableKind;
  count: WordRange;
  length?: WordRange;
  real?: number;
  disjoint?: boolean;
  n?: number;
}

export interface AnchorAsk<K extends AnchorKind = AnchorKind> {
  kind: K;
  count: WordRange;
  need: number;
}

export type Anchor<K extends AnchorKind = AnchorKind> = Extract<AnchorRoll, { kind: K }>;

export type PickAsk = Omit<PickQuery, "language" | "exclude">;

export interface ExactStartAsk {
  size: number;
  length: WordRange;
  need: number;
}

export interface WordCheck {
  word: string;
  valid: boolean;
  folded: boolean;
  categories: readonly string[];
}

export interface WordSource {
  warm(language: string): Promise<void>;
  fill(language: string, asks: readonly SyllableAsk[]): Promise<boolean>;
  info(language: string): WordsInfo | null;
  containing(language: string, syllable: string): number;
  syllables(language: string, ask: SyllableAsk): readonly SyllableRoll[];
  syllableSet(language: string, ask: SyllableAsk, rng: DungeonRng): readonly string[] | null;
  anchors<K extends AnchorKind>(language: string, ask: AnchorAsk<K>): readonly Anchor<K>[];
  pick(language: string, ask: PickAsk, rng: DungeonRng, accept?: (word: string) => boolean): string | null;
  stocked(language: string, ask: PickAsk): boolean;
  exactStarts(language: string, ask: ExactStartAsk): readonly string[];
}
