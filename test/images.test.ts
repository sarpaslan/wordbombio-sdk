import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import jpeg from "jpeg-js";
import { WordBombError } from "../src/errors.js";
import { Http } from "../src/http.js";
import { cover, decodePng, encodePng, jpegOrientation, optimize, orient, type Raster } from "../src/images.js";
import { ImageSlot } from "../src/media.js";
import { fakeSession } from "./fakes.js";

function chunk(name: string, body: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length, 0);
  head.write(name, 4, "latin1");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(body, crc32(head.subarray(4))), 0);
  return Buffer.concat([head, body, tail]);
}

function png(width: number, height: number, depth: number, color: number, scanlines: number[], extra: Array<[string, number[]]> = [], interlace = 0): Uint8Array<ArrayBuffer> {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = color;
  ihdr[12] = interlace;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      ...extra.map(([name, body]) => chunk(name, new Uint8Array(body))),
      chunk("IDAT", deflateSync(Buffer.from(scanlines))),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}

function raster(width: number, height: number, pixel: (x: number, y: number) => [number, number, number, number]): Raster {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return { width, height, data };
}

function pixel(image: Raster, x: number, y: number): number[] {
  const o = (y * image.width + x) * 4;
  return [...image.data.subarray(o, o + 4)];
}

function noisy(x: number, y: number): [number, number, number] {
  let h = Math.imul(Math.imul(x, 73856093) ^ Math.imul(y, 19349663), 2654435761);
  h ^= h >>> 15;
  const n = (Math.imul(h, 2246822519) >>> 24) & 63;
  return [(x * 255) / 511, (y * 255) / 511, 128 + n];
}

function jpegOf(image: Raster, quality: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(jpeg.encode({ width: image.width, height: image.height, data: image.data }, quality).data);
}

function sizeOf(bytes: Uint8Array, type: string): [number, number] {
  const image = type === "image/png" ? decodePng(bytes) : jpeg.decode(bytes, { useTArray: true });
  return [image.width, image.height];
}

function close(actual: number[], expected: number[], tolerance: number): void {
  for (let i = 0; i < expected.length; i++) assert.ok(Math.abs((actual[i] ?? 0) - (expected[i] ?? 0)) <= tolerance, `${actual} vs ${expected}`);
}

describe("png codec", () => {
  it("reads back what it writes", () => {
    const image = raster(37, 19, (x, y) => [x * 6, y * 13, (x * y) & 255, (x + y) * 4]);
    assert.deepEqual(decodePng(encodePng(image)), image);
  });

  it("reads palettes with transparency at 2 bits", () => {
    const bytes = png(3, 1, 2, 3, [0, 0b00011000], [
      ["PLTE", [255, 0, 0, 0, 255, 0, 0, 0, 255]],
      ["tRNS", [255, 0]],
    ]);
    const image = decodePng(bytes);
    assert.deepEqual([pixel(image, 0, 0), pixel(image, 1, 0), pixel(image, 2, 0)], [[255, 0, 0, 255], [0, 255, 0, 0], [0, 0, 255, 255]]);
  });

  it("reads 16-bit gray with a transparent key", () => {
    const image = decodePng(png(2, 1, 16, 0, [0, 0x12, 0x34, 0xff, 0x00], [["tRNS", [0x12, 0x34]]]));
    assert.deepEqual([pixel(image, 0, 0), pixel(image, 1, 0)], [[0x12, 0x12, 0x12, 0], [255, 255, 255, 255]]);
  });

  it("reads interlaced images", () => {
    const value = (x: number, y: number) => [x * 20, y * 20, 7];
    const passes = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
    const lines: number[] = [];
    for (const [x0, y0, dx, dy] of passes) {
      for (let y = y0; y < 9; y += dy) {
        if (x0 >= 9) break;
        lines.push(0);
        for (let x = x0; x < 9; x += dx) lines.push(...value(x, y));
      }
    }
    const image = decodePng(png(9, 9, 8, 2, lines, [], 1));
    for (let y = 0; y < 9; y++) for (let x = 0; x < 9; x++) assert.deepEqual(pixel(image, x, y), [...value(x, y), 255]);
  });

  it("refuses broken files", () => {
    const bytes = png(4, 4, 8, 6, [0, 1, 2]);
    assert.throws(() => decodePng(bytes));
  });
});

