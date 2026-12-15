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
  <a href="#bots">Bots</a> -
  <a href="#commands-and-messages">Commands</a> -
  <a href="#events">Events</a> -
  <a href="#game-modes">Game modes</a> -
  <a href="#popups">Popups</a> -
  <a href="https://discord.gg/H99xuhCK4">Discord</a>
</p>

## Start

```sh
npx @wordbombio/sdk init my-app
cd my-app
npm install
npm start
```

Create an application and copy its key at [wordbomb.io/bots](https://wordbomb.io/bots), put it in `.env`, then pick what it does with its toggles: **Bot** (plays in rooms), **Events** (gets game events from players who install it) and **Game mode** (runs a room's game). Node 22.12+, ESM only.

```ts
import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect();
```

## Bots

**Playing turns:**

```ts
const bot = await WordBomb.connect({ autoplay: true, acceptFriends: true, followInvites: true });
```

Or answer each turn yourself. No dictionary needed, the server hands you a word and the package types it like a person.

```ts
bot.on("game.turn", (turn) => turn.answer());
```

**Hosting a room:**

```ts
const room = await bot.rooms.create();
```

**Chatting:**

```ts
bot.on("room.player.joined", ({ room, player }) => {
  if (!room.watched) room.say(`hi ${player.name}!`);
});
```

## Commands and messages

**Adding a command:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/commands.webp" width="440" alt="The slash command menu filtered to an application's commands">

```ts
bot.command({ name: "roll", description: "Roll a die" }, (cmd) =>
  cmd.reply(`${cmd.user.name} rolled ${1 + Math.floor(Math.random() * 6)}`),
);
```

**Replying with an embed, buttons or a select menu:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/chat.webp" width="440" alt="A bot answering /roll, a quiz with a select menu and buttons, and a stats embed">

```ts
cmd.reply({
  embed: {
    title: "Capital of Peru?",
    components: [
      { components: [{ type: 3, custom_id: "answer", placeholder: "Your answer", options: [{ label: "Lima", value: "lima" }, { label: "Quito", value: "quito" }] }] },
      { components: [{ label: "Skip", custom_id: "skip", style: 2 }, { label: "Reveal", custom_id: "reveal" }] },
    ],
  },
});

bot.on("button", (btn) => btn.reply({ text: btn.value === "lima" ? "Correct!" : "Nope", ephemeral: true }));
```

## Events

**Posting in your players' rooms:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/events.webp" width="440" alt="An installed app posting in a room's chat">

```ts
bot.on("game.solve", ({ room, player, word }) => {
  if (word.includes("-")) room.post(`${player?.name} played ${word}`);
});
```

**Sending a notification:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/notifications.webp" width="346" alt="Notifications from an app">

```ts
await bot.notify(userId, "New personal best: 112 WPM");
```

## Game modes

**Running a game:** your process keeps the state, your web client draws it.

```ts
bot.mode<{ scores: Record<string, number> }>({ client: new URL("./client", import.meta.url) }, (game) => {
  game.state = { scores: {} };
  game.on("submit", ({ player, word, valid }) => {
    if (valid) game.state.scores[player.sid] = (game.state.scores[player.sid] ?? 0) + word.length;
  });
});
```

```js
wb.on("state", (state) => draw(state.scores));
input.onkeydown = (e) => e.key === "Enter" && wb.submit(input.value);
```

**Adding room settings:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/options.webp" width="560" alt="Room settings with an app's slider, choice and toggle">

```ts
const options = {
  seconds: { type: "number", label: "Match length", min: 30, max: 300, step: 30, default: 60 },
  hints: { type: "toggle", label: "Hints", default: true },
} as const;

bot.mode({ client, options }, (game) => game.on("start", () => startClock(game.options.seconds)));
```

**Adding buttons to the bar:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/bar-buttons.webp" width="744" alt="Word Bomb's bar with an app's buttons and an open menu">

```js
wb.setButtons([
  { id: "hd", label: "High quality", icon: "HD", on: true, onClick: (on) => setQuality(on) },
  { id: "text", label: "Text size", icon: "Aa", menu: [{ id: "big", label: "Big", onClick: () => setSize("big") }] },
]);
```

**Playing sounds:**

```js
wb.playSound("success");
```

**Feeding prompts to the classic game:** no client needed.

```ts
bot.prompts(async ({ count }) => {
  const rolls = await bot.words.syllables({ language: "en-US", kind: "contains", count: [300, 3000], n: Math.min(count, 32) });
  return rolls.map((r) => ({ syllable: r.syllable, count: r.count, language: "en-US" }));
});
```

Full modes to copy: [Meteor Shower](https://github.com/sarpaslan/wordbombio-meteor-shower), [Imposter](https://github.com/sarpaslan/wordbombio-imposter), [Letter Planet](https://github.com/sarpaslan/wordbombio-letter-planet).

## Popups

**Showing a message:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-alert.webp" width="440" alt="wb.alert">

```js
await wb.alert("Next round in 5 seconds");
```

**Asking to confirm:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-confirm.webp" width="440" alt="wb.confirm with a red button">

```js
if (await wb.confirm({ text: "Give up this match?", confirm: "Forfeit", danger: true })) wb.send("forfeit");
```

**Accept or decline:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-ask.webp" width="444" alt="wb.ask toast with a player's avatar">

```js
const yes = await wb.ask({ text: "Rosa wants to trade letters", from: sid, accept: "Trade" });
```

**Picking from a list:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-pick.webp" width="440" alt="wb.pick with icons">

```js
const power = await wb.pick({ items: [{ id: "freeze", label: "Freeze", detail: "Stops the clock", icon: "icons/freeze.svg" }] });
```

**Picking several:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/popup-pick-multiple.webp" width="440" alt="wb.pick with checkboxes">

```js
const keep = await wb.pick({ multiple: true, confirm: "Keep", items: ["a", "e", "z"].map((l) => ({ id: l, label: l.toUpperCase() })) });
```

## AI agents

```sh
claude mcp add wordbomb -e WORDBOMB_KEY=wbb_... -- npx -y @wordbombio/sdk mcp
```

## More

- [AGENTS.md](./AGENTS.md): every event, method, rule and limit.
- [examples/](./examples): runnable bots, commands, events and hosting.
- [Discord](https://discord.gg/H99xuhCK4): help and showing off what you built.
