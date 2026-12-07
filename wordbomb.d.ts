interface WbPlayer {
  readonly sid: string;
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
}

interface WbApp {
  readonly id: string;
  readonly name: string;
}

interface WbVerdict {
  readonly typed: string;
  readonly word: string;
  readonly valid: boolean;
  readonly categories: readonly string[];
}

interface WbEvents<State, View> {
  ready: [wb: Wb<State, View>];
  state: [next: State | null, previous: State | null];
  view: [next: View | null, previous: View | null];
  players: [players: readonly WbPlayer[]];
  start: [];
  stop: [];
  host: [online: boolean];
  volume: [volume: number];
  keys: [keys: Readonly<Record<string, string>>];
  event: [name: string, data: unknown];
  verdict: [verdict: WbVerdict];
}

interface Wb<State = Record<string, unknown>, View = Record<string, unknown>> {
  readonly version: 1;
  readonly ready: Promise<Wb<State, View>>;
  readonly me: WbPlayer | null;
  readonly players: readonly WbPlayer[];
  readonly state: State | null;
  readonly view: View | null;
  readonly started: boolean;
  readonly online: boolean;
  readonly language: string;
  readonly volume: number;
  readonly keys: Readonly<Record<string, string>>;
  readonly app: WbApp | null;
  on<K extends keyof WbEvents<State, View>>(name: K, fn: (...args: WbEvents<State, View>[K]) => void): () => void;
  once<K extends keyof WbEvents<State, View>>(name: K, fn: (...args: WbEvents<State, View>[K]) => void): () => void;
  event<T = unknown>(name: string, fn: (data: T) => void): () => void;
  player(sid: string): WbPlayer | null;
  now(): number;
  send(name: string, data?: unknown): void;
  submit(word: string, data?: unknown): void;
  avatar(sid: string): Promise<string | null>;
}

interface WbTypes {}

type WbState = WbTypes extends { state: infer S } ? S : Record<string, unknown>;

type WbView = WbTypes extends { view: infer V } ? V : Record<string, unknown>;

declare var wb: Wb<WbState, WbView>;
