import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WordBombError } from "./errors.js";
import { watchFolder } from "./folder.js";
import { withPreloads } from "./preload.js";
import type { Session } from "./session.js";
import { httpError, readBody } from "./util.js";

const BUNDLE_FILES = 300;
const COUNT_MAX = 5000;
const BUNDLE_BYTES = 20 * 1024 * 1024;
const BUNDLE_FILE_BYTES = 4 * 1024 * 1024;

const PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/;
const PATH_MAX = 200;
const MANIFEST_BYTES = 64 * 1024;
const RUNTIME_FILE = "wordbomb.js";
const UPLOADS_PER_HOUR = 60;
const HOUR_MS = 3_600_000;
const LIMITED_WAIT_MS = 5 * 60_000;
const SDK_DIR = "_sdk";
const WORLD_FILE = `${SDK_DIR}/world.js`;
const CODE = /\.(?:m?js|html)$/;

export const PAGE_FILES = ["wire.js", "pace.js", "look.js"] as const;

export type PageFile = (typeof PAGE_FILES)[number];

export interface Bundle {
  hash: string;
  body: Uint8Array<ArrayBuffer>;
  files: number;
  bytes: number;
}

export interface BundleFile {
  p: string;
  data: Uint8Array;
}

interface Entry {
  p: string;
  s: number;
  h: string;
}

function sha256(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function refuse(message: string): WordBombError {
  return new WordBombError("INVALID", `client bundle: ${message}`);
}

async function collect(root: string, dir: string, prefix: string, out: Array<{ p: string; abs: string }>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const p = prefix ? `${prefix}/${entry.name}` : entry.name;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) await collect(root, abs, p, out);
    else if (entry.isFile()) out.push({ p, abs });
    if (out.length >= COUNT_MAX) return;
  }
}

function countFiles(found: ReadonlyArray<{ p: string }>, where: string): void {
  if (found.length <= BUNDLE_FILES) return;
  const folders = new Map<string, number>();
  for (const { p } of found) {
    const folder = p.slice(0, Math.max(0, p.lastIndexOf("/"))) || "the top folder";
    folders.set(folder, (folders.get(folder) ?? 0) + 1);
  }
  const most = [...folders].sort((a, b) => b[1] - a[1]).slice(0, 3);
  throw refuse(`${found.length >= COUNT_MAX ? `${COUNT_MAX} or more` : found.length} files in ${where}, and the limit is ${BUNDLE_FILES}. Most are in ${most.map(([folder, n]) => `${folder} (${n})`).join(", ")}`);
}

function preloaded(page: string, own: Uint8Array, files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const text = Buffer.from(own.buffer, own.byteOffset, own.byteLength).toString("latin1");
  const linked = withPreloads(page, text, files, page === "index.html" ? WORLD_FILE : null);
  return linked === text ? own : new Uint8Array(Buffer.from(linked, "latin1"));
}

