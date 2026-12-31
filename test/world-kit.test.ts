import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chunk, Parts, Reader, unwrap16, unwrap8, Writer } from "../src/world/codec.js";
import { decodeInput, makeInput, makeSpec, packInput } from "../src/world/def.js";
import { InputState } from "../src/world/input.js";
import { atan2, cos, sin } from "../src/world/kit.js";
import type { Ent, WorldDef } from "../src/world/index.js";
import { near, rig, walk, walker } from "./world-helpers.js";

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("world kit", () => {
  it("computes trig close to Math with plain arithmetic", () => {
    const rand = random(1);
    for (let i = 0; i < 20000; i++) {
      const a = (rand() - 0.5) * 200;
      assert.ok(Math.abs(sin(a) - Math.sin(a)) < 1e-8, `sin ${a}`);
      assert.ok(Math.abs(cos(a) - Math.cos(a)) < 1e-8, `cos ${a}`);
      const y = (rand() - 0.5) * 20;
      const x = (rand() - 0.5) * 20;
      assert.ok(Math.abs(atan2(y, x) - Math.atan2(y, x)) < 1e-9, `atan2 ${y} ${x}`);
    }
    assert.equal(atan2(0, 0), 0);
    assert.ok(near(atan2(1, 0), Math.PI / 2, 1e-12));
  });

  it("gives the same positions for the same recorded commands", () => {
    const rand = random(9);
    const script: { x: number; y: number; dash: boolean; ms: number }[] = [];
    for (let i = 0; i < 25; i++) script.push({ x: rand() * 2 - 1, y: rand() * 2 - 1, dash: rand() < 0.3, ms: 100 + Math.floor(rand() * 400) });
    const finals: string[] = [];
    for (const [lag, seed] of [[0, 1], [0, 1], [500, 3], [500, 3]] as const) {
      const r = rig(walker, [{ sid: "a", lag, jitter: lag ? 100 : 0 }], seed);
      r.host.data = { solids: [{ x: 2, z: 2, r: 1 }, { x: -3, z: 1, r: 0.5 }], bounds: { r: 8 } };
      const e = r.host.spawn("runner", { owner: "a" });
      r.run(1500);
      const a = r.client("a");
      const trace: string[] = [];
      r.lane.frame(() => {
        const h = r.host.get(e.id);
        if (h) trace.push(`${h.x},${h.z}`);
      });
      for (const s of script) {
        a.input.set("move", { x: s.x, y: s.y });
        if (s.dash) a.input.tap("dash");
        r.run(s.ms);
      }
      a.input.set("move", { x: 0, y: 0 });
      r.run(3000);
      assert.equal(a.stats.fixes, 0, `lag ${lag}`);
      const h = r.host.get(e.id);
      const m = a.mine;
      assert.ok(h && m);
      assert.equal(m.x, h.x);
      assert.equal(m.z, h.z);
      finals.push(`${h.x},${h.z},${h.vx},${h.vz}|${trace.join(";")}`);
    }
    assert.equal(finals[0], finals[1]);
    assert.equal(finals[2], finals[3]);
  });

  it("packs and unpacks every input type", () => {
    const def: WorldDef = {
      axes: "xyz",
      input: { move: "stick", turn: "axis", face: "angle", look: "aim", jump: "button", use: "button", aim: "point" },
      kinds: { k: {} },
    };
    const spec = makeSpec(def);
    assert.equal(spec.inputSize, 1 + 2 + 1 + 1 + 2 + 6);
    const out = new Uint8Array(spec.inputSize);
    packInput(spec, { move: { x: 0.5, y: -1 }, turn: -0.25, face: Math.PI / 2, look: 40, jump: true, use: false, aim: { x: 1.5, y: -2, z: 3.25 } }, out, 0);
    const back = decodeInput(spec, out, 0, makeInput(spec));
    assert.deepEqual(back.move, { x: 64 / 127, y: -1 });
    assert.equal(back.turn, -32 / 127);
    assert.ok(near(Number(back.face), Math.PI / 2, 1e-12));
    assert.ok(near(Number(back.look), 40 - 12 * Math.PI, 1e-4), `aimed at ${String(back.look)}`);
    assert.equal(back.jump, true);
    assert.equal(back.use, false);
    assert.deepEqual(back.aim, { x: 1.5, y: -2, z: 3.25 });
  });

  it("keeps a tap inside one tick and lets a hold expire", () => {
    const spec = makeSpec(walker);
    let now = 0;
    const input = new InputState(spec, () => now);
    const out = new Uint8Array(spec.inputSize);
    input.tap("dash");
    input.sample(now, out, 0);
    assert.equal((out[0] ?? 0) & 1, 1);
    input.sample(now, out, 0);
    assert.equal((out[0] ?? 0) & 1, 0);
    input.hold("move", { x: 1, y: 0 }, 100);
    input.sample(now, out, 0);
    assert.equal(out[1], 127);
    now = 150;
    input.sample(now, out, 0);
    assert.equal(out[1], 0);
  });

  it("counts a tap on a held button as a press of its own", () => {
    const spec = makeSpec(walker);
    const input = new InputState(spec, () => 0);
    const page = new EventTarget();
    input.bind(page, { keyTarget: page, keys: { dash: ["KeyE"] } });
    const out = new Uint8Array(spec.inputSize);
    const sent = (n: number) => Array.from({ length: n }, () => {
      input.sample(0, out, 0);
      return (out[0] ?? 0) & 1;
    });
    const finger = (on: boolean) => {
      if (on) input.tap("dash");
      input.set("dash", on);
    };
    finger(true);
    assert.deepEqual(sent(3), [1, 1, 1], "the first finger only presses");
    finger(true);
    assert.deepEqual(sent(4), [0, 1, 1, 1], "a second one lets go for a step and presses again");
    finger(false);
    assert.deepEqual(sent(2), [0, 0]);
    finger(true);
    finger(false);
    assert.deepEqual(sent(2), [1, 0], "a tap between two steps counts");
    page.dispatchEvent(Object.assign(new Event("keydown"), { code: "KeyE" }));
    assert.deepEqual(sent(2), [1, 1]);
    input.tap("dash");
    assert.deepEqual(sent(3), [0, 1, 1], "also next to a held key");
    page.dispatchEvent(Object.assign(new Event("keyup"), { code: "KeyE" }));
    for (let i = 0; i < 3; i++) {
      input.tap("dash");
      assert.deepEqual(sent(1), [1], "a tap before every step holds the button down");
    }
    assert.deepEqual(sent(1), [0]);
  });

  it("binds keys and a floating stick", () => {
    const spec = makeSpec(walker);
    const input = new InputState(spec, () => 0);
    const surface = new EventTarget();
    const keys = new EventTarget();
    const off = input.bind(surface, { keyTarget: keys });
    const out = new Uint8Array(spec.inputSize);
    keys.dispatchEvent(Object.assign(new Event("keydown"), { code: "KeyW" }));
    keys.dispatchEvent(Object.assign(new Event("keydown"), { code: "ArrowRight" }));
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [Math.round(Math.SQRT1_2 * 127), (256 - Math.round(Math.SQRT1_2 * 127)) & 255]);
    keys.dispatchEvent(Object.assign(new Event("keyup"), { code: "KeyW" }));
    keys.dispatchEvent(Object.assign(new Event("keyup"), { code: "ArrowRight" }));
    keys.dispatchEvent(Object.assign(new Event("keydown"), { code: "Space" }));
    keys.dispatchEvent(Object.assign(new Event("keyup"), { code: "Space" }));
    input.sample(0, out, 0);
    assert.deepEqual([out[0], out[1], out[2]], [1, 0, 0]);
    surface.dispatchEvent(Object.assign(new Event("pointerdown"), { pointerId: 3, pointerType: "touch", clientX: 100, clientY: 100 }));
    surface.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 3, pointerType: "touch", clientX: 100, clientY: 200 }));
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 127]);
    surface.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 3 }));
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 0]);
    off();
    input.bind(surface, { keyTarget: keys });
    input.unbindAll();
    keys.dispatchEvent(Object.assign(new Event("keydown"), { code: "KeyD" }));
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 0]);
  });

  it("holds an input until every key of it is up", () => {
    const spec = makeSpec({ axes: "xz", input: { move: "stick", turn: "axis", jump: "button" }, kinds: { k: {} } });
    const input = new InputState(spec, () => 0);
    const page = new EventTarget();
    input.bind(page, { keyTarget: page, keys: { turn: ["KeyQ", "KeyE", "KeyZ", "KeyC"], jump: ["Space", "KeyK"] } });
    const out = new Uint8Array(spec.inputSize);
    const press = (type: string, ...codes: string[]) => codes.forEach((code) => page.dispatchEvent(Object.assign(new Event(type), { code })));
    const sent = () => {
      input.sample(0, out, 0);
      return [...out];
    };
    press("keydown", "KeyD", "ArrowRight", "KeyE", "KeyC", "Space", "KeyK");
    assert.deepEqual(sent(), [1, 127, 0, 127]);
    press("keyup", "KeyD", "KeyE", "Space");
    assert.deepEqual(sent(), [1, 127, 0, 127], "the other key of each is still down");
    press("keyup", "ArrowRight", "KeyC", "KeyK");
    assert.deepEqual(sent(), [0, 0, 0, 0]);
    press("keydown", "KeyD", "KeyE", "KeyK");
    input.release();
    sent();
    assert.deepEqual(sent(), [0, 0, 0, 0]);
  });

  it("lets go of keys whose key-up the system never sends", () => {
    const spec = makeSpec({ axes: "xz", input: { move: "stick", dash: "button" }, kinds: { k: {} } });
    const input = new InputState(spec, () => 0);
    const page = new EventTarget();
    input.bind(page, { keyTarget: page, keys: { dash: ["ShiftLeft", "ShiftRight", "KeyE"] } });
    const out = new Uint8Array(spec.inputSize);
    const press = (type: string, code: string, more: object = {}) => page.dispatchEvent(Object.assign(new Event(type), { code, ...more }));
    const sent = () => {
      input.sample(0, out, 0);
      input.sample(1, out, 0);
      return [...out];
    };
    press("keydown", "ShiftLeft", { shiftKey: true });
    press("keydown", "ShiftRight", { shiftKey: true });
    press("keyup", "ShiftLeft", { shiftKey: true });
    assert.deepEqual(sent(), [1, 0, 0], "the other Shift is still down");
    press("keydown", "ShiftLeft", { shiftKey: true });
    press("keyup", "ShiftRight", { shiftKey: false });
    assert.deepEqual(sent(), [0, 0, 0], "Windows sends one key-up for two Shifts");
    press("keydown", "KeyD");
    press("keyup", "MetaLeft");
    assert.deepEqual(sent(), [0, 0, 0], "a Mac sends no key-up for keys let go while Cmd is down");
    press("keydown", "KeyD", { repeat: true });
    assert.deepEqual(sent(), [0, 127, 0], "a key that is still down counts again");
  });

  it("leaves keys with Ctrl, Alt or Cmd to the browser, except a Ctrl or Alt the game binds", () => {
    const spec = makeSpec(walker);
    const keys = new EventTarget();
    const out = new Uint8Array(spec.inputSize);
    const press = (code: string, held: object = {}) => {
      const e = Object.assign(new Event("keydown", { cancelable: true }), { code, ...held });
      keys.dispatchEvent(e);
      return e.defaultPrevented;
    };
    const plain = new InputState(spec, () => 0);
    plain.bind(new EventTarget(), { keyTarget: keys });
    assert.deepEqual([press("ControlLeft", { ctrlKey: true }), press("KeyD", { ctrlKey: true }), press("KeyD", { altKey: true })], [false, false, false]);
    plain.unbindAll();
    const sneaky = new InputState(spec, () => 0);
    sneaky.bind(new EventTarget(), { keyTarget: keys, keys: { dash: ["ControlLeft"] } });
    assert.deepEqual([press("ControlLeft", { ctrlKey: true }), press("KeyD", { ctrlKey: true }), press("KeyR", { ctrlKey: true })], [true, true, false]);
    assert.deepEqual([press("KeyA", { ctrlKey: true, altKey: true }), press("KeyA", { metaKey: true })], [false, false]);
    sneaky.sample(0, out, 0);
    assert.deepEqual([out[0], out[1], out[2]], [1, 127, 0]);
  });

  it("takes the keyboard back on every press, so keys work after touch, mouse or both", () => {
    const spec = makeSpec(walker);
    const input = new InputState(spec, () => 0);
    const surface = new EventTarget();
    const keys = new EventTarget();
    let focused = 0;
    const had = Object.getOwnPropertyDescriptor(globalThis, "focus");
    Object.defineProperty(globalThis, "focus", { configurable: true, writable: true, value: () => { focused += 1; } });
    try {
      const off = input.bind(surface, { keyTarget: keys });
      const out = new Uint8Array(spec.inputSize);
      const press = (type: string, code: string) => keys.dispatchEvent(Object.assign(new Event(type), { code }));
      const point = (type: string, id: number, kind: string, x: number, y: number) =>
        surface.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { pointerId: id, pointerType: kind, clientX: x, clientY: y }));
      point("pointerdown", 7, "touch", 100, 100);
      point("pointermove", 7, "touch", 100, 300);
      assert.equal(focused, 1, "a touch takes focus even though its default is prevented");
      point("pointerup", 7, "touch", 100, 300);
      press("keydown", "KeyD");
      input.sample(0, out, 0);
      assert.deepEqual([out[1], out[2]], [127, 0], "keys after touch");
      point("pointerdown", 8, "touch", 50, 50);
      point("pointermove", 8, "touch", 50, -10);
      input.sample(0, out, 0);
      assert.deepEqual([out[1], out[2]], [0, 256 - 127], "a touch while a key is held steers");
      point("pointerup", 8, "touch", 50, -10);
      input.sample(0, out, 0);
      assert.deepEqual([out[1], out[2]], [127, 0], "the held key steers again when the finger lifts");
      press("keyup", "KeyD");
      point("pointerdown", 1, "mouse", 10, 10);
      point("pointerup", 1, "mouse", 10, 10);
      assert.equal(focused, 3, "a mouse press takes focus too");
      press("keydown", "KeyA");
      input.sample(0, out, 0);
      assert.deepEqual([out[1], out[2]], [256 - 127, 0], "keys after the mouse");
      off();
    } finally {
      if (had) Object.defineProperty(globalThis, "focus", had);
      else Reflect.deleteProperty(globalThis, "focus");
    }
  });

  it("round-trips the codec and splits big frames", () => {
    const w = new Writer(4);
    w.u8(250);
    w.i8(-5);
    w.u16(65535);
    w.i16(-300);
    w.f32(1.5);
    w.varint(300000);
    w.id(5);
    w.id(30000);
    w.str("hi \u00e9");
    const r = new Reader(w.finish());
    assert.deepEqual([r.u8(), r.i8(), r.u16(), r.i16(), r.f32(), r.varint(), r.id(), r.id(), r.str()], [250, -5, 65535, -300, 1.5, 300000, 5, 30000, "hi \u00e9"]);
    assert.equal(unwrap16(3, 65534), 65539);
    assert.equal(unwrap16(65534, 65539), 65534);
    assert.equal(unwrap8(2, 254), 258);
    const big = new Uint8Array(10000).map((_, i) => i & 255);
    const frames = chunk(big, 4096, 7);
    assert.equal(frames.length, 3);
    const parts = new Parts();
    let whole: Uint8Array | null = null;
    for (const f of [...frames].reverse()) whole = parts.add(f) ?? whole;
    assert.deepEqual(whole, big);
  });

  it("refuses a definition with a bad field", () => {
    assert.throws(() => makeSpec({ kinds: { a: { fields: { x: "num" } } } }), /taken/);
    assert.throws(() => makeSpec({ kinds: {} }), /at least one kind/);
  });

  it("faces the way an entity walks", () => {
    const r = rig(walker, [{ sid: "a", lag: 100 }, { sid: "b", lag: 100 }], 61);
    const e = r.host.spawn("runner", { owner: "a" });
    r.run(1500);
    const a = r.client("a");
    const b = r.client("b");
    a.input.set("move", { x: 1, y: 0 });
    r.run(800);
    assert.ok(near(a.mine?.yaw ?? 9, Math.PI / 2, 1e-3));
    assert.ok(near(b.get(e.id)?.yaw ?? 9, Math.PI / 2, 1e-3));
    assert.ok((b.get(e.id)?.speed ?? 0) > 5);
    a.input.set("move", { x: 0, y: 1 });
    r.run(800);
    assert.ok(near(a.mine?.yaw ?? 9, 0, 0.05));
    a.input.set("move", { x: 0, y: 0 });
    r.run(1500);
    assert.ok(near(b.get(e.id)?.yaw ?? 9, 0, 0.05));
    assert.equal(b.get(e.id)?.speed, 0);
  });
});

