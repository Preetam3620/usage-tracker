import { spawn, execFile } from 'node:child_process';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

function windowData(used, reset) {
  if (typeof used !== 'number' || !Number.isFinite(used)) return null;
  const time = typeof reset === 'number' ? reset * 1000 : Date.parse(reset);
  return { usedPercent: used, remainingPercent: Math.max(0, 100 - used), resetsAt: Number.isFinite(time) ? new Date(time).toISOString() : null };
}
export function normalizeCodex(data) {
  const bucket = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
  if (!bucket) throw new Error('No Codex subscription limits returned. Sign in with codex login.');
  const windows = [bucket.primary, bucket.secondary].filter(Boolean);
  const get = minutes => { const w = windows.find(x => x.windowDurationMins === minutes); return w ? windowData(w.usedPercent, w.resetsAt) : null; };
  return { fiveHour: get(300), weekly: get(10080) };
}

export class CodexProvider {
  constructor(spawnProcess = spawn) { this.pending = new Map(); this.id = 0; this.spawnProcess = spawnProcess; }
  close() {
    const child = this.child;
    this.child = null;
    this.ready = null;
    for (const p of this.pending.values()) p.reject(new Error('Codex app server disconnected.'));
    this.pending.clear();
    child?.kill();
  }
  rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (!this.child) { reject(new Error('Codex app server disconnected.')); return; } // exited after the handshake
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Codex usage request timed out.')); }, 15000);
      this.pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      this.child.stdin.write(JSON.stringify({ id, method, ...(params ? { params } : {}) }) + '\n');
    });
  }
  async connect() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      const child = this.spawnProcess(process.env.CODEX_BIN || 'codex', ['app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
      this.child = child;
      const fail = () => { if (this.child === child) this.close(); };
      child.on('error', fail);
      child.on('exit', fail);
      child.stdin.on('error', fail);
      createInterface({ input: child.stdout }).on('line', line => {
        let message; try { message = JSON.parse(line); } catch { return; }
        const p = this.pending.get(message.id);
        if (!p) return;
        this.pending.delete(message.id);
        if (message.error) p.reject(new Error('Codex could not read limits. Check codex login and network access.'));
        else p.resolve(message.result);
      });
      await this.rpc('initialize', { clientInfo: { name: 'usage_tracker', version: '1.0.0' } });
      child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    })();
    return this.ready;
  }
  async read() {
    try { await this.connect(); return normalizeCodex(await this.rpc('account/rateLimits/read')); }
    catch (error) { this.close(); throw error; }
  }
}

