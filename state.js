// State-directory helpers shared by cli.js and gui.js (cli.js runs on import, so it can't export them itself).
import { writeFile, rename } from 'node:fs/promises';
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
