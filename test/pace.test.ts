import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { createPace, guess, type Pace, type PaceOptions } from "../src/pace/index.js";

const recorded = JSON.parse(readFileSync(new URL("./pace-frames.json", import.meta.url), "utf8")) as { hz: number; boot: number[]; gpu: number[]; cpu: number[] };

const page = new EventTarget();
Object.assign(globalThis, { devicePixelRatio: 1, addEventListener: page.addEventListener.bind(page), location: { search: "" } });

type Load = (scale: number, tier: number) => number;

interface Device {
  hz?: number;
  lock?: (seconds: number) => number;
  gpu?: Load;
  cpu?: Load;
  queue?: number;
  uneven?: number;
  seed?: number;
  options?: PaceOptions;
  follow?: boolean;
}

function device({ hz = 60, lock = () => 0, gpu = () => 2, cpu = () => 1, queue = 2, uneven = 0, seed = 7, options = {}, follow = true }: Device = {}) {
  const pace = createPace({ phone: false, tier: 2, ...options });
  const done: number[] = [];
  const scales: number[] = [];
  const tiers: number[] = [];
  let now = 5000;
  let free = 0;
  const about = () => 1 + uneven * ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5);
  function run(seconds: number, before: (now: number) => void = () => {}) {
    const until = now + seconds * 1000;
    let drawn = 0;
    let low = 0;
    let drops = 0;
    while (now < until) {
      before(now);
      let end = now + 0.1;
      if (!pace.skip(now)) {
        drawn++;
        if (pace.frame(now)) scales.push(pace.scale);
        if (follow && pace.wants !== pace.tier) {
          tiers.push(pace.wants);
          pace.grade(pace.wants);
        }
        end = now + cpu(pace.scale, pace.tier) * about();
        free = Math.max(free, end) + gpu(pace.scale, pace.tier) * about();
        done.push(free);
      } else drops++;
      const beat = Math.max(1000 / hz, lock((now - 5000) / 1000));
      let next = now + beat;
      while (next < Math.max(end, done.length < queue ? 0 : (done[done.length - queue] ?? 0))) next += beat;
      if (pace.scale < (options.scale ?? 1)) low += next - now;
      now = next;
    }
    return { fps: drawn / seconds, low: low / 1000, drops };
  }
  return { pace, run, scales, tiers };
}

function replay(pace: Pace, beats: readonly number[]): number[] {
  const scales: number[] = [];
  let now = 5000;
  let skipped = false;
  for (const beat of beats) {
    now += ((skipped ? 1 : beat) * 1000) / recorded.hz;
    skipped = pace.skip(now);
    if (!skipped && pace.frame(now)) scales.push(pace.scale);
  }
  return scales;
}

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.6, `${a} is not ${b}`);

