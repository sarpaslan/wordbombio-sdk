import { handheld } from "./guess.js";

export interface PaceOptions {
  tier?: number;
  scale?: number;
  pixels?: readonly number[];
  sharp?: readonly number[];
  least?: number;
  slow?: number;
  tired?: number;
  climb?: number;
  phone?: boolean;
  fast?: boolean;
  idle?: () => number;
}

export interface Pace {
  readonly tier: number;
  readonly wants: number;
  readonly scale: number;
  readonly ratio: number;
  readonly ms: number;
  readonly lock: number;
  readonly quiet: boolean;
  skip(now: number): boolean;
  frame(now: number): boolean;
  size(width: number, height: number): [number, number];
  grade(tier: number, settle?: number): void;
  rest(ms: number): void;
  wake(): void;
}

const { max, min, round, sqrt } = Math;
const BEAT = 1000 / 60;
const SLOW = 20;
const PIXELS = [620_000, 1_250_000, 2_500_000];
const SHARP = [1.5, 1.6, 2];
const FRAMES = 40;
const FEW = 8;
const QUICK = 5;
const MOST = 0.6;
const SPAN = 1300;
const AWAY = 1500;
const LOCK_MOST = 56;
const FASTER = 0.74;
const ENDED = 0.85;
const LONGER = 1.2;
const TRUSTED = 60_000;
const HELPED = 0.82;
const CLEARLY = 0.75;
const BARELY = 0.92;
const LOOKS = 3;
const PROBES = 3;
const BETWEEN = 4;
const RAISE = 0.08;
const CALM = 6500;
const EASED = 10_000;
const RELAX = 60_000;
const PAUSE = 30_000;
const BAR = 300_000;
const SETTLE = 4000;
const START = 2500;
const FULL = 9.2;
const HALF = 26.8;
const IDLE = 45_000;
const WOKEN = 300;
const LOWER = 1;
const HIGHER = 2;
const BACK = 3;
const UNDO = 4;
const STIRS = ["pointerdown", "pointermove", "pointerup", "keydown", "wheel", "input"];

let stirs = 0;
let listening = false;

const stir = (): void => void stirs++;

function listen(): void {
  if (listening) return;
  listening = true;
  for (const name of STIRS) addEventListener(name, stir, { capture: true, passive: true });
}

const pick = (list: readonly number[], i: number): number => list[min(i, list.length - 1)] ?? Infinity;

