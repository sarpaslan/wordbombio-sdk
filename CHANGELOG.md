# Changelog

All notable changes to `@wordbombio/sdk`. Versions follow [semver](https://semver.org).

## 4.0.2 - 2026-12-09

### Changed

- A second process on a key no longer takes the live connection from the one already running, so the two stop taking it from each other every minute. Word Bomb refuses the second one with close code 4409: it fires `error` with `ALREADY_RUNNING` once, tries again every minute, and takes over once the first one has stopped. Each process connects with an id of its own, `clientId` plus a random part, so a process reconnecting is never taken for another one. The game connection refuses a second process the same way once the game server is updated; until then the second one takes it over, and the first gets `REPLACED` and takes it back a minute later. The live connection no longer emits `REPLACED`.

### Fixed

- The game connection says `BOTS_DISABLED` once until the server accepts it again, instead of once per try, since the server opens a connection before refusing it.

## 4.0.1 - 2026-12-08

### Fixed

- A process whose live connection or game connection another process took over with the same key (`REPLACED`) stopped it for good, so one stray run of an application, or its MCP server, on a live key left the live process without `bot.words`, DMs and commands, or without its games, until it restarted. It now takes the connection back a minute later, and `REPLACED` carries `retryAfterMs` 60000. Chat games rejoin like after any other drop. Hosted games close with `lost` during that minute, since the other process hosted them, and come back as resumed games when the server hands them back.
- On Node 22 the live connection and the game connection stopped reconnecting for good after one failed handshake, such as a 502 while Word Bomb restarts, because Node 22 reports that only as an error. Both now reconnect with their usual backoff.
- The MCP server stayed broken for the whole session when its first login failed (offline, or bots switched off). The next tool call now logs in again.

## 4.0.0 - 2026-12-07

Game modes moved to Word Bomb's game server. Hosted games, the prompt feed and app languages run over a connection of their own to it, so applications that use them need 4.0.0.

### Breaking

- Game modes have their own connection to the game server. The first call to `bot.mode`, `bot.prompts` or `bot.language` with Game mode on opens it, and the three share it and one frame and byte budget. The live connection keeps everything else, the Words API included, so these three also work with `realtime: false`. `GAME_SERVER_DOWN` from `game.end` now means this connection is down.
- Close codes on the game connection: 4401 logs in again and reconnects, 4403 stops with `FORBIDDEN` (Game mode off, the application deleted or banned, or its owner can't run applications) until the toggles change, 4429 waits a minute with `RATE_LIMITED`, 4503 tries every minute with `BOTS_DISABLED` (once until it's back), and 4001 stops for good with `REPLACED`. Any other close reconnects after a second, doubling up to 30. The `error` has the close code as its `status`.
- `REPLACED` is per connection: another process taking the live connection no longer stops hosted games, the prompt feed or the language, and one taking the game connection stops only those three.
- `game.on("input")` no longer fires for submits, which come only as `submit`.
- `game.end` throws `INVALID` when no match is running.
- New game limits, all sent by the server when the game connection opens: per game 60 state frames and 60 events a second and 192 KB a second of state and events to everyone; per player 60 view frames and 64 KB a second of their view and the events sent to them (views count only there); per application 1,000 frames and 1 MB a second, 256 KB a second of control frames (hello, language, `end`, prompt answers, word check answers and pings), and a share of Word Bomb's egress to players (JSON bytes and sends a second, counted once per player reached) that grows with the rooms and players the application hosts: the hello reply carries it and the server's `share` message updates it, and the package paces under the newest one at once. State is up to 128 KB, views and event data 32 KB, frames 160 KB, prompt answers 32 KB. A hello reply missing any limit is refused. The package paces under each of them, puts every changed view in one frame, merges a player's view changes that come faster than their frame budget into a later frame, and queues control frames in order until they fit instead of sending one the server wouldn't read. `emit` takes up to 64 targets and throws `INVALID` past that. A state bigger than the whole share to players goes out alone once nothing else went to players for a second.
- State and view changes go out as patches however many values they touch, and whole only when the whole value is no bigger or the server's log of patches since the last whole value would pass its limit (64 patches, or more patch bytes than the whole value or 16 KB). Lively games no longer send nearly every frame whole past 512 changed values.
- Every state or view update the server keeps counts about 512 bytes on top of its JSON against the application's 32 MB store, until a whole value replaces it, so many small changes reach `quota` sooner.
- Players send each game up to 60 inputs a second, submits included, and 10 submits a second. Input data is up to 2 KB, nested at most 8 deep, with keys up to 64 characters and no control (newlines included), bidi or unpaired surrogate characters. `wb.send` and `wb.submit` throw for data or words the server would drop, and `wb.submit` throws `RangeError` for words over 64 characters.
- `wb.language` is the language the player plays in (theirs in a multi-language room), and every player's `language` in the client matches `game.players`.
- After the server drops a state or view update it takes no more changes to it until the whole value arrives (changes already on their way come back as `resync`), and the package sends it whole. `busy` also means the application's own share of what goes to players is spent.

### Added

- The game connection pings after 15 seconds without hearing from the server and reconnects when nothing comes back within 10, so a process far from players, or on a laptop that slept, notices a dead network.
- `bot.language({ letters, bar, case, map, max, check })` lets the rooms an application feeds play its own dictionary. Players type with its letters (any characters but control, format, private use and separator characters, in NFC form), regen bar, case rule, replacements and longest word, and `check({ room, sid, word, prompt, match })` decides every word that passes them. The package checks the rules before sending, sends them on every connect, and answers each check once: false when `check` throws, returns anything but a boolean or takes over 1.5 seconds. In a hosted game `check` judges submits (without `prompt` and `match`), and `submit` carries its answer as `valid`. New types: `LanguageDef`, `LetterCase`, `WordCheck` and `WordChecker`.
- Fed syllables take `count`, the number of words that solve them (0 to 1,000,000), shown to players.
- In a room with an app language, syllables that don't fit its letters and `max` once its case and map are applied are skipped before sending, and such answers are left out of their question.
- Each prompt answer names the ask it answers, so a feeder slower than the room's 4 second re-ask still feeds the right ask.
- `wb.submit(word, data)`: a submit carries data (JSON up to 2 KB), which `game.on("submit")` gets as `data`.
- The client runtime's `verdict` event, `{ typed, word, valid, categories }`, fires the moment the server checks the player's own submit, so a mode can predict what the word does and reconcile when the game's state or event arrives. Meteor Shower predicts its lasers this way.
- `wb.keys` in the client runtime: the player's key bindings, keyed by typed character or key code, applied by the runtime in text inputs and textareas (not under `data-wb-raw`), with a `keys` event.

### Changed

- Guests play App mode rooms like anyone else.
- Word Bomb takes fed syllables as they are, without checking that a word solves them.
- The examples are Meteor Shower, Imposter, Letter Planet, 5 Letter Prompts and Custom Dictionary. Prompt Ladder is gone.
- AGENTS.md has a troubleshooting list for game modes, and documents the Minimum to start and Maximum seats settings.

### Fixed

- A game resumed after a restart keeps every change the server logged up to one players would reject, instead of dropping back to the last whole state.
- AGENTS.md said `bot.words.syllables` takes a `length` from 1 to 8. Word Bomb's syllable data only holds prompts of 2 to 4 letters.
- AGENTS.md said hosts pick a client-less application on an Apps tile. They pick App mode and the application in room settings.

## 3.0.1 - 2026-12-07

- Docs: a Game mode application with no client gets Word Bomb's classic circle game. Hosts pick it on the Apps tile like any other mode, and `bot.prompts` feeds its prompts. An application that publishes a client runs its own game and is never asked for prompts.

## 3.0.0 - 2026-12-07

### Breaking

- `bot.capabilities` is `{ seat, events, mode }`, with `mode` the new Game mode toggle.
- A custom `Target` needs `modes`, the URL of the modes server that hosts game clients (`https://modes.wordbomb.io` in both built-in targets).
- `page.source` is gone from `bot.profile.update`, `ProfilePage` and the MCP `update_profile` tool. The profile page's Source code link is now the application's single Source code field, which the owner sets on the General Information page of the Word Bomb portal.
- `bot.words.count(pattern, { language, edge })` replaces `bot.words.count(syllable, language)`. A pattern is one part of 1 to 4 letters, optionally `!` and up to 3 banned letters (`AB!XY`), and optionally `=N` (1 to 99) at least 2 longer than the part (`AB=8`), with or without Game mode, checked before sending; two-part counts come from `bot.words.anchors`. Counts pace themselves under the server's limit for the route the application has.

### Added

- Game modes: with Game mode on, `bot.mode({ client, watch, syncMs }, handler)` runs the game of every room whose host picks the application, and `bot.mode<State, View>()` types its state and views. `client` is the folder of the mode's own web client: the package uploads it when it changed (trying again with growing waits when an upload fails), players' browsers run it sandboxed with the `wordbomb.js` runtime the server adds to every page, and `watch: true` re-uploads on every save so open rooms reload it, even after the folder is deleted and made again. Each room is a `HostedGame` with its players, a public `state` and a private `view(sid)` per player, one-shot `emit`, `end(ranking)`, `now()` on the clock players share through `wb.now()`, and `join`, `change`, `leave`, `start`, `stop`, `input`, `submit` and `close` events. A game that opens with players seated or mid-match gets `join` for each of them and `start` right after the handler returns, resumed or not.
- Game sync: every `syncMs` (default 100, 50 to 1000) each game sends at most one state frame, one frame with every changed view (up to 32 players) and then its queued events, as diffs found in one pass over what changed. The package keeps a log of what it sent in the last second for every game and the whole application, and sends a frame only while frames and bytes stay at or under 80% of the limits the server sends on connect (an event to several players counts once per player). Rooms take turns, the package merges what had to wait into a later tick, sends a change whole when that's smaller or it touches more than the server's 512 values, and answers the server's requests and drops (including a player's resync request) with the whole state or view: `quota` compacts and warns when it repeats, `busy` and `full` back off at least a second. Events wait at most a second for the limits, then drop with one `error`, and event targets that left the room are left out.
- Prompts from an app: with Game mode on, `bot.prompts(feeder)` feeds the prompts of the classic game in rooms whose host picks the application on the Apps tile, while it ships no client. `feeder({ room, count, languages })` returns up to `count` syllables (`{ syllable, match, language }`) and questions (`{ question, answers, language }`), checked before sending; more than `count` fires `error` once. Prompts that break the server's rules (spaces in a syllable, a question starting with `#` or holding a link, answers under 2 characters) are skipped before sending, and one answer stays within the server's 32 KB. Answers share the application's frame and byte budget with hosted games, and the server's drops come back as `error`.
- `game.after(ms, fn)`, `game.every(ms, fn)` and `game.signal` for match timers and waits: all of them end when the match stops or the game closes.
- `game.match`, the room's match counter. A game that comes back after a match ended and a new one began without it gets `stop` and then `start`.
- Games carry on across reconnects, a room the server opens again keeps its live game and gets it whole, and a restarted process gets its rooms back with their last state (`resumed`); only a process that lost its games asks the server for its copy. The package waits 45 seconds after a reconnect for its rooms, and announces the client again by itself when the server rate limits that.
- Client uploads: files of any type go up (models, video, fonts, data files, a `LICENSE`, source maps), the package skips a bundle the server already has, waits for a second of quiet after a save, counts its own uploads against the server's 60 an hour and waits out the hour (and 5 minutes or more after a refusal) instead of sending the bundle again every minute, and refuses a file list over the server's 64 KB before uploading.
- `GAME_SERVER_DOWN` from `game.end` when Word Bomb's link to the game server is down for a moment.
- `@wordbombio/sdk/wordbomb`: types for the client runtime's global `wb` (`me`, `players`, `state`, `view`, `started`, `online`, `language`, `volume`, `app`, `ready`, `on`, `once`, `event`, `send`, `submit`, `avatar`, `now`). Declare `interface WbTypes { state; view }` to type `wb.state` and `wb.view`.
- The Words API for games: `bot.words.syllables`, `anchors`, `pick` and `info`, and `edge` on `count`. Count windows take `[min, 0]` for no upper bound, and calls pace themselves under the server's 20 per 2 seconds with 2 at a time and are tried again when the server is busy.
- `MODE_OFF`, and mode 27 (`app`) in `MODES`.
- `whoami` and the MCP `status` show Game mode.
- `game.heal` fires when a player gets a heart back (a full regen bar, a revive, being let back in for the next round), in seated and watched rooms, with the new `hearts` count.
- `room.regen` and `game.regen` track your regen bar in seated rooms: the letters still needed, your alphabet run and how many hearts the bar can still give. `game.alphabet` fires when you finish an alphabet run.
- `turn.find()` and `room.find()` resolve the word the server picks for your turn without playing it. It's the same one word per turn as `answer()`.
- `minLength` on `answer()` and `find()` asks for a longer word than the room needs.
- `bot.comments.delete(comment)` and `bot.comments.pin(comment, on)` for comments on your own profile (and deleting your own comments elsewhere).
- MCP: `find_word`, `manage_comment`, `min_length` on `answer_turn`, and a channel note when you get a heart back.

