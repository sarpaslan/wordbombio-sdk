import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CommandRegistry } from "../src/commands.js";
import { Http } from "../src/http.js";
import { Interactions } from "../src/interactions.js";
import { WatchedRoom } from "../src/watched.js";
import { fakeSession } from "./fakes.js";

function watch() {
  const session = fakeSession({ events: true });
  const commands = new CommandRegistry(new Http(session), session, () => {});
  const interactions = new Interactions({ realtime: null, session, commands, sendToChat: async () => "", command: () => {}, button: () => {}, failed: () => {} });
  return WatchedRoom.open("K1", { realtime: null, interactions, hub: () => {} });
}

describe("watched room feed", () => {
  it("reads each player's language from the j line", () => {
    const feed = watch();
    const joined: string[] = [];
    const left: string[] = [];
    feed.room.on("room.player.joined", ({ player }) => joined.push(player.sessionId));
    feed.room.on("room.player.left", ({ player }) => left.push(player.sessionId));
    const snapshot = ["S:27:en-US:0", "A:123", "j:s1:u1:0:0:2:tr-TR:Ann: the first", "j:s2:u2:1:1:0::Bob"];
    feed.apply(snapshot);
    const [ann, bob] = feed.room.players;
    assert.equal(feed.room.mode, 27);
    assert.deepEqual([ann?.name, ann?.language, ann?.hearts, ann?.isBot], ["Ann: the first", "tr-TR", 2, false]);
    assert.deepEqual([bob?.name, bob?.language, bob?.spectating, bob?.isBot], ["Bob", "en-US", true, true]);
    feed.apply(snapshot);
    feed.apply(["Q:skip", "j:s3:u3:0:0:1:de-DE:Cem"]);
    assert.deepEqual(joined, ["s3"]);
    assert.deepEqual(left, []);
    assert.equal(feed.room.player("Cem").language, "de-DE");
  });
});
