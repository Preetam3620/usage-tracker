// Draws the app logo (the gauge tile from gui/index.html, light palette) for the
// browser favicon and build-time executable resources. No dependencies.
import { deflateSync } from 'node:zlib';

const NAVY = [0x07, 0x1b, 0x2b], TEAL = [0x16, 0x7d, 0x8d], CYAN = [0xb9, 0xe4, 0xe8], MIST = [0xee, 0xee, 0xee], WHITE = [255, 255, 255];
const C = [24, 25], R = 13; // gauge centre and radius, in the logo's 48-unit space

const len = (x, y) => Math.hypot(x, y);
const roundRect = (x, y, size, r) => { // signed distance to a size×size square at the origin with radius r
  const h = size / 2, qx = Math.abs(x - h) - (h - r), qy = Math.abs(y - h) - (h - r);
  return len(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const arc = (x, y, from, sweep, width) => { // inside a round-capped arc stroke (SVG angles: clockwise from +x)
  const dx = x - C[0], dy = y - C[1];
  const a = ((Math.atan2(dy, dx) * 180 / Math.PI - from) % 360 + 360) % 360;
  if (a <= sweep) return Math.abs(len(dx, dy) - R) <= width / 2;
  const end = deg => [C[0] + R * Math.cos(deg * Math.PI / 180), C[1] + R * Math.sin(deg * Math.PI / 180)];
  return [end(from), end(from + sweep)].some(([ex, ey]) => len(x - ex, y - ey) <= width / 2);
};
const segment = (x, y, [ax, ay], [bx, by], width) => {
  const vx = bx - ax, vy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
  return len(x - ax - t * vx, y - ay - t * vy) <= width / 2;
};
const KNOB = [34.52, 17.36];

// Layers, bottom to top, as [inside(x, y), [r, g, b], alpha]; mirrors the <svg> logo in gui/index.html.
const layers = small => [
  [(x, y) => true, (x, y) => mix(NAVY, TEAL, (x + y) / 96), 1],
  [(x, y) => y < 24, WHITE, (x, y) => 0.22 * (1 - y / 24)],
  ...(small ? [] : [[(x, y) => roundRect(x, y, 48, 12) > -1.5, WHITE, 0.14]]),
  [(x, y) => arc(x, y, 135, 270, 4.5), WHITE, 0.2],
  [(x, y) => arc(x, y, 135, 189, 4.5), CYAN, 1],
  [(x, y) => segment(x, y, C, [29.7, 20.9], 2.6), MIST, 1],
  [(x, y) => len(x - C[0], y - C[1]) <= 3, MIST, 1],
  [(x, y) => len(x - KNOB[0], y - KNOB[1]) <= 4.5, CYAN, 1],
  [(x, y) => len(x - KNOB[0], y - KNOB[1]) <= 2.3, NAVY, 1],
];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/** RGBA pixels (straight alpha) of the logo at size×size, antialiased by supersampling. */
export function renderLogo(size) {
  const n = size <= 32 ? 8 : 4, scale = 48 / size, out = Buffer.alloc(size * size * 4), stack = layers(size < 32);
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0; // premultiplied sums over the samples
    for (let sy = 0; sy < n; sy++) for (let sx = 0; sx < n; sx++) {
      const x = (px + (sx + 0.5) / n) * scale, y = (py + (sy + 0.5) / n) * scale;
      if (roundRect(x, y, 48, 12) > 0) continue;
      let cr = 0, cg = 0, cb = 0, ca = 0;
      for (const [inside, color, alpha] of stack) {
        if (!inside(x, y)) continue;
        const [lr, lg, lb] = typeof color === 'function' ? color(x, y) : color, la = typeof alpha === 'function' ? alpha(x, y) : alpha;
        cr = lr * la + cr * (1 - la); cg = lg * la + cg * (1 - la); cb = lb * la + cb * (1 - la); ca = la + ca * (1 - la);
      }
      r += cr; g += cg; b += cb; a += ca;
    }
    const i = (py * size + px) * 4, k = n * n;
    out[i + 3] = Math.round(a / k * 255);
    if (a) { out[i] = Math.round(r / a); out[i + 1] = Math.round(g / a); out[i + 2] = Math.round(b / a); }
  }
  return out;
}

const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc32 = buf => { let c = ~0; for (const byte of buf) c = CRC[(c ^ byte) & 0xff] ^ (c >>> 8); return ~c >>> 0; };
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length), body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
};

/** PNG file bytes for size×size RGBA pixels. */
export function encodePng(size, rgba) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); // filter 0 per row
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

export const logoPng = size => encodePng(size, renderLogo(size));

