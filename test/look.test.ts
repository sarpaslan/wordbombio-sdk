import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { createLook, type LookOptions } from "../src/look/index.js";

type Fields = Record<string, unknown>;

class Page extends EventTarget {
  pointerLockElement: unknown = null;
  hidden = false;
  focused = true;
  late = 0;
  hasFocus = () => this.focused;
  exitPointerLock = () => void setTimeout(() => this.lock(null), 10);
  lock(to: unknown): void {
    if (this.pointerLockElement === to) return;
    this.pointerLockElement = to;
    const tell = () => void this.dispatchEvent(new Event("pointerlockchange"));
    if (this.late) setTimeout(tell, this.late);
    else tell();
  }
}

class Canvas extends EventTarget {
  style: Fields = {};
  refusal = "";
  asks = 0;
  requestPointerLock: () => Promise<void>;
  constructor(page: Page) {
    super();
    this.requestPointerLock = async () => {
      this.asks++;
      await Promise.resolve();
      if (this.refusal) throw Object.assign(new Error("no"), { name: this.refusal });
      page.lock(this);
    };
  }
  setPointerCapture(): void {}
}

const near = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) < 1e-9, `${what} ${a} is not ${b}`);

function open(t: TestContext, options: LookOptions = {}, { mouse = true, lockable = true, safe = { top: 0, right: 0, left: 0 } } = {}) {
  let now = 1000;
  const chat = { focused: false };
  const chatters = new Set<(on: boolean) => void>();
  const on = (name: string, fn: (on: boolean) => void) => {
    assert.equal(name, "chatfocus");
    chatters.add(fn);
    return () => void chatters.delete(fn);
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(performance, "now", () => now);
  const page = new Page();
  const canvas = new Canvas(page);
  if (!lockable) Reflect.deleteProperty(canvas, "requestPointerLock");
  const window = Object.assign(new EventTarget(), { focus() {} });
  const globals: Fields = { document: page, window, innerWidth: 1000, innerHeight: 500, matchMedia: () => ({ matches: mouse }), wb: { chat, on, safe } };
  for (const [name, value] of Object.entries(globals)) Reflect.set(globalThis, name, value);
  const look = createLook(canvas as unknown as HTMLElement, options);
  const fire = (target: EventTarget, type: string, fields: Fields = {}): Event => {
    const e = new Event(type, { cancelable: true });
    Object.defineProperty(e, "timeStamp", { value: now });
    for (const [k, value] of Object.entries({ button: 0, clientX: 0, clientY: 0, ...fields })) Object.defineProperty(e, k, { value });
    target.dispatchEvent(e);
    return e;
  };
  const pass = async (ms: number) => {
    for (let i = 0; i < ms; i += 10) {
      now += 10;
      t.mock.timers.tick(10);
      await new Promise((done) => setImmediate(done));
    }
  };
  const pointer = (type: string, pointerId: number, clientX: number, clientY: number, pointerType = "touch") => fire(type === "pointerdown" ? canvas : window, type, { pointerId, pointerType, clientX, clientY });
  return {
    look,
    page,
    canvas,
    window,
    chatters,
    chat(on: boolean) {
      chat.focused = on;
      for (const fn of chatters) fn(on);
    },
    fire,
    pass,
    pointer,
    key: (type: string, code: string) => fire(window, type, { code }),
    click(button = 0) {
      fire(canvas, "pointerdown", { pointerId: 1, pointerType: "mouse", button });
      return fire(canvas, "mousedown", { button });
    },
    move: (movementX: number, movementY: number) => fire(page, "mousemove", { movementX, movementY }),
    async catch() {
      this.click();
      await pass(20);
      assert.equal(look.locked, true);
    },
  };
}

describe("first-person look", () => {
  it("turns with a caught mouse only, inside the pitch limits, and leaves out the jumps browsers make up", async (t) => {
    const p = open(t, { speed: 0.01, pitchMax: 0.5 });
    p.move(10, 10);
    assert.deepEqual([p.look.yaw, p.look.pitch], [0, 0]);
    await p.catch();
    p.move(10, 5);
    near(p.look.yaw, -0.1);
    near(p.look.pitch, -0.05);
    p.move(-700, 3);
    p.move(3, 900);
    p.move(Number.NaN, 1);
    near(p.look.yaw, -0.1);
    p.look.invert = true;
    p.look.sensitivity = 3;
    p.move(0, 10);
    near(p.look.pitch, 0.25);
    p.move(0, 100);
    near(p.look.pitch, 0.5);
    p.look.sensitivity = 1;
    p.move(-314, 0);
    near(p.look.yaw, 3.04);
    p.move(-20, 0);
    near(p.look.yaw, 3.24 - 2 * Math.PI, "a turn past the back");
  });

  it("slows the mouse with a narrower field of view", async (t) => {
    let fov = 90;
    const p = open(t, { speed: 0.01, fov: () => fov, scale: (touch) => (touch ? 1 : 0.5) });
    await p.catch();
    p.move(-10, 0);
    near(p.look.yaw, 0.05);
    fov = 30;
    p.move(-10, 0);
    near(p.look.yaw, 0.05 + 0.05 * Math.tan(Math.PI / 12));
  });

  it("asks again until the browser gives the mouse, but not while Escape is down or a menu is open", async (t) => {
    let menu = false;
    const p = open(t, { able: () => !menu });
    p.key("keydown", "Escape");
    p.look.grab();
    await p.pass(300);
    assert.equal(p.canvas.asks, 0, "a browser frees the mouse on any Escape");
    p.key("keyup", "Escape");
    p.canvas.refusal = "SecurityError";
    await p.pass(500);
    assert.ok(p.canvas.asks > 1);
    assert.equal(p.look.waiting, false);
    p.canvas.refusal = "";
    await p.pass(300);
    assert.equal(p.look.locked, true);
    p.look.free();
    p.canvas.refusal = "SecurityError";
    p.look.grab();
    await p.pass(100);
    p.canvas.refusal = "";
    menu = true;
    await p.pass(3000);
    assert.equal(p.look.locked, false);
    assert.equal(p.look.refused, false);
    assert.equal(p.look.waiting, false, "a click catches nothing while a menu is open");
    p.look.grab();
    await p.pass(300);
    assert.equal(p.look.locked, false);
    menu = false;
    assert.equal(p.look.waiting, true);
  });

  it("waits for no click while the player types or Word Bomb brings the mouse back, and catches with the click that ends the chat", async (t) => {
    const p = open(t);
    p.chat(true);
    assert.equal(p.look.waiting, false);
    await p.catch();
    p.chat(false);
    assert.equal(p.look.locked, true);
    p.chat(true);
    p.page.lock(null);
    p.chat(false);
    assert.equal(p.look.waiting, false);
    await p.pass(600);
    assert.equal(p.look.waiting, true);
    p.chat(true);
    const pad = new EventTarget();
    pad.addEventListener("pointerdown", (e) => p.look.hold(e as PointerEvent, "fire"));
    p.fire(pad, "pointerdown", { pointerId: 1, pointerType: "mouse" });
    p.look.grab();
    await p.pass(20);
    assert.equal(p.look.locked, true, "a button of the game ends the chat too");
  });

  it("catches nothing on a hidden page", async (t) => {
    const p = open(t);
    p.page.hidden = true;
    p.look.grab();
    await p.pass(300);
    assert.deepEqual([p.canvas.asks, p.look.waiting], [0, false]);
  });

  it("gives back a mouse that arrives after free, and keeps the one of a newer grab", async (t) => {
    const p = open(t);
    p.look.grab();
    p.look.free();
    await p.pass(300);
    assert.equal(p.look.locked, false);
    p.canvas.refusal = "SecurityError";
    p.look.grab();
    await p.pass(50);
    p.look.free();
    p.canvas.refusal = "";
    p.look.grab();
    await p.pass(1000);
    assert.equal(p.look.locked, true);
  });

  it("says when the player left with Escape, not when the game or the chat freed the mouse", async (t) => {
    const heard: string[] = [];
    const p = open(t, { onlock: (locked, left) => heard.push(`${locked} ${left}`) });
    await p.catch();
    p.look.free();
    p.look.grab();
    await p.pass(300);
    p.chat(true);
    p.page.lock(null);
    p.look.grab();
    await p.pass(300);
    assert.equal(p.look.locked, false, "the player types");
    p.chat(false);
    p.look.grab();
    await p.pass(300);
    p.page.lock(null);
    assert.deepEqual(heard.splice(0), ["true false", "false false", "true false", "false false", "true false", "false true"]);
    await p.catch();
    p.page.focused = false;
    p.page.lock(null);
    assert.deepEqual(heard.splice(0), ["true false", "false false"], "another window took the mouse");
    p.page.focused = true;
    await p.catch();
    p.look.free();
    await p.pass(20);
    p.page.lock(p.canvas);
    p.page.lock(null);
    assert.deepEqual(heard, ["true false", "false false", "true false", "false true"], "the game caught the mouse itself");
  });

  it("never says that the player left when the page freed the mouse, however late the browser tells", async (t) => {
    for (const late of [10, 20, 40]) {
      const heard: string[] = [];
      const onlock = (locked: boolean, left: boolean) => heard.push(`${locked} ${left}`);
      let menu = false;
      const p = open(t, { able: () => !menu, onlock });
      p.page.late = late;
      p.look.grab();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(p.look.locked, true);
      p.look.free();
      await p.pass(100);
      p.look.grab();
      menu = true;
      await p.pass(100);
      menu = false;
      assert.equal(p.look.locked, false);
      assert.ok(!heard.includes("false true"), `${late} ms: ${heard}`);
      await p.catch();
      await p.pass(100);
      p.page.lock(null);
      await p.pass(100);
      assert.equal(heard.at(-1), "false true", `${late} ms`);
      await p.catch();
      await p.pass(100);
      p.look.free();
      p.look.grab();
      await p.pass(200);
      p.look.close();
      heard.length = 0;
      const next = createLook(p.canvas as unknown as HTMLElement, { onlock });
      next.grab();
      await p.pass(200);
      assert.equal(next.locked, true);
      p.page.lock(null);
      await p.pass(50);
      assert.deepEqual(heard, ["false false", "true false", "false true"], `${late} ms`);
      next.close();
      t.mock.timers.reset();
      t.mock.restoreAll();
    }
  });

  it("never says that the player left when the browser takes long to free the mouse", async (t) => {
    const heard: string[] = [];
    const p = open(t, { onlock: (locked, left) => heard.push(`${locked} ${left}`) });
    p.page.exitPointerLock = () => void setTimeout(() => p.page.lock(null), 400);
    await p.catch();
    p.look.free();
    p.look.grab();
    await p.pass(1000);
    assert.deepEqual(heard, ["true false", "false false"]);
  });

  it("still says when the player left after a helper closed while its request was on the way", async (t) => {
    const heard: string[] = [];
    const p = open(t);
    p.page.late = 20;
    p.page.exitPointerLock = () => void p.page.lock(null);
    p.canvas.requestPointerLock = () => new Promise<void>((done) => setTimeout(() => done(), 40)).then(() => p.page.lock(p.canvas));
    p.look.grab();
    await p.pass(10);
    p.look.close();
    const next = createLook(p.canvas as unknown as HTMLElement, { onlock: (locked, left) => heard.push(`${locked} ${left}`) });
    next.grab();
    await p.pass(1000);
    assert.equal(next.locked, true);
    p.page.lock(null);
    await p.pass(50);
    assert.deepEqual(heard, ["true false", "false true"]);
    next.close();
  });

  it("leaves the mouse to a new helper when a closed one was refused", async (t) => {
    const p = open(t);
    p.canvas.refusal = "SecurityError";
    p.look.grab();
    await p.pass(10);
    p.look.close();
    p.canvas.refusal = "";
    const next = createLook(p.canvas as unknown as HTMLElement);
    next.grab();
    await p.pass(1000);
    assert.equal(next.locked, true);
    next.close();
  });

  it("looks by dragging where the browser never gives the mouse, unless a menu opened or the page lacked focus", async (t) => {
    const buttons: string[] = [];
    let menu = false;
    const p = open(t, { able: () => !menu, speed: 0.01, dragSpeed: 2, touchRise: 0.5, slip: 4, onbutton: (button, down) => buttons.push(`${button} ${down}`) });
    p.canvas.refusal = "WrongDocumentError";
    p.click();
    await p.pass(100);
    menu = true;
    await p.pass(300);
    menu = false;
    assert.equal(p.look.refused, false);
    p.page.focused = false;
    p.click();
    await p.pass(3000);
    assert.equal(p.look.refused, false);
    p.page.focused = true;
    p.click();
    await p.pass(3000);
    assert.equal(p.look.refused, true);
    assert.deepEqual(buttons, []);
    p.click();
    p.pointer("pointermove", 1, 10, 0, "mouse");
    p.pointer("pointermove", 1, 0, 10, "mouse");
    near(p.look.yaw, 0.2);
    near(p.look.pitch, -0.1);
    p.fire(p.window, "mouseup");
    p.pointer("pointerup", 1, 0, 10, "mouse");
    p.pointer("pointermove", 1, 90, 90, "mouse");
    near(p.look.yaw, 0.2);
    assert.deepEqual(buttons, ["0 true", "0 false"]);
  });

  it("doesn't give up on a browser that only wanted a click first, or that gave the mouse before", async (t) => {
    const p = open(t);
    p.canvas.refusal = "NotAllowedError";
    p.look.grab();
    await p.pass(3000);
    assert.deepEqual([p.canvas.asks, p.look.refused, p.look.waiting], [9, false, true]);
    p.canvas.refusal = "";
    await p.catch();
    p.page.lock(null);
    p.canvas.refusal = "SecurityError";
    p.look.grab();
    await p.pass(3000);
    assert.deepEqual([p.canvas.asks, p.look.refused, p.look.waiting], [19, false, true]);
  });

  it("turns with the free mouse where the browser never gives it and the game asks for that, but not in a menu", async (t) => {
    let menu = false;
    const p = open(t, { able: () => !menu, unlocked: "move", speed: 0.01 });
    p.canvas.refusal = "WrongDocumentError";
    p.click();
    p.move(10, 0);
    assert.equal(p.look.yaw, 0);
    await p.pass(3000);
    p.move(10, 0);
    near(p.look.yaw, -0.1);
    p.click();
    assert.deepEqual([p.look.down(0), p.look.looking], [true, false]);
    menu = true;
    p.move(10, 0);
    near(p.look.yaw, -0.1);
  });

  it("takes a mouse plugged into a tablet, and no mouse event a browser makes from a touch", async (t) => {
    const modes: boolean[] = [];
    const p = open(t, { ontouch: (touched) => modes.push(touched) }, { mouse: false });
    assert.equal(p.look.touched, true);
    p.pointer("pointerdown", 5, 900, 300);
    p.pointer("pointerup", 5, 900, 300);
    p.fire(p.canvas, "mousedown");
    await p.pass(100);
    assert.equal(p.canvas.asks, 0);
    await p.catch();
    assert.equal(p.look.touched, false);
    p.pointer("pointerdown", 6, 900, 300);
    assert.equal(p.look.touched, true);
    p.fire(p.canvas, "mousedown");
    assert.equal(p.look.touched, true);
    assert.deepEqual(modes, [false, true]);
  });

  it("steers with one finger while another looks", (t) => {
    const ups: string[] = [];
    const p = open(t, { touchSpeed: 5, touchRise: 0.5, touchCurve: () => 1, stick: { reach: 50, dead: 0.2, full: 0.8, follow: 2 }, onup: (f, how) => ups.push(`${f.id} ${f.stick} ${how}`) }, { mouse: false });
    const { stick } = p.look;
    p.pointer("pointerdown", 1, 100, 400);
    p.pointer("pointerdown", 2, 200, 300);
    assert.equal(p.look.looking, true, "the second finger on the left looks");
    p.pointer("pointermove", 1, 100, 409);
    assert.deepEqual([stick.on, stick.x, stick.y], [true, 0, 0]);
    p.pointer("pointermove", 1, 100, 375);
    near(stick.y, -0.5);
    near(stick.pull, 0.5);
    p.pointer("pointermove", 1, 100, 250);
    near(stick.y, -1);
    near(stick.pull, 2);
    near(stick.originY, 350, "the stick follows the finger");
    p.pointer("pointermove", 2, 203, 300);
    assert.equal(p.look.yaw, 0, "still a tap");
    p.pointer("pointermove", 2, 210, 300);
    assert.equal(p.look.yaw, 0, "the way out of the tap doesn't jerk the view");
    p.pointer("pointermove", 2, 230, 320);
    near(p.look.yaw, -0.2);
    near(p.look.pitch, -0.1);
    p.pointer("pointerup", 1, 100, 250);
    assert.deepEqual([stick.on, stick.x, stick.y, stick.pull], [false, 0, 0, 0]);
    p.pointer("pointerup", 2, 230, 320);
    p.pointer("pointerdown", 3, 700, 300);
    p.pointer("pointerup", 3, 701, 300);
    p.pointer("pointerdown", 4, 700, 300);
    p.pointer("pointercancel", 4, 700, 300);
    assert.deepEqual(ups, ["1 true lift", "2 false lift", "3 false tap", "4 false lost"]);
    assert.equal(p.look.looking, false);
  });

  it("steers inside the safe area, and turns by the share of the way out of a tap the game wants", (t) => {
    const p = open(t, { touchSpeed: 5, touchCurve: () => 1, slipKeep: 0.5 }, { mouse: false, safe: { top: 150, right: 100, left: 100 } });
    p.pointer("pointerdown", 1, 430, 140);
    assert.equal(p.look.stick.on, false);
    p.pointer("pointermove", 1, 440, 140);
    near(p.look.yaw, -0.05);
    p.pointer("pointerdown", 2, 430, 160);
    assert.equal(p.look.stick.on, true);
  });

  it("lets go of everything when the page loses focus, hides or loses the mouse", async (t) => {
    const heard: string[] = [];
    let released = 0;
    const p = open(t, {
      input: { focus() {}, release: () => released++ },
      onbutton: (button, down, lost) => heard.push(`${button} ${down} ${lost}`),
      onup: (f, how) => heard.push(`${f.name} ${how}`),
      onclear: () => heard.push("clear"),
    });
    await p.catch();
    p.click(2);
    assert.equal(p.look.down(2), true);
    p.page.lock(null);
    assert.equal(p.look.down(2), false);
    p.fire(p.window, "mouseup", { button: 2 });
    assert.deepEqual(heard.splice(0), ["2 true false", "2 false true", "clear"]);
    const pad = new EventTarget();
    pad.addEventListener("pointerdown", (e) => p.look.hold(e as PointerEvent, "fire", { slip: 0 }));
    p.fire(pad, "pointerdown", { pointerId: 9, pointerType: "touch", clientX: 800, clientY: 400 });
    p.pointer("pointerdown", 8, 100, 400);
    assert.deepEqual([p.look.held("fire"), p.look.looking, p.look.stick.on], [true, true, true]);
    p.fire(p.window, "blur");
    assert.deepEqual([p.look.held("fire"), p.look.looking, p.look.stick.on], [false, false, false]);
    p.pointer("pointermove", 9, 500, 400);
    assert.equal(p.look.yaw, 0);
    assert.deepEqual(heard, ["fire lost", " lost", "clear"]);
    p.fire(p.page, "visibilitychange");
    assert.equal(released, 3);
  });

  it("turns from a button once the finger slides off, and leaves a press to a game that takes it", (t) => {
    const slid: string[] = [];
    let menu = false;
    const p = open(t, { touchSpeed: 5, touchCurve: () => 1, onslide: (f) => slid.push(f.name), onpress: () => menu, onturn: (yaw) => yaw > 0 }, { mouse: false });
    const pad = new EventTarget();
    pad.addEventListener("pointerdown", (e) => p.look.hold(e as PointerEvent, "jump", { slip: 14 }));
    p.fire(pad, "pointerdown", { pointerId: 9, pointerType: "touch", clientX: 800, clientY: 400 });
    p.pointer("pointermove", 9, 810, 400);
    p.pointer("pointermove", 9, 815, 400);
    assert.deepEqual(slid, ["jump"]);
    p.pointer("pointermove", 9, 825, 400);
    near(p.look.yaw, -0.1);
    p.pointer("pointermove", 9, 700, 400);
    near(p.look.yaw, -0.1, "the game took the turn to the left");
    p.pointer("pointerup", 9, 700, 400);
    menu = true;
    p.pointer("pointerdown", 3, 800, 300);
    assert.equal(p.look.looking, false);
  });

  it("counts wheel notches in pixels and in lines", (t) => {
    const steps: number[] = [];
    const p = open(t, { onwheel: (step) => steps.push(step) });
    for (const deltaY of [15, 15, 15, 5]) p.fire(p.canvas, "wheel", { deltaY, deltaMode: 0 });
    p.fire(p.canvas, "wheel", { deltaY: -3, deltaMode: 1 });
    assert.deepEqual(steps, [1, -1]);
  });

  it("frees the mouse and hears nothing more once closed", async (t) => {
    const p = open(t, { speed: 0.01 });
    await p.catch();
    p.look.close();
    await p.pass(20);
    assert.equal(p.look.locked, false);
    p.page.lock(p.canvas);
    p.move(10, 10);
    p.click();
    assert.equal(p.look.yaw, 0);
    assert.equal(p.look.down(0), false);
    p.page.lock(null);
    p.look.grab();
    await p.pass(50);
    assert.equal(p.look.locked, false);
    const pad = new EventTarget();
    pad.addEventListener("pointerdown", (e) => p.look.hold(e as PointerEvent, "fire"));
    p.fire(pad, "pointerdown", { pointerId: 9, pointerType: "touch" });
    assert.deepEqual([p.look.held("fire"), p.look.touched, p.look.waiting, p.chatters.size], [false, false, false, 0]);
  });
});
