import { crc32, deflateSync, inflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import type { ImageKind } from "./types.js";

export type Raster = { width: number; height: number; data: Uint8Array };
export type Encoded = { bytes: Uint8Array<ArrayBuffer>; type: string };

const JPEG_QUALITY = 90;
const CLEAR_ALPHA = 250;
const MAX_CLEAR_SHARE = 0.02;
const MAX_PIXELS = 40_000_000;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

export const OUTPUT: Record<ImageKind, { width: number; height: number } | null> = {
  avatar: { width: 256, height: 256 },
  banner: { width: 1280, height: 480 },
  background: null,
};

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] ?? 0) * 0x1000000 + (((bytes[at + 1] ?? 0) << 16) | ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0))) >>> 0;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

function unfilter(data: Uint8Array, at: number, rows: number, rowBytes: number, step: number): Uint8Array {
  const out = new Uint8Array(rows * rowBytes);
  for (let y = 0; y < rows; y++) {
    const filter = data[at + y * (rowBytes + 1)];
    const src = at + y * (rowBytes + 1) + 1;
    const row = y * rowBytes;
    const up = row - rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src + x] ?? 0;
      const a = x >= step ? (out[row + x - step] ?? 0) : 0;
      const b = y > 0 ? (out[up + x] ?? 0) : 0;
      const c = y > 0 && x >= step ? (out[up + x - step] ?? 0) : 0;
      let value: number;
      if (filter === 0) value = raw;
      else if (filter === 1) value = raw + a;
      else if (filter === 2) value = raw + b;
      else if (filter === 3) value = raw + ((a + b) >> 1);
      else if (filter === 4) value = raw + paeth(a, b, c);
      else throw new Error("bad png filter");
      out[row + x] = value & 255;
    }
  }
  return out;
}

export function decodePng(bytes: Uint8Array): Raster {
  if (!PNG_SIGNATURE.every((b, i) => bytes[i] === b)) throw new Error("not a png");
  let width = 0;
  let height = 0;
  let depth = 0;
  let color = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let at = 8;
  while (at + 8 <= bytes.length) {
    const size = u32(bytes, at);
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const body = bytes.subarray(at + 8, at + 8 + size);
    if (body.length !== size) throw new Error("truncated png");
    if (name === "IHDR") {
      width = u32(body, 0);
      height = u32(body, 4);
      depth = body[8] ?? 0;
      color = body[9] ?? 0;
      interlace = body[12] ?? 0;
    } else if (name === "PLTE") palette = body;
    else if (name === "tRNS") trns = body;
    else if (name === "IDAT") idat.push(body);
    else if (name === "IEND") break;
    at += 12 + size;
  }
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[color];
  if (!width || !height || !channels || ![1, 2, 4, 8, 16].includes(depth)) throw new Error("unsupported png");
  if (width * height > MAX_PIXELS) throw new Error("png too large");
  if (color === 3 && !palette) throw new Error("png without palette");
  const bits = channels * depth;
  const step = Math.max(1, bits >> 3);
  const passes = interlace ? ADAM7 : ([[0, 0, 1, 1]] as const);
  let expected = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((width - x0) / dx);
    const ph = Math.ceil((height - y0) / dy);
    if (pw > 0 && ph > 0) expected += ph * (Math.ceil((pw * bits) / 8) + 1);
  }
  const data = inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  if (data.length < expected) throw new Error("truncated png");
  const out = new Uint8Array(width * height * 4);
  const max = (1 << depth) - 1;
  let offset = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((width - x0) / dx);
    const ph = Math.ceil((height - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const rowBytes = Math.ceil((pw * bits) / 8);
    const rows = unfilter(data, offset, ph, rowBytes, step);
    offset += ph * (rowBytes + 1);
    for (let y = 0; y < ph; y++) {
      const row = y * rowBytes;
      const sample = (index: number): number => {
        if (depth === 8) return rows[row + index] ?? 0;
        if (depth === 16) return ((rows[row + index * 2] ?? 0) << 8) | (rows[row + index * 2 + 1] ?? 0);
        const bit = index * depth;
        return ((rows[row + (bit >> 3)] ?? 0) >> (8 - depth - (bit & 7))) & max;
      };
      const eight = (value: number): number => (depth === 16 ? value >> 8 : depth === 8 ? value : Math.round((value * 255) / max));
      for (let x = 0; x < pw; x++) {
        const o = ((y0 + y * dy) * width + x0 + x * dx) * 4;
        const i = x * channels;
        let r: number;
        let g: number;
        let b: number;
        let a = 255;
        if (color === 3) {
          const index = sample(i);
          r = palette?.[index * 3] ?? 0;
          g = palette?.[index * 3 + 1] ?? 0;
          b = palette?.[index * 3 + 2] ?? 0;
          a = trns?.[index] ?? 255;
        } else if (color === 0 || color === 4) {
          const v = sample(i);
          r = g = b = eight(v);
          if (color === 4) a = eight(sample(i + 1));
          else if (trns && trns.length >= 2 && v === ((trns[0] ?? 0) << 8 | (trns[1] ?? 0))) a = 0;
        } else {
          const rv = sample(i);
          const gv = sample(i + 1);
          const bv = sample(i + 2);
          r = eight(rv);
          g = eight(gv);
          b = eight(bv);
          if (color === 6) a = eight(sample(i + 3));
          else if (trns && trns.length >= 6 && rv === ((trns[0] ?? 0) << 8 | (trns[1] ?? 0)) && gv === ((trns[2] ?? 0) << 8 | (trns[3] ?? 0)) && bv === ((trns[4] ?? 0) << 8 | (trns[5] ?? 0))) a = 0;
        }
        out[o] = r;
        out[o + 1] = g;
        out[o + 2] = b;
        out[o + 3] = a;
      }
    }
  }
  return { width, height, data: out };
}

