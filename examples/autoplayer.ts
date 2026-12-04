import { WordBomb, WordList, type GameRoom } from "@wordbombio/sdk";

const spec = process.env.WORDBOMB_WORDS;
const lists = spec ? await WordList.fromSpec(spec, process.env.WORDBOMB_LANGUAGE || "en-US") : [];
const speaks = lists.map((list) => list.language);

const bot = await WordBomb.connect({
  language: speaks[0],
  autoplay: { words: lists, typing: { speed: 350, jitter: 0.3, typos: 0.04 }, learn: true },
  acceptFriends: true,
  followInvites: true,
});
const source = lists.length ? `tries ${lists.map((l) => `${l.language} (${l.size} words)`).join(", ")} first, then asks the server` : "plays every language with words from the server";
console.log(`logged in as ${bot.me.name}, ${source}`);

function describe(room: GameRoom): string {
  const c = room.config;
  const language = c.multiLanguage ? `multi-language, I play ${room.myLanguage}` : c.language;
  return `${room.id}: mode ${c.mode}, ${language}, ${c.hearts} hearts, ${room.players.length} players`;
}

bot.on("room.ready", ({ room }) => {
  if (!room.watched) console.log(`joined ${describe(room)} (in ${bot.rooms.seated.length} rooms now)`);
});

bot.on("room.settings", ({ room }) => {
  if (!room.watched) console.log(`settings changed in ${describe(room)}`);
});

bot.on("room.language", ({ room, player }) => {
  if (player.isMe) console.log(`${room.id}: I play ${player.language} now`);
});

bot.on("chat.message", (m) => {
  const text = m.text.trim();
  if (text === "!lang") {
    m.reply(`I play ${m.room.myLanguage} here${speaks.length ? `, my word lists are ${speaks.join(", ")}` : ""}`);
    return;
  }
  if (!text.startsWith("!lang ")) return;
  const want = text.slice(6).trim();
  if (!m.room.multiLanguage) m.reply("this room isn't multi-language, the host picks the language");
  else if (m.room.started) m.reply("I can switch after this game");
  else void m.room.setLanguage(want).then((ok) => m.reply(ok ? `switched to ${want}` : `couldn't switch to ${want}`));
});

bot.on("game.miss", ({ room, word, reason, mine }) => {
  if (mine) console.log(`${room.id}: missed ${word} (${reason})`);
});

bot.on("game.end", ({ room, myPlace }) => {
  if (!room.watched) console.log(`${room.id}: game over, placed ${myPlace ?? "-"}`);
});

bot.on("room.closed", ({ room, reason }) => console.log(`${room.id}: left (${reason})`));

const code = process.argv[2];
if (code) await bot.rooms.join(code);
else await bot.rooms.create({ mode: 0, multiLanguage: speaks.length > 1, language: speaks[0] });
console.log("waiting for friends and invites; every invite joins another room");
