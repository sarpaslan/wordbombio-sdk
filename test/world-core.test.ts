import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Reader, Writer } from "../src/world/codec.js";
import { makeSpec, readField, settle, writeField } from "../src/world/def.js";
import { InputState } from "../src/world/input.js";
import { KitState } from "../src/world/kit.js";
import { createLane, hostWorld, joinWorld, type Ent, type WorldDef } from "../src/world/index.js";
import { MOVER, rig, walk, walker } from "./world-helpers.js";

const BIG = 2_000_000_123;

const timed: WorldDef = {
  axes: "xz",
  tick: 30,
  input: { move: "stick", stun: "button" },
  kinds: {
    runner: {
      fields: { stunned: "flag", count: "int" },
      own: { stunEnd: "int", ...MOVER },
      step(me, input, w) {
        if (input.stun && w.kit.left(me, "stunEnd") === 0) {
          w.kit.timer(me, "stunEnd", 0.5);
          me.count = Number(me.count) + 1;
        }
        me.stunned = w.kit.left(me, "stunEnd") > 0 ? 1 : 0;
        if (!me.stunned) walk(me, input.move, w.dt);
      },
    },
    bell: {
      fields: { rung: "u8" },
      own: { next: "int" },
      tick(me, w) {
        if (w.kit.left(me, "next") > 0) return;
        me.rung = Number(me.rung) + 1;
        w.kit.timer(me, "next", 1);
      },
    },
  },
};

const GRID = { unit: 1 / 128, wide: false };

describe("world int fields", () => {
  it("keeps whole numbers exact on the wire, in settle and in kept bytes", () => {
    const w = new Writer(4);
    for (const v of [0, 1, -1, 300, -70000, BIG, -2147483648, 2147483647]) writeField(w, "int", v, GRID);
    writeField(w, "int", 2.6, GRID);
    writeField(w, "int", 5e12, GRID);
    const r = new Reader(w.finish());
    const back: number[] = [];
    for (let i = 0; i < 10; i++) back.push(readField(r, "int", GRID));
    assert.deepEqual(back, [0, 1, -1, 300, -70000, BIG, -2147483648, 2147483647, 3, 2147483647]);
    const spec = makeSpec(timed);
    const kind = spec.kindMap.get("runner");
    assert.ok(kind);
    const me: Ent = { id: 1, kind: "runner", owner: null, parent: null, x: 0.1, y: 0, z: 0, stunned: 0, count: BIG, stunEnd: BIG + 0.4, vx: 0, vz: 0, dash: 0 };
    settle(me, kind);
    assert.equal(me.count, BIG);
    assert.equal(me.stunEnd, BIG);
    assert.equal(me.x, Math.fround(0.1));
    const lane = createLane({ seed: 3 });
    const box: { host: ReturnType<typeof hostWorld> | null } = { host: null };
    const port = lane.host((sid, data) => box.host?.receive(sid, data));
    const first = hostWorld(timed, port);
    box.host = first;
    const e = first.spawn("runner", { count: BIG, stunEnd: BIG - 7 });
    lane.advance(2500);
    first.dispose();
    const second = hostWorld(timed, port);
    box.host = second;
    lane.advance(50);
    assert.equal(second.get(e.id)?.count, BIG);
    assert.equal(second.get(e.id)?.stunEnd, BIG - 7);
    const cw = joinWorld(timed, lane.client("a"));
    lane.attach("a", (d) => cw.receive(d));
    second.join("a");
    lane.frame((now) => cw.update(now));
    lane.advance(1500);
    assert.equal(cw.get(e.id)?.fields.count, BIG);
  });
});