describe("world directions", () => {
  const body = (x: number, z: number): Ent => ({ id: 1, kind: "runner", owner: null, parent: null, x, y: 0, z, vx: 0, vz: 0 });

  it("gives y = +1 for down on keys, the touch stick and walk's +z", () => {
    const spec = makeSpec(walker);
    const input = new InputState(spec, () => 0);
    const surface = new EventTarget();
    const keys = new EventTarget();
    input.bind(surface, { keyTarget: keys, keys: { move: ["KeyI", "KeyK", "KeyJ", "KeyL"] } });
    const out = new Uint8Array(spec.inputSize);
    const press = (type: string, code: string) => keys.dispatchEvent(Object.assign(new Event(type), { code }));
    press("keydown", "KeyK");
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 127]);
    press("keyup", "KeyK");
    press("keydown", "KeyI");
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 256 - 127]);
    press("keyup", "KeyI");
    press("keydown", "KeyW");
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 0], "custom keys replace WASD");
    press("keyup", "KeyW");
    const stick = () => input.stick;
    assert.equal(stick(), null);
    const touch = (type: string, x: number, y: number) => surface.dispatchEvent(Object.assign(new Event(type), { pointerId: 5, pointerType: "touch", clientX: x, clientY: y }));
    touch("pointerdown", 100, 100);
    assert.deepEqual(stick(), { originX: 100, originY: 100, x: 0, y: 0, radius: 56, pull: 0 });
    touch("pointermove", 105, 104);
    assert.equal(stick()?.x, 0, "inside the dead zone");
    touch("pointermove", 100, 128);
    assert.deepEqual(stick(), { originX: 100, originY: 100, x: 0, y: 0.5, radius: 56, pull: 0.5 });
    touch("pointermove", 100, 212);
    assert.deepEqual([stick()?.y, stick()?.pull], [1, 2], "pull goes on past the rim, the stick doesn't");
    input.sample(0, out, 0);
    assert.deepEqual([out[1], out[2]], [0, 127]);
    touch("pointerup", 100, 212);
    assert.equal(stick(), null);
    const me = body(0, 0);
    walk(me, { x: 0, y: 1 }, 1 / 30);
    assert.ok(me.z > 0 && me.x === 0);
  });
});
