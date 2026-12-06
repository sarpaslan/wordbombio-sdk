export interface Target {
  game: string;
  gameWs: string;
  social: string;
  player: string;
  ws2: string;
  modes: string;
}

export const TARGETS = {
  local: {
    game: "http://localhost:2567",
    gameWs: "ws://localhost:2567",
    social: "https://social.wordbomb.io",
    player: "https://player.wordbomb.io",
    ws2: "wss://ws2.wordbomb.io",
    modes: "https://modes.wordbomb.io",
  },
  prod: {
    game: "https://io.wordbomb.io",
    gameWs: "wss://io.wordbomb.io",
    social: "https://social.wordbomb.io",
    player: "https://player.wordbomb.io",
    ws2: "wss://ws2.wordbomb.io",
    modes: "https://modes.wordbomb.io",
  },
} satisfies Record<string, Target>;

export type TargetName = keyof typeof TARGETS;

export function isTargetName(value: string): value is TargetName {
  return Object.hasOwn(TARGETS, value);
}

export function resolveTarget(target: TargetName | Target): Target {
  return typeof target === "string" ? TARGETS[target] : target;
}
