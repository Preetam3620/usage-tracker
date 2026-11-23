$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$testState = Join-Path $root ('dist\icon-smoke-' + [guid]::NewGuid().ToString('N'))
$oldState = $env:USAGE_TRACKER_STATE_DIR
$oldCodex = $env:CODEX_BIN
$oldClaude = $env:CLAUDE_BIN
$tracker = $null
$status = $null
try {
    $env:USAGE_TRACKER_STATE_DIR = $testState
    $env:CODEX_BIN = Join-Path $testState 'no-codex.exe'
    $env:CLAUDE_BIN = Join-Path $testState 'no-claude.exe'
    $tracker = Start-Process -FilePath (Join-Path $root 'dist\UsageTracker.exe') -WindowStyle Hidden -PassThru
    $profile = Join-Path $testState ('gui-profile-' + $tracker.Id)
    $receipt = Join-Path $profile 'icon-status.json'
    $deadline = [DateTime]::UtcNow.AddSeconds(45)
    while ([DateTime]::UtcNow -lt $deadline -and -not $tracker.HasExited) {
        if (Test-Path -LiteralPath $receipt) {
            try { $status = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json } catch { }
            if ($status.verified) { break }
        }
        Start-Sleep -Milliseconds 500
    }
    if (-not $status.verified) {
        $err = Join-Path $profile 'icon-error.log'
        if (Test-Path -LiteralPath $err) { Get-Content -LiteralPath $err }
        throw 'The packaged app did not verify its native window icons.'
    }
    $status | ConvertTo-Json -Compress
    Start-Sleep -Seconds 3
    $later = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
    if (-not $later.verified) { throw 'Native icon verification was lost.' }
} finally {
    # Stop only the browser process launched for this isolated test profile.
    $browsers = Get-CimInstance Win32_Process -Filter "Name='msedge.exe' OR Name='chrome.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($testState) }
    foreach ($browser in $browsers) { Stop-Process -Id $browser.ProcessId -ErrorAction SilentlyContinue }
    if ($tracker -and -not $tracker.HasExited) {
        if (-not $tracker.WaitForExit(10000)) { Stop-Process -Id $tracker.Id -ErrorAction SilentlyContinue }
    }
    $env:USAGE_TRACKER_STATE_DIR = $oldState
    $env:CODEX_BIN = $oldCodex
    $env:CLAUDE_BIN = $oldClaude
}