export async function packBundle(dir: string, added: readonly BundleFile[] = []): Promise<Bundle> {
  const found: Array<{ p: string; abs: string; data?: Uint8Array }> = [];
  try {
    await collect(dir, dir, "", found);
  } catch (e) {
    throw refuse(`could not read ${dir}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (added.length) {
    const own = found.find((f) => f.p.split("/")[0] === SDK_DIR);
    if (own && added.some((a) => a.p.split("/")[0] === SDK_DIR)) throw refuse(`${own.p}: ${SDK_DIR} is where the package puts its libraries next to your files; rename your folder`);
    const mine = new Set(found.map((f) => f.p));
    for (const { p, data } of added) {
      if (mine.has(p)) throw refuse(`${p} is in your client and in files; rename one of them`);
      mine.add(p);
      found.push({ p, abs: "", data });
    }
  }
  countFiles(found, added.length ? `${dir} with the files added to it` : dir);
  found.sort((a, b) => (a.p < b.p ? -1 : a.p > b.p ? 1 : 0));
  if (!found.some((f) => f.p === "index.html")) throw refuse(`${dir} has no index.html`);
  const read = new Map<string, Uint8Array>();
  let bytes = 0;
  for (const { p, abs, data: given } of found) {
    if (p.length > PATH_MAX || !PATH.test(p)) throw refuse(`${p}: paths are letters, digits, _ . - and /`);
    if (p === RUNTIME_FILE || p.endsWith(`/${RUNTIME_FILE}`)) throw refuse(`${p}: ${RUNTIME_FILE} is the Word Bomb runtime, the server serves it next to every page; rename your file`);
    const data = given ?? new Uint8Array(await readFile(abs));
    if (data.length > BUNDLE_FILE_BYTES) throw refuse(`${p} is over ${BUNDLE_FILE_BYTES / 1024 / 1024} MB`);
    bytes += data.length;
    if (bytes > BUNDLE_BYTES) throw refuse(`files add up to over ${BUNDLE_BYTES / 1024 / 1024} MB`);
    read.set(p, data);
  }
  const files: Entry[] = [];
  const parts: Uint8Array[] = [];
  for (const [p, own] of read) {
    const linked = p.endsWith(".html") ? preloaded(p, own, read) : own;
    const data = linked.length > BUNDLE_FILE_BYTES || bytes + linked.length - own.length > BUNDLE_BYTES ? own : linked;
    bytes += data.length - own.length;
    files.push({ p, s: data.length, h: sha256(data) });
    parts.push(data);
  }
  const manifest = new TextEncoder().encode(JSON.stringify({ v: 1, files }));
  if (manifest.length > MANIFEST_BYTES) throw refuse(`the file list is ${manifest.length} bytes, the limit is ${MANIFEST_BYTES}: use fewer files or shorter paths`);
  const body = new Uint8Array(4 + manifest.length + bytes);
  new DataView(body.buffer).setUint32(0, manifest.length);
  body.set(manifest, 4);
  let at = 4 + manifest.length;
  for (const part of parts) {
    body.set(part, at);
    at += part.length;
  }
  return { hash: sha256(manifest).slice(0, 32), body, files: files.length, bytes };
}

async function call(session: Session, url: string, init: RequestInit): Promise<Response> {
  const send = () => fetch(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${session.token}` } });
  try {
    let res = await send();
    if (res.status === 401) {
      await session.refresh();
      res = await send();
    }
    return res;
  } catch (e) {
    if (e instanceof WordBombError) throw e;
    throw new WordBombError("HTTP", `could not reach ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function built(name: string): Promise<Uint8Array> {
  for (const url of [new URL(`./${name}`, import.meta.url), new URL(`../dist/${name}`, import.meta.url)]) {
    try {
      return new Uint8Array(await readFile(url));
    } catch {}
  }
  throw refuse(`the package's dist/${name} is missing, so your client's page can't get it. Reinstall @wordbombio/sdk, or build it when you run it from source`);
}

export function once(load: () => Promise<Uint8Array>): () => Promise<Uint8Array> {
  let read: Promise<Uint8Array> | null = null;
  return () =>
    (read ??= load().catch((e: unknown) => {
      read = null;
      throw e;
    }));
}

export const worldFile = (): Promise<Uint8Array> => built("worldpage.js");

export function pageFiles(): (name: PageFile) => Promise<Uint8Array> {
  const read = new Map<PageFile, () => Promise<Uint8Array>>();
  return (name) => {
    let load = read.get(name);
    if (!load) read.set(name, (load = once(() => built(name))));
    return load();
  };
}

export async function sdkFiles(dir: string, files: readonly BundleFile[], world: (() => Promise<Uint8Array>) | null, page = pageFiles()): Promise<BundleFile[]> {
  const out = world ? [{ p: WORLD_FILE, data: await world() }] : [];
  const left = new Set(PAGE_FILES.map((name) => `${SDK_DIR}/${name}`));
  for (const f of files) if (CODE.test(f.p)) strike(left, Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength));
  await search(dir, left);
  for (const name of PAGE_FILES) if (!left.has(`${SDK_DIR}/${name}`)) out.push({ p: `${SDK_DIR}/${name}`, data: await page(name) });
  return out;
}

function strike(left: Set<string>, code: Buffer): void {
  for (const text of left) if (code.includes(text)) left.delete(text);
}

async function search(dir: string, left: Set<string>): Promise<boolean> {
  const found: Array<{ p: string; abs: string }> = [];
  try {
    await collect(dir, dir, "", found);
  } catch {
    return false;
  }
  if (found.length > BUNDLE_FILES) return false;
  const own = found.filter((f) => left.delete(f.p));
  for (const { p, abs } of found) {
    if (left.size === 0) break;
    if (CODE.test(p)) strike(left, await readFile(abs));
  }
  for (const { p } of own) left.add(p);
  return true;
}

export async function holds(dir: string, texts: readonly string[]): Promise<boolean> {
  const left = new Set(texts);
  return (await search(dir, left)) && left.size === 0;
}

export const worldLibrary = (): Promise<Uint8Array> => built("world.js");

export type ExtraFiles = Readonly<Record<string, string | URL>>;

