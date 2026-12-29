import { defineConfig } from "tsup";
import pkg from "./package.json" with { type: "json" };

const define = { __SDK_VERSION__: JSON.stringify(pkg.version) };

export default defineConfig([
  {
    entry: ["src/index.ts", "src/testing.ts", "src/store.ts", "src/cli.ts", "src/previewapp.ts"],
    outDir: "dist-next",
    format: "esm",
    target: "node22",
    removeNodeProtocol: false,
    splitting: true,
    clean: ["!world.js", "!worldpage.js", "!wire.js", "!pace.js", "!look.js"],
    dts: { entry: { index: "src/index.ts", testing: "src/testing.ts", store: "src/store.ts", world: "src/world/index.ts", wire: "src/wire/index.ts", pace: "src/pace/index.ts", look: "src/look/index.ts" } },
    define,
  },
  {
    entry: { world: "src/world/index.ts" },
    outDir: "dist-next",
    format: "esm",
    platform: "neutral",
    target: "es2022",
    splitting: false,
    clean: false,
    dts: false,
    define,
  },
  {
    entry: { worldpage: "src/world/page.ts", wire: "src/wire/index.ts", pace: "src/pace/index.ts", look: "src/look/index.ts" },
    outDir: "dist-next",
    format: "esm",
    platform: "neutral",
    target: "es2022",
    splitting: false,
    clean: false,
    dts: false,
    minify: true,
    define,
  },
]);
