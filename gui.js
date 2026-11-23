#!/usr/bin/env node
// Desktop GUI: a local HTTP server (127.0.0.1 only) that reuses Collector and shows the dashboard in a
// separate Edge/Chrome "app" window. Closing the window stops the server and the provider processes.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, mkdir, writeFile, readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Collector } from './providers.js';
import { resolveStateDir, intervalValue, alive, saveJson, runningWorker } from './state.js';

const here = dirname(fileURLToPath(import.meta.url));
let favicon; // Load the same asset used by the native window icon helper.

export function createGuiServer({ getState, page, actions = {} }) {
  let lastSeen = Date.now();
  // The only endpoints that accept POST, each mapping its JSON body to an action.
  const posts = {
    '/api/interval': input => actions.setInterval?.(input.seconds),
    '/api/refresh': () => actions.refresh?.(),
    '/api/theme': input => actions.setTheme?.(input.theme),
  };
  const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
  const server = http.createServer((req, res) => {
    // Reject foreign Host headers (DNS rebinding); only the control endpoints accept POST.
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(host)) { res.writeHead(403).end(); return; }
    const path = new URL(req.url, 'http://x').pathname;
    if (req.method === 'POST' && Object.hasOwn(posts, path)) {
      // Cross-site pages can't read the random port, but also require a same-origin Origin header when one is sent.
      if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) { res.writeHead(403).end(); return; }
      let body = '';
      req.on('data', chunk => { if ((body += chunk).length > 1024) req.destroy(); });
      req.on('end', async () => {
        try { json(res, 200, { ...await posts[path](JSON.parse(body || '{}')), ...getState() }); }
        catch (error) { json(res, 400, { error: error.message }); }
      });
      return;
    }
    if (req.method !== 'GET') { res.writeHead(403).end(); return; }
    if (path === '/api/snapshot') {
      lastSeen = Date.now();
      json(res, 200, { ...getState(), now: new Date().toISOString() });
    } else if (path === '/favicon.ico') {
      favicon ??= readFileSync(join(here, 'gui', 'assets', 'app.ico'));
      res.writeHead(200, { 'content-type': 'image/vnd.microsoft.icon', 'cache-control': 'public, max-age=86400' });
      res.end(favicon);
    } else if (path === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(page());
    } else res.writeHead(404).end();
  });
  return { server, lastSeen: () => lastSeen };
}

const THEMES = ['light', 'dark'];
const readJsonSync = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

function findBrowser(env = process.env) {
  if (env.USAGE_TRACKER_BROWSER) return env.USAGE_TRACKER_BROWSER;
  if (process.platform !== 'win32') return 'google-chrome'; // spawn failure falls back to the default browser
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
  const rel = [['Microsoft', 'Edge', 'Application', 'msedge.exe'], ['Google', 'Chrome', 'Application', 'chrome.exe']];
  for (const r of rel) for (const root of roots) if (existsSync(join(root, ...r))) return join(root, ...r);
  return null;
}

