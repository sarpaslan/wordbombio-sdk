import type { ClientModule, RoomView } from "@wordbombio/sdk/modules/client";

interface Flash {
  sid: string;
  text: string;
  at: number;
}

const WIDTH = 300;
const ROW = 26;
const HEAD = 30;
const FLASH_MS = 1200;

let w = 0;
let h = 0;
let flashes: Flash[] = [];

function isPoint(data: unknown): data is { sid: string; gained: number } {
  return typeof data === "object" && data !== null && "sid" in data && typeof data.sid === "string" && "gained" in data && typeof data.gained === "number";
}

function draw(room: RoomView, now: number): void {
  const ctx = wb.layer("hud");
  ctx.clearRect(0, 0, w, h);
  if (!room.started) return;
  const setting = room.app.settings.target;
  const target = typeof setting === "number" ? setting : 10;
  flashes = flashes.filter((f) => now - f.at < FLASH_MS);
  const rows = [...room.players].sort((a, b) => b.score - a.score).slice(0, 8);
  const pw = Math.min(WIDTH, w - 24);
  const x = (w - pw) / 2;
  const y = 12;
  ctx.fillStyle = "rgba(14, 18, 30, 0.82)";
  ctx.beginPath();
  ctx.roundRect(x, y, pw, HEAD + rows.length * ROW + 6, 10);
  ctx.fill();
  ctx.font = "600 13px sans-serif";
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillStyle = "#c9d1e4";
  ctx.fillText(`First to ${target}`, w / 2, y + HEAD / 2);
  rows.forEach((p, i) => {
    const ry = y + HEAD + i * ROW;
    const mid = ry + ROW / 2;
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fillRect(x + 10, ry + 4, pw - 20, ROW - 8);
    ctx.fillStyle = p.sid === room.me ? "#f2b84b" : "#6fa8ff";
    ctx.fillRect(x + 10, ry + 4, (pw - 20) * Math.min(1, p.score / target), ROW - 8);
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "left";
    ctx.fillText(p.name, x + 16, mid, pw - 100);
    ctx.textAlign = "right";
    ctx.fillText(String(p.score), x + pw - 16, mid);
    const flash = flashes.find((f) => f.sid === p.sid);
    if (!flash) return;
    ctx.globalAlpha = 1 - (now - flash.at) / FLASH_MS;
    ctx.fillStyle = "#7dff9a";
    ctx.fillText(flash.text, x + pw - 44, mid);
    ctx.globalAlpha = 1;
  });
}

export default {
  mount() {
    ({ w, h } = wb.size("hud"));
    flashes = [];
  },
  resize(c) {
    if (c.layer !== "hud") return;
    w = c.w;
    h = c.h;
  },
  message({ type, data }) {
    if (type === "point" && isPoint(data)) flashes.push({ sid: data.sid, text: `+${data.gained}`, at: wb.now() });
  },
  frame({ room }) {
    draw(room, wb.now());
  },
} satisfies ClientModule;