describe("world timers in seconds", () => {
  it("runs a timer to its end with no input, the same on both halves", () => {
    const r = rig(timed, [{ sid: "a", lag: 200 }, { sid: "b", lag: 100 }], 5);
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    a.input.tap("stun");
    r.run(100);
    assert.equal(a.mine?.fields.stunned, 1);
    r.run(300);
    assert.equal(r.host.get(e.id)?.stunned, 1);
    r.run(900);
    assert.equal(a.mine?.fields.stunned, 0, "the timer ran out without a key held");
    assert.equal(r.host.get(e.id)?.stunned, 0);
    assert.equal(r.host.get(e.id)?.count, 1);
    assert.equal(r.client("b").get(e.id)?.fields.stunned, 0);
    assert.equal(a.stats.fixes, 0);
    assert.equal(a.stats.corrections, 0);
  });

  it("keeps a tick kind awake while its timer runs", () => {
    const r = rig(timed, [{ sid: "a" }], 6);
    const bell = r.host.spawn("bell", {});
    r.run(3500);
    assert.equal(r.host.get(bell.id)?.rung, 4);
  });

  it("ticks an entity woken in a quiet world once a tick, with no ticks from while it slept", () => {
    const ticks: number[] = [];
    const def: WorldDef = { kinds: { fuse: { fields: { n: "u8" }, tick: (me, w) => { if (Number(me.n) > 0) ticks.push(w.tick), (me.n = Number(me.n) - 1); } } } };
    const r = rig(def, [], 6);
    const fuse = r.host.spawn("fuse", {});
    r.run(5000);
    const at = r.host.tick;
    r.host.set(fuse, { n: 9 });
    r.run(1000);
    assert.deepEqual(ticks, Array.from({ length: 9 }, (_, i) => at + 1 + i));
  });

  it("counts in seconds and refuses fields that aren't int", () => {
    const kit = new KitState(makeSpec(timed));
    const me: Ent = { id: 1, kind: "runner", owner: null, parent: null, x: 0, y: 0, z: 0, stunned: 0, count: 0, stunEnd: 0, vx: 0, vz: 0, dash: 0 };
    kit.begin(100, 1);
    assert.equal(kit.left(me, "stunEnd"), 0);
    assert.equal(kit.busy, false);
    kit.timer(me, "stunEnd", 2);
    assert.equal(me.stunEnd, 160);
    kit.begin(130, 1);
    assert.equal(kit.left(me, "stunEnd"), 1);
    assert.equal(kit.busy, true);
    kit.timer(me, "stunEnd", 0);
    assert.equal(me.stunEnd, 0);
    assert.throws(() => kit.timer(me, "stunned", 1), /no "int" field "stunned"/);
    assert.throws(() => kit.left(me, "nope"), /no "int" field "nope"/);
    assert.throws(() => kit.timer(me, "stunEnd", -1), /seconds/);
  });
});

describe("world reads", () => {
  const reader: WorldDef = {
    axes: "xz",
    tick: 30,
    input: { move: "stick" },
    kinds: {
      runner: {
        fields: { near: "u8", seen: "u8" },
        own: MOVER,
        step(me, input, w) {
          walk(me, input.move, w.dt);
          let n = 0;
          let first = 0;
          w.each("crate", (c) => {
            n++;
            if (!first) first = c.id;
          });
          let stopped = 0;
          w.each(null, () => {
            stopped++;
            return true;
          });
          me.near = n * 10 + stopped;
          const again = w.get(first);
          me.seen = again && again === w.all("crate").find((c) => c.id === first) ? 1 : 0;
        },
      },
      crate: { fields: { hp: "u8" } },
    },
  };

  it("visits entities with each, stops on true and reuses one view per entity", () => {
    const r = rig(reader, [{ sid: "a", lag: 120 }], 8);
    const e = r.host.spawn("runner", { owner: "a" });
    r.host.spawn("crate", { x: 3 });
    r.host.spawn("crate", { x: -3 });
    r.run(1500);
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.run(500);
    assert.equal(r.host.get(e.id)?.near, 21);
    assert.equal(r.host.get(e.id)?.seen, 1);
    assert.equal(r.client("a").mine?.fields.near, 21);
  });

  it("visits entities in the app's order on both halves after a give and a zone change", () => {
    const orders: string[] = [];
    const def: WorldDef = {
      axes: "xz",
      input: { move: "stick" },
      kinds: {
        runner: {
          own: MOVER,
          step(me, input, w) {
            walk(me, input.move, w.dt);
            const ids: number[] = [];
            w.each("coin", (c) => {
              ids.push(c.id);
            });
            orders.push(`${w.app ? "app" : "client"} ${ids.join(",")}`);
          },
        },
        coin: {},
      },
    };
    const r = rig(def, [{ sid: "a", lag: 100 }, { sid: "b", lag: 100 }], 10);
    r.host.spawn("runner", { owner: "a" });
    const first = r.host.spawn("coin", { x: 3 });
    r.host.spawn("coin", { x: 3, zone: 1 });
    r.host.spawn("coin", { x: 3 });
    r.run(1500);
    r.host.give(first, "b");
    r.run(500);
    r.host.give(first, null);
    r.run(1000);
    r.host.zone("a", [1]);
    r.run(1500);
    orders.length = 0;
    r.client("a").input.set("move", { x: 1, y: 0 });
    r.run(300);
    assert.deepEqual([...new Set(orders)].sort(), ["app 2,3,4", "client 2,3,4"]);
  });

  it("gives world positions through nested parents", () => {
    const r = rig(walker, [], 9);
    const a = r.host.spawn("crate", { x: 20 });
    const b = r.host.spawn("crate", { x: 1, parent: a.id });
    const c = r.host.spawn("crate", { x: 2, z: 1, parent: b.id });
    assert.deepEqual(r.host.position(c), { x: 23, y: 0, z: 1 });
    const out = { x: 0, y: 0, z: 0 };
    assert.equal(r.host.position(c.id, out), out);
    assert.equal(r.host.position(999), null);
    r.host.remove(b);
    assert.equal(r.host.get(c.id)?.parent, a.id);
    assert.deepEqual(r.host.position(c), { x: 23, y: 0, z: 1 });
    r.host.remove(a);
    assert.equal(r.host.get(c.id)?.parent, null);
    assert.equal(r.host.get(c.id)?.x, 23);
  });
});

