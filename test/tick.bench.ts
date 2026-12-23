import { AppLink } from "../src/link.js";
import { HostedGames, type HostedGame } from "../src/modes.js";
import { fakeSession } from "./fakes.js";

const LIMITS = { frames: 60, events: 60, bytes: 196_608, seatBytes: 65_536, seatFrames: 60, appFrames: 1_000, appBytes: 1_048_576, appEgress: 8_388_608, appSends: 6_000, rooms: 16, stateMax: 131_072, viewMax: 32_768, eventMax: 32_768, frameMax: 163_840, controlMax: 32_768, controlBytes: 262_144, checkMs: 2_000, logPatches: 64, logBytes: 16_384, targets: 64 };
const SEATED = 16;
const SPECTATORS = 5;
const WARMUP = 500;
const TICKS = 4000;
const RUNS = 7;

let clock = 1_000_000;
performance.now = () => clock - performance.timeOrigin;

const sent = { frames: 0, bytes: 0 };
let socket: BenchSocket | null = null;

class BenchSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;

  constructor() {
    socket = this;
  }

  send(raw: string): void {
    sent.frames++;
    sent.bytes += raw.length;
    if (!raw.startsWith("{")) return;
    const m = JSON.parse(raw) as { t: string; id?: number };
    if (m.t === "hello") queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ t: "re", id: m.id, ok: true, rooms: 0, limits: LIMITS, now: clock }) }));
  }

  close(): void {
    this.readyState = 3;
  }
}

Reflect.set(globalThis, "WebSocket", BenchSocket);

const settle = () => new Promise((resolve) => setImmediate(resolve));

interface State {
  clock: number;
  turn: string;
  scores: Record<string, number>;
  board: number[];
}

interface View {
  typed: string;
  hand: string[];
}

const link = new AppLink({ mark: () => 0, session: fakeSession(), failed: (e) => console.error(e) });
const games = new HostedGames({ link, failed: (e) => console.error(e), publish: async () => "f".repeat(32), watch: () => () => {} });
let game: HostedGame<State, View> | null = null;
games.define<State, View>({ client: "client" }, (g) => {
  game = g;
});
await settle();
socket!.readyState = 1;
socket!.onopen?.();
await settle();
await settle();

const players = Array.from({ length: SEATED + SPECTATORS }, (_, i) => ({ s: `s${i}`, u: `u${i}`, n: `Player ${i}`, l: i % 3 ? "en-US" : "fr-FR", sp: i >= SEATED ? 1 : 0 }));
socket!.onmessage?.({ data: JSON.stringify({ t: "open", k: "BENCH", locale: "en-US", started: true, match: 1, players }) });
const g = game as HostedGame<State, View> | null;
if (!g) throw new Error("the game didn't open");
g.state = { clock: 0, turn: "s0", scores: Object.fromEntries(players.map((p) => [p.s, 0])), board: Array.from({ length: 64 }, () => 0) };
for (const p of players) g.view(p.s, { typed: "", hand: ["A", "B", "C", "D", "E"] });

function step(i: number): void {
  clock += 100;
  g!.state.clock = clock;
  g!.state.turn = `s${i % SEATED}`;
  g!.state.scores[`s${i % SEATED}`] = i;
  g!.state.board[i % 64] = i;
  g!.state.board[(i * 7) % 64] = i + 1;
  for (let k = 0; k < 4; k++) g!.view(`s${(i + k) % SEATED}`).typed = `W${i}`.slice(0, 8);
  g!.emit("tick", { i });
  if (i % 3 === 0) g!.emit("hint", { word: "APPLE" }, { to: `s${i % SEATED}` });
}

function run(ticks: number): number {
  let spent = 0n;
  for (let i = 0; i < ticks; i++) {
    step(i);
    const at = process.hrtime.bigint();
    g!.flush();
    spent += process.hrtime.bigint() - at;
  }
  return Number(spent) / ticks / 1000;
}

run(WARMUP);
const results: number[] = [];
for (let r = 0; r < RUNS; r++) results.push(run(TICKS));
results.sort((a, b) => a - b);
const median = results[Math.floor(RUNS / 2)] ?? 0;
console.log(`HostedGame tick, ${SEATED} players and ${SPECTATORS} spectators: median ${median.toFixed(2)} us, best ${results[0]?.toFixed(2)} us, worst ${results[RUNS - 1]?.toFixed(2)} us over ${RUNS} runs of ${TICKS} ticks (${sent.frames} frames, ${(sent.bytes / 1e6).toFixed(1)} MB sent)`);
link.close();
