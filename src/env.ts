import { WordBombError } from "./errors.js";
import { isTargetName, type TargetName } from "./targets.js";

export const ENV = {
  key: "WORDBOMB_KEY",
  target: "WORDBOMB_TARGET",
  language: "WORDBOMB_LANGUAGE",
  words: "WORDBOMB_WORDS",
  channel: "WORDBOMB_MCP_CHANNEL",
} as const;

export const DEFAULT_LANGUAGE = "en-US";

export const KEY_HELP = `set ${ENV.key} to your application key (create an application in the Applications tab at https://wordbomb.io/bots)`;

export const ENV_TEMPLATE = [
  `${ENV.key}=`,
  `${ENV.target}=prod`,
  `${ENV.language}=${DEFAULT_LANGUAGE}`,
  "# optional, MCP server only: word lists autoplay tries before asking the server, one word per line: en-US=./en.txt,tr-TR=./tr.txt",
  `${ENV.words}=`,
  "",
].join("\n");

export interface Env {
  key: string;
  target: string;
  language: string;
  words: string;
  channel: boolean;
}

export function readEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const get = (name: string) => (env[name] ?? "").trim();
  return {
    key: get(ENV.key),
    target: get(ENV.target) || "prod",
    language: get(ENV.language) || DEFAULT_LANGUAGE,
    words: get(ENV.words),
    channel: get(ENV.channel) === "1",
  };
}

export function targetName(value: string): TargetName {
  if (isTargetName(value)) return value;
  throw new WordBombError("INVALID", `${ENV.target} must be prod or local, not ${JSON.stringify(value.slice(0, 32))}`);
}

export function requireKey(key: string | undefined): string {
  const trimmed = key?.trim();
  if (!trimmed) throw new WordBombError("INVALID", KEY_HELP);
  return trimmed;
}
