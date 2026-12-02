export type Settings = Record<string, number | boolean | string>;

export interface PlayerInfo {
  sid: string;
  id: string;
  name: string;
  heart: number;
  score: number;
  alive: boolean;
  bot: boolean;
}

export interface ServerModule {
  setup?(c: { locales: string[]; settings: Settings; seed: number; players: PlayerInfo[] }): void;
  prompt?(c: { turn: number; locale: string; sid: string | null }): string | null | undefined;
  check?(c: { word: string; prompt: string; locale: string; sid: string }): boolean;
  solve?(c: { sid: string; word: string; prompt: string; locale: string }): void;
  wrong?(c: { sid: string; word: string }): void;
  turn?(c: { turn: number }): void;
  tick?(c: { dt: number; elapsed: number }): void;
  message?(c: { sid: string; type: string; data: unknown }): void;
  join?(c: { player: PlayerInfo }): void;
  leave?(c: { sid: string }): void;
  dispose?(): void;
}

export type ServerMode = ServerModule;

export type ServerScenario = ServerModule;

export interface Wpp {
  min: number;
  max: number;
  d: boolean;
}

export interface ServerWb {
  data(path: string): string | null;
  dict: {
    has(word: string, locale?: string): boolean;
    count(prompt: string, locale?: string): number;
    available(prompt: string, locale?: string): boolean;
  };
  state: {
    get(key: string): string | undefined;
    set(key: string, value: string): void;
    delete(key: string): void;
    keys(): string[];
  };
  send(type: string, data?: unknown, to?: string): void;
  players(): PlayerInfo[];
  log(...args: unknown[]): void;
  score(sid: string, delta: number): void;
  hurt(sid: string): void;
  eliminate(sid: string): void;
  prompt(text: string, sid?: string): void;
  time(seconds: number): void;
  finish(order?: string[]): void;
  wpp(): Wpp;
  setWpp(next: Partial<Wpp>): void;
}

declare global {
  interface WordBombModuleGlobal extends ServerWb {
    define(k: string, impl: ServerModule): void;
  }
  var wb: WordBombModuleGlobal;
}
