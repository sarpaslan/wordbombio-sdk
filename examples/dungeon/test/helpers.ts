import assert from "node:assert/strict";
import type { DungeonHost } from "../src/game/run.js";
import { DungeonRun } from "../src/game/run.js";
import { runeAccepts, type Rune } from "../src/game/runes.js";
import { DG_PHASE, DG_RUNE, SUBMIT, dgReverse } from "../src/game/shared.js";
import { CATEGORIES, WORDS } from "./fixture.js";
import { MemoryWords } from "./memory.js";

export const EN = "en-US";
export const TR = "tr-TR";
export const FR = "fr-FR";
export const PL = "pl";

const HALF = [...WORDS.filter((_, i) => i % 2 === 0), ...Object.values(CATEGORIES).flat()];

export const words = new MemoryWords({
  [EN]: { words: WORDS, categories: CATEGORIES },
  [TR]: { words: [...new Set(HALF)].sort(), categories: CATEGORIES },
  [FR]: { words: WORDS, categories: CATEGORIES },
  [PL]: { words: WORDS, categories: CATEGORIES },
});

export interface Party {
  players: string[];
  out: Set<string>;
  bots: Set<string>;
  languages: Record<string, string>;
  events: Array<{ type: string; data: Record<string, unknown> }>;
  clock: number[];
  finished: boolean;
}

export interface PartyOptions {
  languages?: Record<string, string>;
  bots?: readonly string[];
}

export function makeHost(players: string[], options: PartyOptions = {}): { host: DungeonHost; party: Party } {
  const party: Party = { players, out: new Set(), bots: new Set(options.bots), languages: options.languages ?? {}, events: [], clock: [], finished: false };
  const alive = () => party.players.filter((sid) => !party.out.has(sid));
  const localeOf = (sid: string) => party.languages[sid] ?? EN;
  const host: DungeonHost = {
    locales: () => [...new Set(alive().map(localeOf))],
    localeOf,
    alive,
    humans: () => alive().filter((sid) => !party.bots.has(sid)),
    setClock: (seconds) => {
      party.clock.push(seconds);
    },
    emit: (type, data) => {
      party.events.push({ type, data });
    },
    finished: () => {
      party.finished = true;
    },
  };
  return { host, party };
}

export function newRun(players: string[], seed: number, options: PartyOptions & { shrine?: number | null } = {}): { run: DungeonRun; party: Party } {
  const { host, party } = makeHost(players, options);
  return { run: new DungeonRun(host, words, seed, options.shrine ?? null), party };
}

export function localeOf(party: Party, sid: string): string {
  return party.languages[sid] ?? EN;
}

export function play(run: DungeonRun, party: Party, sid: string, word: string): number {
  return run.submit(sid, words.check(localeOf(party, sid), word));
}

export function lands(run: DungeonRun, party: Party, sid: string, word: string | null): boolean {
  return !!word && play(run, party, sid, word) === SUBMIT.CORRECT;
}

export function plain(word: string): boolean {
  return !!word && !/[ '-]/.test(word);
}

export function findWord(language: string, accept: (word: string) => boolean): string | null {
  return words.words(language).find((w) => plain(w) && accept(w)) ?? null;
}

export function solve(run: DungeonRun, language: string, rune: Rune, keep: (word: string) => boolean = () => true): string | null {
  if (rune.kind === DG_RUNE.REVERSE) return dgReverse(rune.a);
  if (rune.kind === DG_RUNE.SEALED || rune.kind === DG_RUNE.ECHO) return rune.a;
  const hypo = rune.kind === DG_RUNE.HYPO;
  return words.words(language).find((w) => (hypo || plain(w)) && !run.used.has(w) && runeAccepts(rune, words.check(language, w), language) && keep(w)) ?? null;
}

export function lastEvent(party: Party, type: string): Record<string, unknown> {
  const event = party.events.filter((e) => e.type === type).pop();
  assert.ok(event, `no ${type} event`);
  return event.data;
}

export function count(party: Party, type: string): number {
  return party.events.filter((e) => e.type === type).length;
}

export function advance(run: DungeonRun, ms: number): void {
  for (let t = 0; t < ms; t += 100) run.tick(100);
}

export function until(run: DungeonRun, phase: number, limit = 100): void {
  for (let i = 0; i < limit && run.state.ph !== phase; i++) run.tick(100);
  assert.equal(run.state.ph, phase);
}

export function untilStrike(run: DungeonRun): void {
  until(run, DG_PHASE.STRIKE);
}

export function syllablesOf(raw: string | undefined): string[] {
  return raw ? raw.split("|") : [];
}
