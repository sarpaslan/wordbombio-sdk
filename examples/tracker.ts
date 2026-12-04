import { modeName, WordBomb, type BotEmbed, type PodiumEntry, type Room } from "@wordbombio/sdk";

interface Tally {
  name: string;
  words: number;
  longest: string;
}

const games = new Map<string, Map<string, Tally>>();

function summary(room: Room, podium: PodiumEntry[], matchId: string | null): BotEmbed {
  const tallies = [...(games.get(room.id)?.values() ?? [])].sort((a, b) => b.words - a.words);
  const longest = tallies.reduce<Tally | null>((best, t) => (!best || t.longest.length > best.longest.length ? t : best), null);
  return {
    title: "Game over",
    description: podium.slice(0, 3).map((p) => `${p.place}. ${p.name}`).join("\n") || "nobody placed",
    fields: [
      { name: "Most words", value: tallies.slice(0, 3).map((t) => `${t.name}: ${t.words}`).join("\n") || "none", inline: true },
      { name: "Longest word", value: longest?.longest ? `${longest.longest} by ${longest.name}` : "none", inline: true },
    ],
    footer: { text: `${modeName(room.mode)}, ${room.language}${matchId ? `, match ${matchId}` : ""}` },
  };
}

const bot = await WordBomb.connect({ acceptFriends: true });

bot.command({ name: "stats", description: "Recent games of a player", options: [{ name: "player", description: "Who to look up", type: "player", required: true }] }, async (cmd) => {
  const target = cmd.player("player")?.id ?? cmd.string("player");
  if (!target) {
    await cmd.reply({ text: "pick a registered player", ephemeral: true });
    return;
  }
  try {
    const [profile, page] = await Promise.all([bot.users.get(target), bot.matches.list(target, { limit: 10 })]);
    const wins = page.matches.filter((m) => m.won).length;
    const words = page.matches.reduce((sum, m) => sum + (m.stats?.words ?? 0), 0);
    const bestWpm = Math.max(0, ...page.matches.map((m) => m.stats?.wpm ?? 0));
    await cmd.reply({
      embed: {
        title: `${profile.name}, last ${page.matches.length} games`,
        fields: [
          { name: "Wins", value: String(wins), inline: true },
          { name: "Words a game", value: page.matches.length ? (words / page.matches.length).toFixed(1) : "0", inline: true },
          { name: "Best WPM", value: String(bestWpm), inline: true },
        ],
      },
    });
  } catch (e) {
    await cmd.reply({ text: `couldn't load their games: ${e instanceof Error ? e.message : String(e)}`, ephemeral: true });
  }
});

bot.on("game.start", ({ room }) => games.set(room.id, new Map()));

bot.on("game.solve", ({ room, player, word }) => {
  const tally = games.get(room.id);
  if (!player || !tally) return;
  const t = tally.get(player.sessionId) ?? { name: player.name, words: 0, longest: "" };
  t.words++;
  if (word.length > t.longest.length) t.longest = word;
  tally.set(player.sessionId, t);
});

bot.on("game.end", ({ room, podium, matchId }) => {
  room.post({ embed: summary(room, podium, matchId) }).catch((e: Error) => console.log(`${room.id}: summary not posted: ${e.message}`));
  games.delete(room.id);
});

bot.on("invite.received", (invite) => {
  if (!invite.roomId) return;
  bot.rooms.join(invite.roomId, { spectate: true }).catch((e: Error) => console.log(`could not join ${invite.roomId}: ${e.message}`));
});

bot.on("room.closed", ({ room }) => games.delete(room.id));

const code = process.argv[2];
if (code) await bot.rooms.join(code, { spectate: true });
console.log(`logged in as ${bot.me.name}, spectating; invite me to more rooms and I'll watch those too`);
