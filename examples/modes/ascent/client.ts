import type { ClientModule } from "@wordbombio/sdk/modules/client";

interface Star {
  x: number;
  y: number;
  r: number;
}

const DAY = [126, 182, 232];
const NIGHT = [16, 20, 48];
const TOP = 24;
const EASE = 0.05;
const RIDGE = 14;

let w = 0;
let h = 0;
let height = 0;
let painted = false;
let stars: Star[] = [];
let ridge: number[] = [];

function sky(t: number): string {
  const [r, g, b] = DAY.map((day, i) => Math.round(day + ((NIGHT[i] ?? day) - day) * t));
  return `rgb(${r}, ${g}, ${b})`;
}

function paint(): void {
  const ctx = wb.layer("background");
  const t = Math.min(1, height / TOP);
  ctx.fillStyle = sky(t);
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = `rgba(255, 255, 255, ${t.toFixed(3)})`;
  for (const s of stars) {
    ctx.beginPath();
    ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
    ctx.fill();
  }
  const base = h * (0.7 + height * 0.05);
  if (base >= h + h * 0.2) return;
  ctx.fillStyle = "#2f4a3a";
  ctx.beginPath();
  ctx.moveTo(0, h);
  ridge.forEach((lift, i) => ctx.lineTo((i / (RIDGE - 1)) * w, base - lift * h * 0.2));
  ctx.lineTo(w, h);
  ctx.closePath();
  ctx.fill();
}

export default {
  mount() {
    ({ w, h } = wb.size("background"));
    height = 0;
    painted = false;
    stars = Array.from({ length: 70 }, () => ({ x: wb.random(), y: wb.random() * 0.8, r: 0.6 + wb.random() * 1.4 }));
    ridge = Array.from({ length: RIDGE }, () => wb.random());
  },
  resize(c) {
    if (c.layer !== "background") return;
    w = c.w;
    h = c.h;
    painted = false;
  },
  frame({ room }) {
    const target = Number(room.app.state.height ?? "0") || 0;
    const gap = target - height;
    if (painted && Math.abs(gap) < 0.002) return;
    height = Math.abs(gap) < 0.002 ? target : height + gap * EASE;
    paint();
    painted = true;
  },
} satisfies ClientModule;
