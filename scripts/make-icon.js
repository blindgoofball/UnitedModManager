// Draws the app icon (a plain placeholder: a white "U" on the app's blue) and writes build/icon.ico
// and build/icon.png. Replace those two files with real artwork any time; nothing else needs to change.
//   node scripts/make-icon.js
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const BLUE = [11, 79, 179];
const WHITE = [255, 255, 255];

/** Is the point (x, y), in a 0..1 square, inside the rounded square? */
function inTile(x, y) {
  const r = 0.2, lo = r, hi = 1 - r;
  const dx = Math.max(lo - x, 0, x - hi), dy = Math.max(lo - y, 0, y - hi);
  return dx * dx + dy * dy <= r * r;
}
/** Is it inside the letter U: two upright bars joined by a half ring at the bottom? */
function inU(x, y) {
  const cx = 0.5, outer = 0.27, inner = 0.13, top = 0.2, midY = 0.58;
  if (y >= top && y <= midY && Math.abs(x - cx) <= outer && Math.abs(x - cx) >= inner) return true;
  const d = Math.hypot(x - cx, y - midY);
  return y > midY && d <= outer && d >= inner;
}

function render(size) {
  const px = Buffer.alloc(size * size * 4);
  const S = 4; // 4x4 samples per pixel, for smooth edges
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let tile = 0, letter = 0;
      for (let sj = 0; sj < S; sj++) {
        for (let si = 0; si < S; si++) {
          const x = (i + (si + 0.5) / S) / size, y = (j + (sj + 0.5) / S) / size;
          if (inTile(x, y)) { tile++; if (inU(x, y)) letter++; }
        }
      }
      const n = S * S, o = (j * size + i) * 4;
      const t = letter / Math.max(tile, 1);
      for (let c = 0; c < 3; c++) px[o + c] = Math.round(BLUE[c] * (1 - t) + WHITE[c] * t);
      px[o + 3] = Math.round((tile / n) * 255);
    }
  }
  return px;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const t = Buffer.from(type, 'ascii'), len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function png(size) {
  const raw = render(size);
  const rows = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { rows[y * (size * 4 + 1)] = 0; raw.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const images = sizes.map((s) => png(s));
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4); // an .ico of PNG images
let offset = 6 + sizes.length * 16;
const dir = sizes.map((s, i) => {
  const e = Buffer.alloc(16);
  e[0] = s === 256 ? 0 : s; e[1] = s === 256 ? 0 : s; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
  e.writeUInt32LE(images[i].length, 8); e.writeUInt32LE(offset, 12);
  offset += images[i].length;
  return e;
});
const out = path.join(__dirname, '..', 'build');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([head, ...dir, ...images]));
fs.writeFileSync(path.join(out, 'icon.png'), png(512));
console.log('Wrote build/icon.ico and build/icon.png');
