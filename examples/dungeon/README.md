# Dungeon, as a Game mode application

This is Word Bomb's Dungeon mode rebuilt as an application. A party climbs a dungeon from Level 1 to Level 100 together: every accepted word strikes a foe, doors are picked by typing, every tenth level is a boss, and on the way there are chests, puzzle rooms, a Wordle vault, a merchant with relics and potions, and gimmick foes. It plays like the built-in mode, with the same rules, numbers, phases and timings.

The application owns every rule and all game state. Players never run this code: their clients draw the state with the `dungeon` kit that Word Bomb ships, and send back what they type. The SDK carries both directions.

It is the reference for building a Game mode, so the code is meant to be read.

## Run it

1. In the Applications tab at https://wordbomb.io/bots, turn on **Game mode** for your application and copy its key.
2. Put the key in `.env` at the root of the SDK repo: `WORDBOMB_KEY=...`
3. From the SDK repo root:

   ```sh
   npm install
   npm run example examples/dungeon/src/main.ts
   ```

4. In Word Bomb, open a room, pick **App mode** and your application in room settings, and start. The application can host many rooms at once.

To use it as your own project, copy this folder, run `npm install` and `npm start`.

Tests: `npm test` from the SDK repo root runs them with the SDK's own tests. They play the game against an in-memory word source built from a small word list (`test/fixture.ts`), so they need no key and no network.

## Layout

| Path | What it is |
|---|---|
| `src/main.ts` | Connects and calls `bot.mode({ kit: "dungeon" }, ...)`, one `DungeonRoom` per room. |
| `src/room.ts` | The glue between one hosted room and one run: state, views, inputs, submits, events, the end screen and `game.end`. |
| `src/tuning.ts` | Every number the game uses, in one place. |
| `src/game/run.ts` | `DungeonRun`, the whole game: rooms, phases, fights, votes, chests, the shop, scoring. It only knows a `DungeonHost` and a `WordSource`, and moves only through `tick(dt)` and `submit(sid, word)`. |
| `src/game/state.ts` | The public state the kit draws (`dg`), as plain objects. |
| `src/game/runes.ts` | What a word must satisfy to hit a foe, and how each rune kind is rolled. |
| `src/game/foes.ts`, `acts.ts` | The bestiary and the ten biomes. |
| `src/game/market.ts`, `meta.ts` | Gold, the merchant, relics, potions, and relic unlocks. |
| `src/game/puzzles.ts` | Sealed chests, the letter wheel, word chains, torches, statues and the Wordle vault. |
| `src/game/tally.ts` | Run totals for the end screen. |
| `src/game/shared.ts` | The protocol the kit understands: phases, room types, rune kinds, foe ids, flags. |
| `src/words/source.ts` | `WordSource`, the synchronous questions the game asks about words. |
| `src/words/banked.ts` | `BankedWords`, a `WordSource` that answers from banks it refills from `bot.words` in the background. |

## How it maps to the SDK

### Rooms

`bot.mode({ kit: "dungeon" }, handler)` calls the handler once per room that picks the application. `DungeonRoom` listens on that game:

- `start`: loads words for the party's languages, creates a `DungeonRun` and ticks it every 100 ms.
- `join`, `change`, `leave`: the run reads the party from `game.players` on every tick, so players who join mid-run get runes on every foe, players who leave drop out, and a player who starts spectating leaves the party. Joiners' relic unlocks are added to the shop pool.
- `stop`, `close`: the run is dropped.
- A room handed back after a process restart (`game.resumed` with a match running) is aborted with `game.end([])`, because a run can't be rebuilt from its public state.

### State

`game.state` is `{ dg, time, maxTime }`. `dg` is the run's own state object (`src/game/state.ts`): the run changes it in place and the SDK sends what changed every 50 ms. Maps are plain objects keyed by session id (`foes[].r`, `vt`, `sv`, `zp`, `seats`) or by language (`lk`, `dp`, `sp`). `time` and `maxTime` are whole seconds for the door vote and the shop fuse, 0 otherwise.

### Views

A spectator sends `dg-watch { s }` with the player they watch. Their view is `{ seats: { [s]: { w } } }`, the live word that player is typing. Players never get each other's live words, and nothing typed is in the public state.

### Inputs

| Input | Data | What happens |
|---|---|---|
| `submit` | `{ w }` | Arrives as the `submit` event, already checked in the player's language. The run judges the normalized `word` with `valid`, `folded` and `categories`. |
| `dg-type` | `{ w }` | The player's live word, for spectators. |
| `dg-watch` | `{ s }` | A spectator picks whom to watch. |
| `dg-skip` | | Skips the end screen. When every party player skipped, the match ends early. |
| `dg-sum` | | Sends the end screen again (reconnects, late screens). |

### Events

