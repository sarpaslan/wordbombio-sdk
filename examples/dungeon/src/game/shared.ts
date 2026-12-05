export const DG_PHASE = {
  ENTER: 0,
  STRIKE: 1,
  CLEAR: 3,
  CHEST: 4,
  PUZZLE: 5,
  VOTE: 6,
  WALK: 7,
  SHRINE: 8,
  DESCEND: 9,
  WIPE: 10,
  LOOT: 11,
  VICTORY: 12,
  SHOP: 13,
} as const;

export const DG_ROOM = {
  COMBAT: 0,
  ELITE: 1,
  TREASURE: 2,
  SHRINE: 3,
  PUZZLE: 4,
  BOSS: 5,
  HYPO: 6,
  MERCHANT: 7,
  VAULT: 8,
  HIDDEN: 9,
} as const;

export const DG_RUNE = {
  CONTAINS: 0,
  STARTS: 1,
  ENDS: 2,
  LONG: 3,
  SHORT: 4,
  REVERSE: 5,
  BAN: 6,
  PAIR: 7,
  EXACT: 8,
  CHAIN: 9,
  SEALED: 10,
  ECHO: 11,
  HYPO: 12,
} as const;

export const DG_INTENT = {
  IDLE: 0,
  ATTACK: 1,
  REND: 2,
  GUARD: 3,
  CHARGE: 4,
  SMASH: 5,
  SUMMON: 6,
  MEND: 7,
} as const;

export const DG_FOE_FLAG = {
  GUARDED: 1,
  BOSS: 4,
  ENRAGED: 8,
  SPARE: 16,
  WINDUP: 32,
  LINKED: 64,
} as const;

export const DG_FOE = {
  GHOUL: 0,
  MAW: 1,
  WRAITH: 2,
  BRUTE: 3,
  SKITTER: 4,
  MIRROR: 5,
  ECHO: 6,
  HEXER: 7,
  HYDRA: 8,
  WARDEN: 9,
  SERPENT: 10,
  SPHINX: 11,
  MIMIC: 12,
  SLIME: 13,
  BONE_KING: 14,
  CANDLE_MOTHER: 15,
  DROWNED: 16,
  BOMB_LORD: 17,
  HYPO_GOLEM: 18,
  POLYGLOT: 19,
  TWIN_SUN: 20,
  TWIN_MOON: 21,
  LADDER_KNIGHT: 22,
  INKLING: 23,
  BOOKWORM: 24,
  GARGOYLE: 25,
  CANDLE_IMP: 26,
  BAT_SWARM: 27,
  RUST_KNIGHT: 28,
  QUILL_WITCH: 29,
  SPORE_SHAMAN: 30,
  LANTERN_GHOST: 31,
  TOME_MIMIC: 32,
  FROST_WISP: 33,
  SCRIBE_GOLEM: 34,
} as const;

export const DG_FOE_COUNT = 35;

export const DG_GIMMICK = {
  NONE: 0,
  HYPO: 1,
  TONGUE: 2,
  TWIN: 3,
  LADDER: 4,
} as const;

export function dgGimmick(kind: number): number {
  switch (kind) {
    case DG_FOE.HYPO_GOLEM:
      return DG_GIMMICK.HYPO;
    case DG_FOE.POLYGLOT:
      return DG_GIMMICK.TONGUE;
    case DG_FOE.TWIN_SUN:
    case DG_FOE.TWIN_MOON:
      return DG_GIMMICK.TWIN;
    case DG_FOE.LADDER_KNIGHT:
      return DG_GIMMICK.LADDER;
    default:
      return DG_GIMMICK.NONE;
  }
}

export const DG_PUZZLE = {
  WHEEL: 0,
  CHAIN: 1,
  SEALED: 2,
  TORCH: 3,
  STATUE: 4,
  WORDLE: 5,
} as const;

export const DG_WORDLE_LETTERS = 5;
export const DG_WORDLE_TRIES = 6;

export const DG_CHEST = {
  NONE: 0,
  LOCKED: 1,
  OPEN: 2,
  MIMIC: 3,
  EMPTY: 4,
} as const;

export const DG_LOOT = {
  CHEST: 0,
  ELITE: 1,
  BOSS: 2,
  PUZZLE: 3,
  MIMIC: 4,
  HYPO: 5,
  VAULT: 6,
} as const;

export const DG_LEVELS = 100;
export const DG_ACT_LEVELS = 10;
export const DG_MERCHANT_AT = 4;
export const DG_MERCHANT_FROM = 14;

export function dgAct(level: number): number {
  return Math.floor((Math.max(1, level) - 1) / DG_ACT_LEVELS) + 1;
}

