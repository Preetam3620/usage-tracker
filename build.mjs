// Builds dist/UsageTracker.exe: a copy of node.exe with the app embedded (Node single-executable application).
// Run: node build.mjs   (build-time only: downloads the `postject` tool via npx; the app itself has no dependencies)
import { copyFile, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import './scripts/generate-icons.mjs';
import { replaceExeIcon, setGuiSubsystem, isGuiSubsystem } from './icon.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const dist = join(root, 'dist');
const work = join(dist, '.build');
const exe = join(dist, 'UsageTracker.exe');
const files = ['package.json', 'providers.js', 'state.js', 'gui.js', 'gui/index.html', 'gui/assets/app.ico', 'native/WindowIcon.exe'];
const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

await rm(work, { recursive: true, force: true });
await mkdir(work, { recursive: true });
const assets = { 'manifest.json': join(work, 'manifest.json') };
const helper = join(work, 'WindowIcon.exe');
execFileSync(join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  ['/nologo', '/target:winexe', '/optimize+', `/out:${helper}`, '/reference:System.Management.dll', join(root, 'native', 'WindowIcon.cs')], { stdio: 'inherit' });
await writeFile(assets['manifest.json'], JSON.stringify({ version: `${version}-${Date.now().toString(36)}`, files }));
for (const f of files) assets[f] = f === 'native/WindowIcon.exe' ? helper : join(root, f);
await writeFile(join(work, 'sea-config.json'), JSON.stringify({ main: join(root, 'launcher.cjs'), output: join(work, 'app.blob'), disableExperimentalSEAWarning: true, assets }));

execFileSync(process.execPath, ['--experimental-sea-config', join(work, 'sea-config.json')], { stdio: 'inherit' });
await copyFile(process.execPath, exe);
// Before postject: swap node.exe's icon for the app logo, and mark the exe as a GUI-subsystem program so launching
// it doesn't open a console window. Doing the latter after postject failed with EBUSY: antivirus scans the freshly
// injected exe and locks it against writes.
const image = await readFile(exe);
console.log(`Icon: ${replaceExeIcon(image).join(', ')}px`);
setGuiSubsystem(image);
await writeFile(exe, image);
// npx is a .cmd shim on Windows, so it runs through a shell as one command string (all parts are constant or build paths).
execSync(`npx --yes postject "${exe}" NODE_SEA_BLOB "${join(work, 'app.blob')}" --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2`, { stdio: 'inherit' });
if (!isGuiSubsystem(await readFile(exe))) throw new Error('postject reset the PE subsystem; the exe would open a console window.');
await rm(work, { recursive: true, force: true });
console.log(`Built ${exe}`);
