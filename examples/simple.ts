import { WordBomb } from "../src/index.js";

const key = process.env.WORDBOMB_BOT_KEY;
const target = process.env.WORDBOMB_TARGET === "local" ? "local" : "prod";
if (!key) {
  console.error("set WORDBOMB_BOT_KEY, then: npm run example:simple [room code]");
  process.exit(1);
}

const words = ["BOMB", "WORD", "HELLO", "WORLD", "GAME", "PLAY", "LETTER", "SIMPLE", "FRIEND", "QUICK"];

const bot = await WordBomb.connect({ key, target });
console.log(`logged in as ${bot.me.name}`);

bot.on("friend.request", (request) => void request.accept());

bot.on("invite.received", (invite) => {
  if (invite.roomId) invite.join().catch((e: Error) => console.log(`could not join ${invite.roomId}: ${e.message}`));
});

bot.on("room.player.joined", ({ room, player }) => {
  if (!player.isMe) room.say(`hi ${player.name}!`);
});

bot.on("game.turn", async (turn) => {
  if (turn.masked) return;
  const word = words.find((w) => turn.matches(w));
  if (word) await turn.play(word, { cpm: 300 });
});

bot.on("error", (e) => console.error(e.message));

const roomId = process.argv[2];
const room = roomId ? await bot.rooms.join(roomId) : await bot.rooms.create({ private: false });
console.log(`in room ${room.id}, invite me to more rooms or add me as a friend`);
