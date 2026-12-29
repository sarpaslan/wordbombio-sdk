import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { WordBomb } from "../src/index.js";

const KEY = "wbb_12345678901234567_abcdefghijklmnopqrstuvwxyz";
const ALICE = "123456789012345678";
const [scene = "", ms = ""] = process.argv.slice(2);
const told = (text: string) => process.stdout.write(`${text}\n`);

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (part) => (body += part));
  req.on("end", () => {
    if (req.url !== "/apps/me/scores") return void res.end(JSON.stringify(req.url === "/auth/bot" ? { token: "a.e30.b", user: {} } : {}));
    if (scene === "silent") return;
    const scores = (JSON.parse(body) as { scores: Array<{ value: number }> }).scores;
    setTimeout(() => {
      told(`scores ${scores.map((s) => s.value).join(",")}`);
      res.end(JSON.stringify({ results: scores.map(() => "saved") }));
    }, 150);
  });
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const bot = await WordBomb.connect({ key: KEY, realtime: false, target: { game: at, gameWs: at.replace("http", "ws"), social: at, player: at, ws2: at, modes: at } });
bot.on("error", (e) => told(`error ${e.message}`));
bot.stopWith(
  () => {
    told("save");
    return scene === "stuck" ? new Promise(() => {}) : undefined;
  },
  ms ? { ms: Number(ms) } : undefined,
);

bot["link"].on("closed", () => {
  told("games close");
  void bot.boards.submit("wins", ALICE, 3);
});
void bot.boards.submit("wins", ALICE, 1);
if (scene === "clean") await new Promise((done) => setTimeout(done, 250));
void bot.boards.submit("wins", ALICE, 2);
told("signal");
for (const signal of ["SIGINT", "SIGINT", "SIGTERM"] as const) {
  if (process.platform === "win32") process.emit(signal);
  else process.kill(process.pid, signal);
}
