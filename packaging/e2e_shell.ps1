$root = Split-Path $PSScriptRoot -Parent
$env:SAYACODE_HOME = "$root\packaging\build\home"
$env:SAYACODE_BACKEND_DIR = "$root\packaging\build\dist\sayacode"
$env:SAYACODE_WEBVIEW_DIR = "$root\packaging\build\webview-data"
$exe = "$root\src-tauri\target\debug\sayacode-desktop.exe"
$p = Start-Process $exe -PassThru -RedirectStandardOutput "$root\packaging\build\shell.out" -RedirectStandardError "$root\packaging\build\shell.err"
Start-Sleep 15
$p.Refresh()
"app alive: $(-not $p.HasExited)"
$b = @(Get-Process sayacode -ErrorAction SilentlyContinue)
"backend procs: $($b.Count)"
if ($b.Count -gt 0) {
    $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $b.Id -contains $_.OwningProcess } | ForEach-Object LocalPort
    "backend ports: $ports"
}
"window title: $($p.MainWindowTitle)"
if (-not $p.HasExited) {
    $null = $p.CloseMainWindow()
    if (-not $p.WaitForExit(10000)) {
        Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    }
}
Start-Sleep 2
"backend after exit: $(@(Get-Process sayacode -ErrorAction SilentlyContinue).Count)"
Get-Content "$root\packaging\build\shell.err" -ErrorAction SilentlyContinue | Select-Object -Last 5
