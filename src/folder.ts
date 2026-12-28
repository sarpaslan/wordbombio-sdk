import { statSync, watch, type FSWatcher } from "node:fs";
import { isAbsolute } from "node:path";

const LOOK_MS = 500;
const REST_MAX = 63;

function identity(dir: string): string {
  try {
    const st = statSync(dir);
    return st.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeMs}` : "";
  } catch {
    return "";
  }
}

export function watchFolder(dir: string, deep: boolean, changed: (name: string | null, again: boolean) => void, failed: (e: unknown) => void): () => void {
  let watcher: FSWatcher | null = null;
  let armed = "";
  let failures = 0;
  let rest = 0;
  const unarm = () => {
    watcher?.close();
    watcher = null;
  };
  const fail = (e: unknown) => {
    if (!identity(dir)) return;
    rest = Math.min(2 ** failures - 1, REST_MAX);
    if (!failures++) failed(e);
  };
  const arm = () => {
    armed = identity(dir);
    if (!armed) return;
    try {
      const next = watch(dir, { recursive: deep }, (_event, name) => {
        if (watcher !== next) return;
        if (name && isAbsolute(name)) unarm();
        else changed(name, false);
      });
      next.on("error", (e) => {
        if (watcher !== next) return;
        unarm();
        fail(e);
      });
      watcher = next;
    } catch (e) {
      fail(e);
    }
  };
  arm();
  const look = setInterval(() => {
    if (watcher && identity(dir) === armed) {
      if (failures) changed(null, true);
      failures = 0;
      return;
    }
    if (rest > 0) {
      rest--;
      return;
    }
    unarm();
    arm();
    if (watcher && !failures) changed(null, true);
  }, LOOK_MS);
  return () => {
    clearInterval(look);
    unarm();
  };
}
