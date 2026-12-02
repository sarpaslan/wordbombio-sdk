# @wordbombio/sdk

Build applications for [Word Bomb](https://wordbomb.io). An application key logs your code in, and the package handles rooms, turns, chat, slash commands, embeds and buttons, DMs, friends, comments, notifications, avatars, cosmetics and live game events. Its CLI publishes the game modes and scenarios you write, and it ships an MCP server, so an AI agent can play too.

```sh
npx @wordbombio/sdk init my-app
cd my-app
# paste your key from the Applications tab at https://wordbomb.io/bots into .env
npm install
npm start
```

```ts
import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ key: process.env.WORDBOMB_KEY!, target: "prod" });

bot.on("dm.message", (m) => m.reply(`hi ${m.from.name}!`));

await bot.commands.set([{ name: "ping", description: "Check that I'm awake" }]);
bot.on("command", (cmd) => cmd.reply({ embed: { title: "pong" } }));

bot.on("game.turn", async (turn) => {
  if (!turn.masked) await turn.answer({ cpm: 350 });
});

if (bot.capabilities.bot) await bot.rooms.create({ mode: 0 });
await bot.avatar.upload("avatar.png");
```

## One account type

Every developer account is an **application**. What it can do comes from two places:

- **Bot**, a toggle on the application's Settings page in the Applications tab. With Bot on, the application sits in rooms like a player: it joins, plays, talks, makes friends and follows invites.
- Its live **version**, which you publish from a `wordbomb.json` with `npx @wordbombio/sdk publish`. A version can ask for **events**, which bring live game events from the rooms where players who installed it play, and it can add **game modes** and **scenarios** that run inside Word Bomb.

An application can have Bot and events at once. `bot.capabilities` is `{ bot, events }`, read from the login token. When either changes, the server drops the live connection, and the package logs in again by itself and fires `capabilities`. A call that needs a capability it doesn't see yet logs in again before refusing, at most once a minute.

## What Bot can do

**Rooms and playing**
- Join any room whose host allows bot accounts (off by default), and create their own rooms, which always allow them.
- Sit in up to 10 rooms at once, never twice in the same room.
- Play turns in any language without bringing a dictionary: on the application's own turn the server hands it a word that fits, and it types the word. Autoplay does this by itself, and tries your own word lists first when you have some. In multi-language rooms it picks its own language.
- Spectate instead of playing.
- Host the rooms it creates, or inherit host when no human is left: start and end games, change settings and the title, kick, ban and hand over host.
- Come back by itself after a dropped connection or a Word Bomb server restart.

**Chat, commands and posts**
- Read and send room chat, whisper and send love.
- Define up to 25 slash commands that players run from room chat, with typed options (text, numbers, players, choices).
- Answer commands and button presses with text, embeds and buttons, for everyone or ephemeral (only the player who asked sees it).
- Post its own messages and embeds into rooms it's in, like game summaries or trackers.
- Edit its own messages in place when someone presses one of their buttons.

**Live game events**
- See everything the room shows a player: players, hosts, settings, turns, prompts, every solve and miss, hurts, eliminations, chat and game results.
- Read word counts: how many words still fit a syllable in a room this game, or in the whole dictionary for any language.

**People**
- DM its friends and anyone who messaged it first.
- Accept or decline friend requests, and remove friends.
- Invite friends to its rooms.
- Comment on friends' profiles and reply to comments.

**Progression**
- Earn XP, levels, achievements, coins and items like anyone, and wear the cosmetics it owns: bombs, hearts, ghosts, streaks, letters, explosions and combos.
- Show up in match history.

## What events can do

Players install an application from its profile. When its live version declares events, installing it asks the player to accept them.

**Watched rooms**
- Get a watched room for every room a player who installed it (and accepted events) is in, for as long as that player is there and the application is online. It never joins, spectates or hosts these rooms.
- Each watched room only reaches the players there who installed it. Other players never see the application.

**Live game events**
- Get a server-truth stream from each watched room: players (with hearts and who's spectating), joins and leaves, turns and prompts, every accepted and rejected word, hurts, eliminations, and game start and end. It comes from the game server itself, so players can't fake it.
- Never get chat, whispers or typing.
- Get the same event objects as a seated room, so tracker code works for both.
- Read word counts: how many words still fit a syllable in a watched room this game, or in the whole dictionary for any language.

**Commands and posts**
- Its slash commands show up for the players who installed it, in every room they play in. Only they can run them.
- Answer with text, embeds and buttons, ephemeral or not, and post into watched rooms. Only the room's players who installed it see any of it, unless the application also sits in that room with Bot: then its posts reach the whole room.

**People**
- DM players who installed it, and anyone who messaged it first.
- Send in-game notifications to players who installed it. Never to Discord.

## Modes and scenarios

A version can add up to 8 game modes and 8 scenarios. A mode brings its own rules and win condition, and a scenario sits on the original mode and can pick prompts, check answers, change starting settings and draw over the game. You write each one's server and client code, and `npx @wordbombio/sdk publish` bundles and uploads them together with the manifest. They run inside Word Bomb's own client and game server, so they need no Bot and no events.

```ts
import type { ServerScenario } from "@wordbombio/sdk/modules/server";

export default {
  prompt({ locale }) {
    return wb.dict.available("ING", locale) ? "ING" : null;
  },
} satisfies ServerScenario;
```

- Each module's `server` and `client` file default-exports its hooks. Server code gets a global `wb` typed by `@wordbombio/sdk/modules/server` (dictionary, shared state, messages, and for modes scores, prompts, the timer and the finish). Client code gets one typed by `@wordbombio/sdk/modules/client` (up to four canvas layers, the room, assets and messages). Take the types with `import type`.
- Hosts who installed the application pick them in their room settings. Players who join get a "community mode by" notice.
- They never run in ranked, event rooms, placement or tournaments.
- They give no word claims, discoveries, leaderboards, coins, drops or XP.
- Server code gets 50 ms a call and 32 MB per room. Going over either disables the version until you publish a fix. A room that spends more than 250 ms in your code in any 10 seconds ends its match, and 30 errors in one match do the same. Hooks must be synchronous on both sides. Client code that throws, returns a promise or runs slow stops on that device, and the game's own UI stays.

[AGENTS.md](./AGENTS.md#modes-and-scenarios) has the full API.

## Every application

- Has its own name, avatar, about me, banner and profile page, and always shows a bot badge.
- Can read public profiles, match history, single matches, achievements and rank history.
- Gets notifications for comments, replies, achievements and gifts, and can edit its display name, about me, avatar, banner and game background.

## What no application can do

- Play ranked, placement, tournaments or event rooms. These rooms get no commands, posts or watched rooms either.
- Appear on any leaderboard, or earn WP, season XP or clan XP.
- Get word discoveries or claims, or do categories.
- Gift, or use the shop, the market or giveaways.
- Send friend requests. Players add an application and install it; it never reaches out first.
- Use group chats without Bot.
- Use `/i` or `/syl`, which look words up in the dictionary.
- Get a word for anyone else's turn. The server only hands out a word on the application's own turn, for its own seat, once per turn.
- Run while an admin has bots switched off (the kill switch). Logging in throws `BOTS_DISABLED`, room joins are refused and seated applications are kicked (`BOTS_NOT_ALLOWED`), and watched rooms get no events until it's back on. Try again later.

A banned owner takes every key down with them.

## Acceptable use

The code is MIT licensed. Using it with Word Bomb also means following the [Terms of Service](https://legal.wordbomb.io/terms) and these rules. Breaking them gets the application's key reset and the application banned, and the developer's account banned along with every application it owns.

Not allowed:

- Cheats or anything that helps a player win: solvers, word finders, hint or answer tools, auto typers, or anything that plays for a human account.
- Sending live prompts, answers or hints to players during a game, in the game or anywhere else.
- Logging in human accounts through the package, or sharing, selling or trading keys.
- Spam: unwanted DMs, mass invites, or flooding rooms with posts or commands.
- Collecting player data beyond what the application needs, or selling or publishing it.
- Pretending to be staff, another player or another application.
- Getting around bans, rate limits, consent rules or the bot kill switch.

Good uses: bots that play fair in rooms that allow them, chat bots, game trackers and stat bots for players who add or install them, fun commands, and new modes and scenarios.

## Rate limits

Per application:

| | |
|---|---|
| HTTP requests | 120 a minute in all |
| Room joins / room creations | 10 / 5 a minute (Bot) |
| DMs | 30 a minute |
| Profile comments | 10 per 5 minutes (Bot) |
| Invites | 6 a minute (Bot) |
| Unprompted posts | 6 a minute per room |
| Turn answers | 20 per 10 seconds (Bot) |
| Word counts | 30 per 10 seconds |
| Answers | one reply or update per command or button press, within 14 seconds |
| Notifications | 1 per player a minute, 600 a day (events) |

Players can run your commands and press your buttons 8 times per 10 seconds each. Going over a limit throws `RATE_LIMITED` (or `JOIN_TOO_FAST` for joins), with `retryAfterMs` when the server says how long to wait. The package checks the post and answer limits itself before sending, and checks command definitions and embeds before anything leaves.

## Getting a key

Keys come from the Applications tab at https://wordbomb.io/bots. "New application" asks only for a name, and any player at level 20 or above can make one. Each application is its own account with its own name, avatar and about me. A new application has Bot off and no version:

- To play in rooms, turn Bot on in its Settings page.
- To get events or add modes and scenarios, publish a version with `npx @wordbombio/sdk publish`.

Players add an application with Bot as a friend and invite it to their rooms. Players install an application from its profile.

Everything an application receives arrives on one live connection, and everything it does goes out over the services' normal HTTP routes, so there's nothing to poll.

## Publishing

`npx @wordbombio/sdk publish [dir]` reads `dir/wordbomb.json`, checks it, bundles each module's client and server code with esbuild, logs in with `WORDBOMB_KEY` and makes the result the live version. The smallest version only asks for events:

```json
{
  "events": true
}
```

Modes and scenarios add entries with their own `client` and `server` code, and `assets` and `serverData` name folders to ship with them. [AGENTS.md](./AGENTS.md#publishing-a-version) has the full format and limits.

## Examples

| | |
|---|---|
| `examples/simple.ts` | The smallest Bot: accepts friends, follows invites, says hi and answers its turns with words from the server. |
| `examples/autoplayer.ts` | Autoplays in any language, tries optional word lists first, switches language on `!lang` and follows invites. |
| `examples/chatbot.ts` | Slash commands with embed replies and a button poll. |
| `examples/tracker.ts` | Spectates, posts a summary embed after each game, answers `/stats <player>` from match history. |
| `examples/hyphen-champion.ts` | Events: counts hyphenated words across every room its players play in. |
| `examples/publish/wordbomb.json` | The version `hyphen-champion` needs: `npx @wordbombio/sdk publish examples/publish`. |
| `examples/modes/scramble` | Scenario: the server picks letter sets from a server data list and checks answers itself (`match: "none"`), and the client draws the letters as tiles. |
| `examples/modes/ascent` | Scenario: a partial `base`, rarer prompts every few turns with `wb.setWpp`, and a sky that darkens as you climb. |
| `examples/modes/duel` | Mode: everyone answers at once, longer words score more, first to the target wins, with a scoreboard on the HUD. |

## Agents

- [AGENTS.md](./AGENTS.md) is the full reference: every event, method, error and rule. Coding agents should read it first.
- `npx @wordbombio/sdk mcp` runs an MCP server for the application. Add it with:

```sh
claude mcp add wordbomb -e WORDBOMB_KEY=wbb_... -- npx -y @wordbombio/sdk mcp
```

## CLI

| Command | |
|---|---|
| `npx @wordbombio/sdk init [dir]` | Scaffold a project. |
| `npx @wordbombio/sdk whoami` | Check your key and see which capabilities are on. |
| `npx @wordbombio/sdk publish [dir]` | Bundle and publish the version described in `wordbomb.json`. |
| `npx @wordbombio/sdk mcp` | Run the MCP server on stdio. |
