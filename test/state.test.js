import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveJson, alive, runningWorker, LOCK_STALE_MS } from '../state.js';

test('overlapping saveJson calls to one file all succeed and the last one wins', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ut-state-'));
  try {
    await Promise.all(Array.from({ length: 20 }, (_, i) => saveJson(dir, 'gui.json', { n: i })));
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'gui.json'), 'utf8')), { n: 19 });
    assert.deepEqual(await readdir(dir), ['gui.json']); // no temp files left behind
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('alive is false for missing or invalid PIDs instead of treating them as running', () => {
  assert.equal(alive(process.pid), true);
  for (const pid of [undefined, null, 'abc', '123', 0, -1, 1.5]) assert.equal(alive(pid), false, `pid ${pid}`);
});

test('runningWorker accepts only a live PID with a fresh heartbeat', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ut-state-'));
  const file = join(dir, 'worker.json');
  try {
    assert.equal(await runningWorker(dir), null); // no lock
    await writeFile(file, JSON.stringify({ pid: process.pid, token: 't' }));
    assert.equal((await runningWorker(dir)).token, 't');
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000);
    await utimes(file, old, old); // killed worker whose PID was reused: heartbeat stopped
    assert.equal(await runningWorker(dir), null);
    await writeFile(file, JSON.stringify({ pid: 'abc' }));
    assert.equal(await runningWorker(dir), null);
    await writeFile(file, '');
    assert.equal(await runningWorker(dir), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