// Milliseconds the zone is ahead of UTC at instant `ts`.
function zoneOffset(ts, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(ts)).map(x => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ts / 1000) * 1000;
}
function zonedToIso(year, month, day, hour, minute, timeZone) {
  const wall = Date.UTC(year, month, day, hour, minute);
  let ts = wall - zoneOffset(wall, timeZone);
  ts = wall - zoneOffset(ts, timeZone);
  return new Date(ts).toISOString();
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// Parses "Nov 16, 4:19pm" / "4:19pm" (optionally with a year) in the given IANA zone; the CLI omits the year.
export function parseUsageReset(text, timeZone, now = new Date()) {
  const m = /^(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?,?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i.exec(text.trim());
  if (!m) return null;
  try {
    let hour = Number(m[4]) % 12 + (m[6].toLowerCase() === 'pm' ? 12 : 0);
    const minute = Number(m[5] || 0);
    const local = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(now).reduce((o, x) => ({ ...o, [x.type]: Number(x.value) }), {});
    let month = local.month - 1, day = local.day, year = local.year;
    if (m[1]) {
      month = MONTHS.indexOf(m[1].toLowerCase()); day = Number(m[2]);
      if (month < 0) return null;
      if (m[3]) year = Number(m[3]);
    }
    let iso = zonedToIso(year, month, day, hour, minute, timeZone);
    // Resets lie in the future: an inferred date that already passed belongs to the next day/year.
    if (!m[3] && Date.parse(iso) < now.getTime() - 86400000) iso = zonedToIso(year + 1, month, day, hour, minute, timeZone);
    else if (!m[1] && Date.parse(iso) < now.getTime()) iso = zonedToIso(year, month, day + 1, hour, minute, timeZone);
    return iso;
  } catch { return null; }
}
// Parses the plain-text output of the local `claude -p "/usage"` command.
export function normalizeClaudeUsageText(text, now = new Date()) {
  const find = label => {
    const m = new RegExp(`^\\s*${label}:\\s*(\\d+(?:\\.\\d+)?)%\\s*used(?:\\s*·(?!\\s*resets)[^·\\n]+)*(?:\\s*·\\s*resets\\s+(.+?)(?:\\s*\\(([^)]+)\\))?)?\\s*$`, 'im').exec(text);
    return m ? windowData(Number(m[1]), m[2] ? parseUsageReset(m[2], m[3] || Intl.DateTimeFormat().resolvedOptions().timeZone, now) : null) : null;
  };
  const result = { fiveHour: find('Current session'), weekly: find('Current week \\(all models\\)') };
  if (!result.fiveHour && !result.weekly) throw new Error('Claude /usage output not recognized. Subscription limits may be unavailable for this login.');
  return result;
}

const execFileAsync = promisify(execFile);
// Kills a process and all its descendants on Windows, where killing cmd.exe would orphan the node.exe it started.
const killTree = pid => execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
// --no-session-persistence keeps each poll from saving a session transcript under ~/.claude/projects.
// Claude Code 2.1.3xx builds a usage breakdown from local session history inside /usage, so it can take 10s+ under load.
export const CLAUDE_TIMEOUT_MS = 45000;
export class ClaudeProvider {
  constructor(run = execFileAsync, kill = killTree) { this.run = run; this.kill = kill; }
  async read() {
    // npm installs `claude` as a .cmd shim on Windows, which only runs through a shell; arguments are constant.
    const bin = process.env.CLAUDE_BIN || 'claude';
    const windows = process.platform === 'win32';
    const options = { windowsHide: true, maxBuffer: 1 << 20 };
    // A single command string avoids Node's deprecation warning for shell + args array. On Windows the timeout
    // kills the whole tree itself, since execFile's own timeout would only end the cmd.exe wrapper.
    const pending = windows ? this.run(`"${bin}" -p /usage --no-session-persistence`, [], { ...options, shell: true }) : this.run(bin, ['-p', '/usage', '--no-session-persistence'], { ...options, timeout: CLAUDE_TIMEOUT_MS });
    let timedOut = false;
    const timer = windows && setTimeout(() => { timedOut = true; const pid = pending.child?.pid; if (pid) this.kill(pid); }, CLAUDE_TIMEOUT_MS);
    let output;
    try {
      ({ stdout: output } = await pending);
    } catch (error) {
      // Only the exit code is surfaced; stdout/stderr may hold paths or account details and must not reach snapshots.
      if (error.code === 'ENOENT') throw new Error('Claude CLI not found. Install Claude Code or set CLAUDE_BIN.');
      if (timedOut || error.killed) throw new Error(`Claude /usage command timed out after ${CLAUDE_TIMEOUT_MS / 1000}s.`);
      throw new Error(`Claude /usage command failed${Number.isInteger(error.code) ? ` (exit code ${error.code})` : ''}. Check that claude is signed in.`);
    } finally { clearTimeout(timer); }
    return normalizeClaudeUsageText(String(output));
  }
  close() {}
}

export class Collector {
  constructor(providers = { codex: new CodexProvider(), claude: new ClaudeProvider() }) { this.providers = providers; this.state = {}; this.failures = {}; }
  async poll() {
    await Promise.all(Object.entries(this.providers).map(async ([name, provider]) => {
      const previous = this.state[name];
      if (previous?.retryAt && Date.parse(previous.retryAt) > Date.now()) return;
      try {
        this.state[name] = { ...await provider.read(), updatedAt: new Date().toISOString(), error: null };
        this.failures[name] = 0;
      } catch (error) {
        const count = this.failures[name] = (this.failures[name] || 0) + 1;
        const delay = Math.max(error.retryAfter || 0, Math.min(300, 10 * 2 ** Math.min(count - 1, 5)));
        this.state[name] = { ...previous, error: error.message, retryAt: new Date(Date.now() + delay * 1000).toISOString() };
      }
    }));
    return { checkedAt: new Date().toISOString(), providers: this.state };
  }
  close() { Object.values(this.providers).forEach(p => p.close()); }
}
