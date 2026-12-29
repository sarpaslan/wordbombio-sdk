import { has } from "./guess.js";
import type { Pace } from "./pace.js";

export interface Readout {
  readonly ms: number;
  readonly work: number;
  readonly draws: number;
  readonly tris: number;
  frame(now: number): void;
}

const EVERY = 500;

export function readout(gl: WebGL2RenderingContext, pace: Pace, more: () => string = () => ""): Readout | null {
  if (!has("stats")) return null;
  const box = document.createElement("pre");
  box.style.cssText = "position:fixed;left:8px;top:40%;margin:0;font:12px monospace;color:#9f9;z-index:99;pointer-events:none";
  document.body.append(box);
  let draws = 0;
  let tris = 0;
  let work = 0;
  let n = 0;
  let last = 0;
  const seen = { ms: 0, work: 0, draws: 0, tris: 0, frame };
  const count = (mode: number, vertices: number, copies: number): void => {
    draws++;
    tris += (mode === gl.TRIANGLES ? vertices / 3 : mode === gl.TRIANGLE_STRIP || mode === gl.TRIANGLE_FAN ? vertices - 2 : 0) * copies;
  };
  const { drawArrays, drawElements, drawArraysInstanced, drawElementsInstanced, drawRangeElements } = gl;
  gl.drawArrays = (mode, at, vertices) => {
    count(mode, vertices, 1);
    drawArrays.call(gl, mode, at, vertices);
  };
  gl.drawElements = (mode, vertices, type, at) => {
    count(mode, vertices, 1);
    drawElements.call(gl, mode, vertices, type, at);
  };
  gl.drawArraysInstanced = (mode, at, vertices, copies) => {
    count(mode, vertices, copies);
    drawArraysInstanced.call(gl, mode, at, vertices, copies);
  };
  gl.drawElementsInstanced = (mode, vertices, type, at, copies) => {
    count(mode, vertices, copies);
    drawElementsInstanced.call(gl, mode, vertices, type, at, copies);
  };
  gl.drawRangeElements = (mode, from, to, vertices, type, at) => {
    count(mode, vertices, 1);
    drawRangeElements.call(gl, mode, from, to, vertices, type, at);
  };
  function frame(now: number): void {
    last ||= now;
    work += performance.now() - now;
    n++;
    if (now - last < EVERY) return;
    seen.ms = (now - last) / n;
    seen.work = work / n;
    seen.draws = Math.round(draws / n);
    seen.tris = Math.round(tris / n);
    box.textContent = `${seen.ms.toFixed(1)} ms  js ${seen.work.toFixed(1)}  ${gl.drawingBufferWidth}x${gl.drawingBufferHeight}  tier ${pace.tier} x${pace.scale.toFixed(2)}${pace.lock ? `  locked ${Math.round(1000 / pace.lock)}` : ""}\n${seen.draws} draws  ${seen.tris} tris  ${more()}`;
    draws = tris = work = n = 0;
    last = now;
  }
  return seen;
}
