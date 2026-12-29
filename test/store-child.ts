import { openStore } from "../src/store.js";

const [file = "", people = "0"] = process.argv.slice(2);
const store = openStore<{ round: number; pad: string }>(file);
const pad = "x".repeat(400);

for (let round = 1; ; round++) {
  for (let i = 0; i < Number(people); i++) store.save(`p${i}`, { round, pad });
  if (!store.flush()) throw new Error("a flush failed");
  process.stdout.write(`${round}\n`);
  await new Promise((done) => setImmediate(done));
}