### Changed

- A watched room's players carry their own `language` instead of the room's.
- The `local` target points `social`, `player` and `ws2` at production (`social.wordbomb.io`, `player.wordbomb.io`, `ws2.wordbomb.io`), with only the game server on localhost.
- The live connection pings the server every 15 seconds and reconnects when nothing comes back within 10, so a sleep or a network change no longer leaves it looking connected while the server aborts its games.
- Errors thrown in `game.on(...)` listeners go to `error` like handler and timer errors, instead of straight to `console.error`.
- When the live connection closes with 4429 (too many dropped game frames) or 4503 (bots switched off site-wide), it tries again after a minute instead of backing off, and `error` says why.

### Fixed

- A watched room no longer keeps a revived player marked as eliminated.
- AGENTS.md said Bot applications earn XP, coins and items from games. They don't, and never did.

## 2.1.0 - 2026-12-05

### Breaking

- `cpm` is gone from `turn.play`, `turn.answer`, `room.play`, `room.answer`, `room.type` and autoplay, and so is `autoplayer.cpm`. Everything that types takes one config, `typing: { speed, jitter, typos, typoPause }`: set it once with `WordBomb.connect({ typing })` and override it on a call with `room.type(word, typing)`, `play(word, { typing })`, `answer({ typing })`, `autoplay({ typing })` or the settable `autoplayer.typing`.
- `room.type(word, typing?)` takes the typing config as its second argument instead of `{ cpm, signal }`.
- `room.clearInput()` returns a promise that resolves true once the clear went out, and it stops typing still going in that room.
- `submit(word)` only sends the word `room.type` just finished typing this turn, once, and rejects with `INVALID` for anything else, so nothing gets answered without being typed. `play(word)` types and submits.
- Setting `autoplayer.typing` checks it like any `typing` and throws `INVALID` on a bad one, instead of failing every turn after.
- MCP `submit_word`, `answer_turn` and `autoplay` take a `typing` object instead of `cpm`. `submit_word` and `answer_turn` use the typing set with `autoplay` instead of 400 cpm.

