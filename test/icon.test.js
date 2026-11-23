import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { renderLogo, encodePng, replaceExeIcon, logoIco, ICON_SIZES } from '../icon.mjs';

test('favicon contains independent full-resolution RGBA images for Windows display scales', () => {
  const ico = logoIco();
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), ICON_SIZES.length);
  let end = 6 + ICON_SIZES.length * 16;
  for (let i = 0; i < ICON_SIZES.length; i++) {
    const e = 6 + i * 16, size = ICON_SIZES[i];
    assert.equal(ico[e] || 256, size);
    assert.equal(ico[e + 1] || 256, size);
    assert.equal(ico.readUInt16LE(e + 6), 32);
    assert.equal(ico.readUInt32LE(e + 12), end);
    const image = ico.subarray(end, end + ico.readUInt32LE(e + 8));
    assert.equal(image.readUInt32BE(16), size);
    assert.equal(image.readUInt32BE(20), size);
    const idat = image.indexOf('IDAT');
    const raw = inflateSync(image.subarray(idat + 4, idat + 4 + image.readUInt32BE(idat - 4)));
    assert.equal(raw.length, size * (size * 4 + 1));
    end += image.length;
  }
  assert.equal(end, ico.length);
});

test('logo renders with transparent rounded corners and an opaque tile, and encodes as a valid RGBA PNG', () => {
  const px = renderLogo(32), alpha = (x, y) => px[(y * 32 + x) * 4 + 3];
  assert.equal(alpha(0, 0), 0);
  assert.equal(alpha(16, 30), 255);
  const png = encodePng(32, px);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.toString('ascii', 12, 16), 'IHDR');
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(png[25], 6); // colour type RGBA
  const idat = png.indexOf('IDAT');
  assert.equal(inflateSync(png.subarray(idat + 4, idat + 4 + png.readUInt32BE(idat - 4))).length, 32 * (32 * 4 + 1));
});

test('replaceExeIcon rewrites every icon image of a real PE in place', { skip: process.platform !== 'win32' && 'needs a Windows node.exe' }, () => {
  const pe = readFileSync(process.execPath), before = pe.length;
  const tiny = size => Buffer.concat([Buffer.from('PNGTEST'), Buffer.from([size & 0xff])]); // cheap stand-in image
  const sizes = replaceExeIcon(pe, tiny);
  assert.ok(sizes.includes(256) && sizes.includes(16), `sizes: ${sizes}`);
  assert.equal(pe.length, before);
  for (const size of sizes) assert.ok(pe.includes(tiny(size)));
  assert.throws(() => replaceExeIcon(Buffer.from('MZ' + '\0'.repeat(200))), /Not a PE/);
});
