# Changelog

All notable changes to `@wordbombio/sdk`. Versions follow [semver](https://semver.org).

## Unreleased

### Breaking

- `bot.capabilities` is `{ seat, events, mode }`, with `mode` the new Game mode toggle.
- `bot.words.count(pattern, { language, edge })` replaces `bot.words.count(syllable, language)`. The pattern reads banned letters (`AB!XY`) and exact lengths (`AB=8`).

### Added

- Game modes: with Game mode on, `bot.mode({ kit }, handler)` runs the game of every room whose host picks the application, and players' clients draw it with the kit (the first is `dungeon`). Each room is a `HostedGame` with its players, a public `state` and a private `view(sid)` per player, synced as diffs every 50 ms (`syncMs`), one-shot `emit`, `end(ranking)`, and `join`, `change`, `leave`, `start`, `stop`, `input`, `submit` and `close` events. Games carry on across reconnects, a restarted process gets them back with their last state (`resumed`), and the package holds updates to the server's rate and shape limits, sends a change whole when that's smaller or it touches more than 512 values, and sends a state or view whole again when the server drops an update.
- The Words API for games: `bot.words.syllables`, `anchors`, `pick` and `info`, and `edge` on `count`. Count windows take `[min, 0]` for no upper bound, at most 2 calls run at once (the rest wait in a queue), and with Game mode a `count` pattern is one part of 1 to 4 letters, optionally `!` and up to 3 banned letters, and optionally `=N` at least 2 longer than the part (two-part counts come from `anchors`).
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
