import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { WordBomb, type BotEmbed } from "@wordbombio/sdk";

const SAVE = "./hyphen-champion.json";

interface Champion {
  name: string;
  count: number;
  longest: string;
}

const records = new Map<string, Champion>(existsSync(SAVE) ? Object.entries(JSON.parse(await readFile(SAVE, "utf8")) as { [id: string]: Champion }) : []);
const thisGame = new Map<string, Map<string, number>>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function save(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    writeFile(SAVE, JSON.stringify(Object.fromEntries(records))).catch((e: Error) => console.error(`save failed: ${e.message}`));
  }, 5000);
}

function board(): BotEmbed {
  const top = [...records.values()].sort((a, b) => b.count - a.count).slice(0, 10);
  return {
    title: "Hyphen champions",
    description: top.map((r, i) => `${i + 1}. ${r.name}: ${r.count}`).join("\n") || "nobody has played a hyphenated word yet",
  };
}

const bot = await WordBomb.connect();
if (!bot.capabilities.events) {
  console.error(`${bot.me.name} has Events off. Turn them on with the Events toggle on its Settings page in the Applications tab`);
  await bot.close();
  process.exit(1);
}

bot.command(
  { name: "hyphens", description: "Hyphenated word counts", options: [{ name: "player", description: "Whose count, the top 10 if you leave it out", type: "player" }] },
  async (cmd) => {
    const who = cmd.player("player");
    if (!who) {
      await cmd.reply({ embed: board() });
      return;
    }
    const r = records.get(who.id);
    await cmd.reply(r ? `${r.name}: ${r.count} hyphenated words, longest ${r.longest}` : `${who.name} hasn't played a hyphenated word yet`);
  },
);

bot.on("capabilities", ({ events }) => {
  if (!events) console.log("Events are off, so no rooms are watched until they're turned on again");
});

bot.on("room.joined", ({ room }) => console.log(`${room.watched ? "watching" : "sitting in"} ${room.id}`));

bot.on("room.closed", ({ room }) => thisGame.delete(room.id));

bot.on("game.solve", ({ room, player, word }) => {
  if (!player || player.isGuest || !word.includes("-")) return;
  const r = records.get(player.id) ?? { name: player.name, count: 0, longest: "" };
  r.name = player.name;
  r.count++;
  if (word.length > r.longest.length) r.longest = word;
  records.set(player.id, r);
  const game = thisGame.get(room.id) ?? new Map<string, number>();
  game.set(player.id, (game.get(player.id) ?? 0) + 1);
  thisGame.set(room.id, game);
  save();
});

bot.on("game.end", ({ room }) => {
  const game = thisGame.get(room.id);
  thisGame.delete(room.id);
  if (!game?.size) return;
  const [id, count] = [...game.entries()].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  const r = records.get(id);
  if (!r) return;
  room
    .post({ embed: { title: `${r.name} is this game's hyphen champion`, description: `${count} hyphenated words this game, ${r.count} in all. Longest: ${r.longest}` } })
    .catch((e: Error) => console.log(`${room.id}: not posted: ${e.message}`));
});

console.log(`logged in as ${bot.me.name}, ${records.size} players on record`);
