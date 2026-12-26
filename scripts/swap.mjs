import { mkdir, readdir, rename, rm } from "node:fs/promises";

const next = new URL("../dist-next/", import.meta.url);
const dist = new URL("../dist/", import.meta.url);
const TRIES = 40;

async function move(name) {
  for (let left = TRIES; ; left--) {
    try {
      await rename(new URL(name, next), new URL(name, dist));
      return;
    } catch (e) {
      if (left <= 1 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

await mkdir(dist, { recursive: true });
const names = await readdir(next);
const chunks = names.filter((name) => /^(chunk|modes|types)-/.test(name));
for (const name of [...chunks, ...names.filter((name) => !chunks.includes(name))]) await move(name);
for (const name of await readdir(dist)) if (!names.includes(name)) await rm(new URL(name, dist), { force: true, recursive: true });
await rm(next, { recursive: true, force: true });
