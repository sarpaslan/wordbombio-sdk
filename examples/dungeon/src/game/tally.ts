export interface SpeciesTally {
  slain: number;
  spared: number;
  rune: number;
}

export interface DungeonEnd {
  lv: number;
  v: number;
  t: number;
  k: number;
  m: number;
  b: number;
  w: number;
  d: number;
  s: number;
  by: number;
  br: number;
  g: number;
  p?: number;
}

export interface DungeonEndInput {
  level: number;
  ms: number;
  gold: number;
}

const MAX_COUNT = 65535;
const MAX_TOTAL = 99999999;

export class DungeonTally {
  bosses = 0;
  words = 0;
  slain = 0;
  spared = 0;
  score = 0;
  wipedBy = -1;
  won = false;
  readonly damage = new Map<string, number>();
  readonly species = new Map<number, SpeciesTally>();
  readonly loot: number[] = [];

  private of(kind: number, rune: number): SpeciesTally {
    let entry = this.species.get(kind);
    if (!entry) {
      entry = { slain: 0, spared: 0, rune };
      this.species.set(kind, entry);
    }
    return entry;
  }

  met(kind: number, rune: number): void {
    this.of(kind, rune);
  }

  hit(sid: string, dmg: number): void {
    if (dmg <= 0) return;
    this.damage.set(sid, (this.damage.get(sid) ?? 0) + dmg);
  }

  slay(kind: number, rune: number, boss: boolean): void {
    this.of(kind, rune).slain++;
    this.slain++;
    if (boss) this.bosses++;
  }

  spare(kind: number, rune: number): void {
    this.of(kind, rune).spared++;
    this.spared++;
  }

  looted(kind: number): void {
    this.loot.push(kind);
  }

  word(): void {
    this.words++;
  }

  scored(points: number): void {
    if (points > 0) this.score += points;
  }

  wipe(kind: number): void {
    this.wipedBy = kind;
  }

  victory(): void {
    this.won = true;
    this.wipedBy = -1;
  }

  slainByKind(): Map<number, number> {
    const out = new Map<number, number>();
    for (const [kind, entry] of this.species) if (entry.slain > 0) out.set(kind, entry.slain);
    return out;
  }

  summary(input: DungeonEndInput): DungeonEnd {
    const cap = (n: number) => Math.max(0, Math.min(MAX_COUNT, Math.round(n)));
    const total = (n: number) => Math.max(0, Math.min(MAX_TOTAL, Math.round(n)));
    let dealt = 0;
    for (const dmg of this.damage.values()) dealt += dmg;
    const by = this.wipedBy;
    return {
      lv: cap(input.level),
      v: this.won ? 1 : 0,
      t: Math.max(0, Math.round(input.ms / 1000)),
      k: cap(this.slain),
      m: cap(this.spared),
      b: cap(this.bosses),
      w: cap(this.words),
      d: total(dealt),
      s: total(this.score),
      by,
      br: by >= 0 ? (this.species.get(by)?.rune ?? -1) : -1,
      g: cap(input.gold),
    };
  }
}