### Added

- Typing that looks human: `jitter` varies each key's delay, `typos` is the chance per word of one typo on a QWERTY neighbour fixed with one backspace, and `typoPause` is how long that takes to notice. Out-of-range values are clamped, and anything that isn't a number throws `INVALID`.
- Limits no typing config changes: at least 50 ms between keystrokes, at most one typo per word, never more than the word plus one character in the box, typing stops the moment the turn ends or the room closes, and typing that wouldn't finish before the turn's deadline drops the typo and jitter and speeds up to fit.
- `friends.ready` fires with the friends online each time the list arrives after the live connection opens or reopens. `bot.friends.ready()` resolves the current connection's list, and without Bot it resolves `[]` at once.
- The `Typing` type.

### Changed

- `room.config` has `timer` and `regen`, and `room.settings` fires when they change.
- `bot.friends.online` is refilled from each new list, so friends who went offline while the connection was down drop out.
- `connect` opens the live connection once the startup state has loaded, so friends' names are known when the list arrives.
- `play` and `answer` resolve `busy` when a newer `type`, `play`, `answer` or `clearInput` takes over the input box while the turn is still on.

### Fixed

- `room.settings` could lose a setting: it sent `locked`, then `mode` and `language`, then every other key, each in its own message 300 ms apart, and the server drops settings messages closer than 250 ms, so network jitter could eat one. It now sends `mode`, `language` and the first other key in one message and each remaining key only after the server confirmed the one before. It resolves once every change is in, and calls on one room queue.
- 28-character user ids of older accounts are treated as ids again, not usernames.

