import { WordBombError } from "./errors.js";

export interface StopOptions {
  ms?: number;
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const CLOSE_SHARE = 0.8;
export const STOP_MS = 1_500;
export const STOP_MIN_MS = 500;
export const STOP_MAX_MS = 600_000;

const leaving: Array<() => Promise<boolean>> = [];
let stopping = false;

function stop(): void {
  if (stopping) return;
  stopping = true;
  void Promise.all(leaving.map((leave) => leave())).then((done) => process.exit(done.every(Boolean) ? undefined : 1));
}

async function within(what: string, run: () => unknown, ms: number, failed: (e: unknown) => void): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WordBombError("TIMEOUT", `${what} wasn't done in time, so this process stops without it`)), ms);
  });
  try {
    await Promise.race([(async () => run())(), late]);
    return true;
  } catch (e) {
    failed(e);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function stopWith(close: () => Promise<void>, save: () => unknown, ms: number, failed: (e: unknown) => void): void {
  if (!leaving.length) for (const signal of SIGNALS) process.on(signal, stop);
  leaving.push(async () => {
    const until = performance.now() + ms;
    const closed = await within("closing the bot", close, ms * CLOSE_SHARE, failed);
    return (await within("the last save", save, until - performance.now(), failed)) && closed;
  });
}
