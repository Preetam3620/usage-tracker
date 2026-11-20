# AI usage tracker

A dependency-free Node.js CLI showing Codex and Claude subscription limits side by side: 5-hour usage, weekly usage, percentage remaining, and local reset times. Refreshes every **10 seconds** by default.

## Run

Requires Node.js 22+ and existing subscription logins in Codex and Claude Code (both CLIs on PATH). Run from this folder:

```powershell
# Live dashboard; Ctrl+C closes it
node cli.js

# Start hidden background collection, including after this terminal closes
node cli.js start

# Inspect the latest background snapshot
node cli.js status

# Live dashboard reading the background collector's snapshots
node cli.js watch

# Stop background collection
node cli.js stop
```

On Windows you can also use `.\usage-tracker.cmd` instead of `node cli.js`. No npm install is needed. Background collection lasts until stopped, logout, or reboot; it does not install a startup task.

## Desktop app (Windows)

A windowed dashboard with the same data and refresh logic as the CLI: ring gauges per provider and window, live reset countdowns, and clear OK / Stale / Unavailable status. Missing windows show **Not reported**.

```powershell
node gui.js            # open the window (requires Edge or Chrome)
node build.mjs         # build dist\UsageTracker.exe (standalone; double-click to run)
```

`dist\UsageTracker.exe` embeds Node, so it runs without Node installed (the `codex` and `claude` CLIs are still required). Bottom right: **Refresh now** (polls immediately; providers in error backoff still wait for their retry time) and **Every 10s / 1m / 30m**. An interval button does what `node cli.js config --interval N` does: it validates 1-86400 and saves `{ "interval": N }` to `config.json`, so the choice persists, and it applies immediately. If `USAGE_TRACKER_INTERVAL` is set it still wins at next start. With a background collector running, the buttons save the setting but the collector keeps its interval until restarted.

Closing the window exits the app and the Codex process it started.

State: `node gui.js` shares the CLI's `.usage-tracker\` folder (same `config.json` interval; if a background collector from `node cli.js start` is running, the window reads its snapshot instead of polling again). The exe uses its own `%LOCALAPPDATA%\UsageTracker\state` unless `USAGE_TRACKER_STATE_DIR` is set. To change the exe's interval: `node cli.js config --interval 30 --state-dir "%LOCALAPPDATA%\UsageTracker\state"`. To share a background collector with the exe, run `node cli.js start --state-dir` with that same folder.

The window is an Edge/Chrome `--app` window served from a loopback-only HTTP server on a random port, using a private throwaway browser profile (sync and sign-in disabled). Set `USAGE_TRACKER_BROWSER` to a browser executable to override detection; without Edge/Chrome the default browser opens a tab instead. Building needs network access once (`npx postject`); the app itself has no dependencies.

## Refresh interval

```powershell
node cli.js watch --interval 30
node cli.js start --interval 30
node cli.js config --interval 20
```

Configuration precedence: `--interval`, `USAGE_TRACKER_INTERVAL`, saved configuration, then 10 seconds. Values can be fractional, from 1 to 86400 seconds. Restart a running collector to change its interval. A dashboard attached to a collector reads its cached snapshot; it does not generate duplicate provider requests.

Requests run concurrently with a 15-second timeout. Poll cycles never overlap. Errors use exponential backoff up to 5 minutes. Thus fresh data can arrive less often than the selected interval if the provider is slow or throttles requests.

## One-shot and JSON

```powershell
node cli.js once
node cli.js once --json
node cli.js status --json
node cli.js --help
npm test
```

`once` exits with code 1 if either provider fails. Missing windows display **Not reported**, never a fabricated zero. Failed refreshes retain the last successful reading, clearly marked stale with its timestamp and next retry time. A stopped collector's snapshot is historical, not a current reading.

## Data sources and login

- **Codex:** starts a local `codex app-server`, performs the initialization handshake, and calls the documented [`account/rateLimits/read`](https://learn.chatgpt.com/docs/app-server) method. Reuses that process across polls and closes it on exit. Only windows explicitly reported as 300 or 10080 minutes are labeled 5-hour or weekly. Uses Codex's existing login; no prompts or model turns are sent. `CODEX_BIN` can point to an executable if Codex is not on PATH (on Windows, use the actual `.exe`, not a `.cmd` shim).
- **Claude:** runs the local Claude Code CLI as `claude -p "/usage"` and parses its text output (`Current session` = 5-hour, `Current week (all models)` = weekly). This makes no model call and uses no tokens, and the tracker never reads credentials or contacts Anthropic itself. Reset times are printed without a year, in a named time zone, and are converted to absolute instants. The output format is not a stable API, so a Claude Code update may require adjusting the parser; unrecognized output is reported as an error. `CLAUDE_BIN` can point to the executable if `claude` is not on PATH. API-key-only logins may not expose subscription limits. Each poll starts a short `claude` process (about 3 seconds).

Runtime files and configuration live in `.usage-tracker/` next to the CLI (gitignored). Override with `--state-dir PATH` or `USAGE_TRACKER_STATE_DIR`. Saved snapshots contain normalized usage values and errors, not access tokens. The background worker uses a local stop-request file rather than sending termination signals to arbitrary PIDs.

If a provider reports unavailable, confirm its login and network access from a regular terminal. The tracker can display one provider while the other is unavailable.
