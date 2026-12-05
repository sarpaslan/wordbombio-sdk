import { ACTS } from "../tuning.js";
import type { FoeSpecies } from "./foes.js";
import { DungeonRng } from "./rng.js";
import { DG_ACT_LEVELS, DG_BIOME, DG_BIOME_COUNT, DG_BIOME_TWIST, DG_FOE, DG_LEVELS, DG_RUNE, DG_TWIST } from "./shared.js";

const B = DG_BIOME;
const F = DG_FOE;

const BIOME_FOES: readonly (readonly number[])[] = [
  [F.INKLING, F.BOOKWORM, F.SLIME, F.GHOUL, F.SKITTER, F.MAW, F.ECHO, F.HEXER, F.HYDRA],
  [F.GHOUL, F.WRAITH, F.BRUTE, F.GARGOYLE, F.BAT_SWARM, F.SERPENT, F.WARDEN, F.RUST_KNIGHT, F.LADDER_KNIGHT],
  [F.SLIME, F.WRAITH, F.MIRROR, F.ECHO, F.FROST_WISP, F.SERPENT, F.LANTERN_GHOST, F.HYDRA, F.TWIN_SUN],
  [F.INKLING, F.BOOKWORM, F.SPHINX, F.ECHO, F.LANTERN_GHOST, F.MAW, F.QUILL_WITCH, F.TOME_MIMIC, F.SCRIBE_GOLEM, F.LADDER_KNIGHT],
  [F.BAT_SWARM, F.GARGOYLE, F.CANDLE_IMP, F.SKITTER, F.MAW, F.WRAITH, F.WARDEN, F.HEXER, F.TWIN_SUN],
  [F.SPORE_SHAMAN, F.SLIME, F.BOOKWORM, F.MAW, F.GHOUL, F.SERPENT, F.HYDRA, F.QUILL_WITCH, F.HYPO_GOLEM],
  [F.BRUTE, F.GARGOYLE, F.CANDLE_IMP, F.GHOUL, F.SKITTER, F.RUST_KNIGHT, F.WARDEN, F.SCRIBE_GOLEM, F.LADDER_KNIGHT],
  [F.CANDLE_IMP, F.SKITTER, F.SERPENT, F.MIRROR, F.BAT_SWARM, F.BRUTE, F.RUST_KNIGHT, F.SCRIBE_GOLEM, F.HEXER, F.TWIN_SUN],
  [F.FROST_WISP, F.LANTERN_GHOST, F.WRAITH, F.MIRROR, F.SPHINX, F.GARGOYLE, F.TOME_MIMIC, F.WARDEN, F.HYPO_GOLEM, F.POLYGLOT],
  [
    F.CANDLE_IMP, F.SPORE_SHAMAN, F.SERPENT, F.SPHINX, F.BRUTE, F.LANTERN_GHOST, F.FROST_WISP, F.GARGOYLE,
    F.RUST_KNIGHT, F.QUILL_WITCH, F.TOME_MIMIC, F.SCRIBE_GOLEM, F.HYDRA,
    F.POLYGLOT, F.TWIN_SUN, F.LADDER_KNIGHT, F.HYPO_GOLEM,
  ],
];

const FEATURED: readonly ReadonlySet<number>[] = BIOME_FOES.map((list) => new Set(list));
const CELLARS_FEATURED: ReadonlySet<number> = new Set(BIOME_FOES[B.CELLARS]);

export function biomeFeatured(biome: number): ReadonlySet<number> {
  return FEATURED[biome] ?? CELLARS_FEATURED;
}

export function biomeTwist(biome: number): number {
  return DG_BIOME_TWIST[biome] ?? DG_TWIST.NONE;
}

export function actOrder(seed: number): number[] {
  const pool: number[] = [];
  for (let b = 0; b < DG_BIOME_COUNT; b++) if (b !== B.CELLARS && b !== B.CORE) pool.push(b);
  new DungeonRng(seed).shuffle(pool);
  const acts = DG_LEVELS / DG_ACT_LEVELS;
  const order: number[] = [B.CELLARS];
  for (let i = 0; order.length < acts - 1; i++) order.push(pool[i % pool.length] ?? B.CELLARS);
  order.push(B.CORE);
  return order;
}

export function biomeWeight(species: FoeSpecies, biome: number): number {
  let w = species.weight * (biomeFeatured(biome).has(species.id) ? ACTS.FEATURED_WEIGHT : ACTS.OTHER_WEIGHT);
  const twist = biomeTwist(biome);
  if (twist === DG_TWIST.SEALED && species.runes.includes(DG_RUNE.SEALED)) w *= ACTS.SEALED_WEIGHT;
  if (twist === DG_TWIST.MIRROR && (species.runes.includes(DG_RUNE.REVERSE) || species.runes.includes(DG_RUNE.ECHO))) w *= ACTS.MIRROR_WEIGHT;
  return w;
}
