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
  <a href="#real-time-multiplayer">Real-time</a> -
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

Create an application (level 20 and up) and copy its key at [wordbomb.io/bots](https://wordbomb.io/bots), put it in `.env`, then pick what it does with its toggles: **Bot** (plays in rooms), **Events** (gets game events from players who install it) and **Game mode** (runs a room's game). Node 22.12+, ESM only.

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

**Playing chat games in DMs** (xox, four in a row, rock paper scissors, checkers, chess, bomb and pong):

```ts
bot.on("chatgame.invite", (invite) => invite.join());
bot.on("chatgame.state", ({ game }) => {
  if (game.myTurn && game.state.kind === "rps") void game.act({ hand: "rock" });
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
wb.on("state", (state) => draw(state?.scores ?? {}));
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") wb.submit(input.value);
});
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

**Turning late join off:** players who arrive mid-match watch until the next one, with no Join button. Set it for the whole mode, or flip it for one room during a match.

```ts
bot.mode({ client, lateJoin: false }, handler);
game.lateJoin = round < 3;
```

**Adding buttons to the bar:**

<img src="https://raw.githubusercontent.com/sarpaslan/wordbombio-sdk/master/.github/assets/bar-buttons.webp" width="744" alt="Word Bomb's bar with an app's buttons and an open menu">

```js
wb.setButtons([
  { id: "hd", label: "High quality", icon: "HD", on: true, onClick: (on) => setQuality(on) },
  { id: "text", label: "Text size", icon: "Aa", menu: [{ id: "big", label: "Big", onClick: () => setSize("big") }] },
]);
```

**Going fullscreen:** the picture goes under Word Bomb's bars, and your buttons stay clear of them and of a phone's notch.

```js
wb.setFullscreen();
```

```css
#hud {
  position: fixed;
  inset: var(--wb-safe-top) var(--wb-safe-right) var(--wb-safe-bottom) var(--wb-safe-left);
  pointer-events: none;
}
#hud button { pointer-events: auto; }
```

**A Stop button of your own:** the room's host can end the match from your client. Word Bomb asks them to confirm first, and your handler gets `stop` as always.

```js
wb.on("canstop", (can) => { stopButton.hidden = !can; });
stopButton.onclick = () => wb.stop();
```

**Trying it without a room:** keep your handler in a file of its own, and the preview runs it with your client, every browser tab as another player.

```ts
// preview.ts, next to main.ts
import { handler, options } from "./mode.js";

export const def = { options };
export default handler;
```

```sh
npx @wordbombio/sdk preview client --mode preview.ts
```

**Playing sounds:**

```js
wb.playSound("success");
wb.playLoop("music/theme.ogg", { music: true });
```

**Keeping leaderboards:** up to 5 per application, shown on its Word Bomb profile.

```ts
await bot.boards.set([{ id: "fastest", name: "Fastest finish", format: "time" }]);
void bot.boards.submit("fastest", player, 61_234);
const { entries } = await bot.boards.top("fastest", { limit: 5 });
```

**Saving what players earned:** a small store in a file of yours, with a copy every day. It needs Node 22.16.

```ts
import { openStore } from "@wordbombio/sdk/store";

const store = openStore<{ words: number }>("./data/players.db");
const progress = store.load(player) ?? { words: 0 };
store.save(player, { words: progress.words + 1 });
bot.stopWith(() => store.close());
```

**Feeding prompts to the classic game:** no client needed.

```ts
bot.prompts(async ({ count }) => {
  const rolls = await bot.words.syllables({ language: "en-US", kind: "contains", count: [300, 3000], n: Math.min(count, 32) });
  return rolls.map((r) => ({ syllable: r.syllable, count: r.count, language: "en-US" }));
});
```

Full modes to copy: [Meteor Shower](https://github.com/sarpaslan/wordbombio-meteor-shower), [Imposter](https://github.com/sarpaslan/wordbombio-imposter), [Letter Planet](https://github.com/sarpaslan/wordbombio-letter-planet).

## Real-time multiplayer

Give a game mode a real-time world and players move around it together: 2D or 3D, your own rules. Each player's own moves show on their screen at once, at any lag up to 500 ms, while everyone else glides smoothly a little behind. A ball they kick or a barrel they throw moves at once too (`w.take`). Your process stays the authority and runs every player's moves itself, and Word Bomb handles the rest: dropped connections, background tabs, a restarted process and bad networks all recover by themselves. You write no networking code.

One world file holds the rules, and both your process and every player's browser run it:

```js
// client/world.js
export default {
  input: { move: "stick" },
  kinds: {
    runner: {
      step(me, input, w) {
        me.x += input.move.x * 6 * w.dt;
        me.z += input.move.y * 6 * w.dt;
      },
    },
  },
};
```

```ts
// main.ts
import def from "./client/world.js";

