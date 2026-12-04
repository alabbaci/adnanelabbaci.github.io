/* Minimal PNG reader for the tests (8-bit RGB or RGBA, not interlaced). Returns RGBA pixels. */
import { inflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

export function readPng(path) {
  const b = readFileSync(path);
  let p = 8, w = 0, h = 0, type = 0;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), name = b.toString('latin1', p + 4, p + 8);
    if (name === 'IHDR') {
      w = b.readUInt32BE(p + 8); h = b.readUInt32BE(p + 12); type = b[p + 17];
      if (b[p + 16] !== 8 || (type !== 2 && type !== 6) || b[p + 20] !== 0) throw new Error('unsupported PNG: ' + path);
    } else if (name === 'IDAT') idat.push(b.subarray(p + 8, p + 8 + len));
    p += 12 + len;
  }
  const bpp = type === 2 ? 3 : 4, row = w * bpp, raw = inflateSync(Buffer.concat(idat));
  const out = new Uint8Array(w * h * 4), cur = new Uint8Array(row);
  let prev = new Uint8Array(row);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], s = y * (row + 1) + 1;
    for (let x = 0; x < row; x++) {
      const a = x >= bpp ? cur[x - bpp] : 0, u = prev[x], c = x >= bpp ? prev[x - bpp] : 0;
      let v = raw[s + x];
      if (f === 1) v += a; else if (f === 2) v += u; else if (f === 3) v += (a + u) >> 1;
      else if (f === 4) { const q = a + u - c, pa = Math.abs(q - a), pb = Math.abs(q - u), pc = Math.abs(q - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
      cur[x] = v;
    }
    for (let x = 0, o = y * w * 4; x < w; x++, o += 4) {
      out[o] = cur[x * bpp]; out[o + 1] = cur[x * bpp + 1]; out[o + 2] = cur[x * bpp + 2]; out[o + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    prev.set(cur);
  }
  return { width: w, height: h, data: out };
}
