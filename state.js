// State-directory helpers shared by cli.js and gui.js (cli.js runs on import, so it can't export them itself).
import { readFile, stat, writeFile, rename } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

export const resolveStateDir = dir => resolve(dir || process.env.USAGE_TRACKER_STATE_DIR || join(dirname(fileURLToPath(import.meta.url)), '.usage-tracker'));

export function intervalValue(raw) {
  const number = Number(raw);
  if (!Number.isFinite(number) || number < 1 || number > 86400) throw new Error('Interval must be between 1 and 86400 seconds.');
  return number;
}

/** True if `pid` names a running process. EPERM means it exists but belongs to someone else. */
export function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// A running worker touches worker.json every HEARTBEAT_MS. A lock older than LOCK_STALE_MS is left over from a
// worker that was killed, even if Windows has since reused its PID for an unrelated process.
export const HEARTBEAT_MS = 5000;
export const LOCK_STALE_MS = 30000;

/** The background worker's lock if one is running, else null (missing, unreadable, dead PID or stale heartbeat). */
export async function runningWorker(dir) {
  const file = join(dir, 'worker.json');
  try {
    const [text, info] = await Promise.all([readFile(file, 'utf8'), stat(file)]);
    const lock = JSON.parse(text);
    return alive(lock.pid) && Date.now() - info.mtimeMs < LOCK_STALE_MS ? lock : null;
  } catch { return null; }
}

// Saves to the same file are queued, so overlapping calls in one process never share a temp file
// and the last call's data is what ends up on disk.
const pending = new Map();

/** Atomically writes `data` as JSON to `dir/name` (temp file + rename). */
export function saveJson(dir, name, data) {
  const file = join(dir, name), temp = `${file}.${process.pid}.tmp`;
  const write = async () => {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
    await rename(temp, file);
  };
  const next = (pending.get(file) ?? Promise.resolve()).catch(() => {}).then(write);
  pending.set(file, next);
  next.finally(() => { if (pending.get(file) === next) pending.delete(file); }).catch(() => {});
  return next;
}