describe("jpeg orientation", () => {
  it("reads the exif orientation", () => {
    const base = jpegOf(raster(4, 2, () => [0, 0, 0, 255]), 90);
    const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0];
    const body = [...Buffer.from("Exif\0\0", "latin1"), ...tiff];
    const app1 = [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const bytes = new Uint8Array([...base.subarray(0, 2), ...app1, ...base.subarray(2)]);
    assert.equal(jpegOrientation(bytes), 6);
    assert.equal(jpegOrientation(base), 1);
  });

  it("turns pixels the way the tag says", () => {
    const image = raster(2, 1, (x) => (x ? [0, 0, 255, 255] : [255, 0, 0, 255]));
    const right = orient(image, 6);
    assert.deepEqual([right.width, right.height], [1, 2]);
    assert.deepEqual([pixel(right, 0, 0), pixel(right, 0, 1)], [[255, 0, 0, 255], [0, 0, 255, 255]]);
    const left = orient(image, 8);
    assert.deepEqual([pixel(left, 0, 0), pixel(left, 0, 1)], [[0, 0, 255, 255], [255, 0, 0, 255]]);
    assert.deepEqual(pixel(orient(image, 2), 0, 0), [0, 0, 255, 255]);
  });
});

describe("cover", () => {
  it("crops the middle to fill the frame", () => {
    const image = raster(300, 100, (x) => (x < 100 ? [255, 0, 0, 255] : x < 200 ? [0, 255, 0, 255] : [0, 0, 255, 255]));
    const out = cover(image, 256, 256);
    assert.deepEqual([out.width, out.height], [256, 256]);
    for (const [x, y] of [[4, 0], [128, 128], [251, 255]] as const) assert.deepEqual(pixel(out, x, y), [0, 255, 0, 255]);
  });

  it("does not darken see-through edges", () => {
    const image = raster(512, 512, (x) => (x < 256 ? [255, 255, 255, 255] : [0, 0, 0, 0]));
    const out = cover(image, 255, 255);
    const edge = pixel(out, 127, 100);
    assert.deepEqual(edge.slice(0, 3), [255, 255, 255]);
    assert.ok((edge[3] ?? 0) > 0 && (edge[3] ?? 0) < 255);
  });
});

