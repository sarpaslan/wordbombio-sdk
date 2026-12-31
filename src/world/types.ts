export type Axes = "xy" | "xz" | "xyz";
export type FieldType = "num" | "angle" | "u8" | "flag" | "ref" | "int";
export type InputType = "stick" | "axis" | "angle" | "aim" | "button" | "point";

export interface Vec {
  x: number;
  y: number;
  z?: number;
}

export type InputValue = number | boolean | Vec;
export type Input = Record<string, InputValue>;

export interface Ent {
  readonly id: number;
  readonly kind: string;
  readonly owner: string | null;
  parent: number | null;
  x: number;
  y: number;
  z: number;
  [key: string]: number | string | null;
}

export interface Point {
  x: number;
  y: number;
  z: number;
}

export interface Kit {
  timer(me: Ent, field: string, seconds: number): void;
  left(me: Ent, field: string): number;
  random(): number;
  sin(a: number): number;
  cos(a: number): number;
  atan2(y: number, x: number): number;
}

export interface SpawnInit {
  owner?: string | null;
  parent?: number | null;
  zone?: number;
  [key: string]: number | string | null | undefined;
}

export interface StepWorld<D = unknown> {
  readonly tick: number;
  readonly dt: number;
  readonly data: D | undefined;
  readonly kit: Kit;
  readonly app: boolean;
  get(id: number | null | undefined): Ent | null;
  all(kind?: string): Ent[];
  each(kind: string | null, fn: (entity: Ent) => unknown): void;
  position(entity: Ent, out?: Point): Point;
  tickOf(entity: Ent | number): number;
  add(target: Ent | number, field: string, amount: number): void;
  cue(name: string, entity?: Ent | number | null): void;
  spawn(kind: string, init?: SpawnInit): Ent | null;
  remove(target: Ent | number): void;
  take(target: Ent | number): boolean;
  release(target: Ent | number): void;
}

export interface KindDef<D = unknown> {
  fields?: Record<string, FieldType>;
  own?: Record<string, FieldType>;
  authority?: "app" | "player";
  awake?: boolean;
  takes?: boolean;
  slack?: number;
  snap?: number;
  speed?: number;
  near?: number;
  keep?: boolean;
  step?(me: Ent, input: Input, w: StepWorld<D>): void;
  tick?(me: Ent, w: StepWorld<D>): void;
  at?(me: Ent, tick: number, w: StepWorld<D>): void;
  limit?(prev: Ent, next: Ent, w: StepWorld<D>, seconds: number): boolean;
}

export interface WorldDef<D = unknown> {
  axes?: Axes;
  tick?: number;
  rate?: number;
  up?: number;
  unit?: number;
  size?: number;
  reads?: "fresh" | "drawn";
  input?: Record<string, InputType>;
  cues?: readonly string[];
  budget?: number;
  kinds: Record<string, KindDef<D>>;
}

export interface WorldEntity {
  id: number;
  kind: string;
  owner: string | null;
  mine: boolean;
  parent: number | null;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  tick: number;
  fields: Record<string, number>;
}

export interface WorldPerson {
  readonly sid: string;
  readonly name: string;
  readonly language: string;
  readonly look: string;
}

export type Fit = "now" | "later" | "busy" | "never";

export interface HostPort {
  settled?: boolean;
  now(): number;
  fits?(bytes: number, frames: number, to?: readonly string[], reserve?: boolean): Fit;
  send(data: Uint8Array, to?: readonly string[]): boolean;
  keep(data: Uint8Array): void;
  keeps?: boolean;
  strict?: boolean;
  gather?(on: boolean): void;
  kept(): Uint8Array | null;
  limits(): { frames: number; bytes: number; rate?: number; each?: number };
  prefer?(entity: Ent, sid: string): number;
  away?(sid: string): boolean;
  wait?(ms: number, run: () => void): () => void;
}

export interface ClientPort {
  now(): number;
  send(data: Uint8Array): boolean;
  me(): string;
  limits(): { frames: number; bytes: number };
}

export interface HostCue {
  entity: Ent;
  name: string;
  sid: string | null;
  tick: number;
}