## 2.0.0 - 2026-12-04

Ships with the Word Bomb applications update. There's no compatibility layer, so update your code together with the package.

### Breaking

- ESM only. The CommonJS build is gone, so load the package with `import`.
- Needs Node 22.12 or newer.
- `bot.capabilities` is `{ seat, events }`. `bot` was renamed `seat`.
- One word, `language`, everywhere. Every `locale` option and field is now `language`, and `WORDBOMB_LOCALE` is now `WORDBOMB_LANGUAGE`.
- One event surface. Room events fire on `bot` for seated and watched rooms alike, and `room.watched` tells them apart. Watched rooms open with `room.joined` and close with `room.closed`, the same pair seated rooms use, instead of `room.open` and `room.close` on `bot.watched`.
- Commands are defined and handled in one place with `bot.command(def, handler)`, and `reply("text")` takes a plain string. The `command` event fires only for names without a handler, and `command` and `button` no longer fire on room objects.
- `CommandInteraction` and `ButtonInteraction` are no longer generic. `user` is `{ id, name }`, the invoker's `Player` is `member`, `room` is null in DMs and `dm` is new.
- `GameRoom`, `WatchedRoom`, `Rooms`, `Commands`, `Users`, `Dms`, `Friends`, `Comments`, `OwnProfile`, `Notifications`, `Cosmetics`, `Words`, `Autoplayer` and `ImageSlot` are exported as types only, with no public constructors.
- Removed exports: `Watched`, `Lobby`, `ROOM_EVENTS`, `WATCHED_ROOM_EVENTS`, `TARGETS`, `resolveTarget`, and the types `AnyRoom`, `WatchedEvents` and `RoomEvents` (use `Room`, `GameRoomEvents` or `SharedRoomEvents`).
- Removed from `bot`: `bot.watched` (use `bot.rooms.watched` and `bot.on`), `bot.lobby` (use `bot.rooms.list()`), `bot.http`, `bot.realtime`, `bot.token` and `bot.target`. `bot.rooms.all` and `bot.rooms.get` include watched rooms.
- `room.locale` is `room.language`, `room.myLocale` is `room.myLanguage`, `turn.locale` is `turn.language`, `WordList.locale` is `language`.
- `toggleSpectate()` is `spectate(on)`. `settled()`, `raw` and `sessionId` are gone from `GameRoom` (use `room.me.sessionId`).
- `profile.comment` and `achievement` events are gone: use `notification` and its `kind`. A game message in a DM fires `chatgame.invite`, and a DM command doesn't fire `dm.message`.
- `dm.send`, `dm.sendToChat` and `DirectMessage.reply` resolve the message id. `bot.friends.online` values are `{ name, status, room }`. `Profile.clan` is `{ id, tag } | null`.
- Text over a limit throws `INVALID` instead of being cut short (chat 255, DMs 400, comments 500), and so do out-of-range `rooms.create` options. HTTP 400 maps to `INVALID`. A masked prompt on `turn.answer` is `NOT_FOUND`.
- MCP `spectate` takes `on`.
- User ids are recognised as 17 to 20 digits (and, since 2.1.0, 28-character ids of older accounts); anything else is a username.
- Embed URLs over 1024 characters throw `INVALID`.

