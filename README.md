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
- **Game mode**: hosts pick it in room settings and it runs the room's game: your code owns the rules and the state, and your own web client draws it in players' browsers ([Game modes](#game-modes)). It can also feed the prompts of a classic room, from Word Bomb's dictionary or its own ([Prompts from an app](#prompts-from-an-app)).

Bot and Events both get:

- Slash commands defined and handled in one call, from rooms and from DMs.
- Replies and posts with embeds, buttons and select menus, public or ephemeral.
- One event surface for rooms it sits in and rooms it watches: turns, solves, misses, hearts lost and won, countdowns, finishes, results and saved match ids.
- Typed reads: profiles, match history, single matches, achievements, rank history, cosmetics, leaderboards and clans.
- Its own profile: name, about me, avatar, banner, Discover tags and a profile page.

Applications never play ranked, placement, tournaments or event rooms, never appear on leaderboards, give no rewards from the games they run and only reach players who opted in. The full rules, rate limits and acceptable use are in [AGENTS.md, Rules and limits](./AGENTS.md#rules-and-limits).

## Game modes

With Game mode on, hosts pick App mode and your application in room settings, and your process runs the room's game. It comes in two kinds:

- **Drawn**: `bot.mode` gets the players and what they type, keeps a `state` everyone sees and a private `view` per player, and the package sends only what changed, paced under the server's limits. Your own web client draws it: a folder of HTML, JS and assets that players' browsers run sandboxed, so the game can be anything a browser can draw.
- **Fed**: with no client, Word Bomb plays its classic circle game and your process feeds its prompts with `bot.prompts`, from Word Bomb's dictionary or, with `bot.language`, your own ([Prompts from an app](#prompts-from-an-app)).

The application's Game mode page sets the fewest and most players a room starts with. The process runs anywhere, your own machine included: its connection to the game server goes out from it, notices a dead network within 25 seconds and reconnects by itself.

```ts
import { WordBomb, WordBombError } from "@wordbombio/sdk";

interface State { scores: Record<string, number>; endsAt: number }
const PASSING = new Set(["GAME_SERVER_DOWN", "RATE_LIMITED", "TIMEOUT"]);
const options = { seconds: { type: "number", label: "Match length (seconds)", min: 30, max: 180, step: 30, default: 60 } } as const;

const bot = await WordBomb.connect();

bot.mode<State, {}, typeof options>({ client: new URL("./client", import.meta.url), watch: true, options }, (game) => {
  if (!game.resumed || !game.started) game.state = { scores: {}, endsAt: 0 };
  const ranking = () =>
    [...game.players.values()]
      .filter((player) => !player.spectating)
      .map((player) => player.sid)
      .sort((a, b) => (game.state.scores[b] ?? 0) - (game.state.scores[a] ?? 0));
  game.on("join", ({ player }) => {
    game.state.scores[player.sid] ??= 0;
  });
  game.on("start", () => {
    if (!game.state.endsAt) {
      game.state.endsAt = game.now() + game.options.seconds * 1000;
      game.state.scores = Object.fromEntries([...game.players.keys()].map((sid) => [sid, 0]));
    }
    const signal = game.signal;
    const finish = () => {
      const ranked = ranking();
      const ending = ranked.length ? game.end({ ranking: ranked, scores: game.state.scores }) : game.abort();
      ending.catch((e) => {
        if (!signal.aborted && e instanceof WordBombError && PASSING.has(e.code)) game.after(3_000, finish);
      });
    };
    game.after(Math.max(0, game.state.endsAt - game.now()), finish);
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

```html
<!-- client/index.html: the server adds the wordbomb.js runtime to every page -->
<!doctype html>
<ol id="scores"></ol>
<input id="box" maxlength="64" autocomplete="off">
<script type="module" src="main.js"></script>
```

```js
// client/main.js
const scores = document.getElementById("scores");
const box = document.getElementById("box");

await wb.ready;
wb.on("state", (state) => {
  const rows = Object.entries(state?.scores ?? {}).map(([sid, points]) => {
    const row = document.createElement("li");
    row.textContent = `${wb.player(sid)?.name ?? "Someone"}: ${points}`;
    return row;
  });
  scores.replaceChildren(...rows);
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

Hosts pick your `options` in room settings before a match, and `game.options` has the room's values, typed from your definitions. `game.end` takes the ranking, `scores` that Word Bomb's results screen shows and, for co-op games, an `outcome` of `"win"` or `"loss"`, and `game.abort()` ends a match with no results. `game.used` holds the words accepted this match, `game.languages` the languages the seated players play in, and `solves(word, prompt)` is Word Bomb's own prompt rule. `bot.words.pool({ difficulty: [0.5, 0.75] })` keeps prompts ready at a difficulty that means the same in every language, and `@wordbombio/sdk/testing` plays your handler through whole matches in a test, on a clock you move by hand.

`join` and `start` also fire for a game that opens with players seated or mid-match, `game.every` and `game.after` stop with the match, `game.now()` and `wb.now()` share one clock, and `@wordbombio/sdk/wordbomb` types the client's `wb`. The player's client gets its own word's verdict the moment the server checks it (`wb.on("verdict")`), so it can show the hit before your state arrives and set it right when it does. `wb.keys` holds the player's key bindings, which the runtime applies in text fields. `wb.playSound(name)` plays one of Word Bomb's sounds at the player's own volume, `"key_sound"` is the key click they picked under Key Sound in their settings, and `wb.playLoop(name)` loops one until `wb.stopLoop(name)`. `wb.setButtons([...])` puts your own buttons, toggles and menus in Word Bomb's bar under the game, and the ones that don't fit move into a "..." menu. `wb.confirm`, `wb.ask` (accept or decline) and `wb.pick` (a list) open Word Bomb's own popups and resolve to the player's answer. Words come from `bot.words` (prompt rolls, random picks, counts of short patterns) or your own list with `bot.language`. Complete modes, one repo each: [Meteor Shower](https://github.com/sarpaslan/wordbombio-meteor-shower) (real time, with prediction), [Imposter](https://github.com/sarpaslan/wordbombio-imposter) and [Letter Planet](https://github.com/sarpaslan/wordbombio-letter-planet).

### Prompts from an app

A Game mode application with no client gets Word Bomb's classic circle game: Word Bomb runs the turns, hearts and dictionary, and your code answers when a room runs low on prompts. Turns never wait for it.

```ts
bot.prompts(async ({ count, languages }) => {
  const language = languages[0] ?? "en-US";
  const quiz = language === "en-US" ? [{ question: "Capital of Peru?", answers: ["LIMA"], language }] : [];
  const n = count - quiz.length;
  const rolls = n > 0 ? await bot.words.syllables({ language, kind: "contains", count: [300, 3000], n }) : [];
  return [...quiz, ...rolls.map((roll) => ({ syllable: roll.syllable, count: roll.count, language }))];
});
```

A room asks for `count` prompts and takes at most that many. Prompts are syllables (`match` of `contains`, `starts` or `ends`, and the `count` of words that solve it, shown to players) or questions with accepted answers, for any of the room's languages. `bot.prompts(feeder, { options })` declares options hosts pick in room settings, like a drawn mode's. Every ask carries the room's values as `options`, typed from your definitions, and so does every check of `bot.language` (typed with `bot.language<typeof options>`). [5 Letter Prompts](https://github.com/sarpaslan/wordbombio-five-letter-prompts) is a complete feed built from `bot.words.pick` words.

With `bot.language` the rooms play your own dictionary: you set the letters players can type (digits, spaces and punctuation too), the regen bar, the case rule and the longest word, and Word Bomb asks your `check` about every word. In a drawn mode it judges submits instead.

```ts
const words = new Set(["KALO", "TOKA", "ZUMI"]);
bot.language({ letters: "AEIKLMNORTUZ'", check: ({ word }) => words.has(word) });
```

[Custom Dictionary](https://github.com/sarpaslan/wordbombio-custom-dictionary) plays a word list of your own, with prompts and counts built from it.

The full API, the client runtime and its sandbox, limits, close codes and troubleshooting are in [AGENTS.md, Game modes](./AGENTS.md#game-modes).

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
