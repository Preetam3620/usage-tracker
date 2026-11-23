import { mkdir, writeFile } from 'node:fs/promises';
import { ICON_SIZES, logoIco, logoPng } from '../icon.mjs';
const dir = new URL('../gui/assets/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('app.ico', dir), logoIco());
for (const size of ICON_SIZES) await writeFile(new URL(`app-${size}.png`, dir), logoPng(size));
console.log('Generated gui/assets/app.ico and PNG assets.');
