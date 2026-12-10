import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RestartNotice } from "../src/restart.js";

function notice() {
  let clock = 1_000;
  const heard: Array<number | "canceled"> = [];
  const restart = new RestartNotice(
    () => clock,
    (at) => heard.push(at),
    () => heard.push("canceled"),
  );
  return { restart, heard, wait: (until: number) => (clock = until) };
}

describe("restart notice", () => {
  it("fires each planned time once across the game connection and seated rooms, and a cancel once", () => {
    const { restart, heard } = notice();
    restart.heard(5_000, 0, restart.mark);
    restart.heard(5_000);
    restart.heard(5_000);
    restart.heard(6_000);
    restart.heard(0);
    restart.heard(0);
    assert.deepEqual(heard, [5_000, 6_000, "canceled"]);
  });

  it("stays quiet on connecting with nothing planned, and takes a hello reply of 0 before the planned time as a cancel", () => {
    const { restart, heard } = notice();
    restart.heard(0, 0, restart.mark);
    assert.deepEqual(heard, []);
    restart.heard(5_000);
    restart.heard(0, 0, restart.mark);
    assert.deepEqual(heard, [5_000, "canceled"]);
  });

  it("keeps a time heard after the hello went out when its reply says 0, and takes the next reply of 0", () => {
    const { restart, heard } = notice();
    const asked = restart.mark;
    restart.heard(5_000);
    restart.heard(0, 0, asked);
    assert.deepEqual(heard, [5_000]);
    restart.heard(0, 0, restart.mark);
    assert.deepEqual(heard, [5_000, "canceled"]);
  });

  it("keeps the planned time through a reconnect after it, so an update that then fails still says canceled", () => {
    const { restart, heard, wait } = notice();
    restart.heard(5_000);
    wait(5_500);
    restart.heard(0, 0, restart.mark);
    assert.deepEqual(heard, [5_000]);
    restart.heard(0, 5_000);
    assert.deepEqual(heard, [5_000, "canceled"]);
  });

  it("ignores a cancel a room tells late for a time already replaced, and keeps the new one", () => {
    const { restart, heard } = notice();
    restart.heard(5_000);
    restart.heard(0, 5_000);
    restart.heard(9_000);
    restart.heard(0, 5_000);
    restart.heard(9_000);
    restart.heard(9_000, 0, restart.mark);
    assert.deepEqual(heard, [5_000, "canceled", 9_000]);
    restart.heard(0, 9_000);
    restart.heard(5_000);
    restart.heard(9_000);
    assert.deepEqual(heard, [5_000, "canceled", 9_000, "canceled"], "both canceled times stay gone");
  });

  it("ignores a canceled time that a room of an older game server tells late, and still hears the next one", () => {
    const { restart, heard } = notice();
    restart.heard(5_000);
    restart.heard(0);
    restart.heard(5_000);
    restart.heard(0);
    restart.heard(7_000);
    assert.deepEqual(heard, [5_000, "canceled", 7_000]);
  });
});
