const TRIES = 9;
const RETRY_MS = 220;
const ESCAPE_MS = 4000;
const CHECK_MS = 20;
const CHAT_MS = 500;
const NOTCH = 40;
const FIRST_MOUSE = 1;

export type LookUp = "tap" | "lift" | "lost";

export interface LookFinger {
  readonly id: number;
  readonly stick: boolean;
  readonly mouse: boolean;
  readonly startX: number;
  readonly startY: number;
  readonly at: number;
  name: string;
  x: number;
  y: number;
  looks: boolean;
  moved: boolean;
}

export interface LookStick {
  readonly on: boolean;
  readonly x: number;
  readonly y: number;
  readonly pull: number;
  readonly originX: number;
  readonly originY: number;
  readonly dx: number;
  readonly dy: number;
  reach: number;
}

export interface LookStickOptions {
  reach?: number;
  dead?: number;
  full?: number;
  follow?: number;
  zone?: (x: number, y: number, wide: number, high: number) => boolean;
}

export interface LookHoldOptions {
  looks?: boolean;
  slip?: number;
}

export interface LookOptions {
  input?: { focus(): void; release(): void };
  able?: () => boolean;
  mouse?: boolean;
  unlocked?: "drag" | "move";
  yaw?: number;
  pitch?: number;
  pitchMin?: number;
  pitchMax?: number;
  sensitivity?: number;
  invert?: boolean;
  speed?: number;
  fov?: () => number;
  scale?: (touch: boolean) => number;
  jump?: number;
  dragSpeed?: number;
  touchSpeed?: number;
  touchRise?: number;
  touchCurve?: (pace: number, distance: number) => number;
  slip?: number;
  slipKeep?: number;
  tapMs?: number;
  stick?: LookStickOptions | false;
  onturn?: (yaw: number, pitch: number) => boolean | void;
  onpress?: (event: MouseEvent, touch: boolean) => boolean | void;
  onbutton?: (button: number, down: boolean, lost: boolean) => void;
  onwheel?: (step: 1 | -1) => void;
  ondown?: (finger: LookFinger) => void;
  onslide?: (finger: LookFinger) => void;
  onup?: (finger: LookFinger, how: LookUp) => void;
  ontouch?: (touched: boolean) => void;
  onlock?: (locked: boolean, left: boolean) => void;
  onclear?: () => void;
}

export interface Look {
  yaw: number;
  pitch: number;
  sensitivity: number;
  invert: boolean;
  readonly stick: LookStick;
  readonly locked: boolean;
  readonly touched: boolean;
  readonly refused: boolean;
  readonly waiting: boolean;
  readonly looking: boolean;
  down(button: number): boolean;
  held(name: string): boolean;
  hold(event: PointerEvent, name: string, options?: LookHoldOptions): LookFinger;
  turn(yaw: number, pitch: number): void;
  grab(): void;
  free(): void;
  clear(): void;
  close(): void;
}

interface Finger extends LookFinger {
  readonly slip: number;
  last: number;
}

interface Wb {
  readonly chat?: { readonly focused?: boolean };
  readonly safe?: { readonly top: number; readonly right: number; readonly left: number };
  on?(name: "chatfocus", fn: (focused: boolean) => void): () => void;
}

type Stick = { -readonly [K in keyof LookStick]: LookStick[K] };

let freeing = false;

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const wb = (): Wb | undefined => (globalThis as { wb?: Wb }).wb;

const quicker = (pace: number): number => 1 + Math.min(1.5, pace * 0.62);

function leftSide(x: number, y: number, wide: number, high: number): boolean {
  const safe = wb()?.safe;
  const left = safe?.left ?? 0;
  return x < left + (wide - left - (safe?.right ?? 0)) * 0.42 && y > Math.max(high * 0.2, safe?.top ?? 0);
}

function keep(target: EventTarget | null, id: number): void {
  try {
    (target as Element | null)?.setPointerCapture(id);
  } catch {
    return;
  }
}

