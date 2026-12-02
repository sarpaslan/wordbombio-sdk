import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { textOf } from "./commands.js";
import { invalid, WordBombError } from "./errors.js";
import { Http } from "./http.js";
import { Session } from "./session.js";
import { resolveTarget, type Target, type TargetName } from "./targets.js";
import { list, num, record, str } from "./util.js";

type Esbuild = typeof import("esbuild");
type Json = Record<string, unknown>;
type Side = "client" | "server";

export interface PublishOptions {
  key: string;
  target: TargetName | Target;
}

interface Entry {
  k: string;
  file: string;
}

interface LocalFile {
  p: string;
  path: string;
  size: number;
}

interface Upload {
  p: string;
  size: number;
  type: string;
  read(): Promise<Uint8Array<ArrayBuffer>>;
}

interface Project {
  manifest: Json;
  client: Entry[];
  server: Entry[];
  assets: LocalFile[];
  data: LocalFile[];
  summary: string;
}

const CONFIG = "wordbomb.json";
const MODULE_KEY = /^[a-z0-9-]{1,24}$/;
const SETTING_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,23}$/;
const PATH_PART = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;
const FORBIDDEN = /(?<![\w$.])(?:eval|import)\s*\(|<!--|-->/;
const PATH_MAX = 128;
const NAME_MAX = 32;
const DESC_MAX = 175;
const TICK_MIN = 100;
const MODULES_MAX = 8;
const SETTINGS_MAX = 10;
const CHOICES_MAX = 25;
const SCENARIO_MODES_MAX = 64;
const FILES_MAX = 256;
const KB = 1024;
const CLIENT_MAX = 512 * KB;
const SERVER_MAX = 1024 * KB;
const ASSETS_MAX = 5 * 1024 * KB;
const BODY_MAX = 2 * 1024 * KB;
const UPLOADS_AT_ONCE = 4;
const TOP_FIELDS = ["events", "modes", "scenarios", "assets", "serverData"];
const MODE_FIELDS = ["k", "name", "desc", "icon", "minPlayers", "maxPlayers", "turn", "win", "input", "timer", "perPlayerPrompt", "numeric", "tick", "layers", "settings", "locales", "excludeLocales", "client", "server"];
const SCENARIO_FIELDS = ["k", "name", "desc", "icon", "modes", "base", "match", "mask", "tick", "layers", "settings", "locales", "excludeLocales", "client", "server"];
const SETTING_FIELDS = ["key", "type", "label", "default", "min", "max", "choices"];
const BASE_FIELDS = ["health", "t", "healthGain", "wpp_min", "wpp_max", "wpp_d"];
const LAYERS = ["background", "stage", "prompt", "hud"];
const LOCALES = ["en-US", "pt-BR", "tr-TR", "fr-FR", "es-ES", "tl-TL", "de-DE", "it-IT", "id-ID", "sv-SE", "ru", "ca-CA", "ar", "fi", "nl", "mc-MC", "ro", "pl", "el-GR", "uk", "cs", "hi", "cy", "ja", "vi"];
const TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".webm": "audio/webm",
  ".json": "application/json",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
};

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const readBytes = (path: string) => readFile(path).then((buffer) => new Uint8Array(buffer));

const typeOf = (p: string) => TYPES[extname(p).toLowerCase()] ?? "";

function sizeText(bytes: number): string {
  return bytes >= 1024 * KB ? `${(bytes / KB / KB).toFixed(2)} MB` : `${(bytes / KB).toFixed(1)} KB`;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function object(value: unknown, path: string, fields: readonly string[]): Json {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(path || CONFIG, "must be an object");
  const o = record(value);
  for (const key of Object.keys(o)) if (!fields.includes(key)) throw invalid(path ? `${path}.${key}` : key, "is not a field here");
  return o;
}

function array(value: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(value)) throw invalid(path, "must be an array");
  if (value.length > max) throw invalid(path, `has ${value.length} entries, the limit is ${max}`);
  return value;
}

function finite(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalid(path, "must be a number");
  return value;
}

function whole(value: unknown, path: string, min: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min) throw invalid(path, `must be a whole number of at least ${min}`);
  return value;
}

function bool(value: unknown, path: string): void {
  if (typeof value !== "boolean") throw invalid(path, "must be true or false");
}

function flag(value: unknown, path: string): void {
  if (value !== undefined) bool(value, path);
}

