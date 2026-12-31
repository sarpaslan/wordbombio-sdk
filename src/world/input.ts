import { makeInput, packInput, type Spec } from "./def.js";
import type { BindOptions, BindTarget, FloatingStick, Input, InputValue, WorldInput } from "./types.js";

const STICK_RADIUS = 56;
const STICK_DEADZONE = 0.16;
const MOUSE_DEADZONE = 12;
const MOUSE_FULL = 90;
const ARROWS = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const WASD = ["KeyW", "KeyS", "KeyA", "KeyD"];
const MODIFIERS = { ctrlKey: ["ControlLeft", "ControlRight"], altKey: ["AltLeft", "AltRight"], metaKey: [] } as const;

interface PointerLike {
  pointerId: number;
  pointerType: string;
  clientX: number;
  clientY: number;
}

function field(e: Event, k: string): unknown {
  return Reflect.get(e, k);
}

function pointer(e: Event): PointerLike {
  const id = field(e, "pointerId");
  const type = field(e, "pointerType");
  const x = field(e, "clientX");
  const y = field(e, "clientY");
  return {
    pointerId: typeof id === "number" ? id : 0,
    pointerType: typeof type === "string" ? type : "",
    clientX: typeof x === "number" ? x : 0,
    clientY: typeof y === "number" ? y : 0,
  };
}

function block(e: Event): void {
  if (e.cancelable) e.preventDefault();
}

function takeFocus(): void {
  const focus: unknown = Reflect.get(globalThis, "focus");
  if (typeof focus === "function") Reflect.apply(focus, globalThis, []);
}

interface KeySlot {
  input: string;
  slot: number;
}

const slots = (n: number): Set<string>[] => Array.from({ length: n }, () => new Set());

const down = (keys: readonly Set<string>[] | undefined, slot: number): boolean => (keys?.[slot]?.size ?? 0) > 0;

function editable(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const tag: unknown = Reflect.get(target, "tagName");
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return Reflect.get(target, "isContentEditable") === true;
}

function globalTarget(name: "window" | "document"): BindTarget | null {
  const g: unknown = Reflect.get(globalThis, name);
  if (typeof g !== "object" || g === null) return null;
  const add: unknown = Reflect.get(g, "addEventListener");
  const remove: unknown = Reflect.get(g, "removeEventListener");
  if (typeof add !== "function" || typeof remove !== "function") return null;
  return {
    addEventListener: (type, fn, options) => {
      Reflect.apply(add, g, [type, fn, options]);
    },
    removeEventListener: (type, fn) => {
      Reflect.apply(remove, g, [type, fn]);
    },
  };
}

export class InputState implements WorldInput {
  readonly value: Input;
  onHide: (() => void) | null = null;
  private readonly holds = new Map<string, number>();
  private readonly latched = new Set<string>();
  private readonly tapped = new Set<string>();
  private readonly held = new Set<string>();
  private readonly keyHeld = new Map<string, Set<string>[]>();
  private readonly pad: { x: number; y: number; pull: number; on: boolean; id: number; ox: number; oy: number; mouse: boolean; mx: number; my: number } = {
    x: 0,
    y: 0,
    pull: 0,
    on: false,
    id: -1,
    ox: 0,
    oy: 0,
    mouse: false,
    mx: 0,
    my: 0,
  };
  private readonly merged: Record<string, unknown> = {};
  private readonly sticks = new Map<string, { x: number; y: number }>();
  private readonly bound = new Set<() => void>();
  private clock: () => number;

  constructor(private readonly spec: Spec, clock: () => number) {
    this.value = makeInput(spec);
    this.clock = clock;
  }

  get stick(): FloatingStick | null {
    const s = this.pad;
    if (!s.on || s.mouse) return null;
    return { originX: s.ox, originY: s.oy, x: s.x, y: s.y, radius: STICK_RADIUS, pull: s.pull };
  }

  set(name: string, value: InputValue): void {
    if (!(name in this.value)) return;
    this.value[name] = value;
    this.holds.delete(name);
  }

  hold(name: string, value: InputValue, ms: number): void {
    if (!(name in this.value)) return;
    this.value[name] = value;
    this.holds.set(name, this.clock() + ms);
  }

  focus(): void {
    const doc: unknown = Reflect.get(globalThis, "document");
    const active: unknown = typeof doc === "object" && doc !== null ? Reflect.get(doc, "activeElement") : null;
    if (typeof active === "object" && active !== null && editable(active)) {
      const blur: unknown = Reflect.get(active, "blur");
      if (typeof blur === "function") Reflect.apply(blur, active, []);
    }
    takeFocus();
  }

  tap(name: string): void {
    if (this.spec.buttons.some((b) => b.name === name)) this.tapped.add(name);
  }

  untap(): void {
    this.latched.clear();
    this.tapped.clear();
  }

