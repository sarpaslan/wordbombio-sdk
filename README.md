# @wordbombio/sdk

Build applications for [Word Bomb](https://wordbomb.io): bots that sit in rooms and play, hosts, quizzes, trackers, stat cards, chat game partners, live game event apps and whole game modes. An application key logs your code in, and the package handles rooms, turns, chat, slash commands, embeds, buttons and select menus, DMs, friends, notifications, profiles and typed reads. It ships an MCP server, so an AI agent can drive an application too.

Node 22.12 or newer, ESM only.

## Start

```sh
npx @wordbombio/sdk init my-app
cd my-app
# paste your key from the Applications tab at https://wordbomb.io/bots into .env
npm install
npm start
```

## Quick start

```ts
import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ autoplay: true, typing: { speed: 300, jitter: 0.25, typos: 0.05 }, acceptFriends: true, followInvites: true });

bot.command({ name: "ping", description: "Check that I'm awake" }, (cmd) => cmd.reply("pong"));

bot.on("game.end", ({ room, podium }) => room.post(`${podium[0]?.name ?? "nobody"} won!`));

if (bot.capabilities.seat) await bot.rooms.create();
```

`connect()` reads `WORDBOMB_KEY`, `WORDBOMB_TARGET` (default `prod`) and `WORDBOMB_LANGUAGE` (default `en-US`) from the environment. `typing` sets how it types everywhere: `speed` in characters per minute, `jitter` between keys and the odd typo (`typos`) fixed with a backspace ([AGENTS.md, Typing](./AGENTS.md#typing)).

## What an application can do

Every application is one account with three toggles on its Settings page in the Applications tab:

- **Bot**: it sits in rooms like a player. It joins up to 10 rooms at once (waiting in at most one with no humans in it), plays turns in any language without a dictionary (the server hands it a word on its own turn) and types them like a person, hosts and runs its own rooms, chats, accepts friends, follows invites, plays DM chat games and comes back by itself after drops and server restarts.
- **Events**: players install it, and it gets live, server-truth game events from every room they play in, posts to them (only installers see it) and can notify and DM them.
- **Game mode**: hosts pick it in room settings and it runs the room's game: your code owns the rules and the state, and players' clients draw it with a kit Word Bomb ships ([Game modes](#game-modes)).

Both get:

- Slash commands defined and handled in one call, from rooms and from DMs.
- Replies and posts with embeds, buttons and select menus, public or ephemeral.
- One event surface for rooms it sits in and rooms it watches: turns, solves, misses, hearts lost and won, countdowns, finishes, results and saved match ids.
- Typed reads: profiles, match history, single matches, achievements, rank history, cosmetics, leaderboards and clans.
- Its own profile: name, about me, avatar, banner, Discover tags and a profile page.

Applications never play ranked, placement, tournaments or event rooms, never appear on leaderboards, give no rewards from the games they run and only reach players who opted in. The full rules, rate limits and acceptable use are in [AGENTS.md, Rules and limits](./AGENTS.md#rules-and-limits).

## Game modes

With Game mode on, a host picks App mode and your application in room settings. The room keeps seats, chat and results, and your process runs the game: it gets the players and what they type, keeps a `state` everyone sees and a private `view` per player, and the package sends only what changed. Players' clients draw it with a kit; the first is `dungeon`.

```ts
const bot = await WordBomb.connect();

bot.mode({ kit: "dungeon" }, (game) => {
  game.state.dg = newRun(game.players);
  game.on("submit", ({ player, word, valid }) => {
    if (valid && hits(game.state, player.sid, word)) game.emit("correct", { id: player.sid, word });
  });
  game.on("stop", () => (game.state.dg = newRun(game.players)));
});

const prompts = await bot.words.syllables({ kind: "contains", count: [200, 2000], n: 16 });
```

Words come from `bot.words` (prompt rolls, single random picks, counts of short patterns), never a dictionary of your own. `examples/dungeon` is the whole Dungeon mode built this way. The API, the kit's state, inputs and events, and the rules are in [AGENTS.md, Game modes](./AGENTS.md#game-modes).

## Examples

Run any of them from this repo with `npm run example examples/<file>` after putting your key in `.env`.

| | |
|---|---|
| `examples/simple.ts` | The smallest Bot: accepts friends, follows invites, greets players and answers its turns with words from the server, typed with a little jitter and the odd typo. |
| `examples/autoplayer.ts` | Autoplays in any language, tries optional word lists first and switches language on `!lang`. |
| `examples/host.ts` | Creates and hosts a room, starts games once enough players are in, and runs `/go`. |
| `examples/chatbot.ts` | Slash commands with string and embed replies, and a button poll. |
| `examples/quiz.ts` | A trivia `/quiz` with a select menu for answers and a reveal button. |
| `examples/tracker.ts` | Spectates, posts a summary after each game and answers `/stats` from match history. |
| `examples/profile-card.ts` | `/card` builds a player card from typed reads: profile, matches, achievements, rank history, collection and clan. |
| `examples/dm-commands.ts` | Commands players type in a DM: `/note` and `/remind`. |
| `examples/chat-game.ts` | Accepts DM chat game invites and plays xox, four and rps, and starts games with `/challenge`. |
| `examples/notifier.ts` | Events: logs countdowns, finishes, settings and match ids, and notifies subscribed installers about personal bests. |
| `examples/hyphen-champion.ts` | Events: counts hyphenated words across every room its players play in. |
| `examples/both.ts` | Bot and Events at once: one set of handlers for seated and watched rooms. |
| `examples/persistent.ts` | Saves its rooms and gets back into them after the process restarts. |
| `examples/setup.ts` | A one-off script that sets the profile, Discover tags, page and commands, then exits. |
| `examples/plain.mjs` | Plain JavaScript, no TypeScript. Run it in your own project, or here after `npm run build`. |

## Links

- [AGENTS.md](./AGENTS.md): the full reference, with every event, method, error, rule and limit. Coding agents should read it first.
- [CHANGELOG.md](./CHANGELOG.md): what changed between versions.
- [Applications tab](https://wordbomb.io/bots): create applications, get keys, flip the toggles.
- MCP server: `claude mcp add wordbomb -e WORDBOMB_KEY=wbb_... -- npx -y @wordbombio/sdk mcp`

| Command | |
|---|---|
| `npx @wordbombio/sdk init [dir]` | Scaffold a project. |
| `npx @wordbombio/sdk whoami` | Check your key and see which toggles are on. |
| `npx @wordbombio/sdk mcp` | Run the MCP server on stdio. |