export const DG_BIOME = {
  CELLARS: 0,
  CATACOMBS: 1,
  FLOODED: 2,
  LIBRARY: 3,
  BELFRY: 4,
  GROTTO: 5,
  FORGE: 6,
  CLOCKWORK: 7,
  FROST: 8,
  CORE: 9,
} as const;

export const DG_BIOME_COUNT = 10;

export const DG_TWIST = {
  NONE: 0,
  DARK: 1,
  MIRROR: 2,
  SEALED: 3,
  SWARM: 4,
  FOG: 5,
  ELITE: 6,
  FAST: 7,
  HYPO: 8,
} as const;

export const DG_BIOME_TWIST: readonly number[] = [
  DG_TWIST.NONE,
  DG_TWIST.DARK,
  DG_TWIST.MIRROR,
  DG_TWIST.SEALED,
  DG_TWIST.SWARM,
  DG_TWIST.FOG,
  DG_TWIST.ELITE,
  DG_TWIST.FAST,
  DG_TWIST.HYPO,
  DG_TWIST.FAST,
];

export const DG_MAX_FOES = 3;
export const DG_SEP = "|";
export const DG_RUNE_SEP = "~";
export const DG_LEN_SEP = "=";
export const DG_MASK = "_";
export const DG_MAX_DOORS = 3;
export const DG_NO_PICK = 255;

export function dgTorchStart(entry: string): string {
  const at = entry.indexOf(DG_LEN_SEP);
  return at < 0 ? entry : entry.slice(0, at);
}

export function dgTorchLength(entry: string): number {
  const at = entry.indexOf(DG_LEN_SEP);
  return at < 0 ? 0 : Number(entry.slice(at + 1)) || 0;
}

export function dgFixedRoom(level: number): number {
  const at = level % DG_ACT_LEVELS;
  if (at === 0) return DG_ROOM.BOSS;
  if (at === DG_MERCHANT_AT && level >= DG_MERCHANT_FROM) return DG_ROOM.MERCHANT;
  return -1;
}

export function dgDoorCount(level: number): number {
  if (dgFixedRoom(level + 1) >= 0) return 1;
  return level === 1 ? 2 : DG_MAX_DOORS;
}

export const SUBMIT = {
  WRONG: 0,
  CORRECT: 1,
  TYPED_BEFORE: 2,
  NOT_IN_DICTIONARY: 5,
} as const;

export type SubmitResult = (typeof SUBMIT)[keyof typeof SUBMIT];

export interface DgRune {
  kind: number;
  a: string;
  b: string;
  n: number;
}

export interface DgLetters {
  count(word: string, locale: string): number;
  banned(word: string, letters: string): boolean;
}

export function dgReverse(word: string): string {
  return Array.from(word).reverse().join("");
}

export function dgRuneFits(rune: DgRune, word: string, locale: string, letters: DgLetters): boolean {
  switch (rune.kind) {
    case DG_RUNE.CONTAINS:
    case DG_RUNE.ECHO:
    case DG_RUNE.HYPO:
      return word.includes(rune.a);
    case DG_RUNE.STARTS:
    case DG_RUNE.CHAIN:
      return word.startsWith(rune.a);
    case DG_RUNE.ENDS:
      return word.endsWith(rune.a);
    case DG_RUNE.LONG:
      return letters.count(word, locale) >= rune.n;
    case DG_RUNE.SHORT:
      return letters.count(word, locale) <= rune.n;
    case DG_RUNE.REVERSE:
      return word === dgReverse(rune.a);
    case DG_RUNE.BAN:
      return word.includes(rune.a) && !letters.banned(word, rune.b);
    case DG_RUNE.PAIR:
      return word.includes(rune.a) && word.includes(rune.b);
    case DG_RUNE.EXACT:
      return word.includes(rune.a) && letters.count(word, locale) === rune.n;
    case DG_RUNE.SEALED:
      return word === rune.a;
    default:
      return false;
  }
}

const DG_RANK_SPAN = 256;

function dgRank(at: number, word: string, length: number): number {
  return (at < 0 ? word.length : at) * DG_RANK_SPAN - Math.min(DG_RANK_SPAN - 1, length);
}

export function dgRuneRank(rune: DgRune, word: string): number {
  switch (rune.kind) {
    case DG_RUNE.STARTS:
    case DG_RUNE.CHAIN:
    case DG_RUNE.REVERSE:
    case DG_RUNE.SEALED:
      return dgRank(0, word, rune.a.length);
    case DG_RUNE.ENDS:
      return dgRank(word.length - rune.a.length, word, rune.a.length);
    case DG_RUNE.LONG:
    case DG_RUNE.SHORT:
      return dgRank(-1, word, 0);
    case DG_RUNE.PAIR: {
      const a = word.indexOf(rune.a);
      const b = word.indexOf(rune.b);
      return dgRank(a < 0 ? b : b < 0 ? a : Math.min(a, b), word, Math.max(rune.a.length, rune.b.length));
    }
    default:
      return dgRank(word.indexOf(rune.a), word, rune.a.length);
  }
}

