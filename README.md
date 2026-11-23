# AI usage tracker

Codex and Claude subscription limits side by side: 5-hour and weekly usage, with reset times. No dependencies.

![Desktop app in the light theme, showing Codex and Claude 5-hour and weekly usage (simulated data)](docs/screenshot-light.png)

## Requirements

Node.js 22+, and the `codex` and `claude` CLIs on PATH, already signed in.

## Usage

```powershell
node cli.js              # live terminal dashboard
node cli.js once --json  # one reading as JSON
node cli.js start        # background collector (also: status, stop)
node gui.js              # desktop window (Edge or Chrome)
node build.mjs           # build dist\UsageTracker.exe (Windows)
```

The exe runs without Node installed but still needs the `codex` and `claude` CLIs.

Windows builds compile `native/WindowIcon.cs` with the .NET Framework compiler
included with Windows. The embedded helper sets the browser window's small and
large icons at its current display DPI, avoiding favicon enlargement in the taskbar.
It only targets this instance's private browser profile and exits with the tracker.

Icon assets live in `gui/assets/`: `app.ico` and `app-16.png` through `app-256.png`.
Regenerate them with `node scripts/generate-icons.mjs` (also runs during builds).
Run `powershell -File scripts/verify-native-icon.ps1` after building to smoke-test
the packaged app's native icon assignment without querying either provider.

## Configuration

| | |
|---|---|
| `--interval N` / `USAGE_TRACKER_INTERVAL` | Refresh seconds (1–86400, default 10). Save a default with `node cli.js config --interval N`. |
| `--state-dir PATH` / `USAGE_TRACKER_STATE_DIR` | Where config and snapshots live (default `.usage-tracker/`; the exe uses `%LOCALAPPDATA%\UsageTracker\state`). |
| `CODEX_BIN`, `CLAUDE_BIN` | Paths to the CLIs if they aren't on PATH. |
| `USAGE_TRACKER_BROWSER` | Browser executable for the desktop window. |

## How it works

- **Codex:** reads limits from a local `codex app-server` ([`account/rateLimits/read`](https://learn.chatgpt.com/docs/app-server)).
- **Claude:** parses the output of `claude -p "/usage"`, which makes no model call.

No credentials are read. A missing window shows **Not reported**, never 0, and a failed refresh keeps the last reading, marked stale.

## Tests

```powershell
npm test
```
