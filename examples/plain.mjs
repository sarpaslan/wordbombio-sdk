import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ autoplay: true, acceptFriends: true, followInvites: true });

bot.command({ name: "hello", description: "Say hello" }, (cmd) => cmd.reply(`hello ${cmd.user.name}!`));

bot.on("game.end", ({ room, myPlace }) => {
  if (!room.watched) console.log(`${room.id}: game over, I placed ${myPlace ?? "-"}`);
});

if (bot.capabilities.seat) {
  const room = await bot.rooms.create();
  console.log(`${bot.me.name} is hosting ${room.id}`);
} else {
  console.log(`${bot.me.name} is online, turn Bot on to sit in rooms`);
}