export interface HostBytes {
  sid: string;
  data: Uint8Array;
}

export interface HostStats {
  frames: number;
  bytes: number;
  fixes: number;
  syncs: number;
  commands: number;
  dropped: number;
  stalls: number;
}

export interface HostEvents {
  cue: HostCue;
  bytes: HostBytes;
  error: Error;
}

export interface HostWorld<D = unknown> {
  readonly tick: number;
  data: D | undefined;
  readonly stats: HostStats;
  receive(sid: string, data: Uint8Array | ArrayBuffer): void;
  join(sid: string, who?: Omit<WorldPerson, "sid">): void;
  leave(sid: string): void;
  dispose(): void;
  get(id: number): Ent | null;
  all(kind?: string): Ent[];
  position(target: Ent | number, out?: Point): Point | null;
  spawn(kind: string, init?: SpawnInit): Ent;
  remove(target: Ent | number): void;
  drop(sid: string): void;
  give(target: Ent | number, sid: string | null): void;
  drive(target: Ent | number, input: Input | null): void;
  set(target: Ent | number, values: Record<string, number | null>): void;
  wake(target: Ent | number): void;
  zone(sid: string, zones: readonly number[]): void;
  focus(sid: string, target: Ent | Point | number | null): void;
  prefer(factor: ((entity: Ent, sid: string, distance: number) => number) | null): void;
  send(data: Uint8Array, to?: readonly string[]): boolean;
  on<K extends keyof HostEvents>(event: K, fn: (payload: HostEvents[K]) => void): () => void;
}

export interface ClientCue {
  entity: WorldEntity;
  name: string;
  mine: boolean;
}

export interface ClientStats {
  fixes: number;
  corrections: number;
  syncs: number;
  asks: number;
  uploads: number;
  upBytes: number;
  frames: number;
  downBytes: number;
}

export interface ClientEvents {
  cue: ClientCue;
  undo: ClientCue;
  add: WorldEntity;
  remove: WorldEntity;
  moved: { entity: WorldEntity; x: number; y: number; z: number };
  bytes: Uint8Array;
  meet: { player: WorldPerson; previous: WorldPerson | null };
  part: { player: WorldPerson };
  sync: { tick: number };
  mismatch: { reason: string };
  reconnecting: void;
  resynced: { tick: number };
  error: Error;
}

export interface BindTarget {
  addEventListener(type: string, fn: (event: Event) => void, options?: { passive?: boolean }): void;
  removeEventListener(type: string, fn: (event: Event) => void): void;
  getBoundingClientRect?(): { left: number; top: number; width: number; height: number };
  setPointerCapture?(id: number): void;
  releasePointerCapture?(id: number): void;
}

export interface BindOptions {
  keys?: Record<string, readonly string[]>;
  keyTarget?: BindTarget | null;
  aim?: () => { x: number; y: number } | null;
  point?: (clientX: number, clientY: number) => { x: number; y: number; z?: number } | null;
}

export interface FloatingStick {
  readonly originX: number;
  readonly originY: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly pull: number;
}

export interface WorldInput {
  readonly value: Input;
  readonly stick: FloatingStick | null;
  set(name: string, value: InputValue): void;
  hold(name: string, value: InputValue, ms: number): void;
  tap(name: string): void;
  focus(): void;
  release(): void;
  bind(target: BindTarget, options?: BindOptions): () => void;
}

export interface ClientWorld<D = unknown> {
  readonly ready: boolean;
  readonly mismatch: string | null;
  readonly reconnecting: boolean;
  readonly tick: number;
  readonly data: D | undefined;
  readonly entities: readonly WorldEntity[];
  readonly mine: WorldEntity | null;
  readonly margin: number;
  readonly input: WorldInput;
  readonly stats: ClientStats;
  receive(data: Uint8Array | ArrayBuffer): void;
  link(online: boolean): void;
  update(now?: number): void;
  get(id: number): WorldEntity | null;
  player(sid: string): WorldPerson | null;
  send(data: Uint8Array): boolean;
  dispose(): void;
  on<K extends keyof ClientEvents>(event: K, fn: (payload: ClientEvents[K]) => void): () => void;
}