class PageLook implements Look {
  yaw: number;
  pitch: number;
  sensitivity: number;
  invert: boolean;
  touched: boolean;
  refused: boolean;
  readonly stick: Stick;
  private readonly lowest: number;
  private readonly highest: number;
  private readonly speed: number;
  private readonly jump: number;
  private readonly dragSpeed: number;
  private readonly touchSpeed: number;
  private readonly touchRise: number;
  private readonly touchCurve: (pace: number, distance: number) => number;
  private readonly slip: number;
  private readonly slipKeep: number;
  private readonly tapMs: number;
  private readonly dead: number;
  private readonly full: number;
  private readonly follow: number;
  private readonly zone: ((x: number, y: number, wide: number, high: number) => boolean) | null;
  private readonly cut = new AbortController();
  private fingers: Finger[] = [];
  private buttons = 0;
  private spun = 0;
  private wide = innerWidth;
  private high = innerHeight;
  private mouse: boolean;
  private mouseId = FIRST_MOUSE;
  private byTouch = false;
  private was: boolean;
  private once: boolean;
  private asked = 0;
  private asking = 0;
  private escape = 0;
  private typing = wb()?.chat?.focused === true;
  private typed = -CHAT_MS;

  constructor(
    private readonly canvas: HTMLElement,
    private readonly o: LookOptions,
  ) {
    const stick = o.stick || {};
    this.yaw = o.yaw ?? 0;
    this.pitch = o.pitch ?? 0;
    this.sensitivity = o.sensitivity ?? 1;
    this.invert = o.invert ?? false;
    this.lowest = o.pitchMin ?? -1.45;
    this.highest = o.pitchMax ?? 1.45;
    this.speed = o.speed ?? (o.fov ? 0.0031 : 0.0022);
    this.jump = o.jump ?? 500;
    this.dragSpeed = o.dragSpeed ?? 2;
    this.touchSpeed = o.touchSpeed ?? 1.9;
    this.touchRise = o.touchRise ?? 0.82;
    this.touchCurve = o.touchCurve ?? quicker;
    this.slip = o.slip ?? 4;
    this.slipKeep = o.slipKeep ?? 0;
    this.tapMs = o.tapMs ?? 300;
    this.dead = stick.dead ?? 0.11;
    this.full = stick.full ?? 0.85;
    this.follow = stick.follow ?? 1.5;
    this.zone = o.stick === false ? null : (stick.zone ?? leftSide);
    this.stick = { on: false, x: 0, y: 0, pull: 0, originX: 0, originY: 0, dx: 0, dy: 0, reach: stick.reach ?? 54 };
    this.mouse = o.mouse !== false && matchMedia("(hover:hover) and (pointer:fine)").matches;
    this.touched = !this.mouse;
    this.refused = typeof canvas.requestPointerLock !== "function";
    this.was = this.once = this.locked;
    this.listen();
  }

  get locked(): boolean {
    return document.pointerLockElement === this.canvas;
  }

  get waiting(): boolean {
    return this.mouse && !this.touched && !this.refused && !this.asking && !this.locked && performance.now() - this.typed >= CHAT_MS && this.able();
  }

