import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { worldFile } from "./bundle.js";
import { WordBombError } from "./errors.js";

export interface PreviewOptions {
  dir: string;
  port?: number;
  host?: string;
  lag?: number;
  players?: number;
  world?: () => Promise<Uint8Array>;
  files?: Readonly<Record<string, string>>;
}

export interface Preview {
  readonly url: string;
  close(): Promise<void>;
}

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
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};

const RUNTIME_PATH = "/_preview/wb.js";
const ROOT_PATH = "/_preview/root/";
const WORLD_PATH = "/_sdk/world.js";
const TAG = `<script src="${RUNTIME_PATH}"></script>`;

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

export function injectRuntime(html: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + TAG + html.slice(head.index + head[0].length);
  const doctype = /<!doctype[^>]*>/i.exec(html);
  if (doctype) return html.slice(0, doctype.index + doctype[0].length) + TAG + html.slice(doctype.index + doctype[0].length);
  return TAG + html;
}

export const PREVIEW_PLAYERS: readonly { name: string; language: string }[] = [
  { name: "You", language: "en-US" },
  { name: "Ay\u015fe", language: "tr-TR" },
  { name: "Jos\u00e9", language: "es-ES" },
  { name: "\u0110\u1ee9c", language: "vi-VN" },
  { name: "\u3055\u304f\u3089", language: "ja-JP" },
  { name: "\u041e\u043b\u044c\u0433\u0430", language: "ru-RU" },
  { name: "\u0645\u062d\u0645\u062f", language: "ar-SA" },
  { name: "Zo\u00eb", language: "fr-FR" },
];