describe("world mistakes", () => {
  it("names each mistake once, and says what to change", () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (text: string) => warned.push(text);
    const errors: string[] = [];
    try {
      const def: WorldDef = {
        tick: 120,
        cues: Array.from({ length: 33 }, (_, i) => `c${i}`),
        kinds: {
          runner: {
            authority: "player",
            fields: { score: "num", hp: "u8" },
            limit: () => {
              throw new Error("limit broke");
            },
            step(me) {
              me.x += 0.1;
            },
          },
          mob: {
            tick(me, w) {
              me.x = me.z / me.z;
              w.cue("c32");
            },
          },
        },
      };
      const r = rig(def, [{ sid: "a" }], 12, (host) => host.on("error", (e) => errors.push(e.message)));
      r.host.spawn("mob", { x: 4 });
      const e = r.host.spawn("runner", { owner: "a", score: 1200, hp: 300 });
      r.host.set(e, { hpp: 3 });
      r.run(2000);
    } finally {
      console.warn = warn;
    }
    const about = [/tick is 120, not a number from 20 to 60/, /33 names.*32, so c32/, /no field hpp/, /score of a "runner" is 1200, past.*size/, /hp of a "runner" is 300.*"int"/];
    assert.deepEqual(about.filter((text) => warned.filter((w) => text.test(w)).length !== 1), []);
    assert.equal(warned.length, about.length);
    assert.deepEqual(errors.map((e) => /limit broke|tick of "mob" set x|w\.cue\("c32"\)/.exec(e)?.[0]).sort(), ["limit broke", 'tick of "mob" set x', 'w.cue("c32")']);
  });
});

