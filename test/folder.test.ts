import assert from "node:assert/strict";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { watchFolder } from "../src/folder.js";

it("tells once that a folder can't be watched, tries again less and less often, and catches up when it works", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "wb-folder-"));
  const broken = t.mock.method(fs, "watch", () => {
    throw new Error("no watchers left");
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ["setInterval"] });
  const heard: unknown[] = [];
  const failures: unknown[] = [];
  const stop = watchFolder(dir, true, (...what) => heard.push(what), (e) => failures.push(e));
  t.after(() => {
    stop();
    broken.mock.restore();
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  t.mock.timers.tick(10_000);
  const early = broken.mock.callCount();
  t.mock.timers.tick(300_000);
  const late = broken.mock.callCount() - early;
  assert.ok(early >= 4 && late >= 5 && late <= 12, `${early} tries in 10 seconds, ${late} in the next 5 minutes`);
  assert.deepEqual([failures.length, heard], [1, []]);
  broken.mock.restore();
  syncBuiltinESMExports();
  t.mock.timers.tick(60_000);
  assert.deepEqual([failures.length, heard], [1, [[null, true]]]);
});