bot.mode({ client: new URL("./client", import.meta.url), world: def }, (game) => {
  game.on("join", ({ player }) => game.world.spawn("runner", { owner: player.sid }));
  game.on("leave", ({ player }) => game.world.drop(player.sid));
});
```

```js
// client/main.js, loaded by client/index.html next to a <canvas>
import def from "./world.js";

const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
const world = await wb.world(def);
world.input.bind(canvas);
requestAnimationFrame(function frame(now) {
  requestAnimationFrame(frame);
  world.update(now);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const e of world.entities) ctx.fillRect(canvas.width / 2 + e.x * 20 - 8, canvas.height / 2 + e.z * 20 - 8, 16, 16);
});
```

WASD, the arrows and a touch stick steer your square. To see it in a browser without a room, give the preview a file that spawns what your handler would:

```js
// preview.js, next to main.ts
export default (world, wb) => {
  for (const player of wb.players) world.spawn("runner", { owner: player.sid });
};
```

```sh
npx @wordbombio/sdk preview client --host preview.js --players 2
```

- [Real-time multiplayer in AGENTS.md](./AGENTS.md#real-time-multiplayer): the world file, shared code rules, input, timers, the networking guarantees, preview and testing.
- [First-person games in AGENTS.md](./AGENTS.md#first-person-games): `createLook` catches the mouse and turns mouse and touch into a view direction.
- [Wob Park](https://github.com/sarpaslan/wordbombio-wob-park): a co-op platformer for 1 to 8 players.
- [Avatar Dungeon](https://github.com/sarpaslan/wordbombio-avatar-dungeon): players walk a dark dungeon as their own Word Bomb avatars.
- Players' Word Bomb avatars, with their emotes, name plates, footsteps and movement, and poses for carrying, using and aiming items in third and first person, come from the [Word Bomb Avatar Toolkit](https://github.com/sarpaslan/wordbombio-avatar-toolkit) (`@wordbombio/avatar-toolkit`).

**One world for many rooms.** With `shared: true` everyone who picks your application, in any room, plays in one game that goes on while rooms come and go. See Games shared by rooms in [AGENTS.md](./AGENTS.md).

```ts
import world from "./client/world.js";

bot.mode({ client: new URL("./client/", import.meta.url), world, shared: true }, (game) => {
  game.on("join", ({ player }) => game.world.spawn("hero", { owner: player.sid }));
  game.on("leave", ({ player }) => game.world.drop(player.sid));
});
```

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

## Examples

Whole game modes to read and copy:

| | |
|---|---|
| [<img src="docs/examples/meteor.webp" width="240" alt="Meteor Shower">](https://github.com/sarpaslan/wordbombio-meteor-shower)<br>**[Meteor Shower](https://github.com/sarpaslan/wordbombio-meteor-shower)**<br>Co-op word defense: type words with the meteors' syllables to shoot them down before they hit the city. | [<img src="docs/examples/imposter.webp" width="240" alt="Imposter">](https://github.com/sarpaslan/wordbombio-imposter)<br>**[Imposter](https://github.com/sarpaslan/wordbombio-imposter)**<br>Everyone gets the secret word but the imposter. Give a clue, then vote on who's faking it. |
| [<img src="docs/examples/planet.webp" width="240" alt="Letter Planet">](https://github.com/sarpaslan/wordbombio-letter-planet)<br>**[Letter Planet](https://github.com/sarpaslan/wordbombio-letter-planet)**<br>Trace words through touching tiles on a spinning planet. Most tiles when time runs out wins. | [<img src="docs/examples/wob-park.webp" width="240" alt="Wob Park">](https://github.com/sarpaslan/wordbombio-wob-park)<br>**[Wob Park](https://github.com/sarpaslan/wordbombio-wob-park)**<br>Co-op pixel platformer for up to 8 dogs: stack up, push crates and carry the key to the door. |
| [<img src="docs/examples/avatar-dungeon.webp" width="240" alt="Avatar Dungeon">](https://github.com/sarpaslan/wordbombio-avatar-dungeon)<br>**[Avatar Dungeon](https://github.com/sarpaslan/wordbombio-avatar-dungeon)**<br>Light the beacons with words and get out of the dungeon before the Warden drags you into its cage. | [<img src="docs/examples/five-letter.webp" width="240" alt="5 Letter Prompts">](https://github.com/sarpaslan/wordbombio-five-letter-prompts)<br>**[5 Letter Prompts](https://github.com/sarpaslan/wordbombio-five-letter-prompts)**<br>No client: the classic game with prompts that are always 5 letters long. |
| [<img src="docs/examples/custom-dictionary.webp" width="240" alt="Custom Dictionary">](https://github.com/sarpaslan/wordbombio-custom-dictionary)<br>**[Custom Dictionary](https://github.com/sarpaslan/wordbombio-custom-dictionary)**<br>No client: the classic game played with your own word list. | |