function choice(value: unknown, path: string, options: readonly string[]): void {
  if (typeof value !== "string" || !options.includes(value)) throw invalid(path, `must be one of ${options.join(", ")}`);
}

function locales(value: unknown, path: string): void {
  if (value === undefined) return;
  array(value, path, LOCALES.length).forEach((locale, i) => {
    if (typeof locale !== "string" || !LOCALES.includes(locale)) throw invalid(`${path}[${i}]`, `must be a Word Bomb locale: ${LOCALES.join(", ")}`);
  });
}

function layers(value: unknown, path: string): number {
  const seen = new Set<string>();
  const all = array(value, path, LAYERS.length);
  all.forEach((layer, i) => {
    choice(layer, `${path}[${i}]`, LAYERS);
    if (seen.has(str(layer))) throw invalid(`${path}[${i}]`, `"${str(layer)}" is listed twice`);
    seen.add(str(layer));
  });
  return all.length;
}

function setting(value: unknown, path: string, keys: Set<string>): void {
  const o = object(value, path, SETTING_FIELDS);
  const key = o.key;
  if (typeof key !== "string" || !SETTING_KEY.test(key)) throw invalid(`${path}.key`, "must be 1 to 24 letters, digits, _ or -, starting with a letter or digit");
  if (keys.has(key)) throw invalid(`${path}.key`, `"${key}" is used twice`);
  keys.add(key);
  choice(o.type, `${path}.type`, ["number", "bool", "choice"]);
  textOf(o.label, `${path}.label`, NAME_MAX);
  if (o.type !== "number" && (o.min !== undefined || o.max !== undefined)) throw invalid(path, "min and max only go with type number");
  if (o.type !== "choice" && o.choices !== undefined) throw invalid(`${path}.choices`, "only goes with type choice");
  if (o.type === "bool") {
    bool(o.default, `${path}.default`);
    return;
  }
  if (o.type === "choice") {
    const options = array(o.choices, `${path}.choices`, CHOICES_MAX).map((item, i) => textOf(item, `${path}.choices[${i}]`, NAME_MAX));
    if (!options.length) throw invalid(`${path}.choices`, `needs 1 to ${CHOICES_MAX} choices`);
    if (typeof o.default !== "string" || !options.includes(o.default)) throw invalid(`${path}.default`, "must be one of its choices");
    return;
  }
  const initial = finite(o.default, `${path}.default`);
  const min = o.min === undefined ? -Infinity : finite(o.min, `${path}.min`);
  const max = o.max === undefined ? Infinity : finite(o.max, `${path}.max`);
  if (initial < min || initial > max) throw invalid(`${path}.default`, "must be between min and max");
}

function entry(root: string, value: unknown, path: string): void {
  if (value === undefined) throw invalid(path, "is required");
  if (typeof value !== "string" || !value.trim()) throw invalid(path, "must be a path");
  const file = resolve(root, value);
  if (!existsSync(file)) throw invalid(path, `points at ${file}, which doesn't exist`);
}

function sides(root: string, o: Json, path: string, layerCount: number, needsServer: boolean): void {
  if (layerCount) entry(root, o.client, `${path}.client`);
  else if (o.client !== undefined) throw invalid(`${path}.client`, "needs layers, a module without layers has no client part");
  if (needsServer || o.server !== undefined) entry(root, o.server, `${path}.server`);
}

function common(o: Json, path: string, keys: Set<string>, icons: Map<string, unknown>): void {
  const k = o.k;
  if (typeof k !== "string" || !MODULE_KEY.test(k)) throw invalid(`${path}.k`, "must be 1 to 24 lowercase letters, digits or dashes");
  if (keys.has(k)) throw invalid(`${path}.k`, `"${k}" is used twice in this manifest`);
  keys.add(k);
  textOf(o.name, `${path}.name`, NAME_MAX);
  if (o.desc !== undefined) textOf(o.desc, `${path}.desc`, DESC_MAX);
  if (o.icon !== undefined) icons.set(`${path}.icon`, o.icon);
  if (o.tick !== undefined) whole(o.tick, `${path}.tick`, TICK_MIN);
  if (o.settings !== undefined) {
    const settingKeys = new Set<string>();
    array(o.settings, `${path}.settings`, SETTINGS_MAX).forEach((item, i) => setting(item, `${path}.settings[${i}]`, settingKeys));
  }
  locales(o.locales, `${path}.locales`);
  locales(o.excludeLocales, `${path}.excludeLocales`);
}

