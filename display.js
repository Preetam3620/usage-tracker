export function render(snapshot, interval, background = false) {
  const width = 43;
  const cell = text => String(text).slice(0, width).padEnd(width);
  const row = (a, b) => `  ${cell(a)} | ${cell(b)}`;
  const p = snapshot?.providers || {};
  const quota = w => {
    if (!w) return 'Not reported';
    const n = Math.round(Math.min(100, Math.max(0, w.usedPercent)) / 10);
    return `[${'#'.repeat(n)}${'-'.repeat(10 - n)}] ${w.usedPercent.toFixed(1)}% used`;
  };
  const reset = w => {
    if (!w?.resetsAt) return 'Reset: not reported';
    const seconds = Math.max(0, Math.ceil((Date.parse(w.resetsAt) - Date.now()) / 1000));
    const duration = seconds >= 86400 ? `${Math.floor(seconds / 86400)}d ${Math.floor(seconds % 86400 / 3600)}h` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
    return `Reset: ${new Date(w.resetsAt).toLocaleString()} (${duration})`;
  };
  const lines = ['AI USAGE TRACKER', `${background ? 'Background snapshot' : 'Live'} | Refresh ${interval}s | ${new Date().toLocaleString()}`, '', row('CODEX', 'CLAUDE'), row('-'.repeat(width), '-'.repeat(width))];
  for (const [key, label] of [['fiveHour', '5-hour limit'], ['weekly', 'Weekly limit']]) {
    lines.push(row(label, label), row(quota(p.codex?.[key]), quota(p.claude?.[key])), row(p.codex?.[key] ? `${p.codex[key].remainingPercent.toFixed(1)}% remaining` : '', p.claude?.[key] ? `${p.claude[key].remainingPercent.toFixed(1)}% remaining` : ''), row(reset(p.codex?.[key]), reset(p.claude?.[key])), '');
  }
  const status = s => !s?.updatedAt ? 'UNAVAILABLE' : s.error ? 'STALE / UNAVAILABLE' : 'OK';
  lines.push(row(status(p.codex), status(p.claude)));
  for (const name of ['codex', 'claude']) {
    const state = p[name];
    lines.push(`${name}: last success ${state?.updatedAt ? new Date(state.updatedAt).toLocaleString() : 'never'}`);
    if (state?.error) lines.push(`  ${state.error}${state.retryAt ? ` Retry after ${new Date(state.retryAt).toLocaleTimeString()}.` : ''}`);
  }
  return lines.join('\n');
}
