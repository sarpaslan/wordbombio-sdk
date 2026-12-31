import { hostWorld, joinWorld, type ClientPort, type ClientWorld, type HostPort, type HostWorld, type WorldDef } from "../src/world/index.js";

export interface Fault {
  lag?: number;
  jitter?: number;
  lossDown?: number;
  lossUp?: number;
  dupe?: number;
  reorder?: number;
}

interface Task {
  at: number;
  seq: number;
  run: () => void;
  live: boolean;
}

export interface Peer<D> {
  sid: string;
  world: ClientWorld<D>;
  fault: Required<Fault>;
  cut: boolean;
  frozen: boolean;
  frameMs: number;
  nextFrame: number;
  downAt: number;
  upAt: number;
  upTimes: number[];
  gone: boolean;
}

export interface NetOptions<D> {
  seed?: number;
  frames?: number;
  bytes?: number;
  inFrames?: number;
  inMax?: number;
  strict?: boolean;
  setup?: (host: HostWorld<D>) => void;
  join?: (host: HostWorld<D>, sid: string) => void;
  leave?: (host: HostWorld<D>, sid: string) => void;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NO_FAULT: Required<Fault> = { lag: 0, jitter: 0, lossDown: 0, lossUp: 0, dupe: 0, reorder: 0 };

export class Net<D> {
  t = 0;
  readonly random: () => number;
  host: HostWorld<D> | null = null;
  hostUp = true;
  linkUp = true;
  kept: Uint8Array | null = null;
  readonly peers = new Map<string, Peer<D>>();
  readonly joined = new Set<string>();
  readonly hostErrors: Error[] = [];
  readonly clientErrors: Error[] = [];
  sentDown = 0;
  refusedDown = 0;
  private readonly tasks: Task[] = [];
  private seq = 0;
  private readonly hostSends: number[] = [];
  private readonly frames: number;
  private readonly bytes: number;
  private readonly inFrames: number;
  private readonly inMax: number;

  constructor(
    readonly def: WorldDef<D>,
    private readonly options: NetOptions<D> = {},
  ) {
    this.random = rng(options.seed ?? 1);
    this.frames = options.frames ?? 60;
    this.bytes = options.bytes ?? 4096;
    this.inFrames = options.inFrames ?? 30;
    this.inMax = options.inMax ?? 128;
    this.startHost(false);
  }

  at(when: number, run: () => void): Task {
    const task: Task = { at: when, seq: this.seq++, run, live: true };
    let i = this.tasks.length;
    while (i > 0) {
      const prev = this.tasks[i - 1];
      if (!prev || prev.at < when || (prev.at === when && prev.seq < task.seq)) break;
      i--;
    }
    this.tasks.splice(i, 0, task);
    return task;
  }

  pending(): number {
    let n = 0;
    for (const t of this.tasks) if (t.live) n++;
    return n;
  }

  private hostPort(): HostPort {
    return {
      now: () => this.t,
      send: (data, to) => {
        if (!this.hostUp || !this.linkUp) return false;
        while (this.hostSends.length && (this.hostSends[0] ?? 0) <= this.t - 1000) this.hostSends.shift();
        if (data.length > this.bytes || this.hostSends.length >= this.frames) {
          this.refusedDown++;
          return false;
        }
        this.hostSends.push(this.t);
        this.sentDown++;
        const list = to ? to.map((sid) => this.peers.get(sid)).filter((p): p is Peer<D> => p !== undefined) : [...this.peers.values()];
        for (const p of list) this.down(p, data.slice());
        return true;
      },
      keep: (data) => {
        if (this.hostUp && this.linkUp) this.kept = data.slice();
      },
      kept: () => this.kept,
      limits: () => ({ frames: this.frames, bytes: this.bytes }),
      strict: this.options.strict === true,
      wait: (ms, run) => {
        const task = this.at(this.t + ms, run);
        return () => {
          task.live = false;
        };
      },
    };
  }

  private delay(f: Required<Fault>): number {
    return f.lag / 2 + this.random() * f.jitter;
  }

  private down(p: Peer<D>, data: Uint8Array): void {
    if (p.gone || p.cut) return;
    const f = p.fault;
    if (f.lossDown > 0 && this.random() < f.lossDown) return;
    let when = this.t + this.delay(f);
    if (!(f.reorder > 0 && this.random() < f.reorder)) {
      when = Math.max(p.downAt, when);
      p.downAt = when;
    }
    this.at(when, () => {
      if (!p.gone) p.world.receive(data);
    });
    if (f.dupe > 0 && this.random() < f.dupe) this.at(when, () => {
      if (!p.gone) p.world.receive(data.slice());
    });
  }

