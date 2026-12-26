import type { AppLimits } from "./link.js";

const PACE = 0.8;
const LOW_MOST = 0.85;
const LOW_LEAST = 0.15;
const LOW_OWN = 0.75;
export const LOW_FRAMES = 0.3;
const WORLD_SHARE = 0.75;
export const WINDOW_MS = 1100;

const paced = (limit: number) => Math.max(1, Math.floor(limit * PACE));

export class Window {
  private readonly at: number[] = [];
  private readonly cost: number[] = [];
  private head = 0;
  private sum = 0;
  private low: Window | null = null;
  private tightAt = Number.NEGATIVE_INFINITY;
  private wantAt = Number.NEGATIVE_INFINITY;
  private due = 0;
  private dueAt = Number.NEGATIVE_INFINITY;

  constructor(
    private max: number,
    private readonly ms = WINDOW_MS,
    private readonly burst = false,
  ) {}

  static of(limit: number, burst = false): Window {
    return new Window(paced(limit), WINDOW_MS, burst);
  }

  pace(limit: number): void {
    this.max = paced(limit);
  }

  fits(cost: number, now: number): boolean {
    this.prune(now);
    const fits = this.sum + cost + this.kept(this.waiting(now), now) + this.waiting(now) <= this.max || this.empty();
    if (!fits) this.tightAt = now;
    return fits;
  }

  most(): number {
    return (this.max * 1000) / this.ms;
  }

  holds(cost: number): boolean {
    return cost <= this.max;
  }

  fitsWhole(cost: number, now: number): boolean {
    this.prune(now);
    const fits = this.sum + cost + this.kept(cost, now) <= this.max || this.empty();
    if (!fits) this.tightAt = now;
    return fits;
  }

  reserve(cost: number, now: number): void {
    this.due = cost;
    this.dueAt = now;
  }

  fitsLow(cost: number, now: number, own = LOW_OWN): boolean {
    this.prune(now);
    const low = (this.low?.total(now) ?? 0) + cost;
    const fits = this.sum + cost <= this.max || this.empty();
    if (low <= this.share(this.waiting(now))) {
      if (!fits) this.wantAt = now;
      return fits;
    }
    return fits && low <= this.max * own && now - this.tightAt >= this.ms && this.sum + cost <= this.max * LOW_MOST;
  }

  waiting(now: number): number {
    return now - this.dueAt < this.ms ? this.due : 0;
  }

  private share(whole: number): number {
    return Math.min(this.max * LOW_LEAST, this.max - whole);
  }

  private kept(whole: number, now: number): number {
    return now - this.wantAt < this.ms ? Math.max(0, this.share(whole) - (this.low?.total(now) ?? 0)) : 0;
  }

  countLow(cost: number, now: number): void {
    this.low ??= new Window(Number.POSITIVE_INFINITY, this.ms);
    this.low.take(cost, now);
  }

  private empty(): boolean {
    return this.burst && this.head === this.at.length;
  }

  wait(cost: number, now: number): number {
    this.prune(now);
    if (cost > this.max) {
      if (!this.burst) return Number.POSITIVE_INFINITY;
      return this.head === this.at.length ? 0 : (this.at[this.at.length - 1] ?? now) + this.ms - now;
    }
    let sum = this.sum;
    for (let i = this.head; sum + cost > this.max && i < this.at.length; i++) {
      sum -= this.cost[i] ?? 0;
      if (sum + cost <= this.max) return (this.at[i] ?? now) + this.ms - now;
    }
    return 0;
  }

  total(now: number): number {
    this.prune(now);
    return this.sum;
  }

  take(cost: number, now: number): void {
    this.at.push(now);
    this.cost.push(cost);
    this.sum += cost;
  }

  private prune(now: number): void {
    while (this.head < this.at.length && now - (this.at[this.head] ?? now) >= this.ms) {
      this.sum -= this.cost[this.head] ?? 0;
      this.head++;
    }
    if (this.head > 256 && this.head * 2 > this.at.length) {
      this.at.splice(0, this.head);
      this.cost.splice(0, this.head);
      this.head = 0;
    }
  }
}

export class AppBudget {
  private frames: Window | null = null;
  private bytes: Window | null = null;
  private egress: Window | null = null;
  private sends: Window | null = null;
  private control: Window | null = null;
  private held = 0;

  limit(limits: AppLimits): void {
    this.frames = Window.of(limits.appFrames);
    this.bytes = Window.of(limits.appBytes);
    this.egress = Window.of(limits.appEgress, true);
    this.sends = Window.of(limits.appSends);
    this.control = Window.of(limits.controlBytes);
  }

  share(sends: number, bytes: number): void {
    this.sends?.pace(sends);
    this.egress?.pace(bytes);
  }

  most(rooms: number, players: number): { rate: number; each: number } | null {
    if (!this.frames || !this.bytes || !this.egress || !this.sends || !rooms || !players) return null;
    return {
      rate: Math.min(this.frames.most() / rooms, this.sends.most() / players) * WORLD_SHARE,
      each: (Math.min(this.bytes.most(), this.egress.most()) / players) * WORLD_SHARE,
    };
  }

  hold(bytes: number): void {
    this.held = bytes;
  }

  fits(cost: number, now: number, out = 0, sends = 0, frames = 1): boolean {
    if (!this.frames || !this.bytes || !this.egress || !this.sends) return true;
    if (!this.frames.fits(this.held ? frames + 1 : frames, now) || !this.bytes.fits(cost + this.held, now)) return false;
    return sends === 0 || (this.egress.fits(out, now) && this.sends.fits(sends, now));
  }

  fitsWhole(cost: number, frames: number, now: number, sends: number, reserve: boolean): boolean {
    if (!this.frames || !this.bytes || !this.egress || !this.sends) return true;
    const windows: [Window, number][] = [[this.frames, this.held ? frames + 1 : frames], [this.bytes, cost + this.held], [this.egress, cost * sends], [this.sends, frames * sends]];
    const fits = windows.map(([w, size]) => w.fitsWhole(size, now)).every(Boolean);
    if (reserve) for (const [w, size] of windows) if (size >= w.waiting(now)) w.reserve(fits ? 0 : size, now);
    return fits;
  }

  fitsLow(cost: number, now: number, out: number, sends: number): boolean {
    if (!this.frames || !this.bytes || !this.egress || !this.sends) return true;
    return this.frames.fitsLow(this.held ? 2 : 1, now) && this.bytes.fitsLow(cost + this.held, now) && this.egress.fitsLow(out, now) && this.sends.fitsLow(sends, now);
  }

  countLow(cost: number, now: number, out: number, sends: number): void {
    this.frames?.countLow(1, now);
    this.bytes?.countLow(cost, now);
    this.egress?.countLow(out, now);
    this.sends?.countLow(sends, now);
  }

  controlWait(cost: number, now: number): number {
    if (!this.frames || !this.bytes || !this.control) return 0;
    return Math.max(this.frames.wait(1, now), this.bytes.wait(cost, now), this.control.wait(cost, now));
  }

  takeControl(cost: number, now: number): void {
    this.take(cost, now);
    this.control?.take(cost, now);
  }

  take(cost: number, now: number, out = 0, sends = 0): void {
    this.frames?.take(1, now);
    this.bytes?.take(cost, now);
    if (sends === 0) return;
    this.egress?.take(out, now);
    this.sends?.take(sends, now);
  }
}
