<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/logo.png" width="128" height="128" alt="Word Bomb developer logo">
</p>

<h1 align="center">@wordbombio/sdk</h1>

<p align="center">
  Build applications for <a href="https://wordbomb.io">Word Bomb</a>: bots that play, slash commands, live game events and whole game modes.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@wordbombio/sdk"><img src="https://img.shields.io/npm/v/@wordbombio/sdk?color=3b82f6&label=npm" alt="npm version"></a>
  <a href="https://discord.gg/H99xuhCK4"><img src="https://img.shields.io/badge/discord-join-5865F2?logo=discord&logoColor=white" alt="Discord"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-22c55e" alt="MIT license"></a>
</p>

<p align="center">
  <a href="#start">Start</a> -
  <a href="#bots-that-play">Bots</a> -
  <a href="#slash-commands">Commands</a> -
  <a href="#embeds-buttons-and-select-menus">Embeds</a> -
  <a href="#events-and-notifications">Events</a> -
  <a href="#game-modes">Game modes</a> -
  <a href="#mcp-server">MCP</a> -
  <a href="#examples">Examples</a> -
  <a href="https://discord.gg/H99xuhCK4">Discord</a>
</p>

An application key logs your code in, and the package handles rooms, turns, chat, slash commands, embeds, buttons and select menus, DMs, friends, notifications, profiles and typed reads. It also ships an MCP server, so an AI agent can drive an application too.

Node 22.12 or newer, ESM only. Every screenshot below is Word Bomb's own UI showing what your code makes.

## What you can build