export function createPace(options: PaceOptions = {}): Pace {
  const { scale: first = 1, tier: high = 1, pixels = PIXELS, sharp = SHARP, least = 0.5, slow = SLOW, tired = 28, climb = 60_000, fast = false, idle = () => IDLE } = options;
  const phone = options.phone ?? handheld();
  const most = max(1, first);
  const patience = first > least ? 3 : 1;
  const even = max(slow, SLOW);
  const gaps = new Float32Array(FRAMES);
  const box: [number, number] = [1, 1];
  const last = { asked: -Infinity, drawn: -Infinity, tuned: -Infinity, touched: 0, quiet: 0, span: 0 };
  let tier = high;
  let wants = high;
  let why = 0;
  let scale = first;
  let top = first;
  let prior = first;
  let roof = most;
  let cap = 0;
  let raised = false;
  let ratio = 1;
  let n = 0;
  let ms = 0;
  let mid = 0;
  let mean = 0;
  let wait = START;
  let lock = 0;
  let proof = Infinity;
  let slowest = 0;
  let proven = 0;
  let spent = 0;
  let swift = 0;
  let doubt = false;
  let probes = 0;
  let hold = 0;
  let missed = false;
  let able = false;
  let heard = -1;
  let half = false;
  let down = false;
  let was = 0;
  let misses = 0;
  let floor = 0;
  let late = 0;
  let calm = 0;
  let pause = PAUSE;
  let again = 0;
  let relax = RELAX;
  let from = -1;
  let start = 0;
  let looks = 0;
  let total = 0;
  let tried = false;
  let rise = climb;
  let barred = 0;
  let bar = BAR;

  if (phone) listen();

  const line = (limit: number): number => (lock ? (limit * lock) / BEAT : limit);
  const good = (): number => line(lock ? even : slow);
  const over = (): number => min(lock * ENDED, even);

  function clear(): void {
    n = probes = last.span = 0;
    doubt = missed = false;
  }

  function skip(now: number): boolean {
    const gap = now - last.asked;
    last.asked = now;
    able = true;
    if (probes) {
      if (missed) {
        missed = false;
        proof = min(proof, gap);
        slowest = max(slowest, gap);
        probes--;
        hold = BETWEEN;
      } else if (--hold < 0) return (missed = true);
    }
    if (!phone) return false;
    if (heard !== stirs) {
      heard = stirs;
      last.touched = now;
    }
    half = now - last.touched > idle();
    if (now - last.drawn < (half ? HALF : fast ? 0 : FULL)) return true;
    last.drawn = now;
    return false;
  }

  function frame(now: number): boolean {
    const gap = now - last.tuned;
    const skips = able;
    last.tuned = now;
    able = false;
    if (half) wait = max(wait, WOKEN);
    if (wait) {
      last.quiet = max(last.quiet, now + wait);
      wait = 0;
    }
    if (now < last.quiet || gap > AWAY) {
      clear();
      return false;
    }
    if (doubt) {
      if (probes) {
        if (!skips) clear();
        return false;
      }
      doubt = false;
      proven = now;
      spent = ms;
      if (slowest < over()) lock = 0;
      if (proof < ms * FASTER) return lower(now);
      lock = ms;
      swift = proof;
      return misses > 0 && giveUp(now);
    }
    gaps[n++] = gap;
    last.span += gap;
    return (n === FRAMES || (n >= FEW && last.span >= SPAN)) && close(now, skips);
  }

  function close(now: number, skips: boolean): boolean {
    const length = last.span;
    gaps.fill(Infinity, n);
    gaps.sort();
    ms = gaps[Math.floor(n * MOST)] ?? 0;
    mid = gaps[n >> 1] ?? 0;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += min(gaps[i] ?? 0, ms * 2);
    mean = sum / n;
    n = last.span = 0;
    const quick = gaps[QUICK] ?? 0;
    if (lock && (quick < swift * ENDED || ms < over())) lock = 0;
    const fine = ms <= good();
    if (from >= 0 && !why && judge(now)) return false;
    if (down) {
      const share = weigh(was);
      if (!share) return false;
      down = false;
      if (share <= HELPED) misses = 0;
      else {
        misses++;
        proof = Infinity;
        if (fine) return giveUp(now);
      }
    }
    if (fine) return ease(now, length);
    if (++late < 2) return false;
    const seen = now - proven < TRUSTED && ms < spent * LONGER ? min(quick, proof) : quick;
    if (ms >= LOCK_MOST || seen < ms * FASTER) return lower(now);
    if (!skips) return false;
    doubt = true;
    proof = quick;
    slowest = 0;
    probes = PROBES;
    hold = BETWEEN;
    return false;
  }

  function weigh(before: number): number {
    total += mean;
    mean = total / ++looks;
    const share = mean / before;
    return share > CLEARLY && share < BARELY && looks < LOOKS ? 0 : share;
  }

  function judge(now: number): boolean {
    const share = weigh(start);
    if (!share) return true;
    if (share <= HELPED) {
      from = -1;
      return false;
    }
    if (tier > 0) settleFor(tier - 1, LOWER);
    else {
      settleFor(from, BACK);
      from = -1;
      again = now + pause;
      barred = now + bar;
      bar *= 4;
    }
    return true;
  }

  function settleFor(next: number, reason: number): void {
    wants = next;
    why = next === tier ? 0 : reason;
  }

  function ease(now: number, length: number): boolean {
    floor = misses = 0;
    proof = Infinity;
    if (ms >= good() * 0.9) {
      calm = 0;
      return false;
    }
    calm += length;
    if (calm > CALM) {
      late = 0;
      raised = false;
    }
    if (calm > RELAX) {
      pause = PAUSE;
      again = 0;
      if (scale > most - 0.01) cap = 0;
    }
    if (calm > relax) roof = most;
    if (wants < tier && calm > EASED) settleFor(tier, 0);
    const limit = lock ? min(roof, max(first, scale)) : roof;
    if (scale < limit - 0.01) {
      if (calm < CALM) return false;
      prior = scale;
      scale = scale + RAISE < limit - 0.01 ? scale + RAISE : limit;
      calm = 0;
      return (raised = true);
    }
    if (calm > rise) {
      tried = false;
      if (tier < high && now >= barred && scale >= first - 0.01) settleFor(tier + 1, HIGHER);
    }
    return false;
  }

  function lower(now: number): boolean {
    if (why === HIGHER) settleFor(tier, 0);
    if (tried) {
      if (++looks < 2) return false;
      tried = false;
      rise *= 3;
      settleFor(tier - 1, UNDO);
      return false;
    }
    if (misses) return scale > least ? step(least) : giveUp(now);
    calm = 0;
    if (raised) {
      raised = false;
      relax = prior > cap + 0.01 ? RELAX : relax * 2;
      cap = roof = scale = prior;
      return true;
    }
    if (now < again) return false;
    if (scale <= least) {
      if (++floor >= patience) tire(now);
      return false;
    }
    top = scale;
    was = mean;
    const next = scale * max(0.76, min(0.94, sqrt(line(16) / ms)));
    return step(next < least + 0.06 ? least : next);
  }

  function step(next: number): boolean {
    total = looks = 0;
    down = true;
    scale = next;
    return true;
  }

  function giveUp(now: number): boolean {
    again = now + pause;
    pause *= 4;
    if (scale <= least) tire(now);
    return restore();
  }

  function restore(): boolean {
    const moved = scale !== top;
    scale = top;
    misses = 0;
    return moved;
  }

  function tire(now: number): void {
    if (mid <= line(tired) || tier === 0 || now < barred) return;
    floor = 0;
    if (from < 0 && why !== LOWER) start = mean;
    settleFor(tier - 1, LOWER);
  }

  function size(width: number, height: number): [number, number] {
    ratio = min(devicePixelRatio || 1, pick(sharp, tier), sqrt(pick(pixels, tier) / max(1, width * height))) * scale;
    box[0] = max(1, round(width * ratio));
    box[1] = max(1, round(height * ratio));
    return box;
  }

  function grade(next: number, settle = SETTLE): void {
    const reason = next === wants ? why : 0;
    if (reason !== LOWER) from = -1;
    else if (from < 0) from = min(high, tier);
    if (!reason) {
      scale = top = first;
      pause = PAUSE;
      barred = 0;
      bar = BAR;
      rise = climb;
    } else if (down || misses) scale = top;
    if (reason !== BACK) again = 0;
    tried = reason === HIGHER;
    tier = wants = next;
    why = 0;
    roof = most;
    relax = RELAX;
    cap = calm = misses = floor = late = looks = total = last.quiet = 0;
    down = raised = false;
    proof = Infinity;
    wait = settle;
    clear();
  }

  return {
    skip,
    frame,
    size,
    grade,
    rest: (time) => void (wait = max(wait, time)),
    wake: stir,
    get tier() {
      return tier;
    },
    get wants() {
      return wants;
    },
    get scale() {
      return scale;
    },
    get ratio() {
      return ratio;
    },
    get ms() {
      return ms;
    },
    get lock() {
      return lock;
    },
    get quiet() {
      return half;
    },
  };
}
