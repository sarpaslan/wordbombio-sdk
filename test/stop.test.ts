import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const CHILD = fileURLToPath(new URL("./stop-child.ts", import.meta.url));

function run(...args: string[]): Promise<{ code: number | null; lines: string[]; ms: number }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CHILD, ...args], { stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    let from = 0;
    child.stdout.on("data", (part) => {
      out += part;
      if (!from && out.includes("signal")) from = performance.now();
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, lines: out.trim().split("\n"), ms: performance.now() - from }));
  });
}

describe("stopping a process", { concurrency: true }, () => {
  it("closes the games, sends the scores on their way, still waiting and submitted while closing, saves once, then exits", async () => {
    const { code, lines, ms } = await run("clean");
    assert.deepEqual(lines, ["signal", "games close", "scores 1", "scores 2,3", "save"]);
    assert.equal(code, 0);
    assert.ok(ms < 900, `${ms}`);
  });

  it("still closes the games, saves and exits within the limit when Word Bomb doesn't answer", async () => {
    const { code, lines, ms } = await run("silent", "1000");
    assert.deepEqual([lines[0], lines[1], lines[2]?.includes("closing the bot"), lines[3]], ["signal", "games close", true, "save"]);
    assert.equal(code, 1);
    assert.ok(ms < 3_000, `${ms}`);
  });

  it("exits when the last save hangs", async () => {
    const { code, lines, ms } = await run("stuck", "1000");
    assert.match(lines.at(-1) ?? "", /the last save/);
    assert.equal(code, 1);
    assert.ok(ms < 3_000, `${ms}`);
  });
});
