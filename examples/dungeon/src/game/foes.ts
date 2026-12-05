import { ACTS } from "../tuning.js";
import { DG_ACT_LEVELS, DG_FOE, DG_INTENT, DG_LEVELS, DG_RUNE } from "./shared.js";

export interface FoeSpecies {
  id: number;
  sprite?: number;
  runes: readonly number[];
  rounds: number;
  weight: number;
  minDepth: number;
  maxDepth?: number;
  intents: Partial<Record<number, number>>;
  elite?: boolean;
  boss?: boolean;
  phases?: readonly (readonly number[])[];
  minion?: number;
  oneShot?: boolean;
  special?: boolean;
  bounty?: number;
  pace?: number;
  hitScale?: number;
}

const I = DG_INTENT;
const R = DG_RUNE;

export const FOES: readonly FoeSpecies[] = [
  { id: DG_FOE.SLIME, runes: [R.CONTAINS], rounds: 1.4, weight: 30, minDepth: 0, maxDepth: 3, intents: { [I.IDLE]: 3, [I.ATTACK]: 4, [I.GUARD]: 1 } },
  { id: DG_FOE.GHOUL, runes: [R.CONTAINS], rounds: 2, weight: 26, minDepth: 0, intents: { [I.IDLE]: 2, [I.ATTACK]: 6, [I.CHARGE]: 1 } },
  { id: DG_FOE.SKITTER, runes: [R.SHORT], rounds: 1.2, weight: 12, minDepth: 0, maxDepth: 6, intents: { [I.ATTACK]: 5, [I.IDLE]: 3 } },
  { id: DG_FOE.MAW, runes: [R.STARTS], rounds: 2, weight: 18, minDepth: 0.4, intents: { [I.ATTACK]: 5, [I.CHARGE]: 2, [I.IDLE]: 1 } },
  { id: DG_FOE.WRAITH, runes: [R.ENDS], rounds: 2, weight: 14, minDepth: 1, intents: { [I.ATTACK]: 4, [I.GUARD]: 2, [I.MEND]: 1 } },
  { id: DG_FOE.BRUTE, runes: [R.LONG], rounds: 3, weight: 12, minDepth: 1.2, intents: { [I.CHARGE]: 4, [I.ATTACK]: 2, [I.GUARD]: 2 } },
  { id: DG_FOE.ECHO, runes: [R.ECHO], rounds: 1.6, weight: 10, minDepth: 0.6, intents: { [I.ATTACK]: 3, [I.IDLE]: 2, [I.GUARD]: 1 } },
  { id: DG_FOE.MIRROR, runes: [R.REVERSE], rounds: 1.8, weight: 9, minDepth: 1.6, intents: { [I.ATTACK]: 4, [I.GUARD]: 2 } },
  { id: DG_FOE.SERPENT, runes: [R.CHAIN], rounds: 2.4, weight: 9, minDepth: 2, intents: { [I.ATTACK]: 4, [I.REND]: 1, [I.CHARGE]: 1 } },
  { id: DG_FOE.SPHINX, runes: [R.SEALED], rounds: 4, weight: 5, minDepth: 2.4, intents: { [I.IDLE]: 2, [I.SMASH]: 1, [I.CHARGE]: 2 }, oneShot: true },
  { id: DG_FOE.HEXER, runes: [R.BAN], rounds: 3.2, weight: 8, minDepth: 1, intents: { [I.MEND]: 2, [I.ATTACK]: 3, [I.REND]: 1 }, elite: true },
  { id: DG_FOE.HYDRA, runes: [R.PAIR], rounds: 3.6, weight: 8, minDepth: 1, intents: { [I.REND]: 3, [I.ATTACK]: 2, [I.GUARD]: 1 }, elite: true },
  { id: DG_FOE.WARDEN, runes: [R.EXACT], rounds: 3.8, weight: 8, minDepth: 1.5, intents: { [I.GUARD]: 3, [I.CHARGE]: 2, [I.ATTACK]: 2 }, elite: true },
  { id: DG_FOE.MIMIC, runes: [R.CONTAINS], rounds: 2.6, weight: 0, minDepth: 0, intents: { [I.ATTACK]: 5, [I.REND]: 2 } },
  { id: DG_FOE.POLYGLOT, runes: [R.CONTAINS, R.STARTS], rounds: 3, weight: 4, minDepth: 1, intents: { [I.ATTACK]: 4, [I.REND]: 1, [I.IDLE]: 2 }, special: true, bounty: 25 },
  { id: DG_FOE.LADDER_KNIGHT, runes: [R.CONTAINS], rounds: 3.2, weight: 5, minDepth: 1.4, intents: { [I.ATTACK]: 4, [I.GUARD]: 2, [I.CHARGE]: 1 }, special: true, bounty: 25 },
  { id: DG_FOE.TWIN_SUN, runes: [R.CONTAINS], rounds: 2.4, weight: 4, minDepth: 1.8, intents: { [I.ATTACK]: 4, [I.REND]: 1, [I.IDLE]: 2 }, special: true, bounty: 15 },
  { id: DG_FOE.TWIN_MOON, runes: [R.CONTAINS], rounds: 2.4, weight: 0, minDepth: 1.8, intents: { [I.ATTACK]: 4, [I.REND]: 1, [I.IDLE]: 2 }, special: true, bounty: 15 },
  { id: DG_FOE.HYPO_GOLEM, runes: [R.HYPO], rounds: 9, weight: 3, minDepth: 2.4, intents: { [I.ATTACK]: 3, [I.CHARGE]: 2, [I.IDLE]: 2, [I.GUARD]: 1 }, special: true, bounty: 40, pace: 1.25, hitScale: 1.3 },
  { id: DG_FOE.INKLING, runes: [R.CONTAINS], rounds: 1.3, weight: 26, minDepth: 0, maxDepth: 4, intents: { [I.IDLE]: 3, [I.ATTACK]: 4, [I.REND]: 1 } },
  { id: DG_FOE.BOOKWORM, runes: [R.STARTS], rounds: 1.8, weight: 20, minDepth: 0, maxDepth: 6, intents: { [I.ATTACK]: 5, [I.IDLE]: 2, [I.CHARGE]: 1 } },
  { id: DG_FOE.GARGOYLE, runes: [R.LONG], rounds: 3.2, weight: 11, minDepth: 1, intents: { [I.GUARD]: 4, [I.ATTACK]: 3, [I.CHARGE]: 1 } },
  { id: DG_FOE.CANDLE_IMP, runes: [R.SHORT], rounds: 1.1, weight: 12, minDepth: 0.4, maxDepth: 8, intents: { [I.ATTACK]: 6, [I.IDLE]: 2 }, pace: 0.8 },
  { id: DG_FOE.BAT_SWARM, runes: [R.CONTAINS], rounds: 1.6, weight: 14, minDepth: 0.8, intents: { [I.ATTACK]: 5, [I.REND]: 1, [I.IDLE]: 2 } },
  { id: DG_FOE.SPORE_SHAMAN, runes: [R.ENDS], rounds: 2.2, weight: 9, minDepth: 1.4, minion: DG_FOE.SLIME, intents: { [I.ATTACK]: 3, [I.SUMMON]: 2, [I.IDLE]: 2, [I.GUARD]: 1 } },
  { id: DG_FOE.LANTERN_GHOST, runes: [R.ECHO], rounds: 1.7, weight: 10, minDepth: 1, intents: { [I.ATTACK]: 3, [I.IDLE]: 2, [I.REND]: 1 } },
  { id: DG_FOE.FROST_WISP, runes: [R.REVERSE], rounds: 1.7, weight: 9, minDepth: 1.2, intents: { [I.ATTACK]: 4, [I.GUARD]: 1, [I.IDLE]: 2 } },
  { id: DG_FOE.RUST_KNIGHT, runes: [R.EXACT], rounds: 4, weight: 8, minDepth: 2, intents: { [I.GUARD]: 3, [I.CHARGE]: 2, [I.ATTACK]: 2, [I.REND]: 1 }, elite: true },
  { id: DG_FOE.QUILL_WITCH, runes: [R.BAN], rounds: 3.2, weight: 8, minDepth: 2, intents: { [I.MEND]: 3, [I.ATTACK]: 3, [I.REND]: 1, [I.IDLE]: 1 }, elite: true },
  { id: DG_FOE.TOME_MIMIC, runes: [R.SEALED], rounds: 4.4, weight: 6, minDepth: 2.4, intents: { [I.IDLE]: 1, [I.CHARGE]: 3, [I.ATTACK]: 2, [I.REND]: 1 }, elite: true, oneShot: true },
  { id: DG_FOE.SCRIBE_GOLEM, runes: [R.PAIR], rounds: 4.2, weight: 7, minDepth: 2.6, intents: { [I.GUARD]: 2, [I.ATTACK]: 3, [I.CHARGE]: 2 }, elite: true, pace: 1.15, hitScale: 1.15 },
  {
    id: DG_FOE.BONE_KING,
    runes: [R.CONTAINS],
    rounds: 4.5,
    weight: 0,
    minDepth: 0,
    boss: true,
    minion: DG_FOE.GHOUL,
    intents: { [I.ATTACK]: 4, [I.CHARGE]: 2, [I.SUMMON]: 2, [I.GUARD]: 2, [I.IDLE]: 1 },
    phases: [[R.CONTAINS], [R.LONG, R.STARTS], [R.BAN, R.EXACT]],
  },
  {
    id: DG_FOE.CANDLE_MOTHER,
    runes: [R.STARTS],
    rounds: 4.5,
    weight: 0,
    minDepth: 0,
    boss: true,
    minion: DG_FOE.SLIME,
    intents: { [I.ATTACK]: 3, [I.MEND]: 2, [I.SUMMON]: 2, [I.REND]: 1, [I.GUARD]: 2 },
    phases: [[R.STARTS, R.ENDS], [R.CHAIN], [R.PAIR]],
  },
  {
    id: DG_FOE.DROWNED,
    runes: [R.ENDS],
    rounds: 4,
    weight: 0,
    minDepth: 0,
    boss: true,
    minion: DG_FOE.WRAITH,
    intents: { [I.REND]: 2, [I.ATTACK]: 2, [I.GUARD]: 2, [I.CHARGE]: 2, [I.SUMMON]: 1 },
    phases: [[R.ENDS], [R.REVERSE, R.ECHO], [R.EXACT, R.PAIR]],
  },
  {
    id: DG_FOE.BOMB_LORD,
    runes: [R.CONTAINS],
    rounds: 7,
    weight: 0,
    minDepth: 0,
    boss: true,
    minion: DG_FOE.CANDLE_IMP,
    intents: { [I.CHARGE]: 3, [I.ATTACK]: 3, [I.GUARD]: 2, [I.SUMMON]: 1 },
    phases: [[R.CONTAINS], [R.PAIR, R.LONG], [R.BAN, R.CHAIN]],
  },
];