  release(): void {
    for (const b of this.spec.buttons) this.value[b.name] = false;
    for (const i of this.spec.inputs) {
      if (i.type === "stick" || i.type === "point") this.value[i.name] = { x: 0, y: 0 };
      else this.value[i.name] = 0;
    }
    this.holds.clear();
    this.dropKeys();
    this.pad.on = false;
    this.pad.id = -1;
    this.pad.x = 0;
    this.pad.y = 0;
  }

  sample(now: number, out: Uint8Array, at: number): void {
    for (const [name, until] of this.holds) {
      if (now < until) continue;
      this.holds.delete(name);
      const b = this.spec.buttons.some((x) => x.name === name);
      const kind = this.spec.inputs.find((x) => x.name === name)?.type;
      this.value[name] = b ? false : kind === "stick" || kind === "point" ? { x: 0, y: 0 } : 0;
    }
    const m = this.merged;
    for (const b of this.spec.buttons) {
      const held = Boolean(this.value[b.name]) || down(this.keyHeld.get(b.name), 0);
      const again = held && this.tapped.has(b.name) && this.held.has(b.name);
      m[b.name] = !again && (held || this.latched.has(b.name) || this.tapped.has(b.name));
      if (!again) this.tapped.delete(b.name);
      if (held && !again) this.held.add(b.name);
      else this.held.delete(b.name);
    }
    let firstStick = true;
    for (const i of this.spec.inputs) {
      const v = this.value[i.name];
      if (i.type === "stick") {
        const held = this.keyHeld.get(i.name);
        let x = 0;
        let y = 0;
        if (firstStick && this.pad.on) {
          if (this.pad.mouse) this.aimStick();
          x = this.pad.x;
          y = this.pad.y;
        } else if (held && held.some((keys) => keys.size > 0)) {
          if (down(held, 0)) y -= 1;
          if (down(held, 1)) y += 1;
          if (down(held, 2)) x -= 1;
          if (down(held, 3)) x += 1;
          if (x !== 0 && y !== 0) {
            x *= Math.SQRT1_2;
            y *= Math.SQRT1_2;
          }
        } else if (typeof v === "object" && v !== null) {
          x = v.x;
          y = v.y;
        }
        firstStick = false;
        let out = this.sticks.get(i.name);
        if (!out) {
          out = { x: 0, y: 0 };
          this.sticks.set(i.name, out);
        }
        out.x = x;
        out.y = y;
        m[i.name] = out;
      } else if (i.type === "axis") {
        const held = this.keyHeld.get(i.name);
        const keys = (down(held, 1) ? 1 : 0) - (down(held, 0) ? 1 : 0);
        m[i.name] = keys !== 0 ? keys : v;
      } else {
        m[i.name] = v;
      }
    }
    packInput(this.spec, m, out, at);
    this.latched.clear();
  }

  private aim: (() => { x: number; y: number } | null) | null = null;

  private dropKeys(): void {
    for (const held of this.keyHeld.values()) for (const keys of held) keys.clear();
  }

  private aimStick(): void {
    const s = this.pad;
    const point = this.aim ? this.aim() : null;
    if (!point) {
      s.x = 0;
      s.y = 0;
      return;
    }
    const dx = s.mx - point.x;
    const dy = s.my - point.y;
    const length = Math.sqrt(dx * dx + dy * dy);
    if (length < MOUSE_DEADZONE) {
      s.x = 0;
      s.y = 0;
      return;
    }
    const amount = Math.min(1, length / MOUSE_FULL);
    s.x = (dx / length) * amount;
    s.y = (dy / length) * amount;
  }

