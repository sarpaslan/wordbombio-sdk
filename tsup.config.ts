import { defineConfig } from "tsup";
import pkg from "./package.json" with { type: "json" };

export default defineConfig({
  entry: ["src/index.ts", "src/testing.ts", "src/cli.ts"],
  format: "esm",
  target: "node22",
  splitting: true,
  clean: true,
  dts: { entry: ["src/index.ts", "src/testing.ts"] },
  define: { __SDK_VERSION__: JSON.stringify(pkg.version) },
});