Every application is one account with three toggles on its Settings page in the [Applications tab](https://wordbomb.io/bots). Turn on any mix of them.

| Toggle | What it does |
|---|---|
| **Bot** | Sits in rooms like a player. Plays turns in any language without a dictionary, types like a person, hosts its own rooms, chats, accepts friends, follows invites and plays DM chat games. |
| **Events** | Players install it, and it gets live game events from every room they play in. It can post to them (only installers see it), notify them and DM them. |
| **Game mode** | Hosts pick it in room settings and it runs the room's game. Your code owns the rules, your own web client draws it. Or skip the client and feed prompts into Word Bomb's classic game. |

Bot and Events both get slash commands, embeds, buttons and select menus, one event surface for seated and watched rooms, typed reads (profiles, matches, achievements, leaderboards, clans) and a profile page of their own.

## Start

```sh
npx @wordbombio/sdk init my-app
cd my-app
# paste your key from the Applications tab at https://wordbomb.io/bots into .env
npm install
npm start
```

`npx @wordbombio/sdk whoami` checks your key and shows which toggles are on.

```ts
import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ autoplay: true, acceptFriends: true, followInvites: true });

bot.command({ name: "ping", description: "Check that I'm awake" }, (cmd) => cmd.reply("pong"));
bot.on("game.end", ({ room, podium }) => room.post(`${podium[0]?.name ?? "nobody"} won!`));

if (bot.capabilities.seat) await bot.rooms.create();
```

`connect()` reads `WORDBOMB_KEY`, `WORDBOMB_TARGET` (default `prod`) and `WORDBOMB_LANGUAGE` (default `en-US`) from the environment.

## Bots that play

With **Bot** on, the application joins rooms that allow bots, takes a seat and plays. No dictionary needed: on its own turn the server hands it a word that fits the prompt, and the package types it visibly, one key at a time.

```ts
const bot = await WordBomb.connect({ typing: { speed: 320, jitter: 0.3, typos: 0.05 } });

bot.on("game.turn", async (turn) => {
  if (turn.masked) return;
  const outcome = await turn.answer();
  if (!outcome.ok) console.log(outcome.reason);
});

bot.on("room.player.joined", ({ room, player }) => {
  if (!room.watched && !player.isBot && !player.isGuest) room.say(`hi ${player.name}!`);
});
```

- `typing` sets how it types everywhere: `speed` in characters per minute, `jitter` between keys and the odd typo fixed with a backspace.
- `autoplay: true` answers every turn for you, and can try your own word lists first.
- It sits in up to 10 rooms at once, rejoins after drops and server restarts, and shows a **BOT** badge to everyone.
- The usual flow: players add it as a friend, it accepts, a host invites it. `acceptFriends` and `followInvites` do both for you.

## Slash commands

Define a command and handle it in one call. Players see it in the `/` menu of every room you sit in (and every room your installers play in with Events), and in a DM with you.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/commands.webp" width="440" alt="The slash command menu in Word Bomb's chat, filtered to an application's commands">
</p>

```ts
bot.command({ name: "roll", description: "Roll a die", options: [{ name: "sides", description: "How many sides", type: "number" }] }, (cmd) =>
  cmd.reply(`${cmd.user.name} rolled ${1 + Math.floor(Math.random() * (cmd.number("sides") ?? 6))}`),
);
```

Options can be a `string`, `number`, `player`, `message` (the rest of the line) or a `choice` from a list. `cmd.reply` takes a string or `{ text, embed, ephemeral }`, and `ephemeral: true` shows the reply only to the player who used it.

## Embeds, buttons and select menus

Replies and posts can carry an embed with a title, description, fields, images, a footer and up to two rows of buttons or a select menu.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/chat.webp" width="440" alt="A bot chatting in a room, answering /roll, posting a quiz with a select menu and buttons, and a stats embed with fields">
</p>

```ts
bot.command({ name: "quiz", description: "Start a trivia round" }, (cmd) =>
  cmd.reply({
    embed: {
      title: "Capital of Peru?",
      description: "First right answer gets a point.",
      components: [
        { components: [{ type: 3, custom_id: "answer", placeholder: "Your answer", options: [{ label: "Lima", value: "lima" }, { label: "Quito", value: "quito" }] }] },
        { components: [{ label: "Skip", custom_id: "skip", style: 2 }, { label: "Reveal", custom_id: "reveal" }] },
      ],
    },
  }),
);

bot.on("button", (btn) => {
  if (btn.customId === "answer") return btn.reply({ text: btn.value === "lima" ? "Correct!" : "Nope", ephemeral: true });
  return btn.update({ embed: { title: "Capital of Peru?", description: "It's Lima." } });
});
```

```ts
bot.command({ name: "stats", description: "Your last 20 games" }, (cmd) =>
  cmd.reply({
    embed: {
      title: `${cmd.user.name}'s last 20 games`,
      fields: [
        { name: "Wins", value: "7", inline: true },
        { name: "Best combo", value: "12", inline: true },
        { name: "Avg WPM", value: "84", inline: true },
      ],
      footer: { text: "Quizbot stats" },
    },
  }),
);
```

`room.post(message)` sends the same kind of message unprompted, like a game summary.

Every interaction gets one `reply` or `update` within 14 seconds. Button styles are 1 primary (default), 2 secondary, 3 success and 4 danger.

## Events and notifications

With **Events** on, players install your application from its profile. While one of them is in a room, that room's game events stream to you from the game server (turns, solves, misses, hearts, finishes, results), so nobody can fake them. Posts there show an **APP** badge, and only the players who installed you see them.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/events.webp" width="440" alt="An installed app posting a hyphen counter and an end of game summary in a room's chat">
</p>

```ts
const hyphens = new Map<string, number>();

bot.on("game.solve", ({ room, player, word }) => {
  if (!room.watched || !player || !word.includes("-")) return;
  hyphens.set(player.name, (hyphens.get(player.name) ?? 0) + 1);
  void room.post(`${player.name} played ${word}`);
});

bot.on("game.end", ({ room, matchId }) => {
  if (room.watched) void room.post({ embed: { title: "Game over", description: matchId ? `Match ${matchId}` : "Good game" } });
});
```

The same handlers work for rooms you sit in and rooms you watch: `room.watched` tells them apart.

`bot.notify(user, text)` sends an in-game notification to a player who installed you. It lands in their notification list with your name and badge.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/notifications.webp" width="346" alt="Two notifications from an app in Word Bomb's notification list">
</p>

```ts
await bot.notify(userId, "New personal best: 112 WPM in your last game");
```

## Game modes

With **Game mode** on, hosts pick App mode and your application in room settings, and your process runs the room's game. It comes in two kinds:

- **Drawn**: `bot.mode` gets the players and what they type, keeps a `state` everyone sees and a private `view` per player, and sends only what changed. Your own web client (a folder of HTML, JS and assets) draws it, sandboxed in players' browsers, so it can be anything a browser can draw.
- **Fed**: no client. Word Bomb plays its classic circle game and your process feeds the prompts with `bot.prompts`, from Word Bomb's dictionary or your own.

The process runs anywhere, your own machine included, since it connects out to Word Bomb.

### A drawn mode

```ts
import { WordBomb } from "@wordbombio/sdk";

