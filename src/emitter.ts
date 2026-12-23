type Listener<T> = ((payload: T) => unknown) & { once?: unknown };

function report(event: PropertyKey, e: unknown): void {
  console.error(`[wordbomb] "${String(event)}" listener failed:`, e);
}

export class Emitter<Events extends object> {
  private readonly listeners = new Map<keyof Events, Set<Listener<never>>>();

  on<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn);
    return () => this.off(event, fn);
  }

  once<K extends keyof Events>(event: K, fn: Listener<Events[K]>): () => void {
    const first: Listener<Events[K]> = (payload) => {
      off();
      return fn(payload);
    };
    first.once = fn;
    const off = this.on(event, first);
    return off;
  }

  off<K extends keyof Events>(event: K, fn: Listener<Events[K]>): void {
    const set = this.listeners.get(event);
    if (!set || set.delete(fn)) return;
    for (const listener of set) if (listener.once === fn) set.delete(listener);
  }

  protected listens(event: keyof Events): boolean {
    return (this.listeners.get(event)?.size ?? 0) > 0;
  }

  protected relay(_event: keyof Events, _payload: unknown): void {}

  protected fault(event: keyof Events, e: unknown): void {
    report(event, e);
  }

  protected emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    const set = this.listeners.get(event);
    if (set) {
      for (const fn of [...set] as Listener<Events[K]>[]) {
        try {
          const result = fn(payload);
          if (result instanceof Promise) result.catch((e: unknown) => this.fault(event, e));
        } catch (e) {
          this.fault(event, e);
        }
      }
    }
    this.relay(event, payload);
  }
}
