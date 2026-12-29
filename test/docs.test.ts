import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import * as sdk from "../src/index.js";
import * as look from "../src/look/index.js";
import * as store from "../src/store.js";
import * as testing from "../src/testing.js";
import * as wire from "../src/wire/index.js";
import * as pace from "../src/pace/index.js";
import * as world from "../src/world/index.js";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\\/g, "/");
const DOCS = ["AGENTS.md", "README.md"];
const ENTRIES: Record<string, { path: string; values: string[] }> = {
  __sdk: { path: "src/index.ts", values: Object.keys(sdk) },
  __store: { path: "src/store.ts", values: Object.keys(store) },
  __testing: { path: "src/testing.ts", values: Object.keys(testing) },
  __look: { path: "src/look/index.ts", values: Object.keys(look) },
  __wire: { path: "src/wire/index.ts", values: Object.keys(wire) },
  __pace: { path: "src/pace/index.ts", values: Object.keys(pace) },
  __world: { path: "src/world/index.ts", values: Object.keys(world) },
};
const FREE = new Set([2304, 2552, 2582, 2593, 18004]);
const LOOSE_JS = new Set([7005, 7006, 7031, 7034, 18047, 18048, 2531, 2532, 2362, 2363]);
const LOOSE_JS_TEXT = /on type '(HTMLElement|Element|EventTarget|\{\}|typeof \w+)'|'null' is not assignable/;
const FILE = /\.(ts|js|mjs|json|md|html)$/;

const ROOTS: Record<string, string> = {
  bot: "__sdk.WordBomb",
  room: "__Either<__sdk.GameRoom, __sdk.WatchedRoom>",
  turn: "__sdk.Turn",
  game: "__Either<__sdk.HostedGame, __sdk.ChatGame>",
  world: "__Either<__world.HostWorld, __world.ClientWorld>",
  w: "__world.StepWorld",
  store: "__store.Store<unknown>",
  cmd: "__sdk.CommandInteraction",
  btn: "__sdk.ButtonInteraction",
  invite: "__sdk.ChatGameInvite",
  regen: "__sdk.Regen",
  look: "__look.Look",
  pace: "__pace.Pace",
  t: "__Either<__testing.TestGame, __testing.TestFeed>",
};
const CODE_ROOTS: Record<string, string> = { ...ROOTS, room: "__sdk.GameRoom", game: "__sdk.HostedGame" };
for (const [module, entry] of Object.entries(ENTRIES)) for (const name of entry.values) ROOTS[name] = CODE_ROOTS[name] = `typeof ${module}.${name}`;
const PRELUDE = [
  ...Object.keys(ENTRIES).map((m) => `import type * as ${m} from "@wordbombio/sdk${m === "__sdk" ? "" : `/${m.slice(2)}`}";`),
  "type __Either<A, B> = { [K in keyof A | keyof B]: K extends keyof A ? A[K] : K extends keyof B ? B[K] : never };",
  "",
].join("\n");
const EVENT_TABLES: Record<string, string> = { "## Events": "bot", "### Drawn modes": "game" };

interface Source {
  doc: string;
  line: number;
  text: string;
  js: boolean;
  offset: number;
}

const read = (doc: string) => readFileSync(root + doc, "utf8").replace(/\r\n/g, "\n");

function blocks(doc: string): Source[] {
  const out: Source[] = [];
  const lines = read(doc).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const open = /^```(ts|js)\s*$/.exec(lines[i] ?? "");
    if (!open) continue;
    const start = i + 1;
    while (i + 1 < lines.length && lines[i + 1] !== "```") i++;
    out.push({ doc, line: start + 1, text: lines.slice(start, i + 1).join("\n"), js: open[1] === "js", offset: 0 });
    i++;
  }
  return out;
}