describe("the picture's resolution", () => {
  it("climbs to full on a device that keeps up, at 60 and at 120, and stays there", () => {
    for (const hz of [60, 120]) {
      const { pace, run, scales, tiers } = device({ hz, options: { scale: 0.7 } });
      near(run(120).fps, hz);
      assert.equal(pace.scale, 1);
      assert.deepEqual(tiers, []);
      assert.ok(scales.every((scale, i) => scale > (scales[i - 1] ?? 0.7)));
    }
  });

  it("is never lowered by a frame rate lock, from the start or later, and the tier neither", () => {
    for (const ms of [1000 / 30, 25, 50]) {
      for (const from of [0, 41.3]) {
        for (const uneven of [0, 0.6]) {
          const { pace, run, scales, tiers } = device({ lock: (seconds) => (seconds >= from ? ms : 0), cpu: () => 12, uneven });
          run(400);
          assert.deepEqual([scales, tiers, pace.scale], [[], [], 1], `${ms} ms from ${from}`);
          near(pace.lock, ms);
        }
      }
    }
  });

  it("knows when a lock ends, and that a locked device can still be too slow", () => {
    const freed = device({ lock: (seconds) => (seconds < 60 ? 1000 / 30 : 0) });
    freed.run(50);
    near(freed.pace.lock, 1000 / 30);
    freed.run(20);
    assert.equal(freed.pace.lock, 0);
    let gpu = 2;
    const uneven = device({ lock: (seconds) => (seconds < 60 ? 1000 / 30 : 0), gpu: (scale) => gpu * scale * scale, uneven: 0.6, queue: 1 });
    uneven.run(60);
    gpu = 18;
    uneven.run(60);
    assert.equal(uneven.pace.lock, 0);
    assert.ok(uneven.run(60).fps > 45);
    const slow = device({ lock: () => 1000 / 30, gpu: (scale) => 60 * scale * scale, queue: 1 });
    slow.run(60);
    assert.ok(slow.run(20).fps > 29);
    assert.ok(slow.pace.scale < 0.8);
  });

  it("climbs to full once a lock ends that was only a little slower than the display", () => {
    for (const hz of [45, 48]) {
      const { pace, run } = device({ lock: (seconds) => (seconds < 60 ? 1000 / hz : 0), options: { scale: 0.85 } });
      run(50);
      near(pace.lock, 1000 / hz);
      run(40);
      assert.deepEqual([pace.lock, pace.scale], [0, 1]);
    }
  });

  it("doesn't go on believing in a lock that started right after fast frames, however they fall", () => {
    for (const hz of [45, 48]) {
      for (let frames = 0; frames < 40; frames += 3) {
        const from = 6.4 + frames / 60;
        const { pace, run } = device({ lock: (seconds) => (seconds < 5 || seconds > from + 60 ? 0 : seconds < 6.4 ? 1000 / 30 : seconds < from ? 0 : 1000 / hz), options: { scale: 0.85 } });
        run(from + 40);
        near(pace.lock, 1000 / hz);
        run(60);
        assert.deepEqual([pace.lock, pace.scale], [0, 1], `${hz}, ${frames} frames`);
      }
    }
  });

  it("lowers the tier of a device that gets slow at the moment its lock ends", () => {
    for (const hz of [40, 45, 48]) {
      let heavy = false;
      const { pace, run } = device({ lock: (seconds) => (seconds < 60 ? 1000 / hz : 0), cpu: (_, tier) => (heavy ? (tier === 2 ? 24 : 12) : 3) });
      run(60);
      near(pace.lock, 1000 / hz);
      heavy = true;
      run(60);
      assert.deepEqual([pace.lock, pace.tier], [0, 1], `${hz}`);
      near(run(10).fps, 60);
    }
  });

  it("checks a lock no more often when its frames take turns between two lengths", () => {
    let i = 0;
    const { run, scales, tiers } = device({ hz: 144, lock: () => ((++i % 5 === 0) === (i % 400 < 200) ? 4000 : 5000) / 144 });
    assert.ok(run(600).drops <= 6);
    assert.deepEqual([scales, tiers], [[], []]);
  });

  it("notices a lock that starts while a slow device waits for its next try", () => {
    for (const hz of [30, 45, 48]) {
      for (const tier of [0, 2]) {
        let cpu = 17;
        const { pace, run, scales, tiers } = device({ lock: (seconds) => (seconds < 60 ? 0 : 1000 / hz), cpu: () => cpu, uneven: 0.2, queue: 1, options: { tier } });
        run(60);
        cpu = 3;
        const moves = scales.length + tiers.length;
        assert.ok(moves > 0);
        const { drops } = run(600);
        assert.ok(drops <= 6, `${drops} frames dropped at ${hz}`);
        assert.equal(scales.length + tiers.length, moves);
        near(pace.lock, 1000 / hz);
      }
    }
  });

  it("gets a slow device its picture back when a battery saver starts and the load is gone, without moving its tier", () => {
    for (const [hz, ms, beats] of [[60, 200, [2]], [90, 90, [3]], [144, 90, [4, 5, 5, 5, 5]]] as const) {
      let i = 0;
      let load: number = ms;
      const { pace, run, tiers } = device({ hz, lock: (seconds) => (seconds < 70 ? 0 : ((beats[++i % beats.length] ?? 0) * 1000) / hz), gpu: (scale) => load * scale * scale });
      run(70);
      assert.equal(pace.scale, 0.5);
      load = 3;
      const moves = tiers.length;
      run(130);
      assert.deepEqual([pace.scale, tiers.length], [1, moves], `${hz}`);
    }
  });

  it("checks a lock once when the display can't draw its frames evenly, or can't reach what the game asks for", () => {
    for (const [hz, short, slow] of [[144, 4, 20], [144, 3, 20], [60, 1, 12]] as const) {
      let i = 0;
      const { run, scales, tiers } = device({ hz, lock: () => ((short + (short > 1 && ++i % 5 ? 1 : 0)) * 1000) / hz, options: { slow } });
      assert.equal(run(600).drops, 3);
      assert.deepEqual([scales, tiers], [[], []]);
    }
  });

  it("doesn't switch back and forth when a locked device only just keeps up", () => {
    let i = 0;
    const { pace, run, scales } = device({ hz: 120, lock: () => (pace.scale < 1 ? 25 : ([1000 / 30, 1000 / 60][++i % 6] ?? 25)) });
    run(300);
    assert.ok(scales.length <= 8, `${scales.length} changes`);
  });

  it("goes down until a slow graphics chip keeps up, then stays about there", () => {
    for (const queue of [1, 2]) {
      for (const [ms, fps] of [[24, 48], [30, 45], [60, 45], [200, 14]] as const) {
        const { pace, run, scales } = device({ gpu: (scale) => ms * scale * scale, queue, follow: false });
        const before = run(3).fps;
        run(60);
        const settled = scales.length;
        const after = run(300).fps;
        assert.ok(after > fps && after > before, `${ms} ms: ${before} to ${after}`);
        assert.ok(pace.scale >= 0.5 && pace.scale < 1);
        assert.ok(scales.length - settled <= 6, `${scales.length - settled} changes in five minutes`);
      }
    }
  });

  it("goes back to full when that doesn't help, and tries less and less often", () => {
    const { pace, run, scales } = device({ cpu: () => 25, options: { tier: 0 } });
    assert.ok(run(12).low < 8);
    assert.equal(pace.scale, 1);
    const { drops } = run(600);
    assert.ok(scales.length <= 12, `${scales.length} changes`);
    assert.ok(drops <= 60, `${drops} frames dropped`);
    assert.equal(pace.scale, 1);
  });

  it("doesn't let tries that failed long ago delay one after a good minute", () => {
    let cpu = 25;
    let gpu = 2;
    const { pace, run } = device({ cpu: () => cpu, gpu: (scale) => gpu * scale * scale, options: { tier: 0 } });
    run(50);
    cpu = 1;
    run(70);
    assert.equal(pace.scale, 1);
    gpu = 60;
    run(10);
    assert.ok(pace.scale < 0.7);
  });

  it("leaves a script-bound device its picture and tier, however uneven its frames are", () => {
    let runs = 0;
    let kept = 0;
    for (const hz of [60, 120]) {
      for (const [ms, uneven] of [[15, 1], [16, 0.5], [17, 0.9]] as const) {
        for (const hitch of [0, 150]) {
          for (let seed = 1; seed <= 6; seed++) {
            let i = 0;
            const { pace, run } = device({ hz, cpu: () => (++i % 149 ? ms : ms + hitch), uneven, seed });
            const { fps, low } = run(300);
            assert.ok(fps < 58);
            runs++;
            if (low < 20 && pace.tier === 2) kept++;
          }
        }
      }
    }
    assert.ok(kept > runs * 0.95, `${kept} of ${runs}`);
  });

  it("makes up for a slow minute within the next two, also the second time", () => {
    for (const [ms, scale] of [[24, 1], [40, 0.85], [60, 0.85], [90, 1], [120, 0.9]] as const) {
      for (const queue of [1, 2]) {
        let load: number = ms;
        const { pace, run } = device({ gpu: (share) => load * share * share, queue, options: { scale, tier: 1 } });
        for (const spell of [1, 2, 3]) {
          load = ms;
          run(60);
          assert.ok(pace.scale < scale);
          load = 3;
          run(90);
          assert.deepEqual([pace.scale, pace.tier], [1, 1], `${ms} ms, spell ${spell}`);
          run(120);
        }
      }
    }
  });

  it("reaches a device that draws five frames a second within ten seconds", () => {
    const { pace, run } = device({ gpu: (scale) => 200 * scale * scale, options: { tier: 0 } });
    run(10);
    assert.equal(pace.scale, 0.5);
  });

  it("ignores spikes, a hidden tab and a pause", () => {
    const { pace, run, scales } = device();
    run(20);
    let now = 1e6;
    for (let i = 0; i < 4000; i++) {
      now += i % 9 === 0 ? 180 : i % 700 === 0 ? 40_000 : 1000 / 60;
      if (!pace.skip(now)) pace.frame(now);
    }
    pace.rest(3000);
    for (let i = 0; i < 28; i++) {
      now += 100;
      if (!pace.skip(now)) pace.frame(now);
    }
    assert.deepEqual([scales, pace.scale, pace.wants], [[], 1, 2]);
  });

  it("keeps its picture through a recorded loading, and goes down on recorded slow frames", () => {
    assert.deepEqual(replay(createPace({ phone: false }), recorded.boot), []);
    for (const slow of [recorded.gpu, recorded.cpu]) assert.deepEqual(replay(createPace({ phone: false }), [...slow, ...slow, ...slow]).slice(0, 1), [0.76]);
  });
});

