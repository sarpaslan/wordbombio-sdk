import type { ClientModule } from "@wordbombio/sdk/modules/client";

const TILE = "#f1e3bf";
const EDGE = "#b89a5c";
const INK = "#2b2118";
const NOTE = "rgba(255, 255, 255, 0.7)";

let w = 0;
let h = 0;
let drawn = "";

function shuffled(prompt: string, turn: number): string[] {
  let seed = turn * 31 + 7;
  for (const ch of prompt) seed = (seed * 33 + ch.charCodeAt(0)) >>> 0;
  return prompt
    .split("")
    .map((ch) => {
      seed = (seed * 1103515245 + 12345) >>> 0;
      return { ch, at: seed };
    })
    .sort((a, b) => a.at - b.at)
    .map((tile) => tile.ch);
}

function draw(prompt: string, turn: number): void {
  const ctx = wb.layer("prompt");
  ctx.clearRect(0, 0, w, h);
  if (!prompt) return;
  const tiles = shuffled(prompt, turn);
  const size = Math.min(h * 0.62, (w * 0.8) / tiles.length);
  const gap = size * 0.18;
  const total = tiles.length * size + (tiles.length - 1) * gap;
  const top = (h - size) / 2 - h * 0.06;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  tiles.forEach((ch, i) => {
    const x = (w - total) / 2 + i * (size + gap);
    const tilt = ((i % 2 === 0 ? -1 : 1) * 0.06 * (i + 1)) / tiles.length;
    ctx.save();
    ctx.translate(x + size / 2, top + size / 2);
    ctx.rotate(tilt);
    ctx.fillStyle = EDGE;
    ctx.beginPath();
    ctx.roundRect(-size / 2, -size / 2 + size * 0.06, size, size, size * 0.14);
    ctx.fill();
    ctx.fillStyle = TILE;
    ctx.beginPath();
    ctx.roundRect(-size / 2, -size / 2, size, size, size * 0.14);
    ctx.fill();
    ctx.fillStyle = INK;
    ctx.font = `800 ${size * 0.62}px sans-serif`;
    ctx.fillText(ch, 0, size * 0.04);
    ctx.restore();
  });
  ctx.fillStyle = NOTE;
  ctx.font = `600 ${Math.max(11, size * 0.2)}px sans-serif`;
  ctx.fillText("any order", w / 2, top + size + size * 0.32);
}

export default {
  mount() {
    ({ w, h } = wb.size("prompt"));
    drawn = "";
  },
  resize(c) {
    if (c.layer !== "prompt") return;
    w = c.w;
    h = c.h;
    drawn = "";
  },
  frame({ room }) {
    const key = `${room.prompt}:${room.turn}`;
    if (key === drawn) return;
    drawn = key;
    draw(room.prompt, room.turn);
  },
} satisfies ClientModule;
