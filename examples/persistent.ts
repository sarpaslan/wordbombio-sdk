import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { WordBomb } from "@wordbombio/sdk";

const SAVE = "./rooms.json";
const KEEP_ON = new Set(["restart", "disconnected"]);

const saved: string[] = existsSync(SAVE) ? (JSON.parse(await readFile(SAVE, "utf8")) as string[]) : [];
const bot = await WordBomb.connect({ autoplay: true, acceptFriends: true, followInvites: true });
let stopping = false;
let writing = Promise.resolve();

function persist(): void {
  if (stopping) return;
  const ids = bot.rooms.seated.filter((room) => room.isOpen).map((room) => room.id);
  writing = writing.then(() => writeFile(SAVE, JSON.stringify(ids))).catch((e: Error) => console.error(`could not save rooms: ${e.message}`));
}

bot.on("room.joined", ({ room }) => {
  if (room.watched) return;
  console.log(`in ${room.id}`);
  persist();
});

bot.on("room.closed", ({ room, reason }) => {
  if (room.watched) return;
  console.log(`${room.id} closed (${reason})`);
  if (!KEEP_ON.has(reason)) persist();
});

for (const id of saved) {
  await bot.rooms.join(id).catch((e: Error) => console.log(`could not get back into ${id}: ${e.message}`));
}
persist();
console.log(`logged in as ${bot.me.name}, back in ${bot.rooms.seated.length} of ${saved.length} saved rooms`);

process.on("SIGINT", () => {
  stopping = true;
  void writing.then(() => bot.close()).then(() => process.exit(0));
});
