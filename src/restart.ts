const GONE_KEPT = 8;

export class RestartNotice {
  private at = 0;
  private changes = 0;
  private readonly gone: number[] = [];

  constructor(
    private readonly now: () => number,
    private readonly planned: (at: number) => void,
    private readonly canceled: () => void,
  ) {}

  get mark(): number {
    return this.changes;
  }

  heard(at: number, was = 0, asked: number | null = null): void {
    if (at > 0) {
      if (at === this.at || this.gone.includes(at)) return;
      this.at = at;
      this.changes++;
      this.planned(at);
      return;
    }
    if (was > 0) this.drop(was);
    const current = this.at;
    if (current === 0 || (was > 0 && was !== current)) return;
    if (asked !== null && (asked !== this.changes || current <= this.now())) return;
    this.at = 0;
    this.changes++;
    this.drop(current);
    this.canceled();
  }

  private drop(at: number): void {
    if (this.gone.includes(at)) return;
    this.gone.push(at);
    if (this.gone.length > GONE_KEPT) this.gone.shift();
  }
}
