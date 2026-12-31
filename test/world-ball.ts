import { createTestGame, type TestGame, type TestPlayer } from "../src/testing.js";
import type { ClientWorld, Ent, HostWorld, StepWorld, WorldDef, WorldEntity } from "../src/world/index.js";

const num = (v: unknown): number => (typeof v === "number" ? v : 0);

export const REACH = 0.9;

export function fly(me: Ent, dt: number): void {
  let vx = num(me.vx);
  let vy = num(me.vy) - 20 * dt;
  me.x = num(me.x) + vx * dt;
  me.y = num(me.y) + vy * dt;
  if (me.y <= 0) {
    me.y = 0;
    vy = vy < -1.5 ? -vy * 0.6 : 0;
    vx = Math.abs(vx) < 0.4 ? 0 : vx * (vy === 0 ? 0.96 : 0.9);
  }
  if (Math.abs(me.x) > 20) {
    me.x = Math.sign(me.x) * 20;
    vx = -vx * 0.7;
  }
  me.vx = vx;
  me.vy = vy;
}

export function kick(me: Ent, w: StepWorld<unknown>, way: number, vx: number, vy: number): boolean {
  let hit = false;
  w.each("ball", (ball) => {
    if (Math.abs(ball.x - me.x) > REACH || ball.y - me.y > 2 || num(ball.vx) * way > 0 || !w.take(ball)) return;
    ball.vx = way * vx;
    ball.vy = vy;
    ball.by = me.id;
    w.cue("kick", ball);
    hit = true;
  });
  return hit;
}

export function field(over: Partial<WorldDef> = {}, ball: Record<string, unknown> = {}): WorldDef {
  return {
    axes: "xy",
    tick: 30,
    rate: 30,
    up: 30,
    input: { move: "axis", kick: "button", drop: "button" },
    cues: ["kick", "bounce"],
    kinds: {
      player: {
        fields: { way: "num" },
        step(me, input, w) {
          me.x += num(input.move) * 5 * w.dt;
          if (input.kick) kick(me, w, num(me.way), 7, 7);
          if (input.drop) w.each("ball", (b) => w.release(b));
        },
      },
      ball: {
        takes: true,
        fields: { vx: "num", vy: "num", by: "ref" },
        step(me, _input, w) {
          fly(me, w.dt);
        },
        tick(me, w) {
          fly(me, w.dt);
        },
        ...ball,
      },
    },
    ...over,
  };
}

export interface Seen {
  jump: number;
  back: number;
  x: number;
  y: number;
  has: boolean;
}

export interface Pitch {
  t: TestGame;
  world: HostWorld;
  ball: Ent;
  page(name: string): ClientWorld;
  sid(name: string): string;
  body(name: string): Ent;
  run(ms: number, each?: () => void): void;
  see(name: string): WorldEntity;
  watch(name: string): Seen;
  tap(name: string, key: string): void;
  restart(): void;
}

export function pitch(def: WorldDef, names: readonly (TestPlayer & { x: number; way: number })[], lag: number, jitter: number, ball: Record<string, number> = {}): Pitch {
  const out: { world?: HostWorld; ball?: Ent } = {};
  const bodies = new Map<string, Ent>();
  const t = createTestGame(
    (game) => {
      const world = game.world;
      if (!world) throw new Error("no world");
      out.world = world;
      out.ball = game.resumed ? world.all("ball")[0] : world.spawn("ball", { x: 0, y: 0, ...ball });
      for (const p of game.players.values()) {
        const at = names.find((n) => n.name === p.name);
        if (!at || at.spectating) continue;
        const body = game.resumed ? world.all("player").find((e) => e.owner === p.sid) : world.spawn("player", { owner: p.sid, x: at.x, way: at.way });
        if (body) bodies.set(p.name, body);
      }
    },
    { players: names, world: def },
  );
  const sids = new Map<string, string>();
  for (const p of t.game.players.values()) sids.set(p.name, p.sid);
  for (const sid of sids.values()) t.client(sid).lag(lag, jitter);
  const { world, ball: made } = out;
  if (!world || !made) throw new Error("no ball");
  const sid = (name: string): string => sids.get(name) ?? "";
  const watched: { name: string; s: Seen }[] = [];
  const self: Pitch = {
    t,
    world,
    ball: made,
    sid,
    page: (name) => self.t.client(sid(name)).world,
    body(name) {
      const e = bodies.get(name);
      if (!e) throw new Error(`no body ${name}`);
      return e;
    },
    see(name) {
      const e = self.page(name).get(self.ball.id);
      if (!e) throw new Error(`${name} sees no ball`);
      return e;
    },
    watch(name) {
      const s: Seen = { jump: 0, back: 0, x: 0, y: 0, has: false };
      watched.push({ name, s });
      return s;
    },
    tap(name, key) {
      self.page(name).input.set(key, true);
      self.run(50);
      self.page(name).input.set(key, false);
    },
    restart() {
      self.t = self.t.restart();
      const { world: next, ball: again } = out;
      if (!next || !again) throw new Error("the ball did not come back");
      self.world = next;
      self.ball = again;
    },
    run(ms, each) {
      for (let at = 0; at < ms; at += 16) {
        self.t.advance(16);
        each?.();
        for (const { name, s } of watched) {
          const e = self.page(name).get(self.ball.id);
          if (!e) continue;
          const d = Math.hypot(e.x - s.x, e.y - s.y);
          if (s.has) s.jump = Math.max(s.jump, d);
          s.has = true;
          s.x = e.x;
          s.y = e.y;
        }
      }
    },
  };
  return self;
}
