import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../dist-next/", import.meta.url);
const lists = /^export \{ (.+) \}( from '[^']+')?;$/gm;

for (const entry of ["index", "testing", "store", "world", "wire", "pace", "look"]) {
  const file = new URL(`${entry}.d.ts`, dist);
  const values = new Set(Object.keys(await import(new URL(`${entry}.js`, dist).href)));
  const dts = await readFile(file, "utf8");
  if (!/^export \{ (.+) \};$/m.test(dts)) throw new Error(`${entry}.d.ts has no export list`);
  const fixed = dts.replace(lists, (_, names, from = "") => {
    const marked = names.split(", ").map((name) => {
      const bare = name.replace(/^type /, "");
      return values.has(bare.split(" as ").pop()) ? bare : `type ${bare}`;
    });
    return `export { ${marked.join(", ")} }${from};`;
  });
  await writeFile(file, fixed);
}
