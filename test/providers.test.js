import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { CodexProvider, ClaudeProvider, CLAUDE_TIMEOUT_MS, Collector, normalizeCodex, normalizeClaudeUsageText, parseUsageReset } from '../providers.js';
import { render } from '../display.js';

const codex = { rateLimits: { primary: { usedPercent: 35, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 72, windowDurationMins: 10080, resetsAt: 1800600000 } } };
test('Codex maps windows by duration, uses the codex bucket, and does not mislabel other quotas', () => {
  assert.equal(normalizeCodex(codex).fiveHour.remainingPercent, 65);
  assert.equal(normalizeCodex(codex).weekly.usedPercent, 72);
  assert.equal(normalizeCodex({ ...codex, rateLimitsByLimitId: { codex: { primary: { usedPercent: 12, windowDurationMins: 15 } } } }).fiveHour, null);
  assert.equal(normalizeCodex({ rateLimits: { secondary: codex.rateLimits.primary } }).fiveHour.usedPercent, 35);
});
const usageText = `You are currently using your subscription to power your Claude Code usage

Current session: 2% used · resets Nov 16, 4:19pm (America/Los_Angeles)
Current week (all models): 67% used · resets Nov 17, 5:59am (America/Los_Angeles)
Current week (Fable): 100% used · resets Nov 17, 5:59am (America/Los_Angeles)

What's contributing to your usage?
`;
const now = new Date('2026-11-16T22:00:00Z');
test('Claude /usage text maps windows, converts zoned reset times, and ignores model-specific weeks', () => {
  const data = normalizeClaudeUsageText(usageText, now);
  assert.equal(data.fiveHour.usedPercent, 2);
  assert.equal(data.fiveHour.remainingPercent, 98);
  assert.equal(data.fiveHour.resetsAt, '2026-11-17T00:19:00.000Z'); // 4:19pm PST = UTC-8
  assert.equal(data.weekly.usedPercent, 67);
  assert.equal(data.weekly.resetsAt, '2026-11-17T13:59:00.000Z');
});
test('Claude /usage text tolerates extra elapsed-time segments before the reset', () => {
  const data = normalizeClaudeUsageText('Current session: 38% used · 4h 21m of 5h · resets Nov 16, 4:19pm (America/Los_Angeles)\nCurrent week (all models): 20% used · day 4 of 7 · resets Nov 17, 6am (America/Los_Angeles)', now);
  assert.equal(data.fiveHour.usedPercent, 38);
  assert.equal(data.fiveHour.resetsAt, '2026-11-17T00:19:00.000Z');
  assert.equal(data.weekly.usedPercent, 20);
  assert.equal(data.weekly.resetsAt, '2026-11-17T14:00:00.000Z');
});
test('Claude /usage text keeps absent windows null, handles DST and year rollover, and rejects unknown output', () => {
  const only = normalizeClaudeUsageText('Current session: 0% used', now);
  assert.equal(only.fiveHour.remainingPercent, 100);
  assert.equal(only.fiveHour.resetsAt, null);
  assert.equal(only.weekly, null);
  assert.equal(parseUsageReset('Jul 4, 9:00am', 'America/Los_Angeles', new Date('2026-07-01T00:00:00Z')), '2026-07-04T16:00:00.000Z'); // PDT = UTC-7
  assert.equal(parseUsageReset('Jan 2, 12:30am', 'UTC', new Date('2026-12-30T00:00:00Z')), '2027-01-02T00:30:00.000Z');
  assert.equal(parseUsageReset('1am', 'UTC', new Date('2026-11-16T22:00:00Z')), '2026-11-17T01:00:00.000Z');
  assert.equal(parseUsageReset('soon', 'UTC', now), null);
  assert.throws(() => normalizeClaudeUsageText('Usage is only available for subscription plans.'));
});
test('collector isolates provider errors, preserves stale readings, and backs off', async () => {
  let fail = false, calls = 0;
  const collector = new Collector({ codex: { read: async () => normalizeCodex(codex), close() {} }, claude: { async read() { calls++; if (fail) { const error = new Error('rate limited'); error.retryAfter = 120; throw error; } return normalizeClaudeUsageText('Current session: 45% used'); }, close() {} } });
  await collector.poll(); fail = true;
  const result = await collector.poll();
  assert.equal(result.providers.claude.fiveHour.usedPercent, 45);
  assert.equal(result.providers.claude.error, 'rate limited');
  assert.equal(result.providers.codex.error, null);
  assert.ok(Date.parse(result.providers.claude.retryAt) > Date.now() + 110000);
  await collector.poll(); assert.equal(calls, 2);
});
test('Codex handshake and repeated reads reuse one process', async () => {
  const methods = []; let starts = 0, killed = false;
  const provider = new CodexProvider(() => {
    starts++;
    const child = new EventEmitter(); child.stdout = new PassThrough();
    child.kill = () => { killed = true; child.stdout.end(); };
    child.stdin = new Writable({ write(buffer, encoding, callback) {
      const message = JSON.parse(buffer.toString()); methods.push(message.method);
      if (message.id) queueMicrotask(() => child.stdout.write(JSON.stringify({ id: message.id, result: message.method === 'initialize' ? {} : codex }) + '\n'));
      callback();
    } }); return child;
  });
  try {
    assert.equal((await provider.read()).weekly.usedPercent, 72);
    await provider.read();
    assert.equal(starts, 1);
    assert.deepEqual(methods, ['initialize', 'initialized', 'account/rateLimits/read', 'account/rateLimits/read']);
  } finally { provider.close(); }
  assert.ok(killed);
});
test('Claude provider runs the local /usage command and maps process failures to safe errors', async () => {
  let command;
  const ok = new ClaudeProvider(async (bin, a) => { command = [bin, ...a].join(' '); return { stdout: usageText }; });
  assert.equal((await ok.read()).fiveHour.usedPercent, 2);
  assert.match(command, /claude"? -p \/usage --no-session-persistence$/);
  const missing = new ClaudeProvider(async () => { throw Object.assign(new Error('spawn secret-path ENOENT'), { code: 'ENOENT' }); });
  await assert.rejects(missing.read(), e => /not found/.test(e.message) && !e.message.includes('secret'));
  const failed = new ClaudeProvider(async () => { throw Object.assign(new Error('stderr dump'), { code: 1 }); });
  await assert.rejects(failed.read(), e => /failed \(exit code 1\)/.test(e.message) && !e.message.includes('dump'));
  const killed = new ClaudeProvider(async () => { throw Object.assign(new Error('stderr dump'), { killed: true, signal: 'SIGTERM' }); });
  await assert.rejects(killed.read(), e => /timed out after 45s/.test(e.message) && !e.message.includes('dump'));
});
test('display labels stale data and missing windows explicitly', () => {
  const text = render({ providers: { codex: { ...normalizeCodex(codex), updatedAt: new Date().toISOString(), error: 'offline' } } }, 10);
  for (const value of ['CODEX', 'CLAUDE', '5-hour limit', 'Weekly limit', '35.0% used', '65.0% remaining', 'STALE', 'Not reported', 'offline']) assert.ok(text.includes(value), value);
});
test('Codex reports a disconnect, not a TypeError, when the app server is gone', async () => {
  await assert.rejects(new CodexProvider().rpc('account/rateLimits/read'), /disconnected/);
});
test('Claude timeout on Windows kills the whole process tree', { skip: process.platform !== 'win32' && 'Windows-only path' }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let fail, killed;
  const pending = Object.assign(new Promise((_, reject) => { fail = reject; }), { child: { pid: 4321 } });
  const provider = new ClaudeProvider(() => pending, pid => { killed = pid; fail(Object.assign(new Error('killed'), { code: 1 })); });
  const read = provider.read();
  t.mock.timers.tick(CLAUDE_TIMEOUT_MS - 1);
  assert.equal(killed, undefined);
  t.mock.timers.tick(1);
  await assert.rejects(read, /timed out/);
  assert.equal(killed, 4321);
});