  private clientPort(p: { sid: string; peer: Peer<D> | null }): ClientPort {
    return {
      now: () => this.t,
      me: () => p.sid,
      limits: () => ({ frames: this.inFrames, bytes: this.inMax }),
      send: (data) => {
        const peer = p.peer;
        if (!peer || peer.gone) return false;
        while (peer.upTimes.length && (peer.upTimes[0] ?? 0) <= this.t - 1000) peer.upTimes.shift();
        if (data.length === 0 || data.length > this.inMax || peer.upTimes.length >= this.inFrames) return false;
        peer.upTimes.push(this.t);
        if (peer.cut) return true;
        const f = peer.fault;
        if (f.lossUp > 0 && this.random() < f.lossUp) return true;
        let when = this.t + this.delay(f);
        if (!(f.reorder > 0 && this.random() < f.reorder)) {
          when = Math.max(peer.upAt, when);
          peer.upAt = when;
        }
        const copy = data.slice();
        const deliver = (): void => {
          if (!this.hostUp || !this.linkUp || peer.gone || peer.cut) return;
          this.host?.receive(peer.sid, copy);
        };
        this.at(when, deliver);
        if (f.dupe > 0 && this.random() < f.dupe) this.at(when, deliver);
        return true;
      },
    };
  }

  add(sid: string, fault: Fault = {}, def: WorldDef<D> = this.def): Peer<D> {
    const box: { sid: string; peer: Peer<D> | null } = { sid, peer: null };
    const world = joinWorld(def, this.clientPort(box));
    world.on("error", (e) => this.clientErrors.push(e));
    const peer: Peer<D> = { sid, world, fault: { ...NO_FAULT, ...fault }, cut: false, frozen: false, frameMs: 16, nextFrame: this.t, downAt: 0, upAt: 0, upTimes: [], gone: false };
    box.peer = peer;
    this.peers.set(sid, peer);
    if (!this.hostUp || !this.linkUp) world.link(false);
    if (this.hostUp && this.linkUp) this.tell(sid);
    return peer;
  }

  remove(sid: string): void {
    const p = this.peers.get(sid);
    if (!p) return;
    p.gone = true;
    p.world.dispose();
    this.peers.delete(sid);
    if (this.hostUp && this.linkUp) this.untell(sid);
  }

  private tell(sid: string): void {
    const host = this.host;
    if (!host || this.joined.has(sid)) return;
    this.joined.add(sid);
    host.join(sid);
    this.options.join?.(host, sid);
  }

  private untell(sid: string): void {
    const host = this.host;
    if (!host || !this.joined.delete(sid)) return;
    this.options.leave?.(host, sid);
    host.leave(sid);
  }

  peer(sid: string): Peer<D> {
    const p = this.peers.get(sid);
    if (!p) throw new Error(`no peer ${sid}`);
    return p;
  }

  setFault(sid: string, fault: Fault): void {
    const p = this.peer(sid);
    p.fault = { ...NO_FAULT, ...fault };
  }

  cut(sid: string, ms: number, reconnect = true): void {
    const p = this.peer(sid);
    p.cut = true;
    this.at(this.t + ms, () => {
      p.cut = false;
      if (reconnect && !p.gone && this.hostUp && this.linkUp) p.world.link(true);
    });
  }

  background(sid: string, ms: number, throttle = 0): void {
    const p = this.peer(sid);
    p.world.input.release();
    p.frozen = true;
    const saved = p.frameMs;
    if (throttle > 0) {
      p.frozen = false;
      p.frameMs = throttle;
    }
    this.at(this.t + ms, () => {
      p.frozen = false;
      p.frameMs = saved;
      p.nextFrame = this.t;
    });
  }

  private startHost(withKept: boolean, def: WorldDef<D> = this.def): void {
    if (!withKept) this.kept = null;
    this.joined.clear();
    const host = hostWorld(def, this.hostPort());
    host.on("error", (e) => this.hostErrors.push(e));
    this.host = host;
    this.options.setup?.(host);
  }

  crash(): void {
    this.host?.dispose();
    this.host = null;
    this.hostUp = false;
    for (const p of this.peers.values()) p.world.link(false);
  }

  revive(withKept = true, def: WorldDef<D> = this.def): void {
    this.hostUp = true;
    this.startHost(withKept, def);
    if (!this.linkUp) return;
    for (const p of this.peers.values()) this.tell(p.sid);
    for (const p of this.peers.values()) p.world.link(true);
  }

  linkDown(): void {
    this.linkUp = false;
    for (const p of this.peers.values()) p.world.link(false);
  }

  linkBack(): void {
    this.linkUp = true;
    if (!this.hostUp) return;
    for (const sid of [...this.joined]) if (!this.peers.has(sid)) this.untell(sid);
    for (const p of this.peers.values()) this.tell(p.sid);
    for (const p of this.peers.values()) p.world.link(true);
  }

  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let next = end;
      const task = this.tasks[0];
      if (task && task.at < next) next = task.at;
      for (const p of this.peers.values()) if (!p.frozen && p.nextFrame < next) next = p.nextFrame;
      if (next >= end && !(task && task.at <= end)) {
        this.t = end;
        for (const p of [...this.peers.values()]) this.frame(p);
        return;
      }
      this.t = Math.max(this.t, next);
      const first = this.tasks[0];
      if (first && first.at <= this.t) {
        this.tasks.shift();
        if (first.live) first.run();
        continue;
      }
      for (const p of [...this.peers.values()]) this.frame(p);
    }
  }

  private frame(p: Peer<D>): void {
    if (p.frozen || p.gone || p.nextFrame > this.t) return;
    p.nextFrame = this.t + p.frameMs;
    p.world.update(this.t);
  }
}
