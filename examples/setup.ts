import { existsSync } from "node:fs";
import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ realtime: false });

await bot.profile.update({
  about: "I host rooms, run quizzes and keep score. Add me as a friend and invite me to your room.",
  tags: ["quiz", "host", "stats"],
  page: {
    sections: [
      { title: "What I do", text: "I host friendly rooms, ask trivia questions with /quiz and post a summary after every game." },
      { title: "Commands", text: "/quiz asks a question, /stats shows a player's recent games, /help lists everything." },
    ],
    source: "https://github.com/your-name/your-bot",
  },
});

const version = await bot.commands.set([
  { name: "help", description: "What I can do" },
  { name: "quiz", description: "Ask the room a trivia question" },
  { name: "stats", description: "Recent games of a player", options: [{ name: "player", description: "Who to look up", type: "player", required: true }] },
]);

if (existsSync("avatar.png")) console.log(`avatar set: ${await bot.avatar.upload("avatar.png")}`);

const profile = await bot.profile.get();
console.log(`${profile.name}: tags ${profile.tags.join(", ") || "none"}, ${profile.page?.sections.length ?? 0} page sections, commands v${version}`);
await bot.close();
