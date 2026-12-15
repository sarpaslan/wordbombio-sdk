export class Bus<Events extends object> {
  private readonly map = new Map<keyof Events, Set<(payload: never) => void>>();

  on<K extends keyof Events>(event: K, fn: (payload: Events[K]) => void): () => void {
    let set = this.map.get(event);
    if (!set) {
      set = new Set();
      this.map.set(event, set);
    }
    set.add(fn);
    return () => {
      set.delete(fn);
    };
  }

  has(event: keyof Events): boolean {
    return (this.map.get(event)?.size ?? 0) > 0;
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.map.get(event);
    if (!set || set.size === 0) {
      if (event === "error") console.error("[wordbomb world]", payload);
      return;
    }
    for (const fn of [...set]) {
      try {
        Reflect.apply(fn, undefined, [payload]);
      } catch (e) {
        if (event !== "error") console.error(`[wordbomb world] "${String(event)}" listener failed:`, e);
      }
    }
  }
}