function pngChunk(name: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(name, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, body, tail]);
}

export function encodePng(image: Raster): Uint8Array<ArrayBuffer> {
  const { width, height, data } = image;
  const rowBytes = width * 4;
  const filtered = new Uint8Array(height * (rowBytes + 1));
  const trial = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    let best = Infinity;
    let bestFilter = 0;
    let bestRow = new Uint8Array(rowBytes);
    for (let filter = 0; filter < 5; filter++) {
      let cost = 0;
      for (let x = 0; x < rowBytes; x++) {
        const raw = data[row + x] ?? 0;
        const a = x >= 4 ? (data[row + x - 4] ?? 0) : 0;
        const b = y > 0 ? (data[row - rowBytes + x] ?? 0) : 0;
        const c = y > 0 && x >= 4 ? (data[row - rowBytes + x - 4] ?? 0) : 0;
        const predictor = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : paeth(a, b, c);
        const value = (raw - predictor) & 255;
        trial[x] = value;
        cost += value < 128 ? value : 256 - value;
      }
      if (cost < best) {
        best = cost;
        bestFilter = filter;
        bestRow = trial.slice();
      }
    }
    filtered[y * (rowBytes + 1)] = bestFilter;
    filtered.set(bestRow, y * (rowBytes + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from(PNG_SIGNATURE),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(filtered, { level: 9 })),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
  return new Uint8Array(png);
}

export function jpegOrientation(bytes: Uint8Array): number {
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0;
    if (marker === 0xda || marker === 0xd9) break;
    const size = ((bytes[at + 2] ?? 0) << 8) | (bytes[at + 3] ?? 0);
    if (marker === 0xe1 && String.fromCharCode(...bytes.subarray(at + 4, at + 10)) === "Exif\0\0") {
      const tiff = at + 10;
      const little = bytes[tiff] === 0x49;
      const read = (o: number, n: number): number => {
        let v = 0;
        for (let i = 0; i < n; i++) v = v * 256 + (bytes[tiff + o + (little ? n - 1 - i : i)] ?? 0);
        return v;
      };
      const ifd = read(4, 4);
      const count = read(ifd, 2);
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (tiff + entry + 12 > at + 2 + size) break;
        if (read(entry, 2) === 0x0112) {
          const value = read(entry + 8, 2);
          return value >= 1 && value <= 8 ? value : 1;
        }
      }
      return 1;
    }
    at += 2 + size;
  }
  return 1;
}

export function orient(image: Raster, orientation: number): Raster {
  if (orientation < 2 || orientation > 8) return image;
  const { width: w, height: h, data } = image;
  const turned = orientation >= 5;
  const width = turned ? h : w;
  const height = turned ? w : h;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sx = x;
      let sy = y;
      if (orientation === 2) sx = w - 1 - x;
      else if (orientation === 3) [sx, sy] = [w - 1 - x, h - 1 - y];
      else if (orientation === 4) sy = h - 1 - y;
      else if (orientation === 5) [sx, sy] = [y, x];
      else if (orientation === 6) [sx, sy] = [y, h - 1 - x];
      else if (orientation === 7) [sx, sy] = [w - 1 - y, h - 1 - x];
      else [sx, sy] = [w - 1 - y, x];
      out.set(data.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4), (y * width + x) * 4);
    }
  }
  return { width, height, data: out };
}

function taps(source: number, target: number, offset: number, scale: number): Array<Array<[number, number]>> {
  const list: Array<Array<[number, number]>> = [];
  const clamp = (i: number) => Math.min(source - 1, Math.max(0, i));
  for (let i = 0; i < target; i++) {
    const tap: Array<[number, number]> = [];
    if (scale <= 1) {
      const start = offset + i / scale;
      const end = offset + (i + 1) / scale;
      for (let j = Math.floor(start); j < Math.ceil(end); j++) {
        const weight = Math.min(end, j + 1) - Math.max(start, j);
        if (weight > 0) tap.push([clamp(j), weight]);
      }
    } else {
      const center = offset + (i + 0.5) / scale - 0.5;
      const j = Math.floor(center);
      const t = center - j;
      tap.push([clamp(j), 1 - t], [clamp(j + 1), t]);
    }
    const total = tap.reduce((sum, [, weight]) => sum + weight, 0) || 1;
    list.push(tap.map(([j, weight]) => [j, weight / total]));
  }
  return list;
}

