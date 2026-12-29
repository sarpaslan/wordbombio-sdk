import { DOWN_SYNC } from "./world/codec.js";

export const SOCKET_PATH = "/_preview/room";

export const ROOM_PAGE = String.raw`
const share = (a, b) => {
  if (Object.is(a, b)) return a;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return b;
  const keys = Object.keys(b);
  let same = keys.length === Object.keys(a).length;
  for (const key of keys) {
    const before = Object.hasOwn(a, key) ? a[key] : undefined;
    b[key] = share(before, b[key]);
    if (b[key] !== before) same = false;
  }
  return same ? a : b;
};
const TAB = "wb-preview-tab";
const seat = storage ? storage.getItem(TAB) || "" : "";
if (storage) storage.removeItem(TAB);
let sid = "";
let room = null;
let note = "";
let down = "";
let read = "";
let offset = 0;
let arrived;
let card = null;
let badge = null;
const sends = [];
const socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + ${JSON.stringify(SOCKET_PATH)} + location.search);
socket.binaryType = "arraybuffer";
tell = (message) => {
  if (socket.readyState === 1) socket.send(JSON.stringify(message));
};
const labelOf = (v) => {
  if (!v || typeof v !== "object") return v;
  const code = [wb.language, wb.language.split("-")[0], "en", "en-US"].find((c) => Object.hasOwn(v, c));
  return code ? v[code] : Object.values(v)[0];
};
const make = (tag, text, more) => {
  const el = Object.assign(document.createElement(tag), more);
  if (text !== undefined) el.textContent = String(text);
  return el;
};
const lineOf = (name, value) => {
  const line = make("p");
  line.append(make("span", name), make("b", value));
  return line;
};
const settingOf = (def) => {
  const line = make("label");
  const value = wb.options[def.k];
  const change = (v) => preview.options({ [def.k]: v });
  let field;
  if (def.type === "toggle") {
    field = make("input", undefined, { type: "checkbox", checked: value === true });
    field.onchange = () => change(field.checked);
  } else if (def.type === "choice") {
    field = make("select");
    for (const choice of def.choices) field.append(make("option", labelOf(choice.label), { value: choice.v, selected: choice.v === value }));
    field.onchange = () => change(field.value);
  } else {
    field = make("input", undefined, { type: "number", value });
    for (const key of ["min", "max", "step"]) if (def[key] !== undefined) field[key] = def[key];
    field.onchange = () => change(Number(field.value));
  }
  line.append(make("span", labelOf(def.label)), field);
  return line;
};
const draw = () => {
  if (typeof document === "undefined") return;
  if (!document.body) {
    document.addEventListener("DOMContentLoaded", draw, { once: true });
    return;
  }
  if (badge) badge.remove();
  badge = null;
  if (down) {
    badge = panel("left:50%;transform:translateX(-50%);top:8px;background:#111;color:#fff;border-radius:8px;max-width:90vw");
    badge.setAttribute("data-wb-preview-down", "");
    badge.append(make("span", down));
  } else if (room && room.refusal && room.refusal !== read) {
    badge = panel("left:50%;transform:translateX(-50%);top:8px;background:#a22;color:#fff;border-radius:8px;max-width:90vw");
    badge.setAttribute("data-wb-preview-refusal", "");
    badge.append(make("span", "A room would refuse this client. " + room.refusal), make("button", "Hide", { onclick: () => {
      read = room.refusal;
      draw();
    } }));
  }
  if (!room || room.started) {
    if (card) card.remove();
    card = null;
    return;
  }
  if (!card) {
    card = document.createElement("div");
    card.setAttribute("data-wb-preview-card", "");
    card.style.cssText = "position:fixed;inset:0;z-index:2147483646";
    card.attachShadow({ mode: "open" });
    for (const type of ["pointerdown", "pointerup", "pointermove", "mousedown", "mouseup", "touchstart", "touchend", "click", "wheel", "keydown", "keyup"]) card.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    document.body.append(card);
  }
  const box = make("section");
  const last = room.result;
  box.append(make("h1", !last ? "Before the match" : last === "aborted" ? "The match was stopped without a result" : last.outcome === "win" ? "Everybody won" : last.outcome === "loss" ? "Everybody lost" : "Results"));
  if (last && last !== "aborted") {
    const ranking = make("ol");
    for (const one of last.ranking) {
      const line = make("li", one.name);
      if (one.score !== undefined) line.append(make("b", one.score));
      ranking.append(line);
    }
    box.append(ranking, ...last.details.map((d) => lineOf(labelOf(d.label), typeof d.value === "boolean" ? (d.value ? "On" : "Off") : labelOf(d.value))));
  }
  for (const def of room.defs) box.append(settingOf(def));
  const watching = wb.me.spectating;
  box.append(lineOf("Seated", room.seated + " of " + room.max));
  if (room.seated < room.min) box.append(make("p", "A match needs " + room.min + ". Open this address in more tabs or add players with --players"));
  if (note) box.append(make("p", note, { className: "note" }));
  const row = make("div");
  row.append(
    make("button", last ? "Play again" : "Start", { onclick: () => preview.start(), disabled: room.seated < room.min }),
    make("button", watching ? "Take a seat" : "Just watch", { onclick: () => (watching ? preview.join() : preview.watch()) }),
  );
  box.append(row);
  card.shadowRoot.replaceChildren(make("style", ":host{color-scheme:dark}section{position:absolute;inset:0;margin:auto;width:min(420px,calc(100vw - 32px));height:fit-content;max-height:calc(100vh - 32px);overflow:auto;box-sizing:border-box;padding:20px;border-radius:12px;background:#1b1d22;color:#fff;font:15px system-ui,sans-serif;box-shadow:0 0 0 100vmax rgba(0,0,0,.6)}h1{margin:0 0 12px;font-size:20px}ol{margin:0 0 12px;padding-left:24px}li b{margin-left:8px}p,label{display:flex;justify-content:space-between;gap:12px;margin:0 0 10px}.note{color:#fb7}div{display:flex;gap:8px;margin-top:16px}button{flex:1;padding:10px;border:0;border-radius:8px;background:#3a7;color:#fff;font:inherit;cursor:pointer}button+button{background:#444}button:disabled{opacity:.4;cursor:default}input,select{font:inherit;max-width:180px}"), box);
};
const seatPlayers = (list) => {
  wb.players = Object.freeze(list.map((p) => Object.freeze(p)));
  wb.me = wb.player(sid) || wb.me;
  if (wb.me) wb.language = wb.locale = wb.me.language;
};
const optionsOf = (values) => Object.freeze(Object.assign(Object.create(null), values));
const heardRoom = {
  init(m) {
    ({ sid } = m);
    down = "";
    offset = m.now - Date.now();
    seatPlayers(m.players);
    if (/^vi(-|$)/.test(wb.language)) wb.keys = Object.freeze({ ".": "'" });
    Object.assign(wb, { started: m.started, online: true, state: m.state, view: m.view, options: optionsOf(m.options) });
    room = { started: m.started };
    isReady = true;
    arrived(wb);
    emit("ready", wb);
    emit("players", wb.players);
    emit("state", wb.state, null);
    emit("view", wb.view, null);
    emit("volume", wb.volume);
    emit("keys", wb.keys);
    emit("options", wb.options, null);
  },
  state(m) {
    const previous = wb.state;
    wb.state = share(previous, m.v);
    emit("state", wb.state, previous);
  },
  view(m) {
    const previous = wb.view;
    wb.view = share(previous, m.v);
    emit("view", wb.view, previous);
  },
  event(m) {
    emit("event", m.n, m.d);
  },
  verdict(m) {
    emit("verdict", { typed: m.typed, word: m.word, valid: m.valid, categories: m.categories });
  },
  players(m) {
    seatPlayers(m.players);
    emit("players", wb.players);
  },
  options(m) {
    const previous = wb.options;
    wb.options = optionsOf(m.options);
    note = "";
    emit("options", wb.options, previous);
  },
  chat(m) {
    const from = wb.player(m.s);
    if (from) heard(from, m.m);
  },
  room(m) {
    Object.assign(room, m);
    if (m.started) note = "";
    draw();
    const can = m.started && m.leader === sid;
    if (wb.started !== m.started) {
      wb.started = m.started;
      if (!m.started) chatLock = null;
      emit(m.started ? "start" : "stop");
    }
    if (wb.canStop === can) return;
    wb.canStop = can;
    emit("canstop", can);
  },
  host(m) {
    wb.online = m.online;
    down = "";
    draw();
    emit("host", wb.online);
  },
  down(m) {
    down = m.why;
    draw();
    if (!wb.online) return;
    wb.online = false;
    if (isReady) emit("host", false);
  },
  note(m) {
    note = m.text;
    console.warn("[preview] " + note);
    draw();
  },
  fault(m) {
    console.error("[preview] game: " + m.text);
  },
  reload(m) {
    if (storage) storage.setItem(TAB, m.tab);
    location.reload();
  },
};
const lost = () => {
  heardRoom.down({ why: "The preview stopped. This page comes back when you start it again" });
  const again = setInterval(() => {
    fetch(${JSON.stringify(SOCKET_PATH)}).then(() => {
      clearInterval(again);
      location.reload();
    }, () => {});
  }, 1000);
};
socket.onopen = () => tell({ t: "tab", tab: seat });
socket.onclose = () => lost();
socket.onmessage = (e) => {
  if (typeof e.data !== "string") {
    if (isReady) emit("bytes", e.data);
    return;
  }
  const message = JSON.parse(e.data);
  heardRoom[message.t](message);
};
Object.assign(wb, { me: null, players: Object.freeze([]), started: false, canStop: false, ready: new Promise((resolve) => { arrived = resolve; }), now: () => Date.now() + offset });
wb.sendBytes = (data) => {
  const bytes = bytesOf(data);
  const now = performance.now();
  while (sends.length && now - sends[0] >= 1000) sends.shift();
  if (sends.length >= 30 || socket.readyState !== 1) return false;
  sends.push(now);
  socket.send(bytes.slice());
  return true;
};
wb.stop = () => {
  if (!wb.canStop) return false;
  if (window.confirm("Stop the match for everyone?")) tell({ t: "stop" });
  return true;
};
wb.world = async (def, options) => {
  if (!isObject(def)) throw new TypeError("wb.world takes your world definition, the default export of your world file");
  await wb.ready;
  const { joinWorld } = await import(config.world);
  const world = joinWorld(def, { now: () => performance.now(), send: (data) => wb.sendBytes(data), me: () => wb.me.sid, limits: () => ({ frames: 30, bytes: 128 }) }, options);
  const off = add("bytes", (data) => {
    const frame = new Uint8Array(data);
    world.receive(frame);
    if (frame[0] === ${DOWN_SYNC} && world.mismatch) tell({ t: "stale" });
  });
  if (!wb.online) world.link(false);
  const offHost = add("host", (online) => world.link(online));
  const dispose = world.dispose;
  world.dispose = () => {
    off();
    offHost();
    dispose.call(world);
  };
  return world;
};
const preview = {
  get result() { return room ? room.result : null; },
  start() { tell({ t: "start" }); },
  stop() { tell({ t: "stop" }); },
  options(values) { tell({ t: "options", o: values }); },
  watch() { tell({ t: "watch", on: true }); },
  join() { tell({ t: "watch", on: false }); },
  restart() { tell({ t: "restart" }); },
};
window.preview = preview;
`;