function declared(text: string, js: boolean): Set<string> {
  const names = new Set<string>();
  const file = ts.createSourceFile(js ? "x.js" : "x.ts", text, ts.ScriptTarget.ES2022, false);
  const bind = (name: ts.BindingName) => {
    if (ts.isIdentifier(name)) names.add(name.text);
    else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bind(element.name);
  };
  for (const statement of file.statements) {
    if (ts.isVariableStatement(statement)) for (const d of statement.declarationList.declarations) bind(d.name);
    else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) && statement.name) names.add(statement.name.text);
    else if (ts.isImportDeclaration(statement) && statement.importClause) {
      const clause = statement.importClause;
      if (clause.name) names.add(clause.name.text);
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) names.add(bindings.name.text);
      else if (bindings) for (const element of bindings.elements) names.add(element.name.text);
    }
  }
  return names;
}

function withPrelude(source: Source, roots: Record<string, string>): Source {
  const own = declared(source.text, source.js);
  const free = Object.entries(roots).filter(([name]) => !own.has(name) && new RegExp(`(^|[^\\w$.])${name}\\b`).test(source.text));
  const head = source.js ? "" : PRELUDE + free.map(([name, type]) => `declare const ${name}: ${type};\n`).join("");
  return { ...source, text: head + source.text, offset: head.split("\n").length - 1 };
}

