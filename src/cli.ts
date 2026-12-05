#!/usr/bin/env node
import { existsSync } from "node:fs";
import { WordBomb } from "./bot.js";
import { ENV, readEnv } from "./env.js";
import { WordBombError } from "./errors.js";
import { init } from "./init.js";
import { runMcp } from "./mcp.js";
import { VERSION } from "./version.js";

const HELP = `@wordbombio/sdk ${VERSION}

usage: npx @wordbombio/sdk <command>

  init [dir]      set up a project: package.json, bot.ts, .env, .mcp.json, AGENTS.md
  whoami          log in with ${ENV.key} and print the application's name and capabilities
  mcp             run the MCP server on stdio so an agent can drive the application

environment (read from .env in the current folder too):
  ${ENV.key}          your application key from the Applications tab at https://wordbomb.io/bots
  ${ENV.target}       prod (default) or local
  ${ENV.language}     the language the application plays and joins rooms in, default en-US
  ${ENV.words}        mcp: optional word lists autoplay tries before asking the server, en-US=./en.txt,tr-TR=./tr.txt
  ${ENV.channel}  mcp: 1 pushes events as Claude Code channel messages
`;

async function main(): Promise<void> {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const [command, ...rest] = process.argv.slice(2);
  switch (command) {
    case "mcp":
      runMcp(readEnv());
      return;
    case "init":
      console.log(await init(rest[0] ?? "."));
      return;
    case "whoami": {
      const bot = await WordBomb.connect({ realtime: false });
      const { seat, events, mode } = bot.capabilities;
      console.log(`${bot.me.name} [id ${bot.me.id}] on ${readEnv().target}, Bot ${seat ? "on" : "off"}, Events ${events ? "on" : "off"}, Game mode ${mode ? "on" : "off"}`);
      await bot.close();
      return;
    }
    case "version":
    case "--version":
    case "-v":
      console.log(VERSION);
      return;
    default:
      console.log(HELP);
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof WordBombError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));
  process.exit(1);
});
