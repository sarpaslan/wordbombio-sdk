# Changelog

All notable changes to `@wordbombio/sdk`. Versions follow [semver](https://semver.org).

## 5.24.1 - 2026-12-31

### Changed

- `input.tap(button)` is a press of its own while the button is held: the step sees it let go for one step and pressed again, so a second finger on the same touch button, or on a button a key holds, counts. It did nothing before, so call it once a press and not for every repeated `keydown`.
- The first tab of `preview --mode` is a player called Mia instead of "You", because every tab sees that name.

### Fixed

- Two players whose entities got on each other at the same moment at a high ping: the second one was corrected, which could throw them a few units. Now they ride on their own screen until they see the first one, and nobody is corrected.
- Another player's entity flickered for a frame when it got on or off something that moves, most of all something of your own, by as much as that covers in both players' lag. It slides over now.
- A player's entity jumped when the thing it rode on turned out to be somewhere else in the same step it let go.
- Somebody riding one of two entities that got on each other at the same moment could be thrown far away, for everyone.
- An entity of a player who rides something read that ride one way on their page and another way in your process when two players got on each other, and was corrected for it.

## 5.24.0 - 2026-12-31

### Added

- `w.take(entity)` in a world's `step`: a ball a player kicks or a barrel they throw becomes theirs from that tick, so it moves on their screen in the same frame at any lag. `w.release(entity)` gives it back to `tick`. A kind allows it with `takes: true`, and worlds without one send the same bytes as before.

### Changed

- A client of many modules opens sooner, most of all at a high ping: the package puts a `modulepreload` link for every module your page imports, `_sdk/world.js` included, in your `index.html`, so the browser fetches them side by side instead of one import after the other. A page with an import map or a `<base>` stays as it is, and so does one without module scripts.

### Fixed

- When a player's `step` set the `parent` of something else that player owns, their own screen kept drawing it at its old place.
- When your process went down twice within about a second, pages with a high lag could run ahead of it and lose some of their commands for minutes.
- After a correction got lost on the way and the thing it was about was removed, that player's page was never corrected again until it reconnected.

## 5.23.0 - 2026-12-31

### Added

- `leave` has `lost: true` when a Discord Activity player's connection broke and they didn't come back in time, as after a crashed page. Somebody who closes the page leaves without it.

### Changed

- A Discord Activity signs in over the connection it already has, so people are in the game sooner.
- An iPad with a trackpad counts as a touch device in `_sdk/pace.js`, also when its browser says it is a Mac.
- Unchanged views and quiet pages cost less processor time.

### Fixed

- A world went on only at the next input after an error while it sent its news. It keeps ticking now.

## 5.22.0 - 2026-12-30

### Added

- `activity` in `bot.mode` also runs your mode as a Discord Activity of its own, in the same process: people who launch it in Discord play in the same shared game as Word Bomb's rooms, with their Word Bomb accounts and full avatars, and without the game server's limits. For applications Word Bomb runs itself. See Discord Activities.

## 5.21.0 - 2026-12-29

### Added

- `wb.spell(text)` reads a typed word like Word Bomb's server does, in any of its languages, and `wb.letters(word)` cuts one into its tiles, so your page can show and check a word before the verdict: `wb.solves(wb.spell(typed), prompt)`. See Your client.
- `music: true` in `wb.playLoop` and `wb.playSound` plays a file of yours at the player's music volume, and a number there is the level of your game's own music control, which then decides even with Word Bomb's Music at 0. `wb.musicVolume` and `wb.masterVolume` are for an audio graph of your own, and `volume` fires for all three. See Music of your own.
- `_sdk/look.js`, `@wordbombio/sdk/look`: `createLook` for first-person games. It catches the mouse and asks again when a browser refuses, turns the view with the mouse or a finger next to a floating stick, slows down with your field of view, takes a mouse plugged in later, and lets go of everything when the page loses focus. See First-person games.
- `_sdk/pace.js` and `@wordbombio/sdk/pace` pick the picture quality of a WebGL game: a first guess from the graphics chip, a resolution that goes down and up while people play, a hint when your game should lower its own quality, half the frames on a phone nobody touches, every frame of a phone's fast screen for a game that asks with `fast: true`, and a `?stats` readout. A steady frame rate lock like a battery saver's lowers nothing. See Picture quality.
- `bot.stopWith(save)` ends your process cleanly on Ctrl+C and when pm2, Docker or systemd stops it: it closes the bot, so waiting scores go out, runs your last save and exits, all within 1.5 seconds or the `ms` you give. See Stopping.
- `@wordbombio/sdk/store` keeps what your players earned in a file: `openStore(path)` gives `load`, `save`, `forget`, `expire`, `flush`, `copy` and `close`. It gathers writes for a second and tries failed ones again, makes a copy every day and keeps 7, goes back to the newest good one when the file or one player's data is damaged, and takes your players over from an older JSON or SQLite file. It needs Node 22.16. See Saving player data.

### Changed

- The preview reads words like a room does: `corazón` arrives as `CORAZON` in Spanish, and characters that are no letter of the player's language are left out. A `--words` file is read the same way.
- `submit` in `createTestGame` reads words the same way: `t.submit("s1", "corazón")` gives your handler `CORAZON` in Spanish. A `word` you pass as its verdict stays as it is, so pass one in tests of a mode with `bot.language`.
- Space types a space in the preview when you open it with `?language=vi`, as in a room. It typed a hyphen there too.
- The preview catches the mouse again after chat like a room does: once Escape is up, and with the options your page asked for. It asked while the key was still down, so the browser let go of the mouse again.
- In the preview an error in a `requestAnimationFrame` loop costs a frame and not the loop, and there is no WebRTC, as in a room.
- The preview's simulated players have Word Bomb's own language codes: `vi`, `ja`, `ru` and `ar`, not `vi-VN`, `ja-JP`, `ru-RU` and `ar-SA`.
- You no longer take accents off before `wb.submit`. Word Bomb's server does it in the player's language.
- Word Bomb looks after four more things in every hosted client, without an update of the package. See Your client.
  - Sound a phone call or a locked screen stopped comes back on the next tap or key, or when the page is visible again.
  - A page that lost one of its script files on the way loads again, twice at most.
  - A page whose large WebGL canvas lost its context loads again when it doesn't handle `webglcontextlost`.
  - `devicePixelRatio` has a ceiling once your page shows a large WebGL or WebGPU canvas.
- `fetch` with a `signal`, with a plain `Request` or inside a worker keeps your own files in the player's browser cache too. They downloaded again on every open.
- Word Bomb may open your page before the first match, hidden, while players wait, so the match begins without a loading wait. `wb.ready` resolves then with `wb.started` false, and `start` fires when your page shows. Until then a field you `focus()` waits for the keyboard and a `wb.playLoop` waits to play. Every page is silent until `wb.ready`, one opened during a match too. Start music and countdowns on `start`. See Your client.
- `target: "local"` uploads clients to a modes Worker on `http://127.0.0.1:8791` instead of the live one. It is for Word Bomb staff only.
- `bot.close()` closes your games first, before it waits for any answer, and sends waiting scores at once. It could take a second longer when some had just gone out. Scores whose request had failed are tried at once, and once more at their own time. Scores your games submit in their `close` go out too, and a second call waits for the first.

## 5.20.0 - 2026-12-28

### Added

- `wb.stop()` ends the match from your client, the same as Word Bomb's Stop game button: Word Bomb asks the player to confirm first. Only the room's host may, so `wb.canStop` and the `canstop` event tell you when to show the button. In the preview the first tab is the host.

### Fixed

- The preview's card picks the language of a label like Word Bomb does. A label with `en` showed another language to a player with `en-US`.
- The preview's card shows a detail that is `true` or `false` as On or Off, like Word Bomb's match history.
- The preview still hears saves after a build deleted your client's folder and made it again, or swapped it for another one. It ignored every later save in that folder, and a deleted one on Windows also made it ignore saves of your mode and kept a processor core busy.
- The preview waits for the client's `index.html` before it reloads your tabs, so a build that empties the folder first no longer leaves them on a missing page.
- The preview starts your mode again when a file it loaded comes back after a build or a branch switch deleted it. The mode stayed stopped until your next save.
- A log or a database that's written all the time next to your mode's file no longer keeps the preview from hearing saves, as long as you don't `--watch` that folder.
- `watch: true` hears saves in a client folder that was swapped for another one.

## 5.19.0 - 2026-12-26

**One world for many rooms.** With `shared: true` everyone who picks your application, in any room, plays in one game that goes on while rooms come and go. Give your kinds `near`, and each player gets what is around them, the nearest at the full rate.

```ts
import world from "./client/world.js";

bot.mode({ client: new URL("./client/", import.meta.url), world, shared: true }, (game) => {
  game.on("join", ({ player }) => game.world.spawn("hero", { owner: player.sid }));
  game.on("leave", ({ player }) => game.world.drop(player.sid));
});
```

Existing modes run as before.

### Added

- `shared: true` in `bot.mode` makes one game of all rooms: the handler runs once, `game.players` has the people of every room with a running match, `game.rooms` the rooms, and views, events, messages and the world go to players of any room. `createTestGame` and the preview (`?room=b`, `--rooms n`) run it too. See Games shared by rooms.
- Crowds in shared games: each player gets the nearest things at the full rate and the rest slower, inside `budget` KB a second (default 8, in the world definition), and `world.prefer((entity, sid, distance) => number)` says what matters more.
- `game.touch(sid)`: after its first call that player's view is compared only when you touch or replace it, for games with many players.
- `player.room`, `game.rooms`, and `room` in `start`, `stop` and `options`. In a shared game `game.details` goes on every room's match.
- `world.player(sid)` in the page, with `meet` and `part`: name, language and look of everyone who owns something in sight of a player in a shared game.
- `?players=n` and `?user=n` in the address of the preview, and up to 32 `--players` with `--mode`.
- `world.on("moved", { entity, x, y, z })` in the page: your process moved an entity of the player's own.
- `?insets=top,bottom` in the preview's address stands in for a phone's keyboard.
- `game.wire` and `createWire` from `_sdk/wire.js`: messages up to 1 MB that arrive whole, in order and once, both ways, with or without a world. They wait until the page is ready, carry on after a reconnect, never hold up state or movement, tell you when a player is gone and how much still waits. The `wire` event says when a page is ready for them, and `page(sid)` plays a player's page in tests.
- The preview's page shows why a room would refuse your client. A client over 300 files is told how many it has and which folders hold the most.
- `?spectate` in the preview's address opens a tab as a spectator.
- The preview starts your mode again when a linked `@wordbombio/sdk` is built again, and refuses to start when another program has its port on `localhost`.
- `createTestGame` players take a `userId`, so a test can have someone leave and come back.
- `near` on a world's kind sends its entities only to players within that many units, with entities coming and going as players walk, and `world.focus(sid, target)` for spectators and cameras. With 8 players spread over 300 moving entities a player gets about 1 KB a second instead of 38. Players who stand together share their frames. Worlds without it are unchanged.
- `keep: false` on a world's kind leaves its entities out of what's kept for a restart of your process, for props and creatures your handler makes again itself.

### Changed

- A burst of more than 60 `wb.send` and `wb.submit` messages at once waits in line, up to 60 of them, instead of being lost, and both return `false` when one is refused (nothing otherwise). The console and `createTestGame` say once for each name when it goes over 60 a second. In real rooms it starts with the next version of Word Bomb's page runtime.
- A page that misses frames of the world gets only those again. Before, it asked for the whole world, at most every 2 seconds, and one lost piece of a big world meant starting over, so on a bad line players could wait many seconds or for ever.
- `authority: "player"`: `world.set` sends the owner only the keys it names. Before, every `set` pulled the player back by their lag and reset their `own` fields, and a `set` every tick froze them for everyone. A world with such a kind that 5.18 or older kept for a restart starts fresh the first time, and players with its page still open are told to reload.
- `limit` of a kind gets a fourth argument, the seconds since the last position your process took.
- The error for a world over the 16 KB that can be kept names the kinds that take the most, and says that a restart brings back the last one that fit.

### Fixed

- A player who stood still could stay in the old place when the correction was lost twice.
- The preview no longer opens a console window when it was started without one.
- A player put on something your process made at the same moment no longer flashes far away on the others' screens.
- The preview: a page opened after `@wordbombio/sdk` or your world definition had changed under a running preview never got its world. It now gets the SDK files your process runs, and a definition that differs starts your process again or reloads the page, once.
- A client uploaded while your process runs always holds the SDK files that process started with, also when the package on disk was updated since.
- The preview notices when hundreds of files change at once. Windows then doesn't say which ones, and it could miss them all.
- The preview fires `leave` for the last player too, before `close`, as a real room does.
- With `--no-watch` the preview says when the client's files on disk are newer than your process. When your process stopped there, saving its code or opening a page starts it again.
- The preview no longer stops with "patch at [...] rejected" when a page opens a room again right after everybody left it. Updates of the room before are ignored, and one that doesn't fit makes your process send the whole state again.
- The preview waits up to 2 seconds for its port, so one started right after another was closed no longer says that it's taken.
- The preview says only once, and not on the page, that a client is too big when your `package.json` has a script that packs it.
- The preview gives every `?room=` name its own room. One with a colon, a space or another such character opened the default room.
- A page that had half of a big world when your process restarted could put the old half and the new one together, with wrong entities and a clock ahead of yours, so your process refused what that player reported.
- A player who came back, lost a frame or changed zone while much of a zoned world was moving could wait many seconds for the whole world, or for ever. It goes out within about a second now, also when your other rooms send nearly all your application may.
- A client whose code is minified or bundled no longer logs that the app runs a different world definition. The warning shows only with `watch: true` and in the preview, for a client folder that has the world file unpacked.

## 5.18.1 - 2026-12-26

### Changed

- The world library a page downloads as `_sdk/world.js` is half the size, about 24 KB instead of 48 KB compressed. It is minified and holds only the page's half, what `wb.world` uses. The whole library is still `@wordbombio/sdk/world`.
- A world costs your process about a third less time per tick, most with many entities that read each other through `all` and `each`.
- A page spends a little less time per frame drawing a world.

### Fixed

- An input with two keys, like W and the up arrow, let go when either came up while the other was still held. It stays held until the last one is up.
- On a Mac, a key let go while Cmd was down stayed held.
- Events waiting when your process got stuck for over a second were dropped without a try, with an error that blamed the rate limits. They go out once it runs again.
- A world that comes back after a restart waits once more for its kept state when your process was stuck in that moment. It used to start empty.

## 5.18.0 - 2026-12-25

### Added

- `npx @wordbombio/sdk preview client --mode preview.ts` runs your mode's real handler next to the page, for modes with or without a world: every tab is a player, tabs can leave and come back, matches start, stop and end with their results, hosts' options work, and saving your code starts it again in the same room with `resumed` true. `--words` checks words against your own list, `--seats` sets the room's seats, `--watch` and `--no-watch` pick what a save restarts (see Previewing a mode in AGENTS.md). `--host` works as before.
- `?volume=` in the preview's address sets `wb.volume`.
- `game.seated`: the players who aren't spectating.
- `wb.stopSound(path)` cuts one of your own sound files short, and `wb.playSound(path, { pan })` plays it from the left (-1) to the right (1).

### Changed

- `game.end` and `game.abort` try again by themselves, every 3 seconds while the match runs, when the game server can't be reached, doesn't answer or asks to slow down. They used to reject with `GAME_SERVER_DOWN`, `TIMEOUT` or `RATE_LIMITED` for you to retry. A retry of your own still works and is no longer needed.

## 5.17.0 - 2026-12-25

### Added

- `wb.setFullscreen()` makes a mode's page cover the whole game area, under Word Bomb's top and bottom bar too. The bars lose their background, and their buttons stay on top and keep working. `wb.fullscreen` says whether it's on.
- `wb.safe` and the `safe` event: how much of each edge of your page a notch, Discord's buttons or Word Bomb's bars cover, also as the CSS variables `--wb-safe-top`, `--wb-safe-right`, `--wb-safe-bottom`, `--wb-safe-left`, `--wb-bar-top` and `--wb-bar-bottom`.
- The preview has them too, and `?safe=top,right,bottom,left` in its address adds a phone's safe area.

## 5.16.1 - 2026-12-25

### Added

- A world's `reads` picks where a `step` reads other moving entities: `"fresh"` (the default), about 0.05 seconds ahead of the picture, or `"drawn"`, exactly where the player sees them.

### Changed

- A `step` reads others about 0.05 seconds ahead of the picture again, as before 5.16.0. Reading them as late as they are drawn made bodies that push, stack or queue climb onto each other. A game where players aim sets `reads: "drawn"` to keep the hits of 5.16.0.

### Fixed

- A page makes about a third less garbage a frame when a `step` looks at many entities.

## 5.16.0 - 2026-12-25

### Added

- World inputs take `aim`, an angle 256 times finer than `angle`, for games where players shoot or point at things far away.
- `w.add(entity, field, amount)` in a `step` changes a number by an amount, so the hits of several players on one monster all count. Writing `mob.hp -= 10` keeps only the last of two hits that cross on the way.

### Fixed

- When a player's `step` changes only fields of something that moves, like the `hp` of a running monster, it keeps moving on their screen. It used to stop there until the answer came back, and their next `step`s read it somewhere else than they saw it.
- Each value a `step` changes on another entity waits for its own answer. A push used to keep the whole entity still on that player's screen for as long as they kept hitting it.
- A `step` reads other entities where they are drawn. It used to read them about 0.05 seconds ahead of the picture, so a shot aimed right at something running could miss it.
- At 30 updates a second and over 0.3 seconds of lag, a replayed `step` reads other entities where the first run did.
- A `step` that runs again after a correction no longer sees changes it made to other entities later on, which made a player's own counter drop for a moment.
- In the preview, the host file and the page share one copy of the client's modules. A hook the host file put on the shared world module, like a monster's brain, did nothing there.
- `createTestGame` no longer reports `Math.sin` and the like in a `tick`, which only your process runs.
- `world.get`, `world.all` and `world.position` in your process give the current place of an entity whose kind has `at`, and so does its own `tick`. They used to give the place it was created at, so a bomb went off in the thrower's hand.
- A world that comes back after your process restarts is at most about 2.3 seconds old. It could be 3.5 seconds old, because each saved copy often waited for the next chance to go out.

## 5.15.1 - 2026-12-23

### Fixed

- A page uploads no more than usual once something a player pushed lies still. It used to send about twice as much until that entity was gone.

## 5.15.0 - 2026-12-23

### Added

- `w.cue(name, entity)` makes a cue about another entity, like a pot a runner smashed, also one removed or spawned in the same step. The player who made it hears it at once, and `undo` names the same entity.
- The preview's host file gets a third argument, `game`, with a hosted game's `state`, `view`, `emit`, `on`, `after`, `every` and the rest, so it can send events to the page and answer `wb.send` and `wb.submit`.
- `preview --still` keeps the simulated players from wandering, and `preview --avatars` gives everyone an avatar look.
- `input.stick` has `pull`, how far the finger is from the origin, also past the rim.
- `input.bind` takes Ctrl and Alt as game keys when you bind them (`ControlLeft`, `AltLeft`), and your other keys count while they're held. Without that, keys with Ctrl or Alt still go to the browser.

### Fixed

- A `parent` that doesn't exist (any more) is refused, and `error` says so once. The entity used to jump to 0, 0 or to its offset from the missing parent. `set` keeps the old parent and place, and `spawn` makes the entity without a parent.

## 5.14.0 - 2026-12-23

### Added

- The preview plays your own sound files, and `wb.loadSound` works there.
- `end` with `holdMs` also leaves the results with game servers that can keep them, so a match still ends with them when everyone leaves at once or your process goes away during the hold.

### Changed

- The preview refuses what a room refuses: input names and data, long words, byte frames, buttons and popup options. It also blocks other servers, storage, cookies and inline event attributes.
- Test games throw for inputs a page can't send, trim text like the server, stop when nobody is left seated, and rank only who played.
- When one event name floods a game's queue, its own events are dropped, not rarer ones.
- `end` with `holdMs` sends the results early when only one seated player is left.
- `end` and `abort` are refused when no match is running, so they can't end the next match.
- Mistakes in a world's definition, steps and values are named once, with what to change.

### Fixed

Worlds:

- A page that missed the last frame before everything went quiet no longer waits for its own entity, a removal or `world.data` until something moves. A quiet world sends an empty 4-byte frame, every 16 seconds at most.
- A correction that gets lost on the way is sent again.
- When the last position a page reports before standing still (`authority: "player"`) gets lost, the page reports it again after a second.
- A change a player's page showed ahead of time and your process never made is taken back, also when their `authority: "player"` entity was corrected meanwhile. It could stay on their screen for good.
- A player who has stood still and gets a small push no longer slides back over their last steps first on other screens.
- A correction of one of a player's entities no longer throws away what their page reports about another (`authority: "player"`), which left it in the wrong place on every other screen.
- A player you put in a zone and move or stop at the same time gets the whole world once, not twice, and what you set stays.
- A player your process places or stops, who then stands still, no longer sends input again and again for 2 seconds and then loads the whole world once more.
- A player your process moves while they stand still, in a kind with a `speed`, jumps there on every screen. Others could see them slide there, through walls too.
- Someone without an entity, like a spectator, sees kinds with an `at` move every frame, not once per tick.
- `tick` of a player's own entity matches where it is drawn while their page waits for the app to catch up.
- When the frame budget runs out with several zones, all of them slow down and take turns, instead of the same players missing frames over and over.
- Another player whose connection stalled no longer shoots across the screen when it comes back. They walk to their place at a bit over twice their own speed, in kinds with a `speed` too.
- A page that missed a frame or two turned `ready` false or stopped its own player. It plays on now, and `reconnecting` turns true only after a second.
- After a stall, a page sent its waiting input so fast that the server dropped part of it. It sends less often while nothing gets through.
- One long stall no longer draws every other player up to a second in the past for the next ten seconds.
- A player who stopped during a bad connection no longer sees themselves in a different place than others do.
- After a process restart of under a second, players' input no longer runs late.
- A page refused for a different world definition joins once your process runs the matching one, without a reload.
- When 12 or more players were placed at once, some saw their own move up to a quarter of a second late. Frames for one player or zone now count against that player's budget, so worlds with several zones no longer lose frames either.
- In a world older than 9 minutes, players who joined could walk through things on their screen, and a player who had stood still that long could not move after reconnecting.
- `world.zone` with the zones a player already has no longer sends them the whole world again.
- An entity woken in a quiet world no longer runs five ticks at once.
- A process that stood still for a second no longer stops and corrects every moving player.
- A world back from a restart waits 2 seconds before it saves again, so the server no longer refuses that save.
- A connection that gets slower no longer makes the player's own entity twitch back.
- A tab that comes back no longer fires every cue it missed at once, and a press from before the player had an entity does nothing.
- Removing an old `input.bind` after making a new one no longer turns the new keys off.
- `authority: "player"` entities slowing to a stop no longer show as reconnecting.
- `world.data` is `undefined` again when the new world has none.
- A `limit` that throws fires `error` once instead of on every report, and `error` says when a world is too big to reach players who join (about 50 KB).
- Worlds take about half the processor time per tick.

Games and rooms:

- `lateJoin` is sent again until the room has it, so a lost message can't keep a room closed. Closed rooms no longer cause errors.
- The app says hello again when the game server gives no answer, and gives up on connections that never open.
- Hosted games and their worlds no longer freeze when the computer's clock is changed while they run.
- Kept bytes the server dropped are sent again.
- `end` gets through while a game sends at its limit.
- Logins are spaced and retried, so quick restarts no longer fail with 429, and a refused login during a client upload is reported as itself.
- The client uploads only while Game mode is on, and at once when it is turned on.
- Refused prompts are named by language and example, and a feeder call that hangs no longer blocks its room.
- Dropped rooms are rejoined with one line of tries, and not after `rooms.leave`.
- `off` removes listeners added with `once`.
- The live connection tries again when it opens and the server never says it's ready.
- `solves`, `WordList` and turn matching compare Korean words by their letters, like Word Bomb.

Tools and docs:

- The preview applies a player's key bindings, keeps held chat keys out of your game, and calls late `wb.on` listeners after your code, like a room. Its bar buttons respect `off` and `cool`, keep the keyboard in your game, and can be set before the page has loaded.
- A preview port that's taken says so and names `--port`.
- `createLane` counts frames to listed players per player, as the game server does.
- The MCP server answers DM commands after 14 seconds too.
- The README's first mode lets players type, and its world example shows how to preview it.

## 5.13.0 - 2026-12-23

### Added

- `wb.chat`, the parts for talking while playing, with any look you like:
  - `wb.on("chat", ({ player, text, mine }) => ...)` hears every line this player's chat shows from someone in the room, and `wb.chat.send(text)` says one from a field or a button of yours.
  - `focus()` and `blur()` move the keyboard between your game and Word Bomb's chat box, with `focused` and the `chatfocus` event. A pointer lock comes back by itself.
  - The player's chat key works from inside your game. `setKey("Enter")` adds one of yours, and `setKey("Enter", onPress)` runs your own code instead.
  - `open()` and `close()` show and hide Word Bomb's chat panel, with `opened` and the `chatopen` event.
- `wb.insets` and the `insets` event: how much of your page a phone's keyboard covers.
- All of it works in `wordbomb preview`, where simulated players answer.

## 5.12.0 - 2026-12-23

### Added

- `restart()` on a test game: the same room opened again as after a restart of your process, with `game.resumed`, the state, the views and the world it had, so a test can check that your mode carries on.
- `wordbomb preview` has `wb.focused` and the `focus` event, and a bar button's `key` works there.

### Changed

- `wordbomb preview` throws for popup text a room refuses, like a text over 300 characters, instead of showing it.

### Fixed

- `game.details` set many times in a few seconds could lose the last list. One list a second goes out now, always the newest, and the one still waiting goes out before the match ends.

## 5.11.0 - 2026-12-23

### Added

- `game.details`: up to 4 lines of your own on the match's history page, like the level the players reached. The last list you set counts, however the match ends.

## 5.10.3 - 2026-12-23

### Fixed

- Another player's `angle` fields turn smoothly from one update to the next, the short way round, like their position. They changed only when an update showed, so a camera looking through someone's eyes turned in steps.

## 5.10.2 - 2026-12-23

### Fixed

- Something your own entity's `step` picks up, puts down or hands on by setting its `parent` shows in the right place at once. Until your process answered, the page got the new `x` and `y` with the old `parent`, so a key you just took was drawn near the world's origin for a moment.

## 5.10.1 - 2026-12-22

### Fixed

- Your own entity no longer jumps on its own screen when its `parent` changes, like a player who hops off a moving friend or lets go of a cart. What it rides on is now drawn at the same moment its `step` reads it, and any difference left glides out instead of cutting. A real teleport (past the kind's `speed`) still cuts.

## 5.10.0 - 2026-12-22

### Added

- `w.tickOf(entity)` in `step`, `tick` and `at`: the tick an entity's position and fields are from. Another player's entity is read where this player saw it, and this says how long ago that was.

### Fixed

- A new entity no longer runs commands sent just before it was spawned with the `world.data` of that earlier moment. A player spawned into a new level could fall or die in the old one.
- A late command reads the `world.data` of its own tick when that data was set more than two seconds earlier. It read the newest data instead, on the screen and in your process.
- A teleport cuts for everyone when the whole world was standing still before it, instead of sliding there.

## 5.9.0 - 2026-12-22

### Added

- `entity.tick` in `world.entities`: the moment an entity's picture shows, in ticks with fractions. Other players' entities are drawn a little in the past, so this is what to compare a moving hazard or a field timer with.

### Fixed

- An entity of a kind with a `speed` that teleports after standing still cuts to its new place too, instead of sliding there.

## 5.8.0 - 2026-12-22

### Added

- A kind's `speed` now works for every `authority`: an entity that moves further between two updates than that speed allows (a teleport, a respawn, a portal) cuts to its new place on every screen and in the positions a `step` reads, instead of sliding through everything between. Kinds without a `speed` glide as before.

## 5.7.3 - 2026-12-22

### Fixed

- A player whose entity has many fields (about 25 or more, counting `own`) could stay out of sync for seconds: the check that finds a wrong guess didn't fit in one upload with their moves and was dropped. It now goes up in parts, position and `parent` first, so any kind is checked about once a second.
- A player who stopped moving while out of sync stayed that way until they moved again. One last check now goes up after the last move.
- A `parent` refused because two entities took each other is corrected on that player's screen within a round trip instead of at the next check.
- An entity whose parent used to ride it could be thrown away in your process when a step read the older positions. It now lets go where it stood, as it already did on the player's screen.

## 5.7.2 - 2026-12-22

### Fixed

- Two entities that took each other as `parent` at the same moment could be thrown far away, for everyone. The refused one now keeps its old parent and stays where its step put it, on both halves and on every screen, and a client that guessed wrong no longer draws or steps the pair in a loop while the answer is on its way.

## 5.7.1 - 2026-12-22

### Changed

- An application can save 10,000 scores a day, down from 50,000.

### Fixed

- `bot.avatar.upload` and `bot.banner.upload` no longer paint small see-through parts black, like the rounded corners of an app icon. They take the color next to them.
- An animated PNG goes up as it is instead of turning into a still image.

## 5.7.0 - 2026-12-21

### Added

- Leaderboards: `bot.boards` keeps up to 5 leaderboards per application on Word Bomb, shown on its profile in a Leaderboard tab. Boards rank numbers or times, higher or lower first, keep each player's best, newest or total, can reset every day, week or month, and can have up to 20 variants for levels or courses. `set` defines them and only clears entries when you pass `reset: true`, `submit` saves scores in batches that are safe to retry and never rejects, and `top`, `rank`, `list` and `remove` read and clean them up. Board calls time out after 20 seconds with `TIMEOUT`, so `bot.close()` can't hang on them. Entries keep only the player's id; names, avatars and avatar looks come with each read. AGENTS.md (Leaderboards) has the details.

## 5.6.0 - 2026-12-21

### Added

- `wb.profile(sid)` opens that player's Word Bomb profile from your game, the one players see when they click someone in a room.
- `wb.locale` is the language the player reads Word Bomb in, which can differ from `wb.language`, the one they play in. Translate your game's text with it.
- Worlds take a `size`: a world bigger than its `unit` reaches (about 256 units at the default) sends positions and `num` fields as whole numbers of 1 to 5 bytes, so a long course no longer needs folding to stay in range. Positions are still 32-bit floats, so they stay as fine as `unit` up to 16,777,216 steps from the origin, and the console warns when `size` goes past that. Without it, nothing changes.
- A world kind with `awake: true` steps (or ticks) every tick and never rests, for entities that change with time alone, like falling or riding a moving platform, without a timer kept running.
- `game.players` has `guest` and `look`: whether a player isn't signed in, and their avatar code in a mode with `avatars: true`, so your process can keep a player's look without asking their client. Looks need a game server that sends them; until then `look` is `""` and `guest` comes from the user id. A look that arrives later fires `change`. Test players take `guest` and `look` too.
- `createTestGame` with a world reports shared code that calls `Math.sin`, `Math.hypot`, `Math.random`, `Date.now` and the other calls browsers answer differently, once each in `errors`, with what to use instead.
- The preview's `--file path=local` takes a package path, like `avatar-toolkit=@wordbombio/avatar-toolkit/dist/client`, found in `node_modules` from the current folder up, so it works in a workspace without a wrapper script.

### Changed

- `bot.avatar.upload` and `bot.banner.upload` shrink PNG and JPEG images before uploading them, like Word Bomb's page: avatars to 256x256 and banners to 1280x480, cropped from the middle, as JPEG or as PNG when the image is see-through. Your file goes up as it is when it is already smaller, and WebP images and backgrounds are not touched.

### Fixed

- A page whose player owns many `authority: "player"` entities splits their reports over several frames instead of sending one too big for the game server, which left those entities standing still for everyone else. An entity whose report alone is too big fires the world's `error`.

## 5.5.1 - 2026-12-16

### Changed

- A game mode's client bundle can be up to 20 MB in all, up from 10 MB. A file is still at most 4 MB.

## 5.5.0 - 2026-12-15

### Added

- Real-time worlds: `bot.mode({ client, world })` gives every game a `game.world` where players move and act with no delay on their own screen at any lag up to half a second, while your process stays the authority and the game server only relays bytes. Clients join with `wb.world(def)`, and the package uploads the world library with your client as `_sdk/world.js`, so both halves are always the same version. The library is also `@wordbombio/sdk/world`. AGENTS.md (Real-time multiplayer) has the details.
- Worlds handle connection problems themselves (Networking guarantees in AGENTS.md): a page that drops and comes back resends what its player did and resyncs, a backgrounded tab jumps to the present, a restarted process gets its world back from kept bytes with a plain spawn-on-join handler and no duplicates, and a page shows "Reconnecting" while your process is down. `world.reconnecting`, `on("reconnecting")` and `on("resynced")` tell a client when, for its own UI. Parents can't loop.
- A client whose world definition differs from the app's hears so from the app: `world.mismatch` holds the reason, `mismatch` fires and `ready` stays false, so the page can ask the player to reload.
- Shared code: an `int` field type (whole numbers to +-2,147,483,647, exact everywhere), timers in seconds with `w.kit.timer(me, field, seconds)` and `w.kit.left(me, field)`, `sin`, `cos`, `atan2` and `random()` from `w.kit`, `w.each(kind, fn)` and reused views so reading other entities makes no new objects per tick, and `w.position(entity)` (also `world.position`) for world positions through nested parents.
- `world.data` warns once in your console when it passes 8 KB, half of what a world can keep for a restart, and a world reports each error its shared code throws once.
- The world's data type is a type parameter of `HostedGame<State, View, Options, Data>` (and of `ModeHandler`, `ModeDef` and `createTestGame`), and `bot.mode` takes it from `world`, so `game.world.data` is typed without a cast.
- Input: `world.input.stick` tells where the floating touch stick is, a press on the bound element gives the page the keyboard back, `world.input.focus()` does the same when your own text box or menu closes, and Space presses a world's button named `jump`, else `dash` (`keys` changes it).
- Byte frames: `game.sendBytes(data, { to })` and `game.on("bytes")` on the app, `wb.sendBytes(data)` and `wb.on("bytes")` in the client. Small binary frames, newest wins, dropped instead of queued when they don't fit. On a game server without them, `wb.sendBytes` returns false and `wb.world` rejects with `UNSUPPORTED`.
- `game.keep(bytes)` hands Word Bomb up to 16 KB to keep for a room, and `game.kept` has them back after the process restarts.
- Late join: `bot.mode({ client, lateJoin: false })` keeps players who arrive mid-match watching until the next one, and `game.lateJoin` turns it on or off for one room at any time. While it's off the room shows no Join button and the server refuses a join. `createTestGame(handler, { lateJoin })` does the same in tests.
- `game.end({ ..., holdMs })` keeps the match running up to 10 seconds before the results show.
- `avatars: true` in `bot.mode` asks Word Bomb for each player's avatar look, which clients read as `wb.player(sid).look`.
- `wb.asset(name)` hands a client one of Word Bomb's own files by name, and `bot.mode({ files })` (and the preview's `--file path=local`) ships a package's browser files with your client.
- Sound: `wb.playSound(name, { volume, rate })` and `wb.playLoop(name, { volume, fade, start, end })` also play your client's own files by path, with loop points, and calling `playLoop` again on a playing loop changes its volume. `wb.loadSound(path)` loads one ahead. Word Bomb starts audio on the player's first key, tap or click in your game, and silences everything your client plays while the game is hidden.
- `wb.focused` and the `focus` event tell a client whether it has the keyboard.
- Bar buttons: `key` presses a button or opens its menu from your game, `off` and `cool` disable one or show a cooldown, and icons can be an `ImageBitmap`, canvas or loaded image.
- `wb.version` tells which client API the page runs.
- `createTestGame(handler, { world })` gives every test player a world client with `lag(ms, jitter)`, stepped by the test clock together with the app's world.
- `npx @wordbombio/sdk preview [dir]` serves a game mode's client folder on 127.0.0.1 with a stand-in `wb` that runs the world's app half in the page, set up by a `--host` file, and `--players n` adds up to 7 simulated players.

### Fixed

- `MODES` and `modeName` drop mode 16, which Word Bomb removed, and call mode 15 party games.
- A process whose live connection another process with the same key takes over stops with a `REPLACED` error instead of reconnecting and fighting it.

## 5.4.0 - 2026-12-15

### Added

- A client can open Word Bomb's own popups: `wb.alert(text)`, `wb.confirm({ text, danger })` for a yes or no, `wb.ask({ text, from })` for an accept or decline toast that leaves the game playable, and `wb.pick({ items, multiple })` for a list to choose one or several from, with icons and details. Each returns a promise of the player's answer, buttons default to Word Bomb's own words in the player's language, and `wb.closePopup()` takes the open one away. AGENTS.md (Popups) has the details.
- Match history shows a game mode's options on each of its matches, the label and the picked value of every option, instead of Word Bomb's own room settings, which an application doesn't use. No code change is needed: the options you declare in `def.options` are what shows. Match rows no longer show the application's all-time play count.

## 5.3.0 - 2026-12-13

### Added

- A client can put its own buttons in Word Bomb's bar under the game: `wb.setButtons([{ id, label, icon, onClick }])`. A button can be a toggle (`on`) or open a menu of entries with icons, toggles and `danger` actions, like the settings menu next to it. Buttons that don't fit move into a "..." menu by themselves, on phones too. AGENTS.md (Your client) has the details, and Meteor Shower (toggles) and Letter Planet (a menu) use it.

## 5.2.3 - 2026-12-13

### Fixed

- In a practice room with a custom prompt list, `turn.match`, `turn.matches` and word lookups keep following the list's rule (contains, starts with or ends with) after the next game server update, which moves that list within the room state. Rooms on the current game server work as before.

## 5.2.2 - 2026-12-11

### Changed

- An event dropped after waiting too long for the rate limits fires `error` (`RATE_LIMITED`) once for each event name, and the message names it, instead of once for all events.

### Fixed

- An event that had to wait for budget a send in the same tick had used was always dropped: the package dropped events after a second, but its pacing log keeps a send for 1.1 seconds. Events now wait 1.1 seconds and two ticks (1.3 seconds at the default `syncMs`) before they're dropped, so one held back goes out once the send ahead of it leaves the log.
- `wb.avatar` always answers. A request Word Bomb dropped for its rate was never answered, so that player's `wb.avatar` waited forever. It answers null now, gives up after 10 seconds, keeps a null for 5 seconds, and sends at most 32 requests a second. This ships with Word Bomb, no update needed.

## 5.2.1 - 2026-12-11

### Added

- `wb.playSound("key_sound")` plays the key click the player picked under Key Sound in their settings.

## 5.2.0 - 2026-12-11

### Added

- A client can play Word Bomb's own sounds: `wb.playSound(name)` once, and `wb.playLoop(name)` on repeat until `wb.stopLoop(name)`, at the player's own effects or music volume. Any Word Bomb sound id works, including ones the game adds later. AGENTS.md (Your client) has the limits.

## 5.1.0 - 2026-12-11

### Added

- `server.restart` fires with `{ at }` when a game server update is planned, `at` being when it starts in milliseconds since the epoch by Word Bomb's clock (the server restarts once the update is built, which can take several minutes), and `server.restart.canceled` when the update is called off or fails, or the server still hasn't restarted about 15 minutes after `at`. The package hears both in seated rooms and on the game connection, which also tells a planned time right after connecting while it's still ahead, and fires each once per time. A game server older than this event tells only the rooms seated when the update is planned and half an hour before it.

### Fixed

- A syllable pool on a window just above 231 syllables no longer calls Words more often than a wider one. Words can return syllables the pool dealt more than 200 takes ago, and the pool used to drop them, so rolls came back short and the language asked again sooner. It queues them now when they will be over 200 takes old by their turn. With a take every 2 seconds a window of 232 to 300 costs about 1,350 calls a day at any `size`, down from about 1,650, 2,700 and 4,000 at sizes 8, 32 and 128 for a window of 232, and a syllable still comes back no sooner than 201 takes later.
- A share the game server sent right behind its answer to the game connection's hello, in the same read, was replaced by the older share in that answer, so the application paced its sends by a share the server no longer held it to until the next one came.

## 5.0.1 - 2026-12-10

### Fixed

- A game connection the server refuses with 4403 tries again every 5 minutes, and still at once when the application's toggles change, saying `FORBIDDEN` once until it's back in. It used to stop until the toggles changed, so a refusal that came from a database error on Word Bomb's side while the connection opened, as can happen right after a game server restart, left the application hosting no games and feeding no prompts until its process restarted. The game server will close such a connection with 1011 instead, which the package already retries with backoff.
- A seated room whose connection drops is rejoined from 2 seconds on, and the package keeps trying while the network is down, doubling up to 30 seconds for 10 tries (about 3 and a half minutes), until it gets in, the room is gone or the server refuses it for good. It used to leave the reconnect to the Colyseus client for up to a minute, which Word Bomb never accepts for an application, then try to rejoin once, so a drop longer than about a minute lost the room until the process restarted. The Colyseus client's reconnect lines no longer show up in your logs.

### Known issues

- The syllable pool issue listed under 5.0.0 is still there.

## 5.0.0 - 2026-12-09

Game modes get options hosts pick before a match, fed ones included, richer match results, prompts by difficulty and a testing kit. An older game server ignores what's new: rooms play the option defaults, results show the ranking only, and `game.end({ ranking: [], outcome: "loss" })` aborts the match with no results. Syllable pools expect the Words API that says whether a roll checked the whole window; against an older one they still work, but a narrow window costs about a call per 16 takes, like a wide one that rolls short (about 2,700 calls a day for a take every 2 seconds on a window of 127, where the current Words API needs 78), and in a one-syllable window every `take` after the first is null.

### Breaking

- `game.end` takes an object, `game.end({ ranking, outcome, scores })`, instead of a list of session ids. `ranking` is any iterable of up to 64 distinct session ids, best first: one not in the form of a session id throws `INVALID` before sending, and the server leaves out an id of someone who isn't in the room.
- `game.abort()` ends a match with no winner and no results, where `game.end([])` did. `game.end` with an empty ranking throws `INVALID` unless `outcome` is `"loss"`.
- `Words`, the type of `bot.words`, is an interface, and `SyllableQuery.count` is optional now that `difficulty` can take its place.
- `PromptAsk` and `WordCheck` have a required `options`, so an ask or a check built by hand in a 4.x test no longer compiles, and at runtime every ask and check carries the `options` key, so comparing one whole, like `deepEqual(ask, { room, count, languages })`, fails. Run the feed and its checks with `createTestFeed` from `@wordbombio/sdk/testing` instead.
- A spent daily Words API quota throws the new `QUOTA_SPENT` at once, naming the call and with `retryAfterMs` until 00:00 UTC by Word Bomb's clock (never more than a day), instead of `RATE_LIMITED` after retries. `RATE_LIMITED` from `bot.words` now only means busy.

### Added

- Mode options: `bot.mode({ ..., options })` declares up to 8 settings (choice, number or toggle, with labels in up to 24 languages) that hosts pick in room settings before a match. `game.options` has the room's values, typed from the definitions with `HostedGame<State, View, typeof options>`, and the `options` event fires when they change, which is only ever between matches: when the host changes them, and for a game handed back after a reconnect whose match ended meanwhile, after its `stop` and before the next `start`. A process restarted with a different options list gets each room's values fitted to it. A choice can set the seats a room starts with. The package checks every rule before sending, including 16,384 bytes in all as JSON, labels counted in code points, and no space at a label's ends, non-breaking space, invisible character, zero-width joiner outside an emoji sequence, combining mark at the start or run of more than 4 after NFC, or wide Arabic ligature the room settings page doesn't show (emoji sequences and up to 4 stacked marks are fine), and throws `INVALID` naming the field; a label the game server's chat filter refuses comes back as `INVALID` naming it, and no game opens until it changes. Rooms on an older game server, and all rooms after a game server restart, have the defaults. New types: `OptionDefs`, `OptionDef`, `OptionChoice`, `OptionLabel`, `OptionValues` and `HostedOptionsChange`.
- Match results: `outcome: "win"` makes everyone ranked a winner together and `"loss"` shows the results with no winner, for co-op games. `scores` (an object or a `Map` of whole numbers) shows each ranked player's score on Word Bomb's results screen, 0 for a ranked player it leaves out when another ranked player has one, and no scores at all when no ranked player has one; only ranked players' scores are checked and sent. New type: `MatchResult`.
- `solves(word, prompt, match)`, exported from the package root, is Word Bomb's own rule for whether a word solves a prompt, and throws `INVALID` for a word or prompt that isn't a string or an unknown `match`.
- `game.used`, a set of words the package empties right before each `start`, for refusing repeats.
- `game.languages`, the sorted languages of the seated players (or the room's when nobody is seated), and its `languages` event. New type: `HostedLanguagesChange`.
- `bot.words.syllables` takes `difficulty: [min, max]` from 0 (the most common syllables) to 1 (the rarest), a rank that means the same in every language. Give `count`, `difficulty` or both.
- `bot.words.pool(query)` keeps syllable rolls ready per language and refills in the background, so a game takes its next prompt at once. Each call rolls up to 32 and the pool queues every fresh syllable it brings, calling again once half of `size` or fewer are queued. It remembers the last 200 syllables it handed out per language and never queues one of them again, excluding the newest of them from refills along with everything queued, and when nothing queued can go out it deals a syllable it already rolled, one it never handed out or one of those it handed out longest ago. So `take` returns null only when the pool knows nothing for that language or everything it knows is in `avoid` or just went out, never gives the last one again unless Words says the window holds only that one, and `ready` rejects only while it knows none. It takes short rolls as normal: after one it deals what it knows and asks again once the fresh syllables went out, no sooner than 16 takes later. Once Words says a short roll checked the whole window, which the pool sees for windows of up to 231 syllables, it deals what it knows on its own, even while a call is out or the quota is spent. Every language asks Words again once a syllable it knows went 90 minutes without a confirmation, checking what it knows, and forgets what Words didn't confirm for 2 hours but never what a call put in `exclude`, so a window that changes shows up at any pace and a syllable Words stops returning, like one newly marked offensive, stops being dealt about 2 hours later, while a failed call, an outage or a spent quota never makes it forget. When Words says nothing fits the query, `ready` rejects with `NOT_FOUND` and the language asks again after 90 minutes. Measured per language at the default size, a window of 17 syllables costs about 15 calls a day of play, 127 about 78 and 231 about 127 at any pace, a wider one about a call per 31 takes at any size (about 1,400 a day for a take every 2 seconds, 280 every 10 seconds, 55 every minute), and a language nobody takes from nothing: five rooms on windows of 17, 127, 231, 1,000 and 5,000 syllables, each taking every 2 to 20 seconds, cost about 720 of the 5,000 calls an application has a day. A call the dictionary never answers (`WORDS_DOWN`) doesn't count against them, so an outage doesn't spend the quota. The pool backs off on other errors (`RATE_LIMITED` included), and on `QUOTA_SPENT` it stops until the reset and rejects `ready` with the time still left. New types: `PoolQuery` and `SyllablePool`.
- Options for an application without a client: `bot.prompts(feeder, { options })` declares them with the same kinds, rules and checks as `bot.mode`, and `ask.options` has the room's values, typed from the definitions, with the defaults where a room sends none (as on an older game server) or one doesn't fit. `bot.language`'s `check` gets the room's `options` too, in fed and drawn rooms alike, typed with `bot.language<typeof options>(...)`. `bot.mode` declares the options of an application that ships a client, so `bot.prompts` with options in an application that also calls `bot.mode` throws `INVALID`. New type: `PromptsDef`.
- `@wordbombio/sdk/testing`: `createTestGame` runs a mode's handler on a real `HostedGame` with no network and a clock you move by hand, with helpers for players, matches, options, inputs and submits, a record of events, views and results, and `await settle()` for the handlers' pending async work at the current test time. As in a room, the answer to `end` and `abort` comes on a later turn, `stop` first, so the code right after `end()` still runs inside the match, and one still waiting when the game closes records no result. `createTestWords` stands in for `bot.words`, pools included: it rolls each language's own syllables of 2 to 4 letters inside the query's difficulty, count and length windows, says like Words whether a roll checked the whole window, records every call with its query, deals its pools the same way every run, and a test game given it as `words` runs its pools' backoff on the test clock (the newest game that passed its checks, when several share it). `createTestFeed` runs a feed's asks, and plays words through its language's `check` like a room does, with the option values a test sets.
- Client runtime types: `wb.options` and its `options` event (typed through `WbTypes.options`; `wb.options` has no prototype and is `{}` before `ready`, on an older page and on an older game server), `wb.solves`, `wb.categoryName`, `wb.languageName` and `wb.direction`.

### Known issues

- A pool on a window just above 231 syllables calls Words more often than documented at a fast pace, because a refill excludes only 200 minus the queue's length of the 200 syllables it remembers handing out, so rolls come back short. With a take every 2 seconds, a window of 232 costs about 1,650, 2,700 and 4,000 calls a day at sizes 8, 32 and 128, one of 240 to 250 about 1,500 to 1,850, and from 300 to 450 it settles near a call per 28 to 31 takes. Use a smaller `size`, or keep the window at 231 syllables or fewer or well above 300, until a later patch fixes it.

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
