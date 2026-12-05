import { DG_FOE, DG_FOE_COUNT, DG_RELIC } from "./shared.js";

export interface MetaRecord {
  best: number;
  slain: Record<string, number>;
}

export interface RunRecord {
  level: number;
  slain: ReadonlyMap<number, number>;
}

export interface RelicUnlock {
  id: number;
  level?: number;
  kinds?: readonly number[];
  count?: number;
  total?: number;
}

export const STARTER_RELICS: readonly number[] = [
  DG_RELIC.LONG_BLADE,
  DG_RELIC.SHORT_FUSE,
  DG_RELIC.STARTER,
  DG_RELIC.TAIL_SPIN,
  DG_RELIC.QUICK_QUILL,
  DG_RELIC.LUCKY_COIN,
  DG_RELIC.MERCY_BELL,
  DG_RELIC.FIELD_KIT,
  DG_RELIC.CLEAVER,
  DG_RELIC.CROWBAR,
  DG_RELIC.THICK_GLASS,
  DG_RELIC.VAMPIRE_INK,
  DG_RELIC.COMBO_CANDLE,
];

export const RELIC_UNLOCKS: readonly RelicUnlock[] = [
  { id: DG_RELIC.HEAVY_INK, level: 11 },
  { id: DG_RELIC.OPENING_LINE, level: 11 },
  { id: DG_RELIC.SCHOLAR, level: 21 },
  { id: DG_RELIC.HAGGLER, level: 21 },
  { id: DG_RELIC.SECOND_WIND, level: 31 },
  { id: DG_RELIC.GREED, level: 41 },
  { id: DG_RELIC.MIRROR_POLISH, kinds: [DG_FOE.MIRROR, DG_FOE.ECHO], count: 10 },
  { id: DG_RELIC.CHAIN_SMITH, kinds: [DG_FOE.SERPENT], count: 10 },
  { id: DG_RELIC.LANTERN_OIL, kinds: [DG_FOE.SPHINX], count: 5 },
  { id: DG_RELIC.HYPO_HONE, kinds: [DG_FOE.HYPO_GOLEM], count: 2 },
  { id: DG_RELIC.POLYGLOT_PIN, kinds: [DG_FOE.POLYGLOT], count: 3 },
  { id: DG_RELIC.CURIO_HOOK, kinds: [DG_FOE.LADDER_KNIGHT], count: 3 },
  { id: DG_RELIC.TWIN_LOCKET, kinds: [DG_FOE.TWIN_SUN, DG_FOE.TWIN_MOON], count: 4 },
  { id: DG_RELIC.BOUNTY_BOARD, total: 150 },
];

function countOf(slain: Record<string, number>, kind: number): number {
  const v = slain[String(kind)];
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, v) : 0;
}

export function unlockedRelics(meta: MetaRecord | null): number[] {
  const out = STARTER_RELICS.slice();
  if (!meta) return out.sort((a, b) => a - b);
  let total = 0;
  for (let kind = 0; kind < DG_FOE_COUNT; kind++) total += countOf(meta.slain, kind);
  for (const rule of RELIC_UNLOCKS) {
    let ok = false;
    if (rule.level !== undefined) ok = meta.best >= rule.level;
    else if (rule.kinds) ok = rule.kinds.reduce((sum, kind) => sum + countOf(meta.slain, kind), 0) >= (rule.count ?? 1);
    else if (rule.total !== undefined) ok = total >= rule.total;
    if (ok) out.push(rule.id);
  }
  return out.sort((a, b) => a - b);
}

export class MetaStore {
  private readonly records = new Map<string, MetaRecord>();

  get(userId: string): MetaRecord | null {
    return this.records.get(userId) ?? null;
  }

  unlocks(userId: string): number[] {
    return unlockedRelics(this.get(userId));
  }

  record(userId: string, run: RunRecord): void {
    const meta = this.records.get(userId) ?? { best: 0, slain: {} };
    meta.best = Math.max(meta.best, run.level);
    for (const [kind, count] of run.slain) meta.slain[String(kind)] = countOf(meta.slain, kind) + count;
    this.records.set(userId, meta);
  }
}
