import { WordBomb, type ChatGame, type Hand } from "@wordbombio/sdk";

const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];
const COLUMNS = [3, 2, 4, 1, 5, 0, 6];
const HANDS: Hand[] = ["rock", "paper", "scissors"];
const PLAYED = new Set(["xox", "four", "rps"]);

function finish(board: string, mark: string): number {
  for (const line of LINES) {
    const marks = line.filter((cell) => board[cell] === mark).length;
    const empty = line.find((cell) => board[cell] === ".");
    if (marks === 2 && empty !== undefined) return empty;
  }
  return -1;
}

function xoxMove(board: string, mine: string, theirs: string): number {
  const win = finish(board, mine);
  if (win >= 0) return win;
  const block = finish(board, theirs);
  if (block >= 0) return block;
  return [4, 0, 2, 6, 8, 1, 3, 5, 7].find((cell) => board[cell] === ".") ?? 0;
}

const bot = await WordBomb.connect({ acceptFriends: true });
const busy = new Set<string>();

async function play(game: ChatGame): Promise<void> {
  if (game.seat === -1 || busy.has(game.id)) return;
  if (game.over) {
    const theirs = game.rematchVotes[game.seat === 0 ? 1 : 0];
    if (theirs && !game.rematchVotes[game.seat]) game.rematch();
    return;
  }
  if (!game.myTurn) return;
  busy.add(game.id);
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const s = game.state;
    if (s.kind === "xox") await game.act({ cell: xoxMove(s.board, game.seat === 0 ? "x" : "o", game.seat === 0 ? "o" : "x") });
    else if (s.kind === "four") await game.act({ column: COLUMNS.find((column) => s.board[column] === ".") ?? 0 });
    else if (s.kind === "rps") await game.act({ hand: HANDS[Math.floor(Math.random() * 3)] ?? "rock" });
  } finally {
    busy.delete(game.id);
  }
}

bot.command({ name: "challenge", description: "Play xox with me in our DM" }, async (cmd) => {
  if (!cmd.dm) {
    await cmd.reply({ text: "DM me /challenge and I'll start a game there", ephemeral: true });
    return;
  }
  const game = await bot.chatGames.start(cmd.user, "xox");
  console.log(`started ${game.kind} with ${cmd.user.name}`);
});

bot.on("chatgame.invite", async (invite) => {
  if (!PLAYED.has(invite.game)) {
    await bot.dm.send(invite.from, `I only play xox, four and rps for now`).catch(() => {});
    return;
  }
  const game = await invite.join();
  console.log(`joined ${game.kind} with ${invite.from.name}, I'm seat ${game.seat}`);
  void play(game);
});

bot.on("chatgame.state", ({ game }) => {
  play(game).catch((e: Error) => console.log(`${game.id}: move failed: ${e.message}`));
});

bot.on("chatgame.closed", ({ game, reason }) => console.log(`${game.kind} ${game.id} closed (${reason})`));

console.log(`logged in as ${bot.me.name}, send me a chat game in a DM or DM me /challenge`);
