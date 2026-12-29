interface WbPlayer {
  readonly sid: string;
  readonly id: string;
  readonly name: string;
  readonly language: string;
  readonly spectating: boolean;
  readonly look: string;
}

interface WbSoundOptions {
  readonly volume?: number;
  readonly rate?: number;
  readonly pan?: number;
  readonly music?: boolean | number;
}

interface WbLoopOptions {
  readonly volume?: number;
  readonly fade?: number;
  readonly start?: number;
  readonly end?: number;
  readonly music?: boolean | number;
}

type WbIcon = string | ImageBitmap | HTMLCanvasElement | OffscreenCanvas | HTMLImageElement;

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

type WbMatch = "contains" | "starts" | "ends";

interface WbMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: WbIcon;
  readonly on?: boolean;
  readonly danger?: boolean;
  readonly off?: boolean;
  readonly cool?: number;
  readonly onClick?: (on: boolean) => void;
}

interface WbButtonBase {
  readonly id: string;
  readonly label: string;
  readonly icon: WbIcon;
  readonly key?: string;
  readonly off?: boolean;
  readonly cool?: number;
}

type WbButton =
  | (WbButtonBase & { readonly on?: boolean; readonly onClick?: (on: boolean) => void; readonly menu?: undefined })
  | (WbButtonBase & { readonly menu: readonly WbMenuItem[]; readonly on?: undefined; readonly onClick?: undefined });

interface WbAlert {
  readonly title?: string;
  readonly text: string;
  readonly ok?: string;
}

interface WbConfirm {
  readonly title?: string;
  readonly text: string;
  readonly confirm?: string;
  readonly cancel?: string;
  readonly danger?: boolean;
}

interface WbAsk {
  readonly text: string;
  readonly from?: string;
  readonly accept?: string;
  readonly decline?: string;
  readonly timeout?: number;
}

interface WbPickItem {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly icon?: WbIcon;
  readonly on?: boolean;
}

interface WbPickOne {
  readonly title?: string;
  readonly text?: string;
  readonly items: readonly WbPickItem[];
  readonly multiple?: false;
  readonly confirm?: undefined;
  readonly cancel?: undefined;
}

interface WbPickMany {
  readonly title?: string;
  readonly text?: string;
  readonly items: readonly WbPickItem[];
  readonly multiple: true;
  readonly confirm?: string;
  readonly cancel?: string;
}

interface WbChatMessage {
  readonly player: WbPlayer;
  readonly text: string;
  readonly mine: boolean;
}

interface WbChat {
  readonly available: boolean;
  readonly focused: boolean;
  readonly opened: boolean;
  focus(): boolean;
  blur(): void;
  open(): void;
  close(): void;
  send(text: string): Promise<"sent" | "slow" | "refused">;
  setKey(code?: string | null, onPress?: () => void): void;
}

interface WbInsets {
  readonly top: number;
  readonly bottom: number;
}

interface WbSafe {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly bars: { readonly top: number; readonly bottom: number };
}

type WbOptionValues = Readonly<Record<string, string | number | boolean>>;

interface WbEvents<State, View, Options = WbOptionValues> {
  ready: [wb: Wb<State, View, Options>];
  state: [next: State | null, previous: State | null];
  view: [next: View | null, previous: View | null];
  players: [players: readonly WbPlayer[]];
  start: [];
  stop: [];
  canstop: [canStop: boolean];
  host: [online: boolean];
  volume: [volume: number];
  focus: [focused: boolean];
  chat: [message: WbChatMessage];
  chatfocus: [focused: boolean];
  chatopen: [opened: boolean];
  insets: [insets: WbInsets];
  safe: [safe: WbSafe];
  keys: [keys: Readonly<Record<string, string>>];
  event: [name: string, data: unknown];
  verdict: [verdict: WbVerdict];
  options: [next: Readonly<Options>, previous: Readonly<Options> | null];
  bytes: [data: ArrayBuffer];
}

interface Wb<State = Record<string, unknown>, View = Record<string, unknown>, Options = WbOptionValues> {
  readonly version: 1;
  readonly ready: Promise<Wb<State, View, Options>>;
  readonly me: WbPlayer | null;
  readonly players: readonly WbPlayer[];
  readonly state: State | null;
  readonly view: View | null;
  readonly started: boolean;
  readonly canStop: boolean;
  readonly online: boolean;
  readonly language: string;
  readonly locale: string;
  readonly volume: number;
  readonly musicVolume: number;
  readonly masterVolume: number;
  readonly focused: boolean;
  readonly chat: WbChat;
  readonly insets: WbInsets;
  readonly fullscreen: boolean;
  readonly safe: WbSafe;
  readonly keys: Readonly<Record<string, string>>;
  readonly options: Readonly<Options>;
  readonly app: WbApp | null;
  on<K extends keyof WbEvents<State, View, Options>>(name: K, fn: (...args: WbEvents<State, View, Options>[K]) => void): () => void;
  once<K extends keyof WbEvents<State, View, Options>>(name: K, fn: (...args: WbEvents<State, View, Options>[K]) => void): () => void;
  event<T = unknown>(name: string, fn: (data: T) => void): () => void;
  player(sid: string): WbPlayer | null;
  solves(word: string, prompt: string, match?: WbMatch): boolean;
  spell(text: string, language?: string): string;
  letters(word: string): string[];
  categoryName(id: string): string;
  languageName(code: string): string;
  direction(code?: string): "ltr" | "rtl";
  now(): number;
  send(name: string, data?: unknown): false | undefined;
  submit(word: string, data?: unknown): false | undefined;
  sendBytes(data: ArrayBuffer | Uint8Array): boolean;
  world<D = unknown>(def: import("@wordbombio/sdk/world").WorldDef<D>, options?: { lag?: number }): Promise<import("@wordbombio/sdk/world").ClientWorld<D>>;
  asset(name: string): Promise<ArrayBuffer>;
  avatar(sid: string): Promise<string | null>;
  playSound(name: string, options?: WbSoundOptions): void;
  stopSound(path: string): void;
  playLoop(name: string, options?: WbLoopOptions): void;
  stopLoop(name: string): void;
  loadSound(path: string): Promise<void>;
  setButtons(buttons: readonly WbButton[]): void;
  setFullscreen(on?: boolean): void;
  alert(options: string | WbAlert): Promise<void>;
  confirm(options: string | WbConfirm): Promise<boolean>;
  ask(options: string | WbAsk): Promise<boolean | null>;
  pick(options: WbPickOne): Promise<string | null>;
  pick(options: WbPickMany): Promise<string[] | null>;
  pick(options: WbPickOne | WbPickMany): Promise<string | string[] | null>;
  closePopup(): void;
  profile(sid: string): void;
  stop(): boolean;
}

interface WbTypes {}

type WbState = WbTypes extends { state: infer S } ? S : Record<string, unknown>;

type WbView = WbTypes extends { view: infer V } ? V : Record<string, unknown>;

type WbOptions = WbTypes extends { options: infer O } ? O : WbOptionValues;

declare var wb: Wb<WbState, WbView, WbOptions>;
