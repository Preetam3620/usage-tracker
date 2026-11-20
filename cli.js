#!/usr/bin/env node
import { readFile, writeFile, mkdir, unlink, link, utimes } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { Collector } from './providers.js';
import { render } from './display.js';
import { resolveStateDir, intervalValue, saveJson, runningWorker, HEARTBEAT_MS } from './state.js';

const script = fileURLToPath(import.meta.url);
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  interval: { type: 'string', short: 'i' }, json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
  'state-dir': { type: 'string' },
} });
const command = positionals[0] || 'watch';
const stateDir = resolveStateDir(values['state-dir']);
const path = name => join(stateDir, name);
const readJson = async name => { try { return JSON.parse(await readFile(path(name), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
const save = (name, data) => saveJson(stateDir, name, data);
const running = () => runningWorker(stateDir);
const help = `Usage: node cli.js [command] [options]

Commands:
  watch                 Live side-by-side dashboard (default); Ctrl+C exits
  once                  Fetch both providers once
  start                 Start a hidden background collector
  status                Show background status and last saved limits
  stop                  Stop the background collector
  config --interval N   Save the default refresh interval

Options:
  -i, --interval N      Refresh seconds (default: 10)
  --json                JSON output for once/status
  --state-dir PATH      Separate configuration/background state directory
  -h, --help            Show help

Environment: USAGE_TRACKER_INTERVAL, USAGE_TRACKER_STATE_DIR, CODEX_BIN, CLAUDE_BIN
`;

async function main() {
  if (values.help) { console.log(help); return; }
  if (positionals.length > 1 || !['watch', 'once', 'start', 'status', 'stop', 'config', '_worker'].includes(command)) throw new Error('Unknown command. Use --help.');
  if (values.json && !['once', 'status'].includes(command)) throw new Error('--json is supported for once and status.');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const config = await readJson('config.json') || {};
  const interval = intervalValue(values.interval ?? (process.env.USAGE_TRACKER_INTERVAL || undefined) ?? config.interval ?? 10);
  if (command === 'config') {
    if (!values.interval) { console.log(JSON.stringify({ interval }, null, 2)); return; }
    await save('config.json', { interval });
    console.log(`Default interval: ${interval}s. Restart an existing background collector to apply.`); return;
  }
  if (command === 'status') {
    const worker = await running();
    const snapshot = await readJson('snapshot.json');
    if (values.json) console.log(JSON.stringify({ running: !!worker, worker, snapshot }, null, 2));
    else { console.log(worker ? `Background collector running (PID ${worker.pid}, ${worker.interval}s).` : 'Background collector stopped.'); console.log(snapshot ? render(snapshot, worker?.interval || snapshot.interval || interval, true) : 'No snapshot yet. Run: node cli.js start'); }
    return;
  }
  if (command === 'stop') {
    const worker = await running();
    if (!worker) { console.log('Background collector is not running.'); return; }
    await save('stop.json', { token: worker.token });
    for (let i = 0; i < 100; i++) { if (!(await running())) { console.log('Background collector stopped.'); return; } await sleep(200); }
    throw new Error('Stop requested; collector is still finishing its request. Check status shortly.');
  }
  if (command === 'start') {
    if (await running()) { console.log('Background collector already running. Use status or stop.'); return; }
    await new Promise((accept, reject) => {
      const child = spawn(process.execPath, [script, '_worker', '--interval', String(interval), '--state-dir', stateDir], {
        detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      const timer = setTimeout(() => { child.disconnect(); child.unref(); reject(new Error('Background startup timed out. Check status.')); }, 10000);
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Background collector exited (${code}).`)); });
      child.once('message', message => {
        clearTimeout(timer); child.disconnect(); child.unref();
        if (message.error) reject(new Error(message.error));
        else { console.log(`Background collector started (PID ${child.pid}), refreshing every ${interval}s.\nView: node cli.js status\nStop: node cli.js stop`); accept(); }
      });
    });
    return;
  }

  const background = command === '_worker';
  let token;
  if (background) {
    token = randomUUID();
    // Write the lock in full under a temp name, then hard-link it into place: readers never see an empty
    // worker.json, and link() fails with EEXIST while another worker holds it (like 'wx').
    const temp = path(`worker.json.${token}.tmp`);
    await writeFile(temp, JSON.stringify({ pid: process.pid, token, interval, startedAt: new Date().toISOString() }), { mode: 0o600 });
    try {
      for (let attempt = 0; ; attempt++) {
        try { await link(temp, path('worker.json')); break; } catch (e) {
          if (e.code !== 'EEXIST') throw e;
          if (attempt || await running()) throw new Error('Background collector already running.');
          // A dead or stale lock: replace it. If two workers race here, the one whose lock gets replaced
          // notices on its next heartbeat and exits, so only one keeps running.
          await unlink(path('worker.json')).catch(e => { if (e.code !== 'ENOENT') throw e; });
        }
      }
    } finally { await unlink(temp).catch(() => {}); }
    process.send?.({ ready: true });
  }
  const collector = new Collector();
  let stopped = false;
  const stop = () => { stopped = true; collector.close(); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  const control = background ? setInterval(async () => {
    try { if ((await readJson('stop.json'))?.token === token) stop(); } catch { /* Retry atomic-file reads on next tick. */ }
  }, 250) : null;
  // Heartbeat: keeps the lock fresh for runningWorker(), and exits if another worker has taken the lock over.
  const heartbeat = background ? setInterval(async () => {
    try {
      if ((await readJson('worker.json'))?.token !== token) { stop(); return; }
      const now = new Date();
      await utimes(path('worker.json'), now, now);
    } catch { /* Retry on the next beat. */ }
  }, HEARTBEAT_MS) : null;
  const tty = !background && command === 'watch' && process.stdout.isTTY;
  if (tty) process.stdout.write('\x1b[?1049h\x1b[?25l');
  try {
    do {
      const start = Date.now();
      let snapshot;
      const worker = command === 'watch' ? await running() : null;
      if (worker) snapshot = await readJson('snapshot.json');
      else snapshot = await collector.poll();
      if (stopped) break;
      // A failed write (e.g. a reader or antivirus briefly holding snapshot.json on Windows) is retried next cycle.
      if (background) await save('snapshot.json', { ...snapshot, interval }).catch(() => {});
      else {
        const output = values.json ? JSON.stringify(snapshot, null, 2) : snapshot ? render(snapshot, worker?.interval || interval, !!worker) : 'Waiting for first background snapshot...';
        if (tty) process.stdout.write('\x1b[H\x1b[2J');
        console.log(output);
      }
      if (command === 'once') { if (Object.values(snapshot.providers).some(p => p.error)) process.exitCode = 1; break; }
      const deadline = Math.max(start + interval * 1000, Date.now());
      while (!stopped && Date.now() < deadline) await sleep(Math.min(250, deadline - Date.now()));
    } while (!stopped);
  } finally {
    clearInterval(control); clearInterval(heartbeat); collector.close();
    if (tty) process.stdout.write('\x1b[?25h\x1b[?1049l');
    if (background && (await readJson('worker.json'))?.token === token) await unlink(path('worker.json'));
  }
}
main().catch(error => {
  if (process.connected) process.send({ error: error.message }); // the worker's parent disconnects after "ready"
  console.error(`Error: ${error.message}`); process.exitCode = 1;
});
