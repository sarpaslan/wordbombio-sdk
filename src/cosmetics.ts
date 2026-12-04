import { WordBombError } from "./errors.js";
import type { Lobby } from "./rooms.js";
import type { Session } from "./session.js";
import type { Collection, CosmeticKind } from "./types.js";
import { num } from "./util.js";

interface KindSpec {
  owned: string;
  equipped: string;
  message: string;
  none?: number;
}

const KINDS: Record<CosmeticKind, KindSpec> = {
  bomb: { owned: "bombs", equipped: "bomb", message: "equip-bomb" },
  heart: { owned: "hearts", equipped: "heart", message: "equip-heart" },
  ghost: { owned: "ghosts", equipped: "ghost", message: "equip-ghost", none: -1 },
  streak: { owned: "streaks", equipped: "streak", message: "equip-streak" },
  letter: { owned: "letters", equipped: "letter", message: "equip-letter" },
  explosion: { owned: "explosions", equipped: "explosion", message: "equip-explosion" },
  combo: { owned: "comboSkins", equipped: "comboSkin", message: "equip-combo" },
};

export const COSMETIC_KINDS = Object.keys(KINDS) as CosmeticKind[];

function ownedIn(data: Record<string, unknown>, kind: CosmeticKind): number[] {
  const raw = data[KINDS[kind].owned];
  if (typeof raw === "string") return raw.split(",").filter(Boolean).map(Number);
  return Array.isArray(raw) ? raw.map((v) => num(v)) : [];
}

function equippedIn(data: Record<string, unknown>, kind: CosmeticKind): number {
  const spec = KINDS[kind];
  return num(data[spec.equipped], spec.none ?? 0);
}

export function collectionFrom(data: Record<string, unknown>): Collection {
  const out: Partial<Collection> = {};
  for (const kind of COSMETIC_KINDS) out[kind] = { owned: ownedIn(data, kind), equipped: equippedIn(data, kind) };
  return out as Collection;
}

export class Cosmetics {
  constructor(
    private readonly session: Session,
    private readonly broadcast: (type: string, payload: unknown) => number,
    private readonly lobby: Lobby,
  ) {}

  owned(kind: CosmeticKind): number[] {
    return ownedIn(this.session.me.data, kind);
  }

  equipped(kind: CosmeticKind): number {
    return equippedIn(this.session.me.data, kind);
  }

  async equip(kind: CosmeticKind, id: number): Promise<void> {
    const spec = KINDS[kind];
    const off = spec.none !== undefined && id === spec.none;
    if (!off && id !== 0 && !this.owned(kind).includes(id)) await this.session.refresh();
    if (!off && id !== 0 && !this.owned(kind).includes(id)) throw new WordBombError("FORBIDDEN", `this application does not own ${kind} ${id}`);
    if (!this.broadcast(spec.message, { id })) await this.lobby.send(spec.message, { id });
    this.session.me.data[spec.equipped] = id;
  }
}
