import type { ServerScenario, Settings } from "@wordbombio/sdk/modules/server";

const MIN_FLOOR = 5;
const MAX_FLOOR = 50;

let step = 0.08;
let every = 3;

function setting(settings: Settings, key: string, fallback: number): number {
  const value = settings[key];
  return typeof value === "number" ? value : fallback;
}

function lower(value: number, floor: number): number {
  return value > 0 ? Math.max(floor, Math.floor(value * (1 - step))) : value;
}

export default {
  setup({ settings }) {
    step = setting(settings, "step", 8) / 100;
    every = setting(settings, "every", 3);
    wb.state.set("height", "0");
  },
  turn({ turn }) {
    if (turn <= 0 || turn % every !== 0) return;
    const { min, max } = wb.wpp();
    wb.setWpp({ min: lower(min, MIN_FLOOR), max: lower(max, MAX_FLOOR) });
    wb.state.set("height", String(turn / every));
  },
} satisfies ServerScenario;