describe("the tier a pace wants", () => {
  it("goes down when resolution isn't enough, and stays down when that helps", () => {
    const { pace, run, tiers } = device({ cpu: (_, tier) => (tier === 2 ? 40 : 10) });
    run(50);
    assert.deepEqual(tiers, [1]);
    assert.equal(pace.scale, 1);
    near(run(10).fps, 60);
  });

  it("comes back when no tier helps", () => {
    const { pace, run, scales, tiers } = device({ cpu: () => 40 });
    run(90);
    assert.deepEqual([tiers, scales.length], [[1, 0, 2], 3]);
    run(810);
    assert.ok(tiers.length <= 6, `${tiers.length} changes`);
    assert.equal(pace.scale, 1);
  });

  it("goes up again after a slow spell, and waits longer each time that was too early", () => {
    let slow = true;
    const passed = device({ cpu: (_, tier) => (slow && tier === 2 ? 40 : 10) });
    passed.run(50);
    slow = false;
    passed.run(80);
    assert.equal(passed.pace.tier, 2);
    const never = device({ cpu: (_, tier) => (tier === 2 ? 40 : 10) });
    never.run(3600);
    assert.equal(never.pace.tier, 1);
    assert.ok(never.tiers.length <= 9, `${never.tiers.length} changes in an hour`);
  });

  it("stays while an uneven device still draws 44 frames a second", () => {
    let changes = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const { run, tiers } = device({ cpu: () => 14.5, uneven: 1, seed });
      near(run(300).fps, 44.5);
      changes += tiers.length;
    }
    assert.ok(changes <= 3, `${changes} changes in an hour`);
  });

  it("keeps the scale that helped when it moves a tier, and starts over with a tier the game picks", () => {
    const { pace, run, tiers } = device({ gpu: (scale, tier) => (tier + 1) * 80 * scale * scale, options: { scale: 0.9 } });
    run(12);
    assert.deepEqual([tiers, pace.tier, pace.scale], [[1], 1, 0.5]);
    pace.grade(0);
    assert.deepEqual([pace.tier, pace.wants, pace.scale], [0, 0, 0.9]);
  });

  it("stays at or under its first tier when a player tries a higher one and goes back to automatic", () => {
    for (const load of [{ cpu: () => 40 }, { gpu: (scale: number) => 54 + 36 * scale * scale }]) {
      const { pace, run } = device({ ...load, options: { tier: 1 }, follow: false });
      pace.grade(2);
      run(40);
      assert.equal(pace.wants, 1);
      pace.grade(1);
      for (let i = 0; i < 400; i++) {
        run(0.1);
        assert.ok(pace.wants <= 1);
        if (pace.wants !== pace.tier) pace.grade(pace.wants);
      }
    }
  });

  it("doesn't keep a lower scale that was only being tried when the game moves the tier late", () => {
    const { pace, run, scales } = device({ cpu: () => 40, follow: false });
    run(20);
    assert.deepEqual([pace.wants, pace.scale], [1, 1]);
    while (pace.scale === 1) run(0.2);
    pace.grade(pace.wants);
    assert.deepEqual([pace.tier, pace.scale, scales.length], [1, 1, 4]);
  });

  it("takes back a wish the game didn't follow once frames are fast again", () => {
    let slow = true;
    let i = 0;
    const { pace, run } = device({ cpu: (_, tier) => (slow ? (tier === 1 && ++i % 3 === 0 ? 30 : 45) : 5), follow: false });
    run(20);
    pace.grade(pace.wants);
    run(20);
    assert.deepEqual([pace.tier, pace.wants], [1, 0]);
    slow = false;
    run(14);
    for (let i = 0; i < 40; i++) {
      run(1);
      assert.equal(pace.wants, 1);
    }
  });

  it("steps through levels alone when the resolution is fixed", () => {
    const levels = { least: 1, tired: 20, climb: 12_000 };
    const slow = device({ gpu: (_, tier) => [8, 14, 30][tier] ?? 0, queue: 1, options: levels });
    slow.run(8);
    assert.deepEqual([slow.tiers, slow.scales], [[1], []]);
    const locked = device({ lock: () => 1000 / 30, options: levels });
    locked.run(180);
    assert.deepEqual(locked.tiers, []);
  });
});