const BY_ID = new Map<number, FoeSpecies>(FOES.map((f) => [f.id, f]));

export function foeSpecies(id: number): FoeSpecies {
  const species = BY_ID.get(id);
  if (!species) throw new Error(`unknown dungeon foe ${id}`);
  return species;
}

export const ACT_BOSSES: readonly number[] = [DG_FOE.BONE_KING, DG_FOE.CANDLE_MOTHER, DG_FOE.DROWNED];
export const FINAL_BOSS = DG_FOE.BOMB_LORD;

const NO_FEATURE: ReadonlySet<number> = new Set();

export function actBoss(act: number): number {
  if (act >= DG_LEVELS / DG_ACT_LEVELS) return FINAL_BOSS;
  return ACT_BOSSES[(Math.max(1, act) - 1) % ACT_BOSSES.length] ?? FINAL_BOSS;
}

function open(f: FoeSpecies, depth: number, featured: ReadonlySet<number>): boolean {
  const early = featured.has(f.id) ? ACTS.FEATURE_EARLY : 0;
  return depth >= f.minDepth - early && (f.maxDepth === undefined || depth <= f.maxDepth + early);
}

export function commonFoes(depth: number, featured: ReadonlySet<number> = NO_FEATURE): FoeSpecies[] {
  return FOES.filter((f) => !f.boss && !f.elite && !f.special && f.weight > 0 && open(f, depth, featured));
}

export function eliteFoes(depth: number, featured: ReadonlySet<number> = NO_FEATURE): FoeSpecies[] {
  return FOES.filter((f) => f.elite && open(f, depth, featured));
}

export function specialFoes(depth: number, featured: ReadonlySet<number> = NO_FEATURE): FoeSpecies[] {
  return FOES.filter((f) => f.special && f.weight > 0 && open(f, depth, featured));
}