  get looking(): boolean {
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      if (f && f.looks && (f.moved || f.name === "")) return true;
    }
    return false;
  }

  down(button: number): boolean {
    return (this.buttons & (1 << button)) !== 0;
  }

  held(name: string): boolean {
    for (let i = 0; i < this.fingers.length; i++) if (this.fingers[i]?.name === name) return true;
    return false;
  }

  hold(event: PointerEvent, name: string, options: LookHoldOptions = {}): LookFinger {
    const mouse = event.pointerType === "mouse";
    if (!this.cut.signal.aborted) {
      event.preventDefault();
      event.stopPropagation();
      this.typing = false;
      if (!mouse) this.touch(true);
      this.focus();
      keep(event.currentTarget, event.pointerId);
    }
    return this.begin(event, event.pointerId, mouse, name, false, options.looks ?? true, options.slip ?? this.slip);
  }

  turn(yaw: number, pitch: number): void {
    let to = this.yaw + yaw;
    if (to > Math.PI || to < -Math.PI) to -= 2 * Math.PI * Math.round(to / (2 * Math.PI));
    this.yaw = to;
    this.pitch = Math.max(this.lowest, Math.min(this.highest, this.pitch + pitch));
  }

  grab(): void {
    if (this.asking || this.refused || !this.mouse || this.touched || (this.locked && !freeing) || !this.able()) return;
    void this.ask();
  }

  free(): void {
    this.asking = 0;
    if (this.locked) freeing = true;
    document.exitPointerLock?.();
  }

  clear(): void {
    const { fingers, buttons } = this;
    if (fingers.length > 0) this.fingers = [];
    this.buttons = 0;
    this.rest();
    this.o.input?.release();
    for (const finger of fingers) this.o.onup?.(finger, "lost");
    for (let button = 0; buttons >> button; button++) if ((buttons >> button) & 1) this.o.onbutton?.(button, false, true);
    this.o.onclear?.();
  }

  close(): void {
    this.clear();
    this.cut.abort();
    this.asking = 0;
    if (this.locked) this.free();
  }

  private focus(): void {
    if (this.o.input) return this.o.input.focus();
    (document.activeElement as HTMLElement | null)?.blur();
    window.focus();
  }

  private able(): boolean {
    return !this.cut.signal.aborted && !document.hidden && !this.typing && (this.o.able?.() ?? true);
  }

  private async ask(): Promise<void> {
    const own = (this.asking = ++this.asked);
    const on = (): boolean => own === this.asking && (!this.locked || freeing) && this.able();
    let refused = "";
    let caught = false;
    let tries = 0;
    for (; tries < TRIES && on(); tries++) {
      if (this.locked) {
        await wait(CHECK_MS);
        continue;
      }
      while (this.escape && performance.now() - this.escape < ESCAPE_MS && on()) await wait(CHECK_MS);
      if (on()) this.changed();
      if (!on()) break;
      freeing = false;
      try {
        await this.canvas.requestPointerLock();
        refused = "";
      } catch (e) {
        refused = (e as { name?: string }).name ?? "Error";
      }
      if (!this.locked) await wait(RETRY_MS);
      caught = !refused && this.locked;
    }
    const locked = this.locked;
    const dropped = own !== this.asking;
    if (!dropped) this.asking = 0;
    if (locked) {
      this.once = true;
      if (caught && ((dropped && own === this.asked) || !this.able())) this.free();
      else if (caught && !dropped) freeing = false;
    } else if (tries === TRIES && !this.once && refused && refused !== "NotAllowedError" && document.hasFocus()) this.refused = true;
  }

  private listen(): void {
    const { canvas, o } = this;
    const { signal } = this.cut;
    canvas.style.touchAction = "none";
    canvas.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
    canvas.addEventListener("pointerdown", (e) => this.pressed(e), { signal });
    canvas.addEventListener("mousedown", (e) => this.clicked(e), { signal });
    if (o.onwheel) canvas.addEventListener("wheel", (e) => this.wheeled(e), { signal, passive: false });
    document.addEventListener("mousemove", (e) => this.moved(e), { signal });
    document.addEventListener("pointerlockchange", () => this.changed(), { signal });
    document.addEventListener("visibilitychange", () => this.clear(), { signal });
    window.addEventListener("mouseup", (e) => this.released(e), { signal });
    window.addEventListener("pointermove", (e) => this.slid(e), { signal });
    const lifted = (e: PointerEvent): void => this.lifted(e);
    window.addEventListener("pointerup", lifted, { signal });
    window.addEventListener("pointercancel", lifted, { signal });
    window.addEventListener("resize", () => this.sized(), { signal });
    window.addEventListener("blur", () => {
      this.escape = 0;
      this.clear();
    }, { signal });
    window.addEventListener("keydown", (e) => {
      if (e.code === "Escape") this.escape = performance.now();
    }, { signal, capture: true });
    window.addEventListener("keyup", (e) => {
      if (e.code === "Escape") this.escape = 0;
    }, { signal, capture: true });
    const off = wb()?.on?.("chatfocus", (focused) => this.chatted(focused));
    if (off) signal.addEventListener("abort", off);
  }

  private chatted(focused: boolean): void {
    if (this.typing && !focused) this.typed = performance.now();
    this.typing = focused;
  }

  private sized(): void {
    this.wide = innerWidth;
    this.high = innerHeight;
  }

  private touch(on: boolean): void {
    if (this.touched === on) return;
    this.touched = on;
    this.o.ontouch?.(on);
  }

  private changed(): void {
    const on = this.locked;
    if (on === this.was) return;
    this.was = on;
    if (on) {
      this.once = true;
      this.o.onlock?.(true, false);
      return;
    }
    const left = !freeing && !this.typing && document.hasFocus();
    freeing = false;
    this.clear();
    this.o.onlock?.(false, left);
  }

  private pressed(e: PointerEvent): void {
    this.typing = false;
    const mouse = e.pointerType === "mouse";
    this.byTouch = !mouse;
    if (mouse && this.o.mouse !== false) {
      this.mouse = true;
      this.mouseId = e.pointerId;
      return;
    }
    if (!mouse) {
      this.touch(true);
      e.preventDefault();
    }
    const taken = this.o.onpress?.(e, true) === true;
    this.focus();
    if (taken || e.button !== 0) return;
    keep(this.canvas, e.pointerId);
    const steers = this.zone !== null && !this.stick.on && this.zone(e.clientX, e.clientY, this.wide, this.high);
    const finger = this.begin(e, e.pointerId, mouse, "", steers, true, this.slip);
    this.o.ondown?.(finger);
  }

  private clicked(e: MouseEvent): void {
    if (!this.mouse || this.byTouch) return;
    e.preventDefault();
    const taken = this.o.onpress?.(e, false) === true;
    this.focus();
    this.touch(false);
    if (taken) return;
    const locked = this.locked;
    if (!locked && !this.refused) return this.grab();
    if (!locked && e.button === 0 && this.o.unlocked !== "move") {
      keep(this.canvas, this.mouseId);
      const finger = this.begin(e, this.mouseId, true, "", false, true, this.slip);
      this.o.ondown?.(finger);
    }
    this.buttons |= 1 << e.button;
    this.o.onbutton?.(e.button, true, false);
  }

  private released(e: MouseEvent): void {
    if (e.button > 2) e.preventDefault();
    if (!this.down(e.button)) return;
    this.buttons &= ~(1 << e.button);
    this.o.onbutton?.(e.button, false, false);
  }

  private moved(e: MouseEvent): void {
    if (!this.locked && !(this.refused && this.o.unlocked === "move" && !this.touched && this.able())) return;
    const x = e.movementX;
    const y = e.movementY;
    if (!(Math.abs(x) < this.jump && Math.abs(y) < this.jump)) return;
    const k = this.hand();
    this.push(x * k, y * k);
  }

  private wheeled(e: WheelEvent): void {
    e.preventDefault();
    this.spun += e.deltaMode ? e.deltaY * NOTCH : e.deltaY;
    if (Math.abs(this.spun) < NOTCH) return;
    const step = this.spun > 0 ? 1 : -1;
    this.spun = 0;
    this.o.onwheel?.(step);
  }

  private hand(): number {
    const { fov, scale } = this.o;
    return this.speed * this.sensitivity * (fov ? Math.tan((fov() * Math.PI) / 360) : 1) * (scale ? scale(false) : 1);
  }

  private push(right: number, down: number): void {
    const pitch = this.invert ? down : -down;
    if (this.o.onturn?.(-right, pitch) !== true) this.turn(-right, pitch);
  }

  private finger(id: number): Finger | null {
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      if (f && f.id === id) return f;
    }
    return null;
  }

  private begin(e: MouseEvent, id: number, mouse: boolean, name: string, stick: boolean, looks: boolean, slip: number): Finger {
    const old = this.finger(id);
    if (old) this.end(old, "lost");
    const x = e.clientX;
    const y = e.clientY;
    const finger: Finger = { id, name, stick, mouse, x, y, startX: x, startY: y, at: e.timeStamp, last: e.timeStamp, looks: looks && !stick, moved: slip <= 0, slip };
    if (this.cut.signal.aborted) return finger;
    this.fingers.push(finger);
    if (stick) {
      const s = this.stick;
      s.on = true;
      s.originX = x;
      s.originY = y;
    }
    return finger;
  }

  private end(finger: Finger, how: LookUp): void {
    this.fingers.splice(this.fingers.indexOf(finger), 1);
    if (finger.stick) this.rest();
    this.o.onup?.(finger, how);
  }

  private rest(): void {
    const s = this.stick;
    s.on = false;
    s.x = s.y = s.pull = s.dx = s.dy = 0;
  }

  private lifted(e: PointerEvent): void {
    const finger = this.fingers.length > 0 ? this.finger(e.pointerId) : null;
    if (!finger) return;
    this.end(finger, e.type === "pointercancel" ? "lost" : !finger.moved && e.timeStamp - finger.at < this.tapMs ? "tap" : "lift");
  }

  private slid(e: PointerEvent): void {
    if (this.fingers.length === 0) return;
    const f = this.finger(e.pointerId);
    if (!f) return;
    const x = e.clientX;
    const y = e.clientY;
    if (!f.moved && (f.looks || f.stick)) {
      const dx = x - f.startX;
      const dy = y - f.startY;
      if (dx * dx + dy * dy >= f.slip * f.slip) {
        f.moved = true;
        f.x = x - dx * this.slipKeep;
        f.y = y - dy * this.slipKeep;
        this.o.onslide?.(f);
      }
    }
    if (f.stick) this.steer(x, y);
    else if (f.moved && f.looks) this.drag(f, x - f.x, y - f.y, e.timeStamp - f.last);
    f.x = x;
    f.y = y;
    f.last = e.timeStamp;
  }

  private drag(f: Finger, dx: number, dy: number, ms: number): void {
    if (dx === 0 && dy === 0) return;
    let k: number;
    if (f.mouse) k = this.hand() * this.dragSpeed;
    else {
      const distance = Math.sqrt(dx * dx + dy * dy);
      const { scale } = this.o;
      k = (this.touchSpeed / Math.min(this.wide, this.high)) * this.touchCurve(distance / Math.max(4, ms), distance) * this.sensitivity * (scale ? scale(true) : 1);
    }
    this.push(dx * k, dy * k * this.touchRise);
  }

  private steer(x: number, y: number): void {
    const s = this.stick;
    let dx = x - s.originX;
    let dy = y - s.originY;
    let length = Math.sqrt(dx * dx + dy * dy);
    const far = s.reach * this.follow;
    if (length > far) {
      const part = far / length;
      s.originX += dx * (1 - part);
      s.originY += dy * (1 - part);
      dx *= part;
      dy *= part;
      length = far;
    }
    s.dx = dx;
    s.dy = dy;
    s.pull = length / s.reach;
    const amount = length === 0 ? 0 : Math.min(1, Math.max(0, s.pull - this.dead) / (this.full - this.dead)) / length;
    s.x = dx * amount;
    s.y = dy * amount;
  }
}

export function createLook(canvas: HTMLElement, options: LookOptions = {}): Look {
  return new PageLook(canvas, options);
}
