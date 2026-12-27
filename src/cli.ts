#!/usr/bin/env node
import { existsSync } from "node:fs";
import { WordBomb } from "./bot.js";
import { DEFAULT_LANGUAGE, ENV, readEnv } from "./env.js";
import { WordBombError } from "./errors.js";
import { init } from "./init.js";
import { runMcp } from "./mcp.js";
import { startPreview } from "./preview.js";
import { VERSION } from "./version.js";

const HELP = `@wordbombio/sdk ${VERSION}

usage: npx @wordbombio/sdk <command>

  init [dir]      set up a project: package.json, bot.ts, .env, .mcp.json, AGENTS.md
  whoami          log in with ${ENV.key} and print the application's name and capabilities
  mcp             run the MCP server on stdio so an agent can drive the application
  preview [dir]   serve a game mode's client folder (default ./client) on 127.0.0.1 with a stand-in wb, to see it without a room
                  --port n (default 8790), --host file.js (its default export (world, wb, game) sets up the world), --lag ms,
                  --players n (1 to 8, 32 with --mode: you and simulated players who wander),
                  --rooms n (more rooms of them for a shared game), --still (they stand still),
                  --avatars (everyone has an avatar look, like in a mode with avatars: true),
                  --file path=local (serve a file or folder at path, like bot.mode's files; local may start with a package name from node_modules; repeat it for more)
                  --mode file.js runs your mode's real handler, its default export, with every tab of the address as a player:
                  --seats min-max (default 1-32), --words en-US=./en.txt (a word per line, others are wrong; repeat it for more languages),
                  --watch path (restart the handler when this file or folder is saved too; repeat it for more), --no-watch (saves change nothing)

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
    case "init": {
      const dir = rest[0] ?? ".";
      if (dir.startsWith("-")) throw new WordBombError("INVALID", `init has no option ${dir}`);
      console.log(await init(dir));
      return;
    }
    case "preview": {
      const args = flags(rest);
      const preview = await startPreview({
        dir: args.positional[0] ?? "client",
        port: args.port === undefined ? undefined : Number(args.port),
        host: args.host,
        lag: args.lag === undefined ? undefined : Number(args.lag),
        players: args.players === undefined ? undefined : Number(args.players),
        rooms: args.rooms === undefined ? undefined : Number(args.rooms),
        still: args.still,
        avatars: args.avatars,
        files: args.files,
        mode: args.mode,
        words: args.words,
        seats: args.seats,
        watch: !args["no-watch"],
        watched: args.watched,
      });
      console.log(`previewing ${args.positional[0] ?? "client"} at ${preview.url} (Ctrl+C stops it)`);
      return;
    }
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

interface Flags {
  positional: string[];
  port?: string;
  host?: string;
  lag?: string;
  players?: string;
  rooms?: string;
  still?: boolean;
  avatars?: boolean;
  files: Record<string, string>;
  mode?: string;
  words: Record<string, string>;
  seats?: string;
  "no-watch"?: boolean;
  watched: string[];
}

function flags(args: readonly string[]): Flags {
  const out: Flags = { positional: [], files: {}, words: {}, watched: [] };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    const eq = arg.indexOf("=");
    const [name, inline] = arg.startsWith("--") ? (eq < 0 ? [arg.slice(2), undefined] : [arg.slice(2, eq), arg.slice(eq + 1)]) : [null, undefined];
    if (name === null) {
      out.positional.push(arg);
      continue;
    }
    if (name === "still" || name === "avatars" || name === "no-watch") {
      if (inline !== undefined) throw new WordBombError("INVALID", `preview: --${name} takes no value`);
      out[name] = true;
      continue;
    }
    if (name !== "port" && name !== "host" && name !== "lag" && name !== "players" && name !== "rooms" && name !== "file" && name !== "mode" && name !== "seats" && name !== "words" && name !== "watch") throw new WordBombError("INVALID", `preview: unknown option --${name}`);
    const value = inline ?? args[++i];
    if (value === undefined) throw new WordBombError("INVALID", `preview: --${name} needs a value`);
    if (name === "file") {
      const at = value.indexOf("=");
      if (at < 1 || at === value.length - 1) throw new WordBombError("INVALID", "preview: --file is path=local, like avatar-toolkit=node_modules/@wordbombio/avatar-toolkit/dist/client");
      out.files[value.slice(0, at)] = value.slice(at + 1);
      continue;
    }
    if (name === "words") {
      const m = /^([a-z]{2,3}(?:-[A-Z]{2})?)=(.+)$/.exec(value);
      out.words[m?.[1] ?? DEFAULT_LANGUAGE] = m?.[2] ?? value;
      continue;
    }
    if (name === "watch") {
      out.watched.push(value);
      continue;
    }
    out[name] = value;
  }
  return out;
}

main().catch((e: unknown) => {
  console.error(e instanceof WordBombError ? `${e.code}: ${e.message}` : e instanceof Error ? e.message : String(e));
  process.exit(1);
});