`dg-hit { s f d k b? c? }`, `dg-act { f i d? o? }`, `dg-roar`, `dg-mimic`, `dg-loot { c h }`, `dg-buy { o }`, `dg-spare { f }`, `dg-det`, and `dg-end { lv v t k m b w d s by br g p? }` once the run is over (`p` 1 for party players). Every submit answers with `correct { id, word }` or `wrong { id, word, result }`, where `result` is `0` wrong, `2` typed before or `5` not in the dictionary.

After a wipe or a victory the end screen holds for 20 seconds, then `game.end(ranking)` ranks players by score.

### Words

The game never waits for the network: a roll happens inside a tick and must answer at once. So the game asks a synchronous `WordSource`, and `BankedWords` answers from banks per language and per question, refilled from `bot.words` in the background. An empty bank schedules a refill and the roll falls back, the way the built-in mode falls back to a contains rune while its tables load: an echo foe's first rune may be a contains rune, the next one is an echo word. Before a run starts, the room warms each language with `info` and the first banks it needs, and tries again a few times before it aborts the match.

| The game needs | `bot.words` |
|---|---|
| Locale size, hypo support, statue categories | `info(language)` |
| Contains runes, door and shop plates | `syllables({ kind: "contains", length, count, real })`, one bank per difficulty band and length, widened to neighbor bands |
| Starts runes | `syllables({ kind: "starts", count, real })` |
| Ends runes | `syllables({ kind: "ends", length, count })` |
| Hypo runes and hypo doors | `syllables({ kind: "hypo", count, real })` |
| Chain runes and links, torch starts | `syllables({ kind: "starts", length, count: [20, ...] })` |
| Ban, pair and exact runes | `anchors({ kind, count, need })` |
| Reverse, echo and sealed words, chest words | `pick({ length, common, plain })`, then without `common` |
| The letter wheel | `pick({ uniqueLetters: 7, common, plain })` |
| The Wordle answer | `pick({ wordle: true })` |
| Exact torches | `pick({ length, common, plain })`, then `count("PREFIX=N", { edge: "starts" })` (N at least the start's length + 2, as the Words API requires) |
| Shop plates no word can share | one `syllables({ kind: "contains", disjoint: true, n })` per shop |
| Words left for a syllable | the count from its bank, minus the run's own used words |
| Whether a typed word counts | nothing: `valid`, `folded` and `categories` come with the submit |

`BankedWords` keeps to the Words API limits by itself: at most 2 requests in flight and 16 in any 2 seconds, banks that are empty first. Syllables and anchors come 32 and 16 at a time; a `pick` is one word, so word decks only keep 3 ready per question and refill one word per word the game uses. When the API answers `RATE_LIMITED` or `WORDS_DOWN`, that bank waits longer each time (up to 10 minutes) and the game keeps playing on fallbacks: contains runes, a chest that closes empty, a chain puzzle instead of the wheel, no vault door. One instance serves every room the application hosts.

## Modding

### Numbers

Everything tunable is in `src/tuning.ts`: `RUN` (pacing, health, damage, healing, scores, shrine chance), `DOOR_WEIGHTS`, `RUNES` (how hard runes are at each depth), `ACTS` (biome weights and twists), `MARKET` and `RELICS` (gold, prices, relic strength) and `PUZZLES`. For example, `RUN.HIT_BASE` is how hard foes hit, `RUN.ROUND_HP` how long they last, and `RUNES.CONTAINS_MIN` / `CONTAINS_MAX` the solve-count window of a contains rune per depth.

### A new foe

Foes are entries in `FOES` (`src/game/foes.ts`). The kit draws a foe by its sprite id, so a new foe reuses one of the 35 sprites in `DG_FOE` and gets a new `id` of its own:

```ts
{
  id: 40,
  sprite: DG_FOE.GARGOYLE,
  runes: [DG_RUNE.ENDS, DG_RUNE.EXACT],
  rounds: 3.5,
  weight: 6,
  minDepth: 3,
  intents: { [DG_INTENT.GUARD]: 3, [DG_INTENT.SMASH]: 1, [DG_INTENT.ATTACK]: 2 },
  elite: true,
},
```

`rounds` sets its health, `weight` how often it is picked, `minDepth` / `maxDepth` where it appears, `intents` what it does on its clock, and `elite`, `boss`, `special` which pool it is in. Add its id to a biome in `src/game/acts.ts` to feature it there.

### A new rune

A rune is `{ kind, a, b, n }` and the kit draws kinds 0 to 12 (`DG_RUNE`) from the value `kind~text` the run publishes on a foe. A new kind touches four places:

1. a number in `DG_RUNE` (`src/game/shared.ts`) and its rule in `dgRuneFits`, and where its syllable sits in `dgRuneRank`;
2. how it is rolled in `rollRune` (`src/game/runes.ts`), asking the `WordSource` (or `bot.words` through a bank) for what it needs;
3. whether it is checked against the dictionary in `runeUsesDictionary`;
4. how it is shown in `runeValue` (`src/game/run.ts`): publish it as the kit kind that reads closest, for example as a contains rune with its syllable, so players see what to type.

Then list it in a foe's `runes`.
