import { createLane, hostWorld, joinWorld, type ClientWorld, type Ent, type FieldType, type HostPort, type HostWorld, type InputValue, type Lane, type WorldDef } from "../src/world/index.js";

export const MOVER: Record<string, FieldType> = { vx: "num", vz: "num", dash: "num" };

const fr = Math.fround;

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

export interface WalkOptions {
  speed?: number;
  dash?: boolean;
  b?: "y" | "z";
}

export function walk(me: Ent, move: InputValue | undefined, dt: number, options: WalkOptions = {}): void {
  const b = options.b ?? "z";
  const vb = `v${b}`;
  const speedMax = options.speed ?? 6.4;
  const stick = typeof move === "object" && move !== null;
  let ix = stick ? num(move.x) : 0;
  let iz = stick ? num(move.y) : 0;
  const input = Math.sqrt(ix * ix + iz * iz);
  if (input > 1) {
    ix = ix / input;
    iz = iz / input;
  }
  let vx = num(me.vx);
  let vz = num(me[vb]);
  const dashing0 = "dash" in me;
  let d = dashing0 ? num(me.dash) : 0;
  if (d > 0) d = d - 1;
  if (options.dash && dashing0 && d === 0 && input > 0) {
    const n = input > 1 ? 1 : input;
    vx = fr((ix / n) * 15);
    vz = fr((iz / n) * 15);
    d = 100;
  }
  if (!(d > 96)) {
    vx = fr(vx + ix * 46 * dt);
    vz = fr(vz + iz * 46 * dt);
    if (input === 0) {
      const drop = 14 * dt;
      const speed = Math.sqrt(vx * vx + vz * vz);
      if (speed <= drop) {
        vx = 0;
        vz = 0;
      } else {
        vx = fr(vx * ((speed - drop) / speed));
        vz = fr(vz * ((speed - drop) / speed));
      }
    }
    const speed = Math.sqrt(vx * vx + vz * vz);
    if (speed > speedMax) {
      vx = fr(vx * (speedMax / speed));
      vz = fr(vz * (speedMax / speed));
    }
  }
  me.x = fr(num(me.x) + vx * dt);
  me[b] = fr(num(me[b]) + vz * dt);
  if ("vx" in me) me.vx = vx;
  if (vb in me) me[vb] = vz;
  if (dashing0) me.dash = d;
}

export function slide(me: Ent, solids: readonly { x: number; z: number; r: number }[] | undefined, bounds?: { r: number }, r = 0.45): void {
  let x = num(me.x);
  let z = num(me.z);
  for (const s of solids ?? []) {
    const dx = x - s.x;
    const dz = z - s.z;
    const min = s.r + r;
    const dist = Math.sqrt(dx * dx + dz * dz);
    if (dist >= min || dist === 0) continue;
    x = fr(s.x + (dx / dist) * min);
    z = fr(s.z + (dz / dist) * min);
  }
  if (bounds) {
    const edge = Math.sqrt(x * x + z * z);
    const lim = bounds.r - r;
    if (edge > lim && edge > 0) {
      x = fr((x / edge) * lim);
      z = fr((z / edge) * lim);
    }
  }
  me.x = x;
  me.z = z;
}

export interface Rig<D> {
  lane: Lane;
  host: HostWorld<D>;
  clients: Map<string, ClientWorld<D>>;
  client(sid: string): ClientWorld<D>;
  add(player: RigPlayer, def?: WorldDef<D>): ClientWorld<D>;
  run(ms: number): void;
}

export interface RigPlayer {
  sid: string;
  lag?: number;
  jitter?: number;
}

export function rig<D>(def: WorldDef<D>, players: readonly RigPlayer[], seed = 7, setup?: (host: HostWorld<D>) => void, wrap?: (port: HostPort) => HostPort): Rig<D> {
  const lane = createLane({ seed });
  const hostBox: { world: HostWorld<D> | null } = { world: null };
  const inner = lane.host((sid, data) => hostBox.world?.receive(sid, data));
  const port = wrap ? wrap(inner) : inner;
  const host = hostWorld(def, port);
  hostBox.world = host;
  setup?.(host);
  const clients = new Map<string, ClientWorld<D>>();
  const add = (p: RigPlayer, own: WorldDef<D> = def): ClientWorld<D> => {
    const cp = lane.client(p.sid, { lag: p.lag ?? 0, jitter: p.jitter ?? 0 });
    const cw = joinWorld(own, cp);
    lane.attach(p.sid, (data) => cw.receive(data));
    host.join(p.sid);
    lane.frame((now) => cw.update(now));
    clients.set(p.sid, cw);
    return cw;
  };
  for (const p of players) add(p);
  return {
    lane,
    host,
    clients,
    add,
    client(sid) {
      const c = clients.get(sid);
      if (!c) throw new Error(`no client ${sid}`);
      return c;
    },
    run(ms) {
      lane.advance(ms, 16);
    },
  };
}

export interface WalkData {
  solids?: { x: number; z: number; r: number }[];
  bounds?: { r: number };
}

export const walker: WorldDef<WalkData> = {
  axes: "xz",
  tick: 30,
  input: { move: "stick", dash: "button" },
  cues: ["dash", "bump"],
  kinds: {
    runner: {
      own: { vx: "num", vz: "num", dash: "u8" },
      step(me, input, w) {
        const before = me.dash;
        walk(me, input.move, w.dt, { dash: input.dash === true });
        if (typeof before === "number" && typeof me.dash === "number" && me.dash > before) w.cue("dash");
        slide(me, w.data?.solids, w.data?.bounds);
      },
    },
    crate: {
      fields: { hp: "u8" },
      own: MOVER,
      step(me, input, w) {
        walk(me, input.move, w.dt);
      },
    },
  },
};

export function near(a: number, b: number, eps: number): boolean {
  return Math.abs(a - b) <= eps;
}

export const pusher: WorldDef<WalkData> = {
  axes: "xz",
  tick: 30,
  input: { move: "stick" },
  cues: ["push"],
  kinds: {
    runner: {
      own: MOVER,
      step(me, input, w) {
        walk(me, input.move, w.dt);
        for (const c of w.all("crate")) {
          const dx = c.x - me.x;
          const dz = c.z - me.z;
          const d2 = dx * dx + dz * dz;
          if (d2 >= 1 || d2 === 0) continue;
          const d = Math.sqrt(d2);
          c.x = me.x + dx / d;
          c.z = me.z + dz / d;
          w.cue("push");
        }
      },
    },
    crate: { fields: { hp: "u8" } },
  },
};
