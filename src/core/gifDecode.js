'use strict';
/* Décodeur GIF minimal (sans dépendance) : renvoie les images complètes (RGBA) et leurs durées.
   Renvoie null si ce n'est pas un GIF exploitable. */
const MAX_SIDE = 1200, MAX_FRAMES = 120, MAX_PIXELS = 40e6;

function lzw(data, minCode, count) {
  const out = new Uint8Array(count);
  const clear = 1 << minCode, eoi = clear + 1;
  const prefix = new Int32Array(4096), suffix = new Uint8Array(4096), stack = new Uint8Array(4097);
  let size = minCode + 1, mask = (1 << size) - 1, next = eoi + 1, old = -1, first = 0;
  let bits = 0, n = 0, p = 0, op = 0;
  for (let i = 0; i < clear; i++) suffix[i] = i;
  while (op < count) {
    while (n < size) { if (p >= data.length) return out; bits |= data[p++] << n; n += 8; }
    let code = bits & mask; bits >>>= size; n -= size;
    if (code === clear) { size = minCode + 1; mask = (1 << size) - 1; next = eoi + 1; old = -1; continue; }
    if (code === eoi || code > next) break;
    if (old === -1) { out[op++] = suffix[code]; old = code; first = suffix[code]; continue; }
    const inCode = code;
    let sp = 0;
    if (code === next) { stack[sp++] = first; code = old; }
    while (code >= clear + 2) { stack[sp++] = suffix[code]; code = prefix[code]; }
    first = suffix[code];
    stack[sp++] = first;
    while (sp > 0 && op < count) out[op++] = stack[--sp];
    if (next < 4096) {
      prefix[next] = old; suffix[next] = first; next++;
      if ((next & mask) === 0 && next < 4096) { size++; mask = (1 << size) - 1; }
    }
    old = inCode;
  }
  return out;
}

function decodeGif(buf) {
  if (!buf || buf.length < 14 || buf.toString('latin1', 0, 3) !== 'GIF') return null;
  const W = buf.readUInt16LE(6), H = buf.readUInt16LE(8);
  if (!W || !H || W > MAX_SIDE || H > MAX_SIDE) return null;
  let p = 13;
  const table = (flags) => { const len = 3 << ((flags & 7) + 1); const t = buf.subarray(p, p + len); p += len; return t; };
  const global = buf[10] & 0x80 ? table(buf[10]) : null;
  const skip = () => { while (p < buf.length && buf[p]) p += buf[p] + 1; p++; };
  const screen = new Uint8ClampedArray(W * H * 4);
  const frames = [];
  let delay = 100, transparent = -1, disposal = 0, total = 0;
  while (p < buf.length && frames.length < MAX_FRAMES && total < MAX_PIXELS) {
    const block = buf[p++];
    if (block === 0x21) {
      const label = buf[p++];
      if (label === 0xf9 && buf[p] >= 4) {
        const f = buf[p + 1];
        disposal = (f >> 2) & 7;
        const d = buf.readUInt16LE(p + 2) * 10;
        delay = d < 20 ? 100 : d; // comme les navigateurs
        transparent = f & 1 ? buf[p + 4] : -1;
      }
      skip();
    } else if (block === 0x2c) {
      if (p + 9 > buf.length) break;
      const x = buf.readUInt16LE(p), y = buf.readUInt16LE(p + 2), w = buf.readUInt16LE(p + 4), h = buf.readUInt16LE(p + 6), f = buf[p + 8];
      p += 9;
      const pal = f & 0x80 ? table(f) : global;
      const minCode = buf[p++];
      const chunks = [];
      while (p < buf.length && buf[p]) { chunks.push(buf.subarray(p + 1, p + 1 + buf[p])); p += buf[p] + 1; }
      p++;
      if (!pal || !w || !h || w > MAX_SIDE || h > MAX_SIDE || minCode < 2 || minCode > 8) break;
      const idx = lzw(Buffer.concat(chunks), minCode, w * h);
      const before = disposal === 3 ? screen.slice() : null;
      const rows = [];
      if (f & 0x40) [[0, 8], [4, 8], [2, 4], [1, 2]].forEach(([s, st]) => { for (let r = s; r < h; r += st) rows.push(r); });
      else for (let r = 0; r < h; r++) rows.push(r);
      for (let i = 0; i < h; i++) {
        const dy = y + rows[i];
        if (dy >= H) continue;
        for (let j = 0; j < w && x + j < W; j++) {
          const c = idx[i * w + j];
          if (c === transparent) continue;
          const o = (dy * W + x + j) * 4;
          screen[o] = pal[c * 3]; screen[o + 1] = pal[c * 3 + 1]; screen[o + 2] = pal[c * 3 + 2]; screen[o + 3] = 255;
        }
      }
      frames.push({ data: screen.slice(), delay });
      total += W * H;
      if (disposal === 2) for (let r = y; r < Math.min(H, y + h); r++) screen.fill(0, (r * W + x) * 4, (r * W + Math.min(W, x + w)) * 4);
      else if (before) screen.set(before);
      delay = 100; transparent = -1; disposal = 0;
    } else break;
  }
  return frames.length ? { width: W, height: H, frames } : null;
}

module.exports = { decodeGif };
