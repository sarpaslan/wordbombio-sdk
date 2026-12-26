import { createHash } from "node:crypto";
import { statSync, watch, type FSWatcher } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WordBombError } from "./errors.js";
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
const WIRE_FILE = `${SDK_DIR}/wire.js`;
const CODE = /\.(?:m?js|html)$/;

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
  const files: Entry[] = [];
  const parts: Uint8Array[] = [];
  let bytes = 0;
  for (const { p, abs, data: given } of found) {
    if (p.length > PATH_MAX || !PATH.test(p)) throw refuse(`${p}: paths are letters, digits, _ . - and /`);
    if (p === RUNTIME_FILE || p.endsWith(`/${RUNTIME_FILE}`)) throw refuse(`${p}: ${RUNTIME_FILE} is the Word Bomb runtime, the server serves it next to every page; rename your file`);
    const data = given ?? new Uint8Array(await readFile(abs));
    if (data.length > BUNDLE_FILE_BYTES) throw refuse(`${p} is over ${BUNDLE_FILE_BYTES / 1024 / 1024} MB`);
    bytes += data.length;
    if (bytes > BUNDLE_BYTES) throw refuse(`files add up to over ${BUNDLE_BYTES / 1024 / 1024} MB`);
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

export const wireFile = (): Promise<Uint8Array> => built("wire.js");

export async function sdkFiles(dir: string, files: readonly BundleFile[], world: (() => Promise<Uint8Array>) | null, wire = wireFile): Promise<BundleFile[]> {
  const out = world ? [{ p: WORLD_FILE, data: await world() }] : [];
  if (files.some((f) => CODE.test(f.p) && Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength).includes(WIRE_FILE)) || (await holds(dir, [WIRE_FILE]))) out.push({ p: WIRE_FILE, data: await wire() });
  return out;
}

export async function holds(dir: string, texts: readonly string[]): Promise<boolean> {
  const found: Array<{ p: string; abs: string }> = [];
  try {
    await collect(dir, dir, "", found);
  } catch {
    return false;
  }
  if (found.length > BUNDLE_FILES || found.some((f) => texts.includes(f.p))) return false;
  const left = new Set(texts);
  for (const { p, abs } of found) {
    if (!CODE.test(p)) continue;
    const code = await readFile(abs);
    for (const text of left) if (code.includes(text)) left.delete(text);
    if (left.size === 0) return true;
  }
  return false;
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
  const wire = once(wireFile);
  const uploads: number[] = [];
  let blockedUntil = 0;
  let refusals = 0;
  const limited = (wait: number) => {
    const minutes = Math.max(1, Math.ceil(wait / 60_000));
    return new WordBombError("RATE_LIMITED", `client bundle upload: the server takes ${UPLOADS_PER_HOUR} uploads an hour, so this one waits about ${minutes} minute${minutes === 1 ? "" : "s"}`, 429, wait);
  };
  return async (dir, withWorld = false, files = null) => {
    const extra = await extraFiles(files);
    const bundle = await packBundle(dir, [...(await sdkFiles(dir, extra, withWorld ? page : null, wire)), ...extra]);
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
const WATCH_RETRY_MS = 1000;

function identity(dir: string): string {
  try {
    const st = statSync(dir);
    return st.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeMs}` : "";
  } catch {
    return "";
  }
}

export function watchBundle(dir: string, changed: () => void, failed: (e: unknown) => void = () => {}): () => void {
  let watcher: FSWatcher | null = null;
  let armed = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let due = 0;
  let since = 0;
  let stopped = false;
  let told = false;
  const unarm = () => {
    watcher?.close();
    watcher = null;
  };
  const later = (fn: () => void, ms: number) => {
    if (timer) clearTimeout(timer);
    due = 0;
    timer = setTimeout(() => {
      timer = null;
      due = 0;
      if (!stopped) fn();
    }, ms);
  };
  const nudge = () => {
    const now = Date.now();
    if (!due) since = now;
    const at = Math.min(now + WATCH_DEBOUNCE_MS, since + WATCH_WAIT_MAX_MS);
    if (at === due) return;
    later(settle, at - now);
    due = at;
  };
  const settle = () => {
    const now = identity(dir);
    if (!now) {
      unarm();
      later(settle, WATCH_RETRY_MS);
      return;
    }
    if (now !== armed || !watcher) arm();
    if (watcher) changed();
  };
  const arm = () => {
    unarm();
    armed = identity(dir);
    if (!armed) return;
    try {
      const next = watch(dir, { recursive: true }, nudge);
      next.on("error", (e) => {
        if (watcher !== next) return;
        unarm();
        if (identity(dir) && !told) {
          told = true;
          failed(new WordBombError("INVALID", `watching ${dir} failed (${e.message}), watching it again`));
        }
        later(settle, WATCH_RETRY_MS);
      });
      watcher = next;
      told = false;
    } catch (e) {
      if (!told) {
        told = true;
        failed(new WordBombError("INVALID", `can't watch ${dir} (${e instanceof Error ? e.message : String(e)}), trying again`));
      }
      later(settle, WATCH_RETRY_MS);
    }
  };
  arm();
  if (!watcher) later(settle, WATCH_RETRY_MS);
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    unarm();
  };
}