export function cover(image: Raster, width: number, height: number): Raster {
  const scale = Math.max(width / image.width, height / image.height);
  const left = (image.width - width / scale) / 2;
  const top = (image.height - height / scale) / 2;
  const across = taps(image.width, width, left, scale);
  const down = taps(image.height, height, top, scale);
  const first = Math.min(...down.map((tap) => tap[0]?.[0] ?? 0));
  const last = Math.max(...down.map((tap) => tap[tap.length - 1]?.[0] ?? 0));
  const rows = last - first + 1;
  const mid = new Float32Array(rows * width * 4);
  const src = image.data;
  for (let y = 0; y < rows; y++) {
    const row = (first + y) * image.width;
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [j, weight] of across[x] ?? []) {
        const o = (row + j) * 4;
        const alpha = ((src[o + 3] ?? 0) / 255) * weight;
        r += (src[o] ?? 0) * alpha;
        g += (src[o + 1] ?? 0) * alpha;
        b += (src[o + 2] ?? 0) * alpha;
        a += alpha;
      }
      const o = (y * width + x) * 4;
      mid[o] = r;
      mid[o + 1] = g;
      mid[o + 2] = b;
      mid[o + 3] = a;
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (const [j, weight] of down[y] ?? []) {
        const o = ((j - first) * width + x) * 4;
        r += (mid[o] ?? 0) * weight;
        g += (mid[o + 1] ?? 0) * weight;
        b += (mid[o + 2] ?? 0) * weight;
        a += (mid[o + 3] ?? 0) * weight;
      }
      const o = (y * width + x) * 4;
      const byte = (v: number) => Math.min(255, Math.max(0, Math.round(v)));
      out[o] = a > 0 ? byte(r / a) : 0;
      out[o + 1] = a > 0 ? byte(g / a) : 0;
      out[o + 2] = a > 0 ? byte(b / a) : 0;
      out[o + 3] = byte(a * 255);
    }
  }
  return { width, height, data: out };
}

function fillClear(data: Uint8Array, width: number, height: number): void {
  const source = new Int32Array(width * height).fill(-1);
  const clear: number[] = [];
  for (let i = 0; i < source.length; i++) {
    if ((data[i * 4 + 3] ?? 0) < CLEAR_ALPHA) clear.push(i);
    else source[i] = i;
  }
  const near = (i: number, x: number): number =>
    Math.max(x > 0 ? (source[i - 1] ?? -1) : -1, x < width - 1 ? (source[i + 1] ?? -1) : -1, source[i - width] ?? -1, source[i + width] ?? -1);
  let left = clear;
  while (left.length > 0) {
    const found = left.map((i) => near(i, i % width));
    const next: number[] = [];
    left.forEach((i, n) => {
      const from = found[n] ?? -1;
      if (from < 0) next.push(i);
      else source[i] = from;
    });
    if (next.length === left.length) return;
    left = next;
  }
  for (const i of clear) {
    const alpha = (data[i * 4 + 3] ?? 0) / 255;
    const from = (source[i] ?? i) * 4;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.round((data[i * 4 + c] ?? 0) * alpha + (data[from + c] ?? 0) * (1 - alpha));
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
}

function animatedPng(bytes: Uint8Array): boolean {
  for (let at = 8; at + 8 <= bytes.length; at += 12 + u32(bytes, at)) {
    const name = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (name === "acTL") return true;
    if (name === "IDAT" || name === "IEND") return false;
  }
  return false;
}

export function encodeStill(image: Raster): Encoded {
  const { width, height, data } = image;
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if ((data[i] ?? 0) < CLEAR_ALPHA) clear++;
  if (clear > width * height * MAX_CLEAR_SHARE) return { bytes: encodePng(image), type: "image/png" };
  const flat = data.slice();
  fillClear(flat, width, height);
  return { bytes: new Uint8Array(jpeg.encode({ width, height, data: flat }, JPEG_QUALITY).data), type: "image/jpeg" };
}

export function decode(bytes: Uint8Array, type: string): Raster | null {
  if (type === "image/png") return decodePng(bytes);
  if (type === "image/jpeg") {
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: MAX_PIXELS / 1_000_000 });
    return orient(image, jpegOrientation(bytes));
  }
  return null;
}

export function optimize(kind: ImageKind, bytes: Uint8Array<ArrayBuffer>, type: string): Encoded {
  const size = OUTPUT[kind];
  if (!size || (type === "image/png" && animatedPng(bytes))) return { bytes, type };
  let image: Raster | null;
  try {
    image = decode(bytes, type);
  } catch {
    return { bytes, type };
  }
  if (!image || !image.width || !image.height) return { bytes, type };
  const still = encodeStill(cover(image, size.width, size.height));
  return still.bytes.byteLength < bytes.byteLength ? still : { bytes, type };
}
