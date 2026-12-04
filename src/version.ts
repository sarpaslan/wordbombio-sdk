import { createRequire } from "node:module";

declare const __SDK_VERSION__: string | undefined;

export const VERSION: string =
  typeof __SDK_VERSION__ === "string" ? __SDK_VERSION__ : (createRequire(import.meta.url)("../package.json") as { version: string }).version;
