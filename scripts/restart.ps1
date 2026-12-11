$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
& (Join-Path $PSScriptRoot 'stop.ps1')
Start-Sleep -Seconds 2
& (Join-Path $PSScriptRoot 'start.ps1')