describe("world data size and mismatch", () => {
  it("warns once when world.data passes half of the kept limit", () => {
    const plain: WorldDef<{ solids: never[]; text: string }> = { kinds: { k: {} } };
    const r = rig(plain, [], 10);
    const warned: unknown[][] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warned.push(args);
    try {
      r.host.data = { solids: [], text: "x".repeat(8000) };
      assert.equal(warned.length, 0);
      r.host.data = { solids: [], text: "x".repeat(8300) };
      r.host.data = { solids: [], text: "x".repeat(9000) };
    } finally {
      console.warn = warn;
    }
    assert.equal(warned.length, 1);
    assert.match(String(warned[0]?.[0]), /world\.data is 832\d bytes.*16384/);
  });

  it("tells a client whose definition differs, so it can ask the player to reload", () => {
    const r = rig(walker, [{ sid: "a" }], 11);
    r.host.on("error", () => {});
    const other: WorldDef = { ...walker, kinds: { ...walker.kinds, extra: { fields: { n: "u8" } } } };
    const c = r.add({ sid: "c", lag: 80 }, other);
    const seen: string[] = [];
    const errors: Error[] = [];
    c.on("mismatch", ({ reason }) => seen.push(reason));
    c.on("error", (e) => errors.push(e));
    assert.equal(c.mismatch, null);
    r.run(3000);
    assert.equal(c.ready, false);
    assert.equal(seen.length, 1);
    assert.match(c.mismatch ?? "", /reload/);
    assert.equal(errors.length, 1);
    assert.ok(c.stats.asks <= 2);
    assert.equal(r.client("a").mismatch, null);
    assert.ok(r.client("a").ready);
  });

  it("warns about steps that read differently only while the app watches its client", () => {
    const { warn } = console;
    const warned: unknown[][] = [];
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      for (const settled of [true, false]) {
        const r = rig(walker, [], 12, undefined, (port) => ({ ...port, settled }));
        const [name = "", kind] = Object.entries(walker.kinds)[0] ?? [];
        const c = r.add({ sid: "c" }, { ...walker, kinds: { ...walker.kinds, [name]: { ...kind, step: (me, input, w) => kind?.step?.(me, input, w) } } });
        r.run(1000);
        assert.ok(c.ready);
        assert.equal(warned.length, settled ? 0 : 1);
      }
    } finally {
      console.warn = warn;
    }
  });
});

describe("world keys", () => {
  const press = (keys: EventTarget, type: string, code: string) => keys.dispatchEvent(Object.assign(new Event(type), { code }));

  it("gives Space to a button named jump or dash, and to no other button", () => {
    const plain = makeSpec({ input: { talk: "button", wave: "button" }, kinds: { k: {} } });
    const one = new InputState(plain, () => 0);
    const keys = new EventTarget();
    one.bind(new EventTarget(), { keyTarget: keys });
    const out = new Uint8Array(plain.inputSize);
    press(keys, "keydown", "Space");
    one.sample(0, out, 0);
    assert.equal(out[0], 0);
    one.unbindAll();
    const jumpy = makeSpec({ input: { talk: "button", jump: "button" }, kinds: { k: {} } });
    const two = new InputState(jumpy, () => 0);
    two.bind(new EventTarget(), { keyTarget: keys });
    press(keys, "keydown", "Space");
    two.sample(0, out, 0);
    assert.equal(out[0], 2);
    two.unbindAll();
    const off = new InputState(jumpy, () => 0);
    off.bind(new EventTarget(), { keyTarget: keys, keys: { jump: [] } });
    press(keys, "keydown", "Space");
    off.sample(0, out, 0);
    assert.equal(out[0], 0);
  });
});

describe("world focus", () => {
  it("blurs a focused text box and gives the page the keyboard back", () => {
    const spec = makeSpec({ input: { move: "stick" }, kinds: { k: {} } });
    const input = new InputState(spec, () => 0);
    let blurred = 0;
    let focused = 0;
    const box = { tagName: "INPUT", blur: () => { blurred += 1; } };
    const hadDoc = Object.getOwnPropertyDescriptor(globalThis, "document");
    const hadFocus = Object.getOwnPropertyDescriptor(globalThis, "focus");
    Object.defineProperty(globalThis, "document", { configurable: true, writable: true, value: { activeElement: box } });
    Object.defineProperty(globalThis, "focus", { configurable: true, writable: true, value: () => { focused += 1; } });
    try {
      input.focus();
      assert.deepEqual([blurred, focused], [1, 1]);
      Reflect.set(Reflect.get(globalThis, "document"), "activeElement", { tagName: "CANVAS", blur: () => { blurred += 1; } });
      input.focus();
      assert.deepEqual([blurred, focused], [1, 2]);
    } finally {
      if (hadDoc) Object.defineProperty(globalThis, "document", hadDoc);
      else Reflect.deleteProperty(globalThis, "document");
      if (hadFocus) Object.defineProperty(globalThis, "focus", hadFocus);
      else Reflect.deleteProperty(globalThis, "focus");
    }
  });
});
