import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { ENV_TEMPLATE } from "./env.js";
import { VERSION } from "./version.js";

const BOT_TS = `import { WordBomb } from "@wordbombio/sdk";

const bot = await WordBomb.connect({ typing: { speed: 300, jitter: 0.25, typos: 0.05 }, autoplay: true, acceptFriends: true, followInvites: true });
console.log(\`logged in as \${bot.me.name}\`);

bot.command({ name: "ping", description: "Check that the bot is awake" }, (cmd) => cmd.reply("pong"));

bot.on("dm.message", (message) => {
  if (message.text) void message.reply(\`hi \${message.from.name}, you said: \${message.text}\`);
});

bot.on("room.joined", ({ room }) => console.log(\`in room \${room.id}\`));

if (bot.capabilities.seat) await bot.rooms.create();
else console.log("Bot is off: turn it on in the application's Settings page in the Applications tab to sit in rooms");
`;

const AGENTS_POINTER = `
## Word Bomb application

This project is a Word Bomb application built on \`@wordbombio/sdk\`. Before changing its code, read \`node_modules/@wordbombio/sdk/AGENTS.md\`: it explains the API, every event name, the rules applications must follow and how to run things. The \`wordbomb\` MCP server in \`.mcp.json\` lets you drive the application directly.
`;

const PACKAGE_JSON = {
  name: "my-wordbomb-bot",
  private: true,
  type: "module",
  engines: { node: ">=22.12" },
  scripts: { start: "node --env-file-if-exists=.env --import tsx bot.ts" },
  dependencies: { "@wordbombio/sdk": `^${VERSION}` },
  devDependencies: { tsx: "^4.19.2" },
};

const MCP_SERVER = {
  command: "npx",
  args: ["-y", "@wordbombio/sdk", "mcp"],
};

async function writeIfMissing(file: string, content: string, log: string[]): Promise<void> {
  if (existsSync(file)) {
    log.push(`kept ${file} (already exists)`);
    return;
  }
  await writeFile(file, content);
  log.push(`wrote ${file}`);
}

async function mergeMcp(file: string, log: string[]): Promise<void> {
  let config: { mcpServers?: Record<string, unknown> } = {};
  if (existsSync(file)) {
    try {
      config = JSON.parse(await readFile(file, "utf8"));
    } catch {
      log.push(`kept ${file} (not valid JSON, add the wordbomb server by hand)`);
      return;
    }
  }
  const servers = config.mcpServers ?? {};
  if (servers.wordbomb) {
    log.push(`kept ${file} (wordbomb server already there)`);
    return;
  }
  config.mcpServers = { ...servers, wordbomb: MCP_SERVER };
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`);
  log.push(`added the wordbomb MCP server to ${file}`);
}

async function append(file: string, content: string, log: string[]): Promise<void> {
  const current = existsSync(file) ? await readFile(file, "utf8") : "";
  await appendFile(file, current && !current.endsWith("\n") ? `\n${content}` : content);
  log.push(`${current ? "updated" : "wrote"} ${file}`);
}

async function ignore(file: string, entries: string[], log: string[]): Promise<void> {
  const current = existsSync(file) ? await readFile(file, "utf8") : "";
  const lines = new Set(current.split(/\r?\n/).map((l) => l.trim()));
  const missing = entries.filter((e) => !lines.has(e) && !lines.has(`/${e}`));
  if (!missing.length) {
    log.push(`kept ${file} (already ignores ${entries.join(" and ")})`);
    return;
  }
  await append(file, `${missing.join("\n")}\n`, log);
}

async function pointAgents(file: string, log: string[]): Promise<void> {
  const current = existsSync(file) ? await readFile(file, "utf8") : "";
  if (current.includes("@wordbombio/sdk")) {
    log.push(`kept ${file} (already points at @wordbombio/sdk)`);
    return;
  }
  await append(file, AGENTS_POINTER.trimStart(), log);
}

export async function init(dir: string): Promise<string> {
  const root = resolve(dir);
  await mkdir(root, { recursive: true });
  const log: string[] = [];
  await writeIfMissing(join(root, "package.json"), `${JSON.stringify(PACKAGE_JSON, null, 2)}\n`, log);
  await writeIfMissing(join(root, "bot.ts"), BOT_TS, log);
  await writeIfMissing(join(root, ".env.example"), ENV_TEMPLATE, log);
  await writeIfMissing(join(root, ".env"), ENV_TEMPLATE, log);
  await ignore(join(root, ".gitignore"), ["node_modules", ".env"], log);
  await mergeMcp(join(root, ".mcp.json"), log);
  await pointAgents(join(root, "AGENTS.md"), log);
  return [
    ...log,
    "",
    "next:",
    "  1. create an application in the Applications tab at https://wordbomb.io/bots, turn Bot on in its Settings page and paste its key into .env",
    "  2. npm install",
    "  3. npm start",
    "agents: the wordbomb MCP server in .mcp.json reads the same .env from this folder",
  ].join("\n");
}
