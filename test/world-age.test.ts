import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorldDef } from "../src/world/index.js";
import { rig } from "./world-helpers.js";

const SPEED = 6;

describe("world step view age", () => {
  for (const [lag, jitter] of [[0, 0], [100, 20], [300, 40]] as const) {
    it(`tickOf says when another player's entity stood where a step reads it, the same on both sides, at ${lag} ms`, () => {
      const seen = new Map<string, number>();
      let agreed = 0;
      let host = 0;
      const def: WorldDef = {
        axes: "xy",
        tick: 60,
        rate: 30,
        up: 30,
        input: { move: "axis" },
        kinds: {
          runner: {
            own: { ago: "num", est: "num" },
            step(me, input, w) {
              me.x += (typeof input.move === "number" ? input.move : 0) * SPEED * w.dt;
              assert.equal(w.tickOf(me), w.tick);
              for (const e of w.all("runner")) {
                if (e.id === me.id) continue;
                const at = w.tickOf(e);
                assert.equal(w.tickOf(e.id), at);
                me.ago = w.tick - at;
                me.est = e.x + me.ago * SPEED * w.dt;
                if (me.owner !== "a") continue;
                const key = String(w.tick);
                const was = seen.get(key);
                if (was === undefined) seen.set(key, at);
                else if (was === at) agreed++;
              }
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a", lag, jitter }, { sid: "b", lag, jitter }], 31 + lag);
      const a = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
      const b = r.host.spawn("runner", { owner: "b", x: 1, y: 5 });
      r.run(1200);
      r.client("a").input.set("move", 1);
      r.client("b").input.set("move", 1);
      r.run(2500);
      const start = seen.size;
      let off = 0;
      r.lane.frame(() => {
        host++;
        off = Math.max(off, Math.abs(Number(a.est) - Number(b.x)));
      });
      r.run(3000);
      assert.ok(host > 100 && seen.size > start + 100);
      assert.ok(Number(a.ago) > (lag ? 6 : 0), `read ${Number(a.ago).toFixed(1)} ticks ago`);
      assert.ok(agreed > seen.size * 0.9, `${agreed} of ${seen.size} ticks read the same moment on both sides`);
      assert.equal(r.client("a").stats.fixes + r.client("b").stats.fixes, 0);
      assert.ok(off < 1.5, `the present guessed from it is ${off.toFixed(2)} off`);
    });
  }
});
