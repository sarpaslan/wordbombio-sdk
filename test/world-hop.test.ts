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

  it("cuts each time the app moves a player who has stopped", () => {
    const r = rig(world(10, 8, []), [{ sid: "a", lag: 60 }, { sid: "b", lag: 60 }], 31);
    const one = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
    r.run(1500);
    r.client("a").input.set("move", 1);
    r.run(500);
    r.client("a").input.set("move", 0);
    r.run(1000);
    const seen: number[] = [];
    r.lane.frame(() => seen.push(r.client("b").get(one.id)?.x ?? 0));
    for (const x of [8, 13]) {
      r.host.set(one, { x });
      r.run(1000);
      assert.ok(Math.abs((seen.at(-1) ?? 0) - x) < 0.1);
    }
    assert.deepEqual(seen.filter((x) => (x > 3.6 && x < 7.8) || (x > 8.2 && x < 12.8)), []);
  });

  it("keeps up with a resting player whom another pushes along", () => {
    const def: WorldDef = {
      tick: 60,
      rate: 30,
      input: { move: "axis" },
      kinds: {
        runner: {
          step(me, input, w) {
            me.x += Number(input.move) * 6 * w.dt;
            for (const o of w.all("runner")) if (o.id !== me.id && Math.abs(o.x - me.x) < 1) o.x = me.x + (o.x < me.x ? -1 : 1);
          },
        },
      },
    };
    const r = rig(def, [{ sid: "a", lag: 60 }, { sid: "b", lag: 60 }, { sid: "c", lag: 90 }], 9);
    const pushed = r.host.spawn("runner", { owner: "a", x: 3 });
    r.host.spawn("runner", { owner: "b" });
    r.run(2000);
    r.client("b").input.set("move", 1);
    r.run(2500);
    r.client("b").input.set("move", 0);
    r.run(1000);
    assert.ok(Math.abs((r.client("c").get(pushed.id)?.x ?? 0) - pushed.x) < 0.1, `${r.client("c").get(pushed.id)?.x} of ${pushed.x}`);
  });

  it("moves a player who has stopped straight to a small nudge, without playing their last steps again", () => {
    const r = rig(world(10, 8, []), [{ sid: "a", lag: 60 }, { sid: "b", lag: 60 }], 32);
    const one = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
    r.run(1500);
    r.client("a").input.set("move", 1);
    r.run(500);
    r.client("a").input.set("move", 0);
    r.run(1000);
    let last = r.client("b").get(one.id)?.x ?? 0;
    r.lane.frame(() => {
      const x = r.client("b").get(one.id)?.x ?? 0;
      assert.ok(x > last - 0.001 && x < last + 0.1, `${last} to ${x}`);
      last = x;
    });
    r.host.set(one, { x: one.x + 0.3 });
    r.run(1000);
    assert.ok(Math.abs(last - one.x) < 0.02);
  });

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

  for (const lag of [0, 200]) {
    it(`a jump after standing still cuts too while the rest of the world moves at ${lag} ms`, () => {
      const def = world(30, 8, []);
      const r = rig({ ...def, kinds: { ...def.kinds, crate: { speed: 40 } } }, [{ sid: "a", lag, jitter: lag / 5 }, { sid: "b", lag, jitter: lag / 5 }], 7);
      r.host.spawn("runner", { owner: "a", x: 60, y: 0 });
      r.host.spawn("runner", { owner: "b", x: 80, y: 0 });
      const crate = r.host.spawn("crate", { x: 10, y: 0 });
      r.client("a").input.set("move", 0.3);
      r.run(3000);
      const seen: number[] = [];
      r.lane.frame(() => seen.push(r.client("b").get(crate.id)?.x ?? 0));
      r.host.set(crate, { x: 18 });
      r.run(600 + lag * 2);
      assert.equal(seen.at(-1), 18);
      assert.deepEqual(seen.filter((x) => x > 10.01 && x < 17.99), []);
    });

    it(`a jump cuts when the whole world was standing still at ${lag} ms`, () => {
      const def = world(30, 8, []);
      const r = rig({ ...def, kinds: { ...def.kinds, crate: { speed: 40 } } }, [{ sid: "a", lag, jitter: lag / 5 }], 7);
      const crate = r.host.spawn("crate", { x: 10, y: 0 });
      r.run(3000);
      const seen: number[] = [];
      r.lane.frame(() => seen.push(r.client("a").get(crate.id)?.x ?? 0));
      r.host.set(crate, { x: 16 });
      r.run(600 + lag * 2);
      assert.deepEqual([...new Set(seen)], [10, 16]);
    });

    it(`an entity's tick is the moment its picture shows at ${lag} ms`, () => {
      const at = (t: number): number => Math.sin(t / 9) * 6;
      const def: WorldDef = {
        ...world(30, undefined, []),
        kinds: {
          ...world(30, undefined, []).kinds,
          pacer: { awake: true, tick: (me, w) => void (me.x = at(w.tick)) },
          sign: { at: (me, tick) => void (me.x = at(tick)) },
        },
      };
      const r = rig(def, [{ sid: "a", lag, jitter: lag / 5 }], 9);
      const mine = r.host.spawn("runner", { owner: "a", x: 0, y: 0 });
      const pacer = r.host.spawn("pacer", { x: at(0), y: 0 });
      const sign = r.host.spawn("sign", {});
      r.run(3000);
      let off = 0;
      let late = 0;
      let frames = 0;
      r.lane.frame(() => {
        const w = r.client("a");
        const p = w.get(pacer.id);
        const s = w.get(sign.id);
        const m = w.get(mine.id);
        if (!p || !s || !m) return;
        frames++;
        off = Math.max(off, Math.abs(p.x - at(p.tick)), Math.abs(s.x - at(s.tick)));
        late = Math.max(late, w.tick - p.tick);
        assert.ok(Math.abs(m.tick - w.tick) <= 1 && p.tick <= w.tick);
      });
      r.run(3000);
      assert.ok(frames > 100);
      assert.ok(off < 6 / 9, `off by more than a tick, ${off.toFixed(2)}`);
      assert.ok(late > 3, "a remote picture is older than the present");
    });
  }
});
