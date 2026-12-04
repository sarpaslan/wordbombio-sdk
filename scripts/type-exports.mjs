import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist/", import.meta.url);
const file = new URL("index.d.ts", dist);
const values = new Set(Object.keys(await import(new URL("index.js", dist).href)));
const dts = await readFile(file, "utf8");
const list = /^export \{ (.+) \};$/m;
if (!list.test(dts)) throw new Error("dist/index.d.ts has no export list");

const fixed = dts.replace(list, (_, names) => {
  const marked = names.split(", ").map((name) => {
    const bare = name.replace(/^type /, "");
    return values.has(bare.split(" as ").pop()) ? bare : `type ${bare}`;
  });
  return `export { ${marked.join(", ")} };`;
});
await writeFile(file, fixed);
