import { WordBomb, WordBombError } from "@wordbombio/sdk";

const subscribed = new Set<string>();
const best = new Map<string, number>();
const thisGame = new Map<string, Map<string, number>>();

const bot = await WordBomb.connect();
if (!bot.capabilities.events) console.log("Events are off: no rooms are watched and notify throws EVENTS_OFF until the owner turns them on");

bot.command(
  { name: "pb", description: "Get a notification when you beat your most words in a game", options: [{ name: "turn", description: "on or off", type: "choice", choices: ["on", "off"], required: true }] },
  async (cmd) => {
    const on = cmd.string("turn") === "on";
    if (on) subscribed.add(cmd.user.id);
    else subscribed.delete(cmd.user.id);
    await cmd.reply({ text: on ? "I'll notify you after a game where you beat your best" : "no more personal best notifications", ephemeral: true });
  },
);

bot.on("room.joined", ({ room }) => console.log(`${room.id}: ${room.watched ? "watching" : "seated"}`));

bot.on("room.settings", ({ room }) => console.log(`${room.id}: settings changed, now mode ${room.mode} in ${room.language}`));

bot.on("game.countdown", ({ room, seconds }) => console.log(`${room.id}: game starts in ${seconds}s`));

bot.on("game.start", ({ room, playing }) => {
  thisGame.set(room.id, new Map());
  console.log(`${room.id}: game started with ${playing} players`);
});

bot.on("game.solve", ({ room, player }) => {
  const counts = thisGame.get(room.id);
  if (player && counts) counts.set(player.id, (counts.get(player.id) ?? 0) + 1);
});

bot.on("game.finished", ({ room, player, place }) => console.log(`${room.id}: ${player?.name ?? "someone"} finished in place ${place}`));

bot.on("game.end", async ({ room, podium, matchId }) => {
  console.log(`${room.id}: game over, won by ${podium.map((p) => p.name).join(", ") || "nobody"}${matchId ? `, match ${matchId}` : ""}`);
  const counts = thisGame.get(room.id);
  thisGame.delete(room.id);
  for (const [userId, words] of counts ?? []) {
    if (words <= (best.get(userId) ?? 0)) continue;
    best.set(userId, words);
    if (!subscribed.has(userId)) continue;
    try {
      await bot.notify(userId, `New personal best: ${words} words in one game${matchId ? ` (match ${matchId})` : ""}`);
    } catch (e) {
      if (e instanceof WordBombError && (e.code === "RATE_LIMITED" || e.code === "FORBIDDEN")) continue;
      throw e;
    }
  }
});

bot.on("room.closed", ({ room, reason }) => {
  thisGame.delete(room.id);
  console.log(`${room.id}: closed (${reason})`);
});

console.log(`logged in as ${bot.me.name}, players who installed me can run /pb on`);