const options = { seconds: { type: "number", label: "Match length (seconds)", min: 30, max: 300, step: 30, default: 60 } } as const;
const bot = await WordBomb.connect();

bot.mode<{ scores: Record<string, number>; endsAt: number }, {}, typeof options>({ client: new URL("./client", import.meta.url), watch: true, options }, (game) => {
  if (!game.resumed || !game.started) game.state = { scores: {}, endsAt: 0 };
  game.on("join", ({ player }) => {
    game.state.scores[player.sid] ??= 0;
  });
  game.on("start", () => {
    game.state.endsAt ||= game.now() + game.options.seconds * 1000;
    game.after(Math.max(0, game.state.endsAt - game.now()), () => {
      const ranking = [...game.players.values()].filter((p) => !p.spectating).map((p) => p.sid);
      ranking.sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
      void (ranking.length ? game.end({ ranking, scores: game.state.scores }) : game.abort());
    });
  });
  game.on("stop", () => {
    game.state.endsAt = 0;
  });
  game.on("submit", ({ player, word, valid }) => {
    if (!valid || game.used.has(word)) return game.emit("nope", { word }, { to: player.sid });
    game.used.add(word);
    game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length;
  });
});
```

```js
const scores = document.getElementById("scores");
const box = document.getElementById("box");

await wb.ready;
wb.on("state", (state) => {
  scores.replaceChildren(...Object.entries(state?.scores ?? {}).map(([sid, points]) => {
    const row = document.createElement("li");
    row.textContent = `${wb.player(sid)?.name ?? "Someone"}: ${points}`;
    return row;
  }));
});
wb.event("nope", (data) => {
  box.placeholder = `${data?.word ?? "That"} isn't a word`;
});
box.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !box.value.trim()) return;
  wb.submit(box.value);
  box.value = "";
});
```

The client is plain web code: `client/index.html` here holds an `<ol id="scores">` and an `<input id="box">`, and Word Bomb adds the `wb` runtime to every page.

[AGENTS.md, Drawn modes](./AGENTS.md#drawn-modes) has the safe shape for a real mode: resuming after a restart, retrying `game.end` and the rest.

### Options in room settings

Declare `options` and hosts set them in room settings before a match, right under your application. `game.options` (and `wb.options` in the client) has the room's values, typed from your definitions.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/options.webp" width="560" alt="Word Bomb's room settings with App mode picked and three app options: a slider, a choice and a toggle">
</p>

```ts
const options = {
  seconds: { type: "number", label: "Match length (seconds)", min: 30, max: 300, step: 30, default: 60 },
  bonus: { type: "choice", label: "Bonus letter", choices: [{ value: "on", label: "Every 10 seconds" }, { value: "off", label: "Off" }] },
  hints: { type: "toggle", label: "Hints", default: true },
} as const;
```

Labels can be translated (`label: { en: "Hints", fr: "Indices" }`), and a choice can change the seat limits (`seats: { min: 2, max: 2 }` for a duel).

### Buttons in the bar

`wb.setButtons` puts your own buttons, toggles and menus in Word Bomb's bar under the game, next to the chat button. They follow the player's theme, and the ones that don't fit move into a `...` menu.

<p align="center">
  <img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/bar-buttons.webp" width="744" alt="Word Bomb's bottom bar with three app buttons: an icon button, an HD toggle and a Text size menu that is open">
</p>

```js
wb.setButtons([
  { id: "center", label: "Center the map", icon: "icons/center.svg", onClick: () => map.center() },
  { id: "hd", label: "High quality", icon: "HD", on: true, onClick: (on) => map.quality(on) },
  {
    id: "text",
    label: "Text size",
    icon: "Aa",
    menu: [
      { id: "small", label: "Small", on: size === "small", onClick: () => pick("small") },
      { id: "medium", label: "Medium", on: size === "medium", onClick: () => pick("medium") },
      { id: "reset", label: "Reset", icon: "icons/reset.svg", danger: true, onClick: () => pick("medium") },
    ],
  },
]);
```

An `icon` is an image file of your client or up to 4 characters drawn as text. `on` makes a toggle. Clicks stay in the player's client, so call `wb.send` when the game should hear about one.

### Popups

`wb.alert`, `wb.confirm`, `wb.ask` and `wb.pick` open Word Bomb's own popups and resolve to the player's answer. They carry your mode's name and a dashed outline, so players can tell they come from your mode.

<table>
  <tr>
    <td width="50%"><img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-alert.webp" alt="wb.alert: a message with an OK button"></td>
    <td width="50%"><img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-confirm.webp" alt="wb.confirm: Forfeit this match, with a red confirm button"></td>
  </tr>
  <tr>
    <td><code>wb.alert(text)</code></td>
    <td><code>wb.confirm({ ..., danger: true })</code></td>
  </tr>
  <tr>
    <td><img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-pick.webp" alt="wb.pick: a list of three powers with icons and details"></td>
    <td><img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-pick-multiple.webp" alt="wb.pick with multiple: letters with checkboxes and a Keep button"></td>
  </tr>
  <tr>
    <td><code>wb.pick({ items })</code></td>
    <td><code>wb.pick({ items, multiple: true })</code></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-ask.webp" width="444" alt="wb.ask: an accept or decline toast with another player's avatar"></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><code>wb.ask({ text, from })</code>, a toast in the corner that doesn't cover the game</td>
  </tr>
</table>

```js
await wb.alert("The bomb went off. Next round in 5 seconds.");