  bind(target: BindTarget, options: BindOptions = {}): () => void {
    const spec = this.spec;
    const codes = new Map<string, KeySlot[]>();
    const add = (code: string, input: string, slot: number): void => {
      const list = codes.get(code) ?? [];
      list.push({ input, slot });
      codes.set(code, list);
    };
    const firstStick = spec.inputs.find((i) => i.type === "stick");
    const spaceButton = spec.buttons.find((b) => b.name === "jump") ?? spec.buttons.find((b) => b.name === "dash");
    for (const i of spec.inputs) {
      const custom = options.keys?.[i.name];
      if (i.type === "stick") {
        this.keyHeld.set(i.name, slots(4));
        const list = custom ?? (i === firstStick ? WASD : []);
        list.forEach((code, slot) => add(code, i.name, slot % 4));
        if (i === firstStick && !custom) ARROWS.forEach((code, slot) => add(code, i.name, slot));
      } else if (i.type === "axis" && custom) {
        this.keyHeld.set(i.name, slots(2));
        custom.forEach((code, slot) => add(code, i.name, slot % 2));
      }
    }
    for (const b of spec.buttons) {
      const custom = options.keys?.[b.name] ?? (b === spaceButton ? ["Space"] : []);
      if (custom.length === 0) continue;
      this.keyHeld.set(b.name, slots(1));
      for (const code of custom) add(code, b.name, 0);
    }
    this.aim = options.aim ?? null;
    const keyTarget = options.keyTarget === undefined ? (globalTarget("window") ?? target) : (options.keyTarget ?? target);
    const doc = globalTarget("document");
    const win = globalTarget("window");
    const shortcut = (e: Event): boolean => Object.entries(MODIFIERS).some(([flag, own]) => field(e, flag) === true && !own.some((code) => codes.has(code)));
    const onKeyDown = (e: Event): void => {
      if (e.defaultPrevented || editable(e.target) || shortcut(e)) return;
      const code = field(e, "code");
      const list = typeof code === "string" ? codes.get(code) : undefined;
      if (typeof code !== "string" || !list) return;
      for (const k of list) {
        this.keyHeld.get(k.input)?.[k.slot]?.add(code);
        if (field(e, "repeat") !== true && spec.buttons.some((b) => b.name === k.input)) this.latched.add(k.input);
      }
      if (e.cancelable) e.preventDefault();
    };
    const onKeyUp = (e: Event): void => {
      const code = field(e, "code");
      if (typeof code !== "string") return;
      if (code.startsWith("Meta")) return this.dropKeys();
      const up = code.startsWith("Shift") && field(e, "shiftKey") === false ? ["ShiftLeft", "ShiftRight"] : [code];
      for (const c of up) for (const k of codes.get(c) ?? []) this.keyHeld.get(k.input)?.[k.slot]?.delete(c);
    };
    const onHide = (): void => {
      this.release();
      this.onHide?.();
    };
    const onVisibility = (): void => {
      const d: unknown = Reflect.get(globalThis, "document");
      if (typeof d === "object" && d !== null && Reflect.get(d, "hidden") === true) onHide();
    };
    const onDown = (ev: Event): void => {
      block(ev);
      takeFocus();
      const e = pointer(ev);
      const s = this.pad;
      if (s.on) return;
      s.on = true;
      s.id = e.pointerId;
      s.ox = e.clientX;
      s.oy = e.clientY;
      s.mx = e.clientX;
      s.my = e.clientY;
      s.mouse = e.pointerType === "mouse" && this.aim !== null;
      s.x = 0;
      s.y = 0;
      s.pull = 0;
      try {
        target.setPointerCapture?.(e.pointerId);
      } catch {
        s.id = e.pointerId;
      }
      this.pointAt(options, e);
    };
    const onMove = (ev: Event): void => {
      const e = pointer(ev);
      this.pointAt(options, e);
      const s = this.pad;
      if (!s.on || e.pointerId !== s.id) return;
      s.mx = e.clientX;
      s.my = e.clientY;
      if (s.mouse) return;
      let dx = e.clientX - s.ox;
      let dy = e.clientY - s.oy;
      const length = Math.sqrt(dx * dx + dy * dy);
      s.pull = length / STICK_RADIUS;
      if (length > STICK_RADIUS) {
        dx = (dx / length) * STICK_RADIUS;
        dy = (dy / length) * STICK_RADIUS;
      }
      if (Math.min(1, length / STICK_RADIUS) < STICK_DEADZONE) {
        s.x = 0;
        s.y = 0;
      } else {
        s.x = dx / STICK_RADIUS;
        s.y = dy / STICK_RADIUS;
      }
    };
    const onUp = (ev: Event): void => {
      const e = pointer(ev);
      const s = this.pad;
      if (e.pointerId !== s.id) return;
      s.on = false;
      s.id = -1;
      s.x = 0;
      s.y = 0;
      try {
        target.releasePointerCapture?.(e.pointerId);
      } catch {
        s.id = -1;
      }
    };
    keyTarget.addEventListener("keydown", onKeyDown);
    keyTarget.addEventListener("keyup", onKeyUp);
    win?.addEventListener("blur", onHide);
    doc?.addEventListener("visibilitychange", onVisibility);
    target.addEventListener("pointerdown", onDown);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
    target.addEventListener("lostpointercapture", onUp);
    target.addEventListener("contextmenu", block);
    target.addEventListener("touchstart", block, { passive: false });
    target.addEventListener("touchmove", block, { passive: false });
    const unbind = (): void => {
      if (!this.bound.delete(unbind)) return;
      keyTarget.removeEventListener("keydown", onKeyDown);
      keyTarget.removeEventListener("keyup", onKeyUp);
      win?.removeEventListener("blur", onHide);
      doc?.removeEventListener("visibilitychange", onVisibility);
      target.removeEventListener("pointerdown", onDown);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      target.removeEventListener("lostpointercapture", onUp);
      target.removeEventListener("contextmenu", block);
      target.removeEventListener("touchstart", block);
      target.removeEventListener("touchmove", block);
      if (this.bound.size === 0) {
        this.keyHeld.clear();
        this.aim = null;
      }
      this.release();
    };
    this.bound.add(unbind);
    return unbind;
  }

  unbindAll(): void {
    for (const unbind of [...this.bound]) unbind();
  }

  private pointAt(options: BindOptions, e: PointerLike): void {
    if (!options.point) return;
    const p = options.point(e.clientX, e.clientY);
    if (!p) return;
    for (const i of this.spec.inputs) if (i.type === "point") this.value[i.name] = { x: p.x, y: p.y, z: p.z ?? 0 };
  }
}
