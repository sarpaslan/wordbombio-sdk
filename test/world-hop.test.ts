import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const world = (rate: number, speed: number | undefined, reads: number[]): WorldDef => ({
  axes: "xy",
  tick: 60,
  rate,
  up: rate,
  input: { move: "axis", hop: "button" },
  kinds: {
    runner: {
      own: { held: "flag" },
      ...(speed === undefined ? {} : { speed }),
      step(me, input, w) {
        me.x += (typeof input.move === "number" ? input.move : 0) * 6 * w.dt;
        if (input.hop === true && !me.held) me.x += 9;
        me.held = input.hop === true ? 1 : 0;
        for (const e of w.all("runner")) if (e.id !== me.id) reads.push(e.x);
      },
    },
  },
});

const gaps = (xs: readonly number[]): number[] => xs.filter((x) => x > 13.2 && x < 18.8);

describe("world jumps", () => {
  for (const rate of [10, 30]) {
    for (const [lag, jitter] of [[0, 0], [100, 20], [300, 40]] as const) {
      const run = (speed: number | undefined): { reads: number[]; seen: number[]; own: number[]; walk: number; fixes: number } => {
        const reads: number[] = [];
        const r = rig(world(rate, speed, reads), [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 21 + lag);
        const one = r.host.spawn("runner", { owner: "a", x: 10, y: 0 });
        r.host.spawn("runner", { owner: "b", x: 60, y: 0 });
        r.run(1500);
        const seen: number[] = [];
        const own: number[] = [];
        let walk = 0;
        r.lane.frame(() => {
          const x = r.client("b").get(one.id)?.x ?? 0;
          const last = seen.at(-1);
          if (last !== undefined && Math.abs(x - last) < 4) walk = Math.max(walk, Math.abs(x - last));
          seen.push(x);
          own.push(r.client("a").get(one.id)?.x ?? 0);
        });
        reads.length = 0;
        r.client("b").input.set("move", 0.01);
        r.client("a").input.set("move", 1);
        r.run(400);
        r.client("a").input.set("hop", true);
        r.run(700 + lag * 2);
        const xs = reads.filter((x) => x < 55);
        return { reads: xs, seen, own, walk, fixes: r.client("b").stats.fixes };
      };

      it(`a jump past the kind's speed cuts for everyone at rate ${rate}, ${lag} ms`, () => {
        const { reads, seen, own, walk, fixes } = run(8);
        assert.ok(seen.some((x) => x > 19) && own.some((x) => x > 19), "it did jump");
        assert.deepEqual(gaps(seen), [], "never drawn on the way");
        assert.deepEqual(gaps(own), [], "nor on its own player's screen");
        assert.deepEqual(gaps(reads), [], "never read on the way");
        assert.ok(walk < 0.35, `walking still glides, ${walk.toFixed(2)} in a frame`);
        assert.equal(fixes, 0);
      });

      it(`a kind without a speed still glides at rate ${rate}, ${lag} ms`, () => {
        assert.ok(gaps(run(undefined).seen).length > 0);
      });
    }
  }

  for (const rate of [1, 2, 4, 10, 30]) {
    it(`a kind at its full speed never cuts on a jittery link at rate ${rate}`, () => {
      const worst = (speed: number | undefined): number => {
        const r = rig({ ...world(rate, speed, []), up: 10 }, [{ sid: "a", lag: 200, jitter: 120 }, { sid: "b", lag: 200, jitter: 120 }], 4);
        const one = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
        r.host.spawn("runner", { owner: "b", x: 90, y: 0 });
        r.run(1500);
        r.client("a").input.set("move", 1);
        r.run(4000);
        let far = 0;
        let last = r.client("b").get(one.id)?.x ?? 0;
        r.lane.frame(() => {
          const x = r.client("b").get(one.id)?.x ?? 0;
          far = Math.max(far, Math.abs(x - last));
          last = x;
        });
        r.run(6000);
        return far;
      };
      const plain = worst(undefined);
      const fast = worst(6);
      assert.ok(fast <= plain + 1e-9, `it moved ${fast.toFixed(2)} in a frame, ${plain.toFixed(2)} without a speed`);
      if (rate >= 4) assert.ok(fast < 0.5, `it moved ${fast.toFixed(2)} in a frame`);
    });
  }
});
