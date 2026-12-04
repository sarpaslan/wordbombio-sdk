import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ typing: { speed: 300, jitter: 0.25, typos: 0.05 }, acceptFriends: true, followInvites: true });
console.log(`logged in as ${bot.me.name}`);

bot.on("room.player.joined", ({ room, player }) => {
  if (!room.watched && !player.isBot && !player.isGuest) room.say(`hi ${player.name}!`);
});

bot.on("game.turn", async (turn) => {
  if (!turn.masked) await turn.answer();
});

const code = process.argv[2];
const room = code ? await bot.rooms.join(code) : await bot.rooms.create();
console.log(`in room ${room.id}, invite me to more rooms or add me as a friend`);
