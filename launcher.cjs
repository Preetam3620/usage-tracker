// Entry point of the packaged UsageTracker.exe (Node single-executable application).
// Node 24 SEAs can't run ES modules directly, so the app's own files are embedded as assets,
// extracted to a per-version folder under %LOCALAPPDATA%, and imported unchanged.
const sea = require('node:sea');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'UsageTracker');
const manifest = JSON.parse(sea.getAsset('manifest.json', 'utf8'));
const appDir = path.join(root, 'app-' + manifest.version);
const stateDir = process.env.USAGE_TRACKER_STATE_DIR || path.join(root, 'state');

async function main() {
  fs.mkdirSync(stateDir, { recursive: true });
  // Drop extracted copies from older builds (best effort; one may be in use by another running instance).
  for (const old of fs.readdirSync(root)) {
    if (old.startsWith('app-') && old !== path.basename(appDir)) try { fs.rmSync(path.join(root, old), { recursive: true, force: true }); } catch { /* in use */ }
  }
  for (const name of manifest.files) {
    const target = path.join(appDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, Buffer.from(sea.getRawAsset(name)));
  }
  const { startGui } = await import(pathToFileURL(path.join(appDir, 'gui.js')).href);
  const { closed } = await startGui({ stateDir });
  await closed;
  process.exit(0);
}

// The exe has no console (Windows GUI subsystem), so failures go to a log file.
main().catch(error => {
  try { fs.mkdirSync(root, { recursive: true }); fs.appendFileSync(path.join(root, 'error.log'), `${new Date().toISOString()} ${error.stack || error}\n`); } catch { /* nothing else to do */ }
  process.exit(1);
});
