// Rasterises the app icon (same shapes as public/icons/icon.svg) to PNG
// without any image tooling: shapes are drawn with 4x supersampling.
import fs from 'node:fs';
import zlib from 'node:zlib';

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const INK = hex('#1f2a37'), PAPER = hex('#f6f1e7'), GREY = hex('#9aa3ad'), RED = hex('#c8553d');

function inRRect(x, y, rx, ry, w, h, r) {
  if (x < rx || y < ry || x > rx + w || y > ry + h) return false;
  const cx = Math.min(Math.max(x, rx + r), rx + w - r), cy = Math.min(Math.max(y, ry + r), ry + h - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
function nearSeg(x, y, x1, y1, x2, y2, hw) {
  const dx = x2 - x1, dy = y2 - y1;
  const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
  return (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2 <= hw * hw;
}

// Colour at a point in the 512-unit design space; null = transparent.
function shade(x, y, maskable) {
  if (maskable) { // full-bleed background, artwork shrunk into the safe zone
    const s = 0.72, o = 256 * (1 - s);
    const inner = shade((x - o) / s, (y - o) / s, false);
    return inner || INK;
  }
  let c = inRRect(x, y, 0, 0, 512, 512, 112) ? INK : null;
  if (!c) return null;
  if (inRRect(x, y, 128, 112, 256, 288, 20)) c = PAPER;
  if (inRRect(x, y, 160, 148, 192, 36, 6)) c = INK;
  for (const [yy, w] of [[208, 192], [240, 192], [272, 120]]) if (inRRect(x, y, 160, yy, w, 14, 7)) c = GREY;
  if ((x - 352) ** 2 + (y - 360) ** 2 <= 64 * 64) c = RED;
  if (nearSeg(x, y, 352, 326, 352, 384, 8) || nearSeg(x, y, 328, 362, 352, 386, 8) || nearSeg(x, y, 376, 362, 352, 386, 8)) c = PAPER;
  return c;
}

function render(size, maskable) {
  const SS = 4, raw = Buffer.alloc(size * (size * 4 + 1));
  for (let py = 0; py < size; py++) {
    raw[py * (size * 4 + 1)] = 0;
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const c = shade(((px + (sx + 0.5) / SS) / size) * 512, ((py + (sy + 0.5) / SS) / size) * 512, maskable);
        if (c) { r += c[0]; g += c[1]; b += c[2]; a++; }
      }
      const o = py * (size * 4 + 1) + 1 + px * 4;
      raw[o] = a ? r / a : 0; raw[o + 1] = a ? g / a : 0; raw[o + 2] = a ? b / a : 0; raw[o + 3] = (a / (SS * SS)) * 255;
    }
  }
  return png(size, raw);
}

function png(size, raw) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const out = new URL('../public/icons/', import.meta.url);
fs.writeFileSync(new URL('icon-192.png', out), render(192, false));
fs.writeFileSync(new URL('icon-512.png', out), render(512, false));
fs.writeFileSync(new URL('icon-maskable-512.png', out), render(512, true));
fs.writeFileSync(new URL('apple-touch-icon.png', out), render(180, true));
console.log('icons written');