function heading(lines: string[], at: number): string {
  for (let i = at; i >= 0; i--) if (/^#{2,3} /.test(lines[i] ?? "")) return lines[i] ?? "";
  return "";
}

function eventRows(doc: string): Array<{ line: number; target: string; event: string }> {
  const lines = read(doc).split("\n");
  const out: Array<{ line: number; target: string; event: string }> = [];
  lines.forEach((line, i) => {
    if (!line.startsWith("| `")) return;
    const target = EVENT_TABLES[heading(lines, i)];
    if (!target) return;
    for (const event of (line.split("|")[1] ?? "").matchAll(/`([a-z][\w.]*)`/g)) out.push({ line: i + 1, target, event: event[1] ?? "" });
  });
  return out;
}

function names(doc: string, events: Set<string>): Source[] {
  const out: Source[] = eventRows(doc).map((row) => ({ doc, line: row.line, text: `${row.target}.on(${JSON.stringify(row.event)}, () => {});`, js: false, offset: 0 }));
  let fenced = false;
  read(doc)
    .split("\n")
    .forEach((line, i) => {
      if (line.startsWith("```")) fenced = !fenced;
      if (fenced) return;
      for (const span of line.matchAll(/`([^`\n]+)`/g)) {
        const text = span[1] ?? "";
        const chain = /^([A-Za-z_]+)((?:\.[A-Za-z_$][\w$]*)+)/.exec(text);
        if (!chain || !chain[1] || !(chain[1] in ROOTS) || events.has(chain[0]) || FILE.test(chain[0])) continue;
        out.push({ doc, line: i + 1, text: `void ${chain[0]};`, js: false, offset: 0 });
      }
    });
  return out;
}

let built: { program: ts.Program; files: Map<string, Source> } | null = null;

function build(): { program: ts.Program; files: Map<string, Source> } {
  if (built) return built;
  const events = new Set(DOCS.flatMap((doc) => eventRows(doc).map((row) => row.event)));
  const sources = DOCS.flatMap((doc) => [...blocks(doc).map((b) => withPrelude(b, CODE_ROOTS)), ...names(doc, events).map((n) => withPrelude(n, ROOTS))]);
  const config = ts.parseJsonConfigFileContent(JSON.parse(read("tsconfig.json")), ts.sys, root);
  const options: ts.CompilerOptions = { ...config.options, noEmit: true, allowJs: true, checkJs: true, moduleDetection: ts.ModuleDetectionKind.Force, noUnusedLocals: false, noUnusedParameters: false };
  const files = new Map<string, Source>();
  sources.forEach((source, n) => files.set(`${root}docs-check/${n}.${source.js ? "js" : "ts"}`, source));
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (name, language, ...rest) => {
    const source = files.get(name.replace(/\\/g, "/"));
    return source ? ts.createSourceFile(name, source.text, language, true) : getSourceFile(name, language, ...rest);
  };
  const fileExists = host.fileExists.bind(host);
  host.fileExists = (name) => files.has(name.replace(/\\/g, "/")) || fileExists(name);
  const entries = Object.values(ENTRIES).map((e) => root + e.path);
  built = { program: ts.createProgram([...files.keys(), ...entries, `${root}wordbomb.d.ts`], options, host), files };
  return built;
}

function exportsOf(module: keyof typeof ENTRIES): string[] {
  const { program } = build();
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(root + (ENTRIES[module]?.path ?? ""));
  const symbol = file && checker.getSymbolAtLocation(file);
  assert.ok(symbol, module);
  return checker.getExportsOfModule(symbol).map((s) => s.name);
}

test("code blocks and API names in the docs match the package's types", () => {
  const { program, files } = build();
  assert.ok(files.size > 100);
  const errors: string[] = [];
  for (const [name, source] of files) {
    const file = program.getSourceFile(name);
    if (!file) continue;
    for (const d of [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)]) {
      const text = ts.flattenDiagnosticMessageText(d.messageText, "\n");
      if (FREE.has(d.code) || (d.code === 2307 && /'\.\.?\//.test(text))) continue;
      if (source.js && (LOOSE_JS.has(d.code) || LOOSE_JS_TEXT.test(text))) continue;
      const line = d.start === undefined ? 0 : file.getLineAndCharacterOfPosition(d.start).line - source.offset;
      errors.push(`${source.doc}:${source.line + Math.max(0, line)}: ${text}`);
    }
  }
  assert.deepEqual(errors, []);
});

test("the Exports section lists the package's values, and every type it names exists", () => {
  const agents = read("AGENTS.md");
  const section = agents.slice(agents.indexOf("\n## Exports"));
  const values = /^Values: (.+)$/m.exec(section)?.[1] ?? "";
  assert.deepEqual([...values.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort(), [...(ENTRIES.__sdk?.values ?? [])].sort());
  const known = new Set(Object.keys(ENTRIES).flatMap((m) => exportsOf(m)));
  const named = [...section.matchAll(/`([A-Z]\w*)`/g)].map((m) => m[1] ?? "");
  assert.deepEqual(named.filter((name) => !known.has(name)), []);
  const unmentioned = Object.values(ENTRIES).flatMap((e) => e.values).filter((name) => !new RegExp(`\\b${name}\\b`).test(agents));
  assert.deepEqual(unmentioned, []);
});

test("every member of the client's wb is mentioned in AGENTS.md", () => {
  const agents = read("AGENTS.md");
  const dts = ts.createSourceFile("wordbomb.d.ts", read("wordbomb.d.ts"), ts.ScriptTarget.ES2022, false);
  const wb = dts.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === "Wb");
  assert.ok(wb);
  const members = wb.members.map((m) => (m.name && ts.isIdentifier(m.name) ? m.name.text : "")).filter(Boolean);
  assert.ok(members.length > 10);
  assert.deepEqual(members.filter((name) => !agents.includes(`wb.${name}`)), []);
});

test("the MCP server section lists every MCP tool", () => {
  const agents = read("AGENTS.md");
  const section = agents.slice(agents.indexOf("\n## MCP server"));
  const listed = (/^Tools: (.+)$/m.exec(section)?.[1] ?? "").replace(/\([^)]*\)/g, "");
  let tools: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const keys = node.properties.map((p) => (p.name && ts.isIdentifier(p.name) ? p.name.text : ""));
      if (keys.includes("status") && keys.includes("events")) tools = keys;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("mcp.ts", read("src/mcp.ts"), ts.ScriptTarget.ES2022, true));
  assert.ok(tools.length > 10);
  assert.deepEqual([...listed.matchAll(/`(\w+)`/g)].map((m) => m[1]).sort(), tools.sort());
});

test("the Rooms section lists the modes in MODES", () => {
  const line = /^Modes: (.+)$/m.exec(read("AGENTS.md"))?.[1] ?? "";
  const listed = Object.fromEntries([...line.matchAll(/(\d+) ([a-z ]+?)(?=,| \(|$)/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual(listed, Object.fromEntries(Object.entries(sdk.MODES).map(([id, name]) => [id, name])));
});