describe("optimize", () => {
  const photo = raster(512, 512, (x, y) => [...noisy(x, y), 255]);
  const logo = raster(512, 512, (x, y) => ((x - 256) ** 2 + (y - 256) ** 2 < 200 ** 2 ? [...noisy(x, y), 255] : [0, 0, 0, 0]));

  it("saves an opaque avatar as a 256 px jpeg", () => {
    const original = encodePng(photo);
    const out = optimize("avatar", original, "image/png");
    assert.equal(out.type, "image/jpeg");
    assert.deepEqual(sizeOf(out.bytes, out.type), [256, 256]);
    assert.ok(out.bytes.byteLength < original.byteLength / 4);
  });

  it("keeps a see-through avatar as a 256 px png", () => {
    const original = encodePng(logo);
    const out = optimize("avatar", original, "image/png");
    assert.equal(out.type, "image/png");
    const image = decodePng(out.bytes);
    assert.deepEqual([image.width, image.height], [256, 256]);
    assert.equal(pixel(image, 0, 0)[3], 0);
    assert.equal(pixel(image, 128, 128)[3], 255);
    assert.ok(out.bytes.byteLength < original.byteLength);
  });

  it("saves a jpeg when only a sliver is see-through, without turning it black", () => {
    const red = (x: number, y: number): [number, number, number, number] => [180 + (noisy(x, y)[0] >> 3), 30 + (noisy(x, y)[1] >> 3), 30 + (noisy(x, y)[2] >> 3), 255];
    const sliver = raster(512, 512, (x, y) => (x < 4 ? [0, 0, 0, 0] : red(x, y)));
    const icon = raster(512, 512, (x, y) => {
      const dx = Math.max(60 - x, x - 451, 0);
      const dy = Math.max(60 - y, y - 451, 0);
      return dx * dx + dy * dy > 60 * 60 ? [0, 0, 0, 0] : red(x, y);
    });
    const hole = raster(512, 512, (x, y) => ((x - 256) ** 2 + (y - 256) ** 2 < 36 * 36 ? [0, 0, 0, 0] : red(x, y)));
    for (const image of [sliver, icon, hole]) {
      const out = optimize("avatar", encodePng(image), "image/png");
      assert.equal(out.type, "image/jpeg");
      const saved = jpeg.decode(out.bytes, { useTArray: true, formatAsRGBA: true });
      for (const [x, y] of [[0, 0], [255, 0], [0, 128], [128, 128], [255, 255]] as const) close(pixel(saved, x, y), [196, 46, 46], 30);
    }
  });

  it("uploads an animated png as it is", () => {
    const still = encodePng(photo);
    const body = Buffer.alloc(20);
    body.writeUInt32BE(8, 0);
    body.write("acTL", 4, "latin1");
    body.writeUInt32BE(2, 8);
    const animated = new Uint8Array([...still.subarray(0, 33), ...body, ...still.subarray(33)]);
    assert.ok(optimize("avatar", animated, "image/png").bytes === animated);
  });

  it("crops a banner to 1280 by 480", () => {
    const wide = raster(1600, 900, (x, y) => [x & 255, y & 255, (x ^ y) & 255, 255]);
    const out = optimize("banner", jpegOf(wide, 95), "image/jpeg");
    assert.equal(out.type, "image/jpeg");
    assert.deepEqual(sizeOf(out.bytes, out.type), [1280, 480]);
  });

  it("applies the exif orientation before cropping", () => {
    const tall = raster(1600, 800, (x, y) => {
      const n = noisy(x, y)[2] - 128;
      return x < 800 ? [255 - n, n, n, 255] : [n, n, 255 - n, 255];
    });
    const base = jpegOf(tall, 95);
    const tiff = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const body = [...Buffer.from("Exif\0\0", "latin1"), ...tiff];
    const bytes = new Uint8Array([...base.subarray(0, 2), 0xff, 0xe1, 0, body.length + 2, ...body, ...base.subarray(2)]);
    const out = optimize("banner", bytes, "image/jpeg");
    const image = jpeg.decode(out.bytes, { useTArray: true, formatAsRGBA: true });
    assert.deepEqual([image.width, image.height], [1280, 480]);
    close(pixel(image, 640, 0), [230, 30, 30], 60);
    close(pixel(image, 640, 479), [30, 30, 230], 60);
  });

  it("keeps an original that is already small enough", () => {
    const small = jpegOf(raster(256, 256, (x, y) => [...noisy(x * 2, y * 2), 255]), 20);
    const out = optimize("avatar", small, "image/jpeg");
    assert.equal(out.bytes, small);
    assert.equal(out.type, "image/jpeg");
    const tiny = encodePng(raster(64, 32, () => [10, 20, 30, 255]));
    assert.equal(optimize("banner", tiny, "image/png").bytes, tiny);
  });

  it("uploads backgrounds, webp and unreadable files as they are", () => {
    const original = encodePng(photo);
    assert.equal(optimize("background", original, "image/png").bytes, original);
    const webp = new Uint8Array([...Buffer.from("RIFF\0\0\0\0WEBPVP8X", "latin1"), 10, 0, 0, 0, 0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    assert.equal(optimize("avatar", webp, "image/webp").bytes, webp);
    const broken = png(4, 4, 8, 6, [0, 1, 2]);
    assert.deepEqual(optimize("avatar", broken, "image/png"), { bytes: broken, type: "image/png" });
    const junk = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
    assert.equal(optimize("banner", junk, "image/jpeg").bytes, junk);
  });
});

describe("ImageSlot.upload", () => {
  it("asks for, sends and confirms the optimized image", async (t) => {
    const calls: Array<{ url: string; type: string; body: unknown }> = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      calls.push({ url: String(url), type: headers.get("Content-Type") ?? "", body: init.body });
      if (String(url).endsWith("/upload-url")) return Response.json({ url: "https://r2.test/put", publicUrl: "https://wcdn.wordbomb.io/a/x.jpg" });
      return Response.json({ success: true });
    });
    const slot = new ImageSlot(new Http(fakeSession()), "avatar");
    const url = await slot.upload(encodePng(raster(512, 512, (x, y) => [...noisy(x, y), 255])));
    assert.equal(url, "https://wcdn.wordbomb.io/a/x.jpg");
    assert.equal(calls.length, 3);
    assert.deepEqual(JSON.parse(String(calls[0]?.body)), { contentType: "image/jpeg" });
    assert.equal(calls[1]?.url, "https://r2.test/put");
    assert.equal(calls[1]?.type, "image/jpeg");
    const put = calls[1]?.body;
    assert.ok(put instanceof Uint8Array);
    assert.deepEqual(sizeOf(put, "image/jpeg"), [256, 256]);
    assert.deepEqual(JSON.parse(String(calls[2]?.body)), { url: "https://wcdn.wordbomb.io/a/x.jpg" });
  });

  it("keeps the same errors", async () => {
    const slot = new ImageSlot(new Http(fakeSession()), "banner");
    const invalid = (pattern: RegExp) => (e: unknown) => e instanceof WordBombError && e.code === "INVALID" && pattern.test(e.message);
    await assert.rejects(slot.upload("logo.gif"), invalid(/must be \.png, \.jpg or \.webp/));
    await assert.rejects(slot.upload(new Uint8Array([1, 2, 3])), invalid(/must be png, jpeg or webp/));
    const big = new Uint8Array(3 * 1024 * 1024);
    big.set([0xff, 0xd8, 0xff]);
    await assert.rejects(slot.upload(big), invalid(/under 2 MB/));
  });
});
