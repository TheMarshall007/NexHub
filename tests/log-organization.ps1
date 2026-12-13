param([string]$ProjectRoot = (Split-Path -Parent $PSScriptRoot))

$ErrorActionPreference = 'Stop'
$TestRoot = Join-Path ([System.IO.Path]::GetTempPath()) "nexhost-log-organization-$([Guid]::NewGuid().ToString('N'))"
$Legacy = Join-Path $TestRoot 'data\logs'
$ControllerLog = Join-Path $Legacy 'serverdock-20261213-101112.stdout.log'
$ProtectedLog = Join-Path $Legacy 'serverdock-20261213-101113.stdout.log'
$TrayLog = Join-Path $Legacy 'tray-20261213-101114.stderr.log'
$ShutdownLog = Join-Path $Legacy 'tray-shutdown.jsonl'

try {
    New-Item -ItemType Directory -Path $Legacy -Force | Out-Null
    Set-Content -LiteralPath $ControllerLog -Value 'controller history' -NoNewline
    Set-Content -LiteralPath $ProtectedLog -Value "NexHost local admin token (shown once):`ntest-only-secret" -NoNewline
    Set-Content -LiteralPath $TrayLog -Value 'tray history' -NoNewline
    Set-Content -LiteralPath $ShutdownLog -Value '{"event":"shutdown_result"}' -NoNewline

    & (Join-Path $ProjectRoot 'scripts\organize-logs.ps1') -ProjectRoot $TestRoot

    $organizedController = Join-Path $Legacy 'nexhost\controller\controller-20261213-101112.stdout.log'
    $organizedTray = Join-Path $Legacy 'nexhost\tray\tray-action-20261213-101114.stderr.log'
    $organizedShutdown = Join-Path $Legacy 'nexhost\tray\shutdown.jsonl'
    if (-not (Test-Path -LiteralPath $organizedController)) { throw 'Controller history was not organized.' }
    if (-not (Test-Path -LiteralPath $organizedTray)) { throw 'Tray history was not organized.' }
    if (-not (Test-Path -LiteralPath $organizedShutdown)) { throw 'Shutdown history was not organized.' }
    if ((Get-Content -LiteralPath $organizedController -Raw) -ne 'controller history') { throw 'Controller log content changed.' }
    if ((Get-Content -LiteralPath $organizedTray -Raw) -ne 'tray history') { throw 'Tray log content changed.' }
    if (-not (Test-Path -LiteralPath $ProtectedLog)) { throw 'Token-bearing legacy log must remain in its original location.' }
    if (Test-Path -LiteralPath (Join-Path $Legacy 'nexhost\controller\controller-20261213-101113.stdout.log')) {
        throw 'Token-bearing legacy log was copied or moved.'
    }

    Write-Output 'Log organization checks passed.'
}
finally {
    Remove-Item -LiteralPath $TestRoot -Recurse -Force -ErrorAction SilentlyContinue
}
