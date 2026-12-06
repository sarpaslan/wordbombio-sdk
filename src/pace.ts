export const PACE = 0.8;
const WINDOW_MS = 1100;

export class Window {
  private readonly at: number[] = [];
  private readonly cost: number[] = [];
  private head = 0;
  private sum = 0;

  constructor(readonly max: number) {}

  static of(limit: number): Window {
    return new Window(Math.floor(limit * PACE));
  }

  fits(cost: number, now: number): boolean {
    this.prune(now);
    return this.sum + cost <= this.max;
  }

  wait(cost: number, now: number): number {
    this.prune(now);
    if (cost > this.max) return Number.POSITIVE_INFINITY;
    let sum = this.sum;
    for (let i = this.head; sum + cost > this.max && i < this.at.length; i++) {
      sum -= this.cost[i] ?? 0;
      if (sum + cost <= this.max) return (this.at[i] ?? now) + WINDOW_MS - now;
    }
    return 0;
  }

  take(cost: number, now: number): void {
    this.at.push(now);
    this.cost.push(cost);
    this.sum += cost;
  }

  private prune(now: number): void {
    while (this.head < this.at.length && now - (this.at[this.head] ?? now) >= WINDOW_MS) {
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

  limit(frames: number, bytes: number): void {
    this.frames = Window.of(frames);
    this.bytes = Window.of(bytes);
  }

  fits(cost: number, now: number): boolean {
    return !this.frames || !this.bytes || (this.frames.fits(1, now) && this.bytes.fits(cost, now));
  }

  wait(cost: number, now: number): number {
    if (!this.frames || !this.bytes) return 0;
    return Math.max(this.frames.wait(1, now), this.bytes.wait(cost, now));
  }

  take(cost: number, now: number): void {
    this.frames?.take(1, now);
    this.bytes?.take(cost, now);
  }
}
