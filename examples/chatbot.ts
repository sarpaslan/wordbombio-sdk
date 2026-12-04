import { WordBomb, type BotEmbed } from "@wordbombio/sdk";

interface Poll {
  question: string;
  by: string;
  votes: Map<string, "yes" | "no">;
  closed: boolean;
}

const polls = new Map<string, Poll>();

function pollEmbed(poll: Poll): BotEmbed {
  let yes = 0;
  for (const vote of poll.votes.values()) if (vote === "yes") yes++;
  return {
    title: poll.question,
    fields: [
      { name: "Yes", value: String(yes), inline: true },
      { name: "No", value: String(poll.votes.size - yes), inline: true },
    ],
    footer: { text: poll.closed ? "poll closed" : "vote with the buttons, the asker closes it" },
    components: [
      {
        components: [
          { style: 3, label: "Yes", custom_id: "yes", disabled: poll.closed },
          { style: 4, label: "No", custom_id: "no", disabled: poll.closed },
          { style: 2, label: "Close", custom_id: "close", disabled: poll.closed },
        ],
      },
    ],
  };
}

const bot = await WordBomb.connect({ acceptFriends: true, followInvites: true });

bot.command({ name: "help", description: "What I can do" }, (cmd) =>
  cmd.reply({
    ephemeral: true,
    embed: { title: `${bot.me.name} commands`, fields: bot.commands.all.map((c) => ({ name: `/${c.name}`, value: c.description })) },
  }),
);

bot.command({ name: "roll", description: "Roll a die", options: [{ name: "sides", description: "How many sides, 6 if you leave it out", type: "number" }] }, (cmd) => {
  const sides = Math.min(Math.max(Math.round(cmd.number("sides") ?? 6), 2), 1000);
  return cmd.reply(`${cmd.user.name} rolled ${1 + Math.floor(Math.random() * sides)} (d${sides})`);
});

bot.command({ name: "hug", description: "Send someone a hug", options: [{ name: "who", description: "Who gets it", type: "player", required: true }] }, (cmd) => {
  const who = cmd.player("who")?.name ?? cmd.string("who");
  return who ? cmd.reply(`${cmd.user.name} hugs ${who}`) : cmd.reply({ text: "who should I hug?", ephemeral: true });
});

bot.command({ name: "poll", description: "Ask the room a yes or no question", options: [{ name: "question", description: "The question", type: "message", required: true }] }, async (cmd) => {
  if (!cmd.room) {
    await cmd.reply("polls need a room, run /poll in one I'm in");
    return;
  }
  const poll: Poll = { question: cmd.string("question") ?? "?", by: cmd.user.id, votes: new Map(), closed: false };
  polls.set(await cmd.reply({ embed: pollEmbed(poll) }), poll);
  if (polls.size > 100) {
    const oldest = polls.keys().next();
    if (!oldest.done) polls.delete(oldest.value);
  }
});

bot.on("button", async (btn) => {
  const poll = polls.get(btn.messageId);
  if (!poll || poll.closed) {
    await btn.reply({ text: "that poll is over", ephemeral: true });
    return;
  }
  if (btn.customId === "close") {
    if (btn.user.id !== poll.by) {
      await btn.reply({ text: "only the asker can close it", ephemeral: true });
      return;
    }
    poll.closed = true;
    polls.delete(btn.messageId);
  } else if (btn.customId === "yes" || btn.customId === "no") {
    poll.votes.set(btn.user.id, btn.customId);
  }
  await btn.update({ embed: pollEmbed(poll) });
});

await bot.commands.flush();
console.log(`logged in as ${bot.me.name}, commands v${bot.commands.version}`);

const code = process.argv[2];
if (code) await bot.rooms.join(code, { spectate: true });
else await bot.rooms.create();
console.log("try /help, /roll, /hug and /poll in room chat, or /roll in a DM");