export function previewRuntime(config: { host: string | null; lag: number; players?: number }): string {
  const roster = PREVIEW_PLAYERS.slice(0, Math.max(1, Math.min(PREVIEW_PLAYERS.length, config.players ?? 1))).map((p, i) => ({ sid: `s${i + 1}`, id: `u${i + 1}`, name: p.name, language: p.language, spectating: false, look: "" }));
  return `(() => {
"use strict";
const config = ${JSON.stringify({ host: config.host, lag: config.lag })};
const roster = ${JSON.stringify(roster)}.map((p) => Object.freeze(p));
const me = roster[0];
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
const popupText = (what, v, max) => {
  const t = typeof v === "string" ? v.trim() : "";
  if (!t || [...t].length > max || UNSENDABLE.test(t)) throw new TypeError(what + " is 1 to " + max + " characters, with no control (newlines included), bidi or unpaired surrogate characters");
  return t;
};
const textOf = (name, raw, needed = true) => {
  const o = typeof raw === "string" ? { text: raw } : raw;
  if (!o || typeof o !== "object") throw new TypeError("wb." + name + " takes the text or an object like { text }");
  if (o.title !== undefined) popupText("title of wb." + name, o.title, 48);
  for (const key of ["ok", "confirm", "cancel", "accept", "decline"]) if (o[key] !== undefined) popupText(key + " of wb." + name, o[key], 24);
  return needed || o.text !== undefined ? popupText("text of wb." + name, o.text, 300) : "";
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
};
const typing = (el) => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
const REPLIES = ["on my way", "wait for me", "nice one", "😂", "this way, up the stairs on the left"];
let chatKey = "";
let chatKeysOff = false;
let chatPress = null;
let chatSaidAt = -Infinity;
let chatBox = null;
let replies = 0;
const heard = (from, text) => {
  emit("chat", Object.freeze({ player: from, text, mine: from === me }));
};
let chatLock = null;
if (typeof document !== "undefined" && document.exitPointerLock) {
  const unlock = document.exitPointerLock;
  document.exitPointerLock = () => { chatLock = null; return unlock.call(document); };
}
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
    const held = chatLock;
    chatLock = null;
    if (held.isConnected) Promise.resolve(held.requestPointerLock()).catch(() => {});
  }
};
const chatLine = (raw) => raw.replace(/https?:\\/\\/\\S+/gi, "\u{1f517}").replace(/\\s+/g, " ").trim();
const say = (text) => {
  heard(me, text);
  const others = roster.slice(1);
  if (others.length) setTimeout(() => heard(others[replies % others.length], REPLIES[replies++ % REPLIES.length]), 900);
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
  box.style.cssText = "position:fixed;right:8px;bottom:48px;width:min(320px,calc(100vw - 16px));box-sizing:border-box;padding:8px 10px;border:2px solid #47f;border-radius:8px;outline:0;background:#111;color:#fff;font:14px system-ui,sans-serif;z-index:2147483647";
  let held = "";
  box.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.repeat && (e.key === "Enter" || held)) { e.preventDefault(); return; }
    held = "";
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    const text = e.key === "Enter" ? chatLine(box.value) : "";
    if (e.key === "Enter") box.value = "";
    box.blur();
    if (text) say(text);
  });
  box.addEventListener("keyup", (e) => e.stopPropagation());
  box.addEventListener("blur", () => {
    box.remove();
    chatFocus(false);
  });
  return { box, open() { held = "opening"; document.body.append(box); box.focus(); chatFocus(true); } };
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
const wb = {
  version: 1,
  focused: typeof document === "undefined" || document.hasFocus(),
  chat,
  insets: Object.freeze({ top: 0, bottom: 0 }),
  me,
  players: Object.freeze(roster),
  state: null,
  view: null,
  started: true,
  online: true,
  language: "en-US",
  locale: "en-US",
  volume: 1,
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
    if (match === "starts") return word.startsWith(prompt);
    if (match === "ends") return word.endsWith(prompt);
    if (match === "contains") return word.includes(prompt);
    throw new TypeError("wb.solves: match is contains, starts or ends");
  },
  categoryName: (id) => id,
  languageName: (code) => code,
  direction: () => "ltr",
  now: () => performance.now(),
  send(name, data) { console.info("[preview] wb.send", name, data); },
  submit(word, data) { console.info("[preview] wb.submit", word, data); },
  sendBytes() { return false; },
  async world(def, opts) {
    if (!def || typeof def !== "object") throw new TypeError("wb.world takes your world definition, the default export of your world file");
    await wb.ready;
    const mod = await import(${JSON.stringify(WORLD_PATH)});
    const half = Math.max(0, Number(config.lag) || 0) / 2;
    const clients = new Map();
    const host = mod.hostWorld(def, {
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
      const c = mod.joinWorld(def, {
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
    const client = join(me.sid, opts);
    const inputs = Object.entries(def.input || {});
    const stick = inputs.find(([, t]) => t === "stick");
    const axis = inputs.find(([, t]) => t === "axis");
    const buttons = inputs.filter(([, t]) => t === "button").map(([n]) => n);
    const bots = roster.slice(1).map((p) => ({ world: join(p.sid), turn: 0, tap: 0 }));
    const wander = bots.length ? setInterval(() => {
      const now = performance.now();
      for (const bot of bots) {
        if (now >= bot.turn) {
          bot.turn = now + 800 + Math.random() * 1200;
          const a = Math.floor(Math.random() * (bot.turn ? 9 : 8));
          const dir = a === 8 ? { x: 0, y: 0 } : { x: Math.round(Math.cos(a * Math.PI / 4) * 100) / 100, y: Math.round(Math.sin(a * Math.PI / 4) * 100) / 100 };
          if (stick) bot.world.input.set(stick[0], dir);
          if (axis) bot.world.input.set(axis[0], Math.sign(dir.x));
        }
        if (buttons.length && now >= bot.tap) {
          if (bot.tap) bot.world.input.tap(buttons[Math.floor(Math.random() * buttons.length)]);
          bot.tap = now + 3000 + Math.random() * 4000;
        }
        bot.world.update(now);
      }
    }, 1000 / 60) : null;
    if (config.host) {
      const setup = (await import(config.host)).default;
      if (typeof setup === "function") await setup(host, wb);
      else console.warn("[preview] the host file has no default export function (world, wb)");
    } else {
      console.info("[preview] no host file, so the world stays empty: run the preview with --host <file> whose default export (world, wb) spawns your entities");
    }
    const dispose = client.dispose;
    client.dispose = function () {
      dispose.call(client);
      if (wander !== null) clearInterval(wander);
      for (const bot of bots) bot.world.dispose();
      host.dispose();
    };
    return client;
  },
  async avatar() { return null; },
  playSound() {},
  playLoop() {},
  stopLoop() {},
  setButtons(buttons) { bar(buttons); },
  alert(o) { window.alert(textOf("alert", o)); return Promise.resolve(); },
  confirm(o) { return Promise.resolve(window.confirm(textOf("confirm", o))); },
  ask(o) { console.info("[preview] wb.ask", textOf("ask", o)); return Promise.resolve(null); },
  pick(o) { textOf("pick", o, false); console.info("[preview] wb.pick", o); return Promise.resolve(null); },
  closePopup() {},
  profile(sid) { console.info("[preview] wb.profile", sid); },
};
let barEl = null;
const keyed = new Map();
const colorOf = (b) => (b.on ? "#3a7" : b.danger ? "#a33" : "#444");
if (typeof document !== "undefined") {
  const focus = (on) => {
    if (wb.focused === on) return;
    wb.focused = on;
    emit("focus", on);
  };
  addEventListener("focus", () => focus(true));
  addEventListener("blur", () => focus(false));
  addEventListener("keydown", (e) => {
    const el = keyed.get(e.code);
    if (!el || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    e.preventDefault();
    if (!e.repeat) el.click();
  }, true);
  addEventListener("keydown", (e) => {
    const field = typing(e.target);
    if (chatKeysOff || chat.focused || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || (field && (chatPress || e.target.value !== ""))) return;
    if (e.key !== "/" && (field || !chatKey || e.code !== chatKey)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (chatPress) chatPress();
    else chat.focus();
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
  if (viewport) for (const name of ["resize", "scroll"]) viewport.addEventListener(name, inset);
}
const bar = (buttons) => {
  if (!Array.isArray(buttons)) throw new TypeError("wb.setButtons takes a list of buttons");
  if (typeof document === "undefined") return;
  if (!barEl) {
    barEl = document.createElement("div");
    barEl.style.cssText = "position:fixed;left:0;right:0;bottom:0;display:flex;gap:6px;justify-content:center;padding:6px;background:rgba(0,0,0,.6);z-index:2147483647;font:13px system-ui,sans-serif";
    document.body.appendChild(barEl);
  }
  barEl.replaceChildren();
  keyed.clear();
  barEl.style.display = buttons.length ? "flex" : "none";
  const make = (b, onPick) => {
    const el = document.createElement("button");
    el.type = "button";
    el.title = String(b.label || b.id);
    el.style.cssText = "display:flex;align-items:center;gap:4px;padding:4px 8px;border:0;border-radius:6px;cursor:pointer;color:#fff;background:" + colorOf(b);
    if (typeof b.icon === "string" && (b.icon.includes("/") || b.icon.includes("."))) {
      const img = document.createElement("img");
      img.src = b.icon;
      img.alt = "";
      img.style.cssText = "width:18px;height:18px";
      el.appendChild(img);
    } else if (b.icon) el.appendChild(document.createTextNode(String(b.icon) + " "));
    el.appendChild(document.createTextNode(String(b.label || b.id)));
    el.addEventListener("click", (ev) => { ev.stopPropagation(); onPick(el); });
    return el;
  };
  for (const b of buttons) {
    if (Array.isArray(b.menu)) {
      barEl.appendChild(make(b, (el) => {
        const open = document.querySelector("[data-wb-preview-menu]");
        if (open) { open.remove(); return; }
        const menu = document.createElement("div");
        menu.setAttribute("data-wb-preview-menu", "");
        const r = el.getBoundingClientRect();
        menu.style.cssText = "position:fixed;bottom:" + (innerHeight - r.top + 4) + "px;left:" + r.left + "px;display:flex;flex-direction:column;gap:4px;padding:6px;background:rgba(0,0,0,.8);border-radius:6px;z-index:2147483647";
        for (const item of b.menu) menu.appendChild(make(item, () => {
          menu.remove();
          const on = item.on === undefined ? false : !item.on;
          try { if (item.onClick) item.onClick(on); } catch (e) { console.error(e); }
        }));
        document.body.appendChild(menu);
        setTimeout(() => document.addEventListener("click", () => menu.remove(), { once: true }));
      }));
    } else {
      let on = b.on === true;
      barEl.appendChild(make(b, (el) => {
        if (b.on !== undefined) {
          on = !on;
          el.style.background = colorOf({ ...b, on });
        }
        try { if (b.onClick) b.onClick(on); } catch (e) { console.error(e); }
      }));
    }
    if (typeof b.key === "string") keyed.set(b.key, barEl.lastChild);
  }
};
wb.ready = Promise.resolve().then(() => {
  isReady = true;
  emit("ready", wb);
  emit("players", wb.players);
  return wb;
});
window.wb = wb;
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

export async function startPreview(options: PreviewOptions): Promise<Preview> {
  const dir = resolve(options.dir);
  if (!(await fileAt(join(dir, "index.html")))) throw invalid("dir", `is ${dir}, which has no index.html`);
  const port = options.port ?? 8790;
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw invalid("--port", "is a port number from 0 to 65535");
  const lag = options.lag ?? 0;
  if (typeof lag !== "number" || !Number.isFinite(lag) || lag < 0 || lag > 2000) throw invalid("--lag", "is a trip in milliseconds, 0 to 2000");
  const players = options.players ?? 1;
  if (!Number.isInteger(players) || players < 1 || players > PREVIEW_PLAYERS.length) throw invalid("--players", `is how many players the page has, 1 to ${PREVIEW_PLAYERS.length}`);
  const root = process.cwd();
  let hostUrl: string | null = null;
  if (options.host !== undefined) {
    const host = resolve(options.host);
    if (!inside(root, host)) throw invalid("--host", `is ${host}, outside ${root}: keep the host file inside the folder you run the preview from`);
    if (!(await fileAt(host)) || !/\.m?js$/.test(host)) throw invalid("--host", `is ${host}, which isn't a .js or .mjs file`);
    hostUrl = ROOT_PATH + urlPath(root, host);
  }
  const runtime = previewRuntime({ host: hostUrl, lag, players });
  const extra = await Promise.all(
    Object.entries(options.files ?? {}).map(async ([p, local]) => {
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/.test(p)) throw invalid("--file", `${p} isn't a bundle path: letters, digits, _ . - and /`);
      return { at: `/${p}`, local: await localFile(local, root) };
    }),
  );
  const loadWorld = options.world ?? worldFile;
  const send = (res: ServerResponse, status: number, type: string, body: string | Uint8Array): void => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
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
    if (path === WORLD_PATH) return send(res, 200, TYPES[".js"] ?? "", await loadWorld());
    for (const { at, local } of extra) {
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
    if (ext === ".html" || ext === ".htm") return send(res, 200, type, injectRuntime(body.toString("utf8")));
    return send(res, 200, type, body);
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => send(res, 500, "text/plain", e instanceof Error ? e.message : String(e)));
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", fail);
      done();
    });
  });
  const address = server.address();
  actual = typeof address === "object" && address !== null ? address.port : port;
  return {
    url: `http://127.0.0.1:${actual}/`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
