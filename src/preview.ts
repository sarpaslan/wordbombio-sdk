import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";
import { PAGE_FILES, pageFiles, worldFile, worldLibrary } from "./bundle.js";
import { WordBombError } from "./errors.js";
import { ROOM_PAGE, SOCKET_PATH } from "./previewpage.js";
import { PREVIEW_PLAYERS, PREVIEW_REPLIES, PreviewApp, seatRange } from "./previewrooms.js";
import { PageSocket } from "./socket.js";
import { wordReader } from "./spell.js";

export interface PreviewOptions {
  dir: string;
  port?: number;
  host?: string;
  lag?: number;
  players?: number;
  rooms?: number;
  still?: boolean;
  avatars?: boolean;
  world?: () => Promise<Uint8Array>;
  library?: () => Promise<Uint8Array>;
  files?: Readonly<Record<string, string>>;
  mode?: string;
  words?: Readonly<Record<string, string>>;
  seats?: string;
  watch?: boolean;
  watched?: readonly string[];
  built?: string;
}

export interface Preview {
  readonly url: string;
  close(): Promise<void>;
}

const MODE_PLAYERS = 32;
const MODE_ROOMS = 40;
const PORT_TRIES = 10;
const PORT_WAIT_MS = 200;
const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".bmp": "image/bmp",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".opus": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const OWN_FILES = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob: https://wordbomb.io http://localhost:* http://127.0.0.1:*",
  "worker-src 'self' blob:",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const RUNTIME_PATH = "/_preview/wb.js";
const ROOT_PATH = "/_preview/root/";
const SDK_PATH = "/_sdk/";
const WORLD_PATH = `${SDK_PATH}world.js`;
const LIBRARY_PATH = "/_preview/world.js";

function invalid(field: string, rule: string): WordBombError {
  return new WordBombError("INVALID", `preview: ${field} ${rule}`);
}

function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function urlPath(root: string, path: string): string {
  return relative(root, path).split(sep).map(encodeURIComponent).join("/");
}

