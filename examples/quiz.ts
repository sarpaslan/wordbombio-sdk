import { WordBomb, type BotEmbed } from "@wordbombio/sdk";

interface Question {
  text: string;
  options: string[];
  answer: string;
}

interface Round {
  question: Question;
  by: string;
  picks: Map<string, string>;
  revealed: boolean;
}

const QUESTIONS: Question[] = [
  { text: "Which planet is called the red planet?", options: ["Venus", "Mars", "Jupiter", "Saturn"], answer: "Mars" },
  { text: "How many legs does a spider have?", options: ["Six", "Eight", "Ten", "Twelve"], answer: "Eight" },
  { text: "Which ocean is the largest?", options: ["Atlantic", "Indian", "Arctic", "Pacific"], answer: "Pacific" },
  { text: "What do bees make?", options: ["Milk", "Silk", "Honey", "Wax only"], answer: "Honey" },
  { text: "Which is the longest river in Africa?", options: ["Nile", "Congo", "Niger", "Zambezi"], answer: "Nile" },
];

const rounds = new Map<string, Round>();

function quizEmbed(round: Round): BotEmbed {
  const { question, picks, revealed } = round;
  const right = [...picks.values()].filter((pick) => pick === question.answer).length;
  return {
    title: question.text,
    description: revealed ? `The answer is **${question.answer}**. ${right} of ${picks.size} got it right.` : `${picks.size} answered so far. Pick from the menu, you can change your mind until it's revealed.`,
    components: [
      { components: [{ type: 3, custom_id: "answer", placeholder: "Your answer", options: question.options.map((o) => ({ label: o, value: o })), disabled: revealed }] },
      { components: [{ style: 1, label: "Reveal", custom_id: "reveal", disabled: revealed }] },
    ],
  };
}

const bot = await WordBomb.connect({ acceptFriends: true, followInvites: true });

bot.command({ name: "quiz", description: "Ask the room a trivia question" }, async (cmd) => {
  if (!cmd.room) {
    await cmd.reply("quizzes need a room, run /quiz in one I'm in");
    return;
  }
  const question = QUESTIONS[Math.floor(Math.random() * QUESTIONS.length)] ?? QUESTIONS[0]!;
  const round: Round = { question, by: cmd.user.id, picks: new Map(), revealed: false };
  rounds.set(await cmd.reply({ embed: quizEmbed(round) }), round);
  if (rounds.size > 50) {
    const oldest = rounds.keys().next();
    if (!oldest.done) rounds.delete(oldest.value);
  }
});

bot.on("button", async (btn) => {
  const round = rounds.get(btn.messageId);
  if (!round || round.revealed) {
    await btn.reply({ text: "that quiz is over", ephemeral: true });
    return;
  }
  if (btn.customId === "answer" && btn.value) {
    round.picks.set(btn.user.id, btn.value);
    await btn.update({ embed: quizEmbed(round) });
    return;
  }
  if (btn.customId === "reveal") {
    if (btn.user.id !== round.by) {
      await btn.reply({ text: "only the player who asked can reveal it", ephemeral: true });
      return;
    }
    round.revealed = true;
    await btn.update({ embed: quizEmbed(round) });
  }
});

const code = process.argv[2];
if (code) await bot.rooms.join(code, { spectate: true });
console.log(`logged in as ${bot.me.name}, run /quiz in a room I'm in`);