function mode(root: string, value: unknown, path: string, keys: Set<string>, icons: Map<string, unknown>): void {
  const o = object(value, path, MODE_FIELDS);
  common(o, path, keys, icons);
  const min = whole(o.minPlayers, `${path}.minPlayers`, 1);
  if (o.maxPlayers !== undefined) whole(o.maxPlayers, `${path}.maxPlayers`, min);
  choice(o.turn, `${path}.turn`, ["turn", "all"]);
  choice(o.win, `${path}.win`, ["last", "score", "first", "puzzle"]);
  choice(o.input, `${path}.input`, ["submit", "raw"]);
  choice(o.timer, `${path}.timer`, ["managed", "app"]);
  flag(o.perPlayerPrompt, `${path}.perPlayerPrompt`);
  flag(o.numeric, `${path}.numeric`);
  sides(root, o, path, layers(o.layers, `${path}.layers`), true);
}

function scenario(root: string, value: unknown, path: string, keys: Set<string>, icons: Map<string, unknown>): void {
  const o = object(value, path, SCENARIO_FIELDS);
  common(o, path, keys, icons);
  const modes = array(o.modes, `${path}.modes`, SCENARIO_MODES_MAX);
  if (!modes.length) throw invalid(`${path}.modes`, "needs at least one mode");
  modes.forEach((m, i) => whole(m, `${path}.modes[${i}]`, 0));
  if (o.base !== undefined) {
    const base = object(o.base, `${path}.base`, BASE_FIELDS);
    for (const field of ["health", "t", "wpp_min", "wpp_max"]) if (base[field] !== undefined) whole(base[field], `${path}.base.${field}`, 0);
    for (const field of ["healthGain", "wpp_d"]) flag(base[field], `${path}.base.${field}`);
  }
  if (o.match !== undefined) choice(o.match, `${path}.match`, ["contains", "starts", "ends", "none"]);
  flag(o.mask, `${path}.mask`);
  sides(root, o, path, o.layers === undefined ? 0 : layers(o.layers, `${path}.layers`), o.tick !== undefined);
}

async function walk(dir: string, prefix: string, out: LocalFile[]): Promise<void> {
  const items = (await readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const item of items) {
    if (item.name.startsWith(".")) continue;
    const p = `${prefix}/${item.name}`;
    if (!PATH_PART.test(item.name)) throw invalid(p, "may only use letters, digits, dots, dashes and underscores");
    if (p.length > PATH_MAX) throw invalid(p, `is ${p.length} characters long, the limit is ${PATH_MAX}`);
    const full = join(dir, item.name);
    if (item.isDirectory()) await walk(full, p, out);
    else if (item.isFile()) out.push({ p, path: full, size: (await stat(full)).size });
  }
}

async function folder(root: string, value: unknown, field: string, prefix: string): Promise<LocalFile[]> {
  if (value === undefined) return [];
  if (typeof value !== "string" || !value.trim()) throw invalid(field, "must be a folder path");
  const dir = resolve(root, value);
  if (!existsSync(dir) || !(await stat(dir)).isDirectory()) throw invalid(field, `points at ${dir}, which isn't a folder`);
  const out: LocalFile[] = [];
  await walk(dir, prefix, out);
  return out;
}

function entries(root: string, modules: unknown[], side: Side): Entry[] {
  const out: Entry[] = [];
  for (const m of modules) {
    const o = record(m);
    if (o[side] !== undefined) out.push({ k: str(o.k), file: resolve(root, str(o[side])) });
  }
  return out;
}

function stripped(modules: unknown[]): Json[] {
  return modules.map((m) => {
    const rest = { ...record(m) };
    delete rest.client;
    delete rest.server;
    return rest;
  });
}

function keysOf(modules: unknown[]): string {
  return modules.map((m) => str(record(m).k)).join(", ");
}