function localPath(source: string | URL): string {
  if (source instanceof URL) {
    if (source.protocol !== "file:") throw refuse(`files: ${source.href} isn't a file URL`);
    return fileURLToPath(source);
  }
  return resolve(source);
}

export async function extraFiles(files: ExtraFiles | null | undefined): Promise<BundleFile[]> {
  if (!files) return [];
  const out: BundleFile[] = [];
  for (const [p, source] of Object.entries(files)) {
    if (p.length > PATH_MAX || !PATH.test(p) || p.split("/")[0] === SDK_DIR) throw refuse(`files: ${p} isn't a bundle path: letters, digits, _ . - and /, and not under ${SDK_DIR}`);
    if (typeof source !== "string" && !(source instanceof URL)) throw refuse(`files: ${p} maps to a path or a file URL`);
    const abs = localPath(source);
    let info;
    try {
      info = await stat(abs);
    } catch {
      throw refuse(`files: ${p} maps to ${abs}, which doesn't exist`);
    }
    if (info.isFile()) {
      out.push({ p, data: new Uint8Array(await readFile(abs)) });
      continue;
    }
    if (!info.isDirectory()) throw refuse(`files: ${p} maps to ${abs}, which isn't a file or a folder`);
    const found: Array<{ p: string; abs: string }> = [];
    await collect(abs, abs, p, found);
    countFiles(found, abs);
    for (const f of found) out.push({ p: f.p, data: new Uint8Array(await readFile(f.abs)) });
  }
  return out;
}

export function bundlePublisher(session: Session, world: () => Promise<Uint8Array> = worldFile): (dir: string, withWorld?: boolean, files?: ExtraFiles | null) => Promise<string> {
  const page = once(world);
  const pages = pageFiles();
  const uploads: number[] = [];
  let blockedUntil = 0;
  let refusals = 0;
  const limited = (wait: number) => {
    const minutes = Math.max(1, Math.ceil(wait / 60_000));
    return new WordBombError("RATE_LIMITED", `client bundle upload: the server takes ${UPLOADS_PER_HOUR} uploads an hour, so this one waits about ${minutes} minute${minutes === 1 ? "" : "s"}`, 429, wait);
  };
  return async (dir, withWorld = false, files = null) => {
    const extra = await extraFiles(files);
    const bundle = await packBundle(dir, [...(await sdkFiles(dir, extra, withWorld ? page : null, pages)), ...extra]);
    const url = `${session.target.modes}/v1/bundles/${bundle.hash}`;
    const head = await call(session, url, { method: "HEAD" });
    if (head.ok) return bundle.hash;
    if (head.status !== 404) throw new WordBombError("HTTP", `client bundle check answered ${head.status}`, head.status);
    const now = Date.now();
    while (uploads.length && now - (uploads[0] ?? now) >= HOUR_MS) uploads.shift();
    const full = uploads.length >= UPLOADS_PER_HOUR ? (uploads[uploads.length - UPLOADS_PER_HOUR] ?? now) + HOUR_MS - now : 0;
    const wait = Math.max(full, blockedUntil - now);
    if (wait > 0) throw limited(wait);
    const res = await call(session, url, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: bundle.body });
    if (res.status === 429) {
      refusals++;
      const back = Math.min(LIMITED_WAIT_MS * 2 ** (refusals - 1), HOUR_MS);
      blockedUntil = Date.now() + back;
      throw limited(back);
    }
    if (!res.ok) {
      const { data, text } = await readBody(res);
      throw httpError("client bundle upload", res, data, text);
    }
    refusals = 0;
    blockedUntil = 0;
    uploads.push(Date.now());
    return bundle.hash;
  };
}

const WATCH_DEBOUNCE_MS = 1000;
const WATCH_WAIT_MAX_MS = 3000;

export function watchBundle(dir: string, changed: () => void, failed: (e: unknown) => void = () => {}): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let due = 0;
  let since = 0;
  const nudge = () => {
    const now = Date.now();
    if (!timer) since = now;
    const at = Math.min(now + WATCH_DEBOUNCE_MS, since + WATCH_WAIT_MAX_MS);
    if (timer) {
      if (at === due) return;
      clearTimeout(timer);
    }
    due = at;
    timer = setTimeout(() => {
      timer = null;
      if (existsSync(dir)) changed();
    }, at - now);
  };
  const stop = watchFolder(dir, true, nudge, (e) => failed(new WordBombError("INVALID", `can't watch ${dir} (${e instanceof Error ? e.message : String(e)}), trying again`)));
  return () => {
    stop();
    if (timer) clearTimeout(timer);
  };
}
