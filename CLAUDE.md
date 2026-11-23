# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

Dependency-free Node.js ≥22 ESM project (no `npm install`, no build, no linter).

- `npm test` (= `node --test`) — run all tests in `test/`
- `node --test test/providers.test.js` — run one test file; add `--test-name-pattern="<substring>"` for a single test
- `node cli.js [watch|once|start|status|stop|config]` — see `README.md` for flags (`--interval`, `--json`, `--state-dir`) and env vars
- `node cli.js once --json` — quickest way to exercise both providers end to end (exit code 1 if either fails)

## Architecture

Four source files, all at the repo root:

- `cli.js` — arg parsing, command dispatch, background-worker lifecycle, poll loop. Runs `main()` on import, so it exports nothing.
- `providers.js` — `CodexProvider`, `ClaudeProvider`, `Collector`, and the `normalizeCodex`/`normalizeClaude` functions.
- `display.js` — pure `render(snapshot, interval, background)` returning the side-by-side text dashboard.
- `state.js` — state-dir helpers shared by `cli.js` and `gui.js`: `resolveStateDir`, `intervalValue` (1–86400 validation), `alive(pid)`, `saveJson` (atomic write). Put shared CLI/GUI logic here, and add any new module `gui.js` imports to the `files` list in `build.mjs` so the exe embeds it.

GUI files (additive; they reuse `Collector` unchanged): `gui.js` (loopback HTTP server + browser-window launcher; `createGuiServer`/`startGui` are injectable for tests), `gui/index.html` (single-file UI polling `/api/snapshot`), `launcher.cjs` + `build.mjs`. `node gui.js` opens the window; `node build.mjs` builds `dist/UsageTracker.exe` (Node SEA via `npx postject`, build-time only). Node 24 SEA can't run ESM entries, so the exe embeds the sources as assets, extracts them under `%LOCALAPPDATA%/UsageTracker/app-*`, and `import()`s `gui.js`; the build also flips the PE subsystem to GUI to avoid a console window. The exe icon comes from `icon.mjs` (no deps): it draws the header logo in JS at each size node.exe's icon group has and writes PNGs into the existing `RT_ICON` slots in place, before `postject` runs. The build saves real assets in `gui/assets/` via `scripts/generate-icons.mjs`. The GUI serves `gui/assets/app.ico` at `/favicon.ico`. The SEA embeds that ICO and a .NET helper compiled from `native/WindowIcon.cs`, which applies DPI-sized native Windows icons only to this instance's private browser profile. It reads back the assigned handles into the profile's `icon-status.json`; `scripts/verify-native-icon.ps1` smoke-tests the packaged app with providers disabled. Keep it in sync with the `<svg>` logo in `gui/index.html` if that changes.

Key design points that span files:

- **Normalized shape.** Both providers reduce to `{ fiveHour, weekly }`, each `null` or `{ usedPercent, remainingPercent, resetsAt }`. `null` means "not reported" and must render as such, never as 0. Codex windows are matched by `windowDurationMins` (300 / 10080), not by primary/secondary position.
- **Collector** (`providers.js`) polls providers concurrently; each provider's failure is isolated. On error it keeps the previous successful reading (stale), records `error` and `retryAt`, and applies exponential backoff (max 300s; honors `error.retryAfter` if a provider sets it). Polls skip a provider until its `retryAt` passes.
- **Codex** spawns a long-lived `codex app-server` child (`CODEX_BIN` override) speaking line-delimited JSON-RPC (`initialize` → `initialized` → `account/rateLimits/read`), reused across polls; any error calls `close()` so the next poll respawns. The spawn function is injectable for tests.
- **Claude** runs the local CLI `claude -p "/usage"` (no model call; 5–10s since Claude Code 2.1.3xx added a local-history usage breakdown, so the timeout is 45s; `CLAUDE_BIN` override) and `normalizeClaudeUsageText` parses the plain text. Reset times have no year and carry an IANA zone name, so `parseUsageReset` converts them to ISO via `Intl`. On Windows `claude` is a `.cmd` shim, so it is run via `shell: true` with a single command string. The run function is injectable. No credentials are read.
- **Foreground vs background modes** (`cli.js`): `watch`/`once` poll directly. `start` spawns a detached `_worker` (hidden internal command) which holds a `worker.json` lock (`pid`, `token`, `interval`), writes `snapshot.json` each cycle, and polls `stop.json` every 250ms for a matching token to exit (no signals sent to PIDs). When a worker is running, `watch` reads `snapshot.json` instead of polling, to avoid duplicate provider requests.
- **State** lives in `.usage-tracker/` beside `cli.js` (gitignored; override with `--state-dir`/`USAGE_TRACKER_STATE_DIR`) holding `config.json`, `snapshot.json`, `worker.json`, `stop.json`. Writes are atomic (temp file + rename). Snapshots must never contain tokens.
- Exception: the packaged `UsageTracker.exe` defaults its state dir to `%LOCALAPPDATA%/UsageTracker/state` (`node gui.js` still uses the CLI's).
- Interval precedence: `--interval` > `USAGE_TRACKER_INTERVAL` > saved config > 10s; validated to 1–86400.

## GUI notes

- Each GUI instance launches the browser with its own `gui-profile-<pid>` dir (seeded with a `First Run` file; sync/sign-in/background-mode disabled). A shared profile would hand the window to an existing browser process and make the exit signal fire immediately; background mode keeps the process alive after the window closes; without the sync/sign-in flags Edge opened the user's synced windows. Stale profile dirs are removed on next start.
- The server rejects non-loopback `Host` headers. Only `POST /api/interval` (`{seconds}`; same validation and `config.json` write as `cli.js config`), `POST /api/refresh` (wakes the poll loop) and `POST /api/theme` (`{theme: "light"|"dark"}`) accept POST, and they reject a cross-origin `Origin`.
- The theme is saved to `gui.json` in the state dir (separate from `config.json`, which `cli.js config` overwrites) and injected as `<html data-theme>` when serving the page; browser storage would not survive because each launch gets a new profile and port. With no saved theme the page follows `prefers-color-scheme`. Colors are CSS variables under `[data-theme="light"|"dark"]` in `gui/index.html`.
- Build Windows paths with `path.join` segments, not backslash literals (easy to mangle through shell heredocs).

## Tests

`test/providers.test.js` uses `node:test` with injected fakes (fake `spawn` for Codex, fake `execFile` for Claude, fake provider objects) — no real network or Codex process. Keep new provider logic injectable in the same way.