describe("drawing less on a phone", () => {
  const touch = () => page.dispatchEvent(new Event("pointermove"));

  it("draws at 60 on a faster screen and at 30 when nobody plays, without lowering anything", () => {
    for (const [hz, full, calm] of [[60, 60, 30], [90, 90, 30], [120, 60, 30]] as const) {
      let wait = 45_000;
      const { pace, run, scales, tiers } = device({ hz, options: { phone: true, idle: () => wait } });
      near(run(4, touch).fps, full);
      wait = 700;
      run(1);
      assert.equal(pace.quiet, true);
      near(run(120).fps, calm);
      near(run(4, touch).fps, full);
      wait = Infinity;
      near(run(60).fps, full);
      assert.deepEqual([scales, tiers], [[], []]);
    }
  });

  it("draws every frame of a fast phone for a game that asks for it, and still rests", () => {
    let wait = 45_000;
    const { run, scales, tiers } = device({ hz: 120, options: { phone: true, fast: true, idle: () => wait } });
    near(run(4, touch).fps, 120);
    wait = 700;
    run(1);
    near(run(60).fps, 30);
    near(run(20, touch).fps, 120);
    assert.deepEqual([scales, tiers], [[], []]);
  });

  it("leaves a computer alone", () => {
    near(device({ hz: 144, options: { phone: false, idle: () => 0 } }).run(10).fps, 144);
  });
});

