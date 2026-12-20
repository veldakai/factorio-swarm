import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodePng, frameHash, isBlack, lumaStats } from '../../src/stream/png.ts';

function crc32(b: Buffer): number {
  let c, crc = ~0;
  for (let i = 0; i < b.length; i++) { c = (crc ^ b[i]) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return ~crc >>> 0;
}
const chunk = (type: string, body: Buffer) => { const h = Buffer.alloc(8); h.writeUInt32BE(body.length, 0); h.write(type, 4, 'latin1'); const t = Buffer.concat([h.subarray(4), body]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(t), 0); return Buffer.concat([h, body, c]); };
/** An RGBA PNG; filter picks the row filter type used for every row (0 none, 1 sub, 2 up). */
function png(w: number, h: number, px: (x: number, y: number) => number[], filter = 0): Buffer {
  const rows: Buffer[] = [];
  const stride = w * 4;
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const row = Buffer.from(Array.from({ length: w }, (_, x) => px(x, y)).flat());
    const f = Buffer.alloc(stride);
    for (let i = 0; i < stride; i++) f[i] = (row[i] - (filter === 1 ? (i >= 4 ? row[i - 4] : 0) : filter === 2 ? prev[i] : 0)) & 255;
    rows.push(Buffer.concat([Buffer.from([filter]), f]));
    row.copy(prev);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test('decodes none, sub and up filtered rows to the same pixels', () => {
  const px = (x: number, y: number) => [x * 40, y * 50, (x + y) * 20, 255];
  for (const f of [0, 1, 2]) {
    const img = decodePng(png(4, 3, px, f));
    assert.equal(img.w, 4); assert.equal(img.h, 3);
    assert.deepEqual(Array.from(img.data.subarray((1 * 4 + 2) * 4, (1 * 4 + 2) * 4 + 4)), px(2, 1));
  }
});

test('black, bright and half-lit pictures', () => {
  assert.equal(isBlack(decodePng(png(8, 8, () => [0, 0, 0, 255]))), true);
  assert.equal(isBlack(decodePng(png(8, 8, () => [0, 0, 0, 0]))), true);
  assert.equal(isBlack(decodePng(png(8, 8, () => [200, 180, 160, 255]))), false);
  const half = lumaStats(decodePng(png(8, 8, (x) => (x < 4 ? [255, 255, 255, 255] : [0, 0, 0, 255]))));
  assert.ok(Math.abs(half.lit - 0.5) < 1e-9);
  assert.ok(Math.abs(half.mean - 127.5) < 1);
});

test('frame hash differs when one pixel differs and not otherwise', () => {
  const a = decodePng(png(8, 8, () => [10, 20, 30, 255]));
  const b = decodePng(png(8, 8, (x, y) => (x === 3 && y === 3 ? [11, 20, 30, 255] : [10, 20, 30, 255])));
  assert.equal(frameHash(a), frameHash(decodePng(png(8, 8, () => [10, 20, 30, 255]))));
  assert.notEqual(frameHash(a), frameHash(b));
});

test('garbage is refused', () => { assert.throws(() => decodePng(Buffer.from('hello world, not a picture at all, no'))); });
