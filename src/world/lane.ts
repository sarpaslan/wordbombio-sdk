import type { ClientPort, HostPort } from "./types.js";

export interface LaneOptions {
  seed?: number;
  frames?: number;
  bytes?: number;
  inFrames?: number;
  inMax?: number;
}

export interface LaneLink {
  lag?: number;
  jitter?: number;
}

export interface LaneStats {
  down: number;
  downBytes: number;
  up: number;
  upBytes: number;
  refusedDown: number;
  refusedUp: number;
}

interface Timer {
  at: number;
  seq: number;
  run: () => void;
  live: boolean;
}

interface Peer {
  sid: string;
  link: Required<LaneLink>;
  receive: ((data: Uint8Array) => void) | null;
  downAt: number;
  upAt: number;
  upFrames: number[];
  downFrames: number[];
  drop: number;
  stats: LaneStats;
}

export interface Lane {
  now(): number;
  advance(ms: number, frameMs?: number): void;
  host(receive: (sid: string, data: Uint8Array) => void): HostPort;
  client(sid: string, link?: LaneLink): ClientPort;
  attach(sid: string, receive: (data: Uint8Array) => void): void;
  link(sid: string, link: LaneLink): void;
  frame(fn: (now: number) => void): () => void;
  drop(sid: string, frames: number): void;
  pending(): number;
  readonly stats: LaneStats;
  peer(sid: string): LaneStats;
  kept: Uint8Array | null;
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

function emptyStats(): LaneStats {
  return { down: 0, downBytes: 0, up: 0, upBytes: 0, refusedDown: 0, refusedUp: 0 };
}

export function createLane(options: LaneOptions = {}): Lane {
  const random = rng(options.seed ?? 1);
  const frames = options.frames ?? 60;
  const bytes = options.bytes ?? 4096;
  const inFrames = options.inFrames ?? 30;
  const inMax = options.inMax ?? 128;
  let clock = 0;
  let seq = 0;
  const timers: Timer[] = [];
  const peers = new Map<string, Peer>();
  const frameFns = new Set<(now: number) => void>();
  const stats = emptyStats();
  const hostFrames: number[] = [];
  let hostReceive: ((sid: string, data: Uint8Array) => void) | null = null;

  const at = (when: number, run: () => void): Timer => {
    const t: Timer = { at: when, seq: seq++, run, live: true };
    let i = timers.length;
    while (i > 0) {
      const prev = timers[i - 1];
      if (!prev || prev.at < when || (prev.at === when && prev.seq < t.seq)) break;
      i--;
    }
    timers.splice(i, 0, t);
    return t;
  };

  const delay = (link: Required<LaneLink>): number => link.lag / 2 + random() * link.jitter;

  const peerOf = (sid: string): Peer => {
    let p = peers.get(sid);
    if (!p) {
      p = { sid, link: { lag: 0, jitter: 0 }, receive: null, downAt: 0, upAt: 0, upFrames: [], downFrames: [], drop: 0, stats: emptyStats() };
      peers.set(sid, p);
    }
    return p;
  };

  const runUntil = (until: number): void => {
    for (;;) {
      const t = timers[0];
      if (!t || t.at > until) break;
      timers.shift();
      if (!t.live) continue;
      clock = Math.max(clock, t.at);
      t.run();
    }
    clock = until;
  };

  const deliverDown = (p: Peer, data: Uint8Array): void => {
    if (p.drop > 0) {
      p.drop--;
      return;
    }
    const when = Math.max(p.downAt, clock + delay(p.link));
    p.downAt = when;
    const copy = data.slice();
    at(when, () => p.receive?.(copy));
  };

  const lane: Lane = {
    kept: null,
    stats,
    now: () => clock,
    advance(ms: number, frameMs = 16) {
      const end = clock + ms;
      while (clock < end) {
        const next = Math.min(end, clock + frameMs);
        runUntil(next);
        for (const fn of [...frameFns]) fn(clock);
      }
    },
    host(receive) {
      hostReceive = receive;
      return {
        now: () => clock,
        send(data, to) {
          const list = to ? to.map((sid) => peers.get(sid)).filter((p): p is Peer => p !== undefined) : [...peers.values()];
          const counts = to ? list.map((p) => p.downFrames) : [hostFrames];
          for (const sent of counts) while (sent.length && (sent[0] ?? 0) <= clock - 1000) sent.shift();
          if (data.length > bytes || counts.some((sent) => sent.length >= frames)) {
            stats.refusedDown++;
            return false;
          }
          for (const sent of counts) sent.push(clock);
          for (const p of list) {
            stats.down++;
            stats.downBytes += data.length;
            p.stats.down++;
            p.stats.downBytes += data.length;
            deliverDown(p, data);
          }
          return true;
        },
        keep(data) {
          lane.kept = data.slice();
        },
        kept: () => lane.kept,
        limits: () => ({ frames, bytes }),
        wait(ms, run) {
          const t = at(clock + ms, run);
          return () => {
            t.live = false;
          };
        },
      };
    },
    client(sid, link) {
      const p = peerOf(sid);
      if (link) lane.link(sid, link);
      return {
        now: () => clock,
        me: () => sid,
        limits: () => ({ frames: inFrames, bytes: inMax }),
        send(data) {
          while (p.upFrames.length && (p.upFrames[0] ?? 0) <= clock - 1000) p.upFrames.shift();
          if (data.length > inMax || data.length === 0 || p.upFrames.length >= inFrames) {
            stats.refusedUp++;
            p.stats.refusedUp++;
            return false;
          }
          p.upFrames.push(clock);
          stats.up++;
          stats.upBytes += data.length;
          p.stats.up++;
          p.stats.upBytes += data.length;
          const when = Math.max(p.upAt, clock + delay(p.link));
          p.upAt = when;
          const copy = data.slice();
          at(when, () => hostReceive?.(sid, copy));
          return true;
        },
      };
    },
    attach(sid, receive) {
      peerOf(sid).receive = receive;
    },
    link(sid, link) {
      const p = peerOf(sid);
      p.link = { lag: link.lag ?? p.link.lag, jitter: link.jitter ?? p.link.jitter };
    },
    frame(fn) {
      frameFns.add(fn);
      return () => {
        frameFns.delete(fn);
      };
    },
    drop(sid, n) {
      peerOf(sid).drop += n;
    },
    pending() {
      let n = 0;
      for (const t of timers) if (t.live) n++;
      return n;
    },
    peer(sid) {
      return peerOf(sid).stats;
    },
  };
  return lane;
}