### Added

- `WordBomb.connect()` with no arguments reads `WORDBOMB_KEY`, `WORDBOMB_TARGET` (default `prod`) and `WORDBOMB_LANGUAGE`.
- `connect` options `autoplay`, `acceptFriends` and `followInvites`.
- A DM whose text is `/name args` for one of your commands runs the same handler, with `cmd.dm` set, and `reply` answers in that DM.
- Typed reads for matches, a single match, achievements, rank history, leaderboards, clans and collections.
- `bot.profile.update` sets `tags` and `page`.
- Select menus in embeds. The `button` event carries the picked `value`.
- Join and play DM chat games: `chatgame.invite` (direct chats only), `bot.chatGames`. Finished games leave `chatGames.all` and stay reachable with `get(id)` for rematches.
- `bot.clans.search` returns `ClanSummary[]`; `bot.clans.get` returns the full `Clan` with members.
- Events `game.countdown`, `game.finished` and the match id on `game.end`.
- `bot.commands.flush()`, `room.autoplayer`, and string `post`.
- MCP tools `matches`, `match`, `leaderboard` and `chat_game`; `update_profile` takes `tags` and `page`.
- Ten new examples: host, quiz, setup, notifier, profile card, seated and watched together, persistent rooms, DM commands, chat game and a plain JavaScript bot.

