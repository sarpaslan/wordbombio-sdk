export const CHAT_BUBBLES = String.raw`function chatBubbles(place, options, alive, nameOf) {
  const LIFE_MIN = 4000;
  const LIFE_MAX = 9000;
  const LIFE_CHAR = 60;
  const FADE_MS = 300;
  const SHOWN_MAX = 8;
  const EDGE = 6;
  const GAP = 4;
  const EASE_MS = 70;
  const POP = [{ opacity: 0, transform: "scale(.6)" }, { opacity: 1, transform: "none" }];
  const EMOJI = /^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\s){1,24}$/u;
  const PICTURE = /\p{Extended_Pictographic}/u;
  const NO_FONT = /^(serif|-webkit-standard|"?Times( New Roman)?"?)$/i;
  const CSS = [
    ".bubble { position: absolute; left: 0; top: 0; width: max-content; max-width: 190px; transform-origin: 0 0; will-change: transform; }",
    ".box { position: relative; padding: 4px 10px 5px; border-radius: var(--wb-bubble-radius, 12px); font-size: 14px; font-weight: 700; font-style: normal; font-synthesis: none; letter-spacing: normal; line-height: 1.25; text-align: center; text-shadow: none; text-transform: none; white-space: normal; color: var(--wb-bubble-color, #2b1d45); background: var(--wb-bubble-background, #fff); box-shadow: 0 2px 0 var(--wb-bubble-shadow, rgba(20, 10, 45, .28)); transform-origin: 50% 100%; transition: opacity .3s; }",
    ".text { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; }",
    ".name { display: none; opacity: .6; }",
    ".named .name { display: inline; }",
    ".tail { position: absolute; left: 50%; top: 100%; margin: -1px 0 0 -6px; border: 6px solid transparent; border-bottom-width: 0; border-top-color: var(--wb-bubble-background, #fff); }",
    ".named .tail { display: none; }",
    ".emoji:not(.named) .box { padding: 0; font-size: 34px; line-height: 1.1; background: none; box-shadow: none; }",
    ".emoji .tail { display: none; }",
    ".out { opacity: 0; }",
  ].join("\n");
  const parent = options.parent || document.body || document.documentElement;
  const root = document.createElement("div");
  root.style.cssText = (options.parent ? "position:absolute" : "position:fixed") + ";inset:0;overflow:hidden;pointer-events:none";
  root.setAttribute("aria-hidden", "true");
  const shadow = root.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  shadow.append(style);
  parent.append(root);
  const live = new Map();
  let frame = 0;
  let last = 0;
  let failed = false;
  const drop = (sid) => {
    const b = live.get(sid);
    if (!b) return;
    live.delete(sid);
    b.el.remove();
  };
  const measure = (b) => {
    b.w = b.el.offsetWidth;
    b.h = b.el.offsetHeight;
  };
  const spotOf = (sid) => {
    let at = null;
    try { at = place(sid); } catch (e) {
      if (!failed) console.error("wb: the place function of wb.chat.bubbles failed", e);
      failed = true;
    }
    if (!at || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return null;
    return { x: at.x, y: at.y, scale: Number.isFinite(at.scale) ? Math.min(2, Math.max(0.4, at.scale)) : 1 };
  };
  const name = (b, on) => {
    if (b.named === on) return;
    b.named = on;
    b.el.classList.toggle("named", on);
    measure(b);
  };
  const draw = (now) => {
    frame = 0;
    const width = root.clientWidth;
    const height = root.clientHeight;
    const ease = 1 - Math.exp(-Math.min(100, now - last) / EASE_MS);
    last = now;
    const seen = [];
    for (const [sid, b] of [...live]) {
      if (now >= b.until || !alive(sid)) {
        drop(sid);
        continue;
      }
      const at = spotOf(sid);
      b.el.style.visibility = at ? "visible" : "hidden";
      if (!at) continue;
      b.at = at;
      b.away = at.x < 0 || at.x > width || at.y < 0 || at.y > height;
      seen.push(b);
      if (!b.fading && b.until - now < FADE_MS) {
        b.fading = true;
        b.box.classList.add("out");
      }
    }
    seen.sort((a, b) => b.at.y - a.at.y || a.born - b.born);
    const taken = [];
    for (const b of seen) {
      const scale = b.at.scale;
      let w = b.w * scale;
      let h = b.h * scale;
      const fit = () => {
        const x = w + EDGE * 2 > width ? width / 2 : Math.min(width - EDGE - w / 2, Math.max(EDGE + w / 2, b.at.x));
        let y = Math.min(height - EDGE, Math.max(h + EDGE, b.at.y - 8 * scale));
        for (let moved = true; moved;) {
          moved = false;
          for (const t of taken) {
            if (Math.abs(t.x - x) * 2 < t.w + w && y > t.y - t.h - GAP && y - h < t.y + GAP) {
              y = t.y - t.h - GAP - 0.01;
              moved = true;
            }
          }
        }
        return { x, y: Math.max(h + EDGE, y) };
      };
      let spot = fit();
      const apart = b.away || b.at.y - 8 * scale - spot.y > 14 || Math.abs(spot.x - b.at.x) * 2 > w - 16;
      if (apart !== b.named) {
        name(b, apart);
        w = b.w * scale;
        h = b.h * scale;
        spot = fit();
      }
      const lift = b.at.y - spot.y;
      b.lift = b.lift === null || b.away ? lift : b.lift + (lift - b.lift) * ease;
      taken.push({ x: spot.x, y: spot.y, w, h });
      b.el.style.transform = "translate(" + (spot.x - w / 2).toFixed(1) + "px," + (b.at.y - b.lift - h).toFixed(1) + "px) scale(" + scale.toFixed(3) + ")";
    }
    if (live.size) frame = requestAnimationFrame(draw);
  };
  const part = (kind, of) => {
    const node = document.createElement("span");
    node.className = kind;
    of.append(node);
    return node;
  };
  return {
    say(sid, text) {
      drop(sid);
      while (live.size >= SHOWN_MAX) drop(live.keys().next().value);
      const now = performance.now();
      root.style.fontFamily = NO_FONT.test(getComputedStyle(parent).fontFamily) ? "system-ui, sans-serif" : "";
      const el = document.createElement("div");
      el.className = EMOJI.test(text) && PICTURE.test(text) ? "bubble emoji" : "bubble";
      el.style.visibility = "hidden";
      const box = document.createElement("div");
      box.className = "box";
      el.append(box);
      const line = part("text", box);
      line.dir = "auto";
      part("name", line).textContent = nameOf(sid) + ": ";
      part("words", line).textContent = text;
      part("tail", box);
      shadow.append(el);
      const b = { el, box, w: 0, h: 0, at: null, lift: null, away: false, named: false, fading: false, born: now, until: now + Math.min(LIFE_MAX, LIFE_MIN + text.length * LIFE_CHAR) };
      measure(b);
      live.set(sid, b);
      box.animate(POP, { duration: 180, easing: "cubic-bezier(.2, 1.4, .4, 1)" });
      if (!frame) {
        last = now;
        frame = requestAnimationFrame(draw);
      }
    },
    clear() {
      for (const sid of [...live.keys()]) drop(sid);
    },
    stop() {
      this.clear();
      cancelAnimationFrame(frame);
      frame = 0;
      root.remove();
    },
  };
}`;