export interface DgTargetRules<T> {
  fits(foe: T): boolean;
  blocked(foe: T): boolean;
  spare(foe: T): boolean;
  rank(foe: T): number;
}

export function dgPickTarget<T>(foes: readonly T[], rules: DgTargetRules<T>): T | null {
  let best: T | null = null;
  let bestTier = 3;
  let bestRank = Infinity;
  for (const foe of foes) {
    if (!rules.fits(foe)) continue;
    const tier = rules.blocked(foe) ? 2 : rules.spare(foe) ? 1 : 0;
    if (tier > bestTier) continue;
    const rank = rules.rank(foe);
    if (tier < bestTier || rank < bestRank) {
      best = foe;
      bestTier = tier;
      bestRank = rank;
    }
  }
  return best;
}

export function dgSplash<T>(foes: readonly T[], rules: DgTargetRules<T>, primary: T): T[] {
  const out = [primary];
  if (rules.blocked(primary) || rules.spare(primary)) return out;
  for (const foe of foes) {
    if (foe === primary || !rules.fits(foe) || rules.blocked(foe) || rules.spare(foe)) continue;
    out.push(foe);
  }
  return out;
}

export const DG_RELIC = {
  HYPO_HONE: 0,
  LONG_BLADE: 1,
  SHORT_FUSE: 2,
  CHAIN_SMITH: 3,
  MIRROR_POLISH: 4,
  STARTER: 5,
  TAIL_SPIN: 6,
  THICK_GLASS: 7,
  VAMPIRE_INK: 8,
  QUICK_QUILL: 9,
  HEAVY_INK: 10,
  POLYGLOT_PIN: 11,
  MERCY_BELL: 12,
  LUCKY_COIN: 13,
  GREED: 14,
  SCHOLAR: 15,
  COMBO_CANDLE: 16,
  SECOND_WIND: 17,
  LANTERN_OIL: 18,
  TWIN_LOCKET: 19,
  CURIO_HOOK: 20,
  CROWBAR: 21,
  BOUNTY_BOARD: 22,
  OPENING_LINE: 23,
  HAGGLER: 24,
  FIELD_KIT: 25,
  CLEAVER: 26,
} as const;

export const DG_RELIC_COUNT = 27;
export const DG_RELIC_MAX = 3;

export const DG_RELIC_RARITY: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 1, 0, 0, 2, 1, 1, 2, 0, 1, 1, 0, 1, 1, 2, 0, 1];

export const DG_POTION = {
  HEALTH: 0,
  BIG: 1,
  WARD: 2,
  HASTE: 3,
  GOLD: 4,
} as const;

export const DG_POTION_COUNT = 5;
export const DG_SHELF_POTIONS = 2;
export const DG_SHELF_RELICS = 2;

export const DG_BUFF = {
  HASTE: 1,
  GOLD: 2,
} as const;

const DG_RELIC_CODES = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

export function dgRelicCode(id: number): string {
  return DG_RELIC_CODES.charAt(id);
}

export function dgRelicStacks(codes: string): number[] {
  const out = new Array<number>(DG_RELIC_COUNT).fill(0);
  for (const code of codes) {
    const id = DG_RELIC_CODES.indexOf(code);
    if (id >= 0 && id < DG_RELIC_COUNT) out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

export interface DgOffer {
  potion: boolean;
  id: number;
  price: number;
  sold: boolean;
}

export function dgOfferText(offer: DgOffer): string {
  return `${offer.potion ? "p" : "r"}${offer.id}${DG_RUNE_SEP}${offer.price}${DG_RUNE_SEP}${offer.sold ? 1 : 0}`;
}

export function dgParseShelf(raw: string): DgOffer[] {
  const out: DgOffer[] = [];
  if (!raw) return out;
  for (const part of raw.split(DG_SEP)) {
    const [head = "", price, sold] = part.split(DG_RUNE_SEP);
    const potion = head.charAt(0) === "p";
    const id = Number(head.slice(1));
    const max = potion ? DG_POTION_COUNT : DG_RELIC_COUNT;
    if (!Number.isInteger(id) || id < 0 || id >= max) continue;
    out.push({ potion, id, price: Math.max(0, Number(price) || 0), sold: sold === "1" });
  }
  return out;
}