async function readProject(root: string): Promise<Project> {
  const file = join(root, CONFIG);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    throw new WordBombError("INVALID", existsSync(file) ? `${file} isn't valid JSON: ${reason(e)}` : `no ${CONFIG} in ${root}`);
  }
  const top = object(raw, "", TOP_FIELDS);
  flag(top.events, "events");
  const modes = top.modes === undefined ? [] : array(top.modes, "modes", MODULES_MAX);
  const scenarios = top.scenarios === undefined ? [] : array(top.scenarios, "scenarios", MODULES_MAX);
  const keys = new Set<string>();
  const icons = new Map<string, unknown>();
  modes.forEach((m, i) => mode(root, m, `modes[${i}]`, keys, icons));
  scenarios.forEach((s, i) => scenario(root, s, `scenarios[${i}]`, keys, icons));
  const assets = await folder(root, top.assets, "assets", "assets");
  const data = await folder(root, top.serverData, "serverData", "server");
  for (const a of assets) {
    if (!typeOf(a.p)) throw invalid(a.p, `isn't a file type assets may have (${Object.keys(TYPES).join(" ")})`);
    if (!a.size) throw invalid(a.p, "is empty");
  }
  const images = new Set(assets.filter((a) => typeOf(a.p).startsWith("image/")).map((a) => a.p));
  for (const [path, icon] of icons) if (typeof icon !== "string" || !images.has(icon)) throw invalid(path, "must be the path of an image under assets/ in this version, like assets/icon.png");
  const modules = [...modes, ...scenarios];
  const manifest: Json = {};
  if (top.events === true) manifest.events = true;
  if (modes.length) manifest.modes = stripped(modes);
  if (scenarios.length) manifest.scenarios = stripped(scenarios);
  const declared = [
    top.events === true ? "events" : "",
    modes.length ? `${plural(modes.length, "mode")} (${keysOf(modes)})` : "",
    scenarios.length ? `${plural(scenarios.length, "scenario")} (${keysOf(scenarios)})` : "",
  ].filter(Boolean);
  return {
    manifest,
    client: entries(root, modules, "client"),
    server: entries(root, modules, "server"),
    assets,
    data,
    summary: declared.join(", ") || "no events, modes or scenarios",
  };
}

async function loadEsbuild(): Promise<Esbuild> {
  try {
    return await import("esbuild");
  } catch (e) {
    throw new WordBombError("INVALID", `wordbomb publish needs esbuild, which didn't load: ${reason(e)}`);
  }
}

async function bundle(esbuild: Esbuild, root: string, side: Side, modules: Entry[]): Promise<{ bytes: Uint8Array<ArrayBuffer>; text: string }> {
  const lines = modules.map((m, i) => `import m${i} from ${JSON.stringify(`./${relative(root, m.file).split(sep).join("/")}`)};`);
  modules.forEach((m, i) => lines.push(`wb.define(${JSON.stringify(m.k)}, m${i});`));
  const result = await esbuild
    .build({
      stdin: { contents: lines.join("\n"), resolveDir: root, sourcefile: `${side}.entry.js`, loader: "js" },
      bundle: true,
      format: "iife",
      target: "es2022",
      platform: "browser",
      minify: true,
      write: false,
      logLevel: "silent",
    })
    .catch((e: unknown) => {
      throw new WordBombError("INVALID", `${side}.js didn't build: ${reason(e)}`);
    });
  const out = result.outputFiles[0];
  if (!out) throw new WordBombError("INVALID", `${side}.js didn't build: esbuild wrote nothing`);
  return { bytes: new Uint8Array(out.contents), text: out.text };
}

function scan(code: string): void {
  const hit = FORBIDDEN.exec(code);
  if (!hit) return;
  const near = code.slice(Math.max(0, hit.index - 40), hit.index + 40);
  throw new WordBombError("INVALID", `client.js contains ${JSON.stringify(hit[0])}, and eval(, import(, <!-- and --> aren't allowed. Near: ${near}`);
}

async function pool<T>(items: readonly T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (let item = items[next++]; item !== undefined; item = items[next++]) await fn(item);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

async function put(file: Upload, url: string): Promise<void> {
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": file.type }, body: await file.read() }).catch((e: unknown) => {
    throw new WordBombError("HTTP", `${file.p} upload failed: ${reason(e)}`);
  });
  if (!res.ok) throw new WordBombError("HTTP", `${file.p} upload failed with ${res.status}`, res.status);
}

async function call<T>(request: Promise<T>, v = 0): Promise<T> {
  try {
    return await request;
  } catch (e) {
    if (!(e instanceof WordBombError)) throw e;
    if (e.status === 400) throw new WordBombError("INVALID", e.message, 400);
    if (v && (e.status === 404 || e.status === 409)) throw new WordBombError("HTTP", `a newer publish replaced version ${v}, publish again`, e.status);
    throw e;
  }
}

