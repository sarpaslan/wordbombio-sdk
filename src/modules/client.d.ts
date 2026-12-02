export type Settings = Record<string, number | boolean | string>;

export type Layer = "background" | "stage" | "prompt" | "hud";

export interface RoomView {
  me: string;
  started: boolean;
  turn: number;
  current: string;
  prompt: string;
  time: number;
  maxTime: number;
  locale: string;
  players: { sid: string; name: string; heart: number; score: number; alive: boolean }[];
  app: { k: string; v: number; settings: Settings; state: Record<string, string> };
}

export interface ClientModule {
  mount?(c: { settings: Settings; seed: number; me: string }): void;
  frame?(c: { t: number; dt: number; room: RoomView }): void;
  message?(c: { type: string; data: unknown }): void;
  key?(c: { key: string; down: boolean }): void;
  tap?(c: { x: number; y: number }): void;
  resize?(c: { layer: Layer; w: number; h: number }): void;
  unmount?(): void;
}

export interface AppImage {
  readonly width: number;
  readonly height: number;
}

export interface AppMatrix {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
}

export interface AppPixels {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8ClampedArray;
}

export interface AppContext2D
  extends Omit<
    OffscreenCanvasRenderingContext2D,
    | "canvas"
    | "isContextLost"
    | "drawImage"
    | "createPattern"
    | "fill"
    | "stroke"
    | "clip"
    | "isPointInPath"
    | "isPointInStroke"
    | "getTransform"
    | "setTransform"
    | "createImageData"
    | "getImageData"
    | "putImageData"
  > {
  drawImage(image: AppImage, dx: number, dy: number): void;
  drawImage(image: AppImage, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(image: AppImage, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void;
  createPattern(image: AppImage, repetition: string | null): CanvasPattern | null;
  fill(fillRule?: CanvasFillRule): void;
  stroke(): void;
  clip(fillRule?: CanvasFillRule): void;
  isPointInPath(x: number, y: number, fillRule?: CanvasFillRule): boolean;
  isPointInStroke(x: number, y: number): boolean;
  getTransform(): AppMatrix;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  setTransform(matrix?: Partial<AppMatrix>): void;
  createImageData(width: number, height: number): AppPixels;
  getImageData(x: number, y: number, width: number, height: number): AppPixels;
  putImageData(image: AppPixels, dx: number, dy: number): void;
  putImageData(image: AppPixels, dx: number, dy: number, dirtyX: number, dirtyY: number, dirtyWidth: number, dirtyHeight: number): void;
}

export interface ClientWb {
  layer(name: Layer): AppContext2D;
  size(name: Layer): { w: number; h: number; dpr: number };
  room: {
    view(): RoomView;
    send(type: string, data?: unknown): void;
  };
  image(path: string): Promise<AppImage>;
  sound(path: string): Promise<{ play(volume?: number): void }>;
  json(path: string): Promise<unknown>;
  random(): number;
  now(): number;
}

declare global {
  interface WordBombModuleGlobal extends ClientWb {
    define(k: string, impl: ClientModule): void;
  }
  var wb: WordBombModuleGlobal;
}