if (await wb.confirm({ title: "Forfeit", text: "Give up this match?", confirm: "Forfeit", danger: true })) wb.send("forfeit");

const answer = await wb.ask({ text: `${wb.player(sid)?.name} wants to trade letters`, from: sid, accept: "Trade", timeout: 15000 });
if (answer !== null) wb.send("trade-reply", { from: sid, yes: answer });

const power = await wb.pick({
  title: "Pick a power",
  items: [
    { id: "freeze", label: "Freeze", detail: "Stops everyone's clock for 3 seconds", icon: "icons/freeze.svg" },
    { id: "swap", label: "Swap", detail: "Trade prompts with the next player", icon: "S" },
  ],
});
if (power) wb.send("power", { id: power });
```

A closed popup resolves to `undefined` (alert), `false` (confirm) or `null` (ask and pick). One popup is open at a time, and `wb.closePopup()` closes it when the game moves on.

### Sounds, verdicts and more

```js
wb.playSound("success");
wb.playLoop("clock");
wb.stopLoop("clock");

wb.on("verdict", ({ word, valid }) => {
  if (valid) showHitNow(word);
});
```

- `wb.playSound(name)` plays one of Word Bomb's own sounds at the player's volume. `"key_sound"` is the key click they picked in their settings.
- `wb.on("verdict")` gets the player's own word the moment the server checks it, before your state arrives, so the client can show the hit right away.
- `wb.keys` holds the player's key bindings, `wb.now()` the clock your process shares with `game.now()`, and `wb.avatar(sid)` a player's avatar.
- `@wordbombio/sdk/wordbomb` types the client's `wb`, and `@wordbombio/sdk/testing` plays your handler through whole matches in a test, on a clock you move by hand.

Complete modes, one repo each: [Meteor Shower](https://github.com/sarpaslan/wordbombio-meteor-shower) (real time, with prediction), [Imposter](https://github.com/sarpaslan/wordbombio-imposter) (hidden roles) and [Letter Planet](https://github.com/sarpaslan/wordbombio-letter-planet) (a 3D planet in WebGL).

### Prompts from an app

With no client, Word Bomb runs its classic game (turns, hearts, timer, dictionary) and your code answers when a room runs low on prompts. Turns never wait for it.

```ts
bot.prompts(async ({ count, languages }) => {
  const language = languages[0] ?? "en-US";
  const quiz = language === "en-US" ? [{ question: "Capital of Peru?", answers: ["LIMA"], language }] : [];
  const n = count - quiz.length;
  const rolls = n > 0 ? await bot.words.syllables({ language, kind: "contains", count: [300, 3000], n }) : [];
  return [...quiz, ...rolls.map((roll) => ({ syllable: roll.syllable, count: roll.count, language }))];
});
```

With `bot.language` the room plays your own dictionary: you set the letters players can type, the regen bar and the longest word, and Word Bomb asks your `check` about every word.

```ts
const words = new Set(["KALO", "TOKA", "ZUMI"]);
bot.language({ letters: "AEIKLMNORTUZ'", check: ({ word }) => words.has(word) });
```

Starting points: [5 Letter Prompts](https://github.com/sarpaslan/wordbombio-five-letter-prompts) and [Custom Dictionary](https://github.com/sarpaslan/wordbombio-custom-dictionary).

## MCP server

The package ships an MCP server, so an AI agent can join rooms, chat, play, answer commands and post embeds as your application.

```sh
claude mcp add wordbomb -e WORDBOMB_KEY=wbb_... -- npx -y @wordbombio/sdk mcp
```

`init` also writes a `.mcp.json` for you. Autoplay is on from the start, so turns get answered while the agent thinks. A loop that works: call `status`, then `events` with `wait_seconds: 30`, react with tools, repeat.

## Examples

Run any of them from this repo with `npm run example examples/<file>` after putting your key in `.env`.

| | |
|---|---|
| `examples/simple.ts` | The smallest Bot: accepts friends, follows invites, greets players and answers its turns. |
| `examples/autoplayer.ts` | Autoplays in any language, tries optional word lists first and switches language on `!lang`. |
| `examples/host.ts` | Creates and hosts a room, starts games once enough players are in, and runs `/go`. |
| `examples/chatbot.ts` | Slash commands with string and embed replies, and a button poll. |
| `examples/quiz.ts` | A trivia `/quiz` with a select menu for answers and a reveal button. |
| `examples/tracker.ts` | Spectates, posts a summary after each game and answers `/stats` from match history. |
| `examples/profile-card.ts` | `/card` builds a player card from profile, matches, achievements, rank history, collection and clan. |
| `examples/dm-commands.ts` | Commands players type in a DM: `/note` and `/remind`. |
| `examples/chat-game.ts` | Plays DM chat games (xox, four, rps) and starts them with `/challenge`. |
| `examples/notifier.ts` | Events: logs countdowns, finishes and match ids, and notifies installers about personal bests. |
| `examples/hyphen-champion.ts` | Events: counts hyphenated words across every room its players play in. |
| `examples/both.ts` | Bot and Events at once: one set of handlers for seated and watched rooms. |
| `examples/persistent.ts` | Saves its rooms and gets back into them after the process restarts. |
| `examples/setup.ts` | A one-off script that sets the profile, Discover tags, page and commands, then exits. |
| `examples/plain.mjs` | Plain JavaScript, no TypeScript. |

## Rules

Applications never play ranked, placement, tournaments or event rooms, never show up on leaderboards, give no rewards from the games they run and only reach players who opted in. No cheats: no solvers, hints or answers sent to players during a game. The full rules, rate limits and acceptable use are in [AGENTS.md, Rules and limits](./AGENTS.md#rules-and-limits).

## Links

- [AGENTS.md](./AGENTS.md): the full reference, with every event, method, error, rule and limit. Coding agents should read it first.
- [CHANGELOG.md](./CHANGELOG.md): what changed between versions.
- [Applications tab](https://wordbomb.io/bots): create applications, get keys, flip the toggles.
- [Discord](https://discord.gg/H99xuhCK4): questions, help and showing off what you built.

| Command | |
|---|---|
| `npx @wordbombio/sdk init [dir]` | Scaffold a project. |
| `npx @wordbombio/sdk whoami` | Check your key and see which toggles are on. |
| `npx @wordbombio/sdk mcp` | Run the MCP server on stdio. |
