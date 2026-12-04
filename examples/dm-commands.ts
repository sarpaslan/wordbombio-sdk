import { WordBomb } from "@wordbombio/sdk";

const NOTES_MAX = 5;
const NOTE_MAX = 70;

const notes = new Map<string, string[]>();
const bot = await WordBomb.connect();

bot.command({ name: "note", description: "Save a note, or list yours", options: [{ name: "text", description: "What to save, leave out to list them", type: "message" }] }, (cmd) => {
  const mine = notes.get(cmd.user.id) ?? [];
  const text = cmd.string("text")?.trim();
  if (!text) return cmd.reply(mine.length ? mine.map((note, i) => `${i + 1}. ${note}`).join("\n") : "no notes yet, save one with /note something");
  if (text.length > NOTE_MAX) return cmd.reply(`keep notes under ${NOTE_MAX} characters`);
  notes.set(cmd.user.id, [...mine, text].slice(-NOTES_MAX));
  return cmd.reply(`saved, you have ${Math.min(mine.length + 1, NOTES_MAX)} notes`);
});

bot.command(
  {
    name: "remind",
    description: "I message you after a few minutes",
    options: [
      { name: "minutes", description: "1 to 120", type: "number", required: true },
      { name: "text", description: "What to remind you of", type: "message", required: true },
    ],
  },
  async (cmd) => {
    const dm = cmd.dm;
    const minutes = cmd.number("minutes");
    const text = cmd.string("text");
    if (!dm) {
      await cmd.reply({ text: "DM me /remind so I can message you back", ephemeral: true });
      return;
    }
    if (!minutes || minutes < 1 || minutes > 120 || !text) {
      await cmd.reply("try /remind 10 check the oven");
      return;
    }
    setTimeout(() => {
      dm.reply(`reminder: ${text}`).catch((e: Error) => console.log(`reminder for ${cmd.user.name} failed: ${e.message}`));
    }, minutes * 60000);
    await cmd.reply(`ok, in ${minutes} minutes`);
  },
);

bot.on("dm.message", (message) => {
  if (message.text) void message.reply("I know /note and /remind, type one to try it");
});

console.log(`logged in as ${bot.me.name}, DM me /note or /remind`);
