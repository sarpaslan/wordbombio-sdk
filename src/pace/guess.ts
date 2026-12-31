export interface GuessOptions {
  gl?: WebGL2RenderingContext | null;
  scales?: readonly number[];
}

export interface Guess {
  tier: number;
  scale: number;
  name: string;
}

const SOFTWARE = 0;
const WEAK = 1;
const FAIR = 2;
const GOOD = 3;
const STRONG = 4;
const SCALES = [0.55, 0.7, 0.85, 0.9, 1];

export const has = (name: string): boolean => new URLSearchParams(location.search).has(name);

export const handheld = (): boolean => matchMedia("(pointer:coarse)").matches || (/^mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1);

function asked(name: string, otherwise: number): number {
  return has(name) ? Number(new URLSearchParams(location.search).get(name)) : otherwise;
}

function chipOf(gl: WebGL2RenderingContext | null): string {
  if (!gl) return "";
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)).toLowerCase();
}

function read(): string {
  const gl = document.createElement("canvas").getContext("webgl2");
  const name = chipOf(gl);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return name;
}

function rate(name: string): [tier: number, power: number] {
  if (/swiftshader|llvmpipe|softpipe|basic render/.test(name)) return [0, SOFTWARE];
  const adreno = Number(/adreno[^0-9]*(\d{3})/.exec(name)?.[1] ?? 0);
  if (adreno) return adreno >= 640 ? [1, GOOD] : [0, adreno >= 610 ? FAIR : WEAK];
  const mali = /mali-?\s?g(\d+)/.exec(name)?.[1] ?? "";
  if (mali) return [(Number(mali) >= 76 && mali.length < 3) || Number(mali) >= 610 ? 1 : 0, Number(mali) < 52 ? WEAK : FAIR];
  if (/powervr|videocore|mali-t|mali-4/.test(name)) return [0, WEAK];
  if (/intel.*(hd|uhd)[^0-9]*(5\d\d|60[05])\b/.test(name)) return [0, FAIR];
  if (/intel/.test(name)) return /arc|xe/.test(name) ? [1, STRONG] : [/uhd|iris/.test(name) ? 1 : 0, FAIR];
  const coarse = handheld();
  const cores = navigator.hardwareConcurrency || 4;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory || (coarse ? 4 : 8);
  if (/nvidia|geforce|quadro|radeon rx|radeon pro/.test(name)) return [memory >= 8 && cores > 4 ? 2 : 1, STRONG];
  if (/apple/.test(name)) return [coarse ? 1 : 2, STRONG];
  return [coarse && (cores < 8 || memory < 6) ? 0 : 1, coarse ? FAIR : GOOD];
}

export function guess({ gl, scales = SCALES }: GuessOptions = {}): Guess {
  const name = gl ? chipOf(gl) : read();
  const [tier, power] = rate(name);
  return { tier: asked("tier", tier), scale: asked("scale", scales[power] ?? 1), name };
}