export async function publish(dir: string, opts: PublishOptions): Promise<string> {
  const root = resolve(dir);
  const project = await readProject(root);
  const built: string[] = [];
  const uploads: Upload[] = [];
  const srv: Array<{ p: string; b64: string }> = [];
  const esbuild = project.client.length || project.server.length ? await loadEsbuild() : null;
  if (esbuild && project.client.length) {
    const client = await bundle(esbuild, root, "client", project.client);
    const bytes = client.bytes.byteLength;
    if (bytes > CLIENT_MAX) throw new WordBombError("INVALID", `client.js is ${sizeText(bytes)}, the limit is ${sizeText(CLIENT_MAX)}`);
    scan(client.text);
    uploads.push({ p: "client.js", size: bytes, type: "text/javascript", read: async () => client.bytes });
    built.push(`client.js ${sizeText(bytes)}`);
  }
  if (esbuild && project.server.length) {
    const server = await bundle(esbuild, root, "server", project.server);
    srv.push({ p: "server.js", b64: Buffer.from(server.bytes).toString("base64") });
    built.push(`server.js ${sizeText(server.bytes.byteLength)}`);
  }
  if (project.data.length) {
    for (const f of project.data) srv.push({ p: f.p, b64: (await readFile(f.path)).toString("base64") });
    built.push(`${plural(project.data.length, "server data file")} ${sizeText(project.data.reduce((sum, f) => sum + f.size, 0))}`);
  }
  const serverBytes = srv.reduce((sum, f) => sum + Buffer.byteLength(f.b64, "base64"), 0);
  if (serverBytes > SERVER_MAX) throw new WordBombError("INVALID", `server.js and server data come to ${sizeText(serverBytes)}, the limit is ${sizeText(SERVER_MAX)}`);
  const assetBytes = project.assets.reduce((sum, f) => sum + f.size, 0);
  if (assetBytes > ASSETS_MAX) throw new WordBombError("INVALID", `assets come to ${sizeText(assetBytes)}, the limit is ${sizeText(ASSETS_MAX)}`);
  for (const f of project.assets) uploads.push({ p: f.p, size: f.size, type: typeOf(f.p), read: () => readBytes(f.path) });
  if (project.assets.length) built.push(`${plural(project.assets.length, "asset")} ${sizeText(assetBytes)}`);
  if (uploads.length > FILES_MAX) throw new WordBombError("INVALID", `client.js and assets come to ${uploads.length} files, the limit is ${FILES_MAX}`);
  if (srv.length > FILES_MAX) throw new WordBombError("INVALID", `server.js and server data come to ${srv.length} files, the limit is ${FILES_MAX}`);
  const body = { manifest: project.manifest, files: uploads.map((f) => ({ p: f.p, size: f.size, type: f.type })), srv };
  const bodyBytes = Buffer.byteLength(JSON.stringify(body));
  if (bodyBytes > BODY_MAX) throw new WordBombError("INVALID", `the manifest and server code come to ${sizeText(bodyBytes)}, the limit is ${sizeText(BODY_MAX)}`);

  const session = new Session(resolveTarget(opts.target), opts.key, () => {}, () => {});
  try {
    await session.refresh();
    const http = new Http(session);
    const created = record(await call(http.post("player", "/apps/me/versions", body)));
    const v = num(created.v);
    if (!v) throw new WordBombError("HTTP", "publishing got no version number back");
    const urls = new Map<string, string>();
    for (const u of list(created.uploads)) urls.set(str(record(u).p), str(record(u).url));
    const missing = uploads.find((f) => !urls.get(f.p));
    if (missing) throw new WordBombError("HTTP", `version ${v} got no upload url for ${missing.p}`);
    await pool(uploads, UPLOADS_AT_ONCE, (f) => put(f, urls.get(f.p) ?? ""));
    const live = num(record(await call(http.post("player", `/apps/me/versions/${v}/confirm`), v)).v, v);
    return [
      `${session.me.name || "application"} [id ${session.me.id}]: ${project.summary}`,
      built.length ? `built ${built.join(", ")}` : "nothing to build",
      `live version: ${live}`,
    ].join("\n");
  } finally {
    session.close();
  }
}