function withImports(html: string, imports: Readonly<Record<string, string>>): { html: string; tag: string } {
  const text = (map: object): string => JSON.stringify(map).replace(/</g, "\\u003c");
  if (Object.keys(imports).length === 0) return { html, tag: "" };
  const own = /(<script\b[^>]*\btype\s*=\s*["']?importmap["']?[^>]*>)([\s\S]*?)<\/script>/i.exec(html);
  if (!own) return { html, tag: `<script type="importmap">${text({ imports })}</script>` };
  let map: unknown;
  try {
    map = JSON.parse(own[2] ?? "");
  } catch {
    return { html, tag: "" };
  }
  if (typeof map !== "object" || map === null) return { html, tag: "" };
  const before = "imports" in map && typeof map.imports === "object" ? map.imports : {};
  const start = own.index + (own[1] ?? "").length;
  return { html: html.slice(0, start) + text({ ...map, imports: { ...before, ...imports } }) + html.slice(start + (own[2] ?? "").length), tag: "" };
}

export function injectRuntime(page: string, imports: Readonly<Record<string, string>> = {}): string {
  const { html, tag } = withImports(page, imports);
  const TAG = `<script src="${RUNTIME_PATH}"></script>${tag}`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + TAG + html.slice(head.index + head[0].length);
  const doctype = /<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype.index + doctype[0].length) + TAG + html.slice(doctype.index + doctype[0].length);
  return TAG + html;
}

const AS_IN_A_ROOM = `for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) delete window[name];
if (typeof window.requestAnimationFrame === "function") {
  const ask = window.requestAnimationFrame.bind(window);
  const drop = window.cancelAnimationFrame.bind(window);
  const loops = new WeakSet();
  const asked = new Map();
  let running = null;
  let again = false;
  window.requestAnimationFrame = function requestAnimationFrame(fn) {
    if (typeof fn !== "function") return ask(fn);
    if (fn === running) {
      loops.add(fn);
      again = true;
    }
    const step = (now) => {
      running = fn;
      again = false;
      let failed = true;
      try {
        fn.call(window, now);
        failed = false;
      } finally {
        running = null;
        if (failed && !again && loops.has(fn) && asked.has(first)) asked.set(first, ask(step));
        else asked.delete(first);
      }
    };
    const first = ask(step);
    asked.set(first, first);
    return first;
  };
  window.cancelAnimationFrame = function cancelAnimationFrame(id) {
    drop(asked.get(id) ?? id);
    asked.delete(id);
  };
}
`;

const ALONE = `wb.ready = Promise.resolve().then(() => {
  isReady = true;
  emit("ready", wb);
  emit("players", wb.players);
  if (config.looks) setTimeout(() => {
    wb.players = Object.freeze(wb.players.map((p, i) => Object.freeze({ ...p, look: config.looks[i] })));
    wb.me = wb.players[0];
    emit("players", wb.players);
    if (hostGame) hostGame.dress();
  }, 300);
  return wb;
});
`;

export function previewRuntime(config: { host: string | null; lag: number; players?: number; still?: boolean; avatars?: boolean; room?: boolean }): string {
  const seats = PREVIEW_PLAYERS.slice(0, Math.max(1, Math.min(PREVIEW_PLAYERS.length, config.players ?? 1)));
  const looks = config.avatars ? seats.map((p) => p.look) : null;
  const roster = seats.map((p, i) => ({ sid: `s${i + 1}`, id: `u${i + 1}`, name: p.name, language: p.language, spectating: false, look: "" }));
  return `(() => {
"use strict";
const __name = (fn) => fn;
${AS_IN_A_ROOM}const words = (${wordReader})();
const config = ${JSON.stringify({ host: config.host, lag: config.lag, still: config.still === true, looks, world: WORLD_PATH, library: LIBRARY_PATH })};
const storage = ${config.room === true} ? window.sessionStorage : null;
let tell = null;
const roster = ${JSON.stringify(roster)}.map((p) => Object.freeze(p));
let hostGame = null;
const listeners = new Map();
let isReady = false;
const add = (name, fn) => {
  if (typeof fn !== "function") throw new TypeError("wb.on takes a function");
  let set = listeners.get(name);
  if (!set) listeners.set(name, (set = new Set()));
  set.add(fn);
  if (isReady && current[name]) {
    const seen = emitted.get(name);
    queueMicrotask(() => { if (set.has(fn) && emitted.get(name) === seen) fn(...current[name]()); });
  }
  return () => { set.delete(fn); };
};
const emitted = new Map();
const emit = (name, ...args) => {
  emitted.set(name, (emitted.get(name) || 0) + 1);
  for (const fn of [...(listeners.get(name) || [])]) {
    try { fn(...args); } catch (e) { console.error(e); }
  }
};
const UNSENDABLE = /[\\u0000-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069\\ud800-\\udfff]/u;
const NAME = /^[a-z][a-z0-9-]{0,23}$/;
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const sendable = (v, left) => {
  if (typeof v === "string") return !UNSENDABLE.test(v);
  if (!v || typeof v !== "object") return true;
  return left > 0 && Object.entries(v).every(([k, item]) => k.length <= 64 && k !== "__proto__" && !UNSENDABLE.test(k) && sendable(item, left - 1));
};
const checkData = (data) => {
  if (data === undefined) return;
  const raw = JSON.stringify(data);
  if (raw === undefined || new TextEncoder().encode(raw).length > 2048) throw new RangeError("input data must be JSON of at most 2048 bytes");
  if (!sendable(JSON.parse(raw), 8)) throw new TypeError("input data nests at most 8 deep, has keys of at most 64 characters other than __proto__, and no control, bidi or unpaired surrogate characters");
};
const promptText = (text) => (/[\\u1100-\\u11ff\\uac00-\\ud7a3]/.test(text) ? text.normalize("NFD").replace(/[\\u115f\\u1160]/g, "") : text);
const popupText = (what, v, max) => {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t || [...t].length > max || UNSENDABLE.test(t)) throw new TypeError(what + " is 1 to " + max + " characters, with no control (newlines included), bidi or unpaired surrogate characters");
  return t;
};
const textOf = (name, raw, needed = true) => {
  const o = typeof raw === "string" ? { text: raw } : raw;
  if (!isObject(o)) throw new TypeError("wb." + name + " takes the text or an object like { text }");
  if (o.title !== undefined) popupText("title of wb." + name, o.title, 48);
  for (const key of ["ok", "confirm", "cancel", "accept", "decline"]) if (o[key] !== undefined) popupText(key + " of wb." + name, o[key], 24);
  return needed || o.text !== undefined ? popupText("text of wb." + name, o.text, 300) : "";
};
const checkAsk = (o) => {
  if (o.from !== undefined && typeof o.from !== "string") throw new TypeError("from of wb.ask is a player's session id");
  if (o.timeout !== undefined && !(Number.isInteger(o.timeout) && o.timeout >= 3000 && o.timeout <= 60000)) throw new RangeError("timeout of wb.ask is a whole number of milliseconds from 3000 to 60000");
};
const checkPick = (o) => {
  if (!Array.isArray(o.items) || o.items.length < 1 || o.items.length > 32) throw new RangeError("items of wb.pick is an array of 1 to 32 items");
  if (o.multiple !== undefined && typeof o.multiple !== "boolean") throw new TypeError("multiple of wb.pick is true or false");
  const ids = new Set();
  for (const item of o.items) {
    if (!isObject(item)) throw new TypeError("a pick item is an object like { id, label }");
    const { id, label, detail, icon, on } = item;
    if (typeof id !== "string" || !NAME.test(id)) throw new TypeError("pick item ids are a-z, 0-9 and -, starting with a letter, up to 24 characters");
    if (ids.has(id)) throw new TypeError("two pick items have the id " + id);
    ids.add(id);
    if (on !== undefined && typeof on !== "boolean") throw new TypeError("on of pick item " + id + " is true or false");
    popupText("the label of pick item " + id, label, 64);
    if (detail !== undefined) popupText("the detail of pick item " + id, detail, 120);
    if (icon !== undefined) iconOf("pick item " + id, icon);
  }
  if (!o.multiple && (o.confirm !== undefined || o.cancel !== undefined)) throw new TypeError("confirm and cancel of wb.pick are for multiple: true only");
};
const current = {
  ready: () => [wb],
  state: () => [wb.state, null],
  view: () => [wb.view, null],
  players: () => [wb.players],
  volume: () => [wb.volume],
  keys: () => [wb.keys],
  options: () => [wb.options, null],
  focus: () => [wb.focused],
  chatfocus: () => [chat.focused],
  chatopen: () => [chat.opened],
  insets: () => [wb.insets],
  safe: () => [wb.safe],
  canstop: () => [wb.canStop],
};
const SIDES = ["top", "right", "bottom", "left"];
const safeOf = (sides, top, bottom) => Object.freeze({ top: sides[0] + top, right: sides[1], bottom: sides[2] + bottom, left: sides[3], bars: Object.freeze({ top, bottom }) });
let phone = () => [0, 0, 0, 0];
let wantFull = false;
const setSafeStyles = () => {
  const style = document.documentElement.style;
  for (const side of SIDES) style.setProperty("--wb-safe-" + side, wb.safe[side] + "px");
  for (const side of ["top", "bottom"]) style.setProperty("--wb-bar-" + side, wb.safe.bars[side] + "px");
};
const updateSafe = () => {
  const small = innerWidth <= 720 || innerHeight <= 500;
  const safe = wantFull ? safeOf(phone(), small ? 44 : 56, small ? 58 : 72) : safeOf([0, 0, 0, 0], 0, 0);
  if (SIDES.every((side) => safe[side] === wb.safe[side])) return;
  wb.fullscreen = wantFull;
  wb.safe = safe;
  if (typeof document !== "undefined") {
    setSafeStyles();
    showBar();
  }
  emit("safe", safe);
};
const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const REPLIES = ${JSON.stringify(PREVIEW_REPLIES)};
let chatKey = "";
let chatKeysOff = false;
let reached = null;
if (typeof document !== "undefined") {
  addEventListener("focusin", (e) => {
    reached = e.target instanceof Element && e.target.matches(":focus-visible") ? e.target : null;
  }, true);
}
const presses = (e) => (e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Space") && e.target === reached && reached !== null && reached.matches("button, a[href], summary, select, input, [role=button]");
let chatPress = null;
let chatSaidAt = -Infinity;
let chatBox = null;
let replies = 0;
const heard = (from, text) => {
  emit("chat", Object.freeze({ player: from, text, mine: from === wb.me }));
};
let chatLock = null;
let lockArgs = [];
let lockWait = 0;
let escaped = false;
if (typeof document !== "undefined" && document.exitPointerLock) {
  const unlock = document.exitPointerLock;
  document.exitPointerLock = () => { chatLock = null; return unlock.call(document); };
  const lock = Element.prototype.requestPointerLock;
  Element.prototype.requestPointerLock = function requestPointerLock(...args) {
    lockArgs = args;
    return lock.apply(this, args);
  };
}
const lockAgain = () => {
  clearTimeout(lockWait);
  lockWait = 0;
  if (chat.focused) return;
  const held = chatLock;
  chatLock = null;
  if (held && held.isConnected && !document.pointerLockElement) Promise.resolve(held.requestPointerLock(...lockArgs)).catch(() => {});
};
const chatFocus = (on) => {
  if (chat.focused === on) return;
  if (!on) dispatchEvent(new Event("focus"));
  chat.focused = on;
  emit("chatfocus", on);
  if (on) dispatchEvent(new Event("blur"));
  if (on && document.pointerLockElement) {
    const held = document.pointerLockElement;
    document.exitPointerLock();
    chatLock = held;
  } else if (!on && chatLock) {
    if (escaped) lockWait = setTimeout(lockAgain, 1200);
    else lockAgain();
  }
};
const chatLine = (raw) => raw.replace(/https?:\\/\\/\\S+/gi, "\u{1f517}").replace(/\\s+/g, " ").trim();
const say = (text) => {
  if (tell) {
    tell({ t: "chat", m: text });
    return;
  }
  heard(wb.me, text);
  if (roster.length > 1) setTimeout(() => heard(wb.players[1 + (replies % (roster.length - 1))], REPLIES[replies++ % REPLIES.length]), 900);
};
const chatPanel = (on) => {
  if (chat.opened === on) return;
  chat.opened = on;
  console.info("[preview] Word Bomb's chat " + (on ? "opens" : "closes"));
  emit("chatopen", on);
};
const makeChat = () => {
  const box = document.createElement("input");
  box.placeholder = "Room chat (preview)";
  box.maxLength = 255;
  box.style.cssText = "position:fixed;right:calc(var(--wb-safe-right) + 8px);bottom:max(48px,calc(var(--wb-safe-bottom) + 8px));width:min(320px,calc(100vw - 16px));box-sizing:border-box;padding:8px 10px;border:2px solid #47f;border-radius:8px;outline:0;background:#111;color:#fff;font:14px system-ui,sans-serif;z-index:2147483647";
  let held = "";
  const key = (e) => {
    if (e.isComposing) return;
    if (e.repeat && (e.key === "Enter" || held)) { e.preventDefault(); return; }
    held = "";
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    const text = e.key === "Enter" ? chatLine(box.value) : "";
    if (e.key === "Enter") box.value = "";
    escaped = e.key === "Escape";
    box.blur();
    escaped = false;
    if (text) say(text);
  };
  box.addEventListener("blur", () => {
    box.remove();
    chatFocus(false);
  });
  return { box, key, open() { held = "opening"; document.body.append(box); box.focus(); chatFocus(true); } };
};
const chat = {
  available: typeof document !== "undefined",
  focused: false,
  opened: true,
  open() { chatPanel(true); },
  close() { chatPanel(false); },
  async send(text) {
    if (typeof text !== "string") throw new TypeError("wb.chat.send takes the line to say, a string");
    const line = chatLine([...text.trim()].slice(0, 255).join(""));
    if (!line || line.startsWith("/") || !chat.available || (navigator.userActivation && !navigator.userActivation.isActive)) return "refused";
    if (performance.now() - chatSaidAt < 1000) return "slow";
    chatSaidAt = performance.now();
    say(line);
    return "sent";
  },
  focus() {
    if (!chat.available) return false;
    if (!chat.focused) (chatBox ||= makeChat()).open();
    return true;
  },
  blur() {
    if (chat.focused && chatBox.box.value === "") chatBox.box.blur();
  },
  setKey(code, onPress) {
    if (code !== undefined && code !== null && (typeof code !== "string" || !/^[A-Z][A-Za-z0-9]{0,23}$/.test(code))) throw new TypeError('wb.chat.setKey takes a KeyboardEvent.code, like "Enter" or "KeyT", nothing for the player\\'s own chat key only, or null for no key at all');
    if (onPress !== undefined && typeof onPress !== "function") throw new TypeError("the second argument of wb.chat.setKey is a function to run instead of going to Word Bomb's chat");
    chatKeysOff = code === null;
    chatKey = code || "";
    chatPress = onPress || null;
  },
};
let audio = null;
const soundFiles = new Map();
const loops = new Map();
const voices = [];
const soundAsks = new Set();
const isFile = (name) => {
  if (typeof name !== "string" || !name || name.length > 2048) throw new TypeError('a sound is a Word Bomb sound name, or the path of a file of your client like "sounds/door.mp3"');
  return !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(name);
};
const soundUrl = (name) => {
  let url;
  try { url = new URL(name, document.baseURI); } catch { throw new TypeError(name.slice(0, 200) + " isn't a sound name or a file path"); }
  if (url.protocol !== "blob:" && url.protocol !== "data:" && url.origin !== location.origin) throw new TypeError(name.slice(0, 200) + " isn't a file of your client");
  return url.href;
};
const soundLevels = (what, options, fields) => {
  const out = {};
  if (options === undefined || options === null) return out;
  if (typeof options !== "object") throw new TypeError(what + " options are { " + Object.keys(fields).join(", ") + " }");
  for (const [key, [min, max]] of Object.entries(fields)) {
    const v = options[key];
    if (v === undefined) continue;
    if (key === "music" && typeof v === "boolean") {
      out.music = v;
      continue;
    }
    if (typeof v !== "number" || !Number.isFinite(v)) throw new TypeError(what + " " + key + " is " + (key === "music" ? "true, or your own music level as " : "") + "a number from " + min + " to " + max);
    out[key] = Math.min(max, Math.max(min, v));
  }
  return out;
};
const soundBuffer = (url) => {
  let load = soundFiles.get(url);
  if (load) return load;
  if (!audio) {
    const ctx = new AudioContext();
    audio = { ctx, buses: {} };
    for (const type of ["pointerdown", "pointerup", "touchend", "keydown"]) addEventListener(type, () => { if (ctx.state !== "running") ctx.resume().catch(() => {}); }, { capture: true, passive: true });
  }
  load = fetch(url).then((r) => {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.arrayBuffer();
  }).then((bytes) => audio.ctx.decodeAudioData(bytes));
  soundFiles.set(url, load);
  load.catch(() => soundFiles.delete(url));
  return load;
};
const soundFailed = (name) => (e) => console.error("wb: the sound " + name.slice(0, 200) + " didn't load", e);
const levelKey = (music) => (music === true ? "musicVolume" : typeof music === "number" ? "masterVolume" : "volume");
const busOf = (music) => {
  const { ctx, buses } = audio;
  const level = levelKey(music);
  if (!buses[level]) {
    buses[level] = ctx.createGain();
    buses[level].gain.value = wb[level];
    buses[level].connect(ctx.destination);
  }
  return buses[level];
};
const levelIn = (volume, music) => (typeof music === "number" ? volume * music : volume);
const voiceOf = (buffer, volume, rate, pan, out) => {
  const node = audio.ctx.createBufferSource();
  const level = audio.ctx.createGain();
  node.buffer = buffer;
  node.playbackRate.value = rate;
  level.gain.value = volume;
  if (pan && audio.ctx.createStereoPanner) {
    const side = audio.ctx.createStereoPanner();
    side.pan.value = pan;
    if (buffer.numberOfChannels === 1) level.gain.value *= Math.SQRT2;
    node.connect(level).connect(side).connect(out);
  } else node.connect(level).connect(out);
  return { node, level };
};
const loopLevel = ({ from, to, start, end }) => {
  const now = audio.ctx.currentTime;
  return now < end ? from + (to - from) * (now - start) / (end - start) : to;
};
const turnLoop = (loop, from, ms) => {
  const { gain, volume, music } = loop;
  const now = audio.ctx.currentTime;
  const end = now + ms / 1000;
  const to = levelIn(volume, music) * wb[levelKey(music)];
  if (ms > 0) gain.linearRampToValueAtTime(from, now);
  else gain.setValueAtTime(to, now);
  if (loop.end > now) gain.cancelScheduledValues(loop.end);
  if (ms > 0) gain.linearRampToValueAtTime(to, end);
  Object.assign(loop, { from, to, start: now, end });
};
const changeLoop = (loop, o) => {
  loop.volume = o.volume ?? loop.volume;
  loop.music = o.music ?? loop.music;
  if (loop.gain) turnLoop(loop, loopLevel(loop), o.fade ?? 0);
};
const refusal = (field, rule, code = "INVALID") => Object.assign(new Error(field + " " + rule), { name: "WordBombError", code });
const copyOf = (data) => (data === undefined ? undefined : JSON.parse(JSON.stringify(data)));
const makeGame = (world, half) => {
  const failed = (e) => console.error("[preview] game:", e);
  const run = (fn, ...args) => {
    try { Promise.resolve(fn(...args)).catch(failed); } catch (e) { failed(e); }
  };
  const playerOf = (p) => Object.freeze({ sid: p.sid, userId: p.id, name: p.name, language: p.language, spectating: p.spectating, guest: false, look: p.look });
  const players = new Map(wb.players.map((p) => [p.sid, playerOf(p)]));
  const subs = new Map();
  const timers = new Set();
  const views = new Map();
  const sent = { state: "{}", view: "{}" };
  let state = {};
  let events = [];
  let abort = null;
  let begun = false;
  const timer = (start, stop, ms, min, fn) => {
    if (typeof ms !== "number" || !(ms >= min)) throw refusal("ms", "is a number of milliseconds, at least " + min);
    if (typeof fn !== "function") throw refusal("fn", "must be a function");
    if (!game.isOpen) return () => {};
    const cancel = () => { stop(id); timers.delete(cancel); };
    const id = start(() => { if (min === 0) timers.delete(cancel); run(fn); }, ms);
    timers.add(cancel);
    return cancel;
  };
  const fire = (event, payload) => {
    for (const fn of [...(subs.get(event) || [])]) run(fn, { game, ...payload });
  };
  const game = {
    key: "PREVIEW",
    language: wb.language,
    languages: Object.freeze([...new Set([...players.values()].map((p) => p.language))].sort()),
    players,
    get seated() { return [...players.values()].filter((p) => !p.spectating); },
    options: Object.freeze({}),
    used: new Set(),
    started: true,
    match: 1,
    resumed: false,
    isOpen: true,
    lateJoin: true,
    kept: null,
    world,
    get signal() { return (abort ||= new AbortController()).signal; },
    get state() { return state; },
    set state(next) {
      if (!isObject(next)) throw refusal("state", "must be an object");
      state = next;
    },
    view(sid, next) {
      if (!players.has(sid)) throw refusal("no player with session", sid, "NOT_FOUND");
      if (next !== undefined && !isObject(next)) throw refusal("view", "must be an object");
      if (next !== undefined || !views.has(sid)) views.set(sid, next ?? {});
      return views.get(sid);
    },
    emit(name, data, { to } = {}) {
      if (typeof name !== "string" || !NAME.test(name)) throw refusal("event name", "is 1 to 24 characters of a-z, 0-9 and -, starting with a letter");
      const sids = to === undefined ? null : typeof to === "string" ? [to] : [...to];
      if (sids && sids.some((sid) => typeof sid !== "string" || !sid)) throw refusal("to", "is a session id or a list of them");
      const json = data === undefined ? undefined : JSON.stringify(data);
      if (data !== undefined && (json === undefined || new TextEncoder().encode(json).length > 32768)) throw refusal("event data", "must be JSON of at most 32768 bytes");
      if (!game.isOpen || (sids && !sids.some((sid) => players.has(sid)))) return false;
      events.push({ name, json, mine: !sids || sids.includes(wb.me.sid) });
      return true;
    },
    now: () => wb.now(),
    after: (ms, fn) => timer(setTimeout, clearTimeout, ms, 0, fn),
    every: (ms, fn) => timer(setInterval, clearInterval, ms, 1, fn),
    flush() {
      const out = [];
      for (const [name, value] of [["state", state], ["view", views.get(wb.me.sid) ?? {}]]) {
        const json = JSON.stringify(value);
        if (json === sent[name]) continue;
        sent[name] = json;
        out.push(() => {
          const previous = wb[name];
          wb[name] = JSON.parse(json);
          emit(name, wb[name], previous);
        });
      }
      for (const e of events) if (e.mine) out.push(() => emit("event", e.name, e.json === undefined ? undefined : JSON.parse(e.json)));
      events = [];
      if (out.length) game.after(half, () => out.forEach((go) => go()));
    },
    on(event, fn) {
      if (typeof fn !== "function") throw new TypeError("game.on takes a function");
      if (!subs.has(event)) subs.set(event, new Set());
      subs.get(event).add(fn);
      return () => game.off(event, fn);
    },
    once(event, fn) {
      const off = game.on(event, (payload) => { off(); return fn(payload); });
      return off;
    },
    off(event, fn) { if (subs.has(event)) subs.get(event).delete(fn); },
    async end(result) { console.info("[preview] game.end", result); },
    async abort() { console.info("[preview] game.abort"); },
  };
  return {
    game,
    begin() {
      begun = true;
      game.every(100, game.flush);
      for (const player of [...players.values()]) fire("join", { player });
      fire("start", {});
    },
    receive(event, payload) {
      if (game.isOpen) game.after(half, () => fire(event, { player: players.get(wb.me.sid), ...payload }));
    },
    dress() {
      for (const p of wb.players) {
        const previous = players.get(p.sid);
        const player = playerOf(p);
        players.set(p.sid, player);
        if (begun) fire("change", { player, previous });
      }
    },
    close() {
      game.isOpen = false;
      for (const cancel of [...timers]) cancel();
      if (abort) abort.abort();
    },
  };
};
const SEND_MAX = 60;
const sentAt = [];
const line = [];
const overTold = new Set();
let lineFrom = 0;
let drainedAt = -Infinity;
let lineTimer = null;
const sendRoom = (ms, now) => {
  while (sentAt.length && now - sentAt[0] >= 1100) sentAt.shift();
  return sentAt.length < SEND_MAX || now - sentAt[sentAt.length - SEND_MAX] >= ms;
};
const drainLine = () => {
  const now = performance.now();
  while (line.length && sendRoom(1100, now)) {
    sentAt.push(now);
    line.shift()();
  }
  drainedAt = now;
  lineTimer = line.length ? setTimeout(drainLine, Math.max(1, sentAt[sentAt.length - SEND_MAX] + 1100 - now)) : null;
};
const inLine = (name, go) => {
  const now = performance.now();
  if (!line.length && now - drainedAt >= 1100) lineFrom = 0;
  const fits = sendRoom(lineFrom ? 1100 : 980, now);
  if (!fits && !overTold.has(name)) {
    overTold.add(name);
    console.warn("wb: " + name + " went over " + SEND_MAX + " messages a second, words included, and a room drops what's over. Only a burst waits its turn, up to " + SEND_MAX + " messages, and past that nothing is sent and the call returns false. Send what belongs together in one message.");
  }
  if (!line.length && (fits || (!lineFrom && sendRoom(100, now)))) {
    sentAt.push(now);
    go();
    return;
  }
  if (line.length >= SEND_MAX || (lineFrom && now - lineFrom > 3000)) return false;
  if (!lineFrom) lineFrom = now;
  line.push(go);
  if (!lineTimer) lineTimer = setTimeout(drainLine, Math.max(1, sentAt[sentAt.length - SEND_MAX] + 1100 - now));
};
const bytesOf = (data) => {
  const tag = Object.prototype.toString.call(data);
  if (tag !== "[object ArrayBuffer]" && tag !== "[object Uint8Array]") throw new TypeError("wb.sendBytes takes an ArrayBuffer or a Uint8Array");
  if (data.byteLength < 1 || data.byteLength > 128) throw new RangeError("byte frames are 1 to 128 bytes");
  return tag === "[object ArrayBuffer]" ? new Uint8Array(data) : data;
};
const wb = {
  version: 1,
  focused: typeof document === "undefined" || document.hasFocus(),
  chat,
  insets: Object.freeze({ top: 0, bottom: 0 }),
  fullscreen: false,
  safe: safeOf([0, 0, 0, 0], 0, 0),
  me: roster[0],
  players: Object.freeze(roster),
  state: null,
  view: null,
  started: true,
  canStop: true,
  online: true,
  language: "en-US",
  locale: "en-US",
  volume: 1,
  musicVolume: 1,
  masterVolume: 1,
  keys: Object.freeze({ " ": "-", ".": "'" }),
  options: Object.freeze(Object.create(null)),
  app: Object.freeze({ id: "preview", name: "Preview" }),
  ready: null,
  on: add,
  once(name, fn) {
    let done = false;
    let off = null;
    off = wb.on(name, (...args) => {
      if (done) return;
      done = true;
      if (off) off();
      fn(...args);
    });
    if (done) off();
    return off;
  },
  event(name, fn) {
    return add("event", (n, data) => { if (n === name) fn(data); });
  },
  player(sid) {
    return wb.players.find((p) => p.sid === sid) || null;
  },
  solves(word, prompt, match = "contains") {
    if (typeof word !== "string" || typeof prompt !== "string") throw new TypeError("wb.solves takes a word and a prompt");
    const text = promptText(word);
    const part = promptText(prompt);
    if (match === "starts") return text.startsWith(part);
    if (match === "ends") return text.endsWith(part);
    if (match === "contains") return text.includes(part);
    throw new TypeError("wb.solves: match is contains, starts or ends");
  },
  spell(text, language = wb.language) {
    if (typeof text !== "string" || typeof language !== "string") throw new TypeError("wb.spell takes the word and the language code as strings");
    return words.spell(text, language);
  },
  letters(word) {
    if (typeof word !== "string") throw new TypeError("wb.letters takes the word as a string");
    return words.letters(word);
  },
  categoryName: (id) => id,
  languageName: (code) => code,
  direction: (code = wb.language) => (/^(ar|he|fa|ur)(-|$)/.test(String(code)) ? "rtl" : "ltr"),
  now: () => performance.now(),
  send(name, data) {
    if (typeof name !== "string" || !NAME.test(name)) throw new TypeError("input names are a-z, 0-9 and -, starting with a letter, up to 24 characters");
    checkData(data);
    const copy = copyOf(data);
    return inLine('wb.send("' + name + '")', () => {
      if (tell) return tell({ t: "in", n: name, d: copy });
      console.info("[preview] wb.send", name, copy);
      if (hostGame) hostGame.receive("input", { name, data: copy });
    });
  },
  submit(raw, data) {
    const word = String(raw ?? "").trim();
    if (!word) return;
    if (word.length > 64) throw new RangeError("words are at most 64 characters");
    if (UNSENDABLE.test(word)) throw new TypeError("words can't hold control, bidi or unpaired surrogate characters");
    checkData(data);
    const copy = copyOf(data);
    return inLine("wb.submit", () => {
      if (tell) return tell({ t: "submit", w: word, d: copy });
      console.info("[preview] wb.submit", word, copy);
      const read = words.spell(word, wb.language);
      if (hostGame) hostGame.receive("submit", { word: read, typed: word, valid: read !== "", folded: false, categories: [], data: copy });
    });
  },
  sendBytes(data) {
    bytesOf(data);
    return false;
  },
  async world(def, opts) {
    if (!def || typeof def !== "object") throw new TypeError("wb.world takes your world definition, the default export of your world file");
    await wb.ready;
    const [{ joinWorld }, { hostWorld }] = await Promise.all([import(config.world), import(config.library)]);
    const half = Math.max(0, Number(config.lag) || 0) / 2;
    const clients = new Map();
    const host = hostWorld(def, {
      now: () => performance.now(),
      send: (data, to) => {
        for (const [sid, c] of clients) {
          if (to && !to.includes(sid)) continue;
          const copy = data.slice();
          setTimeout(() => c.receive(copy), half);
        }
        return true;
      },
      keep: () => {},
      kept: () => null,
      limits: () => ({ frames: 60, bytes: 4096 }),
      wait: (ms, run) => { const t = setTimeout(run, ms); return () => clearTimeout(t); },
    });
    host.on("error", (e) => console.error("[preview] world:", e));
    const join = (sid, o) => {
      host.join(sid);
      const c = joinWorld(def, {
        now: () => performance.now(),
        send: (data) => {
          const copy = data.slice();
          setTimeout(() => host.receive(sid, copy), half);
          return true;
        },
        me: () => sid,
        limits: () => ({ frames: 30, bytes: 128 }),
      }, o);
      clients.set(sid, c);
      return c;
    };
    const client = join(wb.me.sid, opts);
    const inputs = Object.entries(def.input || {});
    const stick = inputs.find(([, t]) => t === "stick");
    const axis = inputs.find(([, t]) => t === "axis");
    const buttons = inputs.filter(([, t]) => t === "button").map(([n]) => n);
    const bots = roster.slice(1).map((p) => ({ world: join(p.sid), turn: 0, tap: 0 }));
    const wander = bots.length ? setInterval(() => {
      const now = performance.now();
      for (const bot of bots) {
        if (!config.still && now >= bot.turn) {
          bot.turn = now + 800 + Math.random() * 1200;
          const a = Math.floor(Math.random() * (bot.turn ? 9 : 8));
          const dir = a === 8 ? { x: 0, y: 0 } : { x: Math.round(Math.cos(a * Math.PI / 4) * 100) / 100, y: Math.round(Math.sin(a * Math.PI / 4) * 100) / 100 };
          if (stick) bot.world.input.set(stick[0], dir);
          if (axis) bot.world.input.set(axis[0], Math.sign(dir.x));
        }
        if (!config.still && buttons.length && now >= bot.tap) {
          if (bot.tap) bot.world.input.tap(buttons[Math.floor(Math.random() * buttons.length)]);
          bot.tap = now + 3000 + Math.random() * 4000;
        }
        bot.world.update(now);
      }
    }, 1000 / 60) : null;
    let app = null;
    if (config.host) {
      const setup = (await import(config.host)).default;
      app = hostGame = makeGame(host, half);
      if (typeof setup === "function") await setup(host, wb, app.game);
      else console.warn("[preview] the host file has no default export function (world, wb, game)");
      app.begin();
    } else {
      console.info("[preview] no host file, so the world stays empty: run the preview with --host <file> whose default export (world, wb, game) spawns your entities");
    }
    const dispose = client.dispose;
    client.dispose = function () {
      dispose.call(client);
      if (wander !== null) clearInterval(wander);
      if (app) app.close();
      if (hostGame === app) hostGame = null;
      for (const bot of bots) bot.world.dispose();
      host.dispose();
    };
    return client;
  },
  async avatar() { return null; },
  playSound(name, options) {
    const file = isFile(name);
    const o = soundLevels("wb.playSound", options, { volume: [0, 2], rate: [0.5, 2], ...(file ? { pan: [-1, 1], music: [0, 1] } : {}) });
    if (!file) return;
    const url = soundUrl(name);
    const ask = { url };
    soundAsks.add(ask);
    soundBuffer(url).then((buffer) => {
      if (!soundAsks.delete(ask)) return;
      const same = voices.filter((v) => v.url === url);
      if (same.length >= 8) same[0].node.stop();
      const { node, level } = voiceOf(buffer, levelIn(o.volume ?? 1, o.music), o.rate ?? 1, o.pan, busOf(o.music));
      const voice = { url, node, level };
      voices.push(voice);
      node.onended = () => voices.splice(voices.indexOf(voice), 1);
      node.start();
    }).catch((e) => {
      soundAsks.delete(ask);
      soundFailed(name)(e);
    });
  },
  stopSound(name) {
    if (!isFile(name)) throw new TypeError('wb.stopSound takes the path of a sound file of your client, like "sounds/door.mp3"');
    const url = soundUrl(name);
    for (const ask of soundAsks) if (ask.url === url) soundAsks.delete(ask);
    for (const { node, level } of voices.filter((v) => v.url === url)) {
      const now = audio.ctx.currentTime;
      level.gain.setValueAtTime(level.gain.value, now);
      level.gain.linearRampToValueAtTime(0, now + 0.02);
      node.stop(now + 0.02);
    }
  },
  playLoop(name, options) {
    const file = isFile(name);
    const o = soundLevels("wb.playLoop", options, file ? { volume: [0, 2], fade: [0, 10000], start: [0, 86400], end: [0, 86400], music: [0, 1] } : { volume: [0, 2], fade: [0, 10000] });
    if (!file) return;
    const url = soundUrl(name);
    const playing = loops.get(url);
    if (playing) {
      if (o.volume !== undefined || o.music !== undefined) changeLoop(playing, o);
      return;
    }
    if (loops.size >= 8) return;
    const loop = { node: null, gain: null, volume: o.volume ?? 1, music: o.music, from: 0, to: 0, start: 0, end: 0 };
    loops.set(url, loop);
    soundBuffer(url).then((buffer) => {
      if (loops.get(url) !== loop) return;
      const { node, level } = voiceOf(buffer, 0, 1, 0, audio.ctx.destination);
      Object.assign(loop, { node, gain: level.gain });
      turnLoop(loop, 0, 0);
      loop.node.loop = true;
      const end = Math.min(o.end ?? buffer.duration, buffer.duration);
      if (end > (o.start ?? 0)) {
        loop.node.loopStart = o.start ?? 0;
        loop.node.loopEnd = end;
      }
      loop.node.start();
    }).catch((e) => {
      if (loops.get(url) === loop) loops.delete(url);
      soundFailed(name)(e);
    });
  },
  stopLoop(name) {
    if (!isFile(name)) return;
    const url = soundUrl(name);
    const loop = loops.get(url);
    loops.delete(url);
    if (loop && loop.node) loop.node.stop();
  },
  async loadSound(name) {
    if (!isFile(name)) throw new TypeError('wb.loadSound takes the path of a sound file of your client, like "sounds/door.mp3"');
    await soundBuffer(soundUrl(name));
  },
  setButtons(buttons) { bar(buttons); },
  setFullscreen(on = true) {
    if (typeof on !== "boolean") throw new TypeError("wb.setFullscreen takes true or false");
    wantFull = on;
    wb.ready.then(updateSafe);
  },
  alert(o) { window.alert(textOf("alert", o)); return Promise.resolve(); },
  confirm(o) { return Promise.resolve(window.confirm(textOf("confirm", o))); },
  ask(o) { const text = textOf("ask", o); checkAsk(o); console.info("[preview] wb.ask", text); return Promise.resolve(null); },
  pick(o) { if (!isObject(o)) throw new TypeError("wb.pick takes an object like { items }"); textOf("pick", o, false); checkPick(o); console.info("[preview] wb.pick", o); return Promise.resolve(null); },
  closePopup() {},
  profile(sid) {
    if (typeof sid !== "string") throw new TypeError("wb.profile takes a player's session id");
    console.info("[preview] wb.profile", sid);
  },
  stop() {
    console.info("[preview] wb.stop");
    return true;
  },
};
const iconOf = (owner, icon) => {
  if (["ImageBitmap", "HTMLCanvasElement", "OffscreenCanvas", "HTMLImageElement"].some((type) => window[type] && icon instanceof window[type])) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 36;
    const scale = 36 / Math.max(icon.naturalWidth ?? icon.width, icon.naturalHeight ?? icon.height);
    if (!(scale > 0 && scale < Infinity)) throw new TypeError("the icon of " + owner + " hasn't loaded yet or has no size");
    canvas.getContext("2d").drawImage(icon, 0, 0, (icon.naturalWidth ?? icon.width) * scale, (icon.naturalHeight ?? icon.height) * scale);
    return { src: canvas.toDataURL() };
  }
  const text = typeof icon === "string" ? icon.trim() : "";
  if (!text || ([...text].length <= 4 && UNSENDABLE.test(text))) throw new TypeError("the icon of " + owner + ' is an image file of your client, like "icons/zoom.svg", an ImageBitmap or canvas, or up to 4 characters, like "HD"');
  return [...text].length > 4 ? { src: text } : { text };
};
const buttonOf = (raw, ids, keys, inMenu) => {
  if (!isObject(raw)) throw new TypeError("a button is an object like { id, label, icon, onClick }");
  const { id, label, icon, on, danger, menu, onClick, key, off, cool } = raw;
  if (typeof id !== "string" || !NAME.test(id)) throw new TypeError("button ids are a-z, 0-9 and -, starting with a letter, up to 24 characters");
  if (ids.has(id)) throw new TypeError("two buttons have the id " + id);
  ids.add(id);
  popupText("the label of button " + id, label, 32);
  if (on !== undefined && typeof on !== "boolean") throw new TypeError("on of button " + id + " is true or false");
  if (onClick !== undefined && typeof onClick !== "function") throw new TypeError("onClick of button " + id + " is a function");
  if (off !== undefined && typeof off !== "boolean") throw new TypeError("off of button " + id + " is true or false");
  if (cool !== undefined && !Number.isFinite(cool)) throw new TypeError("cool of button " + id + " is the wb.now() time its cooldown ends");
  if (key !== undefined) {
    if (inMenu) throw new TypeError(id + " is a menu entry: only buttons in the bar take a key");
    if (typeof key !== "string" || !/^[A-Za-z][A-Za-z0-9]{0,23}$/.test(key)) throw new TypeError("key of button " + id + ' is a KeyboardEvent.code, like "KeyE" or "Tab"');
    if (keys.has(key)) throw new TypeError("two buttons have the key " + key);
  }
  const b = { id, label: label.trim(), icon: inMenu && icon === undefined ? null : iconOf("button " + id, icon), on, danger: inMenu && danger === true, onClick, off: off === true, cool: cool ?? -Infinity, menu: null, el: null };
  if (key !== undefined) keys.set(key, b);
  if (menu === undefined) return b;
  if (inMenu) throw new TypeError(id + " is in a menu already, so it can't have a menu of its own");
  if (on !== undefined || onClick !== undefined) throw new TypeError("button " + id + " opens a menu, so it takes no on or onClick");
  if (!Array.isArray(menu) || menu.length > 12) throw new RangeError("the menu of button " + id + " is an array of at most 12 entries");
  b.menu = menu.map((entry) => buttonOf(entry, ids, keys, true));
  return b;
};
let topEl = null;
let barEl = null;
let barItems = [];
let keyed = new Map();
let menuEl = null;
let menuId = "";
const blocked = (b) => b.off || b.cool > wb.now();
const paint = (b) => {
  if (!b.el) return;
  b.el.style.background = b.on ? "#3a7" : b.danger ? "#a33" : "#444";
  b.el.style.opacity = blocked(b) ? "0.4" : "1";
};
const press = (b) => {
  if (blocked(b)) return;
  if (b.menu) {
    menuId = menuId === b.id ? "" : b.id;
    drawMenu();
    return;
  }
  if (b.on !== undefined) b.on = !b.on;
  else if (menuId) {
    menuId = "";
    drawMenu();
  }
  paint(b);
  try { if (b.onClick) b.onClick(b.on === true); } catch (e) { console.error(e); }
};
const panel = (css) => {
  const el = document.createElement("div");
  el.style.cssText = "position:fixed;display:flex;gap:6px;padding:6px;z-index:2147483647;font:13px system-ui,sans-serif;" + css;
  el.addEventListener("mousedown", (e) => e.preventDefault());
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchstart", "touchend", "click"]) el.addEventListener(type, (e) => e.stopPropagation(), { passive: type.startsWith("touch") });
  document.body.appendChild(el);
  return el;
};
const buttonEl = (b) => {
  const el = document.createElement("button");
  el.type = "button";
  el.title = b.label;
  el.style.cssText = "pointer-events:auto;display:flex;align-items:center;gap:4px;padding:4px 8px;border:0;border-radius:6px;cursor:pointer;color:#fff";
  if (b.icon && b.icon.src) {
    const img = document.createElement("img");
    img.src = b.icon.src;
    img.alt = "";
    img.style.cssText = "width:18px;height:18px;object-fit:contain";
    el.appendChild(img);
  } else if (b.icon) el.appendChild(document.createTextNode(b.icon.text + " "));
  el.appendChild(document.createTextNode(b.label));
  el.addEventListener("click", () => press(b));
  b.el = el;
  paint(b);
  const left = b.cool - wb.now();
  if (left > 0) setTimeout(() => paint(b), Math.min(left + 20, 600000));
  return el;
};
const drawMenu = () => {
  if (menuEl) menuEl.remove();
  menuEl = null;
  const b = barItems.find((item) => item.id === menuId);
  if (!b || !b.menu) {
    menuId = "";
    return;
  }
  const r = b.el.getBoundingClientRect();
  menuEl = panel("flex-direction:column;background:rgba(0,0,0,.8);border-radius:6px;bottom:" + (innerHeight - r.top + 4) + "px;" + (wb.fullscreen ? "right:" + (innerWidth - r.right) : "left:" + r.left) + "px");
  menuEl.setAttribute("data-wb-preview-menu", "");
  menuEl.append(...b.menu.map(buttonEl));
};
const standIn = (width, after = "0") => {
  const el = document.createElement("div");
  el.title = "Word Bomb's own buttons";
  el.style.cssText = "pointer-events:auto;box-sizing:border-box;height:40px;border:2px dashed #fff;border-radius:8px;background:rgba(0,0,0,.4);opacity:.6;width:" + width + "px;margin-right:" + after;
  return el;
};
const OVER = "box-sizing:border-box;align-items:center;left:var(--wb-safe-left);right:var(--wb-safe-right);";
const drawBar = () => {
  if (!document.body) return;
  const full = wb.fullscreen;
  if (full && !topEl) {
    topEl = panel(OVER + "pointer-events:none;top:calc(var(--wb-safe-top) - var(--wb-bar-top));height:var(--wb-bar-top)");
    topEl.append(standIn(228, "auto"), standIn(118));
  }
  if (topEl) topEl.style.display = full ? "flex" : "none";
  barEl ||= panel(OVER + "bottom:calc(var(--wb-safe-bottom) - var(--wb-bar-bottom))");
  Object.assign(barEl.style, full ? { height: "var(--wb-bar-bottom)", justifyContent: "flex-end", background: "none", pointerEvents: "none" } : { height: "", justifyContent: "center", background: "rgba(0,0,0,.6)", pointerEvents: "" });
  barEl.style.display = full || barItems.length ? "flex" : "none";
  const buttons = barItems.map(buttonEl);
  barEl.replaceChildren(...(full ? [standIn(85, "auto"), ...buttons, standIn(40)] : buttons));
  drawMenu();
};
const showBar = () => {
  if (document.body) drawBar();
  else document.addEventListener("DOMContentLoaded", drawBar, { once: true });
};
const bar = (list) => {
  if (!Array.isArray(list) || list.length > 12) throw new RangeError("wb.setButtons takes an array of at most 12 buttons");
  const ids = new Set();
  const keys = new Map();
  barItems = list.map((raw) => buttonOf(raw, ids, keys, false));
  keyed = keys;
  if (typeof document !== "undefined") showBar();
};
if (typeof document !== "undefined") {
  const noStorage = () => { throw new DOMException("a room gives your page no cookies or storage, so the preview has none either", "SecurityError"); };
  for (const name of ["localStorage", "sessionStorage"]) Object.defineProperty(window, name, { configurable: true, get: noStorage });
  Object.defineProperty(document, "cookie", { configurable: true, get: noStorage, set: noStorage });
  IDBFactory.prototype.open = noStorage;
  const focus = (on) => {
    if (wb.focused === on) return;
    wb.focused = on;
    emit("focus", on);
  };
  addEventListener("focus", () => focus(true));
  addEventListener("blur", () => focus(false));
  addEventListener("keydown", (e) => {
    const b = keyed.get(e.code);
    if (!b || e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || typing(e.target) || blocked(b)) return;
    e.preventDefault();
    press(b);
  });
  addEventListener("pointerdown", (e) => {
    if (!menuId || e.composedPath().some((el) => el === menuEl || el === barEl)) return;
    menuId = "";
    drawMenu();
  }, true);
  let held = "";
  addEventListener("keydown", (e) => {
    if (chatBox && e.target === chatBox.box) {
      e.stopImmediatePropagation();
      chatBox.key(e);
      if (!chat.focused) held = e.code;
      return;
    }
    if (held !== "" && e.repeat && e.code === held) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    held = "";
    const field = typing(e.target);
    if (chatKeysOff || chat.focused || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || (field && (chatPress || e.target.value !== ""))) return;
    if (e.key !== "/" && (field || !chatKey || e.code !== chatKey || presses(e))) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    held = e.code;
    if (chatPress) chatPress();
    else chat.focus();
  }, true);
  addEventListener("keyup", (e) => {
    if (e.code === "Escape" && lockWait) lockAgain();
    if (!(chatBox && e.target === chatBox.box) && (held === "" || e.code !== held)) return;
    if (e.code === held) held = "";
    e.stopImmediatePropagation();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const field = e.target;
    const typed = field.tagName === "TEXTAREA" || (field.tagName === "INPUT" && (field.type === "text" || field.type === "search"));
    if (!typed || field.closest("[data-wb-raw]") || field.readOnly || field.disabled) return;
    const c = e.key.length === 1 && Object.hasOwn(wb.keys, e.key) ? wb.keys[e.key] : !e.shiftKey && e.code.length > 1 && Object.hasOwn(wb.keys, e.code) ? wb.keys[e.code] : undefined;
    if (c === undefined) return;
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    if (field.maxLength >= 0 && field.value.length - (end - start) + 1 > field.maxLength) return;
    e.preventDefault();
    field.setRangeText(c, start, end, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }, true);
  const viewport = window.visualViewport;
  const inset = () => {
    const up = viewport.scale <= 1.01 && innerHeight - viewport.height > 120;
    const top = up ? Math.max(0, Math.round(viewport.offsetTop)) : 0;
    const bottom = up ? Math.max(0, Math.round(innerHeight - viewport.height - viewport.offsetTop)) : 0;
    if (top === wb.insets.top && bottom === wb.insets.bottom) return;
    wb.insets = Object.freeze({ top, bottom });
    emit("insets", wb.insets);
  };
  const root = document.documentElement;
  setSafeStyles();
  for (const side of SIDES) root.style.setProperty("--wb-preview-" + side, "env(safe-area-inset-" + side + ", 0px)");
  const address = new URLSearchParams(location.search);
  const levelOf = (name, other) => {
    const v = Number(address.get(name) ?? NaN);
    return v >= 0 && v <= 1 ? v : other;
  };
  wb.volume = levelOf("volume", 1);
  wb.musicVolume = levelOf("music", wb.volume);
  wb.masterVolume = levelOf("master", wb.volume);
  const covered = address.get("insets");
  if (covered !== null && /^\\d{1,4},\\d{1,4}$/.test(covered)) {
    const [top, bottom] = covered.split(",").map(Number);
    const cover = () => {
      const up = typing(document.activeElement);
      if (up === (wb.insets.top + wb.insets.bottom > 0)) return;
      wb.insets = Object.freeze(up ? { top, bottom } : { top: 0, bottom: 0 });
      emit("insets", wb.insets);
    };
    for (const name of ["focusin", "focusout"]) addEventListener(name, () => setTimeout(cover, 0));
  } else {
    if (covered !== null) console.warn("[preview] ?insets is top,bottom in CSS pixels, like ?insets=0,280");
    if (viewport) for (const name of ["resize", "scroll"]) viewport.addEventListener(name, inset);
  }
  const asked = address.get("safe") ?? "0,0,0,0";
  const given = /^\\d{1,3}(,\\d{1,3}){3}$/.test(asked);
  if (!given) console.warn("[preview] ?safe is top,right,bottom,left in CSS pixels, like ?safe=17,69,0,29");
  const added = given ? asked.split(",").map(Number) : [0, 0, 0, 0];
  phone = () => {
    const style = getComputedStyle(root);
    return SIDES.map((side, i) => added[i] + (Math.round(parseFloat(style.getPropertyValue("--wb-preview-" + side))) || 0));
  };
  addEventListener("resize", updateSafe);
}
${config.room ? ROOM_PAGE : ALONE}window.wb = wb;
})();
`;
}

const PACKAGE = /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:\/(.+))?$/i;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function localFile(local: string, root: string): Promise<string> {
  const direct = resolve(root, local);
  const m = PACKAGE.exec(local);
  if (!m || (await exists(direct))) return direct;
  for (let dir = root; ; dir = dirname(dir)) {
    const base = join(dir, "node_modules", m[1] ?? "");
    if (await exists(base)) return m[2] ? join(base, m[2]) : base;
    if (dirname(dir) === dir) return direct;
  }
}

