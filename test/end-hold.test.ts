import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createTestGame } from "@wordbombio/sdk/testing";

describe("end with holdMs", () => {
  it("keeps the match running for holdMs before the results show", async () => {
    let ended = false;
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }, { name: "Bob" }] });
    t.start();
    const g = t.game;
    const done = g.end({ ranking: ["s1", "s2"], holdMs: 2000 }).then(() => {
      ended = true;
    });
    t.advance(1999);
    await t.settle();
    assert.equal(t.result, null);
    assert.equal(g.started, true);
    t.advance(1);
    await t.settle();
    await done;
    assert.equal(ended, true);
    assert.deepEqual(t.result, { ranking: ["s1", "s2"] });
  });

  it("sends the results at once when only one seated player is left, before they leave too", async () => {
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }, { name: "Bob" }, { name: "Cem", spectating: true }] });
    t.start();
    const done = t.game.end({ ranking: ["s1", "s2"], holdMs: 5000 });
    t.advance(1000);
    t.leave("s3");
    await t.settle();
    assert.equal(t.result, null);
    t.leave("s2");
    await t.settle();
    assert.deepEqual(t.result, { ranking: ["s1", "s2"] });
    await done;
  });

  it("rejects when the match stops during the hold, and refuses a bad holdMs", async () => {
    const t = createTestGame(() => {}, { players: [{ name: "Ann" }] });
    t.start();
    const g = t.game;
    const held = g.end({ ranking: ["s1"], holdMs: 5000 });
    t.advance(1000);
    t.stop();
    await assert.rejects(held, /stopped during end's holdMs/);
    t.start();
    await assert.rejects(() => g.end({ ranking: ["s1"], holdMs: -1 }), { code: "INVALID" });
    await assert.rejects(() => g.end({ ranking: ["s1"], holdMs: 60_000 }), /holdMs/);
    assert.equal(t.result, null);
  });
});
