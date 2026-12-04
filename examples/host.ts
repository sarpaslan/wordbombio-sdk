import { WordBomb } from "@wordbombio/sdk";

const MIN_PLAYERS = 2;
const BREAK_MS = 15000;

const bot = await WordBomb.connect({ typing: { speed: 260, jitter: 0.2 }, autoplay: true });
const room = await bot.rooms.create({ mode: 0, hearts: 2, maxPlayers: 8 });
room.setTitle(`${bot.me.name}'s table`);
console.log(`hosting room ${room.id}`);

const humans = () => room.players.filter((p) => !p.isBot && !p.isGuest && !p.spectating).length;

function maybeStart(): void {
  if (room.isOpen && room.isHost && !room.started && humans() >= MIN_PLAYERS) room.start();
}

bot.command({ name: "go", description: "Start the game now in my room" }, async (cmd) => {
  if (cmd.room?.id !== room.id) {
    await cmd.reply(`this works in my room, ${room.id}`);
    return;
  }
  if (room.started) {
    await cmd.reply({ text: "a game is already running", ephemeral: true });
    return;
  }
  room.start();
  await cmd.reply(`${cmd.user.name} started the game`);
});

room.on("room.player.joined", ({ player }) => {
  if (player.isBot) return;
  room.say(`welcome ${player.name}! the game starts once ${MIN_PLAYERS} players are here, or anyone runs /go`);
  maybeStart();
});

room.on("game.countdown", ({ seconds }) => room.say(`starting in ${Math.round(seconds)}s, good luck`));

room.on("game.end", ({ podium, matchId }) => {
  const winner = podium[0];
  room.say(winner ? `${winner.name} wins! next game in ${BREAK_MS / 1000}s` : "no winner this time");
  if (matchId) console.log(`saved as match ${matchId}`);
  setTimeout(maybeStart, BREAK_MS);
});

room.on("room.host", ({ player }) => {
  if (!player.isMe) console.log(`${player.name} is the host now, I can't start games anymore`);
});

room.on("room.closed", ({ reason }) => {
  console.log(`room closed (${reason})`);
  void bot.close().then(() => process.exit(0));
});