describe("guess", () => {
  it("rates graphics chips and takes a game's own scales", () => {
    Object.assign(globalThis, { matchMedia: () => ({ matches: true }) });
    const chip = (name: string, scales?: number[]) => {
      const gl = { RENDERER: 1, getExtension: () => null, getParameter: () => name } as unknown as WebGL2RenderingContext;
      const { tier, scale } = guess({ gl, scales });
      return [tier, scale];
    };
    assert.deepEqual(chip("ANGLE (Intel, Intel(R) UHD Graphics 600 Direct3D11)"), [0, 0.85]);
    assert.deepEqual(chip("ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)"), [1, 0.85]);
    assert.deepEqual(chip("Adreno (TM) 506"), [0, 0.7]);
    assert.deepEqual(chip("Adreno (TM) 750"), [1, 0.9]);
    assert.deepEqual(chip("Mali-G52"), [0, 0.85]);
    assert.deepEqual(chip("Mali-G710"), [1, 0.85]);
    assert.deepEqual(chip("Adreno (TM) 506", [0.6, 0.8, 1, 1, 1]), [0, 0.8]);
  });

  it("takes a browser that keeps its memory to itself for a small phone or a usual computer", () => {
    const rate = (coarse: boolean, name: string, deviceMemory?: number) => {
      Object.assign(globalThis, { matchMedia: () => ({ matches: coarse }) });
      Object.defineProperty(globalThis, "navigator", { value: { hardwareConcurrency: 8, deviceMemory }, configurable: true });
      return guess({ gl: { RENDERER: 1, getExtension: () => null, getParameter: () => name } as unknown as WebGL2RenderingContext }).tier;
    };
    const geforce = "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar";
    assert.deepEqual([rate(false, geforce), rate(false, geforce, 8), rate(false, geforce, 4)], [2, 2, 1]);
    assert.deepEqual([rate(true, "Samsung Xclipse 920"), rate(true, "Samsung Xclipse 920", 8)], [0, 1]);
  });
});
