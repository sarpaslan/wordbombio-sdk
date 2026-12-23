import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const world: WorldDef = {
  axes: "xz",
  tick: 30,
  rate: 12,
  up: 20,
  input: { move: "stick", face: "angle", hop: "button" },
  kinds: {
    runner: {
      fields: { face: "angle", lit: "flag" },
      own: { held: "flag" },
      speed: 6,
      step(me, input, w) {
        const move = input.move;
        if (typeof move === "object") me.x += move.x * 4 * w.dt;
        me.face = typeof input.face === "number" ? input.face : 0;
        me.lit = me.face > 0 ? 1 : 0;
        if (input.hop === true && !me.held) me.x += 20;
        me.held = input.hop === true ? 1 : 0;
      },
    },
  },
};

const apart = (a: number, b: number): number => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

describe("angle fields on other screens", () => {
  for (const [lag, jitter] of [[0, 0], [100, 30], [200, 50]] as const) {
    const start = () => {
      const r = rig(world, [{ sid: "a", lag, jitter }, { sid: "player", lag, jitter }, { sid: "watcher", lag, jitter }], 31 + lag);
      const one = r.host.spawn("runner", { owner: "a" });
      r.host.spawn("runner", { owner: "player", x: 9 });
      return { r, id: one.id };
    };

    for (const sid of ["player", "watcher"]) {
      it(`turn a little every frame for a ${sid}, ${lag} ms`, () => {
        const { r, id } = start();
        const input = r.client("a").input;
        r.lane.frame((now) => input.set("face", now * 0.002));
        r.run(3200);
        const seen: number[] = [];
        const lit = new Set<number>();
        r.lane.frame(() => {
          const e = r.client(sid).get(id);
          seen.push(e?.fields.face ?? 0);
          lit.add(e?.fields.lit ?? -1);
        });
        r.run(4800);
        const steps = seen.slice(1).map((v, i) => apart(v, seen[i] ?? 0));
        const mean = steps.reduce((sum, v) => sum + v, 0) / steps.length;
        assert.ok(Math.abs(mean - 0.032) < 0.002, `turns at its real pace, ${mean.toFixed(3)} a frame`);
        assert.ok(Math.max(...steps) < mean * 1.4, `never in steps, ${Math.max(...steps).toFixed(3)} in a frame`);
        assert.ok(Math.min(...steps) > mean * 0.6, `never stands, ${Math.min(...steps).toFixed(3)} in a frame`);
        assert.deepEqual([...lit].sort(), [0, 1], "other fields never blend");
      });
    }

    it(`cut along with a jump, ${lag} ms`, () => {
      const { r, id } = start();
      const input = r.client("a").input;
      input.set("move", { x: 0.5, y: 0 });
      r.run(3000);
      const seen: { x: number; face: number }[] = [];
      r.lane.frame(() => {
        const e = r.client("watcher").get(id);
        seen.push({ x: e?.x ?? 0, face: e?.fields.face ?? 0 });
      });
      input.set("face", 2);
      input.set("hop", true);
      r.run(1000 + lag * 2);
      const at = seen.findIndex((v, i) => i > 0 && v.x - (seen[i - 1]?.x ?? 0) > 10);
      assert.ok(at > 0, "it did jump");
      assert.equal(seen[at - 1]?.face, 0);
      assert.ok(apart(seen[at]?.face ?? 0, 2) < 0.02);
    });

    it(`stay put until they turn, ${lag} ms`, () => {
      const { r, id } = start();
      r.run(5000);
      const seen: number[] = [];
      r.lane.frame(() => seen.push(r.client("watcher").get(id)?.fields.face ?? 0));
      r.client("a").input.set("face", 1);
      r.run(1000 + lag * 2);
      const moving = seen.filter((v) => v > 0.05 && v < 0.95).length;
      assert.ok(moving > 3 && moving < 25, `${moving} frames`);
      assert.ok(apart(seen.at(-1) ?? 0, 1) < 0.02);
    });
  }
});
