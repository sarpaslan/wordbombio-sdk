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

type WbMatch = "contains" | "starts" | "ends";

interface WbMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly on?: boolean;
  readonly danger?: boolean;
  readonly onClick?: (on: boolean) => void;
}

type WbButton =
  | { readonly id: string; readonly label: string; readonly icon: string; readonly on?: boolean; readonly onClick?: (on: boolean) => void; readonly menu?: undefined }
  | { readonly id: string; readonly label: string; readonly icon: string; readonly menu: readonly WbMenuItem[]; readonly on?: undefined; readonly onClick?: undefined };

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
  readonly icon?: string;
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

type WbOptionValues = Readonly<Record<string, string | number | boolean>>;

interface WbEvents<State, View, Options = WbOptionValues> {
  ready: [wb: Wb<State, View, Options>];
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
  options: [next: Readonly<Options>, previous: Readonly<Options> | null];
}

interface Wb<State = Record<string, unknown>, View = Record<string, unknown>, Options = WbOptionValues> {
  readonly version: 1;
  readonly ready: Promise<Wb<State, View, Options>>;
  readonly me: WbPlayer | null;
  readonly players: readonly WbPlayer[];
  readonly state: State | null;
  readonly view: View | null;
  readonly started: boolean;
  readonly online: boolean;
  readonly language: string;
  readonly volume: number;
  readonly keys: Readonly<Record<string, string>>;
  readonly options: Readonly<Options>;
  readonly app: WbApp | null;
  on<K extends keyof WbEvents<State, View, Options>>(name: K, fn: (...args: WbEvents<State, View, Options>[K]) => void): () => void;
  once<K extends keyof WbEvents<State, View, Options>>(name: K, fn: (...args: WbEvents<State, View, Options>[K]) => void): () => void;
  event<T = unknown>(name: string, fn: (data: T) => void): () => void;
  player(sid: string): WbPlayer | null;
  solves(word: string, prompt: string, match?: WbMatch): boolean;
  categoryName(id: string): string;
  languageName(code: string): string;
  direction(code?: string): "ltr" | "rtl";
  now(): number;
  send(name: string, data?: unknown): void;
  submit(word: string, data?: unknown): void;
  avatar(sid: string): Promise<string | null>;
  playSound(name: string): void;
  playLoop(name: string): void;
  stopLoop(name: string): void;
  setButtons(buttons: readonly WbButton[]): void;
  alert(options: string | WbAlert): Promise<void>;
  confirm(options: string | WbConfirm): Promise<boolean>;
  ask(options: string | WbAsk): Promise<boolean | null>;
  pick(options: WbPickOne): Promise<string | null>;
  pick(options: WbPickMany): Promise<string[] | null>;
  pick(options: WbPickOne | WbPickMany): Promise<string | string[] | null>;
  closePopup(): void;
}

interface WbTypes {}

type WbState = WbTypes extends { state: infer S } ? S : Record<string, unknown>;

type WbView = WbTypes extends { view: infer V } ? V : Record<string, unknown>;

type WbOptions = WbTypes extends { options: infer O } ? O : WbOptionValues;

declare var wb: Wb<WbState, WbView, WbOptions>;