async function fileAt(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    if (info.isFile()) return path;
    if (info.isDirectory()) {
      const index = join(path, "index.html");
      if ((await stat(index)).isFile()) return index;
    }
  } catch {}
  return null;
}

function builtFolder(): string | null {
  const file = fileURLToPath(import.meta.url);
  return file.endsWith(".js") && !file.includes(`${sep}node_modules${sep}`) ? dirname(file) : null;
}

export async function startPreview(options: PreviewOptions): Promise<Preview> {
  const dir = resolve(options.dir);
  if (!(await fileAt(join(dir, "index.html")))) throw invalid("dir", `is ${dir}, which has no index.html`);
  const port = options.port ?? 8790;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw invalid("--port", "is a port number from 0 to 65535");
  const lag = options.lag ?? 0;
  if (typeof lag !== "number" || !Number.isFinite(lag) || lag < 0 || lag > 2000) throw invalid("--lag", "is a trip in milliseconds, 0 to 2000");
  const players = options.players ?? 1;
  const most = options.mode === undefined ? PREVIEW_PLAYERS.length : MODE_PLAYERS;
  if (!Number.isInteger(players) || players < 1 || players > most) throw invalid("--players", `is how many players the page has, 1 to ${most}`);
  const rooms = options.rooms ?? 0;
  if (!Number.isInteger(rooms) || rooms < 0 || rooms > MODE_ROOMS) throw invalid("--rooms", `is how many more rooms a shared game gets, 0 to ${MODE_ROOMS}`);
  const root = process.cwd();
  let hostUrl: string | null = null;
  if (options.host !== undefined) {
    const host = resolve(options.host);
    if (!inside(root, host)) throw invalid("--host", `is ${host}, outside ${root}: keep the host file inside the folder you run the preview from`);
    if (!(await fileAt(host)) || !/\.m?js$/.test(host)) throw invalid("--host", `is ${host}, which isn't a .js or .mjs file`);
    hostUrl = ROOT_PATH + urlPath(root, host);
  }
  if (options.mode === undefined) {
    for (const [flag, given] of [["--words", Object.keys(options.words ?? {}).length], ["--seats", options.seats !== undefined], ["--watch", options.watched?.length], ["--no-watch", options.watch === false], ["--rooms", rooms > 0]] as const) if (given) throw invalid(flag, "works with --mode, which runs your game mode's handler");
  } else if (hostUrl !== null) throw invalid("--mode", "runs your game mode's real handler and --host runs a stand-in for one, so give only one of them");
  const runtime = previewRuntime({ host: hostUrl, lag, players, still: options.still, avatars: options.avatars, room: options.mode !== undefined });
  const extraOf = (files: Readonly<Record<string, string>>): Promise<Array<{ at: string; local: string }>> =>
    Promise.all(
      Object.entries(files).map(async ([p, local]) => {
        if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(p)) throw invalid("--file", `${p} isn't a bundle path: letters, digits, _ . - and /`);
        return { at: `/${p}`, local: await localFile(local, root) };
      }),
    );
  const extra = await extraOf(options.files ?? {});
  const same: Record<string, string> = {};
  if (hostUrl !== null) {
    for (const { at, local } of [{ at: "", local: dir }, ...extra]) {
      if (local === root || !inside(root, local)) continue;
      const end = (await stat(local)).isDirectory() ? "/" : "";
      same[ROOT_PATH + urlPath(root, local) + end] = at + end;
    }
  }
  const app =
    options.mode === undefined
      ? null
      : new PreviewApp({ file: resolve(options.mode), dir, lag, players, rooms, still: options.still === true, avatars: options.avatars === true, watch: options.watch !== false, watched: (options.watched ?? []).map((path) => resolve(path)), words: options.words ?? {}, seats: seatRange(options.seats), built: options.built ?? builtFolder() });
  const loadLibrary = options.library ?? worldLibrary;
  const send = (res: ServerResponse, status: number, type: string, body: string | Uint8Array): void => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", "content-security-policy": OWN_FILES });
    res.end(body);
  };
  let actual = port;
  const local = (host: string | undefined): boolean => {
    const name = (host ?? "").toLowerCase();
    return ["127.0.0.1", "localhost", "[::1]"].some((h) => name === `${h}:${actual}` || (actual === 80 && name === h));
  };
  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!local(req.headers.host)) return send(res, 403, "text/plain", "the preview answers only to 127.0.0.1, localhost and [::1] on its port");
    if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, "text/plain", "GET only");
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? "/", "http://preview").pathname);
    } catch {
      return send(res, 400, "text/plain", "bad path");
    }
    if (path === RUNTIME_PATH) return send(res, 200, TYPES[".js"] ?? "", runtime);
    const page = PAGE_FILES.find((name) => path === SDK_PATH + name);
    if (page) return send(res, 200, TYPES[".js"] ?? "", (await app?.pages())?.[page] ?? (await pageFiles()(page)));
    if (path === WORLD_PATH) return send(res, 200, TYPES[".js"] ?? "", options.world ? await options.world() : ((await app?.pages())?.["world.js"] ?? (await worldFile())));
    if (path === LIBRARY_PATH) return send(res, 200, TYPES[".js"] ?? "", await loadLibrary());
    if (path === SOCKET_PATH) return send(res, 200, "text/plain", "ok");
    await app?.ready;
    for (const { at, local } of app ? [...extra, ...(await extraOf(app.files))] : extra) {
      if (path !== at && !path.startsWith(`${at}/`)) continue;
      const target = resolve(local, `.${path.slice(at.length) || ""}`);
      if (!inside(local, target)) return send(res, 403, "text/plain", "outside the preview");
      const file = await fileAt(target);
      if (!file) return send(res, 404, "text/plain", `not found: ${path}`);
      return send(res, 200, TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", await readFile(file));
    }
    const fromRoot = hostUrl !== null && path.startsWith(ROOT_PATH);
    const base = fromRoot ? root : dir;
    const rest = fromRoot ? path.slice(ROOT_PATH.length - 1) : path;
    if (rest.split("/").some((part) => part.startsWith(".") || part === "node_modules")) return send(res, 404, "text/plain", `not found: ${path}`);
    if (fromRoot && !/\.(m?js|json)$/.test(rest)) return send(res, 403, "text/plain", "the preview serves only .js, .mjs and .json files next to the host file");
    const target = resolve(base, `.${rest}`);
    if (!inside(base, target)) return send(res, 403, "text/plain", "outside the preview");
    const file = await fileAt(target);
    if (!file) return send(res, 404, "text/plain", `not found: ${path}`);
    const ext = extname(file).toLowerCase();
    const type = TYPES[ext] ?? "application/octet-stream";
    const body = await readFile(file);
    app?.served(file);
    if (ext === ".html" || ext === ".htm") return send(res, 200, type, injectRuntime(body.toString("utf8"), same));
    return send(res, 200, type, body);
  };
  const answer = (req: IncomingMessage, res: ServerResponse): void => {
    handle(req, res).catch((e: unknown) => send(res, 500, "text/plain", e instanceof Error ? e.message : String(e)));
  };
  const upgrade = (req: IncomingMessage, stream: Duplex, head: Buffer): void => {
    stream.on("error", () => stream.destroy());
    const url = URL.parse(req.url ?? "/", "http://preview");
    const from = req.headers.origin === undefined ? req.headers.host : req.headers.origin.replace(/^https?:\/\//, "");
    if (!app || url?.pathname !== SOCKET_PATH || !local(req.headers.host) || !local(from)) {
      stream.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const socket = PageSocket.accept(req, stream, head);
    if (socket) app.connect(socket, url.searchParams);
  };
  const listen = async (host: string, at: number): Promise<Server> => {
    const server = createServer(answer);
    server.on("upgrade", upgrade);
    await new Promise<void>((done, fail) => {
      server.once("error", (e: NodeJS.ErrnoException) => fail(e.code === "EADDRINUSE" ? invalid("--port", `${at} is taken by another program, maybe another preview: close it or pick another with --port`) : e));
      server.listen(at, host, () => {
        server.removeAllListeners("error");
        done();
      });
    });
    return server;
  };
  const open = async (host: string, at: number): Promise<Server> => {
    for (let tries = PORT_TRIES; ; tries--) {
      try {
        return await listen(host, at);
      } catch (e) {
        if (!(e instanceof WordBombError) || at === 0 || port === 0 || tries <= 1) throw e;
        await new Promise((done) => setTimeout(done, PORT_WAIT_MS));
      }
    }
  };
  const shut = (server: Server): Promise<void> => new Promise((done) => server.close(() => done()));
  const servers: Server[] = [];
  try {
    const server = await open("127.0.0.1", port);
    servers.push(server);
    const address = server.address();
    actual = typeof address === "object" && address !== null ? address.port : port;
    const six = await open("::1", actual).catch((e: unknown) => {
      if (e instanceof WordBombError && port !== 0) throw e;
      return null;
    });
    if (six) servers.push(six);
  } catch (e) {
    await Promise.all([app?.close(), ...servers.map(shut)]);
    throw e;
  }
  return {
    url: `http://127.0.0.1:${actual}/`,
    close: async () => {
      await app?.close();
      await Promise.all(servers.map(shut));
    },
  };
}
