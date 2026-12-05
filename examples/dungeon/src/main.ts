import { WordBomb } from "@wordbombio/sdk";
import { MetaStore } from "./game/meta.js";
import { DungeonRoom } from "./room.js";
import { BankedWords } from "./words/banked.js";

const bot = await WordBomb.connect();
const words = new BankedWords(bot.words);
const meta = new MetaStore();

bot.mode({ kit: "dungeon" }, (game) => {
  console.log(`hosting dungeon in room ${game.key}`);
  new DungeonRoom(game, words, meta);
});

bot.on("error", (e) => console.error("[dungeon]", e));
console.log(`${bot.me.name} is ready to host dungeon rooms`);
