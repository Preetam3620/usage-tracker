import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveJson, alive } from '../state.js';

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
