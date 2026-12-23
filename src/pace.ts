import type { AppLimits } from "./link.js";

const PACE = 0.8;
export const WINDOW_MS = 1100;

const paced = (limit: number) => Math.max(1, Math.floor(limit * PACE));

export class Window {
  private readonly at: number[] = [];
  private readonly cost: number[] = [];
  private head = 0;
  private sum = 0;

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
    return this.sum + cost <= this.max || (this.burst && this.head === this.at.length);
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

  hold(bytes: number): void {
    this.held = bytes;
  }

  fits(cost: number, now: number, out = 0, sends = 0): boolean {
    if (!this.frames || !this.bytes || !this.egress || !this.sends) return true;
    if (!this.frames.fits(this.held ? 2 : 1, now) || !this.bytes.fits(cost + this.held, now)) return false;
    return sends === 0 || (this.egress.fits(out, now) && this.sends.fits(sends, now));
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
