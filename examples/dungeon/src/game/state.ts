import { DG_NO_PICK } from "./shared.js";

export type Seat = Record<string, never>;

export interface FoeState {
  k: number;
  hp: number;
  mhp: number;
  r: Record<string, string>;
  it: number;
  f: number;
  id: number;
  g: string;
}

export interface DungeonState {
  ph: number;
  rt: number;
  sd: number;
  dr: string;
  pk: number;
  foes: FoeState[];
  ch: number;
  pz: number;
  lk: Record<string, string>;
  pg: number;
  pn: number;
  vt: Record<string, number>;
  dp: Record<string, string>;
  seats: Record<string, Seat>;
  wv: number;
  wn: number;
  hp: number;
  mhp: number;
  lv: number;
  ac: number;
  gd: number;
  rl: string;
  sh: string;
  sp: Record<string, string>;
  sv: Record<string, number>;
  wd: number;
  pb: number;
  zt: number;
  zm: number;
  zd: string;
  zp: Record<string, string>;
}

export function newFoeState(): FoeState {
  return { k: 0, hp: 0, mhp: 0, r: {}, it: 0, f: 0, id: 0, g: "" };
}

export function newDungeonState(): DungeonState {
  return {
    ph: 0,
    rt: 0,
    sd: 0,
    dr: "",
    pk: DG_NO_PICK,
    foes: [],
    ch: 0,
    pz: 0,
    lk: {},
    pg: 0,
    pn: 0,
    vt: {},
    dp: {},
    seats: {},
    wv: 0,
    wn: 0,
    hp: 0,
    mhp: 0,
    lv: 1,
    ac: 0,
    gd: 0,
    rl: "",
    sh: "",
    sp: {},
    sv: {},
    wd: 0,
    pb: 0,
    zt: 0,
    zm: 0,
    zd: "",
    zp: {},
  };
}

export function size(record: object): number {
  return Object.keys(record).length;
}
