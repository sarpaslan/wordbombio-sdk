import { WordBomb, type BotEmbed } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ acceptFriends: true });

async function card(user: string): Promise<BotEmbed> {
  const [profile, matches, achievements, ranks, collection] = await Promise.all([
    bot.users.get(user),
    bot.matches.list(user, { limit: 5 }),
    bot.users.achievements(user),
    bot.users.rankHistory(user),
    bot.users.collection(user),
  ]);
  const clan = profile.clan ? await bot.clans.get(profile.clan.id).catch(() => null) : null;
  const wins = matches.matches.filter((m) => m.won).length;
  const today = ranks[0];
  const fields = [
    { name: "Experience", value: `${profile.exp} XP, ${profile.wins} wins`, inline: true },
    { name: "Last 5 games", value: `${wins} won, best ${Math.max(0, ...matches.matches.map((m) => m.stats?.wpm ?? 0))} WPM`, inline: true },
    { name: "Achievements", value: `${achievements.unlocked.length} of ${achievements.total}`, inline: true },
    { name: "Bombs owned", value: String(collection.bomb.owned.length), inline: true },
  ];
  if (today) fields.push({ name: "Ranked", value: `${today.tier} #${today.rank} on ${today.date}`, inline: true });
  if (clan) fields.push({ name: "Clan", value: `[${clan.tag}] ${clan.name}, ${clan.memberCount} members`, inline: true });
  return {
    title: profile.name,
    description: profile.about || undefined,
    thumbnail: profile.avatarUrl?.startsWith("https://wcdn.wordbomb.io/") ? { url: profile.avatarUrl } : undefined,
    fields,
    footer: { text: achievements.unlocked.slice(-3).map((a) => a.name).join(", ") || "no achievements yet" },
  };
}

bot.command({ name: "card", description: "A player's profile card", options: [{ name: "player", description: "Whose card, yours if you leave it out", type: "player" }] }, async (cmd) => {
  const target = cmd.player("player")?.id ?? cmd.string("player") ?? cmd.user.id;
  try {
    await cmd.reply({ embed: await card(target) });
  } catch (e) {
    await cmd.reply({ text: `couldn't build that card: ${e instanceof Error ? e.message : String(e)}`, ephemeral: true });
  }
});

console.log(`logged in as ${bot.me.name}, try /card in a room or a DM`);
