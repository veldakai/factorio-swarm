// Just enough PNG reading to look at what OBS renders (GetSourceScreenshot): 8-bit, non-interlaced, colour type 2 or 6.
// Used to tell a page that drew nothing from one that did (stream check) and to see that two frames differ.
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';

export type Image = { w: number; h: number; channels: 3 | 4; data: Uint8Array };

export function decodePng(buf: Uint8Array): Image {
  const b = Buffer.from(buf);
  if (b.length < 33 || b.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let w = 0, h = 0, channels: 3 | 4 = 4;
  const idat: Buffer[] = [];
  for (let i = 8; i + 8 <= b.length;) {
    const len = b.readUInt32BE(i);
    const type = b.toString('latin1', i + 4, i + 8);
    const body = b.subarray(i + 8, i + 8 + len);
    if (type === 'IHDR') {
      w = body.readUInt32BE(0); h = body.readUInt32BE(4);
      if (body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error('unsupported PNG (need 8-bit RGB or RGBA, not interlaced)');
      channels = body[9] === 2 ? 3 : 4;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * channels;
  const out = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[y * stride + x - channels] : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * stride + x - channels] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += up;
      else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const p = a + up - c, pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      out[y * stride + x] = v & 255;
    }
  }
  return { w, h, channels, data: out };
}

/** The data of a "data:image/png;base64,..." string as PNG bytes. */
export const dataUriBytes = (uri: string): Buffer => Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64');

/** True when the picture has one colour only (a page that drew nothing is transparent, white or black all over): fewer than 1 pixel in 500 differs from the most frequent colour. */
export function isFlat(img: Image): boolean {
  const seen = new Map<number, number>();
  let most = 0;
  for (let o = 0; o < img.data.length; o += img.channels) {
    const alpha = img.channels === 4 ? img.data[o + 3] : 255;
    const k = alpha < 8 ? -1 : ((img.data[o] >> 3) << 10) | ((img.data[o + 1] >> 3) << 5) | (img.data[o + 2] >> 3);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    if (n > most) most = n;
  }
  return img.w * img.h - most < (img.w * img.h) / 500;
}

/** A hash of the pixels: two shots with different hashes show different frames. */
export const frameHash = (img: Image): string => createHash('sha1').update(img.data).digest('hex').slice(0, 12);