### Changed

- A private message refused because its player is on their live turn is sent again once the turn moves, within the reply window for replies and 30 seconds for posts. Past that it throws `TURN_LIVE`.
- Background errors go to the console when nothing listens for `error`.
- Internal caches are bounded.
- Releases are published from GitHub Actions with npm provenance.
- Examples import `@wordbombio/sdk`, and `npm run example <file>` runs any of them.

## 1.0.0 - 2026-12-04

### Breaking

- One account type. Bots and applications merged into the application, with two toggles on its Settings page in the Applications tab: Bot (sits in rooms like a player) and events (gets live game events from the rooms of players who installed it).
- `bot.kind` is gone. `bot.capabilities` (`{ bot, events }`) comes from the login token, and the `capabilities` event fires when the owner flips a toggle.
- App rooms are now watched rooms: `bot.apps` is `bot.watched`, `AppRoom` is `WatchedRoom`, `APP_ROOM_EVENTS` is `WATCHED_ROOM_EVENTS`, and `AppEvents` and `AppRoomEvents` are `WatchedEvents` and `WatchedRoomEvents`.
- The key variable is `WORDBOMB_KEY`, no longer `WORDBOMB_BOT_KEY`.
- `APP_NO_ROOMS` is replaced by `BOT_OFF`, and `bot.notify` without events throws `EVENTS_OFF`.

### Added

- An application with Bot and events can sit in a room it also watches, and its posts there reach the whole room.
- When a toggle changes, the server drops the live connection and the package logs in again by itself. A call that needs a capability it doesn't see yet logs in again before refusing, at most once a minute.
- Turning Bot off takes the application out of every room (`room.closed` with reason `botOff`).

## 0.3.0 - 2026-11-30

### Added

- `turn.answer({ cpm })` plays a word the server picks for your own turn, in any language, so a bot needs no dictionary. It throws `NOT_FOUND` when no word fits, `NOT_YOUR_TURN` when the server hasn't seen your turn after 2.5 seconds, and `WORDS_DOWN` when lookups are down.
- Autoplay works without word lists. Lists are optional and tried first, and it falls back to `turn.answer()`.
- Word counts: `room.wordsLeft(syllable)` for what still fits in a room this game, and `bot.words.count(syllable, language)` for the whole dictionary.
- `turn.minLength`, and `"endsWith"` for `turn.match`.
- `signal`, an `AbortSignal`, on `turn.answer`, `turn.play` and `room.type`.
- MCP tools `answer_turn`, `words_left` and `word_count`.
- `examples/simple.ts`, the smallest bot.

### Fixed

- `turn.matches` and `words.candidates` read two-part (`AB+CD`), banned-letter (`AB!XYZ`) and exact-length (`AB=8`) prompts the way the game does.
- Autoplay's `stop()` drops a word it's still typing or waiting for, and autoplay only picks words it can type at `cpm` in the time left.
- A submit still waiting for its answer when the turn ends returns `turnOver`.

## 0.2.0 - 2026-11-29

### Added

- `REPLACED`: when another process logs in with the same key, it takes over the live connection, and this one stops reconnecting.
- `friend.request` also fires on connect for requests sent while the bot was offline.
- `room.server` carries `args`, the values of the server notice.

### Changed

- The server checks button presses, so buttons on messages sent before your process restarted keep working.
- Calls made while the live connection is still connecting wait up to 8 seconds for it.
- App room players' hearts and spectating update live, and `eliminated` is set for players already out when watching starts mid-game.
- `rooms.join` throws `INVALID` for anything that isn't a 4-letter room code, before a request goes out.

## 0.1.0 - 2026-11-03

First release.

- Bots that sit in rooms like players: join, create and host rooms, play turns from your own word lists or with autoplay, spectate, and come back after dropped connections and server restarts.
- Applications that players install: app rooms with a server-truth stream of game events, posts and in-game notifications.
- Room chat, whispers, slash commands, embeds and buttons, DMs, friends, invites, profile comments, notifications, avatars, banners and cosmetics.
- An MCP server, so an AI agent can drive a bot.
- The `wordbomb` CLI: `init`, `whoami` and `mcp`.
- MIT license and acceptable use rules.
