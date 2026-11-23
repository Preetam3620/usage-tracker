import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import { createGuiServer, startGui } from '../gui.js';

const request = (port, method, path, { body, headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, res => {
    const chunks = []; res.on('data', c => chunks.push(c)); res.on('end', () => {
      const raw = Buffer.concat(chunks);
      resolve({ status: res.statusCode, body: raw.toString(), raw, headers: res.headers });
    });
  });
  req.on('error', reject); req.end(body);
});
const get = (port, path, host) => request(port, 'GET', path, { headers: host ? { host } : {} });
const post = (port, path, body, headers = {}) => request(port, 'POST', path, { body: JSON.stringify(body || {}), headers: { 'content-type': 'application/json', ...headers } });

test('GUI server serves the page and snapshot JSON on loopback, and rejects foreign Host headers', async () => {
  const { server } = createGuiServer({ getState: () => ({ snapshot: { providers: {} }, interval: 10, background: false }), page: () => '<html>ok</html>' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  try {
    assert.equal((await get(port, '/')).body, '<html>ok</html>');
    const api = await get(port, '/api/snapshot');
    assert.equal(api.status, 200);
    assert.equal(JSON.parse(api.body).interval, 10);
    assert.ok(JSON.parse(api.body).now);
    assert.equal((await get(port, '/api/snapshot', 'evil.example')).status, 403);
    assert.equal((await get(port, '/nope')).status, 404);
    const icon = await get(port, '/favicon.ico');
    assert.equal(icon.status, 200);
    assert.equal(icon.headers['content-type'], 'image/vnd.microsoft.icon');
    assert.equal(icon.raw.readUInt16LE(2), 1);
    assert.equal(icon.raw.readUInt16LE(4), 10);
    assert.deepEqual((await get(port, '/favicon.ico')).raw, icon.raw);
    assert.equal((await get(port, '/favicon.ico', 'evil.example')).status, 403);
  } finally { server.close(); }
});

test('startGui polls the injected collector and exposes its snapshot; shutdown closes providers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ut-gui-'));
  const pageFile = join(dir, 'index.html');
  await writeFile(pageFile, '<title>t</title>');
  let polls = 0, closes = 0;
  const collector = { poll: async () => ({ checkedAt: 'now', providers: { codex: { fiveHour: null, weekly: null, updatedAt: 'x', error: null }, n: ++polls } }), close: () => { closes++; } };
  const gui = await startGui({ stateDir: dir, pageFile, collector, open: false });
  try {
    await new Promise(r => setTimeout(r, 100));
    const port = new URL(gui.url).port;
    const data = JSON.parse((await get(port, '/api/snapshot')).body);
    assert.equal(data.background, false);
    assert.equal(data.snapshot.providers.codex.fiveHour, null); // "not reported" stays null, never 0
    assert.ok(polls >= 1);
  } finally {
    await gui.shutdown();
    assert.ok(closes >= 1);
    await rm(dir, { recursive: true, force: true });
  }
});

test('interval and refresh controls save config.json like `cli.js config`, validate input, and reject cross-origin posts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ut-gui-'));
  const pageFile = join(dir, 'index.html');
  await writeFile(pageFile, '<title>t</title>');
  let polls = 0;
  const collector = { poll: async () => ({ checkedAt: 'now', providers: { n: ++polls } }), close() {} };
  const gui = await startGui({ stateDir: dir, pageFile, collector, open: false });
  const port = new URL(gui.url).port;
  try {
    await new Promise(r => setTimeout(r, 100));
    const before = polls;
    let res = await post(port, '/api/interval', { seconds: 1800 });
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).interval, 1800);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')), { interval: 1800 });
    assert.equal((await post(port, '/api/interval', { seconds: 0 })).status, 400);
    assert.equal((await post(port, '/api/interval', { seconds: 60 }, { origin: 'http://evil.example' })).status, 403);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'config.json'), 'utf8')), { interval: 1800 });
    assert.equal((await post(port, '/api/refresh')).status, 200);
    await new Promise(r => setTimeout(r, 600));
    assert.ok(polls > before, 'refresh now polls again without waiting for the 30m interval');
  } finally { await gui.shutdown(); await rm(dir, { recursive: true, force: true }); }
});

test('theme toggle saves gui.json (not config.json), validates input, and is applied to the served page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ut-gui-'));
  const pageFile = join(dir, 'index.html');
  await writeFile(pageFile, '<html lang="en"><title>t</title></html>');
  const collector = { poll: async () => ({ checkedAt: 'now', providers: {} }), close() {} };
  let gui = await startGui({ stateDir: dir, pageFile, collector, open: false });
  try {
    let port = new URL(gui.url).port;
    assert.equal((await get(port, '/')).body, '<html lang="en"><title>t</title></html>'); // no saved theme: page follows the OS
    assert.equal((await post(port, '/api/theme', { theme: 'dark' })).status, 200);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'gui.json'), 'utf8')), { theme: 'dark' });
    assert.equal((await post(port, '/api/theme', { theme: 'neon' })).status, 400);
    assert.equal((await post(port, '/api/theme', { theme: 'light' }, { origin: 'http://evil.example' })).status, 403);
    assert.match((await get(port, '/')).body, /<html lang="en" data-theme="dark">/);
    await gui.shutdown();
    gui = await startGui({ stateDir: dir, pageFile, collector, open: false }); // remembered across launches
    port = new URL(gui.url).port;
    assert.match((await get(port, '/')).body, /data-theme="dark"/);
  } finally { await gui.shutdown(); await rm(dir, { recursive: true, force: true }); }
});