// Include native sizes for common Windows display scales; render each from the
// geometry instead of enlarging a tiny favicon for the browser app's taskbar.
export const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
export function logoIco() {
  const images = ICON_SIZES.map(logoPng);
  const directory = Buffer.alloc(6 + images.length * 16);
  directory.writeUInt16LE(1, 2);
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach((image, i) => {
    const entry = 6 + i * 16, size = ICON_SIZES[i];
    directory[entry] = directory[entry + 1] = size === 256 ? 0 : size;
    directory.writeUInt16LE(1, entry + 4);
    directory.writeUInt16LE(32, entry + 6);
    directory.writeUInt32LE(image.length, entry + 8);
    directory.writeUInt32LE(offset, entry + 12);
    offset += image.length;
  });
  return Buffer.concat([directory, ...images]);
}

/** Offsets of a PE file's COFF and optional headers; throws if `pe` isn't a PE image. */
function peHeaders(pe) {
  const peOff = pe.readUInt32LE(0x3c);
  if (pe.toString('latin1', peOff, peOff + 4) !== 'PE\0\0') throw new Error('Not a PE file.');
  const coff = peOff + 4;
  return { sections: pe.readUInt16LE(coff + 2), optSize: pe.readUInt16LE(coff + 16), opt: coff + 20 };
}

/** Marks a PE file as a Windows GUI-subsystem program (no console window), in place. */
export function setGuiSubsystem(pe) {
  pe.writeUInt16LE(2, peHeaders(pe).opt + 68); // Subsystem sits at the same offset in PE32 and PE32+
}
/** True if a PE file is marked as a GUI-subsystem program. */
export const isGuiSubsystem = pe => pe.readUInt16LE(peHeaders(pe).opt + 68) === 2;

/**
 * Replaces every image of every icon group in a PE file (e.g. a copy of node.exe) with the logo, in place: each
 * RT_ICON slot gets a PNG of its own size, and the slot and group sizes are updated. PNG icons are much smaller than
 * the bitmaps they replace, so nothing moves. Returns the sizes written. Throws if the file has no icons or a PNG
 * doesn't fit its slot.
 */
export function replaceExeIcon(pe, png = logoPng) {
  const { sections, optSize, opt } = peHeaders(pe);
  const dirs = opt + (pe.readUInt16LE(opt) === 0x20b ? 112 : 96);
  const toOff = rva => {
    for (let s = 0, h = opt + optSize; s < sections; s++, h += 40) {
      const va = pe.readUInt32LE(h + 12), span = Math.max(pe.readUInt32LE(h + 8), pe.readUInt32LE(h + 16));
      if (rva >= va && rva < va + span) return rva - va + pe.readUInt32LE(h + 20);
    }
    throw new Error(`RVA 0x${rva.toString(16)} is outside every section.`);
  };
  const base = toOff(pe.readUInt32LE(dirs + 2 * 8)); // data directory 2: resources
  const entries = off => Array.from({ length: pe.readUInt16LE(off + 12) + pe.readUInt16LE(off + 14) }, (_, i) => ({
    id: pe.readUInt32LE(off + 16 + i * 8), next: pe.readUInt32LE(off + 20 + i * 8),
  }));
  const leaves = type => { // [{ id, entry (file offset of the data entry), data (file offset), size }]
    const t = entries(base).find(e => e.id === type);
    if (!t) return [];
    return entries(base + (t.next & 0x7fffffff)).flatMap(name => entries(base + (name.next & 0x7fffffff)).map(lang => {
      const entry = base + lang.next;
      return { id: name.id, entry, data: toOff(pe.readUInt32LE(entry)), size: pe.readUInt32LE(entry + 4) };
    }));
  };
  const icons = new Map(leaves(3).map(l => [l.id, l])), groups = leaves(14);
  if (!groups.length) throw new Error('The executable has no icon to replace.');
  const written = [];
  for (const group of groups) {
    for (let i = 0, count = pe.readUInt16LE(group.data + 4); i < count; i++) {
      const e = group.data + 6 + i * 14, icon = icons.get(pe.readUInt16LE(e + 12));
      if (!icon) continue;
      const size = pe[e] || 256, image = png(size);
      if (image.length > icon.size) throw new Error(`The ${size}px icon (${image.length} bytes) doesn't fit its ${icon.size}-byte slot.`);
      image.copy(pe, icon.data); pe.fill(0, icon.data + image.length, icon.data + icon.size);
      pe.writeUInt32LE(image.length, icon.entry + 4);
      pe[e + 1] = pe[e]; pe[e + 2] = 0; pe[e + 3] = 0; pe.writeUInt16LE(1, e + 4); pe.writeUInt16LE(32, e + 6); pe.writeUInt32LE(image.length, e + 8);
      written.push(size);
    }
  }
  return written;
}
