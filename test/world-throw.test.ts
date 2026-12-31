import assert from "node:assert/strict";
import { it } from "node:test";
import { hostWorld, type WorldDef } from "../src/world/index.js";

it("keeps ticking after the way out threw inside a tick", () => {
  const def: WorldDef = { axes: "xz", rate: 10, kinds: { clock: { awake: true, fields: { n: "int" }, tick: (me) => void (me.n = Number(me.n) + 1) } } };
  let now = 1_000_000;
  let broken = false;
  let barred = false;
  let thrown = 0;
  const timers = new Set<{ at: number; run(): void }>();
  const host = hostWorld(def, {
    keeps: false,
    now: () => now,
    kept: () => null,
    keep: () => {},
    limits: () => ({ frames: 60, bytes: 4096 }),
    gather: () => {
      if (barred) throw new Error("no way through");
    },
    send: () => {
      if (broken) throw new Error("no way out");
      return true;
    },
    wait(ms, run) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => void timers.delete(timer);
    },
  });
  const pass = (ms: number): void => {
    for (const end = now + ms; now < end; now++) {
      for (const timer of [...timers]) {
        if (timer.at > now || !timers.delete(timer)) continue;
        try {
          timer.run();
        } catch {
          thrown++;
        }
      }
    }
  };
  host.join("ann");
  const clock = host.spawn("clock", {});
  pass(1000);
  broken = true;
  pass(300);
  broken = false;
  const before = Number(clock.n);
  pass(2000);
  assert.ok(thrown > 0);
  assert.ok(Number(clock.n) >= before + 19, `${Number(clock.n) - before} ticks in 2 seconds`);
  thrown = 0;
  barred = true;
  pass(1000);
  barred = false;
  assert.ok(thrown > 5 && thrown < 40, `${thrown} tries in a second`);
  const later = Number(clock.n);
  pass(1000);
  assert.ok(Number(clock.n) >= later + 9);
  host.dispose();
});
