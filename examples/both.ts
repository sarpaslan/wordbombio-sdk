import { WordBomb, type Room } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ acceptFriends: true, followInvites: true });
const { seat, events } = bot.capabilities;
console.log(`logged in as ${bot.me.name}: Bot ${seat ? "on" : "off"}, Events ${events ? "on" : "off"}`);

const words = new Map<string, number>();
const kind = (room: Room) => (room.watched ? "watched" : "seated");

bot.command({ name: "where", description: "How I see this room" }, (cmd) => {
  if (!cmd.room) return cmd.reply("we're in a DM");
  if (cmd.room.watched) return cmd.reply({ text: "I'm watching this room for you, only players who installed me see my messages here", ephemeral: true });
  return cmd.reply("I'm sitting in this room, everyone sees my messages");
});

bot.on("room.joined", ({ room }) => console.log(`${kind(room)} room ${room.id} opened`));

bot.on("room.closed", ({ room, reason }) => {
  words.delete(room.id);
  if (reason === "seated") console.log(`${room.id}: I sat down in a room I was watching, it continues as my seated room`);
  else console.log(`${kind(room)} room ${room.id} closed (${reason})`);
});

bot.on("game.start", ({ room }) => words.set(room.id, 0));

bot.on("game.solve", ({ room }) => words.set(room.id, (words.get(room.id) ?? 0) + 1));

bot.on("game.end", ({ room, podium }) => {
  const text = `${words.get(room.id) ?? 0} words were played this game, ${podium[0]?.name ?? "nobody"} won`;
  room.post(text).catch((e: Error) => console.log(`${room.id}: not posted: ${e.message}`));
});

bot.on("chat.message", (m) => {
  if (m.mentionsMe && !m.whisper) m.reply(`hi ${m.from?.name ?? "there"}, run /where to see how I'm here`);
});

if (seat) {
  const room = await bot.rooms.create();
  console.log(`sitting in ${room.id}; players who installed me bring me into their rooms as watched rooms`);
}