export async function startGui({ stateDir, pageFile = join(here, 'gui', 'index.html'), collector = new Collector(), open = true } = {}) {
  stateDir = resolveStateDir(stateDir);
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const config = readJsonSync(join(stateDir, 'config.json')) || {};
  let interval = intervalValue((process.env.USAGE_TRACKER_INTERVAL || undefined) ?? config.interval ?? 10); // empty env var = unset
  const html = await readFile(pageFile, 'utf8');
  // The GUI theme lives in its own gui.json so `cli.js config` (which rewrites config.json) never drops it.
  let theme = readJsonSync(join(stateDir, 'gui.json'))?.theme;
  if (!THEMES.includes(theme)) theme = null; // null: follow the OS setting
  const state = { snapshot: null, interval, background: false, polling: false };
  let stopped = false, wake = false;

  const poll = async () => {
    // Like `watch`: if a background collector is running, read its snapshot instead of duplicating provider requests.
    const lock = await runningWorker(stateDir);
    if (lock) {
      state.background = true; state.interval = lock.interval || interval;
      state.snapshot = readJsonSync(join(stateDir, 'snapshot.json'));
    } else {
      state.background = false; state.interval = interval;
      state.snapshot = await collector.poll();
    }
  };
  (async () => {
    while (!stopped) {
      const start = Date.now();
      wake = false; state.polling = true;
      try { await poll(); } catch { /* keep the previous snapshot; the next cycle retries */ } finally { state.polling = false; }
      // The deadline is re-read each step so an interval change applies immediately; "refresh now" sets `wake`.
      while (!stopped && !wake && Date.now() < start + state.interval * 1000) await sleep(250);
    }
  })();

  // Same effect as `node cli.js config --interval N`: validates 1-86400 and saves { interval } to config.json atomically.
  const saveInterval = async seconds => {
    const value = intervalValue(seconds);
    await saveJson(stateDir, 'config.json', { interval: value });
    interval = value;
    if (!state.background) state.interval = value; // a background collector keeps its own interval until restarted
    return { saved: true, appliesAfterRestart: state.background };
  };
  const saveTheme = async value => {
    if (!THEMES.includes(value)) throw new Error('Theme must be "light" or "dark".');
    await saveJson(stateDir, 'gui.json', { theme: value });
    theme = value;
    return { theme };
  };
  const actions = {
    setInterval: saveInterval,
    setTheme: saveTheme,
    refresh: () => { if (!state.polling) wake = true; },
  };

  const { server, lastSeen } = createGuiServer({ getState: () => state, page: () => theme ? html.replace(/<html\b[^>]*/, tag => `${tag} data-theme="${theme}"`) : html, actions });
  await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept); });
  const url = `http://127.0.0.1:${server.address().port}/`;

  // One profile per instance: a shared profile would hand a second window to the first browser process and exit at once.
  const profile = join(stateDir, `gui-profile-${process.pid}`);
  let iconHelper;
  const shutdown = async () => {
    if (stopped) return;
    stopped = true;
    iconHelper?.kill();
    collector.close();
    server.close(); server.closeAllConnections?.();
    if (open) await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  };
  if (open) {
    for (const name of await readdir(stateDir).catch(() => [])) {
      const pid = Number(/^gui-profile-(\d+)$/.exec(name)?.[1]);
      if (pid && pid !== process.pid && !alive(pid)) await rm(join(stateDir, name), { recursive: true, force: true }).catch(() => {});
    }
    // A pre-existing 'First Run' marker keeps Edge/Chrome from showing welcome pages in this private profile.
    await mkdir(profile, { recursive: true });
    await writeFile(join(profile, 'First Run'), '', { flag: 'a' });
  }
  const windowClosed = new Promise(accept => {
    if (!open) return;
    const browser = findBrowser();
    const args = [`--app=${url}`, `--user-data-dir=${profile}`, '--window-size=1000,680', '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--disable-sync', '--disable-extensions', '--disable-features=msEdgeSignin,msUndersideSignIn,msEdgeSyncConsent'];
    const fallback = () => {
      // No Chromium browser: open the default browser and exit when the page stops polling.
      const [cmd, a] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
      spawn(cmd, a, { stdio: 'ignore', windowsHide: true, detached: true }).on('error', () => {}).unref();
      const timer = setInterval(() => { if (Date.now() - lastSeen() > 120000) { clearInterval(timer); accept(); } }, 5000);
    };
    if (!browser) { fallback(); return; }
    // A dedicated profile makes this a separate browser process, so its exit means the window was closed.
    const child = spawn(browser, args, { stdio: 'ignore' });
    const helperPath = join(here, 'native', 'WindowIcon.exe');
    if (process.platform === 'win32' && existsSync(helperPath)) {
      iconHelper = spawn(helperPath, [String(process.pid), profile, join(here, 'gui', 'assets', 'app.ico')], { stdio: 'ignore', windowsHide: true });
      iconHelper.on('error', () => {}); // favicon remains the fallback if native setup is unavailable
    }
    child.once('error', fallback);
    if (process.platform !== 'win32') { child.once('exit', () => accept()); return; }
    // On Windows the launched process can exit while the real browser keeps running (observed when started from
    // Explorer), so watch the profile's lock file instead: Chromium holds it until the browser process is gone.
    const lock = join(profile, 'lockfile');
    const started = Date.now();
    let seen = false, exited = false;
    child.once('exit', () => { exited = true; });
    const timer = setInterval(() => {
      const present = existsSync(lock);
      if (present) seen = true;
      if ((seen && !present) || (!seen && exited && Date.now() - started > 20000)) { clearInterval(timer); accept(); }
    }, 500);
  });
  // `closed` resolves once the window is gone and cleanup (provider processes, private profile) is done.
  const closed = windowClosed.then(shutdown);
  return { url, server, shutdown, closed, state };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const { closed, shutdown } = await startGui();
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown().then(() => process.exit(0)));
  await closed;
  process.exit(0);
}
