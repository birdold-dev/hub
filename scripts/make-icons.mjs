// Genera web/icons/icon-192.png y icon-512.png sin dependencias (codificador PNG mínimo).
// Uso: node scripts/make-icons.mjs
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../web/icons');
mkdirSync(out, { recursive: true });

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];

function icon(S) {
  const px = Buffer.alloc(S * S * 3);
  const bg = hex('#05080c');
  for (let i = 0; i < S * S; i++) px.set(bg, i * 3);
  const rect = (x0, y0, x1, y1, color, r = 0) => {
    for (let y = Math.max(0, y0 | 0); y < Math.min(S, y1); y++)
      for (let x = Math.max(0, x0 | 0); x < Math.min(S, x1); x++) {
        // esquinas superiores redondeadas
        if (r && y < y0 + r) {
          const cx = x < x0 + r ? x0 + r : x > x1 - r ? x1 - r : x;
          if (Math.hypot(x - cx, y - (y0 + r)) > r) continue;
        }
        px.set(color, (y * S + x) * 3);
      }
  };
  // Contenido dentro de la zona segura (80 % central) para que funcione como icono "maskable".
  const base = S * 0.68, bw = S * 0.12, gap = S * 0.05;
  const bars = [[0.22, '#33d1ff'], [0.36, '#b78bff'], [0.28, '#3fe383']];
  const total = bars.length * bw + (bars.length - 1) * gap;
  bars.forEach(([h, c], i) => {
    const x = S / 2 - total / 2 + i * (bw + gap);
    rect(x, base - S * h, x + bw, base, hex(c), bw * 0.3);
  });
  rect(S * 0.27, base + S * 0.03, S * 0.73, base + S * 0.045, hex('#8fa0b3'));

  const raw = Buffer.alloc(S * (S * 3 + 1));
  for (let y = 0; y < S; y++) px.copy(raw, y * (S * 3 + 1) + 1, y * S * 3, (y + 1) * S * 3);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const s of [192, 512]) {
  writeFileSync(path.join(out, `icon-${s}.png`), icon(s));
  console.log(`icons/icon-${s}.png`);
}
